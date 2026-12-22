// "Where are the cleaners?" (gap #5, owner-approved 2026-12-05) end to end on a REAL local throwaway TiDB, with a FAKE text
// service and a FAKE time reader (nothing is sent anywhere, no AI is called). Invented data only.
// Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, sql } from "drizzle-orm";
import { cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, csMissions, leadflowJobs } from "../../drizzle/schema";

const sent: Array<{ to: string; content: string; fromNumberId?: string }> = [];
let sendAnswer: () => { success: boolean; messageId?: string; error?: string } = () => ({ success: true, messageId: `MSG-${sent.length}` });
const llmAnswer = { arrivalTime: null as string | null, cleanerStatement: "", unclear: true };
vi.mock("../db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__etaTestDb }));
// (Not built from the real module: loading it here would load modules that hold on to the real sender.)
vi.mock("../openphone", () => ({ sleep: async () => {},
  sendSms: async (input: { to: string; content: string; fromNumberId?: string }) => { sent.push(input); return sendAnswer(); } }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));
vi.mock("../_core/llm", () => ({ invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify(llmAnswer) } }] }) }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
let seq = 0;
const NOW = Date.now();
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const TODAY = easternDate(NOW);
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];

/** One customer with one cleaning today (started 5 minutes ago), a cleaner with a phone, and Instinct's sent reply. */
async function customer(opts: { cleanerPhone?: string | null; startOffsetMin?: number; jobDate?: string; secondCleaning?: boolean } = {}) {
  const n = ++seq, phone = `+1302555${String(3000 + n).padStart(4, "0")}`, msgId = `IN-${NOW}-${n}`;
  const start = new Date(NOW + (opts.startOffsetMin ?? -5) * 60_000).toISOString();
  const [profile] = await db.insert(cleanerProfiles).values({ name: `Ana Example ${n}`, phone: opts.cleanerPhone === undefined ? `+1302555${String(6000 + n).padStart(4, "0")}` : opts.cleanerPhone });
  const profileId = Number(profile.insertId);
  const jobDate = opts.jobDate ?? TODAY;
  const [lf] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 90000 + n, jobDate, serviceDateTime: start,
    customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: "assigned", teamName: `Team Ana ${n}` });
  const [cj] = await db.insert(cleanerJobs).values({ completedJobId: 0, bookingId: 90000 + n, cleanerProfileId: profileId, cleanerName: `Ana Example ${n}`,
    jobDate, serviceDateTime: start, customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: "assigned", teamName: `Team Ana ${n}` });
  if (opts.secondCleaning) await db.insert(cleanerJobs).values({ completedJobId: 0, bookingId: 95000 + n, cleanerProfileId: profileId, cleanerName: `Ana Example ${n}`,
    jobDate, serviceDateTime: new Date(NOW + 4 * 3_600_000).toISOString(), customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: "assigned" });
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES (?, '[]')", [phone]) as any;
  const sessionId = Number(session.insertId);
  const binding = { account: "openphone", sessionId, providerMessageId: msgId, fromPhone: phone, receivingPhoneNumberId: "PN-instinct",
    receivingPhoneNumber: "+13025559999", inboundText: "Where are the cleaners??", createdAt: NOW - 60_000, receivedAt: NOW - 60_000,
    customerName: "Fiona Fictional", historyHash: "a".repeat(64) };
  await pool.query(`INSERT INTO madison_sms_drafts (inboundOpenPhoneId, sessionId, fromPhone, status, capability, resolvedContext, originalMessage,
    generatedDraft, outboundOpenPhoneId, observations, suggestedActions, followUps, createdAt, updatedAt) VALUES (?, ?, ?, 'SENT', 'claude_customer_reply_v1', ?, ?, ?, ?, '[]', '[]', '[]', ?, ?)`,
    [msgId, sessionId, phone, JSON.stringify(binding), binding.inboundText, "So sorry! I'm checking with the team now and will text you as soon as I hear back.",
      `OUT-${n}`, new Date(NOW - 60_000), new Date(NOW - 60_000)]);
  return { phone, sessionId, binding, cleanerJobId: Number(cj.insertId), leadflowJobId: Number(lf.insertId), profileId,
    cleanerPhone: opts.cleanerPhone === undefined ? `+1302555${String(6000 + n).padStart(4, "0")}` : opts.cleanerPhone };
}
const missionFor = async (cleanerJobId: number) => (await db.select().from(csMissions).where(eq(csMissions.jobId, cleanerJobId)))[0];
const tasksFor = async (sessionId: number) => (await rows("SELECT metadata, activeDedupKey FROM ops_chat_messages WHERE sessionId = ? AND quickAction = 'claude_customer_task'", [sessionId]))
  .map(row => ({ key: row.activeDedupKey, task: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).task }));

