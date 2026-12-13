/**
 * New-customer sales conversations (owner-approved 2026-12-13, sales v6). Offline only: the AI is replaced by scripted answers
 * and every price comes from the existing price calculator.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPublicBookingPriceSnapshot, type PublicBookingPricingInput } from "../../shared/publicBookingPricing";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import { extrasPriceList, PRELIMINARY_PRICE_NOTE, renderSmsBookingPriceOnlyText } from "./bookingQuotePresentation";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import {
  advanceSmsBookingQuote, SMS_BOOKING_QUOTE_INSTRUCTIONS, SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS, SMS_LEAD_SALES_REPLACEMENTS,
  type SmsBookingQuoteUpdate,
} from "./smsBookingQuote";
import { createSmsBookingQuoteReplyGenerator } from "./smsBookingQuoteGeneration";
import type { SmsCustomerRecords } from "./smsCustomerRecords";
import {
  promisesTeamFollowUp, readQuotePriceOptions, regularServiceTask, thumbtackQuoteFacts, withLeadStaffTask, withThumbtackFacts,
} from "./smsLeadSales";

const NOW = Date.parse("2026-11-17T17:00:00.000Z");
const FUTURE_DATE = new Date(NOW + 86400000).toISOString().split("T")[0];
const home = (serviceId: PublicBookingPricingInput["serviceId"], bedrooms: number, bathrooms: number, condition = 5,
  extras: PublicBookingPricingInput["extras"] = []) => createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId, bedrooms, bathrooms,
  homeType: "House", condition, maidCount: 1, hourCount: 1, extras, recurrence: "one-time" });

let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("Thumbtack details go into the quote (never asked again)", () => {
  it("reads only the Thumbtack answers, never the free-text description", () => {
    expect(thumbtackQuoteFacts("My Thumbtack request:\nI'd like a deep clean of my 5 bedroom house\nHome size: 2 bedrooms and 2 bathrooms\nCleaning type: Standard cleaning\nFrequency: One time"))
      .toEqual({ serviceId: { value: "standard", quote: "Cleaning type: Standard cleaning" },
        bedrooms: { value: 2, quote: "Home size: 2 bedrooms and 2 bathrooms" }, bathrooms: { value: 2, quote: "Home size: 2 bedrooms and 2 bathrooms" } });
    expect(thumbtackQuoteFacts("Number of bedrooms: Studio\nNumber of bathrooms: 1.5 bathrooms\nType of cleaning: Move out cleaning"))
      .toEqual({ bedrooms: { value: 0, quote: "Number of bedrooms: Studio" }, bathrooms: { value: 1, quote: "Number of bathrooms: 1.5 bathrooms" },
        serviceId: { value: "moveout", quote: "Type of cleaning: Move out cleaning" } });
    expect(thumbtackQuoteFacts("Number of bedrooms: 3 bedrooms\nNumber of bathrooms: 3 bathrooms\nCleaning type: Deep cleaning")).toMatchObject({
      serviceId: { value: "deep" }, bedrooms: { value: 3 }, bathrooms: { value: 3 } });
    // Unclear answers are left for the conversation.
    expect(thumbtackQuoteFacts("Home size: 4+ bedrooms\nCleaning type: Standard or deep cleaning\nNumber of bathrooms: 9 bathrooms")).toEqual({});
    expect(thumbtackQuoteFacts(null)).toEqual({});
  });

  const conversation = [
    { role: "customer", content: "My Thumbtack request:\nHome size: 3 bedrooms and 2 bathrooms\nCleaning type: Deep cleaning", thumbtackRequest: true },
    { role: "assistant", content: "Hi!" },
    { role: "customer", content: "How much?", opMsgId: "m3", direction: "incoming" },
  ];
  const update = (fields: SmsBookingQuoteUpdate["fields"] = {}, evidence: SmsBookingQuoteUpdate["evidence"] = {}): SmsBookingQuoteUpdate =>
    ({ action: "quote", fields, evidence, intentEvidenceQuote: "How much?" });

  it("adds the missing details pointing at the request; the customer's own words and saved details always win", () => {
    expect(withThumbtackFacts(update(), null, conversation)).toEqual({ added: ["serviceId", "bedrooms", "bathrooms"], update: update(
      { serviceId: "deep", bedrooms: 3, bathrooms: 2 },
      { serviceId: { turnIndex: 0, quote: "Cleaning type: Deep cleaning" }, bedrooms: { turnIndex: 0, quote: "Home size: 3 bedrooms and 2 bathrooms" },
        bathrooms: { turnIndex: 0, quote: "Home size: 3 bedrooms and 2 bathrooms" } }) });
    // The customer said standard: it stays standard.
    const said = update({ serviceId: "standard" }, { serviceId: { turnIndex: 2, quote: "How much?" } });
    expect(withThumbtackFacts(said, null, conversation).update.fields.serviceId).toBe("standard");
    // Already saved from the conversation: not replaced.
    const saved = { fields: { bedrooms: 4 } } as any;
    expect(withThumbtackFacts(update(), saved, conversation).added).toEqual(["serviceId", "bathrooms"]);
    // Hourly quotes and conversations without a Thumbtack request are untouched.
    expect(withThumbtackFacts(update({ pricingMode: "hourly" }, { pricingMode: { turnIndex: 2, quote: "How much?" } }), null, conversation).added).toEqual([]);
    expect(withThumbtackFacts(update(), null, conversation.slice(1)).added).toEqual([]);
  });

  it("the added details pass the existing evidence checks and price the home", () => {
    const binding = { sessionId: 1, fromPhone: "+12025550123", receivingPhoneNumberId: "PN-1", providerMessageId: "m3", inboundText: "How much?",
      receivedAt: NOW, customerName: null };
    const advanced = advanceSmsBookingQuote(null, withThumbtackFacts(update(), null, conversation).update, { binding, originalConversation: conversation, nowMs: NOW });
    expect(advanced.unbacked).toEqual([]);
    expect(advanced.priceOnly?.preview.priceSnapshot.breakdown.firstCleaningTotalCents).toBe(38300); // 3 bed / 2 bath deep
  });
});

describe("prices LeadFlow adds (all from the existing price calculator)", () => {
  it("checks what Instinct asked for", () => {
    expect(readQuotePriceOptions({ alsoPrice: ["deep", "deep", "standard", "x"], regularVisitService: "same", regularVisitFrequency: "monthly", extrasPriceList: true }, "standard"))
      .toEqual({ alsoPrice: ["deep"], extrasPriceList: true });
    expect(readQuotePriceOptions({ alsoPrice: [], regularVisitService: "standard", regularVisitFrequency: "monthly", extrasPriceList: false }, "deep"))
      .toEqual({ regularVisitService: "standard", regularVisitFrequency: "monthly" });
    expect(readQuotePriceOptions({ regularVisitService: "deep" }, "deep")).toEqual({});
    expect(readQuotePriceOptions("nonsense", "deep")).toEqual({});
  });

  it("Nicole (3 bed / 2 bath, service not chosen): Standard and Deep side by side, preliminary", () => {
    expect(renderSmsBookingPriceOnlyText("Here are both so you can compare!", null, home("standard", 3, 2), true, true, {},
      { alsoPrice: ["deep"], assumedService: "standard", preliminary: true })).toBe(`Here are both so you can compare!

🧹 Service: Standard Cleaning
🛏️ Home size: 3 bed / 2 bath
💵 First cleaning: $319

🔁 Save with regular cleaning (each cleaning after the first):
Weekly: $255 (20% off)
Every 2 weeks: $271 (15% off)
Monthly: $287 (10% off)

🧹 Service: Deep Cleaning
💵 First cleaning: $383
🔁 With regular cleaning: Weekly: $306 (20% off) · Every 2 weeks: $325 (15% off) · Monthly: $345 (10% off)

📝 This price is for a home in normal condition. If it needs more work, let me know and I'll update it. Prices are based on the details so far; your final price is confirmed when you book.

What day works best to book your first cleaning? 🗓️`);
  });

  it("Shachi (3 bed / 3 bath deep, condition 7-8 → 7, then monthly Standard): the correct price of both", () => {
    const text = renderSmsBookingPriceOnlyText("Priced at a 7.", null, home("deep", 3, 3, 7), true, false, {},
      { regularVisitService: "standard", regularVisitFrequency: "monthly", preliminary: true });
    expect(text).toContain("🧹 Service: Deep Cleaning\n🛏️ Home size: 3 bed / 3 bath\n💵 First cleaning: $503\n🔁 Monthly Standard Cleaning after that: $314 per cleaning (10% off)");
    expect(text).not.toContain("$377"); // the old wrong answer: a monthly DEEP cleaning
    expect(text).not.toContain("Save with regular cleaning");
    const undecided = renderSmsBookingPriceOnlyText("Here you go.", null, home("deep", 3, 3, 7), true, false, {}, { regularVisitService: "standard", preliminary: true });
    expect(undecided).toContain("🔁 Regular Standard Cleaning (each cleaning after the first):\nWeekly: $279 (20% off)\nEvery 2 weeks: $297 (15% off)\nMonthly: $314 (10% off)");
    // Condition 8 is $544 (the lower number of "7-8" is used, as approved).
    expect(home("deep", 3, 3, 8).breakdown.firstCleaningTotalCents).toBe(54400);
  });

  it("Shaffiq (2 bed / 2 bath deep + 5 windows) and Toni (studio) prices; the extras price list", () => {
    expect(renderSmsBookingPriceOnlyText("Here you go.", null, home("deep", 2, 2, 5, [{ id: "interior-windows", quantity: 5 }]), true, false, {}, { preliminary: true }))
      .toContain("💵 First cleaning: $373\n✨ Extras:\n5 × Interior Windows at $10 each: $50");
    const toni = renderSmsBookingPriceOnlyText("Here you go.", null, home("standard", 0, 1), true, true, {}, { extrasPriceList: true, preliminary: true });
    expect(toni).toContain("💵 First cleaning: $169");
    expect(toni).toContain(`${extrasPriceList("en")}\n\n📝`);
    expect(extrasPriceList("en")).toBe("✨ Extras you can add:\n🗄️ Inside Cabinets: $50\n🧊 Inside Fridge: $45\n🔥 Inside Oven: $45\n🪟 Interior Windows: $10 per window\n🏠 Basement: $60\n🗂️ One Hour of Organizing: $70 per hour\n🧺 Laundry: $25 per load\n🧽 Wipe Walls: $20 per room\n🚗 Sweep Garage: $30");
    // Byron and Iris.
    expect(home("standard", 1, 1).breakdown.firstCleaningTotalCents).toBe(18900);
    expect(home("deep", 1, 1).breakdown.firstCleaningTotalCents).toBe(22700);
    expect(home("deep", 2, 1).breakdown.firstCleaningTotalCents).toBe(28700);
  });

  it("without options the price text is exactly what it was (existing customers)", () => {
    const before = renderSmsBookingPriceOnlyText("Hi", null, home("standard", 2, 2), true, true);
    expect(renderSmsBookingPriceOnlyText("Hi", null, home("standard", 2, 2), true, true, {}, {})).toBe(before);
    expect(before).not.toContain(PRELIMINARY_PRICE_NOTE.en);
  });
});

describe("staff tasks: never promised without one, never duplicated", () => {
  const plan = (replyText: string, task: any = null) => ({ replyText, task });
  it("recognises a promise to come back after checking with the team (English and Spanish)", () => {
    for (const yes of ["I'll check with our team and get back to you.", "We'll consult with the team to see if we can match it.",
      "Let me confirm with our manager.", "Consultaremos con nuestro equipo y te avisaremos.", "Te respondo en un momento."]) expect(promisesTeamFollowUp(yes)).toBe(true);
    for (const no of ["Let me know which day works best!", "Our team is background-checked and insured.", "We'll review your details when you book."])
      expect(promisesTeamFollowUp(no)).toBe(false);
  });
  it("adds the task when the reply promises one and has none; drops a task already open; keeps the reply text", () => {
    const added = withLeadStaffTask(plan("I'll check with our team and get back to you."), "Can you match $150?", []);
    expect(added).toEqual({ added: true, duplicateDropped: false, plan: plan("I'll check with our team and get back to you.",
      { title: "Lead is waiting for the team's answer", items: [{ title: "Reply to the customer about their request", evidenceQuote: "Can you match $150?" }] }) });
    // The same task is already open for this conversation: not added again, either way.
    expect(withLeadStaffTask(plan("I'll check with our team."), "ok?", ["Lead is waiting for the team's answer"])).toMatchObject({ added: false, plan: { task: null } });
    const own = { title: "Price match request", items: [{ title: "Review competitor quote", evidenceQuote: "match" }] };
    expect(withLeadStaffTask(plan("I'll check with our team.", own), "match", ["Price match request"])).toEqual({ added: false, duplicateDropped: true, plan: plan("I'll check with our team.") });
    // Instinct's own task is kept as it is.
    expect(withLeadStaffTask(plan("I'll check with our team.", own), "match", [])).toEqual({ added: false, duplicateDropped: false, plan: plan("I'll check with our team.", own) });
  });
  it("deep first, then regular Standard: the set-up task, added once", () => {
    const extra = regularServiceTask("deep", "standard", "monthly");
    expect(extra).toEqual({ title: "Set up monthly Standard cleaning after the first Deep cleaning",
      item: "Set up the monthly Standard cleaning visits after the first cleaning (the booking is the first cleaning only)" });
    expect(withLeadStaffTask(plan("All set!"), "Book it", [], extra).plan.task).toEqual({ title: extra.title, items: [{ title: extra.item, evidenceQuote: "Book it" }] });
    expect(withLeadStaffTask(plan("All set!"), "Book it", [extra.title], extra)).toMatchObject({ added: false, plan: { task: null } });
  });
});

describe("new-customer instructions", () => {
  it("every approved change is applied, and only to the new-customer version", () => {
    for (const [from, to] of SMS_LEAD_SALES_REPLACEMENTS) {
      expect(SMS_BOOKING_QUOTE_INSTRUCTIONS).toContain(from);
      expect(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS).toContain(to);
      expect(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS).not.toContain(from);
    }
    for (const gate of ["Otherwise ask before giving a price", "before the price, offer the full extras menu once", "Ask it in its own text, after the extras, before the quote.",
      "settled and you've asked about frequency, send the quote", "will consult with our team to see if we can match their quote"]) {
      expect(SMS_BOOKING_QUOTE_INSTRUCTIONS).toContain(gate); // existing customers: unchanged
      expect(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS).not.toContain(gate);
    }
    for (const rule of ["A price needs ONLY the service, bedrooms and bathrooms", "record the lower number", "Never offer or mention a flexible-arrival discount or any other discount",
      "Answer EVERY question", "The customer's latest explicit information always wins", "never say a task was created", "Booking rules are unchanged",
      "LeadFlow then shows the Standard and the Deep price side by side", "recurrence is one-time"]) expect(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS).toContain(rule);
    // The booking-agreement rules are word for word the same.
    const booking = /link = book it now[^\n]*?Asking for a price is never permission to book\./.exec(SMS_BOOKING_QUOTE_INSTRUCTIONS)![0];
    expect(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS).toContain(booking);
  });
});

// ---- The generator, end to end with a scripted AI ----
const leadRequest = "My Thumbtack request:\nLooking for a cleaning\nHome size: 3 bedrooms and 3 bathrooms\nCleaning type: Deep cleaning\nAddress: 1 Invented Way";
function fixture(text: string, history?: any[]): ClaudeCustomerReplyInput {
  const originalConversation = history ?? [
    { role: "assistant", content: "Hi Sam! Thanks for your request." },
    { role: "customer", content: text, opMsgId: "msg-current", direction: "incoming" },
  ];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 7, providerMessageId: "msg-current", fromPhone: "+12025550123",
    receivingPhoneNumberId: "PN-actual", receivingPhoneNumber: "+12025550999", inboundText: text, createdAt: NOW - 1, receivedAt: NOW, customerName: "Sam Invented",
    historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex") };
  return { incomingMessage: text, context: { binding, contact: { sessionId: "7", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
const leadRecords = (extra: Partial<SmsCustomerRecords> = {}): SmsCustomerRecords => ({ openStaffTasks: [], bookingContext: null, unavailableRecords: [], leadRequest, ...extra });
const existingRecords: SmsCustomerRecords = { openStaffTasks: [], unavailableRecords: [],
  bookingContext: { customerFound: true, upcomingBooking: { status: "confirmed", date: "2026-11-20" }, mostRecentPastBooking: null } };
const answer = (bookingQuote: unknown, replyText = "Here you go!", extra: Record<string, unknown> = {}) =>
  ({ finalSmsText: JSON.stringify({ replyText, task: null, bookingQuote, quoteTextTemplate: null, ...extra }) });
function generator(records: SmsCustomerRecords, ...answers: ReturnType<typeof answer>[]) {
  const runner = vi.fn(async (_options: InitialLeadDraftOptions) => answers.length > 1 ? answers.shift()! : answers[0]);
  return { runner, generate: createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
    smsBookingQuote: { readState: async () => null }, readCustomerRecords: async () => records }) };
}

describe("new-customer conversations through the real generator", () => {
  it("a price question after a Thumbtack request: priced right away from the request, nothing asked again", async () => {
    const input = fixture("How much would it be?");
    const { runner, generate } = generator(leadRecords(), answer({ action: "quote", fields: {}, evidence: {}, intentEvidenceQuote: "How much would it be?" }));
    const plan = await generate(input);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(plan.replyText).toBe("Here you go!");
    expect(plan.smsBookingQuote?.update.fields).toEqual({ serviceId: "deep", bedrooms: 3, bathrooms: 3 });
    expect(plan.smsBookingQuote?.update.evidence.serviceId).toEqual({ turnIndex: 0, quote: "Cleaning type: Deep cleaning" });
    expect(plan.smsBookingQuote?.priceOptions).toEqual({ preliminary: true });
    expect(plan.smsBookingQuote?.quoteTextTemplate).not.toBeNull();
    const context = JSON.parse(runner.mock.calls[0][0].userPrompt).context;
    expect(context.smsBookingQuote.thumbtackRequestDetailsInQuote).toEqual({ serviceId: "deep", bedrooms: 3, bathrooms: 3 });
    expect(runner.mock.calls[0][0].systemPrompt).toContain(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS);
  });

  it("service not known: Standard priced with Deep beside it, Standard never saved as the customer's choice", async () => {
    const input = fixture("3 bed 2 bath, how much?");
    const { generate } = generator(leadRecords({ leadRequest: undefined }), answer({ action: "quote", fields: { bedrooms: 3, bathrooms: 2 },
      evidence: { bedrooms: { turnIndex: 1, quote: "3 bed" }, bathrooms: { turnIndex: 1, quote: "2 bath" } }, intentEvidenceQuote: "how much?" }));
    const plan = await generate(input);
    expect(plan.smsBookingQuote?.update.fields.serviceId).toBeUndefined();
    expect(plan.smsBookingQuote?.priceOptions).toEqual({ assumedService: "standard", alsoPrice: ["deep"], preliminary: true });
    const advanced = advanceSmsBookingQuote(null, plan.smsBookingQuote!.update, { binding: input.context.binding as any,
      originalConversation: plan.smsBookingQuote!.originalConversation, nowMs: NOW, assumedService: "standard" });
    expect(advanced.state.fields.serviceId).toBeUndefined();
    expect(advanced.priceOnly?.preview.priceSnapshot.breakdown.firstCleaningTotalCents).toBe(31900);
  });

  it("'we'll check with our team' always comes with a task; an existing customer's reply is untouched", async () => {
    const input = fixture("Can you do it for $150?");
    const reply = "Thanks Sam! I'll check with our team and get back to you.";
    const lead = await generator(leadRecords(), answer(null, reply)).generate(input);
    expect(lead.task).toEqual({ title: "Lead is waiting for the team's answer", items: [{ title: "Reply to the customer about their request", evidenceQuote: "Can you do it for $150?" }] });
    expect(lead.replyText).toBe(reply);
    const again = await generator(leadRecords({ openStaffTasks: [{ title: "Lead is waiting for the team's answer", status: "unclaimed", items: [] }] }), answer(null, reply)).generate(input);
    expect(again.task).toBeNull(); // already open: not added twice
    const customer = await generator(existingRecords, answer(null, reply)).generate(input);
    expect(customer).toEqual({ replyText: reply, task: null });
  });

  it("deep first, then monthly Standard: a booking books the first cleaning only and creates the set-up task", async () => {
    const text = `Book the deep clean for ${FUTURE_DATE} at 10:00, condition 7, no extras, then monthly standard after`;
    const input = fixture(text, [{ role: "customer", content: text, opMsgId: "msg-current", direction: "incoming" }]);
    const quote = (recurrence: string) => ({ action: "link", intentEvidenceQuote: "Book the deep clean", bookingIntent: { kind: "asked_to_book", customerTurnIndex: 1 },
      fields: { condition: 7, extras: [], extrasConfirmed: true, recurrence, address: "1 Invented Way", requestedLocalDate: FUTURE_DATE, requestedLocalTime: "10:00", customerName: "Sam Invented" },
      evidence: { condition: { turnIndex: 1, quote: "condition 7" }, extras: { turnIndex: 1, quote: "no extras" }, extrasConfirmed: { turnIndex: 1, quote: "no extras" },
        recurrence: { turnIndex: 1, quote: recurrence === "monthly" ? "monthly standard after" : "Book the deep clean" }, address: { turnIndex: 0, quote: "Address: 1 Invented Way" },
        requestedLocalDate: { turnIndex: 1, quote: FUTURE_DATE }, requestedLocalTime: { turnIndex: 1, quote: "10:00" }, customerName: { turnIndex: 1, quote: "Book" } } });
    const options = { priceOptions: { alsoPrice: [], regularVisitService: "standard", regularVisitFrequency: "monthly", extrasPriceList: false } };
    // Instinct first puts monthly on the deep cleaning: it is told once, answers again with one-time, and the booking goes ahead.
    const { runner, generate } = generator(leadRecords(),
      answer({ ...quote("monthly"), ...options }, "Booking it!"), answer({ ...quote("one-time"), ...options }, "Booking your deep clean!"));
    const plan = await generate(input);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(JSON.parse(runner.mock.calls[1][0].userPrompt).context.leadflowFeedback).toMatchObject({ notDone: "booking" });
    expect(JSON.parse(runner.mock.calls[1][0].userPrompt).context.leadflowFeedback.reason).toContain("set recurrence to one-time");
    expect(plan.smsBookingQuote?.update.action).toBe("link");
    expect(plan.smsBookingQuote?.update.fields.recurrence).toBe("one-time");
    expect(plan.smsBookingQuote?.priceOptions).toEqual({ regularVisitService: "standard", regularVisitFrequency: "monthly" });
    expect(plan.task).toEqual({ title: "Set up monthly Standard cleaning after the first Deep cleaning",
      items: [{ title: "Set up the monthly Standard cleaning visits after the first cleaning (the booking is the first cleaning only)", evidenceQuote: text }] });

    // If Instinct still books monthly deep cleanings after being told: nothing is booked; the price and an offer to book go out.
    runner.mockReset();
    runner.mockResolvedValue(answer({ ...quote("monthly"), ...options }, "Booking it!"));
    const blocked = await generate(input);
    expect(blocked.smsBookingQuote?.update.action).toBe("quote");
    expect(blocked.smsBookingQuote?.update).not.toHaveProperty("bookingIntent");
    expect(blocked.replyText).not.toBe("Booking it!");
    expect(blocked.task).toBeNull();
  });

  it("existing customers: no Thumbtack prefill, no added prices, no preliminary note, today's instructions", async () => {
    const input = fixture("How much would it be?");
    const { runner, generate } = generator({ ...existingRecords, leadRequest }, answer({ action: "quote", fields: {}, evidence: {}, intentEvidenceQuote: "How much would it be?" }));
    const plan = await generate(input);
    expect(runner.mock.calls[0][0].systemPrompt).not.toContain("NEW-CUSTOMER SALES");
    expect(JSON.parse(runner.mock.calls[0][0].userPrompt).context.smsBookingQuote).not.toHaveProperty("thumbtackRequestDetailsInQuote");
    expect(plan.smsBookingQuote?.update.fields).toEqual({});
    expect(plan.smsBookingQuote).not.toHaveProperty("priceOptions");
  });
});
