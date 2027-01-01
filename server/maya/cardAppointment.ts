/**
 * The appointment a card is about (owner-approved 2027-01-01: "Use the actual appointment associated with the task as the
 * authoritative deadline. Do not simply choose the earliest booking associated with either phone number." and "All
 * appointment-related reminders must occur early enough to be useful before the appointment").
 *
 * In this order:
 * 1. The visit its teammate named when they finished the card (finish_card appointment), once code found it on the schedule
 *    for someone on the card (the card's contact, or who its messages are for). Saved on the teammate's own message
 *    (agentFollowThrough.appointment): the card row itself is left exactly as it is.
 * 2. The visit of the card's booking change (after the change: where the visit is now).
 * 3. A visit a message on the card was written for (a `leadflow:job:N` record).
 * None of these: null, and the checks go by the card's contact's next cleaning, as before.
 */
import { sql } from "drizzle-orm";
import { easternToMs } from "../leads/leadFollowUpRules";
import { objectOf } from "./cardNews";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type CardAppointment = { at: number; date: string; time: string | null; jobId: number | null; source: "named" | "change" | "message" };

const rowsOf = (result: unknown): Array<Record<string, unknown>> => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : []) as Array<Record<string, unknown>>;
const last10 = (value: unknown) => String(value ?? "").replace(/\D/g, "").slice(-10);
const NOT_COMING = new Set(["cancelled", "canceled", "rescheduled", "skipped", "missing_from_launch27"]);
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "HH:MM" from a time text ("10:30", "2027-01-02 10:30:00", "10:30 AM"); null when there is none. */
export function timeOf(value: unknown): string | null {
  const match = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?/i.exec(String(value ?? ""));
  if (!match) return null;
  let hour = Number(match[1]);
  const pm = match[3]?.toLowerCase().startsWith("p"), am = match[3]?.toLowerCase().startsWith("a");
  if (pm && hour < 12) hour += 12;
  if (am && hour === 12) hour = 0;
  return hour <= 23 ? `${String(hour).padStart(2, "0")}:${match[2]}` : null;
}
/** When it starts, New York time (9 AM when the time isn't known, as the next-cleaning check does). */
export function startMs(date: string, time: string | null): number | null {
  const day = DATE.exec(date);
  if (!day) return null;
  const [hour, minute] = (time ?? "09:00").split(":").map(Number);
  return easternToMs(Number(day[1]), Number(day[2]), Number(day[3]), hour!, minute!);
}
const appointment = (date: string, time: string | null, jobId: number | null, source: CardAppointment["source"]): CardAppointment | null => {
  const at = startMs(date, time);
  return at === null ? null : { at, date, time, jobId, source };
};

/** What the teammate said with finish_card: "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (New York). Null when it isn't that. */
export function readAppointmentInput(value: unknown): { date: string; time: string | null } | null {
  const match = /^\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?))?\s*$/i.exec(String(value ?? ""));
  return match ? { date: match[1]!, time: match[2] ? timeOf(match[2]) : null } : null;
}

/** Finds the named visit on the schedule: that day, for one of these phones, not cancelled. With a time, the one closest to it. */
export async function findNamedVisit(db: Db, named: { date: string; time: string | null }, phones: readonly (string | null | undefined)[]): Promise<CardAppointment | null> {
  const keys = Array.from(new Set(phones.map(last10).filter((key) => key.length === 10)));
  if (!keys.length || !DATE.test(named.date)) return null;
  const rows = rowsOf(await db.execute(sql`SELECT id, jobDate, serviceDateTime, bookingStatus FROM leadflow_jobs WHERE jobDate = ${named.date}
    AND RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10) IN (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`));
  const found = rows.filter((row) => !NOT_COMING.has(String(row.bookingStatus ?? "").trim().toLowerCase()))
    .flatMap((row) => { const found = appointment(named.date, timeOf(row.serviceDateTime), Number(row.id) || null, "named"); return found ? [found] : []; });
  if (!found.length) return null;
  const wanted = named.time ? startMs(named.date, named.time)! : null;
  return found.sort((a, b) => (wanted === null ? a.at - b.at : Math.abs(a.at - wanted) - Math.abs(b.at - wanted)))[0]!;
}

