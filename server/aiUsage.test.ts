// AI cost recording (owner-approved 2026-12-28): one ai_usage row per AI session, counts and labels only.
// Offline: fake AI clients and a fake network; no real key, model call, text, call or database.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { aiUsageRow, recordAiUsage, setAiUsageWriterForTests, tokensOf, writeAiUsage, type AiUsageEntry } from "./aiUsage";
import { runMayaTurn, type MayaClient } from "./maya/chat";
import { runInitialLeadDraft } from "./instinct/claudeAgentClient";
import { PRIVATE_COLUMN, checkReadOnlySql } from "./maya/dataLookup";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let recorded: AiUsageEntry[];
beforeEach(() => {
  recorded = [];
  setAiUsageWriterForTests(async (entry) => { recorded.push(entry); });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => { setAiUsageWriterForTests(null); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const ENTRY: AiUsageEntry = { source: "card", kind: "claude_customer_task", agent: "Maya", model: "claude-sonnet-5-6", ok: true,
  aiCalls: 3, inputTokens: 1200, cacheReadTokens: 45000, cacheWriteTokens: 9000, outputTokens: 800, refId: 77 };

describe("the row", () => {
  it("keeps the counts and labels, whole and never negative, labels cut to their column size", () => {
    expect(aiUsageRow(ENTRY, 1_000)).toEqual({ createdAtMs: 1_000, source: "card", kind: "claude_customer_task", agent: "Maya",
      model: "claude-sonnet-5-6", ok: 1, aiCalls: 3, inputTokens: 1200, cacheReadTokens: 45000, cacheWriteTokens: 9000, outputTokens: 800, refId: 77 });
    const odd = aiUsageRow({ ...ENTRY, ok: false, kind: "x".repeat(200), agent: "  ", model: "", aiCalls: -2, inputTokens: Number.NaN,
      outputTokens: 2.6, refId: null }, 5);
    expect(odd).toMatchObject({ ok: 0, agent: null, model: "unknown", aiCalls: 0, inputTokens: 0, outputTokens: 3, refId: null });
    expect(odd.kind).toHaveLength(64);
  });

  it("reads an API usage block, missing parts as 0", () => {
    expect(tokensOf({ input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 }))
      .toEqual({ inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 });
    expect(tokensOf(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(tokensOf({ input_tokens: 5, cache_read_input_tokens: null })).toEqual({ inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  });

  it("is one INSERT into ai_usage with the twelve columns and nothing else", async () => {
    const execute = vi.fn(async () => [{}]);
    await writeAiUsage({ execute } as any, ENTRY, 42);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, params] = execute.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/^INSERT INTO `ai_usage` \(/);
    expect(sql).not.toMatch(/UPDATE|DELETE|DROP|ALTER/i);
    expect(params).toEqual([42, "card", "claude_customer_task", "Maya", "claude-sonnet-5-6", 1, 3, 1200, 45000, 9000, 800, 77]);
  });
});

describe("recording never gets in the way", () => {
  it("a writer that fails (at once or later) only logs one line; nothing throws", async () => {
    setAiUsageWriterForTests(async () => { throw new Error("table missing"); });
    expect(() => recordAiUsage(ENTRY)).not.toThrow();
    setAiUsageWriterForTests((() => { throw new Error("broken"); }) as any);
    expect(() => recordAiUsage(ENTRY)).not.toThrow();
    await flush();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[ai-usage] not recorded"));
  });

  it("with no database connection nothing is written and nothing throws", async () => {
    setAiUsageWriterForTests(null);
    expect(() => recordAiUsage(ENTRY)).not.toThrow();
    await flush();
  });
});

// ── The teammates' AI sessions ──────────────────────────────────────────────────────────────────────────────────
function fakeClient(answers: Array<Record<string, unknown> | Error>): MayaClient {
  return { create: vi.fn(async () => { const next = answers.shift(); if (!next) throw new Error("no answer scripted"); if (next instanceof Error) throw next; return next as any; }) };
}
const usage = (input: number, read: number, write: number, output: number) =>
  ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output });
const text = (value: string, u = usage(10, 0, 0, 5)) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }], usage: u });
const toolUse = (u = usage(10, 0, 0, 5)) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "read_customer", input: {} }], usage: u });
const base = { model: "claude-sonnet-5-6", system: "You are Maya.", tools: [{ name: "read_customer", description: "x", input_schema: { type: "object" as const, properties: {} } }],
  conversation: [{ role: "user" as const, content: "Jo: check the card" }], runTool: async () => ({ output: { ok: 1 } }), retryWaitMs: 0 };
