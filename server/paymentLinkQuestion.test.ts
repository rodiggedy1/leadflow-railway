// Owner, 2026-12-28: on a declined Booking CRM hold or charge, Mabel asks whether to text the customer the card link, and the
// card's "Yes, text … the link" button answers her by opening the usual text to review (nothing sent until Confirm & send).
// Payments-page holds, cards with a new card added and closed cards are unchanged. Invented data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { agentInstructions, cardFacts, paymentLinkQuestion } from "./boardAgentLines";
import { CARD_RULES, CARD_RULES_POINTER, followThroughNote, paymentCheckNote } from "./maya/followThrough";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const visit = { kind: "visit", bookingId: 31, jobId: 77 };
const payCard = (extra: Record<string, unknown> = {}) => ({ id: 9, quickAction: "payment_recovery", body: "Payment declined", createdAt: new Date(),
  metadata: JSON.stringify({ customerName: "Dana Example", target: visit, newCard: null, ...extra }) });
const ASK = /Your question: end the line by asking whether we should text the customer a link to update their card/;

describe("Mabel asks whether to text the card link", () => {
  it("on an open Booking CRM declined card", () => {
    expect(cardFacts(payCard() as any, "The card was declined; waiting for the customer to add a new card.")).toMatch(ASK);
    expect(cardFacts(payCard() as any, "x")).toMatch(/Do not ask whether someone can reach or call them/);
  });
  it("not on Payments-page holds, cards with a new card added, closed cards or other card kinds", () => {
    expect(cardFacts(payCard({ target: { kind: "payments_page", customerPhone: "+12025550148" } }) as any, "x")).not.toMatch(ASK);
    expect(cardFacts(payCard({ newCard: { brand: "visa", last4: "4242", seenAt: 1 } }) as any, "x")).not.toMatch(ASK);
    expect(cardFacts(payCard({ resolution: { outcome: "authorized", by: "Jo Park", at: 1 } }) as any, "x")).not.toMatch(ASK);
    expect(paymentLinkQuestion({ quickAction: "launch27_change" }, { target: visit })).toEqual([]);
    expect(paymentLinkQuestion({ quickAction: "low_rating" }, { target: visit })).toEqual([]);
  });
  it("her example line asks the question", () => {
    expect(agentInstructions("Mabel")).toContain("Want me to text her a link to update her card?");
    expect(agentInstructions("Mabel")).not.toContain("I can retry it or text her a link");
  });
});

// Owner, 2026-12-29: "Restore Elena's check".
describe("Elena's next-day check, without a second ask for the same text", () => {
  const elena = { name: "Elena", channel: "payments" } as any;
  const CHECK = /set_timer for tomorrow to see whether they added a new card/;
  it("where Mabel asks and the button sends: Elena sets the check for tomorrow and doesn't ask for the first text again", () => {
    const note = followThroughNote(payCard() as any, [], elena, ["Sam"]);
    expect(note).toMatch(CHECK);
    expect(note).toMatch(/don't write that text and don't ask for an OK on it/);
    expect(note).toMatch(/write the one reminder and ask for an OK/);
    expect(note).toMatch(/finish_card with "needs_you" \(the payment is still open\), without only_ok_left/);
  });
  it("everywhere else she gets her usual instructions, with the link and the next-day timer", () => {
    for (const extra of [{ target: { kind: "payments_page", customerPhone: "+12025550148" } }, { newCard: { brand: "visa", last4: "4242", seenAt: 1 } }]) {
      const note = followThroughNote(payCard(extra) as any, [], elena, ["Sam"]);
      expect(note).not.toMatch(/THE FIRST LINK TEXT IS ALREADY ASKED/);
      // The card rules sit in her saved instructions (AI cost Phase 1, 2026-12-31); the card's message points to them.
      expect(CARD_RULES).toContain("24. Card failed or expired: send_payment_link (the link to update their card). Set a timer for tomorrow to check if they added it; if not, remind them once.");
      expect(note).toContain(CARD_RULES_POINTER);
    }
  });
  it("covers exactly the cards where Mabel asks", () => {
    for (const extra of [{}, { target: { kind: "payments_page" } }, { newCard: { brand: "visa", last4: "4242", seenAt: 1 } }, { resolution: { outcome: "authorized", by: "Jo Park", at: 1 } }]) {
      const row = payCard(extra);
      expect(paymentCheckNote(row as any).length > 0).toBe(paymentLinkQuestion(row, JSON.parse(row.metadata)).length > 0);
    }
    expect(paymentCheckNote({ quickAction: "low_rating", metadata: JSON.stringify({ target: visit }) } as any)).toEqual([]);
  });
});

describe("the card's Yes button", () => {
  const card = read("client/src/baseboard/BoardSystemCards.tsx");
  const link = read("client/src/components/BookingPaymentLinkActions.tsx");
  it("shows only for a Booking CRM card still waiting for a new card, and opens the review", () => {
    expect(card).toContain('const askYes = target.kind === "visit" && !ready;');
    expect(card).toContain('askYes ? <CardButton primary aria-expanded={linkOpen} data-payment-link-yes="true"');
    expect(card).toContain(">Yes, text {firstName} the link</CardButton>");
    expect(card).toContain("<BookingPaymentLinkActions bookingId={target.bookingId} startWithText={askYes} />");
    // Payments-page holds keep Copy card link; Retry stays.
    expect(card).toContain(">Copy card link</CardButton>");
    expect(card).toMatch(/Retry \{money\(amountCents\)\}<\/CardButton>/);
  });
  it("opening the review never sends: the only send is Confirm & send", () => {
    expect(link).toMatch(/if \(!startWithText \|\| started\.current\) return;\s+started\.current = true;\s+startText\(\)\.catch/);
    expect(link.match(/send\.mutateAsync/g)).toHaveLength(1);
    expect(link).toMatch(/const confirmSend = async \(\) => \{\s+if \(!review\) return;\s+const result = await send\.mutateAsync/);
  });
});
