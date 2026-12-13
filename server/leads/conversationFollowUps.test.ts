// Follow-ups in conversations: the rules (owner-approved 2026-12-13). Times are Eastern (EST = UTC-5 in December).
import { describe, expect, it } from "vitest";
import {
  decideNudge, inSendWindow, isAcknowledgment, nextSendTime, nudgeStage, silenceAnchor, stepTimes,
  type NudgeFacts, type NudgeRow,
} from "./conversationFollowUps";
import type { ThreadMessage } from "./conversationThread";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Eastern wall time on December `day`, 2026. */
const et = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour + 5, minute);
const us = (atMs: number, text: string): ThreadMessage => ({ from: "us", atMs, text, id: null });
const them = (atMs: number, text: string): ThreadMessage => ({ from: "customer", atMs, text, id: null });
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";

// Mon Dec 14: our intro 9:55, customer asks 10:00, we give the price 10:05, then silence.
const PRICE_CHAT = [us(et(14, 9, 55), "Hi Ana! Madison here. How many bedrooms?"), them(et(14, 10, 0), "3 bed 2 bath, how much?"), us(et(14, 10, 5), "It's $373 for a standard cleaning.")];
const ANCHOR = et(14, 10, 5);

function facts(extra: Partial<NudgeFacts> = {}): NudgeFacts {
  return { messages: PRICE_CHAT, isBooked: false, isLost: false, optedOut: false, paused: false, openFollowUp: false, rows: [], sinceMs: et(1, 0), ...extra };
}
const row = (planStartMs: number, step: string, status: string, at: number, reason: string | null = null): NudgeRow => ({ planStartMs, step, status, reason, at });

describe("send window: every day, 9 AM to 8 PM Eastern", () => {
  it("is open 9:00–19:59, Sundays included", () => {
    expect(inSendWindow(et(13, 9, 0))).toBe(true); // Sunday
    expect(inSendWindow(et(13, 19, 59))).toBe(true);
    expect(inSendWindow(et(13, 20, 0))).toBe(false);
    expect(inSendWindow(et(13, 8, 59))).toBe(false);
  });
  it("moves early times to 9 AM the same day and late times to 9 AM the next day", () => {
    expect(nextSendTime(et(14, 6, 30))).toBe(et(14, 9, 0));
    expect(nextSendTime(et(14, 21, 0))).toBe(et(15, 9, 0));
    expect(nextSendTime(et(14, 12, 0))).toBe(et(14, 12, 0));
  });
});

describe("timing by where the conversation stopped", () => {
  it("after a price: 2 hours, next morning, day 5", () => {
    expect(stepTimes("c1", "after_price", ANCHOR).plannedAt).toBe(et(14, 12, 5));
    expect(stepTimes("c2", "after_price", ANCHOR).plannedAt).toBe(et(15, 10, 0));
    expect(stepTimes("c3", "after_price", ANCHOR).plannedAt).toBe(et(18, 11, 0));
  });
  it("before a price and after a link: 1 hour, next morning, day 3", () => {
    for (const stage of ["before_price", "after_link"] as const) {
      expect(stepTimes("c1", stage, ANCHOR).plannedAt).toBe(et(14, 11, 5));
      expect(stepTimes("c2", stage, ANCHOR).plannedAt).toBe(et(15, 10, 0));
      expect(stepTimes("c3", stage, ANCHOR).plannedAt).toBe(et(16, 11, 0));
    }
  });
  it("an evening silence drops the 'in an hour' follow-up instead of sending it the next morning", () => {
    const evening = et(14, 19, 30);
    const times = stepTimes("c1", "after_link", evening);
    expect(times.plannedAt).toBe(et(15, 9, 0));
    expect(times.windowEnd).toBeLessThanOrEqual(times.plannedAt);
  });
  it("where the conversation stopped: link beats price beats neither", () => {
    expect(nudgeStage([us(1, "How many bedrooms?")])).toBe("before_price");
    expect(nudgeStage([us(1, "It's $180")])).toBe("after_price");
    expect(nudgeStage([us(1, "It's $180"), us(2, "Book here: https://book.example.test/book/mib-ana-1a2b3c")])).toBe("after_link");
  });
});

