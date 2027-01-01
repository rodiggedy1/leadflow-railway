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
import { cardsToLookAt, cardThreadNote, forgetLooks, nextCleaningAt } from "./maya/cardFollowUp";
import { cardsToFollowThrough, closeAfterApprovedText, followThroughCard, lookAgain, type FollowThroughDeps } from "./maya/followThrough";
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
  tools: async (message: any, teammate: any) => createMayaTools(db, message, { teammate, continueAfterCall: vi.fn(), post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) } } as never),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as MayaDeps & FollowThroughDeps;

const store = () => createClaudeCustomerTasksStore(db as never);
const row = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const say = async (cardId: number, body: string, authorName = "Jo Park") => { const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName, authorRole: "office", body, threadParentId: cardId } as any); return Number(result.insertId); };

async function worked(id: number, how: Record<string, unknown> = {}) {
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(Date.now() - 120_000), id]);
  script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Waiting for the answer.", message: "I'll check back.", ...how }));
  await followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((card) => card.id === id)!, deps);
  asked.length = 0;
}
async function task(phone: string, steps = ["Move Friday"], how: Record<string, unknown> = {}): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 180_000;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `LA-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items: steps.map((title) => ({ title, evidenceQuote: "Can we move Friday?" })) } } as any, `rem:${stamp}:${Math.random()}`))!);
  await worked(id, how);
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
    script.length = 0; asked.length = 0; forgetLooks();
  });
  const DAY = 86_400_000;
  const openSteps = async (id: number) => (await store().get(id))!.items.filter((item) => !item.completedBy).map((item) => item.id);
  const lastOf = async (id: number) => { const last = (await thread(id)).at(-1); return { ...last, meta: JSON.parse(last.metadata ?? "{}") }; };
  /** The teammate's tools while they answer this message in the card's thread. */
  const toolsFor = async (cardId: number, messageId: number) => createMayaTools(db, { ...(await row(messageId)), threadParentId: cardId } as never, { teammate: handoffTeammate("Maya")! } as never);

  it("\"I handled it\" on a card with several steps ticks only what was covered, and never the money", async () => {
    const id = await task("+13025550311", ["Move Friday", "Refund the oven clean", "Add the gate code"]);
    const general = await toolsFor(id, await say(id, "I handled it"));
    expect((await general.run("complete_task", { taskId: id, forPerson: "me" })).output).toMatchObject({ error: expect.stringContaining("several open steps") });
    expect(await openSteps(id)).toEqual(["item-1", "item-2", "item-3"]);
    // One step named: that one, in their name; the task isn't taken from anyone.
    const part = await general.run("complete_task", { taskId: id, forPerson: "me", items: ["item-3"] });
    expect(part.output).toMatchObject({ ticked: [{ id: "item-3" }], stillOpen: [{ id: "item-1" }, { id: "item-2" }] });
    expect((await store().get(id))!.items[2]!.completedBy?.name).toBe("Jo Park");
    // All of it, but not a word about the refund.
    const all = await general.run("complete_task", { taskId: id, forPerson: "me", whole_card: true });
    expect(all.action).toMatchObject({ ok: true, moneyAsked: true });
    expect(JSON.stringify(all.output)).toContain("What was decided");
    expect(await openSteps(id)).toEqual(["item-2"]);
    expect((await store().get(id))!.status).not.toBe("done");
    // The same words again don't do it either; the answer to the question does.
    expect((await general.run("complete_task", { taskId: id, forPerson: "me", whole_card: true })).action?.moneyAsked).toBe(true);
    await db.insert(opsChatMessages).values({ channel: "command", authorName: "Maya", authorRole: "agent", body: "Was the refund settled too?", threadParentId: id, metadata: JSON.stringify({ mayaActions: [all.action] }) } as any);
    const answered = await toolsFor(id, await say(id, "yes that's settled"));
    expect((await answered.run("complete_task", { taskId: id, forPerson: "me" })).action?.summary).toContain("done for Jo Park");
    expect((await store().get(id))!.status).toBe("done");
  });

  it("said with what was decided, the money step closes too; a declined payment card needs that as well", async () => {
    const id = await task("+13025550312", ["Refund the oven clean"]);
    expect((await (await toolsFor(id, await say(id, "handled, I refunded her"))).run("complete_task", { taskId: id, forPerson: "me" })).action?.summary).toContain("done for Jo Park");
    const card = await boardCard("payment_recovery");
    expect((await (await toolsFor(card, await say(card, "I handled it"))).run("complete_task", { taskId: card, forPerson: "me" })).action?.moneyAsked).toBe(true);
    expect(readBoardCardState((await row(card)).metadata).doneBy).toBeNull();
    await (await toolsFor(card, await say(card, "she paid with a new card"))).run("complete_task", { taskId: card, forPerson: "me" });
    expect(readBoardCardState((await row(card)).metadata).doneBy).toBe("Jo Park");
  });

  it("coming back after \"I handled it\", the AI can't settle the money itself, but it can from what the customer did", async () => {
    const id = await task("+13025550313", ["Refund the oven clean"]);
    const old = new Date(Date.now() - 10 * 60_000);
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [old, await say(id, "handled that one")]);
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE threadParentId = ? AND authorName = 'Maya'", [new Date(Date.now() - 20 * 60_000), id]);
    const [due] = await cardsToLookAt(db, Date.now());
    expect(due!.events.map((event) => event.from)).toEqual(["person"]);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Jo handled it.", done_items: ["item-1"], message: "Closed." }), said("Was the refund sent, @Jo Park?"));
    await lookAgain(db, deps, due!);
    expect(await openSteps(id)).toEqual(["item-1"]);
    expect(await lastOf(id)).toMatchObject({ body: "Was the refund sent, @Jo Park?", meta: { agentFollowThrough: { state: "needs_you", waitingFor: { for: "staff" } } } });
  });

  it("waiting for the customer: a check is set by how soon their cleaning is, and shown on the card", async () => {
    const phone = "+13025550314", soon = new Date(Date.now() + 6 * DAY).toISOString().slice(0, 10);
    await pool.query("DELETE FROM leadflow_jobs WHERE customerPhone = ?", [phone]);
    await pool.query("INSERT INTO leadflow_jobs (origin, bookingId, jobDate, serviceDateTime, customerName, customerPhone, bookingStatus) VALUES ('native', 991314, ?, ?, 'Dana Reyes', ?, 'assigned')", [soon, `${soon}T10:00:00`, phone]);
    expect(await nextCleaningAt(db, phone, Date.now())).toBeGreaterThan(Date.now() + 4 * DAY);
    const id = await task(phone, ["Move Friday"], { waiting_for: "customer" });
    const { meta, id: messageId } = await lastOf(id);
    const [timer] = meta.agentTimers;
    expect(timer).toMatchObject({ waitFor: "customer", status: "waiting", check: "See whether the customer answered" });
    expect(timer.dueAt - Date.now()).toBeGreaterThan(1.9 * DAY); expect(timer.dueAt - Date.now()).toBeLessThan(2.7 * DAY);
    expect(meta.agentFollowThrough.waitingFor).toEqual({ for: "customer", until: timer.dueAt });

    // It's up: told what was sent already. Still nothing: the next one is set; the old one never doubles it.
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "No answer.", waiting_for: "customer", message: "@Jo Park no answer yet." }));
    expect(await fireTimer(db, messageId, timer.id, timer.dueAt + 1, timerWake(db, deps))).toBe("fired");
    expect(systems()[0]).toContain("First see whether they answered anywhere");
    const again = await lastOf(id);
    expect(again.meta.agentTimers).toHaveLength(1);
    expect(again.meta.agentFollowThrough.look.reminder).toBe(true);

    // The card is closed by a person: the check goes by without the AI.
    asked.length = 0;
    await store().claimTask(id, { id: "7", name: "Jo Park" }).catch(async () => store().claimTask(id, { id: "7", name: "Jo Park" }, "maya-ai"));
    await store().completeTask(id, "Done", { id: "7", name: "Jo Park" });
    expect(await fireTimer(db, again.id, again.meta.agentTimers[0].id, again.meta.agentTimers[0].dueAt + 1, timerWake(db, deps))).toBe("fired");
    expect(asked).toHaveLength(0);
  });

  it("the customer answered: that check goes, and the card can close", async () => {
    const id = await task("+13025550315", ["Move Friday"], { waiting_for: "customer" });
    const first = await lastOf(id);
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(Date.now() - 20 * 60_000), first.id]);
    await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE leadPhone = ?", [JSON.stringify([{ role: "user", content: "Friday works after all", ts: Date.now() - 5 * 60_000 }]), "+13025550315"]);
    const [due] = await cardsToLookAt(db, Date.now());
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Friday stays.", done_items: ["item-1"], message: "Dana says Friday works." }));
    expect(await lookAgain(db, deps, due!)).toBe("handled");
    expect((await store().get(id))!.status).toBe("done");
    expect(JSON.parse((await row(first.id)).metadata).agentTimers[0].status).toBe("cancelled");
  });

  it("checks that keep finding nothing come further apart, except when a person asked", async () => {
    const id = await boardCard("low_rating");
    const setsOne = async (fire: () => Promise<unknown>) => {
      script.push(toolUse("set_timer", { check: "Look again at Dana", inMinutes: 30 }), toolUse("finish_card", { outcome: "needs_you", summary: "No answer.", message: "Nothing yet." }));
      await fire();
      const last = await lastOf(id), timer = last.meta.agentTimers[0];
      return { minutes: Math.round((timer.dueAt - timer.setAt) / 60_000), fire: () => fireTimer(db, last.id, timer.id, timer.dueAt + 1, timerWake(db, deps)) };
    };
    let next = await setsOne((await reminder(id)).fire);
    const minutes = [next.minutes];
    for (let step = 0; step < 4; step += 1) { next = await setsOne(next.fire); minutes.push(next.minutes); }
    expect(minutes).toEqual([30, 30, 120, 1440, 4320]);
  });

  it("an OK'd text that asks the customer something: the card waits for their answer; an open refund still needs a person", async () => {
    const sent = (text: string) => [{ tool: "text_customer", ok: true, summary: "Texted Dana", sent: text }];
    const by = (id: number) => ({ threadParentId: id, authorName: "Jo Park", authorRole: "office" as const, body: "ok send it" });
    const id = await task("+13025550316", ["Move Friday"], { waiting_for: "approval" });
    expect((await lastOf(id)).meta.agentFollowThrough.waitingFor).toEqual({ for: "approval" });
    expect(await closeAfterApprovedText(db, by(id), { name: "Maya" }, sent("Does 2 PM work?"), deps)).toBe("left");
    expect((await lastOf(id)).meta).toMatchObject({ agentTimers: [{ waitFor: "customer" }], agentFollowThrough: { waitingFor: { for: "customer" } } });

    const money = await task("+13025550317", ["Refund the oven clean"], { only_ok_left: true });
    expect(await closeAfterApprovedText(db, by(money), { name: "Maya" }, sent("Sorry about the oven!"), deps)).toBe("left");
    expect((await lastOf(money)).meta.agentFollowThrough).toMatchObject({ waitingFor: { for: "staff" }, summary: expect.stringContaining("Refund the oven clean") });
    expect((await store().get(money))!.status).not.toBe("done");
    const settled = await task("+13025550318", ["Refund the oven clean"], { only_ok_left: true });
    expect(await closeAfterApprovedText(db, by(settled), { name: "Maya" }, sent("We've refunded $40 for the oven."), deps)).toBe("closed");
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
    // Owner-approved 2027-01-01: a check that finds nothing new posts nothing; it is counted on the reminder's message.
    expect((await thread(id)).some((message: { body: string }) => message.body === "@Jo Park still no answer.")).toBe(false);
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
