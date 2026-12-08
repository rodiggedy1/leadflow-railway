// Replies never fail because of one bad part (owner-approved 2026-12-02). The owner's own reschedule text (302-981-6191,
// "can you reschedule my booking from Thursday the third to Friday the fourth?") replayed through the real text-reply
// generator with every likely bad answer from Instinct: each one now gets a reply. Offline; nothing is sent.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { createSmsBookingQuoteReplyGenerator } from "./smsBookingQuoteGeneration";
import { HOLDING_REPLY_TEXT, readInstinctAnswer, withDroppedNote } from "./lenientReply";
import { withHoldingReply } from "./claudeCustomerSmsApplication";
import { createSmsBookingQuotePlanPreparer } from "./smsBookingQuoteApplication";
import { advanceSmsBookingQuote } from "./smsBookingQuote";

const NOW = Date.parse("2026-12-01T21:00:00.000Z");
const inbound = "Hi, can you reschedule my booking from Thursday the third to Friday the fourth?";
function fixture(): ClaudeCustomerReplyInput {
  const originalConversation = [
    { role: "assistant", content: "You're booked! Thursday, Dec 3, arrival window 8:30 AM to 10:30 AM. Total: $269" },
    { role: "agent", content: "New booking: Rohan gilkes · Standard Cleaning · 2026-12-03 at 08:30 · $269.00" },
    { role: "customer", content: inbound, opMsgId: "msg-current", direction: "incoming" },
  ];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 77, providerMessageId: "msg-current", fromPhone: "+13029816191",
    receivingPhoneNumberId: "PN-actual", receivingPhoneNumber: "+12025550999", inboundText: inbound, createdAt: NOW - 1, receivedAt: NOW,
    customerName: "Rohan Gilkes", historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex") };
  return { incomingMessage: inbound, context: { binding, contact: { sessionId: "77", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
const generate = (answers: string[]) => {
  const runner = vi.fn(async () => ({ finalSmsText: answers.length > 1 ? answers.shift()! : answers[0] }));
  return { runner, run: () => createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner, smsBookingQuote: { readState: async () => null } })(fixture()) };
};
const reply = "Done! I'm moving your cleaning to Friday, Dec 4 at 8:30, you'll get a confirmation text in a moment.";
const bookingAction = { type: "reschedule_visit", visitDate: "2026-12-03", newDate: "2026-12-04", newTime: null, evidenceQuote: "reschedule my booking" };
const task = { title: "Reschedule to Friday", items: [{ title: "Move the cleaning to Friday Dec 4", evidenceQuote: "reschedule my booking from Thursday the third to Friday the fourth" }] };
let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("the owner's reschedule text gets a reply whatever shape Instinct's answer has", () => {
  it.each([
    ["the booking change outside the task (the suspected cause)", { replyText: reply, task, bookingQuote: null, bookingAction }],
    ["a booking change with no task at all", { replyText: reply, task: null, bookingQuote: null, bookingAction }],
    ["unknown extra fields", { replyText: reply, task: { ...task, bookingAction }, bookingQuote: null, confidence: 0.9, notes: "x" }],
    ["no task field", { replyText: reply, bookingQuote: null }],
    ["a task item without a quote", { replyText: reply, task: { title: "Reschedule", items: [{ title: "Move it to Friday" }], bookingAction }, bookingQuote: null }],
    ["a half-filled task (items as plain text)", { replyText: reply, task: { title: "Reschedule", items: ["Move it to Friday"], bookingAction }, bookingQuote: null }],
    ["an unreadable quote update", { replyText: reply, task: { ...task, bookingAction }, bookingQuote: { action: "link", fields: { bedrooms: "two" } } }],
  ])("%s", async (_label, answer) => {
    const g = generate([JSON.stringify(answer)]);
    const plan = await g.run();
    expect(plan.replyText).toBe(reply);
    expect(g.runner).toHaveBeenCalledTimes(1);                    // accepted first time: no retry, no failure
    expect(plan).not.toHaveProperty("smsBookingQuote");
    if ("bookingAction" in answer) expect(plan.task?.bookingAction).toEqual(bookingAction); // the reschedule still reaches the booking change
  });
  it("the answer wrapped in code fences or words", async () => {
    const g = generate([`Here is my answer:\n\`\`\`json\n${JSON.stringify({ replyText: reply, task: { ...task, bookingAction } })}\n\`\`\``]);
    expect((await g.run()).replyText).toBe(reply);
  });
  it("leftover template placeholders are removed from the reply instead of failing it", async () => {
    const g = generate([JSON.stringify({ replyText: "Done! Your new total is {{firstCleaningPrice}} for Friday.", task: null, bookingQuote: null })]);
    expect((await g.run()).replyText).toBe("Done! Your new total is for Friday.");
  });
  it("a dropped part is noted for staff on a task", async () => {
    const g = generate([JSON.stringify({ replyText: reply, task: "not a task", bookingQuote: null })]);
    const plan = await g.run();
    expect(plan.replyText).toBe(reply);
    expect(plan.task).toMatchObject({ title: "Check Instinct's reply (a part was left out)" });
    expect(plan.task!.items[0].title).toContain("the staff task (it couldn't be read) was left out");
  });
  it("nothing usable twice: the generator still reports it, and one level up the customer gets the holding text with a staff task", async () => {
    const g = generate(["Sorry, I can't help with that."]);
    await expect(g.run()).rejects.toThrow("NO_USABLE_REPLY");
    expect(g.runner).toHaveBeenCalledTimes(2);                    // the existing one retry
    const plan = await withHoldingReply(inbound, undefined, () => g.run());
    expect(plan).toMatchObject({ replyText: HOLDING_REPLY_TEXT, task: { title: "Reply to the customer (Instinct couldn't write a reply)" } });
    expect(plan.task!.items).toEqual([{ title: "Reply to the customer's message (Instinct's reply failed: NO_USABLE_REPLY). They got the holding text. What Instinct sent: \"Sorry, I can't help with that.\"", evidenceQuote: inbound }]);
    expect(HOLDING_REPLY_TEXT).toBe("Thanks! Got your message, we'll get right back to you.");
  });
  it("the checks that keep the reply with the right customer and conversation still stop it (no holding text)", async () => {
    await expect(withHoldingReply(inbound, undefined, async () => { throw new Error("CUSTOMER_PLAN_BINDING_MISMATCH"); })).rejects.toThrow("CUSTOMER_PLAN_BINDING_MISMATCH");
    const controller = new AbortController(); controller.abort();
    await expect(withHoldingReply(inbound, controller.signal, async () => { throw new Error("TIMEOUT"); })).rejects.toThrow("TIMEOUT");
  });
});

describe("reading Instinct's answer", () => {
  it("only an answer with no reply text is unusable", () => {
    expect(() => readInstinctAnswer("plain words, no answer object", inbound)).toThrow("NO_USABLE_REPLY");
    expect(() => readInstinctAnswer(JSON.stringify({ replyText: "  ", task: null }), inbound)).toThrow("NO_USABLE_REPLY");
    expect(readInstinctAnswer(JSON.stringify({ reply: "Hi!" }), inbound).value.replyText).toBe("Hi!");
  });
  it("adds the dropped note to an existing task", () => {
    expect(withDroppedNote({ task: task as any }, ["the quote (X)"], inbound).task!.items).toHaveLength(2);
    expect(withDroppedNote({ task: null }, [], inbound).task).toBeNull();
  });
});

describe("saving: a quote that can't be saved is left out, the reply still goes out", () => {
  it("with savepoint support (the real database), the quote save failure is caught: reply kept, note added, nothing else changed", async () => {
    const input = fixture(), binding = input.context.binding as ClaudeCustomerSmsGenerationBinding;
    const update = { action: "collect", fields: { bedrooms: 2 }, intentEvidenceQuote: inbound, evidence: { bedrooms: { turnIndex: 2, quote: inbound } } } as any;
    advanceSmsBookingQuote(null, update, { binding, originalConversation: input.context.originalConversation as any[], nowMs: NOW }); // a valid update
    const store = { prepare: vi.fn(async () => { throw new Error("SMS_QUOTE_STATE_CONFLICT"); }), read: vi.fn() } as any;
    const savepoints: string[] = [];
    const tx = { transaction: async (run: (inner: unknown) => Promise<unknown>) => { savepoints.push("open"); try { return await run({}); } finally { savepoints.push("closed"); } } } as any;
    const prepare = createSmsBookingQuotePlanPreparer(store, () => NOW);
    const plan = await prepare(tx, { binding } as any, { replyText: reply, task: null,
      smsBookingQuote: { previous: null, update, originalConversation: input.context.originalConversation, quoteTextTemplate: null } } as any);
    expect(savepoints).toEqual(["open", "closed"]);
    // Owner, 2026-12-08: plain words, no codes.
    expect(plan).toEqual({ replyText: reply, task: { title: "No quote was sent \u2014 send it by hand",
      items: [{ title: "No quote was sent: the quote couldn't be saved. Check the conversation and send the quote by hand.", evidenceQuote: inbound }] } });
  });
  // Owner, 2026-12-08: a reply that was to carry the quote is never sent without it: the customer gets the holding text and
  // staff the "No quote was sent" task. A reply asking for a missing detail is still sent.
  it.each([["link", false, true], ["quote", false, true], ["link", true, false], ["collect", false, false]] as const)(
    "a %s reply (asking for a missing detail: %s) whose quote can't be saved: holding text instead of the promise = %s", async (action, asking, holding) => {
    const input = fixture(), binding = input.context.binding as ClaudeCustomerSmsGenerationBinding;
    const update = { action, fields: { bedrooms: 2 }, intentEvidenceQuote: inbound, evidence: { bedrooms: { turnIndex: 2, quote: inbound } } } as any;
    const store = { prepare: vi.fn(async () => { throw new Error("SMS_QUOTE_STATE_CONFLICT"); }), read: vi.fn() } as any;
    const tx = { transaction: async (run: (inner: unknown) => Promise<unknown>) => run({}) } as any;
    const promise = "Perfect! Let me put your quote together now.";
    const plan = await createSmsBookingQuotePlanPreparer(store, () => NOW)(tx, { binding } as any, { replyText: promise, task: null,
      smsBookingQuote: { previous: null, update, originalConversation: input.context.originalConversation, quoteTextTemplate: null,
        ...(asking ? { missingQuestionLanguage: "en" } : {}) } } as any);
    expect(plan!.replyText).toBe(holding ? HOLDING_REPLY_TEXT : promise);
    expect(plan!.task?.items.map(item => item.title)).toEqual(["No quote was sent: the quote couldn't be saved. Check the conversation and send the quote by hand."]);
  });
  it("a quote that can't be used at all: holding text instead of the promise, plus the staff task; a collect reply is kept", async () => {
    const promise = "Perfect! Let me put your quote together now.";
    for (const action of ["link", "quote", "collect"] as const) {
      const input = fixture();
      const bookingQuote = { action, intentEvidenceQuote: inbound, fields: { bedrooms: 2, price: 99 }, evidence: { bedrooms: { turnIndex: 2, quote: inbound }, price: { turnIndex: 2, quote: inbound } } };
      const plan = await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, smsBookingQuote: { readState: async () => null },
        runner: async () => ({ finalSmsText: JSON.stringify({ replyText: promise, task: null, bookingQuote }) }) })(input);
      expect(plan).not.toHaveProperty("smsBookingQuote");
      expect(plan.replyText).toBe(action === "collect" ? promise : HOLDING_REPLY_TEXT);
      expect(plan.task?.title).toBe("No quote was sent \u2014 send it by hand");
      expect(JSON.stringify(plan.task)).not.toContain("SMS_QUOTE");
    }
  });
  it("without savepoint support it keeps failing exactly as before (nothing half-saved can remain)", async () => {
    const input = fixture(), binding = input.context.binding as ClaudeCustomerSmsGenerationBinding;
    const update = { action: "collect", fields: { bedrooms: 2 }, intentEvidenceQuote: inbound, evidence: { bedrooms: { turnIndex: 2, quote: inbound } } } as any;
    const store = { prepare: vi.fn(async () => { throw new Error("SMS_QUOTE_STATE_CONFLICT"); }), read: vi.fn() } as any;
    await expect(createSmsBookingQuotePlanPreparer(store, () => NOW)({} as any, { binding } as any, { replyText: reply, task: null,
      smsBookingQuote: { previous: null, update, originalConversation: input.context.originalConversation, quoteTextTemplate: null } } as any)).rejects.toThrow("SMS_QUOTE_STATE_CONFLICT");
  });
});

