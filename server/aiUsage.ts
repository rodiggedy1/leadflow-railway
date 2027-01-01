/**
 * AI cost recording (owner-approved 2026-12-28, "Plan cost recording" → "Approved"): one row in ai_usage per AI session,
 * so the owner (or Maya, with look_up_data) can see which work the Anthropic bill comes from.
 *
 * Counts and labels only: never prompt, reply, customer or staff text, names or phone numbers.
 * Never changes, delays or blocks what the AI does: the write runs in the background after the work, and a failed write
 * only logs one line. Rollback: revert the commit (recording stops); the table can stay (see migration 0102).
 */
import type { Pool } from "mysql2/promise";
import { setMessagesApiUsageListener, type MessagesApiUsageListener } from "./instinct/claudeAgentClient";

export type AiUsageSource = "board_answer" | "plan_step" | "card" | "morning" | "instinct_text" | "salesperson";

export type AiUsageEntry = {
  /** What woke the AI. */
  source: AiUsageSource;
  /** More detail on the work: the card kind, "handoff", "update", "meeting". Never free text from a person. */
  kind?: string | null;
  /** The AI teammate's name (Maya, Elena …), when there is one. */
  agent?: string | null;
  model: string;
  ok: boolean;
  aiCalls: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** The board post or card id the work belongs to, when there is one. */
  refId?: number | null;
};

/** Token counts from one API response's usage block (missing fields count as 0). */
export type AiTokenCounts = { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number };

export function tokensOf(usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null } | null | undefined): AiTokenCounts {
  return {
    inputTokens: Number(usage?.input_tokens ?? 0) || 0,
    cacheReadTokens: Number(usage?.cache_read_input_tokens ?? 0) || 0,
    cacheWriteTokens: Number(usage?.cache_creation_input_tokens ?? 0) || 0,
    outputTokens: Number(usage?.output_tokens ?? 0) || 0,
  };
}

const label = (value: string | null | undefined, max: number): string | null => {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : null;
};
const count = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 2_000_000_000) : 0);

/** The row as it is written: labels cut to their column size, counts whole and never negative. */
export function aiUsageRow(entry: AiUsageEntry, nowMs: number) {
  return {
    createdAtMs: nowMs,
    source: entry.source,
    kind: label(entry.kind, 64),
    agent: label(entry.agent, 64),
    model: label(entry.model, 64) ?? "unknown",
    ok: entry.ok ? 1 : 0,
    aiCalls: count(entry.aiCalls),
    inputTokens: count(entry.inputTokens),
    cacheReadTokens: count(entry.cacheReadTokens),
    cacheWriteTokens: count(entry.cacheWriteTokens),
    outputTokens: count(entry.outputTokens),
    refId: typeof entry.refId === "number" && Number.isFinite(entry.refId) ? entry.refId : null,
  };
}

export async function writeAiUsage(pool: Pool, entry: AiUsageEntry, nowMs: number, steps?: readonly AiUsageStep[] | null): Promise<void> {
  const row = aiUsageRow(entry, nowMs);
  const [result] = await pool.execute(
    "INSERT INTO `ai_usage` (createdAtMs, source, kind, agent, model, ok, aiCalls, inputFresh, inputReused, inputCached, outputWritten, refId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [row.createdAtMs, row.source, row.kind, row.agent, row.model, row.ok, row.aiCalls, row.inputTokens, row.cacheReadTokens,
      row.cacheWriteTokens, row.outputTokens, row.refId],
  ) as unknown as [{ insertId?: unknown } | undefined];
  if (!steps?.length) return;
  const usageId = Number(result?.insertId);
  if (!Number.isSafeInteger(usageId) || usageId <= 0) return;
  // The session's row is saved whatever happens to its steps: their write is separate and never throws.
  await writeAiUsageSteps(pool, usageId, steps, nowMs);
}

// ── Steps (owner-approved 2026-12-29, AI cost monitoring Step 0) ───────────────────────────────────────────────────
/**
 * One AI request ("call") or one tool the AI used ("tool") inside a session, saved in ai_usage_steps under the session's
 * ai_usage row. Numbers and short labels only: never prompt, reply, customer or staff text, and never a tool's input or
 * output (only its size).
 */
