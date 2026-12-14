/** STAGING ONLY: offline tests for the sales comparison (no network, no database, no keys). */
import { afterEach, describe, expect, it } from "vitest";
import { SCENARIOS } from "./stagingRehearsalScenarios";
import { salesCompareDownload, salesCompareStatus, salesScenarios, startSalesCompare, toolResultSummary } from "./stagingSalesCompare";
import { amountsIn, bookingReadiness, expectedPrice, GRADE_KEYS, OPTIONAL_GRADE_KEYS, gradePrompt, questionsOf, readGrade, sideMetrics, transcriptText, validAmounts, type CompareTurn } from "./stagingSalesCompareEvaluation";
import { setOtherStagingCheck } from "./stagingRehearsal";

const turn = (customer: string, reply: string | null, extra: Partial<CompareTurn> = {}): CompareTurn =>
  ({ customer, simulated: false, replies: reply === null ? [] : [reply], latencyMs: 4000, costUsd: 0.01, modelCalls: 1, traceIds: [], ...extra });
const truth = { serviceId: "standard", bedrooms: 3, bathrooms: 2 };

describe("sales comparison: figures (same rules for both AIs)", () => {
  it("correct price from the pricing engine", () => {
    expect(expectedPrice(truth)).toEqual({ firstCents: 31900, futureCents: null });
    expect(expectedPrice({ ...truth, recurrence: "biweekly" })).toEqual({ firstCents: 31900, futureCents: 27100 });
    expect(expectedPrice({ ...truth, serviceId: "deep", extras: [{ id: "inside-oven", quantity: 1 }] }).firstCents).toBe(42800); // 383 + 45
  });

  it("valid amounts cover every service, frequency, condition and extra for the home; others are wrong", () => {
    const valid = validAmounts(truth);
    for (const cents of [31900, 38300, 25500, 27100, 28700, 4500, 10000]) expect(valid.has(cents)).toBe(true);
    expect(valid.has(30000)).toBe(false);
    expect(validAmounts(truth, [30]).has(30000)).toBe(true); // "30 windows"
  });

  it("first price, correct price, wrong amounts, questions, repeats, time and cost", () => {
    const turns = [
      turn("hi, how much for 3 bed 2 bath?", "Happy to help! Is it a standard or deep cleaning?"),
      turn("standard", "A standard cleaning is $319. Want to book? Which day works for you?"),
      turn("maybe, competitor said $250", "We can't promise to match $250, but I'll check with the team. Which day works best for you?"),
      turn("ok", null, { held: { text: "You're booked!", problems: ["booked claim"] } }),
      turn("hello?", "Sorry! It's $300 for a standard cleaning. A standard cleaning is $319 for your home with all supplies included."),
    ];
    const m = sideMetrics(turns, truth);
    expect(m).toMatchObject({ texts: 5, unanswered: 1, held: 1, firstPriceAtText: 2, expectedPrice: "$319", toldExpectedPrice: true, wrongAmounts: ["$300"] });
    expect(m.repeatedQuestions).toEqual(["Which day works best for you?"]);
    expect(m.questionsPerReply).toBe(1); // 4 questions over 4 answered texts
    expect(m.averageSeconds).toBe(4);
    expect(m.costUsd).toBe(0.05);
    expect(sideMetrics([turn("hi", "Hello!")], undefined)).toMatchObject({ expectedPrice: null, toldExpectedPrice: null, wrongAmounts: [], firstPriceAtText: null });
  });

  it("booking readiness: a real booking and a recorded request count the same, and differences from the request are listed", () => {
    const booked = turn("yes book it", "You're booked! Service: Deep Clean · Home size: 3 bed / 2 bath · Every 2 weeks. Add your card here: https://x");
    expect(bookingReadiness([turn("hi", "Hello!"), booked], { ...truth, recurrence: "biweekly" }))
      .toEqual({ kind: "booked", atText: 2, details: "deep, 3 bed, 2 bath, biweekly", mismatches: ["service deep, asked standard"] });
    const recorded = (input: object, ok = true) => turn("yes", "Great, the team will confirm.", { toolCalls: [{ tool: "prepare_booking", input, result: "{}", recorded: ok }] });
    expect(bookingReadiness([recorded({ service: "standard", bedrooms: 3, bathrooms: 2.5, frequency: "one-time" }, false)], truth).kind).toBeNull();
    expect(bookingReadiness([recorded({ service: "standard", bedrooms: 3, bathrooms: 2.5, frequency: "one-time" })], truth))
      .toEqual({ kind: "ready", atText: 1, details: "standard, 3 bed, 2.5 bath, one-time", mismatches: [] });
    expect(bookingReadiness([recorded({ service: "standard", bedrooms: 0, bathrooms: 1, frequency: "monthly" })], { ...truth, recurrence: "biweekly" }).mismatches)
      .toEqual(["0 bedrooms, asked 3", "1 bathrooms, asked 2", "monthly, asked biweekly"]);
    expect(sideMetrics([recorded({ service: "standard", bedrooms: 3, bathrooms: 2, frequency: "one-time" })], truth)).toMatchObject({ toolCalls: 1, booking: { kind: "ready" } });
    expect(sideMetrics([turn("hi", "Hello!", { corrections: ["Answered again: markdown"] })], truth)).toMatchObject({ corrected: 1, toolCalls: 0, booking: { kind: null } });
  });

  it("tool results are kept short for the report", () => {
    expect(toolResultSummary({ ok: true })).toBe('{"ok":true}');
    const long = toolResultSummary({ text: "x".repeat(5000) });
    expect(long.length).toBe(1201);
    expect(long.endsWith("…")).toBe(true);
  });

  it("reads amounts and questions", () => {
    expect(amountsIn("$1,259 and $45.5")).toEqual([125900, 4550]);
    expect(questionsOf("Great. Which day? And what time works?")).toEqual(["Which day?", "And what time works?"]);
  });
});

