# Skip and cancel always go through (2026-12-29)

Owner-approved ("Build both fixes", fix 1 of 2).

## The problem
Skipping or cancelling one visit of a regular schedule also makes sure the next visit exists. When the customer had a
cleaning on that next date from another booking, the whole skip was refused: "Another visit for this customer and address
already exists on …". The check also counted cleanings that were already cancelled.

## What changes
| Next regular date | Before | Now |
|---|---|---|
| The customer has a cleaning that day from another booking | Refused | Skipped. No second cleaning is added, and staff see that the customer may have two schedules |
| Another booking had a cleaning that day, but it was cancelled | Refused | Skipped, and the next visit is added as usual |
| This booking's own visit that day was already skipped | Refused | Skipped, and the schedule carries on at the next regular date after it |
| No later visit is left on the schedule | Refused | Skipped, and staff see that the booking has no next appointment |

The same rule is used by Skip this visit, "Cancel this appointment only", the customer's My Home page and the AI.

The message to staff: "This customer already has a cleaning on January 13, 2027 from another booking, so LeadFlow does not
add a second one. They may have two schedules. If that other cleaning is cancelled, this booking has no next appointment."
It shows on the booking, in the office card for a My Home skip, and on the AI's finished card. Customers never see it, and
the customer texts are unchanged.

Not changed: a visit the team already completed stays locked, past visits stay locked, prices, payments, and "Cancel this and
all future appointments". A team change or added instructions for one visit only is still refused when another booking has an
active cleaning on the next date; a cancelled cleaning there no longer counts.

## Files
`server/bookingVisitChangeService.ts` (the shared rule), `bookingSkipVisitService.ts`, `bookingCancelReinstateService.ts`,
`customerPortalVisitChange.ts`, `instinct/claudeBookingActions.ts`, `instinct/bookingAutopilot.ts`; screens
`NativeBookingsWorkspace.tsx`, `BookingCancelReinstate.tsx`, `ClaudeBookingChangePanel.tsx`.
Tests: `nativeSchedulingFoundations`, `customerReminderEmails` and `instinct/bookingAutopilot` (local database),
`skipScheduleNoticeUi.test.ts` (new).

## Risk
Low. If the other booking's cleaning is cancelled later, the skipped booking has no next visit. The message says so, and
reinstating the skipped visit starts its schedule again.

## Rollback
**Code:** undo this release's commit with the usual release process.

**Database:** nothing to undo. No table changes. Visits skipped meanwhile stay skipped; Reinstate brings one back.
