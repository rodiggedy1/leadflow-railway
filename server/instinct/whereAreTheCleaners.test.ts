// "Where are the cleaners?" (gap #5, owner-approved 2026-12-05). Offline, invented data only, nothing is sent.
// Today's live arrival status, the relative-time reader, the askTeamForEta answer field and when the ETA ask may start.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { createSmsBookingQuoteReplyGenerator, SMS_TODAY_ARRIVAL_INSTRUCTIONS } from "./smsBookingQuoteGeneration";
import { createSmsCustomerRecordsReader } from "./smsCustomerRecords";
import { fromStructuredAnswer, SMS_ANSWER_SCHEMA } from "./structuredAnswer";
import { readInstinctAnswer } from "./lenientReply";
import { projectTodayArrival, type FieldJobRow, type PortalVisitRow } from "./todayArrivalStatus";
import { relativeArrival } from "./etaRelay";

// 2026-12-05 is a Saturday in December: Eastern = UTC-5. Cleaning at 10:00 AM ET = 15:00Z.
const at = (et: string) => Date.parse(`2026-12-05T${et}:00-05:00`);
const START = new Date(at("10:00")).toISOString();
const visit = (over: Partial<PortalVisitRow> = {}): PortalVisitRow => ({ id: 1, launch27BookingId: null, serviceDateTime: START, teamName: "Team Ana",
  bookingStatus: "assigned", missingFromSourceAt: null, progressStatus: null, progressEtaTimestamp: null, progressEtaTimeStr: null, arrivedAt: null,
  startedAt: null, progressUpdatedAt: null, ...over });
const job = (over: Partial<FieldJobRow> = {}): FieldJobRow => ({ id: 50, bookingId: null, serviceDateTime: START, cleanerName: "Ana Example", teamName: "Team Ana",
  customerName: "Fiona Fictional", bookingStatus: "assigned", jobStatus: null, etaTimestamp: null, etaTimeStr: null, etaSource: null, etaVerifiedAt: null,
  delayMinutes: null, updatedAt: new Date(at("07:00")), completedAt: null, cleanerPhone: "+13025550111", ...over });
const project = (nowEt: string, visits: PortalVisitRow[], jobs: FieldJobRow[], asks: Array<{ id: number; jobId: number; status: string; createdAt: unknown }> = []) =>
  projectTodayArrival({ nowMs: at(nowEt), visits, jobs, asks });

