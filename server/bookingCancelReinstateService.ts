/**
 * Booking CRM cancellation and reinstatement by staff (owner-approved 2026-11-30). Native bookings, original and
 * migrated alike.
 *
 * Cancel (always after the confirmation popup):
 *  - this appointment only: the existing "skip one visit" step (bookingVisitChangeService), for ANY appointment that is
 *    not completed, including the booking's first one. Only that appointment changes; later appointments keep their
 *    dates, prices, frequency, notes and teams. The booking's own date stays as it is (it anchors the first payment).
 *  - this and all future appointments: that appointment and every later one that still takes place, and the recurring
 *    schedule (so no new ones are made). The booking itself reads Cancelled once nothing upcoming is left.
 *  - a one-time booking (or a booking without appointments yet): the booking and its appointments that are not completed.
 *  Past completed appointments are never touched, so payroll and revenue history are unchanged. The AI's own cancellation
 *  (bookingCancellationService) is not used or changed here. Nothing is charged, refunded, released or pre-authorized:
 *  payments that need a person's attention are only flagged.
 *
 * Reinstate restores the same records (never a copy), refuses a second active appointment on a date, and for a schedule
 * restores only the appointments that cancellation took away (never unrelated earlier skips, never completed ones).
 *
 * Every action is recorded in the existing log table (ops_chat_messages, channel "booking_activity"; no structure change)
 * with the signed-in staff member, time, reason and every affected appointment with its previous status.
 */
import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { bookingAssignments, bookings, bookingSeries, cleanerJobs, cleanerPortalJobProgress, leadflowJobs, opsChatMessages, paymentAuthorizations, type LeadflowJob } from "../drizzle/schema";
import { isRecurringBookingFrequency } from "../shared/bookingReschedule";
import { bookingChangeRecords } from "./bookingAppointmentsService";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import { applyVisitChange, planVisitChange } from "./bookingVisitChangeService";
import { COMPLETED_VISIT_MESSAGE, portalCompletedJobIds } from "./completedVisitLock";
import type { getDb } from "./db";
import { buildRecurringLeadflowJobValues, LEADFLOW_JOB_ORIGIN_RECURRENCE, nextRecurringBusinessDate } from "./leadflowJobsService";
import { NATIVE_BOOKING_OPERATIONAL_ORIGIN, nativeBookingCustomerNotes, nativeBookingExtras, nativeBookingFrequency, nativeBookingHasCard, nativeBookingServiceDateTime } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { parseVisitNotes, visitNotesPrefix } from "./visitPaymentNotes";
import { PAST_VISIT_MESSAGE } from "./pastVisitLock";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;
type BookingRow = typeof bookings.$inferSelect;
export type ActivityActor = { id: string; name: string };

export const BOOKING_ACTIVITY_CHANNEL = "booking_activity";
export const BOOKING_ACTIVITY_ACTION = "booking_activity";
const TZ = "America/New_York";
/** Appointments that no longer take place. */
const GONE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27"]);
const status = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();
const takesPlace = (row: { bookingStatus: string }) => !GONE.has(status(row.bookingStatus)) && status(row.bookingStatus) !== "completed";
/** Payment states of the booking that a person should look at when the first appointment or the booking is cancelled. */
const PAYMENT_REVIEW = new Set(["authorized", "authorization_pending", "captured", "paid", "charge_pending", "pending"]);

const affectedSchema = z.object({
  jobId: z.number().int().positive(), date: z.string(), time: z.string().nullable(), previousStatus: z.string(),
  amountCents: z.number().nullable(), teamName: z.string().nullable(),
}).strict();
export const activityRecordSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["cancel_appointment", "skip_appointment", "cancel_schedule", "cancel_booking", "reinstate_appointment", "reinstate_schedule"]),
  bookingId: z.number().int().positive(),
  jobId: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
  by: z.object({ id: z.string(), name: z.string() }).strict(),
  at: z.number().finite(),
  affected: z.array(affectedSchema),
  booking: z.object({ previousStatus: z.string(), newStatus: z.string() }).nullable(),
  series: z.object({ previousStatus: z.string(), newStatus: z.string() }).nullable(),
  /** Created by the change (the next regular appointment kept on schedule, or a new appointment when reinstating). */
  created: z.array(z.object({ jobId: z.number().int().positive(), date: z.string() }).strict()),
  paymentAttention: z.array(z.string()),
  /** Reinstatement: the time ("at") of the cancellation it undid, if any. */
  reinstates: z.number().nullable(),
}).strict();
export type ActivityRecord = z.infer<typeof activityRecordSchema>;

export class CancelReinstateError extends Error {
  constructor(readonly code: "NOT_FOUND" | "CONFLICT" | "BAD_REQUEST", message: string) { super(message); this.name = "CancelReinstateError"; }
}
const fail = (code: CancelReinstateError["code"], message: string): never => { throw new CancelReinstateError(code, message); };
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const localTime = (job: { serviceDateTime: string | null }, booking: { requestedTimeZone: string | null }) =>
  operationalBookingLocalTime(job.serviceDateTime, booking.requestedTimeZone || TZ);
const affectedOf = (job: LeadflowJob, booking: BookingRow) => ({ jobId: job.id, date: job.jobDate, time: localTime(job, booking), previousStatus: job.bookingStatus,
  amountCents: job.jobTotalCents ?? null, teamName: job.teamName ?? null });

async function recordActivity(tx: Q, value: ActivityRecord, body: string) {
  await tx.insert(opsChatMessages).values({ channel: BOOKING_ACTIVITY_CHANNEL, quickAction: BOOKING_ACTIVITY_ACTION, authorName: value.by.name.slice(0, 128),
    authorRole: "office", body: body.slice(0, 500), cardStatus: "resolved", metadata: JSON.stringify(value), lastActivityAt: value.at });
}

