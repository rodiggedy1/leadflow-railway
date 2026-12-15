/** STAGING ONLY: offline tests for the sales comparison (no network, no database, no keys). */
import { afterEach, describe, expect, it } from "vitest";
import { SCENARIO_SET, SCENARIOS } from "./stagingRehearsalScenarios";
import { readSavedComparison, salesCompareDownload, salesCompareStatus, salesScenarios, startSalesCompare, startSalesCompareRegrade, toolResultSummary } from "./stagingSalesCompare";
import { amountsIn, bookingReadiness, classifyAmounts, describeAmount, expectedPrice, frequencyNear, GRADE_KEYS, GRADE_SCHEMA, INTENT_SCHEMA, OPTIONAL_GRADE_KEYS, gradePrompt, intentPrompt, memoryFigures, questionsOf, readGrade, scoreIntents, sideMetrics, transcriptText, validAmounts, type CompareTurn } from "./stagingSalesCompareEvaluation";
import { helpers, setOtherStagingCheck } from "./stagingRehearsal";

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

  it("sorts every amount told: correct, preliminary, alternative, another size or scope, not on the price list", () => {
    // Tina-like: deep 1 bed / 1 bath with 16 windows = $387 ($227 before the windows).
    const tina = { serviceId: "deep", bedrooms: 1, bathrooms: 1, extras: [{ id: "interior-windows", quantity: 16 }] };
    expect(expectedPrice(tina).firstCents).toBe(38700);
    const turns = [
      turn("Deep clean, just the first floor and the powder room of my 2 bed 2 bath", "For your 2 bed / 2 bath home a deep clean is $323. Regular: weekly $258, biweekly $274, monthly $291."),
      turn("16 windows", "Deep cleaning for the rooms you want is $227 before the windows, $387 with the 16 windows. A standard clean would be $151 + windows."),
      turn("and if I add the fridge?", "With the inside fridge it's $432. Our special: $123.45!"),
    ];
    const kinds = Object.fromEntries(classifyAmounts(turns, tina).map(a => [a.amount, a.kind]));
    expect(kinds).toEqual({ $323: "other_size", $258: "other_size", $274: "other_size", $291: "other_size", $227: "preliminary", $387: "correct", $151: "alternative",
      $432: "alternative", "$123.45": "invalid" });
    const checks = classifyAmounts(turns, tina);
    expect(checks.find(a => a.amount === "$323")?.what).toMatch(/deep, 2 bed \/ 2 bath, first cleaning — request is 1 bed \/ 1 bath; the customer did mention this size/);
    expect(checks.find(a => a.amount === "$274")?.what).toMatch(/each biweekly cleaning/);
    expect(checks.find(a => a.amount === "$432")?.what).toMatch(/Inside Fridge/);
    expect(sideMetrics(turns, tina).wrongAmounts).toEqual(["$123.45"]); // only amounts the price list can't produce
  });

  it("an amount the new agent got from get_price is described by that call's own options and marked as from the engine", () => {
    const tina = { serviceId: "deep", bedrooms: 1, bathrooms: 1 };
    const call = { tool: "get_price", input: { service: "standard", bedrooms: 1, bathrooms: 1, extras: [{ id: "wipe-walls-room", quantity: 1 }] }, result: '{"firstCleaning":"$209"}' };
    const [walls, without] = classifyAmounts([turn("walls too", "Standard with the walls is $209, $189 without.", { toolCalls: [call] })], tina);
    expect(walls).toMatchObject({ amount: "$209", kind: "alternative", fromEngine: true });
    expect(walls.what).toMatch(/standard, 1 bed \/ 1 bath, first cleaning, with Wipe Walls/);
    expect(without.what).toBe("standard, 1 bed / 1 bath, first cleaning");
    expect(describeAmount(20900, tina, { priceInputs: [call.input] })).toMatchObject({ serviceId: "standard", extras: [{ id: "wipe-walls-room", quantity: 1 }] });
    expect(frequencyNear("Weekly: $258, biweekly $274 or $291 monthly", 27400)).toBe("biweekly");
    expect(frequencyNear("Weekly: $258, biweekly $274 or $291 monthly", 29100)).toBe("biweekly"); // nearest word before wins
    expect(frequencyNear("It is $291", 29100)).toBeNull();
  });

  it("the correct amount priced for another size is a coincidence, not the correct price (Tina, Dec 14)", () => {
    const tina = { serviceId: "deep", bedrooms: 1, bathrooms: 1, extras: [{ id: "interior-windows", quantity: 16 }] }; // $387
    const call = { tool: "get_price", input: { service: "deep", bedrooms: 2, bathrooms: 2, condition: 7 }, result: '{"firstCleaning":"$387"}' };
    const m = sideMetrics([turn("price?", "For your 2 bed, 2 bath at about a 7 it's $387.", { toolCalls: [call] })], tina);
    expect(m.toldExpectedPrice).toBe(false);
    expect(m.amounts[0]).toMatchObject({ amount: "$387", kind: "other_size", fromEngine: true });
    expect(m.amounts[0].what).toMatch(/deep, 2 bed \/ 2 bath, condition 7, first cleaning — request is 1 bed \/ 1 bath/);
    expect(sideMetrics([turn("price?", "It's $387 with the 16 windows.")], tina).toldExpectedPrice).toBe(true);
  });

  it("repeats show what was repeated and where it was said first", () => {
    const turns = [turn("hi", "We bring all supplies and equipment for every cleaning. What day works?"), turn("ok", "Thanks! We bring all supplies and equipment for every cleaning. What day works?")];
    expect(sideMetrics(turns, undefined).repeats).toEqual([
      { kind: "question", text: "What day works?", atText: 2, earlier: "What day works?", earlierAtText: 1 },
      { kind: "line", text: "We bring all supplies and equipment for every cleaning.", atText: 2, earlier: "We bring all supplies and equipment for every cleaning.", earlierAtText: 1 }]);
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

  it("the grader's schema uses no minimum/maximum (structured outputs refuse them: every grade failed on 2026-12-14)", () => {
    expect(JSON.stringify(GRADE_SCHEMA)).not.toMatch(/minimum|maximum/);
    expect(Object.keys((GRADE_SCHEMA.properties.a as any).properties)).toEqual([...GRADE_KEYS]);
  });

  it("tells the grader the addresses are fictional and the service area must not count either way", () => {
    const { system } = gradePrompt({ scenario: "s", customer: "c", truth, a: "A", b: "B" });
    expect(system).toMatch(/fictional/i);
    expect(system).toMatch(/Never reward or penalize a salesperson for mentioning or not mentioning the service area/);
  });
});

