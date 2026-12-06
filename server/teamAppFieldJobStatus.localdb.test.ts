// Owner, 2026-12-06: when a team taps On the way, Arrived, Start or Complete in the team app, the visit's field job is
// updated automatically, so the field automations see it; completed LeadFlow appointments reach the Completed Jobs list
// without Sync; the obsolete Schedule Sync Alert is gone. Real local throwaway TiDB (127.0.0.1 only), real code, real
// field automations; every text is a recorder and the network is forbidden. Invented data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { and, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, completedJobs, cronHeartbeats, fieldMgmtLog, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";

const sent = vi.hoisted(() => ({ sms: [] as Array<{ to: string; content: string }>, network: [] as unknown[], cleanerId: 0 }));
// Every export replaced (no importOriginal: the real module loads the whole app router, whose modules would keep the real sender).
vi.mock("./openphone", () => ({ sleep: async () => {}, buildQuoteSmsMessage: () => "", estimatePrice: () => 0, fetchCallRecordings: async () => [],
  sendSms: async (input: { to: string; content: string }) => { sent.sms.push({ to: input.to, content: input.content }); return { success: true, messageId: `msg-${sent.sms.length}` }; } }));
vi.mock("./_core/cleanerAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getCleanerFromRequest: async () => ({ cleanerId: sent.cleanerId, cleanerName: "Team Alpha (fictional)", cleanerPhone: "+13025557701" }) }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, team = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const TEAM_PHONE = "+13025557701";
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function visit(o: { startsInMinutes?: number; date?: string; phone?: string } = {}) {
  const n = ++seq;
  const [res] = await db.insert(leadflowJobs).values({ origin: "native", bookingId: 820000 + n, jobDate: o.date ?? today, serviceDateTime: inMinutes(o.startsInMinutes ?? 31),
    customerName: `Customer ${n} (fictional)`, customerPhone: o.phone ?? `+1302555${String(6000 + n).padStart(4, "0")}`, customerEmail: null,
    jobAddress: `${n} Fictional Lane`, bookingStatus: "assigned", teamId: team, teamName: "Team Alpha (fictional)", jobTotalCents: 16000, frequency: "Every 2 weeks" });
  return Number(res.insertId);
}
const fieldCheck = async () => (await import("./nativeOperationsRefresh")).reconcileNativeFieldJobs([today], "test check");
const fieldJob = async (visitId: number) => (await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -visitId)))[0];
const steps = async (visitId: number) => (await db.select({ step: fieldMgmtLog.step }).from(fieldMgmtLog).where(eq(fieldMgmtLog.cleanerJobId, (await fieldJob(visitId)).id))).map((r: any) => r.step).sort();
const key = (visitId: number) => `leadflow:${visitId}`;
async function teamApp() {
  const { cleanerPortalProgressRouter } = await import("./cleanerPortalProgressRouter");
  const { cleanerPortalSignoffRouter } = await import("./cleanerPortalSignoffRouter");
  return { progress: cleanerPortalProgressRouter.createCaller(ctx), signoff: cleanerPortalSignoffRouter.createCaller(ctx) };
}
async function runAutomations() {
  const engine = await import("./fieldMgmtEngine");
  const logs: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  try {
    await engine.runExceptionHandling();
    await engine.runNoShowEscalation();
    await engine.runEtaCallTrigger();
    await engine.runMidJobNudges();
  } finally { spy.mockRestore(); }
  return { etaCallsFor: (fieldJobId: number) => logs.filter(line => line.includes(`Firing eta_call_1 for job ${fieldJobId} `)).length };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 300));

