// Interrupted work gets one more try (owner-approved 2026-12-30, fix 4) on a REAL local TiDB. Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database. The AI and the texts are pretend. Invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./openphone", () => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import { waitingSends } from "./maya/cardSends";
import type { MayaClient, MayaDeps } from "./maya/chat";
import { forgetLooks } from "./maya/cardFollowUp";
import { cardsToFollowThrough, finishStuckClaims, followThroughCard, followThroughNewCards, runHandoffs, type FollowThroughDeps } from "./maya/followThrough";
import { createAskTeammate, handoffTeammate } from "./maya/handoffs";
import { forgetResumes, workToResume } from "./maya/resumeWork";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";
import { createTools } from "./cardFollowUpTestTools";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
let tools = createTools();

const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const script: Array<Record<string, unknown> | "down"> = [];
const asked: string[] = [];
const client: MayaClient = { create: vi.fn(async (request: any) => {
  asked.push(JSON.stringify(request.messages));
  const next = script.shift();
  if (!next || next === "down") throw Object.assign(new Error("invented: bad request"), { status: 400 });
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const deps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  tools: async (_message: unknown, teammate: any) => ({ definitions: tools.definitions, run: tools.runTool(db, teammate), timers: () => tools.timers }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as MayaDeps & FollowThroughDeps;

const PHONE = "+13025550401";
// A teammate texts a team by itself; a customer only with a person's OK, which is another flow.
const text = (words: string, team = "Team One") => toolUse("text_team", { team, text: words });
const finish = (outcome: "handled" | "needs_you", message: string, extra: Record<string, unknown> = {}) => toolUse("finish_card", { outcome, summary: message, message, ...extra });
const row = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const work = (message: any) => JSON.parse(message.metadata).agentFollowThrough;
const status = async (id: number) => (await createClaudeCustomerTasksStore(db as never).get(id))!.status;
const age = async (id: number, ms: number) => { const at = new Date(Date.now() - ms); await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [at, id]); };
const say = async (cardId: number, body: string, authorName = "Jo Park") => { await db.insert(opsChatMessages).values({ channel: "command", authorName, authorRole: "office", body, threadParentId: cardId } as any); };
/** The card and what was said on it, an hour ago. */
const hourAgo = async (id: number) => { await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ? OR threadParentId = ?", [new Date(Date.now() - 3_600_000), id, id]); };
const later = (minutes: number) => { forgetResumes(); forgetLooks(); return Date.now() + minutes * 60_000; };
/** One minute check, and its work finished. */
async function minute(now: number, on: Partial<FollowThroughDeps> = {}) {
  const started = await followThroughNewCards(db, { ...deps, ...on } as never, now);
  if (started) await vi.waitFor(async () => {
    expect(script).toHaveLength(0);
    const [rows]: any = await pool.query(`SELECT id FROM ops_chat_messages WHERE metadata LIKE '%"state":"working"%'`);
    expect(rows).toHaveLength(0);
  }, { timeout: 8_000, interval: 60 });
  await new Promise((done) => setTimeout(done, 600));
  return started;
}
async function newTask(): Promise<number> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [PHONE, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 180_000;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: PHONE,
    sourceMessageId: `LA-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items: [{ title: "Move Friday", evidenceQuote: "Can we move Friday?" }] } } as any, `res:${stamp}:${Math.random()}`))!);
  await age(id, 120_000);
  return id;
}
const first = async (id: number) => followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((card) => card.id === id)!, deps);

run("work cut off partway, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "conversation_sessions", "agents"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive, lastSeenAt) VALUES ('Jo Park', 'jo@example.invalid', 'x', 1, NOW())");
    script.length = 0; asked.length = 0; tools = createTools(); forgetResumes(); forgetLooks();
  });

  it("cut off after a text went out: the second try does the rest, the text goes out once, and the card closes with everything on it", async () => {
    const id = await newTask();
    script.push(text("Friday is moved."), "down");
    expect(await first(id)).toBe("failed");
    let [message] = await thread(id);
    expect(message.body).toBe("I got cut off partway, so I'm trying this one once more in a couple of minutes.");
    expect(work(message)).toMatchObject({ state: "failed", tries: 1 });
    expect(JSON.parse(message.metadata).mayaActions).toMatchObject([{ tool: "text_team", ok: true }]);
    // Not before two minutes have passed.
    expect(await workToResume(db, Date.now() + 30_000)).toHaveLength(0);
    script.push(text("Friday is moved, promise."), finish("handled", "Dana knows Friday is moved.", { done_items: ["item-1"] }));
    expect(await minute(later(3))).toBe(1);
    expect(asked[2]).toContain("WHAT YOU ALREADY DID (never do it again):");
    expect(asked[3]).toContain("already did this");
    expect(tools.sent).toEqual(["text_team: Friday is moved."]);
    const messages = await thread(id);
    expect(messages).toHaveLength(1);
    [message] = messages;
    expect(message.body).toBe("Dana knows Friday is moved.");
    expect(work(message).state).toBe("handled");
    expect(JSON.parse(message.metadata).mayaActions.filter((action: any) => action.tool === "text_team" && action.ok)).toHaveLength(1);
    expect(await status(id)).toBe("done");
    expect(await minute(later(6))).toBe(0);
  });

  it("the app restarted: what was noted is known, a text that was going out is never sent again", async () => {
    const id = await newTask();
    // As a restart leaves it: still "working", with a text started and a note done.
    script.push(finish("needs_you", "x")); await first(id);
    const [claim] = await thread(id), old = Date.now() - 20 * 60_000;
    await pool.query("UPDATE ops_chat_messages SET body = 'On it…', createdAt = ?, metadata = ? WHERE id = ?", [new Date(old), JSON.stringify({ agentFollowThrough: { cardId: id, triggerId: id, state: "working", at: old },
      agentWork: [{ key: "text_team:team one", target: "text_team:team one", tool: "text_team", at: old, state: "started", summary: "text_team" },
        { key: "text_team:team two", target: "text_team:team two", tool: "text_team", at: old, state: "done", summary: "Texted Team Two" }] }), claim.id]);
    expect(await finishStuckClaims(db, Date.now(), deps)).toBe(1);
    expect(JSON.parse((await row(claim.id)).metadata).mayaActions).toMatchObject([{ tool: "text_team", summary: "Texted Team Two" }]);
    asked.length = 0;
    script.push(text("Friday is moved."), finish("needs_you", "Jo Park, please check whether Dana got the text."));
    expect(await minute(later(3))).toBe(1);
    expect(asked[0]).toContain("MAY OR MAY NOT HAVE WORKED"); expect(asked[0]).toContain("Texted Team Two");
    expect(asked[1]).toContain("may have gone out");
    expect(tools.sent).toEqual([]);
    expect((await thread(id))[0].body).toContain("Jo Park");
    expect(await status(id)).not.toBe("done");
  });

  it("a text written for a person's click and then cut off: nobody got it, so the second try writes it again, once, with the buttons", async () => {
    const id = await newTask(), draft = toolUse("text_customer", { phone: PHONE, customerName: "Dana Reyes", text: "Friday at 10 works." });
    script.push(draft, "down");
    expect(await first(id)).toBe("failed");
    expect(await waitingSends(db, id)).toEqual([]);
    script.push(draft, finish("needs_you", "Send this?", { only_ok_left: true }));
    expect(await minute(later(3))).toBe(1);
    expect(asked[2]).toContain("Otherwise nobody got them: write them again.");
    expect(await waitingSends(db, id)).toMatchObject([{ send: { state: "waiting", only: true, items: [{ text: "Friday at 10 works." }] } }]);
    expect(tools.sent).toEqual([]);
    expect(await status(id)).not.toBe("done");
  });

  it("a second failure tags a person with the reason, once, and nothing more is tried", async () => {
    const id = await newTask();
    script.push("down"); await first(id);
    script.push("down");
    expect(await minute(later(3))).toBe(1);
    const [message] = await thread(id);
    expect(message.body).toBe("@Jo Park I tried this one twice and couldn't finish it: the AI service wasn't answering. It needs a person.");
    expect(work(message)).toMatchObject({ state: "failed", tries: 2 });
    asked.length = 0;
    expect(await minute(later(10))).toBe(0);
    expect(asked).toHaveLength(0);
  });

  it("restarted again during the second try: a person is told, no third try", async () => {
    const id = await newTask();
    script.push("down"); await first(id);
    const [claim] = await thread(id);
    const saved = JSON.parse(claim.metadata);
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ ...saved, agentFollowThrough: { ...saved.agentFollowThrough, state: "working", tries: 2, at: Date.now() - 20 * 60_000 } }), claim.id]);
    await age(claim.id, 20 * 60_000);
    expect(await finishStuckClaims(db, Date.now(), deps)).toBe(1);
    expect((await row(claim.id)).body).toBe("@Jo Park I tried this one twice and couldn't finish it: the app restarted while I was on it. It needs a person.");
    expect(await workToResume(db, later(30))).toHaveLength(0);
  });

  it("not picked up again: a closed card, a card a person took, or with the teammates switched off", async () => {
    const closed = await newTask(); script.push("down"); await first(closed);
    const store = createClaudeCustomerTasksStore(db as never), jo = { id: "agent-1", name: "Jo Park" };
    await store.claimTask(closed, jo); expect(await workToResume(db, later(3))).toHaveLength(0);
    await store.completeItem(closed, "item-1", jo); await store.completeTask(closed, undefined, jo);
    expect(await workToResume(db, later(3))).toHaveLength(0);
    const open = await newTask(); script.push("down"); await first(open);
    asked.length = 0;
    expect(await minute(later(3), { switchOn: async () => false })).toBe(0);
    expect(asked).toHaveLength(0);
    expect((await workToResume(db, later(3))).map((entry) => entry.cardId)).toEqual([open]);
  });

  it("two servers at the same minute: one of them does it", async () => {
    const id = await newTask();
    script.push("down"); await first(id);
    const { claimResume } = await import("./maya/resumeWork");
    const [entry] = await workToResume(db, later(3));
    expect((await Promise.all([claimResume(db, entry!, Date.now()), claimResume(db, entry!, Date.now())])).filter(Boolean)).toHaveLength(1);
  });

  it("a look at a card that was cut off is tried once more; what it sent is not sent again; then a person is told", async () => {
    const id = await newTask();
    script.push(finish("needs_you", "Waiting for Jo.")); await first(id);
    await hourAgo(id);
    await say(id, "Go ahead and tell Dana");
    script.push(text("Friday is moved."), "down");
    expect(await minute(later(3))).toBe(1);
    expect(tools.sent).toHaveLength(1);
    asked.length = 0;
    script.push(text("Friday is moved."), finish("handled", "Dana knows.", { done_items: ["item-1"] }));
    expect(await minute(later(25))).toBe(1);
    expect(asked[0]).toContain("Go ahead and tell Dana");
    expect(asked[0]).toContain("WHAT YOU ALREADY DID");
    expect(tools.sent).toHaveLength(1);
    expect(await status(id)).toBe("done");
    expect(JSON.stringify((await thread(id)).pop().metadata)).toContain("text_team");
  });

  it("a look that fails twice tags a person", async () => {
    const id = await newTask();
    script.push(finish("needs_you", "Waiting for Jo.")); await first(id);
    await hourAgo(id);
    await say(id, "Any news?");
    script.push("down"); await minute(later(3));
    script.push("down"); await minute(later(25));
    const messages = await thread(id);
    expect(messages.map((message) => message.authorName)).toEqual(["Maya", "Jo Park", "Maya"]);
    expect(messages[2].body).toContain("@Jo Park I tried this one twice");
    asked.length = 0;
    expect(await minute(later(50))).toBe(0);
    // Someone answers: they look again.
    await say(id, "It's fine now, close it");
    script.push(finish("handled", "Closed as Jo said.", { done_items: ["item-1"] }));
    expect(await minute(later(75))).toBe(1);
    expect(await status(id)).toBe("done");
  });

  it("a teammate who was asked and got cut off picks their part up again, and the card then ends as usual", async () => {
    const id = await newTask();
    script.push(finish("needs_you", "Asked Grant for the rest.", { done_items: ["item-1"] })); await first(id);
    // An ask from before 2026-12-30: nobody asks anymore, but one already made is finished.
    await pool.query("UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.agentFollowThrough.state', 'asked') WHERE activeDedupKey = ?", [`follow:${id}`]);
    const asks: number[] = [];
    await createAskTeammate(db as never, { id, channel: "command" }, handoffTeammate("Maya")!, {}, (askId) => asks.push(askId))({ teammate: "Grant", request: "Can you tell Team One it's Friday?" });
    script.push(text("It's Friday."), "down");
    await runHandoffs(db as never, deps, id, asks);
    await vi.waitFor(async () => { expect(script).toHaveLength(0); expect((await thread(id)).some((message) => message.authorName === "Grant" && work(message)?.state === "failed")).toBe(true); }, { timeout: 8_000 });
    await new Promise((done) => setTimeout(done, 400));
    asked.length = 0;
    script.push(text("It's Friday."), finish("handled", "Team One knows."));
    expect(await minute(later(3))).toBe(1);
    expect(asked[0]).toContain("WHAT YOU ALREADY DID");
    expect(tools.sent).toHaveLength(1);
    const grant = (await thread(id)).filter((message) => message.authorName === "Grant");
    expect(grant).toHaveLength(1);
    expect(work(grant[0])).toMatchObject({ state: "handled", handoff: { from: "Maya", to: "Grant" } });
    expect(await status(id)).toBe("done");
  });
});
