/**
 * Phase 2 / Phase A booking changes (owner-approved 2026-11-29): skip one recurring visit, add cleaning instructions,
 * reassign the cleaning team. Native LeadFlow visits only; called by the existing booking-change workflow
 * (server/instinct/claudeBookingActions.ts) inside its execution transaction.
 *
 * Rules, enforced here and re-checked by readBackVisitChange():
 * - Only the chosen visit, and (scope "future") later visits that are still active and not started, are written.
 *   Completed, cancelled, past and started visits are never written, and neither are prices, payments, the booking's
 *   status/dates/recurrence or the series. A fingerprint of everything that must not change is checked afterwards.
 * - The legacy whole-booking projection (syncNativeBookingOperationalProjection), which rewrites completed visits of a
 *   running series (see bookingHistoricalVisits.localdb.test.ts), is never called.
 * - "This appointment only" and "skip" keep the recurring cadence: the original next visit is established first, from
 *   the unchanged visit (same team, notes, time and the price the recurrence worker would use), and the chosen visit
 *   claims its next occurrence, so the end-of-day worker never copies the one-off change forward or creates a second
 *   next visit. This is the same rule the existing "Move only this visit" reschedule follows.
 * - A skip always goes through (owner, 2026-12-29). When no next visit can be added (the customer already has a cleaning that
 *   day from another booking, or the schedule has no next visit), nothing is added and `scheduleNotice` tells staff.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerPortalJobProgress, leadflowJobs, type LeadflowJob } from "../drizzle/schema";
import { isRecurringBookingFrequency } from "../shared/bookingReschedule";
import { effectiveNativeVisitAmount } from "../shared/nativeBookingManualAmounts";
import type { getDb } from "./db";
import { buildRecurringLeadflowJobValues, getRecurringInterval, isSameLeadflowJobIdentity, nextRecurringBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { COMPLETED_VISIT_MESSAGE, portalCompletedJobIds } from "./completedVisitLock";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;
type BookingRow = typeof bookings.$inferSelect;

export type VisitChangeKind = "skip_visit" | "update_instructions" | "reassign_team";
export const VISIT_CHANGE_KINDS: ReadonlySet<string> = new Set<VisitChangeKind>(["skip_visit", "update_instructions", "reassign_team"]);
export const isVisitChangeKind = (type: string): type is VisitChangeKind => VISIT_CHANGE_KINDS.has(type);

const INACTIVE = new Set(["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"]);
const NOT_STARTED = new Set(["assigned", "new", "not_started"]);
export const visitActive = (job: Pick<LeadflowJob, "bookingStatus">) => !INACTIVE.has(job.bookingStatus.trim().toLowerCase());
/** Still on the calendar (completed included): the same rule the nightly schedule job uses. */
const onCalendar = (job: Pick<LeadflowJob, "bookingStatus">) => visitActive(job) || job.bookingStatus.trim().toLowerCase() === "completed";
const MAX_SKIPPED_DATES = 120; // the nightly schedule job's own hard stop
const longDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${date}T12:00:00.000Z`));
/** Staff only, never sent to a customer. */
export const SCHEDULE_NOTICE = /^(This customer already has a cleaning on|This booking has no next appointment)/;
const NO_NEXT_APPOINTMENT = "This booking has no next appointment on the schedule now.";
const alreadyHasCleaning = (date: string) => `This customer already has a cleaning on ${longDate(date)} from another booking, so LeadFlow does not add a second one. They may have two schedules. If that other cleaning is cancelled, this booking has no next appointment.`;
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** New instructions are added below the existing ones; nothing is ever deleted. */
export const appendInstructions = (existing: string | null, text: string) => existing?.trim() ? `${existing.trimEnd()}\n${text}` : text;

export interface VisitChangeInput {
  kind: VisitChangeKind; scope: "visit" | "future";
  booking: BookingRow; job: LeadflowJob; bookingJobs: LeadflowJob[];
  today: string; previousTime: string; timeZone: string;
  instructions: string | null; team: { id: number; name: string } | null;
  forUpdate: boolean;
}
export interface VisitChangePlan {
  manual: string[]; warnings: string[];
  kind: VisitChangeKind; scope: "visit" | "future"; recurring: boolean;
  /** Scope "future" (or a one-time booking, whose only visit is the booking): the booking's own record changes too. */
  wholeBooking: boolean;
  changed: LeadflowJob[];
  continuation: { date: string; time: string; existingJobId: number | null; values: typeof leadflowJobs.$inferInsert | null } | null;
  claimSelected: boolean;
  /** Skip only: why no next visit is added. Staff see it; the skip itself still goes through. */
  scheduleNotice: string | null;
  protectedIds: number[];
}

/** Read-only plan with the rows the caller already locked. Never writes. */
export async function planVisitChange(q: Q, input: VisitChangeInput): Promise<VisitChangePlan> {
  const { kind, booking, job, bookingJobs, today } = input;
  const manual: string[] = [], warnings: string[] = [];
  const recurring = booking.recurrence !== "one-time" && isRecurringBookingFrequency(job.frequency);
  const scope = kind === "skip_visit" || !recurring ? "visit" : input.scope;
  const wholeBooking = kind !== "skip_visit" && (scope === "future" || !recurring);
  const later = scope === "future" ? bookingJobs.filter(row => row.id !== job.id && row.jobDate > job.jobDate && row.jobDate >= today && visitActive(row)) : [];
  const changed = [job, ...later];
  // A visit the team completed in the portal is locked (owner, 2026-12-13): no skip, cancel or team change. Instructions stay allowed.
  if (kind !== "update_instructions" && (await portalCompletedJobIds(q, [job.id])).size) manual.push(COMPLETED_VISIT_MESSAGE);
  if (later.length) {
    const progress = await q.select({ leadflowJobId: cleanerPortalJobProgress.leadflowJobId, jobStatus: cleanerPortalJobProgress.jobStatus, startedAt: cleanerPortalJobProgress.startedAt })
      .from(cleanerPortalJobProgress).where(inArray(cleanerPortalJobProgress.leadflowJobId, later.map(row => row.id)));
    if (progress.some(row => row.startedAt !== null || !NOT_STARTED.has(row.jobStatus))) manual.push("A later visit has already started. Handle it manually.");
  }

  let continuation: VisitChangePlan["continuation"] = null;
  let claimSelected = false;
  let scheduleNotice: string | null = null;
  const skipping = kind === "skip_visit";
  if (recurring && scope === "visit") {
    if (job.nextOccurrenceCreatedAt !== null) {
      // The next visit was already created from this one: it must exist, and it is left exactly as it is.
      const established = bookingJobs.filter(row => row.id !== job.id && row.jobDate > job.jobDate && visitActive(row)
        && getRecurringInterval(row.frequency) === getRecurringInterval(job.frequency)).sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
      if (!established.length && skipping) scheduleNotice = NO_NEXT_APPOINTMENT;
      else if (!established.length) manual.push("This visit's next recurring visit can't be found. Handle it manually.");
      else continuation = { date: established[0].jobDate, time: input.previousTime, existingJobId: established[0].id, values: null };
    } else {
      claimSelected = true;
      let date = nextRecurringBusinessDate(job.jobDate, job.frequency);
      // Skip: a date of this booking that was itself skipped or cancelled stays that way, and the schedule carries on
      // after it (as in the nightly schedule job).
      for (let guard = 0; skipping && date && guard < MAX_SKIPPED_DATES; guard++) {
        const sameDay = bookingJobs.filter(row => row.id !== job.id && row.jobDate === date);
        if (!sameDay.length || sameDay.some(visitActive)) break;
        date = nextRecurringBusinessDate(date, job.frequency);
      }
      if (!date && skipping) scheduleNotice = NO_NEXT_APPOINTMENT;
      else if (!date) manual.push("The next recurring visit date can't be worked out. Handle it manually.");
      else {
        // An active visit on that date wins over a cancelled/skipped one left there (owner, 2026-12-17).
        const onNextDate = bookingJobs.filter(row => row.id !== job.id && row.jobDate === date);
        const activeOnNextDate = onNextDate.filter(visitActive);
        const sameBooking = activeOnNextDate.length ? activeOnNextDate : onNextDate;
        if (sameBooking.length > 1 && !(skipping && activeOnNextDate.length)) manual.push("More than one visit already exists on the next recurring date. Handle it manually.");
        else if (sameBooking.length === 1 && !visitActive(sameBooking[0])) manual.push("The next recurring visit is not active. Handle it manually.");
        else if (sameBooking.length) continuation = { date, time: input.previousTime, existingJobId: sameBooking[0].id, values: null };
        else {
          const onDate = q.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, date));
          const others = (input.forUpdate ? await onDate.for("update") : await onDate)
            .filter(row => row.bookingId !== booking.id && onCalendar(row) && isSameLeadflowJobIdentity(job, row));
          if (others.length && !skipping) manual.push(`Another visit for this customer and address already exists on ${date}. Handle it manually.`);
          if (others.length && skipping) scheduleNotice = alreadyHasCleaning(date);
          else {
            // The same price the end-of-day recurrence worker / "Move only this visit" would give that visit.
            const amount = booking.manualAmountOverrides != null
              ? effectiveNativeVisitAmount(booking, date, { firstVisit: false })
              : booking.futureVisitTotalCents ?? job.jobTotalCents;
            let serviceDateTime: string | null = null;
            try { serviceDateTime = new Date(businessLocalDateTimeToUtcMs(date, input.previousTime, input.timeZone)).toISOString(); }
            catch { manual.push("The next recurring visit time is not a valid local time."); }
            continuation = { date, time: input.previousTime, existingJobId: null,
              // Assigned exactly when it has a team (owner, 2026-12-10), from the shared next-visit values.
              values: { ...buildRecurringLeadflowJobValues(job, date, amount), bookingSeriesId: job.bookingSeriesId, serviceDateTime } };
          }
        }
      }
    }
  }
  // An existing next visit is not written, so it is protected like every other visit this change does not write.
  const touched = new Set(changed.map(row => row.id));
  return { manual, warnings, kind, scope, recurring, wholeBooking, changed, continuation, claimSelected, scheduleNotice,
    protectedIds: bookingJobs.filter(row => !touched.has(row.id)).map(row => row.id).sort((a, b) => a - b) };
}

/** Everything that must not change: the booking's money, status, dates and recurrence, its series, and every visit
 * this change does not write (completed, cancelled, past, other dates, an existing next visit). */
export async function protectedFingerprint(q: Q, bookingId: number, protectedIds: number[]): Promise<string> {
  const [booking] = await q.select({ status: bookings.status, paymentStatus: bookings.paymentStatus, recurrence: bookings.recurrence,
    requestedLocalDate: bookings.requestedLocalDate, requestedLocalTime: bookings.requestedLocalTime, firstCleaningTotalCents: bookings.firstCleaningTotalCents,
    futureVisitTotalCents: bookings.futureVisitTotalCents, manualAmountOverrides: bookings.manualAmountOverrides }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  const series = await q.select({ id: bookingSeries.id, status: bookingSeries.status, frequency: bookingSeries.frequency, anchorLocalDate: bookingSeries.anchorLocalDate,
    firstCleaningTotalCents: bookingSeries.firstCleaningTotalCents, futureVisitTotalCents: bookingSeries.futureVisitTotalCents })
    .from(bookingSeries).where(eq(bookingSeries.bookingId, bookingId));
  const rows = protectedIds.length ? await q.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime,
    bookingStatus: leadflowJobs.bookingStatus, teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName, customerNotes: leadflowJobs.customerNotes,
    jobTotalCents: leadflowJobs.jobTotalCents, extras: leadflowJobs.extras, frequency: leadflowJobs.frequency,
    jobAddress: leadflowJobs.jobAddress, hasStripeCard: leadflowJobs.hasStripeCard }).from(leadflowJobs).where(inArray(leadflowJobs.id, protectedIds)) : [];
  return sha({ booking: booking ?? null, series: [...series].sort((a, b) => a.id - b.id), rows: [...rows].sort((a, b) => a.id - b.id) });
}

/** Writes, inside the caller's transaction. Returns the next visit's id (existing or newly created). */
export async function applyVisitChange(tx: Tx, plan: VisitChangePlan, input: {
  booking: BookingRow; instructions: string | null; team: { id: number; name: string } | null; actorAgentId: number | null; now: Date;
}): Promise<{ continuationJobId: number | null; continuationCreated: boolean }> {
  const { now } = input, selected = plan.changed[0];
  const guard = (row: LeadflowJob) => and(eq(leadflowJobs.id, row.id), eq(leadflowJobs.bookingStatus, row.bookingStatus));
  if (plan.kind === "skip_visit") {
    // Without a next visit the skipped one keeps its place at the end of the schedule, so reinstating it carries the schedule on.
    await tx.update(leadflowJobs).set({ bookingStatus: "cancelled", ...(selected.nextOccurrenceCreatedAt === null && plan.continuation ? { nextOccurrenceCreatedAt: now } : {}), updatedAt: now })
      .where(guard(selected));
  } else {
    for (const row of plan.changed) {
      const values: Partial<typeof leadflowJobs.$inferInsert> = { updatedAt: now };
      if (plan.kind === "update_instructions") values.customerNotes = appendInstructions(row.customerNotes, input.instructions!);
      else {
        values.teamId = input.team!.id; values.teamName = input.team!.name;
        if (row.bookingStatus.trim().toLowerCase() === "unassigned") values.bookingStatus = "assigned";
      }
      if (row.id === selected.id && plan.claimSelected) values.nextOccurrenceCreatedAt = now;
      await tx.update(leadflowJobs).set(values).where(guard(row));
    }
  }
  let continuationJobId = plan.continuation?.existingJobId ?? null;
  const continuationCreated = Boolean(plan.continuation?.values);
  if (plan.continuation?.values) {
    await tx.insert(leadflowJobs).values(plan.continuation.values);
    const created = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs)
      .where(and(eq(leadflowJobs.bookingId, input.booking.id), eq(leadflowJobs.jobDate, plan.continuation.date)));
    if (created.length !== 1) throw new Error("The next recurring visit could not be created exactly once.");
    continuationJobId = created[0].id;
  }
  if (plan.wholeBooking && plan.kind === "update_instructions") {
    await tx.update(bookings).set({ companyNotes: appendInstructions(input.booking.companyNotes, input.instructions!), updatedAt: now }).where(eq(bookings.id, input.booking.id));
  }
  if (plan.wholeBooking && plan.kind === "reassign_team") {
    // The same assignment record bookings.assignTeam writes, WITHOUT its whole-booking projection.
    await tx.update(bookingAssignments).set({ status: "unassigned", unassignedAt: now, updatedAt: now })
      .where(and(eq(bookingAssignments.bookingId, input.booking.id), eq(bookingAssignments.status, "assigned")));
    await tx.insert(bookingAssignments).values({ bookingId: input.booking.id, teamId: input.team!.id, teamName: input.team!.name, status: "assigned",
      assignedByAgentId: input.actorAgentId, assignedAt: now, createdAt: now, updatedAt: now });
    await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, input.booking.id));
  }
  return { continuationJobId, continuationCreated };
}

export interface StoredVisitChange {
  kind: VisitChangeKind; scope: "visit" | "future"; wholeBooking: boolean; changedJobIds: number[];
  instructions: string | null; team: { id: number; name: string } | null;
  original: { teamId: number | null; teamName: string | null; notesSha: string };
  continuation: { jobId: number; date: string; time: string | null; created: boolean } | null;
  protectedJobIds: number[]; protectedFingerprint: string;
}
export const notesSha = (notes: string | null) => sha(notes ?? null);

/** Exact re-read after commit. Every check must pass; anything else is "not verified" with the reason. */
export async function readBackVisitChange(q: Q, bookingId: number, change: StoredVisitChange): Promise<{ ok: boolean; explanation: string }> {
  const problems: string[] = [];
  if (await protectedFingerprint(q, bookingId, change.protectedJobIds) !== change.protectedFingerprint)
    problems.push("a visit, price, payment status or booking detail that must not change was changed");
  const rows = await q.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
  const byId = new Map(rows.map(row => [row.id, row]));
  const [selectedId] = change.changedJobIds;
  for (const id of change.changedJobIds) {
    const row = byId.get(id);
    if (!row) { problems.push(`visit #${id} is missing`); continue; }
    if (change.kind === "skip_visit") {
      if (row.bookingStatus.trim().toLowerCase() !== "cancelled") problems.push(`skipped visit ${row.jobDate} is ${row.bookingStatus}`);
    } else if (!visitActive(row)) problems.push(`visit ${row.jobDate} is ${row.bookingStatus}`);
    else if (change.kind === "update_instructions" && !(row.customerNotes ?? "").includes(change.instructions!)) problems.push(`visit ${row.jobDate} is missing the instructions`);
    else if (change.kind === "reassign_team" && (row.teamId !== change.team!.id || row.teamName !== change.team!.name)) problems.push(`visit ${row.jobDate} has team ${row.teamName ?? "none"}`);
  }
  const selected = byId.get(selectedId);
  if (change.continuation) {
    const next = byId.get(change.continuation.jobId);
    if (selected && selected.nextOccurrenceCreatedAt === null) problems.push("the chosen visit could still create a second next visit");
    if (!next || !visitActive(next) || next.jobDate !== change.continuation.date) problems.push(`the next recurring visit on ${change.continuation.date} is missing or inactive`);
    const sameDay = rows.filter(row => row.jobDate === change.continuation!.date && visitActive(row));
    if (sameDay.length !== 1 && (change.kind !== "skip_visit" || change.continuation.created)) problems.push(`${sameDay.length} active visits on ${change.continuation.date} (expected exactly 1)`);
    if (next && change.continuation.created && (next.teamId !== change.original.teamId || notesSha(next.customerNotes) !== change.original.notesSha))
      problems.push("the next recurring visit did not keep the original team and instructions");
  }
  if (change.wholeBooking) {
    if (change.kind === "update_instructions") {
      const [booking] = await q.select({ companyNotes: bookings.companyNotes }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
      if (!(booking?.companyNotes ?? "").includes(change.instructions!)) problems.push("the booking's instructions for future visits were not saved");
    }
    if (change.kind === "reassign_team") {
      const current = await q.select({ teamId: bookingAssignments.teamId }).from(bookingAssignments)
        .where(and(eq(bookingAssignments.bookingId, bookingId), eq(bookingAssignments.status, "assigned")));
      if (current.length !== 1 || current[0].teamId !== change.team!.id) problems.push("the booking's team for future visits was not saved");
    }
  }
  if (problems.length) return { ok: false, explanation: `Not verified: ${problems.join("; ")}.` };
  const what = change.kind === "skip_visit" ? (change.continuation ? `The visit is skipped and the next visit is on ${change.continuation.date}` : "The visit is skipped and no next visit was added")
    : change.kind === "update_instructions" ? `The instructions are on ${change.changedJobIds.length} visit(s)` : `${change.team!.name} is on ${change.changedJobIds.length} visit(s)`;
  return { ok: true, explanation: `${what}; completed visits, prices and payments are unchanged.` };
}
