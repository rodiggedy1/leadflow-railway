// Finish after a reminder or a staff reply (owner-approved 2026-12-30, fix 2) on a REAL local TiDB. Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database. The AI is scripted; nothing leaves this machine. Invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./openphone", () => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import { answerAsMaya, type MayaClient, type MayaDeps } from "./maya/chat";
import { personToTell } from "./maya/askPeople";
import { cardThreadNote } from "./maya/cardFollowUp";
import { cardsToFollowThrough, followThroughCard, type FollowThroughDeps } from "./maya/followThrough";
import { handoffTeammate } from "./maya/handoffs";
import { timerTeammate, timerWake } from "./maya/live";
import { fireTimer, newTimer } from "./maya/timers";
import { createMayaTools } from "./maya/tools";
import { startAgentCall } from "./maya/calls";
import { readBoardCardState } from "../shared/boardCardState";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;

const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
const asked: any[] = [];
const client: MayaClient = { create: vi.fn(async (request: any) => {
  asked.push(request);
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const systems = () => asked.map((request) => JSON.stringify(request.system) + JSON.stringify(request.messages));
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async (message: any, teammate: any) => createMayaTools(db, message, { teammate, post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) } } as never),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as MayaDeps & FollowThroughDeps;

const store = () => createClaudeCustomerTasksStore(db as never);
const row = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const say = async (cardId: number, body: string, authorName = "Jo Park") => { const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName, authorRole: "office", body, threadParentId: cardId } as any); return Number(result.insertId); };

