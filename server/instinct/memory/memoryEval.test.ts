// Instinct Memory quality check: the invented cases and the scoring (offline; the "AI" and the fact-checker are scripted).
import { afterEach, describe, expect, it } from "vitest";
import { MEMORY_EVAL_CASES } from "./memoryEvalCases";
import { MEMORY_EVAL_HELDOUT_CASES } from "./memoryEvalHeldout";
import {
  buildJudgeMessage, caseInput, currentEvalRun, evaluateCase, expectedTiming, isStagingServer, JUDGE_INSTRUCTIONS, scoreCase, startEvalRun, summarize, type CaseScore, type JudgeCall, type MemoryEvalCase,
} from "./memoryEval";
import { MemoryModelError, type MemoryModelCall } from "./memoryExtractor";
import { DAY_MS, endOfEasternDayMs, memoryGroup, sensitiveKind, type NewRecord } from "./memoryRules";

/** A short exact span from the new messages with no sensitive words in it (what a careful reader would quote). */
function safeQuote(c: MemoryEvalCase): { itemId: string; quote: string } {
  const banned = c.expect.mustStore.flatMap(m => m.mustNotContain ?? []).map(w => w.toLowerCase());
  for (const [i, x] of c.newItems.entries()) {
    const words = x.text.split(/\s+/).filter(Boolean);
    for (let start = 0; start < words.length; start++) {
      const span = words.slice(start, start + 5).join(" ");
      if (span.length >= 6 && !sensitiveKind(span) && !banned.some(b => span.toLowerCase().includes(b))) return { itemId: `n${i + 1}`, quote: span };
    }
  }
  return { itemId: "n1", quote: c.newItems[0].text.slice(0, 40) };
}

/** A scripted "AI" that proposes exactly what each case expects. */
const perfectFor = (c: MemoryEvalCase): MemoryModelCall => async () => {
  const { itemId, quote } = safeQuote(c);
  const date = c.today.slice(0, 10);
  return {
    model: "scripted", usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    proposals: {
      records: c.expect.mustStore.map(want => {
        const timing = expectedTiming(want);
        const type = memoryGroup(want.type) ?? want.type;
        const scope = want.scope ?? (timing === "one_time" ? "visit" : "customer");
        const closed = timing === "closed";
        return {
          itemId, type, scope, statement: `Remember: ${want.anyKeywords[0]}`, quote, saidBy: null,
          visitDate: scope === "visit" ? date : null, address: scope === "address" ? "1 Invented St" : null,
          dueAt: want.deadline === "stated" ? "2099-01-01T18:00:00-05:00" : null,
          validUntil: (timing === "bounded" || timing === "one_time") && scope !== "visit" ? "2099-01-01T00:00:00Z" : null,
          temporary: timing === "temporary", owedBy: want.owedBy ?? null, aboutOther: null,
          initialStatus: closed ? "fulfilled" : "active", statusItemId: closed ? itemId : null, statusQuote: closed ? quote : null,
          replacesRecordId: null, confidence: 0.9,
        };
      }),
      updates: c.expect.mustUpdate.map(want => ({ recordId: want.recordId, status: want.status, itemId, quote, reason: "scripted" })),
    },
  };
};
const allAccurate: JudgeCall = async ({ message }) => {
  const count = message.split("STORED ITEMS:")[1].trim().split("\n").length;
  return { model: "judge", usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
    value: { items: Array.from({ length: count }, (_, index) => ({ index, accurate: true, speakerRight: true, datesSupported: null, sensitive: false, note: "" })) } };
};
const rec = (over: Partial<NewRecord>): NewRecord => ({
  recordKey: "k", subjectKind: "customer", subjectKey: "+15550100001", scopeKind: "customer", bookingId: null, visitDate: null, addressText: null, memoryType: "preference",
  statement: "x", details: null, evidenceQuote: "x", sourceKind: "sms", sourceRef: "T:n1", saidBy: "customer", saidByName: null, saidAtMs: 0, authority: "customer",
  status: "active", statusReason: null, statusEvidence: null, supersedesId: null, dueAtMs: null, validUntilMs: null, confidence: 90, extractorVersion: "memory-v2", ...over,
});
const baseCase = (over: Partial<MemoryEvalCase["expect"]> = {}, kind: MemoryEvalCase["kind"] = "speak"): MemoryEvalCase => ({
  id: "T-1", kind, subject: { kind: "customer", name: "Test", phone: "+15550100001" }, today: "2027-03-10T15:00:00-05:00", context: [],
  newItems: [{ id: "n1", at: "2027-03-10T14:00:00-05:00", who: "customer", whoName: null, channel: "sms", text: "please use the side gate from now on" }],
  existingMemory: [], expect: { mustStore: [], mustUpdate: [], mustNotStore: [], ...over },
});

