// Cleaner texts (#1), YES confirmations (#2) and access info (#4), owner-approved 2026-12-05. Offline, invented data only,
// nothing is sent: the answer fields, the prompt sections, when the work is handed on, and the records reader.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { createSmsBookingQuoteReplyGenerator, SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS, SMS_CLEANER_TEXT_INSTRUCTIONS,
  SMS_ACCESS_INFO_INSTRUCTION } from "./smsBookingQuoteGeneration";
import { createSmsCustomerRecordsReader } from "./smsCustomerRecords";
import { fromStructuredAnswer, SMS_ANSWER_SCHEMA } from "./structuredAnswer";
import { readInstinctAnswer } from "./lenientReply";

const NOW = Date.parse("2026-12-05T10:20:00-05:00");
function fixture(text: string): ClaudeCustomerReplyInput {
  const originalConversation = [{ role: "customer", content: text, opMsgId: "msg-h1", direction: "incoming" }];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 7, providerMessageId: "msg-h1", fromPhone: "+13025550188",
    receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550999", inboundText: text, createdAt: NOW - 1, receivedAt: NOW,
    customerName: "Ana Example", historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex") };
  return { incomingMessage: text, context: { binding, contact: { sessionId: "7", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
const cleanerToday = { cleanerName: "Ana Example", jobs: [{ jobKey: "leadflow:41", time: "10:00 AM", customerName: "Fiona Fictional",
  address: "12 Example Lane", status: "assigned", instructions: "Gate code 4321. Key under the mat." }] };
const confirmation = { date: "2026-12-06", day: "tomorrow", time: "10:00 AM", alreadyConfirmed: false };
const answer = { replyText: "The gate code is 4321 and the key is under the mat.", task: null, bookingQuote: null, quotePresentationLanguage: null };
function harness(output: unknown, extra: Record<string, unknown>) {
  const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify(output) }));
  const onHandledWork = vi.fn();
  const generate = createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner, onHandledWork,
    smsBookingQuote: { readState: async () => null },
    readCustomerRecords: async () => ({ openStaffTasks: [], unavailableRecords: [], bookingContext: { customerFound: false, currentLocalDate: "2026-12-05", ...extra } }) });
  return { runner, onHandledWork, generate };
}
let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("the two new answer fields", () => {
  it("are required in the enforced shape (a boolean and a string)", () => {
    expect(SMS_ANSWER_SCHEMA.properties).toHaveProperty("confirmAppointment", expect.objectContaining({ type: "boolean" }));
    expect(SMS_ANSWER_SCHEMA.properties).toHaveProperty("cleanerArrivedJob", expect.objectContaining({ type: "string" }));
    expect(SMS_ANSWER_SCHEMA.required).toEqual(expect.arrayContaining(["confirmAppointment", "cleanerArrivedJob"]));
  });
  const enforced = (fields: Record<string, unknown>) => JSON.stringify({ replyText: "Thanks!", task: null, bookingQuote: null,
    quotePresentationLanguage: "none", qualityComplaint: null, askTeamForEta: false, ...fields });
  it("a YES and an arrived job are passed on; false, \"\" or missing (the earlier shape) are not", () => {
    const read = fromStructuredAnswer(enforced({ confirmAppointment: true, cleanerArrivedJob: "leadflow:41" }), "yes")?.value;
    expect(read).toMatchObject({ confirmAppointment: true, cleanerArrivedJob: "leadflow:41" });
    const none = fromStructuredAnswer(enforced({ confirmAppointment: false, cleanerArrivedJob: "" }), "yes")?.value;
    expect(none).not.toHaveProperty("confirmAppointment");
    expect(none).not.toHaveProperty("cleanerArrivedJob");
    // The earlier shape (without the new fields, and without askTeamForEta) is still read the enforced way.
    const earlier = JSON.stringify({ replyText: "Thanks!", task: null, bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null });
    expect(fromStructuredAnswer(earlier, "yes")?.value).toMatchObject({ replyText: "Thanks!" });
    expect(readInstinctAnswer('{"replyText":"Thanks!","confirmAppointment":true,"cleanerArrivedJob":" leadflow:41 "}', "yes").value)
      .toMatchObject({ confirmAppointment: true, cleanerArrivedJob: "leadflow:41" });
    expect(readInstinctAnswer('{"replyText":"Thanks!","confirmAppointment":"yes"}', "yes").value).not.toHaveProperty("confirmAppointment");
  });
});

describe("#4 access info", () => {
  it("one sentence, sent with every text: codes, keys and parking go on the booking with update_instructions, never a staff task", async () => {
    expect(SMS_ACCESS_INFO_INSTRUCTION).toBe("ACCESS INFO: access details the customer gives (entry, door or gate codes, keys, lockbox, alarm, parking) always go on their booking with update_instructions, never in a staff task.");
    const h = harness(answer, {});
    await h.generate(fixture("The gate code is 1234"));
    expect(h.runner.mock.calls[0][0].systemPrompt.split(SMS_ACCESS_INFO_INSTRUCTION)).toHaveLength(2);
  });
});

