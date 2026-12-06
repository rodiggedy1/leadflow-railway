// AI phone calls get what texts already have (owner, 2026-12-06). Offline: no database, network or AI.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { callerInstinctFacts, handleCallCleanerArrived, handleCallConfirmAppointment, handleCallEtaRequest } from "./callInstinctParity";
import { CLAUDE_CUSTOMER_CALL_TASK_INSTRUCTIONS, createClaudeCustomerCallGenerator, type CustomerCallSource } from "./claudeCustomerCalls";
import { withCallBookingChanges } from "./callBookingChanges";
import { SMS_ACCESS_INFO_INSTRUCTION } from "./smsBookingQuoteGeneration";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");

describe("Madison during the call", () => {
  it("her instructions: today's arrival status, cleaners calling and confirmations, from lookupCustomer; the old ETA lines are gone", () => {
    const vapi = read("../vapiService.ts");
    expect(vapi).toContain("## Today's arrival status, cleaners calling, confirmations (from lookupCustomer)");
    expect(vapi).toContain("- If they ask where the team is, when they'll arrive, or whether they're coming or running late: follow \"Today's arrival status\" below.");
    expect(vapi).toContain("allowed, already_asked or not_possible: call requestEtaCall and say what its message tells you");
    expect(vapi).toContain("call markCleanerArrivedFromCall with that job's jobKey");
    expect(vapi).toContain("call recordCallConfirmation and say what it tells you");
    expect(vapi).not.toContain("etaInfo was returned: answer directly");
    // The prompt lines the booking-change switch replaces are all still there (booking lines unchanged).
    for (const line of ["Only use appointment details when hasUpcomingBooking=true and upcomingBooking is present.",
      "- If they want to reschedule: call rescheduleRequest (do NOT start a new booking flow).", "- If they want to cancel: call cancelRequest (do NOT start a new booking flow).",
      "- For reschedule/cancel/complaint: after calling the tool, say \"I've submitted your request and our team will call you back shortly to confirm.\""]) expect(vapi).toContain(line);
  });
  it("her tools: requestEtaCall now texts the team (no call to the cleaner); two new tools; the webhook routes them to the shared code", () => {
    const vapi = read("../vapiService.ts"), webhook = read("../vapiWebhook.ts");
    expect(vapi).not.toContain("This calls the cleaner and the customer will receive a text with the ETA shortly.");
    expect(vapi).toContain('name: "recordCallConfirmation"');
    expect(vapi).toContain('name: "markCleanerArrivedFromCall"');
    expect(webhook).not.toContain("handleRequestEtaCall(");
    expect(webhook).toContain("result = await handleCallEtaRequest({ callId: typeof callObj?.id === \"string\" ? callObj.id : \"\", callerPhone });");
    expect(webhook).toContain("result = await handleLookupCustomer({ phone: lcArgs.phone ?? callerPhone, callerPhone: callerPhone ?? null });");
  });
});

describe("only the caller's own number", () => {
  it("live facts only when the looked-up number is the caller's; never for our own lines or a missing number", async () => {
    const readArrival = vi.fn(async () => ({ askTeam: "allowed" })), readCleaner = vi.fn(async () => null), readConfirmation = vi.fn(async () => ({ day: "tomorrow" }));
    const deps = { db: {} as never, readArrival, readCleaner, readConfirmation };
    expect(await callerInstinctFacts({ phone: "(302) 555-0101", callerPhone: "+13025550101" }, deps)).toEqual({ todayArrival: { askTeam: "allowed" }, appointmentConfirmation: { day: "tomorrow" } });
    expect(readArrival).toHaveBeenCalledWith({}, "+13025550101");
    expect(await callerInstinctFacts({ phone: "+13025550102", callerPhone: "+13025550101" }, deps)).toEqual({});
    expect(await callerInstinctFacts({ phone: "+12028885362", callerPhone: "+12028885362" }, deps)).toEqual({});
    expect(await callerInstinctFacts({ phone: "", callerPhone: undefined }, deps)).toEqual({});
    // A reader that fails leaves only its own fact out.
    expect(await callerInstinctFacts({ phone: "+13025550101", callerPhone: "+13025550101" }, { ...deps, readArrival: async () => { throw new Error("down"); } }))
      .toEqual({ appointmentConfirmation: { day: "tomorrow" } });
  });
  it("no caller number → nothing is done, and Madison is told so", async () => {
    for (const result of [await handleCallEtaRequest({ callId: "c", callerPhone: "" }, { db: null }),
      await handleCallConfirmAppointment({ callId: "c", callerPhone: undefined }, { db: null }),
      await handleCallCleanerArrived({ callId: "c", callerPhone: null, jobKey: "leadflow:1" }, { db: null })]) expect(result.success).toBe(false);
  });
});

describe("after the call", () => {
  it("the texts' access-info sentence is added to the call task's booking-change instructions", async () => {
    const source: CustomerCallSource = { voiceCallId: 5, providerCallId: "call-x", sessionId: null, callerPhone: "+13025550111", callerName: "Rosa Prueba",
      receivedAt: 1, transcript: "AI: Hi\nUser: the gate code is 4321\nAI: Got it", customerTurns: ["the gate code is 4321"], recordingUrl: null, callbackTaskIds: [], callbackRequests: [] };
    const records = { openStaffTasks: [], unavailableRecords: [], bookingContext: { customerFound: true } };
    const runner = vi.fn(async (_options: { systemPrompt: string; userPrompt: string }) => ({ finalSmsText: JSON.stringify({ task: null }) }));
    await createClaudeCustomerCallGenerator({ runner: withCallBookingChanges(runner, records as never) })(source).catch(() => undefined);
    const prompt = runner.mock.calls[0][0].systemPrompt;
    expect(prompt).toContain(SMS_ACCESS_INFO_INSTRUCTION);
    expect(prompt.endsWith(CLAUDE_CUSTOMER_CALL_TASK_INSTRUCTIONS.split("\n").slice(-1)[0])).toBe(true);
  });
});
