/**
 * Booking activity history (owner-approved 2026-11-30). Staff only, read-only.
 *
 * The timeline is built from the records LeadFlow already keeps (nothing is copied or duplicated):
 *  - the booking itself (creation, source, booked by) and its Launch27 migration marker (import date and by whom),
 *  - team assignment records, the manual amount history, notes (channel booking_notes), staff cancel / skip /
 *    reinstate (channel booking_activity), the AI booking-change records (channel instinct_booking_action) with their
 *    customer confirmation and team notice, and new-booking notification deliveries,
 *  - and, for the changes that recorded nothing before, a "booking_change" record written here (same booking_activity
 *    channel; no structure change) by the staff, Day Board and customer paths only after the change succeeded. The
 *    person is always the signed-in staff member / customer session on the server, never a name sent by the browser.
 * The AI's own changes are recorded only by its booking-change records (the paths below are not on the AI's way).
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { agents, bookingAssignments, bookingFunnelRecords, bookingNotificationDeliveries, bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { nativeBookingManualAmountsSchema } from "../shared/nativeBookingManualAmounts";
import { bookingChangeRecords } from "./bookingAppointmentsService";
import { bookingActivityRecords } from "./bookingCancelReinstateService";
import { bookingNoteRecords } from "./bookingNotesService";
import { getLaunch27MigrationMarker } from "./launch27MigrationRegistry";
import { portalJobChangeRecords } from "./portalJobCorrectionService";
import type { getDb } from "./db";

/** A visit's local start time ("HH:MM") in the booking's time zone, for display only. */
const operationalBookingLocalTime = (serviceDateTime: string | null | undefined, timeZone: string): string | null => {
  if (!serviceDateTime) return null;
  const at = new Date(serviceDateTime);
  if (Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const value = (type: string) => parts.find(part => part.type === type)?.value ?? "00";
  return `${value("hour")}:${value("minute")}`;
};
type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;
const TZ = "America/New_York";
export const BOOKING_CHANGE_ACTION = "booking_change";

// ───────────── Recording (the paths that recorded nothing before) ─────────────
const valueSchema = z.union([z.string(), z.number(), z.null()]);
const slotSchema = z.object({ date: z.string(), time: z.string().nullable() }).strict();
export const bookingChangeRecordSchema = z.object({
  version: z.literal(1),
  kind: z.literal("booking_change"),
  bookingId: z.number().int().positive(),
  /** Where the change was made. */
  source: z.enum(["booking_crm", "booking_crm_extras", "booking_crm_cancel", "day_board", "day_board_cancel", "customer_upsell", "customer_portal_note", "customer_portal"]),
  actor: z.object({ type: z.enum(["staff", "customer"]), id: z.string(), name: z.string() }).strict(),
  at: z.number().finite(),
  scope: z.enum(["visit", "schedule", "booking"]).nullable(),
  jobId: z.number().int().positive().nullable(),
  appointment: slotSchema.nullable(),
  changes: z.array(z.object({ field: z.string(), label: z.string(), before: valueSchema, after: valueSchema }).strict()),
  visits: z.object({
    moved: z.array(z.object({ jobId: z.number().int().positive(), from: slotSchema, to: slotSchema }).strict()),
    added: z.array(z.object({ jobId: z.number().int().positive(), date: z.string() }).strict()),
    removed: z.array(z.object({ jobId: z.number().int().positive(), date: z.string(), status: z.string() }).strict()),
  }).strict(),
}).strict();
export type BookingChangeRecord = z.infer<typeof bookingChangeRecordSchema>;
export type ChangeActor = BookingChangeRecord["actor"];

export interface BookingSnapshot {
  booking: Record<string, string | number | null>;
  visits: Map<number, { date: string; time: string | null; status: string; amount: number | null; team: string | null; notes: string | null; frequency: string | null }>;
}
const extrasText = (value: unknown) => {
  const list = Array.isArray(value) ? value : typeof value === "string" ? (() => { try { return JSON.parse(value); } catch { return []; } })() : [];
  return (Array.isArray(list) ? list : []).map((extra: any) => extra?.label ? `${extra.label}${extra.quantity > 1 ? ` × ${extra.quantity}` : ""}` : String(extra?.id ?? extra)).sort().join(", ") || null;
};

/** The booking and its appointments as they are now (read inside the change's transaction when there is one).
 * Never throws: the history must never get in the way of a booking change. */
export async function snapshotBooking(q: Q, bookingId: number): Promise<BookingSnapshot | null> {
  try { return await readSnapshot(q, bookingId); } catch (error) { console.warn("[BookingActivity] snapshot failed", (error as Error).message); return null; }
}
async function readSnapshot(q: Q, bookingId: number): Promise<BookingSnapshot | null> {
  const [row] = await q.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!row) return null;
  const jobs = await q.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
  const timeZone = row.requestedTimeZone || TZ;
  return {
    booking: { requestedLocalDate: row.requestedLocalDate, requestedLocalTime: row.requestedLocalTime, recurrence: row.recurrence, serviceName: row.serviceName,
      firstCleaningTotalCents: row.firstCleaningTotalCents, futureVisitTotalCents: row.futureVisitTotalCents ?? null, extras: extrasText(row.extras),
      companyNotes: row.companyNotes ?? null, status: row.status, customerName: row.customerName ?? null, customerEmail: row.customerEmail ?? null, address: row.address ?? null },
    visits: new Map(jobs.map(job => [job.id, { date: job.jobDate, time: operationalBookingLocalTime(job.serviceDateTime, timeZone), status: job.bookingStatus,
      amount: job.jobTotalCents ?? null, team: job.teamName ?? null, notes: job.customerNotes ?? null, frequency: job.frequency ?? null }])),
  };
}

