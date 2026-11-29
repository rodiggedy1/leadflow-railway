// Startup review step (owner, 2026-11-29): the production startup step marks LeadFlow-made recurring rows of
// Launch27 customers "missing from Launch27" for manual review. It must never mark a visit of a native LeadFlow booking.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real startup function, invented data. Skipped otherwise.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;

type Row = { origin: string; launch27BookingId?: number | null; bookingId?: number | null; bookingStatus: string; jobDate?: string; missingFromLaunch27At?: string | null };
const ids: Record<string, number> = {};
async function visit(name: string, row: Row) {
  const [result] = await pool.query(
    `INSERT INTO leadflow_jobs (origin, launch27BookingId, bookingId, jobDate, customerName, bookingStatus, missingFromLaunch27At, jobTotalCents, hasStripeCard)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)`,
    [row.origin, row.launch27BookingId ?? null, row.bookingId ?? null, row.jobDate ?? "2026-12-10", `Fictional ${name}`, row.bookingStatus, row.missingFromLaunch27At ?? null]);
  ids[name] = Number((result as { insertId: number }).insertId);
}
async function state() {
  const [rows] = await pool.query("SELECT id, bookingStatus, missingFromLaunch27At FROM leadflow_jobs WHERE customerName LIKE 'Fictional %'");
  const byId = new Map((rows as Array<{ id: number; bookingStatus: string; missingFromLaunch27At: Date | null }>).map(row => [row.id, row]));
  return Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, { status: byId.get(id)!.bookingStatus, marked: byId.get(id)!.missingFromLaunch27At !== null }]));
}

run("production startup review step: native LeadFlow visits are never marked missing from Launch27", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    await pool.query("DELETE FROM leadflow_jobs");
    process.env.DATABASE_URL = url; // the startup function uses the app's own database connection
    // Native LeadFlow booking 501: its own visit, next visits LeadFlow created (a move/skip keeps the schedule), a skipped one.
    await visit("native first visit", { origin: "native_booking", bookingId: 501, bookingStatus: "assigned" });
    await visit("native next visit", { origin: "leadflow_recurrence", bookingId: 501, bookingStatus: "assigned", jobDate: "2026-12-17" });
    await visit("native next visit (no team yet)", { origin: "leadflow_recurrence", bookingId: 502, bookingStatus: "unassigned" });
    await visit("native past visit", { origin: "leadflow_recurrence", bookingId: 503, bookingStatus: "completed", jobDate: "2026-11-01" });
    await visit("native skipped visit", { origin: "leadflow_recurrence", bookingId: 501, bookingStatus: "cancelled", jobDate: "2026-12-24" });
    await visit("native visit hidden by an earlier restart", { origin: "leadflow_recurrence", bookingId: 504, bookingStatus: "missing_from_launch27", missingFromLaunch27At: "2026-11-29 18:00:00" });
    // Launch27 customers: the existing review behaviour must stay exactly as it is.
    await visit("Launch27 row made by LeadFlow", { origin: "leadflow_recurrence", bookingStatus: "assigned" });
    await visit("Launch27 row made by LeadFlow (no team)", { origin: "leadflow_recurrence", bookingStatus: "unassigned" });
    await visit("Launch27 row made by LeadFlow, cancelled", { origin: "leadflow_recurrence", bookingStatus: "cancelled" });
    await visit("Launch27 row made by LeadFlow, rescheduled", { origin: "leadflow_recurrence", bookingStatus: "rescheduled" });
    await visit("imported Launch27 visit", { origin: "launch27_import", launch27BookingId: 880001, bookingStatus: "assigned" });
  });
  afterAll(async () => { await pool?.end(); });

  it("marks only Launch27 rows LeadFlow made; native visits, imported visits and inactive rows stay as they are (restart twice)", async () => {
    const { markSyntheticRecurrenceRowsNotInLaunch27 } = await import("./leadflowJobsService");
    const before = await state();
    await markSyntheticRecurrenceRowsNotInLaunch27();
    const after = await state();
    await markSyntheticRecurrenceRowsNotInLaunch27(); // a second restart changes nothing more
    expect(await state()).toEqual(after);

    for (const name of ["native first visit", "native next visit", "native next visit (no team yet)", "native past visit", "native skipped visit",
      "imported Launch27 visit", "Launch27 row made by LeadFlow, cancelled", "Launch27 row made by LeadFlow, rescheduled"]) {
      expect(after[name], name).toEqual(before[name]);
    }
    // The startup step never brings anything back: a visit already hidden stays hidden (recovery is a separate, approved step).
    expect(after["native visit hidden by an earlier restart"]).toEqual({ status: "missing_from_launch27", marked: true });
    // Existing behaviour for Launch27 customers is unchanged.
    expect(after["Launch27 row made by LeadFlow"]).toEqual({ status: "missing_from_launch27", marked: true });
    expect(after["Launch27 row made by LeadFlow (no team)"]).toEqual({ status: "missing_from_launch27", marked: true });
  });
});
