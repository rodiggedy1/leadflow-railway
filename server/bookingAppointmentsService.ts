/**
 * Booking CRM appointments (owner-approved 2026-11-29). READ-ONLY.
 *
 * A native booking's appointments are its leadflow_jobs rows: the same records the Day Board reads, and the only
 * records booking changes (reschedule, cancel, skip, instructions, team) write. Booking CRM shows them directly, so
 * both screens always show the same date, time, team, instructions and status. Nothing is copied or synchronised.
 * The booking-change records (ops_chat_messages, channel instinct_booking_action) are read only to explain what
 * changed a visit, e.g. to tell a skipped visit from a cancelled one. Nothing here writes.
 */
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { leadflowJobs, type LeadflowJob } from "../drizzle/schema";
import { bookingActionRecordSchema, type BookingActionRecord } from "../shared/claudeBookingActions";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type AppointmentState = "scheduled" | "past" | "completed" | "skipped" | "cancelled" | "rescheduled";
export interface AppointmentChange { kind: string; label: string; at: number; by: string; verified: boolean }
export interface BookingAppointment {
  jobId: number; bookingId: number; date: string; time: string | null; state: AppointmentState; status: string;
  teamId: number | null; teamName: string | null; instructions: string | null; amountCents: number | null;
  /** The appointment's own extras (IDs). */
  extras: string[];
  /** The booking's own (first) appointment: the one the booking's date, time and payment refer to. */
  bookingVisit: boolean;
  changes: AppointmentChange[];
}

const KIND_LABEL: Record<string, string> = {
  reschedule_visit: "Rescheduled", cancel_visit: "Cancelled", skip_visit: "Skipped",
  update_instructions: "Instructions added", reassign_team: "Team reassigned",
};
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};

/** Executed booking changes of these bookings. Matched by text on the stored record (never by parsing JSON in SQL,
 * so an unrelated row can never make the query fail), then parsed and checked in code. Bounded. */