async function worked(id: number) {
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(Date.now() - 120_000), id]);
  script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Waiting for the answer.", message: "I'll check back." }));
  await followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((card) => card.id === id)!, deps);
  asked.length = 0;
}
async function task(phone: string): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 180_000;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `LA-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items: [{ title: "Move Friday", evidenceQuote: "Can we move Friday?" }] } } as any, `rem:${stamp}:${Math.random()}`))!);
  await worked(id);
  return id;
}
async function boardCard(quickAction: string): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`, quickAction, metadata: "{}" } as any);
  await worked(Number(result.insertId));
  return Number(result.insertId);
}
/** A reminder that is due now on the teammate's message under the card. */
async function reminder(cardId: number, requestId?: number, requester = "System") {
  const [first] = await thread(cardId);
  const timer = newTimer({ dueAt: Date.now() - 1_000, check: "Did Dana answer?", requester, requestId: requestId ?? first.id, setAt: Date.now() - 60_000, sequence: 1 });
  await pool.query("UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.agentTimers', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify([timer]), first.id]);
  const status = async () => JSON.parse((await row(first.id)).metadata).agentTimers[0].status;
  return { fire: () => fireTimer(db, first.id, timer.id, Date.now(), timerWake(db, deps)), status };
}

describe("what the thread of an open card tells its teammate", () => {
  const card = (metadata: unknown, quickAction = "low_rating") => ({ id: 9, quickAction, metadata: JSON.stringify(metadata), cardStatus: "active" });
  it("only while the card is open, and never on a normal thread", () => {
    expect(cardThreadNote(card({}), "Jo Park")).toContain('complete_task with taskId 9, forPerson "Jo Park"');
    expect(cardThreadNote(card({ boardCard: { doneBy: "Jo Park", doneAt: 1, v: 1 } }), "Jo Park")).toBeNull();
    expect(cardThreadNote({ ...card({}), quickAction: null }, "Jo Park")).toBeNull();
  });
  it("a card someone else has is theirs to close", () => {
    const note = cardThreadNote(card({ boardCard: { claimedBy: "Robin Vale", claimedAt: 1, v: 1 } }), "Jo Park")!;
    expect(note).toContain("close it only when Robin Vale says so");
    expect(cardThreadNote(card({ boardCard: { claimedBy: "Jo Park", claimedAt: 1, v: 1 } }), "Jo Park")).not.toContain("only when");
  });
  it("a teammate other than Maya in Command Chat is still not the one a normal chat timer wakes", () => {
    expect(timerTeammate({ channel: "command", authorName: "Marcus" })).toBeNull();
    expect(handoffTeammate("Marcus")?.name).toBe("Marcus");
  });
});

run("reminders and staff replies on cards, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "conversation_sessions", "agents"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive, lastSeenAt) VALUES ('Jo Park', 'jo@example.invalid', 'x', 1, NOW()), ('Robin Vale', 'robin@example.invalid', 'x', 1, NULL)");
    script.length = 0; asked.length = 0;
  });

  it("a reminder can end with the card closed", async () => {
    const id = await task("+13025550301");
    const due = await reminder(id);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Dana said Friday stays.", done_items: ["item-1"], message: "Dana answered: Friday stays." }));
    expect(await due.fire()).toBe("fired");
    expect(systems()[0]).toContain("Your reminder is up");
    expect(systems()[0]).not.toContain("@Instinct");
    expect((await store().get(id))!.status).toBe("done");
    expect(await due.status()).toBe("done");
  });

  it("a reminder set by a teammate other than Maya on a Command Chat card runs", async () => {
    const id = await boardCard("low_rating");
    const due = await reminder(id);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "No answer yet.", nothing_new: true, message: "@Jo Park still no answer." }));
    expect(await due.fire()).toBe("fired");
    // A reminder always reports, even when nothing changed.
    expect((await thread(id)).at(-1)).toMatchObject({ authorName: "Marcus", body: "@Jo Park still no answer." });
    expect(readBoardCardState((await row(id)).metadata).doneBy).toBeNull();
  });

  it("a reminder that fails says so and tags a person", async () => {
    const id = await boardCard("low_rating");
    const due = await reminder(id);
    expect(await due.fire()).toBe("failed");
    expect((await thread(id)).at(-1).body).toMatch(/^@Jo Park I was due to check on this now/);
  });

  it("a reminder on a card that is done by now still checks, the way it did before", async () => {
    const id = await boardCard("low_rating");
    const due = await reminder(id);
    await pool.query("UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.boardCard', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify({ doneBy: "Jo Park", doneAt: 1, v: 1 }), id]);
    script.push(said("Already sorted."));
    expect(await due.fire()).toBe("fired");
    expect((await thread(id)).at(-1).body).toBe("Already sorted.");
  });

  it("the person who asked is the one told; a card's own reminder or call goes to someone on duty", async () => {
    expect(await personToTell(db, { authorName: "Robin Vale", authorRole: "office", quickAction: null }, Date.now())).toBe("Robin Vale");
    for (const from of [{ authorName: "Instinct", authorRole: "system" }, { authorName: "Marcus", authorRole: "agent" }]) expect(await personToTell(db, from, Date.now())).toBe("Jo Park");
    const id = await boardCard("low_rating");
    let watched: Promise<unknown> = Promise.resolve();
    const card = await row(id);
    await startAgentCall(db, { ...card, id: (await thread(id))[0].id, threadParentId: id, quickAction: null, metadata: null }, handoffTeammate("Marcus")!, { phone: "+13025550302", personName: "Dana Reyes", about: "Offer", instructions: "Ask about the offer.", audience: "customer", language: "en" },
      { post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) } as never, nowMs: Date.now, byName: "Marcus", pretend: true,
        check: async () => ({ status: "no_answer", endedReason: null, summary: null, transcript: null, durationSeconds: null, recordingUrl: null }), watch: (go) => { vi.useFakeTimers({ toFake: ["setTimeout"] }); watched = go(); } });
    await vi.runOnlyPendingTimersAsync(); vi.useRealTimers(); await watched;
    expect((await thread(id)).at(-1).body).toBe("@Jo Park I called Dana Reyes but nobody picked up.");
  });

  it("\"I handled it\" closes a task and a board card in that person's name", async () => {
    const id = await task("+13025550303");
    const messageId = await say(id, "I handled it");
    script.push(toolUse("complete_task", { taskId: id, forPerson: "Jo Park", note: "Handled by phone." }), said("Closed it for you."));
    expect(await answerAsMaya(db, messageId, deps)).toBe("answered");
    expect(systems()[0]).toContain(`THIS THREAD IS ON A CARD THAT IS STILL OPEN (id ${id})`);
    expect(await store().get(id)).toMatchObject({ status: "done", completedBy: { name: "Jo Park" } });

    const card = await boardCard("low_rating");
    const tools = await createMayaTools(db, { id: 1, authorName: "Jo Park", authorRole: "office", channel: "command", threadParentId: card } as never, { teammate: handoffTeammate("Marcus")! } as never);
    expect((await tools.run("complete_task", { taskId: card })).output).toMatchObject({ error: expect.stringContaining("Say who") });
    expect((await tools.run("complete_task", { taskId: card, forPerson: "me" })).action).toMatchObject({ ok: true, summary: `Marked card #${card} done for Jo Park` });
    expect(readBoardCardState((await row(card)).metadata)).toMatchObject({ doneBy: "Jo Park" });
  });

  it("a board card someone else has isn't closed for another person, and a plain message is never a card", async () => {
    const card = await boardCard("low_rating");
    await pool.query("UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.boardCard', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify({ claimedBy: "Robin Vale", claimedAt: 1, v: 1 }), card]);
    const tools = await createMayaTools(db, { id: 1, authorName: "Jo Park", authorRole: "office", channel: "command" } as never, { teammate: handoffTeammate("Marcus")! } as never);
    expect((await tools.run("complete_task", { taskId: card, forPerson: "me" })).output).toMatchObject({ error: expect.stringContaining("Robin Vale has this card") });
    expect(readBoardCardState((await row(card)).metadata).doneBy).toBeNull();
    const plain = await say(card, "hello");
    expect((await tools.run("complete_task", { taskId: plain, forPerson: "me" })).output).toMatchObject({ error: expect.stringContaining("not found") });
  });
});
