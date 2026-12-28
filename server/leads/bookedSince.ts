/**
 * Which of these phones booked after their own sales conversation started (owner, 2026-12-25: people who had booked
 * still showed on the Follow-ups card, and the follow-up texts could still go to them, because only LeadFlow bookings and
 * the conversation's Booked flag were checked; bookings made in Launch27 were missed).
 *
 * Booked = any of these, made at or after the phone's own start (its conversation / plan start, less 10 minutes):
 *   - a conversation for the phone marked Booked (when it was booked),
 *   - a LeadFlow booking (not cancelled),
 *   - a cleaning added to the schedule (Launch27 or LeadFlow job, not cancelled),
 *   - a booking record at stage booked (the same record the Leads card counts; a cancelled one has stage cancelled).
 * Bookings from before the conversation never count, so a returning customer asking for a new cleaning stays in. Visits
 * that only continue a schedule that already existed do not count either: the automatic LeadFlow repeats, and a
 * recurring Launch27 visit whose phone already had that same recurring schedule before the conversation.
 * Phone numbers are matched on their last 10 digits on the schedule (its numbers are written many ways); bookings,
 * booking records and conversations store +1XXXXXXXXXX and are matched with their phone indexes.
 * Reads only: 4 small queries, plus a 5th only when a new recurring Launch27 visit needs its schedule's history checked.
 */
import { sql } from "drizzle-orm";
import { samePhone10 } from "./phone10";

interface Executor { execute(query: any): Promise<any> }

/** A booking made up to 10 minutes before the conversation was opened still counts (same margin as the lead readers). */
export const BOOKED_BEFORE_START_MS = 10 * 60_000;

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const ten = (value: unknown): string | null => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : typeof value === "number" ? String(value) : "";
  return digits.length >= 10 ? digits.slice(-10) : null;
};
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : new Date(String(value).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(value)) ? "" : "Z")).getTime();
  return Number.isFinite(ms) ? ms : null;
};
/** The New York calendar day of a moment, as the schedule stores it (YYYY-MM-DD). */
export const easternDay = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
/** "Weekly", "Every 2 weeks", "Monthly (10%OFF)" … are recurring; empty, "One time", "Once" are not. */
export const isRecurringFrequency = (value: unknown): boolean =>
  typeof value === "string" && value.trim() !== "" && !/one[\s-]*time|^\s*once\b|single/i.test(value);
const frequencyKey = (value: unknown) => String(value ?? "").trim().toLowerCase();
const DIGITS = sql`RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10)`;

/** `starts`: phone (last 10 digits) → when that phone's conversation / plan started. */
export async function readBookedSince(db: Executor, starts: Map<string, number>): Promise<Set<string>> {
  const from = new Map<string, number>();
  starts.forEach((ms, phone) => {
    const key = ten(phone);
    if (key && Number.isFinite(ms)) from.set(key, Math.min(from.get(key) ?? Infinity, ms - BOOKED_BEFORE_START_MS));
  });
  const booked = new Set<string>();
  if (!from.size) return booked;
  const keys = Array.from(from.keys());
  const earliest = new Date(Math.min(...Array.from(from.values())));
  const tens = sql.join(keys.map(key => sql`${key}`), sql`, `);
  const variants = sql.join(keys.flatMap(key => [`+1${key}`, key, `1${key}`]).map(p => sql`${p}`), sql`, `);
  const counts = (phone: unknown, at: unknown) => {
    const key = ten(phone), ms = msOf(at);
    return key !== null && ms !== null && from.has(key) && ms >= from.get(key)! ? key : null;
  };
  const [sessions, bookings, records, jobs] = await Promise.all([
    db.execute(sql`SELECT leadPhone AS phone, COALESCE(bookedAt, updatedAt) AS at FROM conversation_sessions
      WHERE leadPhone IN (${variants}) AND ${samePhone10(keys.flatMap(key => [`+1${key}`, key, `1${key}`]))} AND isBooked = 1 AND updatedAt >= ${earliest} LIMIT 1000`),
    db.execute(sql`SELECT customerPhone AS phone, createdAt AS at FROM bookings
      WHERE customerPhone IN (${variants}) AND createdAt >= ${earliest} AND status NOT IN ('cancelled', 'canceled') LIMIT 1000`),
    db.execute(sql`SELECT customerPhone AS phone, createdAt AS at FROM booking_funnel_records
      WHERE customerPhone IN (${variants}) AND stage = 'booked' AND createdAt >= ${earliest} LIMIT 1000`),
    // A cleaning booked after the conversation started is dated on or after that day, so the day narrows the read.
    db.execute(sql`SELECT customerPhone AS phone, createdAt AS at, frequency, origin FROM leadflow_jobs
      WHERE jobDate >= ${easternDay(earliest.getTime())} AND createdAt >= ${earliest} AND origin <> 'leadflow_recurrence'
        AND bookingStatus NOT IN ('cancelled', 'canceled') AND ${DIGITS} IN (${tens}) LIMIT 2000`),
  ]);
  for (const row of [...rowsOf(sessions), ...rowsOf(bookings), ...rowsOf(records)]) {
    const key = counts(row.phone, row.at);
    if (key) booked.add(key);
  }
  // Schedule rows: a recurring visit only counts if that phone's recurring schedule (same frequency) is new since the start.
  const recurring: Array<{ key: string; frequency: string }> = [];
  for (const row of rowsOf(jobs)) {
    const key = counts(row.phone, row.at);
    if (!key || booked.has(key)) continue;
    if (isRecurringFrequency(row.frequency)) recurring.push({ key, frequency: frequencyKey(row.frequency) });
    else booked.add(key);
  }
  const open = recurring.filter(item => !booked.has(item.key));
  if (open.length) {
    const phones = sql.join(Array.from(new Set(open.map(item => item.key))).map(key => sql`${key}`), sql`, `);
    const history = rowsOf(await db.execute(sql`SELECT ${DIGITS} AS phone, frequency, MIN(createdAt) AS firstAt FROM leadflow_jobs
      WHERE ${DIGITS} IN (${phones}) AND bookingStatus NOT IN ('cancelled', 'canceled') GROUP BY 1, 2 LIMIT 2000`));
    const firstAt = new Map<string, number>();
    for (const row of history) {
      const key = ten(row.phone), ms = msOf(row.firstAt);
      if (key !== null && ms !== null) firstAt.set(`${key}|${frequencyKey(row.frequency)}`, ms);
    }
    for (const item of open) {
      const first = firstAt.get(`${item.key}|${item.frequency}`);
      if (first === undefined || first >= from.get(item.key)!) booked.add(item.key);
    }
  }
  return booked;
}
