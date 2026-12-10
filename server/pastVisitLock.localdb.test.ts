// Past visits are locked (owner, 2026-12-10), completed or not, through the real Booking CRM and Day Board procedures.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, nothing sent or charged. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string) => new Date(businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York")).toISOString();
const bookingsApi = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
const dayBoard = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const PAST = /in the past and can't be changed/;

/** A weekly LeadFlow booking: a past visit that was never marked completed, a past cancelled one, and two upcoming. */
async function weekly(recurrence: "weekly" | "one-time" = "weekly") {
  const n = ++seq, first = recurrence === "weekly" ? addDays(today(), 2) : addDays(today(), -5), now = new Date();
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-PAST${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
    customerName: `Fictional Past ${n}`, customerPhone: `+1302556${String(700 + n).padStart(4, "0")}`, customerEmail: "past@example.invalid", serviceId: "standard",
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Past St`, companyNotes: null, requestedLocalDate: first,
    requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "weekly" ? 18000 : null, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Past Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date),
    customerName: `Fictional Past ${n}`, customerPhone: `+1302556${String(700 + n).padStart(4, "0")}`, customerEmail: "past@example.invalid", jobAddress: `${n} Past St`,
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence), bookingStatus: "assigned",
    teamName: "Past Team (fictional)", teamId: team, customerNotes: null, jobTotalCents: date === first ? 20000 : 18000, ...extra } as any))[0] as any).insertId);
  if (recurrence === "one-time") return { b, past: await visit(first), pastCancelled: 0, upcoming: [] as number[] };
  const past = await visit(addDays(today(), -5));
  const pastCancelled = await visit(addDays(today(), -12), { bookingStatus: "cancelled" });
  const upcoming = [await visit(first), await visit(addDays(first, 7))];
  return { b, past, pastCancelled, upcoming };
}
const row = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];

run("Past visits are locked (completed or not)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "cleaner_profiles",
      "cleaner_portal_job_progress", "app_settings", "payment_authorizations", "agents", "cleaner_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Past Team (fictional)", launch27TeamId: 880801 } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; network.calls.length = 0; });

  it("Booking CRM: cancel (this appointment / this and future), reinstate and Edit price refuse a past visit; nothing changes", async () => {
    const s = await weekly();
    const api = await bookingsApi();
    const before = await row(s.past), bookingBefore = await bookingOf(s.b);
    await expect(api.cancelByStaff({ bookingId: s.b, jobId: s.past, scope: "visit", reason: null })).rejects.toThrow(PAST);
    await expect(api.cancelByStaff({ bookingId: s.b, jobId: s.past, scope: "future", reason: null })).rejects.toThrow(PAST);
    await expect(api.reinstatePreview({ bookingId: s.b, jobId: s.pastCancelled })).rejects.toThrow(PAST);
    await expect(api.reinstate({ bookingId: s.b, mode: "appointment", jobIds: [s.pastCancelled], date: addDays(today(), 3), time: "10:00", teamId: null, reason: null })).rejects.toThrow(PAST);
    await expect(api.updateManualAmount({ bookingId: s.b, expectedDate: addDays(today(), -5), expectedAmountCents: 18000, expectedRevision: 0, amountCents: 15000,
      scope: "visit", requestId: "00000000-0000-4000-8000-00000000a101" })).rejects.toThrow(PAST);
    expect(await row(s.past)).toEqual(before);
    expect((await row(s.pastCancelled)).bookingStatus).toBe("cancelled");
    expect(await bookingOf(s.b)).toEqual(bookingBefore);
    // Today's and later visits stay changeable: Edit price on the next visit still works.
    await expect(api.updateManualAmount({ bookingId: s.b, expectedDate: addDays(today(), 2), expectedAmountCents: 20000, expectedRevision: 0, amountCents: 19000,
      scope: "visit", requestId: "00000000-0000-4000-8000-00000000a102" })).resolves.toMatchObject({ selectedAmountCents: 19000 });
    expect(network.calls).toEqual([]);
  });

  it("Day Board: cancelling a past visit and changing its frequency are refused; an upcoming visit still cancels", async () => {
    const s = await weekly();
    const board = await dayBoard();
    const before = await row(s.past);
    await expect(board.cancel({ jobId: s.past })).rejects.toThrow(PAST);
    await expect(board.update({ jobId: s.past, frequency: "Monthly" })).rejects.toThrow(PAST);
    expect(await row(s.past)).toEqual(before);
    await expect(board.cancel({ jobId: s.upcoming[1] })).resolves.toMatchObject({ bookingStatus: "cancelled" });
  });

  it("cancelling the whole booking or its schedule cancels only today's and later visits; the past visit keeps its status", async () => {
    const s = await weekly();
    const api = await bookingsApi();
    await api.cancelByStaff({ bookingId: s.b, jobId: s.upcoming[0], scope: "future", reason: "Moving away (test)" });
    expect((await row(s.past)).bookingStatus).toBe("assigned");
    expect((await Promise.all(s.upcoming.map(row))).map((visit: any) => visit.bookingStatus)).toEqual(["cancelled", "cancelled"]);
    const other = await weekly();
    await api.cancel({ id: other.b });
    expect((await row(other.past)).bookingStatus).toBe("assigned");
    expect((await Promise.all(other.upcoming.map(row))).map((visit: any) => visit.bookingStatus)).toEqual(["cancelled", "cancelled"]);
    // A one-time booking whose visit is past: its visit stays as it was.
    const once = await weekly("one-time");
    await api.cancelByStaff({ bookingId: once.b, jobId: null, scope: "future", reason: null }).catch(() => undefined);
    expect((await row(once.past)).bookingStatus).toBe("assigned");
    expect(network.calls).toEqual([]);
  });
});
