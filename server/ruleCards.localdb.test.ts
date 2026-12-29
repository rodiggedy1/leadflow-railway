// Gmail notices without AI, every other card to the AI (AI cost change 6, corrected 2026-12-29) on a REAL local TiDB. Runs only when
// AGENT_PLANS_TEST_DB points at a local throwaway database. The AI is scripted, nothing leaves this machine. Invented data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { cleanerJobs, opsChatMessages } from "../drizzle/schema";
import { cardsToFollowThrough, followThroughCard, type FollowThroughDeps } from "./maya/followThrough";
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

run("Gmail notices without AI, on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url!, connectionLimit: 6, timezone: "Z" }); db = drizzle(pool); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { await pool.query("DELETE FROM ops_chat_messages"); aiCalls.length = 0; script.length = 0; fakes.sendSms.mockClear(); });

  it("answered at once with no AI, once only; the card stays open for the person", async () => {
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
  });

  it("same-day cards all go to the AI, also when the team has arrived or an earlier card for the same cleaning is waiting", async () => {
    const jobId = await job("in_progress");
    const kinds: Array<[string, Record<string, unknown>]> = [["possible_noshow", {}], ["post_start_overdue", {}], ["stale_eta", {}],
      ["eta_call_result", { resultType: "success", clientNotified: true, etaTimeStr: "10:15 AM", etaStatus: "on_time" }]];
    for (const [kind, metadata] of kinds) {
      const id = await card(kind, metadata, { cleanerJobId: jobId });
      const before = aiCalls.length;
      script.push(finish("needs_you", `Looked into it (${kind}).`));
      expect(await work(id)).toBe("needs_you");
      expect(aiCalls).toHaveLength(before + 1);
      const saved = await reply(id);
      expect(saved).toMatchObject({ authorName: "Felix", body: `Looked into it (${kind}).` });
      expect(saved.meta.agentFollowThrough.cardRule).toBeUndefined();
    }
  });

  it("on a late-team card the teammate still texts the team, asks for an ETA and sets a timer to check again, as before", async () => {
    const used: string[] = [];
    const withTools = { ...deps, tools: async () => ({ definitions: ["text_team", "get_eta", "set_timer"].map((name) => ({ name, description: name, input_schema: { type: "object", properties: {} } })),
      run: async (name: string) => { used.push(name); return { output: { ok: true }, action: { tool: name, ok: true, summary: name } }; } }) } as unknown as FollowThroughDeps;
    const id = await card("post_start_overdue", {}, { cleanerJobId: await job("on_the_way") });
    for (const name of ["text_team", "get_eta", "set_timer"]) script.push({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t${++n}`, name, input: {} }] });
    script.push(finish("needs_you", "Rosa's team is 20 minutes away. OK to tell the customer?"));
    expect(await followThroughCard(db, (await cardsToFollowThrough(db, NOW)).find((row) => row.id === id)!, withTools)).toBe("needs_you");
    expect(used).toEqual(["text_team", "get_eta", "set_timer"]);
    expect((await reply(id)).meta.mayaActions.map((action: any) => action.tool)).toEqual(expect.arrayContaining(["text_team", "get_eta", "set_timer"]));
  });

  it("Launch27 changes and sync alerts go to the AI", async () => {
    const cards = [
      { kind: "launch27_change", who: "Grant", metadata: { version: 1, kind: "moved", bookingId: 880001, launch27Key: "77", customerName: "Dana Example", from: { date: dayOf(NOW + 3 * DAY), time: "09:00" }, to: { date: dayOf(NOW + 5 * DAY), time: "13:00" } } },
      { kind: "sync_mismatch", who: "Maya", metadata: { date: dayOf(NOW + DAY), missingJobs: [{ id: 1, name: "Dana Example" }] } },
    ];
    for (const { kind, who, metadata } of cards) {
      const id = await card(kind, metadata), before = aiCalls.length;
      script.push(finish("needs_you", "Checked the records."));
      expect(await work(id)).toBe("needs_you");
      expect(aiCalls).toHaveLength(before + 1);
      expect((await reply(id)).authorName).toBe(who);
    }
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
});
