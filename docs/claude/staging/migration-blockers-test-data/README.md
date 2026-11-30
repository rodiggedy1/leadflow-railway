# Migration: moved visits, hourly and legacy flat-rate services — staging test data and steps

**STAGING ONLY.** Staging has no Launch27 connection. `staging-blockers-test-data.sh` therefore saves **simulated Launch27 bookings** for 10 fictional customers, in the setting the migration tool reads only while Launch27 is not connected. Production has Launch27 connected, so it never reads that setting.

The script also creates 1 fictional team (Team B1), linked to a fictional Launch27 team.

Nothing is sent or charged. All rows carry the marker `(Blockers Test)`.

| Customer | Launch27 | What it tests | Expected preview (90 days) |
|---|---|---|---|
| Rae | Weekly (20% off), $150, 5 visits. The 3rd visit was moved one day later; the last was moved two days later, to 2 PM | moved visits kept exactly; LeadFlow continues on the regular weekday | Ready, note "2 visits were moved…" |
| Mo | Monthly (10% off), $180, 3 visits. The last was moved 2 days earlier | LeadFlow continues on the regular day of the month | Ready, note "1 visit was moved…" |
| Nate | Weekly, all visits on the regular day | normal schedule, unchanged | Ready, no note |
| Hana | "Hourly Service - $35 per hour per maid", every 2 weeks (15% off), 2 maids × 3 hours in Launch27, $230 then $210, no bedroom or bathroom counts | hourly booking with hours and cleaners, exact prices | Ready, "Hourly · 2 cleaners · 3 hours" |
| Hugo | The same hourly service, weekly, $140, no hours or cleaners listed in Launch27 | hourly booking without invented details | Ready, "Hourly" |
| **Mia** | **"2 Maids for 1 Hour - (Minimum Call out)"**, weekly (10% off), dropdowns "2 Maids" and "1 Hour", $125 then $108, no bedroom or bathroom counts | the minimum call-out format: hourly, with cleaners and hours from its dropdowns | Ready, "Hourly · 2 cleaners · 1 hour" |
| **Flo** | **"Four Bedroom Home: $189 Flat rate"**, every 2 weeks, $189; Launch27 never asked for bathrooms (no bathroom field) | legacy flat rate: 4 bedrooms read from the spelled-out name, bathrooms "not recorded" | Ready, "4 bed · bathrooms not recorded" |
| Tess | Weekly, two visits in the same week | not a moved visit: stays for review | Needs review |
| Ivy | Weekly "Standard cleaning" (not hourly), no bedroom count anywhere | genuinely missing home details still stop it | Needs review |
| **Ned** | The same flat-rate service as Flo, but with a bathroom field that has no count | a real missing bathroom count still stops it | Needs review |

## Steps

1. **If earlier test data is still on staging, remove it first.** If it's the Release 2 data, the script stops and tells you. If it's an earlier version of this "Blockers Test" data, run step 2's command with `--remove` first.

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
   - Expect **10 schedules: 7 ready, 3 need review**.
   - **Rae:** Ready. Open her details: a note lists the 2 moved dates and says "Later visits continue on the regular schedule from …". That date matches the script output.
   - **Mo:** Ready, with the same kind of note for 1 moved visit.
   - **Nate:** Ready, with no note about moved visits.
   - **Hana:** Ready, "Hourly · 2 cleaners · 3 hours", $230.00 then $210.00.
   - **Hugo:** Ready, "Hourly". The note says Launch27 doesn't list the hours or cleaners.
   - **Mia:** Ready. Her details show "2 Maids for 1 Hour - (Minimum Call out) · Hourly · 2 cleaners · 1 hour", and the prices show $125.00, then $108.00 (10% off).
   - **Flo:** Ready. Her details show "Four Bedroom Home: $189 Flat rate · 4 bed · bathrooms not recorded". The notes say the bedrooms were taken from the service name, and that Launch27 never asked for bathrooms.
   - **Tess:** Needs review: "Two Launch27 visits fall in the same week of the schedule."
   - **Ivy** and **Ned:** Needs review: "Bedrooms or bathrooms are missing in Launch27…".
   - **Service list:** at the bottom of the preview, open **"Launch27 services in this window"**. It lists every service name, how it's migrated (hourly, home size, bedrooms only, or needs home details) and the Launch27 fields seen. In production, this is where you check every real service type before migrating.

