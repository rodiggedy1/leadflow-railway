/**
 * Sales agent memory + intent (owner-approved 2026-12-14): offline tests. No internet, no keys, no database.
 * Claude is replaced by scripted answers.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { checkReply, readAnswer, runSalesAgentTurn, softProblems, type SalesAgentClient, type SalesAgentMessage } from "./agent";
import {
  bookingKey, currentAmounts, emptyMemory, knownDetails, markOutdatedQuotes, optionLabel, outdatedOnlyAmounts, quoteOption, recordDetails, renderRecord, replayTurns,
  type SalesAgentMemory,
} from "./memory";
import { SALES_AGENT_POLICY } from "./policy";
import { calendarReference, runSalesAgentTool, salesReference, type SalesAgentContext } from "./tools";

const NOW = Date.parse("2026-12-14T15:00:00Z"); // Monday, 10:00 AM New York
const context = (): SalesAgentContext => ({ nowMs: NOW, readers: { leadRequest: async () => null, customerCard: async () => null, upcomingVisits: async () => [] } });

type Block = Anthropic.ContentBlock;
const message = (content: Block[], stop: Anthropic.StopReason): Anthropic.Message => ({
  id: "msg_test", type: "message", role: "assistant", model: "test", content, stop_reason: stop, stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as Anthropic.Usage,
} as Anthropic.Message);
const answer = (intent: string, reply: string) => message([{ type: "text", text: `Intent: ${intent}\n${reply}`, citations: null } as Block], "end_turn");
let ids = 0;
const use = (...calls: Array<[string, unknown]>) => message(calls.map(([name, input]) => ({ type: "tool_use", id: `tool_${ids++}`, name, input } as Block)), "tool_use");
function scripted(...answers: Array<Anthropic.Message | Error>) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: SalesAgentClient = {
    create: async params => {
      requests.push(structuredClone(params));
      const next = answers.shift();
      if (!next) throw new Error("no scripted answer");
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { client, requests };
}

/** Runs a conversation text by text, passing memory along like the comparison runner does. */
async function converse(steps: Array<{ customer: string; answers: Array<Anthropic.Message | Error> }>) {
  let memory: SalesAgentMemory = emptyMemory();
  const history: SalesAgentMessage[] = [];
  const replies = [];
  const allRequests: Anthropic.MessageCreateParamsNonStreaming[][] = [];
  for (const step of steps) {
    history.push({ from: "customer", text: step.customer });
    const { client, requests } = scripted(...step.answers);
    const reply = await runSalesAgentTurn({ client, context: context(), history: [...history], memory });
    memory = reply.memory;
    if (reply.outcome === "reply") history.push({ from: "agent", text: reply.text });
    replies.push(reply);
    allRequests.push(requests);
  }
  return { replies, requests: allRequests, memory };
}

const booking = { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "biweekly", date: "2026-12-16", time: "10:30",
  address: "45 Sample Rd, Arlington, VA 22201", name: "Avery Test", customer_agreement: "yes book it" };

describe("memory: duplicate business actions are refused in code", () => {
  it("the same booking request on a later text is not recorded again (the Avery case)", async () => {
    const { replies, memory, requests } = await converse([
      { customer: "Yes book it, Wed 10:30, 45 Sample Rd Arlington VA 22201, Avery Test", answers: [use(["prepare_booking", booking]),
        answer("ready_to_book", "Your booking request is in. You'll get a text shortly with your confirmation and a secure link to add your card.")] },
      { customer: "great thanks! so is it all set?", answers: [use(["prepare_booking", booking]),
        answer("ready_to_book", "Your request is in for Wednesday 10:30. You'll get a text shortly with your confirmation and card link.")] },
    ]);
    expect(replies.map(r => r.outcome)).toEqual(["reply", "reply"]);
    expect(memory.actions.map(a => a.status)).toEqual(["recorded", "duplicate_prevented"]);
    expect(replies[1].memoryReport.duplicatesPrevented).toHaveLength(1);
    expect(replies[1].bookingProposal).toBeNull(); // nothing new recorded
    // The second text saw its own earlier tool call and result, and the record says it is done.
    const second = JSON.stringify(requests[1][0].messages);
    expect(second).toMatch(/prepare_booking/);
    expect(second).toMatch(/Booking request RECORDED for the team at text 1/);
    // The tool told Claude it was a duplicate.
    expect(JSON.stringify(requests[1][1].messages.at(-1))).toMatch(/already recorded at text 1/);
  });

  it("a changed request (new date) is recorded and replaces the earlier one", async () => {
    const { memory } = await converse([
      { customer: "yes book it", answers: [use(["prepare_booking", booking]), answer("ready_to_book", "Your booking request is in.")] },
      // The agreement given at text 1 still counts at text 2 (the customer's earlier texts are in memory).
      { customer: "actually make it Thursday", answers: [use(["prepare_booking", { ...booking, date: "2026-12-17" }]), answer("ready_to_book", "Updated: your request is now for Thursday.")] },
    ]);
    expect(memory.actions.map(a => [a.status, a.replacesText])).toEqual([["recorded", null], ["recorded", 1]]);
    expect(renderRecord(memory, 3)).toMatch(/replaces the request of text 1/);
  });

  it("booking keys ignore spacing and case of the same details", () => {
    expect(bookingKey(booking)).toBe(bookingKey({ ...booking, address: " 45 sample rd, arlington va 22201", name: "AVERY TEST", customer_agreement: "ok" }));
    expect(bookingKey(booking)).not.toBe(bookingKey({ ...booking, time: "12:30" }));
  });
});

