/**
 * "Move to LeadFlow" on a Launch27 job in the Booking CRM (owner-approved 2026-12-09).
 *
 * A. The customer isn't in LeadFlow yet: the job's whole Launch27 schedule is migrated with the existing migration
 *    (launch27MigrationService, same prices, dates, teams and notes). That part lives in the router; this file has B.
 * B. The customer already has a LeadFlow booking (a leftover or duplicate Launch27 job):
 *    - addLaunch27VisitToBooking: the Launch27 job becomes an appointment of that booking, same row (so its history stays),
 *      keeping its date, time, exact price and Launch27 team (as the linked LeadFlow team). Refused when the booking
 *      already has a visit that date.
 *    - removeLaunch27Copy: the duplicate Launch27 job leaves LeadFlow (Day Board, Booking CRM, team app). A full copy of
 *      the row is kept in its record so it can be put back.
 *  Both keep a record (ops_chat_messages, channel "launch27_migration") with the exact "before" state, for undo; the
 *  Launch27 syncs skip that Launch27 visit from then on (see handledLaunch27Ids in launch27MigrationRegistry).
 * Never touched: a cleaning the team has started or finished, past visits, Launch27 itself, payments. Nothing is sent.
 * No database structure change.
 */
import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { bookings, leadflowJobs, opsChatMessages, schedulingTeams, type LeadflowJob } from "../drizzle/schema";
import { nativeBookingManualAmountsSchema, type NativeBookingManualAmounts } from "../shared/nativeBookingManualAmounts";
import { nativeBookingCustomerNotes, nativeBookingExtras, nativeBookingFrequency } from "./bookingLifecycleService";
import type { getDb } from "./db";
import { LEADFLOW_JOB_ORIGIN_LAUNCH27, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import {
  launch27PhoneKey, migratedHomeLabel, LAUNCH27_COPY_REMOVED_ACTION, LAUNCH27_MIGRATION_SOURCE, LAUNCH27_MOVE_CHANNEL, LAUNCH27_VISIT_MOVED_ACTION,
} from "./launch27MigrationRegistry";
import {
  ACTIVE_VISIT, affected, DATE_FIELDS, Launch27MigrationConflict, RESTORED_FIELDS, visitFingerprint, visitStartedReason, type MigrationActor,
} from "./launch27MigrationService";
import { normalizePhone } from "./utils/phone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const ENDED_BOOKING = ["cancelled", "canceled", "expired"];
/** Visit statuses that don't count as a cleaning on that date (same list as the field jobs feed). */
const NOT_A_VISIT = ["cancelled", "canceled", "rescheduled", "missing_from_launch27"];
const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();

export type MoveRecord = {
  version: 1; kind: "moved" | "removed"; launch27BookingId: number; jobId: number; date: string; customerName: string;
  at: string; by: MigrationActor; undoneAt?: string; undoneBy?: MigrationActor;
  /** moved: the booking it joined, the visit's columns before, the booking's fixed prices before, the visit's fingerprint after. */
  bookingId?: number; publicBookingNumber?: string; before?: Record<string, unknown>; overridesBefore?: unknown; after?: string;
  /** removed: the whole row, to put it back exactly. */
  row?: Record<string, unknown>;
};

export type MoveBooking = { id: number; publicBookingNumber: string; recurrence: string; status: string; address: string; serviceName: string;
  migrated: boolean; visitOnDate: boolean };
export type MoveState = {
  job: { id: number; launch27BookingId: number | null; date: string; serviceDateTime: string | null; customerName: string; customerPhone: string | null;
    address: string | null; serviceName: string | null; amountCents: number; teamName: string | null; bookingStatus: string };
  /** Why nothing can be done with this job (started, finished, past, not a Launch27 job); null when it can be moved. */
  blocked: string | null;
  /** Only a scheduled (assigned / unassigned) job can become an appointment; any copy that isn't started can be removed. */
  canAddVisit: boolean;
  /** The customer's LeadFlow bookings (same phone; cancelled and expired ones left out). */
  bookings: MoveBooking[];
};

function isLaunch27Copy(row: Pick<LeadflowJob, "origin" | "bookingId" | "launch27BookingId">) {
  return row.origin === LEADFLOW_JOB_ORIGIN_LAUNCH27 && row.bookingId === null && row.launch27BookingId !== null;
}

/** The only reasons "Move to LeadFlow" itself stops: the job isn't a Launch27 job (owner, 2026-12-09: "just move it"). */
export const ALREADY_IN_LEADFLOW = "This job is already an appointment of a LeadFlow booking.";
export const NOT_A_LAUNCH27_JOB = "This isn't a Launch27 job.";
async function blockedReason(db: Db | Tx, row: LeadflowJob, today: string): Promise<string | null> {
  if (row.bookingId !== null) return ALREADY_IN_LEADFLOW;
  if (!isLaunch27Copy(row)) return NOT_A_LAUNCH27_JOB;
  if (row.jobDate < today) return "This job's date has passed: past jobs stay as they are (payroll and history).";
  return visitStartedReason(db, row);
}

async function customerBookings(db: Db | Tx, row: Pick<LeadflowJob, "customerPhone" | "jobDate">): Promise<MoveBooking[]> {
  const phone = normalizePhone(row.customerPhone);
  if (!phone) return [];
  const rows = await db.select({ id: bookings.id, publicBookingNumber: bookings.publicBookingNumber, recurrence: bookings.recurrence, status: bookings.status,
    address: bookings.address, serviceName: bookings.serviceName, source: bookings.source, customerPhone: bookings.customerPhone })
    .from(bookings).where(eq(bookings.customerPhone, phone));
  const found = rows.filter(booking => !ENDED_BOOKING.includes(lower(booking.status)) && launch27PhoneKey(booking.customerPhone) === launch27PhoneKey(phone));
  if (!found.length) return [];
  const onDate = await db.select({ bookingId: leadflowJobs.bookingId }).from(leadflowJobs)
    .where(and(inArray(leadflowJobs.bookingId, found.map(booking => booking.id)), eq(leadflowJobs.jobDate, row.jobDate), notInArray(leadflowJobs.bookingStatus, NOT_A_VISIT)));
  return found.sort((a, b) => b.id - a.id).map(booking => ({
    id: booking.id, publicBookingNumber: booking.publicBookingNumber, recurrence: booking.recurrence, status: booking.status, address: booking.address,
    serviceName: booking.serviceName, migrated: booking.source === LAUNCH27_MIGRATION_SOURCE, visitOnDate: onDate.some(visit => visit.bookingId === booking.id),
  }));
}

/** Read only: what the Booking CRM can offer for this Launch27 job. */
export async function launch27MoveState(db: Db, jobId: number, today: string): Promise<MoveState> {
  const [row] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!row) throw new Launch27MigrationConflict("This job no longer exists.");
  return {
    job: { id: row.id, launch27BookingId: row.launch27BookingId, date: row.jobDate, serviceDateTime: row.serviceDateTime, customerName: row.customerName,
      customerPhone: row.customerPhone, address: row.jobAddress, serviceName: row.serviceName, amountCents: row.jobTotalCents, teamName: row.teamName, bookingStatus: row.bookingStatus },
    blocked: await blockedReason(db, row, today),
    canAddVisit: ACTIVE_VISIT.includes(lower(row.bookingStatus)),
    bookings: await customerBookings(db, row),
  };
}

