// Cards with a clear rule (AI cost change 6, owner-approved 2026-12-29) on a REAL local TiDB. Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database. The AI is scripted, nothing leaves this machine. Invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { cleanerJobs, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { cardsToFollowThrough, followThroughCard, type FollowThroughDeps } from "./maya/followThrough";
import { cardRulesOn, ruleComparisons, setCardRules } from "./maya/ruleCards";
import { dayOf } from "./selfClosingRules";

const url = process.env.AGENT_PLANS_TEST_DB;
const run = url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url) ? describe : describe.skip;
const NOW = Date.now(), MINUTE = 60_000, DAY = 86_400_000;
let pool: mysql.Pool, db: any, n = 0;
const aiCalls: any[] = [], script: unknown[] = [];
const finish = (outcome: string, message: string) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t${++n}`, name: "finish_card", input: { outcome, summary: message, message } }] });
const deps = {
  switchOn: async () => true, model: "test-model", system: async () => "You are a teammate.", broadcast: vi.fn(), push: vi.fn(async () => undefined),
  client: () => ({ create: async (params: any) => { aiCalls.push(JSON.parse(JSON.stringify(params))); const next = script.shift(); if (!next) throw new Error("no answer scripted"); return { usage: { input_tokens: 1, output_tokens: 1 }, ...(next as object) }; } }),
  tools: async () => ({ definitions: [], run: async () => ({ output: {} }) }),
} as unknown as FollowThroughDeps;

async function card(quickAction: string, metadata: Record<string, unknown>, o: { cleanerJobId?: number; ageMs?: number } = {}) {
  const [res]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Invented ${quickAction} card`, quickAction,
    metadata: JSON.stringify(metadata), cleanerJobId: o.cleanerJobId ?? null, cardStatus: "active", createdAt: new Date(NOW - (o.ageMs ?? 2 * MINUTE)) });
  return Number(res.insertId);
}
const work = async (id: number) => followThroughCard(db, (await cardsToFollowThrough(db, NOW)).find((row) => row.id === id)!, deps);
const reply = async (id: number) => { const [rows]: any = await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [id]); return { ...rows[0], count: rows.length, meta: JSON.parse(rows[0].metadata) }; };
async function job(jobStatus: string | null) {
  const [res]: any = await db.insert(cleanerJobs).values({ completedJobId: 0, bookingId: 990000 + ++n, cleanerProfileId: 1, cleanerName: "Team Rosa (fictional)", jobDate: dayOf(NOW),
    bookingStatus: "assigned", jobStatus, photoSubmitted: 0, flagged: 0 });
  return Number(res.insertId);
}

