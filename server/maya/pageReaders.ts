/**
 * Phase 2 page readers for the AI teammates (owner-approved 2026-12-21: "anything an authorized human employee can look
 * up in LeadFlow, an appropriately authorized AI employee can also look up", and "Reading information must remain
 * separate from permission to take actions").
 *
 * Batch A:
 *  - booking_notes: the Booking CRM Notes tab (bookingNotesService.bookingNotes, the same function the tab calls) plus the
 *    notes history (who added, edited or deleted which note, and when).
 *  - schedule_week: up to 14 days of the schedule with the Schedule page's own team availability (loadAvailability).
 *
 * Everything here only reads (SELECTs). Nothing is sent, saved, charged or changed. These readers are for the staff AI
 * teammates only: Instinct (the AI that texts customers) does not get them, so office notes never reach a customer reply.
 */
import { and, asc, desc, eq, gte, lte, notInArray } from "drizzle-orm";
import { easternTime } from "./timers";

type Db = any;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const addDays = (day: string, count: number) => new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short" });

// ───────────── booking_notes ─────────────


export const BOOKING_NOTES_TOOL = {
  name: "booking_notes",
  description: "The Booking CRM Notes for a customer's LeadFlow bookings, the same as each booking's Notes tab: the general cleaning instructions (and who last changed them), the customer's own booking notes, the private office notes, the instructions on each appointment (added by staff or by an AI booking change), the imported Launch27 note, and the notes history: every note added, edited or deleted, by whom and when (New York time). Office notes are staff-only, as on the page: they never go to customers or cleaners. Give the customer's phone, or a booking number. Every booking, newest first. Read-only. A customer whose bookings are only in Launch27 has no LeadFlow notes here: their notes are in read_customer. For a door code, access, parking or what the team should know, current_only true gives just the notes as they are now, without the history.",
  input_schema: { type: "object", properties: {
    phone: { type: "string", description: "The customer's phone number." },
    bookingId: { type: "number", description: "A LeadFlow booking number, instead of the phone." },
    // Owner-approved 2027-01-01: read what the question needs; the history stays one read away.
    current_only: { type: "boolean", description: "true: only the notes as they are now (no notes history, no who-edited-what). Left out: everything, as always." },
  } },
} as const;

const HISTORY_LABELS: Record<string, string> = {
  general_instructions: "general instructions saved",
  appointment_instructions: "appointment instructions added",
  office_note: "office note added",
  note_edit: "note edited",
  note_delete: "note deleted",
};
const TARGET_LABELS: Record<string, string> = { appointment: "appointment instructions", staff: "office note", customer: "customer's booking note", launch27: "Launch27 note" };

