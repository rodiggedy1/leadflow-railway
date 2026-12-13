// Lead review (read-only report): where each lead stopped, link and reply facts, masking, and the report text.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLeadReview, firstLinkMessage, maskForReport, reviewLead, type ReviewLeadInput } from "./leadReview";
import type { StoredAttempt } from "./leadCallStore";

const NOW = Date.UTC(2026, 11, 13, 18, 0);
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const T0 = NOW - 3 * DAY;

function lead(extra: Partial<ReviewLeadInput> = {}): ReviewLeadInput {
  return {
    key: "6105550101", name: "Ana Test", source: "form", phoneKey: "6105550101", createdAtMs: T0, stage: "QUOTE_SENT",
    isBooked: false, optedOut: false, lostReason: null, quotedPrice: null, serviceType: "Standard", bedrooms: "2", bathrooms: "1",
    returning: false, messages: [], calls: [], autoTexts: [], linkRecords: [], bookingAtMs: null, followUp: null, ...extra,
  };
}
const us = (atMs: number, text: string) => ({ from: "us" as const, atMs, text });
const them = (atMs: number, text: string) => ({ from: "customer" as const, atMs, text });
function call(atMs: number, extra: Partial<StoredAttempt> = {}): StoredAttempt {
  return { callKey: `quo:${atMs}`, source: "quo", direction: "outgoing", startedAtMs: atMs, durationSec: 0, outcome: "no_answer", result: null,
    callbackAtMs: null, agentName: "Maria", sessionId: 1, leadPhone: "6105550101", resultNote: null, resultByName: null, ...extra };
}

describe("lead review: where each lead stopped", () => {
  it("booked wins over everything (session, booking row or a finished booking link)", () => {
    expect(reviewLead(lead({ isBooked: true, optedOut: true }), NOW).outcome).toBe("booked");
    expect(reviewLead(lead({ bookingAtMs: T0 + HOUR }), NOW).outcome).toBe("booked");
    expect(reviewLead(lead({ linkRecords: [{ kind: "book", atMs: T0 + HOUR, stage: "booked", totalCents: 18000 }] }), NOW).outcome).toBe("booked");
  });

  it("opted out, then lost (stage, reason or a 'not interested' call)", () => {
    expect(reviewLead(lead({ optedOut: true, stage: "LOST" }), NOW).outcome).toBe("opted_out");
    expect(reviewLead(lead({ stage: "NOT_INTERESTED" }), NOW).outcome).toBe("lost");
    expect(reviewLead(lead({ lostReason: "price" }), NOW).outcome).toBe("lost");
    expect(reviewLead(lead({ calls: [call(T0 + MIN, { result: "not_interested" })] }), NOW).outcome).toBe("lost");
  });

  it("the customer wrote last: waiting on us", () => {
    const row = reviewLead(lead({ messages: [us(T0 + MIN, "Hi Ana, it's $180"), them(T0 + 2 * HOUR, "Can you do Friday?")] }), NOW);
    expect(row.outcome).toBe("waiting_on_us");
    expect(row.hoursSinceCustomer).toBe(70);
  });

  it("no text or call from us: not contacted; contacted but no reply: never replied", () => {
    expect(reviewLead(lead(), NOW).outcome).toBe("no_contact");
    const row = reviewLead(lead({ messages: [us(T0 + 5 * MIN, "Hi Ana, your price is $180")], calls: [call(T0 + 6 * MIN)] }), NOW);
    expect(row).toMatchObject({ outcome: "never_replied", firstContactMin: 5, callsOut: 1, replies: 0, talked: false });
    expect(row.quietHours).toBe(Math.round((NOW - (T0 + 6 * MIN)) / HOUR));
  });

  it("replied, got the booking link, then silence: quiet after link (with chase count)", () => {
    const row = reviewLead(lead({ messages: [
      us(T0 + MIN, "Hi Ana! It's $180."), them(T0 + 30 * MIN, "Sounds good"),
      us(T0 + 31 * MIN, "Great, book here: https://quote.maidinblack.com/book/mib-ana-1a2b3c4d5e"),
      us(T0 + DAY, "Just checking you got the link?"),
    ] }), NOW);
    expect(row).toMatchObject({ outcome: "quiet_after_link", linkKind: "book", linkSentAtMs: T0 + 31 * MIN, repliedAfterLink: false, chasesAfterLink: 1, replies: 1 });
  });

  it("a link record counts as a link even when the text isn't in the history; a talked call counts as engagement", () => {
    const row = reviewLead(lead({
      calls: [call(T0 + 10 * MIN, { outcome: "answered", durationSec: 240 })],
      linkRecords: [{ kind: "book", atMs: T0 + 20 * MIN, stage: "payment_incomplete", totalCents: 18000 }],
    }), NOW);
    expect(row).toMatchObject({ outcome: "quiet_after_link", talked: true, linkStage: "payment_incomplete", repliedAfterLink: false });
  });

  it("replied after the price, then silence: quiet after price; otherwise quiet in chat", () => {
    expect(reviewLead(lead({ messages: [us(T0 + MIN, "How many bedrooms?"), them(T0 + 5 * MIN, "3"), us(T0 + 6 * MIN, "That's $210 for a deep clean")] }), NOW).outcome).toBe("quiet_after_price");
    expect(reviewLead(lead({ messages: [us(T0 + MIN, "It's $210"), them(T0 + 5 * MIN, "ok what day?"), us(T0 + 6 * MIN, "Thursday works?")] }), NOW).outcome).toBe("quiet_after_chat");
  });

  it("ignores messages from before the lead (an older conversation of the same phone)", () => {
    const row = reviewLead(lead({ messages: [them(T0 - 30 * DAY, "old question"), us(T0 - 30 * DAY + MIN, "old answer")] }), NOW);
    expect(row).toMatchObject({ outcome: "no_contact", customerMessages: 0, ourMessages: 0 });
  });
});