/** Every activity record of these bookings, oldest first (matched by text, parsed and checked in code; bounded). */
export async function bookingActivityRecords(q: Q, bookingIds: number[]): Promise<ActivityRecord[]> {
  const ids = Array.from(new Set(bookingIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 500);
  if (!ids.length) return [];
  const patterns = sql.join(ids.map(id => sql`metadata LIKE ${`%"bookingId":${id},%`}`), sql` OR `);
  const rows = rowsOf(await q.execute(sql`SELECT metadata FROM ops_chat_messages
    WHERE channel = ${BOOKING_ACTIVITY_CHANNEL} AND quickAction = ${BOOKING_ACTIVITY_ACTION} AND (${patterns}) ORDER BY id ASC LIMIT 5000`));
  const wanted = new Set(ids);
  return rows.flatMap(row => {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { return []; }
    const parsed = activityRecordSchema.safeParse(value);
    return parsed.success && wanted.has(parsed.data.bookingId) ? [parsed.data] : [];
  });
}

/** Read-only: payments a person should look at when these appointments (or the booking) are cancelled. */
async function paymentAttention(q: Q, booking: BookingRow, jobIds: number[], firstOrWhole: boolean): Promise<string[]> {
  const notes: string[] = [];
  if (firstOrWhole && PAYMENT_REVIEW.has(status(booking.paymentStatus)))
    notes.push(`The booking's payment status is "${booking.paymentStatus}". Review it in Payments; nothing was charged, refunded or released.`);
  if (jobIds.length) {
    const opsRows = await q.select({ id: cleanerJobs.id }).from(cleanerJobs).where(inArray(cleanerJobs.bookingId, jobIds.map(id => -id)));
    if (opsRows.length) {
      const holds = await q.select({ id: paymentAuthorizations.id, status: paymentAuthorizations.status }).from(paymentAuthorizations)
        .where(inArray(paymentAuthorizations.cleanerJobId, opsRows.map(row => row.id)));
      if (holds.some(hold => status(hold.status) === "authorized"))
        notes.push("A card hold exists for a cancelled appointment. Review it in Payments; nothing was released.");
    }
    // Per-appointment card payments (owner-approved 2026-12-02), also when the appointment has no operations copy.
    const visitRows = await q.select({ notes: paymentAuthorizations.notes, status: paymentAuthorizations.status }).from(paymentAuthorizations)
      .where(sql`${paymentAuthorizations.notes} LIKE ${`${visitNotesPrefix(booking.id)}%`}`);
    const wanted = new Set(jobIds);
    const visitStatuses = visitRows.filter(row => wanted.has(parseVisitNotes(row.notes)?.jobId ?? -1)).map(row => status(row.status));
    if (visitStatuses.includes("authorized") && !notes.some(note => note.startsWith("A card hold exists")))
      notes.push("A card hold exists for a cancelled appointment. Release it in the booking's Appointments section; nothing was released.");
    if (visitStatuses.includes("captured"))
      notes.push("A cancelled appointment was already charged to the customer's card. Review it in Payments; nothing was refunded.");
  }
  return notes;
}

async function lockBooking(tx: Tx, bookingId: number) {
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  const jobs = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId)).for("update");
  return { booking, jobs };
}
const isRecurring = (booking: BookingRow, job?: LeadflowJob | null) => booking.recurrence !== "one-time" && (!job || isRecurringBookingFrequency(job.frequency));

// ───────────── Cancel ─────────────

/** What the confirmation popup shows. Read-only. */
export async function cancellationPreview(q: Q, input: { bookingId: number; jobId: number | null; today: string }) {
  const [booking] = await q.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1);
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  const jobs = (await q.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id))).sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
  // A visit the team completed in the portal can't be cancelled (owner, 2026-12-13), so it is not offered.
  const portalCompleted = await portalCompletedJobIds(q, jobs.map(row => row.id));
  const choices = jobs.filter(row => takesPlace(row) && !portalCompleted.has(row.id) && (row.jobDate >= input.today || row.id === input.jobId));
  const job = (input.jobId ? choices.find(row => row.id === input.jobId) : null) ?? choices.find(row => row.jobDate >= input.today) ?? choices[0] ?? null;
  const recurring = isRecurring(booking, job);
  const later = job ? choices.filter(row => row.id !== job.id && row.jobDate >= job.jobDate) : [];
  const firstVisit = job ? job.jobDate === booking.requestedLocalDate : true;
  let started = false;
  if (job) {
    const [progress] = await q.select({ startedAt: cleanerPortalJobProgress.startedAt, jobStatus: cleanerPortalJobProgress.jobStatus })
      .from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1);
    started = Boolean(progress && (progress.startedAt !== null || !["assigned", "new", "not_started"].includes(progress.jobStatus)));
  }
  // A booking whose first appointment has no record yet: that first appointment is offered as is.
  const notYetScheduled = !job && jobs.length === 0;
  const scheduleNext = !recurring ? null
    : job ? (later[0]?.jobDate ?? (job.nextOccurrenceCreatedAt === null ? nextRecurringBusinessDate(job.jobDate, job.frequency) : null))
    : notYetScheduled ? nextRecurringBusinessDate(booking.requestedLocalDate, nativeBookingFrequency(booking.recurrence)) : null;
  return {
    bookingId: booking.id, customerName: booking.customerName, recurrence: booking.recurrence, recurring,
    bookingStatus: booking.status, notYetScheduled,
    /** "This appointment only": the schedule continues; this is its next appointment's date. */
    scheduleNext,
    appointments: choices.map(row => ({ jobId: row.id, date: row.jobDate, time: localTime(row, booking), amountCents: row.jobTotalCents ?? null, teamName: row.teamName ?? null,
      firstVisit: row.jobDate === booking.requestedLocalDate })),
    appointment: job ? { jobId: job.id, date: job.jobDate, time: localTime(job, booking), amountCents: job.jobTotalCents ?? null, teamName: job.teamName ?? null, firstVisit }
      : notYetScheduled ? { jobId: null, date: booking.requestedLocalDate, time: booking.requestedLocalTime ?? null, amountCents: booking.firstCleaningTotalCents ?? null, teamName: null, firstVisit: true }
      : null,
    noAppointments: !job,
    bookingDate: booking.requestedLocalDate, bookingTime: booking.requestedLocalTime, bookingAmountCents: booking.firstCleaningTotalCents,
    laterCount: later.length, started,
    paymentAttention: {
      visit: job ? await paymentAttention(q, booking, [job.id], firstVisit) : await paymentAttention(q, booking, [], notYetScheduled),
      future: await paymentAttention(q, booking, job ? [job.id, ...later.map(row => row.id)] : [], firstVisit || !job),
    },
  };
}

