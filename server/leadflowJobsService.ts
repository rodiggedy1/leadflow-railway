import { and, eq, isNull, lte, ne } from "drizzle-orm";
import { bookings, cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, leadflowBookingMessages, leadflowJobs, type LeadflowJob } from "../drizzle/schema";
import { getDb } from "./db";
import { getCompletedBookingsForDate, type Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { effectiveNativeFutureAmount } from "../shared/nativeBookingManualAmounts";
import { saveLaunch27StaffNotes } from "./leadflowLaunch27VisitNotes";
import { isHandledLaunch27Copy, loadMigratedLaunch27Registry, migratedScheduleOf } from "./launch27MigrationRegistry";

export const LEADFLOW_JOB_IMPORT_DAYS = 30;
export const LEADFLOW_JOB_ORIGIN_LAUNCH27 = "launch27_import";
export const LEADFLOW_JOB_ORIGIN_RECURRENCE = "leadflow_recurrence";

/** Converts Launch27's current booking total into the cents persisted for the matching Bookings row. */
export function launch27BookingTotalCents(booking: Pick<Launch27Booking, "totalRevenue">): number {
  return Math.round(booking.totalRevenue * 100);
}

export type LeadflowJobImportDay = {
  date: string;
  fetched: number;
  active: number;
  created: number;
  updated: number;
  alreadyPresent: number;
  sourceMissing: number;
  /** Launch27 bookings whose visit is a native LeadFlow visit: never overwritten by the import (owner, 2026-11-30). */
  protectedNative?: number;
  /** Launch27 recurring visits of a customer schedule migrated to LeadFlow: managed there, never imported again (Release 2). */
  managedInLeadFlow?: number;
  error: string | null;
};

function isDuplicateEntry(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number; message?: string };
  return candidate.code === "ER_DUP_ENTRY" || candidate.errno === 1062 || candidate.message?.includes("Duplicate entry") === true;
}

function dateParts(value: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("Business date must use YYYY-MM-DD.");
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function getEasternBusinessDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function getConsecutiveBusinessDates(startDate: string, days = LEADFLOW_JOB_IMPORT_DAYS): string[] {
  const [year, month, day] = dateParts(startDate);
  if (!Number.isInteger(days) || days < 1) throw new Error("Import day count must be at least one.");
  return Array.from({ length: days }, (_, offset) => {
    const value = new Date(Date.UTC(year, month - 1, day + offset));
    return value.toISOString().slice(0, 10);
  });
}

export function isActiveLaunch27Booking(booking: Launch27Booking): boolean {
  const status = booking.bookingStatus.trim().toLowerCase();
  return booking.completed !== true && status !== "completed" && status !== "cancelled" && status !== "canceled" && status !== "rescheduled";
}

export function shouldMarkImportedLaunch27JobMissing(
  job: Pick<LeadflowJob, "launch27BookingId" | "bookingStatus">,
  returnedBookingIds: ReadonlySet<number>,
): boolean {
  const status = job.bookingStatus.trim().toLowerCase();
  return job.launch27BookingId !== null
    && !returnedBookingIds.has(job.launch27BookingId)
    && !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(status);
}

export async function markSyntheticRecurrenceRowsNotInLaunch27(): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(leadflowJobs).set({
    bookingStatus: "missing_from_launch27",
    missingFromLaunch27At: new Date(),
  }).where(and(
    eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_RECURRENCE),
    isNull(leadflowJobs.launch27BookingId),
    // A visit of a native LeadFlow booking is never Launch27's, so it is never marked missing from Launch27 (owner, 2026-11-29).
    isNull(leadflowJobs.bookingId),
    ne(leadflowJobs.bookingStatus, "cancelled"),
    ne(leadflowJobs.bookingStatus, "canceled"),
    ne(leadflowJobs.bookingStatus, "rescheduled"),
    ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
  ));
}

export function getRecurringInterval(value: string | null): "weekly" | "biweekly" | "triweekly" | "fourweekly" | "monthly" | null {
  const normalized = value?.toLowerCase().replace(/[–—]/g, "-").trim() ?? "";
  // LeadFlow's own "Four-weekly" label only (owner, 2026-11-30). Launch27's "Every 4 Weeks" text is deliberately not
  // matched: imported Launch27 visits keep getting no LeadFlow-made recurrence, exactly as before.
  if (normalized.includes("four-weekly") || normalized.includes("fourweekly")) return "fourweekly";
  if (normalized.includes("tri-weekly") || normalized.includes("triweekly")) return "triweekly";
  if (normalized.includes("bi-weekly") || normalized.includes("biweekly")) return "biweekly";
  if (normalized.includes("monthly")) return "monthly";
  if (normalized.includes("weekly")) return "weekly";
  return null;
}

