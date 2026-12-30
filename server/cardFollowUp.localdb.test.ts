// Look again (owner-approved 2026-12-30, fix 1) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database. The AI is scripted; texts are test doubles: nothing leaves this machine. Invented data.
//  - Something new on an open card wakes the same teammate, who ticks, closes, or says what is left now.
//  - Nothing new: no AI call. Nothing closes by age. A card a person has is only closed by them.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import type { MayaClient, MayaToolRunner } from "./maya/chat";
import { cardsToLookAt, forgetLooks, lookIsDue, seenOnCard } from "./maya/cardFollowUp";
import { cardsToFollowThrough, followThroughCard, followThroughNewCards, lookAgain, FINISH_CARD_TOOL, type FollowThroughDeps } from "./maya/followThrough";
import { messagesWithWaitingTimers, newTimer } from "./maya/timers";
import { createTools } from "./cardFollowUpTestTools";
import { readBoardCardState } from "../shared/boardCardState";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const MIN = 60_000;

const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
const asked: string[] = [];
let aiCalls = 0;
const client: MayaClient = { create: vi.fn(async (request: any) => {
  aiCalls += 1;
  const last = request.messages[0].content;
  asked.push(typeof last === "string" ? last : last.map((block: any) => block.text ?? "").join("\n"));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const { definitions, runTool, timers } = createTools();
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async (message: any, teammate: any) => ({ definitions, run: runTool(db, teammate) as MayaToolRunner, timers: () => timers.splice(0) }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as FollowThroughDeps;

const store = () => createClaudeCustomerTasksStore(db as never);
const row = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);

/** A task card its teammate worked an hour ago and left open. */
async function workedTask(phone: string, items = [{ title: "Move Friday", evidenceQuote: "Can we move Friday?" }]): Promise<{ id: number; sessionId: number }> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 62 * MIN;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `LA-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items } } as any, `look:${stamp}:${Math.random()}`))!);
  await worked(id);
  return { id, sessionId: Number(session.insertId) };
}
async function worked(id: number, finish: Record<string, unknown> = { outcome: "needs_you", summary: "OK to text Dana?" }) {
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [ago(2), id]);
  script.push(toolUse("finish_card", { message: "Draft: want Thursday instead?", ...finish }));
  await followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((card) => card.id === id)!, deps);
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ? OR threadParentId = ?", [ago(60), id, id]);
  aiCalls = 0; asked.length = 0; forgetLooks();
}
async function boardCard(quickAction: string, metadata: Record<string, unknown> = {}): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`, quickAction, metadata: JSON.stringify(metadata), createdAt: ago(2) } as any);
  await worked(Number(result.insertId));
  return Number(result.insertId);
}
const texted = (sessionId: number, text: string, minutes: number, role = "user") => pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = NOW() WHERE id = ?",
  [JSON.stringify([{ role, content: text, ts: Date.now() - minutes * MIN }]), sessionId]);
const say = (cardId: number, body: string, minutes: number, authorName = "Jo Park", authorRole = "agent") =>
  db.insert(opsChatMessages).values({ channel: "command", authorName, authorRole, body, threadParentId: cardId, createdAt: ago(minutes) } as any);
const look = async (cardId: number) => { const due = (await cardsToLookAt(db, Date.now())).find((entry) => entry.card.id === cardId); return due ? lookAgain(db, deps, due) : "nothing"; };

