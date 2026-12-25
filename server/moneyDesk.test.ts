// Money Desk (owner-approved 2026-12-25): the four lists' rules, sort orders, totals, Maya's line and drafts.
// Invented people and 555 numbers only.
import { describe, expect, it } from "vitest";
import {
  atRiskCard, firstAmountCents, moneyDeskLine, oneTimeCard, quotedCard, regularOfferCents, regularsCard, riskReason,
  templateDraft, trimForStorage, visitsLate, yearlyCents, draftUserPrompt, parseSnapshot, parseTexted, textedKey,
  QUOTED_DAYS, ROWS_KEPT, type MoneySnapshot, type QuotedFact,
} from "./money/moneyDesk";
import type { VisitFacts } from "./maya/paymentsCheck";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-26T14:00:00Z"); // 9 AM Eastern

const quote = (over: Partial<QuotedFact>): QuotedFact => ({
  phone: "5555550101", name: "Nova Test", source: "thumbtack", quotedAtMs: NOW - DAY, amountCents: 18000,
  outcome: "quiet_after_price", service: "Deep clean", ...over,
});

describe("Quoted, not booked", () => {
  it("keeps open quotes of the last 14 days, biggest amount first, and totals them", () => {
    const card = quotedCard([
      quote({ phone: "5555550101", name: "Nova Test", amountCents: 18000 }),
      quote({ phone: "5555550102", name: "Rosa Prueba", amountCents: 42000 }),
      quote({ phone: "5555550103", name: "Kit Noone", amountCents: null }),
      quote({ phone: "5555550104", name: "Ann Example", amountCents: 9000, outcome: "booked" }),
      quote({ phone: "5555550105", name: "Bob Sample", amountCents: 9000, outcome: "lost" }),
      quote({ phone: "5555550106", name: "Cat Owner", amountCents: 9000, outcome: "opted_out" }),
      quote({ phone: "5555550107", name: "Dee Former", amountCents: 50000, quotedAtMs: NOW - (QUOTED_DAYS + 1) * DAY }),
      quote({ phone: "2028519290", name: "Office", amountCents: 99000 }),
    ], NOW);
    expect(card.rows.map(row => row.name)).toEqual(["Rosa Prueba", "Nova Test", "Kit Noone"]);
    expect(card.count).toBe(3);
    expect(card.totalCents).toBe(60000);
    expect(card.order).toBe("Biggest amount first");
    expect(card.rows[0].tag).toBe("Thumbtack");
    expect(card.rows[0].detail).toContain("Quoted Dec 25");
  });

  it("reads amounts from texts and quoted prices", () => {
    expect(firstAmountCents("Your deep clean is $245.50 for the first visit")).toBe(24550);
    expect(firstAmountCents("$1,250")).toBe(125000);
    expect(firstAmountCents("180")).toBe(18000);
    expect(firstAmountCents("call us at 555-0101")).toBeNull();
    expect(firstAmountCents(null)).toBeNull();
  });
});

describe("Regulars who stopped", () => {
  const base = { name: "Ann Example", lastCleaning: "2026-11-20", nextAppointment: null, frequency: "Bi-weekly", priceCents: 16500 };
  it("most overdue first, visits late and a year's value", () => {
    const card = regularsCard([
      { ...base, phone: "5555550111", name: "Ann Example", usualGapDays: 14, daysSinceLast: 36 },
      { ...base, phone: "5555550112", name: "Bob Sample", usualGapDays: 14, daysSinceLast: 18 },
      { ...base, phone: "5555550113", name: "Cat Owner", usualGapDays: 28, daysSinceLast: 90, priceCents: null, frequency: null, nextAppointment: "2027-01-03" },
    ]);
    expect(card.rows.map(row => row.name)).toEqual(["Cat Owner", "Ann Example", "Bob Sample"]);
    expect(card.rows[1].detail).toBe("2 visits late · last cleaning Nov 20 · $165 a visit");
    expect(card.rows[1].amountCents).toBe(Math.round(16500 * 365 / 14));
    expect(card.rows[1].lateVisits).toBe(2);
    expect(card.rows[0].tag).toBe("Every 4 weeks");
    expect(card.rows[0].detail).toContain("next visit booked Jan 3");
    expect(card.rows[0].amountCents).toBeNull();
    expect(card.totalCents).toBe(2 * Math.round(16500 * 365 / 14));
    expect(card.order).toBe("Most overdue first");
  });
  it("visits late is at least 1; no price means no yearly value", () => {
    expect(visitsLate({ daysSinceLast: 15, usualGapDays: 14 })).toBe(1);
    expect(visitsLate({ daysSinceLast: 43, usualGapDays: 14 })).toBe(3);
    expect(yearlyCents(null, 14)).toBeNull();
    expect(yearlyCents(10000, 7)).toBe(521429);
  });
});