describe("lead review: helpers", () => {
  it("finds the first booking or payment link we sent", () => {
    expect(firstLinkMessage([them(1, "see /book/mib-x-123456"), us(2, "no link"), us(3, "pay: https://x.com/pay/abcd1234")])).toEqual({ atMs: 3, kind: "pay" });
    expect(firstLinkMessage([us(1, "book at our website")])).toBeNull();
  });

  it("masks phones, card-like numbers, e-mails and link tokens, but keeps prices and times", () => {
    expect(maskForReport("Call me at (610) 555-0101 or ana@example.com, link /book/mib-ana-1a2b3c. $180 at 10:30"))
      .toBe("Call me at …0101 or [email], link /book/[link]. $180 at 10:30");
    expect(maskForReport("card 4242 4242 4242 4242")).toBe("card …4242");
  });
});

describe("lead review: owner fixes (2026-12-13)", () => {
  const NOTICE = "We couldn’t connect you yet. To contact this customer, accept the lead on Thumbtack.";

  it("Thumbtack's 'accept the lead' notice is not a customer reply (not waiting on us, not a reply)", () => {
    const row = reviewLead(lead({ source: "thumbtack", messages: [us(T0 + MIN, "Hi Ana! Madison here."), them(T0 + 2 * MIN, NOTICE)] }), NOW);
    expect(row).toMatchObject({ outcome: "never_replied", replies: 0, customerMessages: 0 });
    const report = buildLeadReview([lead({ source: "thumbtack", messages: [us(T0 + MIN, "Hi Ana!"), them(T0 + 2 * MIN, NOTICE)] })], 30, NOW).text;
    expect(report).toContain("THUMBTACK NOTICE (not the customer)");
  });

  it("a real reply after the notice still counts", () => {
    const row = reviewLead(lead({ messages: [us(T0 + MIN, "Hi Ana!"), them(T0 + 2 * MIN, NOTICE), them(T0 + HOUR, "How much for 2 bed?")] }), NOW);
    expect(row).toMatchObject({ outcome: "waiting_on_us", replies: 1, customerMessages: 1 });
  });

  it("masks street addresses and ZIP codes typed in messages, but keeps rooms, prices, times and square feet", () => {
    expect(maskForReport("1407 Jefferson Rd., Fort Washington MD 20744")).toBe("[address]");
    expect(maskForReport("Address is 22 north main street apt 4, Bethesda md 20814. Thanks")).toBe("Address is [address]. Thanks");
    expect(maskForReport("We live at 5 Deer Run Silver Spring")).toBe("We live at [address] Silver Spring");
    expect(maskForReport("zip 20852")).toBe("zip [zip]");
    for (const keep of ["I have 3 bedrooms, no way", "3 bed 2 bath, $373 first cleaning", "Call me at 10:30", "1200 sq ft house", "2 bed 2 bath around 1500 square feet"]) {
      expect(maskForReport(keep)).toBe(keep);
    }
  });
});

