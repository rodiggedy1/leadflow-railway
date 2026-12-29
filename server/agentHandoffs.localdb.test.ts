// Agents asking each other (owner-approved 2026-12-23) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at
// a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) with the LeadFlow tables. The AI is scripted; texts are
// test doubles: nothing leaves this machine. Invented people and numbers.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })), append: vi.fn(async () => undefined) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import { MAYA_TEAMMATE, type MayaClient } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { cardsToFollowThrough, claimAsk, followThroughCard, followThroughNewCards, settleCard, type FollowThroughDeps } from "./maya/followThrough";
import { askKey, chainOutcome, createAskTeammate, handoffTeammate, HANDOFF_WAIT_MS } from "./maya/handoffs";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();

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
const typing: string[] = [];
let switchOn = true;
const deps: FollowThroughDeps = {
  switchOn: async () => switchOn, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push }, continueAfterCall: async () => undefined }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
  typing: (key, name) => { typing.push(`${name}@${key}`); return () => undefined; },
};

async function card(quickAction: string, channel: string, body: string): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel, authorName: "System", authorRole: "system", body, quickAction, createdAt: new Date(NOW - 2 * 60_000) } as any);
  return Number(result.insertId);
}
async function rows(sql: string, args: unknown[]): Promise<any[]> { const [list]: any = await pool.query(sql, args); return list; }
const thread = (id: number) => rows("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [id]);
const cardRow = async (id: number) => (await cardsToFollowThrough(db, NOW)).find((c) => c.id === id)!;
const meta = (row: any) => JSON.parse(row?.metadata ?? "{}");

async function task(name: string): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", ["+13025550177", name, "[]"]);
  const stamp = Date.now();
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: name,
    customerPhone: "+13025550177", sourceMessageId: `HO-${stamp}-${Math.random()}`, sourceText: "Can you move Friday to the afternoon?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2",
    receivingPhoneNumber: "+13025550100" }, { replyText: "Let me check!", task: { title: "Move Friday's cleaning", items: [{ title: "Move the cleaning", evidenceQuote: "move Friday" }] } }, `ho-task:${stamp}`))!);
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 2 * 60_000), id]);
  return id;
}