describe("One-time → regular", () => {
  it("most recent cleaning first, every-2-weeks offer a year", () => {
    const card = oneTimeCard([
      { phone: "5555550121", name: "Kit Noone", service: "Deep Cleaning", jobDate: "2026-12-02", offerCents: 14500 },
      { phone: "5555550122", name: "Lia Sample", service: null, jobDate: "2026-12-20", offerCents: null },
    ]);
    expect(card.rows.map(row => row.name)).toEqual(["Lia Sample", "Kit Noone"]);
    expect(card.rows[1].detail).toBe("Cleaned Dec 2 · nothing booked since · every 2 weeks: $145 a visit");
    expect(card.rows[1].amountCents).toBe(14500 * 26);
    expect(card.rows[0].tag).toBe("One-time");
    expect(card.totalCents).toBe(14500 * 26);
    expect(card.order).toBe("Most recent cleaning first");
  });
  it("prices a known home size with the public pricing (standard, every 2 weeks); unknown size gives none", () => {
    const offer = regularOfferCents(2, 1, "House");
    expect(offer).toBeGreaterThan(0);
    expect(regularOfferCents(2, 1, null)).toBe(offer);
    expect(regularOfferCents(null, 1, "House")).toBeNull();
    expect(regularOfferCents(9, 1, "House")).toBeNull();
  });
});

describe("Money at risk", () => {
  const visit = (over: Partial<VisitFacts>): VisitFacts => ({
    jobId: 1, bookingId: 11, bookingNumber: null, customer: "Bob Sample", phone: "+15555550131", date: "2026-12-28", time: "9:00 AM",
    priceCents: 20000, active: true, completed: false, paymentMethod: "card", launch27Billed: false, coveredBy: null, collectedOtherCents: 0,
    payments: [], card: { brand: "Visa", last4: "4242", expMonth: 12, expYear: 2030 }, bookingDecline: null, ...over,
  });
  const today = "2026-12-26";
  it("finds no card, expiring card, declined card and finished-not-charged", () => {
    expect(riskReason(visit({ card: null }), today)).toBe("No card");
    expect(riskReason(visit({ card: { brand: "Visa", last4: "4242", expMonth: 11, expYear: 2026 } }), today)).toBe("Card expiring");
    expect(riskReason(visit({ payments: [{ id: 1, jobId: 1, status: "failed", amountCents: 20000, error: "declined", at: NOW, capturedAt: null, phone: "", customer: null, fromPaymentsPage: false }] }), today)).toBe("Charge failed");
    expect(riskReason(visit({ date: "2026-12-25", completed: true }), today)).toBe("Unpaid");
    expect(riskReason(visit({}), today)).toBeNull();
  });
  it("skips paid, charged, Launch27-billed, inactive and not-yet-finished past visits", () => {
    expect(riskReason(visit({ card: null, launch27Billed: true }), today)).toBeNull();
    expect(riskReason(visit({ card: null, coveredBy: "invoice_paid" }), today)).toBeNull();
    expect(riskReason(visit({ card: null, active: false }), today)).toBeNull();
    expect(riskReason(visit({ card: null, paymentMethod: "invoice" }), today)).toBeNull();
    expect(riskReason(visit({ date: "2026-12-25", completed: false }), today)).toBeNull();
    expect(riskReason(visit({ date: "2026-12-25", completed: true, payments: [{ id: 2, jobId: 1, status: "captured", amountCents: 20000, error: null, at: NOW, capturedAt: NOW, phone: "", customer: null, fromPaymentsPage: false }] }), today)).toBeNull();
  });
  it("soonest first with the booking for Text card link", () => {
    const card = atRiskCard([
      visit({ jobId: 3, customer: "Cat Owner", phone: "5555550133", date: "2026-12-30", card: null }),
      visit({ jobId: 2, customer: "Dee Former", phone: "5555550132", date: "2026-12-25", completed: true, bookingId: 22 }),
      visit({ jobId: 4, customer: "Ann Example", phone: "5555550134", date: "2026-12-27", card: null }),
      visit({ jobId: 5, customer: "Bob Sample", phone: "5555550135", date: "2026-12-27" }),
    ], today);
    expect(card.rows.map(row => row.name)).toEqual(["Dee Former", "Ann Example", "Cat Owner"]);
    expect(card.rows[0]).toMatchObject({ tag: "Unpaid", bookingId: 22, amountCents: 20000, detail: "Finished Fri, Dec 25 · not charged yet" });
    expect(card.rows[1].detail).toBe("Cleaning Sun, Dec 27, 9:00 AM · no card on file");
    expect(card.totalCents).toBe(60000);
    expect(card.teammate).toBe("Sofia");
  });
});