describe("when a look is due", () => {
  it("waits for a quiet moment, but never longer than fifteen minutes", () => {
    const now = 1_000 * MIN, at = (minutes: number) => ({ at: now - minutes * MIN, text: "" });
    expect(lookIsDue([], now)).toBe(false);
    expect(lookIsDue([at(1)], now)).toBe(false);
    expect(lookIsDue([at(4)], now)).toBe(true);
    expect(lookIsDue([at(8), at(1)], now)).toBe(false);
    expect(lookIsDue([at(16), at(1)], now)).toBe(true);
  });
  it("a look cut off is tried once more, then left until something newer comes in", () => {
    const now = 1_000 * MIN;
    const thread = (agentLook: Record<string, unknown> | null, state = "needs_you") => [{ id: 5, cardId: 1, authorName: "Maya", authorRole: "agent", body: "", at: 100, metadata: JSON.stringify({ agentFollowThrough: { cardId: 1, state }, ...(agentLook ? { agentLook } : {}) }) }];
    expect(seenOnCard(thread(null, "working"), now)).toBeNull();
    expect(seenOnCard(thread(null), now)).toMatchObject({ anchorId: 5, seen: 100, tries: 0, retry: false });
    expect(seenOnCard(thread({ at: now - 2 * MIN, seen: 100, upTo: 500, tries: 1 }), now)).toBeNull();
    expect(seenOnCard(thread({ at: now - 20 * MIN, seen: 100, upTo: 500, tries: 1 }), now)).toMatchObject({ seen: 100, tries: 1, retry: true });
    expect(seenOnCard(thread({ at: now - 20 * MIN, seen: 100, upTo: 500, tries: 2 }), now)).toMatchObject({ seen: 500, tries: 0, retry: false });
  });
  it("finish_card keeps what it asked for; the two extra answers are optional", () => {
    const schema = FINISH_CARD_TOOL.input_schema as any;
    expect(schema.required).toEqual(["outcome", "summary"]);
    expect(Object.keys(schema.properties)).toEqual(["outcome", "summary", "only_ok_left", "message", "done_items", "nothing_new", "drop_reminders", "same_job_as", "also_needed"]);
  });
});

