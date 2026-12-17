// Instinct Memory quality check: the invented cases and the scoring (offline; the "AI" here is scripted).
import { afterEach, describe, expect, it } from "vitest";
import { MEMORY_EVAL_CASES } from "./memoryEvalCases";
import { caseInput, currentEvalRun, evaluateCase, isStagingServer, scoreCase, startEvalRun, summarize, type MemoryEvalCase } from "./memoryEval";
import type { MemoryModelCall } from "./memoryExtractor";
import type { NewRecord } from "./memoryRules";

/** A scripted "AI" that proposes exactly what each case expects, quoting the first new message. */
const perfectFor = (c: MemoryEvalCase): MemoryModelCall => async () => {
  const firstNew = c.newItems[0];
  const quote = firstNew.text.slice(0, Math.min(60, firstNew.text.length));
  const date = c.today.slice(0, 10);
  return {
    model: "scripted", usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    proposals: {
      records: c.expect.mustStore.map(want => ({
        itemId: "n1", type: want.type, scope: want.scope ?? "customer", statement: `Remember: ${want.anyKeywords[0]}`, quote, saidBy: null,
        visitDate: want.scope === "visit" ? date : null, address: want.scope === "address" ? "1 Invented St" : null, dueAt: null,
        validUntil: want.permanent === false ? "2099-01-01T00:00:00Z" : null, aboutOther: null, initialStatus: "active", replacesRecordId: null, confidence: 0.9,
      })),
      updates: c.expect.mustUpdate.map(want => ({ recordId: want.recordId, status: want.status, itemId: "n1", quote, reason: "scripted" })),
    },
  };
};

describe("the invented cases", () => {
  it("has the 367 cases from Step 1 with every kind", () => {
    expect(MEMORY_EVAL_CASES).toHaveLength(367);
    expect(new Set(MEMORY_EVAL_CASES.map(c => c.id)).size).toBe(367);
    const kinds = MEMORY_EVAL_CASES.reduce<Record<string, number>>((acc, c) => ({ ...acc, [c.kind]: (acc[c.kind] ?? 0) + 1 }), {});
    expect(kinds).toEqual({ speak: 174, no_false_alarm: 66, stay_silent: 51, scope_trap: 76 });
  });
  it("uses only invented 555 numbers and dates in 2027", () => {
    for (const c of MEMORY_EVAL_CASES) {
      expect(c.subject.phone).toMatch(/^\+1555\d{7}$/);
      expect(c.today.startsWith("2027-")).toBe(true);
      for (const phone of JSON.stringify(c).match(/\+1\d{10}/g) ?? []) expect(phone.startsWith("+1555")).toBe(true);
      expect(c.newItems.length).toBeGreaterThan(0);
      expect(Number.isFinite(caseInput(c).nowMs)).toBe(true);
    }
  });
});

describe("scoring", () => {
  it("a perfect scripted answer captures everything and stores nothing wrong (except where the case itself forbids)", async () => {
    const scores = [];
    for (const c of MEMORY_EVAL_CASES) scores.push((await evaluateCase(c, "claude-haiku-5-5", perfectFor(c))).score);
    const summary = summarize(scores, MEMORY_EVAL_CASES.length);
    expect(summary.errors).toBe(0);
    expect(summary.capturedLooseRate).toBeGreaterThan(0.95);
    expect(summary.capturedRate).toBeGreaterThan(0.95);
  });
  it("counts a one-off stored as a lasting rule as wrong (the scope trap)", () => {
    const c = MEMORY_EVAL_CASES.find(x => x.expect.mustStore.some(m => m.permanent === false))!;
    const want = c.expect.mustStore.find(m => m.permanent === false)!;
    const record = { memoryType: want.type, scopeKind: "customer", statement: want.anyKeywords[0], evidenceQuote: "x", status: "active", validUntilMs: null } as unknown as NewRecord;
    const score = scoreCase(c, [record], [], [], null);
    expect(score.wrong).toBeGreaterThan(0);
    expect(score.wrongReasons.join(" ")).toMatch(/one-off stored as lasting/);
  });
  it("counts storing something the case forbids as wrong", () => {
    const c = MEMORY_EVAL_CASES.find(x => x.expect.mustNotStore.length > 0)!;
    const record = { memoryType: "preference", scopeKind: "customer", statement: c.expect.mustNotStore[0].anyKeywords[0], evidenceQuote: "x", status: "active", validUntilMs: null } as unknown as NewRecord;
    expect(scoreCase(c, [record], [], [], null).wrong).toBe(1);
  });
  it("an AI error scores as nothing captured, not as a crash", async () => {
    const failing: MemoryModelCall = async () => { throw new Error("provider error 529"); };
    const { score } = await evaluateCase(MEMORY_EVAL_CASES[0], "claude-haiku-5-5", failing);
    expect(score.error).toBe("provider error 529");
    expect(score.captured).toBe(0);
  });
});

describe("the runner is staging-only", () => {
  const saved = process.env.RAILWAY_ENVIRONMENT_NAME;
  afterEach(() => { if (saved === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME; else process.env.RAILWAY_ENVIRONMENT_NAME = saved; });
  it("refuses outside staging", () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = "production";
    expect(isStagingServer()).toBe(false);
    expect(() => startEvalRun({ model: "claude-haiku-5-5", cases: MEMORY_EVAL_CASES })).toThrow(/staging site only/);
  });
  it("runs in the background on staging and reports progress", async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = "staging";
    const cases = MEMORY_EVAL_CASES.slice(0, 6);
    const run = startEvalRun({ model: "claude-haiku-5-5", cases, callModel: async (input) => perfectFor(cases.find(c => input.message.includes(c.newItems[0].text.slice(0, 30)))!)(input) });
    expect(run.status).toBe("running");
    for (let i = 0; i < 50 && run.status === "running"; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(currentEvalRun()?.status).toBe("finished");
    expect(run.scores).toHaveLength(6);
    expect(run.usage.calls).toBe(6);
  });
});
