// AI cost monitoring, Step 0 (owner-approved 2026-12-29): each AI call and each tool of a session in ai_usage_steps, linked to
// its ai_usage row. Numbers and short labels only. Offline: fake AI clients and a fake network; no real key, call or database.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { aiUsageStepValues, resetAiUsageStepWarningForTests, salespersonSteps, setAiUsageWriterForTests, STEP_ROWS_PER_INSERT, writeAiUsage,
  type AiUsageEntry, type AiUsageStep } from "./aiUsage";
import { runMayaTurn, type MayaClient } from "./maya/chat";
import { runInitialLeadDraft } from "./instinct/claudeAgentClient";
import { PRIVATE_COLUMN, checkReadOnlySql } from "./maya/dataLookup";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let recorded: Array<{ entry: AiUsageEntry; steps: readonly AiUsageStep[] | null | undefined }>;
beforeEach(() => {
  recorded = [];
  setAiUsageWriterForTests(async (entry, steps) => { recorded.push({ entry, steps }); });
  resetAiUsageStepWarningForTests();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => { setAiUsageWriterForTests(null); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const ENTRY: AiUsageEntry = { source: "card", kind: "claude_customer_task", agent: "Maya", model: "claude-sonnet-5-6", ok: true,
  aiCalls: 2, inputTokens: 400, cacheReadTokens: 82000, cacheWriteTokens: 2000, outputTokens: 170, refId: 9 };
const CALL: AiUsageStep = { type: "call", step: 0, atMs: 1_000, ok: true, durationMs: 2_500, model: "claude-sonnet-5-6", inputTokens: 100,
  cacheReadTokens: 40000, cacheWriteTokens: 2000, cacheWrite1hTokens: 0, outputTokens: 50, stopReason: "tool_use", systemChars: 28000,
  toolsChars: 61000, toolCount: 63, messagesChars: 30000 };
const TOOL: AiUsageStep = { type: "tool", step: 0, atMs: 3_500, ok: true, durationMs: 120, toolName: "read_customer", resultChars: 190000 };

describe("the database write", () => {
  it("saves the session row exactly as before, then all its steps in one INSERT under the session's id", async () => {
    const execute = vi.fn(async (sql: string) => (sql.includes("`ai_usage` (") ? [{ insertId: 7001 }] : [{}]));
    await writeAiUsage({ execute } as any, ENTRY, 42, [CALL, TOOL]);
    expect(execute).toHaveBeenCalledTimes(2);
    const [first, second] = execute.mock.calls as unknown as Array<[string, unknown[]]>;
    expect(first[0]).toMatch(/^INSERT INTO `ai_usage` \(/);
    expect(first[1]).toEqual([42, "card", "claude_customer_task", "Maya", "claude-sonnet-5-6", 1, 2, 400, 82000, 2000, 170, 9]);
    expect(second[0]).toMatch(/^INSERT INTO `ai_usage_steps` \(usageId, createdAtMs, stepIndex, rowType, model, toolName, ok, durationMs, inputFresh, inputReused, inputCached, inputCached1h, outputWritten, stopReason, systemChars, toolsChars, toolCount, messagesChars, resultChars, sizeLimited\) VALUES \(/);
    expect(second[0]).not.toMatch(/UPDATE|DELETE|DROP|ALTER/i);
    expect(second[1]).toEqual([
      7001, 1_000, 0, "call", "claude-sonnet-5-6", null, 1, 2_500, 100, 40000, 2000, 0, 50, "tool_use", 28000, 61000, 63, 30000, null, 0,
      7001, 3_500, 0, "tool", null, "read_customer", 1, 120, 0, 0, 0, 0, 0, null, null, null, null, null, 190000, 0,
    ]);
  });

  it("a long session is written in a few INSERTs, never one per step", async () => {
    const execute = vi.fn(async (sql: string) => (sql.includes("`ai_usage` (") ? [{ insertId: 5 }] : [{}]));
    const steps = Array.from({ length: STEP_ROWS_PER_INSERT + 30 }, (_, step) => ({ ...TOOL, step }));
    await writeAiUsage({ execute } as any, ENTRY, 42, steps);
    expect(execute).toHaveBeenCalledTimes(3);
    expect((execute.mock.calls[1] as unknown as [string, unknown[]])[1]).toHaveLength(STEP_ROWS_PER_INSERT * 20);
    expect((execute.mock.calls[2] as unknown as [string, unknown[]])[1]).toHaveLength(30 * 20);
  });

  it("no steps, or no session id back: only the session row, as before", async () => {
    const execute = vi.fn(async () => [{}]);
    await writeAiUsage({ execute } as any, ENTRY, 42);
    await writeAiUsage({ execute } as any, ENTRY, 42, []);
    await writeAiUsage({ execute } as any, ENTRY, 42, [CALL]); // no insertId
    expect(execute).toHaveBeenCalledTimes(3);
    for (const call of execute.mock.calls as unknown as Array<[string]>) expect(call[0]).toMatch(/^INSERT INTO `ai_usage` \(/);
  });

  it("a failed step write (e.g. table not there yet) never throws, keeps the session row, and logs at most one line per 10 minutes", async () => {
    const execute = vi.fn(async (sql: string) => { if (sql.includes("ai_usage_steps")) throw new Error("Table 'ai_usage_steps' doesn't exist"); return [{ insertId: 3 }]; });
    await expect(writeAiUsage({ execute } as any, ENTRY, 1_000_000, [CALL])).resolves.toBeUndefined();
    await expect(writeAiUsage({ execute } as any, ENTRY, 1_000_000 + 60_000, [CALL])).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[ai-usage] steps not recorded"));
    await writeAiUsage({ execute } as any, ENTRY, 1_000_000 + 11 * 60_000, [CALL]);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it("keeps real times as they are (a time is not a count)", () => {
    expect(aiUsageStepValues({ ...CALL, atMs: 1_766_990_000_123 })[0]).toBe(1_766_990_000_123);
    expect(aiUsageStepValues({ ...CALL, atMs: Number.NaN })[0]).toBe(0);
  });

  it("keeps numbers and plain labels only: a tool name or stop reason that isn't an identifier is written as \"other\"", () => {
    const odd = aiUsageStepValues({ ...TOOL, toolName: "read customer (Jane Doe 302-555-0100)", durationMs: -5, resultChars: Number.NaN, sizeLimited: true });
    expect(odd).toEqual([3_500, 0, "tool", null, "other", 1, 0, 0, 0, 0, 0, 0, null, null, null, null, null, null, 1]);
    const call = aiUsageStepValues({ ...CALL, stopReason: "stop because: text", model: "m".repeat(90), outputTokens: 2.6 });
    expect(call[12]).toBe("other");
    expect(String(call[3])).toHaveLength(64);
    expect(call[11]).toBe(3);
    for (const value of [...odd, ...call]) expect(value === null || typeof value === "number" || /^[A-Za-z0-9_.-]+$/.test(String(value))).toBe(true);
  });
});

// ── The teammates' sessions ─────────────────────────────────────────────────────────────────────────────────────
function fakeClient(answers: Array<Record<string, unknown> | Error>, sent: unknown[] = []): MayaClient {
  return { create: vi.fn(async (params: unknown) => { sent.push(JSON.parse(JSON.stringify(params))); const next = answers.shift(); if (!next) throw new Error("no answer scripted"); if (next instanceof Error) throw next; return next as any; }) };
}
const usage = (input: number, read: number, write: number, output: number, oneHour = 0) =>
  ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output,
    cache_creation: { ephemeral_5m_input_tokens: write - oneHour, ephemeral_1h_input_tokens: oneHour } });
const text = (value: string, u = usage(10, 0, 0, 5)) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }], usage: u });
const toolUse = (names: string[], u = usage(10, 0, 0, 5)) => ({ stop_reason: "tool_use", content: names.map((name, i) => ({ type: "tool_use", id: `t${i}`, name, input: {} })), usage: u });
const TOOLS = [{ name: "read_customer", description: "x", input_schema: { type: "object" as const, properties: {} } },
  { name: "open_tasks", description: "y", input_schema: { type: "object" as const, properties: {} } }];
const base = { model: "claude-sonnet-5-6", system: "You are Maya (invented).", tools: TOOLS,
  conversation: [{ role: "user" as const, content: "Jo: check the card (invented)" }],
  runTool: async (name: string) => ({ output: name === "read_customer" ? { conversation: "x".repeat(500) } : { tasks: [] } }), retryWaitMs: 0 };
const TAG = { source: "card" as const, kind: "claude_customer_task", agent: "Maya", refId: 9 };

describe("a teammate's session", () => {
  it("records each AI call (tokens, one-hour part, stop reason, sizes sent) and each tool (name, answer size), linked to the one session row", async () => {
    const client = fakeClient([toolUse(["read_customer", "open_tasks"], usage(100, 40000, 2000, 50, 500)), text("Done: checked.", usage(300, 42000, 0, 120))]);
    const result = await runMayaTurn({ ...base, client, usageTag: TAG });
    expect(result).toMatchObject({ ok: true, steps: 2 });
    await flush();
    expect(recorded).toHaveLength(1);
    // The session row itself is exactly what it was before this change.
    expect(recorded[0].entry).toEqual({ ...TAG, model: "claude-sonnet-5-6", ok: true, aiCalls: 2, inputTokens: 400, cacheReadTokens: 82000, cacheWriteTokens: 2000, outputTokens: 170 });
    const steps = recorded[0].steps!;
    expect(steps.map((s) => [s.type, s.step, s.type === "call" ? s.stopReason : s.toolName])).toEqual([
      ["call", 0, "tool_use"], ["tool", 0, "read_customer"], ["tool", 0, "open_tasks"], ["call", 1, "end_turn"]]);
    expect(steps[0]).toMatchObject({ ok: true, model: "claude-sonnet-5-6", inputTokens: 100, cacheReadTokens: 40000, cacheWriteTokens: 2000,
      cacheWrite1hTokens: 500, outputTokens: 50, systemChars: base.system.length, toolsChars: JSON.stringify(TOOLS).length, toolCount: 2 });
    expect(steps[1]).toMatchObject({ ok: true, resultChars: JSON.stringify({ conversation: "x".repeat(500) }).length });
    expect(steps[2]).toMatchObject({ ok: true, resultChars: JSON.stringify({ tasks: [] }).length });
    // The second call carries the first call's answer and the tool answers: the conversation it sent is bigger.
    expect(steps[3].messagesChars!).toBeGreaterThan(steps[0].messagesChars! + 500);
    // Sums per session match the session row.
    const calls = steps.filter((s) => s.type === "call");
    expect(calls.reduce((n, s) => n + (s.cacheReadTokens ?? 0), 0)).toBe(82000);
    // Numbers and labels only: nothing the teammate or the person wrote, and no tool answer.
    const saved = JSON.stringify(steps.map(aiUsageStepValues));
    for (const words of ["Done: checked", "check the card", "You are Maya", "xxxxxxxxxx", '"tasks"', "conversation"]) expect(saved).not.toContain(words);
  });

  it("the requests sent to the AI are byte-for-byte the same with and without measuring", async () => {
    const script = () => [toolUse(["read_customer"], usage(100, 0, 0, 50)), text("Done: same.")];
    const measuredSent: unknown[] = [];
    const plainSent: unknown[] = [];
    const measured = await runMayaTurn({ ...base, client: fakeClient(script(), measuredSent), usageTag: TAG });
    const plain = await runMayaTurn({ ...base, client: fakeClient(script(), plainSent) });
    expect(measuredSent).toEqual(plainSent);
    expect({ ...measured, actions: [] }).toEqual({ ...plain, actions: [] });
  });

  it("a failed AI call, the step limit and the size limit are all marked", async () => {
    const broken = fakeClient([toolUse(["read_customer"], usage(100, 0, 0, 50)), new Error("invalid request")]);
    expect(await runMayaTurn({ ...base, client: broken, usageTag: TAG })).toMatchObject({ ok: false, steps: 1 });
    await flush();
    expect(recorded[0].steps!.map((s) => [s.type, s.ok, s.type === "call" ? s.stopReason : s.toolName])).toEqual([
      ["call", true, "tool_use"], ["tool", true, "read_customer"], ["call", false, "error"]]);
    recorded = [];
    const limited = fakeClient([toolUse(["read_customer"]), toolUse(["open_tasks"]), text("Done: wrapped.")]);
    await runMayaTurn({ ...base, client: limited, usageTag: TAG, maxSteps: 1 });
    await flush();
    expect(recorded[0].steps!.filter((s) => s.type === "tool").map((s) => [s.step, s.toolName, s.ok, s.durationMs])).toEqual([
      [0, "read_customer", true, expect.any(Number)], [1, "open_tasks", false, 0]]);
    recorded = [];
    const huge = { ...base, runTool: async () => ({ output: { rows: "y".repeat(500_000) } }) };
    await runMayaTurn({ ...huge, client: fakeClient([toolUse(["read_customer"]), text("Done: too big.")]), usageTag: TAG });
    await flush();
    expect(recorded[0].steps!.find((s) => s.type === "tool")).toMatchObject({ toolName: "read_customer", sizeLimited: true });
    expect(recorded[0].steps!.find((s) => s.type === "tool")!.resultChars!).toBeGreaterThan(500_000);
  });

  it("no label: nothing measured or recorded; a recorder that fails never changes the answer", async () => {
    expect(await runMayaTurn({ ...base, client: fakeClient([text("Hi.")]) })).toMatchObject({ ok: true, text: "Hi." });
    await flush();
    expect(recorded).toEqual([]);
    setAiUsageWriterForTests(async () => { throw new Error("table missing"); });
    expect(await runMayaTurn({ ...base, client: fakeClient([toolUse(["read_customer"]), text("Hi again.")]), usageTag: TAG }))
      .toMatchObject({ ok: true, text: "Hi again." });
  });
});

// ── The customer-texting AI and the salesperson ─────────────────────────────────────────────────────────────────
describe("the customer-texting AI", () => {
  it("its one call becomes one step: counts, the one-hour part, time, stop reason, and the sizes (never the text)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "mocked-key-not-a-credential");
    const body = { id: "msg_Synthetic11", type: "message", role: "assistant", model: "claude-sonnet-5-6",
      content: [{ type: "text", text: '{"replyText":"Synthetic reply"}' }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 812, output_tokens: 95, cache_read_input_tokens: 13600, cache_creation_input_tokens: 400,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 400 } } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })));
    await runInitialLeadDraft({ systemPrompt: "FIXED INSTRUCTIONS (synthetic)", userPrompt: "Synthetic customer text", usageKind: "follow_up" });
    await flush();
    expect(recorded).toHaveLength(1);
    expect(recorded[0].entry).toEqual({ source: "instinct_text", kind: "follow_up", model: "claude-sonnet-5-6", ok: true, aiCalls: 1,
      inputTokens: 812, outputTokens: 95, cacheReadTokens: 13600, cacheWriteTokens: 400 });
    expect(recorded[0].steps).toEqual([expect.objectContaining({ type: "call", step: 0, ok: true, model: "claude-sonnet-5-6", inputTokens: 812,
      cacheReadTokens: 13600, cacheWriteTokens: 400, cacheWrite1hTokens: 400, outputTokens: 95, stopReason: "end_turn",
      systemChars: "FIXED INSTRUCTIONS (synthetic)".length, messagesChars: "Synthetic customer text".length, toolCount: 0 })]);
    expect(JSON.stringify(recorded[0].steps!.map(aiUsageStepValues))).not.toMatch(/Synthetic|FIXED/);
  });
});