const LABELS: Record<string, string> = { requestedLocalDate: "Booking date", requestedLocalTime: "Booking time", recurrence: "Frequency", serviceName: "Service",
  firstCleaningTotalCents: "First visit price", futureVisitTotalCents: "Later visit price", extras: "Extras", companyNotes: "General instructions", status: "Booking status",
  customerName: "Customer name", customerEmail: "Email", address: "Address" };

/** Record what changed between the two snapshots. Nothing is written when nothing changed. Returns the record. */
export async function recordBookingChange(q: Q, input: { bookingId: number; source: BookingChangeRecord["source"]; actor: ChangeActor;
  scope: BookingChangeRecord["scope"]; jobId: number | null; before: BookingSnapshot | null; after: BookingSnapshot | null; now?: Date }): Promise<BookingChangeRecord | null> {
  if (!input.before || !input.after) return null;
  const changes: BookingChangeRecord["changes"] = [];
  for (const field of Object.keys(LABELS)) {
    const before = input.before.booking[field] ?? null, after = input.after.booking[field] ?? null;
    if (before !== after) changes.push({ field, label: LABELS[field], before, after });
  }
  const moved: BookingChangeRecord["visits"]["moved"] = [], added: BookingChangeRecord["visits"]["added"] = [], removed: BookingChangeRecord["visits"]["removed"] = [];
  const gone = (status: string | null | undefined) => ["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(String(status ?? "").trim().toLowerCase());
  for (const [id, now] of Array.from(input.after.visits.entries())) {
    const was = input.before.visits.get(id);
    if (!was) { if (!gone(now.status)) added.push({ jobId: id, date: now.date }); continue; }
    if (was.date !== now.date || was.time !== now.time) moved.push({ jobId: id, from: { date: was.date, time: was.time }, to: { date: now.date, time: now.time } });
    if (!gone(was.status) && gone(now.status)) removed.push({ jobId: id, date: was.date, status: now.status });
    if (input.jobId === id) {
      if (was.amount !== now.amount) changes.push({ field: "jobTotalCents", label: "Appointment price", before: was.amount, after: now.amount });
      if (was.frequency !== now.frequency) changes.push({ field: "frequency", label: "Frequency", before: was.frequency, after: now.frequency });
      if (was.team !== now.team && input.source === "booking_crm" && input.scope === "visit") changes.push({ field: "teamName", label: "Appointment team", before: was.team, after: now.team ?? "Unassigned" });
      if (was.notes !== now.notes && input.source === "customer_portal_note") changes.push({ field: "customerNotes", label: "Appointment notes", before: was.notes, after: now.notes });
    }
  }
  for (const [id, was] of Array.from(input.before.visits.entries())) if (!input.after.visits.has(id) && !gone(was.status)) removed.push({ jobId: id, date: was.date, status: "removed" });
  if (!changes.length && !moved.length && !added.length && !removed.length) return null;
  const slot = input.jobId ? input.before.visits.get(input.jobId) ?? input.after.visits.get(input.jobId) : null;
  const record: BookingChangeRecord = { version: 1, kind: "booking_change", bookingId: input.bookingId, source: input.source, actor: input.actor, at: (input.now ?? new Date()).getTime(),
    scope: input.scope, jobId: input.jobId, appointment: slot ? { date: slot.date, time: slot.time } : null, changes, visits: { moved, added, removed } };
  await q.insert(opsChatMessages).values({ channel: "booking_activity", quickAction: BOOKING_CHANGE_ACTION, authorName: input.actor.name.slice(0, 128),
    authorRole: input.actor.type === "staff" ? "office" : "customer", body: `Booking change (${input.source})`.slice(0, 500), cardStatus: "resolved",
    metadata: JSON.stringify(record), lastActivityAt: record.at });
  return record;
}

/** Never throws: a history record that can't be written is logged and never blocks or undoes the change. Inside the
 * change's transaction (MySQL keeps the transaction usable after a failed statement) the record commits with the change. */
export async function recordBookingChangeSafely(q: Q, input: Parameters<typeof recordBookingChange>[1]) {
  try { return await recordBookingChange(q, input); } catch (error) { console.warn("[BookingActivity] record failed", (error as Error).message); return null; }
}

const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
export async function bookingChangeHistory(q: Q, bookingId: number): Promise<BookingChangeRecord[]> {
  const rows = rowsOf(await q.execute(sql`SELECT metadata FROM ops_chat_messages WHERE channel = 'booking_activity' AND quickAction = ${BOOKING_CHANGE_ACTION}
    AND metadata LIKE ${`%"bookingId":${bookingId},%`} ORDER BY id ASC LIMIT 2000`));
  return rows.flatMap(row => {
    let value: unknown;
    try { value = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata; } catch { return []; }
    const parsed = bookingChangeRecordSchema.safeParse(value);
    return parsed.success && parsed.data.bookingId === bookingId ? [parsed.data] : [];
  });
}

// ───────────── Timeline ─────────────
export type ActorType = "staff" | "ai" | "ai_approved" | "customer" | "system" | "launch27" | "team";
export type ActivityCategory = "booking" | "schedule" | "price" | "extras" | "team" | "notes" | "cancel" | "notification" | "import";
export interface ActivityEntry {
  key: string; at: number; category: ActivityCategory; actorType: ActorType; actor: string; approvedBy?: string | null;
  title: string; lines: string[]; appointment: { date: string; time: string | null } | null; scope: string | null; reason: string | null; source: string | null;
  privateNote?: boolean;
}
const money = (cents: unknown) => typeof cents === "number" ? `$${(cents / 100).toFixed(2)}` : "—";
const dateLabel = (date: string | null | undefined) => date ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—";
const timeLabel = (time: string | null | undefined) => {
  if (!time || !/^\d{2}:\d{2}/.test(time)) return "";
  const [h, m] = time.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const slot = (date: string | null | undefined, time: string | null | undefined) => `${dateLabel(date)}${time ? `, ${timeLabel(time)}` : ""}`;
const FREQUENCY: Record<string, string> = { "one-time": "One time", weekly: "Weekly", biweekly: "Every 2 weeks", triweekly: "Every 3 weeks", fourweekly: "Every 4 weeks", monthly: "Monthly" };
const show = (field: string, value: string | number | null) => value === null || value === "" ? "none"
  : /Cents$/.test(field) ? money(value) : field === "recurrence" ? FREQUENCY[String(value)] ?? String(value)
  : field === "requestedLocalDate" ? dateLabel(String(value)) : field === "requestedLocalTime" ? timeLabel(String(value)) : String(value);
const SCOPE = { visit: "This appointment only", schedule: "This and future appointments", booking: "Whole booking" } as const;
const SOURCE: Record<BookingChangeRecord["source"], string> = { booking_crm: "Booking CRM", booking_crm_extras: "Booking CRM", booking_crm_cancel: "Booking CRM",
  day_board: "Day Board", day_board_cancel: "Day Board", customer_upsell: "Customer (after booking)", customer_portal_note: "Customer portal", customer_portal: "My Home (customer)" };
const FUNNEL_SOURCE: Record<string, string> = { "book-page": "Website", "customer-booking-link": "Booking link from staff", "madison-quote": "Quote link", internal: "Staff" };
const NOTIFY: Record<string, string> = { purchaser_sms: "Customer booking confirmation (text)", cs_sms: "Office alert (text)", owner_sms: "Owner alert (text)", command_chat: "Command chat alert" };

/** Everything the Activity tab shows for one booking, newest first. Staff only. */
export async function bookingActivity(q: Q, bookingId: number) {
  const [booking] = await q.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!booking) return null;
  const timeZone = booking.requestedTimeZone || TZ;
  const marker = getLaunch27MigrationMarker(booking.priceSnapshot);
  const migrated = Boolean(marker) || booking.source === "launch27_migration";
  const [funnel] = await q.select({ source: bookingFunnelRecords.source }).from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, booking.id)).limit(1);
  const jobs = await q.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id));
  const jobOf = new Map(jobs.map(job => [job.id, job]));
  const slotOf = (jobId: number | null | undefined) => {
    const job = jobId ? jobOf.get(jobId) : null;
    return job ? { date: job.jobDate, time: operationalBookingLocalTime(job.serviceDateTime, timeZone) } : null;
  };
  const entries: ActivityEntry[] = [];
  const add = (entry: Omit<ActivityEntry, "lines" | "appointment" | "scope" | "reason" | "source"> & Partial<ActivityEntry>) =>
    entries.push({ lines: [], appointment: null, scope: null, reason: null, source: null, ...entry });

  // Origin.
  const bookedBy = migrated ? null : booking.bookedByAgentName ?? null;
  const sourceLabel = migrated ? "Launch27" : funnel?.source ? FUNNEL_SOURCE[funnel.source] ?? funnel.source : bookedBy ? "Staff" : "Website";
  const origin = {
    source: sourceLabel,
    bookedBy: migrated ? null : bookedBy ?? (sourceLabel === "Website" ? "Customer (website)" : null),
    createdAt: migrated ? null : booking.createdAt.getTime(),
    importedAt: marker ? Date.parse(marker.migratedAt) : null,
    importedBy: marker?.migratedBy?.agentName ?? null,
  };
  if (!migrated) add({ key: "created", at: booking.createdAt.getTime(), category: "booking", actorType: bookedBy ? "staff" : "customer", actor: bookedBy ?? "Customer",
    title: "Booking created", source: sourceLabel });   // today's values are not the original ones, so none are shown
  if (marker) add({ key: "imported", at: Date.parse(marker.migratedAt), category: "import", actorType: "launch27", actor: "Launch27 import", title: "Imported from Launch27",
    lines: [`Imported by ${marker.migratedBy?.agentName ?? "Not recorded"}`, `${marker.launch27BookingIds.length} Launch27 appointment(s) · ${marker.launch27Frequency}`] });

  // AI booking changes (with their notifications). Their own appointment/team changes are not shown again below.
  const ai = await bookingChangeRecords(q as Db, [booking.id]);
  const aiTimes: number[] = [];
  for (const record of ai) {
    const execution = record.execution!;
    aiTimes.push(execution.at);
    const autonomous = execution.by.id === "leadflow-ai";
    const proposedByAi = record.source === "claude";
    const actorType: ActorType = autonomous ? "ai" : proposedByAi ? "ai_approved" : "staff";
    const change = execution.change, type = record.request.type;
    const lines: string[] = [];
    let title = "Booking changed by AI", category: ActivityCategory = "schedule", scope: string | null = null;
    if (type === "reschedule_visit") {
      title = "Appointment rescheduled";
      lines.push(`${slot(execution.previous.date, execution.previous.time)} → ${slot(execution.expected.date, execution.expected.time)}`);
      scope = execution.series ? "Recurring schedule" : SCOPE.visit;
      if (execution.series) lines.push(`${execution.series.moved.length} appointment(s) moved; later ones follow the new schedule`);
    } else if (type === "book_again") {
      // Book again by text (owner, 2026-12-01): the new booking, copied from the customer's last one.
      title = "Booked again by text"; scope = SCOPE.booking;
      lines.push(`${slot(execution.expected.date, execution.expected.time)} · one-time · copied from ${execution.bookAgain?.sourcePublicBookingNumber ?? "an earlier booking"}`);
    } else if (type === "cancel_visit" && !change) { title = "Booking cancelled"; category = "cancel"; scope = SCOPE.booking; }
    else if (change?.kind === "skip_visit") { title = "Appointment skipped"; category = "cancel"; scope = SCOPE.visit; }
    else if (change?.kind === "update_instructions") { title = "Appointment instructions added"; category = "notes"; lines.push(change.instructions ?? ""); scope = change.scope === "future" ? "This and future appointments" : SCOPE.visit; }
    else if (change?.kind === "reassign_team") { title = "Team changed"; category = "team"; lines.push(`${change.original.teamName ?? "No team"} → ${change.team?.name ?? "—"}`); scope = change.scope === "future" ? "This and future appointments" : SCOPE.visit; }
    if (record.verification) lines.push(record.verification.outcome === "verified" ? "Checked afterwards: done" : `Not verified: ${record.verification.explanation}`);
    add({ key: `ai:${record.taskId}:${execution.at}`, at: execution.at, category, actorType, actor: autonomous ? "Instinct AI" : proposedByAi ? "Instinct AI" : execution.by.name,
      approvedBy: !autonomous && proposedByAi ? execution.by.name : null, title, lines: lines.filter(Boolean), scope,
      appointment: { date: execution.previous.date, time: execution.previous.time }, source: proposedByAi ? "Customer message" : "Booking task",
      reason: record.request.evidenceQuote ? `"${record.request.evidenceQuote}"` : null });
    for (const step of record.history) {
      if (step.action === "confirmation_sent") add({ key: `ai:${record.taskId}:${step.at}:confirm`, at: step.at, category: "notification", actorType: autonomous ? "ai" : "staff",
        actor: autonomous ? "Instinct AI" : step.actor?.name ?? "Staff", title: "Customer notified (text)", lines: record.confirmation?.text ? [record.confirmation.text] : [] });
      if (step.action === "confirmation_failed") add({ key: `ai:${record.taskId}:${step.at}:confirmfail`, at: step.at, category: "notification", actorType: "system", actor: "System",
        title: "Customer notification failed", lines: step.note ? [step.note] : [] });
      if (step.action === "team_notice_sent") add({ key: `ai:${record.taskId}:${step.at}:team`, at: step.at, category: "notification", actorType: autonomous ? "ai" : "staff",
        actor: autonomous ? "Instinct AI" : step.actor?.name ?? "Staff", title: "Team notified (text)", lines: step.note ? [step.note] : [] });
      if (step.action === "team_notice_failed") add({ key: `ai:${record.taskId}:${step.at}:teamfail`, at: step.at, category: "notification", actorType: "system", actor: "System",
        title: "Team notification failed", lines: step.note ? [step.note] : [] });
    }
  }

  // Team assignments (who assigned which team, from the assignment records).
  const assignments = await q.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, booking.id)).orderBy(asc(bookingAssignments.assignedAt), asc(bookingAssignments.id));
  const agentIds = Array.from(new Set(assignments.map(row => row.assignedByAgentId).filter((id): id is number => typeof id === "number")));
  const names = new Map((agentIds.length ? await q.select({ id: agents.id, name: agents.name }).from(agents).where(inArray(agents.id, agentIds)) : []).map(row => [row.id, row.name]));
  let previousTeam: string | null = null, importRowSeen = false;
  for (const row of assignments) {
    const at = (row.assignedAt ?? row.createdAt).getTime();
    // Only the assignment the migration itself created belongs to the import entry.
    const partOfImport = Boolean(marker && !importRowSeen && Math.abs(at - Date.parse(marker.migratedAt)) < 10 * 60_000);
    if (partOfImport) importRowSeen = true;
    const byAi = aiTimes.some(time => Math.abs(time - at) < 10_000);
    if (!partOfImport && !byAi) add({ key: `assign:${row.id}`, at, category: "team", actorType: row.assignedByAgentId ? "staff" : "system",
      actor: row.assignedByAgentId ? names.get(row.assignedByAgentId) ?? `Staff #${row.assignedByAgentId}` : "Not recorded",
      title: previousTeam ? "Team changed" : "Team assigned", lines: [previousTeam ? `${previousTeam} → ${row.teamName}` : row.teamName ?? "Team"], scope: "Booking's team" });
    previousTeam = row.teamName;
  }

  // Manual amounts (price changes with who and when).
  const amounts = nativeBookingManualAmountsSchema.safeParse(booking.manualAmountOverrides);
  if (amounts.success) for (const event of amounts.data.history) add({ key: `amount:${event.command.requestId}`, at: Date.parse(event.timestamp), category: "price", actorType: "staff",
    actor: event.actor.name, title: "Price updated", lines: [`${money(event.command.expectedAmountCents)} → ${money(event.command.amountCents)}`],
    appointment: { date: event.command.expectedDate, time: null }, scope: event.command.scope === "visit" ? SCOPE.visit : "This and future appointments" });

  // Notes.
  for (const note of await bookingNoteRecords(q, [booking.id])) {
    const by = note.by.name;
    if (note.kind === "general_instructions") add({ key: `note:${note.at}:g`, at: note.at, category: "notes", actorType: "staff", actor: by,
      title: note.text ? (note.previousText ? "General note updated" : "General note added") : "General note cleared", scope: "All upcoming appointments",
      lines: note.text ? [note.text, ...(note.previousText ? [`Before: ${note.previousText}`] : [])] : [`Before: ${note.previousText ?? "none"}`] });
    else if (note.kind === "appointment_instructions") add({ key: `note:${note.at}:a`, at: note.at, category: "notes", actorType: "staff", actor: by, title: "Appointment note added",
      lines: [note.text ?? ""], appointment: note.jobId ? slotOf(note.jobId) ?? { date: note.jobDate ?? "", time: null } : { date: note.jobDate ?? "", time: null }, scope: SCOPE.visit });
    else if (note.kind === "office_note") add({ key: `note:${note.at}:o`, at: note.at, category: "notes", actorType: "staff", actor: by, title: "Private staff note added", lines: [note.text ?? ""], privateNote: true });
    else if ((note.kind === "note_edit" || note.kind === "note_delete") && note.target) {
      // Edits and deletes (owner, 2026-12-12): who, when, and the text before.
      const deleted = note.kind === "note_delete", target = note.target;
      const name = target.type === "appointment" ? "Appointment note" : target.type === "staff" ? "Private staff note" : target.type === "customer" ? "Customer note" : "Launch27 note";
      const lines = deleted ? [`Deleted: ${note.previousText ?? ""}`] : [note.text ?? "", `Before: ${note.previousText ?? ""}`];
      add({ key: `note:${note.at}:${note.kind}:${target.type}`, at: note.at, category: "notes", actorType: "staff", actor: by, title: `${name} ${deleted ? "deleted" : "edited"}`, lines,
        ...(target.type === "appointment" ? { appointment: slotOf(target.jobId) ?? { date: note.jobDate ?? "", time: null }, scope: SCOPE.visit } : {}),
        ...(target.type === "staff" ? { privateNote: true } : {}) });
    }
  }

  // Staff cancel / skip / reinstate.
  const recordedIds = new Set<number>();
  for (const note of await bookingActivityRecords(q, [booking.id])) {
    note.created.forEach(row => recordedIds.add(row.jobId));
    const titles: Record<string, string> = { cancel_appointment: "Appointment cancelled", skip_appointment: "Appointment skipped", cancel_schedule: "Recurring schedule cancelled",
      cancel_booking: "Booking cancelled", reinstate_appointment: "Appointment reinstated", reinstate_schedule: booking.recurrence === "one-time" ? "Booking reinstated" : "Recurring schedule reinstated" };
    const first = note.affected[0];
    add({ key: `act:${note.at}:${note.kind}`, at: note.at, category: "cancel", actorType: "staff", actor: note.by.name, title: titles[note.kind] ?? note.kind, reason: note.reason,
      appointment: first ? { date: first.date, time: first.time } : null,
      scope: note.kind === "cancel_appointment" || note.kind === "skip_appointment" || note.kind === "reinstate_appointment" ? SCOPE.visit
        : note.kind === "cancel_booking" ? SCOPE.booking : "Recurring schedule",
      lines: [
        ...(note.affected.length > 1 ? [`${note.affected.length} appointments: ${note.affected.slice(0, 6).map(row => dateLabel(row.date)).join(", ")}${note.affected.length > 6 ? "…" : ""}`] : []),
        ...note.created.map(row => `Next appointment kept: ${dateLabel(row.date)}`),
        ...note.paymentAttention,
      ] });
  }

  // Changes recorded by the staff / Day Board / customer paths.
  for (const record of await bookingChangeHistory(q, booking.id)) {
    record.visits.added.forEach(row => recordedIds.add(row.jobId));
    const lines = record.changes.map(change => `${change.label}: ${show(change.field, change.before)} → ${show(change.field, change.after)}`);
    for (const move of record.visits.moved.slice(0, 8)) lines.push(`${slot(move.from.date, move.from.time)} → ${slot(move.to.date, move.to.time)}`);
    if (record.visits.moved.length > 8) lines.push(`…and ${record.visits.moved.length - 8} more appointments moved`);
    if (record.visits.added.length) lines.push(`Appointments added: ${record.visits.added.slice(0, 6).map(row => dateLabel(row.date)).join(", ")}${record.visits.added.length > 6 ? "…" : ""}`);
    if (record.visits.removed.length) lines.push(`Appointments removed: ${record.visits.removed.slice(0, 6).map(row => dateLabel(row.date)).join(", ")}${record.visits.removed.length > 6 ? "…" : ""}`);
    const fields = new Set(record.changes.map(change => change.field));
    const cancelled = record.source === "booking_crm_cancel" || record.source === "day_board_cancel";
    const title = cancelled ? (record.source === "day_board_cancel" ? "Appointment cancelled" : "Booking cancelled")
      : record.visits.moved.length || fields.has("requestedLocalDate") || fields.has("requestedLocalTime") ? "Appointment rescheduled"
      : fields.has("recurrence") || fields.has("frequency") ? "Frequency changed"
      : fields.has("firstCleaningTotalCents") || fields.has("futureVisitTotalCents") || fields.has("jobTotalCents") ? "Price updated"
      : fields.has("extras") ? "Extras updated" : fields.has("serviceName") ? "Service changed"
      : fields.has("customerNotes") ? "Appointment notes changed by customer" : fields.has("companyNotes") ? "General note updated"
      : fields.has("teamName") ? "Appointment team changed" : "Booking updated";
    const category: ActivityCategory = cancelled ? "cancel" : title === "Appointment rescheduled" || title === "Frequency changed" ? "schedule"
      : title === "Price updated" ? "price" : title === "Extras updated" || title === "Service changed" ? "extras" : title.includes("note") ? "notes" : "booking";
    add({ key: `chg:${record.at}:${record.source}`, at: record.at, category, actorType: record.actor.type === "customer" ? "customer" : "staff", actor: record.actor.name,
      title, lines, appointment: record.appointment, scope: record.scope ? SCOPE[record.scope] : null, source: SOURCE[record.source] });
  }

  // Team portal corrections (owner, 2026-12-13): Reopen job and Remove photo, by staff in the Booking CRM.
  for (const record of await portalJobChangeRecords(q, booking.id)) {
    const appointment = slotOf(record.leadflowJobId) ?? { date: record.appointment.date, time: operationalBookingLocalTime(record.appointment.serviceDateTime, timeZone) };
    const when = (at: number | null) => at === null ? null : new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ });
    const lines: string[] = [];
    if (record.action === "reopen" && record.previous) {
      const was = record.previous.jobStatus === "completed" ? "Completed" : record.previous.jobStatus ? record.previous.jobStatus.replace(/_/g, " ") : "Signed off";
      lines.push(`Was: ${was}${record.previous.portalTeam ? ` by ${record.previous.portalTeam}` : ""}${when(record.previous.updatedAt) ? ` (${when(record.previous.updatedAt)})` : ""}`);
      if (record.previous.signedOffAt !== null) lines.push(`${record.previous.customerNotHome ? "Customer not home" : "Customer sign-off"} removed (${when(record.previous.signedOffAt)})`);
      lines.push(...record.effects.filter(effect => !/sign-off/i.test(effect)), "Nothing was sent to the customer or the team");
    } else if (record.photo) {
      lines.push(`${record.photo.photoType === "before" ? "Before" : record.photo.photoType === "after" ? "After" : "Job"} photo${record.photo.uploadedBy ? ` added by ${record.photo.uploadedBy}` : ""}${when(record.photo.uploadedAt) ? ` (${when(record.photo.uploadedAt)})` : ""}`);
    }
    add({ key: `portal:${record.at}:${record.action}:${record.photo?.id ?? record.leadflowJobId}`, at: record.at, category: "booking", actorType: "staff", actor: record.actor.name,
      title: record.action === "reopen" ? "Team portal job reopened" : "Team portal photo removed", lines, appointment, scope: SCOPE.visit, source: "Booking CRM" });
  }

  // Appointments added by the nightly schedule (grouped per night), excluding those another record already explains.
  const importAt = marker ? Date.parse(marker.migratedAt) : null;
  const byNight = new Map<string, string[]>();
  for (const job of jobs) {
    if (job.origin !== "leadflow_recurrence" || recordedIds.has(job.id)) continue;
    const created = job.createdAt?.getTime?.() ?? null;
    if (!created || (importAt && Math.abs(created - importAt) < 10 * 60_000) || created - booking.createdAt.getTime() < 60_000) continue;
    const night = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(created));
    byNight.set(night, [...(byNight.get(night) ?? []), job.jobDate]);
  }
  for (const [night, dates] of Array.from(byNight.entries())) {
    const at = Math.max(...jobs.filter(job => job.origin === "leadflow_recurrence" && new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(job.createdAt) === night).map(job => job.createdAt.getTime()));
    add({ key: `auto:${night}`, at, category: "schedule", actorType: "system", actor: "System", title: "Next appointments added",
      lines: [Array.from(new Set(dates)).sort().map(date => dateLabel(date)).join(", ")], scope: "Recurring schedule" });
  }

  // New-booking notifications.
  for (const row of await q.select().from(bookingNotificationDeliveries).where(eq(bookingNotificationDeliveries.bookingId, booking.id))) {
    if (!["sent", "failed"].includes(row.status)) continue;
    add({ key: `notify:${row.id}`, at: row.updatedAt.getTime(), category: "notification", actorType: "system", actor: "System",
      title: `${NOTIFY[row.channel] ?? row.channel} ${row.status === "sent" ? "sent" : "failed"}`, lines: row.status === "failed" && row.errorMessage ? [row.errorMessage.slice(0, 200)] : [] });
  }

  return { bookingId: booking.id, migrated, origin, entries: entries.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key)) };
}