/**
 * Cancel by staff. `scope` "visit": this appointment only (recurring). "future": this and all future appointments and
 * the recurring schedule. A one-time booking (or one without appointments) is cancelled as a whole.
 */
export async function cancelByStaff(tx: Tx, input: { bookingId: number; jobId: number | null; scope: "visit" | "future"; reason: string | null;
  actor: ActivityActor; today: string; skip?: boolean; now?: Date }) {
  const now = input.now ?? new Date();
  const reason = input.reason?.trim() || null;
  const { booking, jobs } = await lockBooking(tx, input.bookingId);
  if (["cancelled", "canceled"].includes(status(booking.status))) fail("BAD_REQUEST", "This booking is already cancelled.");
  const job = input.jobId === null ? null : jobs.find(row => row.id === input.jobId) ?? fail("NOT_FOUND", "That appointment is not part of this booking.");
  if (job && status(job.bookingStatus) === "completed") fail("BAD_REQUEST", "That appointment is completed. Completed appointments are not cancelled.");
  if (job && !takesPlace(job)) fail("BAD_REQUEST", `That appointment is already ${job.bookingStatus}.`);
  // A visit the team completed in the portal is locked like a past visit (owner, 2026-12-13).
  if (job && (await portalCompletedJobIds(tx, [job.id])).size) fail("BAD_REQUEST", COMPLETED_VISIT_MESSAGE);
  // Past visits are locked (owner, 2026-12-10), completed or not.
  if (job && job.jobDate < input.today) fail("BAD_REQUEST", PAST_VISIT_MESSAGE);
  const recurring = isRecurring(booking, job);
  const at = now.getTime();
  const firstVisit = job ? job.jobDate === booking.requestedLocalDate : true;

  if (recurring && input.scope === "visit" && !job) {
    // The first appointment has no record yet (owner, 2026-11-30): it is recorded as cancelled, and the schedule continues
    // with the next regular appointment (unassigned until a team is assigned, like any appointment without a team). The
    // booking's own date, price and payment are not changed. Assigning a team later keeps this (the cancelled first
    // appointment is never re-opened) and puts the team on the next appointment.
    if (jobs.length) fail("BAD_REQUEST", "Choose the appointment to cancel.");
    // Skip works here exactly as Cancel does (owner, 2026-12-10): the first appointment is recorded as skipped.
    if (booking.requestedLocalDate < input.today) fail("BAD_REQUEST", PAST_VISIT_MESSAGE);
    const frequency = nativeBookingFrequency(booking.recurrence);
    const next = nextRecurringBusinessDate(booking.requestedLocalDate, frequency) ?? fail("CONFLICT", "The next recurring date can't be worked out. Nothing was cancelled.");
    const timeZone = booking.requestedTimeZone || TZ;
    const [assignment] = await tx.select({ teamId: bookingAssignments.teamId, teamName: bookingAssignments.teamName }).from(bookingAssignments)
      .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).limit(1);
    const common = { bookingId: booking.id, customerName: booking.customerName, customerPhone: booking.customerPhone, customerEmail: booking.customerEmail,
      jobAddress: booking.address, serviceName: booking.serviceName, bedrooms: booking.bedrooms, bathrooms: booking.bathrooms, extras: nativeBookingExtras(booking),
      frequency, teamId: assignment?.teamId ?? null, teamName: assignment?.teamName ?? null, customerNotes: nativeBookingCustomerNotes(booking),
      hasStripeCard: nativeBookingHasCard(booking.paymentStatus), launch27BookingId: null, bookingSeriesId: null };
    await tx.insert(leadflowJobs).values({ ...common, origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, jobDate: booking.requestedLocalDate, serviceDateTime: nativeBookingServiceDateTime(booking),
      jobTotalCents: booking.firstCleaningTotalCents, bookingStatus: "cancelled", nextOccurrenceCreatedAt: now } as typeof leadflowJobs.$inferInsert);
    await tx.insert(leadflowJobs).values({ ...common, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE, jobDate: next,
      serviceDateTime: new Date(businessLocalDateTimeToUtcMs(next, booking.requestedLocalTime, timeZone)).toISOString(),
      jobTotalCents: booking.futureVisitTotalCents ?? booking.firstCleaningTotalCents, bookingStatus: assignment ? "assigned" : "unassigned" } as typeof leadflowJobs.$inferInsert);
    const rows = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id));
    const first = rows.find(row => row.jobDate === booking.requestedLocalDate), second = rows.find(row => row.jobDate === next);
    if (rows.length !== 2 || !first || !second) throw new Error("The first appointment could not be cancelled exactly once.");
    const record: ActivityRecord = { version: 1, kind: input.skip ? "skip_appointment" : "cancel_appointment", bookingId: booking.id, jobId: first.id, reason, by: input.actor, at,
      affected: [{ ...affectedOf(first, booking), previousStatus: "not yet scheduled" }], booking: null, series: null, created: [{ jobId: second.id, date: next }],
      paymentAttention: await paymentAttention(tx, booking, [], true), reinstates: null };
    await recordActivity(tx, record, `${input.skip ? "Skipped" : "Cancelled"} the ${booking.requestedLocalDate} appointment (first, not yet scheduled); the schedule continues on ${next}${reason ? `: ${reason}` : ""}`);
    return { record, nextVisit: { jobId: second.id, date: next }, scheduleNotice: null };
  }
  if (recurring && input.scope === "visit" && job) {
    // The existing "skip one visit" step: only this appointment; the next regular one is kept (created only if it does
    // not exist yet). Later appointments are not written at all.
    const timeZone = booking.requestedTimeZone || TZ;
    const previousTime = localTime(job, booking) ?? booking.requestedLocalTime;
    const plan = await planVisitChange(tx, { kind: "skip_visit", scope: "visit", booking, job, bookingJobs: jobs, today: input.today, previousTime, timeZone,
      instructions: null, team: null, forUpdate: true });
    if (plan.manual.length) fail("CONFLICT", plan.manual.join(" "));
    const applied = await applyVisitChange(tx, plan, { booking, instructions: null, team: null, actorAgentId: /^[1-9]\d*$/.test(input.actor.id) ? Number(input.actor.id) : null, now });
    const [after] = await tx.select({ bookingStatus: leadflowJobs.bookingStatus }).from(leadflowJobs).where(eq(leadflowJobs.id, job.id));
    if (status(after?.bookingStatus) !== "cancelled") throw new Error("The appointment could not be cancelled.");
    const record: ActivityRecord = { version: 1, kind: input.skip ? "skip_appointment" : "cancel_appointment", bookingId: booking.id, jobId: job.id, reason, by: input.actor, at,
      affected: [affectedOf(job, booking)], booking: null, series: null,
      created: applied.continuationCreated && applied.continuationJobId && plan.continuation ? [{ jobId: applied.continuationJobId, date: plan.continuation.date }] : [],
      paymentAttention: await paymentAttention(tx, booking, [job.id], firstVisit), reinstates: null };
    await recordActivity(tx, record, `${input.skip ? "Skipped" : "Cancelled"} the ${job.jobDate} appointment${reason ? `: ${reason}` : ""}`);
    return { record, nextVisit: plan.continuation ? { jobId: applied.continuationJobId, date: plan.continuation.date } : null, scheduleNotice: plan.scheduleNotice };
  }
  if (input.skip) fail("BAD_REQUEST", "Only an appointment of a recurring booking can be skipped.");

  // This and all future appointments (recurring), or the whole one-time booking. Completed appointments are never touched;
  // past appointments are never touched either (owner, 2026-12-10: past visits are locked, completed or not).
  const from = job?.jobDate ?? input.today;
  // A visit the team already completed in the portal is left as it is too (owner, 2026-12-13).
  const candidates = recurring
    ? jobs.filter(row => takesPlace(row) && row.jobDate >= from && row.jobDate >= input.today)
    : jobs.filter(row => takesPlace(row) && row.jobDate >= input.today);
  const portalCompleted = await portalCompletedJobIds(tx, candidates.map(row => row.id));
  const affected = candidates.filter(row => !portalCompleted.has(row.id));
  for (const row of affected) await tx.update(leadflowJobs).set({ bookingStatus: "cancelled", updatedAt: now })
    .where(and(eq(leadflowJobs.id, row.id), eq(leadflowJobs.bookingStatus, row.bookingStatus)));
  const cancelledIds = new Set(affected.map(row => row.id));
  const series = await tx.select({ id: bookingSeries.id, status: bookingSeries.status }).from(bookingSeries).where(eq(bookingSeries.bookingId, booking.id));
  const seriesBefore = series[0]?.status ?? null;
  if (series.length) await tx.update(bookingSeries).set({ status: "cancelled", updatedAt: now }).where(eq(bookingSeries.bookingId, booking.id));
  // The booking reads Cancelled once nothing upcoming is left (an earlier upcoming appointment keeps it active).
  const stillUpcoming = jobs.some(row => !cancelledIds.has(row.id) && !portalCompleted.has(row.id) && takesPlace(row) && row.jobDate >= input.today);
  const bookingAfter = stillUpcoming ? booking.status : "cancelled";
  if (!stillUpcoming) await tx.update(bookings).set({ status: "cancelled", updatedAt: now }).where(eq(bookings.id, booking.id));
  const kind = recurring ? "cancel_schedule" as const : "cancel_booking" as const;
  const record: ActivityRecord = { version: 1, kind, bookingId: booking.id, jobId: job?.id ?? null, reason, by: input.actor, at,
    affected: affected.map(row => affectedOf(row, booking)),
    booking: { previousStatus: booking.status, newStatus: bookingAfter },
    series: seriesBefore === null ? null : { previousStatus: seriesBefore, newStatus: "cancelled" },
    created: [], paymentAttention: await paymentAttention(tx, booking, affected.map(row => row.id), firstVisit || !stillUpcoming), reinstates: null };
  await recordActivity(tx, record, `${recurring ? `Cancelled the recurring schedule from ${from}` : "Cancelled the booking"} (${affected.length} appointment(s))${reason ? `: ${reason}` : ""}`);
  return { record, nextVisit: null, scheduleNotice: null };
}

