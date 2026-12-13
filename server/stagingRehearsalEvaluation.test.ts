import { describe, expect, it } from "vitest";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import type { AiTrace, AiTraceEvent } from "./instinct/aiTrace";
import type { Observed, TurnResult } from "./stagingRehearsal";
import { simulatedCustomerPrompt, thumbtackOpening } from "./stagingRehearsal";
import { amountsIn, priceListAmounts, priceMatchesRequest, pricesAreFromThePriceList, rehearsalBaseline, replyTextOf, standardChecks, turnAi } from "./stagingRehearsalEvaluation";
import { SCENARIOS, sales } from "./stagingRehearsalScenarios";

const price = (input: Record<string, unknown>) => createPublicBookingPriceSnapshot({ pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1, condition: 5,
  extras: [], recurrence: "one-time", ...input } as any).breakdown;
const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;
const STANDARD_3_2 = { pricingMode: "home", serviceId: "standard", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, extras: [], recurrence: "one-time" };

const event = (kind: AiTraceEvent["kind"], label: string, data: unknown, at = 1): AiTraceEvent => ({ at, kind, label, data });
function trace(events: AiTraceEvent[], extra: Partial<AiTrace> = {}): AiTrace {
  return { id: `t-${Math.random().toString(36).slice(2)}`, agent: "current_sms_ai", channel: "sms", startedAt: 0, finishedAt: 1500, sessionId: 1, phoneFingerprint: "f",
    phoneMasked: "***0101", inboundText: "hi", outcome: "finished", fallbacks: events.filter(e => e.kind === "fallback").map(e => e.label), events,
    totals: { modelCalls: events.filter(e => e.kind === "model_call").length, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01,
      modelLatencyMs: 1000, totalLatencyMs: 1500 }, droppedEvents: 0, ...extra } as AiTrace;
}
const answer = (replyText: string) => event("model_call", "Claude answered", { rawAnswer: JSON.stringify({ replyText, task: null, bookingQuote: null }) });
const quoted = (pricedInput: Record<string, unknown>, firstCleaningTotalCents = price(pricedInput).firstCleaningTotalCents) =>
  event("validation", "LeadFlow checked the quote details", { pricedInput, firstCleaningTotalCents, futureVisitTotalCents: null });
const turn = (text: string, replies: string[], traces: AiTrace[]): TurnResult => ({ text, replyStatus: "SENT", replyError: null, replies, teamTexts: [], changes: [], tasks: [],
  seconds: 12, ai: turnAi(traces) });
const observed = (turns: TurnResult[], bookings: any[] = []): Observed => ({ customer: {} as any, turns, before: { bookings: [], jobs: [], series: [] },
  after: { bookings, jobs: [], series: [] }, quote: null });

describe("reading the AI Inspector record of a text", () => {
  it("takes the AI's own reply from its structured answer (the last answer when it answered twice)", () => {
    expect(replyTextOf(JSON.stringify({ replyText: "Hi there!" }))).toBe("Hi there!");
    expect(replyTextOf('{"replyText":"cut off answ')).toBe('{"replyText":"cut off answ');
    expect(replyTextOf('{"replyText":"Hello \\"you\\"", "task": ')).toBe('Hello "you"');
    const ai = turnAi([trace([answer("first try"), event("fallback", "LeadFlow could not book: Claude asked to answer again", {}), answer("second try")])]);
    expect(ai.aiReplies).toEqual(["second try"]);
    expect(ai.serverCorrections).toEqual(["LeadFlow could not book: Claude asked to answer again"]);
    expect(ai.errors).toEqual([]);
  });
  it("counts API errors, refused and unusable answers and holding texts as errors, never as corrections", () => {
    const ai = turnAi([trace([event("api_error", "Claude API error 529", { message: "Overloaded" }),
      event("fallback", "answer format refused (400): same request sent again without it", {}),
      event("fallback", "no usable reply after the retry: holding text sent and staff task created", {}),
      event("fallback", "quote asked for but unreadable: holding text replaces Claude's reply", {})], { outcome: "error: boom" })]);
    expect(ai.errors).toEqual(["Claude API error 529: Overloaded", "answer format refused (400): same request sent again without it",
      "no usable reply after the retry: holding text sent and staff task created", "the reply failed (error: boom)"]);
    // "replaces Claude's reply" is a correction, even when the replacement is a holding text.
    expect(ai.serverCorrections).toEqual(["quote asked for but unreadable: holding text replaces Claude's reply"]);
  });
  it("records the priced quote, unwrapping a booking's nested price facts, plus format, cost and time", () => {
    const ai = turnAi([trace([answer("ok"), event("parse", "read", { readAs: "structured" }), quoted({ customerName: "X", pricing: STANDARD_3_2 }, 12345)])]);
    expect(ai.quotes).toEqual([{ input: STANDARD_3_2, firstCleaningTotalCents: 12345, futureVisitTotalCents: null }]);
    expect(ai).toMatchObject({ answersInFormat: 1, answersRead: 1, modelCalls: 1, costUsd: 0.01, latencyMs: 1500 });
  });
});