describe("the salesperson", () => {
  it("its own step list becomes call and tool steps (counts and answer sizes only)", () => {
    const steps = salespersonSteps([
      { kind: "model_call", ms: 900, detail: { round: 0, stopReason: "tool_use", toolCalls: ["get_price"], inputTokens: 50, outputTokens: 40, cacheReadTokens: 9000, cacheWriteTokens: 300 } },
      { kind: "tool_call", ms: 30, detail: { tool: "get_price", input: { bedrooms: 2 }, output: { price: 189 } } },
      { kind: "model_call", ms: 1100, detail: { round: 1, stopReason: "end_turn", toolCalls: [], inputTokens: 80, outputTokens: 70, cacheReadTokens: 9300, cacheWriteTokens: 120 } },
      { kind: "check", ms: 0, detail: { attempt: 1, problems: [] } },
    ], "claude-sonnet-5-6", 10_000);
    expect(steps).toEqual([
      { type: "call", step: 0, atMs: 7_970, ok: true, durationMs: 900, model: "claude-sonnet-5-6", inputTokens: 50, cacheReadTokens: 9000, cacheWriteTokens: 300, outputTokens: 40, stopReason: "tool_use" },
      { type: "tool", step: 0, atMs: 8_870, ok: true, durationMs: 30, toolName: "get_price", resultChars: JSON.stringify({ price: 189 }).length },
      { type: "call", step: 1, atMs: 8_900, ok: true, durationMs: 1100, model: "claude-sonnet-5-6", inputTokens: 80, cacheReadTokens: 9300, cacheWriteTokens: 120, outputTokens: 70, stopReason: "end_turn" },
    ]);
    expect(salespersonSteps(null as any, "m", 1)).toEqual([]);
  });

  it("the salesperson's line records its steps with the reply's counts, after the reply is written", () => {
    const live = read("server/instinct/salesAgent/live.ts");
    expect(live).toContain(`recordAiUsage({ source: "salesperson", kind: reply.outcome, model, ok: true, aiCalls: reply.modelCalls, ...reply.usage },\n      salespersonSteps(reply.steps, model, Date.now()));`);
    expect(live.indexOf("recordAiUsage(")).toBeGreaterThan(live.indexOf("current.timing.aiMs = reply.ms;"));
  });
});

