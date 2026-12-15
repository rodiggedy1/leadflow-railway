// AI Improvement Review (owner-approved 2026-12-15) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1),
// invented data only: the real queries against all six tables it reads, the matching of receipts, call records, staff email
// replies and booking activity, anonymisation, and that nothing in the database changes. Skipped otherwise.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { runImprovementReview } from "./aiImprovementReview";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const BASE = 9_300_000;
const SESSION = BASE + 1, VOICE = BASE + 2, BOOKING = BASE + 3, DRAFT = BASE + 4;
const T0 = Date.parse("2026-12-10T15:00:00.000Z");
const MIN = 60_000, HOUR = 3_600_000;
const NAME = "Orla Vantstrom", PHONE = "+12025550177", ADDRESS = "77 Quillfeather Court", EMAIL = "orla.v@example.invalid";
const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
const STAFF = { id: "agent-9", name: "Pat Office" };
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const TABLES = ["ops_chat_messages", "conversation_sessions", "madison_sms_drafts", "bookings", "voice_calls", "gmail_sent_log"];

const task = (id: number, extra: Record<string, unknown> = {}) => ({
  id, version: 1, kind: "claude_customer_task", sessionId: SESSION, customerName: NAME, customerPhone: PHONE, sourceMessageId: `ldb-msg-${id}`,
  sourceText: `This is ${NAME} at ${ADDRESS}, please move Friday's cleaning to Monday`, receivedAt: T0, title: "Reschedule request",
  items: [{ id: "i1", title: "Move Friday to Monday", evidenceQuote: "move Friday's cleaning to Monday", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Thanks! Our team will get back to you shortly.", status: "sent", providerMessageId: `ldb-out-${id}` },
  activity: [{ action: "created", at: T0 + 4_000, actor: null, note: null }], ...extra,
});
const email = { mailboxEmail: "office@example.invalid", threadId: "ldb-thread-1", fromEmail: EMAIL, subject: `Re: cleaning for ${NAME}` };
const call = { provider: "vapi", providerCallId: "ldb-vapi-call-1", voiceCallId: VOICE, transcript: `Caller: hi it's ${NAME}, my gate code is 3390. Can you skip next week?` };

async function snapshot() {
  const parts: unknown[] = [];
  // Only this test's invented rows: other local test files may write their own rows at the same time.
  for (const table of TABLES) parts.push((await pool.query(`SELECT * FROM ${table} WHERE id >= ? AND id < ? ORDER BY id`, [BASE, BASE + 1000]))[0]);
  return JSON.stringify(parts);
}

run("AI Improvement Review on a real local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    for (const table of TABLES) await pool.query(`DELETE FROM ${table} WHERE id >= ? AND id < ?`, [BASE, BASE + 1000]);

    // Times are written as UTC text, as production writes them (NOW(3) on the database, or drizzle's UTC conversion).
    const at = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
    const ops: Array<[number, string, string | null, unknown, string | null, number, string | null]> = [
      // Included: a text task (with a dismissed booking change whose key changed), an email task, a Madison call task.
      [BASE + 10, "command", "claude_customer_task", { taskId: BASE + 10, task: task(BASE + 10) }, `cs-task:v1:${sha("a")}`, T0 + 4_000, null],
      [BASE + 11, "command", "claude_customer_task", { taskId: BASE + 11, task: task(BASE + 11, { sourceMessageId: "ldb-email-msg-1", receivedAt: T0 + HOUR, email }) }, `ce-task:v1:${sha("b")}`, T0 + HOUR + 4_000, null],
      [BASE + 12, "command", "claude_customer_task", { taskId: BASE + 12, task: task(BASE + 12, { sourceMessageId: "ldb-call-1", receivedAt: T0 + 2 * HOUR, call,
        status: "done", completedBy: STAFF, completedAt: T0 + 3 * HOUR, completionNote: `Skipped in Launch27 for ${NAME}` }) }, `cc-task:v1:${sha("c")}`, T0 + 2 * HOUR + 4_000, null],
      // Left out: a Launch27 alert, a staff phone call, and one LeadFlow AI finished by itself.
      [BASE + 13, "command", "claude_customer_task", { taskId: BASE + 13, task: task(BASE + 13, { sourceMessageId: "launch27-change:5" }) }, `l27:${BASE + 13}`, T0 + 3 * HOUR, null],
      [BASE + 14, "command", "claude_customer_task", { taskId: BASE + 14, task: task(BASE + 14, { call: { provider: "openphone" } }) }, `sc-task:v1:${sha("d")}`, T0 + 3 * HOUR, null],
      [BASE + 15, "command", "claude_customer_task", { taskId: BASE + 15, task: task(BASE + 15, { items: [{ id: "i1", title: "x", completedBy: AI }] }) }, `cs-task:v1:${sha("e")}`, T0 + 3 * HOUR, null],
      // Booking-change record for task 10, dismissed by staff (its key changed; it is matched by its own taskId).
      [BASE + 20, "instinct_booking_action", "claude_booking_action", { version: 1, taskId: BASE + 10, source: "claude", status: "proposed",
        request: { type: "reschedule_visit", evidenceQuote: `${NAME} asked` }, execution: null, verification: null,
        autopilot: { outcome: "open", remaining: ["LeadFlow couldn't match exactly one appointment."] },
        history: [{ action: "proposed", at: T0 + 5_000, actor: null }, { action: "dismissed", at: T0 + 2 * HOUR, actor: STAFF, note: "Done in Launch27" }] },
        `claude-booking-action:v1:${BASE + 10}:dismissed:${T0 + 2 * HOUR}`, T0 + 5_000, "dismissed"],
      // Email and call processing receipts (keys built exactly as the stores build them).
      [BASE + 30, "instinct_receipt", null, { phase: "failed", code: "EMAIL_SEND_FAILED", binding: { snapshot: { messages: [
        { id: "ldb-email-msg-1", fromEmail: EMAIL, text: `Hi, ${NAME} here. Pay link https://checkout.stripe.com/c/pay/cs_live_ZZZZZZZZZZZZZZZZ please resend`, createdAt: T0 + HOUR },
      ] } } }, `ce-receipt:v1:${sha(JSON.stringify([email.mailboxEmail, email.threadId, "ldb-email-msg-1"]))}`, T0 + HOUR + 1_000, null],
      [BASE + 31, "instinct_receipt", null, { phase: "done", code: null }, `cc-receipt:v1:${sha(call.providerCallId)}`, T0 + 2 * HOUR + 1_000, null],
      // Staff activity on the customer's LeadFlow booking.
      [BASE + 40, "booking_activity", "booking_rescheduled", { bookingId: BOOKING, customerName: NAME, from: "Fri", to: "Mon" }, null, T0 + 3 * HOUR, null],
    ];
    for (const [id, channel, quickAction, metadata, key, ms, cardStatus] of ops) {
      await pool.query("INSERT INTO ops_chat_messages (id, channel, authorName, authorRole, body, quickAction, metadata, activeDedupKey, createdAt, lastActivityAt, cardStatus) VALUES (?, ?, 'Pat Office', 'system', 'x', ?, ?, ?, ?, ?, ?)",
        [id, channel, quickAction, JSON.stringify(metadata), key, at(ms), ms + MIN, cardStatus]);
    }
    await pool.query("INSERT INTO conversation_sessions (id, leadPhone, leadName, address, messageHistory, createdAt) VALUES (?, ?, ?, ?, ?, ?)", [SESSION, PHONE, NAME, ADDRESS, JSON.stringify([
      { role: "user", content: `This is ${NAME} at ${ADDRESS}, please move Friday's cleaning to Monday`, ts: T0, opMsgId: `ldb-msg-${BASE + 10}` },
      { role: "user", content: "Monday morning is best", ts: T0 + 40_000, opMsgId: "ldb-msg-second" },
      { role: "assistant", senderName: "Instinct", content: "Thanks! Our team will get back to you shortly.", ts: T0 + 20_000 },
      { role: "assistant", senderName: "Pat Office", content: "Moved to Monday 9am.", ts: T0 + 2 * HOUR },
    ]), at(T0 - 30 * 24 * HOUR)]);
    await pool.query(`INSERT INTO madison_sms_drafts (id, inboundOpenPhoneId, sessionId, fromPhone, originalMessage, status, capability, capabilityVersion, resolvedContext, capabilityResult,
      sendPolicyMode, sendPolicyEnabled, sendPolicyEvaluatedAt, sentAt, errorStage, errorCode, errorMessage, createdAt, updatedAt, observations, suggestedActions, followUps)
      VALUES (?, ?, ?, ?, ?, 'FAILED', 'claude_customer_reply_v1', 3, ?, ?, 'auto', 1, ?, NULL, 'send', 'QUO_TIMEOUT', ?, ?, ?, '[]', '[]', '[]')`,
      [DRAFT, `ldb-msg-${BASE + 10}`, SESSION, PHONE, `This is ${NAME}`, JSON.stringify({ createdAt: T0 - 1_500 }), JSON.stringify({ phase: "done", taskId: BASE + 10 }),
        at(T0 + 2_500), JSON.stringify({ failures: [{ code: "QUO_TIMEOUT", detail: { url: "https://api.example/v1/messages?apiKey=abc", to: PHONE, note: `${NAME} not reached` } }] }),
        at(T0 + 2_000), at(T0 + 30_000)]);
    await pool.query("INSERT INTO voice_calls (id, vapiCallId, callerPhone, durationSeconds, outcome, endedReason, successEvaluation, summary, createdAt) VALUES (?, ?, ?, 95, 'task_created', 'customer-ended-call', 'false', ?, ?)",
      [VOICE, call.providerCallId, PHONE, `${NAME} asked to skip next week`, at(T0 + 2 * HOUR - 2 * MIN)]);
    await pool.query("INSERT INTO gmail_sent_log (id, threadId, messageId, agentOpenId, agentName, sentAt) VALUES (?, ?, 'ldb-sent-1', 'open-1', 'Pat Office', ?)", [BASE + 50, email.threadId, at(T0 + 90 * MIN)]);
    await pool.query(`INSERT INTO bookings (id, publicBookingNumber, idempotencyKey, commandHash, source, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms,
      extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents, priceSnapshot, createdAt, updatedAt)
      VALUES (?, 'LDB-1', '00000000-0000-4000-8000-000009300003', ?, 'staff', ?, ?, ?, 'std', 'Standard', 2, 1, '[]', '[]', ?, '2026-12-12', '09:00', 'America/New_York', ?, 'v1', 20000, '{}', ?, ?)`,
      [BOOKING, sha("ldb"), NAME, PHONE, EMAIL, ADDRESS, T0 + 2 * 24 * HOUR, at(T0 - 60 * 24 * HOUR), at(T0 - 60 * 24 * HOUR)]);
  });
  afterAll(async () => {
    for (const table of TABLES) await pool?.query(`DELETE FROM ${table} WHERE id >= ? AND id < ?`, [BASE, BASE + 1000]);
    await pool?.end();
  });

  it("builds the review from the real tables with SELECTs only, and changes nothing", async () => {
    const before = await snapshot();
    const statements: string[] = [];
    const recording = { execute: (query: any) => {
      statements.push((query.queryChunks ?? []).map((chunk: any) => Array.isArray(chunk?.value) ? chunk.value.join("") : "").join("").replace(/\s+/g, " ").trim());
      return db.execute(query);
    } };
    const review = await runImprovementReview(recording, 200, T0 + 24 * HOUR);
    expect(await snapshot()).toBe(before);
    expect(statements.length).toBeGreaterThan(5);
    for (const statement of statements) expect(statement).toMatch(/^SELECT /);
    expect(review.readErrors).toEqual([]);

    const ours = review.tasks.filter(item => item.taskId >= BASE && item.taskId < BASE + 1000);
    expect(ours.map(item => item.taskId)).toEqual([BASE + 12, BASE + 11, BASE + 10]); // 13, 14 and 15 are left out
    expect(review.tasks.slice(0, 3).map(item => item.taskId)).toEqual([BASE + 12, BASE + 11, BASE + 10]); // newest first
    expect(review.summary.excluded).toMatchObject({ "Launch27 change alert": expect.any(Number), "Task from a staff phone call": expect.any(Number), "Finished by LeadFlow AI without staff": expect.any(Number) });
    const byId = (id: number) => review.tasks.find(item => item.taskId === id)!;

    const text = byId(BASE + 10);
    expect(text.kind).toBe("sms");
    expect(text.conversation.taskMessageFound).toBe(true);
    expect(text.conversation.messages.map(message => message.author)).toEqual(["customer", "instinct", "customer", "staff"]);
    expect(text.timestamps.nearbyCustomerMessages.map(message => message.secondsFromTaskMessage)).toEqual([40]);
    expect(text.errors.recorded).toEqual(["Processing receipt: send / QUO_TIMEOUT (status FAILED)."]);
    expect((text.errors.processingReceipt!.errorDetail as any).failures[0].detail.url).toBe("[removed]");
    expect(text.generation).toMatchObject({ channel: "text", capability: "claude_customer_reply_v1", capabilityVersion: 3, sendPolicyMode: "auto", aiModel: null, appVersion: null });
    expect(text.timestamps.processing.map(event => event.event).slice(0, 4)).toEqual(["message created at provider", "customer message received",
      "Instinct started processing (receipt created)", "send policy evaluated"]);
    expect(text.bookingChanges).toEqual([expect.objectContaining({ recordId: BASE + 20, outcome: "not_changed_dismissed", dismissed: true })]);
    expect(text.escalation.systemReason).toEqual(["LeadFlow couldn't match exactly one appointment."]);
    expect(text.staff.bookingActivityAfterTask).toEqual([expect.objectContaining({ kind: "booking_rescheduled", by: "Pat Office", bookingId: BOOKING })]);
    expect(text.staff.textsSentByStaffAfterTask.map(message => message.text)).toEqual(["Moved to Monday 9am."]);
    expect(text.outcome.signals.map(signal => signal.kind)).toEqual(["instinct_promised_follow_up", "failed_execution", "still_open"]);

    const mail = byId(BASE + 11);
    expect(mail.kind).toBe("email");
    expect(mail.email).toMatchObject({ receipt: { phase: "failed", code: "EMAIL_SEND_FAILED" }, staffRepliesSent: [{ staff: "Pat Office", at: new Date(T0 + 90 * MIN).toISOString() }] });
    expect((mail.email as any).threadAsInstinctSawIt[0]).toMatchObject({ author: "customer", isTaskMessage: true });
    expect(mail.errors.recorded).toEqual(["Receipt phase failed / EMAIL_SEND_FAILED."]);

    const phone = byId(BASE + 12);
    expect(phone.kind).toBe("madison_call");
    expect(phone.call).toMatchObject({ callRecord: { durationSeconds: 95, outcome: "task_created", endedReason: "customer-ended-call" }, receipt: { phase: "done" } });
    expect(phone.outcome.signals.map(signal => signal.kind)).toContain("staff_completed");
    expect(phone.staff.completionNote).toBe("Skipped in Launch27 for [name]");

    const json = JSON.stringify(review);
    for (const leaked of [NAME, "Orla", "Vantstrom", "2025550177", "orla.v@", "Quillfeather", "3390", "cs_live_ZZZ", "apiKey=abc", "ldb-msg-", "ldb-vapi-call-1", "ldb-email-msg-1"]) {
      expect(json, leaked).not.toContain(leaked);
    }
    expect(json).toContain("Pat Office");
  });
});
