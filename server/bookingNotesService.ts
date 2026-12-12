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
import { and, asc, eq, like, or, sql } from "drizzle-orm";
import { z } from "zod";
import { bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { getLaunch27MigrationMarker } from "./launch27MigrationRegistry";
import { hasInternalExactMarker } from "./internalExactBookingMarker";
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
/** Appointments that no longer take place (cancelled, skipped, moved to another date): no note can be added to them. */
const GONE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27"]);

const actorSchema = z.object({ id: z.string(), name: z.string() }).strict();
/** Which existing note an edit or delete is about (owner, 2026-12-12): one appointment note (by appointment, who added it
 * and when), one private staff note (when added), the customer's booking note, or the imported Launch27 note. */
export const noteTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("appointment"), jobId: z.number().int().positive(), source: z.enum(["staff", "ai"]), at: z.number().finite() }).strict(),
  z.object({ type: z.literal("staff"), at: z.number().finite() }).strict(),
  z.object({ type: z.literal("customer") }).strict(),
  z.object({ type: z.literal("launch27") }).strict(),
]);
export type NoteTarget = z.infer<typeof noteTargetSchema>;
export const bookingNoteRecordSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["general_instructions", "appointment_instructions", "office_note", "note_edit", "note_delete"]),
  bookingId: z.number().int().positive(),
  jobId: z.number().int().positive().nullable(),
  jobDate: z.string().nullable(),
  text: z.string().nullable(),
  previousText: z.string().nullable().optional(),
  /** Edits and deletes only: the note changed. */
  target: noteTargetSchema.optional(),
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

const targetKey = (target: NoteTarget) => target.type === "appointment" ? `a:${target.jobId}:${target.source}:${target.at}`
  : target.type === "staff" ? `s:${target.at}` : target.type;
type NoteChange = { text: string | null; by: string; at: number };
/** The latest edit or delete of each note (owner, 2026-12-12): the edited text, or null once deleted. */
export function noteChanges(records: BookingNoteRecord[]): Map<string, NoteChange> {
  const changes = new Map<string, NoteChange>();
  for (const note of [...records].sort((a, b) => a.at - b.at)) {
    if ((note.kind !== "note_edit" && note.kind !== "note_delete") || !note.target) continue;
    const key = targetKey(note.target);
    if (changes.get(key)?.text === null) continue; // a deleted note stays deleted
    changes.set(key, { text: note.kind === "note_delete" ? null : note.text, by: note.by.name, at: note.at });
  }
  return changes;
}
/** The notes records as they stand now: staff appointment notes and private staff notes with their edits applied and the
 * deleted ones left out; the edit and delete records themselves are not included (they are history only). */
export function currentNoteRecords(records: BookingNoteRecord[]): BookingNoteRecord[] {
  const changes = noteChanges(records);
  return records.flatMap(note => {
    if (note.kind === "note_edit" || note.kind === "note_delete") return [];
    const key = note.kind === "appointment_instructions" && note.jobId ? targetKey({ type: "appointment", jobId: note.jobId, source: "staff", at: note.at })
      : note.kind === "office_note" ? targetKey({ type: "staff", at: note.at }) : null;
    const change = key ? changes.get(key) : undefined;
    if (!change) return [note];
    return change.text === null ? [] : [{ ...note, text: change.text }];
  });
}
/** The imported Launch27 note as LeadFlow shows it now (LeadFlow's own copy; nothing is ever sent to Launch27). */
export const currentLaunch27Note = (original: string | null, records: BookingNoteRecord[]) => {
  const change = noteChanges(records).get("launch27");
  return change ? change.text : original;
};

/** Edits and deletes of the imported Launch27 note, by booking (one batched read; for the cleaner portal and Day Board). */
export async function launch27NoteChanges(db: { select: Db["select"] }, bookingIds: number[]): Promise<Map<number, string | null>> {
  const ids = Array.from(new Set(bookingIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 300);
  const result = new Map<number, string | null>();
  if (!ids.length) return result;
  const rows = await db.select({ metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, BOOKING_NOTES_CHANNEL), eq(opsChatMessages.quickAction, BOOKING_NOTE_ACTION),
      like(opsChatMessages.metadata, '%"type":"launch27"%'), or(...ids.map(id => like(opsChatMessages.metadata, `%"bookingId":${id},%`)))))
    .orderBy(asc(opsChatMessages.id)).limit(2000);
  const records: BookingNoteRecord[] = (rows as Array<{ metadata: unknown }>).flatMap(row => {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { return []; }
    const parsed = bookingNoteRecordSchema.safeParse(value);
    return parsed.success && ids.includes(parsed.data.bookingId) ? [parsed.data] : [];
  });
  for (const id of ids) {
    const change = noteChanges(records.filter(note => note.bookingId === id)).get("launch27");
    if (change) result.set(id, change.text);
  }
  return result;
}

