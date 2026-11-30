/**
 * Booking CRM notes (owner-approved 2026-11-30). Three kinds, kept apart:
 *  - General cleaning instructions: the booking's existing "company notes" (bookings.companyNotes). Shown to the cleaning
 *    team on every upcoming appointment, after the customer's own booking notes.
 *  - Instructions for one appointment: appended to that appointment's own instructions (leadflow_jobs.customerNotes, the
 *    same text the AI booking change appends to), never to the others.
 *  - Private office notes: staff only. Stored ONLY in the log table below and never copied anywhere else, so no cleaner
 *    or customer response can contain them.
 * Every save is recorded in the existing log table (ops_chat_messages, channel "booking_notes"; no structure change) with
 * the staff member and time: the history for the later booking activity tab. Notes are saved on their own, independent of
 * prices, extras and schedule. Past and completed appointments are never changed; nothing is sent, charged or paid.
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { bookings, cleanerPortalJobProgress, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { getLaunch27MigrationMarker } from "./launch27MigrationRegistry";
import { nativeBookingCustomerNotes } from "./bookingLifecycleService";
import { appendInstructions } from "./bookingVisitChangeService";
import { bookingAppointments, bookingChangeRecords } from "./bookingAppointmentsService";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;
export type NotesActor = { id: string; name: string };

export const BOOKING_NOTES_CHANNEL = "booking_notes";
export const BOOKING_NOTE_ACTION = "booking_note";
export const GENERAL_INSTRUCTIONS_MAX = 4_000, APPOINTMENT_INSTRUCTIONS_MAX = 1_000, OFFICE_NOTE_MAX = 2_000;
const OPEN = new Set(["assigned", "unassigned"]);
const INACTIVE = new Set(["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"]);
const NOT_STARTED = new Set(["assigned", "new", "not_started"]);

const actorSchema = z.object({ id: z.string(), name: z.string() }).strict();
export const bookingNoteRecordSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["general_instructions", "appointment_instructions", "office_note"]),
  bookingId: z.number().int().positive(),
  jobId: z.number().int().positive().nullable(),
  jobDate: z.string().nullable(),
  text: z.string().nullable(),
  previousText: z.string().nullable().optional(),
  by: actorSchema,
  at: z.number().finite(),
}).strict();
export type BookingNoteRecord = z.infer<typeof bookingNoteRecordSchema>;

export class BookingNotesError extends Error {
  constructor(readonly code: "NOT_FOUND" | "CONFLICT" | "BAD_REQUEST", message: string) { super(message); this.name = "BookingNotesError"; }
}
const fail = (code: BookingNotesError["code"], message: string): never => { throw new BookingNotesError(code, message); };
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};

async function record(tx: Q, value: BookingNoteRecord, body: string) {
  await tx.insert(opsChatMessages).values({ channel: BOOKING_NOTES_CHANNEL, quickAction: BOOKING_NOTE_ACTION, authorName: value.by.name.slice(0, 128),
    authorRole: "office", body: body.slice(0, 500), cardStatus: "resolved", metadata: JSON.stringify(value), lastActivityAt: value.at });
}

/** Every notes record of these bookings, oldest first (matched by text, parsed and checked in code; bounded). */
export async function bookingNoteRecords(q: Q, bookingIds: number[]): Promise<BookingNoteRecord[]> {
  const ids = Array.from(new Set(bookingIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 300);
  if (!ids.length) return [];
  const patterns = sql.join(ids.map(id => sql`metadata LIKE ${`%"bookingId":${id},%`}`), sql` OR `);
  const rows = rowsOf(await q.execute(sql`SELECT metadata FROM ops_chat_messages
    WHERE channel = ${BOOKING_NOTES_CHANNEL} AND quickAction = ${BOOKING_NOTE_ACTION} AND (${patterns}) ORDER BY id ASC LIMIT 5000`));
  const wanted = new Set(ids);
  return rows.flatMap(row => {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { return []; }
    const parsed = bookingNoteRecordSchema.safeParse(value);
    return parsed.success && wanted.has(parsed.data.bookingId) ? [parsed.data] : [];
  });
}

/** Instructions added to single appointments, by appointment, in the order added: by staff here and by the AI booking
 * change (the existing change records). Read-only. Office notes are never part of this. */
export async function appointmentInstructionsByJob(q: Q, bookingIds: number[]): Promise<Map<number, Array<{ text: string; by: string; at: number; source: "staff" | "ai" }>>> {
  const byJob = new Map<number, Array<{ text: string; by: string; at: number; source: "staff" | "ai" }>>();
  const add = (jobId: number, entry: { text: string; by: string; at: number; source: "staff" | "ai" }) => byJob.set(jobId, [...(byJob.get(jobId) ?? []), entry]);
  for (const change of await bookingChangeRecords(q as Db, bookingIds)) {
    const execution = change.execution!, visitChange = execution.change;
    if (!visitChange || visitChange.kind !== "update_instructions" || !visitChange.instructions) continue;
    for (const jobId of visitChange.changedJobIds) add(jobId, { text: visitChange.instructions, by: execution.by.name, at: execution.at, source: "ai" });
  }
  for (const note of await bookingNoteRecords(q, bookingIds)) {
    if (note.kind === "appointment_instructions" && note.jobId && note.text) add(note.jobId, { text: note.text, by: note.by.name, at: note.at, source: "staff" });
  }
  byJob.forEach(list => list.sort((a, b) => a.at - b.at));
  return byJob;
}

/** The booking's upcoming appointments that may still change (today or later, not done, cancelled or moved away). */
async function openVisits(q: Q, bookingId: number, today: string) {
  const rows = await q.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus, customerNotes: leadflowJobs.customerNotes })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
  return rows.filter(row => row.jobDate >= today && OPEN.has((row.bookingStatus ?? "assigned").trim().toLowerCase()));
}