// ───────────── Reinstate ─────────────

/** What a cancellation of this booking took away that is still cancelled, for a schedule/booking reinstatement. */
async function scheduleCandidates(q: Q, booking: BookingRow, jobs: LeadflowJob[], today: string) {
  const records = await bookingActivityRecords(q, [booking.id]);
  // The latest whole cancellation that has not been reinstated yet.
  const undone = new Set(records.filter(note => note.reinstates !== null).map(note => note.reinstates));
  const cancellation = [...records].reverse().find(note => (note.kind === "cancel_schedule" || note.kind === "cancel_booking") && !undone.has(note.at)) ?? null;
  const byId = new Map(jobs.map(row => [row.id, row]));
  if (cancellation) {
    const ids = cancellation.affected.map(row => row.jobId).filter(id => {
      const row = byId.get(id);
      // Past appointments stay as they are (owner, 2026-12-10), one-time bookings included.
      return row && status(row.bookingStatus) === "cancelled" && row.jobDate >= today;
    });
    return { cancellation, jobIds: ids, recorded: true };
  }
  // Cancelled before this release (no record of what it took away): its cancelled appointments from today on, except
  // those known to be skipped or cancelled on their own (staff records here, the AI's booking-change records).
  const own = new Set<number>();
  for (const note of records) if (note.kind === "cancel_appointment" || note.kind === "skip_appointment") note.affected.forEach(row => own.add(row.jobId));
  for (const change of await bookingChangeRecords(q as Db, [booking.id])) {
    const visitChange = change.execution?.change;
    if (visitChange?.kind === "skip_visit") visitChange.changedJobIds.forEach(id => own.add(id));
  }
  const ids = jobs.filter(row => status(row.bookingStatus) === "cancelled" && !own.has(row.id) && row.jobDate >= today).map(row => row.id);
  return { cancellation: null, jobIds: ids, recorded: false };
}

