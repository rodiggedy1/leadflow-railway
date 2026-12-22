// AI teammate timers and closing out a task for someone, on a REAL local TiDB (owner-approved 2026-12-20). Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) with the LeadFlow tables.
// The AI is scripted, texts are test doubles: nothing leaves this machine. Invented people and numbers.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })), append: vi.fn(async () => undefined) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { answerAsMaya, continueAfterCall, MAYA_TEAMMATE, type MayaClient, type MayaDeps } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { cancelTimer, claimDueTimer, fireDueTimers, fireTimer, timersFromMetadata, timerWakeNote, type TimerWake } from "./maya/timers";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
// Sunday 2026-12-20, 3:00 PM in New York.
const NOW = Date.parse("2026-12-20T20:00:00Z");

const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
const aiCalls: any[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  aiCalls.push(JSON.parse(JSON.stringify(params)));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const armed: Array<{ replyId: number; timerIds: string[] }> = [];
const deps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async () => "You are Maya.",
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push },
    continueAfterCall: async (note) => { await continueAfterCall(db, message, teammate, deps, note); } }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
  armTimers: (replyId, timers) => { armed.push({ replyId, timerIds: timers.map((timer) => timer.id) }); },
};
/** The live wake (server/maya/live.ts timerWake) with these test deps: Maya, woken in the conversation that asked. */
const wake: TimerWake = async (row, timer) => {
  const [rows]: any = await pool.query("SELECT id, channel, cleanerJobId, dmThread, authorName, authorRole, body, quickAction, replyToId, threadParentId, createdAt, metadata FROM ops_chat_messages WHERE id = ?", [timer.requestId]);
  return continueAfterCall(db, rows[0], MAYA_TEAMMATE, deps, timerWakeNote(timer, row.body));
};

async function say(author: string, body: string): Promise<number> {
  const [result]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', ?, 'office', ?)", [author, body]);
  return Number(result.insertId);
}
async function messages(): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, authorName, authorRole, body, metadata FROM ops_chat_messages ORDER BY id");
  return rows;
}
const timersOn = async (id: number) => timersFromMetadata(((await messages()).find((m) => m.id === id))?.metadata);

run("AI teammate timers on a real local TiDB", () => {
  let replyId = 0;
  let timerId = "";
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM agents");
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Robin Vale', 'robin@example.invalid', 'x', 1), ('Jo Park', 'jo@example.invalid', 'x', 1), ('Sam Lee', 'sam@example.invalid', 'x', 1)");
    await pool.query("DELETE FROM users WHERE openId = 'owner-open-id-invented'");
    await pool.query("INSERT INTO users (openId, name) VALUES ('owner-open-id-invented', 'Robin Vale')");
  });
  afterAll(async () => { await pool?.end(); });

  it("1. asked to call if there's no answer in 5 minutes, Maya sets a timer: it's saved on her reply and started", async () => {
    script.push(
      toolUse("set_timer", { check: "If Lisa Park (+1 302 555 0111) hasn't texted back, call her about today's 2 PM cleaning", inMinutes: 5 }),
      said("Got it @Robin. I'll check at 3:05 PM and call Lisa if she hasn't answered."));
    const id = await say("Robin Vale", "@Maya if Lisa Park doesn't text back in 5 minutes, call her");
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const reply = (await messages()).at(-1);
    expect(reply).toMatchObject({ authorName: "Maya", authorRole: "agent" });
    replyId = reply.id;
    const [timer] = await timersOn(replyId);
    expect(timer).toMatchObject({ status: "waiting", dueAt: NOW + 300_000, requester: "Robin Vale", requestId: id });
    timerId = timer!.id;
    expect(armed).toEqual([{ replyId, timerIds: [timerId] }]);
  });

  it("2. not due yet: nothing happens", async () => {
    expect(await fireDueTimers(db, NOW + 60_000, wake)).toBe(0);
    expect((await timersOn(replyId))[0]?.status).toBe("waiting");
  });

  it("3. when it's due, two checks at once (the app's timer and the minute job): only one wakes her", async () => {
    script.push(said("@Robin Vale Lisa texted back at 3:02 (\"see you at 2!\"), so no call needed."));
    const outcomes = await Promise.all([fireTimer(db, replyId, timerId, NOW + 301_000, wake), fireDueTimers(db, NOW + 301_000, wake)]);
    expect(outcomes[0] === "fired" ? outcomes[1] : outcomes[0]).toBe(outcomes[0] === "fired" ? 0 : "not_due");
    expect(client.create).toHaveBeenCalledTimes(3); // the request's two AI calls + one check
    // She was woken with what to check, in the conversation that asked.
    const last = JSON.stringify(aiCalls.at(-1).messages);
    expect(last).toContain("Your timer is up");
    expect(last).toContain("If Lisa Park (+1 302 555 0111) hasn't texted back, call her");
    expect(last).toContain("if Lisa Park doesn't text back in 5 minutes, call her");
    const after = await messages();
    expect(after.at(-1)).toMatchObject({ authorName: "Maya", body: expect.stringContaining("no call needed") });
    expect((await timersOn(replyId))[0]).toMatchObject({ status: "done", firedAt: NOW + 301_000 });
    expect(await fireDueTimers(db, NOW + 400_000, wake)).toBe(0);
  });

  it("4. Cancel: a waiting timer is cancelled once, with who; a cancelled timer never fires; cancel and fire at once: one wins", async () => {
    script.push(toolUse("set_timer", { check: "Check Team Alba replied", inMinutes: 10 }), toolUse("set_timer", { check: "Call Casey Lark", inMinutes: 10 }), said("Two timers set."));
    const id = await say("Robin Vale", "@Maya two things in 10 minutes");
    await answerAsMaya(db, id, deps);
    const reply = (await messages()).at(-1);
    const [first, second] = await timersOn(reply.id);
    expect(await cancelTimer(db, reply.id, first!.id, "Jo Park")).toBeTruthy();
    expect(await cancelTimer(db, reply.id, first!.id, "Jo Park")).toBeNull();
    const [claim, cancel] = await Promise.all([claimDueTimer(db, reply.id, second!.id, NOW + 700_000), cancelTimer(db, reply.id, second!.id, "Sam Lee")]);
    expect(Boolean(claim) !== Boolean(cancel)).toBe(true);
    const timers = await timersOn(reply.id);
    expect(timers[0]).toMatchObject({ status: "cancelled", by: "Jo Park" });
    expect(["checking", "cancelled"]).toContain(timers[1]!.status);
    expect(await fireDueTimers(db, NOW + 700_000, async () => { throw new Error("must not run"); })).toBe(0);
  });

  it("5. \"what timers do you have\" and \"cancel that\": she lists and cancels her own waiting timers", async () => {
    script.push(toolUse("set_timer", { check: "Call Dana Reyes", inMinutes: 30 }), said("I'll check at 3:30 PM."));
    const id = await say("Robin Vale", "@Maya in 30 minutes call Dana Reyes");
    await answerAsMaya(db, id, deps);
    const reply = (await messages()).at(-1);
    const [timer] = await timersOn(reply.id);
    const tools = await createMayaTools(db, { id, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office",
      body: "@Maya cancel that", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) }, { nowMs: () => NOW, continueAfterCall: async () => undefined });
    const listed = await tools.run("my_timers", { action: "list" });
    expect((listed.output as any).timers.map((t: any) => t.timerId)).toEqual([timer!.id]);
    expect((await tools.run("my_timers", { action: "cancel", timerId: timer!.id })).action).toMatchObject({ ok: true });
    expect((await timersOn(reply.id))[0]).toMatchObject({ status: "cancelled", by: "Jo Park" });
  });
});