run("an AI teammate comes back to its card, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "conversation_sessions", "instinct_conversation_pauses", "lead_call_attempts"]) await pool.query(`DELETE FROM ${table}`);
    script.length = 0; aiCalls = 0; asked.length = 0; timers.length = 0; forgetLooks(); vi.mocked(deps.broadcast).mockClear();
  });

  it("nothing new: no look and no AI call, however old the card is", async () => {
    const { id } = await workedTask("+13025550201");
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ? OR threadParentId = ?", [ago(20 * 24 * 60), id, id]);
    expect(await cardsToLookAt(db, Date.now())).toEqual([]);
    expect(await followThroughNewCards(db, deps, Date.now())).toBe(0);
    expect(aiCalls).toBe(0);
    expect((await store().get(id))!.status).not.toBe("done");
  });

  it("the customer texted that it's settled: the steps are ticked, the card closes, and the message says why", async () => {
    const { id, sessionId } = await workedTask("+13025550202");
    await texted(sessionId, "Never mind, Friday is fine!", 5);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Dana is keeping Friday.", done_items: ["item-1"], message: "Dana texted that Friday is fine after all, so nothing is left." }));
    expect(await look(id)).toBe("handled");
    expect(asked[0]).toContain('The customer texted: "Never mind, Friday is fine!"');
    expect(await store().get(id)).toMatchObject({ status: "done", completedBy: { id: "maya-ai" } });
    const last = (await thread(id)).at(-1);
    expect(last).toMatchObject({ authorName: "Maya", body: "Dana texted that Friday is fine after all, so nothing is left." });
    expect(JSON.parse(last.metadata).agentFollowThrough).toMatchObject({ cardId: id, state: "handled", summary: "Dana is keeping Friday." });
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  it("still something left: the new message replaces the old draft, once, and the same text never starts another look", async () => {
    const { id, sessionId } = await workedTask("+13025550203");
    await texted(sessionId, "Thursday doesn't work, Monday?", 5);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "OK to offer Monday?", only_ok_left: true, message: "@Jo Park Thursday is out. OK to text: Monday at 9?" }));
    expect(await look(id)).toBe("needs_you");
    expect(await look(id)).toBe("nothing");
    expect(aiCalls).toBe(1);
    // The OK for the new draft closes the card, although the first draft was never OK'd.
    const { closeAfterApprovedText } = await import("./maya/followThrough");
    expect(await closeAfterApprovedText(db, { authorName: "Jo Park", authorRole: "agent", threadParentId: id }, { name: "Maya" }, [{ tool: "text_customer", ok: true, summary: "Texted Dana" }], deps)).toBe("closed");
  });

  it("nothing on this card changed: nothing is posted, and it isn't looked at again", async () => {
    const { id, sessionId } = await workedTask("+13025550204");
    await texted(sessionId, "Do you clean ovens?", 5);
    const before = (await thread(id)).length;
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Still waiting for the OK.", nothing_new: true }));
    expect(await look(id)).toBe("checked");
    expect((await thread(id)).length).toBe(before);
    expect(await look(id)).toBe("nothing");
    expect(aiCalls).toBe(1);
  });

  it("our own automatic and AI texts never start a look; a coworker's text or call does", async () => {
    const { id, sessionId } = await workedTask("+13025550205");
    await texted(sessionId, "Your cleaning is tomorrow!", 5, "assistant");
    expect(await cardsToLookAt(db, Date.now())).toEqual([]);
    await pool.query("INSERT INTO instinct_conversation_pauses (phone, pausedAtMs, pausedUntilMs, source, byName, updatedAtMs) VALUES (?, ?, ?, 'quo', 'Robin Vale', ?)", ["+13025550205", Date.now() - 5 * MIN, Date.now(), Date.now()]);
    expect((await cardsToLookAt(db, Date.now()))[0]).toMatchObject({ card: { id }, events: [{ text: "Robin Vale texted the customer" }] });
    await pool.query("DELETE FROM instinct_conversation_pauses");
    await pool.query("INSERT INTO lead_call_attempts (callKey, source, leadPhone, direction, agentName, startedAtMs, durationSec, outcome, createdAtMs, updatedAtMs) VALUES ('C-1', 'quo', '3025550205', 'outgoing', 'Robin Vale', ?, 60, 'answered', ?, ?)", [Date.now() - 6 * MIN, Date.now(), Date.now()]);
    expect((await cardsToLookAt(db, Date.now()))[0]?.events[0]?.text).toMatch(/^Robin Vale called the customer/);
  });

  it("a staff message in the thread nobody answered starts a look; one a teammate answered doesn't", async () => {
    const id = await boardCard("low_rating");
    await say(id, "I spoke to them, all good now", 5);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Jo Park spoke to them.", message: "Jo Park spoke to them and it's sorted." }));
    expect((await cardsToLookAt(db, Date.now()))[0]?.events[0]?.text).toBe('Jo Park wrote in the card\'s thread: "I spoke to them, all good now"');
    expect(await look(id)).toBe("handled");
    expect(readBoardCardState((await row(id)).metadata).doneBy).toBe("Marcus");
    const answered = await boardCard("low_rating");
    await say(answered, "what did they say?", 6);
    await say(answered, "They were unhappy about the oven.", 5, "Marcus");
    expect(await look(answered)).toBe("nothing");
  });

  it("a card a person has: the steps are ticked, the person is asked, and only they close it", async () => {
    const { id, sessionId } = await workedTask("+13025550206");
    const task = (await store().get(id))!;
    if (task.owner) await store().claimTask(id, { id: "staff-7", name: "Jo Park" }, task.owner.id); else await store().claimTask(id, { id: "staff-7", name: "Jo Park" });
    await texted(sessionId, "Friday is fine!", 5);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Dana is keeping Friday. OK to close?", done_items: ["item-1"], message: "@Jo Park Dana is keeping Friday. Close it?" }));
    expect(await look(id)).toBe("needs_you");
    expect(asked[0]).toContain("Jo Park HAS THIS CARD");
    expect(await store().get(id)).toMatchObject({ status: "claimed", owner: { id: "staff-7" }, items: [{ completedBy: { id: "maya-ai" } }] });
    // Their other tools work as usual on it; the task is never taken from the person.
    await texted(sessionId, "And use the side door", 4);
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE threadParentId = ?", [ago(30), id]);
    script.push(toolUse("look_up"), toolUse("finish_card", { outcome: "needs_you", summary: "Side door noted.", message: "Side door." }));
    await look(id);
    expect((await store().get(id))!.owner).toMatchObject({ id: "staff-7" });
    const last = JSON.parse((await thread(id)).at(-1).metadata);
    expect((last.mayaActions ?? []).filter((action: any) => !action.ok)).toEqual([]);
  });

  it("handled while a step is left out keeps the card open", async () => {
    const { id, sessionId } = await workedTask("+13025550207", [{ title: "Move Friday", evidenceQuote: "Can we move Friday?" }, { title: "Refund", evidenceQuote: "Can we move Friday?" }]);
    await texted(sessionId, "Friday is fine!", 5);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Done.", done_items: ["item-1"], message: "All done." }), said("The refund is still open."));
    expect(await look(id)).toBe("needs_you");
    expect(await store().get(id)).toMatchObject({ status: "claimed", items: [{ completedBy: { id: "maya-ai" } }, { completedBy: null }] });
  });

  it("a waiting reminder keeps the card open, unless the teammate says it isn't needed anymore", async () => {
    const make = async () => {
      const id = await boardCard("low_rating");
      const timer = newTimer({ dueAt: Date.now() + 600 * MIN, check: "Did they answer the offer?", requester: "System", requestId: id, setAt: Date.now(), sequence: 1 });
      const [first] = await thread(id);
      await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ ...JSON.parse((await row(first.id)).metadata), agentTimers: [timer] }), first.id]);
      await say(id, "They took the offer", 5);
      return { id, timer, first };
    };
    const kept = await make();
    script.push(toolUse("finish_card", { outcome: "handled", summary: "They took it.", message: "They took the offer." }));
    await look(kept.id);
    expect(readBoardCardState((await row(kept.id)).metadata).doneBy).toBeNull();
    // The look is noted on the same message, and the reminder is still found when it comes up.
    expect((await messagesWithWaitingTimers(db, Date.now())).map((message) => message.id)).toContain(kept.first.id);
    const dropped = await make();
    script.push(toolUse("finish_card", { outcome: "handled", summary: "They took it.", message: "They took the offer.", drop_reminders: [dropped.timer.id] }));
    await look(dropped.id);
    expect(readBoardCardState((await row(dropped.id)).metadata).doneBy).toBe("Marcus");
    expect(JSON.parse((await row(dropped.first.id)).metadata).agentTimers[0]).toMatchObject({ status: "cancelled", by: "Marcus" });
  });

  it("two servers at the same moment: one look", async () => {
    const { id, sessionId } = await workedTask("+13025550208");
    await texted(sessionId, "Friday is fine!", 5);
    const [due] = await cardsToLookAt(db, Date.now());
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Keeping Friday.", done_items: ["item-1"], message: "Keeping Friday." }));
    const results = await Promise.all([lookAgain(db, deps, due!), lookAgain(db, deps, due!)]);
    expect(results.sort()).toEqual(["handled", "taken"]);
    expect(aiCalls).toBe(1);
    expect((await store().get(id))!.status).toBe("done");
  });

  it("the AI fails: nothing is posted, the card stays as it was, and it is tried once more", async () => {
    const { id, sessionId } = await workedTask("+13025550209");
    await texted(sessionId, "Friday is fine!", 5);
    const before = (await thread(id)).length;
    expect(await look(id)).toBe("failed");
    expect((await thread(id)).length).toBe(before);
    expect(await look(id)).toBe("nothing");
    const later = Date.now() + 16 * MIN;
    const [again] = await cardsToLookAt(db, later);
    expect(again).toMatchObject({ retry: true, tries: 1 });
  });

  it("a reminder set in a look is saved on its message; closed and same-day cards are never looked at", async () => {
    const id = await boardCard("low_rating");
    await say(id, "Check on them tomorrow", 5);
    script.push(toolUse("set_timer", { check: "Did they answer?" }), toolUse("finish_card", { outcome: "needs_you", summary: "Checking tomorrow.", message: "I'll check tomorrow." }));
    expect(await look(id)).toBe("needs_you");
    expect(JSON.parse((await thread(id)).at(-1).metadata).agentTimers).toHaveLength(1);
    const sameDay = await boardCard("noshow_alert");
    await say(sameDay, "They're there now", 5);
    expect(await look(sameDay)).toBe("nothing");
    const closed = await boardCard("low_rating");
    await say(closed, "Sorted", 5);
    await pool.query("UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.boardCard', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify({ claimedBy: null, claimedAt: null, doneBy: "Jo Park", doneAt: 1, note: null, v: 1 }), closed]);
    expect(await look(closed)).toBe("nothing");
  });

  it("the every-minute check: a new card goes first, a look after it", async () => {
    const { id, sessionId } = await workedTask("+13025550210");
    await texted(sessionId, "Friday is fine!", 5);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Keeping Friday.", done_items: ["item-1"], message: "Keeping Friday." }));
    expect(await followThroughNewCards(db, deps, Date.now())).toBe(1);
    await vi.waitFor(async () => { expect((await store().get(id))!.status).toBe("done"); }, { timeout: 8000 });
  });
});