export async function bookingNotesFor(db: Db, input: { phone?: string | null; bookingId?: number | null; currentOnly?: boolean }, today: string) {
  const [{ bookings }, notesService] = await Promise.all([import("../../drizzle/schema"), import("../bookingNotesService")]);
  const bookingId = Number.isSafeInteger(input.bookingId) && Number(input.bookingId) > 0 ? Number(input.bookingId) : null;
  if (!bookingId && !input.phone) return { error: "Give the customer's phone or a booking number." };
  const rows: Array<Record<string, any>> = await db.select({ id: bookings.id, customerName: bookings.customerName, customerPhone: bookings.customerPhone,
    status: bookings.status, serviceName: bookings.serviceName, firstDate: bookings.requestedLocalDate, recurrence: bookings.recurrence })
    .from(bookings).where(bookingId ? eq(bookings.id, bookingId) : eq(bookings.customerPhone, input.phone!))
    .orderBy(desc(bookings.id));
  if (!rows.length) return { bookings: [], note: bookingId ? "There's no LeadFlow booking with that number." : "No LeadFlow booking for this phone. If the customer is only in Launch27, their notes are in read_customer." };
  // Owner, 2026-12-27: "Remove the caps that hide data" — every row: every booking, appointment note and history entry.
  const shown = rows;
  const records = await notesService.bookingNoteRecords(db, shown.map((row) => row.id));
  const result = [];
  for (const row of shown) {
    const notes = await notesService.bookingNotes(db, row.id, today);
    const edited = (value: { by: string; at: number } | null | undefined) => value ? { by: value.by, at: easternTime(value.at) } : null;
    if (input.currentOnly) {
      result.push({ bookingId: row.id, customerName: row.customerName, status: row.status, service: row.serviceName, recurrence: row.recurrence,
        generalInstructions: notes.general.text, customerNotes: notes.customerNotes, launch27Note: notes.launch27StaffNotes,
        officeNotes: notes.office.map((note) => note.text), appointmentInstructions: notes.appointments.map((note) => ({ appointment: note.jobDate, time: note.jobTime, text: note.text })) });
      continue;
    }
    result.push({
      bookingId: row.id, customerName: row.customerName, status: row.status, service: row.serviceName, firstCleaning: row.firstDate, recurrence: row.recurrence,
      generalInstructions: notes.general.text,
      generalInstructionsLastChanged: notes.general.updatedBy && notes.general.updatedAt ? { by: notes.general.updatedBy, at: easternTime(notes.general.updatedAt) } : null,
      customerNotes: notes.customerNotes,
      launch27Note: notes.launch27StaffNotes,
      officeNotes: notes.office.map((note) => ({ text: note.text, by: note.by, at: easternTime(note.at), edited: edited(note.edited) })),
      appointmentInstructions: notes.appointments.map((note) => ({ appointment: note.jobDate, time: note.jobTime, text: note.text,
        addedBy: note.source === "ai" ? `${note.by} (AI booking change)` : note.by, at: easternTime(note.at), edited: edited(note.edited) })),
      history: records.filter((record) => record.bookingId === row.id).reverse().map((record) => ({
        what: record.target ? `${HISTORY_LABELS[record.kind]}: ${TARGET_LABELS[record.target.type]}` : HISTORY_LABELS[record.kind],
        appointment: record.jobDate, text: record.text, ...(record.previousText != null ? { previousText: record.previousText } : {}),
        by: record.by.name, at: easternTime(record.at),
      })),
    });
  }
  return { bookings: result };
}

// ───────────── schedule_week ─────────────

export const SCHEDULE_WEEK_MAX_DAYS = 14;

export const SCHEDULE_WEEK_TOOL = {
  name: "schedule_week",
  description: "The schedule for up to 14 days in a row (default: 7 days from today), New York dates, the same visits as the Schedule page and Day Board (without cancelled, rescheduled or missing-from-Launch27 visits). For each day: how many cleanings, how many have no team yet, each team's cleanings and first start time, which teams are working that day and which are off (and why: weekly day off, a day override with its note, or marked unavailable), using the Schedule page's own team availability. Also the cleaners' recent call-outs (the same list as team_availability). Compare a team's cleanings with whether it's working to see who has room. Set cleanings to true to list every cleaning too. Read-only.",
  input_schema: { type: "object", properties: {
    from: { type: "string", description: "First day, YYYY-MM-DD New York time. Left out: today." },
    days: { type: "number", description: "How many days, 1 to 14. Left out: 7." },
    cleanings: { type: "boolean", description: "Also list each cleaning (customer, time, team, service). Left out: false." },
  } },
} as const;

type WeekJob = { jobId: number; jobDate: string; serviceDateTime: string | null; customerName: string | null; teamName: string | null; serviceName: string | null; status: string | null };
/** A visit's start time in New York. Stored either as UTC ("...Z" or with an offset) or as New York local time. */
export const startTime = (job: Pick<WeekJob, "serviceDateTime">) => {
  const value = (job.serviceDateTime ?? "").trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(value) && Number.isFinite(Date.parse(value))) {
    return new Date(value).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  }
  const match = /(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]), minute = match[2];
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
};
const hasTeam = (job: WeekJob) => Boolean(job.teamName?.trim()) && (job.status ?? "").trim().toLowerCase() !== "unassigned";