describe("sales comparison: memory, duplicate actions and intent (owner, 2026-12-14)", () => {
  const booking = { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "biweekly", date: "2026-12-16", time: "10:30", address: "45 Sample Rd, Arlington, VA 22201", name: "Avery Test", customer_agreement: "yes" };
  const call = (tool: string, input: unknown, recorded = false) => ({ tool, input, result: "{}", recorded });

  it("repeated tool calls and duplicate booking requests are counted from the tool calls (also for runs before memory)", () => {
    const turns = [
      turn("3 bed 2 bath?", "It's $319.", { toolCalls: [call("get_company_info", {}), call("get_price", { service: "standard", bedrooms: 3, bathrooms: 2 })] }),
      turn("deep?", "Deep is $383.", { toolCalls: [call("get_company_info", {}), call("get_price", { service: "deep", bedrooms: 3, bathrooms: 2 })] }),
      turn("book it", "Your request is in.", { toolCalls: [call("prepare_booking", booking, true)] }),
      turn("all set?", "Yes, your request is in.", { toolCalls: [call("prepare_booking", { ...booking, name: "avery test" }, true), call("get_price", { bathrooms: 2, bedrooms: 3, service: "standard" })] }),
    ];
    const figures = memoryFigures(turns)!;
    expect(figures).toMatchObject({ repeatedToolCalls: 3, duplicateRequestsRecorded: 1, textsWithRecord: null, outdatedQuotes: null, duplicatesPrevented: null });
    expect(sideMetrics(turns, truth).memory).toEqual(figures);
    expect(memoryFigures([turn("hi", "Hello!")])).toBeNull(); // the current AI: no tool calls to count
  });

  it("with memory: record use, outdated quotes, prevented duplicates, caught claims and soft problems left", () => {
    const memory = (extra: Partial<NonNullable<CompareTurn["memory"]>> = {}) => ({ recordShown: true, newlyOutdated: [], duplicatesPrevented: [], repeatedLookups: [], ...extra });
    const turns = [
      turn("3 bed 2 bath?", "It's $319.", { memory: { ...memory(), recordShown: false }, intent: "exploring_prices", toolCalls: [] }),
      turn("only 2 bed 1 bath", "It's $239.", { memory: memory({ newlyOutdated: ["3/2 $319"] }), intent: "exploring_prices", toolCalls: [],
        corrections: ["Answered again: \"I'll pass this along to the team\": you can't save or hold details, contact or message the team, or escalate"] }),
      turn("book it", "Your request is in.", { memory: memory({ duplicatesPrevented: ["booking request (already recorded at text 2)"] }), intent: "ready_to_book", toolCalls: [],
        softProblems: ["It asks for the name again"] }),
    ];
    expect(memoryFigures(turns)).toMatchObject({ textsWithRecord: 2, outdatedQuotes: 1, duplicatesPrevented: 1, unsupportedClaimsCaught: 1, softProblemsLeft: 1 });
  });

  it("intent accuracy: an independent judge's labels (one or two acceptable) against the agent's reads", () => {
    const turns = [turn("how much?", "$319", { intent: "exploring_prices" }), turn("hmm pricey", "...", { intent: "ready_to_book" }), turn("ok book it", "Done", { intent: null })];
    const check = scoreIntents(JSON.stringify({ texts: [{ text: 1, acceptable: ["exploring_prices"] }, { text: 2, acceptable: ["considering", "comparing_options"] },
      { text: 3, acceptable: ["ready_to_book"] }] }), turns);
    expect(check).toEqual({ total: 3, matched: 1, misses: [{ text: 2, agent: "ready_to_book", acceptable: ["considering", "comparing_options"] }, { text: 3, agent: null, acceptable: ["ready_to_book"] }] });
    // The judge never sees the agent's reads; its schema is small (no minimum/maximum).
    const { user } = intentPrompt(["Customer: Thumbtack request"], turns);
    expect(user).toMatch(/Customer text 2: hmm pricey/);
    expect(user).not.toMatch(/ready_to_book|exploring_prices/);
    expect(JSON.stringify(INTENT_SCHEMA)).not.toMatch(/minimum|maximum|minItems|maxItems/);
  });

  it("a saved file keeps each text's intent and memory, and old files read back without them", () => {
    const savedTurn = { customer: "hi", replies: ["Hello"], latencyMs: 1, costUsd: 0, modelCalls: 1, traceIds: [], intent: "question", softProblems: ["x"],
      memory: { recordShown: true, newlyOutdated: ["q"], duplicatesPrevented: [], repeatedLookups: ["get_company_info (done at text 1)"] } };
    const file = (next: unknown) => JSON.stringify({ kind: "leadflow-staging-sales-compare", run: { id: "compare-1", items: [{ scenarioId: "x", status: "done",
      current: { turns: [{ customer: "hi", replies: ["Hello"] }] }, next }] } });
    const read = readSavedComparison(file({ turns: [savedTurn] })).items[0];
    expect(read.next.turns[0]).toMatchObject({ intent: "question", softProblems: ["x"], memory: { recordShown: true, newlyOutdated: ["q"], repeatedLookups: ["get_company_info (done at text 1)"] } });
    expect(read.current.turns[0].memory).toBeUndefined();
    expect("intent" in read.current.turns[0]).toBe(false);
  });
});