const readOverrides = (value: unknown): NativeBookingManualAmounts | null => {
  if (value === null || value === undefined || value === "") return null;
  return nativeBookingManualAmountsSchema.parse(typeof value === "string" ? JSON.parse(value) : value);
};

async function writeRecord(tx: Tx, action: string, body: string, record: MoveRecord) {
  await tx.insert(opsChatMessages).values({ channel: LAUNCH27_MOVE_CHANNEL, quickAction: action, authorName: record.by.agentName, authorRole: "system",
    body, cardStatus: "resolved", metadata: JSON.stringify(record), lastActivityAt: Date.now() });
}

/**
 * B1: the Launch27 job becomes an appointment of the customer's LeadFlow booking (same row). It keeps its date, time, exact
 * price (as that visit's fixed amount) and Launch27 team (as the linked LeadFlow team; unassigned when none is linked).
 */
export async function addLaunch27VisitToBooking(db: Db, input: { jobId: number; bookingId: number; actor: MigrationActor; today: string }) {
  return db.transaction(async tx => {
    const now = new Date();
    const [row] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
    if (!row) throw new Launch27MigrationConflict("This job no longer exists.");
    const blocked = await blockedReason(tx, row, input.today);
    if (blocked) throw new Launch27MigrationConflict(blocked);
    if (!ACTIVE_VISIT.includes(lower(row.bookingStatus))) throw new Launch27MigrationConflict("Only a scheduled job can be added to a booking; remove this copy instead.");
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
    if (!booking || ENDED_BOOKING.includes(lower(booking.status))) throw new Launch27MigrationConflict("That LeadFlow booking is cancelled or no longer exists.");
    if (!launch27PhoneKey(row.customerPhone) || launch27PhoneKey(booking.customerPhone) !== launch27PhoneKey(row.customerPhone))
      throw new Launch27MigrationConflict("That LeadFlow booking is for another customer (different phone number).");
    const clash = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs)
      .where(and(eq(leadflowJobs.bookingId, booking.id), eq(leadflowJobs.jobDate, row.jobDate), notInArray(leadflowJobs.bookingStatus, NOT_A_VISIT))).limit(1);
    if (clash.length) throw new Launch27MigrationConflict(`${booking.publicBookingNumber} already has a visit on ${row.jobDate}. Delete this Launch27 copy instead.`);

    // The Launch27 team, as its single linked active LeadFlow team (the migration's rule); otherwise unassigned.
    const linked = row.teamId === null ? [] : await tx.select({ id: schedulingTeams.id, name: schedulingTeams.name, isActive: schedulingTeams.isActive, isArchived: schedulingTeams.isArchived })
      .from(schedulingTeams).where(eq(schedulingTeams.launch27TeamId, row.teamId));
    const active = linked.filter(team => team.isActive === 1 && team.isArchived !== 1);
    const team = active.length === 1 ? active[0] : null;

    const before = Object.fromEntries(RESTORED_FIELDS.map(field => [field, row[field] ?? null]));
    const result = await tx.update(leadflowJobs).set({
      origin: LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: booking.id, bookingSeriesId: null,
      customerName: booking.customerName, customerPhone: booking.customerPhone, customerEmail: booking.customerEmail, jobAddress: booking.address,
      // The booking's details, like its other appointments (the migration's rule); an hourly or flat-rate migrated booking's
      // visits keep Launch27's own bedroom and bathroom counts, never the booking record's stand-in 1 / 1.
      serviceName: booking.serviceName, extras: nativeBookingExtras(booking),
      ...(migratedHomeLabel(booking.priceSnapshot) ? {} : { bedrooms: booking.bedrooms, bathrooms: booking.bathrooms }),
      frequency: nativeBookingFrequency(booking.recurrence), customerNotes: nativeBookingCustomerNotes(booking),
      teamId: team?.id ?? null, teamName: team?.name ?? null, bookingStatus: team ? "assigned" : "unassigned",
      // An added appointment never creates the next one: the booking's own schedule does that.
      missingFromLaunch27At: null, nextOccurrenceCreatedAt: now, updatedAt: now,
    }).where(and(eq(leadflowJobs.id, row.id), isNull(leadflowJobs.bookingId), eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27)));
    if (affected(result) !== 1) throw new Launch27MigrationConflict("This job changed meanwhile; try again.");

    // Its exact Launch27 price stays: a fixed amount for this appointment, like the migration's visits.
    const overridesBefore = booking.manualAmountOverrides ?? null;
    const current = readOverrides(overridesBefore) ?? { version: 1 as const, revision: 0, visits: [], seriesRules: [], history: [] };
    const overrides = nativeBookingManualAmountsSchema.parse({ ...current,
      visits: [...current.visits.filter(visit => visit.jobId !== row.id), { jobId: row.id, date: row.jobDate, firstVisit: false, amountCents: row.jobTotalCents, protected: false }] });
    await tx.update(bookings).set({ manualAmountOverrides: overrides, updatedAt: now }).where(eq(bookings.id, booking.id));

    const [after] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, row.id)).limit(1);
    if (!after || after.jobTotalCents !== row.jobTotalCents) throw new Error("The appointment did not keep its exact Launch27 price.");
    const record: MoveRecord = { version: 1, kind: "moved", launch27BookingId: row.launch27BookingId!, jobId: row.id, date: row.jobDate, customerName: booking.customerName,
      at: now.toISOString(), by: input.actor, bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, before, overridesBefore, after: visitFingerprint(after) };
    await writeRecord(tx, LAUNCH27_VISIT_MOVED_ACTION, `Launch27 job of ${booking.customerName} on ${row.jobDate} added to ${booking.publicBookingNumber} by ${input.actor.agentName}.`, record);
    return { jobId: row.id, date: row.jobDate, bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, teamName: team?.name ?? null };
  });
}

