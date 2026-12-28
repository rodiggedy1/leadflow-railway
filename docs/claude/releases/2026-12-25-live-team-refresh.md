# Live refresh after a teammate changes a booking (2026-12-25)

## What changes
- When a board teammate (for example Maya) changes a booking and the change goes through, Booking CRM and both Schedule
  pages update right away. They use the same "booking changed" signal that Instinct's changes already send.
- Both Schedule pages (old and Baseboard) now also refresh when any booking changes, not only when a job status changes.
- Cleaner portal: no change was needed. Every finished booking change, team switches included, already tells open portals
  to reload (server/instinct/claudeBookingActions.ts, after `executedNow`). A test now pins this.

## Restrictions
- ⚠️ My choice: no signal is sent when the teammate's change is only left on a task card for staff ("off"), because nothing changed yet.

## Risk
Low. Screens re-read data they already show. Nothing new is saved, sent or charged. No database change.

## Tests
server/mayaTools.test.ts (new: signal sent when the change runs, not when left for staff; pages and portal listen),
server/baseboardScheduleParity.test.ts and server/scheduleCustomerCardColor.test.ts updated for the one changed line.
Nearby test files: same failures as main, none new. Type check 580 (baseline).

## Rollback
- Code: redeploy the pre-production tag the release made.
- Database: nothing to undo.
