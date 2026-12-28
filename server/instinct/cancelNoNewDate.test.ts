// Can't make it, no new date (owner, 2026-12-16; changed 2026-12-28: "do it first and then ask, don't leave it there and
// then ask"). Instinct never asks for a date first. A recurring cleaning: that one is skipped at once, no rebook task, and the
// reply names the next scheduled cleaning. A one-time cleaning: cancelled, the customer asked to text a new date, and staff
// get a task to rebook. Stop-service words still block the automatic change. Offline, no AI calls.
import { describe, expect, it } from "vitest";
import { SMS_HISTORY_AND_RECORDS_INSTRUCTIONS } from "./smsBookingQuoteGeneration";
import { mayMeanStoppingService } from "./claudeBookingActions";

describe("can't make it, no new date", () => {
  it("a recurring cleaning is skipped straight away (no date asked first, no rebook task) and the next cleaning is named", () => {
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).not.toContain("gives no new date, ask for it in replyText and omit bookingAction");
    for (const phrase of [
      `If the customer can't make an upcoming cleaning or wants to move it but gives no new date ("out of town", "away", "won't be home", "can't make it", "move it"), never ask for a date first: make the change now.`,
      "A recurring cleaning: propose cancel_visit for it (only that one is skipped; the regular schedule continues), with no rebook task;",
      "in replyText say that cleaning is skipped and name their next scheduled cleaning after it from bookingContext.scheduledVisits (if none is listed, say their regular schedule continues)",
      `e.g. "No problem, your August 5 cleaning is skipped. Your next cleaning is Tuesday, August 19. If you'd like one sooner, just text us a day."`,
    ]) expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain(phrase);
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).not.toContain("(a recurring one is skipped), then a second task item");
  });

  it("a one-time cleaning stays as before: cancelled, the customer asked for a new date, a staff task to rebook", () => {
    for (const phrase of [
      'A one-time cleaning: propose cancel_visit for it, then a second task item without bookingAction: "Ask the customer for a new date and rebook"',
      "in replyText say it's coming off the schedule and to text a new date when ready.",
      "With a new date but no time, propose it with newTime null (the visit keeps its current time).",
    ]) expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain(phrase);
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).not.toContain("late-cancellation fee"); // owner 2026-12-24: never mention fees
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS.split("can't make an upcoming cleaning")).toHaveLength(2);
  });

  it("the stop-all-cleanings rule is unchanged: still asked about, never cancelled on a 'can't make it'", () => {
    expect(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS).toContain("If what they say could mean stopping their service altogether");
    // Ordinary "can't make it" texts are not read as stopping service, so the change goes ahead.
    for (const text of ["I'm sorry I will have to reschedule for another day. The apartment is not fully empty.",
      "I will let you know when", "Can't make it tomorrow, something came up", "We need to move Friday's cleaning, not sure when yet",
      "Move my booking for August 5th, I'm out of town"]) expect(mayMeanStoppingService(text)).toBe(false);
    // Words that could mean stopping everything still stop the automatic change.
    for (const text of ["We don't need you anymore", "Please cancel all my cleanings"]) expect(mayMeanStoppingService(text)).toBe(true);
  });
});
