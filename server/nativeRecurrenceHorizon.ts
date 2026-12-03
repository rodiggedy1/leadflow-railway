/**
 * Rolling native recurrence (owner-approved 2026-11-30): keeps every active recurring NATIVE booking filled with visits
 * up to 90 days ahead, so LeadFlow, not Launch27, owns recurring schedules.
 *
 * - Off until the owner turns it on (app setting "nativeRecurrenceHorizon", default "false"); the nightly run and the
 *   admin "Run now" both check it.
 * - Native bookings only (visits linked to a booking). Launch27-imported rows and the old end-of-day worker are untouched.
 * - One booking at a time, under the same booking-first lock as manual amount edits and the visit-change workflow.
 * - It continues each schedule from its last visit (the one visit that has not yet created its next one), exactly as the
 *   existing skip / "move only this visit" continuations do. So it never recreates a skipped, cancelled or moved visit on
 *   its original date: a date that already has any visit of the booking is never filled again, and dates are never
 *   recomputed from an anchor.
 * - It stops (and reports) instead of guessing: a cancelled, one-time or ended booking; no visit yet (no team); not
 *   exactly one last visit; another booking's visit for the same customer and address on the date.
 * - New visits copy the last visit's team, instructions, extras and time (the existing continuation rule) and take the
 *   price the existing rules give that date (manual amounts first). Completed visits, payments and payroll are never
 *   written; nothing is sent.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { appSettings, bookingSeries, bookings, cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, leadflowBookingMessages, leadflowJobPayrollAdjustments, leadflowJobs, opsChatMessages, type LeadflowJob } from "../drizzle/schema";
import { effectiveNativeVisitAmount } from "../shared/nativeBookingManualAmounts";
import { nativeBookingFrequency } from "./bookingLifecycleService";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import type { getDb } from "./db";
import { buildRecurringLeadflowJobValues, getEasternBusinessDate, getRecurringInterval, isSameLeadflowJobIdentity, nextRecurringBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const NATIVE_RECURRENCE_HORIZON_DAYS = 90;
export const NATIVE_RECURRENCE_SETTING = "nativeRecurrenceHorizon";
export const NATIVE_RECURRENCE_LAST_RUN_SETTING = "nativeRecurrenceHorizonLastRun";
export const NATIVE_RECURRENCE_CHANNEL = "native_recurrence";
// "completed" is NOT an end: the team portal marks the whole booking completed after each signed-off visit, so a
// recurring booking reads "completed" between visits (cleanerPortalSignoffRouter).
const ENDED_BOOKING = new Set(["cancelled", "canceled", "expired"]);
/** A visit that can carry the schedule on (completed visits can: the schedule continues after them). */
const CARRIES_SCHEDULE = (job: LeadflowJob) => !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(job.bookingStatus.trim().toLowerCase());
const MAX_NEW_PER_BOOKING = 120; // 90 days of the shortest cadence (weekly) is 13; a hard stop against any loop

export interface BookingHorizonResult { bookingId: number; created: Array<{ jobId: number; date: string }>; stopped: string | null }
export interface HorizonRunSummary {
  at: number; today: string; horizonEnd: string; by: string;
  bookingsChecked: number; bookingsExtended: number; visitsCreated: number; createdJobIds: number[]; errors: number;
  stopped: Array<{ bookingId: number; publicBookingNumber: string; reason: string }>;
}

export const addBusinessDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export async function nativeRecurrenceEnabled(db: Db): Promise<boolean> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, NATIVE_RECURRENCE_SETTING)).limit(1);
  return row?.value === "true";
}

function affected(result: unknown): number {
  const value = result as { affectedRows?: number } | [{ affectedRows?: number }];
  return Number((Array.isArray(value) ? value[0]?.affectedRows : value.affectedRows) ?? 0);
}

