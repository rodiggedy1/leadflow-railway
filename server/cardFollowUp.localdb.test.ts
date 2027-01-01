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

import { bookings, opsChatMessages } from "../drizzle/schema";
import type { MayaClient, MayaToolRunner } from "./maya/chat";
import { cardsToLookAt, forgetLooks, lookIsDue, seenOnCard } from "./maya/cardFollowUp";
import { cardsNeverPickedUp, cardsToFollowThrough, followThroughCard, forgetNeverPickedUp, followThroughNewCards, lookAgain, notFromHere, FINISH_CARD_TOOL, type FollowThroughDeps } from "./maya/followThrough";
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
async function workedTask(phone: string, items = [{ title: "Move Friday", evidenceQuote: "Can we move Friday?" }], finish: Record<string, unknown> = {}, sameSession?: number): Promise<{ id: number; sessionId: number }> {
  const [session]: any = sameSession ? [{ insertId: sameSession }] : await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 62 * MIN;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `LA-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items } } as any, `look:${stamp}:${Math.random()}`))!);
  await worked(id, { outcome: "needs_you", summary: "OK to text Dana?", ...finish });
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

let seq = 0;
const booking = async (phone: string, email: string) => { const now = new Date(), n = ++seq; await db.insert(bookings).values({ publicBookingNumber: `B-SJ${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
  commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started", customerName: "Dana Reyes", customerPhone: phone, customerEmail: email,
  serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Test St", requestedLocalDate: "2027-01-08", requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
  requestedStartAt: Date.now(), recurrence: "one-time", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: null, priceSnapshot: {}, createdAt: now, updatedAt: now } as any); };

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
    expect(Object.keys(schema.properties)).toEqual(["outcome", "summary", "only_ok_left", "message", "done_items", "waiting_for", "check_back", "appointment", "nothing_new", "drop_reminders", "same_job_as", "already_there"]);
    // owner-2027-01-01: the card's appointment (optional) makes its checks land before it.
  });
});

