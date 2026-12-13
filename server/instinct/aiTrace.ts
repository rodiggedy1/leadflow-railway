/**
 * AI Inspector recorder (owner-approved 2026-12-13, Phase 1: staging-only diagnostics).
 *
 * Records everything that happens while the AI handles one customer text: the instructions and context sent,
 * each raw model answer, API errors, tool calls, validation decisions, quote state before and after, fallbacks,
 * the final customer message, cost and latency.
 *
 * SAFETY: it records ONLY on the staging site with the staging simulator loaded (RAILWAY_ENVIRONMENT_NAME=staging and
 * the simulator's marker). On production and Preview every function here is a no-op that returns at once. The recorder
 * never changes what the AI does: every call is wrapped so a recording failure is swallowed.
 *
 * STORAGE: in this server's memory only (newest 300 traces, none older than 90 days); cleared on restart. No database
 * table, no file. Permanent storage needs separate owner approval (owner, 2026-12-13).
 *
 * PRIVACY: phone numbers and email addresses are masked before anything is stored; anything that looks like an API key
 * is removed. A full phone number is never stored: traces are matched to a phone by a one-way fingerprint.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

export type AiTraceEventKind =
  | "context" | "model_call" | "api_error" | "tool_call" | "parse" | "validation"
  | "quote_state" | "fallback" | "final_message" | "outcome" | "note";

export interface AiTraceEvent { at: number; kind: AiTraceEventKind; label: string; data: unknown }

export interface AiTraceTotals {
  modelCalls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  costUsd: number; modelLatencyMs: number; totalLatencyMs: number | null;
}

export interface AiTrace {
  id: string;
  /** Which AI handled the text (the current production SMS AI, or a later experimental agent). */
  agent: string;
  channel: "sms";
  startedAt: number;
  finishedAt: number | null;
  sessionId: number | null;
  phoneFingerprint: string | null;
  phoneMasked: string | null;
  inboundText: string;
  outcome: string | null;
  fallbacks: string[];
  events: AiTraceEvent[];
  totals: AiTraceTotals;
  droppedEvents: number;
}

export const AI_TRACE_MAX_TRACES = 300;
export const AI_TRACE_MAX_EVENTS = 250;
export const AI_TRACE_RETENTION_MS = 90 * 86_400_000;
const MAX_LONG_TEXT = 250_000;   // instructions / payloads / raw answers
const MAX_TEXT = 20_000;

/** Estimated list prices (USD per million tokens) for cost reporting only; never used for billing. Sonnet 5.5:
 * $2 input, $10 output, $0.10 cache read; cache writes estimated at 1.25x (5 minutes) and 2x (1 hour) of input. */
export const AI_TRACE_PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5, cacheWrite1h: 4 },
};

let testOverride: boolean | null = null;
/** Tests only: force recording on or off (null = the normal staging rule). */
export function setAiTraceEnabledForTests(value: boolean | null): void { testOverride = value; }

/** True only on the staging site with the staging simulator loaded. Never on production or Preview. */
export function aiTraceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (testOverride !== null) return testOverride;
  return env.RAILWAY_ENVIRONMENT_NAME === "staging" && (globalThis as { __stagingSimLoaded?: unknown }).__stagingSimLoaded === true;
}

const storage = new AsyncLocalStorage<AiTrace>();
const traces: AiTrace[] = [];

export function phoneFingerprint(phone: string | null | undefined): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? createHash("sha256").update(`leadflow-ai-trace:${digits}`).digest("hex").slice(0, 16) : null;
}
export function maskPhoneForTrace(phone: string | null | undefined): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `•••-•••-${digits.slice(-4)}` : null;
}

const PHONE = /(?<![\w])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\w])/g;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const SECRET = /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9]{8,}|rk_(?:live|test)_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{16,})/g;
/** Masks phone numbers and emails, removes anything shaped like an API key, and caps the length. */
export function sanitizeTraceText(text: string, max = MAX_TEXT): string {
  const masked = text.replace(SECRET, "[removed secret]").replace(EMAIL, (_m, domain: string) => `•••@${domain}`)
    .replace(PHONE, match => `•••-•••-${match.replace(/\D/g, "").slice(-4)}`);
  return masked.length > max ? `${masked.slice(0, max)}… [${masked.length - max} more characters not kept]` : masked;
}
function sanitizeValue(value: unknown, max: number, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") return sanitizeTraceText(value, max);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (depth > 12) return "[too deep]";
  if (Array.isArray(value)) return value.slice(0, 500).map(item => sanitizeValue(item, max, depth + 1));
  if (value instanceof Error) return { name: value.name, message: sanitizeTraceText(value.message, 2_000) };
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (/^(apiKey|api_key|authorization|password|secret|token)$/i.test(key)) { out[key] = "[removed]"; continue; }
      out[key] = sanitizeValue(item, max, depth + 1);
    }
    return out;
  }
  return String(value);
}

function prune(now: number): void {
  while (traces.length > AI_TRACE_MAX_TRACES) traces.shift();
  while (traces.length && traces[0].startedAt < now - AI_TRACE_RETENTION_MS) traces.shift();
}

export interface AiTraceStart { agent: string; sessionId?: number | null; phone?: string | null; inboundText?: string | null }

