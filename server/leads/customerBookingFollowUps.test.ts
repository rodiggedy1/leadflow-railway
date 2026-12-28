// Follow-ups for existing customers who asked to book (owner-approved 2026-12-27). Invented people and numbers only.
import { describe, expect, it } from "vitest";
import { easternToMs } from "./leadFollowUpRules";
import { decideNudge, type NudgeRow } from "./conversationFollowUps";
import type { ThreadMessage } from "./conversationThread";
import {
  CUSTOMER_STAGE_CODE, customerBookingSilence, isBookingRequest, isWaitingOnCustomer, waitingCardBody, waitingCardDue, WAITING_CARD_AFTER_MS, WAITING_CARD_STEP,
} from "./customerBookingFollowUps";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const us = (atMs: number, text: string): ThreadMessage => ({ from: "us", text, atMs } as ThreadMessage);
const them = (atMs: number, text: string): ThreadMessage => ({ from: "customer", text, atMs } as ThreadMessage);

/** Like the real thread: staff quoted a new property yesterday; today the customer asks to book; Instinct asks back. */
const quoted = [
  us(at(26, 15), "We can do the monthly cleaning at your new place for $200"),
  them(at(26, 15, 5), "Is that with the 10% discount?"),
  us(at(26, 15, 10), "Yes, that's already with the 10% discount"),
];
const askedToBook = [...quoted, them(at(27, 10), "Can I schedule a cleaning?"), us(at(27, 10, 1), "Is this for 12 Oak St? And what day and time would you like?")];

describe("which existing customers get follow-ups", () => {
  it("a booking request answered by our question that they never replied to", () => {
    expect(customerBookingSilence(askedToBook)).toEqual({ anchorMs: at(27, 10, 1), requestAtMs: at(27, 10) });
  });

  it("never after a closing line: 'have a nice day', 'you're all set', 'see you'", () => {
    for (const closing of ["Have a nice day!", "You're all set for Tuesday! Anything else I can help with?", "Great, see you Friday at 10?", "Your booking is confirmed. Enjoy your weekend"]) {
      const messages = [them(at(27, 10), "Can I book a cleaning for Friday?"), us(at(27, 10, 1), closing)];
      expect(customerBookingSilence(messages)).toEqual({ anchorMs: null, reason: "not_waiting_on_customer" });
    }
  });

  it("a statement that asks them nothing doesn't count either", () => {
    expect(customerBookingSilence([them(at(27, 10), "Can I book a cleaning?"), us(at(27, 10, 1), "Let me check with the office and get back to you.")]).reason).toBe("not_waiting_on_customer");
  });

  it("a booking link we sent counts as waiting on them", () => {
    expect(customerBookingSilence([them(at(27, 10), "I'd like to book again"), us(at(27, 10, 1), "Here you go: https://example.test/book/abcd1234")]).anchorMs).toBe(at(27, 10, 1));
  });

  it("only booking or rescheduling conversations, not other questions", () => {
    const messages = [them(at(27, 9), "What time is the team arriving today?"), us(at(27, 9, 1), "Around 10. Anything else?")];
    expect(customerBookingSilence(messages)).toEqual({ anchorMs: null, reason: "not_booking_request" });
  });

  it("the request can be earlier in the same exchange (2 days), not older", () => {
    const sameExchange = [them(at(27, 10), "Can I schedule a cleaning?"), us(at(27, 10, 1), "Sure! Is it for 12 Oak St?"), them(at(27, 10, 5), "No, the new place"), us(at(27, 10, 6), "What's the new address?")];
    expect(customerBookingSilence(sameExchange)).toEqual({ anchorMs: at(27, 10, 6), requestAtMs: at(27, 10) });
    const older = [them(at(22, 10), "Can I schedule a cleaning?"), us(at(22, 10, 1), "Which day?"), them(at(27, 10, 5), "Do you take checks?"), us(at(27, 10, 6), "We take cards. Anything else?")];
    expect(customerBookingSilence(older).reason).toBe("not_booking_request");
  });

  it("their reply means we're not waiting on them; a plain 'ok' doesn't", () => {
    expect(customerBookingSilence([...askedToBook, them(at(27, 11), "The new place, next Tuesday at 9")]).reason).toBe("waiting_on_us");
    expect(customerBookingSilence([...askedToBook, them(at(27, 11), "ok")])).toEqual({ anchorMs: at(27, 10, 1), requestAtMs: at(27, 10) });
  });

  it("after our first follow-up went out, a follow-up without a question keeps the silence going; a closing line ends it", () => {
    const followedUp = [...askedToBook, us(at(27, 11, 5), "Just let me know which day works and I'll get it set up for you.")];
    expect(customerBookingSilence(followedUp).reason).toBe("not_waiting_on_customer");
    expect(customerBookingSilence(followedUp, new Set([at(27, 10, 1)]))).toEqual({ anchorMs: at(27, 10, 1), requestAtMs: at(27, 10) });
    expect(customerBookingSilence([...followedUp, us(at(27, 12), "No problem, have a great day!")], new Set([at(27, 10, 1)])).reason).toBe("not_waiting_on_customer");
  });

  it("booking words", () => {
    for (const yes of ["Can I schedule a cleaning?", "I'd like to book", "Can we reschedule Friday?", "Do you have availability next week?", "We need a deep clean", "I want another cleaning", "Can you come out Monday?", "Can I move my cleaning to Thursday?"]) expect(isBookingRequest(yes)).toBe(true);
    for (const no of ["Thanks!", "The team did a great job", "What time is the team arriving?", "I changed my mind, I want to wait", "Please stop texting me"]) expect(isBookingRequest(no)).toBe(false);
  });

  it("waiting on them: a question or a link, never a closing line", () => {
    expect(isWaitingOnCustomer("What day works for you?")).toBe(true);
    expect(isWaitingOnCustomer("¿Qué día le funciona?")).toBe(true);
    expect(isWaitingOnCustomer("Have a great day!")).toBe(false);
    expect(isWaitingOnCustomer("You're booked! Anything else?")).toBe(false);
    expect(isWaitingOnCustomer("")).toBe(false);
  });
});

