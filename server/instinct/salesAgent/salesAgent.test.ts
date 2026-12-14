/**
 * Tool-based sales agent (Phase 2): offline tests. No internet, no keys, no database: Claude is replaced by scripted
 * answers and the customer's records by invented data.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import {
  MAX_TOOL_ROUNDS, checkReply, conversationMessages, dateProblems, dollarAmountsCents, runSalesAgentTurn,
  type SalesAgentClient,
} from "./agent";
import { SALES_AGENT_POLICY } from "./policy";
import { SALES_AGENT_TOOLS, runSalesAgentTool, type SalesAgentContext, type SalesAgentReaders } from "./tools";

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

  it("price list: every bedroom price, all 9 extras, and the rules", async () => {
    const list = await out("get_price_list");
    expect(list.basePrices).toHaveLength(8);
    expect(list.paidExtras).toHaveLength(9);
    expect(list.howPricesWork.join(" ")).toMatch(/weekly 20%, every two weeks 15%, monthly 10%/);
  });

  it("calendar: today's date and weekday from New York time; dates only, never availability", async () => {
    const calendar = await out("get_calendar");
    expect(calendar.days[0]).toMatchObject({ date: "2026-12-14", when: "today" });
    expect(calendar.days[0].day).toMatch(/^Monday/);
    expect(calendar.days).toHaveLength(14);
    expect(calendar.note).toMatch(/not availability/);
  });

  it("lead request, history and company facts come from the injected readers / knowledge base", async () => {
    const ctx = context({
      leadRequest: async () => "Deep cleaning, 3 bedrooms, 2 bathrooms, Bethesda",
      customerCard: async () => ({ name: "Test Person", bookings: [{ service: "Standard", firstPrice: "$289.00" }], lastCleaning: null }),
    });
    expect(await out("get_lead_request", {}, ctx)).toEqual({ found: true, request: "Deep cleaning, 3 bedrooms, 2 bathrooms, Bethesda" });
    const history = await runSalesAgentTool("get_customer_history", {}, ctx);
    expect((history.output as any).customerFound).toBe(true);
    expect(history.amountsCents).toContain(28900);
    expect(await out("get_customer_history")).toMatchObject({ customerFound: false });
    expect((await out("get_company_info")).facts).toMatch(/200% Happy Clean Guarantee/);
  });

  it("a failing lookup or unknown tool never throws", async () => {
    const broken = context({ customerCard: async () => { throw new Error("db down"); } });
    expect(await out("get_customer_history", {}, broken)).toMatchObject({ ok: false });
    expect(await out("delete_everything")).toMatchObject({ ok: false });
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
    // Cached instructions and tools; today's date in the uncached part; the tool result goes back to Claude.
    expect(requests[0].system).toMatchObject([{ cache_control: { type: "ephemeral" } }, { text: expect.stringMatching(/Monday, December 14/) }]);
    expect((requests[0].tools as any[]).at(-1).cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.stringify(requests[1].messages.at(-1))).toMatch(/tool_result.*\$319/);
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

  it("tool rounds are limited: after the limit Claude must answer without tools", async () => {
    const loops = Array.from({ length: MAX_TOOL_ROUNDS }, () => use(["get_calendar", {}]));
    const { client, requests } = scripted(...loops, say("Which day works best for you?"));
    const reply = await runSalesAgentTurn({ client, context: context(), history: ask });
    expect(reply.outcome).toBe("reply");
    expect(requests[MAX_TOOL_ROUNDS].tool_choice).toEqual({ type: "none" });
    expect(requests.slice(0, MAX_TOOL_ROUNDS).every(r => r.tool_choice === undefined)).toBe(true);
  });

  it("a recorded booking is returned as a proposal; nothing is booked", async () => {
    const { client } = scripted(use(["prepare_booking", { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", date: "2026-12-16",
      time: "10:30", address: "1 Test St, Bethesda", name: "Test", customer_agreement: "book it" }]),
      say("Perfect, I'm getting that set up now. You'll get a text shortly with your confirmation and a secure card link."));
    const reply = await runSalesAgentTurn({ client, context: context(), history: [{ from: "customer", text: "book it" }] });
    expect(reply.outcome).toBe("reply");
    expect(reply.bookingProposal).toMatchObject({ date: "2026-12-16", firstCleaning: "$239" });
  });
});

describe("sales agent isolation", () => {
  it("nothing outside the sales agent folder imports it (the live AI is untouched)", () => {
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
    // The staging-only comparison runner is the one allowed caller.
    expect(offenders.filter(path => !/stagingSalesCompare/.test(path))).toEqual([]);
  });

  it("the tools never import the database or anything that writes or sends", () => {
    const source = readFileSync(join(__dirname, "tools.ts"), "utf8");
    expect(source).not.toMatch(/from "[^"]*(db|openphone|stripe|twilio|vapi|bookingService|sms)[^"]*"/i);
    const readers = readFileSync(join(__dirname, "readers.ts"), "utf8");
    expect(readers).not.toMatch(/\.(insert|update|delete)\(|INSERT|UPDATE|DELETE/);
  });
});
