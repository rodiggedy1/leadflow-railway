// Lead follow-ups (owner-approved 2026-12-13). Offline, invented data only, nothing is sent: when a follow-up is due, how it
// moves the lead card (Coming up → Needs you now), what finishes it, the card colours, and Instinct's note on a lead's text.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeFollowUp, followUpDueAt, leadBoardState, type LeadCallAttempt, type LeadFacts } from "./leadFollowUpRules";
import { SMS_LEAD_FOLLOW_UP_INSTRUCTIONS, noteDueAt, validateLeadFollowUpNote } from "./leadFollowUpNote";
import { followUpStream, leadCardTone, newlyNeedingYou, type LeadBoardEntry } from "../../client/src/components/leadFollowUpModel";
import { fromStructuredAnswer, SMS_ANSWER_SCHEMA } from "../instinct/structuredAnswer";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { InitialLeadDraftOptions } from "../instinct/claudeAgentClient";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "../instinct/claudeCustomerSmsGeneration";
import { createSmsBookingQuoteReplyGenerator } from "../instinct/smsBookingQuoteGeneration";

const et = (iso: string) => Date.parse(`${iso}-05:00`); // December: Eastern = UTC-5
const MON_2PM = et("2026-12-14T14:00:00");
const HOUR = 3_600_000;

describe("when a follow-up is due", () => {
  it("no day named → the next office day at 10:00 AM", () => {
    expect(followUpDueAt({ date: null, time: null }, MON_2PM)).toBe(et("2026-12-15T10:00:00"));
  });
  it("Saturday → Monday 10:00 AM (Sunday is closed)", () => {
    expect(followUpDueAt({ date: null, time: null }, et("2026-12-12T15:00:00"))).toBe(et("2026-12-14T10:00:00"));
  });
  it("a day named → that day at 10:00 AM, or at the time they named", () => {
    expect(followUpDueAt({ date: "2026-12-18", time: null }, MON_2PM)).toBe(et("2026-12-18T10:00:00"));
    expect(followUpDueAt({ date: "2026-12-18", time: "15:30" }, MON_2PM)).toBe(et("2026-12-18T15:30:00"));
    expect(followUpDueAt({ date: "2026-12-20", time: null }, MON_2PM)).toBe(et("2026-12-21T10:00:00")); // a Sunday → Monday
  });
  it("only a time → later today; a time already gone or a past day → the next office day", () => {
    expect(followUpDueAt({ date: null, time: "17:00" }, MON_2PM)).toBe(et("2026-12-14T17:00:00"));
    expect(followUpDueAt({ date: null, time: "09:00" }, MON_2PM)).toBe(et("2026-12-15T10:00:00"));
    expect(followUpDueAt({ date: "2026-12-10", time: null }, MON_2PM)).toBe(et("2026-12-15T10:00:00"));
  });
  it("a time outside office hours moves to the next opening", () => {
    expect(followUpDueAt({ date: "2026-12-16", time: "21:00" }, MON_2PM)).toBe(et("2026-12-17T08:00:00"));
  });
});

const call = (patch: Partial<LeadCallAttempt>): LeadCallAttempt => ({ callKey: `quo:${Math.random()}`, source: "quo", direction: "outgoing",
  startedAtMs: MON_2PM, durationSec: 0, outcome: "no_answer", result: null, callbackAtMs: null, agentName: "Pat", ...patch });
const facts = (patch: Partial<LeadFacts> = {}): LeadFacts => ({ receivedAtMs: et("2026-12-14T09:00:00"), isBooked: false, isLost: false, optedOut: false,
  customerSpokeLast: false, lastCustomerMessageAtMs: MON_2PM, attempts: [], ...patch });
const husband = { dueAtMs: et("2026-12-15T10:00:00"), setAtMs: MON_2PM, reason: "checking with husband", byName: "Instinct" };