const linesOf = (text: string | null | undefined) => (text ?? "").split("\n").map(line => line.trim()).filter(Boolean);
/** The lines of an appointment's instructions that are its own (not part of the booking's general notes): appointment-only
 * instructions added by staff, by the AI booking change, by the Day Board, or imported. */
const ownLines = (visitNotes: string | null, general: string | null) => {
  const shared = new Set(linesOf(general));
  return linesOf(visitNotes).filter(line => !shared.has(line));
};

/**
 * Appointment-only instructions survive any save that rewrites the upcoming appointments' instructions (a price, extras
 * or team change re-copies the booking's general notes onto them). Runs `change`, then puts back on each upcoming
 * appointment the lines of its own it had before and lost. Never touches past or completed appointments.
 */
export async function keepingAppointmentInstructions<T>(tx: Tx, bookingId: number, today: string, change: () => Promise<T>): Promise<T> {
  const [booking] = await tx.select({ specialRequestNotes: bookings.specialRequestNotes, companyNotes: bookings.companyNotes }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  const before = new Map<number, string[]>();
  if (booking) for (const row of await openVisits(tx, bookingId, today)) {
    const own = ownLines(row.customerNotes, nativeBookingCustomerNotes(booking));
    if (own.length) before.set(row.id, own);
  }
  const result = await change();
  if (before.size) for (const row of await openVisits(tx, bookingId, today)) {
    const present = new Set(linesOf(row.customerNotes));
    const missing = (before.get(row.id) ?? []).filter(line => !present.has(line));
    if (missing.length) await tx.update(leadflowJobs).set({ customerNotes: missing.reduce((notes, line) => appendInstructions(notes, line), row.customerNotes), updatedAt: new Date() })
      .where(eq(leadflowJobs.id, row.id));
  }
  return result;
}

/** General cleaning instructions: saved on the booking and onto every upcoming appointment (after the customer's own
 * booking notes), keeping each appointment's own instructions. `append` adds a line to the current instructions (nothing
 * existing can be lost). Otherwise (edit) `expectedText` must match what staff edited, so one person's save never
 * overwrites another's unseen change. */
export async function saveGeneralInstructions(tx: Tx, input: { bookingId: number; text: string; expectedText: string | null; append?: boolean; actor: NotesActor; today: string; now?: Date }) {
  const now = input.now ?? new Date();
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  if (input.append && !input.text.trim()) fail("BAD_REQUEST", "Enter the instructions to add.");
  const text = input.append ? appendInstructions(booking.companyNotes?.trim() || null, input.text.trim()) : input.text.trim() || null;
  if (text && text.length > GENERAL_INSTRUCTIONS_MAX) fail("BAD_REQUEST", "The instructions are too long.");
  if (!input.append && (booking.companyNotes?.trim() || null) !== (input.expectedText?.trim() || null))
    fail("CONFLICT", "These instructions were changed by someone else. Reload the booking to see the current instructions, then save again.");
  if ((booking.companyNotes?.trim() || null) === text) return { changed: false, text, updatedVisits: 0, by: input.actor, at: now.getTime() };
  await tx.update(bookings).set({ companyNotes: text, updatedAt: now }).where(eq(bookings.id, booking.id));
  const previousGeneral = nativeBookingCustomerNotes(booking);
  const general = nativeBookingCustomerNotes({ ...booking, companyNotes: text });
  let updatedVisits = 0;
  for (const row of await openVisits(tx, booking.id, input.today)) {
    // The new general notes, then everything that appointment had of its own (nothing of its own is ever dropped).
    const notes = [general, ...ownLines(row.customerNotes, previousGeneral)].filter(Boolean).join("\n") || null;
    if (notes !== row.customerNotes) { await tx.update(leadflowJobs).set({ customerNotes: notes, updatedAt: now }).where(eq(leadflowJobs.id, row.id)); updatedVisits++; }
  }
  await record(tx, { version: 1, kind: "general_instructions", bookingId: booking.id, jobId: null, jobDate: null, text, previousText: booking.companyNotes ?? null, by: input.actor, at: now.getTime() },
    text ? `Cleaning instructions updated: ${text}` : "Cleaning instructions cleared");
  return { changed: true, text, updatedVisits, by: input.actor, at: now.getTime() };
}

/** Instructions for one upcoming appointment: appended to that appointment only (the AI booking change does the same). */
export async function addAppointmentInstructions(tx: Tx, input: { bookingId: number; jobId: number; text: string; actor: NotesActor; today: string; now?: Date }) {
  const now = input.now ?? new Date();
  const text = input.text.trim();
  if (!text) fail("BAD_REQUEST", "Enter the instructions for this appointment.");
  if (text.length > APPOINTMENT_INSTRUCTIONS_MAX) fail("BAD_REQUEST", "The instructions are too long.");
  const [job] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
  if (!job || job.bookingId !== input.bookingId) return fail("NOT_FOUND", "That appointment is not part of this booking.");
  if (INACTIVE.has(job.bookingStatus.trim().toLowerCase())) fail("BAD_REQUEST", `That appointment is ${job.bookingStatus}.`);
  if (job.jobDate < input.today) fail("BAD_REQUEST", "That appointment is in the past.");
  const [progress] = await tx.select({ jobStatus: cleanerPortalJobProgress.jobStatus, startedAt: cleanerPortalJobProgress.startedAt }).from(cleanerPortalJobProgress)
    .where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1);
  if (progress && (progress.startedAt !== null || !NOT_STARTED.has(progress.jobStatus))) fail("BAD_REQUEST", "The cleaners have already started this appointment.");
  if ((job.customerNotes ?? "").includes(text)) fail("BAD_REQUEST", "This appointment's instructions already include this text.");
  await tx.update(leadflowJobs).set({ customerNotes: appendInstructions(job.customerNotes, text), updatedAt: now }).where(eq(leadflowJobs.id, job.id));
  await record(tx, { version: 1, kind: "appointment_instructions", bookingId: input.bookingId, jobId: job.id, jobDate: job.jobDate, text, by: input.actor, at: now.getTime() },
    `Instructions added for the ${job.jobDate} appointment: ${text}`);
  return { jobId: job.id, jobDate: job.jobDate, text, by: input.actor, at: now.getTime() };
}

