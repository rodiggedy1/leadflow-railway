# Staging test: native visits survive a restart (startup fix)

**Staging only.** Production runs a review step at every start that used to hide native LeadFlow next visits (see
`docs/claude/recovery/native-visits-hidden-at-startup/README.md`). Staging normally skips that step (`PREVIEW_MODE=true`).
This staging build runs it at every staging start (`server/_core/index.ts`, marked STAGING ONLY, never released), so a
staging restart does exactly what a production restart does to visits.

## The test customers (fictional, weekly, no payment)
| Customer | What is there | After a staging restart | After the recovery script (`--restore`) |
|---|---|---|---|
| Ada `STG-ST-A` | next visit in 7 days; a visit in 14 days hidden (as an earlier restart left it) | in-7-days visit still there | in-14-days visit back (assigned) |
| Ben `STG-ST-B` (no team) | visit in 7 days hidden | still hidden | back as **unassigned** |
| Cara `STG-ST-C` (booking cancelled) | visit in 7 days hidden | still hidden | **stays hidden** (booking is cancelled) |
| Dev `STG-ST-D` | visit in 7 days skipped, next visit in 14 days | skipped stays skipped; next visit still there | unchanged |
| Eli `STG-ST-E` | a visit 7 days ago hidden | still hidden | listed as past; stays hidden unless `--include-past` |
| Lars (Launch27 customer) | a LeadFlow-made row in 5 days, no native booking | **marked "No longer in Launch27"** (unchanged behaviour) | unchanged |

## Steps (your Mac, in the repository folder)
1. Create the test data (asks for the STAGING `DATABASE_URL`, refuses any other database):
   ```bash
   bash docs/claude/staging/native-visit-startup-test-data/staging-startup-test-data.sh
   ```
2. Restart staging: Railway → staging → leadflow-staging → Deployments → the latest deployment → **Restart**.
   In the deploy logs you should see `STAGING: production startup review step ran`.
3. Check the table's "After a staging restart" column on the Day Board and in Booking CRM (dates relative to today).
4. Report (changes nothing), then restore, both with the STAGING `DATABASE_URL`:
   ```bash
   bash docs/claude/recovery/native-visits-hidden-at-startup/recover-hidden-native-visits.sh
   ```
   ```bash
   bash docs/claude/recovery/native-visits-hidden-at-startup/recover-hidden-native-visits.sh --restore
   ```
   The report should list Ada, Ben, Cara and Eli. Other staging visits from earlier tests may appear too; that is fine.
5. Restart staging again and check that Ada's and Ben's restored visits are still there.
6. Optional: `--undo <undo file>` puts them back to hidden; restore again afterwards if you like.
7. Remove the test data:
   ```bash
   bash docs/claude/staging/native-visit-startup-test-data/staging-startup-test-data.sh --remove
   ```

Note: staging restarts now also mark any older staging rows that are Launch27-customer rows made by LeadFlow (no
native booking). That is the same thing production does, and it only affects invented staging data.

Tested offline on a local TiDB before staging:
- create twice, then the staging build restarted as staging runs it;
- the recovery script, then another restart;
- `--remove` at the end.

Every row above behaved as described, non-test visits were unchanged, and every statement parses with TiDB 7.5, 8.1
and 8.5.