describe("the same rules and timing as lead follow-ups", () => {
  const base = { messages: askedToBook, isBooked: false, isLost: false, optedOut: false, paused: false, openFollowUp: false, rows: [] as NudgeRow[], sinceMs: at(20, 9), anchorMs: at(27, 10, 1), stageFromMs: at(27, 10) };

  it("first follow-up an hour later; a staff price from before the request doesn't change the timing", () => {
    expect(decideNudge(base, at(27, 10, 30))).toMatchObject({ action: "wait", reason: "not_due", step: "c1" });
    expect(decideNudge(base, at(27, 11, 5))).toMatchObject({ action: "write", step: "c1", stage: "before_price", anchorMs: at(27, 10, 1) });
  });

  it("stops when they booked after asking, opted out, or the switch came on after the silence", () => {
    expect(decideNudge({ ...base, isBooked: true }, at(27, 11, 5))).toEqual({ action: "none", reason: "booked" });
    expect(decideNudge({ ...base, optedOut: true }, at(27, 11, 5))).toEqual({ action: "none", reason: "opted_out" });
    expect(decideNudge({ ...base, sinceMs: at(27, 12) }, at(27, 13))).toEqual({ action: "none", reason: "before_switch" });
  });

  it("quiet hours, staff pause and one text a day still apply", () => {
    expect(decideNudge({ ...base, paused: true }, at(27, 11, 5))).toMatchObject({ action: "wait", reason: "paused" });
    expect(decideNudge(base, at(27, 21))).toMatchObject({ action: "skip", reason: "too_late" });
    const sentToday: NudgeRow = { planStartMs: at(27, 10, 1), step: "c1", status: "sent", reason: null, at: at(27, 11, 5) };
    expect(decideNudge({ ...base, rows: [sentToday] }, at(27, 18))).toMatchObject({ action: "wait", step: "c2" });
  });

  it("customer rows are marked in the log (fits the 8-character column)", () => {
    for (const code of Object.values(CUSTOMER_STAGE_CODE)) expect(code.length).toBeLessThanOrEqual(8);
  });
});

describe("the Waiting on customer card", () => {
  const anchor = at(27, 10, 1);
  const row = (step: string, status: string, atMs: number): NudgeRow => ({ planStartMs: anchor, step, status, reason: null, at: atMs });
  const three = [row("c1", "sent", at(27, 11, 5)), row("c2", "sent", at(28, 10)), row("c3", "sent", at(29, 11))];

  it("a day after the last of the three follow-ups", () => {
    expect(waitingCardDue(three, anchor, at(29, 11) + WAITING_CARD_AFTER_MS - MIN)).toBe(false);
    expect(waitingCardDue(three, anchor, at(29, 11) + WAITING_CARD_AFTER_MS)).toBe(true);
  });

  it("only once, and not before all three, or when the AI handed it over or stopped", () => {
    expect(waitingCardDue([...three, row(WAITING_CARD_STEP, "card", at(30, 11))], anchor, at(31, 12))).toBe(false);
    expect(waitingCardDue(three.slice(0, 2), anchor, at(31, 12))).toBe(false);
    expect(waitingCardDue([three[0], three[1], row("c3", "stopped", at(29, 11))], anchor, at(31, 12))).toBe(false);
    expect(waitingCardDue([three[0], three[1], row("c3", "staff", at(29, 11))], anchor, at(31, 12))).toBe(false);
  });

  it("previewed follow-ups count, so Preview lists the card it would post", () => {
    expect(waitingCardDue(three.map(r => ({ ...r, status: "preview" })), anchor, at(31, 12))).toBe(true);
  });

  it("the card says who, when they asked, and what we last texted", () => {
    const body = waitingCardBody({ name: "Jamie Rivera", phone: "2155550101", requestAtMs: anchor, followUpsSent: 3, lastText: "Hi Jamie, which day works for the new place?", staffReason: null });
    expect(body.split("\n")[0]).toBe("⏳ Waiting on customer — Jamie Rivera");
    expect(body).toContain("Asked to book on Sun 12/27.");
    expect(body).toContain("No reply to 3 follow-ups.");
    expect(body).toContain('"Hi Jamie, which day works for the new place?"');
    expect(waitingCardBody({ name: null, phone: "2155550101", requestAtMs: anchor, followUpsSent: 1, lastText: null, staffReason: "We promised to confirm the price." }))
      .toBe("⏳ Waiting on customer — …0101\nAsked to book on Sun 12/27.\nNeeds a person: We promised to confirm the price.");
  });
});

void DAY;
