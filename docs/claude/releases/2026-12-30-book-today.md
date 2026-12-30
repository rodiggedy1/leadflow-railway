# A cleaning asked for today books itself (2026-12-30)

Owner: "if a client asks to book it should just book".

## The problem
A returning customer who asked by text or call to book again for **today** was never booked. The card waited for a person with
Approve greyed out, and gave the wrong reason: "Choose the new team."

## What changes
| Situation | Before | Now |
|---|---|---|
| Asks to book today | Waits; nobody can approve it | Booked by itself, like any other day |
| Asks for today, but the time is already over | Waits, "Choose the new team." | Waits, "8:30 AM today has already passed. Pick a new time." |

The same price, saved card, team and usual booking confirmation as for any other day. Nothing is charged.
Not changed: a second cleaning on a day that already has one, a date in the past, and a customer without an earlier booking
still wait for a person.

## Files
`server/instinct/bookAgainAction.ts`, `client/src/components/ClaudeBookingChangePanel.tsx`.
Tests: `server/instinct/bookAgainByText.localdb.test.ts`, `server/bookTodayReason.test.ts`.

## Risk
Low. Same-day bookings now go on the schedule without anyone checking that a team is free. A team with a known conflict is
left off and the booking shows as Unassigned, as on other days.

## Rollback
**Code:** undo this release's commit with the usual release process.
**Database:** nothing to undo. No table changes; bookings made meanwhile are normal bookings.