export function nextRecurringBusinessDate(currentDate: string, frequency: string | null): string | null {
  const interval = getRecurringInterval(frequency);
  if (!interval) return null;
  const [year, month, day] = dateParts(currentDate);
  const value = new Date(Date.UTC(year, month - 1, day));
  if (interval === "weekly") value.setUTCDate(value.getUTCDate() + 7);
  if (interval === "biweekly") value.setUTCDate(value.getUTCDate() + 14);
  if (interval === "triweekly") value.setUTCDate(value.getUTCDate() + 21);
  if (interval === "fourweekly") value.setUTCDate(value.getUTCDate() + 28);   // same weekday, every 28 days
  if (interval === "monthly") value.setUTCMonth(value.getUTCMonth() + 1);
  return value.toISOString().slice(0, 10);
}

function easternTimeFromServiceDateTime(serviceDateTime: string | null): string | null {
  if (!serviceDateTime || Number.isNaN(new Date(serviceDateTime).getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(serviceDateTime));
}

export function moveServiceDateTimeToBusinessDate(serviceDateTime: string | null, jobDate: string): string | null {
  const localTime = easternTimeFromServiceDateTime(serviceDateTime);
  if (!localTime) return null;
  return new Date(businessLocalDateTimeToUtcMs(jobDate, localTime, "America/New_York")).toISOString();
}

export function launch27BookingToLeadflowJob(booking: Launch27Booking, jobDate: string) {
  const firstTeam = booking.teams[0] ?? null;
  return {
    origin: LEADFLOW_JOB_ORIGIN_LAUNCH27,
    launch27BookingId: booking.id,
    bookingSeriesId: null,
    jobDate,
    serviceDateTime: booking.serviceDate || null,
    customerName: booking.fullName || "Customer",
    customerPhone: booking.phone || null,
    customerEmail: booking.email || null,
    jobAddress: booking.address || null,
    serviceName: booking.serviceNames.join(", ") || null,
    bedrooms: booking.bedrooms,
    bathrooms: booking.bathrooms,
    extras: booking.extras.length > 0 ? JSON.stringify(booking.extras) : null,
    frequency: booking.frequency || null,
    bookingStatus: booking.bookingStatus || "assigned",
    teamName: booking.teams.map((team) => team.title).filter(Boolean).join(", ") || null,
    teamId: firstTeam?.id ?? null,
    customerNotes: booking.customerNotes || null,
    staffNotes: booking.staffNotes || null,
    jobTotalCents: launch27BookingTotalCents(booking),
    hasStripeCard: booking.hasStripeCard ? 1 : 0,
    paymentBrand: booking.paymentBrand || null,
    paymentLast4: booking.paymentLast4 || null,
    missingFromLaunch27At: null,
  };
}

/**
 * Imports one selected business date into the isolated table only.
 * A manual-date caller can preserve, rather than delete, imported rows that are
 * absent from a successful full Launch27 response.
 */
export async function importLaunch27JobsForDate(date: string, options: { markMissing?: boolean; mergeExistingDuplicates?: boolean } = {}): Promise<LeadflowJobImportDay> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const response = await getCompletedBookingsForDate(date, { includeAll: true });
  if (response.error) {
    return { date, fetched: 0, active: 0, created: 0, updated: 0, alreadyPresent: 0, sourceMissing: 0, error: response.error };
  }

  const returnedBookingIds = new Set(response.bookings.map((booking) => booking.id));
  const seenBookingIds = new Set<number>();
  let created = 0;
  let updated = 0;
  let alreadyPresent = 0;
  let active = 0;
  let sourceMissing = 0;
  let protectedNative = 0;
  // Placeholders are only LeadFlow-made rows of Launch27 customers; a native booking's visit is never one.
  const recurringPlaceholders = await db.select().from(leadflowJobs).where(and(
    eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_RECURRENCE),
    isNull(leadflowJobs.launch27BookingId),
    isNull(leadflowJobs.bookingId),
    eq(leadflowJobs.jobDate, date),
  ));
  const consumedPlaceholderIds = new Set<number>();
  const migrated = await loadMigratedLaunch27Registry(db);
  let managedInLeadFlow = 0;

  for (const booking of response.bookings) {
    if (seenBookingIds.has(booking.id)) continue;
    seenBookingIds.add(booking.id);
    const sourceIsActive = isActiveLaunch27Booking(booking);
    if (sourceIsActive) active++;
    const existing = await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId }).from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, booking.id)).limit(1);
    // A visit that belongs to a native LeadFlow booking (e.g. a migrated one) is managed in LeadFlow: never overwrite it.
    if (existing.length > 0 && existing[0].bookingId !== null) { protectedNative++; continue; }
    // A new Launch27 visit of a schedule migrated to LeadFlow (Launch27 keeps it for billing only): LeadFlow has its own visit.
    // A Launch27 visit staff moved into a LeadFlow booking or removed as a duplicate ("Move to LeadFlow"): never imported again.
    if (existing.length === 0 && isHandledLaunch27Copy(migrated, booking.id)) { managedInLeadFlow++; continue; }
    if (existing.length === 0 && migratedScheduleOf(migrated, { phone: booking.phone, address: booking.address, frequency: booking.frequency, service: booking.serviceNames.join(", "), date }) !== null) { managedInLeadFlow++; continue; }
    const { staffNotes, ...jobValues } = launch27BookingToLeadflowJob(booking, date);
    const values = {
      ...jobValues,
      ...(sourceIsActive ? {} : { nextOccurrenceCreatedAt: new Date() }),
    };
    const placeholder = sourceIsActive
      ? findUniqueRecurringPlaceholder(
          recurringPlaceholders.filter((candidate) => !consumedPlaceholderIds.has(candidate.id)),
          values,
        )
      : null;
    if (existing.length > 0) {
      await db.update(leadflowJobs).set(values).where(eq(leadflowJobs.id, existing[0].id));
      await saveLaunch27StaffNotes(db, [{ launch27BookingId: booking.id, staffNotes }]);
      if (placeholder && options.mergeExistingDuplicates) {
        consumedPlaceholderIds.add(placeholder.id);
        await mergeRecurringPlaceholderIntoImportedJob(db, placeholder.id, existing[0].id);
      }
      updated++;
      continue;
    }
    if (placeholder) {
      consumedPlaceholderIds.add(placeholder.id);
      await db.update(leadflowJobs).set(values).where(eq(leadflowJobs.id, placeholder.id));
      await saveLaunch27StaffNotes(db, [{ launch27BookingId: booking.id, staffNotes }]);
      updated++;
      continue;
    }
    try {
      await db.insert(leadflowJobs).values(values);
      created++;
    } catch (error) {
      if (!isDuplicateEntry(error)) throw error;
      const raced = await db.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, booking.id)).limit(1);
      if (raced.length === 0) throw error;
      const [racedOwner] = await db.select({ bookingId: leadflowJobs.bookingId }).from(leadflowJobs).where(eq(leadflowJobs.id, raced[0].id)).limit(1);
      if (racedOwner?.bookingId != null) { protectedNative++; continue; }
      await db.update(leadflowJobs).set(values).where(eq(leadflowJobs.id, raced[0].id));
      if (placeholder && options.mergeExistingDuplicates) {
        consumedPlaceholderIds.add(placeholder.id);
        await mergeRecurringPlaceholderIntoImportedJob(db, placeholder.id, raced[0].id);
      }
      updated++;
    }
    await saveLaunch27StaffNotes(db, [{ launch27BookingId: booking.id, staffNotes }]);
  }

  if (options.markMissing) {
    const importedForDate = await db.select({ id: leadflowJobs.id, launch27BookingId: leadflowJobs.launch27BookingId, bookingStatus: leadflowJobs.bookingStatus })
      .from(leadflowJobs)
      .where(and(eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27), eq(leadflowJobs.jobDate, date), isNull(leadflowJobs.bookingId)));
    for (const job of importedForDate) {
      if (!shouldMarkImportedLaunch27JobMissing(job, returnedBookingIds)) continue;
      await db.update(leadflowJobs).set({ bookingStatus: "missing_from_launch27", missingFromLaunch27At: new Date() }).where(eq(leadflowJobs.id, job.id));
      sourceMissing++;
    }
  }
  return { date, fetched: response.fetched, active, created, updated, alreadyPresent, sourceMissing, protectedNative, managedInLeadFlow, error: null };
}

