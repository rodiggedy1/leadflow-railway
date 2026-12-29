// AI cost monitoring, Step 0 (owner-approved 2026-12-29) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a
// local throwaway database (mysql://root@127.0.0.1:<port>/<db>). Creates ai_usage (0102) and ai_usage_steps (0112) from their
// migration files and writes through the app's own writer. The AI is scripted; nothing leaves this machine.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { resetAiUsageStepWarningForTests, setAiUsageWriterForTests, writeAiUsage } from "./aiUsage";
import { runMayaTurn, type MayaClient } from "./maya/chat";
import { runManagedMigrations } from "./migrations/managedRunner";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
const NOW = 1_766_990_000_000;
const migration = (file: string) => readFileSync(path.resolve(import.meta.dirname, "versioned-migrations", file), "utf8");

const usage = (input: number, read: number, write: number, output: number) =>
  ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output });
function scripted(): MayaClient {
  const answers = [
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "read_customer", input: {} }, { type: "tool_use", id: "t2", name: "open_tasks", input: {} }], usage: usage(500, 0, 34000, 80) },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t3", name: "finish_card", input: {} }], usage: usage(200, 34000, 60000, 60) },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Done: handled (invented)." }], usage: usage(100, 94000, 300, 150) },
  ];
  return { create: vi.fn(async () => answers.shift() as any) };
}
const base = { model: "claude-sonnet-5-6", system: "You are Maya (invented test).", retryWaitMs: 0,
  tools: ["read_customer", "open_tasks", "finish_card"].map((name) => ({ name, description: "x", input_schema: { type: "object" as const, properties: {} } })),
  runTool: async (name: string) => ({ output: name === "read_customer" ? { conversation: "z".repeat(200_000) } : { ok: true } }) };

