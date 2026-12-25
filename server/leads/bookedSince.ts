/**
 * Which of these phones booked since a time (owner, 2026-12-25: people who had booked still showed on the Follow-ups
 * card, and the follow-up texts could still go to them, because only LeadFlow bookings and the conversation's Booked flag
 * were checked; bookings made in Launch27 were missed).
 *
 * Booked = any of:
 *   - a conversation for the phone marked Booked (updated since then),
 *   - a LeadFlow booking made since then (not cancelled),
 *   - a cleaning on the schedule (Launch27 or LeadFlow job, not cancelled) added since then or dated on/after that day,
 *   - a booking record at stage booked since then (the same record the Leads card counts).
 * Phone numbers are matched on their last 10 digits, so "(215) 555-0101" and "+12155550101" are the same phone.
 * Reads only.
 */
import { sql } from "drizzle-orm";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const ten = (value: unknown): string | null => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  return digits.length >= 10 ? digits.slice(-10) : null;
};
/** The New York calendar day of a moment, as the schedule stores it (YYYY-MM-DD). */
export const easternDay = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const DIGITS = sql`RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10)`;

export async function readBookedSince(db: Executor, phoneKeys: string[], sinceMs: number): Promise<Set<string>> {
  const keys = Array.from(new Set(phoneKeys.map(ten).filter((key): key is string => key !== null)));
  const booked = new Set<string>();
  if (!keys.length) return booked;
  const since = new Date(sinceMs);
  const tens = sql.join(keys.map(key => sql`${key}`), sql`, `);
  const variants = sql.join(keys.flatMap(key => [`+1${key}`, key, `1${key}`]).map(p => sql`${p}`), sql`, `);
  const [sessions, bookings, jobs, records] = await Promise.all([
    db.execute(sql`SELECT leadPhone AS phone FROM conversation_sessions WHERE leadPhone IN (${variants}) AND isBooked = 1 AND updatedAt >= ${since} LIMIT 1000`),
    db.execute(sql`SELECT customerPhone AS phone FROM bookings WHERE ${DIGITS} IN (${tens}) AND createdAt >= ${since}
      AND status NOT IN ('cancelled', 'canceled') LIMIT 1000`),
    db.execute(sql`SELECT customerPhone AS phone FROM leadflow_jobs WHERE ${DIGITS} IN (${tens})
      AND (createdAt >= ${since} OR jobDate >= ${easternDay(sinceMs)}) AND bookingStatus NOT IN ('cancelled', 'canceled') LIMIT 1000`),
    db.execute(sql`SELECT customerPhone AS phone FROM booking_funnel_records WHERE ${DIGITS} IN (${tens}) AND stage = 'booked'
      AND updatedAt >= ${since} LIMIT 1000`),
  ]);
  for (const row of [sessions, bookings, jobs, records].flatMap(rowsOf)) {
    const key = ten(row.phone);
    if (key && keys.includes(key)) booked.add(key);
  }
  return booked;
}