export async function importNextThirtyDaysOfLaunch27Jobs(now = new Date()): Promise<{
  startDate: string;
  days: LeadflowJobImportDay[];
  totals: { fetched: number; active: number; created: number; updated: number; alreadyPresent: number; sourceMissing: number; errors: number };
}> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");

  const existingImport = await db
    .select({ id: leadflowJobs.id })
    .from(leadflowJobs)
    .where(eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27))
    .limit(1);
  if (existingImport.length > 0) {
    throw new Error("The one-time Launch27 import has already completed. LeadFlow will maintain future recurring jobs from this point.");
  }

  const startDate = getEasternBusinessDate(now);
  const dates = getConsecutiveBusinessDates(startDate);
  const days: LeadflowJobImportDay[] = [];

  for (const date of dates) {
    days.push(await importLaunch27JobsForDate(date, { markMissing: false }));
  }

  return {
    startDate,
    days,
    totals: {
      fetched: days.reduce((total, day) => total + day.fetched, 0),
      active: days.reduce((total, day) => total + day.active, 0),
      created: days.reduce((total, day) => total + day.created, 0),
      updated: days.reduce((total, day) => total + day.updated, 0),
      alreadyPresent: days.reduce((total, day) => total + day.alreadyPresent, 0),
      sourceMissing: days.reduce((total, day) => total + day.sourceMissing, 0),
      errors: days.filter((day) => day.error !== null).length,
    },
  };
}