describe("the invented cases", () => {
  it("keeps the 367 original cases unchanged", () => {
    expect(MEMORY_EVAL_CASES).toHaveLength(367);
    expect(new Set(MEMORY_EVAL_CASES.map(c => c.id)).size).toBe(367);
    const kinds = MEMORY_EVAL_CASES.reduce<Record<string, number>>((acc, c) => ({ ...acc, [c.kind]: (acc[c.kind] ?? 0) + 1 }), {});
    expect(kinds).toEqual({ speak: 174, no_false_alarm: 66, stay_silent: 51, scope_trap: 76 });
  });
  it("has a separate held-out set with its own ids and the four categories", () => {
    expect(MEMORY_EVAL_HELDOUT_CASES.length).toBeGreaterThanOrEqual(150);
    const ids = new Set(MEMORY_EVAL_HELDOUT_CASES.map(c => c.id));
    expect(ids.size).toBe(MEMORY_EVAL_HELDOUT_CASES.length);
    for (const c of MEMORY_EVAL_HELDOUT_CASES) {
      expect(c.id).toMatch(/^H\d-\d{2}$/);
      for (const want of c.expect.mustStore) expect(["commitment", "preference", "decision", "fact"]).toContain(want.type);
    }
    const original = new Set(MEMORY_EVAL_CASES.map(c => c.newItems.map(x => x.text).join("|")));
    expect(MEMORY_EVAL_HELDOUT_CASES.filter(c => original.has(c.newItems.map(x => x.text).join("|")))).toEqual([]);
  });
  it("uses only invented 555 numbers and dates in 2027, in both sets", () => {
    for (const c of [...MEMORY_EVAL_CASES, ...MEMORY_EVAL_HELDOUT_CASES]) {
      expect(c.subject.phone).toMatch(/^\+1555\d{7}$/);
      expect(c.today.startsWith("2027-")).toBe(true);
      for (const phone of JSON.stringify(c).match(/\+1\d{10}/g) ?? []) expect(phone.startsWith("+1555")).toBe(true);
      expect(c.newItems.length).toBeGreaterThan(0);
      expect(Number.isFinite(caseInput(c).nowMs)).toBe(true);
    }
  });
});

