// Migration blockers (owner, 2026-11-30): Launch27 schedules whose customers moved individual visits.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real functions, invented customers. Skipped otherwise.
// Nothing can be sent: texts, e-mails and network calls are replaced by recorders.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { bookings, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], notifications: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./bookingCompletionNotifications", async importOriginal => ({ ...(await importOriginal<object>()),
  sendBookingCompletionNotifications: async (...args: unknown[]) => { sent.notifications.push(args); } }));
const fakeLaunch27 = vi.hoisted(() => ({ byDate: new Map<string, unknown[]>() }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => { const rows = fakeLaunch27.byDate.get(date) ?? []; return { date, fetched: rows.length, bookings: rows }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, M: typeof import("./launch27MigrationService"), today: string, team = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const addMonths = (date: string, months: number) => { const d = new Date(Date.parse(`${date}T12:00:00Z`)); d.setUTCMonth(d.getUTCMonth() + months); return d.toISOString().slice(0, 10); };
const iso = (date: string, time = "09:00") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const actor = { agentId: 7, agentName: "Fictional Admin" };
const entriesOf = (rows: Launch27Booking[]) => rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);

let nextId = 9_300_000;
function l27(date: string, who: { phone: string; name: string; frequency: string }, time = "09:00", overrides: Partial<Launch27Booking> = {}): Launch27Booking {
  return { id: nextId++, phone: who.phone, firstName: who.name, lastName: "Fictional", fullName: `${who.name} (fictional)`, email: `${who.name.toLowerCase()}@example.invalid`,
    serviceDate: iso(date, time), frequency: who.frequency, address: `${who.phone.slice(-2)} Fictional Way, Testville, DE 19901`, city: "Testville", state: "DE", zip: "19901",
    totalRevenue: 150, baseRevenue: 150, bookingStatus: "assigned", completed: false, teams: [{ id: 880001, title: "L27 Team Mig", share: 50, bgColor: "#888" }],
    serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [], customerNotes: "Side door (fictional).", staffNotes: "", requestedTeam: null,
    hasStripeCard: false, stripeCustomerId: null, paymentBrand: null, paymentLast4: null, chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...overrides };
}
const RAE = { phone: "+1 302 555 7101", name: "Rae", frequency: "Weekly (20%OFF)" };
const MO = { phone: "+1 302 555 7102", name: "Mo", frequency: "Monthly (10%OFF)" };
const TESS = { phone: "+1 302 555 7103", name: "Tess", frequency: "Weekly" };

run("Migration: rescheduled Launch27 visits", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "scheduling_teams", "ops_chat_messages", "app_settings", "leadflow_launch27_visit_notes"]) await pool.query(`DELETE FROM \`${table}\``);
    team = Number((await db.insert(schedulingTeams).values({ name: "Team Mig (fictional)", launch27TeamId: 880001 } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 'test', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 'test', 'text')");
    M = await import("./launch27MigrationService");
    today = (await import("./leadflowJobsService")).getEasternBusinessDate();
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("weekly: moved visits keep their own dates and times; LeadFlow continues on the regular weekday, with no duplicates; undo removes it all", async () => {
    const window = M.migrationWindow({ days: 90 }, today);
    const regular: string[] = []; for (let d = addDays(window.startDate, 3); d <= addDays(window.endDate, -7); d = addDays(d, 7)) regular.push(d);
    const dates = regular.map((d, i) => i === 2 ? addDays(d, 1) : i === regular.length - 1 ? addDays(d, 2) : d);  // the 3rd and the last visit were moved
    const rae = dates.map((d, i) => l27(d, RAE, i === regular.length - 1 ? "14:00" : "09:00"));
    const tess = [l27(addDays(window.startDate, 1), TESS), l27(addDays(window.startDate, 3), TESS), l27(addDays(window.startDate, 8), TESS)]; // two visits in one week
    const entries = entriesOf([...rae, ...tess]);
    const continuation = addDays(regular.at(-1)!, 7);

    const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
    const by = (name: string) => preview.schedules.find(row => row.customerName.startsWith(name))!;
    expect(by("Rae")).toMatchObject({ status: "ready", recurrence: "weekly", laterVisitAmountCents: 15000 });
    const flag = by("Rae").flags.find(item => item.code === "rescheduled_dates")!;
    expect(flag).toMatchObject({ severity: "info" });
    expect(flag.message).toContain(dates[2]);
    expect(flag.message).toContain(continuation);
    expect(by("Tess")).toMatchObject({ status: "blocked" });
    expect(by("Tess").flags.find(item => item.code === "irregular_dates")!.message).toMatch(/same week/);

    const result = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: [by("Rae").key, by("Tess").key], confirmDuplicates: [] });
    expect(result.outcomes.find(row => row.customerName.startsWith("Tess"))!.result).toBe("skipped");          // normal validation still blocks it
    const outcome = result.outcomes.find(row => row.customerName.startsWith("Rae"))!;
    expect(outcome.result).toBe("migrated");
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, outcome.bookingId!));
    expect(booking.priceSnapshot.launch27Migration.launch27AnchorDate).toBe(regular[0]);

    const visits = await visitsOf(booking.id);
    const fromLaunch27 = visits.filter((row: any) => row.launch27BookingId !== null);
    expect(fromLaunch27.map((row: any) => row.jobDate)).toEqual(dates);                                          // every actual appointment, exactly
    expect(fromLaunch27.map((row: any) => row.serviceDateTime)).toEqual(rae.map(row => row.serviceDate));       // with its own time
    const later = visits.filter((row: any) => row.launch27BookingId === null);
    const expected: string[] = []; for (let d = continuation; d <= addDays(today, 90); d = addDays(d, 7)) expected.push(d);
    expected.length || expected.push(continuation);
    expect(later.map((row: any) => row.jobDate)).toEqual(expected);                                              // regular weekday, no drift
    expect(later.every((row: any) => row.jobTotalCents === 15000 && row.teamId === team && row.serviceDateTime === iso(row.jobDate, "09:00"))).toBe(true);
    expect(new Set(visits.map((row: any) => row.jobDate)).size).toBe(visits.length);                             // one visit per date
    expect(visits.filter((row: any) => row.nextOccurrenceCreatedAt === null)).toHaveLength(1);                    // one visit continues the schedule
    expect(visits.filter((row: any) => row.nextOccurrenceCreatedAt === null)[0].jobDate).toBe(later.at(-1).jobDate);

    // The recurring-visit job run again adds nothing new before the horizon (no second copy of the continuation).
    const { extendBookingHorizon, addBusinessDays } = await import("./nativeRecurrenceHorizon");
    const again = await db.transaction((tx: any) => extendBookingHorizon(tx, booking.id, today, addBusinessDays(today, 90)));
    expect(again.created).toEqual([]);

    // Launch27 keeps its own copy of the next regular visit: the Day Board import recognises it as this booking's and adds nothing.
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    const launch27Next = l27(continuation, RAE);
    fakeLaunch27.byDate.set(continuation, [launch27Next]);
    await importLaunch27JobsForDate(continuation, { markMissing: true });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, launch27Next.id))).toEqual([]);
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, continuation))).length).toBe(1);

    // Undo (nothing happened yet): the booking and every visit it added are removed.
    const undone = await M.undoLaunch27Migration(db, { bookingIds: [booking.id] }, actor);
    expect(undone[0].result).toBe("undone");
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id))).toEqual([]);
    expect(sent.sms).toEqual([]); expect(sent.notifications).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("monthly: a moved last visit is kept; LeadFlow continues on the regular day of the month", async () => {
    let first = addDays(today, 1); while (first.slice(8, 10) !== "05") first = addDays(first, 1);
    const window = M.migrationWindow({ startDate: first, days: 90 }, today);
    const dates = [first, addMonths(first, 1), addDays(addMonths(first, 2), -2)];                                  // the last visit moved from the 5th to the 3rd
    const mo = dates.map(d => l27(d, MO, "11:00", { totalRevenue: 180 }));
    const preview = await M.previewLaunch27Migration(db, entriesOf(mo), window, "launch27");
    expect(preview.schedules[0]).toMatchObject({ status: "ready", recurrence: "monthly" });
    const continuation = addMonths(first, 3);
    expect(preview.schedules[0].flags.find(item => item.code === "rescheduled_dates")!.message).toContain(continuation);
    const result = await M.migrateLaunch27Schedules(db, { entries: entriesOf(mo), window, source: "launch27", actor, scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [] });
    expect(result.outcomes[0].result).toBe("migrated");
    const visits = await visitsOf(result.outcomes[0].bookingId!);
    expect(visits.slice(0, 3).map((row: any) => [row.jobDate, row.jobTotalCents])).toEqual(dates.map(d => [d, 18000]));
    expect(visits[3]).toMatchObject({ jobDate: continuation, jobTotalCents: 18000, launch27BookingId: null, serviceDateTime: iso(continuation, "11:00") });
    expect(visits.slice(3).every((row: any) => row.jobDate.slice(8, 10) === "05")).toBe(true);
    expect(visits.filter((row: any) => row.nextOccurrenceCreatedAt === null)).toHaveLength(1);
  });
});
