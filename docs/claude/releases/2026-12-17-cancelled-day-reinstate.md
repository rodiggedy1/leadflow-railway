# Release: cancelled days no longer block moves; Reinstate in Actions; skip a started visit

Owner-approved 2026-12-17. Branch `claude/cancelled-day-reinstate`, built from `main` at `f0f84f5c`.
Nothing here is released until the owner runs the normal release. Claude cannot push to `main`.
This release contains only this change. The Instinct memory work on staging is not part of it.

## What changes
1. **A cancelled or skipped visit no longer blocks its day.**
   - Another visit can be moved (Reschedule) onto that day.
   - The cancelled visit stays in the Appointments list and Activity as history.
   - This applies to every route that moves a visit: Booking CRM, Day Board and the AI. They all use the same check.
   - Still refused: a day that already has an active or a completed visit of that customer.
   - Later moves and skips of the same booking treat the active visit as the one that counts when a cancelled one
     shares its date. Before, they were refused as "multiple visits".
   - The rolling schedule still never brings back a skipped or cancelled date.
2. **Skip this visit works on a visit the team already started** ("things happen in the field").
   - A visit the team marked completed in the team app stays locked, as before. Use Reopen job first.
3. **Actions menu: "Reinstate this visit".**
   - When the selected visit is cancelled or skipped, Actions → This visit shows "Reinstate this visit" in place of
     Reschedule.
   - It opens the existing reinstate popup, the same one as the Appointments tab's Reinstate, where the date and time
     can be changed.
   - Reinstating still refuses a day that already has an active visit.

**Not changed:**
- pricing, payments, texts;
- the past-visit lock;
- the portal-completed lock;
- cancel and reinstate rules other than the above;
- the rolling schedule;
- the database structure.

## Files
| File | Change |
|---|---|
| `server/bookingRescheduleService.ts` | Same-day check ignores cancelled/skipped/rescheduled visits; duplicate-date and next-visit checks count active visits first. |
| `server/bookingSkipVisitService.ts` | Removed the "team has already started this visit" refusal. |
| `server/bookingVisitChangeService.ts` | Next-visit lookup prefers the active visit when a cancelled one shares its date. |
| `client/src/pages/BookingsCRMExactLive.tsx` | "Reinstate this visit" menu item. |
| Tests | `nativeSchedulingFoundations.localdb.test.ts` (3 new), `launch27Migration.localdb.test.ts` (migrated booking), `bookingDrawerV10.test.ts` (menu). |

- **No database schema change. No new environment variables. No migration.**

## Checks done
All offline (no internet, no keys).
- **Local test database** (127.0.0.1 only):
  - The new tests first failed on the old code with exactly the two refusals the owner hit. They now pass.
  - Results: 16 of 16 native-booking tests, 9 of 9 migrated-booking tests.
- **Full offline suite:** 102 failing files, all on `main`'s existing list of 102; no new failures.
- **Type check:** 581 errors, the same as `main`; none new.
- **Build:** succeeds.
- **Staging:** the same change is on staging (commit `d574e65e`) for the owner to try.

## Release steps (owner)
1. **Try it on staging first** (see the checklist the owner was given).
2. **Confirm the starting point.** Confirm `main` on GitHub is still `f0f84f5c`. If not, stop and tell Claude.
3. **Pick a quiet time.** Every production deploy restarts the app; texts arriving during the switchover can be
   answered a few minutes late.
4. **Release** the tip of `claude/cancelled-day-reinstate` with `scripts/push-main-safe.sh` from your Mac, as usual.
   It is a straight fast-forward of `main`.

## Rollback
- **Code:** Railway → Production → Deployments → redeploy the previous successful deployment (`f0f84f5c`). The
  `pre-production-…` tag the release script creates marks that commit.
- **Database:** no schema change, so there is nothing to undo.
  - Visits moved, skipped or reinstated after the release are ordinary schedule changes, made by staff on purpose.
    They stay as they are after a code rollback.
  - With the old code back, a day that holds both a cancelled and an active visit is again treated as "taken". That
    only blocks later moves onto or around that day for that booking. It never changes data.