const TAG = { source: "card" as const, kind: "claude_customer_task", agent: "Maya", refId: 9 };

describe("a teammate's session", () => {
  it("adds up every AI call (fresh, reused, cached, written) and records one row with its label", async () => {
    const client = fakeClient([toolUse(usage(100, 40000, 2000, 50)), text("Done: checked.", usage(300, 42000, 0, 120))]);
    const result = await runMayaTurn({ ...base, client, usageTag: TAG });
    expect(result).toMatchObject({ ok: true, text: "Done: checked.", steps: 2,
      usage: { inputTokens: 400, cacheReadTokens: 82000, cacheWriteTokens: 2000, outputTokens: 170 } });
    await flush();
    expect(recorded).toEqual([{ source: "card", kind: "claude_customer_task", agent: "Maya", refId: 9, model: "claude-sonnet-5-6", ok: true,
      aiCalls: 2, inputTokens: 400, cacheReadTokens: 82000, cacheWriteTokens: 2000, outputTokens: 170 }]);
  });

  it("a failed session is recorded too (it still cost money), with what it used before failing", async () => {
    const refused = fakeClient([toolUse(usage(100, 0, 9000, 50)), { stop_reason: "refusal", content: [], usage: usage(20, 9000, 0, 0) }]);
    const result = await runMayaTurn({ ...base, client: refused, usageTag: TAG });
    expect(result).toMatchObject({ ok: false, reason: "the AI declined to answer", steps: 2 });
    const broken = fakeClient([toolUse(usage(100, 0, 0, 50)), new Error("invalid request")]);
    expect(await runMayaTurn({ ...base, client: broken, usageTag: { source: "board_answer", agent: "Elena" } })).toMatchObject({ ok: false, steps: 1 });
    await flush();
    expect(recorded).toEqual([
      expect.objectContaining({ source: "card", ok: false, aiCalls: 2, inputTokens: 120, cacheReadTokens: 9000, cacheWriteTokens: 9000, outputTokens: 50 }),
      expect.objectContaining({ source: "board_answer", agent: "Elena", ok: false, aiCalls: 1, inputTokens: 100, outputTokens: 50 }),
    ]);
  });

  it("no label: nothing recorded; a recorder that fails never changes the answer", async () => {
    expect(await runMayaTurn({ ...base, client: fakeClient([text("Hi.")]) })).toMatchObject({ ok: true, text: "Hi." });
    await flush();
    expect(recorded).toEqual([]);
    setAiUsageWriterForTests(async () => { throw new Error("table missing"); });
    expect(await runMayaTurn({ ...base, client: fakeClient([text("Hi again.")]), usageTag: TAG })).toMatchObject({ ok: true, text: "Hi again." });
  });

  it("each kind of teammate session carries its label: answers, plan steps, cards and hand-offs, morning", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain(`usageTag: { source: "board_answer", agent: teammate.name, refId: message.id }`);
    expect(chat).toContain(`usageTag: { source: "plan_step", agent: teammate.name, refId: message.id }`);
    expect(read("server/maya/followThrough.ts")).toContain(`usageTag: { source: "card", kind: handoff ? "handoff" : root.quickAction ?? "ask", agent: teammate.name, refId: root.id }`);
    const morning = read("server/maya/morning.ts");
    expect(morning).toContain(`usageTag: { source: "morning", kind: "update", agent: teammate.name }`);
    expect(morning).toContain(`usageTag: { source: "morning", kind: "meeting_opening", agent: MAYA_TEAMMATE.name }`);
    // Every runMayaTurn call in the app has a label.
    for (const file of ["server/maya/chat.ts", "server/maya/followThrough.ts", "server/maya/morning.ts"]) {
      const calls = read(file).split("await runMayaTurn(").length - 1;
      const tagged = read(file).split("usageTag: {").length - 1;
      expect(tagged, file).toBe(calls);
    }
  });
});

