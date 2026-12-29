// No double work with the AI teammates (owner-approved 2026-12-29) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB
// points at a local throwaway database. The AI is scripted; texts are test doubles: nothing leaves this machine. Invented data.
//  - Finished means done: board cards an AI teammate fully handled are marked done, as customer tasks already are.
//  - Your OK closes the card: once the message a person OK'd has gone out, if that was the only thing left. No extra AI call.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import { answerAsMaya, type MayaClient, type MayaToolRunner } from "./maya/chat";
import { startsFolded } from "../client/src/baseboard/cardFoldModel";
import { shouldCelebrate } from "../client/src/baseboard/doneReceiptModel";
import { cardsToFollowThrough, closeAfterApprovedText, followThroughCard, FINISH_CARD_TOOL, type FollowThroughDeps } from "./maya/followThrough";
import { askKey, CLOSED_AFTER_OK, CLOSED_WHEN_HANDLED } from "./maya/handoffs";
import { readBoardCardState } from "../shared/boardCardState";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();

const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
let aiCalls = 0;
const client: MayaClient = { create: vi.fn(async () => {
  aiCalls += 1;
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
// Test tools with the real tools' names: what they record is what the real ones record.
let textWorks = true;
const runTool: MayaToolRunner = async (name) => {
  if (name === "text_customer") return textWorks ? { output: { sent: true }, action: { tool: name, ok: true, summary: 'Texted Dana: "See you Friday!"', sent: "See you Friday!" } }
    : { output: { error: "no number" }, action: { tool: name, ok: false, summary: "Text not sent: no number" } };
  if (name === "set_timer") return { output: { saved: true }, action: { tool: name, ok: true, summary: 'Timer: check at 3:00 PM: "Did they reply?"' } };
  return { output: { ok: true }, action: { tool: name, ok: true, summary: "Looked it up" } };
};
const names = ["text_customer", "set_timer", "read_customer"].map((name) => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } }));
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async () => ({ definitions: names, run: runTool }), broadcast: vi.fn(), push: vi.fn(async () => undefined),
} as unknown as FollowThroughDeps;

