import { SMS_ANSWER_SCHEMA } from "./structuredAnswer";
import { SMS_LEAD_FOLLOW_UP_INSTRUCTIONS } from "../leads/leadFollowUpNote";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICED_EXTRAS, type PublicBookingPricingInput } from "../../shared/publicBookingPricing";
import { buildSystemPrompt } from "../csReplyStream";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import { buildCallBookingQuoteSms, createSmsBookingQuotePresentation, renderSmsBookingQuoteText } from "./bookingQuotePresentation";
import {
  CLAUDE_CUSTOMER_SMS_PLAN_INSTRUCTIONS,
  CLAUDE_CUSTOMER_SMS_ACTING_PLAN_INSTRUCTIONS,
  CLAUDE_CUSTOMER_SMS_STYLE_INSTRUCTIONS,
  createClaudeCustomerReplyGenerator,
  createClaudeCustomerSmsGeneratorWithReply,
  type ClaudeCustomerReplyInput,
  type ClaudeCustomerSmsGenerationBinding,
} from "./claudeCustomerSmsGeneration";
import { advanceSmsBookingQuote, SMS_BOOKING_QUOTE_INSTRUCTIONS, SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS, type SmsBookingQuoteFields, type SmsBookingQuoteState, type SmsBookingQuoteUpdate } from "./smsBookingQuote";
import { PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS } from "./smsProductionQuoteInstructions";
import { createSmsBookingQuoteReplyGenerator, usesSalesInstructions, SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS, SMS_LEAD_BOOKING_QUOTE_GENERATION_INSTRUCTIONS, SMS_BOOK_AGAIN_INSTRUCTIONS, SMS_CUSTOMER_CARD_INSTRUCTIONS, SMS_HISTORY_AND_RECORDS_INSTRUCTIONS, SMS_ACCESS_INFO_INSTRUCTION, SMS_QUALITY_COMPLAINT_INSTRUCTIONS } from "./smsBookingQuoteGeneration";

