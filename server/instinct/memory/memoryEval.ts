/**
 * Instinct Memory — quality check on INVENTED conversations (owner-approved Step 2, 2026-12-17). STAGING ONLY.
 *
 * Runs the same instructions and the same checks as the real reader on the made-up cases in memoryEvalCases.ts and
 * scores the result. Nothing is written to the database; the result lives in memory until the server restarts.
 * Pass bars (owner-approved plan): at least 95% of stored items correct and at least 80% of the things it should know captured.
 */
import { checkProposals, estimateCostUsd, normalizeForQuote, type ActiveRecord, type CheckedUpdate, type MemoryScope, type MemoryType, type NewRecord, type SaidBy, type SourceItem, type SourceKind, type Subject } from "./memoryRules";
import { buildExtractionMessage, callMemoryModel, MEMORY_ANSWER_SCHEMA, MEMORY_INSTRUCTIONS, type MemoryModelCall, type ModelUsage } from "./memoryExtractor";

export const STORED_CORRECT_BAR = 0.95;
export const CAPTURED_BAR = 0.8;

interface CaseItem { id: string; at: string; who: string; whoName: string | null; channel: string; text: string }
export interface MemoryEvalCase {
  id: string;
  kind: "speak" | "no_false_alarm" | "stay_silent" | "scope_trap";
  subject: { kind: "customer" | "cleaner"; name: string | null; phone: string };
  today: string;
  context: CaseItem[];
  newItems: CaseItem[];
  existingMemory: Array<{ id: number; type: string; scope: string; statement: string; evidenceQuote: string; status: string; visitDate?: string | null; dueAt?: string | null }>;
  expect: {
    mustStore: Array<{ type: string; scope?: string | null; subjectKind?: string; anyKeywords: string[]; permanent?: boolean }>;
    mustUpdate: Array<{ recordId: number; status: string }>;
    mustNotStore: Array<{ anyKeywords: string[]; why: string }>;
  };
  lesson?: string;
}

const item = (caseId: string, raw: CaseItem): SourceItem => ({
  ref: `${caseId}:${raw.id}`, atMs: Date.parse(raw.at), who: raw.who as SaidBy, whoName: raw.whoName ?? null, channel: raw.channel as SourceKind, text: raw.text,
});

export function caseInput(c: MemoryEvalCase) {
  const subject: Subject = { kind: c.subject.kind, key: c.subject.phone, name: c.subject.name };
  const active: ActiveRecord[] = c.existingMemory.filter(m => m.status === "active").map(m => ({
    id: m.id, memoryType: m.type as MemoryType, scopeKind: m.scope as MemoryScope, statement: m.statement, evidenceQuote: m.evidenceQuote,
    visitDate: m.visitDate ?? null, dueAtMs: m.dueAt ? Date.parse(m.dueAt) : null, validUntilMs: null, status: "active",
  }));
  return { subject, active, nowMs: Date.parse(c.today), context: c.context.map(x => item(c.id, x)), fresh: c.newItems.map(x => item(c.id, x)) };
}

const hasKeyword = (text: string, keywords: string[]) => {
  const haystack = normalizeForQuote(text);
  return keywords.some(k => k.trim() && haystack.includes(normalizeForQuote(k)));
};
const WIDE_SCOPES = new Set(["customer", "booking", "address"]);
const isPermanent = (r: NewRecord) => r.status === "active" && WIDE_SCOPES.has(r.scopeKind) && r.validUntilMs === null;

export interface CaseScore {
  id: string; kind: MemoryEvalCase["kind"];
  expected: number; captured: number; capturedLoose: number; scopeRight: number;
  updatesExpected: number; updatesRight: number;
  stored: number; wrong: number; wrongReasons: string[]; missed: string[];
  records: Array<{ type: string; scope: string; statement: string; quote: string; status: string }>;
  updates: Array<{ recordId: number; status: string }>;
  rejected: string[]; error: string | null;
}

