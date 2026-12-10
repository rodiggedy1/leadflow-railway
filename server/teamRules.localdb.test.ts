// Having a team changes nothing (owner, 2026-12-10): items 3, 6, 7 and 8 of the "has a team" clean-up, each run with and
// without a team on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1). Invented data; nothing is sent.
// Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0;
const TEAM = { teamId: 4242, teamName: "Rules Team (fictional)" };
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const L = () => import("./bookingLifecycleService");

/** An invented booking (no visits). `team`: the booking has an assigned team. */
async function booking(opts: { team: boolean; status?: string; source?: string; agent?: boolean; date?: string; recurrence?: string }) {
  const n = ++seq, now = new Date(), date = opts.date ?? addDays(today(), 3), recurrence = opts.recurrence ?? "weekly";
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-RULES${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-9000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "b".repeat(64), source: opts.source ?? "full_page", status: opts.status ?? "needs_attention", availabilityStatus: "requested",
    assignmentStatus: opts.team ? "assigned" : "unassigned", paymentStatus: "not_started", ...(opts.agent ? { bookedByAgentId: 7, bookedByAgentName: "Jane Office (fictional)" } : {}),
    customerName: `Rita Rules${n} Fictional`, customerPhone: `+1302556${String(n).padStart(4, "0")}`, customerEmail: "rita@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Rules Rd`, companyNotes: "Gate code on file", requestedLocalDate: date,
    requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000, priceSnapshot: {}, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  if (opts.team) await db.insert(bookingAssignments).values({ bookingId: b, ...TEAM, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  return b;
}
/** An invented visit of booking `b` on `date`, with the booking's team when `team`. */
async function visit(b: number, date: string, team: boolean, extra: Record<string, unknown> = {}) {
  const row = await bookingOf(b);
  return Number(((await db.insert(leadflowJobs).values({ origin: date === row.requestedLocalDate ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b,
    jobDate: date, serviceDateTime: iso(date, "10:00"), customerName: row.customerName, customerPhone: row.customerPhone, customerEmail: row.customerEmail, jobAddress: row.address,
    serviceName: row.serviceName, bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(row.recurrence), customerNotes: "Gate code on file", jobTotalCents: 20000,
    bookingStatus: team ? "assigned" : "unassigned", teamId: team ? TEAM.teamId : null, teamName: team ? TEAM.teamName : null, ...extra } as any))[0] as any).insertId);
}
const project = async (b: number, team: boolean) => db.transaction(async (tx: any) => (await L()).syncNativeBookingOperationalProjection(tx, await bookingOf(b), team ? TEAM : null));

run("Having a team changes nothing (real local TiDB)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "ops_chat_messages", "app_settings"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("3. the next recurring visit is Assigned with a team and Unassigned without one", async () => {
    const { runEndOfDayLeadflowJobRecurrence } = await import("./leadflowJobsService");
    const ids: Record<string, number> = {};
    for (const team of [true, false]) { ids[String(team)] = await booking({ team, date: today() }); await visit(ids[String(team)], today(), team); }
    await runEndOfDayLeadflowJobRecurrence();
    for (const team of [true, false]) {
      const next = (await visitsOf(ids[String(team)])).find((row: any) => row.jobDate > today());
      expect(next, `team ${team}`).toMatchObject({ bookingStatus: team ? "assigned" : "unassigned", teamId: team ? TEAM.teamId : null });
    }
  });

  it("6. a booking still at the payment step gets no visit, team or not; once booked it gets one (with its team)", async () => {
    for (const team of [true, false]) {
      const b = await booking({ team, status: "pending_payment" });   // a public booking waiting at the payment step
      await project(b, team);
      expect(await visitsOf(b), `team ${team}`).toHaveLength(0);
      await db.update(bookings).set({ status: "needs_attention" }).where(eq(bookings.id, b));   // the payment step finished
      expect(await db.transaction(async (tx: any) => (await L()).placeNativeBookingOnSchedule(tx, b))).toBe(true);
      expect(await visitsOf(b), `team ${team}`).toEqual([expect.objectContaining({ bookingStatus: team ? "assigned" : "unassigned", teamId: team ? TEAM.teamId : null })]);
    }
  });

  it("6. a past-dated or Launch27-migrated booking gets no visit from a save, team or not; a staff booking waiting for the card does", async () => {
    for (const team of [true, false]) {
      const past = await booking({ team, date: addDays(today(), -3) });
      await project(past, team);
      expect(await visitsOf(past), `past, team ${team}`).toHaveLength(0);
      const migrated = await booking({ team, source: "launch27_migration" });
      await project(migrated, team);
      expect(await visitsOf(migrated), `migrated, team ${team}`).toHaveLength(0);
      const staff = await booking({ team, status: "pending_payment", agent: true });
      await project(staff, team);
      expect(await visitsOf(staff), `staff, team ${team}`).toEqual([expect.objectContaining({ bookingStatus: team ? "assigned" : "unassigned" })]);
    }
  });

  it("7. a cancelled booking: its open visits become cancelled and get nothing else, team or not; past ones untouched; no visit created", async () => {
    for (const team of [true, false]) {
      const b = await booking({ team });
      const first = (await bookingOf(b)).requestedLocalDate;
      const open = [await visit(b, first, team), await visit(b, addDays(first, 7), team)];
      const past = await visit(b, addDays(today(), -4), team, { bookingStatus: "completed" });
      await db.update(bookings).set({ status: "cancelled", companyNotes: "Should not reach a visit (fictional)", firstCleaningTotalCents: 99900 }).where(eq(bookings.id, b));
      await project(b, team);
      for (const id of open) {
        const row = (await visitsOf(b)).find((r: any) => r.id === id);
        expect(row, `team ${team}`).toMatchObject({ bookingStatus: "cancelled", jobTotalCents: 20000, customerNotes: "Gate code on file" });
      }
      expect((await visitsOf(b)).find((r: any) => r.id === past)).toMatchObject({ bookingStatus: "completed" });
      const none = await booking({ team, status: "cancelled" });
      await project(none, team);
      expect(await visitsOf(none), `team ${team}`).toHaveLength(0);
    }
  });

  it("8. the schedule extender reports a recurring booking with no visit yet (not hidden), team or not", async () => {
    const { extendNativeRecurrenceHorizon } = await import("./nativeRecurrenceHorizon");
    for (const team of [true, false]) {
      const b = await booking({ team, status: "pending_payment" });
      const summary = await extendNativeRecurrenceHorizon(db, { bookingIds: [b], today: today(), by: "test" });
      expect(summary.stopped, `team ${team}`).toEqual([expect.objectContaining({ bookingId: b, reason: "no visit yet" })]);
    }
  });

  it("8. Skip works on a recurring booking with no visit yet, like Cancel: the first is recorded as skipped and the schedule continues", async () => {
    const { cancelByStaff } = await import("./bookingCancelReinstateService");
    for (const team of [true, false]) {
      const b = await booking({ team });
      const first = (await bookingOf(b)).requestedLocalDate;
      const out = await db.transaction((tx: any) => cancelByStaff(tx, { bookingId: b, jobId: null, scope: "visit", reason: null, skip: true,
        actor: { id: "7", name: "Jane Office (fictional)" }, today: today() }));
      expect(out.record.kind).toBe("skip_appointment");
      const rows = await visitsOf(b);
      expect(rows, `team ${team}`).toEqual([
        expect.objectContaining({ jobDate: first, bookingStatus: "cancelled" }),
        expect.objectContaining({ jobDate: addDays(first, 7), bookingStatus: team ? "assigned" : "unassigned", teamId: team ? TEAM.teamId : null }),
      ]);
      expect((await bookingOf(b)).status).toBe("needs_attention");
      const notes = (await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_activity"))).map((row: any) => JSON.parse(row.metadata)).filter((r: any) => r.bookingId === b);
      expect(notes.at(-1)).toMatchObject({ kind: "skip_appointment" });
    }
    expect(network.calls).toEqual([]);
  });
});