run("agents asking each other, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    await pool.query("DELETE FROM ops_chat_messages");
    script.length = 0; aiCalls.length = 0; typing.length = 0; switchOn = true; fakes.sendSms.mockClear();
  });

  it("Felix → Grant → Maya: each asks the next in the card's thread, each answers there, the card ends Handled", async () => {
    const id = await card("stale_eta", "same-day-operations", "Team 3 is running about 40 minutes late");
    script.push(
      // Felix
      toolUse("ask_teammate", { teammate: "Grant", request: "can you push Team 3's 12:30 in Dover to 1:15?" }),
      toolUse("finish_card", { outcome: "handled", summary: "Asked Grant to move the 12:30." }), said("Team 3 is 40 minutes behind. Asked Grant to push their 12:30."),
      // Grant
      toolUse("ask_teammate", { teammate: "Maya", request: "can you let the customer know it's 1:15 now?" }),
      toolUse("finish_card", { outcome: "handled", summary: "Moved to 1:15." }), said("On it. Moved it to 1:15; Maya, can you tell the customer?"),
      // Maya
      toolUse("finish_card", { outcome: "handled", summary: "Customer told." }), said("Texted the customer, all set."),
    );
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("asked");
    const list = await thread(id);
    expect(list.map((row) => [row.authorName, row.body])).toEqual([
      ["Felix", "Team 3 is 40 minutes behind. Asked Grant to push their 12:30."],
      ["Felix", "@Grant can you push Team 3's 12:30 in Dover to 1:15?"],
      ["Grant", "On it. Moved it to 1:15; Maya, can you tell the customer?"],
      ["Grant", "@Maya can you let the customer know it's 1:15 now?"],
      ["Maya", "Texted the customer, all set."],
    ]);
    expect(meta(list[0]).agentFollowThrough).toMatchObject({ cardId: id, state: "asked" });
    expect(list[1]).toMatchObject({ activeDedupKey: askKey(id, "Grant"), channel: "same-day-operations" });
    expect(meta(list[1]).agentHandoff).toMatchObject({ cardId: id, from: "Felix", to: "Grant", hop: 1 });
    expect(meta(list[2]).agentFollowThrough).toMatchObject({ cardId: id, triggerId: list[1].id, state: "asked", handoff: { from: "Felix", to: "Grant", askId: list[1].id } });
    expect(list[2].activeDedupKey).toBe(`answer:${list[1].id}`);
    expect(meta(list[3]).agentHandoff).toMatchObject({ from: "Grant", to: "Maya", hop: 2 });
    expect(meta(list[4]).agentFollowThrough).toMatchObject({ state: "handled", handoff: { from: "Grant", to: "Maya" } });
    // Grant and Maya are woken with the ask, the card and the thread; all three show as typing in the card's thread (Felix, who
    // picked the card up on their own, since the owner asked on 2026-12-29).
    expect(JSON.stringify(aiCalls[3].messages[0].content)).toContain("Felix ASKED YOU: can you push Team 3's 12:30 in Dover to 1:15?");
    expect(JSON.stringify(aiCalls[3].messages[0].content)).toContain("Team 3 is running about 40 minutes late");
    expect(JSON.stringify(aiCalls[3].system)).toContain("You are Grant.");
    expect(JSON.stringify(aiCalls[6].system)).toContain("You are Maya.");
    expect(typing).toEqual([`Felix@thread:${id}`, `Grant@thread:${id}`, `Maya@thread:${id}`]);
    // The short line on each asked teammate's own board, linking back to the card.
    const notes = await rows("SELECT * FROM ops_chat_messages WHERE activeDedupKey LIKE 'asknote:%' ORDER BY id", []);
    expect(notes.map((row) => [row.channel, row.authorName, row.body, row.threadParentId])).toEqual([
      ["schedule", "Felix", "@Grant can you push Team 3's 12:30 in Dover to 1:15?", null],
      ["command", "Grant", "@Maya can you let the customer know it's 1:15 now?", null],
    ]);
    expect(meta(notes[0]).agentHandoffNote).toMatchObject({ cardId: id, cardChannel: "same-day-operations", from: "Felix", to: "Grant" });
    expect(await chainOutcome(db, id)).toBe("handled");
    // ask_teammate is offered with the areas, the same for every teammate (AI cost change 1, 2026-12-29); asking yourself is refused in code.
    const felixTool = aiCalls[0].tools.find((tool: any) => tool.name === "ask_teammate");
    for (const call of aiCalls) expect(call.tools.find((tool: any) => tool.name === "ask_teammate") ?? felixTool).toEqual(felixTool);
    expect(felixTool.description).toContain("Grant: the schedule");
  });

  it("limits: 3 asks per card, nobody already on the card asked again, never yourself", async () => {
    const id = await card("stale_eta", "same-day-operations", "Team 1 is late");
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, activeDedupKey) VALUES (?,?,?,?,?,?)", ["same-day-operations", "Felix", "agent", "On it…", id, `follow:${id}`]);
    const felix = handoffTeammate("Felix")!;
    const asked: number[] = [];
    const ask = createAskTeammate(db, { id, channel: "same-day-operations" }, felix, {}, (askId) => asked.push(askId));
    expect((await ask({ teammate: "Felix", request: "x" })).output).toMatchObject({ error: expect.stringContaining("That's you") });
    expect((await ask({ teammate: "Grant", request: "move the 12:30" })).output).toMatchObject({ asked: true });
    expect((await ask({ teammate: "Grant", request: "and the 4:00" })).output).toMatchObject({ error: expect.stringContaining("already on this card") });
    const grant = createAskTeammate(db, { id, channel: "same-day-operations" }, handoffTeammate("Grant")!, {}, (askId) => asked.push(askId));
    expect((await grant({ teammate: "Felix", request: "x" })).output).toMatchObject({ error: expect.stringContaining("already on this card") });
    expect((await grant({ teammate: "Maya", request: "tell the customer" })).output).toMatchObject({ asked: true });
    expect((await grant({ teammate: "Elena", request: "check the card" })).output).toMatchObject({ asked: true });
    expect((await grant({ teammate: "Marcus", request: "one more" })).output).toMatchObject({ error: expect.stringContaining("3 asks") });
    expect((await grant({ teammate: "Nobody", request: "x" })).output).toMatchObject({ error: expect.stringContaining("Ask one of") });
    expect(asked).toHaveLength(3);
    expect((await rows("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE activeDedupKey LIKE ?", [`ask:${id}:%`]))[0].n).toBe(3);
  });

  it("two servers picking up the same ask: one takes it, the other finds it taken", async () => {
    const id = await card("stale_eta", "same-day-operations", "Team 2 is late");
    const ask = createAskTeammate(db, { id, channel: "same-day-operations" }, handoffTeammate("Felix")!, {}, () => undefined);
    await ask({ teammate: "Grant", request: "push the 2:00" });
    const [askRow] = await rows("SELECT * FROM ops_chat_messages WHERE activeDedupKey = ?", [askKey(id, "Grant")]);
    const handoff = meta(askRow).agentHandoff;
    const grant = handoffTeammate("Grant")!;
    const results = await Promise.all([claimAsk(db, askRow, handoff, grant), claimAsk(db, askRow, handoff, grant)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("no answer within 10 minutes: Needs you with what's left, nobody's AI is called, saved once", async () => {
    const id = await card("stale_eta", "same-day-operations", "Team 4 is late");
    const ask = createAskTeammate(db, { id, channel: "same-day-operations" }, handoffTeammate("Felix")!, { nowMs: () => NOW - HANDOFF_WAIT_MS - 60_000 }, () => undefined);
    await ask({ teammate: "Grant", request: "push the 3:00" });
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 10 * 60 * 60_000), id]); // only the ask is in play
    await Promise.all([followThroughNewCards(db, deps, NOW), followThroughNewCards(db, deps, NOW)]);
    const answers = await rows("SELECT * FROM ops_chat_messages WHERE activeDedupKey LIKE 'answer:%'", []);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ authorName: "Felix", threadParentId: id, body: "Grant didn't pick this up within 10 minutes, so it's over to a person: push the 3:00" });
    expect(meta(answers[0]).agentFollowThrough).toMatchObject({ state: "needs_you", handoff: { timedOut: true } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(aiCalls).toHaveLength(0);
    expect(await chainOutcome(db, id)).toBe("needs_you");
  });

  it("an ask still waiting (say, after a restart) is picked up by the every-minute check; switch off: nothing", async () => {
    const id = await card("stale_eta", "same-day-operations", "Team 5 is late");
    const ask = createAskTeammate(db, { id, channel: "same-day-operations" }, handoffTeammate("Felix")!, { nowMs: () => NOW - 60_000 }, () => undefined);
    await ask({ teammate: "Grant", request: "push the 11:00" });
    await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [new Date(NOW - 10 * 60 * 60_000), id]); // the card itself is old: only the ask is new
    switchOn = false;
    expect(await followThroughNewCards(db, deps, NOW)).toBe(0);
    switchOn = true;
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Moved to 11:45." }), said("Moved it to 11:45."));
    expect(await followThroughNewCards(db, deps, NOW)).toBe(1);
    await vi.waitFor(async () => { expect(await chainOutcome(db, id)).toBe("handled"); }, { timeout: 5000 });
  });

  it("a task Maya claimed: Grant finishes his part, nothing left, so it's closed in Maya's name", async () => {
    const id = await task("Rhea Lindqvist");
    script.push(
      toolUse("claim_task", { taskId: id }),
      toolUse("ask_teammate", { teammate: "Grant", request: "can you move Rhea's Friday cleaning to 2:00 PM?" }),
      toolUse("finish_card", { outcome: "handled", summary: "Asked Grant." }), said("Asked Grant to move Friday to 2:00."),
      toolUse("finish_card", { outcome: "handled", summary: "Moved to 2:00." }), said("Moved Friday to 2:00."),
    );
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("asked");
    const done = await createClaudeCustomerTasksStore(db).get(id);
    expect(done).toMatchObject({ status: "done", completedBy: { id: "maya-ai", name: "Maya" }, completionNote: "Closed after Grant finished their part." });
  });

  it("a task where something is left for a person stays open; one a person claimed is never touched", async () => {
    const id = await task("Oren Vasquez");
    script.push(
      toolUse("claim_task", { taskId: id }),
      toolUse("ask_teammate", { teammate: "Grant", request: "can you move Oren's Friday to 2:00?" }),
      toolUse("finish_card", { outcome: "handled", summary: "Asked Grant." }), said("Asked Grant."),
      toolUse("finish_card", { outcome: "needs_you", summary: "2:00 is full; a person needs to pick between 3:00 and Monday." }), said("Friday 2:00 is full. A person needs to choose 3:00 or Monday."),
    );
    await followThroughCard(db, await cardRow(id), deps);
    expect((await createClaudeCustomerTasksStore(db).get(id))?.status).toBe("claimed");

    const other = await task("Ines Holloway");
    await createClaudeCustomerTasksStore(db).claimTask(other, { id: "staff-7", name: "Jo Park" });
    const ask = createAskTeammate(db, { id: other, channel: "command" }, MAYA_TEAMMATE, {}, () => undefined);
    await ask({ teammate: "Grant", request: "move it" });
    const [askRow] = await rows("SELECT * FROM ops_chat_messages WHERE activeDedupKey = ?", [askKey(other, "Grant")]);
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, activeDedupKey, metadata) VALUES (?,?,?,?,?,?,?)",
      ["command", "Grant", "agent", "Moved.", other, `answer:${askRow.id}`, JSON.stringify({ agentFollowThrough: { cardId: other, state: "handled", at: NOW } })]);
    expect(await settleCard(db, deps, other)).toBe("handled");
    expect((await createClaudeCustomerTasksStore(db).get(other))?.status).toBe("claimed");
  });

  it("a card with no asks works exactly as before (no new messages, no task change)", async () => {
    const id = await card("possible_noshow", "same-day-operations", "Possible no-show");
    script.push(toolUse("finish_card", { outcome: "handled", summary: "Team is there." }), said("Team checked in."));
    expect(await followThroughCard(db, await cardRow(id), deps)).toBe("handled");
    expect(await thread(id)).toHaveLength(1);
    expect(await chainOutcome(db, id)).toBe("none");
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
});