/**
 * One-time field enrichment for rows imported before team/card fields existed.
 * It never creates or removes a job and deliberately preserves local dates and frequencies.
 */
export async function refreshImportedLaunch27JobDetails(): Promise<{ checked: number; refreshed: number; dateErrors: number }> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const imported = await db.select().from(leadflowJobs).where(and(eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27), isNull(leadflowJobs.bookingId)));
  const jobsByDate = new Map<string, LeadflowJob[]>();
  for (const job of imported) jobsByDate.set(job.jobDate, [...(jobsByDate.get(job.jobDate) ?? []), job]);
  let refreshed = 0;
  let dateErrors = 0;

  for (const [jobDate, jobs] of jobsByDate) {
    const response = await getCompletedBookingsForDate(jobDate, { includeAll: true });
    if (response.error) {
      dateErrors++;
      continue;
    }
    const sourceById = new Map(response.bookings.map((booking) => [booking.id, booking]));
    for (const job of jobs) {
      if (job.launch27BookingId === null) continue;
      const source = sourceById.get(job.launch27BookingId);
      if (!source) continue;
      const firstTeam = source.teams[0] ?? null;
      await db.update(leadflowJobs).set({
        teamName: source.teams.map((team) => team.title).filter(Boolean).join(", ") || null,
        teamId: firstTeam?.id ?? null,
        jobTotalCents: launch27BookingTotalCents(source),
        extras: source.extras.length > 0 ? JSON.stringify(source.extras) : null,
        hasStripeCard: source.hasStripeCard ? 1 : 0,
        paymentBrand: source.paymentBrand || null,
        paymentLast4: source.paymentLast4 || null,
      }).where(eq(leadflowJobs.id, job.id));
      refreshed++;
    }
  }
  return { checked: imported.length, refreshed, dateErrors };
}

type LeadflowJobIdentity = Pick<LeadflowJob, "jobDate" | "customerPhone" | "customerEmail" | "jobAddress" | "serviceName">;

export function isSameLeadflowJobIdentity(current: LeadflowJobIdentity, candidate: LeadflowJobIdentity): boolean {
  return candidate.customerPhone === current.customerPhone
    && candidate.customerEmail === current.customerEmail
    && candidate.jobAddress === current.jobAddress
    && candidate.serviceName === current.serviceName;
}