describe("the lead card with a follow-up", () => {
  it("coming up: under Coming up with the day and the reason", () => {
    const state = leadBoardState(facts({ followUp: husband }), MON_2PM + HOUR);
    expect(state).toMatchObject({ group: "follow_up", actNowReason: null, followUp: husband });
    expect(state.label).toBe("Follow-up tomorrow 10:00 AM · checking with husband");
  });
  it("at the time: moves to Needs you now as Follow-up due", () => {
    const state = leadBoardState(facts({ followUp: husband }), husband.dueAtMs + 60_000);
    expect(state).toMatchObject({ group: "act_now", actNowReason: "follow_up_due", label: "Follow-up due · checking with husband", waitingSinceMs: husband.dueAtMs });
  });
  it("stays due until someone acts (days later too)", () => {
    expect(leadBoardState(facts({ followUp: husband }), husband.dueAtMs + 3 * 24 * HOUR).actNowReason).toBe("follow_up_due");
  });
  it("a call made once it's (nearly) due finishes it; an earlier call or a voicemail before then doesn't", () => {
    const now = husband.dueAtMs + HOUR;
    expect(leadBoardState(facts({ followUp: husband, attempts: [call({ startedAtMs: husband.dueAtMs - 10 * 60_000 })] }), now).followUp).toBeNull();
    expect(leadBoardState(facts({ followUp: husband, attempts: [call({ startedAtMs: MON_2PM + HOUR, result: "voicemail" })] }), now).actNowReason).toBe("follow_up_due");
  });
  it("the customer writing again replaces it (a quick second text within 2 minutes doesn't)", () => {
    expect(activeFollowUp(facts({ followUp: husband, lastCustomerMessageAtMs: MON_2PM + 60_000 }), MON_2PM + HOUR)).toEqual(husband);
    const replied = leadBoardState(facts({ followUp: husband, lastCustomerMessageAtMs: MON_2PM + 3 * HOUR, customerSpokeLast: true }), MON_2PM + 4 * HOUR);
    expect(replied).toMatchObject({ actNowReason: "replied", followUp: null });
  });
  it("brings back a lead that was done (talked, or 5 calls) — but never a booked, lost or opted-out one", () => {
    const talked = [call({ startedAtMs: MON_2PM - HOUR, outcome: "answered", durationSec: 300 })];
    expect(leadBoardState(facts({ attempts: talked }), MON_2PM + HOUR).group).toBe("done");
    expect(leadBoardState(facts({ attempts: talked, followUp: husband }), MON_2PM + HOUR).group).toBe("follow_up");
    for (const closed of [{ isBooked: true }, { isLost: true }, { optedOut: true }])
      expect(leadBoardState(facts({ ...closed, followUp: husband }), husband.dueAtMs + HOUR)).toMatchObject({ group: "done", followUp: null });
  });
  it("a callback promised after the follow-up was set wins; a follow-up set after a callback wins", () => {
    const callback = call({ startedAtMs: MON_2PM + HOUR, outcome: "answered", durationSec: 120, result: "callback", callbackAtMs: et("2026-12-16T11:00:00") });
    expect(leadBoardState(facts({ followUp: husband, attempts: [callback] }), MON_2PM + 2 * HOUR)).toMatchObject({ label: expect.stringMatching(/^Callback /), followUp: null });
    const later = { ...husband, setAtMs: MON_2PM + 2 * HOUR };
    expect(leadBoardState(facts({ followUp: later, attempts: [callback], lastCustomerMessageAtMs: MON_2PM + 2 * HOUR }), MON_2PM + 3 * HOUR).followUp).toEqual(later);
  });
});

const entry = (patch: Partial<LeadBoardEntry>): LeadBoardEntry => ({ group: "follow_up", actNowReason: null, doneReason: null, callCount: 0, talked: false,
  callInProgress: false, nextCall: null, callbackAtMs: null, waitingSinceMs: null, label: "", calls: [], ...patch });

