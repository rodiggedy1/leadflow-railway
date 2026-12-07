// AI phone calls get what texts already have (owner, 2026-12-06), end to end through Madison's REAL webhook route on a REAL
// local throwaway TiDB, with a FAKE text service and FAKE time reader (nothing is sent anywhere, no call is placed, no AI is
// called). Invented data only. Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, confirmationCalls, csMissions, leadflowJobs } from "../../drizzle/schema";

vi.hoisted(() => { process.env.OPENPHONE_CS_PHONE_NUMBER_ID = "PN-cs-line"; });
const sent: Array<{ to: string; content: string; fromNumberId?: string }> = [];
let sendAnswer: () => { success: boolean; messageId?: string; error?: string } = () => ({ success: true, messageId: `MSG-${sent.length}` });
const llmAnswer = { arrivalTime: null as string | null, cleanerStatement: "", unclear: true };
vi.mock("../db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__callParityDb }));
vi.mock("../openphone", () => ({ sleep: async () => {},
  sendSms: async (input: { to: string; content: string; fromNumberId?: string }) => { sent.push(input); return sendAnswer(); } }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));
vi.mock("../_core/llm", () => ({ invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify(llmAnswer) } }] }) }));
vi.mock("../customerPortalService", () => ({ getOrCreateCustomerPortalMagicLink: async () => "https://example.test/home" }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
let seq = 0;
const NOW = Date.now();
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const TODAY = easternDate(NOW), TOMORROW = easternDate(NOW + 86_400_000);
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];
const ETA_TEXT = (n: string) => `Hi Ana, your customer Fiona Fictional is asking for your ETA. What time do you expect to arrive?`.replace("Ana", n);

/** A customer with one cleaning today (started 5 minutes ago or as given), a cleaner with a phone, and (optionally) a conversation. */
async function customer(opts: { startOffsetMin?: number; session?: boolean } = {}) {
  const n = ++seq, phone = `+1302556${String(3000 + n).padStart(4, "0")}`, cleanerPhone = `+1302556${String(6000 + n).padStart(4, "0")}`;
  const start = new Date(NOW + (opts.startOffsetMin ?? -5) * 60_000).toISOString();
  const [profile] = await db.insert(cleanerProfiles).values({ name: `Ana Example ${n}`, phone: cleanerPhone });
  const profileId = Number(profile.insertId);
  const [lf] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 60000 + n, jobDate: TODAY, serviceDateTime: start,
    customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: "assigned", teamName: `Team Ana ${n}` });
  const [cj] = await db.insert(cleanerJobs).values({ completedJobId: 0, bookingId: 60000 + n, cleanerProfileId: profileId, cleanerName: `Ana Example ${n}`,
    jobDate: TODAY, serviceDateTime: start, customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: "assigned", teamName: `Team Ana ${n}` });
  let sessionId: number | null = null;
  if (opts.session !== false) {
    const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory, createdAt) VALUES (?, 'Fiona Fictional', '[]', NOW())", [phone]) as any;
    sessionId = Number(session.insertId);
  }
  return { phone, sessionId, cleanerPhone, cleanerName: `Ana Example ${n}`, cleanerJobId: Number(cj.insertId), leadflowJobId: Number(lf.insertId), profileId };
}
/** A cleaner (team linked like the cleaner app) with one cleaning today whose instructions hold the gate code. */
async function cleaner() {
  const n = ++seq, team = 7500 + n;
  const phone = `+1302556${String(4000 + n).padStart(4, "0")}`;
  const [profile] = await db.insert(cleanerProfiles).values({ name: `Ana Example ${n}`, phone, launch27TeamId: team });
  const customerPhone = `+1302556${String(5000 + n).padStart(4, "0")}`;
  const [job] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 65000 + n, jobDate: TODAY, teamId: team,
    serviceDateTime: new Date(NOW + 30 * 60_000).toISOString(), customerName: "Fiona Fictional", customerPhone, jobAddress: "12 Example Lane",
    bookingStatus: "assigned", customerNotes: "Gate code 4321. Key under the mat." });
  return { phone, profileId: Number(profile.insertId), jobId: Number(job.insertId), jobKey: `leadflow:${Number(job.insertId)}`, customerPhone };
}
/** A cleaning tomorrow and our "Reply YES to confirm" text sent an hour ago. */
async function confirmationAsked() {
  const n = ++seq, phone = `+1302556${String(7000 + n).padStart(4, "0")}`;
  const [job] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 68000 + n, jobDate: TOMORROW,
    serviceDateTime: new Date(`${TOMORROW}T15:00:00Z`).toISOString(), customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: "assigned" });
  const [call] = await db.insert(confirmationCalls).values({ leadflowJobId: Number(job.insertId), jobDate: TOMORROW, clientName: "Fiona Fictional", calledPhone: phone,
    status: "completed", smsFollowupSent: 1, smsFollowupAt: NOW - 3_600_000, smsFollowupBody: "Reply YES to confirm" });
  return { phone, callId: Number(call.insertId) };
}
const missionFor = async (cleanerJobId: number) => (await db.select().from(csMissions).where(eq(csMissions.jobId, cleanerJobId)))[0];
const tasksFor = async (sessionId: number) => (await rows("SELECT metadata, activeDedupKey FROM ops_chat_messages WHERE sessionId = ? AND quickAction = 'claude_customer_task'", [sessionId]))
  .map(row => ({ key: row.activeDedupKey, task: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).task }));