export function findUniqueRecurringPlaceholder(
  placeholders: readonly LeadflowJob[],
  launch27Visit: LeadflowJobIdentity,
): LeadflowJob | null {
  const matches = placeholders.filter((candidate) => (
    candidate.origin === LEADFLOW_JOB_ORIGIN_RECURRENCE
    && candidate.launch27BookingId === null
    && candidate.jobDate === launch27Visit.jobDate
    && isSameLeadflowJobIdentity(candidate, launch27Visit)
  ));
  return matches.length === 1 ? matches[0] : null;
}

async function mergeRecurringPlaceholderIntoImportedJob(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  placeholderId: number,
  importedJobId: number,
): Promise<"merged" | "skipped_progress_conflict" | "skipped_signoff_conflict"> {
  const [placeholderProgress] = await db.select({ id: cleanerPortalJobProgress.id })
    .from(cleanerPortalJobProgress)
    .where(eq(cleanerPortalJobProgress.leadflowJobId, placeholderId))
    .limit(1);
  const [importedProgress] = await db.select({ id: cleanerPortalJobProgress.id })
    .from(cleanerPortalJobProgress)
    .where(eq(cleanerPortalJobProgress.leadflowJobId, importedJobId))
    .limit(1);
  if (placeholderProgress && importedProgress) return "skipped_progress_conflict";

  const [placeholderSignoff] = await db.select({ id: cleanerPortalJobSignoffs.id })
    .from(cleanerPortalJobSignoffs)
    .where(eq(cleanerPortalJobSignoffs.leadflowJobId, placeholderId))
    .limit(1);
  const [importedSignoff] = await db.select({ id: cleanerPortalJobSignoffs.id })
    .from(cleanerPortalJobSignoffs)
    .where(eq(cleanerPortalJobSignoffs.leadflowJobId, importedJobId))
    .limit(1);
  if (placeholderSignoff && importedSignoff) return "skipped_signoff_conflict";

  await db.transaction(async (tx) => {
    if (placeholderProgress) {
      await tx.update(cleanerPortalJobProgress)
        .set({ leadflowJobId: importedJobId })
        .where(eq(cleanerPortalJobProgress.id, placeholderProgress.id));
    }
    if (placeholderSignoff) {
      await tx.update(cleanerPortalJobSignoffs)
        .set({ leadflowJobId: importedJobId })
        .where(eq(cleanerPortalJobSignoffs.id, placeholderSignoff.id));
    }
    await tx.update(cleanerPortalJobPhotos)
      .set({ leadflowJobId: importedJobId })
      .where(eq(cleanerPortalJobPhotos.leadflowJobId, placeholderId));
    await tx.update(leadflowBookingMessages)
      .set({ leadflowJobId: importedJobId })
      .where(eq(leadflowBookingMessages.leadflowJobId, placeholderId));
    await tx.delete(leadflowJobs).where(eq(leadflowJobs.id, placeholderId));
  });
  return "merged";
}

/** The worker's existing continuation mapping, shared with explicit visit-only rescheduling. */
export function buildRecurringLeadflowJobValues(job: LeadflowJob, nextDate: string, recurringJobTotalCents: number) {
  return {
    origin: LEADFLOW_JOB_ORIGIN_RECURRENCE,
    launch27BookingId: null,
    bookingSeriesId: null,
    bookingId: job.bookingId,
    jobDate: nextDate,
    serviceDateTime: moveServiceDateTimeToBusinessDate(job.serviceDateTime, nextDate),
    customerName: job.customerName,
    customerPhone: job.customerPhone,
    customerEmail: job.customerEmail,
    jobAddress: job.jobAddress,
    serviceName: job.serviceName,
    bedrooms: job.bedrooms,
    bathrooms: job.bathrooms,
    extras: job.extras,
    frequency: job.frequency,
    // Assigned only with a team (owner, 2026-12-10): a next visit without a team is Unassigned, like every other visit.
    bookingStatus: job.teamId == null && !job.teamName ? "unassigned" : "assigned",
    teamName: job.teamName,
    teamId: job.teamId,
    customerNotes: job.customerNotes,
    staffNotes: job.staffNotes,
    jobTotalCents: recurringJobTotalCents,
    hasStripeCard: job.hasStripeCard,
    paymentBrand: job.paymentBrand,
    paymentLast4: job.paymentLast4,
  };
}

