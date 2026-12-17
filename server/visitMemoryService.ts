/**
 * What LeadFlow remembers about a visit (owner-approved 2026-12-17, fixes 1 and 3), for the new schedule and the
 * Booking CRM drawer: the Launch27 team request, a team request written in the booking's notes, and the notes from the
 * visit's confirmation call. Reads only: nothing is written, sent, called or charged, and no table is changed.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { bookings, cleanerJobs, confirmationCalls, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { findTeamRequest } from "../shared/scheduleTeamRequest";
import { confirmationNotesFrom, type VisitMemory } from "../shared/visitMemory";
import { bookingNoteRecords, currentNoteRecords } from "./bookingNotesService";
import { getLaunch27MigrationMarker } from "./launch27MigrationRegistry";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const ids = (values: Array<number | null | undefined>) => Array.from(new Set(values.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0)));

/**
 * Launch27's preferred cleaner/team per Launch27 booking ID, as the Launch27 sync saved it on the cleaner-app job
 * (cleaner_jobs.requestedTeam). Newest saved row wins. Rows come back newest first for callers that want "any".
 */
export async function launch27RequestedTeams(db: Db, launch27BookingIds: Array<number | null | undefined>) {
  const wanted = ids(launch27BookingIds).slice(0, 500);
  const byBooking = new Map<number, string>();
  const newestFirst: Array<{ bookingId: number; requestedTeam: string }> = [];
  if (!wanted.length) return { byBooking, newestFirst };
  const rows = await db.select({ bookingId: cleanerJobs.bookingId, requestedTeam: cleanerJobs.requestedTeam }).from(cleanerJobs)
    .where(and(inArray(cleanerJobs.bookingId, wanted), isNotNull(cleanerJobs.requestedTeam), sql`TRIM(${cleanerJobs.requestedTeam}) <> ''`))
    .orderBy(desc(cleanerJobs.id)).limit(2000);
  for (const row of rows) {
    const team = row.requestedTeam?.trim();
    if (row.bookingId == null || !team) continue;
    newestFirst.push({ bookingId: row.bookingId, requestedTeam: team });
    if (!byBooking.has(row.bookingId)) byBooking.set(row.bookingId, team);
  }
  return { byBooking, newestFirst };
}

/**
 * One visit (a schedule job) and/or one booking. The job is used only when it belongs to the booking given.
 * Note requests follow the schedule cards' order: this appointment's instructions, office notes (newest first),
 * general instructions, then the booking's special requests.
 */
export async function readVisitMemory(db: Db, input: { bookingId?: number | null; leadflowJobId?: number | null }): Promise<VisitMemory> {
  const empty: VisitMemory = { launch27RequestedTeam: null, noteRequest: null, confirmation: null };
  const [jobRow] = input.leadflowJobId
    ? await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, launch27BookingId: leadflowJobs.launch27BookingId, customerNotes: leadflowJobs.customerNotes })
      .from(leadflowJobs).where(eq(leadflowJobs.id, input.leadflowJobId)).limit(1)
    : [];
  const job = jobRow && (!input.bookingId || jobRow.bookingId === input.bookingId) ? jobRow : null;
  const bookingId = input.bookingId ?? job?.bookingId ?? null;
  if (!job && !bookingId) return empty;

  const [bookingRow] = bookingId
    ? await db.select({ id: bookings.id, companyNotes: bookings.companyNotes, specialRequestNotes: bookings.specialRequestNotes, priceSnapshot: bookings.priceSnapshot })
      .from(bookings).where(eq(bookings.id, bookingId)).limit(1)
    : [];
  const booking = bookingRow ?? null;

  // Launch27 visits behind this visit/booking: the visit's own, a migrated booking's recorded ones, and imported visits linked to it.
  const linked = booking
    ? await db.select({ launch27BookingId: leadflowJobs.launch27BookingId }).from(leadflowJobs)
      .where(and(eq(leadflowJobs.bookingId, booking.id), isNotNull(leadflowJobs.launch27BookingId))).orderBy(desc(leadflowJobs.id)).limit(200)
    : [];
  const launch27Ids = ids([job?.launch27BookingId, ...(getLaunch27MigrationMarker(booking?.priceSnapshot)?.launch27BookingIds ?? []), ...linked.map(row => row.launch27BookingId)]);

  const [requested, teams, notes, calls] = await Promise.all([
    launch27RequestedTeams(db, launch27Ids),
    db.select({ id: schedulingTeams.id, name: schedulingTeams.name }).from(schedulingTeams).where(eq(schedulingTeams.isArchived, 0)),
    booking ? bookingNoteRecords(db, [booking.id]).then(currentNoteRecords) : Promise.resolve([]),
    job ? db.select({ aiNotes: confirmationCalls.aiNotes, completedAt: confirmationCalls.completedAt, firedAt: confirmationCalls.firedAt })
      .from(confirmationCalls).where(eq(confirmationCalls.leadflowJobId, job.id)).orderBy(desc(confirmationCalls.id)).limit(20) : Promise.resolve([]),
  ]);
  const launch27RequestedTeam = (job?.launch27BookingId != null ? requested.byBooking.get(job.launch27BookingId) : undefined) ?? requested.newestFirst[0]?.requestedTeam ?? null;

  const appointmentNote = job ? notes.filter(note => note.kind === "appointment_instructions" && note.jobId === job.id).at(-1)?.text ?? null : null;
  const officeNotes = notes.filter(note => note.kind === "office_note").sort((a, b) => b.at - a.at).map(note => ({ source: "office" as const, text: note.text }));
  const special = Array.isArray(booking?.specialRequestNotes) ? (booking!.specialRequestNotes as unknown[]).filter((item): item is string => typeof item === "string").join("\n") : null;
  const noteRequest = findTeamRequest([
    { source: "appointment", text: [job?.customerNotes, appointmentNote].filter(Boolean).join("\n") },
    ...officeNotes,
    { source: "general", text: booking?.companyNotes ?? null },
    { source: "booking", text: special },
  ], teams);

  return { launch27RequestedTeam, noteRequest, confirmation: confirmationNotesFrom(calls) };
}