/** Runs `operation` with a trace attached to everything it does. Off staging, simply runs it. */
export async function runWithAiTrace<T>(start: AiTraceStart, operation: () => Promise<T>,
  outcomeOf?: (result: T) => string): Promise<T> {
  let trace: AiTrace | null = null;
  try {
    if (aiTraceEnabled()) {
      const now = Date.now();
      trace = {
        id: randomUUID(), agent: start.agent, channel: "sms", startedAt: now, finishedAt: null,
        sessionId: typeof start.sessionId === "number" ? start.sessionId : null,
        phoneFingerprint: phoneFingerprint(start.phone), phoneMasked: maskPhoneForTrace(start.phone),
        inboundText: sanitizeTraceText(String(start.inboundText ?? "")), outcome: null, fallbacks: [], events: [],
        totals: { modelCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, modelLatencyMs: 0, totalLatencyMs: null },
        droppedEvents: 0,
      };
      traces.push(trace);
      prune(now);
    }
  } catch { trace = null; }
  if (!trace) return operation();
  const active = trace;
  try {
    const result = await storage.run(active, operation);
    try { active.outcome = outcomeOf ? outcomeOf(result) : "finished"; } catch { active.outcome = "finished"; }
    return result;
  } catch (error) {
    try { active.outcome = `error: ${sanitizeTraceText(error instanceof Error ? error.message : String(error), 200)}`; } catch { /* recording only */ }
    throw error;
  } finally {
    try { active.finishedAt = Date.now(); active.totals.totalLatencyMs = active.finishedAt - active.startedAt; } catch { /* recording only */ }
  }
}

/** The trace of the text being handled right now, if any (staging only). */
export function currentAiTrace(): AiTrace | null {
  try { return storage.getStore() ?? null; } catch { return null; }
}

/** Adds one step to the current trace. No-op without a trace (always the case off staging). Never throws. */
export function aiTraceEvent(kind: AiTraceEventKind, label: string, data?: unknown, options: { long?: boolean } = {}): void {
  try {
    const trace = storage.getStore();
    if (!trace) return;
    if (trace.events.length >= AI_TRACE_MAX_EVENTS) { trace.droppedEvents += 1; return; }
    trace.events.push({ at: Date.now(), kind, label: sanitizeTraceText(label, 200),
      data: sanitizeValue(data === undefined ? null : data, options.long ? MAX_LONG_TEXT : MAX_TEXT) });
    if (kind === "fallback") trace.fallbacks.push(sanitizeTraceText(label, 200));
  } catch { /* recording never changes the outcome */ }
}

export interface AiTraceUsage {
  model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number;
  cacheWrite5mTokens: number; cacheWrite1hTokens: number; latencyMs: number;
}
/** Estimated cost in USD for one model call (null when the model has no known price). */
export function estimateCostUsd(usage: AiTraceUsage): number | null {
  const price = AI_TRACE_PRICES[usage.model] ?? AI_TRACE_PRICES[usage.model.replace(/-\d{8}$/, "")];
  if (!price) return null;
  return (usage.inputTokens * price.input + usage.outputTokens * price.output + usage.cacheReadTokens * price.cacheRead
    + usage.cacheWrite5mTokens * price.cacheWrite5m + usage.cacheWrite1hTokens * price.cacheWrite1h) / 1_000_000;
}
/** Adds one model call's tokens, cost and time to the current trace's totals. Never throws. */
export function aiTraceUsage(usage: AiTraceUsage): void {
  try {
    const trace = storage.getStore();
    if (!trace) return;
    const t = trace.totals;
    t.modelCalls += 1; t.inputTokens += usage.inputTokens; t.outputTokens += usage.outputTokens;
    t.cacheReadTokens += usage.cacheReadTokens; t.cacheWriteTokens += usage.cacheWrite5mTokens + usage.cacheWrite1hTokens;
    t.costUsd += estimateCostUsd(usage) ?? 0; t.modelLatencyMs += usage.latencyMs;
  } catch { /* recording only */ }
}

export interface AiTraceSummary {
  id: string; agent: string; startedAt: number; finishedAt: number | null; sessionId: number | null; phoneMasked: string | null;
  inboundText: string; outcome: string | null; fallbacks: string[]; totals: AiTraceTotals; eventCount: number;
}
const summary = (trace: AiTrace): AiTraceSummary => ({ id: trace.id, agent: trace.agent, startedAt: trace.startedAt, finishedAt: trace.finishedAt,
  sessionId: trace.sessionId, phoneMasked: trace.phoneMasked, inboundText: trace.inboundText.slice(0, 300), outcome: trace.outcome,
  fallbacks: [...trace.fallbacks], totals: { ...trace.totals }, eventCount: trace.events.length });

/** Newest first. Off staging this is always empty. */
export function listAiTraces(filter: { phone?: string | null; sinceMs?: number; limit?: number } = {}): AiTraceSummary[] {
  prune(Date.now());
  const fingerprint = filter.phone ? phoneFingerprint(filter.phone) : null;
  return traces.filter(trace => (!fingerprint || trace.phoneFingerprint === fingerprint) && (!filter.sinceMs || trace.startedAt >= filter.sinceMs))
    .slice().reverse().slice(0, Math.max(1, Math.min(filter.limit ?? 100, AI_TRACE_MAX_TRACES))).map(summary);
}
/** Full traces (newest first) for one phone, e.g. a rehearsal customer. */
export function aiTracesForPhone(phone: string, sinceMs = 0): AiTrace[] {
  const fingerprint = phoneFingerprint(phone);
  return fingerprint ? traces.filter(trace => trace.phoneFingerprint === fingerprint && trace.startedAt >= sinceMs).slice().reverse() : [];
}
export function getAiTrace(id: string): AiTrace | null { return traces.find(trace => trace.id === id) ?? null; }
export function clearAiTraces(): void { traces.splice(0, traces.length); }