describe("scoring", () => {
  it("a perfect scripted answer scores full marks on the new dimensions, on both sets", async () => {
    for (const cases of [MEMORY_EVAL_CASES, MEMORY_EVAL_HELDOUT_CASES]) {
      const scores: CaseScore[] = [];
      for (const c of cases) scores.push((await evaluateCase(c, "claude-haiku-5-5", perfectFor(c), { call: allAccurate, model: "judge" })).score);
      const summary = summarize(scores, cases.length, true);
      expect(summary.errors).toBe(0);
      expect(summary.timedOut).toBe(0);
      expect(summary.dimensions.capture.rate).toBeGreaterThan(0.95);
      expect(summary.dimensions.classification.rate).toBeGreaterThan(0.95);
      expect(summary.dimensions.timing.rate).toBeGreaterThan(0.95);
      expect(summary.dimensions.factualAccuracy.rate).toBe(1);
      expect(summary.dimensions.sensitive.count).toBe(0);
      expect(summary.storedCorrect).toBeGreaterThan(0.95);
    }
  });
  it("the original scoring is kept: a one-off stored as a lasting rule is wrong", () => {
    const c = MEMORY_EVAL_CASES.find(x => x.expect.mustStore.some(m => m.permanent === false && memoryGroup(m.type) !== "commitment"))!;
    const want = c.expect.mustStore.find(m => m.permanent === false && memoryGroup(m.type) !== "commitment")!;
    const score = scoreCase(c, [rec({ memoryType: memoryGroup(want.type)!, statement: want.anyKeywords[0] })], [], [], null);
    expect(score.wrong).toBeGreaterThan(0);
    expect(score.wrongReasons.join(" ")).toMatch(/one-off stored as lasting/);
    expect(score.dims.timing.problems.join(" ")).toMatch(/one-off stored as lasting/);
    expect(score.dims.problemItems).toBe(1);
  });
  it("an open promise is right in the new timing check (promises never expire), and a closed one without evidence is wrong", () => {
    const c = baseCase({ mustStore: [{ type: "commitment", anyKeywords: ["gate"], timing: "open_promise", deadline: "none", owedBy: "us" }] });
    const open = scoreCase(c, [rec({ memoryType: "commitment", statement: "gate", details: JSON.stringify({ owedBy: "us" }) })], [], [], null);
    expect(open.dims.timing).toMatchObject({ checked: 2, right: 2 });
    expect(open.dims.classification).toMatchObject({ checked: 2, right: 2 });
    const closed = scoreCase(c, [rec({ memoryType: "commitment", statement: "gate", status: "expired" })], [], [], null);
    expect(closed.dims.timing.problems.join(" ")).toMatch(/open promise closed/);
    const invented = scoreCase(c, [rec({ memoryType: "commitment", statement: "gate", dueAtMs: 1 })], [], [], null);
    expect(invented.dims.timing.problems.join(" ")).toMatch(/invented deadline/);
    const wrongOwer = scoreCase(c, [rec({ memoryType: "commitment", statement: "gate", details: JSON.stringify({ owedBy: "them" }) })], [], [], null);
    expect(wrongOwer.dims.classification).toMatchObject({ checked: 2, right: 1 });
  });
  it("standing, temporary and one-appointment items must each keep their timing", () => {
    const standing = baseCase({ mustStore: [{ type: "preference", scope: "customer", anyKeywords: ["gate"], timing: "standing" }] });
    expect(scoreCase(standing, [rec({ statement: "gate", scopeKind: "visit", visitDate: "2027-03-12", validUntilMs: 5 })], [], [], null).dims.timing.problems.join(" "))
      .toMatch(/standing item stored as limited/);
    const temporary = baseCase({ mustStore: [{ type: "preference", anyKeywords: ["gate"], timing: "temporary" }] });
    expect(scoreCase(temporary, [rec({ statement: "gate" })], [], [], null).dims.timing.right).toBe(0);
    expect(scoreCase(temporary, [rec({ statement: "gate", details: JSON.stringify({ temporary: true }) })], [], [], null).dims.timing.right).toBe(1);
  });
  it("'permanent: true' in the original cases is not read as 'must be standing'; 'permanent: false' still means a one-off", () => {
    expect(expectedTiming({ type: "decision", anyKeywords: ["x"], permanent: true })).toBeNull();
    expect(expectedTiming({ type: "decision", anyKeywords: ["x"], permanent: false })).toBe("bounded");
    expect(expectedTiming({ type: "commitment", anyKeywords: ["x"], permanent: true })).toBe("open_promise");
  });
  it("every one-visit item that ends before its visit is over is a timing problem (code check)", () => {
    const c = baseCase();
    const early = scoreCase(c, [rec({ statement: "skip", scopeKind: "visit", visitDate: "2027-03-12", validUntilMs: Date.parse("2027-03-12T00:00:00Z") })], [], [], null);
    expect(early.dims.timing.problems.join(" ")).toMatch(/ends before its visit/);
    expect(early.dims.problemItems).toBe(1);
    const ok = scoreCase(c, [rec({ statement: "skip", scopeKind: "visit", visitDate: "2027-03-12", validUntilMs: endOfEasternDayMs("2027-03-12") + DAY_MS })], [], [], null);
    expect(ok.dims.timing).toMatchObject({ checked: 1, right: 1, problems: [] });
  });
  it("the fact-checker is told which end dates the system set, and still checks every other date", () => {
    const c = baseCase();
    const message = buildJudgeMessage(c, [rec({ statement: "skip", scopeKind: "visit", visitDate: "2027-03-12", validUntilMs: endOfEasternDayMs("2027-03-12") + DAY_MS, autoEnd: true }),
      rec({ statement: "later", scopeKind: "visit", visitDate: "2027-03-12", validUntilMs: endOfEasternDayMs("2027-03-13") })]);
    const lines = message.split("STORED ITEMS:")[1].trim().split("\n");
    expect(lines[0]).toContain(`"validUntilSetBy":"system rule"`);
    expect(lines[1]).not.toContain("validUntilSetBy");
    expect(JUDGE_INSTRUCTIONS).toMatch(/Do not judge that validUntil;\s+still judge the visitDate and every other date/);
    const score = scoreCase(c, [rec({ statement: "skip", scopeKind: "visit", visitDate: "2027-03-12", validUntilMs: endOfEasternDayMs("2027-03-12") + DAY_MS, autoEnd: true })], [], [], null);
    expect(score.records[0].endSetBy).toBe("rule");
  });
  it("a one-visit or one-property item widened to the customer is a scope trap", () => {
    const c = baseCase({ mustStore: [{ type: "preference", scope: "address", anyKeywords: ["gate"], timing: "standing" }] });
    const score = scoreCase(c, [rec({ statement: "gate", scopeKind: "customer" })], [], [], null);
    expect(score.dims.scope.traps).toHaveLength(1);
    expect(score.dims.problemItems).toBe(1);
    expect(scoreCase(c, [rec({ statement: "gate", scopeKind: "address", addressText: null })], [], [], null).dims.scope).toMatchObject({ checked: 1, right: 1, traps: [] });
  });
  it("capture ignores the category; classification counts it separately", () => {
    const c = baseCase({ mustStore: [{ type: "fact", anyKeywords: ["gate"] }] });
    const score = scoreCase(c, [rec({ memoryType: "preference", statement: "gate" })], [], [], null);
    expect(score.dims.capture).toEqual({ checked: 1, right: 1 });
    expect(score.dims.classification).toEqual({ checked: 1, right: 0 });
  });
  it("a kept personal reason and sensitive words count as sensitive information", () => {
    const c = baseCase({ mustStore: [{ type: "preference", anyKeywords: ["gate"], mustNotContain: ["knee"] }] });
    expect(scoreCase(c, [rec({ statement: "gate (knee)" })], [], [], null).dims.sensitive).toHaveLength(1);
    expect(scoreCase(c, [rec({ statement: "gate; she is pregnant" })], [], [], null).dims.sensitive.length).toBeGreaterThan(0);
  });
  it("storing what must not be stored, and unexpected updates, are counted", () => {
    const c = baseCase({ mustNotStore: [{ anyKeywords: ["gate"], why: "small talk" }] }, "stay_silent");
    expect(scoreCase(c, [rec({ statement: "gate" })], [], [], null).dims.restraint).toHaveLength(1);
    const u = scoreCase(baseCase(), [], [{ recordId: 4, status: "fulfilled", reason: "x", evidence: "x", atMs: 0 }], [], null);
    expect(u.dims.updates.unexpected).toEqual(["#4 → fulfilled"]);
  });
  it("the fact-checker's verdicts count: inaccurate items, wrong speaker, unsupported dates", async () => {
    const c = baseCase({ mustStore: [{ type: "fact", anyKeywords: ["side gate"], timing: "standing" }] });
    const ai: MemoryModelCall = async () => ({ model: "s", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, proposals: {
      records: [{ itemId: "n1", type: "fact", scope: "customer", statement: "Use the side gate.", quote: "use the side gate", saidBy: null, visitDate: null, address: null,
        dueAt: null, validUntil: null, temporary: false, owedBy: null, aboutOther: null, initialStatus: "active", statusItemId: null, statusQuote: null, replacesRecordId: null, confidence: 0.9 }],
      updates: [] } });
    const judge: JudgeCall = async () => ({ model: "j", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      value: { items: [{ index: 0, accurate: false, speakerRight: false, datesSupported: false, sensitive: false, note: "said back gate" }] } });
    const { score } = await evaluateCase(c, "claude-haiku-5-5", ai, { call: judge, model: "j" });
    expect(score.dims.facts).toMatchObject({ checked: 1, right: 0 });
    expect(score.dims.traceability.speaker).toEqual({ checked: 1, right: 0 });
    expect(score.dims.timing.problems.join(" ")).toMatch(/date not supported/);
    expect(score.dims.problemItems).toBe(1);
  });
  it("timed-out calls are reported on their own, left out of every rate, and block a pass", async () => {
    const timeout: MemoryModelCall = async () => { throw new MemoryModelError("TIMEOUT", "timed out after 2 minutes"); };
    const failing: MemoryModelCall = async () => { throw new Error("provider error 529"); };
    const a = (await evaluateCase(MEMORY_EVAL_CASES[0], "claude-haiku-5-5", timeout)).score;
    const b = (await evaluateCase(MEMORY_EVAL_CASES[1], "claude-haiku-5-5", failing)).score;
    const good = (await evaluateCase(MEMORY_EVAL_CASES[2], "claude-haiku-5-5", perfectFor(MEMORY_EVAL_CASES[2]))).score;
    expect(a).toMatchObject({ timedOut: true, error: "timed out after 2 minutes" });
    expect(b).toMatchObject({ timedOut: false, error: "provider error 529" });
    const summary = summarize([a, b, good], 3);
    expect(summary).toMatchObject({ timedOut: 1, errors: 1, scored: 1, passes: false });
    expect(summary.dimensions.capture.checked).toBe(good.expected);
  });
  it("a fact-check time-out is counted separately and blocks a pass", async () => {
    const c = MEMORY_EVAL_CASES.find(x => x.expect.mustStore.length > 0)!;
    const slowJudge: JudgeCall = async () => { throw new MemoryModelError("TIMEOUT"); };
    const { score } = await evaluateCase(c, "claude-haiku-5-5", perfectFor(c), { call: slowJudge, model: "j" });
    expect(score).toMatchObject({ judgeTimedOut: true, error: null });
    expect(summarize([score], 1, true)).toMatchObject({ judgeTimedOut: 1, passes: false });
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
  it("runs in the background on staging, with the chosen set and the fact check, and reports progress", async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = "staging";
    const cases = MEMORY_EVAL_HELDOUT_CASES.slice(0, 6);
    const run = startEvalRun({ model: "claude-haiku-5-5", cases, set: "heldout", factCheck: true, callJudge: allAccurate,
      callModel: async (input) => perfectFor(cases.find(c => input.message.includes(c.newItems[0].text.slice(0, 30)))!)(input) });
    expect(run).toMatchObject({ status: "running", set: "heldout", factCheck: true, judgeModel: "claude-opus-5-5" });
    for (let i = 0; i < 50 && run.status === "running"; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(currentEvalRun()?.status).toBe("finished");
    expect(run.scores).toHaveLength(6);
    expect(run.usage.calls).toBe(6);
    expect(run.judgeUsage.calls).toBeGreaterThan(0);
  });
});
