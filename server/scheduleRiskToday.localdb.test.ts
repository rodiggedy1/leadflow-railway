// Smart cards part B (owner-approved 2026-12-11): the "may leave" score per appointment and the overdue-regulars list,
// on a REAL local throwaway TiDB with invented customers. Reads only: the test checks nothing is written.
// Skipped unless ETA_TEST_DB points at a local database.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { bookings, leadflowJobs } from "../drizzle/schema";
import { DAY_MS, dateOfDay, dayFromMs } from "../shared/scheduleRiskSignals";
import { readOverdueRegulars, readScheduleDayRisk } from "./scheduleRiskToday";

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const NOW = Date.parse("2031-06-15T15:00:00Z");
const TODAY = dayFromMs(NOW);
const CARD_DAY = TODAY + 5;
const TABLES = ["completed_jobs", "cleaner_jobs", "leadflow_jobs", "bookings"];
const phoneOf = (index: number) => `30355${String(index).padStart(5, "0")}`;
const OVERDUE = phoneOf(1), NEW = phoneOf(2), ON_TIME = phoneOf(3), CANCELLED = phoneOf(4), BOOKING_ONLY = phoneOf(5), NO_NEXT = phoneOf(6);

async function insertMany(table: string, columns: string[], rows: unknown[][]) {
  if (rows.length) await pool.query(`INSERT INTO \`${table}\` (${columns.map(column => `\`${column}\``).join(", ")}) VALUES ?`, [rows]);
}
async function tableCounts() {
  const counts: Record<string, number> = {};
  for (const table of TABLES) counts[table] = Number(((await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``)) as any)[0][0].n);
  return counts;
}
/** Biweekly cleanings on the Completed Jobs list, `count` of them, the last on `lastDay`. */
const cleanings = (phone: string, name: string, lastDay: number, count: number, gap = 14) =>
  Array.from({ length: count }, (_, k) => [1, `+1${phone}`, name, dateOfDay(lastDay - gap * (count - 1 - k)), "Biweekly"]);
let bookingSeq = 0;
async function booking(phone: string, status: string, updatedAtMs: number) {
  const at = new Date(updatedAtMs), k = ++bookingSeq;
  const [row] = await db.insert(bookings).values({ publicBookingNumber: `B-RTODAY${k}`, idempotencyKey: `00000000-0000-4000-9000-${String(k).padStart(12, "0")}`,
    commandHash: "b".repeat(64), source: "public", status, availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Fictional Customer", customerPhone: `+1${phone}`, customerEmail: "fictional@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${k} Example St`, requestedLocalDate: "2031-01-01", requestedLocalTime: "10:00",
    requestedTimeZone: "America/New_York", requestedStartAt: updatedAtMs, recurrence: "biweekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000,
    futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: at, updatedAt: at } as any);
  return Number(row.insertId);
}
async function appointment(phone: string | null, name: string, day: number, bookingId: number | null = null, status = "assigned") {
  const [row] = await db.insert(leadflowJobs).values({ origin: "native", bookingId, jobDate: dateOfDay(day), customerName: name, customerPhone: phone ? `+1${phone}` : null,
    bookingStatus: status, serviceName: "Standard Cleaning", bedrooms: 2, bathrooms: 1, jobTotalCents: 20000 } as any);
  return Number(row.insertId);
}