run("ai_usage_steps on a local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool(url!);
    await pool.query("DROP TABLE IF EXISTS `ai_usage_steps`");
    await pool.query("DROP TABLE IF EXISTS `ai_usage`");
    await pool.query(migration("0102_create_ai_usage.sql"));
    await pool.query(migration("0112_create_ai_usage_steps.sql"));
    await pool.query(migration("0112_create_ai_usage_steps.sql")); // safe to run again
    setAiUsageWriterForTests((entry, steps) => writeAiUsage(pool, entry, NOW, steps));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterAll(async () => { setAiUsageWriterForTests(null); await pool?.end(); });

  it("a card session lands as one ai_usage row (unchanged) and its calls and tools as steps linked to it", async () => {
    await runMayaTurn({ ...base, client: scripted(), conversation: [{ role: "user", content: "card (invented)" }],
      usageTag: { source: "card", kind: "claude_customer_task", agent: "Maya", refId: 501 } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const [sessions] = await pool.query("SELECT id, source, kind, agent, aiCalls, inputFresh, inputReused, inputCached, outputWritten FROM ai_usage WHERE refId = 501") as any;
    expect(sessions).toEqual([{ id: expect.anything(), source: "card", kind: "claude_customer_task", agent: "Maya", aiCalls: 3,
      inputFresh: 800, inputReused: 128000, inputCached: 94300, outputWritten: 290 }]);
    const [steps] = await pool.query(`SELECT usageId, stepIndex, rowType, model, toolName, ok, inputFresh, inputReused, inputCached, outputWritten,
      stopReason, toolCount, resultChars, sizeLimited, createdAtMs FROM ai_usage_steps WHERE usageId = ? ORDER BY id`, [sessions[0].id]) as any;
    expect(steps.map((s: any) => [Number(s.usageId) === Number(sessions[0].id), s.stepIndex, s.rowType, s.toolName ?? s.stopReason])).toEqual([
      [true, 0, "call", "tool_use"], [true, 0, "tool", "read_customer"], [true, 0, "tool", "open_tasks"],
      [true, 1, "call", "tool_use"], [true, 1, "tool", "finish_card"], [true, 2, "call", "end_turn"]]);
    expect(steps.find((s: any) => s.toolName === "read_customer").resultChars).toBeGreaterThan(200_000);
    expect(Number(steps[0].createdAtMs)).toBeGreaterThan(1_700_000_000_000); // real times, not capped
    // The owner's questions, answered from the table: the calls add up to the session, and which tool's answers are biggest.
    const [sum] = await pool.query(`SELECT SUM(s.inputReused) reused, SUM(s.inputCached) cached FROM ai_usage_steps s JOIN ai_usage u ON u.id = s.usageId
      WHERE s.rowType = 'call' AND u.refId = 501`) as any;
    expect([Number(sum[0].reused), Number(sum[0].cached)]).toEqual([128000, 94300]);
    const [biggest] = await pool.query(`SELECT toolName, COUNT(*) n, AVG(resultChars) chars FROM ai_usage_steps WHERE rowType = 'tool'
      GROUP BY toolName ORDER BY chars DESC LIMIT 1`) as any;
    expect(biggest[0].toolName).toBe("read_customer");
  });

  it("with the steps table missing, the session row is still saved and nothing throws", async () => {
    resetAiUsageStepWarningForTests();
    await pool.query("DROP TABLE `ai_usage_steps`");
    const before = Number(((await pool.query("SELECT COUNT(*) n FROM ai_usage")) as any)[0][0].n);
    const result = await runMayaTurn({ ...base, client: scripted(), conversation: [{ role: "user", content: "card 2 (invented)" }],
      usageTag: { source: "card", kind: "claude_customer_task", agent: "Maya", refId: 502 } });
    expect(result).toMatchObject({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(Number(((await pool.query("SELECT COUNT(*) n FROM ai_usage")) as any)[0][0].n)).toBe(before + 1);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[ai-usage] steps not recorded"));
    await pool.query(migration("0112_create_ai_usage_steps.sql"));
  });
});

run("migration 0112 through the real migration runner", () => {
  const SCRATCH = "ai_usage_steps_runner_check";
  let admin: mysql.Connection;
  let scratch: mysql.Pool;
  let directory: string;
  const quiet = { info: () => undefined, error: () => undefined };
  beforeAll(async () => {
    admin = await mysql.createConnection({ uri: url! });
    await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``);
    await admin.query(`CREATE DATABASE \`${SCRATCH}\``);
    scratch = mysql.createPool({ uri: url!.replace(/\/[^/?]+(\?|$)/, `/${SCRATCH}$1`), connectionLimit: 1 });
    // Only 0102 (ai_usage) and 0112, copied byte for byte with their real manifest entries.
    const source = path.resolve(import.meta.dirname, "versioned-migrations");
    directory = await mkdtemp(path.join(os.tmpdir(), "ai-usage-steps-"));
    const manifest = JSON.parse(await readFile(path.join(source, "manifest.json"), "utf8"));
    manifest.migrations = manifest.migrations.filter((entry: { id: string }) => /^(0102|0112)_/.test(entry.id));
    expect(manifest.migrations.map((entry: { id: string }) => entry.id)).toEqual(["0102_create_ai_usage", "0112_create_ai_usage_steps"]);
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    for (const entry of manifest.migrations) {
      for (const file of [entry.sqlFile, entry.postconditionsFile]) await writeFile(path.join(directory, file), await readFile(path.join(source, file)));
    }
  });
  afterAll(async () => {
    await scratch?.end();
    if (admin) { await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``); await admin.end(); }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("creates the table and passes its checks once, then skips it on every later deploy (no change to ai_usage)", async () => {
    const migrate = () => runManagedMigrations({ db: { query: (sql, params) => scratch.query(sql, params as any[]) }, migrationsDirectory: directory, logger: quiet });
    expect(await migrate()).toEqual([{ id: "0102_create_ai_usage", outcome: "applied" }, { id: "0112_create_ai_usage_steps", outcome: "applied" }]);
    const [before] = await scratch.query("SHOW CREATE TABLE ai_usage") as any;
    expect(await migrate()).toEqual([{ id: "0102_create_ai_usage", outcome: "skipped" }, { id: "0112_create_ai_usage_steps", outcome: "skipped" }]);
    const [after] = await scratch.query("SHOW CREATE TABLE ai_usage") as any;
    expect(after).toEqual(before);
    const [columns] = await scratch.query("SHOW COLUMNS FROM ai_usage_steps") as any;
    expect(columns).toHaveLength(21);
  });
});
