// Migration fix (owner, 2026-11-30): a customer with two independent recurring Launch27 bookings at one address, the
// second a NEW booking whose later visits Launch27 only forecasts (no booking ID yet). Before the fix this failed with
// "A migrated visit could not be created." Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real
// functions, invented customers. Skipped otherwise. Nothing can be sent.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, like } from "drizzle-orm";
import { bookingAssignments, bookingPaymentProfiles, bookings, bookingSeries, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
const fakeLaunch27 = vi.hoisted(() => ({ byDate: new Map<string, unknown[]>() }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => { const rows = fakeLaunch27.byDate.get(date) ?? []; return { date, fetched: rows.length, bookings: rows }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, M: typeof import("./launch27MigrationService"), today: string, window: any, maidsPlus = 0, otherTeam = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const entriesOf = (rows: Launch27Booking[]) => rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const actor = { agentId: 7, agentName: "Fictional Admin" };
let nextId = 9_500_000;
const JAN = { phone: "+1 302 555 7300", fullName: "Jan Mission C/o Permanent Mission (fictional)", email: "jan@example.invalid", address: "1 Mission Plaza, Testville, DE 19901" };
function l27(date: string, time: string, o: Partial<Launch27Booking> = {}): Launch27Booking {
  return { id: nextId++, ...JAN, firstName: "Jan", lastName: "Mission", serviceDate: iso(date, time), frequency: "Weekly", city: "", state: "", zip: "", totalRevenue: 230, baseRevenue: 230,
    bookingStatus: "assigned", completed: false, teams: [{ id: 770001, title: "MaidsPlus", share: 50, bgColor: "#888" }], serviceNames: ["3 bedrooms"], bedrooms: 3, bathrooms: 2, extras: [],
    customerNotes: "Residence: ring at the side gate (fictional).", staffNotes: "", requestedTeam: null, hasStripeCard: false, stripeCustomerId: null, paymentBrand: null, paymentLast4: null,
    chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...o };
}

let A: Launch27Booking[], B: Launch27Booking[], forecastDates: string[], bookingA = 0, aBefore: any, aVisitsBefore: any[];
run("Migration: two independent recurring bookings of one customer; the second only forecast in Launch27", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "scheduling_teams", "ops_chat_messages", "app_settings", "leadflow_launch27_visit_notes"]) await pool.query(`DELETE FROM \`${table}\``);
    maidsPlus = Number((await db.insert(schedulingTeams).values({ name: "MaidsPlus (fictional)", launch27TeamId: 770001 } as any))[0].insertId);
    otherTeam = Number((await db.insert(schedulingTeams).values({ name: "Thursday Team (fictional)", launch27TeamId: 770002 } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
    M = await import("./launch27MigrationService");
    today = (await import("./leadflowJobsService")).getEasternBusinessDate();
    window = M.migrationWindow({ days: 45 }, today);
    // Booking A: the existing weekly office clean on Thursdays at 1 PM, $180, another team, its own instructions.
    let thursday = addDays(window.startDate, 0); while (new Date(`${thursday}T12:00:00Z`).getUTCDay() !== 4) thursday = addDays(thursday, 1);
    A = [0, 7, 14, 21, 28].map(k => l27(addDays(thursday, k), "13:00", { totalRevenue: 180, serviceNames: ["Office cleaning"], teams: [{ id: 770002, title: "Thursday Team", share: 50, bgColor: "#888" }],
      customerNotes: "Office: keys at the front desk (fictional)." }));
    // Booking B: a NEW weekly booking on Mondays at 8:30 AM, $230, MaidsPlus. Only the first visit exists in Launch27; the rest are forecasts (no ID).
    let monday = addDays(window.startDate, 0); while (new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, 1);
    forecastDates = [7, 14, 21, 28].map(k => addDays(monday, k)).filter(date => date <= window.endDate);
    B = [l27(monday, "08:30"), ...forecastDates.map(date => ({ ...l27(date, "08:30"), id: null as unknown as number }))];
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("the first booking migrates on its own (as in production, MIB-35702BBA796C)", async () => {
    const preview = await M.previewLaunch27Migration(db, entriesOf(A), window, "launch27");
    const result = await M.migrateLaunch27Schedules(db, { entries: entriesOf(A), window, source: "launch27", actor, scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [] });
    expect(result.outcomes[0].result).toBe("migrated");
    bookingA = result.outcomes[0].bookingId!;
    [aBefore] = await db.select().from(bookings).where(eq(bookings.id, bookingA));
    aVisitsBefore = await visitsOf(bookingA);
  });

  it("preview: the second booking is its own schedule, ready, with its forecasts listed (not copied) and its price", async () => {
    const entries = entriesOf([...A, ...B]);
    const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
    const second = preview.schedules.find(row => row.serviceName === "3 bedrooms")!;
    expect(preview.schedules.find(row => row.serviceName === "Office cleaning")!.status).toBe("migrated");             // the first: already in LeadFlow
    expect(second).toMatchObject({ status: "ready", recurrence: "weekly", laterVisitAmountCents: 23000, leadflowTeam: { id: maidsPlus },
      firstVisit: { date: entriesOf(B)[0].date, localTime: "08:30", amountCents: 23000 }, instructions: "Residence: ring at the side gate (fictional)." });
    expect(second.visits.map(visit => visit.launch27BookingId)).toEqual([B[0].id]);                                   // only the real Launch27 visit
    expect(second.flags.find(item => item.code === "forecasted_visits")!.message).toContain(forecastDates.join(", "));
    expect(second.flags.some(item => item.severity === "blocking")).toBe(false);                                    // a separate schedule, not a duplicate
  });

  it("a failed migration leaves no partial records and never touches the first booking", async () => {
    // Force a failure in the middle of the second booking's transaction (invalid staff notes are refused after the booking and its first visit were written).
    const broken = B.map((row, index) => index === 0 ? { ...row, staffNotes: "x".repeat(70_000) } : row);
    const entries = entriesOf([...A, ...broken]);
    const key = (await M.previewLaunch27Migration(db, entries, window, "launch27")).schedules.find(row => row.serviceName === "3 bedrooms")!.key;
    const result = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: [key], confirmDuplicates: [key] });
    expect(result.outcomes[0]).toMatchObject({ result: "failed" });
    expect((await db.select().from(bookings)).map((row: any) => row.id)).toEqual([bookingA]);                       // no second booking
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, B[0].id))).toEqual([]);  // no visit
    expect((await db.select().from(leadflowJobs)).every((row: any) => row.bookingId === bookingA)).toBe(true);
    expect((await db.select().from(bookingSeries)).map((row: any) => row.bookingId)).toEqual([bookingA]);
    expect((await db.select().from(bookingAssignments)).map((row: any) => row.bookingId)).toEqual([bookingA]);
    expect((await db.select().from(bookingPaymentProfiles)).map((row: any) => row.bookingId)).toEqual([bookingA]);
    expect((await db.select().from(opsChatMessages).where(like(opsChatMessages.body, "%migrated as%"))).length).toBe(1);
    expect((await db.select().from(bookings).where(eq(bookings.id, bookingA)))[0]).toEqual(aBefore);
    expect(await visitsOf(bookingA)).toEqual(aVisitsBefore);
  });

  it("the second booking migrates: its own dates, time, price, team and instructions; LeadFlow adds the forecast visits; the first is untouched", async () => {
    const entries = entriesOf([...A, ...B]);
    const key = (await M.previewLaunch27Migration(db, entries, window, "launch27")).schedules.find(row => row.serviceName === "3 bedrooms")!.key;
    const result = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: [key], confirmDuplicates: [key] });
    expect(result.outcomes[0].result).toBe("migrated");
    const [second] = await db.select().from(bookings).where(eq(bookings.id, result.outcomes[0].bookingId!));
    expect(second).toMatchObject({ recurrence: "weekly", serviceName: "3 bedrooms", firstCleaningTotalCents: 23000, futureVisitTotalCents: 23000, requestedLocalTime: "08:30",
      specialRequestNotes: ["Residence: ring at the side gate (fictional)."], assignmentStatus: "assigned" });
    expect(second.id).not.toBe(bookingA);
    const visits = await visitsOf(second.id);
    expect(visits[0]).toMatchObject({ launch27BookingId: B[0].id, jobDate: entriesOf(B)[0].date, jobTotalCents: 23000, teamId: maidsPlus });
    for (const date of forecastDates) expect(visits.filter((row: any) => row.jobDate === date)).toHaveLength(1);    // each forecast date, exactly once
    expect(visits.every((row: any) => row.jobTotalCents === 23000 && row.teamId === maidsPlus && row.serviceDateTime === iso(row.jobDate, "08:30")
      && row.customerNotes === "Residence: ring at the side gate (fictional).")).toBe(true);
    expect(visits.slice(1).every((row: any) => row.launch27BookingId === null)).toBe(true);
    // The first booking is exactly as it was; the two schedules stay separate.
    expect((await db.select().from(bookings).where(eq(bookings.id, bookingA)))[0]).toEqual(aBefore);
    expect(await visitsOf(bookingA)).toEqual(aVisitsBefore);
    expect(aVisitsBefore.every((row: any) => row.teamId === otherTeam && row.jobTotalCents === 18000)).toBe(true);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("when Launch27 later creates a forecast visit (with an ID), the Day Board sync adds no duplicate; migrating again creates nothing", async () => {
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    const date = forecastDates[0];
    const created = l27(date, "08:30");                                                       // now a real Launch27 booking, billed there
    fakeLaunch27.byDate.set(date, [created, ...A.filter(row => entriesOf([row])[0].date === date)]);
    const day = await importLaunch27JobsForDate(date, { markMissing: true });
    expect(day).toMatchObject({ created: 0, error: null });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, created.id))).toEqual([]);
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, date))).filter((row: any) => row.customerPhone === "+13025557300" && row.serviceName === "3 bedrooms")).toHaveLength(1);
    const before = (await db.select().from(bookings)).length;
    const entries = entriesOf([...A, ...B]);
    const keys = (await M.previewLaunch27Migration(db, entries, window, "launch27")).schedules.map(row => row.key);
    const again = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: keys, confirmDuplicates: keys });
    expect(again.outcomes.every(row => row.result === "skipped")).toBe(true);
    expect((await db.select().from(bookings)).length).toBe(before);
  });
});