export type AiUsageStep = {
  /** "route" (owner-approved 2027-01-01, "Haiku works, Sonnet handles complexity"): the work went to another model here; model is
   * the model it went to, toolName why ("asked", "failed", "sensitive", "resumed"), stopReason "acted" when the first model had
   * already done something that worked, else "clean". "skip": code found nothing to do, so no AI was called (toolName why). */
  type: "call" | "tool" | "route" | "skip";
  /** Which AI call of the session (0 = the first); a tool row has the number of the call that asked for it. */
  step: number;
  /** When it started (ms). */
  atMs: number;
  ok: boolean;
  durationMs: number;
  /** Call rows. */
  model?: string | null;
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** The part of cacheWriteTokens written for one hour (priced higher than five minutes). */
  cacheWrite1hTokens?: number;
  outputTokens?: number;
  stopReason?: string | null;
  /** Size in characters of what was sent (null when not measured). */
  systemChars?: number | null;
  toolsChars?: number | null;
  toolCount?: number | null;
  messagesChars?: number | null;
  /** Tool rows. */
  toolName?: string | null;
  /** Size in characters of the tool's answer as the AI was given it. */
  resultChars?: number | null;
  /** The answer was left out by the request size limit. */
  sizeLimited?: boolean;
};

/** A tool name or stop reason is kept only when it is a plain identifier (letters, digits, _ and -); anything else is "other". */
const identifier = (value: string | null | undefined, max: number): string | null => {
  if (typeof value !== "string" || !value) return null;
  return /^[A-Za-z0-9_-]+$/.test(value) ? value.slice(0, max) : "other";
};
/** A time in ms, whole and never negative (not capped like the counts). */
const timeOf = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const size = (value: number | null | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? count(value) : null);

/** The step as it is written: the columns of ai_usage_steps after id and usageId, in order. */
export function aiUsageStepValues(step: AiUsageStep): Array<string | number | null> {
  const call = step.type === "call";
  const mark = step.type === "route" || step.type === "skip";
  return [
    timeOf(step.atMs), count(step.step), call ? "call" : mark ? step.type : "tool",
    call || mark ? label(step.model, 64) : null, call ? null : identifier(step.toolName, 64) ?? "other",
    step.ok ? 1 : 0, count(step.durationMs),
    call ? count(step.inputTokens ?? 0) : 0, call ? count(step.cacheReadTokens ?? 0) : 0, call ? count(step.cacheWriteTokens ?? 0) : 0,
    call ? count(step.cacheWrite1hTokens ?? 0) : 0, call ? count(step.outputTokens ?? 0) : 0,
    call || mark ? identifier(step.stopReason, 32) : null,
    call ? size(step.systemChars) : null, call ? size(step.toolsChars) : null, call ? size(step.toolCount) : null, call ? size(step.messagesChars) : null,
    call ? null : size(step.resultChars), !call && step.sizeLimited ? 1 : 0,
  ];
}

const STEP_COLUMNS = ["createdAtMs", "stepIndex", "rowType", "model", "toolName", "ok", "durationMs", "inputFresh", "inputReused", "inputCached",
  "inputCached1h", "outputWritten", "stopReason", "systemChars", "toolsChars", "toolCount", "messagesChars", "resultChars", "sizeLimited"];
/** Rows per INSERT (a session writes all its steps in one statement; a longer one in a few). */
export const STEP_ROWS_PER_INSERT = 100;
/** A failed step write logs at most one line per 10 minutes (a missing table must not fill the logs). */
const STEP_WARN_EVERY_MS = 10 * 60_000;
let lastStepWarnMs = 0;

