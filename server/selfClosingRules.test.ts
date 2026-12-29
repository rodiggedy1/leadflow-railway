// Self-closing cards (owner-approved 2026-12-29): what counts as proof, and what looks like proof but isn't. Invented data only.
import { describe, expect, it } from "vitest";
import { arrivalProof, callbackProof, clockOf, closedNote, extrasAsAsked, failedReplySteps, missedCallProof, movedAsAsked, readExtras, replyProof, windowMinutes,
  type BookedVisit, type ClosingCall, type TeamProgress } from "./selfClosingRules";

const at = (time: string, day = "2026-12-29") => Date.parse(`${day}T${time}:00-05:00`);
const now = at("15:00"), cardAt = at("09:00");
const team = (over: Partial<TeamProgress> = {}): TeamProgress => ({ jobDate: "2026-12-29", jobStatus: null, etaTimestamp: null, arrivedAt: null, onTheWayAt: null, ...over });
const call = (over: Partial<ClosingCall> = {}): ClosingCall => ({ callKey: "k", leadPhone: "3025550101", startedAtMs: at("10:00"), direction: "outgoing", outcome: "answered",
  durationSec: 120, result: null, agentName: "Dana Fictional", ...over } as ClosingCall);

describe("team cards", () => {
  it("closes when the team arrived, with the time", () => {
    for (const kind of ["noshow_alert", "possible_noshow", "post_start_overdue", "stale_eta", "eta_call_result"])
      expect(arrivalProof(kind, cardAt, team({ jobStatus: "in_progress", arrivedAt: at("09:12") }), now)).toBe("team arrived 9:12 AM");
    expect(closedNote("team arrived 9:12 AM")).toBe("Closed by LeadFlow: team arrived 9:12 AM");
  });
  it("on the way closes the no check-in cards, never a late ETA", () => {
    const onTheWay = team({ jobStatus: "on_the_way", onTheWayAt: at("09:05") });
    expect(arrivalProof("noshow_alert", cardAt, onTheWay, now)).toBe("team on the way since 9:05 AM");
    expect(arrivalProof("stale_eta", cardAt, onTheWay, now)).toBeNull();
  });
  it("a couldn't-get-an-ETA card needs an ETA or arrival", () => {
    expect(arrivalProof("eta_call_result", cardAt, team({ jobStatus: "on_the_way" }), now)).toBeNull();
    expect(arrivalProof("eta_call_result", cardAt, team({ jobStatus: "on_the_way", etaTimestamp: at("09:40") }), now)).toBe("team is on the way");
  });
  it("statuses LeadFlow sets by itself, running late, another day and other cards prove nothing", () => {
    for (const jobStatus of ["completed", "wrapping_up", "finishing_up", "running_late", "issue_at_property", null])
      expect(arrivalProof("noshow_alert", cardAt, team({ jobStatus }), now)).toBeNull();
    expect(arrivalProof("noshow_alert", cardAt, team({ jobDate: "2026-12-30", jobStatus: "in_progress", arrivedAt: at("09:12") }), now)).toBeNull();
    expect(arrivalProof("payment_declined", cardAt, team({ jobStatus: "in_progress" }), now)).toBeNull();
  });
});

describe("calls and texts", () => {
  it("a real conversation closes a callback and a missed call", () => {
    expect(callbackProof(cardAt, [call()], now)).toBe("Dana talked to them 10:00 AM");
    expect(missedCallProof(cardAt, [call({ direction: "incoming" })], null, now)).toBe("Dana talked to them 10:00 AM");
  });
  it("voicemail, no answer, a short call, an earlier call and Madison's calls don't", () => {
    for (const nope of [call({ outcome: "voicemail" as any }), call({ outcome: "no_answer" as any }), call({ result: "voicemail" as any }), call({ startedAtMs: at("08:00") }),
      call({ direction: "incoming", answeredByAi: true }), call({ direction: "incoming", agentName: null })])
      expect(callbackProof(cardAt, [nope], now)).toBeNull();
  });
  it("a real text closes a missed call, never a callback; an earlier text closes nothing", () => {
    expect(missedCallProof(cardAt, [], { at: at("09:30"), by: "Dana Fictional" }, now)).toBe("Dana texted them 9:30 AM");
    expect(missedCallProof(cardAt, [], { at: at("08:30"), by: "Dana Fictional" }, now)).toBeNull();
    expect(replyProof(cardAt, { at: at("09:30"), by: null }, now)).toBe("we replied 9:30 AM");
  });
  it("a proof from another day names the day", () => expect(clockOf(at("16:05", "2026-12-28"), now)).toBe("Dec 28, 4:05 PM"));
});

