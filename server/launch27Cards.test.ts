// Launch27 cards and per-appointment payments (owner-approved 2026-12-02): rules that need no database. Offline, no keys.
import { describe, expect, it } from "vitest";
import { cardExpired, _testing as cards } from "./launch27CardMigration";
import { parseVisitNotes, VISIT_PAYMENT_NOTES_LIKE, visitNotes, visitNotesPrefix, withoutStripeIds } from "./visitPaymentNotes";
import { _testing as visits } from "./visitPaymentService";

describe("per-appointment payment records", () => {
  it("are found by a fixed notes prefix, per booking, and never confuse booking 1 with booking 12", () => {
    const notes = visitNotes(12, 345, { visitDate: "2026-12-09", idempotencyKey: "leadflow:visit:345:authorization:a9" });
    expect(notes.startsWith(visitNotesPrefix(12))).toBe(true);
    expect(notes.startsWith(visitNotesPrefix(1))).toBe(false);
    expect(notes.startsWith(VISIT_PAYMENT_NOTES_LIKE.slice(0, -1))).toBe(true);
    expect(parseVisitNotes(notes)).toEqual({ bookingId: 12, jobId: 345, visitDate: "2026-12-09", idempotencyKey: "leadflow:visit:345:authorization:a9" });
    expect(parseVisitNotes(visitNotes(3, 4, {}))).toEqual({ bookingId: 3, jobId: 4, visitDate: undefined, idempotencyKey: undefined });
  });
  it("ignore any other notes (Payments page holds, free text, broken JSON)", () => {
    for (const other of [null, "", "Customer asked for a hold", '{"idempotencyKey":"x"}', '{"kind":"native_visit","bookingId":"1","jobId":2}', '{"kind":"native_visit",'])
      expect(parseVisitNotes(other)).toBeNull();
  });
  it("treat only a clear Stripe refusal as failed; a network error, Stripe outage, rate limit or key clash stays pending", () => {
    expect(visits.definitiveFailure({ statusCode: 402, type: "StripeCardError" })).toBe(true);
    expect(visits.definitiveFailure({ statusCode: 400, type: "StripeInvalidRequestError" })).toBe(true);
    for (const unclear of [{ type: "StripeConnectionError" }, { statusCode: 500 }, { statusCode: 429 }, { statusCode: 409 }, { statusCode: 400, type: "StripeIdempotencyError" }, null])
      expect(visits.definitiveFailure(unclear)).toBe(false);
  });
  it("never show Stripe references in messages for staff", () => {
    expect(withoutStripeIds("No such PaymentMethod: 'pm_1AbC'; customer cus_9XyZ, intent pi_3Q")).toBe("No such PaymentMethod: '[Stripe reference]'; customer [Stripe reference], intent [Stripe reference]");
    expect(withoutStripeIds("Your card was declined.")).toBe("Your card was declined.");
  });
  it("use one fixed Stripe key per attempt", () => expect(visits.visitKey(345, 9)).toBe("leadflow:visit:345:authorization:a9"));
});

describe("Launch27 card check", () => {
  const now = new Date("2026-12-02T15:00:00Z");
  it("a card works through the last day of its expiry month; an unknown expiry counts as expired", () => {
    expect(cardExpired({ expMonth: 12, expYear: 2026 }, now)).toBe(false);
    expect(cardExpired({ expMonth: 11, expYear: 2026 }, now)).toBe(true);
    expect(cardExpired({ expMonth: 1, expYear: 2027 }, now)).toBe(false);
    expect(cardExpired({ expMonth: null, expYear: 2030 }, now)).toBe(true);
  });
  it("only a card attached to that exact Stripe customer is ever used", () => {
    const method = (customer: unknown) => ({ id: "pm_1", type: "card", customer, card: { brand: "visa", last4: "4242", exp_month: 1, exp_year: 2030 } });
    expect(cards.cardOf(method("cus_a"), "cus_a", "launch27")).toMatchObject({ stripeCustomerId: "cus_a", stripePaymentMethodId: "pm_1", last4: "4242" });
    expect(cards.cardOf(method({ id: "cus_a" }), "cus_a", "launch27")).not.toBeNull();
    expect(cards.cardOf(method("cus_b"), "cus_a", "launch27")).toBeNull();
    expect(cards.cardOf(method(null), "cus_a", "launch27")).toBeNull();
    expect(cards.cardOf({ id: "pm_2", customer: "cus_a" }, "cus_a", "launch27")).toBeNull();
  });
});