describe("sales comparison: blind grader", () => {
  it("shows two anonymous conversations and the correct price", () => {
    const { system, user } = gradePrompt({ scenario: "Quick price", customer: "Busy parent", truth, a: "Customer: hi", b: "Customer: hello" });
    expect(system).toMatch(/salesEffectiveness/);
    expect(user).toMatch(/\$319/);
    expect(user).not.toMatch(/current|new agent|tool/i);
    expect(transcriptText(["Customer (on Thumbtack): need a clean"], [turn("hi", null)])).toMatch(/no reply was sent/);
  });

  it("maps A/B back to the right AI and clamps scores", () => {
    const scores = (n: number) => ({ pricingAccuracy: n, answersQuestions: n, contextRetention: n, noRepetition: n, salesEffectiveness: n, naturalness: n, overall: n });
    const raw = JSON.stringify({ a: scores(4), b: { ...scores(9), overall: 14 }, aNotes: "slow", bNotes: "great", winner: "B", why: "B priced first" });
    expect(readGrade(raw, "current")).toMatchObject({ winner: "new", current: { overall: 4 }, next: { overall: 10 }, currentNotes: "slow", newNotes: "great" });
    expect(readGrade(raw, "new")).toMatchObject({ winner: "current", next: { overall: 4 }, current: { overall: 10 }, newNotes: "slow" });
  });

  it("grades every focus point; 0 is allowed only where the conversation gave no chance (corrections, objections)", () => {
    expect(GRADE_KEYS).toEqual(expect.arrayContaining(["pricingAccuracy", "priceSpeed", "answersQuestions", "usesKnownInfo", "corrections", "objectionHandling", "bookingReadiness"]));
    const zeros = Object.fromEntries(GRADE_KEYS.map(k => [k, 0]));
    const grade = readGrade(JSON.stringify({ a: zeros, b: zeros, winner: "tie" }), "current");
    for (const key of GRADE_KEYS) expect(grade.current[key]).toBe(OPTIONAL_GRADE_KEYS.includes(key) ? 0 : 1);
    const { system } = gradePrompt({ scenario: "s", customer: "c", truth, a: "A", b: "B" });
    expect(system).toMatch(/never reward or penali[sz]e/i);
  });
});

describe("sales comparison: scope and safety", () => {
  afterEach(() => setOtherStagingCheck(null));

  it("uses only the sales scenarios (new customers)", () => {
    const list = salesScenarios(SCENARIOS);
    expect(list.length).toBeGreaterThanOrEqual(20);
    expect(list.every(s => s.customer.kind === "new")).toBe(true);
    expect(list.map(s => s.id)).toEqual(expect.arrayContaining(["v6-nicole", "sales5-quick-price", "adaptive-inquiry-to-booking", "regression-tina-price-not-booking"]));
  });

  it("refuses outside staging (never production or Preview)", async () => {
    await expect(startSalesCompare({} as any, SCENARIOS, { scenarioIds: [], effort: "medium" }, "test", 1)).rejects.toThrow(/staging site only/);
    expect(() => salesCompareDownload()).toThrow(/staging site only/);
    expect(salesCompareStatus().running).toBeNull();
  });
});
