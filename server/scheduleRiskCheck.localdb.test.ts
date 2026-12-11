// Schedule risk check (owner-approved 2026-12-11): the history check on a REAL local throwaway TiDB with 2,000 invented
// customers and planted patterns. Reads only: nothing is written, sent or called. Skipped unless ETA_TEST_DB is local.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { DAY_MS, dateOfDay, dayFromMs } from "../shared/scheduleRiskSignals";
import { computeRiskReport, readRiskHistories, runScheduleRiskCheck } from "./scheduleRiskCheck";

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const NOW = Date.parse("2031-06-15T15:00:00Z");
const TODAY = dayFromMs(NOW);
const CUSTOMERS = 2000;
const TEAMS = ["Team Ivy", "Team Oak", "Team Elm", "Team Fern", "Team Sage"];
const TABLES = ["completed_jobs", "cleaner_jobs", "leadflow_jobs", "bookings", "ops_chat_messages", "confirmation_calls"];
/** The check loads history from 819 days back (27 two-weekly snapshots, 90-day outcome, 365 days before the oldest). */
const HISTORY_START = TODAY - 819;

/** Same invented data every run (a fixed-seed random number generator). */
function random(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}
const phoneOf = (index: number) => `20255${String(index).padStart(5, "0")}`;

type Planted = { phone: string; visits: number[]; lowRatingDay: number | null; stopDay: number | null; cancelDay: number | null; team: string };
function invent(): Planted[] {
  const rand = random(20261211);
  return Array.from({ length: CUSTOMERS }, (_, index) => {
    const gap = rand() < 0.2 ? 7 : rand() < 0.625 ? 14 : 28;
    const start = TODAY - 820 + Math.floor(rand() * 60);
    const lowRated = rand() < 0.25;
    const lowRatingDay = lowRated ? TODAY - 500 + Math.floor(rand() * 380) : null;
    // Planted pattern: after a low rating, 45% stop 20 days later; everyone else has a 10% chance of stopping at random.
    let stopDay: number | null = null;
    if (lowRated && rand() < 0.45) stopDay = lowRatingDay! + 20;
    else if (rand() < 0.1) stopDay = TODAY - 500 + Math.floor(rand() * 400);
    // A third of those who stop cancel the whole schedule (in LeadFlow) instead of just not booking.
    const cancelDay = stopDay != null && rand() < 0.33 ? stopDay : null;
    const visits: number[] = [];
    for (let day = start; day <= TODAY; day += gap) if (stopDay == null || day <= stopDay) visits.push(day);
    // The low rating sits on the cleaning on or just before its day.
    const rated = lowRatingDay == null ? null : [...visits].reverse().find(day => day <= lowRatingDay) ?? null;
    return { phone: phoneOf(index), visits, lowRatingDay: rated, stopDay, cancelDay, team: TEAMS[index % TEAMS.length] };
  });
}

async function insertMany(table: string, columns: string[], rows: unknown[][]) {
  for (let offset = 0; offset < rows.length; offset += 2000) {
    const chunk = rows.slice(offset, offset + 2000);
    await pool.query(`INSERT INTO \`${table}\` (${columns.map(column => `\`${column}\``).join(", ")}) VALUES ?`, [chunk]);
  }
}
async function tableCounts() {
  const counts: Record<string, number> = {};
  for (const table of TABLES) counts[table] = Number(((await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``)) as any)[0][0].n);
  return counts;
}
let bookingSeq = 0;
async function booking(phone: string, status: string, updatedAtMs: number) {
  const at = new Date(updatedAtMs), k = ++bookingSeq;
  const [row] = await db.insert(bookings).values({ publicBookingNumber: `B-RISK${k}`, idempotencyKey: `00000000-0000-4000-8000-${String(k).padStart(12, "0")}`,
    commandHash: "a".repeat(64), source: "public", status, availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Fictional Customer", customerPhone: `+1${phone}`, customerEmail: "fictional@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${k} Example St`, requestedLocalDate: "2030-01-01", requestedLocalTime: "10:00",
    requestedTimeZone: "America/New_York", requestedStartAt: updatedAtMs, recurrence: "biweekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000,
    futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: at, updatedAt: at } as any);
  return Number(row.insertId);
}
async function activity(bookingId: number, at: number, source: string, scope: string, moved: boolean) {
  const record = { version: 1, kind: "booking_change", bookingId, source, actor: { type: "staff", id: "1", name: "Jane Office (fictional)" }, at, scope, jobId: null, appointment: null,
    changes: [], visits: { moved: moved ? [{ jobId: 1, from: { date: "2031-01-01", time: "10:00" }, to: { date: "2031-01-02", time: "10:00" } }] : [], added: [], removed: [] } };
  await db.insert(opsChatMessages).values({ channel: "booking_activity", quickAction: "booking_change", authorName: "Jane", body: "change", metadata: JSON.stringify(record), createdAt: new Date(at) } as any);
}
async function visit(phone: string, bookingId: number | null, day: number, status: string, updatedAtMs: number) {
  await db.insert(leadflowJobs).values({ origin: "native", bookingId, jobDate: dateOfDay(day), customerName: "Fictional Customer", customerPhone: `+1${phone}`, bookingStatus: status,
    serviceName: "Standard Cleaning", bedrooms: 2, bathrooms: 1, jobTotalCents: 20000, updatedAt: new Date(updatedAtMs) } as any);
}