run("where are the cleaners: real local TiDB, fake texts", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    (globalThis as any).__etaTestDb = db;
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { sent.length = 0; sendAnswer = () => ({ success: true, messageId: `MSG-${sent.length}` }); if (!process.env.ETA_TEST_VERBOSE) vi.spyOn(console, "log").mockImplementation(() => {}); });

  it("today's status is read from the real tables (phone in any format), with the cleaner to ask", async () => {
    const { readTodayArrivalStatus } = await import("./todayArrivalStatus");
    const c = await customer();
    const formatted = `(${c.phone.slice(2, 5)}) ${c.phone.slice(5, 8)}-${c.phone.slice(8)}`;
    const result = await readTodayArrivalStatus(db, formatted, NOW);
    expect(result.arrival).toMatchObject({ askTeam: "allowed", cleanings: [{ status: "no_update", team: expect.stringContaining("Team Ana") }] });
    expect(result.askTarget).toEqual({ cleanerJobId: c.cleanerJobId, cleanerPhone: c.cleanerPhone, cleanerName: expect.stringContaining("Ana Example"), customerName: "Fiona Fictional" });
    // The cleaner app says on the way with a time ahead: an update; nobody is asked.
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: c.leadflowJobId, cleanerProfileId: c.profileId, teamId: 1, jobStatus: "on_the_way",
      etaTimestamp: NOW + 15 * 60_000, etaTimeStr: "soon", createdAt: new Date(NOW), updatedAt: new Date(NOW) });
    const updated = await readTodayArrivalStatus(db, c.phone, NOW);
    expect(updated.arrival).toMatchObject({ askTeam: "not_needed", cleanings: [{ status: "on_the_way", expectedArrivalFrom: "cleaner app" }] });
    expect(updated.askTarget).toBeNull();
  });

  it("Part 2: the existing Get ETA starts once, texts the cleaner with the existing wording, and never asks twice", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const c = await customer();
    const deps = { now: () => NOW, isPaused: async () => false };
    expect(await startInstinctEtaRequest(db, c.binding as any, deps)).toBe("asked");
    expect(sent).toEqual([{ to: c.cleanerPhone, content: "Hi Ana, your customer Fiona Fictional is asking for your ETA. What time do you expect to arrive?" }]);
    const mission = await missionFor(c.cleanerJobId);
    expect(mission).toMatchObject({ agentName: "Instinct", missionType: "GET_ETA", status: "waiting", activeDedupKey: `GET_ETA:job:${c.cleanerJobId}`,
      customerPhone: c.phone, cleanerPhone: c.cleanerPhone, sessionId: c.sessionId });
    expect((mission.stages as any[]).map(s => s.status)).toEqual(["done", "waiting", "pending"]);
  });

  it("asked again: each new customer text texts the team again on the same Get ETA and adds a staff task", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const c = await customer();
    const deps = { now: () => NOW, isPaused: async () => false };
    expect(await startInstinctEtaRequest(db, c.binding as any, deps)).toBe("asked");
    const ask = (suffix: string) => startInstinctEtaRequest(db, { ...c.binding, providerMessageId: `${c.binding.providerMessageId}-${suffix}` } as any, deps);
    expect(await ask("2")).toBe("asked_again");
    expect(await ask("3")).toBe("asked_again");
    const wording = "Hi Ana, your customer Fiona Fictional is asking for your ETA. What time do you expect to arrive?";
    expect(sent).toEqual([1, 2, 3].map(() => ({ to: c.cleanerPhone, content: wording })));
    // Still one request, waiting for the team's answer (so the answer still reaches the customer).
    expect(await rows("SELECT id, status FROM cs_missions WHERE jobId = ?", [c.cleanerJobId])).toEqual([{ id: (await missionFor(c.cleanerJobId)).id, status: "waiting" }]);
    const tasks = await tasksFor(c.sessionId);
    expect(tasks.map(t => [t.task.title, t.task.sourceMessageId])).toEqual([2, 3].map(n => ["Customer is waiting for an ETA", `${c.binding.providerMessageId}-${n}`]));
    expect(tasks[0].task.items[0].title).toMatch(/^The customer asked again for the ETA\. LeadFlow texted Ana Example \d+ again at \d{1,2}:\d{2} [AP]M\.$/);
    // The same customer text handled twice: one task.
    await ask("3");
    expect(await tasksFor(c.sessionId)).toHaveLength(2);
    // Staff handling the customer (AI paused): nothing is sent and no task.
    sent.length = 0;
    expect(await startInstinctEtaRequest(db, { ...c.binding, providerMessageId: `${c.binding.providerMessageId}-4` } as any, { ...deps, isPaused: async () => true })).toBe("paused");
    expect(sent).toEqual([]);
    expect(await tasksFor(c.sessionId)).toHaveLength(2);
  });

  it("asked again: the team's phone changed since the first text → the new phone; the earlier ask was closed → a new Get ETA", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const { completeMission } = await import("../missionEngine");
    const deps = { now: () => NOW, isPaused: async () => false };
    const c = await customer();
    await startInstinctEtaRequest(db, c.binding as any, deps);
    await db.update(cleanerProfiles).set({ phone: "+13025550999" }).where(eq(cleanerProfiles.id, c.profileId));
    sent.length = 0;
    expect(await startInstinctEtaRequest(db, { ...c.binding, providerMessageId: `${c.binding.providerMessageId}-2` } as any, deps)).toBe("asked_again");
    expect(sent.map(m => m.to)).toEqual(["+13025550999"]);
    expect((await missionFor(c.cleanerJobId)).cleanerPhone).toBe("+13025550999");

    const closed = await customer();
    await startInstinctEtaRequest(db, closed.binding as any, deps);
    await completeMission((await missionFor(closed.cleanerJobId)).id);
    sent.length = 0;
    expect(await startInstinctEtaRequest(db, { ...closed.binding, providerMessageId: `${closed.binding.providerMessageId}-2` } as any, deps)).toBe("asked_again");
    expect(sent.map(m => m.to)).toEqual([closed.cleanerPhone]);
    expect((await rows("SELECT status FROM cs_missions WHERE jobId = ? ORDER BY id", [closed.cleanerJobId])).map(r => r.status)).toEqual(["completed", "waiting"]);
    expect((await tasksFor(closed.sessionId)).map(t => t.task.items[0].title)).toEqual([expect.stringMatching(/^The customer asked again for the ETA\. LeadFlow texted/)]);
  });

  it("asked again: the team already answered (card ready for staff) → no second text, task; the text fails → task", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const deps = { now: () => NOW, isPaused: async () => false };
    const answered = await customer();
    await startInstinctEtaRequest(db, answered.binding as any, deps);
    await db.update(csMissions).set({ status: "ready" }).where(eq(csMissions.jobId, answered.cleanerJobId));
    sent.length = 0;
    expect(await startInstinctEtaRequest(db, { ...answered.binding, providerMessageId: `${answered.binding.providerMessageId}-2` } as any, deps)).toBe("asked_again");
    expect(sent).toEqual([]);
    expect((await missionFor(answered.cleanerJobId)).status).toBe("ready");
    expect((await tasksFor(answered.sessionId))[0].task.items[0].title).toContain("already answered; see the Get ETA card");

    const failing = await customer();
    await startInstinctEtaRequest(db, failing.binding as any, deps);
    sendAnswer = () => ({ success: false, error: "carrier rejected" });
    expect(await startInstinctEtaRequest(db, { ...failing.binding, providerMessageId: `${failing.binding.providerMessageId}-2` } as any, deps)).toBe("failed_task");
    expect((await tasksFor(failing.sessionId))[0].task.items[0].title).toContain("The customer asked again for the ETA, but the text to");
  });

  it("Part 2: two asks at the same moment text the cleaner once", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const c = await customer();
    const deps = { now: () => NOW, isPaused: async () => false };
    const outcomes = await Promise.all([startInstinctEtaRequest(db, c.binding as any, deps),
      startInstinctEtaRequest(db, { ...c.binding, providerMessageId: `${c.binding.providerMessageId}-b` } as any, deps)]);
    expect(outcomes.filter(o => o === "asked")).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(await rows("SELECT id FROM cs_missions WHERE jobId = ?", [c.cleanerJobId])).toHaveLength(1);
  });

  it("Part 2: the cleaner text fails, or the team can't be asked → staff task 'Customer is waiting for an ETA' with Instinct's sent reply", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const deps = { now: () => NOW, isPaused: async () => false };
    const failed = await customer();
    sendAnswer = () => ({ success: false, error: "carrier rejected" });
    expect(await startInstinctEtaRequest(db, failed.binding as any, deps)).toBe("failed_task");
    expect((await missionFor(failed.cleanerJobId)).status).toBe("needs_attention");
    const [task] = await tasksFor(failed.sessionId);
    expect(task.task).toMatchObject({ title: "Customer is waiting for an ETA", status: "unclaimed", customerPhone: failed.phone, sourceMessageId: failed.binding.providerMessageId,
      reply: { status: "sent", providerMessageId: expect.stringMatching(/^OUT-/), text: expect.stringContaining("checking with the team") } });
    expect(task.task.items[0].title).toContain("didn't go out");
    sendAnswer = () => ({ success: true, messageId: "x" });
    const two = await customer({ secondCleaning: true });
    expect(await startInstinctEtaRequest(db, two.binding as any, deps)).toBe("task");
    expect(await missionFor(two.cleanerJobId)).toBeUndefined();
    const [twoTask] = await tasksFor(two.sessionId);
    expect(twoTask.task.items[0].title).toContain("not possible");
    expect(await startInstinctEtaRequest(db, two.binding as any, deps)).toBe("task");
    expect(await tasksFor(two.sessionId)).toHaveLength(1); // once per customer text
    const paused = await customer();
    expect(await startInstinctEtaRequest(db, paused.binding as any, { ...deps, isPaused: async () => true })).toBe("paused");
    expect(await missionFor(paused.cleanerJobId)).toBeUndefined();
  });

  it("Maya's ask without being told to text the customer (owner, 2026-12-19): the cleaner is texted; their answer goes on the card for staff, the customer is not texted", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const { getEtaHandler } = await import("../missions/getEta");
    const c = await customer();
    expect(await startInstinctEtaRequest(db, c.binding as any, { now: () => NOW, isPaused: async () => false, agentName: "Maya" })).toBe("asked");
    expect(sent).toEqual([{ to: c.cleanerPhone, content: "Hi Ana, your customer Fiona Fictional is asking for your ETA. What time do you expect to arrive?" }]);
    const mission = await missionFor(c.cleanerJobId);
    expect(mission).toMatchObject({ agentName: "Maya", status: "waiting" });
    sent.length = 0;
    await getEtaHandler.handleInboundMessage!("in 20 minutes", c.cleanerPhone!, mission as any);
    const [after] = await db.select().from(csMissions).where(eq(csMissions.id, mission.id));
    expect(after.status).toBe("ready");
    expect(sent).toEqual([]);
  });

  async function asked(opts: Parameters<typeof customer>[0] = {}) {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const c = await customer(opts);
    expect(await startInstinctEtaRequest(db, c.binding as any, { now: () => NOW, isPaused: async () => false })).toBe("asked");
    sent.length = 0;
    return { ...c, mission: await missionFor(c.cleanerJobId) };
  }

  it("Part 3: the cleaner answers 'in 20 minutes' → ETA saved, Madison's ETA text to the customer (with a message ID), mission completed", async () => {
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    const c = await asked();
    expect(await relayCleanerEtaAnswer("Running a bit late, there in 20 minutes", c.mission, { now: () => NOW, isPaused: async () => false })).toBe("relayed");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: c.phone, fromNumberId: "PN-instinct" });
    expect(sent[0].content).toMatch(/^Hi Fiona! Your cleaning team is running a little behind and now expects to arrive around \d{1,2}:\d{2} [AP]M\. Thank you for your patience — we'll keep you updated\.$/);
    const [job] = await db.select().from(cleanerJobs).where(eq(cleanerJobs.id, c.cleanerJobId));
    expect(job).toMatchObject({ etaSource: "cleaner_sms", etaConfidence: 85 });
    expect(job.etaTimestamp).toBeGreaterThan(NOW + 19 * 60_000);
    const [log] = await rows("SELECT step, success, openPhoneMessageId, smsSent FROM field_mgmt_log WHERE cleanerJobId = ?", [c.cleanerJobId]);
    expect(log).toMatchObject({ step: `eta_sms_mission_${c.mission.id}`, openPhoneMessageId: "MSG-1", smsSent: sent[0].content });
    const mission = await missionFor(c.cleanerJobId);
    expect(mission.status).toBe("completed");
    expect((mission.stages as any[]).map(s => s.status)).toEqual(["done", "done", "done"]);
    expect((mission.stages as any[])[2].suggestedReply).toBe(sent[0].content);
    expect(await tasksFor(c.sessionId)).toEqual([]);
    // A second text from the cleaner: not relayed again.
    expect(await relayCleanerEtaAnswer("20 min", { ...c.mission }, { now: () => NOW, isPaused: async () => false })).toBe("not_waiting");
    expect(sent).toHaveLength(1);
  });

  it("Part 3: an on-time clock answer uses the same reader as the ETA call and the fixed 'Maids in Black' wording", async () => {
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    const c = await asked({ startOffsetMin: 30 });
    const start = new Date(NOW + 30 * 60_000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true });
    Object.assign(llmAnswer, { arrivalTime: start, cleanerStatement: `we'll be there at ${start}`, unclear: false });
    expect(await relayCleanerEtaAnswer(`we'll be there at ${start}`, c.mission, { now: () => NOW, isPaused: async () => false })).toBe("relayed");
    expect(sent[0].content).toBe(`Hi Fiona! Your Maids in Black team is on schedule and expects to arrive around ${start}. We'll keep you updated. 🚗`);
  });

  it("Part 3: two quick answers from the cleaner send one customer text", async () => {
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    const c = await asked();
    const outcomes = await Promise.all([relayCleanerEtaAnswer("in 15 min", c.mission, { now: () => NOW, isPaused: async () => false }),
      relayCleanerEtaAnswer("15 minutes", c.mission, { now: () => NOW, isPaused: async () => false })]);
    expect(outcomes.sort()).toEqual(["not_waiting", "relayed"]);
    expect(sent).toHaveLength(1);
  });

  it("Part 3: an unclear answer → no customer text; the Get ETA card is ready for staff with the existing suggested reply, plus a task", async () => {
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    const c = await asked();
    Object.assign(llmAnswer, { arrivalTime: null, cleanerStatement: "ok", unclear: true });
    expect(await relayCleanerEtaAnswer("ok let me check", c.mission, { now: () => NOW, isPaused: async () => false })).toBe("staff");
    expect(sent).toEqual([]);
    const mission = await missionFor(c.cleanerJobId);
    expect(mission.status).toBe("ready");
    expect((mission.stages as any[])[2]).toMatchObject({ status: "ready",
      suggestedReply: "Hi Fiona Fictional! 👋 Your cleaning team expects to arrive around ok let me check 🕣. Thanks so much for your patience, they're going to leave your home sparkling! ✨🧼" });
    const [task] = await tasksFor(c.sessionId);
    expect(task).toMatchObject({ key: `cs-eta-wait:v1:${c.mission.id}`, task: { title: "Customer is waiting for an ETA" } });
    expect(task.task.items[0].title).toContain("wasn't a clear arrival time");
  });

  it("Part 3: the customer text fails → ETA saved, card ready with Madison's text for staff, task; staff can still send it", async () => {
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    const c = await asked();
    sendAnswer = () => ({ success: false, error: "carrier down" });
    expect(await relayCleanerEtaAnswer("30 min", c.mission, { now: () => NOW, isPaused: async () => false })).toBe("staff");
    const mission = await missionFor(c.cleanerJobId);
    expect(mission.status).toBe("ready");
    expect((mission.stages as any[])[2].suggestedReply).toBe(sent[0].content);
    const [task] = await tasksFor(c.sessionId);
    expect(task.task.items[0].title).toContain("the text to the customer failed");
    // Accepted without a message ID: flagged, never offered for a second send.
    sendAnswer = () => ({ success: true, messageId: "ok" });
    const d = await asked();
    sendAnswer = () => ({ success: true });
    expect(await relayCleanerEtaAnswer("30 min", d.mission, { now: () => NOW, isPaused: async () => false })).toBe("staff");
    expect((await missionFor(d.cleanerJobId))).toMatchObject({ status: "needs_attention", failureReason: "customer_text_unconfirmed" });
    expect((await tasksFor(d.sessionId))[0].task.items[0].title).toContain("may not have gone out");
  });

  it("Part 3: staff handling the customer, an opt-out, a cleaning no longer today, or an ETA text that just went out → no automatic text", async () => {
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    const paused = await asked();
    expect(await relayCleanerEtaAnswer("20 min", paused.mission, { now: () => NOW, isPaused: async () => true })).toBe("staff");
    expect((await missionFor(paused.cleanerJobId)).status).toBe("ready");
    expect((await tasksFor(paused.sessionId))[0].task.items[0].title).toContain("Staff are handling this customer");
    const optedOut = await asked();
    await pool.query("INSERT INTO sms_opt_outs (phone) VALUES (?)", [optedOut.phone]);
    expect(await relayCleanerEtaAnswer("20 min", optedOut.mission, { now: () => NOW, isPaused: async () => false })).toBe("staff");
    const moved = await asked();
    await pool.query("UPDATE cleaner_jobs SET jobDate = '2000-01-01' WHERE id = ?", [moved.cleanerJobId]);
    expect(await relayCleanerEtaAnswer("20 min", moved.mission, { now: () => NOW, isPaused: async () => false })).toBe("cancelled");
    expect((await missionFor(moved.cleanerJobId)).status).toBe("cancelled");
    const texted = await asked();
    await pool.query("INSERT INTO field_mgmt_log (cleanerJobId, step, success, smsSent, firedAt) VALUES (?, 'client_on_the_way', 1, 'on the way', ?)", [texted.cleanerJobId, new Date(NOW - 60_000)]);
    expect(await relayCleanerEtaAnswer("20 min", texted.mission, { now: () => NOW, isPaused: async () => false })).toBe("already_updated");
    expect((await missionFor(texted.cleanerJobId)).status).toBe("completed");
    expect(sent).toEqual([]);
  });

  it("staff missions are unchanged: the cleaner's answer only fills the card's suggested reply; nothing is sent", async () => {
    const { getEtaHandler } = await import("../missions/getEta");
    const c = await customer();
    const [inserted] = await db.insert(csMissions).values({ sessionId: c.sessionId, agentId: 3, agentName: "Maria", title: "Get ETA", status: "waiting",
      stages: [{ id: "1", label: "Text Ana for ETA", status: "done" }, { id: "2", label: "Waiting", status: "waiting" }, { id: "3", label: "Reply", status: "pending", suggestedReply: "" }],
      missionType: "GET_ETA", jobId: c.cleanerJobId, cleanerPhone: c.cleanerPhone, customerPhone: c.phone, customerName: "Fiona", createdAt: new Date(), updatedAt: new Date() });
    const [mission] = await db.select().from(csMissions).where(eq(csMissions.id, Number(inserted.insertId)));
    await getEtaHandler.handleInboundMessage!("10:30", c.cleanerPhone!, mission);
    const [after] = await db.select().from(csMissions).where(eq(csMissions.id, mission.id));
    expect(after.status).toBe("ready");
    expect((after.stages as any[])[2].suggestedReply).toBe("Hi Fiona! 👋 Your cleaning team expects to arrive around 10:30 🕣. Thanks so much for your patience, they're going to leave your home sparkling! ✨🧼");
    expect(sent).toEqual([]);
  });

  it("Part 4: no cleaner answer after 15 minutes → one staff task; not before; the team updating another way closes the ask instead", async () => {
    const { runInstinctEtaFollowUps } = await import("./etaRequest");
    const waiting = await asked();
    const later = Date.now() + 16 * 60_000;
    await pool.query("UPDATE cs_missions SET status = 'cancelled' WHERE agentName = 'Instinct' AND id <> ? AND status IN ('active','waiting','needs_attention')", [waiting.mission.id]);
    expect((await runInstinctEtaFollowUps(db, Date.now())).tasks).toBe(0); // under 15 minutes
    expect((await runInstinctEtaFollowUps(db, later)).tasks).toBe(1);
    expect((await runInstinctEtaFollowUps(db, later + 120_000)).tasks).toBe(0); // once
    const [task] = await tasksFor(waiting.sessionId);
    expect(task).toMatchObject({ key: `cs-eta-wait:v1:${waiting.mission.id}`, task: { title: "Customer is waiting for an ETA", status: "unclaimed" } });
    expect(task.task.items[0].title).toMatch(/hasn't answered the ETA text after 1[6-7] minutes/);
    const arrived = await asked();
    await pool.query("UPDATE cleaner_jobs SET jobStatus = 'arrived' WHERE id = ?", [arrived.cleanerJobId]);
    await runInstinctEtaFollowUps(db, later);
    expect((await missionFor(arrived.cleanerJobId)).status).toBe("completed");
    expect(await tasksFor(arrived.sessionId)).toEqual([]);
  });

  it("the ETA call (shared steps) still saves, texts once per call and posts its card — now saying 'Maids in Black'", async () => {
    const { handleEtaCallEnd } = await import("../fieldMgmtEngine");
    const c = await customer({ startOffsetMin: 30 });
    const start = new Date(NOW + 30 * 60_000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true });
    Object.assign(llmAnswer, { arrivalTime: start, cleanerStatement: `right on time, ${start}`, unclear: false });
    const call = { vapiCallId: `call-${NOW}`, transcript: `AI: What time will you arrive? Cleaner: right on time, ${start}`, recordingUrl: null, outcome: "answered", step: "eta_call_1" as const, cleanerJobId: c.cleanerJobId };
    await handleEtaCallEnd(call);
    await handleEtaCallEnd(call); // a duplicate webhook for the same call
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toBe(`Hi Fiona! Your Maids in Black team is on schedule and expects to arrive around ${start}. We'll keep you updated. 🚗`);
    const [job] = await db.select().from(cleanerJobs).where(eq(cleanerJobs.id, c.cleanerJobId));
    expect(job).toMatchObject({ etaSource: "eta_call", etaTimeStr: start });
    const cards = await rows("SELECT metadata FROM ops_chat_messages WHERE cleanerJobId = ? AND quickAction = 'eta_call_result' ORDER BY id", [c.cleanerJobId]);
    expect(cards.map(card => { const m = typeof card.metadata === "string" ? JSON.parse(card.metadata) : card.metadata; return [m.resultType, m.clientNotified, m.clientSmsBody, m.etaStatus]; }))
      .toEqual([["success", true, sent[0].content, "on_time"], ["success", true, sent[0].content, "on_time"]]);
    // A time that isn't on the job's date: the existing "unclear" card, nothing sent.
    const d = await customer({ startOffsetMin: 30 });
    Object.assign(llmAnswer, { arrivalTime: "garbled", cleanerStatement: "uh", unclear: false });
    await handleEtaCallEnd({ ...call, vapiCallId: `call-${NOW}-x`, cleanerJobId: d.cleanerJobId });
    const [card] = await rows("SELECT metadata FROM ops_chat_messages WHERE cleanerJobId = ? AND quickAction = 'eta_call_result'", [d.cleanerJobId]);
    expect(JSON.parse(card.metadata)).toMatchObject({ resultType: "unclear", clientNotified: false, cleanerStatement: "uh (could not parse time: garbled)" });
    expect(sent).toHaveLength(1);
  });
  it("Rohan's case: a booked-again LeadFlow booking, a team with no Launch27 link, a cancelled Launch27 booking the same day → the team is texted", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const { syncNativeVisitsIntoCleanerJobs } = await import("../qualityRouter");
    const { saveTeamPhone, listTeamPhones } = await import("../teamPhones");
    const { schedulingTeams } = await import("../../drizzle/schema");
    const c = await customer();
    const teamName = `Fake Rohan Team ${seq}`;
    const teamId = Number((await db.insert(schedulingTeams).values({ name: teamName }))[0].insertId);   // no Launch27 link
    // Settings → Team phones takes a phone for it.
    const teamPhone = `+1302555${String(8000 + seq).padStart(4, "0")}`;
    expect(await saveTeamPhone(db, teamId, teamPhone)).toEqual({ phone: teamPhone });
    expect((await listTeamPhones(db)).find(row => row.teamId === teamId)?.phone).toBe(teamPhone);
    // The booking in the Booking CRM: a LeadFlow booking's visit today with that team. The customer's old Launch27 row that day is cancelled.
    await db.update(leadflowJobs).set({ bookingId: 700000 + seq, launch27BookingId: null, teamId, teamName }).where(eq(leadflowJobs.id, c.leadflowJobId));
    await db.update(cleanerJobs).set({ bookingStatus: "cancelled" }).where(eq(cleanerJobs.id, c.cleanerJobId));
    await syncNativeVisitsIntoCleanerJobs(db, TODAY, { runId: "test", implementation: "test", requestRouteOrRuntimeCaller: "test", authenticatedActorId: "1", targetDate: TODAY } as any);
    const [row] = await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -c.leadflowJobId));
    expect(row).toMatchObject({ teamName, teamId: null, bookingStatus: "assigned", customerPhone: c.phone });
    await new Promise(resolve => setTimeout(resolve, 500)); // the feed's usual new-assignment check runs in the background
    sent.length = 0;
    expect(await startInstinctEtaRequest(db, c.binding as any, { now: () => NOW, isPaused: async () => false })).toBe("asked");
    expect(sent).toEqual([{ to: teamPhone, content: `Hi Fake, your customer Fiona Fictional is asking for your ETA. What time do you expect to arrive?` }]);
    expect(await missionFor(row.id)).toMatchObject({ status: "waiting", cleanerPhone: teamPhone });
  });

  it("an existing assigned booking with NO field job, never touched by anyone: the customer asks → the team is texted (and nothing else is sent)", async () => {
    const { startInstinctEtaRequest } = await import("./etaRequest");
    const { schedulingTeams } = await import("../../drizzle/schema");
    await new Promise(resolve => setTimeout(resolve, 500)); // let the previous test's background check finish
    const c = await customer();
    const teamName = `Untouched Team ${seq}`;
    const teamId = Number((await db.insert(schedulingTeams).values({ name: teamName }))[0].insertId);   // no Launch27 link
    const teamPhone = `+1302555${String(8500 + seq).padStart(4, "0")}`;
    await db.insert(cleanerProfiles).values({ name: teamName, phone: teamPhone, isActive: 1 });
    // The Booking CRM's appointment today with that team, and no field job at all (as for Rohan's booking).
    await db.update(leadflowJobs).set({ origin: "native", bookingId: 750000 + seq, launch27BookingId: null, teamId, teamName }).where(eq(leadflowJobs.id, c.leadflowJobId));
    await db.delete(cleanerJobs).where(eq(cleanerJobs.id, c.cleanerJobId));
    expect(await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -c.leadflowJobId))).toEqual([]);
    sent.length = 0;
    expect(await startInstinctEtaRequest(db, c.binding as any, { now: () => NOW, isPaused: async () => false })).toBe("asked");
    const [row] = await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -c.leadflowJobId));
    expect(row).toMatchObject({ jobDate: TODAY, teamName, bookingStatus: "assigned", customerPhone: c.phone });
    expect(await missionFor(row.id)).toMatchObject({ status: "waiting", cleanerPhone: teamPhone });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(sent).toEqual([{ to: teamPhone, content: `Hi Untouched, your customer Fiona Fictional is asking for your ETA. What time do you expect to arrive?` }]);
  });
});
