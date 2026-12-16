// Booking CRM "Edit details" (owner, 2026-12-16): fix a typo in the customer's name, address or email. The booking, its online
// booking record and its upcoming open appointments change (and the team's field jobs list follows); past, completed, cancelled
// and team-app-completed appointments keep what they had. The phone number never changes, nothing is texted.
// Runs only against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1); skipped otherwise. Invented data;
// every send is a recorder and the network is forbidden.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookings, cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], assignmentTexts: [] as number[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./fieldMgmtEngine", async importOriginal => ({ ...(await importOriginal<object>()),
  maybeTriggerLateAssignmentSms: async (id: number) => { sent.assignmentTexts.push(id); return { triggered: false, reason: "test" }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, team = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TEAM = "Team Monroe (fictional)", PHONE = "+13025560354";
const OLD = { name: "Fictonal Custmer", address: "345 Monroe Street", email: "typo@example.invalid" };
const NEW = { name: "Fictional Customer", address: "354 Monroe Street", email: "fixed@example.invalid" };

async function visit(bookingId: number, date: string, status: string) {
  return Number((await db.insert(leadflowJobs).values({ origin: "native", bookingId, jobDate: date, serviceDateTime: `${date}T15:00:00.000Z`,
    customerName: OLD.name, customerPhone: PHONE, customerEmail: OLD.email, jobAddress: OLD.address, frequency: "weekly",
    bookingStatus: status, teamId: team, teamName: TEAM, jobTotalCents: 18000 } as any))[0].insertId);
}
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const fieldRow = async (visitId: number) => (await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -visitId)))[0];