/** What the reinstatement popup shows. Read-only. */
export async function reinstatePreview(q: Q, input: { bookingId: number; jobId: number | null; today: string }) {
  const [booking] = await q.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1);
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  const jobs = (await q.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id))).sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
  const series = await q.select({ status: bookingSeries.status }).from(bookingSeries).where(eq(bookingSeries.bookingId, booking.id));
  const bookingCancelled = ["cancelled", "canceled"].includes(status(booking.status));
  const scheduleCancelled = series.some(row => status(row.status) === "cancelled");
  const job = input.jobId ? jobs.find(row => row.id === input.jobId) ?? null : null;
  const [assignment] = await q.select({ teamId: bookingAssignments.teamId, teamName: bookingAssignments.teamName }).from(bookingAssignments)
    .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).limit(1);
  const view = (row: LeadflowJob) => ({ jobId: row.id, date: row.jobDate, time: localTime(row, booking), amountCents: row.jobTotalCents ?? null, teamId: row.teamId ?? null, teamName: row.teamName ?? null });
  // A single appointment: when the booking and its schedule still run (or for a skipped/cancelled appointment the
  // schedule cancellation did not take away).
  const whole = await scheduleCandidates(q, booking, jobs, input.today);
  const wholeIds = new Set(whole.jobIds);
  const single = job && status(job.bookingStatus) === "cancelled" && !bookingCancelled && !(scheduleCancelled && wholeIds.has(job.id));
  if (single && job!.jobDate < input.today) return fail("BAD_REQUEST", `${PAST_VISIT_MESSAGE} Use Book again for a new appointment.`);
  if (single) return { mode: "appointment" as const, customerName: booking.customerName, recurrence: booking.recurrence, appointments: [view(job!)], recorded: true,
    date: job!.jobDate >= input.today ? job!.jobDate : input.today, time: localTime(job!, booking) ?? booking.requestedLocalTime, teamId: job!.teamId ?? assignment?.teamId ?? null, createsAppointment: false };
  if (!bookingCancelled && !scheduleCancelled) return fail("BAD_REQUEST", "Nothing to reinstate: this booking and its appointment are not cancelled.");
  const restore = jobs.filter(row => wholeIds.has(row.id));
  const first = restore[0] ?? null;
  return { mode: "schedule" as const, customerName: booking.customerName, recurrence: booking.recurrence, appointments: restore.map(view), recorded: whole.recorded,
    date: first ? (first.jobDate >= input.today ? first.jobDate : input.today) : (booking.requestedLocalDate >= input.today ? booking.requestedLocalDate : input.today),
    time: first ? localTime(first, booking) ?? booking.requestedLocalTime : booking.requestedLocalTime,
    teamId: first?.teamId ?? assignment?.teamId ?? null, createsAppointment: restore.length === 0 && jobs.length > 0 };
}

/**
 * Reinstate. "appointment": one cancelled/skipped appointment. "schedule": the booking / recurring schedule, with the
 * chosen appointments (from the preview). The date and time apply to the first restored appointment; the team (if
 * changed) to every restored one. Never a second active appointment on a date; completed appointments are never touched.
 */