/** One booking, inside the caller's transaction. Never writes anything but this booking's new visits and the claims. */
export async function extendBookingHorizon(tx: Tx, bookingId: number, today: string, horizonEnd: string, now = new Date()): Promise<BookingHorizonResult> {
  const result: BookingHorizonResult = { bookingId, created: [], stopped: null };
  const stop = (reason: string) => { result.stopped = reason; return result; };
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
  if (!booking) return stop("booking not found");
  if (booking.recurrence === "one-time") return stop("not recurring");
  if (ENDED_BOOKING.has(booking.status.trim().toLowerCase())) return stop(`booking is ${booking.status}`);
  const series = await tx.select({ status: bookingSeries.status }).from(bookingSeries).where(eq(bookingSeries.bookingId, bookingId));
  if (series.some(row => row.status.trim().toLowerCase() === "cancelled")) return stop("recurring schedule was ended");
  const frequency = nativeBookingFrequency(booking.recurrence);
  if (!getRecurringInterval(frequency)) return stop(`unsupported frequency ${booking.recurrence}`);
  const rows = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).for("update");
  if (!rows.length) return stop("no visit yet (no team assigned)");
  const tails = rows.filter(row => row.nextOccurrenceCreatedAt === null && CARRIES_SCHEDULE(row));
  if (tails.length !== 1) return stop(tails.length ? `${tails.length} visits are each waiting to create the next visit` : "no visit to continue the schedule from");

  const timeZone = booking.requestedTimeZone || "America/New_York";
  let claimable: LeadflowJob | null = tails[0];       // the visit whose next visit is decided next
  let template: LeadflowJob = tails[0];                // team, instructions, extras and time are copied from here
  let cursor = tails[0].jobDate;
  const claim = async (row: LeadflowJob) => {
    const done = await tx.update(leadflowJobs).set({ nextOccurrenceCreatedAt: now })
      .where(and(eq(leadflowJobs.id, row.id), isNull(leadflowJobs.nextOccurrenceCreatedAt)));
    if (affected(done) !== 1) throw new Error(`Visit ${row.id} was claimed by another run.`);
  };
  for (let guard = 0; guard < MAX_NEW_PER_BOOKING; guard++) {
    const next = nextRecurringBusinessDate(cursor, frequency);
    if (!next || next > horizonEnd) break;
    const sameDay = rows.filter(row => row.jobDate === next);
    if (sameDay.length) {
      // A visit of this booking already exists on that date (an earlier continuation, a visit moved there, or a skipped /
      // cancelled visit). Never add a second one, and never revive a skipped or cancelled one.
      // A skipped/cancelled date stays skipped; the schedule simply carries on after it.
      const carrier = sameDay.filter(row => CARRIES_SCHEDULE(row) && row.nextOccurrenceCreatedAt === null);
      if (claimable) { await claim(claimable); claimable = null; }
      if (carrier.length === 1) { claimable = carrier[0]; template = carrier[0]; }
      cursor = next;
      continue;
    }
    const sameCustomer = (await tx.select().from(leadflowJobs).where(and(eq(leadflowJobs.jobDate, next), ne(leadflowJobs.bookingId, bookingId))))
      .concat(await tx.select().from(leadflowJobs).where(and(eq(leadflowJobs.jobDate, next), isNull(leadflowJobs.bookingId))))
      .filter(row => CARRIES_SCHEDULE(row) && isSameLeadflowJobIdentity(template, row));
    if (sameCustomer.length) return stop(`another visit for this customer and address already exists on ${next}`);
    const time = operationalBookingLocalTime(template.serviceDateTime, timeZone) ?? booking.requestedLocalTime;
    const amount = booking.manualAmountOverrides != null
      ? effectiveNativeVisitAmount(booking, next, { firstVisit: false })
      : booking.futureVisitTotalCents ?? template.jobTotalCents;
    const values = {
      ...buildRecurringLeadflowJobValues(template, next, amount),
      bookingSeriesId: template.bookingSeriesId,
      frequency,
      // A visit with a team is never Unassigned (owner, 2026-12-03): the new visit has the same team as the one it continues.
      bookingStatus: template.bookingStatus.trim().toLowerCase() === "unassigned" && template.teamId == null ? "unassigned" : "assigned",
      serviceDateTime: new Date(businessLocalDateTimeToUtcMs(next, time, timeZone)).toISOString(),
    };
    if (claimable) { await claim(claimable); claimable = null; }
    await tx.insert(leadflowJobs).values(values);
    const [inserted] = await tx.select().from(leadflowJobs).where(and(eq(leadflowJobs.bookingId, bookingId), eq(leadflowJobs.jobDate, next)));
    if (!inserted) throw new Error(`The visit on ${next} could not be created.`);
    rows.push(inserted);
    result.created.push({ jobId: inserted.id, date: next });
    claimable = inserted; template = inserted; cursor = next;
  }
  return result;
}

