// Cleaner texts (#1) and YES confirmations (#2), owner-approved 2026-12-05, end to end on a REAL local throwaway TiDB with a
// FAKE text service (nothing is sent anywhere, no AI is called). Invented data only.
// Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { cleanerPortalJobProgress, cleanerProfiles, confirmationCalls, leadflowJobs } from "../../drizzle/schema";

const sent: Array<{ to: string; content: string }> = [];
let sendAnswer: () => { success: boolean; messageId?: string; error?: string } = () => ({ success: true, messageId: `MSG-${sent.length}` });
vi.mock("../db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__handledTestDb }));
vi.mock("../openphone", () => ({ sleep: async () => {},
  sendSms: async (input: { to: string; content: string }) => { sent.push(input); return sendAnswer(); } }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));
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

/** A text and Instinct's sent reply to it (as the reply pipeline saves them). */
async function textFrom(phone: string, inboundText: string, replyText: string) {
  const n = ++seq, msgId = `IN-H-${NOW}-${n}`;
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, messageHistory) VALUES (?, '[]')", [phone]) as any;
  const sessionId = Number(session.insertId);
  const binding = { account: "openphone", sessionId, providerMessageId: msgId, fromPhone: phone, receivingPhoneNumberId: "PN-instinct",
    receivingPhoneNumber: "+13025559999", inboundText, createdAt: NOW - 60_000, receivedAt: NOW - 60_000, customerName: "Ana Example", historyHash: "a".repeat(64) };
  await pool.query(`INSERT INTO madison_sms_drafts (inboundOpenPhoneId, sessionId, fromPhone, status, capability, resolvedContext, originalMessage,
    generatedDraft, outboundOpenPhoneId, observations, suggestedActions, followUps, createdAt, updatedAt) VALUES (?, ?, ?, 'SENT', 'claude_customer_reply_v1', ?, ?, ?, ?, '[]', '[]', '[]', ?, ?)`,
    [msgId, sessionId, phone, JSON.stringify(binding), inboundText, replyText, `OUT-H-${n}`, new Date(NOW - 60_000), new Date(NOW - 60_000)]);
  return { sessionId, binding };
}
/** A cleaner (team linked like the cleaner app) with one cleaning today whose instructions hold the gate code. */
async function cleaner(opts: { customerPhone?: string | null } = {}) {
  const n = ++seq, team = 7000 + n;
  const phone = `+1302555${String(4000 + n).padStart(4, "0")}`;
  const [profile] = await db.insert(cleanerProfiles).values({ name: `Ana Example ${n}`, phone: `(${phone.slice(2, 5)}) ${phone.slice(5, 8)}-${phone.slice(8)}`, launch27TeamId: team });
  const customerPhone = opts.customerPhone === undefined ? `+1302555${String(5000 + n).padStart(4, "0")}` : opts.customerPhone;
  const [job] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 80000 + n, jobDate: TODAY, teamId: team,
    serviceDateTime: new Date(NOW + 30 * 60_000).toISOString(), customerName: "Fiona Fictional", customerPhone, jobAddress: "12 Example Lane",
    bookingStatus: "assigned", customerNotes: "Gate code 4321. Key under the mat." });
  return { phone, profileId: Number(profile.insertId), jobId: Number(job.insertId), jobKey: `leadflow:${Number(job.insertId)}`, customerPhone };
}
/** A cleaning tomorrow and our "Reply YES to confirm" text sent an hour ago. */
async function confirmationAsked(opts: { status?: string; sentAgoMs?: number; jobDate?: string } = {}) {
  const n = ++seq, phone = `+1302555${String(7000 + n).padStart(4, "0")}`;
  const jobDate = opts.jobDate ?? TOMORROW;
  const [job] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 85000 + n, jobDate,
    serviceDateTime: new Date(`${jobDate}T15:00:00Z`).toISOString(), customerName: "Fiona Fictional", customerPhone: phone, bookingStatus: opts.status ?? "assigned" });
  const [call] = await db.insert(confirmationCalls).values({ leadflowJobId: Number(job.insertId), jobDate, clientName: "Fiona Fictional", calledPhone: phone,
    status: "completed", smsFollowupSent: 1, smsFollowupAt: NOW - (opts.sentAgoMs ?? 3_600_000), smsFollowupBody: "Reply YES to confirm" });
  return { phone, callId: Number(call.insertId) };
}
const tasksFor = async (sessionId: number) => (await rows("SELECT metadata, activeDedupKey FROM ops_chat_messages WHERE sessionId = ? AND quickAction = 'claude_customer_task'", [sessionId]))
  .map(row => ({ key: row.activeDedupKey, task: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).task }));