export async function reinstateByStaff(tx: Tx, input: { bookingId: number; mode: "appointment" | "schedule"; jobIds: number[]; date: string; time: string;
  team: { id: number; name: string } | null; reason: string | null; actor: ActivityActor; today: string; now?: Date }) {
  const now = input.now ?? new Date();
  const { booking, jobs } = await lockBooking(tx, input.bookingId);
  if (input.date < input.today) fail("BAD_REQUEST", "Choose today or a later date.");
  const timeZone = booking.requestedTimeZone || TZ;
  let serviceDateTime: string;
  try { serviceDateTime = new Date(businessLocalDateTimeToUtcMs(input.date, input.time, timeZone)).toISOString(); }
  catch { return fail("BAD_REQUEST", "That time is not valid."); }
  const byId = new Map(jobs.map(row => [row.id, row]));
  const chosen = Array.from(new Set(input.jobIds)).map(id => byId.get(id) ?? fail("NOT_FOUND", "That appointment is not part of this booking."))
    .sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
  for (const row of chosen) if (status(row.bookingStatus) !== "cancelled") fail("CONFLICT", `The ${row.jobDate} appointment is ${row.bookingStatus}, not cancelled. Reload and try again.`);
  // Past appointments are locked (owner, 2026-12-10): never reinstated or moved; Book again makes a new appointment.
  for (const row of chosen) if (row.jobDate < input.today) fail("BAD_REQUEST", `${PAST_VISIT_MESSAGE} Use Book again for a new appointment.`);
  if (input.mode === "appointment" && chosen.length !== 1) fail("BAD_REQUEST", "Choose the appointment to reinstate.");
  let reinstates: number | null = null;
  if (input.mode === "schedule") {
    const whole = await scheduleCandidates(tx, booking, jobs, input.today);
    const allowed = new Set(whole.jobIds);
    for (const row of chosen) if (!allowed.has(row.id)) fail("BAD_REQUEST", `The ${row.jobDate} appointment was not cancelled with this booking and is not reinstated with it.`);
    reinstates = whole.cancellation?.at ?? null;
  } else {
    const records = await bookingActivityRecords(tx, [booking.id]);
    reinstates = [...records].reverse().find(note => (note.kind === "cancel_appointment" || note.kind === "skip_appointment") && note.jobId === chosen[0].id)?.at ?? null;
  }
  // Final dates: the first restored appointment may move to the chosen date and time; the others keep theirs.
  const plan = chosen.map((row, index) => ({ row, date: index === 0 ? input.date : row.jobDate, serviceDateTime: index === 0 ? serviceDateTime : row.serviceDateTime }));
  const planned = new Set(chosen.map(row => row.id));
  const seen = new Set<string>();
  for (const item of plan) {
    if (item.date < input.today) fail("BAD_REQUEST", `The ${item.row.jobDate} appointment is in the past.`);
    if (seen.has(item.date)) fail("CONFLICT", `Two appointments would be on ${item.date}.`);
    seen.add(item.date);
    if (jobs.some(row => !planned.has(row.id) && row.jobDate === item.date && takesPlace(row)))
      fail("CONFLICT", `This booking already has an appointment on ${item.date}. Nothing was reinstated.`);
  }
  const status0 = (row: LeadflowJob) => (input.team ?? (row.teamId ? { id: row.teamId } : null)) ? "assigned" : "unassigned";
  for (const item of plan) {
    const values: Partial<typeof leadflowJobs.$inferInsert> = { bookingStatus: status0(item.row), updatedAt: now };
    if (item.date !== item.row.jobDate || item.serviceDateTime !== item.row.serviceDateTime) { values.jobDate = item.date; values.serviceDateTime = item.serviceDateTime; }
    if (input.team && input.team.id !== item.row.teamId) { values.teamId = input.team.id; values.teamName = input.team.name; }
    await tx.update(leadflowJobs).set(values).where(and(eq(leadflowJobs.id, item.row.id), eq(leadflowJobs.bookingStatus, item.row.bookingStatus)));
  }
  const created: Array<{ jobId: number; date: string }> = [];
  let bookingChange: ActivityRecord["booking"] = null, seriesChange: ActivityRecord["series"] = null;
  if (input.mode === "schedule") {
    // Nothing left to restore (every appointment it took away is in the past): the schedule restarts with ONE new
    // appointment on the chosen date, copied from the latest appointment (the existing recurring-visit builder).
    // (A booking that never had an appointment, e.g. one still waiting for a team, just becomes active again.)
    if (!plan.length && jobs.length) {
      const template = [...jobs].sort((a, b) => b.jobDate.localeCompare(a.jobDate) || b.id - a.id)[0];
      if (jobs.some(row => row.jobDate === input.date && takesPlace(row))) fail("CONFLICT", `This booking already has an appointment on ${input.date}.`);
      const amount = booking.futureVisitTotalCents ?? template.jobTotalCents ?? booking.firstCleaningTotalCents;
      const values = { ...buildRecurringLeadflowJobValues(template, input.date, amount), bookingSeriesId: template.bookingSeriesId, serviceDateTime,
        bookingStatus: input.team || template.teamId ? "assigned" : "unassigned", ...(input.team ? { teamId: input.team.id, teamName: input.team.name } : {}),
        ...(isRecurring(booking) ? {} : { origin: template.origin }) };
      await tx.insert(leadflowJobs).values(values);
      const [inserted] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(and(eq(leadflowJobs.bookingId, booking.id), eq(leadflowJobs.jobDate, input.date)))
        .orderBy(sql`id DESC`).limit(1);
      if (!inserted) throw new Error("The appointment could not be created.");
      created.push({ jobId: inserted.id, date: input.date });
    }
    const records = await bookingActivityRecords(tx, [booking.id]);
    const cancellation = reinstates === null ? null : records.find(note => note.at === reinstates) ?? null;
    if (["cancelled", "canceled"].includes(status(booking.status))) {
      const back = cancellation?.booking?.previousStatus && !["cancelled", "canceled"].includes(status(cancellation.booking.previousStatus)) ? cancellation.booking.previousStatus : "confirmed";
      await tx.update(bookings).set({ status: back, updatedAt: now }).where(eq(bookings.id, booking.id));
      bookingChange = { previousStatus: booking.status, newStatus: back };
    }
    const series = await tx.select({ status: bookingSeries.status }).from(bookingSeries).where(eq(bookingSeries.bookingId, booking.id));
    if (series.some(row => status(row.status) === "cancelled")) {
      const back = cancellation?.series?.previousStatus && status(cancellation.series.previousStatus) !== "cancelled" ? cancellation.series.previousStatus : "intent_pending";
      await tx.update(bookingSeries).set({ status: back, updatedAt: now }).where(eq(bookingSeries.bookingId, booking.id));
      seriesChange = { previousStatus: series[0].status, newStatus: back };
    }
    if (input.team) {
      // A changed team becomes the booking's team too (the same assignment record the CRM's team change writes).
      const [current] = await tx.select({ teamId: bookingAssignments.teamId }).from(bookingAssignments)
        .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).limit(1);
      if (current?.teamId !== input.team.id) {
        await tx.update(bookingAssignments).set({ status: "unassigned", unassignedAt: now, updatedAt: now })
          .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned")));
        await tx.insert(bookingAssignments).values({ bookingId: booking.id, teamId: input.team.id, teamName: input.team.name, status: "assigned",
          assignedByAgentId: /^[1-9]\d*$/.test(input.actor.id) ? Number(input.actor.id) : null, assignedAt: now, createdAt: now, updatedAt: now });
        await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, booking.id));
      }
    }
  }
  const record: ActivityRecord = { version: 1, kind: input.mode === "appointment" ? "reinstate_appointment" : "reinstate_schedule", bookingId: booking.id,
    jobId: chosen[0]?.id ?? created[0]?.jobId ?? null, reason: input.reason?.trim() || null, by: input.actor, at: now.getTime(),
    affected: chosen.map(row => affectedOf(row, booking)), booking: bookingChange, series: seriesChange, created, paymentAttention: [], reinstates };
  await recordActivity(tx, record, `Reinstated ${input.mode === "appointment" ? `the ${chosen[0].jobDate} appointment` : `the booking (${chosen.length + created.length} appointment(s))`}${input.date !== chosen[0]?.jobDate ? ` on ${input.date}` : ""}`);
  return { record, dates: [...plan.map(item => item.date), ...created.map(row => row.date)] };
}

