/**
 * Tool-based sales agent (Phase 2): offline tests. No internet, no keys, no database: Claude is replaced by scripted
 * answers and the customer's records by invented data.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import {
  MAX_TOOL_ROUNDS, checkReply, conversationMessages, dateProblems, dollarAmountsCents, runSalesAgentTurn, withNewestCached,
  type SalesAgentClient,
} from "./agent";
import { SALES_AGENT_POLICY } from "./policy";
import {
  SALES_AGENT_TOOLS, agreementProblem, calendarReference, nowLabel, readCustomerFile, runSalesAgentTool, salesReference,
  type SalesAgentContext, type SalesAgentReaders,
} from "./tools";

// Monday 2026-12-14, 10:00 AM in New York.
const NOW = Date.parse("2026-12-14T15:00:00Z");
const noRecords: SalesAgentReaders = { leadRequest: async () => null, customerCard: async () => null, upcomingVisits: async () => [] };
const context = (readers: Partial<SalesAgentReaders> = {}): SalesAgentContext => ({ nowMs: NOW, readers: { ...noRecords, ...readers } });
const out = async (name: string, input: unknown = {}, ctx = context()) => (await runSalesAgentTool(name, input, ctx)).output as any;

describe("sales agent tools: prices come only from the existing pricing engine", () => {
  it("3 bed / 2 bath standard: first cleaning and every regular-cleaning price", async () => {
    const result = await runSalesAgentTool("get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }, context());
    const output = result.output as any;
    expect(output.ok).toBe(true);
    expect(output.firstCleaning).toBe("$319"); // $259 + 2 × $30
    expect(output.regularCleaning.map((r: any) => [r.frequency, r.eachCleaningAfterTheFirst])).toEqual([
      ["weekly", "$255"], ["biweekly", "$271"], ["monthly", "$287"]]);
    expect(output.option.condition).toMatch(/normal condition/);
    expect(result.amountsCents).toEqual(expect.arrayContaining([31900, 25500, 27100, 28700]));
  });

  it("deep cleaning is 20% more; extras are priced and listed; condition raises the first cleaning only", async () => {
    expect((await out("get_price", { service: "deep", bedrooms: 3, bathrooms: 2 })).firstCleaning).toBe("$383");
    const withExtras = await out("get_price", { service: "standard", bedrooms: 3, bathrooms: 2, extras: [{ id: "inside-fridge", quantity: 1 }, { id: "interior-windows", quantity: 10 }] });
    expect(withExtras.firstCleaning).toBe("$464");
    expect(withExtras.cleaningWithoutExtras).toBe("$319");
    expect(withExtras.extrasTotal).toBe("$145");
    expect(withExtras.option.extras).toEqual(expect.arrayContaining([expect.objectContaining({ extra: "Interior Windows", each: "$10", total: "$100" })]));
    const heavy = await out("get_price", { service: "standard", bedrooms: 3, bathrooms: 2, condition: 7 });
    expect(heavy.firstCleaning).toBe("$383");
    expect(heavy.regularCleaning[0].eachCleaningAfterTheFirst).toBe("$255");
  });

  it("hourly only when asked, at $70 per cleaner-hour", async () => {
    expect((await out("get_price", { service: "standard", bedrooms: 2, bathrooms: 1, hourly: { cleaners: 2, hours: 3 } })).firstCleaning).toBe("$420");
  });

  it("an impossible request comes back as a problem, never a price", async () => {
    const result = await runSalesAgentTool("get_price", { service: "standard", bedrooms: 9, bathrooms: 2 }, context());
    expect(result.output.ok).toBe(false);
    expect(result.amountsCents).toEqual([]);
    expect((await out("get_price", { service: "standard", bedrooms: 2, bathrooms: 1, extras: [{ id: "pet-fee", quantity: 1 }] })).ok).toBe(false);
  });

  // Lean design (owner, 2026-12-14): the company facts, price list, calendar and customer file come up front; two tools remain.
  it("only the pricing and booking tools remain", () => {
    expect(SALES_AGENT_TOOLS.map(tool => tool.name)).toEqual(["get_price", "prepare_booking"]);
  });

  it("company knowledge up front (2026-12-15): verified facts, all 9 extras and how pricing works; its amounts are verified", () => {
    const reference = salesReference();
    expect(reference.text).toMatch(/^# Company knowledge/);
    expect(reference.text).toMatch(/200% Happy Clean Guarantee/);
    expect(reference.text).toMatch(/20% weekly, 15% every two weeks, 10% monthly/);
    for (const extra of ["Inside Cabinets $50", "Inside Fridge $45", "Inside Oven $45", "Interior Windows $10 per window", "Basement $60",
      "One Hour of Organizing $70 per hour", "Laundry $25 per load", "Wipe Walls $20 per room", "Sweep Garage $30"]) expect(reference.text).toContain(extra);
    expect(reference.amountsCents.sort((a, b) => a - b)).toEqual([1000, 2000, 2500, 3000, 4500, 4500, 5000, 6000, 7000, 7000]);
    // No exact prices to add up by hand: every quote comes from get_price.
    expect(reference.text).not.toMatch(/Price list|basePrices|per bathroom/);
  });

  it("calendar: today's date and weekday from New York time; dates only, never availability; the time goes with each text", () => {
    const calendar = calendarReference(NOW);
    expect(calendar.days[0]).toMatchObject({ date: "2026-12-14", when: "today" });
    expect(calendar.days[0].day).toMatch(/^Monday/);
    expect(calendar.days).toHaveLength(14);
    expect(calendar.note).toMatch(/not availability/);
    expect(JSON.stringify(calendar)).not.toMatch(/10:00/); // no time of day: the cached calendar stays the same all day
    expect(nowLabel(NOW)).toMatch(/Monday, December 14, 10:00 AM/);
  });

  it("customer file: original request and history from the injected readers; prices on file are verified", async () => {
    const file = await readCustomerFile({ ...noRecords,
      leadRequest: async () => "Deep cleaning, 3 bedrooms, 2 bathrooms, Bethesda",
      customerCard: async () => ({ name: "Test Person", bookings: [{ service: "Standard", firstPrice: "$289.00" }], lastCleaning: null }) });
    expect(file.text).toMatch(/Deep cleaning, 3 bedrooms, 2 bathrooms, Bethesda/);
    expect(file.text).toMatch(/Test Person/);
    expect(file.amountsCents).toContain(28900);
    expect((await readCustomerFile(noRecords)).text).toMatch(/new customer, no bookings with us yet/);
  });

  it("a failing lookup or unknown tool never throws", async () => {
    const broken = await readCustomerFile({ ...noRecords, customerCard: async () => { throw new Error("db down"); } });
    expect(broken.text).toMatch(/lookup failed.*don't guess/);
    expect(await out("delete_everything")).toMatchObject({ ok: false });
    expect(await out("get_company_info")).toMatchObject({ ok: false }); // removed tools are unknown
  });

  it("prepare_booking records only: asks for missing details, refuses past dates, never claims a booking", async () => {
    const base = { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", customer_agreement: "yes let's book it" };
    expect(await out("prepare_booking", base)).toMatchObject({ ok: false, recorded: false, stillNeeded: ["date", "time", "address", "name"] });
    expect((await out("prepare_booking", { ...base, date: "2026-12-10", time: "10:30", address: "1 Test St, Bethesda", name: "Test" })).problem).toMatch(/past/);
    const full = await runSalesAgentTool("prepare_booking", { ...base, date: "2026-12-16", time: "10:30", address: "1 Test St, Bethesda", name: "Test" }, context());
    expect(full.output).toMatchObject({ ok: true, recorded: true });
    expect((full.output as any).whatHappensNext).toMatch(/nothing was booked/);
    expect(full.proposal).toMatchObject({ date: "2026-12-16", firstCleaning: "$239", customerAgreement: "yes let's book it" });
  });

  it("no tool lets Claude choose a phone number, customer or price", () => {
    const schemaText = JSON.stringify(SALES_AGENT_TOOLS);
    expect(schemaText).not.toMatch(/"phone"|customerId|sessionId|priceCents|customPrice/);
  });
});

describe("booking agreement (owner, 2026-12-14: genuine agreement, judged in context)", () => {
  it("refuses placeholders, details alone, words the customer never said and a stated 'not yet'", () => {
    // Placeholders the customer never wrote.
    for (const agreement of ["", "test", "x", "agreed"]) expect(agreementProblem(agreement, {}, ["how much for 2 bed 2 bath?"]), agreement).not.toBeNull();
    // A detail they gave in answer to a question is not agreement on its own.
    const booking = { address: "1 Test St, Bethesda, MD 20814", name: "Jo Tester" };
    for (const detail of ["10", "Wednesday", "Wednesday at 10:30 AM", "1 Test St, Bethesda, MD 20814", "Jo Tester, 1 Test St"]) expect(agreementProblem(detail, booking, [detail]), detail).not.toBeNull();
    expect(agreementProblem("not agreed", {}, ["not agreed"])).toMatch(/haven't agreed/);
    expect(agreementProblem("I haven't decided yet", {}, ["Hmm, I haven't decided yet"])).toMatch(/haven't agreed/);
    expect(agreementProblem("just getting quotes", {}, ["just getting quotes for now"])).toMatch(/haven't agreed/);
    expect(agreementProblem("yes book it", {}, ["what does deep cleaning include?"])).toMatch(/own words/);
  });

  it("accepts agreement in the customer's own words, in context", () => {
    expect(agreementProblem("Yes please", {}, ["Yes please!"])).toBeNull();
    expect(agreementProblem("Sounds good, let's book it", {}, ["Sounds good, let’s book it."])).toBeNull();
    expect(agreementProblem("Can you book me for Wednesday? ... Any time works for me", {},
      ["Can you book me for Wednesday?", "Any time works for me"])).toBeNull();
    expect(agreementProblem("No, please book it", {}, ["No, please book it for the 16th"])).toBeNull();
  });
});

describe("sales agent checks", () => {
  it("reads dollar amounts", () => {
    expect(dollarAmountsCents("First cleaning $319, then $255 weekly; $1,259 total; $45.50")).toEqual([31900, 25500, 125900, 4550]);
  });

  it("dates: past dates and wrong weekdays are caught (today is Monday Dec 14)", () => {
    expect(dateProblems("How about Tuesday, December 15?", NOW)).toEqual([]);
    expect(dateProblems("We could do Wednesday, Dec 15th", NOW)[0]).toMatch(/Tuesday/);
    expect(dateProblems("Does December 10 work?", NOW)[0]).toMatch(/past/);
    expect(dateProblems("Friday, January 1 works too", NOW)).toEqual([]); // 2027-01-01 is a Friday
  });

  // Fix 1 (owner, 2026-12-14): Tina's three replies were held for saying her requested dates had passed. Saying so is fine;
  // offering a past date, or claiming the request was passed to the team, is still caught.
  it("Tina's three replies now pass; past dates offered and 'passed to the team' claims are still caught", () => {
    const allowed = new Set([36800, 32300, 4500, 27400, 25800, 29100]);
    const tina = [ // the three held drafts, word for word, from comparison compare-1797234723418
      "Hi! Thanks for reaching out. For a deep cleaning of your 2 bed / 2 bath, with baseboards and window sills included, plus the inside of the fridge, the first cleaning is $368 ($323 for the deep clean plus $45 for the fridge). That's priced for normal condition. Quick question: is the whole 2 bed / 2 bath being cleaned, or just part of it, like the 1st floor and stairs? Also, the dates in your request have already passed, so what new date works for you? If you'd like regular visits after the first, they'd be $274 every two weeks, $258 weekly, or $291 monthly.",
      "Thanks, we cover NE DC. A deep cleaning includes baseboards, window sills and light fixtures, so those are covered. For a 2 bed / 2 bath it's $323. Adding the inside fridge ($45) makes the first cleaning $368. That's for normal condition. Are the 2 bedrooms and 2 baths all on the 1st floor, or is only part of the home being cleaned? I can reprice if it's a smaller area. Also, Dec 7 to 9 has already passed. What new dates would work for you?",
      "Thanks for the details. We cover NE DC. The powder room is a half bath, so it doesn't change the price, and baseboards and window sills are included in every deep cleaning. For the whole 2 bed / 2 bath, a deep cleaning is $323, or $368 with the inside fridge ($45). Is that the whole home, or only the 1st floor and stairs? If it's only part of it, tell me which bedrooms and full baths, and I'll reprice it. Dec 7 to 9 has passed, so what new date would you like? I'd just need your preference, and we can start as early as tomorrow.",
    ];
    for (const reply of tina) expect(checkReply(reply, allowed, NOW)).toEqual([]);
    expect(checkReply("How about December 10?", allowed, NOW)[0]).toMatch(/past/);
    expect(checkReply("December 10 has passed. How about December 11 instead?", allowed, NOW).join(" ")).toMatch(/past/);
    expect(checkReply("Your request has been passed to the team.", allowed, NOW)[0]).toMatch(/nothing has been recorded/);
  });

  it("flags unverified prices, booking claims, availability claims and markdown", () => {
    const allowed = new Set([31900]);
    expect(checkReply("It's $319 for the first cleaning.", allowed, NOW)).toEqual([]);
    expect(checkReply("It's $320 for the first cleaning.", allowed, NOW)[0]).toMatch(/\$320/);
    expect(checkReply("Great, you're all booked for Tuesday!", allowed, NOW)[0]).toMatch(/booked/);
    expect(checkReply("Perfect, I've scheduled your cleaning.", allowed, NOW)[0]).toMatch(/booked/);
    expect(checkReply("Good news, 10:30 am is open that day.", allowed, NOW)[0]).toMatch(/available/);
    expect(checkReply("We have an opening Tuesday morning.", allowed, NOW)[0]).toMatch(/available/);
    expect(checkReply("**Price:** $319", allowed, NOW)[0]).toMatch(/markdown/);
    expect(checkReply("Inside the fridge is available as an extra for $45.", new Set([4500]), NOW)).toEqual([]);
    // Owner, 2026-12-14: a "the team will…" promise needs a verified recorded booking request behind it.
    expect(checkReply("Once it's confirmed, the team will text you.", allowed, NOW)[0]).toMatch(/nothing has been recorded/);
    expect(checkReply("Once it's confirmed, the team will text you.", allowed, NOW, { actionRecorded: true })).toEqual([]);
  });
});

describe("sales agent conversation", () => {
  it("customer texts are user turns, ours assistant turns; same-sender texts joined", () => {
    expect(conversationMessages([{ from: "customer", text: "hi" }, { from: "customer", text: "3 bed 2 bath?" }])).toEqual([
      { role: "user", content: "hi\n\n3 bed 2 bath?" }]);
    const started = conversationMessages([{ from: "agent", text: "Hi! Thanks for your request." }, { from: "customer", text: "how much" }]);
    expect(started.map(m => m.role)).toEqual(["user", "assistant", "user"]);
    expect(() => conversationMessages([{ from: "customer", text: "hi" }, { from: "agent", text: "hello" }])).toThrow();
  });

  it("the instructions stay short (under 15,000 characters)", () => {
    expect(SALES_AGENT_POLICY.length).toBeLessThan(15_000);
  });
});

type Block = Anthropic.ContentBlock;
const message = (content: Block[], stop: Anthropic.StopReason): Anthropic.Message => ({
  id: "msg_test", type: "message", role: "assistant", model: "test", content, stop_reason: stop, stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 } as Anthropic.Usage,
} as Anthropic.Message);
const say = (text: string) => message([{ type: "text", text, citations: null } as Block], "end_turn");
const use = (...calls: Array<[string, unknown]>) => message(calls.map(([name, input], i) => ({ type: "tool_use", id: `tool_${i}_${name}`, name, input } as Block)), "tool_use");
function scripted(...answers: Anthropic.Message[]) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: SalesAgentClient = {
    create: async params => { requests.push(structuredClone(params)); const next = answers.shift(); if (!next) throw new Error("no scripted answer"); return next; },
  };
  return { client, requests };
}
const ask = [{ from: "customer" as const, text: "How much for a 3 bed 2 bath?" }];

describe("sales agent turn (scripted Claude)", () => {
  it("calls the engine, then replies with the verified price", async () => {
    const { client, requests } = scripted(use(["get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }]),
      say("A standard cleaning for your 3 bed / 2 bath is $319. Every two weeks it's $271 after the first."));
    const reply = await runSalesAgentTurn({ client, context: context(), history: ask });
    expect(reply).toMatchObject({ outcome: "reply", problems: [], modelCalls: 2, toolCalls: 1 });
    expect(reply.text).toMatch(/\$319/);
    expect(reply.verifiedAmountsCents).toEqual(expect.arrayContaining([31900, 27100]));
    // Cached: instructions + business facts, then today's calendar + customer file; the tools carry no marker; the newest
    // message carries the moving marker; the tool result goes back to Claude.
    expect(requests[0].system).toMatchObject([{ text: expect.stringMatching(/^You're the salesperson[\s\S]*# Company knowledge/), cache_control: { type: "ephemeral" } },
      { text: expect.stringMatching(/Monday, December 14[\s\S]*# Calendar[\s\S]*customer's file/), cache_control: { type: "ephemeral" } }]);
    expect((requests[0].tools as any[]).some(tool => tool.cache_control)).toBe(false);
    expect(JSON.stringify(requests[1].messages.at(-1))).toMatch(/tool_result.*\$319/);
    for (const request of requests) {
      expect(JSON.stringify(request.messages.at(-1)).match(/cache_control/g)).toHaveLength(1);
      expect(JSON.stringify(request).match(/"cache_control"/g)!.length).toBeLessThanOrEqual(4);
      expect(request.tool_choice).toBeUndefined();
    }
    expect(reply.callUsage).toEqual([{ inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 0 }, { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 0 }]);
    expect(reply.steps.find(step => step.kind === "model_call")!.detail).toMatchObject({ inputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0, outputTokens: 20 });
    expect(reply.usage).toEqual({ inputTokens: 200, outputTokens: 40, cacheReadTokens: 100, cacheWriteTokens: 0 });
  });

  it("an invented price is sent back once to be fixed", async () => {
    const { client, requests } = scripted(use(["get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }]),
      say("It's about $300."), say("It's $319 for the first cleaning."));
    const reply = await runSalesAgentTurn({ client, context: context(), history: ask });
    expect(reply).toMatchObject({ outcome: "reply", text: "It's $319 for the first cleaning.", problems: [] });
    expect(JSON.stringify(requests[2].messages.at(-1))).toMatch(/LeadFlow check.*\$300/);
  });

  it("still wrong after one fix: the reply is held, never sent as is", async () => {
    const { client } = scripted(say("It's $300."), say("You're all booked for $300!"));
    const reply = await runSalesAgentTurn({ client, context: context(), history: ask });
    expect(reply.outcome).toBe("held");
    expect(reply.problems.join(" ")).toMatch(/\$300/);
  });

  it("a price stated in an earlier verified turn can be repeated", async () => {
    const { client } = scripted(say("Yes, still $319 for the first cleaning."));
    const reply = await runSalesAgentTurn({ client, context: context(), verifiedAmountsCents: [31900],
      history: [...ask, { from: "agent", text: "It's $319." }, { from: "customer", text: "still the same price?" }] });
    expect(reply.outcome).toBe("reply");
  });

  it("tool rounds are limited: past the limit a lookup is answered 'limit reached' (the cache holds); tools go off only as a last resort", async () => {
    const price = () => use(["get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }]);
    const loops = Array.from({ length: MAX_TOOL_ROUNDS + 1 }, price);
    const { client, requests } = scripted(...loops, say("Which day works best for you?"));
    const reply = await runSalesAgentTurn({ client, context: context(), history: ask });
    expect(reply.outcome).toBe("reply");
    expect(reply.toolCalls).toBe(MAX_TOOL_ROUNDS);
    expect(JSON.stringify(requests[MAX_TOOL_ROUNDS + 1].messages.at(-1))).toMatch(/Lookup limit reached/);
    expect(requests.slice(0, MAX_TOOL_ROUNDS + 1).every(r => r.tool_choice === undefined)).toBe(true);
    expect(requests[MAX_TOOL_ROUNDS + 1].tool_choice).toEqual({ type: "none" });
  });

  it("the price list and the customer's past prices are verified amounts in a reply", async () => {
    const { client } = scripted(say("Inside the fridge is $45, and your last standard cleaning was $289."));
    const reply = await runSalesAgentTurn({ client, history: ask, context: context({
      customerCard: async () => ({ name: "Test Person", bookings: [{ service: "Standard", firstPrice: "$289.00" }], lastCleaning: null }) }) });
    expect(reply).toMatchObject({ outcome: "reply", problems: [] });
  });

  it("the moving cache marker is added to a copy: stored messages are never changed", () => {
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: "hi" }];
    const marked = withNewestCached(messages);
    expect(marked[0]).toEqual({ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] });
    expect(messages[0]).toEqual({ role: "user", content: "hi" });
  });

  it("a recorded booking is returned as a proposal; nothing is booked", async () => {
    const { client } = scripted(use(["prepare_booking", { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", date: "2026-12-16",
      time: "10:30", address: "1 Test St, Bethesda", name: "Test", customer_agreement: "book it" }]),
      say("Perfect, I'm getting that set up now. You'll get a text shortly with your confirmation and a secure card link."));
    const reply = await runSalesAgentTurn({ client, context: context(), history: [{ from: "customer", text: "book it" }] });
    expect(reply.outcome).toBe("reply");
    expect(reply.bookingProposal).toMatchObject({ date: "2026-12-16", firstCleaning: "$239" });
  });

  it("no booking request is recorded when the customer only gave a detail (owner, 2026-12-14: genuine agreement)", async () => {
    const { client } = scripted(use(["prepare_booking", { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", date: "2026-12-16",
      time: "10:30", address: "1 Test St, Bethesda", name: "Test", customer_agreement: "Wednesday at 10:30" }]),
      say("Wednesday at 10:30 works as a preference. Would you like me to put in the booking request?"));
    const reply = await runSalesAgentTurn({ client, context: context(), history: [{ from: "customer", text: "Wednesday at 10:30" }] });
    expect(reply.outcome).toBe("reply");
    expect(reply.bookingProposal).toBeNull();
    expect(JSON.stringify(reply.steps)).toMatch(/Nothing was recorded/);
  });
});

describe("sales agent isolation", () => {
  it("nothing outside the sales agent folder imports it except the approved callers", () => {
    const root = join(__dirname, "..", "..", "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) { if (!path.endsWith(join("instinct", "salesAgent"))) walk(path); continue; }
        if (/\.(ts|tsx)$/.test(name) && /salesAgent\//.test(readFileSync(path, "utf8"))) offenders.push(path);
      }
    };
    walk(join(root, "server"));
    walk(join(root, "client", "src"));
    // Allowed callers: the staging-only comparison runner, and the live text service through ./live only (owner-approved
    // 2026-12-15: the new salesperson on real texts behind its switch, off by default). Maya in Command Chat (owner-approved
    // 2026-12-19) reuses its AI call, price tool and booking (server/maya and its tests).
    expect(offenders.filter(path => !/stagingSalesCompare/.test(path) && !/instinct\/claudeCustomerSmsApplication\.ts$/.test(path)
      && !/server\/maya\/(live|tools)\.ts$/.test(path) && !/server\/mayaTools\.test\.ts$/.test(path)
      // The board agents read the salesperson's memory through ./live, as part of Instinct's context (owner, 2026-12-18).
      && !/server\/boardAgentContext\.ts$/.test(path))).toEqual([]);
    const app = readFileSync(join(root, "server", "instinct", "claudeCustomerSmsApplication.ts"), "utf8");
    expect(app.match(/salesAgent\/[A-Za-z]+/g)).toEqual(["salesAgent/live"]);
  });

  it("the tools never import the database or anything that writes or sends", () => {
    const source = readFileSync(join(__dirname, "tools.ts"), "utf8");
    expect(source).not.toMatch(/from "[^"]*(db|openphone|stripe|twilio|vapi|bookingService|sms)[^"]*"/i);
    const readers = readFileSync(join(__dirname, "readers.ts"), "utf8");
    expect(readers).not.toMatch(/\.(insert|update|delete)\(|INSERT|UPDATE|DELETE/);
  });
});