describe("today's arrival status (facts only, Eastern times)", () => {
  it("no cleaning today: nothing to tell Instinct", () => {
    expect(project("09:30", [], [])).toMatchObject({ arrival: null, askTarget: null, reason: "no cleaning today" });
  });
  it("on the way in the cleaner app with a time still ahead: the time, its source, and no ask", () => {
    const r = project("09:40", [visit({ progressStatus: "on_the_way", progressEtaTimestamp: at("10:05"), progressEtaTimeStr: "10:05 AM", progressUpdatedAt: new Date(at("09:35")) })], [job()]);
    expect(r.arrival).toEqual({ currentTime: "9:40 AM", askTeam: "not_needed", cleanings: [{ scheduledTime: "10:00 AM", team: "Team Ana", status: "on_the_way",
      expectedArrival: "10:05 AM", expectedArrivalFrom: "cleaner app", updatedAt: "9:35 AM" }] });
    expect(r.askTarget).toBeNull();
  });
  it("an ETA that passed more than 10 minutes ago with no arrival is NOT an update; the team may be asked", () => {
    const r = project("10:20", [visit({ progressStatus: "on_the_way", progressEtaTimestamp: at("10:05"), progressEtaTimeStr: "10:05 AM", progressUpdatedAt: new Date(at("09:35")) })], [job()]);
    expect(r.arrival?.cleanings[0]).toEqual({ scheduledTime: "10:00 AM", team: "Team Ana", status: "no_update", earlierEtaPassed: "10:05 AM" });
    expect(r.arrival?.askTeam).toBe("allowed");
    expect(r.askTarget).toEqual({ cleanerJobId: 50, cleanerPhone: "+13025550111", cleanerName: "Ana Example", customerName: "Fiona Fictional" });
  });
  it("an ETA a few minutes past (within 10) still counts", () => {
    const r = project("10:10", [visit({ progressStatus: "on_the_way", progressEtaTimestamp: at("10:05"), progressUpdatedAt: new Date(at("09:35")) })], [job()]);
    expect(r.arrival?.cleanings[0]).toMatchObject({ status: "on_the_way", expectedArrival: "10:05 AM" });
  });
  it("arrived and cleaning: the most advanced status wins, with times", () => {
    const arrived = project("10:15", [visit({ progressStatus: "arrived", arrivedAt: new Date(at("10:02")), progressEtaTimestamp: at("09:50") })], [job({ jobStatus: "on_the_way" })]);
    expect(arrived.arrival?.cleanings[0]).toEqual({ scheduledTime: "10:00 AM", team: "Team Ana", status: "arrived", arrivedAt: "10:02 AM" });
    expect(arrived.arrival?.askTeam).toBe("not_needed");
    const started = project("11:00", [visit({ progressStatus: "in_progress", arrivedAt: new Date(at("10:02")), startedAt: new Date(at("10:06")) })], [job()]);
    expect(started.arrival?.cleanings[0]).toMatchObject({ status: "cleaning_in_progress", arrivedAt: "10:02 AM", startedAt: "10:06 AM" });
    expect(project("13:00", [], [job({ completedAt: new Date(at("12:40")), jobStatus: "completed" })]).arrival?.cleanings[0].status).toBe("finished");
  });
  it("Madison's ETA call result (newer than the app) is used, labelled as the call", () => {
    const r = project("09:35", [visit({ progressStatus: "on_the_way", progressEtaTimestamp: at("10:00"), progressUpdatedAt: new Date(at("09:00")) })],
      [job({ etaTimestamp: at("10:20"), etaTimeStr: "10:20", etaSource: "eta_call", etaVerifiedAt: new Date(at("09:31")) })]);
    expect(r.arrival?.cleanings[0]).toMatchObject({ status: "on_the_way", expectedArrival: "10:20 AM", expectedArrivalFrom: "call with the cleaner", updatedAt: "9:31 AM" });
  });
  it("a time from the call with no on-the-way status says only that a time was given", () => {
    const r = project("09:35", [], [job({ etaTimestamp: at("10:20"), etaTimeStr: "10:20", etaSource: "eta_call", etaVerifiedAt: new Date(at("09:31")) })]);
    expect(r.arrival?.cleanings[0]).toMatchObject({ status: "arrival_time_given", expectedArrival: "10:20 AM", expectedArrivalFrom: "call with the cleaner" });
  });
  it("a running-late text: running late with the minutes, and its time when given", () => {
    const r = project("10:05", [visit()], [job({ jobStatus: "running_late", delayMinutes: 20, etaTimestamp: at("10:20"), updatedAt: new Date(at("09:55")) })]);
    expect(r.arrival?.cleanings[0]).toMatchObject({ status: "running_late", runningLateBy: "20 minutes", expectedArrival: "10:20 AM", expectedArrivalFrom: "cleaner's text" });
    const old = project("11:00", [visit()], [job({ jobStatus: "running_late", delayMinutes: 20, updatedAt: new Date(at("09:55")) })]);
    expect(old.arrival?.cleanings[0].status).toBe("no_update"); // 10:20 + 10 min has passed
  });
  it("an issue at the property is reported as such (Instinct hands it to staff)", () => {
    expect(project("10:30", [], [job({ jobStatus: "issue_at_property" })]).arrival?.cleanings[0].status).toBe("issue_reported");
  });
  it("too early: more than an hour before the start the team is not asked", () => {
    const r = project("08:30", [visit()], [job()]);
    expect(r.arrival?.askTeam).toBe("too_early");
    expect(r.askTarget).toBeNull();
    expect(project("09:00", [visit()], [job()]).arrival?.askTeam).toBe("allowed");
  });
  it("asked before: already_asked (an open ask shows when it was made), with the team to text again", () => {
    const open = project("10:20", [visit()], [job()], [{ id: 9, jobId: 50, status: "waiting", createdAt: new Date(at("10:12")) }]);
    expect(open.arrival?.askTeam).toBe("already_asked");
    expect(open.arrival?.cleanings[0].teamAskedAt).toBe("10:12 AM");
    expect(open.askTarget).toEqual({ cleanerJobId: 50, cleanerPhone: "+13025550111", cleanerName: "Ana Example", customerName: "Fiona Fictional" });
    const done = project("10:40", [visit()], [job()], [{ id: 9, jobId: 50, status: "completed", createdAt: new Date(at("10:12")) }]);
    expect(done.arrival?.askTeam).toBe("already_asked");
    expect(done.arrival?.cleanings[0].teamAskedAt).toBeUndefined();
    expect(done.askTarget?.cleanerJobId).toBe(50);
    const noPhone = project("10:20", [visit()], [job({ cleanerPhone: null })], [{ id: 9, jobId: 50, status: "waiting", createdAt: new Date(at("10:12")) }]);
    expect([noPhone.arrival?.askTeam, noPhone.askTarget]).toEqual(["already_asked", null]);
  });
  it("no cleaner phone on file, or two cleanings today: staff handle it", () => {
    expect(project("10:20", [visit()], [job({ cleanerPhone: null })]).arrival?.askTeam).toBe("not_possible");
    const two = project("10:20", [visit(), visit({ id: 2, serviceDateTime: new Date(at("14:00")).toISOString() })],
      [job(), job({ id: 51, serviceDateTime: new Date(at("14:00")).toISOString() })]);
    expect(two.arrival?.cleanings).toHaveLength(2);
    expect(two.arrival?.askTeam).toBe("not_possible");
    expect(two.askTarget).toBeNull();
  });
  it("the LeadFlow visit and the field job for the same cleaning are one cleaning (Launch27 booking or start time)", () => {
    const r = project("10:20", [visit({ launch27BookingId: 777, serviceDateTime: null })], [job({ bookingId: 777 }), job({ id: 52, bookingStatus: "cancelled" })]);
    expect(r.arrival?.cleanings).toHaveLength(1);
    expect(r.jobs).toEqual([{ cleanerJobId: 50, status: "no_update" }]);
  });
  it("cancelled, rescheduled and missing-from-source visits are left out", () => {
    expect(project("10:20", [visit({ bookingStatus: "cancelled" }), visit({ id: 3, bookingStatus: "rescheduled" }),
      visit({ id: 4, missingFromSourceAt: new Date() })], []).arrival).toBeNull();
  });
  it("one real 4:30 PM booking plus cancelled, skipped and missing-from-Launch27 visits (and their leftover field jobs) is ONE cleaning", () => {
    const at430 = new Date(at("16:30")).toISOString(), at11 = new Date(at("11:00")).toISOString();
    const visits = [visit({ id: 10, serviceDateTime: at430 }), visit({ id: 11, serviceDateTime: at11, bookingStatus: "cancelled" }),
      visit({ id: 12, serviceDateTime: at11, bookingStatus: "skipped" }), visit({ id: 13, serviceDateTime: at11, bookingStatus: "missing_from_launch27" })];
    // Field jobs fed from LeadFlow visits carry the visit's ID as a negative booking ID; the old rows still say "assigned".
    const jobs = [job({ id: 60, bookingId: -10, serviceDateTime: at430 }), job({ id: 61, bookingId: -11, serviceDateTime: at11 }),
      job({ id: 62, bookingId: -12, serviceDateTime: at11 }), job({ id: 63, bookingId: -99, serviceDateTime: at11 })];
    const early = project("14:08", visits, jobs);
    expect(early.arrival?.cleanings).toHaveLength(1);
    expect(early.arrival?.askTeam).toBe("too_early");
    expect(early.askTarget).toBeNull();
    const due = project("16:40", visits, jobs);
    expect(due.arrival?.askTeam).toBe("allowed");
    expect(due.askTarget).toMatchObject({ cleanerJobId: 60, cleanerPhone: "+13025550111" });
    expect(due.trace).toContain("3 leftover field job(s) ignored");
  });
  it("a LeadFlow visit pairs with its own field job even when the start times differ", () => {
    const r = project("10:20", [visit({ id: 20 })], [job({ id: 70, bookingId: -20, serviceDateTime: new Date(at("10:30")).toISOString() })]);
    expect(r.arrival?.cleanings).toHaveLength(1);
    expect(r.askTarget?.cleanerJobId).toBe(70);
  });
  it("says why the team can't be asked (for the log only)", () => {
    expect(project("10:20", [visit()], [job({ cleanerPhone: null })]).reason).toBe("the team has no phone number");
    expect(project("10:20", [visit()], []).reason).toMatch(/no field job/);
    expect(project("10:20", [visit()], [job()]).trace).toBe("10:00 AM visit #1 assigned, field job #50 assigned, team phone yes, no_update");
  });
});