describe("card colours and the Follow-ups tab", () => {
  it("red replied/called us, orange (pulsing) follow-up or callback due, orange call due, green new, blue coming up, none otherwise", () => {
    expect(leadCardTone(entry({ group: "act_now", actNowReason: "replied" }))).toEqual({ tone: "hot", badge: "Replied", pulse: false });
    expect(leadCardTone(entry({ group: "act_now", actNowReason: "missed_call" }))).toEqual({ tone: "hot", badge: "Called us", pulse: false });
    expect(leadCardTone(entry({ group: "act_now", actNowReason: "follow_up_due" }))).toEqual({ tone: "due", badge: "Follow-up due", pulse: true });
    expect(leadCardTone(entry({ group: "act_now", actNowReason: "callback_due" }))).toEqual({ tone: "due", badge: "Callback due", pulse: true });
    expect(leadCardTone(entry({ group: "act_now", actNowReason: "call_due" }))).toEqual({ tone: "due", badge: "Call due", pulse: false });
    expect(leadCardTone(entry({ group: "act_now", actNowReason: "new_not_called" }))).toEqual({ tone: "new", badge: "New", pulse: false });
    expect(leadCardTone(entry({ followUp: husband }))).toEqual({ tone: "coming", badge: "Follow-up set", pulse: false });
    expect(leadCardTone(entry({ callbackAtMs: MON_2PM }))).toEqual({ tone: "coming", badge: "Callback set", pulse: false });
    expect(leadCardTone(entry({ label: "2nd call tomorrow" }))).toBeNull();
    expect(leadCardTone(entry({ group: "done", doneReason: "talked" }))).toBeNull();
  });
  it("a due follow-up is in Needs you now; a coming-up one in Coming up", () => {
    const board = new Map([["1", entry({ group: "act_now", actNowReason: "follow_up_due", waitingSinceMs: 5 })], ["2", entry({ followUp: husband })]]);
    const stream = followUpStream([{ id: 1, ts: 1 }, { id: 2, ts: 2 }], board);
    expect(stream.now.map(lead => lead.id)).toEqual([1]);
    expect(stream.upcoming.map(lead => lead.id)).toEqual([2]);
  });
  it("the tab flashes only for leads that just moved into Needs you now (never on page load)", () => {
    expect(newlyNeedingYou(null, [{ id: 1 }])).toEqual([]);
    expect(newlyNeedingYou(new Set([1]), [{ id: 1 }, { id: 2 }])).toEqual([2]);
    expect(newlyNeedingYou(new Set([1, 2]), [{ id: 1 }])).toEqual([]);
  });
});

describe("Instinct's follow-up note", () => {
  const inbound = "Sounds good but I have to check with my husband first. I’ll let you know Friday";
  it("is checked against the customer's own words (any quotes/spacing/case), with a real date and time or none", () => {
    expect(validateLeadFollowUpNote({ date: "2026-12-18", time: "", reason: "checking with husband", evidenceQuote: "I have to check with my HUSBAND" }, inbound))
      .toEqual({ note: { date: "2026-12-18", time: null, reason: "checking with husband", evidenceQuote: "I have to check with my HUSBAND" }, dropped: null });
    expect(validateLeadFollowUpNote({ date: "", time: "", reason: "x", evidenceQuote: "I'll let you know Friday" }, inbound).note).not.toBeNull();
    expect(validateLeadFollowUpNote({ date: "2026-02-30", time: "25:00", reason: "", evidenceQuote: "check with my husband" }, inbound).note)
      .toEqual({ date: null, time: null, reason: null, evidenceQuote: "check with my husband" });
    expect(validateLeadFollowUpNote({ date: "2026-12-18", time: "", reason: "x", evidenceQuote: "call me next week" }, inbound))
      .toEqual({ note: null, dropped: "FOLLOW_UP_EVIDENCE_NOT_CURRENT_INBOUND" });
    expect(validateLeadFollowUpNote(null, inbound)).toEqual({ note: null, dropped: null });
    expect(validateLeadFollowUpNote("Friday", inbound)).toEqual({ note: null, dropped: "FOLLOW_UP_INVALID_SHAPE" });
  });
  it("its due time follows the same rules", () => {
    expect(noteDueAt({ date: "2026-12-18", time: null, reason: null, evidenceQuote: "x" }, MON_2PM)).toBe(et("2026-12-18T10:00:00"));
  });
  it("is part of the enforced answer shape and is passed on (an answer without it is still read)", () => {
    expect(SMS_ANSWER_SCHEMA.required).toContain("leadFollowUp");
    const base = { replyText: "No problem! 😊", task: null, bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null };
    const note = { date: "2026-12-18", time: "", reason: "checking with husband", evidenceQuote: "check with my husband" };
    expect(fromStructuredAnswer(JSON.stringify({ ...base, leadFollowUp: note }), inbound)?.value).toMatchObject({ replyText: "No problem! 😊", leadFollowUp: note });
    expect(fromStructuredAnswer(JSON.stringify({ ...base, leadFollowUp: null }), inbound)?.value).not.toHaveProperty("leadFollowUp");
    expect(fromStructuredAnswer(JSON.stringify(base), inbound)?.value).toMatchObject({ replyText: "No problem! 😊" });
  });
});