run("may-leave score and overdue regulars on a real local TiDB (invented customers)", { timeout: 300_000 }, () => {
  const ids: Record<string, number> = {};
  let before: Record<string, number>;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, multipleStatements: true });
    db = drizzle(pool);
    // Overdue: every two weeks for months, last cleaning 42 days ago (4 weeks late today), next appointment in 5 days.
    await insertMany("completed_jobs", ["batchId", "phone", "name", "jobDate", "frequency"], [
      ...cleanings(OVERDUE, "Olive Overdue (fictional)", TODAY - 42, 10),
      ...cleanings(ON_TIME, "Tom Ontime (fictional)", TODAY - 7, 10),
      ...cleanings(CANCELLED, "Cara Cancelled (fictional)", TODAY - 42, 10),
      ...cleanings(BOOKING_ONLY, "Bea Booking (fictional)", TODAY - 56, 10),
      ...cleanings(NO_NEXT, "Ned Nonext (fictional)", TODAY - 35, 10),
    ]);
    // New: one earlier cleaning, recorded only in the team app (phone written differently).
    await insertMany("cleaner_jobs", ["completedJobId", "cleanerProfileId", "cleanerName", "jobDate", "customerPhone", "teamName", "bookingStatus"],
      [[910001, 1, "Fictional Cleaner", dateOfDay(TODAY - 14), `(${NEW.slice(0, 3)}) ${NEW.slice(3, 6)}-${NEW.slice(6)}`, "Team Ivy", "completed"],
       [910002, 1, "Fictional Cleaner", dateOfDay(TODAY - 42), `+1${OVERDUE}`, "Team Oak", "completed"]]);
    // Cancelled the whole schedule 30 days ago: they told us, so they are not "overdue".
    await booking(CANCELLED, "cancelled", (TODAY - 30) * DAY_MS + 15 * 3_600_000);
    // An older appointment with no phone of its own, only its booking's.
    const bookingOnly = await booking(BOOKING_ONLY, "confirmed", NOW);
    ids.overdue = await appointment(OVERDUE, "Olive Overdue (fictional)", CARD_DAY);
    ids.new = await appointment(NEW, "Nina New (fictional)", CARD_DAY);
    ids.onTime = await appointment(ON_TIME, "Tom Ontime (fictional)", CARD_DAY);
    ids.bookingOnly = await appointment(null, "Bea Booking (fictional)", CARD_DAY, bookingOnly);
    ids.noPhone = await appointment(null, "Nobody Phone (fictional)", CARD_DAY);
    // A cancelled appointment is not on the schedule, so it gets no score.
    ids.cancelledJob = await appointment(ON_TIME, "Tom Ontime (fictional)", CARD_DAY, null, "cancelled");
    before = await tableCounts();
  });
  afterAll(async () => { await pool?.end(); });

  it("scores each appointment on the day: overdue red with weeks, new customer's 2nd cleaning amber, regular on time green", async () => {
    const started = Date.now();
    const risk = await readScheduleDayRisk(db, dateOfDay(CARD_DAY));
    const elapsed = Date.now() - started;
    const of = (id: number) => risk.find(row => row.jobId === id);
    // 42 days late today + 5 more = 47 days since the last cleaning, 33 past the usual 14 → 5 weeks.
    expect(of(ids.overdue)).toMatchObject({ tier: "red", overdueWeeks: 5, daysSinceLast: 47, usualGapDays: 14, newCleaningNumber: null });
    expect(of(ids.new)).toMatchObject({ tier: "amber", overdueWeeks: null, newCleaningNumber: 2 });
    expect(of(ids.onTime)).toMatchObject({ tier: "green", overdueWeeks: null, newCleaningNumber: null });
    // Found through the booking's phone: 61 days since the last cleaning → 47 past due → 7 weeks.
    expect(of(ids.bookingOnly)).toMatchObject({ tier: "red", overdueWeeks: 7 });
    expect(of(ids.noPhone)).toMatchObject({ tier: "green", overdueWeeks: null, newCleaningNumber: null, daysSinceLast: null });
    expect(of(ids.cancelledJob)).toBeUndefined();
    expect(await readScheduleDayRisk(db, "2031-01-01")).toEqual([]);
    expect(elapsed).toBeLessThan(5_000);
  });

  it("lists overdue regulars with name, last cleaning, rhythm and the next appointment, and leaves out the others", async () => {
    const list = await readOverdueRegulars(db, NOW);
    expect(list.today).toBe(dateOfDay(TODAY));
    const of = (phone: string) => list.customers.find(row => row.phone === phone);
    expect(of(OVERDUE)).toEqual({ phone: OVERDUE, name: "Olive Overdue (fictional)", lastCleaning: dateOfDay(TODAY - 42), lastTeam: "Team Oak",
      usualGapDays: 14, daysSinceLast: 42, weeksOverdue: 4, nextAppointment: dateOfDay(CARD_DAY) });
    expect(of(NO_NEXT)).toMatchObject({ name: "Ned Nonext (fictional)", weeksOverdue: 3, nextAppointment: null });
    expect(of(BOOKING_ONLY)).toMatchObject({ name: "Bea Booking (fictional)", nextAppointment: dateOfDay(CARD_DAY) });
    expect(of(ON_TIME)).toBeUndefined();
    expect(of(NEW)).toBeUndefined();
    expect(of(CANCELLED)).toBeUndefined();
    // Most recently due first.
    const order = [NO_NEXT, OVERDUE, BOOKING_ONLY].map(phone => list.customers.findIndex(row => row.phone === phone));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(list.total).toBeGreaterThanOrEqual(3);
  });

  it("writes nothing", async () => {
    expect(await tableCounts()).toEqual(before);
  });
});