/** Every active recurring native booking (or just the given ones), each in its own transaction. */
export async function extendNativeRecurrenceHorizon(db: Db, options: { today?: string; horizonDays?: number; bookingIds?: number[]; by?: string } = {}): Promise<HorizonRunSummary> {
  const today = options.today ?? getEasternBusinessDate();
  const horizonEnd = addBusinessDays(today, options.horizonDays ?? NATIVE_RECURRENCE_HORIZON_DAYS);
  const where = and(ne(bookings.recurrence, "one-time"), sql`LOWER(${bookings.status}) NOT IN ('cancelled', 'canceled', 'expired')`,
    options.bookingIds ? inArray(bookings.id, options.bookingIds.length ? options.bookingIds : [0]) : undefined);
  const candidates = await db.select({ id: bookings.id, publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(where).orderBy(bookings.id);
  const summary: HorizonRunSummary = { at: Date.now(), today, horizonEnd, by: options.by ?? "nightly", bookingsChecked: candidates.length,
    bookingsExtended: 0, visitsCreated: 0, createdJobIds: [], errors: 0, stopped: [] };
  for (const candidate of candidates) {
    try {
      const outcome = await db.transaction(tx => extendBookingHorizon(tx, candidate.id, today, horizonEnd));
      if (outcome.created.length) { summary.bookingsExtended++; summary.visitsCreated += outcome.created.length; summary.createdJobIds.push(...outcome.created.map(row => row.jobId)); }
      if (outcome.stopped && outcome.stopped !== "no visit yet (no team assigned)")
        summary.stopped.push({ bookingId: candidate.id, publicBookingNumber: candidate.publicBookingNumber, reason: outcome.stopped });
    } catch (error) {
      summary.errors++;
      summary.stopped.push({ bookingId: candidate.id, publicBookingNumber: candidate.publicBookingNumber, reason: `error: ${(error as Error).message}` });
      console.error(`[NativeRecurrence] Booking ${candidate.id} failed:`, error);
    }
  }
  return summary;
}

/** Runs only when switched on. Records the run (the visits it created are listed for an exact undo) and the last-run summary. */
export async function runNativeRecurrenceIfEnabled(db: Db, by: string): Promise<HorizonRunSummary | null> {
  if (!await nativeRecurrenceEnabled(db)) return null;
  const summary = await extendNativeRecurrenceHorizon(db, { by });
  // Team portals (owner, 2026-12-02): new visits show up at once, like every other job change.
  if (summary.visitsCreated > 0) {
    try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh hint only */ }
  }
  await db.insert(opsChatMessages).values({ channel: NATIVE_RECURRENCE_CHANNEL, quickAction: "native_recurrence_run", authorName: "LeadFlow", authorRole: "system",
    body: `Recurring visits created: ${summary.visitsCreated}`, cardStatus: "resolved", metadata: JSON.stringify(summary), lastActivityAt: Date.now() });
  const last = JSON.stringify({ ...summary, createdJobIds: undefined, stopped: summary.stopped.slice(0, 50), stoppedCount: summary.stopped.length });
  await db.update(appSettings).set({ value: last }).where(eq(appSettings.key, NATIVE_RECURRENCE_LAST_RUN_SETTING));
  console.log(`[NativeRecurrence] ${by}: ${summary.bookingsChecked} bookings checked, ${summary.visitsCreated} visits created, ${summary.stopped.length} stopped, ${summary.errors} errors.`);
  return summary;
}

const SCHEDULED = ["assigned", "unassigned"];
const isScheduled = (row: LeadflowJob) => SCHEDULED.includes(row.bookingStatus.trim().toLowerCase());
/** The next visit that has not happened yet (today counts): the one a frequency change keeps exactly as it is. */
const pickNextVisit = (rows: LeadflowJob[], today: string) =>
  rows.filter(row => row.jobDate >= today && isScheduled(row)).sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id)[0] ?? null;
export async function nextScheduledVisit(tx: Tx, bookingId: number, today = getEasternBusinessDate()): Promise<LeadflowJob | null> {
  return pickNextVisit(await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)), today);
}