export async function runEndOfDayLeadflowJobRecurrence(now = new Date()): Promise<{ checked: number; created: number; skipped: number; errors: number }> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const today = getEasternBusinessDate(now);
  const jobs = await db.select().from(leadflowJobs).where(and(lte(leadflowJobs.jobDate, today), isNull(leadflowJobs.nextOccurrenceCreatedAt)));
  let created = 0;
  let skipped = 0;
  let errors = 0;

  for (const job of jobs) {
    const status = job.bookingStatus.toLowerCase();
    const nextDate = nextRecurringBusinessDate(job.jobDate, job.frequency);
    if (!nextDate || status === "cancelled" || status === "rescheduled") {
      skipped++;
      continue;
    }

    if (job.bookingId !== null) {
      try {
        const outcome = await db.transaction(async (tx) => {
          // Manual amount edits use this same booking-first lock. Acquire it
          // even before the first override exists so insertion cannot race it.
          const [nativeBooking] = await tx.select({
            requestedLocalDate: bookings.requestedLocalDate,
            recurrence: bookings.recurrence,
            firstCleaningTotalCents: bookings.firstCleaningTotalCents,
            futureVisitTotalCents: bookings.futureVisitTotalCents,
            manualAmountOverrides: bookings.manualAmountOverrides,
          }).from(bookings).where(eq(bookings.id, job.bookingId!)).limit(1).for("update");
          const claimResult = await tx.update(leadflowJobs)
            .set({ nextOccurrenceCreatedAt: new Date() })
            .where(and(eq(leadflowJobs.id, job.id), isNull(leadflowJobs.nextOccurrenceCreatedAt)));
          const claim = claimResult as unknown as { affectedRows?: number } | [{ affectedRows?: number }];
          const claimed = Array.isArray(claim) ? claim[0]?.affectedRows : claim.affectedRows;
          if (claimed !== 1) return null;
          const jobsOnNextDate = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, nextDate));
          if (jobsOnNextDate.some((candidate) => candidate.bookingId === job.bookingId)) return "skipped";
          const recurringJobTotalCents = nativeBooking?.manualAmountOverrides != null
            ? effectiveNativeFutureAmount(nativeBooking, nextDate) ?? job.jobTotalCents
            : nativeBooking?.futureVisitTotalCents ?? job.jobTotalCents;
          await tx.insert(leadflowJobs).values(buildRecurringLeadflowJobValues(job, nextDate, recurringJobTotalCents));
          return "created";
        });
        if (outcome === "created") created++;
        if (outcome === "skipped") skipped++;
      } catch (error) {
        errors++;
        await db.update(leadflowJobs).set({ nextOccurrenceCreatedAt: null }).where(eq(leadflowJobs.id, job.id));
        console.error(`[LeadflowJobs] Failed recurrence for job ${job.id}:`, error);
      }
      continue;
    }

    const claimResult = await db.update(leadflowJobs)
      .set({ nextOccurrenceCreatedAt: new Date() })
      .where(and(eq(leadflowJobs.id, job.id), isNull(leadflowJobs.nextOccurrenceCreatedAt)));
    const claim = claimResult as unknown as { affectedRows?: number } | [{ affectedRows?: number }];
    const claimed = Array.isArray(claim) ? claim[0]?.affectedRows : claim.affectedRows;
    if (claimed !== 1) continue;

    try {
      const jobsOnNextDate = await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, nextDate));
      if (jobsOnNextDate.some((candidate) => job.bookingId !== null ? candidate.bookingId === job.bookingId : isSameLeadflowJobIdentity(job, candidate))) {
        skipped++;
        continue;
      }
      const nativeBookingRows = job.bookingId === null
        ? []
        : await db.select({ futureVisitTotalCents: bookings.futureVisitTotalCents }).from(bookings).where(eq(bookings.id, job.bookingId)).limit(1);
      const recurringJobTotalCents = nativeBookingRows[0]?.futureVisitTotalCents ?? job.jobTotalCents;
      await db.insert(leadflowJobs).values(buildRecurringLeadflowJobValues(job, nextDate, recurringJobTotalCents));
      created++;
    } catch (error) {
      errors++;
      await db.update(leadflowJobs).set({ nextOccurrenceCreatedAt: null }).where(eq(leadflowJobs.id, job.id));
      console.error(`[LeadflowJobs] Failed recurrence for job ${job.id}:`, error);
    }
  }
  return { checked: jobs.length, created, skipped, errors };
}