describe("relative arrival time from the cleaner's text", () => {
  const now = at("10:02");
  it.each([
    ["in 20 minutes", "10:25 AM"], ["20 min", "10:25 AM"], ["15-20 mins away", "10:25 AM"], ["about 10 to 15 minutes", "10:20 AM"],
    ["half an hour", "10:35 AM"], ["an hour", "11:05 AM"], ["1 hour and a half", "11:35 AM"], ["2 hours", "12:05 PM"],
  ])("%s → %s (rounded up to 5 minutes, the later number of a range)", (text, expected) => {
    expect(relativeArrival(text, now)).toBe(expected);
  });
  it.each(["10:30", "at 10:30 please", "11am", "around 11 a.m.", "on my way", "", "999 minutes", "ok"])("no relative time in %j", text => {
    expect(relativeArrival(text, now)).toBeNull();
  });
});

describe("askTeamForEta in Instinct's answer", () => {
  it("is a required boolean in the enforced shape (still within the API limits)", () => {
    expect(SMS_ANSWER_SCHEMA.properties).toHaveProperty("askTeamForEta", expect.objectContaining({ type: "boolean" }));
    expect(SMS_ANSWER_SCHEMA.required).toContain("askTeamForEta");
  });
  const enforced = (ask: boolean | undefined) => JSON.stringify({ replyText: "Checking with the team now!", task: null, bookingQuote: null,
    quotePresentationLanguage: "none", qualityComplaint: null, ...(ask === undefined ? {} : { askTeamForEta: ask }) });
  it("true is passed on; false or missing (the earlier shape) is not", () => {
    expect(fromStructuredAnswer(enforced(true), "where are they?")?.value.askTeamForEta).toBe(true);
    expect(fromStructuredAnswer(enforced(false), "where are they?")?.value).not.toHaveProperty("askTeamForEta");
    expect(fromStructuredAnswer(enforced(undefined), "where are they?")?.value).not.toHaveProperty("askTeamForEta");
    expect(readInstinctAnswer('{"replyText":"Checking!","askTeamForEta":true}', "where are they?").value.askTeamForEta).toBe(true);
    expect(readInstinctAnswer('{"replyText":"Checking!","askTeamForEta":"yes"}', "where are they?").value).not.toHaveProperty("askTeamForEta");
  });
});

