// Can't make it, no new date (owner, 2026-12-16): Instinct no longer only asks for a date. It takes that cleaning off the
// schedule (one-time: cancelled; recurring: that one skipped), staff get a task to rebook, and the customer is told; within
// 24 hours a possible late-cancellation fee is mentioned, and the change still goes ahead. Offline, no AI calls.
import { describe, expect, it } from "vitest";
import { SMS_HISTORY_AND_RECORDS_INSTRUCTIONS } from "./smsBookingQuoteGeneration";
import { mayMeanStoppingService } from "./claudeBookingActions";

describe("can't make it, no new date", () => {
  it("the instructions take the cleaning off the schedule and add a rebook task instead of only asking for a date", () => {
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).not.toContain("gives no new date, ask for it in replyText and omit bookingAction");
    for (const phrase of [
      "If the customer can't make an upcoming cleaning or wants to move it but gives no new date, propose cancel_visit for it (a recurring one is skipped)",
      'then a second task item without bookingAction: "Ask the customer for a new date and rebook"',
      "in replyText say it's coming off the schedule and to text a new date when ready",
      "With a new date but no time, propose it with newTime null (the visit keeps its current time).",
    ]) expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain(phrase);
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("in replyText say it's coming off the schedule and to text a new date when ready.");
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).not.toContain("late-cancellation fee"); // owner 2026-12-24: never mention fees
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.split("can't make an upcoming cleaning")).toHaveLength(2);
  });

  it("the stop-all-cleanings rule is unchanged: still asked about, never cancelled on a 'can't make it'", () => {
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("If what they say could mean stopping their service altogether");
    // Ordinary "can't make it" texts are not read as stopping service, so the change goes ahead.
    for (const text of ["I'm sorry I will have to reschedule for another day. The apartment is not fully empty.",
      "I will let you know when", "Can't make it tomorrow, something came up", "We need to move Friday's cleaning, not sure when yet"]) expect(mayMeanStoppingService(text)).toBe(false);
    // Words that could mean stopping everything still stop the automatic change.
    for (const text of ["We don't need you anymore", "Please cancel all my cleanings"]) expect(mayMeanStoppingService(text)).toBe(true);
  });
});