// ── The customer-texting AI and the salesperson ─────────────────────────────────────────────────────────────────
describe("the customer-texting AI", () => {
  it("records one row per reply with its kind and full token counts", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "mocked-key-not-a-credential");
    const body = { id: "msg_Synthetic01", type: "message", role: "assistant", model: "claude-sonnet-5-6",
      content: [{ type: "text", text: '{"replyText":"Synthetic reply"}' }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 812, output_tokens: 95, cache_read_input_tokens: 13600, cache_creation_input_tokens: 400,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 400 } } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })));
    // The automatic reply to a customer text passes no label (its line is kept exactly as it was): "customer_reply".
    const result = await runInitialLeadDraft({ systemPrompt: "FIXED (synthetic)", userPrompt: "Synthetic customer text" });
    expect(result.finalSmsText).toContain("Synthetic reply");
    await runInitialLeadDraft({ systemPrompt: "FIXED (synthetic)", userPrompt: "Synthetic follow-up", usageKind: "follow_up" });
    await flush();
    const row = { source: "instinct_text", model: "claude-sonnet-5-6", ok: true, aiCalls: 1, inputTokens: 812, outputTokens: 95, cacheReadTokens: 13600, cacheWriteTokens: 400 };
    expect(recorded).toEqual([{ ...row, kind: "customer_reply" }, { ...row, kind: "follow_up" }]);
  });

  it("the usage label never reaches the AI request", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "mocked-key-not-a-credential");
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => { bodies.push(String(init?.body)); return new Response(JSON.stringify({
      id: "msg_Synthetic02", type: "message", role: "assistant", model: "claude-sonnet-5-6", content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } }); }));
    await runInitialLeadDraft({ systemPrompt: "S", userPrompt: "U", usageKind: "follow_up" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("follow_up");
    expect(bodies[0]).not.toContain("usageKind");
  });

  it("a recorder that fails never changes the reply", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "mocked-key-not-a-credential");
    setAiUsageWriterForTests((() => { throw new Error("broken"); }) as any);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "msg_Synthetic03", type: "message", role: "assistant",
      model: "claude-sonnet-5-6", content: [{ type: "text", text: '{"replyText":"Still sent"}' }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } })));
    expect((await runInitialLeadDraft({ systemPrompt: "S", userPrompt: "U" })).finalSmsText).toContain("Still sent");
  });

  it("each use is labelled: follow-ups, cleaner notices, emergencies, Money Desk; the customer-reply line is unchanged", () => {
    expect(read("server/instinct/claudeCustomerSmsApplication.ts")).toContain('runner: options => runInitialLeadDraft({ ...options, cacheTtl: "1h", signal }),');
    const callers = ["server/instinct/claudeCustomerSmsApplication.ts", "server/leads/conversationFollowUpJob.ts", "server/instinct/cleanerNotices.ts",
      "server/emergencyCase.ts", "server/moneyDeskRouter.ts"];
    expect(callers.reduce((n, file) => n + read(file).split("runInitialLeadDraft({").length - 1, 0)).toBe(5);
    expect(read("server/leads/conversationFollowUpJob.ts")).toContain(`usageKind: "follow_up"`);
    expect(read("server/instinct/cleanerNotices.ts")).toContain(`usageKind: "cleaner_notice"`);
    expect(read("server/emergencyCase.ts")).toContain(`usageKind: "emergency"`);
    expect(read("server/moneyDeskRouter.ts")).toContain(`usageKind: "money_desk"`);
  });

  it("the recorder is loaded when the server starts, so the texting AI's counts are always caught", () => {
    expect(read("server/_core/index.ts")).toContain(`from "../maya/meeting"`);
    expect(read("server/maya/meeting.ts")).toMatch(/^import \{ [^}]*MAYA_TEAMMATE[^}]* \} from "\.\/chat";$/m);
    expect(read("server/maya/chat.ts")).toContain(`import { recordAiUsage, tokensOf, type AiUsageSource } from "../aiUsage";`);
    expect(read("server/aiUsage.ts").trimEnd().endsWith("startTextingAiRecording();")).toBe(true);
    // The texting AI's own file still imports nothing but the official SDK.
    expect(read("server/instinct/claudeAgentClient.ts").match(/^import\s.*$/gm)).toEqual(['import Anthropic from "@anthropic-ai/sdk";']);
  });

  it("the salesperson records each reply after it is written (counts only)", () => {
    const live = read("server/instinct/salesAgent/live.ts");
    // Owner-approved 2026-12-29: the same line now also passes the reply's steps (server/aiUsageSteps.test.ts).
    expect(live).toContain(`recordAiUsage({ source: "salesperson", kind: reply.outcome, model, ok: true, aiCalls: reply.modelCalls, ...reply.usage },`);
    expect(live.indexOf("recordAiUsage(")).toBeGreaterThan(live.indexOf("current.timing.aiMs = reply.ms;"));
  });
});

