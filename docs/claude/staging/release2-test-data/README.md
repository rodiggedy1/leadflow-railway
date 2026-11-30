# Release 2 (Launch27 booking migration) — staging test data and steps

**STAGING ONLY.** Staging has no Launch27 connection. `staging-release2-test-data.sh` therefore saves **simulated Launch27 bookings** for 8 fictional customers, in a setting the migration tool reads only while Launch27 is not connected. Production has Launch27 connected, so it never reads that setting.

The script also creates:
- 2 fictional teams (Team M1, Team M2), linked to fictional Launch27 team IDs;
- 2 Day Board visits of Ann, already "imported" from the simulated Launch27;
- 1 existing LeadFlow booking for Hal.

Nothing is sent or charged. All rows carry the marker `(Release 2 Test)`.

| Customer | Launch27 frequency | What it tests | Expected preview |
|---|---|---|---|
| Ann | Weekly (20% off), $160 then $150, Team M1, 6 visits; 2 already on the Day Board | exact prices, discount label, extras, instructions, staff notes, Stripe customer ID, conversion in place | Ready |
| Bo | Every 2 weeks (15% off), $170, Team M2 | bi-weekly | Ready |
| Cy | Every 3 weeks, $190, **no team**, 1:30 PM | tri-weekly, unassigned | Ready |
| Di | Monthly (10% off), $200, Team M1 | monthly (same date next month) | Ready |
| Eve | One time, $240, Team M2 | one-time | Ready |
| Fay | Every 4 weeks | no exact LeadFlow frequency | Needs review |
| Gus | Weekly, Launch27 team not linked to a LeadFlow team | team mapping | Needs review |
| Hal | Every 2 weeks; **already has LeadFlow booking STG-R2-H** | duplicate check | Confirm first |

## Steps

1. **Create the test data** (on your Mac, from `~/leadflow-release`):
   ```bash
   cd ~/leadflow-release && git fetch origin && git checkout --detach origin/staging && bash docs/claude/staging/release2-test-data/staging-release2-test-data.sh
   ```
   Paste the **staging** `DATABASE_URL` when asked. It must end with **"DONE: Release 2 test data created and verified"**.

2. **Preview** (writes nothing): open Settings → **Launch27 migration** → **Preview** (45 days). Check:
   - **8 schedules:** 5 ready, 1 to confirm, 2 need review.
   - **Ann:** open her details. Weekly (20% off), $160.00 then $150.00, 6 visits. 2 visits are "converted in place" and 4 are "added". Instructions, staff notes and extras are shown, and the Stripe customer is masked.
   - **Migrate selected stays disabled** while Recurring visits is off.

3. **Turn on Recurring visits** (Settings → General) and preview again.

4. **Migrate:**
   - Click **Select all ready**.
   - Tick **Hal**, then tick "I checked: this is a different schedule".
   - Click **Migrate selected (6)** and confirm. Expect 6 lines in "Last migration".
   - Preview again: 6 show **Already in LeadFlow**. Migrating them again creates nothing.

5. **Check the migrated bookings:**
   - **Booking CRM**, Ann's first date: Ann appears once, labelled **Billed through Launch27**. Her booking shows the "Billed through Launch27" note in the Payment section.
   - **Day Board**, same date: Ann appears once, as a LeadFlow visit, with her staff notes.
   - Her visits keep their exact prices: $160, then $150, then $150 for the visits LeadFlow adds after the Launch27 dates.

6. **Existing actions:** in the Booking CRM, use **Skip this visit** on one of Bo's later visits.

7. **Undo**, in the Settings → Launch27 migration batch list:
   - **Bo:** Undo is **refused**, because a visit changed after migration.
   - **Cy:** Undo succeeds. His booking and visits disappear, and a new Preview shows Cy as **Ready** again, so you can migrate him again.

8. **Remove the test data** when finished. This also removes everything the migration created for these customers:
   ```bash
   bash docs/claude/staging/release2-test-data/staging-release2-test-data.sh --remove
   ```

## What staging can't show: operations

Field Management reminders, ETA calls and tracker texts run from the rows "Sync from Launch27" builds for a date. Staging has no Launch27 connection, so that sync can't run there. These rules were therefore tested locally, against a stand-in for Launch27:

- A migrated customer's operational appointment is the LeadFlow visit (its date, time, team and price). Launch27's copy never enters operations, and an existing copy is removed.
- Classic payroll pays a migrated visit once, from the LeadFlow visit's operations row. It uses the same pay share and arithmetic as before, and still reads only its own table.
- **Moved visit:** its operations row moves to the new date immediately, so messages go out for the new date.
- **Skipped or cancelled visit:** its row is removed immediately, so nothing is sent for it.
- **Review requests:** Launch27's completed copy of a migrated visit never becomes a review request, from either the button or the nightly sync.
- **Separate schedules:** another Launch27 schedule for the same customer and address is never hidden. That covers a different service, frequency, weekday or day of the month, and any one-time booking.