/**
 * Frequency change on a recurring booking (owner, 2026-11-30):
 * - The next scheduled visit stays exactly as it was before the save: date, time, team, instructions and price (`anchor`,
 *   read before the save, gives back its price after the booking-wide update). It is the anchor of the new schedule.
 * - The not-yet-happened visits AFTER it (still assigned/unassigned, no team-portal progress, sign-off, photo, message or
 *   payroll adjustment) are replaced on the new frequency, counted from the anchor; they take the booking's normal price
 *   for the new frequency (fixed amounts of migrated bookings stay fixed). Completed and skipped/cancelled visits are
 *   never touched; any later visit with team activity blocks the change. With no upcoming visit, the latest visit anchors.
 * - The replacement runs only while recurring visits are switched on; otherwise the visits stay where they are (as before).
 */
export async function replaceFutureVisitsForNewFrequency(tx: Tx, bookingId: number, anchor: Pick<LeadflowJob, "id" | "jobTotalCents"> | null = null,
  today = getEasternBusinessDate()): Promise<{ removed: number; created: number } | null> {
  if (anchor) await tx.update(leadflowJobs).set({ jobTotalCents: anchor.jobTotalCents })
    .where(and(eq(leadflowJobs.id, anchor.id), eq(leadflowJobs.bookingId, bookingId), inArray(leadflowJobs.bookingStatus, SCHEDULED)));
  const [setting] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, NATIVE_RECURRENCE_SETTING)).limit(1);
  if (setting?.value !== "true") return null;
  const rows = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).for("update");
  const next = pickNextVisit(rows, today);
  const after = next ? next.jobDate : today;
  const future = rows.filter(row => row.jobDate > after && row.origin === "leadflow_recurrence" && isScheduled(row));
  if (future.length) {
    const ids = future.map(row => row.id);
    // One query at a time on the transaction's single connection.
    const busy = new Set<number>();
    for (const row of await tx.select({ id: cleanerPortalJobProgress.leadflowJobId }).from(cleanerPortalJobProgress).where(inArray(cleanerPortalJobProgress.leadflowJobId, ids))) busy.add(row.id);
    for (const row of await tx.select({ id: cleanerPortalJobSignoffs.leadflowJobId }).from(cleanerPortalJobSignoffs).where(inArray(cleanerPortalJobSignoffs.leadflowJobId, ids))) busy.add(row.id);
    for (const row of await tx.select({ id: cleanerPortalJobPhotos.leadflowJobId }).from(cleanerPortalJobPhotos).where(inArray(cleanerPortalJobPhotos.leadflowJobId, ids))) busy.add(row.id);
    for (const row of await tx.select({ id: leadflowBookingMessages.leadflowJobId }).from(leadflowBookingMessages).where(inArray(leadflowBookingMessages.leadflowJobId, ids))) busy.add(row.id);
    for (const row of await tx.select({ id: leadflowJobPayrollAdjustments.leadflowJobId }).from(leadflowJobPayrollAdjustments).where(inArray(leadflowJobPayrollAdjustments.leadflowJobId, ids))) busy.add(row.id);
    if (busy.size) {
      const dates = future.filter(row => busy.has(row.id)).map(row => row.jobDate).sort().join(", ");
      throw new TRPCError({ code: "BAD_REQUEST", message: `The team already has activity on the visit(s) of ${dates}. Change those visits first, then change the frequency.` });
    }
    await tx.delete(leadflowJobs).where(inArray(leadflowJobs.id, ids));
  }
  // The kept next visit (or, without one, the latest remaining visit) continues the schedule on the new frequency.
  const remaining = rows.filter(row => !future.some(gone => gone.id === row.id) && CARRIES_SCHEDULE(row))
    .sort((a, b) => (next && a.id === next.id ? -1 : next && b.id === next.id ? 1 : 0) || b.jobDate.localeCompare(a.jobDate) || b.id - a.id);
  if (remaining.length) {
    await tx.update(leadflowJobs).set({ nextOccurrenceCreatedAt: null }).where(eq(leadflowJobs.id, remaining[0].id));
    for (const row of remaining.slice(1).filter(row => row.nextOccurrenceCreatedAt === null))
      await tx.update(leadflowJobs).set({ nextOccurrenceCreatedAt: new Date() }).where(eq(leadflowJobs.id, row.id));
  }
  const extended = await extendBookingHorizon(tx, bookingId, today, addBusinessDays(today, NATIVE_RECURRENCE_HORIZON_DAYS));
  return { removed: future.length, created: extended.created.length };
}