const NOW = Date.parse("2026-11-17T17:00:00.000Z");
const FUTURE_DATE = new Date(NOW + 86400000).toISOString().split("T")[0];
const fields: SmsBookingQuoteFields = {
  pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 2,
  homeType: "House", condition: 5, extras: [], extrasConfirmed: true, recurrence: "one-time",
  address: "123 Synthetic Street, Washington DC", requestedLocalDate: FUTURE_DATE, requestedLocalTime: "10:30",
};
const fullText = `Please send a NEW cleaning booking link. Standard home cleaning, 2 bedrooms, 2 bathrooms, House, condition 5, one-time, no extras confirmed, 123 Synthetic Street, Washington DC, ${FUTURE_DATE} at 10:30.`;
const quoteTemplate = "Hi Maya! Your first cleaning quote is {{firstCleaningPrice}}. {{extras}}. This is a quote, not a confirmed booking.";
const linkTemplate = `${quoteTemplate} Review and complete your booking here: {{bookingLink}}`;
function fixture(text = fullText, history?: any[], changes: Partial<ClaudeCustomerSmsGenerationBinding> = {}): ClaudeCustomerReplyInput {
  const originalConversation = history ?? [
    { role: "user", content: "I am interested in a new cleaning.", opMsgId: "old-customer" },
    { role: "assistant", content: "Which service and home details would you prefer?" },
    { role: "customer", content: text, opMsgId: changes.providerMessageId ?? "msg-current", direction: "incoming" },
  ];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 42, providerMessageId: "msg-current", fromPhone: "+12025550123",
    receivingPhoneNumberId: "PN-actual", receivingPhoneNumber: "+12025550999", inboundText: text,
    createdAt: NOW - 1, receivedAt: NOW, customerName: "Maya Lane",
    historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex"), ...changes };
  return { incomingMessage: text, context: { binding, contact: { sessionId: "42", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
/** Token trim: the expected model payload. Internal IDs, hashes and provider metadata are left out;
 * each turn keeps who/what/when plus its turnIndex. The knowledge base is only in the fixed instructions.
 * History window: only the last 30 turns (fixtures end with the current inbound), with ORIGINAL indices. */
function modelPayload(input: ClaudeCustomerReplyInput, smsBookingQuote: Record<string, unknown>) {
  const { receivingPhoneNumberId: _lineId, ...context } = input.context as Record<string, any>;
  const turns = context.originalConversation as any[], start = Math.max(0, turns.length - 30);
  return { incomingMessage: input.incomingMessage, context: { ...context,
    binding: { fromPhone: context.binding.fromPhone, customerName: context.binding.customerName },
    contact: { displayName: context.contact.displayName, phone: context.contact.phone },
    ...(start > 0 ? { earlierMessagesOmitted: start } : {}),
    originalConversation: turns.slice(start).map((turn, offset) => ({ turnIndex: start + offset, role: turn.role, content: turn.content })),
    smsBookingQuote } };
}
function update(input: ClaudeCustomerReplyInput, patch: SmsBookingQuoteFields = fields, options: Partial<SmsBookingQuoteUpdate> = {}): SmsBookingQuoteUpdate {
  const turnIndex = (input.context.originalConversation as any[]).length - 1;
  // Owner, 2026-12-08: a booking needs the customer's own request to book (here: the current text).
  return { action: "link", fields: structuredClone(patch), intentEvidenceQuote: input.incomingMessage,
    bookingIntent: { kind: "asked_to_book", customerTurnIndex: turnIndex },
    evidence: Object.fromEntries(Object.keys(patch).map(key => [key, { turnIndex, quote: input.incomingMessage }])), ...options };
}
function harness(result: unknown, state: SmsBookingQuoteState | null = null, options: { signal?: AbortSignal } = {}) {
  const readKnowledge = vi.fn(async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE);
  const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: typeof result === "string" ? result : JSON.stringify(result) }));
  const readState = vi.fn(async (_binding: ClaudeCustomerSmsGenerationBinding) => state);
  return { readKnowledge, runner, readState, generate: createSmsBookingQuoteReplyGenerator({ readKnowledge, runner, smsBookingQuote: { readState }, ...options }) };
}
/** Owner, 2026-12-08 (sales v3): when a booking couldn't be done, Instinct is asked once more with leadflowFeedback.
 * These runners give the same answer again, so the last-resort question is what goes out. */
function expectFeedbackRound(runner: ReturnType<typeof vi.fn>, notDone: "booking" | "price" = "booking") {
  expect(runner).toHaveBeenCalledTimes(2);
  expect(JSON.parse(runner.mock.calls[0][0].userPrompt).context).not.toHaveProperty("leadflowFeedback");
  expect(JSON.parse(runner.mock.calls[1][0].userPrompt).context.leadflowFeedback).toMatchObject({ notDone });
}
function active(input: ClaudeCustomerReplyInput, extra: Record<string, unknown> = {}) {
  return { replyText: "Thanks, Maya! Here are the details for you to review.", task: null, bookingQuote: update(input), quoteTextTemplate: linkTemplate, ...extra };
}
function canonicalPresentation(input: ClaudeCustomerReplyInput, patch = update(input), language: "en" | "es" = "en", previous: SmsBookingQuoteState | null = null) {
  const advanced = advanceSmsBookingQuote(previous, patch, { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding,
    originalConversation: input.context.originalConversation as any[], nowMs: NOW });
  if (!advanced.input || !advanced.preview?.success) throw Error("Expected complete synthetic quote and booking facts");
  return createSmsBookingQuotePresentation(advanced.preview.priceSnapshot, true, language);
}
let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("SMS-only additive quote generation", () => {
  it("prepends only the new highest-priority contract to the exact full base prompt with one actual runner call", async () => {
    const input = fixture(), h = harness(active(input));
    const before = JSON.stringify(input);
    const plan = await h.generate(input);
    expect(plan).toEqual({ replyText: "Thanks, Maya! Here are the details for you to review.", task: null,
      smsBookingQuote: { previous: null, update: update(input), originalConversation: input.context.originalConversation, quoteTextTemplate: canonicalPresentation(input) } });
    expect(h.runner).toHaveBeenCalledTimes(1);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1);
    expect(h.readState).toHaveBeenCalledTimes(1);
    expect(h.readState).toHaveBeenCalledWith(input.context.binding);
    const baseRunner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "Hello Maya!", task: null }) }));
    await createClaudeCustomerReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner: baseRunner, planInstructions: CLAUDE_CUSTOMER_SMS_ACTING_PLAN_INSTRUCTIONS })(input); // texts (owner, 2026-12-01)
    const prompts = h.runner.mock.calls[0][0];
    // Book again by text (owner-approved 2026-12-01): a new lead (no earlier LeadFlow booking) never gets the book-again block.
    // Lead follow-ups (owner-approved 2026-12-13): a new lead gets the LEAD FOLLOW-UP paragraph (an internal note only).
    // New-customer sales (owner-approved 2026-12-13, sales v6): a new customer gets the new-customer sales instructions.
    expect(prompts.systemPrompt).toBe(`=== SMS BOOKING QUOTE — HIGHEST PRIORITY ===\n${SMS_LEAD_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n${SMS_HISTORY_AND_RECORDS_INSTRUCTIONS}\n\n${SMS_ACCESS_INFO_INSTRUCTION}\n\n${SMS_LEAD_FOLLOW_UP_INSTRUCTIONS}\n\n${SMS_QUALITY_COMPLAINT_INSTRUCTIONS}\n\n${baseRunner.mock.calls[0][0].systemPrompt}`);
    expect(prompts.systemPrompt).toContain(SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS);
    expect(prompts.systemPrompt).toContain(CLAUDE_CUSTOMER_SMS_ACTING_PLAN_INSTRUCTIONS);
    // Texts use their own acting instructions (owner, 2026-12-01); email keeps the original ones.
    expect(prompts.systemPrompt).not.toContain("need staff review");
    expect(prompts.systemPrompt).toContain(CLAUDE_CUSTOMER_SMS_STYLE_INSTRUCTIONS);
    expect(prompts.systemPrompt.endsWith(buildSystemPrompt())).toBe(true);
    expect(prompts.systemPrompt).toContain(MAIDS_IN_BLACK_KNOWLEDGE_BASE);
    // The answer's shape is enforced by the Claude API (owner, 2026-12-02): the same constant schema on every text.
    expect(Object.keys(prompts).sort()).toEqual(["outputSchema", "systemPrompt", "userPrompt"]);
    expect(prompts.outputSchema).toBe(SMS_ANSWER_SCHEMA);
    expect(JSON.parse(prompts.userPrompt)).toEqual(modelPayload(input, { state: null, currentLocalDate: "2026-11-17", currentLocalTime: "12:00" }));
    expect(prompts.systemPrompt.split(MAIDS_IN_BLACK_KNOWLEDGE_BASE)).toHaveLength(2); // knowledge exactly once, in the fixed instructions
    expect(JSON.stringify(input)).toBe(before);
  });

  it("supplies the approved possible-price-match guidance without overriding existing task or quote authority", () => {
    for (const rule of [
      "received a better or lower price from another service",
      "will consult with our team to see if we can match their quote and get back to them",
      "possible price match pending team review, never a promise",
      "Do not change our price, offer an unapproved discount",
      "A competing quote alone is not a cancellation request",
      "do not suggest cancelling, assume cancellation or simply say goodbye",
      "For this price objection alone, use bookingQuote:null",
      "preserve the existing task rules and current-inbound evidence",
      "explicitly requests cancellation or other staff work as well",
      "in the customer's language, not as a fixed script",
    ]) expect(SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS).toContain(rule);
  });

  it.each([
    { incoming: "I received another quote for $320 so I will go with that service", replyText: "Thanks for letting me know, Maya. I'll check with our team to see whether we can match their quote and get back to you." },
    { incoming: "Another cleaning company gave me a better price.", replyText: "Thanks for letting me know, Maya. We'll consult with our team to see if we can match their price and get back to you." },
    { incoming: "Otra empresa me dio una cotización más baja y voy a elegirla.", replyText: "Gracias por avisarnos, Maya. Consultaremos con nuestro equipo para ver si podemos igualar su cotización y te avisaremos." },
  ])("passes price-objection instructions and preserves the natural reply with and without a saved quote: $incoming", async ({ incoming, replyText }) => {
    const priorInput = fixture();
    const previous = advanceSmsBookingQuote(null, update(priorInput), {
      binding: priorInput.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: priorInput.context.originalConversation as any[], nowMs: NOW,
    }).state;
    previous.link = { fingerprint: "synthetic-existing-quote", token: "mib-existing-quote", urlPath: "/book/mib-existing-quote", firstCleaningTotalCents: 26900 };
    for (const state of [null, previous]) {
      const input = fixture(incoming), before = JSON.stringify({ input, state });
      const h = harness({ replyText, task: null, bookingQuote: null }, state);
      const binding = input.context.binding as ClaudeCustomerSmsGenerationBinding;
      const session = { contact: { sessionId: "42", rawPhone: binding.fromPhone, phone: binding.fromPhone, displayName: binding.customerName, contactGap: null },
        messageHistory: input.context.originalConversation, lastInboundPhoneNumberId: binding.receivingPhoneNumberId };
      const plan = await createClaudeCustomerSmsGeneratorWithReply(h.generate)(binding, session);
      // New customers (owner-approved 2026-12-13): value first, existing cheaper options, then the team check, which always
      // comes with a staff task (LeadFlow adds it when the reply promises one and has none).
      expect(plan).toEqual({ replyText, task: { title: "Lead is waiting for the team's answer", items: [{ title: "Reply to the customer about their request", evidenceQuote: incoming }] } });
      expect(plan).not.toHaveProperty("smsBookingQuote");
      expect(h.runner.mock.calls[0][0].systemPrompt).toContain("Only if they still want us to match another company's price, say we'll check with our team and get back to them, and include a staff task for it.");
      expect(h.runner.mock.calls[0][0].systemPrompt).not.toContain("will consult with our team to see if we can match their quote");
      const payload = JSON.parse(h.runner.mock.calls[0][0].userPrompt);
      expect(payload.incomingMessage).toBe(incoming);
      expect(payload.context.smsBookingQuote.state).toEqual(state);
      expect(payload.context).not.toHaveProperty("knowledgeBase");
      expect(h.runner.mock.calls[0][0].systemPrompt).toContain(MAIDS_IN_BLACK_KNOWLEDGE_BASE);
      expect(h.readKnowledge).toHaveBeenCalledWith(incoming);
      expect(h.runner).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
      expect(JSON.stringify({ input, state })).toBe(before);
    }
  });

  it("preserves a separately requested cancellation task alongside a competing quote without converting it to a new quote", async () => {
    const input = fixture("I got a lower quote. Please cancel my existing cleaning.");
    const task = { title: "Review cancellation", items: [{ title: "Review requested cancellation", evidenceQuote: "cancel my existing cleaning" }] };
    const replyText = "Thanks, Maya. We'll consult with our team about matching their quote and review your cancellation request.";
    const h = harness({ replyText, task, bookingQuote: null });
    expect(await h.generate(input)).toEqual({ replyText, task });
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it("keeps the price-objection guidance SMS-only, leaving shared and email prompt generation unchanged", async () => {
    const input = { incomingMessage: "Another service gave me a better price.", context: { email: { threadId: "synthetic-mail" } }, protectedIds: [] };
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "Thanks for letting us know.", task: null }) }));
    await createClaudeCustomerReplyGenerator({ runner, readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE })(input);
    expect(runner.mock.calls[0][0].systemPrompt).not.toContain("PRICE OBJECTIONS (ordinary customer-service SMS");
    expect(runner.mock.calls[0][0].systemPrompt.endsWith(buildSystemPrompt())).toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it.each([
    "Hello Maya! How can I help? 🧹✨",
    "5pm EST works as your requested preference.",
    "Cuando estés lista, aquí tienes la información.",
    "Our approved price is $100 and our website is maidsinblack.com.",
    "Votre question concerne quel service ?",
    "清掃サービスについて、何をお知りになりたいですか？",
    "ما الذي تود معرفته عن التنظيف؟",
    "I'll send your link.",
    "We've updated your notes.",
    "Your booking is confirmed.",
    "Tomorrow is available.",
    "You're all set.",
    "We have reserved your appointment.",
    "We'll handle your request.",
    "Booking code MIB-123, confirmation number ABC-456, msg-current, PN-actual. Requested time: 10:30 EST.",
  ])("preserves ordinary nonquote output byte-for-byte with no new quote guards: %s", async replyText => {
    const input = fixture("Ordinary question"), h = harness({ replyText, task: null, bookingQuote: null });
    expect(await h.generate(input)).toEqual({ replyText, task: null });
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it("accepts legacy ordinary two-field output and never returns state metadata", async () => {
    const input = fixture("What is your service area?"), h = harness({ replyText: "We serve the approved areas. Which area are you in?", task: null });
    expect(await h.generate(input)).toEqual({ replyText: "We serve the approved areas. Which area are you in?", task: null });
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it("leaves complete shared email context and the old two-field generator unaffected", async () => {
    const input = { incomingMessage: "Hola", context: { email: { threadId: "mail-thread" }, originalConversation: [{ text: "Full email body" }] }, protectedIds: [] };
    const runner = vi.fn(async () => ({ finalSmsText: '{"replyText":"¡Hola!","task":null}' }));
    expect(await createClaudeCustomerReplyGenerator({ runner, readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE })(input)).toEqual({ replyText: "¡Hola!", task: null });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it.each([
    "I'll send your link.", "We've updated your notes.", "Your booking is confirmed.",
    "Tomorrow is available.", "You're all set.", "We have reserved your appointment.",
    "We'll handle your request. Booking code MIB-123, confirmation number ABC-456, msg-current, PN-actual. 10:30 EST.",
  ])("preserves shared two-field replies with task:null and protected IDs without phrase or presentation rejection: %s", async replyText => {
    const input = fixture("Please handle my existing booking request."), before = JSON.stringify(input);
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText, task: null }) }));
    const readKnowledge = vi.fn(async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE);
    expect(await createClaudeCustomerReplyGenerator({ runner, readKnowledge })(input)).toEqual({ replyText, task: null });
    expect(runner).toHaveBeenCalledTimes(1); expect(readKnowledge).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(input)).toBe(before);
  });

  it("reads exact-bound complete durable state and sends the last 30 of a large history with original indices, without mutation", async () => {
    const input = fixture();
    const prior = advanceSmsBookingQuote(null, update(input), { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding, originalConversation: input.context.originalConversation as any[], nowMs: NOW }).state;
    prior.link = { fingerprint: "synthetic-fingerprint", token: "mib-saved-token", urlPath: "/book/mib-saved-token", firstCleaningTotalCents: 10000 };
    prior.fields.notes = Array.from({ length: 20 }, () => "Customer instructions ".repeat(40).trim());
    const history = Array.from({ length: 650 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `Turn ${index} ${"z".repeat(600)}` }));
    const large = fixture("Thank you", [...history, { role: "user", content: "Thank you", opMsgId: "msg-current" }]);
    const h = harness({ replyText: "You’re welcome, Maya!", task: null, bookingQuote: null }, prior);
    const before = JSON.stringify(prior);
    await h.generate(large);
    const payload = JSON.parse(h.runner.mock.calls[0][0].userPrompt);
    expect(payload.context.originalConversation).toEqual((large.context.originalConversation as any[]).slice(621).map((turn, offset) => ({ turnIndex: 621 + offset, role: turn.role, content: turn.content })));
    expect(payload.context.originalConversation.map((turn: any) => turn.turnIndex)).toEqual(Array.from({ length: 30 }, (_, index) => 621 + index));
    expect(payload.context.earlierMessagesOmitted).toBe(621);
    expect((large.context.originalConversation as any[])).toHaveLength(651); // stored history untouched
    expect((large.context.originalConversation as any[]).every(turn => !Object.prototype.hasOwnProperty.call(turn, "turnIndex"))).toBe(true);
    expect(payload.context.smsBookingQuote.state).toEqual(prior);
    expect(payload.context).not.toHaveProperty("knowledgeBase");
    expect(h.runner.mock.calls[0][0].systemPrompt).toContain(MAIDS_IN_BLACK_KNOWLEDGE_BASE);
    expect(JSON.stringify(prior)).toBe(before);
  });

  it("token trim: sends who/what/when per turn and the customer's identity, never internal IDs, hashes, links or provider metadata", async () => {
    const history = [
      { role: "user", content: "Hi, I need a cleaning.", ts: 1763400000000, opMsgId: "old-msg", receivingPhoneNumberId: "PN-actual",
        media: ["https://files.example.test/a.jpg", "https://files.example.test/b.jpg"] },
      { role: "assistant", content: "Happy to help! How many bedrooms?", ts: 1763400060000, senderName: "Alex", opMsgId: "out-1",
        smsProvenance: { mode: "automatic", providerMessageId: "out-1" }, metadata: { saved: true } },
      { role: "user", content: "Thank you", ts: 1763400120000, opMsgId: "msg-current", direction: "incoming" },
    ];
    const input = fixture("Thank you", history);
    const before = JSON.stringify(input);
    const h = harness({ replyText: "You’re welcome, Maya!", task: null, bookingQuote: null });
    expect(await h.generate(input)).toEqual({ replyText: "You’re welcome, Maya!", task: null });
    const request = h.runner.mock.calls[0][0], payload = JSON.parse(request.userPrompt);
    expect(payload.context.originalConversation).toEqual([
      { turnIndex: 0, role: "user", content: "Hi, I need a cleaning.", ts: 1763400000000, attachments: 2 },
      { turnIndex: 1, role: "assistant", content: "Happy to help! How many bedrooms?", ts: 1763400060000, senderName: "Alex" },
      { turnIndex: 2, role: "user", content: "Thank you", ts: 1763400120000 },
    ]);
    expect(payload.context.binding).toEqual({ fromPhone: "+12025550123", customerName: "Maya Lane" });
    expect(payload.context.contact).toEqual({ displayName: "Maya Lane", phone: "+12025550123" });
    expect(payload.context.receivingPhoneNumber).toBe("+12025550999");
    for (const hidden of ["msg-current", "old-msg", "PN-actual", "files.example.test", "smsProvenance", "historyHash", "knowledgeBase", '"sessionId"'])
      expect(request.userPrompt).not.toContain(hidden);
    // The saved conversation and binding used for validation are untouched.
    expect(JSON.stringify(input)).toBe(before);
    expect(h.readState).toHaveBeenCalledWith(input.context.binding);
  });

  it("history window: sends saved bookings and unfinished tasks once per message, read once across recovery", async () => {
    const records = { openStaffTasks: [{ title: "Move cleaning to Friday", status: "claimed" as const, items: [{ title: "Reschedule", done: false }] }],
      bookingContext: { customerFound: true, upcomingBooking: { status: "confirmed", date: "2026-11-20" }, mostRecentPastBooking: null },
      unavailableRecords: [] as Array<"openStaffTasks" | "bookings"> };
    const readCustomerRecords = vi.fn(async () => records);
    const input = fixture("Thank you", [{ role: "user", content: "Thank you", opMsgId: "msg-current" }]);
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "You’re welcome!", task: null, bookingQuote: null }) }));
    runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" });
    const generate = createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
      smsBookingQuote: { readState: async () => null }, readCustomerRecords });
    expect(await generate(input)).toEqual({ replyText: "You’re welcome!", task: null });
    expect(runner).toHaveBeenCalledTimes(2); expect(readCustomerRecords).toHaveBeenCalledTimes(1);
    expect(readCustomerRecords).toHaveBeenCalledWith(input.context.binding);
    const payload = JSON.parse(runner.mock.calls[1][0].userPrompt);
    expect(payload.context).toMatchObject({ bookingContext: records.bookingContext, openStaffTasks: records.openStaffTasks, unavailableRecords: [] });
    expect(payload.context).not.toHaveProperty("earlierMessagesOmitted");
    expect(runner.mock.calls[0][0].systemPrompt).toContain(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS);
    for (const rule of ["upcomingBooking is the next CONFIRMED", "cancelled = it did not happen", "rescheduled = that date was moved",
      "completed = it happened", "you have NO booking information", "never say or imply they are completed", "never guess or claim what they said"])
      expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain(rule);
  });

  it("book again (owner, 2026-12-01): only a returning LeadFlow customer gets the instruction; a new lead never does; it never stops a quote", async () => {
    const base = { openStaffTasks: [], bookingContext: { customerFound: false, upcomingBooking: null, mostRecentPastBooking: null }, unavailableRecords: [] as Array<"openStaffTasks" | "bookings"> };
    const promptFor = async (records: typeof base & { returningCustomer?: boolean }) => {
      const input = fixture("One time cleaning as a gift", [{ role: "user", content: "One time cleaning as a gift", opMsgId: "msg-current" }]);
      const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "Lovely! How many bedrooms and bathrooms?", task: null, bookingQuote: null }) }));
      await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
        smsBookingQuote: { readState: async () => null }, readCustomerRecords: async () => records })(input);
      return runner.mock.calls[0][0].systemPrompt;
    };
    const newLead = await promptFor(base);
    expect(newLead).not.toContain(SMS_BOOK_AGAIN_INSTRUCTIONS);
    expect(newLead).not.toMatch(/book_again|BOOK AGAIN/);
    expect(await promptFor({ ...base, returningCustomer: false })).not.toContain(SMS_BOOK_AGAIN_INSTRUCTIONS);
    expect(await promptFor({ ...base, returningCustomer: true })).toContain(SMS_BOOK_AGAIN_INSTRUCTIONS);
    // The AI decides: the same cleaning again, or something new that it handles and quotes as for any customer.
    expect(SMS_BOOK_AGAIN_INSTRUCTIONS).toContain("handle it exactly as for any customer, including the quote");
    expect(SMS_BOOK_AGAIN_INSTRUCTIONS).toContain("Same cleaning as last time, or any changes?");
    // Owner, 2026-12-02: another cleaning on a stated day with no changes mentioned is booked, not asked about.
    expect(SMS_BOOK_AGAIN_INSTRUCTIONS).toContain("is the SAME cleaning again: book it with book_again, using their previous cleaning's details, and don't ask whether they want the same cleaning");
    expect(SMS_BOOK_AGAIN_INSTRUCTIONS).not.toMatch(/do not start a new quote|always a one-time|staff handle it/i);
  });

  it("customer card (step 2, owner 2026-12-01): the instruction comes only with a card; new leads never get it", async () => {
    const promptFor = async (bookingContext: Record<string, unknown>) => {
      const input = fixture("How much is my next cleaning?", [{ role: "user", content: "How much is my next cleaning?", opMsgId: "msg-current" }]);
      const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "Your next cleaning is $175.00.", task: null, bookingQuote: null }) }));
      await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner, smsBookingQuote: { readState: async () => null },
        readCustomerRecords: async () => ({ openStaffTasks: [], bookingContext, unavailableRecords: [] }) })(input);
      return runner.mock.calls[0][0].systemPrompt;
    };
    const lead = await promptFor({ customerFound: false, upcomingBooking: null, mostRecentPastBooking: null });
    expect(lead).not.toContain(SMS_CUSTOMER_CARD_INSTRUCTIONS);
    expect(lead).not.toMatch(/CUSTOMER CARD/);
    expect(await promptFor({ customerFound: true, upcomingBooking: null, mostRecentPastBooking: null, customerCard: { bookings: [], lastCleaning: null } })).toContain(SMS_CUSTOMER_CARD_INSTRUCTIONS);
    for (const rule of ["exactly as shown", "never estimate a different price", "brand and last 4 digits", "is a new quote, handled as usual"])
      expect(SMS_CUSTOMER_CARD_INSTRUCTIONS).toContain(rule);
  });

  it("history window: a failed bookings/tasks lookup does not block the reply and is reported as unavailable", async () => {
    const input = fixture("Thank you", [{ role: "user", content: "Thank you", opMsgId: "msg-current" }]);
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "You’re welcome!", task: null, bookingQuote: null }) }));
    const generate = createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
      smsBookingQuote: { readState: async () => null }, readCustomerRecords: async () => { throw new Error("lookup failed"); } });
    expect(await generate(input)).toEqual({ replyText: "You’re welcome!", task: null });
    expect(JSON.parse(runner.mock.calls[0][0].userPrompt).context).toMatchObject({ bookingContext: null, openStaffTasks: null,
      unavailableRecords: ["openStaffTasks", "bookings"] });
  });

  it("history window: evidence from a message older than the window is still validated against the full stored history", async () => {
    const text = "it's a standard cleaning";
    const history = Array.from({ length: 60 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `Synthetic history ${index}` }));
    history[4] = { role: "user", content: "The address is 123 Synthetic Street" };
    history[59] = { role: "user", content: text };
    const input = fixture(text, history.map((turn, index) => index === 59 ? { ...turn, opMsgId: "msg-current" } : turn));
    const before = JSON.stringify(input);
    const plan = (quote: string) => ({ replyText: "How many bedrooms?", task: null, quotePresentationLanguage: "en",
      bookingQuote: { action: "collect", intentEvidenceQuote: text, fields: { address: "123 Synthetic Street", serviceId: "standard" },
        evidence: { address: { turnIndex: 4, quote }, serviceId: { turnIndex: 59, quote: text } } } });
    const h = harness(plan("123 Synthetic Street"));
    const result = await h.generate(input);
    const sent = JSON.parse(h.runner.mock.calls[0][0].userPrompt).context;
    expect(sent.earlierMessagesOmitted).toBe(30);
    expect(sent.originalConversation.map((turn: any) => turn.turnIndex)).toEqual(Array.from({ length: 30 }, (_, index) => 30 + index));
    expect(result.smsBookingQuote?.update.evidence.address).toEqual({ turnIndex: 4, quote: "123 Synthetic Street" });
    expect(result.smsBookingQuote?.originalConversation).toBe(input.context.originalConversation);
    // Owner, 2026-12-02 (#16): a fact quote need not be word for word; it still points at the customer's own message.
    expect((await harness(plan("456 Invented Avenue")).generate(input)).smsBookingQuote?.update.evidence.address).toEqual({ turnIndex: 4, quote: "456 Invented Avenue" });
    expect(JSON.stringify(input)).toBe(before);
  });

  it("supplies authoritative indices for the reproduced 114-turn qualification failure without changing durable evidence", async () => {
    const text = "Yes, that's the home that is for and it's a standard cleaning";
    const history = Array.from({ length: 114 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `Synthetic history ${index}` }));
    history[105] = { role: "user", content: "123 Synthetic Street and 8 AM would work well it's a two bedroom two bathroom" };
    history[106] = { role: "assistant", content: "123 Synthetic Street, a 2 bedroom, 2 bathroom home" };
    history[112] = { role: "assistant", content: "Is this for 123 Synthetic Street, 2 bedrooms and 2 bathrooms, and which clean?" };
    history[113] = { role: "user", content: text };
    const input = fixture(text, history.map((turn, index) => index === 113 ? { ...turn, opMsgId: "msg-current" } : turn));
    const before = JSON.stringify(input);
    const h = harness(null);
    h.runner.mockImplementation(async options => {
      const payload = JSON.parse(options.userPrompt), turns = payload.context.originalConversation;
      const home = turns.find((turn: any) => turn.role === "user" && turn.content.includes("two bedroom two bathroom"));
      const current = turns.at(-1);
      expect(home.turnIndex).toBe(105); expect(current.turnIndex).toBe(113);
      expect(options.systemPrompt).toContain("copy that exact value into evidence");
      const evidence = (turnIndex: number, quote: string) => ({ turnIndex, quote });
      return { finalSmsText: JSON.stringify({ replyText: "Would you prefer one-time, weekly, biweekly or monthly cleaning, and which day and time?", task: null,
        bookingQuote: { action: "collect", intentEvidenceQuote: "it's a standard cleaning",
          fields: { address: "123 Synthetic Street", bedrooms: 2, bathrooms: 2, pricingMode: "home", serviceId: "standard" },
          evidence: { address: evidence(home.turnIndex, "123 Synthetic Street"), bedrooms: evidence(home.turnIndex, "two bedroom"),
            bathrooms: evidence(home.turnIndex, "two bathroom"), pricingMode: evidence(current.turnIndex, "Yes, that's the home that is for"),
            serviceId: evidence(current.turnIndex, "it's a standard cleaning") } }, quotePresentationLanguage: "en" }) };
    });
    const result = await h.generate(input);
    expect(result.smsBookingQuote?.update.evidence.address?.turnIndex).toBe(105);
    expect(result.smsBookingQuote?.update.evidence.serviceId?.turnIndex).toBe(113);
    expect(result.smsBookingQuote?.originalConversation).toBe(input.context.originalConversation);
    expect(result.smsBookingQuote?.quoteTextTemplate).toBeNull(); expect(result.task).toBeNull();
    expect(JSON.stringify(input)).toBe(before); expect(h.runner).toHaveBeenCalledTimes(1);
    const invalid = structuredClone(result.smsBookingQuote!.update);
    for (const evidence of Object.values(invalid.evidence)) if (evidence) evidence.turnIndex += 1;
    // Owner, 2026-12-08: evidence pointing at Instinct's own messages (or nowhere) is still never used; each such fact is
    // left out on its own and the reply kept (a "collect" answer asks its own next question).
    const kept = await harness({ replyText: result.replyText, task: null, bookingQuote: invalid }).generate(input);
    expect(kept.smsBookingQuote?.update.fields).toEqual({}); expect(kept.smsBookingQuote?.update.evidence).toEqual({});
    expect(kept.replyText).toBe(result.replyText); expect(kept.task).toBeNull();
    expect(JSON.stringify(input)).toBe(before);
  });

  it("overwrites untrusted turnIndex labels only in model input, not original history or its hash", async () => {
    const input = fixture();
    (input.context.originalConversation as any[])[0].turnIndex = 900;
    (input.context.originalConversation as any[])[1].turnIndex = 0;
    const before = JSON.stringify(input), h = harness(active(input));
    const result = await h.generate(input);
    expect(JSON.parse(h.runner.mock.calls[0][0].userPrompt).context.originalConversation.map((turn: any) => turn.turnIndex)).toEqual([0, 1, 2]);
    expect(result.smsBookingQuote?.originalConversation).toBe(input.context.originalConversation);
    expect(JSON.stringify(input)).toBe(before);
  });

  it("uses receivedAt rather than boot/current wall clock for relative-date context", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2040-05-15T03:00:00Z"));
    const h = harness({ replyText: "What time tomorrow would you prefer?", task: null, bookingQuote: null });
    await h.generate(fixture());
    expect(JSON.parse(h.runner.mock.calls[0][0].userPrompt).context.smsBookingQuote).toMatchObject({ currentLocalDate: "2026-11-17", currentLocalTime: "12:00" });
  });

  // Owner, 2026-12-08: only "link" (the customer is ready to book) gets the booking presentation; "quote" is price only.
  it("accepts a complete link action and adds the canonical booking-link presentation despite a price-only legacy template", async () => {
    const input = fixture(), bookingQuote = update(input, fields, { action: "link" });
    const h = harness(active(input, { bookingQuote, quoteTextTemplate: quoteTemplate }));
    const plan = await h.generate(input);
    expect(plan.smsBookingQuote?.update.fields).toEqual(fields);
    expect(plan.smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input, bookingQuote));
    expect(plan.smsBookingQuote?.quoteTextTemplate?.split("{{bookingLink}}")).toHaveLength(2);
    expect(plan.smsBookingQuote?.update.fields).not.toHaveProperty("maidCount");
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it.each(["quote", "link"] as const)("lets incomplete %s actions ask a base question with no output template", async action => {
    const input = fixture("Please send a new cleaning quote"), bookingQuote = update(input, {}, { action, evidence: {} });
    const h = harness(active(input, { replyText: "How many bedrooms and bathrooms are in your home?", bookingQuote, quoteTextTemplate: null }));
    const plan = await h.generate(input);
    // New customers (owner-approved 2026-12-13): a price never waits for the service (Standard and Deep are shown side by
    // side), so a price request asks for the size first; booking still needs the service.
    expect(plan.replyText).toBe(action === "quote" ? "How many bedrooms are there, or is it a studio?" : "Would you like a standard, deep or move-out cleaning?");
    expect(plan.smsBookingQuote).toEqual({ previous: null, update: bookingQuote, originalConversation: input.context.originalConversation,
      quoteTextTemplate: null, missingQuestionLanguage: "en", ...(action === "quote" ? { priceOptions: { preliminary: true } } : {}) });
  });

  it("price only (owner, 2026-12-08): a complete quote action keeps Instinct's reply and gets the price-only presentation (no link)", async () => {
    const input = fixture(), bookingQuote = update(input, fields, { action: "quote" });
    const replyText = "Thanks, Maya! Here's your price.";
    const plan = await harness(active(input, { bookingQuote, replyText, quoteTextTemplate: quoteTemplate })).generate(input);
    expect(plan.replyText).toBe(replyText);
    const advanced = advanceSmsBookingQuote(null, bookingQuote, { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: input.context.originalConversation as any[], nowMs: NOW });
    expect(advanced.input).toBeNull();
    expect(plan.smsBookingQuote?.quoteTextTemplate).toBe(createSmsBookingQuotePresentation(advanced.priceOnly!.preview.priceSnapshot, false, "en"));
    expect(plan.smsBookingQuote?.quoteTextTemplate).not.toContain("{{bookingLink}}");
    expect(plan.smsBookingQuote).not.toHaveProperty("missingQuestionLanguage");
  });

  it.each([
    { field: "customerName", question: "What name would you like to use for your cleaning quote?" },
    { field: "address", question: "What is the address for your cleaning?" },
    { field: "requestedLocalDate", question: "Which upcoming date would you prefer for your cleaning?" },
    { field: "requestedLocalTime", question: "What time would you prefer for your cleaning?" },
  ] as const)("price only for a quote; a link withholds price/link and asks only $field (owner, 2026-12-08)", async ({ field, question }) => {
    for (const action of ["quote", "link"] as const) {
      const input = fixture(fullText, undefined, { customerName: null });
      const patch: SmsBookingQuoteFields = { ...fields, customerName: "Maya Lane" }; delete patch[field];
      const bookingQuote = update(input, patch, { action });
      const replyText = `Got it, Maya. ${question}`;
      const h = harness(active(input, { bookingQuote, quoteTextTemplate: null,
        replyText: action === "quote" ? replyText : "Please review and complete your booking on the page." }));
      const plan = await h.generate(input), advanced = advanceSmsBookingQuote(null, bookingQuote, {
        binding: input.context.binding as ClaudeCustomerSmsGenerationBinding, originalConversation: input.context.originalConversation as any[], nowMs: NOW,
      });
      expect(advanced.preview?.success).toBe(true); expect(advanced.input).toBeNull(); expect(advanced.missing).toEqual([field]);
      expect(plan.replyText).toBe(action === "quote" ? replyText : question); expect(plan.replyText.match(/\?/g)).toHaveLength(1);
      expect(plan.replyText).not.toMatch(/\$|https?:|\/book\/|\{\{|booking page/i);
      // A price request gets the price (no link); a booking request asks for the missing detail.
      if (action === "quote") expect(plan.smsBookingQuote?.quoteTextTemplate).toBe(createSmsBookingQuotePresentation(advanced.priceOnly!.preview.priceSnapshot, false, "en"));
      else expect(plan.smsBookingQuote?.quoteTextTemplate).toBeNull();
      if (action === "quote") expect(plan.smsBookingQuote).not.toHaveProperty("missingQuestionLanguage");
      else expect(plan.smsBookingQuote?.missingQuestionLanguage).toBe("en");
      if (action === "link") expectFeedbackRound(h.runner); else expect(h.runner).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    { field: "customerName", question: "What name would you like to use for your cleaning quote?" },
    { field: "address", question: "What is the address for your cleaning?" },
    { field: "requestedLocalDate", question: "Which upcoming date would you prefer for your cleaning?" },
    { field: "requestedLocalTime", question: "What time would you prefer for your cleaning?" },
  ] as const)("validates but discards safe legacy quote templates while asking missing $field in one attempt", async ({ field, question }) => {
    for (const legacy of [quoteTemplate, linkTemplate]) {
      const input = fixture(fullText, undefined, { customerName: null });
      const patch: SmsBookingQuoteFields = { ...fields, customerName: "Maya Lane" }; delete patch[field];
      const replyText = `Got it, Maya. ${question}`;
      // Owner, 2026-12-08: booking ("link") is the action that still needs every booking detail.
      const h = harness(active(input, { bookingQuote: update(input, patch, { action: "link" }), quoteTextTemplate: legacy, replyText }));
      const plan = await h.generate(input);
      expect(plan.replyText).toBe(question); expect(plan.smsBookingQuote?.quoteTextTemplate).toBeNull();
      expect(plan.replyText).not.toMatch(/\$|https?:|\/book\/|\{\{/); expectFeedbackRound(h.runner);
      h.runner.mockClear();
    }
  });

  it("leaves a complete collect action without a final price, link or canonical summary", async () => {
    const input = fixture(), bookingQuote = update(input, fields, { action: "collect" });
    const replyText = "Thanks, Maya. Is there anything else for this new cleaning quote?";
    const h = harness(active(input, { bookingQuote, quoteTextTemplate: null, replyText }));
    const plan = await h.generate(input);
    expect(plan.replyText).toBe(replyText); expect(plan.smsBookingQuote?.quoteTextTemplate).toBeNull();
    expect(plan.smsBookingQuote).not.toHaveProperty("missingQuestionLanguage"); expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it.each(["home", "hourly"] as const)("replaces a premature %s-mode page recap with the authoritative missing condition across every service and locale", async pricingMode => {
    for (const serviceId of ["standard", "deep", "moveout"] as const) for (const action of ["quote", "link"] as const)
      for (const language of ["en", "es"] as const) {
        const priorFields: SmsBookingQuoteFields = { ...fields, pricingMode, serviceId, maidCount: 2, hourCount: 3 };
        delete priorFields.condition;
        const priorInput = fixture(`Please prepare my new ${serviceId} ${pricingMode} cleaning quote: 2 bedrooms, 2 bathrooms, condition 5, one-time, no extras confirmed, two cleaners for three hours, 123 Synthetic Street, Washington DC, ${FUTURE_DATE} at 10:30.`);
        const previous = advanceSmsBookingQuote(null, update(priorInput, priorFields, { action: "collect" }), {
          binding: priorInput.context.binding as ClaudeCustomerSmsGenerationBinding, originalConversation: priorInput.context.originalConversation as any[], nowMs: NOW,
        }).state;
        const input = fixture(`For that new cleaning quote, ${FUTURE_DATE} at 08:30 please.`);
        const bookingQuote = update(input, { requestedLocalDate: FUTURE_DATE, requestedLocalTime: "08:30" }, { action });
        const replyText = language === "es" ? "Revisa los detalles y completa tu reserva en la página." : "Please review the details and complete your booking on the page to lock it in.";
        const h = harness(active(input, { bookingQuote, replyText, quoteTextTemplate: null, quotePresentationLanguage: language }), previous);
        const before = JSON.stringify(previous), plan = await h.generate(input);
        if (action === "quote") {
          // Owner, 2026-12-08: an unknown condition no longer holds up a price: Instinct's own words go out with the price
          // for normal condition (the condition stays unknown and is asked for before booking).
          expect(plan.replyText).toBe(replyText); expect(plan.smsBookingQuote?.missingQuestionLanguage).toBeUndefined();
          const priced = advanceSmsBookingQuote(previous, plan.smsBookingQuote!.update, {
            binding: input.context.binding as ClaudeCustomerSmsGenerationBinding, originalConversation: input.context.originalConversation as any[], nowMs: NOW });
          expect(priced.priceOnly?.conditionAssumed).toBe(true); expect(priced.state.fields).not.toHaveProperty("condition");
          continue;
        }
        expect(plan.replyText).toBe(language === "es"
          ? "¿Cuánta limpieza necesita (del 1 al 10)?\n1 = limpio, 5 = normal, 10 = mucha suciedad."
          : "How much cleaning does it need (1 to 10)?\n1 = already clean, 5 = normal, 10 = heavy buildup.");
        expect(plan.replyText).not.toMatch(/page|página|https?:|\$|\{\{/);
        expect(plan.smsBookingQuote).toEqual({ previous, update: bookingQuote, originalConversation: input.context.originalConversation,
          quoteTextTemplate: null, missingQuestionLanguage: language });
        const advanced = advanceSmsBookingQuote(previous, plan.smsBookingQuote!.update, {
          binding: input.context.binding as ClaudeCustomerSmsGenerationBinding, originalConversation: input.context.originalConversation as any[], nowMs: NOW,
        });
        expect(advanced.missing).toEqual(["condition"]); expect(advanced.preview).toBeNull(); expect(advanced.input).toBeNull();
        expect(advanced.state.fields).toMatchObject({ requestedLocalDate: FUTURE_DATE, requestedLocalTime: "08:30", extras: [], extrasConfirmed: true });
        expect(advanced.state.fields).not.toHaveProperty("condition"); expect(JSON.stringify(previous)).toBe(before);
        expectFeedbackRound(h.runner);
      }
  });

  it("accepts a customer-language Spanish quote template with backend-only prices/link and EST inside estés", async () => {
    const input = fixture("Estoy emocionada por una limpieza nueva. Envíame el enlace de esta cotización.");
    const previousInput = fixture();
    const previous = advanceSmsBookingQuote(null, update(previousInput), { binding: previousInput.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: previousInput.context.originalConversation as any[], nowMs: NOW }).state;
    const template = "¡Qué alegría que estés emocionada, Maya! 🧹 Tu primera limpieza tiene un precio de {{firstCleaningPrice}}. {{extras}}. Revisa y completa tu reserva aquí: {{bookingLink}}. Esto es una cotización, no una reserva confirmada.";
    const h = harness(active(input, { replyText: "¡Gracias, Maya! Aquí puedes revisar los detalles.", bookingQuote: update(input, {}), quoteTextTemplate: template }), previous);
    const result = await h.generate(input);
    expect(result.replyText).toBe("¡Gracias, Maya! Aquí puedes revisar los detalles.");
    expect(result.smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input, update(input, {}), "es", previous));
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it("supports distinct authoritative first/future placeholders for recurring quotes", async () => {
    const input = fixture(), bookingQuote = update(input, { ...fields, recurrence: "weekly" }, { action: "link" });
    const template = "First cleaning: {{firstCleaningPrice}}. Weekly future visits: {{futureVisitPrice}}. {{extras}}.";
    expect((await harness(active(input, { bookingQuote, quoteTextTemplate: template })).generate(input)).smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input, bookingQuote));
  });

  it("keeps ordinary requested staff work and literal current-inbound task evidence", async () => {
    const input = fixture("Please cancel my existing cleaning."), task = { title: "Review cancellation", items: [{ title: "Review requested cancellation", evidenceQuote: "cancel my existing cleaning" }] };
    const replyText = "Thanks, Maya! We'll review your request and confirm once updated.";
    expect(await harness({ replyText, task, bookingQuote: null }).generate(input)).toEqual({ replyText, task });
  });

  // Owner, 2026-12-01 (#14): a task item's quote no longer has to be word for word from the current text.
  it.each(["Historical customer quote", "Paraphrased current request"])("accepts a task whose quote isn't word for word from the current text: %s", async evidenceQuote => {
    const input = fixture(), task = { title: "Review request", items: [{ title: "Review", evidenceQuote }] };
    expect((await harness(active(input, { task })).generate(input)).task).toEqual(task);
  });

  // Owner, 2026-12-01 (#12): a price in Instinct's own words is no longer a failure, so it is no longer recovered from.
  // Owner, 2026-12-02: bad quote evidence no longer needs a second attempt (the quote is left out on the first).
  it.each(["malformed JSON", "provider rejection"])("recovers %s once using the identical request, original signal and complete unchanged customer, history, knowledge and state", async failure => {
    const history = Array.from({ length: 650 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `Turn ${index} ${"z".repeat(600)}` }));
    const input = fixture(fullText, [...history, { role: "customer", content: fullText, opMsgId: "msg-current", direction: "incoming" }]);
    const previous = advanceSmsBookingQuote(null, update(input), { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: input.context.originalConversation as any[], nowMs: NOW }).state;
    previous.link = { fingerprint: "synthetic-fingerprint", token: "mib-saved-token", urlPath: "/book/mib-saved-token", firstCleaningTotalCents: 10000 };
    previous.fields.notes = Array.from({ length: 20 }, () => "Customer instructions ".repeat(40).trim());
    const controller = new AbortController(), beforeInput = JSON.stringify(input), beforeState = JSON.stringify(previous), h = harness(active(input), previous, { signal: controller.signal });
    const invalidEvidence = update(input); invalidEvidence.evidence.bedrooms = { turnIndex: 1, quote: "Turn 1" };
    if (failure === "provider rejection") h.runner.mockRejectedValueOnce(new Error("FIRST_PROVIDER_FAILURE"));
    else h.runner.mockResolvedValueOnce({ finalSmsText: failure === "malformed JSON" ? "Not JSON"
      : JSON.stringify(active(input, failure === "bad quote evidence" ? { bookingQuote: invalidEvidence } : { replyText: "It is $250." })) });
    const plan = await h.generate(input);
    expect(plan).toEqual({ replyText: "Thanks, Maya! Here are the details for you to review.", task: null,
      smsBookingQuote: { previous, update: update(input), originalConversation: input.context.originalConversation,
        quoteTextTemplate: canonicalPresentation(input, update(input), "en", previous) } });
    expect(plan.smsBookingQuote?.originalConversation).toBe(input.context.originalConversation);
    expect(h.runner).toHaveBeenCalledTimes(2);
    const firstRequest = h.runner.mock.calls[0][0], secondRequest = h.runner.mock.calls[1][0];
    expect(secondRequest).toBe(firstRequest);
    expect(secondRequest.systemPrompt).toBe(firstRequest.systemPrompt);
    expect(secondRequest.userPrompt).toBe(firstRequest.userPrompt);
    expect(firstRequest.signal).toBe(controller.signal);
    expect(secondRequest.signal).toBe(controller.signal);
    expect(firstRequest.systemPrompt).toContain(MAIDS_IN_BLACK_KNOWLEDGE_BASE);
    expect(firstRequest.systemPrompt.endsWith(buildSystemPrompt())).toBe(true);
    expect(JSON.parse(firstRequest.userPrompt)).toEqual(modelPayload(input, { state: previous, currentLocalDate: "2026-11-17", currentLocalTime: "12:00" }));
    expect(h.readKnowledge).toHaveBeenCalledTimes(1);
    expect(h.readKnowledge).toHaveBeenCalledWith(input.incomingMessage);
    expect(h.readState).toHaveBeenCalledTimes(1);
    expect(h.readState).toHaveBeenCalledWith(input.context.binding);
    expect(JSON.stringify(input)).toBe(beforeInput);
    expect(JSON.stringify(previous)).toBe(beforeState);
  });

  it.each(["ordinary", "active link"] as const)("accepts %s phrase/presentation output after the single shared recovery with no third attempt", async mode => {
    const input = fixture(), replyText = "I'll send your link. We've updated your notes. Your booking is confirmed. Tomorrow is available. You're all set. We have reserved your appointment. We'll handle your request. Booking code MIB-123, msg-current, PN-actual.";
    const result = mode === "ordinary" ? { replyText, task: null, bookingQuote: null }
      : active(input, { replyText, quoteTextTemplate: `${linkTemplate} ${replyText}` });
    const h = harness(result), before = JSON.stringify(input);
    h.runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" });
    const plan = await h.generate(input);
    expect(plan.replyText).toBe(replyText); expect(plan.task).toBeNull();
    if (mode === "ordinary") expect(plan).toEqual({ replyText, task: null });
    else expect(plan.smsBookingQuote).toEqual({ previous: null, update: update(input),
      originalConversation: input.context.originalConversation, quoteTextTemplate: canonicalPresentation(input) });
    expect(h.runner).toHaveBeenCalledTimes(2);
    expect(h.runner.mock.calls[1][0]).toBe(h.runner.mock.calls[0][0]);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(input)).toBe(before);
  });

  // Owner, 2026-12-02: an answer in code fences is read; only an answer with no usable reply is still unusable.
  it.each(["Not JSON", "Sure, I can help with that!"])("rejects repeated unusable answers after exactly two actual turns: %j", async result => {
    const h = harness(result);
    await expect(h.generate(fixture())).rejects.toThrow("NO_USABLE_REPLY");
    expect(h.runner).toHaveBeenCalledTimes(2);
  });
  it("reads an answer wrapped in code fences on the first attempt (owner, 2026-12-02)", async () => {
    const h = harness('```json\n{"replyText":"Hello","task":null,"bookingQuote":null}\n```');
    expect(await h.generate(fixture())).toEqual({ replyText: "Hello", task: null }); expect(h.runner).toHaveBeenCalledTimes(1);
  });

  // Owner, 2026-12-02: missing/extra fields, an unreadable quote update and an unknown language are repaired or left out
  // (below); only an answer with no reply text is still unusable.
  it.each([
    { replyText: "Hello", bookingQuote: null }, { replyText: "Hello", task: null, bookingQuote: null, send: true },
    { replyText: "Hello", task: null, bookingQuote: { action: "collect", fields: {}, evidence: {} } },
    { replyText: "Hello", task: null, bookingQuote: null, smsBookingQuote: {} },
    { replyText: "Hello", task: null, bookingQuote: null, quotePresentationLanguage: "fr" },
  ])("accepts a formerly rejected answer shape on the first attempt, never sending an extra field: %j", async result => {
    const h = harness(result), plan = await h.generate(fixture());
    expect(plan.replyText).toBe("Hello"); expect(plan).not.toHaveProperty("smsBookingQuote"); expect(plan).not.toHaveProperty("send");
    expect(h.runner).toHaveBeenCalledTimes(1);
    if (result.bookingQuote) expect(plan.task?.items.some(item => item.title.includes("No quote was sent"))).toBe(true);
  });
  it.each([
    { replyText: " \n\t", task: null, bookingQuote: null }, { task: null, bookingQuote: null },
  ])("recovers an answer with no reply text once and still rejects invalid second output: %j", async result => {
    const input = fixture(), h = harness(result);
    await expect(h.generate(input)).rejects.toThrow();
    expect(h.runner).toHaveBeenCalledTimes(2);
    expect(h.runner.mock.calls[1][0]).toBe(h.runner.mock.calls[0][0]);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
    const recovery = harness(result);
    recovery.runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" });
    await expect(recovery.generate(input)).rejects.toThrow();
    expect(recovery.runner).toHaveBeenCalledTimes(2);
    const success = harness(active(input));
    success.runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify(result) });
    expect((await success.generate(input)).smsBookingQuote?.update).toEqual(update(input));
    expect(success.runner).toHaveBeenCalledTimes(2);
    expect(success.runner.mock.calls[1][0]).toBe(success.runner.mock.calls[0][0]);
    expect(success.readKnowledge).toHaveBeenCalledTimes(1); expect(success.readState).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "customer field evidence", output: (input: ClaudeCustomerReplyInput) => {
      const bookingQuote = update(input);
      bookingQuote.evidence.bedrooms = { turnIndex: 1, quote: "service and home details" };
      return active(input, { bookingQuote });
    }, outcome: "quote" }, // Owner, 2026-12-08: only that fact is left out (below).
    // Owner, 2026-12-01: a non-literal task quote, a price and a web address are no longer invalid (removed from this list).
    { name: "literal field evidence", output: (input: ClaudeCustomerReplyInput) => {
      const bookingQuote = update(input);
      bookingQuote.evidence.bedrooms = { turnIndex: 2, quote: "invented literal" };
      return active(input, { bookingQuote });
    }, outcome: "quote" },
    { name: "current quote intent", output: (input: ClaudeCustomerReplyInput) => active(input,
      { bookingQuote: update(input, {}, { intentEvidenceQuote: "I am interested in a new cleaning.", evidence: {} }) }), outcome: "quote" },
    { name: "template without quote update", output: (input: ClaudeCustomerReplyInput) => active(input,
      { bookingQuote: null }), outcome: "plain" },
    { name: "incomplete quote template", output: (input: ClaudeCustomerReplyInput) => active(input,
      { bookingQuote: update(input, {}) }), outcome: "quote" },
    { name: "template placeholder", output: (input: ClaudeCustomerReplyInput) => active(input,
      { quoteTextTemplate: `${linkTemplate} {{customPrice}}` }), outcome: "quote" },
    { name: "template duplicate link", output: (input: ClaudeCustomerReplyInput) => active(input,
      { quoteTextTemplate: `${linkTemplate} {{bookingLink}}` }), outcome: "quote" },
    { name: "template in reply", output: (input: ClaudeCustomerReplyInput) => active(input,
      { replyText: "Your price is {{firstCleaningPrice}}" }), outcome: "quote" },
  ])("owner 2026-12-02: $name no longer fails the reply ($outcome), with no second attempt", async row => {
    const input = fixture(), h = harness(row.output(input)), plan = await h.generate(input);
    // Owner, 2026-12-08 (sales v3): once more only when LeadFlow couldn't do what Instinct asked, with leadflowFeedback.
    if (h.runner.mock.calls.length === 2) expectFeedbackRound(h.runner); else expect(h.runner).toHaveBeenCalledTimes(1);
    expect(plan.replyText).not.toMatch(/[{}]/);
    if (row.outcome === "left-out") { expect(plan).not.toHaveProperty("smsBookingQuote"); expect(plan.task?.items.some(item => item.title.includes("was left out"))).toBe(true); }
    if (row.outcome === "plain") expect(plan).not.toHaveProperty("smsBookingQuote");
    // The quote text is always the server's own presentation, never the model's template.
    if (row.outcome === "quote") expect(plan.smsBookingQuote?.update).toBeDefined();
  });

  it.each([new Error("RUNNER_FAILURE"), new SyntaxError("RUNNER_SYNTAX_FAILURE")])("recovers first provider rejection once, including provider SyntaxError: %s", async error => {
    const input = fixture(), h = harness(active(input));
    h.runner.mockRejectedValueOnce(error);
    expect((await h.generate(input)).smsBookingQuote?.update).toEqual(update(input));
    expect(h.runner).toHaveBeenCalledTimes(2);
    expect(h.runner.mock.calls[1][0]).toBe(h.runner.mock.calls[0][0]);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
  });

  it.each([new Error("SECOND_RUNNER_FAILURE"), new SyntaxError("SECOND_RUNNER_SYNTAX_FAILURE")])("propagates second runner rejection without a third call: %s", async error => {
    const h = harness(active(fixture()));
    h.runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" }).mockRejectedValueOnce(error);
    await expect(h.generate(fixture())).rejects.toBe(error);
    expect(h.runner).toHaveBeenCalledTimes(2);
  });

  it.each(["JSON then quote evidence", "JSON then provider", "provider then model price", "bad quote then JSON", "bad quote then bad task"])("never stacks shared and quote retries beyond two actual runner calls: %s", async mode => {
    const input = fixture(), h = harness(active(input)), badQuote = update(input), providerError = new Error("PROVIDER_FAILURE");
    badQuote.evidence.bedrooms = { turnIndex: 1, quote: "service and home details" };
    // Owner, 2026-12-02: a bad quote no longer fails the answer (it is left out), so the still-unusable example here is an
    // answer with no reply text; the retry mechanics are unchanged.
    const badQuoteText = JSON.stringify({ replyText: " ", task: null, bookingQuote: null }); void badQuote;
    let expected: string | typeof SyntaxError;
    if (mode.startsWith("JSON")) {
      h.runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" });
      if (mode === "JSON then provider") { h.runner.mockRejectedValueOnce(providerError); expected = providerError.message; }
      else { h.runner.mockResolvedValueOnce({ finalSmsText: badQuoteText }); expected = "NO_USABLE_REPLY"; }
    } else if (mode === "provider then model price") { // now: provider then a reply with a template in it (still invalid)
      h.runner.mockRejectedValueOnce(providerError).mockResolvedValueOnce({ finalSmsText: badQuoteText });
      expected = "NO_USABLE_REPLY";
    } else {
      h.runner.mockResolvedValueOnce({ finalSmsText: badQuoteText });
      if (mode === "bad quote then JSON") { h.runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" }); expected = "NO_USABLE_REPLY"; }
      else {
        h.runner.mockResolvedValueOnce({ finalSmsText: badQuoteText });
        expected = "NO_USABLE_REPLY";
      }
    }
    await expect(h.generate(input)).rejects.toThrow(expected);
    expect(h.runner).toHaveBeenCalledTimes(2);
    expect(h.runner.mock.calls[1][0]).toBe(h.runner.mock.calls[0][0]);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
  });

  it("discards the first bad quote capture when the recovery produces different ordinary output", async () => {
    const input = fixture(), task = { title: "Review request", items: [{ title: "Review requested details", evidenceQuote: "Standard home cleaning" }] };
    const ordinary = { replyText: "Thanks, Maya! We'll review your request and confirm once updated.", task, bookingQuote: null };
    const h = harness(ordinary), badQuote = update(input), before = JSON.stringify(input);
    badQuote.evidence.bedrooms = { turnIndex: 1, quote: "service and home details" };
    // Owner, 2026-12-02: the first answer is unusable because it has no reply text (a bad quote alone is now left out).
    h.runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify({ ...active(input, { bookingQuote: badQuote }), replyText: " " }) });
    const plan = await h.generate(input);
    expect(plan).toEqual({ replyText: ordinary.replyText, task });
    expect(plan).not.toHaveProperty("smsBookingQuote");
    expect(h.runner).toHaveBeenCalledTimes(2);
    expect(h.runner.mock.calls[1][0]).toBe(h.runner.mock.calls[0][0]);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each(["knowledge", "state"] as const)("retries a rejected %s read once, caches successful snapshots and generates exactly once", async failedRead => {
    const input = fixture(), previous = advanceSmsBookingQuote(null, update(input), { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: input.context.originalConversation as any[], nowMs: NOW }).state;
    const before = JSON.stringify({ input, previous }), h = harness(active(input), previous);
    if (failedRead === "knowledge") h.readKnowledge.mockRejectedValueOnce(new Error("KNOWLEDGE_READ_FAILURE"));
    else h.readState.mockRejectedValueOnce(new Error("STATE_READ_FAILURE"));
    const plan = await h.generate(input);
    expect(plan.smsBookingQuote).toEqual({ previous, update: update(input), originalConversation: input.context.originalConversation,
      quoteTextTemplate: canonicalPresentation(input, update(input), "en", previous) });
    expect(h.runner).toHaveBeenCalledTimes(1);
    expect(h.readKnowledge).toHaveBeenCalledTimes(failedRead === "knowledge" ? 2 : 1);
    expect(h.readState).toHaveBeenCalledTimes(failedRead === "state" ? 2 : 1);
    expect(h.readKnowledge.mock.calls.every(([text]) => text === input.incomingMessage)).toBe(true);
    expect(h.readState.mock.calls.every(([binding]) => binding === input.context.binding)).toBe(true);
    expect(JSON.parse(h.runner.mock.calls[0][0].userPrompt)).toEqual(modelPayload(input, { state: previous, currentLocalDate: "2026-11-17", currentLocalTime: "12:00" }));
    expect(JSON.stringify({ input, previous })).toBe(before);
  });

  it.each(["knowledge", "state"] as const)("does not bypass exhausted recovery after a %s read rejection and one bad quote", async failedRead => {
    const input = fixture(), h = harness(active(input, { replyText: " " })); // no reply text: still unusable (owner, 2026-12-02)
    if (failedRead === "knowledge") h.readKnowledge.mockRejectedValueOnce(new Error("KNOWLEDGE_READ_FAILURE"));
    else h.readState.mockRejectedValueOnce(new Error("STATE_READ_FAILURE"));
    await expect(h.generate(input)).rejects.toThrow("NO_USABLE_REPLY");
    expect(h.runner).toHaveBeenCalledTimes(1);
    expect(h.readKnowledge).toHaveBeenCalledTimes(failedRead === "knowledge" ? 2 : 1);
    expect(h.readState).toHaveBeenCalledTimes(failedRead === "state" ? 2 : 1);
  });

  it.each(["knowledge", "state"] as const)("stops after two rejected %s reads with zero model calls", async failedRead => {
    const input = fixture(), h = harness(active(input));
    if (failedRead === "knowledge") h.readKnowledge.mockRejectedValue(new Error("REPEATED_READ_FAILURE"));
    else h.readState.mockRejectedValue(new Error("REPEATED_READ_FAILURE"));
    await expect(h.generate(input)).rejects.toThrow("REPEATED_READ_FAILURE");
    expect(h.runner).not.toHaveBeenCalled();
    expect(h.readKnowledge).toHaveBeenCalledTimes(failedRead === "knowledge" ? 2 : 0);
    expect(h.readState).toHaveBeenCalledTimes(failedRead === "state" ? 2 : 1);
  });

  it.each([{}, { version: 99 }, { version: 1, sessionId: 42 }])("cannot reread or bypass schema-invalid stored state %j", async state => {
    const h = harness(active(fixture()), state as SmsBookingQuoteState);
    await expect(h.generate(fixture())).rejects.toThrow();
    expect(h.readState).toHaveBeenCalledTimes(1);
    expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled();
  });

  it.each(["missing binding", "invalid conversation", "incoming mismatch"])("rejects invalid stored generation context before any reads or model calls: %s", async kind => {
    const input = fixture(), h = harness(active(input));
    if (kind === "missing binding") delete input.context.binding;
    else if (kind === "invalid conversation") input.context.originalConversation = "not an array";
    else input.incomingMessage = "Different incoming message";
    await expect(h.generate(input)).rejects.toThrow("SMS_QUOTE_GENERATION_CONTEXT");
    expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled(); expect(h.readState).not.toHaveBeenCalled();
  });

  it("keeps caller saved-session verification ahead of quote recovery with zero state, knowledge and model calls", async () => {
    const input = fixture(), binding = input.context.binding as ClaudeCustomerSmsGenerationBinding, h = harness(active(input));
    const session = { contact: { sessionId: "42", rawPhone: "202-555-0123", phone: "+12025550123", displayName: "Maya Lane", contactGap: null },
      messageHistory: input.context.originalConversation, lastInboundPhoneNumberId: "PN-actual" };
    const generate = createClaudeCustomerSmsGeneratorWithReply(h.generate);
    await expect(generate({ ...binding, historyHash: "0".repeat(64) }, session)).rejects.toThrow("CUSTOMER_PLAN_HISTORY_MISMATCH");
    expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled(); expect(h.readState).not.toHaveBeenCalled();
  });

  it("starts no state, knowledge or runner call for an already aborted quote request", async () => {
    const controller = new AbortController(); controller.abort(new Error("PRE_ABORTED"));
    const input = fixture(), h = harness(active(input), null, { signal: controller.signal });
    await expect(h.generate(input)).rejects.toThrow("PRE_ABORTED");
    expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled(); expect(h.readState).not.toHaveBeenCalled();
  });

  it("starts no third call after abort while the recovery runner is pending with a late invalid quote", async () => {
    const controller = new AbortController(), input = fixture(), h = harness(active(input), null, { signal: controller.signal });
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const start = new Promise<void>(resolve => { started = resolve; });
    h.runner.mockResolvedValueOnce({ finalSmsText: "Not JSON" }).mockImplementationOnce(async request => {
      expect(request.signal).toBe(controller.signal); started(); await gate;
      return { finalSmsText: "Still not JSON" }; // a late invalid reply (a price is no longer invalid, owner 2026-12-01)
    });
    const pending = h.generate(input), rejected = expect(pending).rejects.toThrow();
    await start; expect(h.runner).toHaveBeenCalledTimes(2); controller.abort(); release(); await rejected;
    expect(h.runner).toHaveBeenCalledTimes(2);
    expect(h.runner.mock.calls[1][0]).toBe(h.runner.mock.calls[0][0]);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.readState).toHaveBeenCalledTimes(1);
  });

  it("does not start recovery when aborted while the first runner is pending and returns malformed JSON", async () => {
    const controller = new AbortController(), h = harness("Not JSON");
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const start = new Promise<void>(resolve => { started = resolve; });
    h.runner.mockImplementationOnce(async () => { started(); await gate; return { finalSmsText: "Not JSON" }; });
    const generate = createSmsBookingQuoteReplyGenerator({ signal: controller.signal, runner: h.runner,
      readKnowledge: h.readKnowledge, smsBookingQuote: { readState: h.readState } });
    const pending = generate(fixture()), rejected = expect(pending).rejects.toThrow();
    await start;
    expect(h.runner).toHaveBeenCalledTimes(1);
    controller.abort();
    release();
    await rejected;
    expect(controller.signal.aborted).toBe(true);
    expect(h.runner).toHaveBeenCalledTimes(1);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1);
    expect(h.readState).toHaveBeenCalledTimes(1);
  });

  // Owner, 2026-12-02: a quote update with a model-owned value is never used (left out, noted for staff); the reply goes out.
  it.each(["customerPhone", "price", "customPriceCents", "url", "token", "sender", "smsNumberConfirmed"])("never uses model-owned %s even if supplied with evidence", async key => {
    const input = fixture(), bookingQuote = update(input);
    Object.assign(bookingQuote.fields, { [key]: "untrusted" });
    Object.assign(bookingQuote.evidence, { [key]: { turnIndex: 2, quote: input.incomingMessage } });
    const plan = await harness(active(input, { bookingQuote })).generate(input);
    expect(plan).not.toHaveProperty("smsBookingQuote"); expect(JSON.stringify(plan)).not.toContain("untrusted"); expect(plan.task?.items.some(item => item.title.includes("No quote was sent"))).toBe(true);
  });

  // Owner, 2026-12-08: Instinct's own messages are still never quote evidence. Only that fact is left out (never used or
  // saved); the rest of the quote is kept and the customer is asked for the missing fact instead of being promised a quote.
  it("never uses assistant-origin field evidence even when the quote is literal", async () => {
    const input = fixture(), bookingQuote = update(input);
    bookingQuote.evidence.bedrooms = { turnIndex: 1, quote: "service and home details" };
    const plan = await harness(active(input, { bookingQuote })).generate(input);
    expect(plan.smsBookingQuote?.update.fields.bedrooms).toBeUndefined(); expect(plan.smsBookingQuote?.update.evidence.bedrooms).toBeUndefined();
    expect(plan.smsBookingQuote?.update.fields.address).toBe(bookingQuote.fields.address);
    expect(plan.replyText).toBe("How many bedrooms are there, or is it a studio?"); expect(plan.task).toBeNull();
  });
  // Owner, 2026-12-08: Thumbtack leads. The customer's own Thumbtack request is their first message, so Instinct can use its
  // details (here the address, size and service), ask only for what is missing, and send the quote/booking.
  it("Thumbtack request: its details count as the customer's words for the quote", async () => {
    const text = "No extras. 9am arrival is great. And I'd say 5";
    const history = [
      { role: "assistant", content: "Hi Destiny! Thanks for your Thumbtack request. Any extras, what arrival time works, and how dirty is it 1-10?" },
      { role: "customer", content: text, opMsgId: "msg-current", direction: "incoming" },
    ];
    const leadRequest = `My Thumbtack request:\nStandard cleaning, one time, ${FUTURE_DATE}\nNumber of bedrooms: 2 bedrooms\nNumber of bathrooms: 2 bathrooms\nAddress: 123 Synthetic Street, Washington DC`;
    const input = fixture(text, history), before = JSON.stringify(input);
    const fromRequest = ["pricingMode", "serviceId", "bedrooms", "bathrooms", "homeType", "recurrence", "address", "requestedLocalDate"];
    const bookingQuote: SmsBookingQuoteUpdate = { action: "link", fields: structuredClone(fields), intentEvidenceQuote: text,
      bookingIntent: { kind: "asked_to_book", customerTurnIndex: 2 },
      evidence: Object.fromEntries(Object.keys(fields).map(key => [key, fromRequest.includes(key) ? { turnIndex: 0, quote: "Thumbtack request" } : { turnIndex: 2, quote: text }])) };
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify(active(input, { bookingQuote })) }));
    const generate = createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
      smsBookingQuote: { readState: async () => null },
      readCustomerRecords: async () => ({ openStaffTasks: null, bookingContext: null, unavailableRecords: [], leadRequest }) });
    const plan = await generate(input);
    const turns = JSON.parse(runner.mock.calls[0][0].userPrompt).context.originalConversation;
    expect(turns.map((turn: any) => [turn.turnIndex, turn.role])).toEqual([[0, "customer"], [1, "assistant"], [2, "customer"]]);
    expect(turns[0].content).toBe(leadRequest);
    expect(plan.smsBookingQuote?.update).toEqual(bookingQuote); expect(plan.task).toBeNull();
    expect(plan.smsBookingQuote?.quoteTextTemplate).not.toBeNull(); // complete: the server's own quote text
    expect(plan.smsBookingQuote?.originalConversation[0]).toEqual({ role: "customer", content: leadRequest, thumbtackRequest: true });
    expect(plan.smsBookingQuote?.originalConversation.slice(1)).toEqual(history);
    expect(JSON.stringify(input)).toBe(before); // the stored conversation itself is unchanged
    // Instinct's own first text still never counts.
    const ownText = structuredClone(bookingQuote); ownText.evidence.address = { turnIndex: 1, quote: "Thumbtack request" };
    // Owner, 2026-12-08 (sales v3): Instinct is told the address wasn't taken and answers again; here it cites its own text
    // again, so the last-resort question goes out.
    runner.mockClear();
    runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify(active(input, { bookingQuote: ownText })) })
      .mockResolvedValueOnce({ finalSmsText: JSON.stringify(active(input, { bookingQuote: ownText })) });
    const asked = await generate(input);
    expect(asked.smsBookingQuote?.update.fields.address).toBeUndefined(); expect(asked.replyText).toBe("What is the address for your cleaning?");
    expectFeedbackRound(runner);
    expect(JSON.parse(runner.mock.calls[1][0].userPrompt).context.leadflowFeedback).toMatchObject({ stillNeeded: ["the address"], notTaken: ["the address"] });
    // When its second answer cites the Thumbtack request, the address is used.
    runner.mockClear();
    runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify(active(input, { bookingQuote: ownText })) });
    const second = await generate(input);
    expect(second.smsBookingQuote?.update).toEqual(bookingQuote); expect(second.smsBookingQuote?.quoteTextTemplate).not.toBeNull();
    expect(runner).toHaveBeenCalledTimes(2);
  });
  it("Thumbtack request stays visible in a long conversation", async () => {
    const history = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `message ${i}`, opMsgId: `m${i}` }));
    history.push({ role: "customer", content: fullText, opMsgId: "msg-current", direction: "incoming" } as any);
    const input = fixture(fullText, history);
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "Hello", task: null, bookingQuote: null }) }));
    await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner, smsBookingQuote: { readState: async () => null },
      readCustomerRecords: async () => ({ openStaffTasks: null, bookingContext: null, unavailableRecords: [], leadRequest: "My Thumbtack request:\n2 bedrooms" }) })(input);
    const context = JSON.parse(runner.mock.calls[0][0].userPrompt).context;
    expect(context.originalConversation[0]).toMatchObject({ turnIndex: 0, role: "customer", content: "My Thumbtack request:\n2 bedrooms" });
    expect(context.originalConversation.at(-1)).toMatchObject({ turnIndex: 41, content: fullText });
    expect(context.originalConversation[1].turnIndex).toBe(context.earlierMessagesOmitted + 1);
  });
  // Owner, 2026-12-08 (the Destiny Bugg case): a Thumbtack lead where Instinct's first text repeated the request details. The
  // customer then answers; Instinct cites its own first text for the address. The quote is kept, the address is left out
  // and asked for, and nothing goes to staff as a failure.
  it("Thumbtack-style: a detail only Instinct said is left out and asked for; the rest of the quote is kept", async () => {
    const text = "No extras. 9am arrival is great. And I'd say 5";
    const history = [
      { role: "assistant", content: "Hi Destiny! Thanks for your Thumbtack request for a standard cleaning of your 2 bed, 2 bath home at 123 Synthetic Street. Any extras, what arrival time works, and how dirty is it 1-10?" },
      { role: "customer", content: text, opMsgId: "msg-current", direction: "incoming" },
    ];
    // The customer is answering the booking questions, so this is a booking ("link"); a price request would just get the price.
    const input = fixture(text, history), bookingQuote = update(input, { ...fields, extras: [], extrasConfirmed: true, condition: 5 }, { action: "link" });
    bookingQuote.evidence.address = { turnIndex: 0, quote: "123 Synthetic Street" };
    const plan = await harness(active(input, { bookingQuote, replyText: "Perfect! Let me put your quote together now." })).generate(input);
    expect(plan.smsBookingQuote?.update.fields.address).toBeUndefined();
    expect(plan.smsBookingQuote?.update.fields.condition).toBe(5); expect(plan.smsBookingQuote?.update.fields.extrasConfirmed).toBe(true);
    expect(plan.replyText).toBe("What is the address for your cleaning?"); expect(plan.task).toBeNull();
    expect(JSON.stringify(plan.smsBookingQuote?.update)).not.toContain("123 Synthetic Street");
  });
  // Owner, 2026-12-02 (#16): the reason quote and each fact's quote no longer have to be word for word.
  it("accepts a fact quote and a reason quote that aren't word for word", async () => {
    const input = fixture(), bookingQuote = update(input);
    bookingQuote.evidence.bedrooms = { turnIndex: 2, quote: "invented literal" };
    expect((await harness(active(input, { bookingQuote })).generate(input)).smsBookingQuote?.update).toEqual(bookingQuote);
    const oldIntent = update(input, {}, { intentEvidenceQuote: "I am interested in a new cleaning.", evidence: {} });
    expect((await harness(active(input, { bookingQuote: oldIntent })).generate(input)).smsBookingQuote?.update).toEqual(oldIntent);
  });
  // Owner, 2026-12-02: a message from another customer's number is still never quote evidence; the quote is left out.
  it("never uses evidence from another customer envelope", async () => {
    const input = fixture();
    (input.context.originalConversation as any[])[2].fromPhone = "+12025550124";
    const plan = await harness(active(input)).generate(input);
    expect(plan).not.toHaveProperty("smsBookingQuote"); expect(plan.task?.items.some(item => item.title === "No quote was sent: the quote didn't match this customer's number. Check the conversation and send the quote by hand.")).toBe(true);
    expect(JSON.stringify(plan.task)).not.toContain("SMS_QUOTE");
  });
  it("rejects mismatched saved-state identity before knowledge or runner invocation", async () => {
    const input = fixture(), state = advanceSmsBookingQuote(null, update(input), { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: input.context.originalConversation as any[], nowMs: NOW }).state;
    state.customerPhone = "+12025550124";
    const h = harness(active(input), state);
    await expect(h.generate(input)).rejects.toThrow("SMS_QUOTE_STATE_IDENTITY_MISMATCH");
    expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled();
  });

  it.each(["It is $250.", "Your price is USD 250.", "Your price is 250.", "Your quote: 250", "El precio es 250.", "That is 250 dollars.", "The first visit will be 250 US dollars.", "The first visit will be dollars 250.", "The discount is 20%.", "The price is €200.", "First cleaning: 250.", "Future visits: 200.", "The price is two hundred.", "El precio es doscientos."])("accepts amounts in Instinct's own words in both output text locations (owner, 2026-12-01): %s", async text => {
    // Owner, 2026-12-01 (#12): Instinct's own words may mention a price, % or amount; the reply is no longer rejected.
    const input = fixture();
    expect((await harness(active(input, { replyText: text })).generate(input)).replyText).toBe(text);
    await expect(harness(active(input, { quoteTextTemplate: `${linkTemplate} ${text}` })).generate(input)).resolves.toBeDefined();
  });
  it.each(["https://example.com/book/fake", "maidsinblack.com", "www.example.org", "/book/mib-fake"])("accepts web addresses in Instinct's own words in base and template (owner, 2026-12-01): %s", async text => {
    // Owner, 2026-12-01 (#12): a web address in Instinct's own words no longer rejects the reply.
    const input = fixture();
    expect((await harness(active(input, { replyText: `Review ${text}` })).generate(input)).replyText).toBe(`Review ${text}`);
    await expect(harness(active(input, { quoteTextTemplate: `${linkTemplate} ${text}` })).generate(input)).resolves.toBeDefined();
  });
  it.each([
    "I'll send your link.", "We've updated your notes.", "Your booking is confirmed.",
    "Tomorrow is available.", "You're all set.", "We have reserved your appointment.",
    "Your slot is guaranteed.", "Your reservation is confirmed.", "Your time is reserved.",
    "I've reserved your appointment.", "Friday is available.", "Notes are in.", "We can fit you in.",
    "Tu reserva está confirmada.", "We have processed your payment.",
  ])("accepts active reply and template phrases with task:null while keeping the canonical quote presentation: %s", async text => {
    const input = fixture();
    for (const location of ["replyText", "quoteTextTemplate"] as const) {
      const h = harness(active(input, { [location]: location === "replyText" ? text : `${linkTemplate} ${text}` }));
      const plan = await h.generate(input);
      expect(plan.replyText).toBe(location === "replyText" ? text : active(input).replyText);
      expect(plan.task).toBeNull(); expect(plan.smsBookingQuote?.update).toEqual(update(input));
      expect(plan.smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input));
      expect(h.runner).toHaveBeenCalledTimes(1);
    }
  });
  // Owner, 2026-12-02: the old template is only a language hint; an unknown or broken placeholder is never rendered (the
  // quote text is the server's own presentation) and no longer fails the reply.
  it.each(["{{customPrice}}", "{{ firstCleaningPrice }}", "{{bookingLink", "{price}"])("never renders an unapproved or malformed template placeholder %s", async token => {
    const input = fixture(), plan = await harness(active(input, { quoteTextTemplate: `${linkTemplate} ${token}` })).generate(input);
    expect(plan.smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input));
  });
  it("template misuse and raw placeholders no longer fail the reply: the template is ignored and leftover placeholders removed", async () => {
    const input = fixture();
    expect(await harness(active(input, { bookingQuote: null })).generate(input)).not.toHaveProperty("smsBookingQuote");
    expect((await harness(active(input, { bookingQuote: update(input, {}) })).generate(input)).smsBookingQuote?.update).toEqual(update(input, {}));
    expect((await harness(active(input, { bookingQuote: update(input, fields, { action: "collect" }) })).generate(input)).smsBookingQuote).toBeDefined();
    expect((await harness(active(input, { replyText: "Your price is {{firstCleaningPrice}}" })).generate(input)).replyText).toBe("Your price is");
  });
  it.each([
    "Booking code MIB-123, confirmation number ABC-456, msg-current, PN-actual. Requested time: 10:30 EST.",
    "We'll handle your request.", "We'll review this.", "We'll take care of your change.",
  ])("accepts reference/protected-ID presentation and pending-task acknowledgments in active replies and templates with task:null: %s", async text => {
    const input = fixture();
    const h = harness(active(input, { replyText: text, quoteTextTemplate: `${linkTemplate} ${text}` }));
    expect(await h.generate(input)).toEqual({ replyText: text, task: null,
      smsBookingQuote: { previous: null, update: update(input), originalConversation: input.context.originalConversation,
        quoteTextTemplate: canonicalPresentation(input) } });
    expect(h.runner).toHaveBeenCalledTimes(1);
  });
  it("does not block grounded room counts, condition-scale questions or timezone text in an active quote", async () => {
    const input = fixture(), replyText = "Your quote for 2 bedrooms is ready to review. You requested 10:30 EST.";
    expect((await harness(active(input, { replyText })).generate(input)).replyText).toBe(replyText);
    const collect = update(input, {}, { action: "collect", evidence: {} });
    const question = "What is the condition, from 1 for already clean, 5 for light or normal, to 10 for severe buildup?";
    expect((await harness(active(input, { replyText: question, bookingQuote: collect, quoteTextTemplate: null })).generate(input)).replyText).toBe(question);
  });

  it("isolates per-call metadata when simultaneous runs finish in the opposite order", async () => {
    const a = fixture("Please send a new cleaning quote, two bedrooms.");
    const b = fixture("Please send a new cleaning quote, three bedrooms.", undefined,
      { sessionId: 43, fromPhone: "+12025550124", providerMessageId: "msg-other", customerName: "Lucia Lane" });
    let releaseA!: () => void;
    const gateA = new Promise<void>(resolve => { releaseA = resolve; });
    let startedA!: () => void;
    const startA = new Promise<void>(resolve => { startedA = resolve; });
    const runner = vi.fn(async (options: InitialLeadDraftOptions) => {
      const payload = JSON.parse(options.userPrompt), isA = payload.context.binding.customerName === "Maya Lane";
      if (isA) { startedA(); await gateA; }
      const input = isA ? a : b;
      return { finalSmsText: JSON.stringify({ replyText: isA ? "How many bathrooms, Maya?" : "How many bathrooms, Lucia?", task: null,
        bookingQuote: update(input, { bedrooms: isA ? 2 : 3 }, { action: "collect" }), quoteTextTemplate: null }) };
    });
    const readState = vi.fn(async () => null);
    const generate = createSmsBookingQuoteReplyGenerator({ runner, readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, smsBookingQuote: { readState } });
    const pendingA = generate(a); await startA;
    const planB = await generate(b); releaseA(); const planA = await pendingA;
    expect(planA.smsBookingQuote?.update.fields).toEqual({ bedrooms: 2 });
    expect(planB.smsBookingQuote?.update.fields).toEqual({ bedrooms: 3 });
    expect(planA.smsBookingQuote?.originalConversation).toBe(a.context.originalConversation);
    expect(planB.smsBookingQuote?.originalConversation).toBe(b.context.originalConversation);
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("propagates repeated provider failure after exactly two calls without a synthetic reply", async () => {
    const runner = vi.fn(async () => { throw new Error("OFFLINE_RUNNER_FAILURE"); });
    const generate = createSmsBookingQuoteReplyGenerator({ runner, readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, smsBookingQuote: { readState: async () => null } });
    await expect(generate(fixture())).rejects.toThrow("OFFLINE_RUNNER_FAILURE");
    expect(runner).toHaveBeenCalledTimes(2);
  });
  it("contains no extra provider, DB, send, classifier, cap or mutation path", () => {
    const source = readFileSync(new URL("./smsBookingQuoteGeneration.ts", import.meta.url), "utf8");
    expect(source).toContain("options.runner ?? runInitialLeadDraft");
    expect(source).toContain("advanceSmsBookingQuote(previous, update");
    expect(source).not.toMatch(/invokeLLM|runGeneralSmsDraft|sendSms|fetch\(|getDb|maxTokens|max_tokens|setInterval|setTimeout/);
    // The only approved cap: the owner-approved 30-message history window (model payload only). Owner, 2026-12-02: plus the
    // length of the error code noted when a quote update is left out.
    expect(source.match(/\.slice\(/g)).toEqual([".slice(", ".slice("]);
    expect(source).toContain("error.message.slice(0, 60)");
    // Owner, 2026-12-08: the same window over the conversation with the customer's Thumbtack request first (when there is one).
    expect(source).toContain("conversation.slice(windowStart)");
    for (const instruction of ["CURRENT incomingMessage", "zero-based", "restart:true ONLY", "phone is ALWAYS", "never a phone-confirmation question", "COMPLETE customer-facing quote", "quotePresentationLanguage", "its layout is never rendered"]) {
      expect(SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS).toContain(instruction);
    }
  });
});

describe("server-owned booking quote presentation", () => {
  const url = "https://quote.maidinblack.com/book/mib-synthetic-quote";
  const pricing = (changes: Partial<PublicBookingPricingInput> = {}): PublicBookingPricingInput => ({
    pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 2, homeType: "House", condition: 5,
    maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time", ...changes,
  });
  const format = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  const originalCallFormatter = () => {
    const source = execFileSync("git", ["show", "b1bf3cff91be631ec7a38e2675a28993ebd3e1d6:server/instinct/callBookingQuoteApplication.ts"], { encoding: "utf8" });
    const formatter = source.substring(source.indexOf("const money ="), source.indexOf("\ntype Store ="));
    expect(formatter).toContain("export function buildCallBookingQuoteSms");
    const js = ts.transpileModule(formatter.replace("export function", "function"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function("createPublicBookingPriceSnapshot", `${js}\nreturn buildCallBookingQuoteSms;`)(createPublicBookingPriceSnapshot) as typeof buildCallBookingQuoteSms;
  };

  it.each([
    { name: "sparse $383 biweekly quote with no extras/future placeholders", changes: { serviceId: "deep", bedrooms: 3, recurrence: "biweekly" }, template: "First cleaning: {{firstCleaningPrice}}. Review: {{bookingLink}}.", first: "$383", future: "$325", extras: "No add-ons selected" },
    { name: "sparse $428 quote omitting Inside Fridge", changes: { serviceId: "deep", bedrooms: 3, recurrence: "biweekly", extras: [{ id: "inside-fridge", quantity: 1 }] }, template: "First cleaning: {{firstCleaningPrice}}. Review: {{bookingLink}}.", first: "$428", future: "$325", extras: "Inside Fridge" },
    { name: "weekly future sentence incorrectly repeating the $359 first price", changes: { recurrence: "weekly", extras: [{ id: "inside-fridge", quantity: 1 }, { id: "inside-oven", quantity: 1 }] }, template: "First cleaning: {{firstCleaningPrice}}. Weekly future visits: {{firstCleaningPrice}}. {{extras}}.", first: "$359", future: "$215", extras: "Inside Fridge" },
  ])("accepts and server-corrects the actual generator output for $name", async row => {
    const input = fixture(), bookingQuote = update(input, { ...fields, ...row.changes } as SmsBookingQuoteFields);
    const h = harness(active(input, { bookingQuote, quoteTextTemplate: row.template }));
    const plan = await h.generate(input);
    const advanced = advanceSmsBookingQuote(null, bookingQuote, { binding: input.context.binding as ClaudeCustomerSmsGenerationBinding,
      originalConversation: input.context.originalConversation as any[], nowMs: NOW });
    if (!advanced.preview?.success) throw Error("Expected complete canonical quote");
    const rendered = renderSmsBookingQuoteText(plan.replyText, plan.smsBookingQuote?.quoteTextTemplate, advanced.preview.priceSnapshot, url);
    expect(rendered).toContain(`Your first-cleaning quote is ${row.first}.`);
    expect(rendered).toContain(`Your ${row.changes.recurrence} follow-up cleaning price is ${row.future}.`);
    expect(rendered).toContain(row.extras);
    expect(rendered).toContain(url);
    expect(rendered.startsWith(`${plan.replyText}\n\n`)).toBe(true);
    expect(rendered).not.toMatch(/\{\{|N\/A/);
    expect(rendered.split(row.first)).toHaveLength(2);
    expect(h.runner).toHaveBeenCalledTimes(1);
    // Even bypassing generator canonicalization cannot let an old model layout own facts.
    expect(renderSmsBookingQuoteText(plan.replyText, row.template, advanced.preview.priceSnapshot, url)).toBe(rendered);
  });

  it.each([
    "Here is the link: {{bookingLink}}",
    "First cleaning: {{firstCleaningPrice}}.",
    "First cleaning: {{firstCleaningPrice}}. Future: {{futureVisitPrice}}.",
    "Here are the quote details for your review.",
    null,
  ])("rebuilds complete one-time facts without rejecting usable old layout %j", async quoteTextTemplate => {
    const input = fixture(), h = harness(active(input, { quoteTextTemplate }));
    const plan = await h.generate(input);
    expect(plan.smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input));
    const snapshot = createPublicBookingPriceSnapshot(pricing());
    const rendered = renderSmsBookingQuoteText(plan.replyText, plan.smsBookingQuote?.quoteTextTemplate, snapshot, url);
    expect(rendered).toContain("Your first-cleaning quote is $269.");
    expect(rendered).toContain("No add-ons selected");
    expect(rendered).not.toMatch(/future|follow-up|N\/A|\{\{/);
    expect(rendered.split(url)).toHaveLength(2);
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  // Owner, 2026-12-02: a duplicate link in the old template no longer fails the reply; the canonical presentation is used.
  it("ignores a duplicate link in the old template and prepares the canonical presentation", async () => {
    const input = fixture(), quoteTextTemplate = "First cleaning: {{firstCleaningPrice}}. {{bookingLink}} {{bookingLink}}";
    expect((await harness(active(input, { quoteTextTemplate })).generate(input)).smsBookingQuote?.quoteTextTemplate).toBe(canonicalPresentation(input));
  });

  it("preserves personalized Spanish acknowledgement and complete localized facts using one structured language hint", async () => {
    const input = fixture("Quiero una cotización para una limpieza nueva."), bookingQuote = update(input, { ...fields,
      recurrence: "biweekly", extras: [{ id: "inside-fridge", quantity: 1 }, { id: "interior-windows", quantity: 3 }] }, { action: "link" });
    const replyText = "¡Gracias, Maya! Qué alegría que estés emocionada por tu hogar. 🧹";
    const h = harness(active(input, { replyText, bookingQuote, quoteTextTemplate: null, quotePresentationLanguage: "es" }));
    const plan = await h.generate(input), snapshot = createPublicBookingPriceSnapshot(pricing({ recurrence: "biweekly",
      extras: [{ id: "inside-fridge", quantity: 1 }, { id: "interior-windows", quantity: 3 }] }));
    const rendered = renderSmsBookingQuoteText(plan.replyText, plan.smsBookingQuote?.quoteTextTemplate, snapshot, url);
    expect(plan.replyText).toBe(replyText);
    expect(rendered).toBe(`${replyText}\n\nTu cotización para la primera limpieza es $344.\nPróximas visitas (cada dos semanas): $229.\nServicios adicionales:\nInterior del refrigerador: $45\n3 × Ventanas interiores a $10 c/u: $30\nRevisa los detalles, elige tu horario y completa tu reserva en esta página:\n${url}`);
    expect(rendered.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
    expect(h.runner).toHaveBeenCalledTimes(1);
    expect(h.readKnowledge).toHaveBeenCalledTimes(1);
  });

  it("renders Spanish confirmed-none and verified link without English fallback or extra model calls", async () => {
    const input = fixture(), h = harness(active(input, { replyText: "Gracias, Maya. Aquí puedes revisar los detalles.", quoteTextTemplate: null, quotePresentationLanguage: "es" }));
    const plan = await h.generate(input), snapshot = createPublicBookingPriceSnapshot(pricing());
    const rendered = renderSmsBookingQuoteText(plan.replyText, plan.smsBookingQuote?.quoteTextTemplate, snapshot, url);
    expect(rendered).toContain("No se seleccionaron servicios adicionales");
    expect(rendered).toContain("Revisa los detalles, elige tu horario y completa tu reserva");
    expect(rendered).toContain(url);
    expect(rendered).not.toMatch(/Your|No add-ons|follow-up|\{\{/);
    expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it("does not let model layout select price/extras placement even when it resembles the Spanish canonical presentation", () => {
    const snapshot = createPublicBookingPriceSnapshot(pricing({ recurrence: "weekly" }));
    const spanish = createSmsBookingQuotePresentation(snapshot, true, "es");
    const altered = spanish.replace("{{futureVisitPrice}}", "{{firstCleaningPrice}}").replace("{{extras}}", "");
    const rendered = renderSmsBookingQuoteText("Thanks, Maya!", altered, snapshot, url);
    expect(rendered).toContain("Your first-cleaning quote is $269.");
    expect(rendered).toContain("Your weekly follow-up cleaning price is $215.");
    expect(rendered).toContain("No add-ons selected");
    expect(rendered.split("$269")).toHaveLength(2);
  });

  it("matches the actual pinned HEAD call formatter byte-for-byte across canonical modes, services, recurrences, domains and all extras", () => {
    const original = originalCallFormatter();
    const extras = [[], [{ id: "inside-fridge", quantity: 1 }], Object.keys(PUBLIC_BOOKING_PRICED_EXTRAS).map((id, index) => ({ id, quantity: index + 1 }))];
    let comparisons = 0;
    for (const pricingMode of ["home", "hourly"] as const) for (const serviceId of ["standard", "deep", "moveout"] as const)
      for (const recurrence of ["one-time", "weekly", "biweekly", "monthly"] as const) for (let bedrooms = 0; bedrooms <= 7; bedrooms++) for (const selectedExtras of extras) {
        const input: CreateCustomerBookingLinkInput = { customerName: bedrooms % 2 ? "Ángela Muñoz" : "Maya Lane", customerPhone: "+12025550123",
          requestedLocalDate: FUTURE_DATE, requestedLocalTime: "10:30", notes: [], pricing: pricing({ pricingMode, serviceId, recurrence, bedrooms,
            bathrooms: bedrooms % 5 + 1, condition: bedrooms % 2 ? 10 : 5, homeType: (["House", "Apartment", "Townhome", "Condo"] as const)[bedrooms % 4],
            maidCount: bedrooms % 4 + 1, hourCount: bedrooms + 1, extras: selectedExtras }) };
        const snapshot = createPublicBookingPriceSnapshot(input.pricing), link = { token: "mib-synthetic-quote", urlPath: "/book/mib-synthetic-quote", firstCleaningTotalCents: snapshot.breakdown.firstCleaningTotalCents };
        expect(buildCallBookingQuoteSms(input, link, "https://quote.maidinblack.com")).toBe(original(input, link, "https://quote.maidinblack.com"));
        const sms = renderSmsBookingQuoteText("Thanks!", null, snapshot, url);
        expect(sms).toContain(format(snapshot.breakdown.firstCleaningTotalCents));
        if (snapshot.breakdown.futureVisitTotalCents !== null) expect(sms).toContain(format(snapshot.breakdown.futureVisitTotalCents));
        for (const extra of snapshot.breakdown.extras) expect(sms).toContain(`${extra.quantity > 1 ? `${extra.quantity} × ` : ""}${extra.label}`);
        comparisons++;
      }
    expect(comparisons).toBe(576);
    // Exercise every remaining condition value and cents formatting supported by
    // the formatter's wider public input type, not new call pricing permissions.
    for (let condition = 1; condition <= 10; condition++) for (const customPriceCents of [undefined, 12345, 12300]) {
      const input: CreateCustomerBookingLinkInput = { customerName: "  Maya Lane", customerPhone: "+12025550123", requestedLocalDate: FUTURE_DATE,
        requestedLocalTime: "10:30", notes: [], pricing: pricing({ condition, customPriceCents, recurrence: "weekly" }) };
      const link = { token: "mib-synthetic-quote", urlPath: "/book/mib-synthetic-quote", firstCleaningTotalCents: createPublicBookingPriceSnapshot(input.pricing).breakdown.firstCleaningTotalCents };
      expect(buildCallBookingQuoteSms(input, link, "https://quote.maidinblack.com")).toBe(original(input, link, "https://quote.maidinblack.com"));
    }
  });

  it("preserves original call link and price rejection behavior exactly", () => {
    const original = originalCallFormatter();
    const input: CreateCustomerBookingLinkInput = { customerName: "Maya Lane", customerPhone: "+12025550123", requestedLocalDate: FUTURE_DATE,
      requestedLocalTime: "10:30", notes: [], pricing: pricing() };
    const firstCleaningTotalCents = createPublicBookingPriceSnapshot(input.pricing).breakdown.firstCleaningTotalCents;
    for (const [urlPath, cents] of [["https://attacker.example/book/mib-bad", firstCleaningTotalCents], ["/book/mib-good?q=bad", firstCleaningTotalCents],
      ["/book/mib-good#bad", firstCleaningTotalCents], ["/not-a-booking", firstCleaningTotalCents], ["/book/mib-good", firstCleaningTotalCents + 1]] as const) {
      const link = { token: "mib-good", urlPath, firstCleaningTotalCents: cents };
      let expectedError = "";
      try { original(input, link, "https://quote.maidinblack.com"); } catch (error) { expectedError = (error as Error).message; }
      expect(expectedError).not.toBe("");
      expect(() => buildCallBookingQuoteSms(input, link, "https://quote.maidinblack.com")).toThrow(expectedError);
    }
  });
});

describe("sales v3: Instinct leads, LeadFlow gives feedback (owner, 2026-12-08)", () => {
  const noAddress = (): SmsBookingQuoteFields => { const patch = structuredClone(fields); delete patch.address; return patch; };
  const payloadOf = (runner: ReturnType<typeof vi.fn>, call: number) => JSON.parse(runner.mock.calls[call][0].userPrompt).context;

  it("a booking with a detail missing is not sent; Instinct answers again in its own words and that answer goes out", async () => {
    const input = fixture();
    const own = "Happy to set that up! What's the address for the cleaning?";
    const h = harness(active(input, { replyText: own, quoteTextTemplate: null,
      bookingQuote: update(input, noAddress(), { action: "collect", bookingIntent: undefined }) }));
    h.runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify(active(input, { quoteTextTemplate: null,
      replyText: "Booked! See you then.", bookingQuote: update(input, noAddress()) })) });
    const plan = await h.generate(input);
    expect(plan.replyText).toBe(own); expect(plan.smsBookingQuote?.update.action).toBe("collect");
    expect(plan.smsBookingQuote).not.toHaveProperty("missingQuestionLanguage");
    expect(h.runner).toHaveBeenCalledTimes(2); expect(h.readKnowledge).toHaveBeenCalledTimes(1);
    expect(payloadOf(h.runner, 0)).not.toHaveProperty("leadflowFeedback");
    expect(payloadOf(h.runner, 1).leadflowFeedback).toEqual({ notDone: "booking", reason: "some details a booking needs are still missing",
      stillNeeded: ["the address"], instruction: expect.stringContaining("was NOT sent") });
    expect(h.runner.mock.calls[1][0].systemPrompt).toBe(h.runner.mock.calls[0][0].systemPrompt);
    expect(plan.replyText).not.toMatch(/booked/i);
  });

  it("a booking without the customer's agreement goes back to Instinct, which can give the price and offer in its own words", async () => {
    const input = fixture("Saturday at 10 works. How much is it?");
    const blocked = update(input, fields, { bookingIntent: { kind: "accepted_offer", customerTurnIndex: 2, offerTurnIndex: 1 } });
    const own = "Here's your price! Would you like me to book Saturday at 10 AM for you?";
    const h = harness(active(input, { replyText: own, quoteTextTemplate: null, bookingQuote: update(input, fields, { action: "quote", bookingIntent: undefined }) }));
    h.runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify(active(input, { bookingQuote: blocked })) });
    const plan = await h.generate(input);
    const feedback = payloadOf(h.runner, 1).leadflowFeedback;
    expect(feedback.notDone).toBe("booking"); expect(feedback.reason).toContain("hasn't clearly agreed to book");
    expect(plan.replyText).toBe(own); expect(plan.smsBookingQuote?.quoteTextTemplate).not.toBeNull(); // the server's own price text
    expect(plan.smsBookingQuote?.update.action).toBe("quote"); expect(h.runner).toHaveBeenCalledTimes(2);
  });

  it("only one feedback round: a second answer that still can't be done gets the existing last-resort text", async () => {
    const input = fixture(), h = harness(active(input, { quoteTextTemplate: null, bookingQuote: update(input, noAddress()) }));
    const plan = await h.generate(input);
    expect(plan.replyText).toBe("What is the address for your cleaning?"); expect(h.runner).toHaveBeenCalledTimes(2);
  });

  it("a second answer that can't be had falls back to the last-resort text from the first", async () => {
    const input = fixture(), h = harness("not json at all");
    h.runner.mockResolvedValueOnce({ finalSmsText: JSON.stringify(active(input, { quoteTextTemplate: null, bookingQuote: update(input, noAddress()) })) });
    const plan = await h.generate(input);
    expect(plan.replyText).toBe("What is the address for your cleaning?"); expect(plan.smsBookingQuote?.missingQuestionLanguage).toBe("en");
  });

  it("a plain answer with no question, and a complete booking, are used as they are (no feedback round)", async () => {
    const input = fixture("Do you bring your own supplies?");
    const answer = harness({ replyText: "Yes, we bring all our own supplies and equipment.", task: null, bookingQuote: null });
    expect((await answer.generate(input)).replyText).toBe("Yes, we bring all our own supplies and equipment.");
    expect(answer.runner).toHaveBeenCalledTimes(1);
    const full = fixture(), booked = harness(active(full));
    expect((await booked.generate(full)).smsBookingQuote?.update.action).toBe("link"); expect(booked.runner).toHaveBeenCalledTimes(1);
  });

  it("gives Instinct the questions and booking offers in its recent texts, as information only", async () => {
    const history = [
      { role: "user", content: "How much for a 2 bed 2 bath?" },
      { role: "assistant", content: "Happy to help! How much cleaning does it need (1 to 10)?" },
      { role: "user", content: "About a 5" },
      { role: "assistant", content: "Here's your price. Want me to book it for you?" },
      { role: "customer", content: "Let me think about it", opMsgId: "msg-current", direction: "incoming" },
    ];
    const input = fixture("Let me think about it", history);
    const h = harness({ replyText: "Of course, take your time!", task: null, bookingQuote: null });
    await h.generate(input);
    expect(payloadOf(h.runner, 0).conversationSoFar).toEqual({ note: expect.stringContaining("not a rule"), yourRecentQuestions: [
      { about: "how much cleaning it needs", times: 1, customerTextsSince: 2 },
      { about: "an offer to book", times: 1, customerTextsSince: 1 },
    ] });
  });
});

// Owner, 2026-12-08: the sales instructions are isolated. An existing customer's text gets today's production instructions
// word for word; new leads, an existing customer's new quote in progress, and the answer-again step get the sales instructions.
describe("existing customers keep the production instructions (owner, 2026-12-08)", () => {
  type Unavailable = Array<"openStaffTasks" | "bookings">;
  const records = (bookingContext: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
    ({ openStaffTasks: [], bookingContext, unavailableRecords: [] as Unavailable, ...extra });
  const existing = records({ customerFound: true, upcomingBooking: { status: "confirmed", date: "2026-11-20" }, mostRecentPastBooking: null });
  const lead = records({ customerFound: false, upcomingBooking: null, mostRecentPastBooking: null });
  const quoteState = (link: SmsBookingQuoteState["link"]): SmsBookingQuoteState => ({ version: 1, revision: 1, sessionId: 42, customerPhone: "+12025550123",
    receivingPhoneNumberId: "PN-actual", quoteId: "quote-1", fields: {}, evidence: {}, link });
  const BOOKED = { fingerprint: "fingerprint", token: "token", urlPath: "/book/token", firstCleaningTotalCents: 17500 };
  const OVERLAY = "=== SMS BOOKING QUOTE — HIGHEST PRIORITY ===\n";
  const run = async (customer: ReturnType<typeof records>, state: SmsBookingQuoteState | null = null) => {
    const text = "Hi! For my next cleaning, please use the side door - the front door lock is broken. Thanks!";
    const input = fixture(text, [{ role: "assistant", content: "Want me to book it for you?" }, { role: "user", content: text, opMsgId: "msg-current" }]);
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify({ replyText: "Thanks! I'm adding a note now.", task: null, bookingQuote: null }) }));
    await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
      smsBookingQuote: { readState: async () => state }, readCustomerRecords: async () => customer })(input);
    return { system: runner.mock.calls[0][0].systemPrompt, context: JSON.parse(runner.mock.calls[0][0].userPrompt).context };
  };

  it("the production copy is word for word today's production instructions (main 1d1bb07c)", () => {
    // Fingerprint of SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS on main 1d1bb07c (15,745 characters).
    expect(createHash("sha256").update(PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS).digest("hex"))
      .toBe("b3dd41ff452466dfaf28f522dfd9a3d52384799a44558b60a4044bef59849a98");
    expect(PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS).toHaveLength(15745);
    expect(PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS).not.toMatch(/SALES JUDGMENT|bookingIntent|conversationSoFar|leadflowFeedback/);
    expect(SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS).toContain("SALES JUDGMENT");
  });

  it("who gets which instructions: existing customers production, new leads and new quotes sales", () => {
    expect(usesSalesInstructions(lead, null, false)).toBe(true);
    expect(usesSalesInstructions(undefined, null, false)).toBe(true);
    // A contact without a booking is not an existing customer.
    expect(usesSalesInstructions(records({ customerFound: true, upcomingBooking: null, mostRecentPastBooking: null }), null, false)).toBe(true);
    expect(usesSalesInstructions(existing, null, false)).toBe(false);
    expect(usesSalesInstructions(records({ upcomingBooking: null, mostRecentPastBooking: { status: "completed" } }), null, false)).toBe(false);
    expect(usesSalesInstructions(records({ upcomingBooking: null, scheduledVisits: [{ date: "2026-11-20" }] }), null, false)).toBe(false);
    expect(usesSalesInstructions(records({ upcomingBooking: null, customerCard: { bookings: [] } }), null, false)).toBe(false);
    expect(usesSalesInstructions(records({ upcomingBooking: null }, { returningCustomer: true }), null, false)).toBe(false);
    // Bookings couldn't be read: today's production instructions.
    expect(usesSalesInstructions(records(null, { unavailableRecords: ["bookings"] }), null, false)).toBe(false);
    // An existing customer's new quote in progress, or answering again: sales. A finished (booked) quote isn't in progress.
    expect(usesSalesInstructions(existing, quoteState(null), false)).toBe(true);
    expect(usesSalesInstructions(existing, quoteState(BOOKED), false)).toBe(false);
    expect(usesSalesInstructions(existing, null, true)).toBe(true);
  });

  it("an existing customer's service text gets the production instructions word for word and no conversationSoFar; the rest of the prompt is unchanged", async () => {
    const customer = await run(existing), newLead = await run(lead);
    expect(customer.system.startsWith(`${OVERLAY}${PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n${SMS_HISTORY_AND_RECORDS_INSTRUCTIONS}`)).toBe(true);
    expect(customer.system).not.toContain(SMS_BOOKING_QUOTE_INSTRUCTIONS);
    expect(customer.system).not.toContain("SALES JUDGMENT");
    expect(customer.context).not.toHaveProperty("conversationSoFar");
    // New-customer sales (owner-approved 2026-12-13): a new lead gets the new-customer version; existing customers don't.
    expect(newLead.system.startsWith(`${OVERLAY}${SMS_LEAD_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n${SMS_HISTORY_AND_RECORDS_INSTRUCTIONS}`)).toBe(true);
    expect(customer.system).not.toContain("NEW-CUSTOMER SALES");
    expect(newLead.context).toHaveProperty("conversationSoFar");
    // Everything after the quote instructions (access info, book again, customer card, task and booking-change rules) is the same text.
    const after = (system: string, overlay: string) => system.slice(OVERLAY.length + overlay.length);
    const leadAsCustomer = await run(records({ ...lead.bookingContext, upcomingBooking: { status: "confirmed", date: "2026-11-20" } }));
    expect(after(customer.system, PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS)).toBe(after(leadAsCustomer.system, PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS));
    expect(after(customer.system, PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS)).toBe(after((await run(existing, quoteState(null))).system, SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS));
  });

  it("an existing customer with a new quote in progress gets the sales instructions; once it is booked, production again", async () => {
    expect((await run(existing, quoteState(null))).system.startsWith(`${OVERLAY}${SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n`)).toBe(true);
    expect((await run(existing, quoteState(BOOKED))).system.startsWith(`${OVERLAY}${PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n`)).toBe(true);
  });

  it("an existing customer booking a new cleaning: the answer-again step uses the sales instructions (booking intent), the first answer production", async () => {
    const input = fixture();
    const { bookingIntent: _intent, ...withoutIntent } = update(input);
    const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify(active(input, { bookingQuote: withoutIntent })) }));
    await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
      smsBookingQuote: { readState: async () => null }, readCustomerRecords: async () => existing })(input);
    expectFeedbackRound(runner);
    expect(runner.mock.calls[0][0].systemPrompt.startsWith(`${OVERLAY}${PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n`)).toBe(true);
    expect(runner.mock.calls[1][0].systemPrompt.startsWith(`${OVERLAY}${SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n`)).toBe(true);
  });
});