describe("the silence and acknowledgments", () => {
  it("starts at our first text after the customer's last real message", () => {
    expect(silenceAnchor(PRICE_CHAT)).toEqual({ anchorMs: ANCHOR });
    expect(silenceAnchor([...PRICE_CHAT, us(et(14, 12, 5), "Any questions?")])).toEqual({ anchorMs: ANCHOR });
  });
  it("an 'ok'/'thanks'/👍 does not start a new silence", () => {
    for (const ack of ["ok", "Thanks!", "👍", "Got it, thank you", "ok thx", "Sounds good"]) {
      expect(isAcknowledgment(ack)).toBe(true);
      expect(silenceAnchor([...PRICE_CHAT, them(et(14, 12, 30), ack), us(et(14, 12, 31), "You're welcome!")])).toEqual({ anchorMs: ANCHOR });
    }
    for (const real of ["ok what about deep cleaning?", "yes please book friday", "Can you do Saturday?", "no"]) expect(isAcknowledgment(real)).toBe(false);
  });
  it("a real reply starts a new silence; the customer writing last is not a silence", () => {
    const later = [...PRICE_CHAT, them(et(14, 13, 0), "What about deep cleaning?"), us(et(14, 13, 2), "Deep is $520.")];
    expect(silenceAnchor(later)).toEqual({ anchorMs: et(14, 13, 2) });
    expect(silenceAnchor([...PRICE_CHAT, them(et(14, 13, 0), "Can you do Friday?")])).toEqual({ anchorMs: null, reason: "waiting_on_us" });
  });
  it("a lead who never replied (only Thumbtack's notice) is left to the B1 texts", () => {
    expect(silenceAnchor([us(et(14, 9, 0), "Hi Ana!"), them(et(14, 9, 1), NOTICE)])).toEqual({ anchorMs: null, reason: "never_replied" });
    expect(silenceAnchor([them(et(14, 9, 0), "Hi I need a cleaning")])).toEqual({ anchorMs: null, reason: "no_text_from_us" });
  });
});

