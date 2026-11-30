# Migration blockers: moved visits and hourly services — staging test data and steps

**STAGING ONLY.** Staging has no Launch27 connection. `staging-blockers-test-data.sh` therefore saves **simulated Launch27 bookings** for 7 fictional customers, in the setting the migration tool reads only while Launch27 is not connected. Production has Launch27 connected, so it never reads that setting.

The script also creates 1 fictional team (Team B1), linked to a fictional Launch27 team.

Nothing is sent or charged. All rows carry the marker `(Blockers Test)`.

| Customer | Launch27 | What it tests | Expected preview (90 days) |
|---|---|---|---|
| Rae | Weekly (20% off), $150, 5 visits. The 3rd visit was moved one day later; the last was moved two days later, to 2 PM | moved visits kept exactly; LeadFlow continues on the regular weekday | Ready, note "2 visits were moved…" |
| Mo | Monthly (10% off), $180, 3 visits. The last was moved 2 days earlier | LeadFlow continues on the regular day of the month | Ready, note "1 visit was moved…" |
| Nate | Weekly, all visits on the regular day | normal schedule, unchanged | Ready, no note |
| Hana | **Hourly** service, every 2 weeks (15% off), 2 maids × 3 hours in Launch27, $230 then $210, no bedroom or bathroom counts | hourly booking with hours and cleaners, exact prices | Ready, "Hourly · 2 cleaners · 3 hours" |
| Hugo | **Hourly** service, weekly, $140, no hours or cleaners listed in Launch27 | hourly booking without invented details | Ready, "Hourly" |
| Tess | Weekly, two visits in the same week | not a moved visit: stays for review | Needs review |
| Ivy | Weekly **"2 bedrooms" service** (not hourly), no bedroom count | missing home details on a non-hourly service still stop it | Needs review |

## Steps

1. **If Release 2 test data is still on staging, remove it first.** The script stops and tells you if it is.

2. **Create the test data.** On your Mac, from `~/leadflow-release`, run:
   ```bash
   cd ~/leadflow-release && git fetch origin && git checkout --detach origin/staging && bash docs/claude/staging/migration-blockers-test-data/staging-blockers-test-data.sh
   ```
   - Paste the **staging** `DATABASE_URL` when asked.
   - It must end with **"DONE: Blockers test data created and verified"**.
   - It prints each customer's Launch27 dates, and where LeadFlow will continue Rae's and Mo's schedules. Keep that output open for the checks below.

3. **Preview** (this writes nothing):
   - Open Settings → **Launch27 migration**.
   - Set the Preview window to **90 days**, then click **Preview**.
   - Expect **7 schedules: 5 ready, 2 need review**.
   - **Rae:** Ready. Open her details: a note lists the 2 moved dates and says "Later visits continue on the regular schedule from …". That date matches the script output.
   - **Mo:** Ready, with the same kind of note for 1 moved visit.
   - **Nate:** Ready, with no note about moved visits.
   - **Hana:** Ready. Her details show "Hourly · 2 cleaners · 3 hours" instead of bedrooms. The note says it migrates as an hourly booking at the exact Launch27 price, and the prices show $230.00, then $210.00.
   - **Hugo:** Ready. His details show "Hourly". The note says Launch27 doesn't list the hours or cleaners.
   - **Tess:** Needs review: "Two Launch27 visits fall in the same week of the schedule."
   - **Ivy:** Needs review: "Bedrooms or bathrooms are missing in Launch27…".

4. **Turn on Recurring visits** (Settings → General) if it is off, then preview again.

5. **Migrate:**
   - Click **Select all ready**. Rae, Mo, Nate, Hana and Hugo should be selected.
   - Click **Migrate selected (5)** and confirm.
   - Preview again: the 5 now show **Already in LeadFlow**.

6. **Check Rae and Mo** (Bookings CRM or Day Board):
   - **Rae:**
     - Her 5 Launch27 visits are on **exactly** the printed dates, including the two moved ones; the last one is at 2 PM.
     - The next visit is on the printed "continues on" date, at 9 AM, at $150. After that she repeats weekly on the same weekday.
     - There's no extra visit on a regular day next to a moved one.
   - **Mo:**
     - Her 3 Launch27 visits are on the printed dates.
     - The next visit is on the printed "continues on" date (her regular day of the month), at $180.

7. **Check Hana and Hugo** (Bookings CRM):
   - **Hana:**
     - In the list and in her booking details, the home line reads **"Hourly · 2 cleaners · 3 hours"**, not bedrooms.
     - Her first visit is **$230** and the later ones **$210**, exactly as in Launch27.
     - The rest of her booking: every 2 weeks (15% off), Team B1, instructions "Focus on the kitchen (test)", staff notes "Gate code 0000 (test)", labelled Billed through Launch27.
   - **Hugo:** the home line reads **"Hourly"**, and his visits are $140.
   - **Native hourly bookings are unchanged.** Any existing native hourly booking still shows the same home line as before.

8. **Optional: no recalculation.** In Hana's booking, change her frequency to Weekly. Her later visits stay at $210, and her home line still reads "Hourly · 2 cleaners · 3 hours".

9. **Undo** (Settings → Launch27 migration → batch list): undo Rae.
   - Her booking and all of her visits disappear, including the ones LeadFlow added.
   - A new Preview shows her as **Ready** again.
   - Hana can't be undone if you did step 8, because her booking was changed after migration. That's expected.

10. **Remove the test data** when finished. This also removes everything the migration created for these customers:
    ```bash
    bash docs/claude/staging/migration-blockers-test-data/staging-blockers-test-data.sh --remove
    ```

## Rollback
- **Code:** redeploying the previous `main` restores the old behaviour, where moved-visit and hourly schedules are blocked.
  - Bookings migrated with the fix stay as they are, and work like any other migrated booking. An hourly one would then show its stored stand-in "1 bed · 1 baths", like native hourly bookings.
- **Database:** no schema change. Each migrated booking can be undone from the migration screen while nothing has happened to it.