// ───────────── Cancelled tab ─────────────

export type CancelledItemType = "one_time_booking" | "recurring_schedule" | "appointment" | "skipped_appointment";
export interface CancelledItem {
  key: string; type: CancelledItemType; bookingId: number; jobId: number | null; customerName: string; publicBookingNumber: string;
  date: string | null; time: string | null; amountCents: number | null; recurrence: string; appointmentCount: number;
  reason: string | null; by: string | null; at: number | null; paymentAttention: string[]; migrated: boolean;
}

/** Cancelled one-time bookings, cancelled recurring schedules, and cancelled or skipped single appointments of native
 * bookings, from `from` on (by appointment date). Read-only. */
export async function cancelledItems(q: Q, input: { from: string; limit?: number }): Promise<CancelledItem[]> {
  const limit = Math.min(Math.max(input.limit ?? 300, 1), 500);
  const visitRows = await q.select().from(leadflowJobs).where(and(isNotNull(leadflowJobs.bookingId), inArray(leadflowJobs.bookingStatus, ["cancelled", "canceled"]), gte(leadflowJobs.jobDate, input.from)))
    .limit(3000);
  const cancelledBookings = await q.select().from(bookings).where(and(inArray(bookings.status, ["cancelled", "canceled"]), gte(bookings.requestedLocalDate, input.from))).limit(1000);
  const bookingIds = Array.from(new Set([...visitRows.map(row => row.bookingId!), ...cancelledBookings.map(row => row.id)]));
  if (!bookingIds.length) return [];
  const allBookings = await q.select().from(bookings).where(inArray(bookings.id, bookingIds));
  const bookingOf = new Map(allBookings.map(row => [row.id, row]));
  const series = await q.select({ bookingId: bookingSeries.bookingId, status: bookingSeries.status }).from(bookingSeries).where(inArray(bookingSeries.bookingId, bookingIds));
  const scheduleCancelled = new Set(series.filter(row => status(row.status) === "cancelled").map(row => row.bookingId));
  const records = await bookingActivityRecords(q, bookingIds);
  const aiRecords = await bookingChangeRecords(q as Db, bookingIds);
  const undone = new Set(records.filter(note => note.reinstates !== null).map(note => note.reinstates));
  const items: CancelledItem[] = [];
  const covered = new Set<number>();
  const base = (booking: BookingRow) => ({ bookingId: booking.id, customerName: booking.customerName, publicBookingNumber: booking.publicBookingNumber, recurrence: booking.recurrence,
    migrated: booking.source === "launch27_migration" });
  // Whole cancellations (staff, recorded) whose appointments are still cancelled.
  for (const note of [...records].reverse()) {
    if ((note.kind !== "cancel_schedule" && note.kind !== "cancel_booking") || undone.has(note.at)) continue;
    const booking = bookingOf.get(note.bookingId);
    if (!booking) continue;
    const stillCancelled = note.affected.filter(row => visitRows.some(visit => visit.id === row.jobId));
    const bookingStillCancelled = ["cancelled", "canceled"].includes(status(booking.status)) || scheduleCancelled.has(booking.id);
    if (!bookingStillCancelled || items.some(item => item.bookingId === booking.id && (item.type === "recurring_schedule" || item.type === "one_time_booking"))) continue;
    note.affected.forEach(row => covered.add(row.jobId));
    const first = note.affected[0] ?? null;
    items.push({ key: `${note.kind}:${note.bookingId}:${note.at}`, type: note.kind === "cancel_schedule" ? "recurring_schedule" : "one_time_booking", ...base(booking),
      jobId: first?.jobId ?? null, date: first?.date ?? booking.requestedLocalDate, time: first?.time ?? booking.requestedLocalTime, amountCents: first?.amountCents ?? booking.firstCleaningTotalCents,
      appointmentCount: stillCancelled.length, reason: note.reason, by: note.by.name, at: note.at, paymentAttention: note.paymentAttention });
  }
  // Cancelled bookings without a staff record (before this release, or by the AI).
  for (const booking of allBookings) {
    const whole = ["cancelled", "canceled"].includes(status(booking.status)) || scheduleCancelled.has(booking.id);
    if (!whole || items.some(item => item.bookingId === booking.id && (item.type === "recurring_schedule" || item.type === "one_time_booking"))) continue;
    const ai = aiRecords.find(record => record.execution?.bookingId === booking.id && record.request.type === "cancel_visit" && !record.execution?.change);
    const own = new Set<number>();
    for (const note of records) if ((note.kind === "cancel_appointment" || note.kind === "skip_appointment") && !undone.has(note.at)) note.affected.forEach(row => own.add(row.jobId));
    const visits = visitRows.filter(row => row.bookingId === booking.id && !own.has(row.id)).sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
    visits.forEach(row => covered.add(row.id));
    const first = visits[0] ?? null;
    if (!first && booking.requestedLocalDate < input.from) continue;
    const recurring = isRecurring(booking);
    items.push({ key: `booking:${booking.id}`, type: recurring ? "recurring_schedule" : "one_time_booking", ...base(booking), jobId: first?.id ?? null,
      date: first?.jobDate ?? booking.requestedLocalDate, time: first ? localTime(first, booking) : booking.requestedLocalTime,
      amountCents: first?.jobTotalCents ?? booking.firstCleaningTotalCents, appointmentCount: visits.length,
      reason: ai?.request.evidenceQuote ? `AI booking change: "${ai.request.evidenceQuote}"` : null, by: ai?.execution?.by.name ?? null, at: ai?.execution?.at ?? null, paymentAttention: [] });
  }
  // Single appointments cancelled or skipped on their own.
  for (const visit of visitRows) {
    if (covered.has(visit.id)) continue;
    const booking = bookingOf.get(visit.bookingId!);
    if (!booking) continue;
    const note = [...records].reverse().find(row => (row.kind === "cancel_appointment" || row.kind === "skip_appointment") && row.jobId === visit.id && !undone.has(row.at));
    const ai = aiRecords.find(record => record.execution?.change?.kind === "skip_visit" && record.execution.change.changedJobIds.includes(visit.id));
    items.push({ key: `visit:${visit.id}`, type: note?.kind === "skip_appointment" || (!note && ai) ? "skipped_appointment" : "appointment", ...base(booking), jobId: visit.id,
      date: visit.jobDate, time: localTime(visit, booking), amountCents: visit.jobTotalCents ?? null, appointmentCount: 1,
      reason: note?.reason ?? (ai?.request.evidenceQuote ? `AI booking change: "${ai.request.evidenceQuote}"` : null),
      by: note?.by.name ?? ai?.execution?.by.name ?? null, at: note?.at ?? ai?.execution?.at ?? null, paymentAttention: note?.paymentAttention ?? [] });
  }
  return items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || (b.date ?? "").localeCompare(a.date ?? "")).slice(0, limit);
}

