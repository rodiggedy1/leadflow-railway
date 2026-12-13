// Payroll stays as it was (owner, 2026-12-13): "nothing changes payroll when the day is past or the job is marked completed".
// 1. A team's pay % applies from the day it is changed: past weeks keep the % they had, on every payroll screen.
// 2. A visit the team completed in the portal is locked like a past visit: no cancel, price, extras or team change; whole-booking
//    changes leave it as it is. Reopen job (removing the completion) makes it changeable again.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real procedures, invented data, nothing sent. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { calculateEffectivePayroll } from "./payrollCalculator";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0;
const L27 = 880901, L27_OTHER = 880902;
let team = 0, otherTeam = 0, profile = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const sunday = (date: string) => addDays(date, -new Date(`${date}T12:00:00Z`).getUTCDay());
const today = () => getEasternBusinessDate();
const iso = (date: string) => new Date(businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York")).toISOString();
const bookingsApi = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
const payrollApi = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const teamPayApi = async () => (await import("./teamPayRouter")).teamPayRouter.createCaller(ctx);
const qualityApi = async () => (await import("./qualityRouter")).qualityRouter.createCaller(ctx);
const LOCKED = /completed by the team and can't be changed/;
const pay = (jobDate: string, cents: number, percent: number) => calculateEffectivePayroll({ jobDate, jobRevenue: cents / 100, payPercent: percent }).finalPay;

/** A LeadFlow booking on `team`: visits on the given dates (all Assigned). */
async function booking(recurrence: "weekly" | "one-time", dates: string[]) {
  const n = ++seq, now = new Date(), first = dates[0];
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-FRZ${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
    customerName: `Fictional Freeze ${n}`, customerPhone: `+1302557${String(700 + n).padStart(4, "0")}`, customerEmail: "freeze@example.invalid", serviceId: "standard",
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Freeze St`, companyNotes: null, requestedLocalDate: first,
    requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "weekly" ? 18000 : null, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Freeze Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const jobs: number[] = [];
  for (const date of dates) jobs.push(Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date),
    customerName: `Fictional Freeze ${n}`, customerPhone: `+1302557${String(700 + n).padStart(4, "0")}`, customerEmail: "freeze@example.invalid", jobAddress: `${n} Freeze St`,
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence), bookingStatus: "assigned",
    teamName: "Freeze Team (fictional)", teamId: team, customerNotes: null, jobTotalCents: date === first ? 20000 : 18000,
    nextOccurrenceCreatedAt: recurrence === "weekly" && date !== dates.at(-1) ? now : null } as any))[0] as any).insertId));
  return { b, jobs };
}
/** The team marks the visit completed in the team portal. */
const completeInPortal = async (jobId: number) => db.insert(cleanerPortalJobProgress).values({ leadflowJobId: jobId, cleanerProfileId: profile, teamId: L27, jobStatus: "completed", createdAt: new Date(), updatedAt: new Date() } as any);
const row = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const without = (visit: any) => { const { updatedAt, ...rest } = visit; return rest; };

run("Payroll stays as it was", { timeout: 240_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "cleaner_profiles",
      "cleaner_portal_job_progress", "app_settings", "payment_authorizations", "agents", "cleaner_jobs", "leadflow_job_payroll_adjustments"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Freeze Team (fictional)", launch27TeamId: L27 } as any))[0] as any).insertId);
    otherTeam = Number(((await db.insert(schedulingTeams).values({ name: "Other Team (fictional)", launch27TeamId: L27_OTHER } as any))[0] as any).insertId);
    profile = Number(((await db.insert(cleanerProfiles).values({ name: "Freeze Team (fictional)", launch27TeamId: L27, isActive: 1, payPercent: "50" } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: "Other Team (fictional)", launch27TeamId: L27_OTHER, isActive: 1, payPercent: "45" } as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; network.calls.length = 0; });

  it("1. a pay % change applies from today: last week's pay is unchanged to the cent on every payroll screen", async () => {
    const lastWeekDay = addDays(today(), -7);
    const s = await booking("weekly", [lastWeekDay, today()]);
    await db.update(leadflowJobs).set({ bookingStatus: "completed" }).where(eq(leadflowJobs.id, s.jobs[0]));
    const [lastJob, todayJob] = s.jobs, lastWeek = sunday(lastWeekDay), thisWeek = sunday(today());
    const payroll = await payrollApi(), teamPay = await teamPayApi();
    const { listOwnedLeadflowJobs } = await import("./cleanerPortalJobResolver");
    const screens = async () => ({
      summary: await payroll.getPayrollTeamDetail({ weekStart: lastWeek, teamId: L27 }),
      drawer: await payroll.getPayrollPayoutSummary({ jobId: lastJob, source: "leadflow" }),
      teamPay: await teamPay.getTeams({ weekStart: lastWeek }),
      portal: (await listOwnedLeadflowJobs(profile, lastWeekDay, lastWeekDay, "unavailable")).jobs.map(job => ({ id: job.job.id, payPercent: job.payPercent })),
    });
    const before = await screens();
    expect(before.summary.jobs.find((j: any) => j.id === lastJob)).toMatchObject({ payoutPct: 50, finalPay: pay(lastWeekDay, 20000, 50) });

    await (await qualityApi()).updateCleaner({ id: profile, payPercent: "40" });

    // Last week: exactly the same on the Payroll Summary, the payout drawer, Team Pay and the team portal.
    expect(await screens()).toEqual(before);
    // Today and later: the new %.
    const now = await payroll.getPayrollTeamDetail({ weekStart: thisWeek, teamId: L27 });
    expect(now.jobs.find((j: any) => j.id === todayJob)).toMatchObject({ payoutPct: 40, finalPay: pay(today(), 18000, 40) });
    expect((await payroll.getPayrollPayoutSummary({ jobId: todayJob, source: "leadflow" })).basePayCents).toBe(Math.round(pay(today(), 18000, 40) * 100));
    const teamNow = (await teamPay.getTeams({ weekStart: thisWeek })).teams.find((t: any) => t.name === "Freeze Team (fictional)");
    expect(teamNow?.jobs.find((j: any) => j.id === String(todayJob))?.baseTeamPay).toBe(pay(today(), 18000, 40));
    expect((await listOwnedLeadflowJobs(profile, today(), today(), "unavailable")).jobs.map(job => job.payPercent)).toEqual(["40"]);

    // A second change the same day: last week still at 50, today at the latest %.
    await (await qualityApi()).updateCleaner({ id: profile, payPercent: "45" });
    expect(await screens()).toEqual(before);
    expect((await payroll.getPayrollTeamDetail({ weekStart: thisWeek, teamId: L27 })).jobs.find((j: any) => j.id === todayJob)).toMatchObject({ payoutPct: 45 });
    // Saving the profile without changing the % adds nothing to the history.
    const [history] = (await pool.query("SELECT value FROM app_settings WHERE `key` = 'payPercentHistory'")) as any;
    await (await qualityApi()).updateCleaner({ id: profile, payPercent: "45", name: "Freeze Team (fictional)" });
    const [again] = (await pool.query("SELECT value FROM app_settings WHERE `key` = 'payPercentHistory'")) as any;
    expect(JSON.parse(again[0].value)).toEqual(JSON.parse(history[0].value));
    expect(JSON.parse(again[0].value).map((c: any) => [c.from, c.to, c.effectiveDate])).toEqual([["50", "40", today()], ["40", "45", today()]]);
    await (await qualityApi()).updateCleaner({ id: profile, payPercent: "50" });
  });

  it("2. Booking CRM and Day Board refuse to cancel, re-price, change extras or unassign a visit the team completed; nothing changes", async () => {
    const s = await booking("weekly", [today(), addDays(today(), 7)]);
    const [done, next] = s.jobs;
    await completeInPortal(done);
    const api = await bookingsApi(), board = await payrollApi();
    const before = await row(done);
    await expect(api.cancelByStaff({ bookingId: s.b, jobId: done, scope: "visit", reason: null })).rejects.toThrow(LOCKED);
    await expect(api.cancelByStaff({ bookingId: s.b, jobId: done, scope: "future", reason: null })).rejects.toThrow(LOCKED);
    await expect(api.updateManualAmount({ bookingId: s.b, expectedDate: today(), expectedAmountCents: 20000, expectedRevision: 0, amountCents: 15000,
      scope: "visit", requestId: "00000000-0000-4000-8000-00000000f101" })).rejects.toThrow(LOCKED);
    await expect(api.updateManualAmount({ bookingId: s.b, expectedDate: today(), expectedAmountCents: 20000, expectedRevision: 0, amountCents: 15000,
      scope: "subsequent", requestId: "00000000-0000-4000-8000-00000000f102" })).rejects.toThrow(LOCKED);
    await expect(api.updateAppointmentExtras({ bookingId: s.b, jobId: done, previous: [], extras: [{ id: "inside_fridge", quantity: 1 }], scope: "visit" })).rejects.toThrow(LOCKED);
    await expect(api.unassignAppointment({ bookingId: s.b, jobId: done })).rejects.toThrow(LOCKED);
    await expect(board.cancel({ jobId: done })).rejects.toThrow(LOCKED);
    expect(without(await row(done))).toEqual(without(before));
    // The cancel popup no longer offers it; the next visit is offered instead.
    const preview = await api.cancellationPreview({ bookingId: s.b, jobId: null });
    expect(preview.appointments.map((a: any) => a.jobId)).toEqual([next]);
    // The next visit is still changeable.
    await expect(api.updateManualAmount({ bookingId: s.b, expectedDate: addDays(today(), 7), expectedAmountCents: 18000, expectedRevision: 0, amountCents: 17000,
      scope: "visit", requestId: "00000000-0000-4000-8000-00000000f103" })).resolves.toMatchObject({ selectedAmountCents: 17000 });
    expect(network.calls).toEqual([]);
  });

  it("3. whole-booking changes (cancel schedule, cancel booking, Assign team, booking save) leave the completed visit as it is", async () => {
    const api = await bookingsApi();
    // Cancel this and future from the next visit, and cancelling the whole booking.
    const a = await booking("weekly", [today(), addDays(today(), 7), addDays(today(), 14)]);
    await completeInPortal(a.jobs[0]);
    await api.cancelByStaff({ bookingId: a.b, jobId: a.jobs[1], scope: "future", reason: "Moving away (test)" });
    expect((await Promise.all(a.jobs.map(row))).map((v: any) => v.bookingStatus)).toEqual(["assigned", "cancelled", "cancelled"]);
    const b = await booking("weekly", [today(), addDays(today(), 7)]);
    await completeInPortal(b.jobs[0]);
    await api.cancel({ id: b.b });
    expect((await Promise.all(b.jobs.map(row))).map((v: any) => v.bookingStatus)).toEqual(["assigned", "cancelled"]);
    // Cancel with no visit chosen on a one-time booking whose only visit was completed today: the visit keeps its status.
    const once = await booking("one-time", [today()]);
    await completeInPortal(once.jobs[0]);
    await api.cancelByStaff({ bookingId: once.b, jobId: null, scope: "future", reason: null });
    expect((await row(once.jobs[0])).bookingStatus).toBe("assigned");

    // Assign team: the next visit gets the new team; the completed one keeps its team (and so its pay).
    const c = await booking("weekly", [today(), addDays(today(), 7)]);
    await completeInPortal(c.jobs[0]);
    const doneBefore = await row(c.jobs[0]);
    await api.assignTeam({ bookingId: c.b, teamId: otherTeam });
    expect(without(await row(c.jobs[0]))).toEqual(without(doneBefore));
    expect((await row(c.jobs[1])).teamId).toBe(otherTeam);
    // A booking save (instructions) reaches the next visit, not the completed one.
    await api.updateDetails({ bookingId: c.b, companyNotes: "Use the side door (fictional)" });
    expect(without(await row(c.jobs[0]))).toEqual(without(doneBefore));
    // A one-time booking's price save leaves the completed cleaning's price as it is.
    const d = await booking("one-time", [today()]);
    await completeInPortal(d.jobs[0]);
    await api.updateDetails({ bookingId: d.b, firstCleaningTotalCents: 25000 });
    expect((await row(d.jobs[0])).jobTotalCents).toBe(20000);
    expect(network.calls).toEqual([]);
  });

  it("4. the AI's skip / team change is sent to staff instead; Reopen job makes the visit changeable again", async () => {
    const s = await booking("weekly", [today(), addDays(today(), 7)]);
    await completeInPortal(s.jobs[0]);
    const { planVisitChange } = await import("./bookingVisitChangeService");
    const [bookingRow] = await db.select().from(bookings).where(eq(bookings.id, s.b));
    const jobs = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, s.b));
    const job = jobs.find((j: any) => j.id === s.jobs[0]);
    const plan = (kind: "skip_visit" | "reassign_team" | "update_instructions") => planVisitChange(db, { kind, scope: "visit", booking: bookingRow, job, bookingJobs: jobs,
      today: today(), previousTime: "10:00", timeZone: "America/New_York", instructions: "Fictional note", team: { id: otherTeam, name: "Other Team (fictional)" }, forUpdate: false });
    expect((await plan("skip_visit")).manual.join(" ")).toMatch(LOCKED);
    expect((await plan("reassign_team")).manual.join(" ")).toMatch(LOCKED);
    expect((await plan("update_instructions")).manual.join(" ")).not.toMatch(LOCKED);
    // Reopen job removes the completion: the visit can be re-priced again.
    await db.delete(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, s.jobs[0]));
    await expect((await bookingsApi()).updateManualAmount({ bookingId: s.b, expectedDate: today(), expectedAmountCents: 20000, expectedRevision: 0, amountCents: 19000,
      scope: "visit", requestId: "00000000-0000-4000-8000-00000000f104" })).resolves.toMatchObject({ selectedAmountCents: 19000 });
  });
});
