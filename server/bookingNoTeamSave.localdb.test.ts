// Having a team changes nothing about a save (owner, 2026-12-10): a booking without a team gets the same updates on its
// visits as one with a team. Adapted from equalAppointments.localdb.test.ts (same invented data and local throwaway TiDB).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, opsChatMessages, paymentAuthorizations, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { operationalBookingLocalTime } from "./bookingRescheduleService";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, team2 = 0, cleanerId = 0, seq = 0, phoneSeq = 700;
const L27_TEAM = { id: 880801, title: "L27 Equal Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302559${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const api = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
type Kind = "native" | "migrated";
type Customer = { kind: Kind; b: number; visits: number[]; past: number; name: string; general: string };

/** Upcoming visits at +2, +9 and +16 days (weekly) and one completed visit last week. */
async function nativeCustomer(): Promise<Customer> {
  const n = ++seq, phone = newPhone(), time = "10:00", now = new Date(), name = `Nora Native${n}`, first = addDays(today(), 2);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-EQAP${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Equal Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Equal Team (fictional)", teamId: team,
    customerNotes: "Gate code on file", jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  const visits = [await visit(first, { nextOccurrenceCreatedAt: now }), await visit(addDays(first, 7), { nextOccurrenceCreatedAt: now }), await visit(addDays(first, 14))];
  const past = await visit(addDays(today(), -5), { bookingStatus: "completed", customerNotes: "Gate code on file\nLast week's own note" });
  return { kind: "native", b, visits, past, name: `${name} Fictional`, general: "Gate code on file" };
}

/** The same, migrated from Launch27 through the real migration (customer notes and imported staff notes kept). */
async function migratedCustomer(): Promise<Customer> {
  const n = ++seq, phone = newPhone(), name = `Molly Migrated${n}`;
  const M = await import("./launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_950_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: "molly@example.invalid",
    serviceDate: iso(addDays(today(), offset), "10:00"), frequency: "Weekly", address: `${n} Migrated Ave, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [L27_TEAM], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "Gate code on file", staffNotes: "Imported staff note: alarm panel left of door", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_fictional",
    paymentBrand: "visa", paymentLast4: "4242", chargesOnHoldCents: 0, chargesOutstandingCents: 0 }));
  const entries = rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
  const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
  const schedule = preview.schedules.find((row: any) => row.customerName === `${name} Fictional`)!;
  expect(schedule.status).toBe("ready");
  const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Jane Office (fictional)" }, scheduleKeys: [schedule.key], confirmDuplicates: [] });
  expect(out.outcomes[0].result).toBe("migrated");
  const b = out.outcomes[0].bookingId!;
  const visits = (await visitsOf(b)).map((row: any) => row.id);
  const [head] = await visitsOf(b);
  const past = Number(((await db.insert(leadflowJobs).values({ ...head, id: undefined, jobDate: addDays(today(), -5), serviceDateTime: iso(addDays(today(), -5), "10:00"),
    bookingStatus: "completed", launch27BookingId: null, customerNotes: "Gate code on file\nLast week's own note", origin: LEADFLOW_JOB_ORIGIN_RECURRENCE } as any))[0] as any).insertId);
  return { kind: "migrated", b, visits, past, name: `${name} Fictional`, general: (await bookingOf(b)).specialRequestNotes.join("\n") };
}
const both = async () => [await nativeCustomer(), await migratedCustomer()];
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const timeOf = async (id: number) => operationalBookingLocalTime((await job(id)).serviceDateTime);
const dayBoard = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const editPrice = async (bookingId: number, date: string, from: number, to: number, scope: "visit" | "subsequent" = "visit") => {
  const revision = ((await bookingOf(bookingId)).manualAmountOverrides as any)?.revision ?? 0;
  return (await api()).updateManualAmount({ bookingId, expectedDate: date, expectedAmountCents: from, expectedRevision: revision, amountCents: to, scope, requestId: randomUUID() });
};
const lastActivity = async (b: number) => (await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_activity")))
  .map((row: any) => JSON.parse(row.metadata)).filter((record: any) => record.bookingId === b).at(-1);
/** What must stay as it was on an appointment: its date, time, price, team and extras. */
const fixed = async (id: number) => { const row = await job(id); return { date: row.jobDate, time: await timeOf(id), price: row.jobTotalCents, team: row.teamId, extras: row.extras, status: row.bookingStatus }; };

run("A booking save does the same with or without a team", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability", "agents", "cleaner_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Equal Team (fictional)", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    team2 = Number(((await db.insert(schedulingTeams).values({ name: "Second Team (fictional)", launch27TeamId: 880802 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: "Second Team (fictional)", phone: "+13025550962", language: "en", isActive: 1, payPercent: "50", launch27TeamId: 880802 } as any);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Equal Team (fictional)", phone: "+13025550961", language: "en", isActive: 1, payPercent: "50", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });
  /** Takes the team off the booking and all of its visits (an Unassigned booking). */
  const withoutTeam = async (b: number) => {
    await db.update(bookings).set({ assignmentStatus: "unassigned" }).where(eq(bookings.id, b));
    await db.delete(bookingAssignments).where(eq(bookingAssignments.bookingId, b));
    await db.update(leadflowJobs).set({ teamId: null, teamName: null, bookingStatus: "unassigned" }).where(and(eq(leadflowJobs.bookingId, b), eq(leadflowJobs.bookingStatus, "assigned")));
  };
  const oneTime = async (team: boolean) => {
    const c = await nativeCustomer();
    await db.update(bookings).set({ recurrence: "one-time", futureVisitTotalCents: null }).where(eq(bookings.id, c.b));
    await db.update(leadflowJobs).set({ jobTotalCents: 20000 }).where(eq(leadflowJobs.id, c.visits[0]));
    if (!team) await withoutTeam(c.b);
    return c;
  };
  const shown = async (jobId: number) => { const j = await job(jobId);
    return ((await (await api()).dayAppointments({ date: j.jobDate })).appointments.find((a: any) => a.jobId === jobId) as any)?.amountCents; };

  it("one-time booking: extras and price reach the visit the same with or without a team; the visit stays Unassigned", async () => {
    for (const team of [true, false]) {
      const c = await oneTime(team);
      await (await api()).updateDetails({ bookingId: c.b, extras: [{ id: "inside-fridge", quantity: 1 }], firstCleaningTotalCents: 24500 });
      expect(await job(c.visits[0]), `team ${team}`).toMatchObject({ extras: '["inside-fridge"]', jobTotalCents: 24500,
        bookingStatus: team ? "assigned" : "unassigned", teamId: team ? expect.any(Number) : null });
      expect(await shown(c.visits[0]), `team ${team}`).toBe(24500);   // the price the Booking CRM and Day Board show
      // Removing it lowers the price again.
      await (await api()).updateDetails({ bookingId: c.b, extras: [], firstCleaningTotalCents: 20000 });
      expect(await job(c.visits[0]), `team ${team}`).toMatchObject({ extras: "[]", jobTotalCents: 20000 });
      expect(await job(c.past)).toMatchObject({ bookingStatus: "completed" });   // history untouched
    }
  });

  it("instructions reach upcoming visits the same with or without a team; past visits untouched", async () => {
    for (const team of [true, false]) {
      const c = await nativeCustomer();
      if (!team) await withoutTeam(c.b);
      await (await api()).updateDetails({ bookingId: c.b, companyNotes: `New gate code ${team ? 1 : 2} (fictional)` });
      for (const id of c.visits) expect((await job(id)).customerNotes, `team ${team}`).toContain(`New gate code ${team ? 1 : 2} (fictional)`);
      expect((await job(c.past)).customerNotes).toBe("Gate code on file\nLast week's own note");
      for (const id of c.visits) expect((await job(id)).bookingStatus).toBe(team ? "assigned" : "unassigned");
    }
  });

  it("unchanged rules: a manual price on a one-time booking stays; recurring prices never change through a booking save", async () => {
    for (const team of [true, false]) {
      const c = await oneTime(team);
      await editPrice(c.b, (await job(c.visits[0])).jobDate, 20000, 19000, "visit");
      await (await api()).updateDetails({ bookingId: c.b, extras: [{ id: "inside-fridge", quantity: 1 }], firstCleaningTotalCents: 24500 });
      expect(await job(c.visits[0]), `team ${team}`).toMatchObject({ extras: '["inside-fridge"]', jobTotalCents: 19000 });
      const r = await nativeCustomer();
      if (!team) await withoutTeam(r.b);
      const before = await Promise.all(r.visits.map(async id => (await job(id)).jobTotalCents));
      await (await api()).updateDetails({ bookingId: r.b, firstCleaningTotalCents: 21000 });
      expect(await Promise.all(r.visits.map(async id => (await job(id)).jobTotalCents)), `team ${team}`).toEqual(before);
    }
  });

  it("a cancelled booking without a team: its visits stay cancelled and get nothing", async () => {
    const c = await oneTime(false);
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, c.b));
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, c.visits[0]));
    await (await api()).updateDetails({ bookingId: c.b, companyNotes: "Should not reach a cancelled visit (fictional)" }).catch(() => undefined);
    expect(await job(c.visits[0])).toMatchObject({ bookingStatus: "cancelled", jobTotalCents: 20000 });
    expect((await job(c.visits[0])).customerNotes).not.toContain("Should not reach");
  });
});