const work = (binding: any, over: Record<string, unknown>) => ({ binding, cleanerText: false, confirmAppointment: false, arrivedJobKey: null, staffTask: false, ...over });

run("cleaner texts and YES confirmations: real local TiDB, fake texts", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    (globalThis as any).__handledTestDb = db;
    // Not in the exported schema (as in the other local tests that read the cleaner app's jobs).
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { sent.length = 0; sendAnswer = () => ({ success: true, messageId: `MSG-${sent.length}` }); if (!process.env.ETA_TEST_VERBOSE) vi.spyOn(console, "log").mockImplementation(() => {}); });

  it("#1 a cleaner's text: Instinct sees their jobs today as the cleaner app shows them (gate code included); anyone else: nothing", async () => {
    const { readCleanerTodayForInstinct } = await import("./instinctHandledWork");
    const c = await cleaner();
    const seen = await readCleanerTodayForInstinct(db, c.phone);
    expect(seen).toEqual({ cleanerName: expect.stringContaining("Ana Example"), jobs: [expect.objectContaining({ jobKey: c.jobKey, customerName: "Fiona Fictional",
      address: "12 Example Lane", status: "assigned", instructions: "Gate code 4321. Key under the mat.", time: expect.stringMatching(/M$/) })] });
    expect(JSON.stringify(seen)).not.toMatch(/basePay|jobTotal/);
    expect(await readCleanerTodayForInstinct(db, "+13025550000")).toBeNull();
  });

  it("#1 answered from the jobs (no staff task) → green card: every item ticked by LeadFlow AI, closed by LeadFlow AI (owner, 2026-12-26), with the text and the reply", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner();
    const t = await textFrom(c.phone, "What's the gate code at Fiona's?", "The gate code is 4321 and the key is under the mat.");
    expect(await runInstinctHandledWork(db, work(t.binding, { cleanerText: true }) as any, { now: () => NOW })).toBe("card");
    const [card] = await tasksFor(t.sessionId);
    expect(card.task).toMatchObject({ title: "Answered a cleaner's question", status: "done", owner: { id: "leadflow-ai" }, completedBy: { id: "leadflow-ai" }, completedAt: NOW,
      sourceText: "What's the gate code at Fiona's?", reply: { status: "sent", text: "The gate code is 4321 and the key is under the mat.", providerMessageId: expect.stringMatching(/^OUT-H-/) } });
    expect(card.task.items.every((item: any) => item.completedBy?.id === "leadflow-ai" && item.completedAt === NOW)).toBe(true);
    expect(sent).toEqual([]);
    // Once per text.
    expect(await runInstinctHandledWork(db, work(t.binding, { cleanerText: true }) as any, { now: () => NOW })).toBe("none");
    expect(await tasksFor(t.sessionId)).toHaveLength(1);
    // Instinct already added a staff task (info missing): no card.
    const missing = await textFrom(c.phone, "What's the alarm code?", "Let me check and get back to you.");
    expect(await runInstinctHandledWork(db, work(missing.binding, { cleanerText: true, staffTask: true }) as any)).toBe("none");
    expect(await tasksFor(missing.sessionId)).toEqual([]);
  });

  it("#1 \"I'm here\" → the cleaner app's Arrived step: the usual 'team has arrived' text to the customer, once, checked by its message ID", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner();
    const t = await textFrom(c.phone, "I'm here at Fiona's", "Thanks! Letting Fiona know you're there.");
    expect(await runInstinctHandledWork(db, work(t.binding, { cleanerText: true, arrivedJobKey: c.jobKey }) as any)).toBe("card");
    expect(sent).toEqual([{ to: c.customerPhone, content: "Hi Fiona! Your Maids in Black team has arrived for your cleaning at 12 Example Lane.\n\nOpen My Home: https://example.test/home" }]);
    const [progress] = await rows("SELECT jobStatus, arrivedAt, arrivalSmsMessageId FROM cleaner_portal_job_progress WHERE leadflowJobId = ?", [c.jobId]);
    expect(progress).toMatchObject({ jobStatus: "arrived", arrivalSmsMessageId: "MSG-1" });
    const [card] = await tasksFor(t.sessionId);
    expect(card.task.title).toBe("Cleaner arrived: customer texted");
    expect(card.task.items[0]).toMatchObject({ completedBy: { id: "leadflow-ai" }, title: expect.stringContaining("(message ID MSG-1)") });
    // A second "I'm here" (another text): already arrived, the customer isn't texted again.
    const again = await textFrom(c.phone, "I'm here", "Got it!");
    expect(await runInstinctHandledWork(db, work(again.binding, { cleanerText: true, arrivedJobKey: c.jobKey }) as any)).toBe("card");
    expect(sent).toHaveLength(1);
    expect((await tasksFor(again.sessionId))[0].task.items[0].title).toContain("already marked arrived");
  });

  it("lockout (owner-approved 2026-12-18): one text per problem — the lockout text replaces the arrived text; switch off: arrived text as before", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const { readFileSync } = await import("node:fs");
    for (const file of ["0090_create_conversation_boards.sql", "0085_create_instinct_conversation_pauses.sql"]) await pool.query(readFileSync(`server/versioned-migrations/${file}`, "utf8"));
    const lockoutWork = (c: Awaited<ReturnType<typeof cleaner>>, binding: any) => work(binding, { cleanerText: true, arrivedJobKey: c.jobKey, cleanerNotice: {
      cleanerId: c.profileId, cleanerName: "Team Rosa",
      jobs: [{ jobKey: c.jobKey, time: "10:00 AM", customerName: "Fiona Fictional", status: "assigned", customerPhone: c.customerPhone, address: "12 Example Lane" }],
      notice: { runningLate: null, noAccess: { jobKey: c.jobKey }, availability: [], evidenceQuote: "nobody is answering" } } });
    const lockoutCards = async (phone: string) => (await rows("SELECT metadata FROM ops_chat_messages WHERE quickAction = 'lockout_case'"))
      .map(row => typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).filter(meta => meta.customerPhone === phone);

    // Switch on: the lockout text only; no arrived text, no "Handled by Instinct" card (the lockout card is the record).
    const on = await cleaner();
    const t = await textFrom(on.phone, "We're at Fiona's but nobody is answering", "Sorry about that! Reaching Fiona now.");
    const settings = { aiUrgentSameDayTexts: "true" } as Record<string, string>;
    const lockout = { readSetting: async (key: string, fallback: string) => settings[key] ?? fallback, broadcast: () => {} };
    expect(await runInstinctHandledWork(db, lockoutWork(on, t.binding) as any, { lockout })).toBe("none");
    expect(sent).toEqual([{ to: on.customerPhone, content: "Hi Fiona, your Maids in Black team is at 12 Example Lane but can't get in. Can you call or text us back so we can get started?" }]);
    expect(await tasksFor(t.sessionId)).toEqual([]);
    expect(await lockoutCards(on.customerPhone!)).toEqual([expect.objectContaining({ step: "customer_texted", cleanerName: "Team Rosa", leadflowJobId: on.jobId })]);

    // Switch off: the card asks staff, and the usual arrived text goes out as it always has.
    sent.length = 0;
    settings.aiUrgentSameDayTexts = "false";
    const off = await cleaner();
    const t2 = await textFrom(off.phone, "We're here but nobody is answering", "Sorry about that! Letting the office know.");
    expect(await runInstinctHandledWork(db, lockoutWork(off, t2.binding) as any, { lockout })).toBe("card");
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toContain("Your Maids in Black team has arrived");
    expect(await lockoutCards(off.customerPhone!)).toEqual([expect.objectContaining({ step: "needs_text" })]);
  });

  it("#1 the customer text fails, or the job isn't theirs today → a staff task (not ticked), never the green card", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const c = await cleaner();
    sendAnswer = () => ({ success: false, error: "carrier rejected" });
    const t = await textFrom(c.phone, "I'm here", "Thanks! Letting Fiona know you're there.");
    expect(await runInstinctHandledWork(db, work(t.binding, { cleanerText: true, arrivedJobKey: c.jobKey }) as any)).toBe("task");
    const [task] = await tasksFor(t.sessionId);
    expect(task.task).toMatchObject({ title: "Cleaner arrived: customer texted — needs staff", status: "unclaimed" });
    expect(task.task.items[0]).toMatchObject({ completedBy: null, title: expect.stringContaining("carrier rejected") });
    const other = await cleaner();
    const wrong = await textFrom(other.phone, "I'm here", "Thanks!");
    expect(await runInstinctHandledWork(db, work(wrong.binding, { cleanerText: true, arrivedJobKey: c.jobKey }) as any)).toBe("task");
    expect((await tasksFor(wrong.sessionId))[0].task.items[0]).toMatchObject({ completedBy: null, title: expect.stringContaining("isn't on their jobs today") });
  });

  it("#2 the pending confirmation: shown for 48 hours for a cleaning still on; not for a cancelled one or an old text", async () => {
    const { readPendingConfirmationForInstinct } = await import("./instinctHandledWork");
    const asked = await confirmationAsked();
    expect(await readPendingConfirmationForInstinct(db, asked.phone)).toEqual({ date: TOMORROW, day: "tomorrow", time: "10:00 AM", alreadyConfirmed: false });
    expect(await readPendingConfirmationForInstinct(db, (await confirmationAsked({ status: "cancelled" })).phone)).toBeNull();
    expect(await readPendingConfirmationForInstinct(db, (await confirmationAsked({ sentAgoMs: 49 * 3_600_000 })).phone)).toBeNull();
    expect(await readPendingConfirmationForInstinct(db, "+13025550000")).toBeNull();
  });

  it("#2 YES → recorded (same fields as the existing reply handler), read back, green card; already confirmed → not changed, still a card", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const asked = await confirmationAsked();
    const t = await textFrom(asked.phone, "YES", "Thanks, you're confirmed for tomorrow at 10:00 AM!");
    expect(await runInstinctHandledWork(db, work(t.binding, { confirmAppointment: true }) as any, { now: () => NOW })).toBe("card");
    const [call] = await rows("SELECT smsConfirmedAt, aiOutcome, aiOutcomeLabel, manualOutcome FROM confirmation_calls WHERE id = ?", [asked.callId]);
    expect(call).toMatchObject({ smsConfirmedAt: NOW, aiOutcome: "confirmed", aiOutcomeLabel: "Confirmed via SMS ✓", manualOutcome: null });
    const [card] = await tasksFor(t.sessionId);
    expect(card.task).toMatchObject({ title: "Appointment confirmed by text", status: "done", completedBy: { id: "leadflow-ai" }, reply: { status: "sent", text: "Thanks, you're confirmed for tomorrow at 10:00 AM!" } });
    expect(card.task.items).toEqual([expect.objectContaining({ completedBy: { id: "leadflow-ai", name: "LeadFlow AI" }, title: `Recorded as confirmed on the Confirmation Calls page: cleaning tomorrow at 10:00 AM (${TOMORROW}).` })]);
    expect(sent).toEqual([]);
    // A second YES: already recorded, the time isn't changed.
    const again = await textFrom(asked.phone, "yes!!", "You're all set!");
    expect(await runInstinctHandledWork(db, work(again.binding, { confirmAppointment: true }) as any, { now: () => NOW + 5000 })).toBe("card");
    expect((await rows("SELECT smsConfirmedAt FROM confirmation_calls WHERE id = ?", [asked.callId]))[0].smsConfirmedAt).toBe(NOW);
    expect((await tasksFor(again.sessionId))[0].task.items[0].title).toMatch(/^Already recorded as confirmed/);
  });

  it("#2 nothing to record (the confirmation is gone) → a staff task, not ticked", async () => {
    const { runInstinctHandledWork } = await import("./instinctHandledWork");
    const t = await textFrom("+13025550001", "YES", "Thanks, you're confirmed!");
    expect(await runInstinctHandledWork(db, work(t.binding, { confirmAppointment: true }) as any)).toBe("task");
    expect((await tasksFor(t.sessionId))[0].task.items[0]).toMatchObject({ completedBy: null, title: expect.stringContaining("no pending confirmation") });
  });

  it("the cleaner app's own Arrived button is unchanged (same text, same result, no message ID returned to the app)", async () => {
    const { markCleanerArrived } = await import("../cleanerPortalProgressRouter");
    const c = await cleaner();
    const result = await markCleanerArrived(c.profileId, c.jobKey);
    expect(result).toMatchObject({ jobStatus: "arrived", customerNotified: true, notificationAlreadySent: false, notificationMessageId: "MSG-1" });
    expect(sent[0].content).toContain("Your Maids in Black team has arrived for your cleaning at 12 Example Lane.");
    expect((await markCleanerArrived(c.profileId, c.jobKey)).notificationAlreadySent).toBe(true);
    expect(sent).toHaveLength(1);
    // No customer phone on the job: marked arrived, nobody texted (as before).
    const noPhone = await cleaner({ customerPhone: null });
    expect(await markCleanerArrived(noPhone.profileId, noPhone.jobKey)).toMatchObject({ customerNotified: false, notificationAlreadySent: false });
    expect(await rows("SELECT jobStatus FROM cleaner_portal_job_progress WHERE leadflowJobId = ?", [noPhone.jobId])).toEqual([{ jobStatus: "arrived" }]);
    void cleanerPortalJobProgress;
  });
});
