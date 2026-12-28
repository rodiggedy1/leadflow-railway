/**
 * AI cost recording (owner-approved 2026-12-28, "Plan cost recording" → "Approved"): one row in ai_usage per AI session,
 * so the owner (or Maya, with look_up_data) can see which work the Anthropic bill comes from.
 *
 * Counts and labels only: never prompt, reply, customer or staff text, names or phone numbers.
 * Never changes, delays or blocks what the AI does: the write runs in the background after the work, and a failed write
 * only logs one line. Rollback: revert the commit (recording stops); the table can stay (see migration 0102).
 */
import type { Pool } from "mysql2/promise";
import { setMessagesApiUsageListener } from "./instinct/claudeAgentClient";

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

export async function writeAiUsage(pool: Pool, entry: AiUsageEntry, nowMs: number): Promise<void> {
  const row = aiUsageRow(entry, nowMs);
  await pool.execute(
    "INSERT INTO `ai_usage` (createdAtMs, source, kind, agent, model, ok, aiCalls, inputFresh, inputReused, inputCached, outputWritten, refId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [row.createdAtMs, row.source, row.kind, row.agent, row.model, row.ok, row.aiCalls, row.inputTokens, row.cacheReadTokens,
      row.cacheWriteTokens, row.outputTokens, row.refId],
  );
}

type Writer = (entry: AiUsageEntry) => Promise<void>;

/** The app's own database connection (unchanged; read only, never opened here). No connection → nothing is written. */
const defaultWriter: Writer = async (entry) => {
  const { getPool } = await import("./db");
  const pool = getPool();
  if (!pool) return;
  await writeAiUsage(pool, entry, Date.now());
};

let writer: Writer = defaultWriter;

/** Tests only: replace the writer (pass null to restore the database writer). */
export function setAiUsageWriterForTests(next: Writer | null): void {
  writer = next ?? defaultWriter;
}

/** The customer-texting AI (server/instinct/claudeAgentClient.ts) tells this its counts after each reply. Its callers label
 * themselves (follow_up, cleaner_notice, emergency, money_desk); the one caller without a label is the automatic reply to a
 * customer text, whose line is kept exactly as it was. This file loads at server start (_core/index.ts → maya/meeting.ts →
 * maya/chat.ts → here). */
export function startTextingAiRecording(): void {
  setMessagesApiUsageListener((entry) => recordAiUsage({ source: "instinct_text", kind: entry.kind ?? "customer_reply", model: entry.model,
    ok: true, aiCalls: 1, inputTokens: entry.inputTokens, cacheReadTokens: entry.cacheReadTokens, cacheWriteTokens: entry.cacheWriteTokens,
    outputTokens: entry.outputTokens }));
}

/** Record one AI session. Returns at once and never throws; the write happens in the background. */
export function recordAiUsage(entry: AiUsageEntry): void {
  try {
    void writer(entry).catch((error) => {
      console.warn(`[ai-usage] not recorded: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
    });
  } catch (error) {
    console.warn(`[ai-usage] not recorded: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
  }
}

startTextingAiRecording();