describe("reply didn't send steps", () => {
  const step = (id: string, title: string, completedBy: unknown = null) => ({ id, title, completedBy });
  const REVIEW = "Review the unanswered customer message and follow up";
  it("finds only LeadFlow's own steps, each with the moment a reply has to come after", () => {
    expect(failedReplySteps({ title: "Change the date", receivedAt: 5, items: [step("item-1", "Move the cleaning"), step("reply-failure-review", "Verify SMS acceptance before any manual follow-up")] }))
      .toEqual([{ id: "reply-failure-review", after: 5 }]);
    expect(failedReplySteps({ title: "Review customer message after reply failure", receivedAt: 7, items: [step("item-1", REVIEW)] })).toEqual([{ id: "item-1", after: 7 }]);
    expect(failedReplySteps({ title: "Other", receivedAt: 7, items: [step("review-0123456789-900-1", REVIEW), step("item-1", REVIEW), step("review-0123456789-901-1", "Call the team")] }))
      .toEqual([{ id: "review-0123456789-900-1", after: 900 }]);
  });
  it("a finished step is left alone", () => expect(failedReplySteps({ title: "x", receivedAt: 1, items: [step("reply-failure-review", "y", { id: "7" })] })).toEqual([]));
});

describe("My Home requests", () => {
  const visit = (over: Partial<BookedVisit> = {}): BookedVisit => ({ id: 1, date: "2027-01-05", time: "09:00", active: true, changedAt: 200, ...over });
  const ask = { originalDate: "2027-01-02", date: "2027-01-05", time: "Morning (8:00–11:00 AM)", requestedAt: 100 };
  it("reads the windows", () => {
    expect(windowMinutes("Morning (8:00–11:00 AM)")).toEqual({ from: 480, to: 660 });
    expect(windowMinutes("Midday (11:00 AM–2:00 PM)")).toEqual({ from: 660, to: 840 });
    expect(windowMinutes("Any time")).toBeNull();
  });
  it("closes only on the day and in the window they asked for", () => {
    expect(movedAsAsked(ask, [visit()])).toBe("the cleaning is now on Jan 5, as they asked");
    for (const nope of [visit({ date: "2027-01-06" }), visit({ time: "13:00" }), visit({ time: null }), visit({ active: false }), visit({ changedAt: 50 })])
      expect(movedAsAsked(ask, [nope])).toBeNull();
    expect(movedAsAsked(ask, [visit(), visit({ id: 2, date: "2027-01-02" })])).toBeNull();
  });
  it("extras: every one, in the number asked", () => {
    const asked = [{ id: "inside_fridge", label: "Inside fridge", quantity: 1 }, { id: "windows", label: "Windows", quantity: 3 }];
    const booked = readExtras([{ id: "inside_fridge", label: "Inside fridge", quantity: 1 }, { id: "windows", label: "Windows", quantity: 3 }]);
    expect(extrasAsAsked(asked, booked)).toBe("Inside fridge and Windows are on the booking");
    expect(extrasAsAsked(asked, readExtras('["inside_fridge","windows"]'))).toBeNull();
    expect(extrasAsAsked([asked[0]], readExtras('["inside_fridge"]'))).toBe("Inside fridge is on the booking");
    expect(extrasAsAsked([asked[0]], readExtras('["inside_oven"]'))).toBeNull();
    expect(extrasAsAsked([], booked)).toBeNull();
    expect(readExtras("not json")).toEqual([]);
  });
});
