// AI cost Phase 2 (owner-approved 2026-12-31) on a REAL local TiDB: resolve_card through the card's own runner. Runs only
// when AGENT_PLANS_TEST_DB points at a local throwaway database. The AI is scripted; texts are test doubles: nothing leaves
// this machine. Invented data.
//  - Everything worked: the card is finished in ONE AI call (no call to say it's done).
//  - What goes to a customer still waits on the card for a person's click; no prices from a card.
//  - A step fails: nothing after it runs, and the AI is asked once to decide.
//  - A task card: claimed first, the items it names ticked, closed as handled, the same as finish_card.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import type { MayaClient, MayaToolRunner } from "./maya/chat";
import { cardsToFollowThrough, followThroughCard, type FollowThroughDeps } from "./maya/followThrough";
import { readBoardCardState } from "../shared/boardCardState";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";
import { checkOneTeammate, type DutyAgent, type MorningDeps } from "./maya/morning";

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
const sentToAi: any[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  aiCalls += 1;
  sentToAi.push(JSON.parse(JSON.stringify(params)));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
// Test tools with the real tools' names: what they record is what the real ones record.
let changeWorks = true;
const ran: string[] = [];
const runTool: MayaToolRunner = async (name, input) => {
  ran.push(name);
  if (name === "change_booking") return changeWorks
    ? { output: { taskId: 1, outcome: "resolved", done: ["Moved to Fri, Jan 8"] }, action: { tool: name, ok: true, summary: "Moved Dana Reyes's cleaning to Fri, Jan 8" } }
    : { output: { taskId: 1, outcome: "needs_staff", remaining: ["The team is off that day"] }, action: { tool: name, ok: false, summary: "Not changed: the team is off that day" } };
  if (name === "add_note") return { output: { saved: true }, action: { tool: name, ok: true, summary: "Saved a note: prefers mornings" } };
  if (name === "text_customer") return { output: { sent: true }, action: { tool: name, ok: true, summary: 'Texted Dana: "See you Friday!"', sent: "See you Friday!" } };
  if (name === "claim_task" || name === "complete_task_item" || name === "complete_task") return { output: { ok: true }, action: { tool: name, ok: true, summary: `${name} ${String(input.taskId ?? "")}` } };
  return { output: { ok: true, name }, action: { tool: name, ok: true, summary: "Looked it up" } };
};
const names = ["text_customer", "change_booking", "add_note", "read_customer", "get_price", "claim_task", "complete_task_item", "complete_task"]
  .map((name) => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } }));
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async () => ({ definitions: names, run: runTool }), broadcast: vi.fn(), push: vi.fn(async () => undefined),
} as unknown as FollowThroughDeps;

