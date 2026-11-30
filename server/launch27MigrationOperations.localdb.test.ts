// Release 2 correction (owner, 2026-11-30): for migrated bookings, operations (Field Management reminders, ETA calls,
// tracker texts) run from the LeadFlow visit, classic payroll is fed from that same row, Launch27 copies never reach
// operations or review requests, and a separate Launch27 schedule of the same customer is never suppressed.
// Real local throwaway TiDB (127.0.0.1 only), real procedures, simulated Launch27 records; every send is a recorder.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { and, eq, inArray } from "drizzle-orm";
import { cleanerJobs, cleanerProfiles, completedJobs, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], lateAssignment: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./fieldMgmtEngine", async importOriginal => ({ ...(await importOriginal<object>()),
  maybeTriggerLateAssignmentSms: async (...args: unknown[]) => { sent.lateAssignment.push(args); return { triggered: false, reason: "test" }; } }));
const fake = vi.hoisted(() => ({ byDate: new Map<string, unknown[]>() }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => { const rows = fake.byDate.get(date) ?? []; return { date, fetched: rows.length, bookings: rows }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, D: string, cleanerMig = 0, teamMig = 0, bookingId = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "09:00") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
let nextId = 9_200_000;
const l27 = (date: string, o: Partial<Launch27Booking> = {}): Launch27Booking => ({ id: nextId++, phone: "+1 302 555 7101", firstName: "Ann", lastName: "Ops", fullName: "Ann Ops (fictional)",
  email: "annops@example.invalid", serviceDate: iso(date), frequency: "Weekly", address: "11 Fictional Way, Testville, DE 19901", city: "", state: "", zip: "", totalRevenue: 150, baseRevenue: 150,
  bookingStatus: "assigned", completed: false, teams: [{ id: 880101, title: "L27 Team Mig", share: 55, bgColor: "#888" }], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
  customerNotes: "", staffNotes: "", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_FICTIONAL_OPS", paymentBrand: "visa", paymentLast4: "4242", chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...o });
let A: Launch27Booking[] = [];
const rowsOn = async (date: string) => db.select().from(cleanerJobs).where(eq(cleanerJobs.jobDate, date));
const visits = async () => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate));
const sync = async (date: string) => (await import("./qualityRouter")).qualityRouter.createCaller(ctx).syncTodayJobs({ date });

run("Release 2: operations use the LeadFlow visit of migrated bookings", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "scheduling_teams", "cleaner_profiles",
      "cleaner_jobs", "completed_jobs", "completed_job_batches", "ops_chat_messages", "app_settings", "agents", "confirmation_calls", "schedule_assignments", "leadflow_launch27_visit_notes"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    teamMig = Number((await db.insert(schedulingTeams).values({ name: "Team Mig (fictional)", launch27TeamId: 880101 } as any))[0].insertId);
    cleanerMig = Number((await db.insert(cleanerProfiles).values({ name: "L27 Team Mig", launch27TeamId: 880101, isActive: 1, payPercent: "55" } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 'test', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 'test', 'text')");
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
    D = addDays(today, 2);
    A = [0, 7, 14].map(offset => l27(addDays(D, offset)));
    const M = await import("./launch27MigrationService");
    const window = M.migrationWindow({ days: 21 }, today);
    const entries = A.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
    const preview = await M.previewLaunch27Migration(db, entries, window, "simulated");
    const result = await M.migrateLaunch27Schedules(db, { entries, window, source: "simulated", scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [], actor: { agentId: 7, agentName: "Fictional Admin" } });
    expect(result.outcomes[0].result).toBe("migrated");
    bookingId = result.outcomes[0].bookingId!;
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("Sync from Launch27: the LeadFlow visit is the operational row (with its pay share); Launch27's copy never enters; a separate schedule stays", async () => {
    const visitD = (await visits())[0];
    // A Launch27 copy synced before the migration, still in operations:
    await db.insert(cleanerJobs).values({ bookingId: A[0].id, cleanerProfileId: cleanerMig, cleanerName: "L27 Team Mig", teamName: "L27 Team Mig", jobDate: D, customerName: A[0].fullName,
      customerPhone: A[0].phone, jobAddress: A[0].address, frequency: "Weekly", serviceType: "2 bedrooms", bookingStatus: "assigned", completedJobId: 0, jobRevenue: "150" } as any);
    // Launch27 that day: the migrated visit's copy, a SEPARATE monthly deep clean of the same customer at the same address, and another customer.
    const separate = l27(D, { frequency: "Monthly", serviceNames: ["Deep clean"], totalRevenue: 320, teams: [{ id: 880102, title: "L27 Team Two", share: 50, bgColor: "#888" }] });
    const other = l27(D, { phone: "+1 302 555 7102", fullName: "Bo Other (fictional)", address: "12 Fictional Way", teams: [{ id: 880102, title: "L27 Team Two", share: 50, bgColor: "#888" }] });
    fake.byDate.set(D, [A[0], separate, other]);
    sent.lateAssignment = [];
    const result = await sync(D);
    expect(result).toMatchObject({ bookingsFetched: 3, managedInLeadFlow: 1, nativeVisits: { created: 1, sameCustomerInLaunch27: 0, launch27CopiesRemoved: 0 } });
    const rows = await rowsOn(D);
    expect(rows.filter((row: any) => row.bookingId === A[0].id)).toEqual([]);                                    // Launch27 copy gone, never re-added
    const fed = rows.find((row: any) => row.bookingId === -visitD.id);
    // Pay share and base pay exactly as the Launch27 sync computes them for a Launch27 row (same effective-pay formula).
    const { calculateEffectivePayroll } = await import("./payrollCalculator");
    const expectedBase = String(calculateEffectivePayroll({ jobDate: D, jobRevenue: 150, payPercent: 55, manualAdjustment: 0, legacyBasePay: 82.5 } as any).basePay);
    expect(fed).toMatchObject({ teamName: "Team Mig (fictional)", bookingStatus: "assigned", serviceDateTime: visitD.serviceDateTime, jobRevenue: "150", payPercent: "55", basePay: expectedBase });
    expect(rows.filter((row: any) => row.bookingId === separate.id || row.bookingId === other.id)).toHaveLength(2); // the separate schedule is kept
    expect(sent.lateAssignment.map(args => (args as unknown[])[0]).every(id => rows.some((row: any) => row.id === id && row.bookingId !== A[0].id))).toBe(true);
    // Running the sync again changes nothing.
    expect(await sync(D)).toMatchObject({ managedInLeadFlow: 1, nativeVisits: { created: 0, updated: 1 } });
    expect((await rowsOn(D)).filter((row: any) => row.bookingId === A[0].id || row.bookingId === -visitD.id)).toHaveLength(1);
    // Classic payroll: the migrated visit is paid once, from LeadFlow's row; the Launch27 copy is not counted.
    const { router } = await import("./_core/trpc");
    const { legacyPayrollProcedures } = await import("./legacyPayrollProcedures");
    const payroll = router(legacyPayrollProcedures as any).createCaller(ctx) as any;
    const summary = await payroll.getLegacyPayrollSummary({ weekStart: D });
    expect(summary.rows.find((row: any) => row.teamName === "Team Mig (fictional)")).toMatchObject({ jobs: 1 });
    const detail = await payroll.getLegacyTeamDetail({ weekStart: D, teamName: "Team Mig (fictional)" });
    expect(detail.jobs.map((job: any) => job.bookingId ?? job.id).length).toBe(1);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("a rescheduled visit's operations move to the new date at once; a skipped or cancelled visit leaves operations", async () => {
    const [visitD, visitD7] = await visits();
    // D+1 and D+7 were synced too (staff press Sync from Launch27 for them).
    fake.byDate.set(addDays(D, 1), [l27(addDays(D, 1), { phone: "+1 302 555 7103", fullName: "Cy Other (fictional)", address: "13 Fictional Way" })]);
    fake.byDate.set(addDays(D, 7), [A[1]]);
    await sync(addDays(D, 1)); await sync(addDays(D, 7));
    expect((await rowsOn(addDays(D, 7))).map((row: any) => row.bookingId)).toEqual([-visitD7.id]);              // only LeadFlow's visit, no Launch27 copy
    // A date synced BEFORE the migration still holds Launch27's copy: the next refresh replaces it by LeadFlow's visit.
    const D14 = addDays(D, 14), visitD14 = (await visits()).find((visit: any) => visit.jobDate === D14);
    await db.insert(cleanerJobs).values({ bookingId: A[2].id, cleanerProfileId: cleanerMig, cleanerName: "L27 Team Mig", teamName: "L27 Team Mig", jobDate: D14, customerName: A[2].fullName,
      customerPhone: A[2].phone, jobAddress: A[2].address, frequency: "Weekly", serviceType: "2 bedrooms", bookingStatus: "assigned", completedJobId: 0, jobRevenue: "150" } as any);
    const { refreshNativeOperations } = await import("./nativeOperationsRefresh");
    expect((await refreshNativeOperations({ bookingIds: [bookingId] }, "test")).dates).toContain(D14);
    expect((await rowsOn(D14)).map((row: any) => row.bookingId)).toEqual([-visitD14.id]);
    // Reschedule (Day Board) D → D+1 at 10:30: its operations row moves straight away (no new sync needed).
    const jobs = (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
    await jobs.update({ jobId: visitD.id, jobDate: addDays(D, 1), jobTime: "10:30", rescheduleMode: "visit" });
    expect((await rowsOn(D)).filter((row: any) => row.bookingId === -visitD.id)).toEqual([]);                    // nothing left on the old date
    expect((await rowsOn(addDays(D, 1))).find((row: any) => row.bookingId === -visitD.id)).toMatchObject({ serviceDateTime: iso(addDays(D, 1), "10:30"), bookingStatus: "assigned" });
    // Skip the D+7 visit (Booking CRM): its operations row leaves at once.
    const bookingsApi = (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
    await bookingsApi.skipAppointment({ bookingId, jobId: visitD7.id });
    expect((await rowsOn(addDays(D, 7))).filter((row: any) => row.bookingId === -visitD7.id)).toEqual([]);
    // A later sync of that date does not bring it (or its Launch27 copy) back.
    await sync(addDays(D, 7));
    expect((await rowsOn(addDays(D, 7))).filter((row: any) => row.bookingId === -visitD7.id || row.bookingId === A[1].id)).toEqual([]);
    // Cancel the whole booking: its remaining operations rows leave.
    await bookingsApi.cancel({ id: bookingId });
    const left = await db.select().from(cleanerJobs).where(inArray(cleanerJobs.bookingId, (await visits()).map((visit: any) => -visit.id)));
    expect(left.filter((row: any) => !["rescheduled", "cancelled"].includes(row.bookingStatus))).toEqual([]);
    expect(sent.sms).toEqual([]);
  });

  it("completed jobs: a migrated visit's Launch27 copy never becomes a review request; a separate schedule still does", async () => {
    const separate = l27(D, { frequency: "Monthly", serviceNames: ["Deep clean"], totalRevenue: 320, bookingStatus: "completed", completed: true });
    const copy = { ...A[0], bookingStatus: "completed", completed: true };
    fake.byDate.set(D, [copy, separate]);
    const l27Api = (await import("./launch27Router")).launch27Router.createCaller(ctx) as any;
    await l27Api.syncCompletedJobs({ date: D });
    const rows = await db.select().from(completedJobs).where(eq(completedJobs.jobDate, D));
    expect(rows.filter((row: any) => row.launch27BookingId === String(copy.id))).toEqual([]);
    expect(rows.filter((row: any) => row.launch27BookingId === String(separate.id))).toHaveLength(1);
    // The automatic nightly sync skips it too.
    await db.delete(completedJobs).where(eq(completedJobs.jobDate, D));
    const { runNightlySync } = await import("./cronSync");
    await runNightlySync(D);
    const nightly = await db.select().from(completedJobs).where(eq(completedJobs.jobDate, D));
    expect(nightly.filter((row: any) => row.launch27BookingId === String(copy.id))).toEqual([]);
    expect(nightly.filter((row: any) => row.launch27BookingId === String(separate.id))).toHaveLength(1);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
    expect(and).toBeTruthy();
  });
});