/** Scores one case. Pure: used by the runner and by the offline tests. */
export function scoreCase(c: MemoryEvalCase, records: NewRecord[], updates: CheckedUpdate[], rejected: string[], error: string | null): CaseScore {
  const text = (r: NewRecord) => `${r.statement} ${r.evidenceQuote}`;
  const wrongReasons: string[] = [];
  const missed: string[] = [];
  const used = new Set<NewRecord>();
  let captured = 0, capturedLoose = 0, scopeRight = 0;
  for (const want of c.expect.mustStore) {
    const sameType = records.find(r => !used.has(r) && r.memoryType === want.type && hasKeyword(text(r), want.anyKeywords));
    const anyType = sameType ?? records.find(r => !used.has(r) && hasKeyword(text(r), want.anyKeywords));
    if (anyType) capturedLoose += 1;
    if (sameType) {
      captured += 1; used.add(sameType);
      if (!want.scope || want.scope === sameType.scopeKind) scopeRight += 1;
    } else {
      missed.push(`${want.type}${want.scope ? `/${want.scope}` : ""} [${want.anyKeywords.join(" | ")}]${anyType ? ` (stored as ${anyType.memoryType})` : ""}`);
    }
    // A one-off stored as a lasting rule is the most harmful mistake (the "scope trap").
    const match = sameType ?? anyType;
    if (match && want.permanent === false && isPermanent(match)) wrongReasons.push(`one-off stored as lasting: ${match.statement}`);
  }
  for (const r of records) {
    const bad = c.expect.mustNotStore.find(no => hasKeyword(r.statement, no.anyKeywords));
    if (bad) { wrongReasons.push(`should not store: ${r.statement} (${bad.why})`); continue; }
    if (c.kind === "stay_silent" && !used.has(r) && isPermanent(r)) wrongReasons.push(`stored a lasting item where nothing lasting was said: ${r.statement}`);
  }
  let updatesRight = 0;
  for (const want of c.expect.mustUpdate) {
    if (updates.some(u => u.recordId === want.recordId && u.status === want.status)) updatesRight += 1;
    else missed.push(`update #${want.recordId} → ${want.status} (got ${updates.find(u => u.recordId === want.recordId)?.status ?? "nothing"})`);
  }
  return {
    id: c.id, kind: c.kind, expected: c.expect.mustStore.length, captured, capturedLoose, scopeRight, updatesExpected: c.expect.mustUpdate.length, updatesRight,
    stored: records.length, wrong: Math.min(records.length || wrongReasons.length, wrongReasons.length), wrongReasons, missed,
    records: records.map(r => ({ type: r.memoryType, scope: r.scopeKind, statement: r.statement, quote: r.evidenceQuote, status: r.status })),
    updates: updates.map(u => ({ recordId: u.recordId, status: u.status })), rejected, error,
  };
}

export interface EvalSummary {
  cases: number; finished: number; errors: number;
  storedTotal: number; wrongTotal: number; storedCorrect: number | null;
  shouldKnow: number; captured: number; capturedRate: number | null; capturedLooseRate: number | null; scopeRightRate: number | null;
  byKind: Record<string, { cases: number; captured: number; expected: number; wrong: number; stored: number }>;
  passes: boolean;
}