const serialize = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value]));
const ROW_DATE_FIELDS = new Set(["reviewThumbtackOpenedAt", "reviewCompletionSmsClaimedAt", "reviewCompletionSmsSentAt", "missingFromLaunch27At", "nextOccurrenceCreatedAt", "createdAt", "updatedAt"]);

/**
 * B2: a duplicate Launch27 job of a customer who already has a LeadFlow booking leaves LeadFlow. Only a job nobody has
 * started; a full copy is kept in the record so "Put back" restores it exactly.
 */
export async function removeLaunch27Copy(db: Db, input: { jobId: number; actor: MigrationActor; today: string }) {
  return db.transaction(async tx => {
    const now = new Date();
    const [row] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
    if (!row) throw new Launch27MigrationConflict("This job no longer exists.");
    const blocked = await blockedReason(tx, row, input.today);
    if (blocked) throw new Launch27MigrationConflict(blocked);
    const owners = await customerBookings(tx, row);
    if (!owners.length) throw new Launch27MigrationConflict("This customer has no LeadFlow booking, so this isn't a copy: use Move to LeadFlow instead.");
    const removed = await tx.delete(leadflowJobs).where(and(eq(leadflowJobs.id, row.id), isNull(leadflowJobs.bookingId), eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27)));
    if (affected(removed) !== 1) throw new Launch27MigrationConflict("This job changed meanwhile; try again.");
    const record: MoveRecord = { version: 1, kind: "removed", launch27BookingId: row.launch27BookingId!, jobId: row.id, date: row.jobDate, customerName: row.customerName,
      at: now.toISOString(), by: input.actor, row: serialize(row as unknown as Record<string, unknown>) };
    await writeRecord(tx, LAUNCH27_COPY_REMOVED_ACTION, `Launch27 copy of ${row.customerName} on ${row.jobDate} removed by ${input.actor.agentName} (LeadFlow booking ${owners.map(owner => owner.publicBookingNumber).join(", ")}).`, record);
    return { jobId: row.id, date: row.jobDate, customerName: row.customerName };
  });
}