run("cards with a clear rule, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 6, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { await pool.query("DELETE FROM ops_chat_messages"); await setCardRules(db, false); aiCalls.length = 0; script.length = 0; fakes.sendSms.mockClear(); });

  it("switch off: the AI works the card as before, is never told the rule's answer, and both are saved side by side", async () => {
    expect(await cardRulesOn(db)).toBe(false);
    const id = await card("gmail_reauth_required", { reauth: true });
    script.push(finish("needs_you", "Gmail needs a new sign-in."));
    expect(await work(id)).toBe("needs_you");
    expect(aiCalls).toHaveLength(1);
    expect(JSON.stringify(aiCalls)).not.toContain("Gmail is signed out");
    const saved = await reply(id);
    expect(saved).toMatchObject({ body: "Gmail needs a new sign-in.", authorName: "Maya", activeDedupKey: `follow:${id}` });
    expect(saved.meta.agentFollowThrough).toMatchObject({ state: "needs_you", cardRule: { rule: "gmail_signin", state: "needs_you" } });
    await pool.query("DELETE FROM ai_usage WHERE refId = ?", [id]);
    await pool.query("INSERT INTO ai_usage (createdAtMs, source, kind, agent, model, ok, aiCalls, inputFresh, inputReused, inputCached, outputWritten, refId) VALUES (?, 'card', 'x', 'Maya', 'm', 1, 1, 100000, 0, 0, 10000, ?)", [NOW, id]);
    const { list, answered } = await ruleComparisons(db, NOW + MINUTE);
    expect(answered).toBe(0);
    expect(list).toEqual([expect.objectContaining({ cardId: id, kind: "gmail_reauth_required", same: true, ai: { name: "Maya", state: "needs_you", text: "Gmail needs a new sign-in.", did: [] } })]);
    expect(list[0].dollars).toBeCloseTo(0.3);
  });

  it("switch on: answered at once with no AI, once only; the card stays open for the person", async () => {
    await setCardRules(db, true);
    expect(await cardRulesOn(db)).toBe(true);
    const id = await card("gmail_reauth_required", { reauth: true });
    (deps as any).askPeople = async () => ["Pat Fictional"];
    const row = (await cardsToFollowThrough(db, NOW)).find((c) => c.id === id)!;
    expect((await Promise.all([followThroughCard(db, row, deps), followThroughCard(db, row, deps)])).sort()).toEqual(["needs_you", "taken"]);
    const saved = await reply(id);
    expect(saved.count).toBe(1);
    expect(saved.body).toContain("Gmail is signed out");
    expect(saved.body).toMatch(/ @Pat Fictional$/); // the staff online get the alert, as when the AI asks
    delete (deps as any).askPeople;
    expect(saved.meta.agentFollowThrough).toMatchObject({ state: "needs_you", cardRule: { rule: "gmail_signin", answered: true } });
    expect(aiCalls).toHaveLength(0);
    const [cards]: any = await pool.query("SELECT cardStatus, metadata FROM ops_chat_messages WHERE id = ?", [id]);
    expect(cards[0]).toMatchObject({ cardStatus: "active", metadata: JSON.stringify({ reauth: true }) });
    expect(await ruleComparisons(db, NOW + MINUTE)).toEqual({ list: [], answered: 1 });
  });

  it("switch on: a card without a clear rule still goes to the AI, with nothing extra saved", async () => {
    await setCardRules(db, true);
    const id = await card("possible_noshow", { cleanerName: "Team Rosa" }, { cleanerJobId: await job(null) });
    script.push(finish("needs_you", "Texted Rosa, no answer yet."));
    expect(await work(id)).toBe("needs_you");
    expect(aiCalls).toHaveLength(1);
    expect((await reply(id)).meta.agentFollowThrough.cardRule).toBeUndefined();
  });

  it("the team is already there: no AI", async () => {
    await setCardRules(db, true);
    const id = await card("post_start_overdue", {}, { cleanerJobId: await job("in_progress") });
    expect(await work(id)).toBe("handled");
    expect((await reply(id)).body).toBe("Nothing to do here: team is there.");
    expect(aiCalls).toHaveLength(0);
  });

  it("a second card for the same cleaning points at the first while that one waits; after a person writes there, the AI looks again", async () => {
    const jobId = await job(null);
    const first = await card("post_start_overdue", {}, { cleanerJobId: jobId, ageMs: 7 * MINUTE });
    script.push(finish("needs_you", "Rosa isn't answering. OK to call her?"));
    await work(first);
    await setCardRules(db, true);
    const second = await card("possible_noshow", {}, { cleanerJobId: jobId });
    expect(await work(second)).toBe("needs_you");
    expect((await reply(second)).body).toBe("Same cleaning as the earlier card, and nothing has changed since: Rosa isn't answering. OK to call her?");
    expect(aiCalls).toHaveLength(1);
    // A call result is news, so the AI works it even while the first card waits.
    const called = await card("eta_call_result", { resultType: "success", etaTimeStr: "10:40 AM", etaStatus: "late", clientNotified: true }, { cleanerJobId: jobId, ageMs: MINUTE });
    script.push(finish("needs_you", "Rosa will be 40 minutes late."));
    await work(called);
    expect(aiCalls).toHaveLength(2);
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ? OR threadParentId = ?", [called, called]);
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId) VALUES ('command', 'Pat Fictional', 'office', 'Yes, call her', ?)", [first]);
    const third = await card("stale_eta", {}, { cleanerJobId: jobId, ageMs: MINUTE });
    script.push(finish("needs_you", "Still no answer."));
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ? OR threadParentId = ?", [second, second]);
    await work(third);
    expect(aiCalls).toHaveLength(3);
  });

  it("a Launch27 change LeadFlow doesn't show yet: exactly what is different, from the real visits", async () => {
    await setCardRules(db, true);
    const bookingId = 880000 + ++n, oldDay = dayOf(NOW + 3 * DAY), newDay = dayOf(NOW + 5 * DAY);
    const [res]: any = await db.insert(leadflowJobs).values({ origin: "native", bookingId, jobDate: oldDay, serviceDateTime: `${oldDay}T09:00:00-05:00`, customerName: "Dana Example",
      customerPhone: "+13025550199", jobAddress: "1 Fictional Lane", bookingStatus: "assigned", jobTotalCents: 16000 });
    const meta = { version: 1, kind: "moved", bookingId, launch27Key: "77", customerName: "Dana Example", leadflowJobId: Number(res.insertId), from: { date: oldDay, time: "09:00" }, to: { date: newDay, time: "13:00" } };
    const id = await card("launch27_change", meta);
    expect(await work(id)).toBe("needs_you");
    expect(await reply(id)).toMatchObject({ authorName: "Grant", body: expect.stringContaining("LeadFlow still has") });
    await pool.query("UPDATE leadflow_jobs SET jobDate = ?, serviceDateTime = ? WHERE id = ?", [newDay, `${newDay}T13:00:00-05:00`, res.insertId]);
    const again = await card("launch27_change", meta);
    expect(await work(again)).toBe("handled");
    expect(aiCalls).toHaveLength(0);
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
});
