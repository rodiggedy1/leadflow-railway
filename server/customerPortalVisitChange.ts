/**
 * My Home: the customer moves, skips or cancels a cleaning themselves (owner-approved 2026-12-26: "my home's reschedule
 * should move it right away unless it's the same day").
 *
 * - Only cleanings booked in LeadFlow (a visit linked to a LeadFlow booking) change straight away. A cleaning on the day
 *   itself, or in the past, never changes here ("please text us"). Cleanings that exist only in Launch27 keep the existing
 *   request (staff make the change).
 * - Move: only this cleaning moves (the regular schedule stays), with the same steps the AI and the Booking CRM use.
 * - Skip (recurring) / Cancel (one-time): the Booking CRM's own cancel step ("Cancel with confirmation"), so it shows in the
 *   Cancelled tab and the booking's history, and staff can reinstate it. Nothing is charged or refunded here.
 * - The office gets the usual Command Chat card and office text, saying what changed.
 */
import { and, eq, sql } from "drizzle-orm";
import { bookings, customerPortalAccounts, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { isRecurringBookingFrequency } from "../shared/bookingReschedule";
import { addDays, longDate, portalMoveTime, PORTAL_ARRIVAL_WINDOWS, type PortalArrivalWindowId } from "../shared/customerReminderCalendar";
import { formatCustomerPortalLateRescheduleFee, isCustomerPortalRescheduleWithin24Hours } from "../shared/customerPortalScheduleRequest";
import { getCustomerPortalBusinessDate } from "../shared/customerPortalLiveStatus";
import { extractUSDigits } from "./utils/phone";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type CustomerPortalAccount = typeof customerPortalAccounts.$inferSelect;
const INACTIVE = ["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"];
const CLOSED_BOOKING = ["cancelled", "canceled", "expired"];
const TIME_ZONE = "America/New_York";
/** How far ahead My Home's calendar goes (the same range as its reschedule popup). */
export const PORTAL_MOVE_MAX_DAYS = 56;

export class PortalVisitChangeError extends Error {
  constructor(readonly code: "NOT_FOUND" | "SAME_DAY" | "REQUEST_ONLY" | "BAD_REQUEST", message: string) { super(message); this.name = "PortalVisitChangeError"; }
}
const fail = (code: PortalVisitChangeError["code"], message: string): never => { throw new PortalVisitChangeError(code, message); };
export const SAME_DAY_MESSAGE = "Your cleaning is today. To make a change now, please text us at 202-888-5362.";

/** What My Home may do with this cleaning: change it now, ask the office (Launch27-only), or "text us" (on the day). */
export type PortalVisitMode = "instant" | "request" | "same_day";
export function portalVisitMode(input: { jobDate: string; today: string; native: boolean }): PortalVisitMode {
  // Cleanings that exist only in the old booking system keep the existing request to the office, whatever the day.
  if (!input.native) return "request";
  return input.jobDate <= input.today ? "same_day" : "instant";
}

const localTime = (value: string | null, timeZone = TIME_ZONE) => {
  if (!value || !Number.isFinite(new Date(value).getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
};

/** The signed-in customer's own cleaning (matched by phone, as the rest of My Home does), with its LeadFlow booking. */
export async function portalVisit(db: Db, account: Pick<CustomerPortalAccount, "customerPhone">, jobId: number, today = getCustomerPortalBusinessDate()) {
  const digits = extractUSDigits(account.customerPhone);
  if (!digits) fail("NOT_FOUND", "We couldn't find that cleaning.");
  const [job] = await db.select().from(leadflowJobs).where(and(eq(leadflowJobs.id, jobId),
    sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${digits}`)).limit(1);
  if (!job || INACTIVE.includes(job.bookingStatus.trim().toLowerCase())) fail("NOT_FOUND", "We couldn't find that cleaning. It may have changed already.");
  const [booking] = job!.bookingId ? await db.select().from(bookings).where(eq(bookings.id, job!.bookingId)).limit(1) : [];
  if (booking && CLOSED_BOOKING.includes(booking.status.trim().toLowerCase())) fail("NOT_FOUND", "We couldn't find that cleaning. It may have changed already.");
  const recurring = booking ? booking.recurrence !== "one-time" && isRecurringBookingFrequency(job!.frequency) : isRecurringBookingFrequency(job!.frequency);
  const time = localTime(job!.serviceDateTime, booking?.requestedTimeZone || TIME_ZONE);
  return { job: job!, booking: booking ?? null, recurring, time, mode: portalVisitMode({ jobDate: job!.jobDate, today, native: Boolean(booking) }) };
}

const actorOf = (account: Pick<CustomerPortalAccount, "id" | "customerName">) => ({ id: `portal:${account.id}`, name: `${account.customerName || "Customer"} (My Home)` });
const clock = (time: string | null) => {
  if (!time) return null;
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

/** Move ONE cleaning to a new day and arrival window (not the same day). */
export async function moveVisitFromPortal(db: Db, account: Pick<CustomerPortalAccount, "id" | "customerName" | "customerPhone">,
  input: { jobId: number; newDate: string; window: PortalArrivalWindowId }, today = getCustomerPortalBusinessDate()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.newDate) || input.newDate <= today || input.newDate > addDays(today, PORTAL_MOVE_MAX_DAYS))
    fail("BAD_REQUEST", "Please pick a day from tomorrow on.");
  if (!(input.window in PORTAL_ARRIVAL_WINDOWS)) fail("BAD_REQUEST", "Please pick an arrival time.");
  const visit = await portalVisit(db, account, input.jobId, today);
  if (visit.mode === "same_day") fail("SAME_DAY", SAME_DAY_MESSAGE);
  if (visit.mode === "request") fail("REQUEST_ONLY", "This cleaning can only be changed by our office.");
  const { job, booking } = visit;
  const timeZone = booking!.requestedTimeZone || TIME_ZONE;
  const previousTime = visit.time ?? booking!.requestedLocalTime;
  const newTime = portalMoveTime(input.window, previousTime);
  if (input.newDate === job.jobDate && newTime === previousTime) fail("BAD_REQUEST", "That's already the time of your cleaning.");
  const lateReschedule = isCustomerPortalRescheduleWithin24Hours({ scheduledAt: job.serviceDateTime, scheduledDate: job.jobDate });
  const activity = await import("./bookingActivityService");
  await db.transaction(async tx => {
    const before = await activity.snapshotBooking(tx, booking!.id);
    if (job.jobDate === booking!.requestedLocalDate) {
      const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
      await updateCanonicalBookingDetails(tx, { bookingId: booking!.id, requestedLocalDate: input.newDate, requestedLocalTime: newTime, rescheduleMode: "visit" });
    } else {
      const { rescheduleOperationalBooking } = await import("./bookingRescheduleService");
      await rescheduleOperationalBooking(tx, { jobId: job.id, previousLocalDate: job.jobDate, previousLocalTime: previousTime,
        requestedLocalDate: input.newDate, requestedLocalTime: newTime, requestedTimeZone: timeZone, mode: "visit" });
    }
    await activity.recordBookingChangeSafely(tx, { bookingId: booking!.id, source: "customer_portal", scope: "visit", jobId: job.id,
      actor: { type: "customer", ...actorOf(account) }, before, after: await activity.snapshotBooking(tx, booking!.id) });
  });
  await refreshAfterChange(job.id, booking!.id);
  const from = `${longDate(job.jobDate)}${previousTime ? `, ${clock(previousTime)}` : ""}`;
  const to = `${longDate(input.newDate)}, ${clock(newTime)}`;
  await tellOffice(db, account, { kind: "moved", jobId: job.id, bookingId: booking!.id,
    card: { from: { date: job.jobDate, time: previousTime ?? null }, to: { date: input.newDate, time: newTime }, next: null, service: job.serviceName || "Home cleaning",
      address: job.jobAddress || null, team: job.teamName || null, reason: null, oneTime: !visit.recurring, payment: false, lateFee: lateReschedule }, lines: [
    `Moved: ${from} → ${to}`, `Service: ${job.serviceName || "Home cleaning"}`, job.jobAddress ? `Address: ${job.jobAddress}` : null,
    job.teamName ? `Team: ${job.teamName}. Please check the team is free on the new day.` : "No team yet on the new day.",
    visit.recurring ? "Only this cleaning moved; the regular schedule is unchanged." : null,
    lateReschedule ? `Fee warning: ${formatCustomerPortalLateRescheduleFee()} late reschedule fee was shown to the customer. Not charged.` : null] });
  return { jobId: job.id, newDate: input.newDate, newTime, lateReschedule };
}

/** Skip ONE cleaning of a recurring schedule, or cancel a one-time cleaning (not the same day). */
export async function skipOrCancelVisitFromPortal(db: Db, account: Pick<CustomerPortalAccount, "id" | "customerName" | "customerPhone">,
  input: { jobId: number; reason: string | null }, today = getCustomerPortalBusinessDate()) {
  const visit = await portalVisit(db, account, input.jobId, today);
  if (visit.mode === "same_day") fail("SAME_DAY", SAME_DAY_MESSAGE);
  if (visit.mode === "request") fail("REQUEST_ONLY", "This cleaning can only be changed by our office.");
  const { job, booking, recurring } = visit;
  const reason = input.reason?.trim().slice(0, 200) || null;
  const { cancelByStaff, CancelReinstateError } = await import("./bookingCancelReinstateService");
  let result;
  try {
    result = await db.transaction(tx => cancelByStaff(tx, { bookingId: booking!.id, jobId: job.id, scope: "visit", reason: reason ? `Customer: ${reason}` : "Customer, in My Home",
      actor: actorOf(account), today, skip: recurring }));
  } catch (error) {
    if (error instanceof CancelReinstateError) fail("BAD_REQUEST", error.message);
    throw error;
  }
  await refreshAfterChange(job.id, booking!.id);
  const next = result.nextVisit?.date ?? null;
  await tellOffice(db, account, { kind: recurring ? "skipped" : "cancelled", jobId: job.id, bookingId: booking!.id,
    card: { from: { date: job.jobDate, time: visit.time ?? null }, to: null, next: recurring ? next : null, service: job.serviceName || "Home cleaning",
      address: job.jobAddress || null, team: job.teamName || null, reason, oneTime: !recurring, payment: Boolean(result.record.paymentAttention?.length), lateFee: false }, lines: [
    `${recurring ? "Skipped" : "Cancelled"}: ${longDate(job.jobDate)}${visit.time ? `, ${clock(visit.time)}` : ""}`,
    `Service: ${job.serviceName || "Home cleaning"}`, job.jobAddress ? `Address: ${job.jobAddress}` : null, job.teamName ? `Team: ${job.teamName}` : null,
    reason ? `Reason: ${reason}` : null, recurring ? (next ? `The regular schedule continues; next cleaning ${longDate(next)}.` : result.scheduleNotice ?? "The regular schedule continues.") : "This was a one-time cleaning.",
    result.record.paymentAttention?.length ? "Payment needs a look (see the booking's Cancelled tab)." : null] });
  return { jobId: job.id, skipped: recurring, nextVisitDate: next };
}

async function refreshAfterChange(jobId: number, bookingId: number) {
  try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
  try { await (await import("./nativeOperationsRefresh")).refreshNativeOperations({ visitIds: [jobId], bookingIds: [bookingId] }, "My Home change", { upcomingOnly: true }); }
  catch (error) { console.error("[CustomerPortalVisitChange] field jobs refresh failed", error); }
}

/** What the board's change card shows (dates as YYYY-MM-DD, times as HH:MM). */
export type VisitChangeCard = { from: { date: string; time: string | null }; to: { date: string; time: string | null } | null; next: string | null;
  service: string; address: string | null; team: string | null; reason: string | null; oneTime: boolean; payment: boolean; lateFee: boolean };

const OFFICE_SMS = "+12028885362";
const TITLE = { moved: "Customer moved their cleaning in My Home", skipped: "Customer skipped a cleaning in My Home", cancelled: "Customer cancelled their cleaning in My Home" } as const;
/** The office's Command Chat card and office text (as for every My Home request), saying what changed. Never throws. */
async function tellOffice(db: Db, account: Pick<CustomerPortalAccount, "customerName" | "customerPhone">,
  input: { kind: keyof typeof TITLE; jobId: number; bookingId: number; card?: VisitChangeCard; lines: Array<string | null> }) {
  const body = [TITLE[input.kind], `${account.customerName} · ${account.customerPhone}`, ...input.lines].filter((line): line is string => Boolean(line)).join("\n");
  try {
    // `card`: the same facts as the lines, as data, for the board's change card (owner-approved demo 2026-12-30). The office text is unchanged.
    await db.insert(opsChatMessages).values({ channel: "command", cleanerJobId: null, authorName: "Customer Portal", authorRole: "system", body,
      quickAction: "customer_portal_visit_changed", metadata: JSON.stringify({ change: input.kind, jobId: input.jobId, bookingId: input.bookingId, customerName: account.customerName,
        ...(input.card ? { card: { ...input.card, phone: account.customerPhone || null } } : {}) }) });
    (await import("./sseBroadcast")).broadcastOpsUpdate("new_message", { channel: "command" });
  } catch (error) { console.error("[CustomerPortalVisitChange] Command Chat card failed:", error); }
  try {
    const sent = await (await import("./openphone")).sendSms({ to: OFFICE_SMS, content: body });
    if (!sent.success) console.error("[CustomerPortalVisitChange] office text failed:", sent.error);
  } catch (error) { console.error("[CustomerPortalVisitChange] office text failed:", error); }
}
