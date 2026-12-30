# Skip text names the customer's real next cleaning (2026-12-30)

A customer asked to skip a Friday cleaning. Instinct told them the next one, a week later, stayed as is, and the skip itself
was right. But the automatic skip text then said "Your next cleaning is" the Friday after that, two weeks out. The owner saw
this twice: "it says 8th then says 15th".

## Why

Instinct reads the customer's calendar. The skip text only looked at the next date in that schedule's repeat pattern, or the
next visit tied to that same schedule. A cleaning in between was missed if it was not part of the pattern: one moved onto
another day, added on its own, or on another of the customer's bookings.

## What changed

server/instinct/claudeBookingActions.ts, the skip confirmation only:

- The text now names the customer's earliest active cleaning after the skipped date. That is on the same booking, or on another
  of their bookings with the same phone and address. It falls back to the pattern date when nothing is sooner.
- When the next cleaning is the schedule's own next visit on its planned date, the text is exactly as before.
- After several changes in one customer text, the skip text is brought up to date with that next cleaning's final date. It is
  only updated while it is still in the automatic wording (shared/claudeBookingActions.ts: isAutomaticSkipConfirmation). A
  text a person edited is left alone.
- When the customer has another booking's cleaning on the next pattern date, the text now names it. Before, it named no next
  cleaning at all.

## Not changed

- The wording of the text.
- The skip itself, what goes on the schedule, the repeat schedule, the team notice, and when the text is sent.
- Another customer's cleaning at the same address is never named.

## Tests

- server/instinct/claudeBookingActions.phaseA.localdb.test.ts (local database, invented customers):
  - an extra cleaning before the pattern date is named;
  - another booking of the same customer is named;
  - another customer at the same address is never named, and with nothing sooner the text is exactly as before;
  - the text follows the named cleaning when it moves before sending.
- server/instinct/claudeBookingActions.phaseA.test.ts: the automatic-wording check, including edited texts.
- server/instinct/bookingAutopilot.localdb.test.ts: the other-booking case now expects that cleaning to be named.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No tables, columns or settings. Texts already sent stay as they were.