// Follow-up (owner, 2026-12-02): the fridge text failed with NO_USABLE_REPLY: Instinct's answer wasn't readable JSON.
describe("answers that aren't valid JSON still get the reply out", () => {
  const fridge = { replyText: "Done! Adding inside the fridge to Friday's cleaning.", task: { title: "Add fridge", items: [{ title: "Add inside fridge", evidenceQuote: "add inside the fridge" }] }, bookingQuote: null };
  const json = JSON.stringify(fridge);
  it.each([
    ["the extras example copied literally (\"add\"|\"remove\")", json.replace('"title":"Add fridge"', '"title":"Add fridge","bookingAction":{"type":"update_instructions","extras":[{"name":"inside fridge","action":"add"|"remove","quantity":1}]}')],
    ["a trailing comma", json.replace('"bookingQuote":null}', '"bookingQuote":null,}')],
    ["words with braces after the answer", `${json}\n\n(Note: I used {"extras"} for the fridge.)`],
    ["curly quotes", json.replace(/"replyText"/, "“replyText”")],
  ])("%s", async (_label, answer) => {
    const g = generate([answer]);
    const plan = await g.run();
    expect(plan.replyText).toBe(fridge.replyText); expect(g.runner).toHaveBeenCalledTimes(1);
  });
  it("broken beyond repair: the reply text alone is used, and staff are told the rest couldn't be read", async () => {
    const g = generate(['{"replyText":"Done! Adding inside the fridge.","task":{"title": oops not json at all']);
    const plan = await g.run();
    expect(plan.replyText).toBe("Done! Adding inside the fridge.");
    expect(plan.task!.items[0].title).toContain("the rest of Instinct's answer (it couldn't be read) was left out");
  });
  it("no reply anywhere: holding text, and the task shows what Instinct sent", async () => {
    const g = generate(["I'm sorry, I can't do that."]);
    const plan = await withHoldingReply(inbound, undefined, () => g.run());
    expect(plan.replyText).toBe(HOLDING_REPLY_TEXT);
    expect(plan.task!.items[0].title).toContain('What Instinct sent: "I\'m sorry, I can\'t do that."');
  });
});

it("broken beyond repair but the booking change can still be read on its own: it is kept with the reply", async () => {
  const g = generate(['{"replyText":"Done! Adding the fridge.","task":{"title": broken, "bookingAction":{"type":"update_instructions","visitDate":"2026-12-04","newDate":null,"newTime":null,"evidenceQuote":"fridge","extras":[{"name":"inside fridge","action":"add"}]}}']);
  const plan = await g.run();
  expect(plan.replyText).toBe("Done! Adding the fridge.");
  expect(plan.task!.bookingAction).toMatchObject({ type: "update_instructions", extras: [{ name: "inside fridge", action: "add" }] });
});