/** Private office note: staff only, added (never overwritten), stored only in the log table. */
export async function addOfficeNote(tx: Tx, input: { bookingId: number; text: string; actor: NotesActor; now?: Date }) {
  const now = input.now ?? new Date();
  const text = input.text.trim();
  if (!text) fail("BAD_REQUEST", "Enter the note.");
  if (text.length > OFFICE_NOTE_MAX) fail("BAD_REQUEST", "The note is too long.");
  const [booking] = await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, input.bookingId)).limit(1);
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  await record(tx, { version: 1, kind: "office_note", bookingId: input.bookingId, jobId: null, jobDate: null, text, by: input.actor, at: now.getTime() }, "Office note added");
  return { text, by: input.actor, at: now.getTime() };
}

/** Everything the Booking CRM's notes section shows (staff only). The upcoming appointments come from the same list
 * as the Appointments section (the booking's own visit records), for original and migrated bookings alike. */
export async function bookingNotes(q: Q, bookingId: number, today: string) {
  const [booking] = await q.select({ id: bookings.id, companyNotes: bookings.companyNotes, specialRequestNotes: bookings.specialRequestNotes, priceSnapshot: bookings.priceSnapshot,
    requestedLocalDate: bookings.requestedLocalDate, requestedTimeZone: bookings.requestedTimeZone })
    .from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  const records = await bookingNoteRecords(q, [bookingId]);
  const visits = await bookingAppointments(q as Db, booking, today);
  const visitOf = new Map(visits.map(visit => [visit.jobId, visit]));
  const byJob = await appointmentInstructionsByJob(q, [bookingId]);
  const lastGeneral = [...records].reverse().find(note => note.kind === "general_instructions");
  return {
    general: { text: booking.companyNotes ?? null, updatedBy: lastGeneral?.by.name ?? null, updatedAt: lastGeneral?.at ?? null },
    customerNotes: (booking.specialRequestNotes ?? []).filter(Boolean),
    launch27StaffNotes: getLaunch27MigrationMarker(booking.priceSnapshot)?.staffNotes ?? null,
    appointments: Array.from(byJob.entries()).flatMap(([jobId, list]) => list.map(entry => ({ jobId, jobDate: visitOf.get(jobId)?.date ?? null, jobTime: visitOf.get(jobId)?.time ?? null, ...entry })))
      .sort((a, b) => b.at - a.at),
    upcoming: visits.filter(visit => visit.state === "scheduled" && visit.date >= today)
      .map(visit => ({ jobId: visit.jobId, date: visit.date, time: visit.time, teamName: visit.teamName })),
    office: records.filter(note => note.kind === "office_note").map(note => ({ text: note.text ?? "", by: note.by.name, at: note.at })).sort((a, b) => b.at - a.at),
  };
}

/** Staff appointment-instruction notes as appointment changes (Booking CRM's Appointments list). */
export function noteChangesByJob(records: BookingNoteRecord[]): Map<number, Array<{ kind: string; label: string; at: number; by: string; verified: boolean }>> {
  const byJob = new Map<number, Array<{ kind: string; label: string; at: number; by: string; verified: boolean }>>();
  for (const note of records) if (note.kind === "appointment_instructions" && note.jobId && note.text)
    byJob.set(note.jobId, [...(byJob.get(note.jobId) ?? []), { kind: "update_instructions", label: `Instructions added: ${note.text}`, at: note.at, by: note.by.name, verified: true }]);
  return byJob;
}