export async function listLaunch27MoveRecords(db: Db | Tx): Promise<Array<{ id: number; record: MoveRecord }>> {
  const rows = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, LAUNCH27_MOVE_CHANNEL), inArray(opsChatMessages.quickAction, [LAUNCH27_VISIT_MOVED_ACTION, LAUNCH27_COPY_REMOVED_ACTION])));
  return rows.flatMap(row => {
    try {
      const record = JSON.parse(row.metadata ?? "") as MoveRecord;
      return record?.version === 1 && (record.kind === "moved" || record.kind === "removed") ? [{ id: row.id, record }] : [];
    } catch { return []; }
  }).sort((a, b) => b.record.at.localeCompare(a.record.at));
}

/**
 * Undo one "Move to LeadFlow" action. Removed: the row comes back exactly (same ID). Added: the appointment goes back to
 * the Launch27 job it was, and its fixed price leaves the booking, only while nothing happened to it since (same
 * fingerprint, not started). The record is kept and marked undone, so the syncs use that Launch27 visit again.
 */
export async function undoLaunch27Move(db: Db, recordId: number, actor: MigrationActor) {
  return db.transaction(async tx => {
    const [message] = await tx.select().from(opsChatMessages).where(and(eq(opsChatMessages.id, recordId), eq(opsChatMessages.channel, LAUNCH27_MOVE_CHANNEL))).limit(1).for("update");
    const record = (() => { try { return JSON.parse(message?.metadata ?? "") as MoveRecord; } catch { return null; } })();
    if (!message || !record || record.version !== 1) throw new Launch27MigrationConflict("That record doesn't exist.");
    if (record.undoneAt) return { result: "already_undone" as const, date: record.date, jobId: record.jobId };
    if (record.kind === "removed") {
      if ((await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, record.launch27BookingId)).limit(1)).length)
        throw new Launch27MigrationConflict("This Launch27 job is already back in LeadFlow.");
      const values = Object.fromEntries(Object.entries(record.row ?? {}).map(([key, value]) => [key, ROW_DATE_FIELDS.has(key) && value ? new Date(value as string) : value]));
      await tx.insert(leadflowJobs).values(values as typeof leadflowJobs.$inferInsert);
    } else {
      const [row] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, record.jobId)).limit(1).for("update");
      if (!row || row.bookingId !== record.bookingId) throw new Launch27MigrationConflict("This appointment is no longer part of that booking.");
      if (visitFingerprint(row) !== record.after) throw new Launch27MigrationConflict("This appointment was changed after it was added (moved, re-priced, team or notes); it stays.");
      const started = await visitStartedReason(tx, row);
      if (started) throw new Launch27MigrationConflict(started);
      const restored = Object.fromEntries(Object.entries(record.before ?? {}).map(([field, value]) => [field, DATE_FIELDS.has(field) && value ? new Date(value as string) : value]));
      await tx.update(leadflowJobs).set({ ...restored, updatedAt: new Date() }).where(and(eq(leadflowJobs.id, row.id), eq(leadflowJobs.bookingId, record.bookingId!)));
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, record.bookingId!)).limit(1).for("update");
      const current = booking ? readOverrides(booking.manualAmountOverrides) : null;
      if (booking && current) {
        const visits = current.visits.filter(visit => visit.jobId !== row.id);
        const untouched = record.overridesBefore === null && !visits.length && !current.seriesRules.length && !current.history.length;
        await tx.update(bookings).set({ manualAmountOverrides: untouched ? null : nativeBookingManualAmountsSchema.parse({ ...current, visits }), updatedAt: new Date() })
          .where(eq(bookings.id, booking.id));
      }
    }
    const undone: MoveRecord = { ...record, undoneAt: new Date().toISOString(), undoneBy: actor };
    await tx.update(opsChatMessages).set({ metadata: JSON.stringify(undone), body: `${message.body} Undone by ${actor.agentName}.` }).where(eq(opsChatMessages.id, recordId));
    return { result: "undone" as const, date: record.date, jobId: record.jobId };
  });
}
