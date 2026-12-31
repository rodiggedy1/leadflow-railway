// AI cost Phase 3 (owner-approved 2026-12-31) on a REAL local TiDB: coming back to a card with "Haiku checks, Sonnet acts".
// Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database. The AI is scripted; texts are test doubles:
// nothing leaves this machine. Invented data.
//  - Haiku finds nothing new: the card is quietly "checked", one Haiku call, nothing posted (as before, on Sonnet).
//  - Haiku wants to do something (a text): nothing of it runs; Sonnet takes the card over from the start and does the work.
//  - Haiku answers in words instead of finishing: Sonnet takes it over.
//  - With Sonnet chosen in Settings, coming back to a card runs on Sonnet only, as before.
//  - A new card's first pickup runs on the "Working a new card" choice (Sonnet by default).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import type { MayaClient, MayaToolRunner } from "./maya/chat";
import { cardsToLookAt, forgetLooks } from "./maya/cardFollowUp";
import { cardsToFollowThrough, followThroughCard, lookAgain, type FollowThroughDeps } from "./maya/followThrough";
import { createTools } from "./cardFollowUpTestTools";
import { createClaudeCustomerTaskPersistence } from "./instinct/claudeCustomerTasksStore";
import { AI_MODEL_IDS, defaultAiModelChoices, type AiModelChoices } from "../shared/aiModels";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const MIN = 60_000;

const toolUse = (name: string, input: Record<string, unknown> = {}) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Record<string, unknown>[] = [];
const models: string[] = [];
const client: MayaClient = { create: vi.fn(async (request: any) => {
  models.push(request.model);
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const { definitions, runTool, timers, sent } = createTools();
let choices: AiModelChoices = defaultAiModelChoices();
const deps = {
  switchOn: async () => true, client: () => client, model: "claude-sonnet-5-6", system: async (teammate: { name: string }) => `You are ${teammate.name}.`,
  models: async (key: keyof AiModelChoices) => choices[key],
  tools: async (message: any, teammate: any) => ({ definitions, run: runTool(db, teammate) as MayaToolRunner, timers: () => timers.splice(0) }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined), askPeople: async () => ["Jo Park"],
} as unknown as FollowThroughDeps;

let pickedUpOn: string[] = [];
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);
const thread = async (cardId: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [cardId])) as any)[0] as any[];
const texted = (sessionId: number, text: string, minutes: number) => pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = NOW() WHERE id = ?",
  [JSON.stringify([{ role: "user", content: text, ts: Date.now() - minutes * MIN }]), sessionId]);
const look = async (cardId: number) => { const due = (await cardsToLookAt(db, Date.now())).find((entry) => entry.card.id === cardId); return due ? lookAgain(db, deps, due) : "nothing"; };

/** A task card its teammate worked an hour ago and left open, waiting for a person's OK. */
async function workedTask(phone: string): Promise<{ id: number; sessionId: number }> {
  const [session]: any = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "Dana Reyes", "[]"]);
  const stamp = Date.now() - 62 * MIN;
  const id = await db.transaction(async (tx) => (await createClaudeCustomerTaskPersistence().createTask(tx, { sessionId: Number(session.insertId), customerName: "Dana Reyes", customerPhone: phone,
    sourceMessageId: `P3-${Math.random()}`, sourceText: "Can we move Friday?", receivedAt: stamp, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
  { replyText: "Let me check!", task: { title: "Move Friday", items: [{ title: "Move Friday", evidenceQuote: "Can we move Friday?" }] } } as any, `p3:${stamp}:${Math.random()}`))!);
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ?", [ago(2), id]);
  script.push(toolUse("finish_card", { outcome: "needs_you", summary: "OK to text Dana?", message: "Draft: want Thursday instead?" }));
  expect(await followThroughCard(db, (await cardsToFollowThrough(db, Date.now())).find((card) => card.id === id)!, deps)).toBe("needs_you");
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE id = ? OR threadParentId = ?", [ago(60), id, id]);
  pickedUpOn = models.splice(0); forgetLooks();
  return { id, sessionId: Number(session.insertId) };
}

run("AI cost Phase 3: model per job on cards (real local TiDB)", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { await pool.query("DELETE FROM ops_chat_messages"); script.length = 0; models.length = 0; sent.length = 0; choices = defaultAiModelChoices(); fakes.sendSms.mockClear(); });

  it("a new card's first pickup runs on the 'Working a new card' choice (Sonnet 5.6 by default, Opus when chosen)", async () => {
    await workedTask("+13025550301");
    expect(pickedUpOn).toEqual([AI_MODEL_IDS.sonnet]);
    choices = { ...defaultAiModelChoices(), card_work: "opus" };
    await workedTask("+13025550309");
    expect(pickedUpOn).toEqual([AI_MODEL_IDS.opus]);
  });

  it("Haiku finds nothing new: quietly checked, ONE Haiku call, nothing posted", async () => {
    const { id, sessionId } = await workedTask("+13025550302");
    await texted(sessionId, "Do you clean ovens?", 5);
    const before = (await thread(id)).length;
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Still waiting for the OK.", nothing_new: true }));
    expect(await look(id)).toBe("checked");
    expect(models).toEqual([AI_MODEL_IDS.haiku]);
    expect((await thread(id)).length).toBe(before);
  });

  it("Haiku wants to text: nothing of it runs; Sonnet takes the card over from the start and does the work", async () => {
    const { id, sessionId } = await workedTask("+13025550303");
    await texted(sessionId, "Thursday works, thanks!", 5);
    script.push(toolUse("text_customer", { phone: "+13025550303", text: "Great, Thursday it is!" }),
      toolUse("text_customer", { phone: "+13025550303", text: "Great, see you Thursday!" }),
      toolUse("finish_card", { outcome: "needs_you", summary: "Reply ready to send.", message: "Wrote Dana back: it goes out when you OK it." }));
    expect(await look(id)).toBe("needs_you");
    expect(models).toEqual([AI_MODEL_IDS.haiku, AI_MODEL_IDS.sonnet, AI_MODEL_IDS.sonnet]);
    // Only Sonnet's text is on the card, waiting for a person's click; nothing was sent.
    const body = JSON.stringify(await thread(id));
    expect(body).toContain("see you Thursday");
    expect(body).not.toContain("Thursday it is");
    expect(sent).toEqual([]);
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  it("Haiku answers in words instead of finishing: Sonnet takes it over", async () => {
    const { id, sessionId } = await workedTask("+13025550304");
    await texted(sessionId, "Any update?", 5);
    script.push(said("Dana is asking for an update."),
      toolUse("finish_card", { outcome: "needs_you", summary: "Dana asked for an update.", message: "Dana asked for an update: the draft above still waits for your OK." }));
    expect(await look(id)).toBe("needs_you");
    expect(models).toEqual([AI_MODEL_IDS.haiku, AI_MODEL_IDS.sonnet]);
    expect(JSON.stringify(await thread(id))).not.toContain("Dana is asking for an update.");
  });

  it("with Sonnet chosen for coming back to a card, the look runs on Sonnet only, as before", async () => {
    const { id, sessionId } = await workedTask("+13025550305");
    choices = { ...defaultAiModelChoices(), card_recheck: "sonnet" };
    await texted(sessionId, "Do you clean ovens?", 5);
    script.push(toolUse("finish_card", { outcome: "needs_you", summary: "Still waiting for the OK.", nothing_new: true }));
    expect(await look(id)).toBe("checked");
    expect(models).toEqual([AI_MODEL_IDS.sonnet]);
  });
});