run("closing out a task for someone on a real local TiDB", () => {
  async function task(): Promise<number> {
    const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", ["+13025550144", "Dana Reyes", "[]"]);
    const now = Date.now();
    return db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes",
      customerPhone: "+13025550144", sourceMessageId: `TO-${now}-${Math.random()}`, sourceText: "Please call me back", receivedAt: now, receivingPhoneNumberId: "PN-line-2",
      receivingPhoneNumber: "+13025550100" }, { replyText: "We'll call you back.", task: { title: "Call Dana back", items: [{ title: "Call back", evidenceQuote: "Please call me back" }] } }, `to-task:${now}`))!);
  }
  const ask = (author: string) => ({ id: 1, channel: "command", cleanerJobId: null, dmThread: null, authorName: author, authorRole: "office",
    body: "@Maya close out that task for me", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });

  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
  });
  afterAll(async () => { await pool?.end(); });

  it("for me (the owner): in the owner's name, done, with the note", async () => {
    const id = await task();
    const tools = await createMayaTools(db, ask("Robin Vale"), { nowMs: () => NOW });
    const result = await tools.run("complete_task", { taskId: id, forPerson: "me" });
    expect(result.action).toMatchObject({ ok: true });
    const saved = await createClaudeCustomerTasksStore(db).get(id);
    expect(saved).toMatchObject({ status: "done", owner: { id: "owner-open-id-invented", name: "Robin Vale" } });
    expect(JSON.stringify(saved)).toContain("Closed by Maya for Robin Vale.");
  });

  it("claimed by someone else: taken over into Jo's name and done, and says who had it", async () => {
    const id = await task();
    const store = createClaudeCustomerTasksStore(db);
    await store.claimTask(id, { id: "8", name: "Sam Lee" });
    const tools = await createMayaTools(db, ask("Jo Park"), { nowMs: () => NOW });
    const result = await tools.run("complete_task", { taskId: id, forPerson: "me" });
    expect(result.output).toMatchObject({ closedFor: "Jo Park", tookOverFrom: "Sam Lee" });
    const [joRow]: any = await pool.query("SELECT id FROM agents WHERE name = 'Jo Park'");
    expect(await store.get(id)).toMatchObject({ status: "done", owner: { id: String(joRow[0].id), name: "Jo Park" } });
  });
});