run("an AI teammate comes back to its card, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["gmail_thread_meta", "gmail_sent_log", "bookings", "ops_chat_messages", "conversation_sessions", "instinct_conversation_pauses", "lead_call_attempts"]) await pool.query(`DELETE FROM ${table}`);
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

  // ── Corrections, owner-approved 2026-12-30 ──
  const callEnded = (cardId: number, minutes: number) => db.insert(opsChatMessages).values({ channel: "command", authorName: "Maya", authorRole: "agent", body: "I called Dana but nobody picked up.", threadParentId: cardId,
    createdAt: ago(minutes), metadata: JSON.stringify({ agentCall: { phone: "+13025550220", outcome: "no_answer" } }) } as any);
  const age = (cardId: number, minutes: number) => pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE threadParentId = ? AND createdAt > ?", [ago(minutes), cardId, ago(minutes)]);

  it("an AI's own calls can never keep a card going: two looks, then nothing until a customer or coworker does something", async () => {
    const { id, sessionId } = await workedTask("+13025550220");
    for (const [left, minutes] of [[2, 8], [1, 7]]) {
      await age(id, 30); await callEnded(id, minutes!); forgetLooks();
      script.push(toolUse("finish_card", { outcome: "needs_you", summary: "No answer.", nothing_new: true }));
      expect(await look(id), `look with ${left} left`).toBe("checked");
    }
    expect(asked[0]).not.toContain("LAST LOOK FOR NOW");
    expect(asked[1]).toContain("LAST LOOK FOR NOW");
    for (let i = 0; i < 3; i++) { await age(id, 30); await callEnded(id, 6 - i); forgetLooks(); expect(await look(id)).toBe("nothing"); }
    expect(aiCalls).toBe(2);
    await texted(sessionId, "Sorry I missed you, call me at 5", 3.5);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Call at 5.", message: "Dana wants a call at 5." }));
    expect(await look(id)).toBe("needs_you");
    // The calls it wasn't woken for are told now: nothing was thrown away.
    expect(asked[2]).toContain("Maya's call ended");
    expect(asked[2]).toContain("call me at 5");
  });

  it("a step the AI adds while it looks never wakes it again", async () => {
    const { id, sessionId } = await workedTask("+13025550221");
    await texted(sessionId, "Also the oven please", 5);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Oven noted.", message: "Oven noted." }));
    const [due] = await cardsToLookAt(db, Date.now());
    const adding = lookAgain(db, deps, due!);
    await adding;
    const task = JSON.parse((await row(id)).metadata);
    task.task.items.push({ id: `maya-0123456789-${Date.now()}-1`, title: "Add the oven", evidenceQuote: task.task.sourceText, completedBy: null, completedAt: null });
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(task), id]);
    expect(await cardsToLookAt(db, Date.now() + 60 * MIN)).toEqual([]);
  });

  it("the same automatic reply wakes nobody; the customer's own words do", async () => {
    const { id, sessionId } = await workedTask("+13025550222");
    const auto = "Thanks for reaching out! We are closed and will reply soon.";
    const history = (minutes: number, last: string) => JSON.stringify([{ role: "user", content: auto, ts: Date.now() - 300 * MIN }, { role: "assistant", content: "Hi Dana, is Friday ok?", ts: Date.now() - minutes * MIN - 5_000 }, { role: "user", content: last, ts: Date.now() - minutes * MIN }]);
    await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE id = ?", [history(6, auto), sessionId]);
    expect(await cardsToLookAt(db, Date.now())).toEqual([]);
    await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE id = ?", [history(6, "Friday works"), sessionId]); forgetLooks();
    expect((await cardsToLookAt(db, Date.now())).map((due) => due.card.id)).toEqual([id]);
  });

  describe("emails wake a card, as texts do", () => {
    const receipt = (threadId: string, fromEmail: string, inboundText: string, minutes: number) => db.insert(opsChatMessages).values({ channel: "instinct_email_receipts", quickAction: "claude_customer_email_receipt", authorName: "Instinct", authorRole: "system",
      body: "Private", activeDedupKey: `ce-receipt:${Math.random()}`, createdAt: ago(0), metadata: JSON.stringify({ version: 1, type: "receipt", binding: { threadId, fromEmail, createdAt: Date.now() - minutes * MIN, inboundText } }) } as any);
    const meta = (threadId: string, senderEmail: string, snippet: string, minutes: number) => pool.query("REPLACE INTO gmail_thread_meta (threadId, senderEmail, snippet, lastMessageAt, messageCount) VALUES (?, ?, ?, ?, 2)", [threadId, senderEmail, snippet, Date.now() - minutes * MIN]);
    const emailCard = async (phone: string) => {
      const { id } = await workedTask(phone);
      const saved = JSON.parse((await row(id)).metadata);
      Object.assign(saved.task, { sessionId: null, customerPhone: null, email: { mailboxEmail: "office@example.test", threadId: "T-1", fromEmail: "dana@example.test", replyToEmail: "dana@example.test", recipientEmail: "office@example.test", subject: "Friday", rfcMessageId: "<x@example.test>" } });
      await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(saved), id]); forgetLooks();
      return id;
    };
    const events = async () => (await cardsToLookAt(db, Date.now())).map((due) => due.events.map((event) => event.text));
    it("the customer's next email, also when Instinct already answered it", async () => {
      await emailCard("+13025550230");
      expect(await events()).toEqual([]);
      await receipt("T-1", "Dana@example.test", "Friday is fine after all", 5);
      await meta("T-1", "office@example.test", "Great, see you Friday", 4);
      await pool.query("INSERT INTO gmail_sent_log (threadId, messageId, agentOpenId, agentName, sentAt) VALUES ('T-1', 'M-2', 'instinct', 'Instinct', ?)", [ago(4)]);
      expect(await events()).toEqual([['The customer emailed: "Friday is fine after all"']]);
    });
    it("an email Instinct didn't take, and a coworker's reply from Gmail; never an AI's own", async () => {
      await emailCard("+13025550231");
      await meta("T-1", "dana@example.test", "Any news?", 5);
      expect(await events()).toEqual([['The customer emailed: "Any news?"']]);
      await meta("T-1", "office@example.test", "We refunded you", 5);
      expect(await events()).toEqual([['Someone in the office emailed the customer: "We refunded you"']]);
      await pool.query("INSERT INTO gmail_sent_log (threadId, messageId, agentOpenId, agentName, sentAt) VALUES ('T-1', 'M-3', 'maya', 'Maya', ?)", [ago(5)]);
      expect(await events()).toEqual([]);
    });
    it("a text wakes the email card and an email wakes the text card, when a booking has both: one look for the two", async () => {
      const { id: textCard } = await workedTask("+13025550232");
      const id = await emailCard("+13025550233");
      await booking("+13025550232", "dana@example.test");
      await receipt("T-9", "dana@example.test", "One more thing", 5); forgetLooks();
      expect((await cardsToLookAt(db, Date.now())).map((due) => due.card.id)).toEqual([id]);
      await db.insert(opsChatMessages).values({ channel: "command", authorName: "Jo", authorRole: "office", body: "x" } as any);
      await pool.query("UPDATE ops_chat_messages SET quickAction = 'none' WHERE id = ?", [id]); forgetLooks();
      expect((await cardsToLookAt(db, Date.now())).map((due) => due.card.id)).toEqual([textCard]);
    });
  });

  // Owner, 2026-12-30: "stop waking up two ais for the same fucking problem."
  describe("one thing the customer says is one look, however many cards they have", () => {
    const two = async (phone: string, first: Record<string, unknown> = {}) => {
      const a = await workedTask(phone, [{ title: "Send the W-9", evidenceQuote: "W-9 please" }], first);
      return { a: a.id, b: (await workedTask(phone, undefined, { waiting_for: "customer" }, a.sessionId)).id, sessionId: a.sessionId };
    };
    const due = async (now = Date.now()) => { forgetLooks(); return (await cardsToLookAt(db, now)).map((entry) => entry.card.id); };

    it("the card that waits for the customer gets the look; the other card isn't looked at, and hears it with its next own news", async () => {
      const { a, b, sessionId } = await two("+13025550241");
      await texted(sessionId, "Thursday works, and what was the W-9 for?", 5);
      expect(await due()).toEqual([b]);
      script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Move it to Thursday.", message: "They want Thursday." }));
      expect(await look(b)).toBe("needs_you");
      expect(asked[0]).toContain("You're the only teammate looking at what this customer just said"); expect(asked[0]).toContain(`Card ${a}`); expect(asked[0]).toContain("item-1 (open) Send the W-9");
      expect(await due()).toEqual([]);
      await say(a, "Did they answer about this?", 4);
      forgetLooks(); const [next] = await cardsToLookAt(db, Date.now());
      expect(next!.card.id).toBe(a); expect(next!.events.map((event) => event.text).join(" ")).toContain("Thursday works");
    });

    it("also when that look closed the card, and when the text made a new card of its own", async () => {
      const { a, b, sessionId } = await two("+13025550242");
      await texted(sessionId, "Thursday works", 5);
      script.push(toolUse("finish_card", { outcome: "handled", summary: "Moved.", message: "Moved.", done_items: ["item-1"] }));
      expect(await look(b)).toBe("handled"); expect((await store().get(b))!.status).toBe("done");
      expect(await due()).toEqual([]);
      // A later text is new again, for the one card left.
      await texted(sessionId, "Do you still need my address?", -10);
      expect(await due(Date.now() + 20 * MIN)).toEqual([a]);
      // Picked up as a new card after that text: whoever picked it up read it.
      const newer = await workedTask("+13025550242", undefined, {}, sessionId);
      await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE threadParentId = ?", [new Date(Date.now() + 11 * MIN), newer.id]);
      expect(await due(Date.now() + 20 * MIN)).toEqual([]);
    });

    it("a cleaner's phone writes about other customers: each card is looked at, as before", async () => {
      const { a, b, sessionId } = await two("+13025550243");
      await pool.query("INSERT INTO cleaner_profiles (name, phone, language, isActive) VALUES ('Team One', '(302) 555-0243', 'en', 1)");
      await texted(sessionId, "Done with the second house", 5);
      expect((await due()).sort()).toEqual([a, b].sort());
      await pool.query("DELETE FROM cleaner_profiles");
    });

    it("the card waits for a person: a text Instinct already answered wakes nobody; one that may settle it does", async () => {
      const { id, sessionId } = await workedTask("+13025550244", undefined, { waiting_for: "staff" });
      const talk = (text: string, reply: string | null) => pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = NOW() WHERE id = ?",
        [JSON.stringify([{ role: "user", content: text, ts: Date.now() - 6 * MIN }, ...(reply ? [{ role: "assistant", content: reply, ts: Date.now() - 5 * MIN }] : [])]), sessionId]);
      await talk("What time does the team come?", "Between 9 and 10!"); expect(await due()).toEqual([]);
      await talk("What time does the team come?", null); expect(await due()).toEqual([id]);
      await talk("Never mind, my sister did it", "Got it!"); expect(await due()).toEqual([id]);
    });

    it("from here, a money step or something still true can't be ticked on their other card", async () => {
      const { id } = await workedTask("+13025550245", [{ title: "Refund the fridge", evidenceQuote: "refund" }, { title: "Send the W-9", evidenceQuote: "W-9" }]);
      expect(await notFromHere(db, id, "item-1")).toContain("money decision"); expect(await notFromHere(db, id, null)).toContain("money decision");
      expect(await notFromHere(db, id, "item-2")).toBeNull(); expect(await notFromHere(db, 999_999, null)).toBeNull();
    });
  });

  it("a card nobody ever picked up gets its teammate, once, told that it isn't new; a person's card and a finished one don't", async () => {
    forgetNeverPickedUp();
    const make = async (phone: string) => {
      const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, 'Dana Reyes', '[]')", [phone]);
      const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone, sourceMessageId: `NP-${Math.random()}`,
        sourceText: "You said someone would call me about the oven", receivedAt: Date.now() - 9_000 * MIN, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "Let me check!", task: { title: "Call about the oven", items: [{ title: "Call about the oven", evidenceQuote: "call me about the oven" }] } } as any, `np:${Math.random()}`))!);
      await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [ago(9_000), id]);
      return id;
    };
    const lost = await make("+13025550240"), theirs = await make("+13025550241");
    await store().claimTask(theirs, { id: "staff-7", name: "Jo Park" });
    expect((await cardsNeverPickedUp(db, Date.now())).map((card) => card.id)).toEqual([lost]);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Nobody called Dana.", message: "@Jo Park nobody called Dana about the oven yet." }));
    expect(await followThroughNewCards(db, deps, Date.now())).toBe(1);
    await vi.waitFor(async () => { expect((await thread(lost)).at(-1)?.body).toContain("nobody called Dana"); }, { timeout: 8000 });
    expect(asked[0]).toContain("This card is not new");
    expect(asked[0]).not.toContain("A new card came in");
    expect(await cardsNeverPickedUp(db, Date.now())).toEqual([]);
    expect((await store().get(lost))!.status).not.toBe("done");
  });
});