export async function scheduleWeek(db: Db, input: { from?: unknown; days?: unknown; cleanings?: unknown }, today: string, nowMs: number) {
  const from = text(input.from) || today;
  if (!isDay(from)) return { error: "Give the first day as YYYY-MM-DD." };
  const asked = input.days == null ? 7 : Number(input.days);
  if (!Number.isInteger(asked) || asked < 1) return { error: "Give the number of days as a whole number from 1 to 14." };
  const days = Math.min(asked, SCHEDULE_WEEK_MAX_DAYS);
  const to = addDays(from, days - 1);
  const dates = Array.from({ length: days }, (_, index) => addDays(from, index));
  const [{ leadflowJobs, schedulingTeams }, { loadAvailability }, { listTeamAvailabilityNotes }] = await Promise.all([
    import("../../drizzle/schema"), import("../leadflowScheduleRouter"), import("../instinct/cleanerNotices")]);
  // The Schedule page's filter (leadflowScheduleRouter activeJobPredicate), over the days asked.
  const jobs: WeekJob[] = await db.select({ jobId: leadflowJobs.id, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime,
    customerName: leadflowJobs.customerName, teamName: leadflowJobs.teamName, serviceName: leadflowJobs.serviceName, status: leadflowJobs.bookingStatus })
    .from(leadflowJobs).where(and(gte(leadflowJobs.jobDate, from), lte(leadflowJobs.jobDate, to), notInArray(leadflowJobs.bookingStatus, ["cancelled", "rescheduled", "missing_from_launch27"])))
    .orderBy(asc(leadflowJobs.jobDate), asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));
  const teams: Array<Record<string, any>> = await db.select().from(schedulingTeams).orderBy(asc(schedulingTeams.name));
  const current = teams.filter((team) => team.isArchived !== 1);
  const availability: Array<Map<number, any>> = await Promise.all(dates.map((date) => loadAvailability(db, date, current as any)));
  const schedule = dates.map((date, index) => {
    const dayJobs = jobs.filter((job) => job.jobDate === date);
    const byTeam = new Map<string, WeekJob[]>();
    for (const job of dayJobs.filter(hasTeam)) byTeam.set(job.teamName!.trim(), [...(byTeam.get(job.teamName!.trim()) ?? []), job]);
    const working: string[] = [], off: Array<{ team: string; why: string }> = [];
    for (const team of current) {
      const state = availability[index]!.get(team.id);
      if (!state) continue;
      if (state.available) { working.push(team.name); continue; }
      const why = team.isActive !== 1 ? "inactive team" : state.explicitlyUnavailable ? "marked unavailable that day"
        : state.overrideIsAvailable === 0 ? `day off override${state.overrideNote ? `: ${state.overrideNote}` : ""}` : "weekly day off";
      off.push({ team: team.name, why });
    }
    return {
      date, weekday: weekday(date), cleanings: dayJobs.length, withoutTeam: dayJobs.filter((job) => !hasTeam(job)).length,
      byTeam: Array.from(byTeam.entries()).map(([team, list]) => ({ team, cleanings: list.length, firstStart: startTime(list[0]!) }))
        .sort((a, b) => a.team.localeCompare(b.team)),
      teamsWorking: working, teamsOff: off,
    };
  });
  // Owner, 2026-12-27: "Remove the caps that hide data" — every row: every call-out of the 14 days and every cleaning.
  const callOuts = (await listTeamAvailabilityNotes(db, nowMs, { all: true })).map((note: any) => ({
    from: note.from, texted: note.at ? easternTime(note.at) : null, said: note.said, items: note.items, staffStillNeedToAct: note.needsStaff }));
  return {
    from, to, ...(asked > SCHEDULE_WEEK_MAX_DAYS ? { note: `Showing ${SCHEDULE_WEEK_MAX_DAYS} days, the most at once.` } : {}),
    days: schedule, callOuts,
    ...(input.cleanings === true ? { cleaningsList: jobs.map((job) => ({ date: job.jobDate, time: startTime(job),
      customer: job.customerName, team: hasTeam(job) ? job.teamName : null, service: job.serviceName, jobId: job.jobId })) } : {}),
  };
}