const NOW = MON_2PM;
function fixture(text: string): ClaudeCustomerReplyInput {
  const originalConversation = [{ role: "customer", content: text, opMsgId: "msg-f1", direction: "incoming" }];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 9, providerMessageId: "msg-f1", fromPhone: "+13025550177",
    receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550999", inboundText: text, createdAt: NOW - 1, receivedAt: NOW,
    customerName: "Lena Example", historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex") };
  return { incomingMessage: text, context: { binding, contact: { sessionId: "9", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
function harness(output: unknown, bookingContext: Record<string, unknown>) {
  const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify(output) }));
  const onLeadFollowUp = vi.fn();
  const generate = createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner, onLeadFollowUp,
    smsBookingQuote: { readState: async () => null },
    readCustomerRecords: async () => ({ openStaffTasks: [], unavailableRecords: [], bookingContext: { customerFound: false, currentLocalDate: "2026-12-14", ...bookingContext } }) });
  return { runner, onLeadFollowUp, generate };
}
let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("Instinct and lead follow-ups (texts)", () => {
  const text = "I have to check with my husband first";
  const reply = { replyText: "Of course! Take your time 😊", task: null, bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null,
    askTeamForEta: false, confirmAppointment: false, cleanerArrivedJob: "", changesInReply: [],
    leadFollowUp: { date: "", time: "", reason: "checking with husband", evidenceQuote: "check with my husband" } };
  const pastBooking = { mostRecentPastBooking: { date: "2026-11-01", status: "completed" } };
  it("a lead: the instruction is sent, the reply is unchanged and the note is handed on once", async () => {
    const h = harness(reply, {});
    const plan = await h.generate(fixture(text));
    expect(plan.replyText).toBe("Of course! Take your time 😊");
    expect(h.runner.mock.calls[0][0].systemPrompt.split(SMS_LEAD_FOLLOW_UP_INSTRUCTIONS)).toHaveLength(2);
    expect(h.onLeadFollowUp).toHaveBeenCalledTimes(1);
    expect(h.onLeadFollowUp.mock.calls[0][0]).toEqual({ date: null, time: null, reason: "checking with husband", evidenceQuote: "check with my husband" });
    expect(h.onLeadFollowUp.mock.calls[0][1]).toMatchObject({ sessionId: 9, providerMessageId: "msg-f1" });
  });
  it("an existing customer: no instruction and nothing handed on, even if the answer has a note", async () => {
    const h = harness(reply, pastBooking);
    const plan = await h.generate(fixture(text));
    expect(plan.replyText).toBe("Of course! Take your time 😊");
    expect(h.runner.mock.calls[0][0].systemPrompt).not.toContain("LEAD FOLLOW-UP");
    expect(h.onLeadFollowUp).not.toHaveBeenCalled();
  });
  it("a note that doesn't quote the customer's message is left out; the reply still goes", async () => {
    const h = harness({ ...reply, leadFollowUp: { ...reply.leadFollowUp, evidenceQuote: "call me next month" } }, {});
    expect((await h.generate(fixture(text))).replyText).toBe("Of course! Take your time 😊");
    expect(h.onLeadFollowUp).not.toHaveBeenCalled();
  });
  it("no note → nothing handed on", async () => {
    const h = harness({ ...reply, leadFollowUp: null }, {});
    await h.generate(fixture("Do you bring supplies?"));
    expect(h.onLeadFollowUp).not.toHaveBeenCalled();
  });
});