describe("memory: quotes go out of date when the home details change", () => {
  it("marks the old quote outdated, refuses it as a current price, and keeps service/frequency options current", () => {
    const memory = emptyMemory();
    memory.quotes.push({ text: 1, option: quoteOption({ service: "standard", bedrooms: 3, bathrooms: 2 }), label: "3/2", firstCleaningCents: 31900, amountsCents: [31900, 27100], outdated: null });
    memory.quotes.push({ text: 1, option: quoteOption({ service: "deep", bedrooms: 3, bathrooms: 2 }), label: "deep 3/2", firstCleaningCents: 38300, amountsCents: [38300], outdated: null });
    expect(markOutdatedQuotes(memory)).toEqual([]); // two services for the same home: both current
    memory.quotes.push({ text: 3, option: quoteOption({ service: "standard", bedrooms: 2, bathrooms: 1 }), label: "2/1", firstCleaningCents: 23900, amountsCents: [23900], outdated: null });
    expect(markOutdatedQuotes(memory)).toHaveLength(2);
    expect(memory.quotes[0].outdated).toMatch(/priced for 3 bed \/ 2 bath.*at text 3 the home details became 2 bed \/ 1 bath/);
    expect(Array.from(currentAmounts(memory))).toEqual([23900]);
    const outdated = new Map(Array.from(outdatedOnlyAmounts(memory)).map(([c, q]) => [c, q.label]));
    expect(checkReply("It's $319.", currentAmounts(memory), NOW, { outdated })[0]).toMatch(/OUTDATED/);
    expect(renderRecord(memory, 4)).toMatch(/OUTDATED/);
  });

  it("missing information never overwrites established facts: a lookup without a condition keeps the condition-7 quote current (owner, 2026-12-15)", () => {
    const memory = emptyMemory();
    const q = (text: number, input: Record<string, unknown>, cents: number) =>
      memory.quotes.push({ text, option: quoteOption(input), label: optionLabel(quoteOption(input)), firstCleaningCents: cents, amountsCents: [cents], outdated: null });
    q(1, { service: "deep", bedrooms: 3, bathrooms: 2, condition: 7 }, 45900);
    q(2, { service: "deep", bedrooms: 3, bathrooms: 2 }, 38300); // condition omitted: says nothing about the home
    expect(markOutdatedQuotes(memory)).toEqual([]);
    expect(memory.quotes.map(x => x.outdated)).toEqual([null, null]);
    // the calculator's assumption is never written as a fact about the home
    expect(memory.quotes[1].label).toMatch(/condition not given \(priced as normal\)/);
    expect(renderRecord(memory, 3)).not.toMatch(/normal condition/);
    // a newly STATED condition does outdate a quote priced without one
    q(3, { service: "deep", bedrooms: 3, bathrooms: 2, condition: 8 }, 48000);
    expect(markOutdatedQuotes(memory).map(x => x.text)).toEqual([1, 2]);
    // and stating normal (5) keeps a quote that was priced as normal
    const other = emptyMemory();
    other.quotes.push({ text: 1, option: quoteOption({ service: "deep", bedrooms: 1, bathrooms: 1 }), label: "", firstCleaningCents: 22700, amountsCents: [22700], outdated: null });
    other.quotes.push({ text: 2, option: quoteOption({ service: "deep", bedrooms: 1, bathrooms: 1, condition: 5 }), label: "", firstCleaningCents: 22700, amountsCents: [22700], outdated: null });
    expect(markOutdatedQuotes(other)).toEqual([]);
  });

  it("Shachi-like: 3/4 at condition 7 and 8, then 3/3 with no condition — size change outdates, the record says the condition was not given", () => {
    const memory = emptyMemory();
    for (const [text, input, cents] of [[1, { service: "deep", bedrooms: 3, bathrooms: 4, condition: 7 }, 54400], [1, { service: "deep", bedrooms: 3, bathrooms: 4, condition: 8 }, 57000],
      [2, { service: "deep", bedrooms: 3, bathrooms: 3 }, 41900]] as const) {
      memory.quotes.push({ text, option: quoteOption(input), label: optionLabel(quoteOption(input)), firstCleaningCents: cents, amountsCents: [cents], outdated: null });
      recordDetails(memory, text, input);
    }
    expect(markOutdatedQuotes(memory)).toHaveLength(2);
    expect(memory.quotes[0].outdated).toBe("priced for 3 bed / 4 bath, condition 7; at text 2 the home details became 3 bed / 3 bath, condition not given (priced as normal)");
    expect(memory.quotes[0].outdated).not.toMatch(/normal condition/);
    // the condition the customer gave stays in the record (the omission is not recorded as a new value)
    expect(knownDetails(memory).get("condition")!.map(d => d.value)).toEqual(["7", "8"]);
  });

  it("in a conversation: the old price is caught and the agent is told to use the current one", async () => {
    const { replies, requests } = await converse([
      { customer: "how much for 3 bed 2 bath?", answers: [use(["get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }]), answer("exploring_prices", "A standard cleaning is $319.")] },
      { customer: "oh wait, it's only 2 bed 1 bath", answers: [use(["get_price", { service: "standard", bedrooms: 2, bathrooms: 1 }]),
        answer("exploring_prices", "No problem, still $319."), answer("exploring_prices", "Thanks! For 2 bed / 1 bath it's $239.")] },
    ]);
    expect(replies[1]).toMatchObject({ outcome: "reply", text: "Thanks! For 2 bed / 1 bath it's $239.", problems: [] });
    expect(replies[1].memoryReport.newlyOutdated).toHaveLength(1);
    expect(JSON.stringify(requests[1].at(-1)!.messages.at(-1))).toMatch(/\$319 is from an OUTDATED quote/);
  });
});

describe("memory: lookups, replay and the record", () => {
  // Lean design (owner, 2026-12-14): company facts come up front, so a company question needs no lookup; a repeated price
  // lookup is still counted; earlier exchanges are replayed unchanged (nothing shortened, so the cache prefix never changes).
  it("company questions need no lookup; a repeated price lookup is counted; earlier exchanges are replayed unchanged", async () => {
    const price = { service: "standard", bedrooms: 3, bathrooms: 2 };
    const { replies, requests } = await converse([
      { customer: "what's included in a deep clean?", answers: [answer("question", "A deep clean includes baseboards, window sills and light fixtures.")] },
      { customer: "how much for 3 bed 2 bath?", answers: [use(["get_price", price]), answer("exploring_prices", "A standard cleaning is $319.")] },
      { customer: "same price every time?", answers: [use(["get_price", price]), answer("exploring_prices", "It's $319 the first time, then $271 every two weeks.")] },
    ]);
    expect(replies.map(r => r.modelCalls)).toEqual([1, 2, 2]);
    expect(JSON.stringify(requests[0][0].system)).toMatch(/200% Happy Clean Guarantee/);
    expect(replies[2].memoryReport.repeatedLookups).toEqual(["get_price (done at text 2)"]);
    const third = requests[2][0].messages;
    expect(JSON.stringify(third)).toMatch(/tool_result.*\$319/); // text 2's result, replayed as it was
    expect(JSON.stringify(third)).not.toMatch(/Looked up at text/);
    // Both calls of text 3 send the same earlier conversation (only the newest message moves), so the second reads it from cache.
    const strip = (m: unknown) => JSON.stringify(m).replace(/,"cache_control":\{"type":"ephemeral"\}/g, "");
    expect(strip(requests[2][1].messages.slice(0, third.length))).toBe(strip(third));
    expect(replies[2].memoryReport).toMatchObject({ recordShown: true, earlierTexts: 2 });
  });

  it("the customer file is read once per conversation and kept in memory", async () => {
    let reads = 0;
    const ctx: SalesAgentContext = { nowMs: NOW, readers: { leadRequest: async () => { reads++; return "Deep cleaning, 2 bed 1 bath"; }, customerCard: async () => null, upcomingVisits: async () => [] } };
    let memory = emptyMemory();
    const history: SalesAgentMessage[] = [];
    for (const text of ["hi, how much?", "and with the fridge?"]) {
      history.push({ from: "customer", text });
      const { client, requests } = scripted(answer("exploring_prices", "Happy to help."));
      const reply = await runSalesAgentTurn({ client, context: ctx, history: [...history], memory });
      expect(JSON.stringify(requests[0].system)).toMatch(/Deep cleaning, 2 bed 1 bath/);
      memory = reply.memory;
      history.push({ from: "agent", text: reply.text });
    }
    expect(reads).toBe(1);
  });

  it("replay alternates customer / AI correctly and ends with our reply; the new text comes with the record", async () => {
    const { requests } = await converse([
      { customer: "how much for 3 bed 2 bath?", answers: [use(["get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }]), answer("exploring_prices", "It's $319.")] },
      { customer: "and deep?", answers: [answer("comparing_options", "Deep is $383? let me check"), answer("comparing_options", "I can check deep for you.")] },
    ]);
    const roles = requests[1][0].messages.map(m => m.role);
    expect(roles).toEqual(["user", "assistant", "user", "assistant", "user"]);
    const last = requests[1][0].messages.at(-1)!.content as Anthropic.TextBlockParam[];
    expect(last[0].text).toMatch(/VERIFIED \(LeadFlow tools\)/);
    expect(last[0].text).toMatch(/YOUR EARLIER INTERPRETATIONS \(not verified facts/);
    expect(last[0].text).toMatch(/Your read of their intent: text 1: exploring prices/);
    expect(last[1].text).toBe("and deep?");
  });

  it("the record says plainly when nothing has been done", () => {
    expect(renderRecord(emptyMemory(), 1)).toMatch(/No booking request recorded\. Nothing else has been done for this customer: no notes saved, no team contacted/);
  });

  it("details: the AI's interpretations, with changes kept in order (not a one-time default)", () => {
    const memory = emptyMemory();
    recordDetails(memory, 1, { service: "standard", bedrooms: 3, bathrooms: 2, frequency: "one-time" });
    recordDetails(memory, 2, { service: "standard", bedrooms: 3, bathrooms: 2 });
    recordDetails(memory, 3, { service: "standard", bedrooms: 2, bathrooms: 1 });
    const known = knownDetails(memory);
    expect(known.get("bedrooms")!.map(d => d.value)).toEqual(["3", "2"]);
    expect(known.has("frequency")).toBe(false);
    expect(renderRecord(memory, 4)).toMatch(/bedrooms 3 \(text 1\) → 2 \(text 3\)/);
  });

  it("a held reply is remembered as not sent", () => {
    const memory = emptyMemory();
    memory.turns.push({ text: 1, customer: "hi", reply: null, intent: null, exchange: [] });
    expect(replayTurns(memory).at(-1)).toEqual({ role: "assistant", content: "[LeadFlow note: no reply was sent to this text.]" });
  });
});

describe("never claim an action without a verified result", () => {
  const ok = new Set<number>();
  it.each([
    "I'll pass this along to the team.",
    "I'll check with the team and get back to you.",
    "I'll let the team know you have a dog.",
    "I'll make a note of that for the cleaners.",
    "I'll keep your details on file.",
    "I'm going to escalate this to a manager.",
  ])("never allowed: %s", text => {
    expect(checkReply(text, ok, NOW, { actionRecorded: true }).join(" ")).toMatch(/can't save or hold details/);
  });

  it.each([
    "I've sent your request to the team.",
    "Your request has been recorded.",
    "The team will reach out to confirm.",
    "Someone will text you shortly.",
    "You'll get a text shortly with your confirmation.",
  ])("only after a recorded booking request: %s", text => {
    expect(checkReply(text, ok, NOW).join(" ")).toMatch(/nothing has been recorded/);
    expect(checkReply(text, ok, NOW, { actionRecorded: true })).toEqual([]);
  });

  it("ordinary answers are not flagged", () => {
    for (const text of ["Yes, we bring all supplies.", "Our office number is on our site if you'd like to talk to someone.", "Inside the oven is a paid extra."]) {
      expect(checkReply(text, ok, NOW)).toEqual([]);
    }
  });
});

describe("intent: an interpretation, used only to avoid pushing; clarification is allowed", () => {
  const none = new Map();
  it("pushing for booking details while the customer is only exploring is flagged", () => {
    expect(softProblems("It's $319. What's your address and which day works?", { intent: "exploring_prices", customerText: "how much for 3 bed 2 bath", known: none }).join(" "))
      .toMatch(/not ready to book.*address/);
  });
  it("answering a question the customer asked is not pushing (dates, coverage)", () => {
    expect(softProblems("Yes, we cover Bethesda. What's your address so I can double check the zip?", { intent: "question", customerText: "do you serve Bethesda?", known: none })).toEqual([]);
    expect(softProblems("We clean Monday to Saturday. Which day were you thinking?", { intent: "exploring_prices", customerText: "do you have anything next week?", known: none })).toEqual([]);
  });
  it("a customer ready to book can be asked for everything", () => {
    expect(softProblems("Great! What's your address and full name?", { intent: "ready_to_book", customerText: "let's do it", known: none })).toEqual([]);
  });
  it("re-asking a known detail is flagged; a confirmation, a changed detail or the customer bringing it up is not", () => {
    const one = new Map([["bedrooms", [{ value: "3", text: 1 }]]]) as any;
    const two = new Map([["bedrooms", [{ value: "3", text: 1 }, { value: "2", text: 2 }]]]) as any;
    expect(softProblems("How many bedrooms is it?", { intent: "considering", customerText: "ok sounds good", known: one }).join(" ")).toMatch(/already have it/);
    expect(softProblems("Just to confirm, how many bedrooms is it?", { intent: "considering", customerText: "ok sounds good", known: one })).toEqual([]);
    expect(softProblems("How many bedrooms is it?", { intent: "considering", customerText: "ok sounds good", known: two })).toEqual([]);
    expect(softProblems("How many bedrooms are we cleaning?", { intent: "considering", customerText: "it's just the basement", known: one })).toEqual([]);
  });
  it("a soft problem gets one rewrite; if it remains, the reply is still sent and the problem recorded", async () => {
    const { replies } = await converse([
      { customer: "how much is a cleaning for 2 bed 1 bath?", answers: [use(["get_price", { service: "standard", bedrooms: 2, bathrooms: 1 }]),
        answer("exploring_prices", "It's $239. What's your address?"), answer("exploring_prices", "It's $239. And your address?")] },
    ]);
    expect(replies[0]).toMatchObject({ outcome: "reply", intent: "exploring_prices", problems: [] });
    expect(replies[0].softProblems.join(" ")).toMatch(/address/);
  });
});

describe("answer: plain text with an internal intent line (no enforced answer format, owner 2026-12-15)", () => {
  it("reads the intent line and removes it from the reply", () => {
    expect(readAnswer("Intent: question\nYes, we bring all supplies.")).toEqual({ intent: "question", reply: "Yes, we bring all supplies." });
    expect(readAnswer("intent: ready_to_book\n\nGreat! What's your address?")).toEqual({ intent: "ready_to_book", reply: "Great! What's your address?" });
    expect(readAnswer("**Intent:** Exploring prices\nIt's $319.")).toEqual({ intent: "exploring_prices", reply: "It's $319." });
    expect(readAnswer("Intent - comparing options\nDeep is $383.")).toEqual({ intent: "comparing_options", reply: "Deep is $383." });
  });
  it("the label never reaches the customer, wherever it is written", () => {
    for (const raw of ["It's $319.\nIntent: considering", "Intent: considering. It's $319.", "It's $319. (intent: considering)", "Intent: unsure\nIt's $319.",
      "[Intent: considering]\nIt's $319.", "Hi!\n\nIntent: considering\n\nIt's $319."]) {
      const { reply } = readAnswer(raw);
      expect(reply).not.toMatch(/intent/i);
      expect(reply).toMatch(/It's \$319\./);
    }
    expect(readAnswer("Intent: unsure\nIt's $319.").intent).toBeNull();
  });
  it("no label: the intent is unknown and the text is the reply; ordinary words are untouched", () => {
    expect(readAnswer("Just text")).toEqual({ intent: null, reply: "Just text" });
    expect(readAnswer("Our intention is a spotless home.")).toEqual({ intent: null, reply: "Our intention is a spotless home." });
    expect(readAnswer('{"intent":"question","reply":"Yes!"}')).toEqual({ intent: "question", reply: "Yes!" });
  });
  it("the request carries no answer format; the intent still reaches the soft checks and memory", async () => {
    const { replies, requests } = await converse([
      { customer: "how much for 2 bed 1 bath?", answers: [use(["get_price", { service: "standard", bedrooms: 2, bathrooms: 1 }]), answer("exploring_prices", "It's $239.")] },
    ]);
    for (const request of requests[0]) expect((request as any).output_config).toEqual({ effort: "medium" });
    expect(replies[0]).toMatchObject({ outcome: "reply", text: "It's $239.", intent: "exploring_prices" });
    expect(replies[0].memory.turns[0]).toMatchObject({ reply: "It's $239.", intent: "exploring_prices" });
    expect(SALES_AGENT_POLICY).toMatch(/Start your answer with one line, "Intent: "/);
    expect(SALES_AGENT_POLICY).not.toMatch(/required format/);
  });
  it("errors from the API are not hidden", async () => {
    const { client } = scripted(Object.assign(new Error("overloaded"), { status: 529 }));
    await expect(runSalesAgentTurn({ client, context: context(), history: [{ from: "customer", text: "hi" }], memory: emptyMemory() })).rejects.toThrow(/overloaded/);
  });
});

describe("owner business decisions (2026-12-14) in the tools and instructions", () => {
  it("every 3 / 4 weeks: only on request, priced at the monthly rate by the existing engine", async () => {
    const monthly = (await runSalesAgentTool("get_price", { service: "standard", bedrooms: 3, bathrooms: 2, frequency: "monthly" }, context())).output as any;
    const triweekly = (await runSalesAgentTool("get_price", { service: "standard", bedrooms: 3, bathrooms: 2, frequency: "every-3-weeks" }, context())).output as any;
    const row = triweekly.regularCleaning.find((r: any) => r.frequency === "every-3-weeks");
    expect(row.eachCleaningAfterTheFirst).toBe(monthly.regularCleaning.find((r: any) => r.frequency === "monthly").eachCleaningAfterTheFirst);
    expect(row.note).toMatch(/monthly rate/);
    // Not offered proactively: a default price shows only weekly / every two weeks / monthly.
    const plain = (await runSalesAgentTool("get_price", { service: "standard", bedrooms: 3, bathrooms: 2 }, context())).output as any;
    expect(plain.regularCleaning.map((r: any) => r.frequency)).toEqual(["weekly", "biweekly", "monthly"]);
    expect(SALES_AGENT_POLICY).toMatch(/every two weeks/i);
  });
  it("arrival: two-hour windows plus the exact 8:30 AM start", async () => {
    const calendar = calendarReference(NOW);
    expect(calendar.arrivalOptions[0]).toBe("8:30 AM exact start");
    expect(calendar.arrivalOptions.slice(1)).toEqual(["10:30 AM–12:30 PM", "12:30–2:30 PM", "2:30–4:30 PM", "4:30–6:30 PM"]);
  });
  it("inside appliances are paid extras for every service; price only the area being cleaned", async () => {
    const reference = salesReference().text;
    const list = JSON.parse(reference.split("# Price list (LeadFlow pricing engine)\n")[1]);
    expect(list.includedNotExtras).toMatch(/Inside appliances.*paid extras for every service/);
    expect(list.howPricesWork.join(" ")).toMatch(/only the area being cleaned/);
    expect(reference).toMatch(/These rules win over the company facts above:.*paid extras for every service/);
    const deepWithFridge = (await runSalesAgentTool("get_price", { service: "deep", bedrooms: 2, bathrooms: 1, extras: [{ id: "inside-fridge", quantity: 1 }] }, context())).output as any;
    expect(deepWithFridge.extrasTotal).not.toBe("$0");
  });
  it("the instructions forbid claiming unperformed actions and promise nothing on the team's behalf", () => {
    expect(SALES_AGENT_POLICY).not.toMatch(/check with the team|hold the details|have the team reach out/i);
    expect(SALES_AGENT_POLICY).toMatch(/prepare_booking/);
  });
});