async function card(quickAction: string, extra: Record<string, unknown> = {}): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`, quickAction, createdAt: new Date(NOW - 2 * 60_000), ...extra } as any);
  return Number(result.insertId);
}
async function say(cardId: number, body: string, authorName = "Jo Park"): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName, authorRole: "agent", body, threadParentId: cardId, createdAt: new Date() } as any);
  return Number(result.insertId);
}
const row = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
const board = async (id: number) => readBoardCardState((await row(id)).metadata);
const work = async (cardId: number) => ((await pool.query("SELECT metadata FROM ops_chat_messages WHERE threadParentId = ? AND metadata LIKE '%agentFollowThrough%' ORDER BY id", [cardId])) as any)[0].map((r: any) => JSON.parse(r.metadata).agentFollowThrough);
const pickUp = async (id: number) => followThroughCard(db, (await cardsToFollowThrough(db, NOW)).find((c) => c.id === id)!, deps);
/** A card whose teammate wrote a text and only needs an OK for it. */
async function waitingForOk(quickAction: string, extra: Record<string, unknown> = {}, finish: Record<string, unknown> = {}): Promise<number> {
  const id = await card(quickAction, extra);
  script.push(toolUse("finish_card", { outcome: "needs_you", summary: "OK to send?", only_ok_left: true, ...finish }), said('@Jo Park OK to text Dana "See you Friday!"?'));
  expect(await pickUp(id)).toBe("needs_you");
  return id;
}
async function task(phone: string): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now();
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `FC-${stamp}-${Math.random()}`, sourceText: "Are we on for Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Confirm Friday", items: [{ title: "Tell Dana", evidenceQuote: "Are we on for Friday?" }] } } as any, `finish:${stamp}:${Math.random()}`))!);
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), id]);
  return id;
}

describe("which cards an AI teammate can close", () => {
  it("cards with their own proof, system cards and applications are never closed on a teammate's word", () => {
    for (const kind of ["noshow_alert", "possible_noshow", "post_start_overdue", "stale_eta", "eta_call_result", "missed_call", "launch27_change", "gmail_reauth_required", "sync_mismatch", "cron_error", "new_application", "lockout_case"]) {
      expect(CLOSED_WHEN_HANDLED.has(kind), kind).toBe(false);
      expect(CLOSED_AFTER_OK.has(kind), kind).toBe(false);
    }
  });
  it("the teammate marks it when finishing (optional, so nothing else about finishing changes)", () => {
    const schema = FINISH_CARD_TOOL.input_schema as any;
    expect(schema.properties.only_ok_left.type).toBe("boolean");
    expect(schema.required).toEqual(["outcome", "summary"]);
  });
});

run("AI teammates finish cards, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { await pool.query("DELETE FROM ops_chat_messages"); script.length = 0; aiCalls = 0; textWorks = true; vi.mocked(deps.broadcast).mockClear(); });

  it("finished means done: a handled board card is marked done in the teammate's name, and nothing is deleted", async () => {
    const id = await card("review_confirmed", { metadata: JSON.stringify({ rating: 5 }) });
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Passed the praise on." }), said("Told the team."));
    expect(await pickUp(id)).toBe("handled");
    expect(await board(id)).toMatchObject({ doneBy: "Marcus", claimedBy: null, note: null });
    expect(JSON.parse((await row(id)).metadata).rating).toBe(5);
  });

  it("handled but a reminder is set, needs a person, or no answer on how it ended: stays open", async () => {
    const timer = await card("low_rating"), needs = await card("low_rating"), checked = await card("low_rating");
    script.push(toolUse("set_timer"), toolUse("finish_card", { outcome: "handled", summary: "Checking back." }), said("Checking back at 3."));
    await pickUp(timer);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Offer a free touch-up?" }), said("Your call."));
    await pickUp(needs);
    script.push(said("Looked at it."));
    await pickUp(checked);
    for (const id of [timer, needs, checked]) expect((await board(id)).doneBy).toBeNull();
  });

  it("a no check-in card stays open even when the teammate says handled: only the team arriving closes it", async () => {
    const id = await card("noshow_alert");
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Texted the team." }), said("Texted the team."));
    expect(await pickUp(id)).toBe("handled");
    expect((await board(id)).doneBy).toBeNull();
  });

  it("a person who claimed the card while the teammate worked keeps it", async () => {
    const id = await card("low_rating"), picked = (await cardsToFollowThrough(db, NOW)).find((c) => c.id === id)!;
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ boardCard: { claimedBy: "Jo Park", claimedAt: NOW, doneBy: null, doneAt: null, note: null, v: 1 } }), id]);
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Done." }), said("Done."));
    await followThroughCard(db, picked, deps);
    expect(await board(id)).toMatchObject({ claimedBy: "Jo Park", doneBy: null });
  });

  it("a second portal message handled does not bury a first one still waiting for a person", async () => {
    const id = await card("customer_portal_message");
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Refund question." }), said("They want a refund."));
    await pickUp(id);
    const later = await card("customer_portal_message", { threadParentId: id });
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Saved the gate code." }), said("Saved the gate code."));
    expect(await pickUp(later)).toBe("handled");
    expect((await board(id)).doneBy).toBeNull();
  });

  it("your OK closes the card once the text is out: no extra AI call, and the line stops saying needs you", async () => {
    const id = await waitingForOk("customer_portal_message");
    expect((await board(id)).doneBy).toBeNull();
    // The page was opened after the OK was asked for (an hour ago) and before it was given.
    await pool.query("UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.agentFollowThrough.at', ?) WHERE threadParentId = ? AND metadata LIKE '%agentFollowThrough%'", [Date.now() - 3_600_000, id]);
    const pageOpenedAt = Date.now() - 60_000;
    aiCalls = 0;
    script.push(toolUse("text_customer"), said("Sent!"));
    expect(await answerAsMaya(db, await say(id, "yes go ahead"), deps)).toBe("answered");
    expect(aiCalls).toBe(2);
    expect(await board(id)).toMatchObject({ doneBy: "Maya", note: "The message Jo Park OK'd went out." });
    // It finished now, so the board plays the done moment and then folds it, instead of showing it folded straight away.
    const finished = (await work(id))[0];
    expect(finished).toMatchObject({ state: "handled", summary: "The message Jo Park OK'd went out." });
    expect(startsFolded(finished.state, finished.at, pageOpenedAt)).toBe(false);
    expect(shouldCelebrate(finished.at, Date.now(), new Set(), `card:${id}`)).toBe(true);
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  it("your OK closes a customer task too, open or claimed by you; a task someone else claimed stays theirs", async () => {
    const store = createClaudeCustomerTasksStore(db);
    const build = async (phone: string) => { const id = await task(phone);
      script.push(toolUse("finish_card", { outcome: "needs_you", summary: "OK to send?", only_ok_left: true }), said("@Jo Park OK to text Dana?")); await pickUp(id); return id; };
    const open = await build("+13025550181"), mine = await build("+13025550182"), theirs = await build("+13025550183");
    await store.claimTask(mine, { id: "staff-7", name: "Jo Park" });
    await store.claimTask(theirs, { id: "staff-8", name: "Sam Invented" });
    for (const id of [open, mine, theirs]) { script.push(toolUse("text_customer"), said("Sent!")); await answerAsMaya(db, await say(id, "yes"), deps); }
    expect(await store.get(open)).toMatchObject({ status: "done", completedBy: { id: "maya-ai" }, completionNote: "The message Jo Park OK'd went out." });
    expect(await store.get(mine)).toMatchObject({ status: "done", completedBy: { id: "staff-7" } });
    expect(await store.get(theirs)).toMatchObject({ status: "claimed", owner: { id: "staff-8" } });
  });

  it("stays open: the text failed, nothing was sent, a reminder was set with it, or more than the OK was left", async () => {
    const failed = await waitingForOk("low_rating"), talk = await waitingForOk("low_rating"), timer = await waitingForOk("low_rating"), more = await waitingForOk("low_rating", {}, { only_ok_left: false });
    textWorks = false;
    script.push(toolUse("text_customer"), said("It didn't go."));
    await answerAsMaya(db, await say(failed, "yes"), deps);
    textWorks = true;
    script.push(toolUse("read_customer"), said("They come every two weeks."));
    await answerAsMaya(db, await say(talk, "how often do they come?"), deps);
    script.push(toolUse("text_customer"), toolUse("set_timer"), said("Sent, checking back at 3."));
    await answerAsMaya(db, await say(timer, "yes and check back at 3"), deps);
    script.push(toolUse("text_customer"), said("Sent."));
    await answerAsMaya(db, await say(more, "yes"), deps);
    for (const id of [failed, talk, timer, more]) { expect((await board(id)).doneBy, String(id)).toBeNull(); expect((await work(id))[0].state).toBe("needs_you"); }
  });

  it("stays open while two texts wait for an OK, or another teammate's part is unanswered", async () => {
    const sent = [{ tool: "text_customer", ok: true, summary: "Texted Dana" }], ok = { authorName: "Jo Park", authorRole: "agent" };
    const two = await waitingForOk("customer_portal_message");
    const later = await card("customer_portal_message", { threadParentId: two });
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Second one.", only_ok_left: true }), said("OK to send this one too?"));
    await pickUp(later);
    expect(await closeAfterApprovedText(db, { ...ok, threadParentId: two }, { name: "Maya" }, sent, deps)).toBe("left");
    const asked = await waitingForOk("customer_portal_message");
    await db.insert(opsChatMessages).values({ channel: "command", authorName: "Maya", authorRole: "agent", body: "@Grant can you check?", threadParentId: asked, activeDedupKey: askKey(asked, "Grant") } as any);
    expect(await closeAfterApprovedText(db, { ...ok, threadParentId: asked }, { name: "Maya" }, sent, deps)).toBe("left");
  });

  it("the same OK handled by two servers at once closes it once; a text outside a card's thread closes nothing", async () => {
    const id = await waitingForOk("sms_undelivered"), sent = [{ tool: "text_customer", ok: true, summary: "Texted Dana" }], ok = { authorName: "Jo Park", authorRole: "agent" };
    const results = await Promise.all([1, 2].map(() => closeAfterApprovedText(db, { ...ok, threadParentId: id }, { name: "Maya" }, sent, deps)));
    expect(results.sort()).toEqual(["closed", "left"]);
    expect((await board(id)).v).toBe(1);
    expect(await closeAfterApprovedText(db, { ...ok, threadParentId: null }, { name: "Maya" }, sent, deps)).toBe("left");
  });
});