describe("lead review: the whole report", () => {
  it("counts outcomes, sources and link results, and writes a text report without full phone numbers", () => {
    const leads = [
      lead({ key: "a", name: "Ana Test", messages: [us(T0 + 2 * MIN, "Hi! $180"), them(T0 + 10 * MIN, "ok"), us(T0 + 11 * MIN, "Book: /book/mib-ana-123456")] }),
      lead({ key: "b", name: "Ben Test", phoneKey: "6105550102", source: "thumbtack", isBooked: true, messages: [us(T0 + 4 * MIN, "Hi Ben, call me at 610-555-0102")] }),
      lead({ key: "c", name: "Cy", source: "thumbtack", returning: true, createdAtMs: NOW - 2 * HOUR }),
    ];
    const review = buildLeadReview(leads, 30, NOW);
    expect(review.leads).toBe(3);
    expect(review.outcomes).toEqual([
      { outcome: "booked", label: "Booked", count: 1 },
      { outcome: "no_contact", label: "We never texted or called", count: 1 },
      { outcome: "quiet_after_link", label: "Went quiet after the booking link", count: 1 },
    ]);
    expect(review.sources).toEqual([{ source: "thumbtack", leads: 2, booked: 1, replied: 0 }, { source: "form", leads: 1, booked: 0, replied: 1 }]);
    expect(review).toMatchObject({ linksSent: 1, repliedAfterLink: 0, bookedAfterLink: 0, medianFirstContactMin: 3 });
    expect(review.quietAfterLinkByAge.find(b => b.label === "over 7 days")?.count).toBe(0);
    expect(review.quietAfterLinkByAge.find(b => b.label === "1–3 days")?.count).toBe(0);
    expect(review.quietAfterLinkByAge.reduce((sum, b) => sum + b.count, 0)).toBe(1);
    expect(review.text).toContain("LEAD REVIEW — last 3 leads");
    expect(review.text).toContain("RETURNING CUSTOMER");
    expect(review.text).toContain("US: Book: /book/[link]");
    expect(review.text).toContain("phone …0101");
    expect(review.text).not.toMatch(/6105550102|610-555-0102/);
  });
});

describe("lead review: wiring (admins only, reads only)", () => {
  it("is an admin-only mutation in the lead router and a box in Settings → General", () => {
    const router = readFileSync("server/leadBoardRouter.ts", "utf8");
    expect(router).toContain("review: adminAgentProcedure.input(z.object({ limit: z.number().int().min(10).max(100).default(30) }).optional())");
    const settings = readFileSync("client/src/pages/SettingsExactLive.tsx", "utf8");
    expect(settings).toContain("<LeadReviewSection /><ScheduleRiskCheckSection />");
  });

  it("the review module never writes: no INSERT, UPDATE, DELETE, send or call", () => {
    const source = readFileSync("server/leads/leadReview.ts", "utf8");
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP)\b/);
    expect(source).not.toMatch(/sendSms|openphone|twilio|stripe/i);
  });
});