export async function bookingChangeRecords(db: Db, bookingIds: number[]): Promise<BookingActionRecord[]> {
  const ids = Array.from(new Set(bookingIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 300);
  if (!ids.length) return [];
  const patterns = sql.join(ids.map(id => sql`metadata LIKE ${`%"bookingId":${id},%`}`), sql` OR `);
  const rows = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages
    WHERE channel = 'instinct_booking_action' AND quickAction = 'claude_booking_action' AND (${patterns}) ORDER BY id DESC LIMIT 1000`));
  const wanted = new Set(ids);
  return rows.flatMap(row => {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { return []; }
    const parsed = bookingActionRecordSchema.safeParse(value);
    return parsed.success && parsed.data.execution && wanted.has(parsed.data.execution.bookingId) ? [parsed.data] : [];
  });
}

/** What each booking change did to each visit (by visit id). */
export function changesByJob(records: BookingActionRecord[]): Map<number, AppointmentChange[]> {
  const byJob = new Map<number, AppointmentChange[]>();
  const add = (jobId: number, change: AppointmentChange) => byJob.set(jobId, [...(byJob.get(jobId) ?? []), change]);
  for (const record of records) {
    const execution = record.execution!;
    const verified = record.status === "verified" || record.status === "closed";
    const base = { kind: record.request.type, at: execution.at, by: execution.by.name, verified };
    const change = execution.change;
    if (!change) {
      add(execution.jobId, { ...base, label: record.request.type === "reschedule_visit"
        ? `Rescheduled from ${execution.previous.date} ${execution.previous.time}`
        : record.request.type === "book_again" ? `Booked again by text (copied from ${execution.bookAgain?.sourcePublicBookingNumber ?? "an earlier booking"})` : "Cancelled" });
      continue;
    }
    const scope = change.scope === "future" ? " (this and future appointments)" : "";
    const label = change.kind === "update_instructions" ? `Instructions added: ${change.instructions}${scope}`
      : change.kind === "reassign_team" ? `Team changed from ${change.original.teamName ?? "no team"} to ${change.team?.name}${scope}`
      : "Skipped";
    for (const jobId of change.changedJobIds) add(jobId, { ...base, label });
    if (change.continuation?.created) add(change.continuation.jobId, { ...base, kind: "continuation",
      label: `Next visit kept on the usual schedule (after: ${KIND_LABEL[change.kind] ?? change.kind})` });
  }
  return byJob;
}

/** The appointment's own extras (their IDs, as saved on the visit). */
function extraIdsOf(value: string | null): string[] {
  try { const list = JSON.parse(value ?? "[]"); return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
}
export function appointmentOf(job: LeadflowJob, booking: { requestedLocalDate: string; requestedTimeZone: string | null },
  changes: AppointmentChange[], today: string): BookingAppointment {
  const status = job.bookingStatus.trim().toLowerCase();
  const skipped = changes.some(change => change.kind === "skip_visit");
  const state: AppointmentState = status === "completed" ? "completed"
    : status === "cancelled" || status === "canceled" ? (skipped ? "skipped" : "cancelled")
    : status === "rescheduled" ? "rescheduled" : job.jobDate < today ? "past" : "scheduled";
  return { jobId: job.id, bookingId: job.bookingId!, date: job.jobDate, time: operationalBookingLocalTime(job.serviceDateTime, booking.requestedTimeZone || "America/New_York"),
    state, status: job.bookingStatus, teamId: job.teamId, teamName: job.teamName, instructions: job.customerNotes, amountCents: job.jobTotalCents, extras: extraIdsOf(job.extras),
    bookingVisit: job.jobDate === booking.requestedLocalDate, changes: [...changes].sort((a, b) => b.at - a.at) };
}

/** All appointments of one booking (opened in Booking CRM), oldest first. One query for the visits, one for changes. */
export async function bookingAppointments(db: Db, booking: { id: number; requestedLocalDate: string; requestedTimeZone: string | null }, today: string): Promise<BookingAppointment[]> {
  const jobs = await db.select().from(leadflowJobs).where(and(eq(leadflowJobs.bookingId, booking.id), ne(leadflowJobs.bookingStatus, "missing_from_launch27")));
  if (!jobs.length) return [];
  const changes = changesByJob(await bookingChangeRecords(db, [booking.id]));
  // Instructions staff added to one appointment in Booking CRM (owner, 2026-11-30) are part of its history too.
  const { bookingNoteRecords, noteChangesByJob } = await import("./bookingNotesService");
  noteChangesByJob(await bookingNoteRecords(db, [booking.id])).forEach((list, jobId) => changes.set(jobId, [...(changes.get(jobId) ?? []), ...list]));
  // Staff cancellations, skips and reinstatements (owner, 2026-11-30).
  const { bookingActivityRecords, activityChangesByJob } = await import("./bookingCancelReinstateService");
  activityChangesByJob(await bookingActivityRecords(db, [booking.id])).forEach((list, jobId) => changes.set(jobId, [...(changes.get(jobId) ?? []), ...list]));
  return jobs.map(job => appointmentOf(job, booking, changes.get(job.id) ?? [], today))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? "") || a.jobId - b.jobId);
}

/** The native appointments on one day (Booking CRM day list): the Day Board's own rows for that date that belong to a
 * native booking, at most one per booking. */
export async function nativeJobsOnDate(db: Db, date: string): Promise<LeadflowJob[]> {
  const jobs = await db.select().from(leadflowJobs).where(and(eq(leadflowJobs.jobDate, date), isNotNull(leadflowJobs.bookingId),
    ne(leadflowJobs.bookingStatus, "missing_from_launch27")));
  // One per booking: an active appointment wins over a skipped, cancelled or moved-away one on the same day, so hiding
  // those in the day list can never hide a real appointment (owner, 2026-11-29).
  const inactive = (job: LeadflowJob) => ["cancelled", "canceled", "rescheduled"].includes(job.bookingStatus.trim().toLowerCase()) ? 1 : 0;
  const byTime = (a: LeadflowJob, b: LeadflowJob) => (a.serviceDateTime ?? "").localeCompare(b.serviceDateTime ?? "") || a.id - b.id;
  const seen = new Set<number>();
  return jobs.sort((a, b) => inactive(a) - inactive(b) || byTime(a, b))
    .filter(job => (seen.has(job.bookingId!) ? false : (seen.add(job.bookingId!), true))).sort(byTime);
}

/** Of these bookings, the ones that have any appointment record (they are listed on their appointments' dates). */
export async function bookingIdsWithAppointments(db: Db, bookingIds: number[]): Promise<number[]> {
  if (!bookingIds.length) return [];
  const rows = await db.selectDistinct({ bookingId: leadflowJobs.bookingId }).from(leadflowJobs)
    .where(inArray(leadflowJobs.bookingId, bookingIds));
  return rows.map(row => row.bookingId!).filter(id => id !== null);
}