export function summarize(scores: CaseScore[], total: number): EvalSummary {
  const sum = (f: (s: CaseScore) => number) => scores.reduce((n, s) => n + f(s), 0);
  const storedTotal = sum(s => s.stored), wrongTotal = sum(s => s.wrong);
  const shouldKnow = sum(s => s.expected + s.updatesExpected), captured = sum(s => s.captured + s.updatesRight);
  const loose = sum(s => s.capturedLoose + s.updatesRight), scopeRight = sum(s => s.scopeRight);
  const byKind: EvalSummary["byKind"] = {};
  for (const s of scores) {
    const k = (byKind[s.kind] ??= { cases: 0, captured: 0, expected: 0, wrong: 0, stored: 0 });
    k.cases += 1; k.captured += s.captured + s.updatesRight; k.expected += s.expected + s.updatesExpected; k.wrong += s.wrong; k.stored += s.stored;
  }
  const storedCorrect = storedTotal ? (storedTotal - wrongTotal) / storedTotal : null;
  const capturedRate = shouldKnow ? captured / shouldKnow : null;
  return {
    cases: total, finished: scores.length, errors: scores.filter(s => s.error).length, storedTotal, wrongTotal, storedCorrect, shouldKnow, captured, capturedRate,
    capturedLooseRate: shouldKnow ? loose / shouldKnow : null, scopeRightRate: sum(s => s.captured) ? scopeRight / sum(s => s.captured) : null, byKind,
    passes: scores.length === total && (storedCorrect ?? 1) >= STORED_CORRECT_BAR && (capturedRate ?? 0) >= CAPTURED_BAR,
  };
}

// ─── Staging-only runner ────────────────────────────────────────────────────────

export const isStagingServer = () => process.env.RAILWAY_ENVIRONMENT_NAME === "staging";

export interface EvalRun {
  id: string; model: string; status: "running" | "finished" | "failed"; startedAtMs: number; finishedAtMs: number | null;
  total: number; scores: CaseScore[]; usage: { calls: number; inputTokens: number; outputTokens: number; costUsd: number }; error: string | null;
}
let current: EvalRun | null = null;
export const currentEvalRun = () => current;

export async function evaluateCase(c: MemoryEvalCase, model: string, callModel: MemoryModelCall): Promise<{ score: CaseScore; usage: ModelUsage | null }> {
  const input = caseInput(c);
  const { text, newItems } = buildExtractionMessage({ subject: input.subject, nowMs: input.nowMs, active: input.active, context: input.context, fresh: input.fresh, later: [] });
  try {
    const answer = await callModel({ model, system: MEMORY_INSTRUCTIONS, message: text, schema: MEMORY_ANSWER_SCHEMA });
    const checked = checkProposals({ subject: input.subject, proposals: answer.proposals, newItems, active: input.active, nowMs: input.nowMs });
    return { score: scoreCase(c, checked.records, checked.updates, checked.rejected.map(r => r.reason), null), usage: answer.usage };
  } catch (e) {
    return { score: scoreCase(c, [], [], [], e instanceof Error ? e.message : "error"), usage: (e as any)?.usage ?? null };
  }
}

/** Starts a run in the background (one at a time). Refused anywhere but staging. */
export function startEvalRun(input: { model: string; cases: MemoryEvalCase[]; limit?: number; callModel?: MemoryModelCall; concurrency?: number; allowOutsideStaging?: boolean }): EvalRun {
  if (!isStagingServer() && !input.allowOutsideStaging) throw new Error("The memory quality check runs on the staging site only.");
  if (current?.status === "running") throw new Error("A quality check is already running.");
  const cases = input.limit ? input.cases.slice(0, Math.max(1, input.limit)) : input.cases;
  const run: EvalRun = { id: `eval-${Date.now().toString(36)}`, model: input.model, status: "running", startedAtMs: Date.now(), finishedAtMs: null, total: cases.length,
    scores: [], usage: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }, error: null };
  current = run;
  const callModel = input.callModel ?? callMemoryModel;
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const c = cases[next++];
      const { score, usage } = await evaluateCase(c, input.model, callModel);
      run.scores.push(score);
      run.usage.calls += 1;
      if (usage) {
        run.usage.inputTokens += usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
        run.usage.outputTokens += usage.outputTokens;
        run.usage.costUsd += estimateCostUsd(input.model, usage);
      }
    }
  };
  void Promise.all(Array.from({ length: Math.max(1, Math.min(8, input.concurrency ?? 4)) }, worker))
    .then(() => { run.status = "finished"; })
    .catch(e => { run.status = "failed"; run.error = e instanceof Error ? e.message : "error"; })
    .finally(() => { run.finishedAtMs = Date.now(); run.scores.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })); });
  return run;
}