describe("#1 cleaner texts", () => {
  it("the cleaner section and the cleaner's jobs are sent only for a text from a cleaner", async () => {
    const cleaner = harness(answer, { cleanerToday }), customer = harness(answer, {});
    await cleaner.generate(fixture("What's the gate code at Fiona's?")); await customer.generate(fixture("What's the gate code?"));
    const sent = cleaner.runner.mock.calls[0][0], plain = customer.runner.mock.calls[0][0];
    expect(sent.systemPrompt).toContain(SMS_CLEANER_TEXT_INSTRUCTIONS);
    expect(JSON.parse(sent.userPrompt).context.bookingContext.cleanerToday).toEqual(cleanerToday);
    expect(plain.systemPrompt).not.toContain("CLEANER TEXT");
    expect(customer.onHandledWork).not.toHaveBeenCalled();
  });
  it("answered from the jobs (no task) → handed on as a cleaner text, reply unchanged", async () => {
    const h = harness(answer, { cleanerToday });
    expect((await h.generate(fixture("What's the gate code at Fiona's?"))).replyText).toBe(answer.replyText);
    expect(h.onHandledWork).toHaveBeenCalledTimes(1);
    expect(h.onHandledWork.mock.calls[0][0]).toEqual({ cleanerText: true, confirmAppointment: false, arrivedJobKey: null, staffTask: false });
    expect(h.onHandledWork.mock.calls[0][1]).toMatchObject({ providerMessageId: "msg-h1", sessionId: 7 });
  });
  it("\"I'm here\" with one of their jobs → the arrived job; a job that isn't theirs today is ignored", async () => {
    const here = harness({ ...answer, replyText: "Thanks! Letting Fiona know you're there.", cleanerArrivedJob: "leadflow:41" }, { cleanerToday });
    await here.generate(fixture("I'm here at Fiona's"));
    expect(here.onHandledWork.mock.calls[0][0]).toMatchObject({ cleanerText: true, arrivedJobKey: "leadflow:41" });
    const other = harness({ ...answer, cleanerArrivedJob: "leadflow:999" }, { cleanerToday });
    await other.generate(fixture("I'm here"));
    expect(other.onHandledWork.mock.calls[0][0]).toMatchObject({ arrivedJobKey: null });
    // A customer can't trigger it.
    const customer = harness({ ...answer, cleanerArrivedJob: "leadflow:41" }, {});
    await customer.generate(fixture("I'm here"));
    expect(customer.onHandledWork).not.toHaveBeenCalled();
  });
  it("info missing → Instinct's staff task stays a normal task (passed on as staffTask)", async () => {
    const h = harness({ ...answer, replyText: "Let me check and get back to you.",
      task: { title: "Cleaner needs the alarm code", items: [{ title: "Send Ana the alarm code", evidenceQuote: "alarm code?" }] } }, { cleanerToday });
    await h.generate(fixture("What's the alarm code?"));
    expect(h.onHandledWork.mock.calls[0][0]).toMatchObject({ cleanerText: true, staffTask: true });
  });
});

describe("#2 YES confirmations", () => {
  it("the confirmation section and the pending confirmation are sent only when we asked this number to confirm", async () => {
    const asked = harness(answer, { appointmentConfirmation: confirmation }), plain = harness(answer, {});
    await asked.generate(fixture("YES")); await plain.generate(fixture("YES"));
    expect(asked.runner.mock.calls[0][0].systemPrompt).toContain(SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS);
    expect(SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS).toContain("Thanks, you're confirmed for");
    expect(JSON.parse(asked.runner.mock.calls[0][0].userPrompt).context.bookingContext.appointmentConfirmation).toEqual(confirmation);
    expect(plain.runner.mock.calls[0][0].systemPrompt).not.toContain("APPOINTMENT CONFIRMATION");
  });
  it("YES → handed on to be recorded; ignored when no confirmation was shown or Instinct didn't confirm", async () => {
    const yes = harness({ ...answer, replyText: "Thanks, you're confirmed for tomorrow at 10:00 AM!", confirmAppointment: true }, { appointmentConfirmation: confirmation });
    expect((await yes.generate(fixture("YES"))).replyText).toBe("Thanks, you're confirmed for tomorrow at 10:00 AM!");
    expect(yes.onHandledWork.mock.calls[0][0]).toEqual({ cleanerText: false, confirmAppointment: true, arrivedJobKey: null, staffTask: false });
    const unasked = harness({ ...answer, confirmAppointment: true }, {});
    await unasked.generate(fixture("YES"));
    expect(unasked.onHandledWork).not.toHaveBeenCalled();
    const other = harness({ ...answer, confirmAppointment: false }, { appointmentConfirmation: confirmation });
    await other.generate(fixture("Can you come at 11 instead?"));
    expect(other.onHandledWork).not.toHaveBeenCalled();
  });
});

describe("records reader: the cleaner's jobs and the pending confirmation are read for texts only; a failed read never blocks the reply", () => {
  const binding = fixture("hi").context.binding as ClaudeCustomerSmsGenerationBinding;
  const db = { execute: async () => [[]] } as never;
  const readBookings = async () => ({ found: false, currentLocalDate: "2026-12-05" } as never);
  const read = (handled: Parameters<typeof createSmsCustomerRecordsReader>[6]) =>
    createSmsCustomerRecordsReader(db, readBookings, async () => [], async () => false, async () => null, undefined, handled)(binding);
  it("added when found, left out when not, left out (logged) when a read fails", async () => {
    const found = await read({ readCleanerToday: async () => cleanerToday, readConfirmation: async () => confirmation });
    expect(found.bookingContext).toMatchObject({ cleanerToday, appointmentConfirmation: confirmation });
    const none = await read({ readCleanerToday: async () => null, readConfirmation: async () => null });
    expect(none.bookingContext).not.toHaveProperty("cleanerToday");
    expect(none.bookingContext).not.toHaveProperty("appointmentConfirmation");
    const failed = await read({ readCleanerToday: async () => { throw new Error("down"); }, readConfirmation: async () => { throw new Error("down"); } });
    expect(failed.bookingContext).not.toHaveProperty("cleanerToday");
    expect(failed.unavailableRecords).toEqual([]);
    // Other users of the reader (calls) don't read them at all.
    expect((await read(undefined)).bookingContext).not.toHaveProperty("cleanerToday");
  });
});