run("Booking CRM Edit details: name, address and email (owner, 2026-12-16)", { timeout: 180_000 }, () => {
  let bookingId = 0, past = 0, todayVisit = 0, nextWeek = 0, teamAppDone = 0, cancelled = 0;
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "booking_funnel_records", "booking_assignments", "leadflow_jobs", "scheduling_teams", "cleaner_profiles", "cleaner_jobs",
      "cleaner_portal_job_progress", "confirmation_calls", "schedule_assignments", "ops_chat_messages", "agents"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    team = Number((await db.insert(schedulingTeams).values({ name: TEAM, launch27TeamId: 880354 } as any))[0].insertId);
    const profile = Number((await db.insert(cleanerProfiles).values({ name: TEAM, launch27TeamId: 880354, phone: "+13025558354", isActive: 1 } as any))[0].insertId);
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
    const now = new Date(), n = ++seq;
    bookingId = Number((await db.insert(bookings).values({ publicBookingNumber: `B-ED${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}0354`,
      commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
      customerName: OLD.name, customerPhone: PHONE, customerEmail: OLD.email, serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 3, bathrooms: 3,
      extras: [], specialRequestNotes: [], address: OLD.address, requestedLocalDate: today, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
      requestedStartAt: Date.parse(`${today}T15:00:00Z`), recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000,
      futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now } as any))[0].insertId);
    await db.insert(bookingFunnelRecords).values({ publicFunnelNumber: `F-ED${Date.now()}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}9354`,
      commandHash: "b".repeat(64), source: "book-page", stage: "booked", bookingId, customerName: OLD.name, customerPhone: PHONE, customerEmail: OLD.email,
      address: OLD.address, createdAt: now, updatedAt: now } as any);
    past = await visit(bookingId, addDays(today, -7), "completed");
    todayVisit = await visit(bookingId, today, "assigned");
    nextWeek = await visit(bookingId, addDays(today, 7), "assigned");
    teamAppDone = await visit(bookingId, addDays(today, 14), "assigned");
    cancelled = await visit(bookingId, addDays(today, 21), "cancelled");
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: teamAppDone, cleanerProfileId: profile, teamId: 880354, jobStatus: "completed", createdAt: now, updatedAt: now } as any);
    const { reconcileNativeFieldJobs } = await import("./nativeOperationsRefresh");
    await reconcileNativeFieldJobs([addDays(today, -7), today], "test setup");
    expect((await fieldRow(todayVisit))?.jobAddress).toBe(OLD.address);
    expect((await fieldRow(past))?.jobAddress).toBe(OLD.address);
    sent.sms = []; sent.assignmentTexts = [];
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("the booking, its online booking record and its upcoming appointments take the new name, address and email; past ones keep theirs", async () => {
    const { bookingsRouter, settleBookingRefreshesForTests } = await import("./bookingsRouter");
    const api = bookingsRouter.createCaller(ctx);
    const pastBefore = await job(past), doneBefore = await job(teamAppDone), cancelledBefore = await job(cancelled), pastFieldBefore = await fieldRow(past);
    await expect(api.updateCustomerDetails({ bookingId, customerName: `  ${NEW.name} `, address: NEW.address, customerEmail: NEW.email }))
      .resolves.toEqual({ changed: true, updatedVisits: 2 });
    const booking = (await db.select().from(bookings).where(eq(bookings.id, bookingId)))[0];
    expect([booking.customerName, booking.address, booking.customerEmail, booking.customerPhone]).toEqual([NEW.name, NEW.address, NEW.email, PHONE]);
    const funnel = (await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, bookingId)))[0];
    expect([funnel.customerName, funnel.address, funnel.customerEmail, funnel.customerPhone]).toEqual([NEW.name, NEW.address, NEW.email, PHONE]);
    for (const id of [todayVisit, nextWeek]) {
      const row = await job(id);
      expect([row.customerName, row.jobAddress, row.customerEmail, row.customerPhone]).toEqual([NEW.name, NEW.address, NEW.email, PHONE]);
    }
    // Past, team-app-completed and cancelled appointments are untouched.
    expect(await job(past)).toEqual(pastBefore);
    expect(await job(teamAppDone)).toEqual(doneBefore);
    expect(await job(cancelled)).toEqual(cancelledBefore);
    // The team's field jobs list follows for today; last week's list is left as it was. No text to anyone.
    await settleBookingRefreshesForTests();
    const todayField = await fieldRow(todayVisit);
    expect([todayField.customerName, todayField.jobAddress, todayField.bookingStatus]).toEqual([NEW.name, NEW.address, "assigned"]);
    expect(await fieldRow(past)).toEqual(pastFieldBefore);
    expect(sent.sms).toEqual([]); expect(sent.assignmentTexts).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("the Activity tab shows what changed and who changed it; saving the same values again records nothing", async () => {
    const { bookingsRouter } = await import("./bookingsRouter");
    const api = bookingsRouter.createCaller(ctx);
    const lines = (await api.activity({ bookingId })).entries.flatMap((entry: any) => entry.lines ?? []);
    expect(lines).toContain(`Customer name: ${OLD.name} → ${NEW.name}`);
    expect(lines).toContain(`Address: ${OLD.address} → ${NEW.address}`);
    expect(lines).toContain(`Email: ${OLD.email} → ${NEW.email}`);
    const count = async () => (await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_activity"))).length;
    const before = await count();
    await expect(api.updateCustomerDetails({ bookingId, customerName: NEW.name, address: NEW.address, customerEmail: NEW.email }))
      .resolves.toEqual({ changed: false, updatedVisits: 0 });
    expect(await count()).toBe(before);
  });

  it("refuses an empty name or address, a bad email and an unknown booking; nothing changes", async () => {
    const { bookingsRouter } = await import("./bookingsRouter");
    const api = bookingsRouter.createCaller(ctx);
    const before = (await db.select().from(bookings).where(eq(bookings.id, bookingId)))[0];
    await expect(api.updateCustomerDetails({ bookingId, customerName: "  ", address: NEW.address, customerEmail: NEW.email })).rejects.toThrow(/name/);
    await expect(api.updateCustomerDetails({ bookingId, customerName: NEW.name, address: "", customerEmail: NEW.email })).rejects.toThrow(/address/);
    await expect(api.updateCustomerDetails({ bookingId, customerName: NEW.name, address: NEW.address, customerEmail: "not-an-email" })).rejects.toThrow(/valid email/);
    await expect(api.updateCustomerDetails({ bookingId: 99999999, customerName: NEW.name, address: NEW.address, customerEmail: NEW.email })).rejects.toThrow(/Booking not found/);
    expect((await db.select().from(bookings).where(eq(bookings.id, bookingId)))[0]).toEqual(before);
  });
});