const sessionOf = async (phone: string) => (await rows("SELECT id, leadSource, csQueue, stage, lastInboundPhoneNumberId FROM conversation_sessions WHERE leadPhone = ? ORDER BY id DESC", [phone]));

/** One Madison tool call through the real webhook route, from this caller on this call. */
async function madison(callerPhone: string, name: string, args: Record<string, unknown> = {}, callId = `call-${++seq}`) {
  const { registerVapiWebhookRoute } = await import("../vapiWebhook");
  let handler: any;
  registerVapiWebhookRoute({ post: (_path: string, fn: any) => { handler = fn; } } as any);
  let response: any;
  const res: any = { status: () => res, json: (value: any) => { response = value; return value; } };
  await handler({ headers: {}, body: { message: { type: "tool-calls", call: { id: callId, customer: { number: callerPhone } },
    toolCallList: [{ id: "tool-1", function: { name, arguments: JSON.stringify(args) } }] } } }, res);
  return JSON.parse(response.results[0].result);
}

run("AI phone calls: the same Get ETA, live status, confirmations and cleaner arrivals as texts (real local TiDB, fake texts)", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    (globalThis as any).__callParityDb = db;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    // The pause table comes from a versioned migration (not the exported schema): created here from that migration.
    const { readFileSync } = await import("node:fs");
    await pool.query(readFileSync(new URL("../versioned-migrations/0085_create_instinct_conversation_pauses.sql", import.meta.url), "utf8"));
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => {
    sent.length = 0; sendAnswer = () => ({ success: true, messageId: `MSG-${sent.length}` });
    if (!process.env.ETA_TEST_VERBOSE) { vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); }
  });

  it("lookupCustomer: the caller's live arrival status today, as a text gets it; never for a number the caller didn't call from", async () => {
    const c = await customer();
    const looked = await madison(c.phone, "lookupCustomer", { phone: c.phone });
    expect(looked.todayArrival).toMatchObject({ askTeam: "allowed", cleanings: [{ status: "no_update", team: expect.stringContaining("Team Ana") }] });
    const { readTodayArrivalForInstinct } = await import("./smsCustomerRecords");
    expect(looked.todayArrival).toEqual(JSON.parse(JSON.stringify(await readTodayArrivalForInstinct(db, c.phone))));
    // Another number than the caller's: nothing added.
    const other = await customer();
    expect((await madison(other.phone, "lookupCustomer", { phone: c.phone })).todayArrival).toBeUndefined();
    // No cleaning today: nothing added.
    expect((await madison("+13025560000", "lookupCustomer", {})).todayArrival).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("requestEtaCall: the same Get ETA text to the team (no robocall), on the caller's conversation; the answer is texted to the caller", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const c = await customer();
    const answer = await madison(c.phone, "requestEtaCall", { phone: "+19999999999" });
    expect(answer).toMatchObject({ success: true, outcome: "asking", message: expect.stringContaining("checking with the team") });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: c.cleanerPhone, content: ETA_TEXT(c.cleanerName.split(" ")[0]) });
    expect(fetchSpy).not.toHaveBeenCalled(); // no call placed to the cleaner
    await vi.waitFor(async () => expect((await missionFor(c.cleanerJobId))?.status).toBe("waiting"));
    const mission = await missionFor(c.cleanerJobId);
    expect(mission).toMatchObject({ title: "Get ETA (phone call)", agentName: "Instinct", missionType: "GET_ETA", customerPhone: c.phone,
      cleanerPhone: c.cleanerPhone, sessionId: c.sessionId, activeDedupKey: `GET_ETA:job:${c.cleanerJobId}` });
    // The team answers by text → the caller gets Madison's ETA text (from the customer service line), mission done.
    const { relayCleanerEtaAnswer } = await import("./etaRelay");
    expect(await relayCleanerEtaAnswer("there in 20 minutes", mission, { now: () => NOW, isPaused: async () => false })).toBe("relayed");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ to: c.phone, fromNumberId: "PN-cs-line" });
    expect(sent[1].content).toMatch(/^Hi Fiona! .*\d{1,2}:\d{2} [AP]M/);
    expect((await missionFor(c.cleanerJobId)).status).toBe("completed");
    expect(await tasksFor(c.sessionId!)).toEqual([]);
    fetchSpy.mockRestore();
  });

  it("asked again on a call → the team is texted again on the same Get ETA, with a staff task; no answer after 15 minutes → one staff task on the call", async () => {
    const c = await customer();
    await madison(c.phone, "requestEtaCall", {}, "call-first");
    await vi.waitFor(async () => expect((await missionFor(c.cleanerJobId))?.status).toBe("waiting"));
    const again = await madison(c.phone, "requestEtaCall", {}, "call-second");
    expect(again).toMatchObject({ success: true, outcome: "asking_again" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(s => s.to)).toEqual([c.cleanerPhone, c.cleanerPhone]);
    await vi.waitFor(async () => expect(await tasksFor(c.sessionId!)).toHaveLength(1));
    const [askedAgain] = await tasksFor(c.sessionId!);
    expect(askedAgain.task).toMatchObject({ title: "Customer is waiting for an ETA", status: "unclaimed", customerPhone: c.phone, sourceMessageId: "vapi-call:call-second:eta",
      sourceText: "Phone call with Madison: the customer asked when the team will arrive.", receivingPhoneNumberId: "PN-cs-line", receivingPhoneNumber: "+12028885362",
      reply: { status: "suppressed", text: "No text was sent: Madison answered the customer on the phone call." } });
    expect(askedAgain.task.items[0].title).toMatch(/^The customer asked again for the ETA\. LeadFlow texted Ana Example \d+ again/);
    expect(await rows("SELECT COUNT(*) AS n FROM cs_missions WHERE jobId = ?", [c.cleanerJobId])).toEqual([{ n: 1 }]);
    // 15 minutes, no answer: the existing follow-up adds one task for the call (it used to find no customer text and skip).
    const { runInstinctEtaFollowUps } = await import("./etaRequest");
    const mission = await missionFor(c.cleanerJobId);
    await pool.query("UPDATE cs_missions SET status = 'cancelled' WHERE agentName = 'Instinct' AND id <> ? AND status IN ('active','waiting','needs_attention')", [mission.id]);
    const later = Date.now() + 16 * 60_000;
    expect((await runInstinctEtaFollowUps(db, later)).tasks).toBe(1);
    expect((await runInstinctEtaFollowUps(db, later + 120_000)).tasks).toBe(0);
    const followUp = (await tasksFor(c.sessionId!)).find(t => t.key === `cs-eta-wait:v1:${mission.id}`)!;
    expect(followUp.task).toMatchObject({ title: "Customer is waiting for an ETA", sourceMessageId: `vapi-call:eta-mission:${mission.id}`, receivingPhoneNumberId: "PN-cs-line" });
    expect(followUp.task.items[0].title).toMatch(/hasn't answered the ETA text after 1[6-7] minutes/);
  });

  it("nothing to ask: an update is already there, or it's more than an hour before the start → Madison answers from the status, nobody is texted", async () => {
    const early = await customer({ startOffsetMin: 180 });
    expect(await madison(early.phone, "requestEtaCall")).toMatchObject({ success: true, outcome: "too_early", todayArrival: { askTeam: "too_early" } });
    const updated = await customer();
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: updated.leadflowJobId, cleanerProfileId: updated.profileId, teamId: 1, jobStatus: "on_the_way",
      etaTimestamp: NOW + 15 * 60_000, etaTimeStr: "soon", createdAt: new Date(NOW), updatedAt: new Date(NOW) });
    expect(await madison(updated.phone, "requestEtaCall")).toMatchObject({ success: true, outcome: "not_needed", todayArrival: { askTeam: "not_needed", cleanings: [{ status: "on_the_way" }] } });
    expect(await madison("+13025560001", "requestEtaCall")).toMatchObject({ success: false, outcome: "no_cleaning_today" });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(sent).toEqual([]);
    expect(await missionFor(early.cleanerJobId)).toBeUndefined();
    expect(await missionFor(updated.cleanerJobId)).toBeUndefined();
  });

  it("a caller with no conversation yet gets one (customer service, like a first text); staff handling the customer → no text, a staff task", async () => {
    const c = await customer({ session: false });
    expect(await sessionOf(c.phone)).toEqual([]);
    await madison(c.phone, "requestEtaCall");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const [created] = await sessionOf(c.phone);
    expect(created).toMatchObject({ leadSource: "cs-inbound", stage: "OPEN", lastInboundPhoneNumberId: "PN-cs-line" });
    expect((await missionFor(c.cleanerJobId)).sessionId).toBe(Number(created.id));
    // Paused (staff handling this customer): the team isn't texted; staff get a task.
    const paused = await customer();
    const { pauseInstinct, isInstinctPausedSafely } = await import("./conversationPause");
    expect(await pauseInstinct(db, { phone: paused.phone, source: "button", byName: "Staff Example" })).toBe(true);
    expect(await isInstinctPausedSafely(db, paused.phone)).toBe(true);
    sent.length = 0;
    await madison(paused.phone, "requestEtaCall");
    await vi.waitFor(async () => expect(await tasksFor(paused.sessionId!)).toHaveLength(1));
    expect(sent).toEqual([]);
    expect(await missionFor(paused.cleanerJobId)).toBeUndefined();
    expect((await tasksFor(paused.sessionId!))[0].task.items[0].title).toContain("Staff are handling this customer, so LeadFlow didn't text the team");
  });

  it("recordCallConfirmation: the caller's YES on the phone is recorded like a YES text (labelled by phone), with the Handled by Instinct card", async () => {
    const asked = await confirmationAsked();
    const looked = await madison(asked.phone, "lookupCustomer", {});
    expect(looked.appointmentConfirmation).toEqual({ date: TOMORROW, day: "tomorrow", time: "10:00 AM", alreadyConfirmed: false });
    const answer = await madison(asked.phone, "recordCallConfirmation");
    expect(answer).toMatchObject({ success: true, outcome: "recorded", message: 'Recorded. Tell the caller "Thanks, you\'re confirmed for tomorrow at 10:00 AM!"' });
    const [call] = await rows("SELECT smsConfirmedAt, aiOutcome, aiOutcomeLabel, manualOutcome FROM confirmation_calls WHERE id = ?", [asked.callId]);
    expect(call).toMatchObject({ aiOutcome: "confirmed", aiOutcomeLabel: "Confirmed by phone ✓", manualOutcome: null });
    expect(call.smsConfirmedAt).toBeGreaterThan(0);
    const [session] = await sessionOf(asked.phone);
    const [card] = await tasksFor(Number(session.id));
    expect(card.task).toMatchObject({ title: "Appointment confirmed by phone", status: "unclaimed", reply: { status: "suppressed", text: "No text was sent: Madison answered the customer on the phone call." } });
    expect(card.task.items[0]).toMatchObject({ completedBy: { id: "leadflow-ai" }, title: expect.stringMatching(/^Recorded as confirmed on the Confirmation Calls page/) });
    // Nothing pending for this caller: nothing recorded, nothing created.
    expect(await madison("+13025560002", "recordCallConfirmation")).toMatchObject({ success: false, outcome: "nothing_pending" });
    expect(await sessionOf("+13025560002")).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("a cleaner calling: Madison sees their jobs today (gate code included); \"I'm here\" runs the Arrived step → the customer's 'team has arrived' text, once", async () => {
    const c = await cleaner();
    const looked = await madison(c.phone, "lookupCustomer", {});
    expect(looked.cleanerToday).toMatchObject({ cleanerName: expect.stringContaining("Ana Example"), jobs: [expect.objectContaining({ jobKey: c.jobKey,
      address: "12 Example Lane", instructions: "Gate code 4321. Key under the mat." })] });
    expect(JSON.stringify(looked.cleanerToday)).not.toMatch(/basePay|jobTotal/);
    const answer = await madison(c.phone, "markCleanerArrivedFromCall", { jobKey: c.jobKey });
    expect(answer).toMatchObject({ success: true, outcome: "marking_arrived" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ to: c.customerPhone, content: "Hi Fiona! Your Maids in Black team has arrived for your cleaning at 12 Example Lane.\n\nOpen My Home: https://example.test/home" });
    const [session] = await sessionOf(c.phone);
    expect(session).toMatchObject({ leadSource: "cs-inbound-cleaner", csQueue: "Teams" });
    await vi.waitFor(async () => expect(await tasksFor(Number(session.id))).toHaveLength(1));
    const [card] = await tasksFor(Number(session.id));
    expect(card.task.title).toBe("Cleaner arrived: customer texted");
    expect(card.task.items[0]).toMatchObject({ completedBy: { id: "leadflow-ai" }, title: expect.stringContaining("(message ID MSG-1)") });
    // Again on another call: already arrived, the customer isn't texted again.
    await madison(c.phone, "markCleanerArrivedFromCall", { jobKey: c.jobKey });
    await vi.waitFor(async () => expect(await tasksFor(Number(session.id))).toHaveLength(2));
    expect(sent).toHaveLength(1);
    // Not one of our cleaners: nothing marked.
    expect(await madison("+13025560003", "markCleanerArrivedFromCall", { jobKey: c.jobKey })).toMatchObject({ success: false, outcome: "not_a_cleaner" });
    expect(sent).toHaveLength(1);
  });

  it("texts are unchanged: a text's Get ETA keeps its title and finds the customer's text", async () => {
    const { sourceForMission } = await import("./etaRequest");
    const c = await customer();
    expect(await sourceForMission(db, { sessionId: c.sessionId!, createdAt: new Date(NOW), title: "Get ETA", customerPhone: c.phone, id: 1 })).toBeNull(); // no text receipt: as before
    void cleanerJobs;
  });
});