run("team app status reaches the field job; completed appointments reach Completed Jobs (no Sync)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "scheduling_teams", "cleaner_profiles", "cleaner_jobs", "cleaner_portal_job_progress", "cleaner_portal_job_signoffs",
      "field_mgmt_log", "step_locks", "job_alerts", "ops_chat_messages", "completed_jobs", "completed_job_batches", "cron_heartbeats", "confirmation_calls", "schedule_assignments", "agents"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    team = Number((await db.insert(schedulingTeams).values({ name: "Team Alpha (fictional)", launch27TeamId: 770301 } as any))[0].insertId);
    sent.cleanerId = Number((await db.insert(cleanerProfiles).values({ name: "Team Alpha (fictional)", launch27TeamId: 770301, phone: TEAM_PHONE, isActive: 1 } as any))[0].insertId);
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });
  beforeEach(() => { sent.sms = []; });

  it("checked-in teams get no check-in reminder, staff get no no-show alert, and teams with an ETA or already there get no ETA call (a team that did nothing still does)", async () => {
    const arrived = await visit(), started = await visit(), onTheWay = await visit(), nothing = await visit();
    await fieldCheck();
    const app = await teamApp();
    await app.progress.markArrived({ portalJobKey: key(arrived) });
    await app.progress.startJob({ portalJobKey: key(started) });
    await app.progress.setEta({ portalJobKey: key(onTheWay), minutes: 20 });
    expect(await fieldJob(arrived)).toMatchObject({ jobStatus: "in_progress", etaTimestamp: null });
    expect(await fieldJob(started)).toMatchObject({ jobStatus: "in_progress", etaTimestamp: null });
    const otw = await fieldJob(onTheWay);
    expect(otw).toMatchObject({ jobStatus: "on_the_way", etaSource: "portal_tap" });
    expect(Math.abs(otw.etaTimestamp - (Date.now() + 20 * 60_000))).toBeLessThan(60_000);
    expect(otw.etaTimeStr).toMatch(/\d{1,2}:\d{2}\s?[AP]M/);

    sent.sms = [];
    const automations = await runAutomations();
    const toTeam = sent.sms.filter(s => s.to === TEAM_PHONE).map(s => s.content);
    // Arrived / Start: no "haven't received your check-in", no no-show alert, no ETA call.
    for (const id of [arrived, started]) {
      expect(await steps(id)).toEqual([]);
      expect(automations.etaCallsFor((await fieldJob(id)).id)).toBe(0);
    }
    // On the way: no no-show alert and no ETA call (the team gave its ETA). The existing T-30 rule still texts the team
    // "haven't received your check-in" because only Arrived counts as checked in there (question for the owner).
    expect(await steps(onTheWay)).toEqual(["exception_sms"]);
    expect(automations.etaCallsFor(otw.id)).toBe(0);
    // Control: a team that tapped nothing still gets the reminder, staff the no-show alert, and the ETA call is placed.
    expect(await steps(nothing)).toEqual(["exception_sms", "noshow_alert"]);
    expect(automations.etaCallsFor((await fieldJob(nothing)).id)).toBe(1);
    expect(toTeam.filter(c => c.includes("haven't received your check-in"))).toHaveLength(2);
  });

  it("a Launch27-imported job (not moved to LeadFlow) updates its own Launch27 field job row the same way", async () => {
    const [res] = await db.insert(leadflowJobs).values({ origin: "launch27_import", bookingId: null, launch27BookingId: 5550101, jobDate: today, serviceDateTime: inMinutes(31),
      customerName: "Imported Customer (fictional)", customerPhone: "+13025558123", jobAddress: "1 Imported Way", bookingStatus: "assigned", teamId: 770301, teamName: "Team Alpha (fictional)", jobTotalCents: 12000 });
    const id = Number(res.insertId);
    await db.insert(cleanerJobs).values({ bookingId: 5550101, cleanerProfileId: sent.cleanerId, cleanerName: "Team Alpha (fictional)", jobDate: today, serviceDateTime: inMinutes(31),
      customerName: "Imported Customer (fictional)", bookingStatus: "assigned", completedJobId: 0, photoSubmitted: 0, flagged: 0, trackerToken: "fictional-token-1" } as any);
    await (await teamApp()).progress.markArrived({ portalJobKey: key(id) });
    expect((await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, 5550101)))[0]).toMatchObject({ jobStatus: "in_progress" });
  });

  it("the no-show card disappears when the team goes on the way or arrives, as with the retired status route", async () => {
    const a = await visit({ startsInMinutes: 90 }), b = await visit({ startsInMinutes: 90 });
    await fieldCheck();
    for (const id of [a, b]) await db.insert(opsChatMessages).values({ channel: "command", from: "System", authorName: "System", authorRole: "system", body: "no check-in (fictional)", cleanerJobId: (await fieldJob(id)).id, quickAction: "noshow_alert" } as any);
    const app = await teamApp();
    await app.progress.setEta({ portalJobKey: key(a), minutes: 30 });
    await app.progress.markArrived({ portalJobKey: key(b) });
    for (const id of [a, b]) expect(await db.select().from(opsChatMessages).where(and(eq(opsChatMessages.cleanerJobId, (await fieldJob(id)).id), eq(opsChatMessages.quickAction, "noshow_alert")))).toEqual([]);
  });

  it("customers get one ETA text: the team app's own, never repeated, and no automated ETA text on top", async () => {
    const id = await visit({ startsInMinutes: 60 });
    await fieldCheck();
    const app = await teamApp();
    const customer = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0].customerPhone;
    await app.progress.setEta({ portalJobKey: key(id), minutes: 10 });
    await app.progress.setEta({ portalJobKey: key(id), minutes: 10 });
    // The ETA is now under 10 minutes away: the existing ETA-approaching step must not text the customer again.
    const { sendClientEtaApproachingSms } = await import("./fieldMgmtEngine");
    await sendClientEtaApproachingSms((await fieldJob(id)).id);
    const toCustomer = sent.sms.filter(s => s.to === customer);
    expect(toCustomer).toHaveLength(1);
    expect(toCustomer[0].content).toContain("is on the way and will arrive");
  });

  it("mid-job check-in text: sent once 45–65 minutes after check-in, not moved by Start or the 5-minute list check", async () => {
    const id = await visit({ startsInMinutes: -50 });
    await fieldCheck();
    const app = await teamApp();
    await app.progress.markArrived({ portalJobKey: key(id) });
    const row = await fieldJob(id);
    expect(row.jobStatus).toBe("in_progress");
    // Check-in 50 minutes ago (the database clock only moves forward, so the check-in time is set back for the test).
    const checkedInAt = new Date(Date.now() - 50 * 60_000);
    await db.update(cleanerJobs).set({ updatedAt: checkedInAt }).where(eq(cleanerJobs.id, row.id));
    await app.progress.startJob({ portalJobKey: key(id) });
    await fieldCheck();
    expect(Math.abs(new Date((await fieldJob(id)).updatedAt).getTime() - checkedInAt.getTime())).toBeLessThan(2_000);
    sent.sms = [];
    await runAutomations();
    await runAutomations();
    const nudges = sent.sms.filter(s => s.to === TEAM_PHONE && s.content.startsWith("Quick check — everything going smoothly?"));
    expect(nudges).toHaveLength(1);
    expect(await steps(id)).toEqual(["mid_job_nudge"]);
  });

  it("Complete: the field job is completed, no follow-ups go out, and the visit is on Completed Jobs once (no second review text)", async () => {
    const id = await visit({ startsInMinutes: -60 });
    await fieldCheck();
    const app = await teamApp();
    await app.progress.markArrived({ portalJobKey: key(id) });
    await app.signoff.saveNotHome({ portalJobKey: key(id) });
    sent.sms = [];
    await app.signoff.completeAfterSignoff({ portalJobKey: key(id) });
    await settle();
    const row = await fieldJob(id);
    expect(row).toMatchObject({ jobStatus: "completed", bookingStatus: "completed" });
    expect(row.completedAt).toBeTruthy();
    const customer = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0].customerPhone;
    // The existing review-link text goes out once, as before; nothing else.
    expect(sent.sms.map(s => s.to)).toEqual([customer]);
    expect(sent.sms[0].content).toContain("Please leave a review");
    // Completed Jobs: one row, stored as already sent, so the review batch never picks it.
    const done = await db.select().from(completedJobs).where(eq(completedJobs.jobDate, today));
    expect(done.filter((r: any) => r.phone === customer)).toMatchObject([{ status: "SENT", reviewSkipped: 1, launch27BookingId: null }]);
    // Field list check keeps it completed; automations later in the day send nothing to it (mid-job window included).
    await fieldCheck();
    await db.update(cleanerJobs).set({ updatedAt: new Date(Date.now() - 50 * 60_000) }).where(eq(cleanerJobs.id, row.id));
    sent.sms = [];
    await runAutomations();
    expect(sent.sms).toEqual([]);
    expect(await steps(id)).toEqual([]);
    expect((await fieldJob(id)).jobStatus).toBe("completed");
    // The hourly check finds nothing more to add.
    const { reconcileNativeCompletedJobs } = await import("./nativeCompletedJobsFeed");
    expect((await reconcileNativeCompletedJobs(db)).inserted).toBe(0);
  });

  it("earlier completed appointments missing from Completed Jobs are added once by the hourly check, with nothing sent", async () => {
    const d1 = addDays(today, -3), d2 = addDays(today, -9);
    const a = await visit({ date: d1 }), b = await visit({ date: d2 }), launch27Too = await visit({ date: d2, phone: "+13025559911" }), notDone = await visit({ date: d1 });
    for (const id of [a, b, launch27Too]) await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: id, cleanerProfileId: sent.cleanerId, teamId: 770301, jobStatus: "completed", createdAt: new Date(), updatedAt: new Date() } as any);
    // This customer's visit already came in from Launch27 that day: it stays the only row.
    await db.insert(completedJobs).values({ batchId: 1, phone: "+13025559911", name: "Fictional L27", jobDate: d2, status: "PENDING" } as any);
    const { reconcileNativeCompletedJobs, addNativeCompletedVisits } = await import("./nativeCompletedJobsFeed");
    // The Complete step and the hourly check at the same moment still add each visit once.
    await Promise.all([reconcileNativeCompletedJobs(db), addNativeCompletedVisits(db, d1), addNativeCompletedVisits(db, d2)]);
    const phoneOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0].customerPhone;
    for (const [id, date] of [[a, d1], [b, d2]] as const) {
      expect(await db.select().from(completedJobs).where(and(eq(completedJobs.phone, await phoneOf(id)), eq(completedJobs.jobDate, date)))).toMatchObject([{ status: "SENT", reviewSkipped: 1 }]);
    }
    expect(await db.select().from(completedJobs).where(eq(completedJobs.phone, "+13025559911"))).toHaveLength(1);
    expect(await db.select().from(completedJobs).where(eq(completedJobs.phone, await phoneOf(notDone)))).toEqual([]);
    expect(await reconcileNativeCompletedJobs(db)).toMatchObject({ inserted: 0 });
    expect(sent.sms).toEqual([]);
    expect(sent.network).toEqual([]);
  });

  it("the Schedule Sync Alert is gone, and the field jobs badge shows the 5-minute list check, not the retired Launch27 sync", async () => {
    const cron = readFileSync(new URL("./internalCron.ts", import.meta.url), "utf8");
    expect(cron).not.toContain('title: "⚠️ Schedule Sync Alert"');
    expect(cron).not.toContain('quickAction: "sync_watchdog"');
    // Unrelated jobs and real alerts stay: field-mgmt/ETA watchdog, stale ETA alert, the 5-minute list check.
    for (const kept of ["Field-Mgmt + ETA watchdog", "StaleETA", '"native-field-jobs"', '"native-completed-jobs"']) expect(cron).toContain(kept);
    await db.insert(cronHeartbeats).values([{ jobName: "today-sync-jobs", ranAt: new Date(Date.now() - 86_400_000), resultSummary: "old Launch27 sync", didWork: 0 },
      { jobName: "native-field-jobs", ranAt: new Date(), resultSummary: "dates: today", didWork: 0 }] as any);
    const { fieldMgmtRouter } = await import("./fieldMgmtRouter");
    const last = await fieldMgmtRouter.createCaller(ctx).getLastSync();
    expect(last.summary).toBe("dates: today");
    const page = readFileSync(new URL("../client/src/pages/FieldManagement.tsx", import.meta.url), "utf8");
    expect(page).toContain("Updated {timeLabel}");
    expect(page).not.toContain("Not yet synced today");
  });
});
