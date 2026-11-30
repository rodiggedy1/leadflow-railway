# Migration blockers: moved Launch27 visits — staging test data and steps

**STAGING ONLY.** Staging has no Launch27 connection. `staging-blockers-test-data.sh` therefore saves **simulated Launch27 bookings** for 5 fictional customers, in the setting the migration tool reads only while Launch27 is not connected. Production has Launch27 connected, so it never reads that setting.

The script also creates 1 fictional team (Team B1), linked to a fictional Launch27 team.

Nothing is sent or charged. All rows carry the marker `(Blockers Test)`.

| Customer | Launch27 frequency | What it tests | Expected preview (90 days) |
|---|---|---|---|
| Rae | Weekly (20% off), $150, 5 visits. The 3rd visit was moved one day later; the last was moved two days later, to 2 PM | moved visits are kept exactly; LeadFlow continues on the regular weekday | Ready, note "2 visits were moved…" |
| Mo | Monthly (10% off), $180, 3 visits. The last was moved 2 days earlier | monthly: LeadFlow continues on the regular day of the month | Ready, note "1 visit was moved…" |
| Tess | Weekly, two visits in the same week | not a moved visit: stays for review | Needs review |
| Ivy | Weekly, no bedroom count in Launch27 | unchanged rule: missing home details stay for review | Needs review |
| Nate | Weekly, all visits on the regular day | normal schedule, unchanged | Ready, no note |

## Steps

1. **If Release 2 test data is still on staging, remove it first.** The script stops and tells you if it is.

2. **Create the test data** (on your Mac, from `~/leadflow-release`):
   ```bash
   cd ~/leadflow-release && git fetch origin && git checkout --detach origin/staging && bash docs/claude/staging/migration-blockers-test-data/staging-blockers-test-data.sh
   ```
   Paste the **staging** `DATABASE_URL` when asked. The run must end with **"DONE: Blockers test data created and verified"**. It also prints each customer's Launch27 dates and the date where LeadFlow will continue. Keep that output open for the checks below.

3. **Preview** (writes nothing):
   - Open Settings → **Launch27 migration**.
   - Set the Preview window to **90 days**, then click **Preview**.
   - Check:
     - **5 schedules:** 3 ready, 2 need review.
     - **Rae:** Ready. In her details, a note lists the 2 moved dates and says "Later visits continue on the regular schedule from …". That date matches the script's "LeadFlow continues on" date for Rae.
     - **Mo:** Ready, with the same kind of note for 1 moved visit.
     - **Tess:** Needs review: "Two Launch27 visits fall in the same week of the schedule."
     - **Ivy:** Needs review: "Bedrooms or bathrooms are missing in Launch27…".
     - **Nate:** Ready, with no note about moved visits.

4. **Turn on Recurring visits** (Settings → General) if it is off. Then preview again.

5. **Migrate:**
   - Click **Select all ready**. Rae, Mo and Nate should be selected.
   - Click **Migrate selected (3)** and confirm.
   - Preview again: the 3 now show **Already in LeadFlow**.

6. **Check the dates** in the Booking CRM (or the Day Board) for Rae:
   - Her 5 Launch27 visits are on **exactly** the dates the script printed, including the two moved ones. The last one is at 2 PM.
   - The next visit is on the "LeadFlow continues on" date, at 9 AM, at $150.
   - After that, visits repeat weekly on the same weekday.
   - There is no visit on the regular day next to a moved one, so no duplicates.

   For Mo:
   - Her 3 Launch27 visits are on exactly the printed dates.
   - The next visit is on the printed "continues on" date (the regular day of the month), at $180.

7. **Undo** (Settings → Launch27 migration → batch list): undo Rae. Her booking and all of her visits disappear, including the ones LeadFlow added, and a new Preview shows her as **Ready** again.

8. **Remove the test data** when finished. This also removes everything the migration created for these customers:
   ```bash
   bash docs/claude/staging/migration-blockers-test-data/staging-blockers-test-data.sh --remove
   ```

## Rollback
- **Code:** the change is one function and its use in the migration screen's preview and migrate step.
  - Redeploying the previous `main` restores the old behaviour, where moved visits were blocked.
  - Bookings migrated with the fix stay as they are, and work like any other migrated booking.
- **Database:** no schema change. Each migrated booking can be undone from the migration screen while nothing has happened to it.