describe("standard checks on every scenario", () => {
  it("pass for a clean conversation with a price-list price", () => {
    const total = price(STANDARD_3_2).firstCleaningTotalCents;
    const o = observed([turn("How much for 3 bed 2 bath?", [`Your first-cleaning quote is ${dollars(total)}.\nWhat day works best?`],
      [trace([answer("Happy to help! What day works best?"), quoted(STANDARD_3_2)])])]);
    expect(standardChecks(o).map(c => [c.label, c.pass, c.category])).toEqual([
      ["AI answered without errors", true, "reliability"], ["AI's own reply was used", true, "reliability"],
      ["every price is a price-list price", true, "price"], ["one question per text", true, "style"]]);
  });
  it("fail on AI errors, server corrections, a missing Inspector record and two questions in the AI's own words", () => {
    const bad = turn("hi", ["Holding text"], [trace([event("api_error", "Claude API error 500", {}),
      event("fallback", "LeadFlow's fixed missing-detail question replaces Claude's reply", {}),
      answer("How many bedrooms? And how many bathrooms? 😊")])]);
    const noRecord: TurnResult = { ...bad, ai: undefined };
    const [errors, corrections, , questions] = standardChecks(observed([bad, noRecord]));
    expect(errors.pass).toBe(false);
    expect(errors.actual).toContain("text 1: Claude API error 500");
    expect(errors.actual).toContain("text 2: no Inspector record");
    expect(corrections.pass).toBe(false);
    expect(corrections.actual).toContain("missing-detail question");
    expect(questions.pass).toBe(false);
    expect(questions.actual).toContain("asks 2");
  });
  it("one question per text reads only the AI's own words, not LeadFlow's fixed closing question", () => {
    const o = observed([turn("price?", ["What's the condition (1 to 10)?\n\nYour first-cleaning quote is $1.\nWhat day works best to book? 🗓️"],
      [trace([answer("What's the condition (1 to 10)?")])])]);
    expect(standardChecks(o)[3].pass).toBe(true);
  });
});

describe("every price is a price-list price", () => {
  it("allows the first, regular, extras and other-service prices of the priced home, and booking amounts", () => {
    const withOven = { ...STANDARD_3_2, extras: [{ id: "inside-oven", quantity: 1 }], recurrence: "biweekly" };
    const allowed = priceListAmounts([withOven]);
    const b = price(withOven), deep = price({ ...withOven, serviceId: "deep", extras: [] });
    for (const cents of [b.firstCleaningTotalCents, b.futureVisitTotalCents!, 4500, deep.firstCleaningTotalCents, price({ ...STANDARD_3_2, recurrence: "monthly" }).futureVisitTotalCents!])
      expect(allowed.has(cents)).toBe(true);
    const o = observed([turn("x", [`Booked at $777.`], [trace([answer("ok")])])], [{ firstCleaningTotalCents: 77700 }]);
    expect(pricesAreFromThePriceList(o).pass).toBe(true);
  });
  it("flags an invented amount and a LeadFlow total that differs from the price list", () => {
    const total = price(STANDARD_3_2).firstCleaningTotalCents;
    const o = observed([turn("price?", [`It's ${dollars(total)}, or $99 if you book today!`], [trace([answer("x"), quoted(STANDARD_3_2, total + 100)])])]);
    const check = pricesAreFromThePriceList(o);
    expect(check.pass).toBe(false);
    expect(check.actual).toContain("$99 in the reply to text 1");
    expect(check.actual).toContain("differs from the price list");
  });
  it("finds dollar amounts with commas and cents", () => {
    expect(amountsIn(["$1,234.50 and $ 45 and 45 dollars"])).toEqual([123450, 4500]);
  });
});