describe("Maya's 9 AM line and storage", () => {
  const snapshot = (counts: Array<[number, number]>): MoneySnapshot => ({
    version: 1, day: "2026-12-26", builtAtMs: NOW,
    cards: (["quoted", "regulars", "one_time", "at_risk"] as const).map((key, index) => ({
      key, title: key, order: "", teammate: "Rafael", count: counts[index][0], totalCents: counts[index][1], totalLabel: "", rows: [],
    })),
  });
  it("names each list with something in it and the biggest win", () => {
    expect(moneyDeskLine(snapshot([[12, 842000], [6, 3120000], [0, 0], [3, 125000]])))
      .toBe("Money Desk: $8,420 quoted not booked, 6 regulars stopped ($31.2k a year), $1,250 at risk. Biggest win: the regulars.");
    expect(moneyDeskLine(snapshot([[0, 0], [1, 0], [2, 754000], [0, 0]])))
      .toBe("Money Desk: 1 regular stopped, 2 one-time customers to turn regular. Biggest win: one-time customers.");
    expect(moneyDeskLine(snapshot([[0, 0], [0, 0], [0, 0], [0, 0]]))).toBeNull();
  });
  it("keeps at most 40 rows a list and stays under the settings column size", () => {
    const big = snapshot([[500, 1], [0, 0], [0, 0], [0, 0]]);
    big.cards[0].rows = Array.from({ length: 500 }, (_, index) => ({ phone: `55555${String(index).padStart(5, "0")}`, name: "Nova Test".repeat(20),
      tag: "Website", detail: "Quoted Dec 20 · Deep clean · Went quiet after the price".repeat(4), amountCents: 10000, amountLabel: "quote" }));
    const kept = trimForStorage(big);
    expect(kept.cards[0].rows.length).toBeLessThanOrEqual(ROWS_KEPT);
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(60_000);
    expect(kept.cards[0].count).toBe(500);
  });
  it("reads stored values leniently", () => {
    expect(parseSnapshot("not json")).toBeNull();
    expect(parseSnapshot(JSON.stringify(snapshot([[0, 0], [0, 0], [0, 0], [0, 0]])))?.day).toBe("2026-12-26");
    expect(parseTexted("[]")).toEqual({});
    expect(textedKey("quoted", "+1 (555) 555-0101")).toBe("quoted:5555550101");
  });
});

describe("Drafts", () => {
  it("plain drafts use the first name and only known prices", () => {
    expect(templateDraft("quoted", { name: "nova test" })).toMatch(/^Hi Nova, it's Maids in Black\./);
    expect(templateDraft("one_time", { name: "Kit Noone", offerCents: 14500 })).toContain("$145 a visit");
    expect(templateDraft("one_time", { name: "(no name)", offerCents: null })).toMatch(/^Hi there,/);
    expect(templateDraft("one_time", { name: "Kit", offerCents: null })).not.toMatch(/\$/);
  });
  it("the AI prompt carries the goal, the facts and the recent texts", () => {
    const prompt = draftUserPrompt("quoted", { phone: "5555550101", name: "Nova Test", tag: "Website", detail: "Quoted Dec 20", amountCents: 18000, amountLabel: "quote" },
      [{ from: "us", text: "Your cleaning is $180." }, { from: "customer", text: "Thanks, let me check." }]);
    expect(prompt).toContain("haven't booked");
    expect(prompt).toContain("Customer's first name: Nova");
    expect(prompt).toContain("The price we quoted: $180.");
    expect(prompt).toContain("Customer: Thanks, let me check.");
  });
});