/** Staff cancel/skip/reinstate records as appointment changes (Booking CRM's Appointments list). */
export function activityChangesByJob(records: ActivityRecord[]): Map<number, Array<{ kind: string; label: string; at: number; by: string; verified: boolean }>> {
  const byJob = new Map<number, Array<{ kind: string; label: string; at: number; by: string; verified: boolean }>>();
  const label: Record<ActivityRecord["kind"], string> = { cancel_appointment: "Cancelled (this appointment)", skip_appointment: "Skipped", cancel_schedule: "Cancelled with all future appointments",
    cancel_booking: "Booking cancelled", reinstate_appointment: "Reinstated", reinstate_schedule: "Reinstated with the booking" };
  for (const note of records) {
    const text = `${label[note.kind]}${note.reason ? `: ${note.reason}` : ""}`;
    const kind = note.kind === "skip_appointment" ? "skip_visit" : note.kind.startsWith("cancel") ? "staff_cancel" : "staff_reinstate";
    for (const row of [...note.affected, ...note.created]) byJob.set(row.jobId, [...(byJob.get(row.jobId) ?? []), { kind, label: text, at: note.at, by: note.by.name, verified: true }]);
  }
  return byJob;
}

/** The existing "Skip this visit" button (unchanged): after it succeeded, who skipped which appointment and when. Record only. */
export async function recordStaffSkip(db: Db, input: { bookingId: number; jobId: number; actor: ActivityActor;
  result: { skippedJobId: number; skippedDate: string; nextVisitDate: string | null; nextVisitJobId: number | null } }) {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1);
  const [job] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1);
  if (!booking || !job) return;
  await recordActivity(db, { version: 1, kind: "skip_appointment", bookingId: booking.id, jobId: job.id, reason: null, by: input.actor, at: Date.now(),
    affected: [{ ...affectedOf(job, booking), previousStatus: job.teamId ? "assigned" : "unassigned" }], booking: null, series: null, created: [], paymentAttention: [], reinstates: null },
    `Skipped the ${job.jobDate} appointment`);
}
