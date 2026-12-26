import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { z } from "zod";
import { bookings, cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, schedulingTeams, teamWorkSchedule } from "../drizzle/schema";
import { leadflowJobPayrollAdjustments } from "../drizzle/leadflowPayrollAdjustments";
import { cleanerProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { calculateEffectivePayroll } from "./payrollCalculator";
import { normalizePayrollPercent } from "./payrollNormalization";
import { getPayWeekStart } from "./teamPayRouter";
import { listOwnedLeadflowJobs } from "./cleanerPortalJobResolver";
import { findCleanerPortalTeam } from "./cleanerPortalOwnership";
import { nativeBookingCustomerNotes, nativeBookingExtras } from "./bookingLifecycleService";
import { withLaunch27StaffNotes } from "./leadflowLaunch27VisitNotes";
import { lockJobFields } from "./portalJobLock";

function etDate(offsetDays = 0) {
  const raw = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));
  const [month, day, year] = raw.split("/");
  return `${year}-${month}-${day}`;
}

export function timeForPortal(value: string | null) {
  if (!value) return "";
  if (value.includes("T")) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true });
  }
  const time = value.split(" ")[1] ?? "";
  const [hourValue, minuteValue] = time.split(":");
  const hour = Number.parseInt(hourValue, 10);
  if (!Number.isInteger(hour)) return time;
  return `${hour % 12 || 12}:${String(Number.parseInt(minuteValue ?? "0", 10)).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

function extrasForPortal(value: string | null) {
  if (!value) return [] as string[];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [] as string[];
  }
}

function formatIsoDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDays(date: Date, days: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

/** Cleaner profiles store 0.45 as 45%; the established calculator receives 45. */
export function payrollPercentFromCleanerProfile(value: string | null) {
  return normalizePayrollPercent(value, 0);
}
/** Uses Team Pay's established ET Sunday-to-Saturday pay-week boundary. */
export function cleanerPortalPayWeeks(now = new Date()) {
  const currentStartDate = getPayWeekStart(now);
  const currentStart = formatIsoDate(currentStartDate);
  const currentEnd = formatIsoDate(addDays(currentStartDate, 6));
  const previousStart = formatIsoDate(addDays(currentStartDate, -7));
  const previousEnd = formatIsoDate(addDays(currentStartDate, -1));
  return { currentStart, currentEnd, previousStart, previousEnd };
}

async function cleanerTeam(cleanerId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const cleaner = await findCleanerPortalTeam(db, cleanerId);
  if (!cleaner) throw new Error("Your cleaner account has no assigned team.");
  return { db, cleaner, teamId: cleaner.launch27TeamId };
}

function portalJob(job: typeof leadflowJobs.$inferSelect & { staffNotes?: string | null }, payPercent: string | null, progress?: typeof cleanerPortalJobProgress.$inferSelect | null, jobIndex = 1, totalJobsToday = 0, adjustmentCents = 0) {
  const payroll = calculateEffectivePayroll({
    jobDate: job.jobDate,
    jobRevenue: job.jobTotalCents / 100,
    payPercent: payrollPercentFromCleanerProfile(payPercent),
    manualAdjustment: adjustmentCents / 100,
  });
  return {
    portalJobKey: `leadflow:${job.id}`,
    customerName: job.customerName,
    customerPhone: job.customerPhone ?? "",
    address: job.jobAddress ?? "",
    time: timeForPortal(job.serviceDateTime),
    jobDate: job.jobDate,
    serviceDateTime: job.serviceDateTime ?? "",
    serviceName: job.serviceName ?? null,
    bedrooms: job.bedrooms,
    bathrooms: job.bathrooms ?? 1,
    extras: extrasForPortal(job.extras),
    checklistItems: [] as Array<{ text: string; checked: boolean }>,
    bookingStatus: job.bookingStatus,
    jobStatus: progress?.jobStatus ?? "assigned",
    jobIndex,
    totalJobsToday,
    basePay: payroll.finalPay,
    customerNotes: job.customerNotes ?? null,
    staffNotes: job.staffNotes ?? null,
  };
}

async function adjustmentCentsByJob(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, jobIds: number[]) {
  if (!jobIds.length) return new Map<number, number>();
  const rows = await db.select({
    leadflowJobId: leadflowJobPayrollAdjustments.leadflowJobId,
    amountCents: leadflowJobPayrollAdjustments.amountCents,
  })
    .from(leadflowJobPayrollAdjustments)
    .where(inArray(leadflowJobPayrollAdjustments.leadflowJobId, jobIds));
  const totals = new Map<number, number>();
  for (const row of rows) totals.set(row.leadflowJobId, (totals.get(row.leadflowJobId) ?? 0) + row.amountCents);
  return totals;
}

/**
 * A native visit's instructions in the portal (owner, 2026-11-30): the booking's current general instructions, then the
 * instructions staff added for this appointment (recorded booking changes), in the order they were added, each once —
 * only while they are still on the visit and not already part of the general instructions. Nothing else from the visit's
 * stored copy is shown, so edited or cleared general instructions never come back.
 */
export function nativeVisitInstructions(general: string | null, visitNotes: string | null, addedForVisit: string[] = []): string | null {
  const shown = general?.trim() ?? "";
  const extra: string[] = [];
  for (const text of addedForVisit.map(value => value.trim()).filter(Boolean)) {
    if ((visitNotes ?? "").includes(text) && !shown.includes(text) && !extra.includes(text)) extra.push(text);
  }
  const all = [shown, ...extra].filter(Boolean);
  return all.length ? all.join("\n") : null;
}

/** Instructions added to single visits through recorded booking changes, by visit id. Read-only; empty if unavailable. */
async function instructionsAddedByJob(db: unknown, bookingIds: number[]): Promise<Map<number, string[]>> {
  const byJob = new Map<number, string[]>();
  if (!bookingIds.length) return byJob;
  try {
    // Added by the AI booking change or by staff in Booking CRM (owner, 2026-11-30). Private office notes are never read here.
    const { appointmentInstructionsByJob } = await import("./bookingNotesService");
    (await appointmentInstructionsByJob(db as never, bookingIds)).forEach((list, jobId) => byJob.set(jobId, list.map(entry => entry.text)));
  } catch (error) {
    console.warn("[CleanerPortal] appointment instructions unavailable; showing the booking's instructions only:", (error as Error)?.message);
  }
  return byJob;
}

async function listOwnedImportedJobs(cleanerId: number, startDate: string, endDate: string, includeStaffNotes = false) {
  const { db, team, jobs } = await listOwnedLeadflowJobs(cleanerId, startDate, endDate, "Cleaner Portal is temporarily unavailable.");
  const adjustmentCents = await adjustmentCentsByJob(db, jobs.map(({ job }) => job.id));
  const bookingIds = Array.from(new Set(jobs.map(({ job }) => job.bookingId).filter((id): id is number => id !== null)));
  const savedBookings = bookingIds.length ? await db.select({
    id: bookings.id,
    specialRequestNotes: bookings.specialRequestNotes,
    companyNotes: bookings.companyNotes,
    extras: bookings.extras,
  }).from(bookings).where(inArray(bookings.id, bookingIds)) : [];
  const savedDetailsByBookingId = new Map(savedBookings.map(booking => [booking.id, {
    customerNotes: nativeBookingCustomerNotes(booking), extras: nativeBookingExtras(booking),
  }]));
  const addedByJob = await instructionsAddedByJob(db, bookingIds);
  const jobsWithSavedNotes = jobs.map(row => row.job.bookingId !== null && savedDetailsByBookingId.has(row.job.bookingId)
    ? { ...row, job: { ...row.job, ...savedDetailsByBookingId.get(row.job.bookingId)!,
      customerNotes: nativeVisitInstructions(savedDetailsByBookingId.get(row.job.bookingId)!.customerNotes, row.job.customerNotes, addedByJob.get(row.job.id)) } }
    : row);
  const enriched = includeStaffNotes ? await withLaunch27StaffNotes(db, jobsWithSavedNotes.map(row => row.job)) : null;
  return { cleaner: team, jobs: jobsWithSavedNotes.map((row, index) => ({ ...row, job: enriched?.[index] ?? { ...row.job, staffNotes: null } })), adjustmentCents };
}

/** A job as the team's portal shows it: street address only once they start driving, entry details and instructions only
 * once they arrive (owner, 2026-12-26). See portalJobLock.ts. */
export function forTeam<T extends { jobStatus: string; address: string; customerNotes: string | null; staffNotes: string | null }>(job: T) {
  return { ...job, ...lockJobFields(job.jobStatus, job) };
}

/** The cleaner's jobs today, exactly as the portal's Today list builds them (Instinct answers cleaners' texts from these,
 * owner 2026-12-05). Read-only. */
export async function readCleanerJobsToday(cleanerId: number) {
  const today = etDate();
  const { jobs, adjustmentCents } = await listOwnedImportedJobs(cleanerId, today, today, true);
  return jobs.map(({ job, progress, payPercent }, index) => portalJob(job, payPercent, progress, index + 1, jobs.length, adjustmentCents.get(job.id) ?? 0));
}

export const cleanerPortalReadOnlyRouter = router({
  getMyJobsToday: cleanerProcedure.query(async ({ ctx }) => {
    const today = etDate();
    const { cleaner, jobs, adjustmentCents } = await listOwnedImportedJobs(ctx.cleaner.cleanerId, today, today, true);
    return jobs.map(({ job, progress, payPercent }, index) => forTeam(portalJob(job, payPercent, progress, index + 1, jobs.length, adjustmentCents.get(job.id) ?? 0)));
  }),
  getMyJobsTomorrow: cleanerProcedure.query(async ({ ctx }) => {
    const tomorrow = etDate(1);
    const { cleaner, jobs, adjustmentCents } = await listOwnedImportedJobs(ctx.cleaner.cleanerId, tomorrow, tomorrow, true);
    return jobs.map(({ job, progress, payPercent }, index) => forTeam(portalJob(job, payPercent, progress, index + 1, jobs.length, adjustmentCents.get(job.id) ?? 0)));
  }),
  getMyJobsWeek: cleanerProcedure.query(async ({ ctx }) => {
    const today = etDate();
    const tomorrow = etDate(1);
    const { cleaner, jobs, adjustmentCents } = await listOwnedImportedJobs(ctx.cleaner.cleanerId, today, etDate(7), true);
    return jobs.map(({ job, progress, payPercent }, index) => ({ ...forTeam(portalJob(job, payPercent, progress, index + 1, jobs.length, adjustmentCents.get(job.id) ?? 0)), dateLabel: job.jobDate === today ? "today" : job.jobDate === tomorrow ? "tomorrow" : "week" }));
  }),
  myJobsRange: cleanerProcedure.input(z.object({ from: z.string(), to: z.string() })).query(async ({ ctx, input }) => {
    const { cleaner, jobs, adjustmentCents } = await listOwnedImportedJobs(ctx.cleaner.cleanerId, input.from, input.to);
    return jobs.map(({ job, progress, payPercent }) => {
      const payout = portalJob(job, payPercent, progress, 1, 0, adjustmentCents.get(job.id) ?? 0).basePay;
      return { id: `leadflow:${job.id}`, customerName: job.customerName, jobDate: job.jobDate, bookingStatus: job.bookingStatus, finalPay: payout, basePay: payout };
    });
  }),
  getMyEarnings: cleanerProcedure.query(async ({ ctx }) => {
    const payWeeks = cleanerPortalPayWeeks();
    const { db, team: cleaner, jobs: rows } = await listOwnedLeadflowJobs(ctx.cleaner.cleanerId, payWeeks.previousStart, payWeeks.currentEnd, "Cleaner Portal earnings are temporarily unavailable.");

    const adjustmentCents = await adjustmentCentsByJob(db, rows.map(({ job }) => job.id));
    const projectJob = ({ job, progress, payPercent }: (typeof rows)[number]) => {
      const payroll = calculateEffectivePayroll({
        jobDate: job.jobDate,
        jobRevenue: job.jobTotalCents / 100,
        payPercent: payrollPercentFromCleanerProfile(payPercent),
        manualAdjustment: (adjustmentCents.get(job.id) ?? 0) / 100,
      });
      return {
        id: `leadflow:${job.id}`,
        customerName: job.customerName,
        jobDate: job.jobDate,
        status: progress?.jobStatus ?? "assigned",
        finalPay: payroll.finalPay,
      };
    };

    const summarize = (start: string, end: string) => {
      const jobs = rows.filter(({ job }) => job.jobDate >= start && job.jobDate <= end).map(projectJob);
      return {
        start,
        end,
        totalPay: Math.round(jobs.reduce((total, job) => total + job.finalPay, 0) * 100) / 100,
        completedJobs: jobs.filter(job => job.status === "completed").length,
        jobs,
      };
    };

    return {
      current: summarize(payWeeks.currentStart, payWeeks.currentEnd),
      previous: summarize(payWeeks.previousStart, payWeeks.previousEnd),
    };
  }),
  getMyTeamSchedule: cleanerProcedure.query(async ({ ctx }) => {
    const { db, teamId } = await cleanerTeam(ctx.cleaner.cleanerId);
    const teams = await db.select({ id: schedulingTeams.id, name: schedulingTeams.name }).from(schedulingTeams).where(eq(schedulingTeams.launch27TeamId, teamId)).limit(1);
    const team = teams[0];
    if (!team) return { teamId: null, teamName: null, schedule: null };
    const schedules = await db.select().from(teamWorkSchedule).where(eq(teamWorkSchedule.teamId, team.id)).limit(1);
    const schedule = schedules[0];
    return { teamId: team.id, teamName: team.name, schedule: schedule ? { mon: schedule.mon, tue: schedule.tue, wed: schedule.wed, thu: schedule.thu, fri: schedule.fri, sat: schedule.sat, sun: schedule.sun } : null };
  }),
});
