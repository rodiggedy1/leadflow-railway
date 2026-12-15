/**
 * Tool-based sales agent: BOOKING EXECUTION (owner-approved 2026-12-15). Offline tests: no internet, no keys, no database.
 * Claude is replaced by scripted answers and the existing booking steps by a fake booker; the real booking steps are tested
 * on a local throwaway database in booking.localdb.test.ts.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { runSalesAgentTurn, type SalesAgentClient, type SalesAgentMessage } from "./agent";
import { createSalesAgentBooker, salesBookedText, salesBookingInput, type SalesAgentBooker, type SalesAgentBooking } from "./booking";
import { emptyMemory, replayTurns, type SalesAgentMemory } from "./memory";
import { runSalesAgentTool, type SalesAgentContext, type SalesAgentReaders } from "./tools";

// Monday 2026-12-14, 10:00 AM in New York.
const NOW = Date.parse("2026-12-14T15:00:00Z");
const PHONE = "+14455550123";
const URL = `https://staging.example.test/add-payment/bp1_${"a".repeat(44)}`;
const noRecords: SalesAgentReaders = { leadRequest: async () => null, customerCard: async () => null, upcomingVisits: async () => [] };
const request = { service: "standard", bedrooms: 2, bathrooms: 1, frequency: "one-time", date: "2026-12-16", time: "10:30",
  address: "45 Sample Rd, Arlington, VA 22201", name: "Avery Test", customer_agreement: "yes book it" };

/** A fake booker that records its calls and books with the existing text (no database). */
function fakeBooker(outcome: "book" | "off" | "throw" = "book") {
  const calls: Array<{ raw: Record<string, unknown>; earlierTokens: string[] }> = [];
  let n = 0;
  const book: SalesAgentBooker = async (raw, earlierTokens) => {
    calls.push({ raw, earlierTokens });
    if (outcome === "off") return { booked: false, reason: "Booking by the AI is switched off or paused for this customer; the request is recorded for our team." };
    if (outcome === "throw") throw new Error("boom");
    const plan = salesBookingInput(raw, PHONE);
    if (!plan.ok) return { booked: false, reason: plan.problem };
    n++;
    const booking: SalesAgentBooking = { bookingId: 100 + n, publicBookingNumber: `MIB-TEST-${n}`, paymentUrl: URL, created: true, replacedBookingIds: n > 1 ? [100 + n - 1] : [],
      token: `mib-avery-test-${n}`, confirmationText: salesBookedText(plan.input, URL, plan.oneTimeUndecided), followUp: plan.followUp };
    return { booked: true, booking };
  };
  return { book, calls };
}
const context = (book?: SalesAgentBooker): SalesAgentContext => ({ nowMs: NOW, readers: noRecords, customerTexts: ["yes book it"], ...(book ? { book } : {}) });

// Scripted Claude (same shape as the other sales agent tests).
let seq = 0;
const message = (content: Anthropic.ContentBlock[], stop: Anthropic.Message["stop_reason"]): Anthropic.Message => ({
  id: `msg_${++seq}`, type: "message", role: "assistant", model: "test", content, stop_reason: stop, stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as Anthropic.Usage,
} as Anthropic.Message);
const use = (name: string, input: unknown) => message([{ type: "tool_use", id: `tu_${++seq}`, name, input } as Anthropic.ToolUseBlock], "tool_use");
const say = (text: string) => message([{ type: "text", text, citations: null } as Anthropic.TextBlock], "end_turn");
function scripted(...answers: Anthropic.Message[]): { client: SalesAgentClient; requests: Anthropic.MessageCreateParamsNonStreaming[] } {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return { requests, client: { create: async params => { requests.push(structuredClone(params)); const next = answers.shift(); if (!next) throw new Error("no more answers"); return next; } } };
}

