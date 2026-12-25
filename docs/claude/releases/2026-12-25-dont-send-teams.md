# Don't-send teams (owner, 2026-12-25)

Asked for: "what about team no requests ... things like "don't send that team again"" and "if staff asks a teammate the
teammate should add the don't send tag in booking crm".

Branch: `claude/team-preferences`, on top of the released preferred-teams work (main 7b002a04).

## What it does
- **Saves a don't-send team on the booking.** When a customer texts "don't send that team again", Instinct saves that
  team as a don't-send team on their booking. "That team" / "my last team" = the team on their most recent cleaning
  (today's counts once it is finished). A booking can have several don't-send teams. Saving one never moves a cleaning.
- **Teammates add the tag when staff ask.** "@Grant don't send Team Blue to Nova Test again" → Grant saves the
  don't-send tag in Booking CRM (new teammate tool `dont_send_team`; it can also take one off).
- **Booking CRM drawer:** under "Preferred", a new "Don't send" line lists the teams, each showing who saved it, when, and the
  customer's words. It turns red when one of those teams is booked. Staff can add one from a list or take one off.
- **Schedule cards:** the existing red "Asked not to send <team>" tag shows when a don't-send team is booked, with the
  reason "The customer is tagged don't send <team>, and that team is booked."
- **Morning report:** the existing quality check `avoided_team` also lists every cleaning from today through 7 days ahead
  that is booked with a don't-send team.

## Restrictions built in (✅ you asked for it · ⚠️ my choice — tell me to change any)
- ✅ A teammate asked by staff adds the don't-send tag in Booking CRM.
- ⚠️ If staff ask a teammate to put a don't-send team on a cleaning anyway, the teammate **does it and adds a heads-up
  line** ("Heads up: this customer is tagged don't send Team Blue"). It does not refuse.
- ⚠️ Instinct **saves the tag but does not switch the team** from a customer's text. The switch still goes on a task card
  for staff, as today. A don't-send team is never used as the team to switch to.
- ⚠️ "That team" includes **today's cleaning once it's marked finished**. Before that, it's the cleaning before.
- ⚠️ Tagging the customer's **preferred team** as don't-send **clears the preference**. Making a don't-send team the
  preferred team **takes it off the don't-send list**.
- ⚠️ Saved **per booking**, like the preferred team (a customer with two homes can differ).
- ⚠️ The morning check looks **7 days ahead**, same as the preferred-team check.
- ⚠️ The don't-send chips in the drawer are listed **newest first**. Tell me the order you want.

## Production-visible changes
- **Database: one new column** `kind` on the `booking_team_preferences` table, through a new migration
  **0095** (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS kind varchar(8) NOT NULL DEFAULT 'prefer'`). Existing rows become
  `prefer` and keep working as preferred teams. Nothing else in the database changes, and 0094 stays exactly as released.
  **This needs your approval as a schema change.**
- New procedure `teamPreferences.setAvoidForBooking` (signed-in staff with Bookings access). `forBooking` now also
  returns the don't-send list.
- Instinct's instructions: the preferred-team sentence now also covers don't-send
  (`"avoidTeam":"the team" if they never want one again`).
- New teammate tool `dont_send_team`. The quality-check description mentions saved don't-send teams.
- No new scheduled job, no new texts, no calls, no payments, no pricing change.

## Files
- New: server/versioned-migrations/0095_add_booking_team_preference_kind.sql (+ .postconditions.json, manifest entry),
  this note.
- Changed: server/teams/teamPreferences.ts, teamPreferencesRouter.ts; server/instinct/claudeBookingActions.ts,
  structuredAnswer.ts, smsBookingQuoteGeneration.ts; shared/claudeBookingActions.ts, scheduleCardSignals.ts;
  server/scheduleDaySignals.ts; server/maya/tools.ts, qualityCheck.ts, followThrough.ts, doingLabels.ts;
  client/src/components/BookingPreferredTeam.tsx, client/src/pages/booking-drawer-v10.css.
- Tests: server/teamPreferences.test.ts (offline), server/instinct/teamPreferences.localdb.test.ts (local database),
  server/mayaTools.test.ts, agentLookupsA, agentLimits, claudeBookingActions.phaseA (instruction length limit 2000 → 2060).

## Tests run
- Offline tests for this change pass. The new local-database tests pass, 17 of 17, using invented data and a throwaway
  local database that applies 0094 and then 0095, the same order production will use.
- 28 related local-database test files pass. One test fails (`recurringReschedule` team texts) and it fails the same way
  on main.
- Type check: 580 errors, same as main. Build: passes.
- Full offline suite compared with main 7b002a04: 729 failures on both (all already on main), none new.

## Rollback
- **Code:** redeploy the main commit from before this release (the pre-production tag the release script makes). The
  don't-send line, tags, check and tool go away. Saved preferred teams keep working on the old code.
- **Database:** nothing needs undoing. Old code ignores the `kind` column, **but it would then read saved don't-send rows as
  preferred-team rows**. If you roll back the code after don't-send tags were saved, also run
  `DELETE FROM booking_team_preferences WHERE kind <> 'prefer';` (removes the don't-send tags only), or ask me to.
  Optional, to remove the column: `ALTER TABLE booking_team_preferences DROP COLUMN kind;`. Do this only after that delete.