describe("the decision for one phone", () => {
  it("waits until the step is due, then writes follow-up 1", () => {
    expect(decideNudge(facts(), et(14, 11, 0))).toMatchObject({ action: "wait", reason: "not_due", step: "c1" });
    expect(decideNudge(facts(), et(14, 12, 10))).toEqual({ action: "write", step: "c1", anchorMs: ANCHOR, stage: "after_price", dueAtMs: et(14, 12, 5), checkIn: false });
  });
  it("continues with step 2 the next morning and step 3 on day 5, then stops", () => {
    const one = [row(ANCHOR, "c1", "sent", et(14, 12, 10))];
    expect(decideNudge(facts({ rows: one }), et(15, 10, 5))).toMatchObject({ action: "write", step: "c2" });
    const two = [...one, row(ANCHOR, "c2", "sent", et(15, 10, 5))];
    expect(decideNudge(facts({ rows: two }), et(18, 11, 5))).toMatchObject({ action: "write", step: "c3" });
    const three = [...two, row(ANCHOR, "c3", "sent", et(18, 11, 5))];
    expect(decideNudge(facts({ rows: three }), et(19, 11, 5))).toEqual({ action: "none", reason: "finished" });
  });
  it("no historical blast: a silence that started before the switch is never followed up", () => {
    expect(decideNudge(facts({ sinceMs: ANCHOR + MIN }), et(14, 12, 10))).toEqual({ action: "none", reason: "before_switch" });
  });
  it("booked, opted out (or STOP), lost: nothing", () => {
    expect(decideNudge(facts({ isBooked: true }), et(14, 12, 10))).toEqual({ action: "none", reason: "booked" });
    expect(decideNudge(facts({ optedOut: true }), et(14, 12, 10))).toEqual({ action: "none", reason: "opted_out" });
    expect(decideNudge(facts({ messages: [...PRICE_CHAT, them(et(14, 10, 6), "STOP"), us(et(14, 10, 7), "You're unsubscribed")] }), et(14, 12, 10))).toEqual({ action: "none", reason: "opted_out" });
    expect(decideNudge(facts({ isLost: true }), et(14, 12, 10))).toEqual({ action: "none", reason: "lost" });
  });
  it("handed to staff or 'won't help' ends the silence (also when only previewed)", () => {
    for (const [status, reason] of [["staff", "needs_staff"], ["stopped", "not_needed"], ["preview_staff", "needs_staff"], ["preview_stop", "not_needed"]]) {
      expect(decideNudge(facts({ rows: [row(ANCHOR, "c1", status, et(14, 12, 10), reason)] }), et(15, 10, 5))).toEqual({ action: "none", reason: "ended" });
    }
  });
  it("'I'll reach out when ready': no follow-up for 5 days, then one light check-in, then nothing more (owner, 2026-12-13)", () => {
    for (const status of ["waiting", "preview_wait"]) {
      const said = [row(ANCHOR, "c1", status, et(14, 12, 10), "customer_will_reach_out")];
      // The next morning's follow-up and the usual day-5 one don't happen: it waits 5 days from when they said it.
      expect(decideNudge(facts({ rows: said }), et(15, 10, 5))).toMatchObject({ action: "wait", reason: "not_due", step: "c3" });
      expect(decideNudge(facts({ rows: said }), et(18, 11, 5))).toMatchObject({ action: "wait", reason: "not_due", step: "c3" });
      expect(decideNudge(facts({ rows: said }), et(19, 12, 15))).toMatchObject({ action: "write", step: "c3", checkIn: true });
      // Missed by more than a day: skipped, not sent late.
      expect(decideNudge(facts({ rows: said }), et(20, 13, 0))).toMatchObject({ action: "skip", reason: "too_late", step: "c3" });
      // After the check-in: nothing more in this silence.
      expect(decideNudge(facts({ rows: [...said, row(ANCHOR, "c3", "sent", et(19, 12, 15))] }), et(21, 12, 0))).toEqual({ action: "none", reason: "finished" });
    }
  });
  it("if the customer writes again after 'I'll reach out', that is a new conversation with its own follow-ups", () => {
    const said = [row(ANCHOR, "c1", "waiting", et(14, 12, 10), "customer_will_reach_out")];
    const later = [...PRICE_CHAT, them(et(16, 15, 0), "Could you do Saturday?"), us(et(16, 15, 5), "Saturday works for a request, want me to set it up?")];
    expect(decideNudge(facts({ messages: later, rows: said }), et(16, 17, 10))).toMatchObject({ action: "write", step: "c1", checkIn: false });
  });
  it("an open follow-up date (staff or Instinct) skips the step; a pause waits", () => {
    expect(decideNudge(facts({ openFollowUp: true }), et(14, 12, 10))).toMatchObject({ action: "skip", reason: "follow_up_set", step: "c1" });
    expect(decideNudge(facts({ paused: true }), et(14, 12, 10))).toMatchObject({ action: "wait", reason: "paused" });
  });
  it("quiet hours wait; a step whose time passed is skipped as too late", () => {
    const late = [row(ANCHOR, "c1", "sent", et(14, 12, 10))];
    expect(decideNudge(facts({ rows: late }), et(15, 8, 0))).toMatchObject({ action: "wait", reason: "not_due" });
    // Step 2's window closes when step 3 is due (day 5).
    expect(decideNudge(facts({ rows: late }), et(18, 11, 1))).toMatchObject({ action: "skip", reason: "too_late", step: "c2" });
    // Link sent 6:45 PM: follow-up 1 is due 7:45 PM; at 8:01 PM it waits for the morning (and is dropped if still too late).
    const evening = [us(et(14, 18, 0), "Hi!"), them(et(14, 18, 30), "yes book me"), us(et(14, 18, 45), "Here you go: https://book.example.test/book/mib-ana-1a2b3c")];
    expect(decideNudge(facts({ messages: evening }), et(14, 20, 1))).toMatchObject({ action: "wait", reason: "quiet_hours" });
    expect(decideNudge(facts({ messages: evening }), et(15, 9, 0))).toMatchObject({ action: "skip", reason: "too_late", step: "c1" });
  });
  it("one automatic text a day (B1 texts included), at most 6 in 30 days, never within an hour of our last text", () => {
    const b1Today = [row(et(10, 9, 0), "t2", "sent", et(14, 11, 0))];
    expect(decideNudge(facts({ rows: b1Today }), et(14, 12, 10))).toMatchObject({ action: "wait", reason: "one_per_day" });
    const six = Array.from({ length: 6 }, (_, i) => row(et(1, 9, 0) + i, `t${i}`, "sent", et(2 + i, 12, 0)));
    expect(decideNudge(facts({ rows: six }), et(14, 12, 10))).toMatchObject({ action: "skip", reason: "30_day_limit" });
    const staffText = [...PRICE_CHAT, us(et(14, 11, 50), "Hi Ana, just checking in")];
    expect(decideNudge(facts({ messages: staffText }), et(14, 12, 10))).toMatchObject({ action: "wait", reason: "recent_text" });
  });
  it("a skipped row is not an automatic text for the daily limit", () => {
    const skippedToday = [row(et(10, 9, 0), "t2", "skipped", et(14, 11, 0), "replied")];
    expect(decideNudge(facts({ rows: skippedToday }), et(14, 12, 10))).toMatchObject({ action: "write" });
  });
  it("silences older than 10 days are left alone", () => {
    expect(decideNudge(facts(), ANCHOR + 11 * DAY)).toEqual({ action: "none", reason: "too_old" });
  });
});
