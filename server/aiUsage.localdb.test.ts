// AI cost recording (owner-approved 2026-12-28) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database (mysql://root@127.0.0.1:<port>/<db>). Creates ai_usage from migration 0102 and writes through the app's
// own writer. The AI is scripted; nothing leaves this machine.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { setAiUsageWriterForTests, writeAiUsage } from "./aiUsage";
import { runMayaTurn, type MayaClient } from "./maya/chat";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
const NOW = 1_766_900_000_000;

run("ai_usage on a local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool(url!);
    await pool.query("DROP TABLE IF EXISTS `ai_usage`");
    const sql = readFileSync(path.resolve(import.meta.dirname, "versioned-migrations/0102_create_ai_usage.sql"), "utf8");
    await pool.query(sql);
    await pool.query(sql); // safe to run again
    setAiUsageWriterForTests((entry) => writeAiUsage(pool, entry, NOW));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterAll(async () => { setAiUsageWriterForTests(null); await pool?.end(); });

  it("a teammate's card session lands as one row, and a day's total per card kind adds up", async () => {
    const answers = [
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "look", input: {} }], usage: { input_tokens: 500, cache_read_input_tokens: 40000, cache_creation_input_tokens: 3000, output_tokens: 80 } },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Done: handled." }], usage: { input_tokens: 700, cache_read_input_tokens: 43000, cache_creation_input_tokens: 0, output_tokens: 150 } },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Answered." }], usage: { input_tokens: 100, cache_read_input_tokens: 20000, cache_creation_input_tokens: 0, output_tokens: 40 } },
    ];
    const client: MayaClient = { create: vi.fn(async () => answers.shift() as any) };
    const base = { client, model: "claude-sonnet-5-6", system: "You are Maya (test).", tools: [{ name: "look", description: "x", input_schema: { type: "object" as const, properties: {} } }],
      runTool: async () => ({ output: { ok: 1 } }), retryWaitMs: 0 };
    await runMayaTurn({ ...base, conversation: [{ role: "user", content: "card (invented)" }], usageTag: { source: "card", kind: "claude_customer_task", agent: "Maya", refId: 501 } });
    await runMayaTurn({ ...base, conversation: [{ role: "user", content: "question (invented)" }], usageTag: { source: "board_answer", agent: "Elena", refId: 502 } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const [rows] = await pool.query("SELECT source, kind, agent, model, ok, aiCalls, inputFresh, inputReused, inputCached, outputWritten, refId FROM ai_usage ORDER BY id") as any;
    expect(rows).toEqual([
      { source: "card", kind: "claude_customer_task", agent: "Maya", model: "claude-sonnet-5-6", ok: 1, aiCalls: 2, inputFresh: 1200, inputReused: 83000, inputCached: 3000, outputWritten: 230, refId: 501 },
      { source: "board_answer", kind: null, agent: "Elena", model: "claude-sonnet-5-6", ok: 1, aiCalls: 1, inputFresh: 100, inputReused: 20000, inputCached: 0, outputWritten: 40, refId: 502 },
    ]);
    // The question Maya will answer with look_up_data: tokens per day by source and card kind.
    const [sums] = await pool.query(`SELECT DATE(CONVERT_TZ(FROM_UNIXTIME(createdAtMs/1000), '+00:00', '-05:00')) day, source, kind,
      COUNT(*) sessions, SUM(inputFresh) fresh, SUM(inputReused) reused, SUM(inputCached) cached, SUM(outputWritten) written
      FROM ai_usage GROUP BY day, source, kind ORDER BY source`) as any;
    expect(sums.map((r: any) => [r.source, r.kind, Number(r.sessions), Number(r.fresh), Number(r.reused), Number(r.cached), Number(r.written)])).toEqual([
      ["board_answer", null, 1, 100, 20000, 0, 40],
      ["card", "claude_customer_task", 1, 1200, 83000, 3000, 230],
    ]);
  });
});