describe("booking input: the agent's checked request for the existing booking steps", () => {
  it("a standard regular cleaning keeps its frequency; the phone is the conversation's, never the AI's", () => {
    const plan = salesBookingInput({ ...request, frequency: "biweekly", notes: "1 full + 1 half bath", phone: "+19999999999" }, PHONE);
    expect(plan).toMatchObject({ ok: true, officeNote: null, followUp: null, oneTimeUndecided: false });
    if (!plan.ok) throw new Error("expected ok");
    expect(plan.input).toMatchObject({ customerName: "Avery Test", customerPhone: PHONE, address: "45 Sample Rd, Arlington, VA 22201",
      requestedLocalDate: "2026-12-16", requestedLocalTime: "10:30", notes: ["1 full + 1 half bath"] });
    expect(plan.input.pricing).toMatchObject({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, condition: 5, homeType: "House", recurrence: "biweekly", extras: [] });
  });

  it("deep first, then regular cleanings: the deep cleaning is booked one-time and staff get an office note (owner, 2026-12-15)", () => {
    const plan = salesBookingInput({ ...request, service: "deep", frequency: "biweekly", condition: 7 }, PHONE);
    if (!plan.ok) throw new Error("expected ok");
    expect(plan.input.pricing).toMatchObject({ serviceId: "deep", recurrence: "one-time", condition: 7 });
    expect(plan.officeNote).toBe("The customer wants regular Standard cleanings every two weeks after this first Deep cleaning. This first cleaning is booked as one-time: please set up the regular Standard visits.");
    expect(plan.followUp).toMatch(/one-time first cleaning.*regular Standard cleanings every two weeks/);
    expect(plan.oneTimeUndecided).toBe(false);
    const moveOut = salesBookingInput({ ...request, service: "moveout", frequency: "monthly" }, PHONE);
    expect(moveOut).toMatchObject({ ok: true, input: { pricing: { serviceId: "moveout", recurrence: "one-time" } } });
    expect(moveOut.ok && moveOut.officeNote).toMatch(/every month after this first Move-in\/Move-out cleaning/);
  });

  it("every 3 / 4 weeks (not a booking-page frequency) is never booked as a wrong schedule", () => {
    const plan = salesBookingInput({ ...request, frequency: "every-3-weeks" }, PHONE);
    expect(plan).toMatchObject({ ok: true, input: { pricing: { recurrence: "one-time" } } });
    expect(plan.ok && plan.officeNote).toMatch(/regular Standard cleanings every 3 weeks \(priced at our monthly rate\).*please set up/);
  });

  it("one-time (or undecided) gets the existing one-time switch line; an incomplete address is refused", () => {
    expect(salesBookingInput(request, PHONE)).toMatchObject({ ok: true, oneTimeUndecided: true, officeNote: null });
    expect(salesBookingInput({ ...request, address: "DC" }, PHONE)).toMatchObject({ ok: false, problem: expect.stringMatching(/address/) });
  });

  it("the customer's text is the existing approved confirmation, ending with the payment link", () => {
    const plan = salesBookingInput(request, PHONE);
    if (!plan.ok) throw new Error("expected ok");
    const text = salesBookedText(plan.input, URL, true);
    expect(text).toMatch(/^You're booked! 🎉 Your cleaning is reserved for Wednesday, December 16 at 10:30 AM\. Here are the details:/);
    expect(text).toContain("💵 Total: $239");
    expect(text).toContain("Booked as a one-time cleaning. You can switch to regular cleaning any time, just text us.");
    expect(text.endsWith(`Last step to finalize your booking: add your card, Apple Pay or Google Pay here to secure it (no charge today): 👇\n🔗 ${URL}`)).toBe(true);
    expect(() => salesBookedText(plan.input, "https://staging.example.test/book/mib-x", true)).toThrow("SALES_BOOKED_TEXT_INVALID");
  });
});

describe("prepare_booking books only when every existing check passes", () => {
  it("books an agreed, complete request and tells the AI the confirmation goes in place of its reply", async () => {
    const { book, calls } = fakeBooker();
    const result = await runSalesAgentTool("prepare_booking", request, { ...context(book), actions: { recorded: () => null, bookingTokens: () => ["mib-earlier"] } });
    expect(calls).toHaveLength(1);
    expect(calls[0].earlierTokens).toEqual(["mib-earlier"]);
    expect(result.output).toMatchObject({ ok: true, recorded: true, booked: true, bookingNumber: "MIB-TEST-1" });
    expect((result.output as any).whatHappensNext).toMatch(/^BOOKED: .*sent in place of your reply/);
    expect(result.booking?.confirmationText).toMatch(/^You're booked!/);
    expect(result.action).toMatchObject({ status: "recorded", booking: { bookingId: 101, publicBookingNumber: "MIB-TEST-1", token: "mib-avery-test-1" } });
  });

  it("never books without the customer's agreement, with missing details, for a past date, or twice", async () => {
    const { book, calls } = fakeBooker();
    expect((await runSalesAgentTool("prepare_booking", { ...request, customer_agreement: "Wednesday at 10:30" }, { ...context(book), customerTexts: ["Wednesday at 10:30"] })).output).toMatchObject({ ok: false, recorded: false });
    expect((await runSalesAgentTool("prepare_booking", { ...request, address: undefined }, context(book))).output).toMatchObject({ ok: false, stillNeeded: ["address"] });
    expect((await runSalesAgentTool("prepare_booking", { ...request, date: "2026-12-10" }, context(book))).output).toMatchObject({ ok: false });
    expect((await runSalesAgentTool("prepare_booking", request, { ...context(book), actions: { recorded: () => ({ text: 1 }) } })).output).toMatchObject({ duplicate: true, recorded: false });
    expect(calls).toHaveLength(0);
  });

  it("switched off, paused or failed: nothing is booked and the request is recorded for the team, as before", async () => {
    for (const mode of ["off", "throw"] as const) {
      const { book, calls } = fakeBooker(mode);
      const result = await runSalesAgentTool("prepare_booking", request, context(book));
      expect(calls).toHaveLength(1);
      expect(result.booking).toBeUndefined();
      expect(result.output).toMatchObject({ ok: true, recorded: true, notBooked: expect.any(String) });
      expect((result.output as any).booked).toBeUndefined();
      expect((result.output as any).whatHappensNext).toMatch(/^TRIAL: the booking request is recorded for our team; nothing was booked/);
      expect(result.action).toMatchObject({ status: "recorded" });
      expect(result.action?.booking).toBeUndefined();
    }
  });

  it("without a booker (no booking execution), prepare_booking is unchanged: record only", async () => {
    const result = await runSalesAgentTool("prepare_booking", request, context());
    expect(result.output).toMatchObject({ ok: true, recorded: true });
    expect((result.output as any).notBooked).toBeUndefined();
    expect(result.booking).toBeUndefined();
  });
});

describe("the reply: the approved confirmation once booked", () => {
  async function converse(book: SalesAgentBooker, steps: Array<{ customer: string; answers: Anthropic.Message[] }>) {
    let memory: SalesAgentMemory = emptyMemory();
    const history: SalesAgentMessage[] = [];
    const replies = [], requests: Anthropic.MessageCreateParamsNonStreaming[][] = [];
    for (const step of steps) {
      history.push({ from: "customer", text: step.customer });
      const s = scripted(...step.answers);
      const reply = await runSalesAgentTurn({ client: s.client, context: { nowMs: NOW, readers: noRecords, book }, history: [...history], memory });
      memory = reply.memory;
      if (reply.outcome === "reply") history.push({ from: "agent", text: reply.text });
      replies.push(reply); requests.push(s.requests);
    }
    return { replies, requests, memory };
  }

  it("the confirmation with the payment link replaces Claude's wording, without a rewrite", async () => {
    const { book } = fakeBooker();
    const { replies, memory } = await converse(book, [{ customer: "yes book it", answers: [use("prepare_booking", request), say("Intent: ready_to_book\nGreat, you're all booked!")] }]);
    const reply = replies[0];
    expect(reply.outcome).toBe("reply");
    expect(reply.text).toMatch(/^You're booked! 🎉/);
    expect(reply.text.endsWith(URL)).toBe(true);
    expect(reply.intent).toBe("ready_to_book");
    expect(reply.booking).toMatchObject({ bookingId: 101, publicBookingNumber: "MIB-TEST-1", paymentUrl: URL });
    expect(reply.modelCalls).toBe(2); // the tool call and the reply; no rewrite
    expect(reply.problems).toEqual([]);
    expect(memory.turns[0].reply).toBe(reply.text); // what the customer actually received
    expect(memory.actions[0]).toMatchObject({ status: "recorded", booking: { token: "mib-avery-test-1" } });
    // Remembered without a separate record (2026-12-15): the next text replays the booking result and the confirmation sent.
    const replayed = JSON.stringify(replayTurns(memory));
    expect(replayed).toMatch(/\\"booked\\":true,\\"bookingNumber\\":\\"MIB-TEST-1\\"/);
    expect(replayed).toContain(JSON.stringify(reply.text).slice(1, -1));
  });

  it("a changed detail books again with the earlier booking's token (the existing step replaces it); saying 'booked' is then true", async () => {
    const { book, calls } = fakeBooker();
    const { replies, memory } = await converse(book, [
      { customer: "yes book it", answers: [use("prepare_booking", request), say("Intent: ready_to_book\nDone!")] },
      { customer: "actually make it Thursday", answers: [use("prepare_booking", { ...request, date: "2026-12-17" }), say("Intent: ready_to_book\nUpdated!")] },
      { customer: "thanks! what time again?", answers: [say("Intent: question\nYou're booked for Thursday, December 17 at 10:30 AM.")] },
    ]);
    expect(calls.map(c => c.earlierTokens)).toEqual([[], ["mib-avery-test-1"]]);
    expect(replies[1].text).toMatch(/^You're booked! 🎉 Your cleaning is reserved for Thursday, December 17/);
    expect(replies[1].booking).toMatchObject({ replacedBookingIds: [101] });
    expect(memory.actions.map(a => [a.booking?.publicBookingNumber, a.replacesText])).toEqual([["MIB-TEST-1", null], ["MIB-TEST-2", 1]]);
    expect(replies[2]).toMatchObject({ outcome: "reply", text: "You're booked for Thursday, December 17 at 10:30 AM.", problems: [] });
    expect(replies[2].modelCalls).toBe(1);
  });

  it("when booking is off the conversation is exactly as before (the 'booked' claim is still refused)", async () => {
    const { book } = fakeBooker("off");
    const { replies } = await converse(book, [{ customer: "yes book it", answers: [use("prepare_booking", request),
      say("Intent: ready_to_book\nYour booking request is in. You'll get a text shortly with your confirmation and a secure link to add your card.")] }]);
    expect(replies[0]).toMatchObject({ outcome: "reply", booking: null, problems: [] });
    expect(replies[0].text).toMatch(/^Your booking request is in\./);
  });
});

describe("the instructions and tool description say what the tool now does (nothing else changed)", () => {
  it("booked only when prepare_booking says booked; otherwise the request is recorded for the team", async () => {
    const { SALES_AGENT_POLICY } = await import("./policy");
    const { SALES_AGENT_TOOLS } = await import("./tools");
    expect(SALES_AGENT_POLICY).not.toMatch(/You cannot book/);
    expect(SALES_AGENT_POLICY).toMatch(/Don't say they're booked unless it returned booked: true/);
    expect(SALES_AGENT_POLICY).toMatch(/prepare_booking is the only thing you can do\. You can't hold a spot, send links, save notes or contact the team/);
    const tool = SALES_AGENT_TOOLS.find(t => t.name === "prepare_booking")!;
    expect(tool.description).toMatch(/books it: LeadFlow makes the booking and its payment link/);
    expect(tool.description).not.toMatch(/does not book/);
  });
});

describe("the booker's own safeguards", () => {
  it("switched off or paused: nothing is read or written", async () => {
    const db = new Proxy({}, { get: () => { throw new Error("the database must not be used"); } }) as any;
    const after = vi.fn();
    const book = createSalesAgentBooker(db, PHONE, { allowed: async () => false, after });
    expect(await book(request, [])).toMatchObject({ booked: false, reason: expect.stringMatching(/switched off or paused/) });
    expect(after).not.toHaveBeenCalled();
  });

  it("a failed transaction (for example the payment link) books nothing and never runs the after-booking steps", async () => {
    const db = { transaction: async () => { throw new Error("PAYMENT_LINK_FAILED"); } } as any;
    const after = vi.fn();
    const book = createSalesAgentBooker(db, PHONE, { allowed: async () => true, after });
    expect(await book(request, [])).toMatchObject({ booked: false, reason: expect.stringMatching(/PAYMENT_LINK_FAILED.*nothing was booked/) });
    expect(after).not.toHaveBeenCalled();
  });
});