/** The appointment the teammate named on this card, newest first (saved on their own messages in its thread). */
export function namedAppointment(rows: ReadonlyArray<{ metadata: string | null }>): CardAppointment | null {
  for (const row of rows.slice().reverse()) {
    const saved = objectOf(row.metadata).agentFollowThrough?.appointment;
    if (saved && typeof saved.at === "number" && typeof saved.date === "string") return { at: saved.at, date: saved.date, time: typeof saved.time === "string" ? saved.time : null, jobId: typeof saved.jobId === "number" ? saved.jobId : null, source: "named" };
  }
  return null;
}

/** The visit of the card's booking change: where it is now when the change was made, else the visit it asks about. */
export function changedVisit(records: ReadonlyArray<{ request: { visitDate: string; jobId: number | null }; execution?: { jobId: number; expected: { date: string | null; time: string | null; cancelled: boolean } } | null }>): CardAppointment | null {
  for (const record of records) {
    const done = record.execution;
    if (done?.expected.cancelled) continue;
    if (done?.expected.date) { const found = appointment(done.expected.date, done.expected.time, done.jobId, "change"); if (found) return found; }
    if (!done && record.request.visitDate) { const found = appointment(record.request.visitDate, null, record.request.jobId, "change"); if (found) return found; }
  }
  return null;
}

const JOB_RECORD = /^leadflow:job:(\d+)$/;
/** The visits a message on the card was written for (their `leadflow:job:N` record), newest message first. */
export function messageJobIds(rows: ReadonlyArray<{ metadata: string | null }>): number[] {
  const ids: number[] = [];
  for (const row of rows.slice().reverse()) {
    const items = objectOf(row.metadata).cardSend?.items;
    for (const item of Array.isArray(items) ? items : []) {
      const match = JOB_RECORD.exec(String(item?.input?.record ?? "").trim());
      if (match && !ids.includes(Number(match[1]))) ids.push(Number(match[1]));
    }
  }
  return ids;
}

async function visitOfJob(db: Db, jobId: number, source: CardAppointment["source"]): Promise<CardAppointment | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT jobDate, serviceDateTime, bookingStatus FROM leadflow_jobs WHERE id = ${jobId} LIMIT 1`));
  if (!row || NOT_COMING.has(String(row.bookingStatus ?? "").trim().toLowerCase())) return null;
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(String(row.jobDate ?? ""))?.[1];
  return date ? appointment(date, timeOf(row.serviceDateTime), jobId, source) : null;
}

/** The card's appointment, reading its thread. Never throws. */
export async function readCardAppointment(db: Db, card: { id: number; quickAction?: string | null; metadata?: string | null }): Promise<CardAppointment | null> {
  try {
    const { opsChatMessages } = await import("../../drizzle/schema");
    const { asc, eq } = await import("drizzle-orm");
    const rows = await db.select({ metadata: opsChatMessages.metadata }).from(opsChatMessages).where(eq(opsChatMessages.threadParentId, card.id)).orderBy(asc(opsChatMessages.id));
    return await cardAppointment(db, card, Array.isArray(rows) ? rows : []);
  } catch (error) {
    console.warn(`[After the card] card ${card.id}: its appointment wasn't read:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** The card's appointment (null: none known; the checks then go by the contact's next cleaning, as before). Never throws. */
export async function cardAppointment(db: Db, card: { id: number; quickAction?: string | null; metadata?: string | null }, rows: ReadonlyArray<{ metadata: string | null }>): Promise<CardAppointment | null> {
  try {
    const named = namedAppointment(rows);
    if (named) return named;
    if (card.quickAction === "claude_customer_task") {
      const { recordsOf, changeTaskIds } = await import("../instinct/changeParts");
      const items = objectOf(card.metadata).task?.items;
      const ids = changeTaskIds({ id: card.id, items: Array.isArray(items) ? items : [] } as never);
      const found = changedVisit(Array.from((await recordsOf(db, ids)).values()).map((entry) => entry.record as never));
      if (found?.jobId && found.source === "change" && !found.time) return (await visitOfJob(db, found.jobId, "change")) ?? found;
      if (found) return found;
    }
    for (const jobId of messageJobIds(rows)) { const found = await visitOfJob(db, jobId, "message"); if (found) return found; }
    return null;
  } catch (error) {
    console.warn(`[After the card] card ${card.id}: its appointment wasn't read:`, error instanceof Error ? error.message : error);
    return null;
  }
}