async function card(quickAction: string, extra: Record<string, unknown> = {}): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`, quickAction, createdAt: new Date(NOW - 2 * 60_000), ...extra } as any);
  return Number(result.insertId);
}
const row = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
const board = async (id: number) => readBoardCardState((await row(id)).metadata);
const work = async (cardId: number) => ((await pool.query("SELECT metadata FROM ops_chat_messages WHERE threadParentId = ? AND metadata LIKE '%agentFollowThrough%' ORDER BY id", [cardId])) as any)[0].map((r: any) => JSON.parse(r.metadata).agentFollowThrough);
const actionsOn = async (cardId: number) => ((await pool.query("SELECT metadata FROM ops_chat_messages WHERE threadParentId = ? AND metadata LIKE '%agentFollowThrough%' ORDER BY id", [cardId])) as any)[0].map((r: any) => JSON.parse(r.metadata).mayaActions ?? [])[0];
const pickUp = async (id: number) => followThroughCard(db, (await cardsToFollowThrough(db, NOW)).find((c) => c.id === id)!, deps);
async function task(phone: string): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now();
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `P2-${stamp}-${Math.random()}`, sourceText: "Can we move to Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move to Friday", items: [{ title: "Move the cleaning", evidenceQuote: "Can we move to Friday?" }] } } as any, `p2:${stamp}:${Math.random()}`))!);
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), id]);
  return id;
}
const finish = { outcome: "handled", summary: "Moved it to Friday.", message: "Moved Dana Reyes to Friday, Jan 8." };

run("resolve_card on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { await pool.query("DELETE FROM ops_chat_messages"); script.length = 0; sentToAi.length = 0; ran.length = 0; aiCalls = 0; changeWorks = true; fakes.sendSms.mockClear(); });

  it("every step worked: done and finished in ONE AI call, every action on the card, the card closed as before", async () => {
    const id = await card("review_confirmed");
    script.push(toolUse("resolve_card", { steps: [{ tool: "change_booking", input: { phone: "+13025550101" } }, { tool: "add_note", input: { text: "prefers mornings" } }], finish }));
    expect(await pickUp(id)).toBe("handled");
    expect(aiCalls).toBe(1);
    expect(ran).toEqual(["change_booking", "add_note"]);
    const [done] = await work(id);
    expect(done).toMatchObject({ state: "handled", summary: "Moved it to Friday." });
    const thread = ((await pool.query("SELECT body FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [id])) as any)[0].map((r: any) => r.body).join("\n");
    expect(thread).toContain("Moved Dana Reyes to Friday, Jan 8.");
    // The same list as calling each tool and then finish_card.
    expect((await actionsOn(id)).map((action: any) => action.tool)).toEqual(["change_booking", "add_note", "finish_card"]);
    expect((await board(id)).doneBy).toBe("Marcus");
    // The AI was offered resolve_card and finish_card, side by side.
    expect(sentToAi[0].tools.map((tool: any) => tool.name)).toEqual(expect.arrayContaining(["finish_card", "resolve_card"]));
  });

  it("a text to the customer waits on the card for a person's click, never sent by the step; still one AI call", async () => {
    const id = await card("low_rating");
    script.push(toolUse("resolve_card", { steps: [{ tool: "text_customer", input: { phone: "+13025550101", text: "So sorry about that, we'll make it right." } }], finish: { outcome: "handled", summary: "Apology ready to send.", message: "Wrote Dana an apology: it goes out when you OK it." } }));
    expect(await pickUp(id)).toBe("needs_you");
    expect(aiCalls).toBe(1);
    expect(ran).not.toContain("text_customer");
    expect(fakes.sendSms).not.toHaveBeenCalled();
    const [done] = await work(id);
    expect(done).toMatchObject({ state: "needs_you", onlyOkLeft: true });
    expect((await board(id)).doneBy).toBeNull();
  });

  it("no prices from a card: a get_price step is refused (it isn't a card tool), nothing after it runs, and the AI decides (one more call)", async () => {
    const id = await card("low_rating");
    script.push(toolUse("resolve_card", { steps: [{ tool: "get_price", input: {} }, { tool: "add_note", input: {} }], finish }),
      toolUse("finish_card", { outcome: "needs_you", summary: "A price is the salesperson's.", message: "Left the price question for the salesperson." }));
    expect(await pickUp(id)).toBe("needs_you");
    expect(ran).toEqual([]);
    expect(aiCalls).toBe(2);
    expect(JSON.stringify(sentToAi[1].messages.at(-1))).toContain("get_price isn't one of your tools on this card");
    expect(sentToAi[0].tools.map((tool: any) => tool.name)).not.toContain("get_price");
  });

  it("a booking change that didn't go through: the text after it is not prepared, the card isn't finished, the AI decides once", async () => {
    changeWorks = false;
    const id = await card("low_rating");
    script.push(toolUse("resolve_card", { steps: [{ tool: "change_booking", input: {} }, { tool: "text_customer", input: { phone: "+13025550101", text: "Moved!" } }], finish }),
      toolUse("finish_card", { outcome: "needs_you", summary: "The team is off Friday.", message: "Couldn't move it: the team is off that day. A person needs to pick another day." }));
    expect(await pickUp(id)).toBe("needs_you");
    expect(ran).toEqual(["change_booking"]);
    expect(aiCalls).toBe(2);
    const answer = JSON.stringify(sentToAi[1].messages.at(-1));
    expect(answer).toContain("didn't work");
    expect(answer).toContain("notRun");
    const [done] = await work(id);
    expect(done).toMatchObject({ state: "needs_you" });
    expect(done.cardSend ?? null).toBeNull();
  });

  it("a task card: claimed first, the item named ticked, closed as handled, in one AI call (the same as finish_card)", async () => {
    const id = await task("+13025550191");
    script.push(toolUse("resolve_card", { steps: [{ tool: "change_booking", input: { phone: "+13025550191" } }], finish: { ...finish, done_items: ["item-1"] } }));
    expect(await pickUp(id)).toBe("handled");
    expect(aiCalls).toBe(1);
    expect(ran[0]).toBe("claim_task");
    expect(ran).toContain("change_booking");
    expect(ran).toContain("complete_task_item");
  });
});

run("the morning check on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { script.length = 0; sentToAi.length = 0; ran.length = 0; aiCalls = 0; });

  it("the lookups asked for together run together, and the check ends once the report is in (no AI call for \"OK\")", async () => {
    const agent: DutyAgent = { name: "Marcus", channel: "renewals", role: "Renewals", place: "the Renewals board", forPerson: "Jo Park", duties: [{ text: "Check yesterday's ratings", by: "Jo Park", at: NOW }] };
    script.push({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "read_customer", input: {} }, { type: "tool_use", id: "b", name: "read_customer", input: { phone: "+13025550102" } }] },
      toolUse("morning_report", { status: "on_track", title: "All good", intro: "Morning @Jo, all good.", spoken: "Morning Jo. All good.", checks: [{ text: "Ratings checked", ok: true }], details: "Nothing to do." }));
    const morningDeps = { ...deps, speak: async () => null, nowMs: () => NOW } as unknown as MorningDeps;
    const result = await checkOneTeammate(db, agent, morningDeps, "2026-12-31");
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(aiCalls).toBe(2);
    expect(ran).toEqual(["read_customer", "read_customer"]);
    expect(JSON.stringify(sentToAi[0].messages[0].content)).toContain("Ask for every lookup you need at once");
  });
});