4. **Turn on Recurring visits** (Settings → General) if it is off, then preview again.

5. **Migrate:**
   - Click **Select all ready**. Rae, Mo, Nate, Hana, Hugo, Mia and Flo should be selected.
   - Click **Migrate selected (7)** and confirm.
   - Preview again: the 7 now show **Already in LeadFlow**.

6. **Check Rae and Mo** (Bookings CRM or Day Board):
   - **Rae:**
     - Her 5 Launch27 visits are on **exactly** the printed dates, including the two moved ones; the last one is at 2 PM.
     - The next visit is on the printed "continues on" date, at 9 AM, at $150. After that she repeats weekly on the same weekday.
     - There's no extra visit on a regular day next to a moved one.
   - **Mo:**
     - Her 3 Launch27 visits are on the printed dates.
     - The next visit is on the printed "continues on" date (her regular day of the month), at $180.

7. **Check the hourly and flat-rate bookings** (Bookings CRM):
   - **Hana:** the home line reads "Hourly · 2 cleaners · 3 hours"; $230 first, then $210.
   - **Hugo:** "Hourly"; $140.
   - **Mia:**
     - The home line reads **"Hourly · 2 cleaners · 1 hour"**, and the service is "2 Maids for 1 Hour - (Minimum Call out)".
     - Her prices are $125 first, then $108, every week (10% off), with Team B1 and "Kitchen only (test)".
   - **Flo:**
     - The home line reads **"4 bed · bathrooms not recorded"**, and the service is "Four Bedroom Home: $189 Flat rate".
     - She's every 2 weeks at $189, with Team B1 and "Use the back door (test)".
   - **Native bookings are unchanged.** Any existing native booking (hourly or not) shows the same home line as before.

8. **Optional: no recalculation.** In Mia's or Flo's booking, change the frequency to Weekly. The later visits keep their fixed Launch27 price, and the home line doesn't change.

9. **Undo** (Settings → Launch27 migration → batch list): undo Rae.
   - Her booking and all of her visits disappear, including the ones LeadFlow added.
   - A new Preview shows her as **Ready** again.
   - A booking you changed in step 8 can't be undone. That's expected.

10. **Remove the test data** when finished. This also removes everything the migration created for these customers:
    ```bash
    bash docs/claude/staging/migration-blockers-test-data/staging-blockers-test-data.sh --remove
    ```

## How missing bathrooms work without a schema change
LeadFlow's booking record requires a bathroom number. For a flat-rate service whose bathrooms Launch27 never asked for, it works like this:
- **The booking record** holds the same unseen stand-in (1) that native hourly bookings already carry.
- **The booking's price record** carries the marker `bathroomsRecorded: false`.
- **Staff see** "4 bed · bathrooms not recorded" next to the original service description, never an invented count.
- **The visits** keep Launch27's own empty bathroom count.
- **Prices are never recalculated** from the stand-in: a migrated booking's price record isn't a LeadFlow price quote, so it is never repriced.

## Rollback
- **Code:** redeploying the previous `main` restores the old behaviour, where these schedules are blocked.
  - Bookings migrated with the fix stay as they are, and work like any other migrated booking.
  - Without the fix, an hourly or flat-rate booking would show its stored stand-in ("1 bed · 1 baths" or "4 bed · 1 baths") instead of its label.
- **Database:** no schema change. Each migrated booking can be undone from the migration screen while nothing has happened to it.