// ── The new table ───────────────────────────────────────────────────────────────────────────────────────────────
describe("migration 0102", () => {
  const sql = read("server/versioned-migrations/0102_create_ai_usage.sql");
  it("creates only ai_usage, if missing, with counts and short labels: no column that could hold a message", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS `ai_usage`/);
    expect(sql.replace(/^--.*$/gm, "")).not.toMatch(/\b(DROP|ALTER|INSERT|UPDATE|DELETE|TEXT|JSON|BLOB)\b/i);
    const varchars = [...sql.matchAll(/VARCHAR\((\d+)\)/g)].map((m) => Number(m[1]));
    expect(Math.max(...varchars)).toBeLessThanOrEqual(64);
  });
  // Later migrations (0103+, database cost indexes) follow it; it stays in place, right after 0101, unchanged.
  it("is in the migration list after 0101, with the file's hash and matching checks", () => {
    const manifest = JSON.parse(read("server/versioned-migrations/manifest.json"));
    const at = manifest.migrations.findIndex((entry: { id: string }) => entry.id === "0102_create_ai_usage");
    expect(manifest.migrations[at - 1].id).toMatch(/^0101_/);
    const last = manifest.migrations[at];
    expect(last).toEqual({ id: "0102_create_ai_usage", mode: "create-table", sqlFile: "0102_create_ai_usage.sql",
      sha256: createHash("sha256").update(sql).digest("hex"), replayMode: "verified-idempotent", postconditionsFile: "0102_create_ai_usage.postconditions.json" });
    const post = JSON.parse(read("server/versioned-migrations/0102_create_ai_usage.postconditions.json"));
    expect(post.table).toBe("ai_usage");
    expect(post.columns.map((c: { name: string }) => c.name)).toEqual(["id", "createdAtMs", "source", "kind", "agent", "model", "ok",
      "aiCalls", "inputFresh", "inputReused", "inputCached", "outputWritten", "refId"]);
    for (const column of post.columns) expect(sql, column.name).toContain(`  ${column.name} `);
  });
  it("Maya's read-only lookup may read every column (no name it treats as private), and the owner's grant list includes the table", () => {
    const post = JSON.parse(read("server/versioned-migrations/0102_create_ai_usage.postconditions.json"));
    for (const column of post.columns) expect(PRIVATE_COLUMN.test(column.name), column.name).toBe(false);
    expect(checkReadOnlySql("SELECT source, kind, SUM(inputFresh), SUM(inputReused), SUM(inputCached), SUM(outputWritten) FROM ai_usage GROUP BY source, kind").ok).toBe(true);
    // docs/claude/lookup-user/2-list-grants.sql leaves out tables with "token" in the name or in a column name.
    expect(post.table).not.toMatch(/token/i);
    const grantRule = /password|token|secret|refresh|api_?key|codehash|keyhash|p256dh|credential/i;
    for (const column of post.columns) expect(grantRule.test(column.name), column.name).toBe(false);
  });
});
