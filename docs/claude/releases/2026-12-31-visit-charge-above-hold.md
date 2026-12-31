# Release note — Charge when the price is above the hold (2026-12-31)

Branch: `claude/visit-charge-above-hold` (from main 384f37535). Owner-approved: "Build the charge fix".

## The problem
An appointment was pre-authorized ($179 hold), then its price went up ($214). Stripe cannot charge more than a hold, so
the Booking CRM greyed out **Charge** with no explanation, and the server refused it.

## What changes
- **Booking CRM → appointment payment card.** When the price is above the hold, Charge stays usable at the full price and
  the card says: "The price is now $214.00, more than this hold: Charge takes $214.00 on the same card, then releases this hold."
  The confirm box explains the same.
- **On confirm (server):**
  1. $214 is taken on the same saved card as a new payment (held, then charged straight away), recorded first in
     `payment_authorizations` with a fixed Stripe idempotency key.
  2. Only after that went through, the old $179 hold is released.
  3. If the card declines, nothing else happens: the $179 hold stays, and the card shows the decline.
  4. If Stripe's answer is unclear, the new payment waits for **Check again** (as holds already do); the old hold stays.
  5. If the old hold can't be released right after the charge, the charge stands and the old hold says "Press Release".
- A second press, a second tab, or a new Pre-authorize on an already-charged appointment is refused (no double charge).
- Price at or below the hold: unchanged (captures the hold, as before).
- The appointment's payment panel and the Booking CRM day list show the open hold or the charge, not a newer declined try.

## Files
- `server/visitPaymentService.ts` — `chargeVisit` (price above hold path), `releaseOtherHolds`, panel's shown payment.
- `server/bookingsRouter.ts` — day list payment column: open hold/charge shown over a newer declined try.
- `client/src/components/VisitPaymentActions.tsx` — Charge stays enabled; explanation line and confirm text.
- Tests: `server/visitPaymentPanelAndList.test.ts`, `server/launch27Cards.localdb.test.ts`.

## Not changed
No database schema change, no migration, no new setting. No texts or emails. Stripe notifications, invoices,
the booking-level payment buttons, the Payments page and Maya's payment check are unchanged.

## Checks
- New local-database test: decline keeps the hold; success charges $214 then releases the hold (in that order); no double
  charge; release-failure case. Screen test for the button and wording. Existing payment tests pass.
- Full offline suite: no new failures vs main. Type check: 579 (same as main). Build OK. Guard self-test: all PASS.
  (One existing local-database test in launch27Cards fails the same way on main: a test-table setup detail.)

## Rollback — code
Revert the commit (or redeploy main 384f37535). Holds/charges already made stay valid in Stripe and LeadFlow.

## Rollback — database
None needed: no schema change. Records written by this change are ordinary `payment_authorizations` rows
(the new charge = `captured`, the replaced hold = `cancelled`).