run("schedule risk check on a real local TiDB with 2,000 invented customers", { timeout: 600_000 }, () => {
  const planted = invent();
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, multipleStatements: true });
    db = drizzle(pool);
    const visitRows: unknown[][] = [], detailRows: unknown[][] = [];
    let jobId = 0;
    for (const customer of planted) for (const day of customer.visits) {
      jobId += 1;
      visitRows.push([1, `+1${customer.phone}`, "Fictional Customer", dateOfDay(day), "Biweekly"]);
      // Phone numbers in the team app are written differently; the check must still match them.
      detailRows.push([jobId, 1, "Fictional Cleaner", dateOfDay(day), `(${customer.phone.slice(0, 3)}) ${customer.phone.slice(3, 6)}-${customer.phone.slice(6)}`, customer.team,
        day === customer.lowRatingDay ? 2 : 5]);
    }
    await insertMany("completed_jobs", ["batchId", "phone", "name", "jobDate", "frequency"], visitRows);
    await insertMany("cleaner_jobs", ["completedJobId", "cleanerProfileId", "cleanerName", "jobDate", "customerPhone", "teamName", "customerRating"], detailRows);
    for (const customer of planted.filter(row => row.cancelDay != null)) {
      const id = await booking(customer.phone, "cancelled", (customer.cancelDay! + 3) * DAY_MS + 15 * 3_600_000);
      await activity(id, customer.cancelDay! * DAY_MS + 15 * 3_600_000, "booking_crm_cancel", "booking", false);
      // The cancel also cancelled their upcoming appointments: these are NOT single cancels.
      for (let k = 1; k <= 3; k += 1) await visit(customer.phone, id, customer.cancelDay! + 14 * k, "cancelled", customer.cancelDay! * DAY_MS + 15 * 3_600_000);
    }
    // Special customers for the single-cancel and move rules.
    const skipper = planted[1].phone, bulk = planted[2].phone, mover = planted[3].phone;
    const skipBooking = await booking(skipper, "confirmed", NOW - 400 * DAY_MS);
    await visit(skipper, skipBooking, TODAY - 200, "cancelled", (TODAY - 205) * DAY_MS + 15 * 3_600_000);
    const bulkBooking = await booking(bulk, "confirmed", NOW - 400 * DAY_MS);
    for (let k = 0; k < 4; k += 1) await visit(bulk, bulkBooking, TODAY - 200 + 14 * k, "cancelled", (TODAY - 205) * DAY_MS + 15 * 3_600_000); // a frequency change
    const moveBooking = await booking(mover, "confirmed", NOW - 400 * DAY_MS);
    await activity(moveBooking, (TODAY - 150) * DAY_MS + 15 * 3_600_000, "booking_crm", "visit", true);
  });
  afterAll(async () => { await pool?.end(); });

  it("reads each customer's history correctly (phones matched across formats, cancels and moves sorted out)", async () => {
    const { histories, coverage } = await readRiskHistories(db, NOW);
    for (const customer of planted.slice(0, 300)) {
      const history = histories.get(customer.phone)!;
      expect(history.visits).toEqual(customer.visits.filter(day => day >= HISTORY_START));
      expect(history.wholeCancels).toEqual(customer.cancelDay == null ? [] : [customer.cancelDay]);
      if (customer.lowRatingDay != null) expect(history.visitDetails.get(customer.lowRatingDay)?.rating).toBe(2);
      expect(history.visitDetails.get(customer.visits.at(-1)!)?.team).toBe(customer.team);
    }
    expect(histories.get(planted[1].phone)!.singleCancels).toEqual([TODAY - 205]);
    expect(histories.get(planted[2].phone)!.singleCancels).toEqual([]); // 4 on one day = a schedule change
    expect(histories.get(planted[3].phone)!.moves).toEqual([TODAY - 150]);
    for (const customer of planted.slice(4).filter(row => row.cancelDay != null)) expect(histories.get(customer.phone)!.singleCancels).toEqual([]);
    expect(coverage.visits.rows).toBeGreaterThan(50_000);
    expect(coverage.complaints.rows).toBe(0);
  });

  it("finds the planted pattern, counts nobody whose future isn't known yet, writes nothing, and is quick enough", async () => {
    const before = await tableCounts();
    const started = Date.now();
    const report = await runScheduleRiskCheck(db, NOW);
    const took = Date.now() - started;
    expect(await tableCounts()).toEqual(before);

    const lowRating = report.signals.find(signal => signal.key === "low_rating")!;
    expect(lowRating.ratio).toBeGreaterThan(3);
    expect(report.snapshots.count).toBe(27);
    expect(report.snapshots.last).toBe(dateOfDay(TODAY - 90));
    // Only customers who really stopped (planted) are ever counted as having left, each once.
    const stopped = new Set(planted.filter(row => row.stopDay != null).map(row => row.phone));
    expect(report.caught.customersWhoLeft).toBeLessThanOrEqual(stopped.size);
    expect(report.caught.customersWhoLeft).toBeGreaterThan(stopped.size * 0.8);
    expect(report.customers).toBeGreaterThan(1800);
    expect(report.text).toContain("Rated a cleaning 3★ or less");
    expect(took).toBeLessThan(60_000);
    if (process.env.ETA_TEST_VERBOSE) console.log(`${report.text}\n(took ${took} ms)`);
  });

  it("a customer whose last cleaning was recent is never counted as gone", async () => {
    // Stops 30 days ago: after every snapshot (the newest is 90 days ago) they still had cleanings, so never "left".
    const phone = phoneOf(9999);
    const rows = Array.from({ length: 40 }, (_, k) => [1, `+1${phone}`, "Fictional Customer", dateOfDay(TODAY - 30 - 14 * k), "Biweekly"]);
    await insertMany("completed_jobs", ["batchId", "phone", "name", "jobDate", "frequency"], rows);
    const data = await readRiskHistories(db, NOW);
    const only = computeRiskReport({ ...data, histories: new Map([[phone, data.histories.get(phone)!]]) });
    expect(only.pairs).toBeGreaterThan(20);
    expect(only.left).toBe(0);
  });

  it("counts cleanings that exist only on the LeadFlow schedule or in the team app, never cancelled ones", async () => {
    const day = (k: number) => TODAY - 600 + 14 * k;
    // Moved to LeadFlow halfway: the first cleanings are on the Completed Jobs list, the later ones only on the schedule
    // (and some only in the team app). They never stopped, so they must never count as gone.
    const moved = phoneOf(9001);
    await insertMany("completed_jobs", ["batchId", "phone", "name", "jobDate", "frequency"], Array.from({ length: 20 }, (_, k) => [1, `+1${moved}`, "Fictional Customer", dateOfDay(day(k)), "Biweekly"]));
    for (let k = 20; k < 43; k += 1) await visit(moved, null, day(k), "assigned", day(k) * DAY_MS);
    await insertMany("cleaner_jobs", ["completedJobId", "cleanerProfileId", "cleanerName", "jobDate", "customerPhone", "teamName", "bookingStatus"],
      [[900001, 1, "Fictional Cleaner", dateOfDay(day(10) + 7), `+1${moved}`, "Team Ivy", "completed"]]);
    // Stopped after 20 cleanings: later appointments were cancelled (schedule and team app). They must not count.
    const gone = phoneOf(9002);
    await insertMany("completed_jobs", ["batchId", "phone", "name", "jobDate", "frequency"], Array.from({ length: 20 }, (_, k) => [1, `+1${gone}`, "Fictional Customer", dateOfDay(day(k)), "Biweekly"]));
    for (let k = 20; k < 30; k += 1) await visit(gone, null, day(k), "cancelled", day(k) * DAY_MS);
    await insertMany("cleaner_jobs", ["completedJobId", "cleanerProfileId", "cleanerName", "jobDate", "customerPhone", "teamName", "bookingStatus"],
      [[900002, 1, "Fictional Cleaner", dateOfDay(day(21)), `+1${gone}`, "Team Ivy", "cancelled"]]);
    // A future appointment on the schedule is not a cleaning yet.
    await visit(gone, null, TODAY + 3, "assigned", NOW);

    const data = await readRiskHistories(db, NOW);
    expect(data.histories.get(moved)!.visits).toEqual([...Array.from({ length: 43 }, (_, k) => day(k)), day(10) + 7].sort((a, b) => a - b));
    expect(data.histories.get(gone)!.visits).toEqual(Array.from({ length: 20 }, (_, k) => day(k)));
    const only = (phone: string) => computeRiskReport({ ...data, histories: new Map([[phone, data.histories.get(phone)!]]) });
    expect(only(moved).left).toBe(0);
    expect(only(gone).caught.customersWhoLeft).toBe(1);
    // Cleanings per month show where each was found.
    const month = dateOfDay(day(30)).slice(0, 7);
    const row = data.monthly!.find(entry => entry.month === month)!;
    expect(row.schedule).toBeGreaterThanOrEqual(2);
    expect(row.combined).toBeGreaterThanOrEqual(row.completedJobs);
    const report = computeRiskReport(data);
    expect(report.text).toContain("CLEANINGS PER MONTH");
    expect(report.text).toContain(`- ${month}: `);
  });
});
