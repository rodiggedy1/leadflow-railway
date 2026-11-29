# Staging-only test data for Phase A booking changes

Fictional customers in the **staging** database for testing these changes: skip one recurring visit, add cleaning instructions, reassign the team. Dates are relative to the day you run it.

| Customer (fictional) | Booking | Visits | Task | What to try |
|---|---|---|---|---|
| Fiona (Phase A Test), 202-555-0111 | `STG-PA-F` weekly, 9 AM | 2 completed, next in 3 days | Claude proposal: **skip** | Approve & skip → one next visit a week later; send the confirmation (simulated) |
| Gabe (Phase A Test), 202-555-0112 | `STG-PA-G` weekly, 10 AM | 2 completed, in 4 and 11 days | Claude proposal: **instructions, this and future** | Approve → both upcoming visits get the note; completed ones don't |
| Hana (Phase A Test), 202-555-0113 | `STG-PA-H` weekly, 11 AM | 2 completed, next in 5 days | Claude proposal: **team, this appointment only** ("Team Two") | Edit change → Team Two is pre-selected → Save → Approve |
| Ivan (Phase A Test), 202-555-0114 | `STG-PA-I` weekly, 9 AM | 2 completed, next in 6 days | No proposal | Set up booking change → Instructions → this appointment only |
| Jade (Phase A Test), 202-555-0115 | `STG-PA-J` one-time | in 5 days | Claude proposal: skip | Must stay manual ("Skipping is for recurring bookings") |
| Kim (Phase A Test), 202-555-0116 | Launch27 only (`990116`, fictional) | in 4 days | Claude proposal: skip | Must show "Manual action required — Launch27" |

Two fictional teams are created: `Team One (Phase A Test)` (assigned to every booking) and `Team Two (Phase A Test)`.
Payment status is `not_started` and no payment records exist, so nothing can be charged. Staging's text simulator records confirmations instead of sending them.

## Run it (one command on your Mac)

```bash
bash docs/claude/staging/booking-actions-phase-a-test-data/staging-phase-a-test-data.sh
```

- It asks for the STAGING `DATABASE_URL` (hidden, never saved) and refuses any database other than `leadflow_staging`.
- It first checks that staging has every column the app reads for these tables. If one is missing, it stops before writing anything.
- Everything runs as one transaction: if any step fails or changes an unexpected number of rows, nothing is saved.
- It then checks that no non-test record changed, and prints one line per test customer.
- It can be run again (it replaces earlier Phase A test rows). It does not touch the earlier "(Staging Test)" data.
- Needs the mysql client 8.4 (`brew install mysql-client@8.4`).

To delete everything afterwards (including the next visits LeadFlow created during testing):

```bash
bash docs/claude/staging/booking-actions-phase-a-test-data/staging-phase-a-test-data.sh --remove
```

Every SQL statement the script sends is checked with the TiDB 7.5, 8.1 and 8.5 parsers (the first version failed on 7.5/8.1: ERROR 1064 at Step 3). Tested on a local TiDB, offline: create, create again and remove. The real app was then driven in a browser through every row above, with completed visits, prices and payments checked unchanged. The script also refuses a database that is missing a column, and a database that is not `leadflow_staging`.
