// "Move to LeadFlow" for ANY Launch27 job, as it is (owner, 2026-12-27: "honor the state of the booking but move it to leadflow
// that way i can book again"). A past completed hourly monthly job and an upcoming job each become their own LeadFlow booking
// in place: date, time, price, status kept; no extra visits made; Book again works; migration-page Undo puts it back.
// Real local throwaway TiDB (127.0.0.1 only), invented records; every send is a recorder and the network is forbidden.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { bookings, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB ?? process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, teamId = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "08:30") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
let nextId = 9_500_000;
const l27 = (date: string, o: Partial<Launch27Booking> = {}): Launch27Booking => ({ id: nextId++, phone: "+1 302 555 8202", firstName: "Olive", lastName: "Fict", fullName: "Olive Fict (fictional)",
  email: "olive@example.invalid", serviceDate: iso(date), frequency: "Monthly (10%OFF)", address: "9 Fictional Court, Testville, DE 19901", city: "", state: "", zip: "", totalRevenue: 198, baseRevenue: 198,
  bookingStatus: "completed", completed: true, teams: [{ id: 880301, title: "L27 Team Alba", share: 55, bgColor: "#888" }], serviceNames: ["Hourly Service $55/hour per maid"], bedrooms: null as never,
  bathrooms: null as never, extras: [], customerNotes: "", staffNotes: "", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_FICTIONAL_ASIS", paymentBrand: "visa", paymentLast4: "4242",
  chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...o });
async function imported(booking: Launch27Booking, date: string, extra: Record<string, unknown> = {}) {
  const { launch27BookingToLeadflowJob } = await import("./leadflowJobsService");
  const { staffNotes: _notes, ...values } = launch27BookingToLeadflowJob(booking, date);
  await db.insert(leadflowJobs).values({ ...values, ...extra });
  const [row] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, booking.id));
  return row;
}
const api = async () => (await import("./launch27MigrationRouter")).launch27MigrationRouter.createCaller(ctx);
const jobsOf = async (bookingId: number) => db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));

run("Move any Launch27 job to LeadFlow, as it is", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "scheduling_teams",
      "cleaner_jobs", "completed_jobs", "ops_chat_messages", "app_settings", "agents"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    teamId = Number((await db.insert(schedulingTeams).values({ name: "Team Alba (fictional)", launch27TeamId: 880301 } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 'test', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 'test', 'text')");
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("a past completed hourly monthly job becomes its own LeadFlow booking: completed, same date, time, price; no new visits; Book again works; Undo puts it back", async () => {
    const date = addDays(today, -40);
    const job = l27(date);
    const row = await imported(job, date);
    const caller = await api();
    const result = await caller.moveJob({ jobId: row.id });
    expect(result).toMatchObject({ result: "migrated", visitsConverted: 1, visitsCreated: 0, laterVisitsAdded: 0, date });
    const [after] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, row.id));
    expect(after).toMatchObject({ bookingId: result.bookingId, origin: "native_booking", jobDate: date, serviceDateTime: row.serviceDateTime, jobTotalCents: 19800,
      bookingStatus: row.bookingStatus, teamId, teamName: "Team Alba (fictional)", launch27BookingId: job.id });
    expect(after.nextOccurrenceCreatedAt).not.toBeNull();
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId!));
    expect(booking).toMatchObject({ status: "completed", requestedLocalDate: date, requestedLocalTime: "08:30", firstCleaningTotalCents: 19800, recurrence: "monthly" });
    expect(booking.priceSnapshot).toMatchObject({ pricingMode: "hourly", launch27Migration: { billedThrough: "launch27", movedJobOnly: true, launch27BookingIds: [job.id] } });
    expect(booking.manualAmountOverrides.visits).toEqual([{ jobId: row.id, date, firstVisit: true, amountCents: 19800, protected: false }]);

    // No new visits, from the nightly schedule run either.
    const { extendNativeRecurrenceHorizon } = await import("./nativeRecurrenceHorizon");
    await extendNativeRecurrenceHorizon(db, { today });
    expect(await jobsOf(result.bookingId!)).toHaveLength(1);

    // Protected from the syncs as LeadFlow's own visit, without hiding the customer's other Launch27 visits.
    const { loadMigratedLaunch27Registry } = await import("./launch27MigrationRegistry");
    const registry = await loadMigratedLaunch27Registry(db);
    expect(registry.bookingIds.has(result.bookingId!)).toBe(true);
    expect(registry.entries).toEqual([]);

    // Book again: books the next one from this booking.
    const { bookAgainDraft } = await import("./bookAgainService");
    const draft = await bookAgainDraft(db, result.bookingId!, today) as any;
    expect(draft.details).toMatchObject({ frequency: "monthly", requestedLocalTime: "08:30", address: "9 Fictional Court, Testville, DE 19901" });

    // Moving it again is refused in plain words.
    await expect(caller.moveJob({ jobId: row.id })).rejects.toThrow(/already an appointment of a LeadFlow booking/);

    // Undo from the migration page: back to the Launch27 job it was; the booking is gone.
    const undone = await caller.undo({ bookingIds: [result.bookingId!] } as never) as any;
    expect(JSON.stringify(undone)).toMatch(/undone/);
    const [restored] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, row.id));
    expect(restored).toMatchObject({ bookingId: null, origin: "launch27_import", jobTotalCents: 19800, bookingStatus: row.bookingStatus, teamId: 880301, frequency: row.frequency });
    expect(await db.select().from(bookings).where(eq(bookings.id, result.bookingId!))).toHaveLength(0);
    expect(sent.sms).toEqual([]);
    expect(sent.network).toEqual([]);
  });

  it("an upcoming job moves too: its team becomes the LeadFlow team, status assigned, no visits added", async () => {
    const date = addDays(today, 5);
    const job = l27(date, { bookingStatus: "assigned", completed: false, frequency: "Every 2 weeks", serviceNames: ["3 bedrooms"], bedrooms: 3, bathrooms: 2, totalRevenue: 160, baseRevenue: 160 });
    const row = await imported(job, date);
    const result = await (await api()).moveJob({ jobId: row.id });
    const [after] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, row.id));
    expect(after).toMatchObject({ bookingId: result.bookingId, jobDate: date, jobTotalCents: 16000, teamId, bookingStatus: "assigned" });
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, result.bookingId!));
    expect(booking).toMatchObject({ status: "needs_attention", assignmentStatus: "assigned", bedrooms: 3, bathrooms: 2, recurrence: "biweekly" });
    const { extendNativeRecurrenceHorizon } = await import("./nativeRecurrenceHorizon");
    await extendNativeRecurrenceHorizon(db, { today });
    expect(await jobsOf(result.bookingId!)).toHaveLength(1);
    expect(sent.sms).toEqual([]);
  });

  it("refuses a job that isn't from Launch27", async () => {
    const date = addDays(today, 7);
    const row = await imported(l27(date), date, { origin: "native_booking" });
    await expect((await api()).moveJob({ jobId: row.id })).rejects.toThrow(/isn't a Launch27 job/);
  });
});