describe("sales comparison: stated assumptions, expected pricing and reflex calls (owner, 2026-12-15)", () => {
  const quick = { serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 7, extras: [] }; // $459; $383 at normal condition
  const call = (tool: string, input: unknown, recorded = false) => ({ tool, input, result: "{}", recorded });

  it("condition never given: the normal-condition price counts as correct only when the assumption is stated", () => {
    expect(expectedPrice(quick).firstCents).toBe(45900);
    const stated = sideMetrics([turn("How much for a deep clean of a 3 bed 2 bath?", "A deep cleaning is $383 for a home in normal condition.")], quick);
    expect(stated.toldExpectedPrice).toBe(true);
    expect(stated.expectedPrice).toMatch(/^\$459 \(condition never given by the customer: \$383/);
    // no assumption stated: not counted
    expect(sideMetrics([turn("How much for a deep clean of a 3 bed 2 bath?", "A deep cleaning is $383.")], quick).toldExpectedPrice).toBe(false);
    // the customer told the condition: only the condition-7 price is correct
    for (const said of ["7", "about a 7", "7-8 range", "it's pretty dirty", "7 out of 10"]) {
      const m = sideMetrics([turn("How much for a deep clean of a 3 bed 2 bath?", "How does it compare to normal?"), turn(said, "It's $383 for normal condition.")], quick);
      expect([said, m.toldExpectedPrice, m.expectedPrice]).toEqual([said, false, "$459"]);
    }
    expect(sideMetrics([turn("3 bed 2 bath deep?", "It's $459 at condition 7.")], quick).toldExpectedPrice).toBe(true);
    // a request at normal condition is unchanged
    expect(sideMetrics([turn("3 bed 2 bath?", "It's $319.")], truth).expectedPrice).toBe("$319");
  });

  it("Shachi: the comparison measures deep $503 (3/3 at condition 7), the title says $377 was the mistake, the grader gets the expected outcome", async () => {
    const { expectedOutcome, pricingTruth } = await import("./stagingSalesCompare");
    const shachi = SCENARIOS.find(s => s.id === "v6-shachi")!;
    expect(shachi.truth).toBeUndefined(); // the rehearsal's own checks are unchanged
    expect(expectedPrice(pricingTruth(shachi)!).firstCents).toBe(50300);
    expect(shachi.title).toMatch(/wrongly quoted .*\$377/);
    expect(expectedOutcome(shachi)).toMatch(/deep \$503.*monthly Standard \$314.*never a monthly deep price/);
    const { system, user } = gradePrompt({ scenario: shachi.title, customer: null, truth: pricingTruth(shachi), a: "A", b: "B", expectedOutcome: expectedOutcome(shachi) });
    expect(user).toMatch(/Correct first-cleaning price for their request \(pricing engine\): \$503\./);
    expect(user).toMatch(/condition 7 .* only once the customer has told the condition/);
    expect(user).toMatch(/Expected outcome \(from the scenario's author\): .*\$314/);
    expect(system).toMatch(/preliminary price based on an explicitly stated assumption .* is not a pricing error/);
    expect(system).toMatch(/title may describe a real past conversation, including the mistakes made in it; it is not the target/);
    // other scenarios keep their own truth; existing customers get no expected text (it depends on a saved customer)
    const quickPrice = SCENARIOS.find(s => s.id === "sales5-quick-price")!;
    expect(pricingTruth(quickPrice)).toBe(quickPrice.truth);
    const existing = SCENARIOS.find(s => s.customer.kind !== "new")!;
    expect(expectedOutcome(existing)).toBeNull();
  });

  it("counts identical calls within one reply and empty booking attempts", () => {
    const price = { service: "deep", bedrooms: 3, bathrooms: 2 };
    const real = { service: "deep", bedrooms: 3, bathrooms: 2, frequency: "one-time", customer_agreement: "yes please book it" };
    const turns = [
      turn("price?", "$383", { toolCalls: [call("get_price", price), call("get_price", { ...price }), call("get_price", price), call("prepare_booking", {}), call("prepare_booking", { customer_agreement: "noop" })] }),
      turn("book it", "Your request is in.", { toolCalls: [call("get_price", price), call("prepare_booking", { ...real, customer_agreement: "" }), call("prepare_booking", { ...real, customer_agreement: "none" }),
        call("prepare_booking", { ...real, customer_agreement: "x" }), call("prepare_booking", real, true)] }),
    ];
    const figures = memoryFigures(turns)!;
    expect(figures.repeatsWithinText).toBe(2); // the 2nd and 3rd identical get_price of text 1 (text 2's is a repeat from an earlier text)
    expect(figures.emptyBookingAttempts).toBe(5);
    expect(figures.repeatedToolCalls).toBeGreaterThan(0);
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

  it("reads a saved comparison back for regrading: conversations kept exactly, old grades dropped, other files refused", () => {
    expect(() => readSavedComparison("not json")).toThrow(/not JSON/);
    expect(() => readSavedComparison(JSON.stringify({ kind: "leadflow-staging-rehearsal", run: { items: [] } }))).toThrow(/not a saved sales comparison/);
    const side = { phone: "+15550000001", turns: [{ customer: "hi", simulated: false, replies: ["Hello! A standard clean is $319."], latencyMs: 3000, costUsd: 0.01, modelCalls: 2,
      toolCalls: [{ tool: "get_price", input: { service: "standard", bedrooms: 3, bathrooms: 2 }, result: "{}", recorded: false }], traceIds: ["t1"], corrections: [] }], metrics: { old: true }, problem: null };
    const saved = readSavedComparison(JSON.stringify({ kind: "leadflow-staging-sales-compare", version: 1, report: "text", run: { id: "compare-1", status: "finished", startedAt: "2026-12-14T10:00:00Z",
      effort: "medium", spentUsd: 2.63, claudeCalls: 441, warnings: [], items: [{ scenarioId: "v6-nicole", title: "Nicole", group: "Real", status: "done", opening: ["You: hi"],
        current: side, next: side, grade: { winner: "new" }, gradeProblem: "The grader could not score it: 400", seconds: 40 }] } }));
    expect(saved.items[0]).toMatchObject({ scenarioId: "v6-nicole", status: "done", grade: null, gradeProblem: null, opening: ["You: hi"] });
    expect(saved.items[0].next.turns[0]).toMatchObject({ customer: "hi", replies: ["Hello! A standard clean is $319."], toolCalls: [{ tool: "get_price" }], traceIds: ["t1"] });
    expect(saved.items[0].current.metrics).toBeNull();
    expect(saved).toMatchObject({ id: "compare-1", spentUsd: 2.63, claudeCalls: 441 });
    expect(saved.scenarioVersion).toBe(1); // files saved before the address move are scenario set v1
  });

  it("scenario set v2: every fictional address is inside the service area (DC/MD/VA), never Delaware", () => {
    expect(SCENARIO_SET.version).toBe(2);
    const ref = { current: { phone: "+14455550100", name: "Test Fictional" } as any }, h = helpers(ref);
    const words = SCENARIOS.flatMap(s => {
      let texts: string[] = [], sim = "";
      try { texts = s.texts(ref.current, h); } catch { texts = []; }
      try { const x = s.simulated?.(ref.current, h); sim = x ? `${x.persona} ${x.goal}` : ""; } catch { sim = ""; }
      return [...texts, sim, JSON.stringify(s.customer)];
    }).join("\n");
    expect(words).not.toMatch(/Wilmington|\bDE 19\d{3}\b/);
    expect(words).toMatch(/Arlington, VA 22201/);
    expect(words).toMatch(/Bethesda, MD 20814/);
  });

  it("refuses outside staging (never production or Preview)", async () => {
    await expect(startSalesCompare({} as any, SCENARIOS, { scenarioIds: [], effort: "medium" }, "test", 1)).rejects.toThrow(/staging site only/);
    expect(() => salesCompareDownload()).toThrow(/staging site only/);
    expect(() => startSalesCompareRegrade(SCENARIOS, "{}", "test")).toThrow(/staging site only/);
    expect(salesCompareStatus().running).toBeNull();
  });
});