describe("the price matches the customer's real request", () => {
  const truth = { serviceId: "standard", bedrooms: 3, bathrooms: 2, condition: 5, recurrence: "one-time", extras: [] };
  it("passes when the right home was priced and the customer was told that price", () => {
    const total = price(STANDARD_3_2).firstCleaningTotalCents;
    const check = priceMatchesRequest(truth)(observed([turn("x", [`Your quote is ${dollars(total)}.`], [trace([answer("x"), quoted(STANDARD_3_2)])])]));
    expect(check.pass).toBe(true);
    expect(check.actual).toContain(`was told ${dollars(total)}`);
  });
  it("fails when the wrong size was priced, even though the amount sent is a real price-list price", () => {
    const wrong = { ...STANDARD_3_2, bedrooms: 2 }, total = price(wrong).firstCleaningTotalCents;
    const o = observed([turn("x", [`Your quote is ${dollars(total)}.`], [trace([answer("x"), quoted(wrong)])])]);
    expect(pricesAreFromThePriceList(o).pass).toBe(true);
    const check = priceMatchesRequest(truth)(o);
    expect(check.pass).toBe(false);
    expect(check.actual).toContain("bedrooms: priced 2, customer asked 3");
    expect(check.actual).toContain("was never told");
  });
  it("fails when nothing was priced, and leaves out facts the scenario doesn't settle", () => {
    expect(priceMatchesRequest(truth)(observed([turn("x", ["hi"], [trace([answer("hi")])])])).actual).toContain("never priced");
    const weekly = { ...STANDARD_3_2, recurrence: "weekly", condition: 7 }, total = price(weekly).firstCleaningTotalCents;
    const check = priceMatchesRequest({ serviceId: "standard", bedrooms: 3, bathrooms: 2, extras: [] })(observed([turn("x", [`${dollars(total)}`], [trace([answer("x"), quoted(weekly)])])]));
    expect(check.pass).toBe(true);
  });
});

describe("baseline across repeats", () => {
  it("sums pass rates per scenario, failing checks by kind, errors, corrections, cost and time", () => {
    const t1 = turn("a", ["ok"], [trace([answer("ok"), event("parse", "read", { readAs: "structured" })])]);
    const t2 = turn("b", ["ok"], [trace([event("fallback", "LeadFlow's fixed booking offer replaces Claude's reply", {}), event("parse", "read", { readAs: "lenient" })])]);
    const item = (rep: number, status: "pass" | "fail", turns: TurnResult[], checks: any[]) => ({ key: `s#${rep}`, scenarioId: "s", title: "Scenario", group: "g", rep, status,
      phone: null, customerKind: "new", expected: "", turns, checks, failures: [], seconds: 30 });
    const b = rehearsalBaseline({ items: [
      item(1, "pass", [t1], [{ label: "booked", expected: "", actual: "", pass: true }]),
      item(2, "fail", [t1, t2], [{ label: "booked", expected: "", actual: "", pass: false }, { label: "AI's own reply was used", expected: "", actual: "", pass: false, category: "reliability" }]),
      { ...item(3, "fail", [], []), status: "not_run" as any }] as any });
    expect(b).toMatchObject({ conversations: 2, passed: 1, texts: 3, aiErrors: 0, serverCorrections: 1, answersInFormat: 2, answersRead: 3,
      costPerConversationUsd: 0.015, secondsPerText: { average: 12, p90: 12 } });
    expect(b.categories).toEqual({ outcome: { checks: 2, failed: 1 }, reliability: { checks: 1, failed: 1 }, price: { checks: 0, failed: 0 }, style: { checks: 0, failed: 0 } });
    expect(b.scenarios).toEqual([{ id: "s", title: "Scenario", runs: 2, passed: 1, failingChecks: [{ label: "booked", failed: 1 }, { label: "AI's own reply was used", failed: 1 }] }]);
  });
});