const NOW = at("10:20");
function fixture(text = "Hi, where are the cleaners? They were supposed to be here at 10"): ClaudeCustomerReplyInput {
  const originalConversation = [{ role: "customer", content: text, opMsgId: "msg-eta1", direction: "incoming" }];
  const binding: ClaudeCustomerSmsGenerationBinding = { sessionId: 7, providerMessageId: "msg-eta1", fromPhone: "+13025550188",
    receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550999", inboundText: text, createdAt: NOW - 1, receivedAt: NOW,
    customerName: "Fiona Fictional", historyHash: createHash("sha256").update(JSON.stringify(originalConversation)).digest("hex") };
  return { incomingMessage: text, context: { binding, contact: { sessionId: "7", displayName: binding.customerName, phone: binding.fromPhone },
    originalConversation, receivingPhoneNumberId: binding.receivingPhoneNumberId, receivingPhoneNumber: binding.receivingPhoneNumber, bookingContext: null },
  protectedIds: [binding.providerMessageId, binding.receivingPhoneNumberId] };
}
const answer = { replyText: "So sorry for the wait! I'm checking with the team now and will text you as soon as I hear back.", task: null,
  bookingQuote: null, quotePresentationLanguage: null };
function harness(output: unknown, todayArrival: Record<string, unknown> | null) {
  const runner = vi.fn(async (_options: InitialLeadDraftOptions) => ({ finalSmsText: JSON.stringify(output) }));
  const onEtaRequest = vi.fn();
  const generate = createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner, onEtaRequest,
    smsBookingQuote: { readState: async () => null },
    readCustomerRecords: async () => ({ openStaffTasks: [], unavailableRecords: [],
      bookingContext: { customerFound: true, currentLocalDate: "2026-12-05", ...(todayArrival ? { todayArrival } : {}) } }) });
  return { runner, onEtaRequest, generate };
}
const allowed = { currentTime: "10:20 AM", askTeam: "allowed", cleanings: [{ scheduledTime: "10:00 AM", status: "no_update" }] };
let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("Instinct's reply with today's status", () => {
  it("the arrival instructions and status are sent only when there is a cleaning today", async () => {
    const withToday = harness(answer, allowed), without = harness(answer, null);
    await withToday.generate(fixture()); await without.generate(fixture());
    const sent = withToday.runner.mock.calls[0][0], plain = without.runner.mock.calls[0][0];
    expect(sent.systemPrompt).toContain(SMS_TODAY_ARRIVAL_INSTRUCTIONS);
    expect(JSON.parse(sent.userPrompt).context.bookingContext.todayArrival).toEqual(allowed);
    expect(plain.systemPrompt).not.toContain("TODAY'S ARRIVAL STATUS");
  });
  it("asking the team starts only when Instinct asks AND today's status allows it (first ask or asked again); the reply is unchanged either way", async () => {
    for (const askTeam of ["allowed", "already_asked"]) {
      const asked = harness({ ...answer, askTeamForEta: true }, { ...allowed, askTeam });
      const plan = await asked.generate(fixture());
      expect(plan.replyText).toBe(answer.replyText);
      expect(asked.onEtaRequest, askTeam).toHaveBeenCalledTimes(1);
      expect(asked.onEtaRequest.mock.calls[0][0]).toMatchObject({ providerMessageId: "msg-eta1", sessionId: 7 });
    }
    expect(SMS_TODAY_ARRIVAL_INSTRUCTIONS).toContain("already_asked (teamAskedAt shown): set askTeamForEta to true and say you've asked the team again");
    for (const askTeam of ["too_early", "not_needed", "not_possible"]) {
      const blocked = harness({ ...answer, askTeamForEta: true }, { ...allowed, askTeam });
      expect((await blocked.generate(fixture())).replyText).toBe(answer.replyText);
      expect(blocked.onEtaRequest, askTeam).not.toHaveBeenCalled();
    }
    const noCleaning = harness({ ...answer, askTeamForEta: true }, null);
    await noCleaning.generate(fixture());
    expect(noCleaning.onEtaRequest).not.toHaveBeenCalled();
    const notAsked = harness({ ...answer, askTeamForEta: false }, allowed);
    await notAsked.generate(fixture());
    expect(notAsked.onEtaRequest).not.toHaveBeenCalled();
  });
});

describe("customer records: today's status is read for texts only, and a failed read never blocks the reply", () => {
  const binding = fixture().context.binding as ClaudeCustomerSmsGenerationBinding;
  const db = { execute: async () => [[]] } as never;
  const readBookings = async () => ({ found: true, currentLocalDate: "2026-12-05" } as never);
  it("added when given; left out when there's no cleaning today; left out (logged) when the read fails", async () => {
    const read = (readArrival: any) => createSmsCustomerRecordsReader(db, readBookings, async () => [], async () => false, async () => null, readArrival)(binding);
    expect((await read(async () => allowed)).bookingContext?.todayArrival).toEqual(allowed);
    expect((await read(async () => null)).bookingContext).not.toHaveProperty("todayArrival");
    const failed = await read(async () => { throw new Error("down"); });
    expect(failed.bookingContext).not.toHaveProperty("todayArrival");
    expect(failed.unavailableRecords).toEqual([]);
    // Other users of the reader (calls, the customer card) don't read it at all.
    const other = await createSmsCustomerRecordsReader(db, readBookings, async () => [], async () => false, async () => null)(binding);
    expect(other.bookingContext).not.toHaveProperty("todayArrival");
  });
});
