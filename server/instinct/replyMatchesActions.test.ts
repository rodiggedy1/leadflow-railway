// Execution safeguard (owner-approved 2026-12-08): a reply that tells the customer a booking change is being made must carry
// that booking change. Instinct lists the changes its reply promises (changesInReply) in the same structured answer; LeadFlow
// compares that list with the booking changes in the answer. A mismatch uses the EXISTING one retry, then the EXISTING holding
// text and staff task. No phrase matching, no extra AI call. Offline: the real text-reply generator with scripted answers.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { createSmsBookingQuoteReplyGenerator } from "./smsBookingQuoteGeneration";
import { HOLDING_REPLY_TEXT } from "./lenientReply";
import { withHoldingReply } from "./claudeCustomerSmsApplication";
import { ChangeInReplyMissingError, changesMissingFromAnswer, fromStructuredAnswer, SMS_ANSWER_SCHEMA } from "./structuredAnswer";
import { bookingActionTypeSchema } from "../../shared/claudeBookingActions";

type Obj = Record<string, any>;
const NOW = Date.parse("2026-12-08T15:00:00.000Z");
const ALL_TYPES = ["reschedule_visit", "cancel_visit", "skip_visit", "update_instructions", "reassign_team", "book_again"];

function fixture(inbound: string): ClaudeCustomerReplyInput {
  const originalConversation = [
    { role: "assistant", content: "You're booked! Saturday, Dec 12, arrival window 10 AM to 12 PM. Total: $239" },
    { role: "customer", content: inbound, opMsgId: "msg-current", direction: "incoming" },
  ];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 91, providerMessageId: "msg-current", fromPhone: "+13025550101",
    receivingPhoneNumberId: "PN-actual", receivingPhoneNumber: "+12025550999", inboundText: inbound, createdAt: NOW - 1, receivedAt: NOW,
    customerName: "Rita Rehearsal", historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex") };
  return { incomingMessage: inbound, context: { binding, contact: { sessionId: "91", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
/** Instinct's answers, one per model call (the last one repeats). */
const generate = (inbound: string, answers: string[]) => {
  const runner = vi.fn(async () => ({ finalSmsText: answers.length > 1 ? answers.shift()! : answers[0] }));
  return { runner, run: () => createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
    smsBookingQuote: { readState: async () => null } })(fixture(inbound)) };
};
/** An answer in the enforced shape. */
const answer = (replyText: string, changesInReply: string[], task: Obj | null, patch: Obj = {}) => JSON.stringify({ replyText, changesInReply, task,
  bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null, askTeamForEta: false, confirmAppointment: false, cleanerArrivedJob: "", ...patch });
const change = (type: string, patch: Obj = {}) => ({ type, visitDate: "2026-12-12", newDate: "", newTime: "", evidenceQuote: "please", scope: "visit",
  instructions: "", teamName: "", shortGapConfirmed: false, extras: [], teamTranslations: { es: "", pt: "" }, ...patch });
const item = (title: string, bookingAction: Obj | null) => ({ title, evidenceQuote: "please", bookingAction });
const taskWith = (...items: Obj[]) => ({ title: items[0].title, items });
const actionTypes = (plan: Obj) => (Array.isArray(plan.task?.bookingAction) ? plan.task.bookingAction.map((entry: Obj) => entry.action.type)
  : plan.task?.bookingAction ? [plan.task.bookingAction.type] : []);

// One realistic, complete booking change of every supported type.
const EXAMPLES: Record<string, Obj> = {
  reschedule_visit: change("reschedule_visit", { newDate: "2026-12-14", newTime: "10:00" }),
  cancel_visit: change("cancel_visit"),
  skip_visit: change("skip_visit"),
  update_instructions: change("update_instructions", { instructions: "Please use the side door. The front door lock is broken." }),
  reassign_team: change("reassign_team", { teamName: "", scope: "future" }),
  book_again: change("book_again", { visitDate: "2026-12-18", newTime: "10:00" }),
};
const INSTRUCTIONS_TEXT = "Hi! For my next cleaning, please use the side door - the front door lock is broken. Thanks!";
const RUN_9_REPLY = "Hi Rita! Thanks for letting us know about the front door lock. I'm adding a note now so your team uses the side door for your cleaning on December 12th at 10:00.";

let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("the answer format", () => {
  it("changesInReply covers every supported booking-change type, from the one shared list, and only those", () => {
    const field = (SMS_ANSWER_SCHEMA.properties as Obj).changesInReply;
    expect(field.type).toBe("array");
    expect(field.items.enum).toEqual([...bookingActionTypeSchema.options]);
    expect([...bookingActionTypeSchema.options].sort()).toEqual([...ALL_TYPES].sort());
    // The booking change Instinct can ask for uses the very same list.
    const actionEnum = (SMS_ANSWER_SCHEMA.properties as Obj).task.anyOf[1].properties.items.items.properties.bookingAction.anyOf[1].properties.type.enum;
    expect(actionEnum).toEqual(field.items.enum);
  });
  it("is required like every other field (the API makes Instinct fill it in)", () => {
    expect(SMS_ANSWER_SCHEMA.required).toContain("changesInReply");
  });
});

describe("the comparison (Instinct's two lists, counted per type)", () => {
  const task = (...types: string[]) => ({ bookingAction: types.map((type, itemIndex) => ({ itemIndex, action: { type } })) });
  it.each(ALL_TYPES)("%s promised and asked for: nothing missing; promised but not asked for: missing", type => {
    expect(changesMissingFromAnswer([type], task(type))).toEqual([]);
    expect(changesMissingFromAnswer([type], null)).toEqual([type]);
    expect(changesMissingFromAnswer([type], task(...ALL_TYPES.filter(other => other !== type)))).toEqual([type]);
  });
  it("nothing promised (a question, a clarification, conversation): never missing", () => {
    expect(changesMissingFromAnswer([], null)).toEqual([]);
    expect(changesMissingFromAnswer(undefined, null)).toEqual([]);
    expect(changesMissingFromAnswer([], task("reschedule_visit"))).toEqual([]); // a change not mentioned still goes ahead, as today
  });
  it("several changes: each promised change needs its own booking change", () => {
    expect(changesMissingFromAnswer(["reschedule_visit", "update_instructions"], task("update_instructions", "reschedule_visit"))).toEqual([]);
    expect(changesMissingFromAnswer(["reschedule_visit", "update_instructions"], task("reschedule_visit"))).toEqual(["update_instructions"]);
    expect(changesMissingFromAnswer(["skip_visit", "skip_visit"], task("skip_visit"))).toEqual(["skip_visit"]);
    expect(changesMissingFromAnswer(["skip_visit", "skip_visit"], task("skip_visit", "skip_visit"))).toEqual([]);
  });
  it("an unknown entry is ignored (the API only allows the listed types)", () => {
    expect(changesMissingFromAnswer(["fly_to_the_moon", 7], null)).toEqual([]);
  });
});

describe("normal conversations and clarification questions work exactly as today", () => {
  it("an ordinary question: the reply goes out first time, nothing else", async () => {
    const g = generate("Do you bring your own supplies?", [answer("Yes, we bring all our own supplies! 🧼", [], null)]);
    const plan = await g.run();
    expect(plan.replyText).toBe("Yes, we bring all our own supplies! 🧼");
    expect(plan.task).toBeNull();
    expect(g.runner).toHaveBeenCalledTimes(1);
  });
  it("a clarification question (weekly customer says \"cancel\"): asked, no change, no retry", async () => {
    const reply = "Hi Nora, I can help with that. Just to confirm: do you want to cancel only your next cleaning on December 13, or all your future weekly cleanings?";
    const g = generate("I want to cancel my cleaning service.", [answer(reply, [], null)]);
    const plan = await g.run();
    expect(plan.replyText).toBe(reply);
    expect(plan.task).toBeNull();
    expect(g.runner).toHaveBeenCalledTimes(1);
  });
  it("work for staff only (no automatic change) with nothing promised: the reply and the staff task, as today", async () => {
    const g = generate("Can I get a refund for last week?", [answer("I'm sorry about that! I've passed this to our team and they'll be in touch.", [],
      taskWith(item("Review refund request for last week's cleaning", null)))]);
    const plan = await g.run();
    expect(plan.task).toMatchObject({ title: "Review refund request for last week's cleaning" });
    expect(actionTypes(plan)).toEqual([]);
    expect(g.runner).toHaveBeenCalledTimes(1);
  });
  it("an answer in the earlier shape (no changesInReply) is read exactly as before", async () => {
    const earlier = JSON.parse(answer("Sure thing!", [], null)); delete earlier.changesInReply;
    expect(fromStructuredAnswer(JSON.stringify(earlier), "hi")?.value.replyText).toBe("Sure thing!");
  });
});

describe("single-action requests: a matching answer goes through first time, for every supported type", () => {
  it.each(ALL_TYPES)("%s", async type => {
    const g = generate("please", [answer("Done, I'm taking care of that now. You'll get a confirmation text in a moment.", [type], taskWith(item("The change", EXAMPLES[type])))]);
    const plan = await g.run();
    expect(actionTypes(plan)).toEqual([type]);
    expect(plan.replyText).toBe("Done, I'm taking care of that now. You'll get a confirmation text in a moment.");
    expect(g.runner).toHaveBeenCalledTimes(1);
  });
});

describe("multiple-action requests", () => {
  const text = "Can you move my cleaning to Monday, December 14 at 10, and please add a note to use the side door?";
  const reply = "Done! I'm moving your cleaning to Monday, December 14 at 10:00 and adding the side-door note. You'll get confirmations in a moment.";
  it("both promised, both asked for: both booking changes go through first time", async () => {
    const g = generate(text, [answer(reply, ["reschedule_visit", "update_instructions"],
      taskWith(item("Move the cleaning", EXAMPLES.reschedule_visit), item("Add the side-door note", EXAMPLES.update_instructions)))]);
    const plan = await g.run();
    expect(actionTypes(plan).sort()).toEqual(["reschedule_visit", "update_instructions"]);
    expect(g.runner).toHaveBeenCalledTimes(1);
  });
  it("both promised, one asked for: not used; the retry brings both", async () => {
    const g = generate(text, [
      answer(reply, ["reschedule_visit", "update_instructions"], taskWith(item("Move the cleaning", EXAMPLES.reschedule_visit))),
      answer(reply, ["reschedule_visit", "update_instructions"],
        taskWith(item("Move the cleaning", EXAMPLES.reschedule_visit), item("Add the side-door note", EXAMPLES.update_instructions))),
    ]);
    const plan = await g.run();
    expect(actionTypes(plan).sort()).toEqual(["reschedule_visit", "update_instructions"]);
    expect(g.runner).toHaveBeenCalledTimes(2);
  });
});

describe("a missing action (rehearsal run #9, Dec 8): the existing retry, then the existing holding text and staff task", () => {
  const missing = answer(RUN_9_REPLY, ["update_instructions"], null);
  const fixed = answer(RUN_9_REPLY, ["update_instructions"], taskWith(item("Add the side-door note", EXAMPLES.update_instructions)));
  it("on its own, the promise without its change is not used", () => {
    expect(() => fromStructuredAnswer(missing, INSTRUCTIONS_TEXT)).toThrow(ChangeInReplyMissingError);
    expect(() => fromStructuredAnswer(missing, INSTRUCTIONS_TEXT)).toThrow("REPLY PROMISED A CHANGE IT DIDN'T ASK FOR: update_instructions");
  });
  it("successful retry: the second answer carries the change; the customer gets that reply only (no holding text, no extra text)", async () => {
    const g = generate(INSTRUCTIONS_TEXT, [missing, fixed]);
    const plan = await g.run();
    expect(g.runner).toHaveBeenCalledTimes(2);
    expect(plan.replyText).toBe(RUN_9_REPLY);
    expect(actionTypes(plan)).toEqual(["update_instructions"]);
    expect((plan.task as Obj).bookingAction.instructions ?? (plan.task as Obj).bookingAction[0]?.action.instructions).toBe("Please use the side door. The front door lock is broken.");
  });
  it("failed retry: the promise is never sent; the customer gets the holding text once and staff get the task showing what Instinct wrote", async () => {
    const g = generate(INSTRUCTIONS_TEXT, [missing]);
    await expect(g.run()).rejects.toThrow(ChangeInReplyMissingError);
    expect(g.runner).toHaveBeenCalledTimes(2);                   // the existing one retry, no more
    const plan = await withHoldingReply(INSTRUCTIONS_TEXT, undefined, () => g.run());
    expect(plan.replyText).toBe(HOLDING_REPLY_TEXT);
    expect(plan.replyText).not.toContain("adding a note");
    expect(plan.task).toMatchObject({ title: "Reply to the customer (Instinct couldn't write a reply)" });
    expect(plan.task!.items).toHaveLength(1);
    expect(plan.task!.items[0].title).toContain("REPLY PROMISED A CHANGE IT DIDN'T ASK FOR: update_instructions");
    expect(plan.task!.items[0].title).toContain("I'm adding a note now");    // staff see what Instinct wrote
    expect(plan.task!.items[0].evidenceQuote).toBe(INSTRUCTIONS_TEXT);
  });
  it.each(ALL_TYPES)("the same for %s: promised without the change twice gives the holding text and the staff task", async type => {
    const g = generate("please", [answer("Done, taking care of it now!", [type], null)]);
    const plan = await withHoldingReply("please", undefined, () => g.run());
    expect(g.runner).toHaveBeenCalledTimes(2);
    expect(plan.replyText).toBe(HOLDING_REPLY_TEXT);
    expect(plan.task!.items[0].title).toContain(type);
  });
});