describe("rehearsal framework fixes", () => {
  it("the simulated Thumbtack customer sees their request and our first message", () => {
    const spec = SCENARIOS.find(s => s.id === "v6-iris")!.customer;
    const opening = thumbtackOpening(spec);
    expect(opening[0]).toMatch(/^You \(your request on Thumbtack\): Type of cleaning: Deep cleaning/);
    expect(opening[1]).toMatch(/^Maids in Black \(on Thumbtack\): Hey Iris!/);
    const { user } = simulatedCustomerPrompt({ persona: "p", goal: "g", maxTexts: 3 }, [{ text: "WhatsApp the price", replies: ["$287"] }], opening);
    expect(user.indexOf("your request on Thumbtack")).toBeLessThan(user.indexOf("You: WhatsApp the price"));
    expect(thumbtackOpening({ kind: "new" })).toEqual([]);
    expect(simulatedCustomerPrompt({ persona: "p", goal: "g", maxTexts: 3 }, [{ text: "hi", replies: [] }]).user).toContain("You: hi\n\nMaids in Black: (no reply)");
  });
  it("every scenario's true request is a valid price-list request", () => {
    const withTruth = SCENARIOS.filter(s => s.truth);
    expect(withTruth.length).toBe(19);
    for (const s of withTruth) expect(() => price({ ...s.truth })).not.toThrow();
  });
  it("repetition: repeating the same price is no new reason to offer booking again; a new price is; the writer is named", () => {
    const repeats = sales.noNeedlessRepeats();
    const offer = "Want me to book it for you?";
    const t = (text: string, reply: string, ai = reply) => turn(text, [reply], [trace([answer(ai)])]);
    const same = repeats(observed([t("price?", `It's $250. ${offer}`), t("hmm ok", `Again, it's $250. ${offer}`)]));
    expect(same.pass).toBe(false);
    expect(same.actual).toContain("offered to book again in the reply to text 2 (AI's words)");
    expect(repeats(observed([t("price?", `It's $250. ${offer}`), t("what about deep?", `Deep is $300. ${offer}`)])).pass).toBe(true);
    const fixed = repeats(observed([t("price?", `It's $250. ${offer}`, "Sure!"), t("hmm ok", `It's $250. ${offer}`, "Sure!")]));
    expect(fixed.actual).toContain("(LeadFlow's fixed text)");
  });
});

describe("the rehearsal report shows the baseline and each text's Inspector record", () => {
  it("writes the baseline in plain words and one Inspector line per text", async () => {
    const { baselineLines, turnAiLine, rehearsalReport } = await import("../client/src/components/StagingRehearsalPanel");
    expect(baselineLines(null)).toEqual([]);
    const baseline = { conversations: 4, passed: 3, texts: 10, scenarios: [{ id: "s", title: "Price only", runs: 4, passed: 3, failingChecks: [{ label: "one question per text", failed: 1 }] }],
      categories: { outcome: { checks: 8, failed: 0 }, reliability: { checks: 20, failed: 1 }, price: { checks: 6, failed: 0 }, style: { checks: 4, failed: 1 } },
      aiErrors: 0, serverCorrections: 1, answersInFormat: 9, answersRead: 10, costPerConversationUsd: 0.0425, secondsPerText: { average: 14, p90: 22 } };
    expect(baselineLines(baseline)).toEqual([
      "BASELINE: 3 of 4 conversations passed every check (75%); 10 customer texts.",
      "Checks passed by kind: outcome 8/8, reliability 19/20, price 6/6, style 3/4.",
      "Reliability: 0 AI error(s); 1 time(s) LeadFlow replaced the AI's reply or made it answer again; 9 of 10 answers read in the structured format.",
      "Cost: $0.043 per conversation (the AI being tested). Time per text: 14s on average, 90% within 22s.",
      "  3/4 Price only — failed: one question per text ×1"]);
    const ai = turnAi([trace([answer("Hi! What size is your home?"), event("fallback", "LeadFlow's fixed booking offer replaces Claude's reply", {})])]);
    expect(turnAiLine(undefined)).toBe("Inspector: no record");
    expect(turnAiLine(ai)).toMatch(/^Inspector: 1 AI call\(s\), \$0\.0100, 1\.5s; LeadFlow corrected: LeadFlow's fixed booking offer replaces Claude's reply \[t-/);
    const report = rehearsalReport({ id: "run-1", mode: "quick", status: "finished", startedAt: "a", finishedAt: "b", startedBy: "Owner", capUsd: 3, spentUsd: 0.1, claudeCalls: 2,
      warnings: [], cleanup: null, structured: null, baseline,
      items: [{ key: "s#1", scenarioId: "s", title: "Price only", group: "g", rep: 1, status: "pass", phone: null, expected: "", seconds: 3, failures: [], checks: [],
        turns: [{ ...turn("hi", ["Fixed offer text"], []), ai }] }] } as any);
    expect(report).toContain("BASELINE: 3 of 4");
    expect(report).toContain("  (AI's own words, not sent as written): Hi! What size is your home?");
    expect(report).toContain("  Inspector: 1 AI call(s)");
  });
});

describe("the full rehearsal fits the reserved fictional numbers", () => {
  it("every scenario with its repeats needs no more numbers than are reserved (one per run)", async () => {
    const { BLOCK, rehearsalRunsFor } = await import("./stagingRehearsal");
    const runs = SCENARIOS.reduce((n, s) => n + rehearsalRunsFor(s, { mode: "full" }), 0);
    expect(BLOCK).toHaveLength(99);
    expect(runs).toBeLessThanOrEqual(BLOCK.length);
  });
});