/** The session's steps in as few INSERTs as possible. Never throws: a failure only logs (at most one line per 10 minutes). */
export async function writeAiUsageSteps(pool: Pool, usageId: number, steps: readonly AiUsageStep[], nowMs: number): Promise<void> {
  try {
    for (let start = 0; start < steps.length; start += STEP_ROWS_PER_INSERT) {
      const batch = steps.slice(start, start + STEP_ROWS_PER_INSERT);
      const placeholders = `(${new Array(STEP_COLUMNS.length + 1).fill("?").join(", ")})`;
      await pool.execute(
        `INSERT INTO \`ai_usage_steps\` (usageId, ${STEP_COLUMNS.join(", ")}) VALUES ${batch.map(() => placeholders).join(", ")}`,
        batch.flatMap((step) => [usageId, ...aiUsageStepValues(step)]),
      );
    }
  } catch (error) {
    if (nowMs - lastStepWarnMs >= STEP_WARN_EVERY_MS) {
      lastStepWarnMs = nowMs;
      console.warn(`[ai-usage] steps not recorded: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
    }
  }
}

/** Tests only: let the next failed step write log again. */
export function resetAiUsageStepWarningForTests(): void {
  lastStepWarnMs = 0;
}

/** The salesperson's own step list (server/instinct/salesAgent/agent.ts, unchanged) as steps: its AI calls with their counts,
 * and its tools with the size of each answer. Nothing else of it is kept. */
export function salespersonSteps(steps: ReadonlyArray<{ kind: string; ms: number; detail: Record<string, unknown> }>, model: string, endedAtMs: number): AiUsageStep[] {
  try {
    return salespersonStepRows(steps, model, endedAtMs);
  } catch {
    return []; // measuring never changes the outcome
  }
}

function salespersonStepRows(steps: ReadonlyArray<{ kind: string; ms: number; detail: Record<string, unknown> }>, model: string, endedAtMs: number): AiUsageStep[] {
  const out: AiUsageStep[] = [];
  const total = steps.reduce((sum, step) => sum + (Number(step.ms) || 0), 0);
  let atMs = endedAtMs - total;
  let call = -1;
  for (const step of steps) {
    const ms = Number(step.ms) || 0;
    const detail = step.detail ?? {};
    if (step.kind === "model_call") {
      call += 1;
      out.push({ type: "call", step: call, atMs, ok: true, durationMs: ms, model, inputTokens: Number(detail.inputTokens) || 0,
        cacheReadTokens: Number(detail.cacheReadTokens) || 0, cacheWriteTokens: Number(detail.cacheWriteTokens) || 0, outputTokens: Number(detail.outputTokens) || 0,
        stopReason: typeof detail.stopReason === "string" ? detail.stopReason : null });
    } else if (step.kind === "tool_call") {
      let chars: number | null = null;
      try { chars = JSON.stringify(detail.output ?? null).length; } catch { chars = null; }
      out.push({ type: "tool", step: Math.max(call, 0), atMs, ok: true, durationMs: ms, toolName: typeof detail.tool === "string" ? detail.tool : null, resultChars: chars });
    }
    atMs += ms;
  }
  return out;
}

type Writer = (entry: AiUsageEntry, steps?: readonly AiUsageStep[] | null) => Promise<void>;

/** The app's own database connection (unchanged; read only, never opened here). No connection → nothing is written. */
const defaultWriter: Writer = async (entry, steps) => {
  const { getPool } = await import("./db");
  const pool = getPool();
  if (!pool) return;
  await writeAiUsage(pool, entry, Date.now(), steps);
};

let writer: Writer = defaultWriter;

/** Tests only: replace the writer (pass null to restore the database writer). */
export function setAiUsageWriterForTests(next: Writer | null): void {
  writer = next ?? defaultWriter;
}

/** The AI calls outside the board teammates and the salesperson, saved with source "instinct_text"; kind says which work it
 * was (owner-approved 2026-12-29, "separate AI usage labels"). server/instinct/claudeAgentClient.ts tells this its counts
 * after each answer; server/aiUsageDirect.ts passes on the few calls made another way. The one caller without a label is the
 * automatic reply to a customer text (customer_reply), whose line is kept exactly as it was. This file loads at server start (_core/index.ts → maya/meeting.ts →
 * maya/chat.ts → here). */
export function startTextingAiRecording(): void {
  setMessagesApiUsageListener((entry) => recordAiUsage({ source: "instinct_text", kind: entry.kind ?? "customer_reply", model: entry.model,
    ok: entry.ok ?? true, aiCalls: entry.calls?.length ?? 1, inputTokens: entry.inputTokens, cacheReadTokens: entry.cacheReadTokens, cacheWriteTokens: entry.cacheWriteTokens,
    outputTokens: entry.outputTokens }, textingAiSteps(entry)));
}

/** The texting AI's one call as a step (owner-approved 2026-12-29): its counts, the one-hour part of the cache write, how
 * long it took, why it stopped and the size of its instructions and customer part (sizes only). */
export function textingAiSteps(entry: Parameters<MessagesApiUsageListener>[0]): AiUsageStep[] {
  // A saved-agent session: its AI calls one by one (the provider reports counts, not sizes).
  if (entry.calls) return entry.calls.map((call, step) => ({ type: "call", step, ok: true, model: entry.model, ...call }));
  const durationMs = Number(entry.durationMs) || 0;
  return [{ type: "call", step: 0, atMs: Date.now() - durationMs, ok: true, durationMs, model: entry.model, inputTokens: entry.inputTokens,
    cacheReadTokens: entry.cacheReadTokens, cacheWriteTokens: entry.cacheWriteTokens, cacheWrite1hTokens: entry.cacheWrite1hTokens ?? 0,
    outputTokens: entry.outputTokens, stopReason: entry.stopReason ?? null, systemChars: entry.systemChars ?? null, toolsChars: 0, toolCount: 0,
    messagesChars: entry.messageChars ?? null }];
}

/** Record one AI session, and optionally its steps (ai_usage_steps). Returns at once and never throws; the write happens in
 * the background. */
export function recordAiUsage(entry: AiUsageEntry, steps?: readonly AiUsageStep[] | null): void {
  try {
    void writer(entry, steps).catch((error) => {
      console.warn(`[ai-usage] not recorded: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
    });
  } catch (error) {
    console.warn(`[ai-usage] not recorded: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
  }
}

startTextingAiRecording();
