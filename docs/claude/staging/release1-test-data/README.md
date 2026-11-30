# Staging test: Launch27 migration Release 1 (native scheduling foundations)

**Staging only.** Fictional "(Release 1 Test)" bookings to try what Release 1 adds:
- the 90-day recurring visits (Settings → General → **Recurring visits**, off by default);
- **Skip this visit** in Booking CRM;
- a frequency change;
- the rule that whole-booking edits never change completed visits.

Nothing is sent or charged: staging has no text, payment or Launch27 keys, and the team contact is fictional.

## The test customers ("today" = the day you run the script)
| Customer | Booking | What is there | After **Run now** |
|---|---|---|---|
| Ada | `STG-R1-A` weekly, 9 AM, Team R1 | one signed-off visit 7 days ago (booking reads "completed", as after a team sign-off) | a visit every 7 days up to 90 days ahead; the completed visit unchanged |
| Bea | `STG-R1-B` **tri-weekly**, 10 AM, no team | one visit 3 days ago | a visit every 21 days, unassigned |
| Cal | `STG-R1-C` weekly, 11 AM, Team R1 | visits 7 days ago (completed), today, in 7 days (**skipped**), in 14 days | the skipped visit stays skipped, nothing added on its date; visits every 7 days after day 14 |
| Dot | `STG-R1-D` weekly, **cancelled** | one cancelled visit in 3 days | nothing added |

## Steps
1. Create the test data (your Mac, repository folder). It asks for the STAGING `DATABASE_URL` and refuses any other database:
   ```bash
   bash docs/claude/staging/release1-test-data/staging-release1-test-data.sh
   ```
2. Settings → General → **Recurring visits**:
   - It shows **Disabled**, and **Run now** is greyed out.
   - Turn it on, then press **Run now**.
   - "Last run" shows the bookings checked and the visits added. Other staging test bookings get visits too.
3. Day Board and Booking CRM: check the table above, for example Ada every week, Bea every 3 weeks with no team, and Cal's skipped day.
4. Booking CRM:
   - Pick the date 21 days from today and open **Cal**.
   - Press **Skip this visit** (next to Cancel booking).
   - The message says the visit was skipped and gives the next visit (day 28).
   - Press **Run now** again: the skipped day does not come back.
5. Open **Ada** and set the frequency to **Every 3 weeks**. Her future visits move to every 21 days; today's and earlier visits stay.
6. Optional: change Ada's team or notes. Her completed visit 7 days ago keeps its team and notes.
7. Turn **Recurring visits** off again, then remove the test data:
   ```bash
   bash docs/claude/staging/release1-test-data/staging-release1-test-data.sh --remove
   ```

## Not testable on staging
"Sync from Launch27" also feeds native visits to Field Management, ETA calls and tracker texts, and "Sync completed
jobs" also adds completed native visits. Both run only after Launch27 answers, and staging has no Launch27 connection.
They were tested offline with a local stand-in for Launch27:
- native visits fed, with no duplicates on a second sync;
- none deleted by the Launch27 cleanup;
- a customer also in Launch27 that day keeps only the Launch27 row;
- skipped visits leave;
- completed visits added once and never as a second review request.

## Tested before staging (offline, local copy of staging)
- The script was run twice, the staging build started exactly as staging runs, and the steps above driven in a browser.
- The mysql client used your Mac's collation setting.
- Every row in the table behaved as described.
- `--remove` left no test rows, and non-test records were unchanged.