/** Instructions added to single appointments, by appointment, in the order added: by staff here and by the AI booking
 * change (the existing change records). Read-only. Office notes are never part of this. */
export type AppointmentInstruction = { text: string; by: string; at: number; source: "staff" | "ai"; edited?: { by: string; at: number } };
export async function appointmentInstructionsByJob(q: Q, bookingIds: number[]): Promise<Map<number, AppointmentInstruction[]>> {
  const byJob = new Map<number, AppointmentInstruction[]>();
  const records = await bookingNoteRecords(q, bookingIds);
  // Edited notes show their new text; deleted notes are left out (owner, 2026-12-12).
  const changes = noteChanges(records);
  const add = (jobId: number, entry: AppointmentInstruction) => {
    const change = changes.get(targetKey({ type: "appointment", jobId, source: entry.source, at: entry.at }));
    if (change?.text === null) return;
    byJob.set(jobId, [...(byJob.get(jobId) ?? []), change ? { ...entry, text: change.text!, edited: { by: change.by, at: change.at } } : entry]);
  };
  for (const change of await bookingChangeRecords(q as Db, bookingIds)) {
    const execution = change.execution!, visitChange = execution.change;
    if (!visitChange || visitChange.kind !== "update_instructions" || !visitChange.instructions) continue;
    for (const jobId of visitChange.changedJobIds) add(jobId, { text: visitChange.instructions, by: execution.by.name, at: execution.at, source: "ai" });
  }
  for (const note of records) {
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
  // Any appointment today or later that still takes place, whatever its status (owner, 2026-11-30: same-day notes too).
  if (GONE.has(job.bookingStatus.trim().toLowerCase())) fail("BAD_REQUEST", `That appointment is ${job.bookingStatus}.`);
  if (job.jobDate < input.today) fail("BAD_REQUEST", "That appointment is in the past.");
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

// ───────────── Edit and delete (owner, 2026-12-12) ─────────────
// Any staff member can edit or delete any note; each change is recorded with who and when (booking Activity) and the
// note's earlier text. Instructions change only on today's and upcoming appointments; past appointments keep theirs.
// `expectedText` is the text staff saw, so one person's change never overwrites another's unseen change.
const CHANGED = "This note was changed or removed by someone else. Reload the booking to see the current notes, then try again.";
const same = (left: string | null | undefined, right: string | null | undefined) => (left?.trim() || null) === (right?.trim() || null);

/** Replaces (or, with `next` null, removes) the last whole-line occurrence of `previous` in an appointment's instructions.
 * Undefined when it is not there. */
export function replaceInstructionText(notes: string | null, previous: string, next: string | null): string | null | undefined {
  const current = notes ?? "", target = previous.trim();
  if (!target) return undefined;
  let index = current.lastIndexOf(target);
  while (index >= 0) {
    const end = index + target.length;
    const startsLine = index === 0 || current[index - 1] === "\n", endsLine = end === current.length || current[end] === "\n" || current[end] === "\r";
    if (startsLine && endsLine) {
      const before = current.slice(0, index), after = current.slice(end);
      if (next) return before + next + after;
      const joined = before.endsWith("\n") ? before.slice(0, -1) + after : after.startsWith("\n") ? before + after.slice(1) : before + after;
      return joined.trim() ? joined : null;
    }
    index = index === 0 ? -1 : current.lastIndexOf(target, index - 1);
  }
  return undefined;
}

const cleanText = (text: string | null, max: number, empty: string) => {
  if (text === null) return null;
  const value = text.trim();
  if (!value) fail("BAD_REQUEST", empty);
  if (value.length > max) fail("BAD_REQUEST", "The note is too long.");
  return value;
};

/** Edits (`text`) or deletes (`text` null) one appointment's note, added by staff or by the AI booking change. Only for an
 * appointment today or later that still takes place; the change is made on that appointment's instructions only. */
export async function changeAppointmentInstructions(tx: Tx, input: { bookingId: number; jobId: number; source: "staff" | "ai"; at: number; expectedText: string; text: string | null; actor: NotesActor; today: string; now?: Date }) {
  const now = input.now ?? new Date();
  const text = cleanText(input.text, APPOINTMENT_INSTRUCTIONS_MAX, "Enter the note, or delete it.");
  const [job] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
  if (!job || job.bookingId !== input.bookingId) return fail("NOT_FOUND", "That appointment is not part of this booking.");
  if (job.jobDate < input.today) fail("BAD_REQUEST", "That appointment is in the past. Its notes can no longer be changed.");
  if (GONE.has(job.bookingStatus.trim().toLowerCase())) fail("BAD_REQUEST", `That appointment is ${job.bookingStatus}. Its notes can no longer be changed.`);
  const entry = (await appointmentInstructionsByJob(tx, [input.bookingId])).get(job.id)?.find(item => item.source === input.source && item.at === input.at);
  if (!entry || !same(entry.text, input.expectedText)) return fail("CONFLICT", CHANGED);
  if (text !== null && same(entry.text, text)) return { changed: false, jobId: job.id, jobDate: job.jobDate, text, by: input.actor, at: now.getTime() };
  const replaced = replaceInstructionText(job.customerNotes, entry.text, text);
  // Not on the appointment any more (for example removed on the Day Board): an edit adds the new text; a delete has nothing to remove.
  const notes = replaced !== undefined ? replaced : text !== null ? appendInstructions(job.customerNotes, text) : job.customerNotes;
  if (notes !== job.customerNotes) await tx.update(leadflowJobs).set({ customerNotes: notes, updatedAt: now }).where(eq(leadflowJobs.id, job.id));
  const target: NoteTarget = { type: "appointment", jobId: job.id, source: input.source, at: input.at };
  await record(tx, { version: 1, kind: text === null ? "note_delete" : "note_edit", bookingId: input.bookingId, jobId: job.id, jobDate: job.jobDate, text, previousText: entry.text,
    target, by: input.actor, at: now.getTime() }, text === null ? `Appointment note deleted for the ${job.jobDate} appointment: ${entry.text}` : `Appointment note edited for the ${job.jobDate} appointment: ${text}`);
  return { changed: true, jobId: job.id, jobDate: job.jobDate, text, by: input.actor, at: now.getTime() };
}

/** Edits or deletes one private staff note (staff only; it is never copied anywhere else). */
export async function changeOfficeNote(tx: Tx, input: { bookingId: number; at: number; expectedText: string; text: string | null; actor: NotesActor; now?: Date }) {
  const now = input.now ?? new Date();
  const text = cleanText(input.text, OFFICE_NOTE_MAX, "Enter the note, or delete it.");
  // One change at a time per booking.
  const [booking] = await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  const entry = currentNoteRecords(await bookingNoteRecords(tx, [booking.id])).find(note => note.kind === "office_note" && note.at === input.at);
  if (!entry || !same(entry.text, input.expectedText)) return fail("CONFLICT", CHANGED);
  if (text !== null && same(entry.text, text)) return { changed: false, text, by: input.actor, at: now.getTime() };
  await record(tx, { version: 1, kind: text === null ? "note_delete" : "note_edit", bookingId: booking.id, jobId: null, jobDate: null, text, previousText: entry.text ?? null,
    target: { type: "staff", at: input.at }, by: input.actor, at: now.getTime() }, text === null ? "Office note deleted" : "Office note edited");
  return { changed: true, text, by: input.actor, at: now.getTime() };
}

/** Deletes one of the customer's own booking notes (they cannot be edited, owner 2026-12-12): removed from the booking and
 * from today's and upcoming appointments, keeping each appointment's own instructions. */
export async function deleteCustomerNote(tx: Tx, input: { bookingId: number; expectedText: string; actor: NotesActor; today: string; now?: Date }) {
  const now = input.now ?? new Date();
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  // A booking made in the office booking form keeps a copy of the customer's note on its payment record, and payments check
  // the two match: deleting it here would stop that booking's payments. Not allowed without the owner's approval.
  if (hasInternalExactMarker(booking.priceSnapshot)) fail("BAD_REQUEST", "This booking was made in the office booking form; its customer note cannot be deleted here yet.");
  const notes = booking.specialRequestNotes ?? [];
  const index = notes.findIndex(note => typeof note === "string" && note.trim() && same(note, input.expectedText));
  if (index < 0) return fail("CONFLICT", CHANGED);
  const next = notes.filter((_, position) => position !== index);
  await tx.update(bookings).set({ specialRequestNotes: next, updatedAt: now }).where(eq(bookings.id, booking.id));
  const previousGeneral = nativeBookingCustomerNotes(booking);
  const general = nativeBookingCustomerNotes({ ...booking, specialRequestNotes: next });
  let updatedVisits = 0;
  for (const row of await openVisits(tx, booking.id, input.today)) {
    const visitNotes = [general, ...ownLines(row.customerNotes, previousGeneral)].filter(Boolean).join("\n") || null;
    if (visitNotes !== row.customerNotes) { await tx.update(leadflowJobs).set({ customerNotes: visitNotes, updatedAt: now }).where(eq(leadflowJobs.id, row.id)); updatedVisits++; }
  }
  await record(tx, { version: 1, kind: "note_delete", bookingId: booking.id, jobId: null, jobDate: null, text: null, previousText: notes[index],
    target: { type: "customer" }, by: input.actor, at: now.getTime() }, `Customer note deleted: ${notes[index]}`);
  return { changed: true, updatedVisits, by: input.actor, at: now.getTime() };
}

/** Edits or deletes the imported Launch27 note of a booking migrated from Launch27: LeadFlow's own copy only (the booking's
 * saved migration details are left as they were and nothing is sent to Launch27). */
export async function changeLaunch27Note(tx: Tx, input: { bookingId: number; expectedText: string; text: string | null; actor: NotesActor; now?: Date }) {
  const now = input.now ?? new Date();
  const text = cleanText(input.text, GENERAL_INSTRUCTIONS_MAX, "Enter the note, or delete it.");
  const [booking] = await tx.select({ id: bookings.id, priceSnapshot: bookings.priceSnapshot }).from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  const marker = getLaunch27MigrationMarker(booking.priceSnapshot);
  if (!marker) return fail("NOT_FOUND", "This booking has no Launch27 note.");
  const current = currentLaunch27Note(marker.staffNotes ?? null, await bookingNoteRecords(tx, [booking.id]));
  if (!current || !same(current, input.expectedText)) return fail("CONFLICT", CHANGED);
  if (text !== null && same(current, text)) return { changed: false, text, by: input.actor, at: now.getTime() };
  await record(tx, { version: 1, kind: text === null ? "note_delete" : "note_edit", bookingId: booking.id, jobId: null, jobDate: null, text, previousText: current,
    target: { type: "launch27" }, by: input.actor, at: now.getTime() }, text === null ? `Launch27 note deleted: ${current}` : `Launch27 note edited: ${text}`);
  return { changed: true, text, by: input.actor, at: now.getTime() };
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
  const changes = noteChanges(records);
  const launch27Original = getLaunch27MigrationMarker(booking.priceSnapshot)?.staffNotes ?? null;
  const launch27Change = changes.get("launch27");
  // Notes of an appointment today or later that still takes place can be edited or deleted (owner, 2026-12-12).
  const changeable = (jobId: number) => { const visit = visitOf.get(jobId); return Boolean(visit && visit.date >= today && !["cancelled", "skipped", "rescheduled"].includes(visit.state)); };
  return {
    general: { text: booking.companyNotes ?? null, updatedBy: lastGeneral?.by.name ?? null, updatedAt: lastGeneral?.at ?? null },
    customerNotes: (booking.specialRequestNotes ?? []).filter(Boolean),
    customerNotesDeletable: !hasInternalExactMarker(booking.priceSnapshot),
    launch27StaffNotes: launch27Change ? launch27Change.text : launch27Original,
    launch27Edited: launch27Change && launch27Change.text !== null ? { by: launch27Change.by, at: launch27Change.at } : null,
    appointments: Array.from(byJob.entries()).flatMap(([jobId, list]) => list.map(entry => ({ jobId, jobDate: visitOf.get(jobId)?.date ?? null, jobTime: visitOf.get(jobId)?.time ?? null,
      ...entry, edited: entry.edited ?? null, changeable: changeable(jobId) })))
      .sort((a, b) => b.at - a.at),
    // Today and later, any status, except appointments that no longer take place (owner, 2026-11-30: same-day notes too).
    upcoming: visits.filter(visit => visit.date >= today && !["cancelled", "skipped", "rescheduled"].includes(visit.state))
      .map(visit => ({ jobId: visit.jobId, date: visit.date, time: visit.time, teamName: visit.teamName })),
    office: records.filter(note => note.kind === "office_note").flatMap(note => {
      const change = changes.get(targetKey({ type: "staff", at: note.at }));
      if (change?.text === null) return [];
      return [{ text: change ? change.text! : note.text ?? "", by: note.by.name, at: note.at, edited: change ? { by: change.by, at: change.at } : null }];
    }).sort((a, b) => b.at - a.at),
  };
}

/** Staff appointment-instruction notes as appointment changes (Booking CRM's Appointments list). */
export function noteChangesByJob(records: BookingNoteRecord[]): Map<number, Array<{ kind: string; label: string; at: number; by: string; verified: boolean }>> {
  const byJob = new Map<number, Array<{ kind: string; label: string; at: number; by: string; verified: boolean }>>();
  for (const note of records) if (note.kind === "appointment_instructions" && note.jobId && note.text)
    byJob.set(note.jobId, [...(byJob.get(note.jobId) ?? []), { kind: "update_instructions", label: `Instructions added: ${note.text}`, at: note.at, by: note.by.name, verified: true }]);
    else if ((note.kind === "note_edit" || note.kind === "note_delete") && note.target?.type === "appointment")
      byJob.set(note.target.jobId, [...(byJob.get(note.target.jobId) ?? []), { kind: "update_instructions", at: note.at, by: note.by.name, verified: true,
        label: note.kind === "note_delete" ? `Instructions removed: ${note.previousText ?? ""}` : `Instructions edited: ${note.text ?? ""}` }]);
  return byJob;
}
