# The real proposal, always (2026-12-30)

Owner: "the ai should 100% always make the proposal, ZERO BLOCKERS". "When there's no phone yet, you can skip the link,
that's it, and just say send us an email and we'll book everything for you."

## Why it happened
An agent asked for a proposal made a plain generic PDF (attach_document) instead of the real proposal, because the real
proposal tool refused to work without a phone number, a date, an arrival time and a checklist.

## What changes
- **make_proposal never stops for a missing detail.** Only the service, bedrooms and bathrooms are needed (for the price).
  - No phone, or no future date and arrival time: the proposal is still made, with no booking button. Instead, the
    "Accept and book" box says "Send us an email and we'll book everything for you." with the office email
    (Support@maidsinblacksupport.com, already on our invoices) as a link. No booking link is made.
  - No date: "To be scheduled" where the date was.
  - No checklist: the usual checklist for that cleaning (no priced extras in it). A long one is shortened to fit.
  - No "how often": one-time. No name: "Valued Customer".
  - A bad price, email or address is left out (calculated price used) instead of stopping.
  - If the booking link can't be made, the proposal is still made, with the email box.
  - The agent is told what was filled in or left out, and to make it again once it has the phone and date (for the button).
- **attach_document refuses proposals.** A PDF titled proposal, quote or estimate is refused with "use make_proposal".
  Both tool descriptions say make_proposal is always the one for proposals, quotes and estimates.
- With phone, date and time, the proposal is exactly as before (booking button, same design).

## Not changed
No database change. No texts or emails are sent by this. Pricing, the booking page and the proposal design are unchanged.

## Files
server/proposals/proposalPlan.ts, makeProposal.ts, proposalPdf.ts; server/maya/tools.ts; tests: server/proposalAlways.test.ts
(new), server/proposals.test.ts and server/mayaTools.test.ts (old "stops when missing" checks changed to the new rule).

## Checks
Proposal tests pass; type check 579 (same as main); build passes; full offline check: no new failures vs baseline.
Rendered sample proposals (invented customer) checked by eye, with and without a phone.

## Rollback
- Code: re-release the previous main, f7a79091.
- Database: nothing to undo (no database change).