// ── The new table ───────────────────────────────────────────────────────────────────────────────────────────────
describe("migration 0112", () => {
  const sql = read("server/versioned-migrations/0112_create_ai_usage_steps.sql");
  const post = JSON.parse(read("server/versioned-migrations/0112_create_ai_usage_steps.postconditions.json"));

  it("creates only ai_usage_steps, if missing, with numbers and short labels: no column that could hold a message", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS `ai_usage_steps`/);
    expect(sql.replace(/^--.*$/gm, "")).not.toMatch(/\b(DROP|ALTER|INSERT|UPDATE|DELETE|TEXT|JSON|BLOB)\b/i);
    expect(sql.replace(/^--.*$/gm, "")).not.toMatch(/`ai_usage`/); // the existing table is not touched
    const varchars = [...sql.matchAll(/VARCHAR\((\d+)\)/g)].map((m) => Number(m[1]));
    expect(Math.max(...varchars)).toBeLessThanOrEqual(64);
  });

  it("is last in the migration list, right after 0111, with the file's hash and matching checks", () => {
    const manifest = JSON.parse(read("server/versioned-migrations/manifest.json"));
    const at = manifest.migrations.findIndex((entry: { id: string }) => entry.id === "0112_create_ai_usage_steps");
    expect(at).toBe(manifest.migrations.length - 1);
    expect(manifest.migrations[at - 1].id).toBe("0111_add_ops_chat_messages_session_action_index");
    expect(manifest.migrations[at]).toEqual({ id: "0112_create_ai_usage_steps", mode: "create-table", sqlFile: "0112_create_ai_usage_steps.sql",
      sha256: createHash("sha256").update(sql).digest("hex"), replayMode: "verified-idempotent", postconditionsFile: "0112_create_ai_usage_steps.postconditions.json" });
    expect(post.table).toBe("ai_usage_steps");
    expect(post.columns.map((c: { name: string }) => c.name)).toEqual(["id", "usageId", "createdAtMs", "stepIndex", "rowType", "model", "toolName", "ok",
      "durationMs", "inputFresh", "inputReused", "inputCached", "inputCached1h", "outputWritten", "stopReason", "systemChars", "toolsChars", "toolCount",
      "messagesChars", "resultChars", "sizeLimited"]);
    for (const column of post.columns) expect(sql, column.name).toContain(`  ${column.name} ${column.columnType.toUpperCase()}`);
    for (const column of post.columns) expect(sql, column.name).toContain(column.nullable ? `${column.columnType.toUpperCase()} NULL,` : `${column.columnType.toUpperCase()} NOT NULL`);
    expect(post.indexes.map((i: { name: string }) => i.name)).toEqual(["PRIMARY", "ix_ai_usage_steps_usage", "ix_ai_usage_steps_created"]);
  });

  it("the writer's columns are exactly the table's columns", () => {
    const writerColumns = ["usageId", "createdAtMs", "stepIndex", "rowType", "model", "toolName", "ok", "durationMs", "inputFresh", "inputReused",
      "inputCached", "inputCached1h", "outputWritten", "stopReason", "systemChars", "toolsChars", "toolCount", "messagesChars", "resultChars", "sizeLimited"];
    expect(post.columns.map((c: { name: string }) => c.name).slice(1)).toEqual(writerColumns);
    expect(aiUsageStepValues(CALL)).toHaveLength(writerColumns.length - 1);
  });

  it("Maya's read-only lookup may read every column, and the owner's grant list includes the table", () => {
    for (const column of post.columns) expect(PRIVATE_COLUMN.test(column.name), column.name).toBe(false);
    expect(checkReadOnlySql(`SELECT s.toolName, COUNT(*), AVG(s.resultChars) FROM ai_usage_steps s JOIN ai_usage u ON u.id = s.usageId
      WHERE u.source = 'card' AND s.rowType = 'tool' GROUP BY s.toolName`).ok).toBe(true);
    expect(post.table).not.toMatch(/token/i);
    const grantRule = /password|token|secret|refresh|api_?key|codehash|keyhash|p256dh|credential/i;
    for (const column of post.columns) expect(grantRule.test(column.name), column.name).toBe(false);
  });
});
