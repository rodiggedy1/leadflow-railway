# Preferred teams (owner-approved 2026-12-25, "Approve team plan")

Branch: `claude/team-preferences` (from main 1a4c7545).

## What it does
- **Saves a customer's preferred team.** When a customer texts "make my last team my preferred team", "make team GoGreen
  my preferred team" or "schedule this team for me going forward", Instinct saves that team as the booking's preferred
  team. "My last team" = the team on their last finished cleaning. Saving it never moves a cleaning.
- **Shows it beside the team.** Booking CRM drawer: a "Preferred: <team>" line right under the assigned team, red when the
  assigned team is different. Staff can set or clear it there. Schedule cards: an amber "Prefers <team>" tag when a
  different team is booked, the green "Requested <team> ✓" when it matches.
- **Morning report.** The existing quality check `requested_team` now also lists every cleaning from today through 7 days
  ahead whose preferred team isn't the team booked (or that has no team yet).
- **Board teammates (Maya, Grant…) can change team assignments** when a staff member asks them in the chat: one cleaning
  or that cleaning and every later one. They first check the team is an active team and isn't marked off that day.
  They can also save or clear a customer's preferred team (new tool `preferred_team`).

## Restrictions built in (✅ you asked for it · ⚠️ my choice — tell me to change any)
- ⚠️ The preference is saved **per booking**, not per phone number (a customer with two homes can prefer different teams).
- ⚠️ The morning check looks **7 days ahead**. On 2026-12-20 you said the team checks should "just include today and
  tomorrow"; the approved plan said 7 days, so 7 days is built. Notes-based team requests still use today and tomorrow.
- ⚠️ Teammates switch a team **only when a staff member asks them in the chat** — never on their own, never from a card,
  a timer or another teammate.
- ⚠️ The team must be an active team and **not marked off** that day, or the teammate says so and changes nothing.
- ⚠️ **The customer is not texted** about a team switch unless the staff member asks for it.
- ⚠️ **Instinct saves the preference but does not switch the team** from a customer's text — that still goes on a task
  card for staff, as today.
- ⚠️ A finished cleaning keeps its team.
- ⚠️ "Going forward" (scope future) also saves the preferred team.

## For the morning report to mention it
The morning report runs the duties you gave each teammate. Give one of them (for example Grant) a duty like
"check that every cleaning in the next week has the customer's preferred team". Nothing was added to the duties for you.

## Production-visible changes
- **Database: one new table** `booking_team_preferences` (migration 0094, create-table only, approved). One row per
  change; the newest row is the current preference. Nothing else in the database changes.
- New procedures `teamPreferences.forBooking` / `teamPreferences.setForBooking` (signed-in staff with Bookings access).
- Instinct's instructions get one short sentence (`"preferredTeam":true when they want it as their regular team`).
- No new scheduled job, no new texts, no calls, no payments, no pricing change.

## Files
- New: server/teams/teamPreferences.ts, server/teams/teamPreferencesRouter.ts, client/src/components/BookingPreferredTeam.tsx,
  server/versioned-migrations/0094_create_booking_team_preferences.sql (+ .postconditions.json, manifest entry)
- Changed: server/instinct/claudeBookingActions.ts, bookingAutopilot.ts, structuredAnswer.ts, smsBookingQuoteGeneration.ts;
  shared/claudeBookingActions.ts, scheduleTeamRequest.ts, scheduleCardSignals.ts; server/scheduleDaySignals.ts;
  server/maya/tools.ts, qualityCheck.ts, followThrough.ts, doingLabels.ts; server/routers.ts;
  client/src/pages/BookingsCRMExactLive.tsx, booking-drawer-v10.css
- Tests: server/teamPreferences.test.ts (15, offline), server/instinct/teamPreferences.localdb.test.ts (10, local database),
  plus updated server/mayaTools.test.ts, agentLookupsA, agentLimits and four drawer test harnesses.

## Tests run
- New offline tests 15/15; new local-database tests 10/10 (invented data, throwaway local database).
- Existing local-database tests around booking changes, Instinct, teammates, morning report, schedule: all pass except one
  (`recurringReschedule` team texts), which fails the same way on main without this change.
- Type check: 580 errors, same as main. Build: passes.
- Full offline suite compared with main 1a4c7545: 732 failures on both (all already on main), none new.

## Rollback
- **Code:** redeploy the main commit from before this release (`git checkout <pre-release tag>` and release it the usual
  way). The drawer line, tags, check and teammate team switch go away.
- **Database:** nothing needs undoing; the new table is harmless when unused. Optional, only if you want it gone:
  `DROP TABLE booking_team_preferences;` (deletes the saved preferences).
