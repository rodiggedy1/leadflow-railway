# Migration: the final Launch27 schedules — staging test data and steps

**STAGING ONLY.** Staging has no Launch27 connection. `staging-blockers-test-data.sh` therefore saves **simulated Launch27 bookings** for 14 fictional customers, in the setting the migration tool reads only while Launch27 is not connected. Production has Launch27 connected, so it never reads that setting.

The script also creates 2 fictional teams (Team B1 and Team B2), linked to fictional Launch27 teams. A third Launch27 team is deliberately left unlinked. Each test team gets a **team portal test login** (fictional cleaner). The password is new each time the script runs and is printed once at the end; it isn't saved anywhere else. `--remove` deletes these logins.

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
| Tess | Weekly, two visits in the same week | an extra visit in one week is kept | Ready, note "1 extra visit…" |
| **Kim** | Weekly. An **extra visit** 2 days after the first (2 PM, $90). **Team B1** for the first two visits, **Team B2** for the next two. Plus a Launch27 **forecast entry without an ID** | extra visit kept; each visit keeps its team; later visits on the next visit's team (B1); forecast ignored | Ready, notes about the extra visit and the teams |
| **Dee** | Weekly, **two visits at the same date and time** | a real duplicate is still caught | Needs review: "Two Launch27 visits on …" |
| **Fran** | **Every 4 Weeks**, $180 | LeadFlow's new every-4-weeks frequency | Ready, "Every 4 weeks" |
| **Uma** | Every 2 weeks; her Launch27 team has **no LeadFlow team** | migrate without a team after confirming | Confirm first |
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
   - Expect **14 schedules: 10 ready, 1 to confirm, 3 need review** (Ivy, Ned and Dee).
   - **Tess:** Ready. A note says 1 extra visit in the same week is kept as its own appointment.
   - **Kim:**
     - Ready, with 4 visits in the table. The forecast date is not one of them.
     - The notes say 1 extra visit is kept, and that each visit keeps its own team, with later visits going to Team B1 (the next visit's team).
   - **Dee:** Needs review: "Two Launch27 visits on … at 10:00: check Launch27 for a duplicate."
   - **Fran:** Ready, "Every 4 weeks", $180.00.
   - **Uma:** Confirm first. The note says her Launch27 team has no LeadFlow team, so her visits will be migrated without a team.
   - **Rae:** Ready. Open her details: a note lists the 2 moved dates and says "Later visits continue on the regular schedule from …". That date matches the script output.
   - **Mo:** Ready, with the same kind of note for 1 moved visit.
   - **Nate:** Ready, with no note about moved visits.
   - **Hana:** Ready, "Hourly · 2 cleaners · 3 hours", $230.00 then $210.00.
   - **Hugo:** Ready, "Hourly". The note says Launch27 doesn't list the hours or cleaners.
   - **Mia:** Ready. Her details show "2 Maids for 1 Hour - (Minimum Call out) · Hourly · 2 cleaners · 1 hour", and the prices show $125.00, then $108.00 (10% off).
   - **Flo:** Ready. Her details show "Four Bedroom Home: $189 Flat rate · 4 bed · bathrooms not recorded". The notes say the bedrooms were taken from the service name, and that Launch27 never asked for bathrooms.
   - **Ivy** and **Ned:** Needs review: "Bedrooms or bathrooms are missing in Launch27…".
   - **Service list:** at the bottom of the preview, open **"Launch27 services in this window"**. It lists every service name, how it's migrated (hourly, home size, bedrooms only, or needs home details) and the Launch27 fields seen. In production, this is where you check every real service type before migrating.

4. **Turn on Recurring visits** (Settings → General) if it is off, then preview again.

5. **Migrate:**
   - Click **Select all ready**. Ten schedules should be selected: Rae, Mo, Nate, Hana, Hugo, Mia, Flo, Tess, Kim and Fran.
   - Also tick **Uma**, then tick "I checked the points above: migrate it."
   - Click **Migrate selected (11)** and confirm.
   - Preview again: 11 now show **Already in LeadFlow**. Ivy, Ned and Dee still need review.

5b. **Check the final cases** (Booking CRM / Day Board):
   - **Kim:**
     - His 4 Launch27 visits are on the printed dates with their own times and prices: 9 AM $150, the extra one at 2 PM $90, then $150.
     - The first two visits are Team B1; the next two are Team B2.
     - LeadFlow's later visits (starting on the printed forecast date) are on **Team B1**, at $150, one per week, with no duplicate.
   - **Fran:** the booking shows **Every 4 weeks**. Her 3 Launch27 dates are exact, then a visit every 28 days on the same weekday, all $180, Team B2.
   - **Uma:** her booking has **no team**, and her visits show as unassigned. Assign a team from her booking as usual.
   - **Every 4 weeks for a new booking:** create a normal booking as **Monthly** (internal form), then in the Booking CRM change its frequency to **Every 4 weeks**. The next visit stays where it is, later visits come every 28 days on the same weekday, and the price is the same 10% recurring price as monthly.
   - Skip or reschedule one of Fran's visits: the schedule continues every 28 days.

5c. **Check the team portal** (staging site address + `/portal-v2`, ideally in a private window so your staff login isn't affected):
   - Sign in as **blk-team-b1@example.com** with the password printed at the end of step 2.
   - Kim's first two visits (Team B1) appear, with "Kim instructions (test)". His two Team B2 visits do **not** appear. LeadFlow's later visits (Team B1) appear on their dates.
   - Sign out, then sign in as **blk-team-b2@example.com** (same password): only Kim's two Team B2 visits appear, plus Fran's visits (Team B2).
   - Uma's visits (no team) appear in neither portal.
   - **Optional, unassigned appointment:** in the Day Board, unassign one of Kim's Team B1 visits (if your Day Board offers that for LeadFlow visits). It disappears from Team B1's portal and doesn't appear in Team B2's.
   - Appointment-only instructions (added by staff for one appointment through a booking change) were tested automatically with the real change: staging has no customer texts to start that change for Kim.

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
