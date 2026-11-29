# Staging-only test data for Phase A booking changes

Fictional customers in the **staging** database for testing the unified booking-change card with all five actions: reschedule, cancel, skip, cleaning instructions and team. Dates are relative to the day you run it. Open **Command Chat** and use either the stream or the right sidebar's **Tasks** tab: both show the same card.

| Customer (fictional) | Booking | Visits | Card shows | What to try |
|---|---|---|---|---|
| Fiona (Phase A Test), 202-555-0111 | `STG-PA-F` weekly, 9 AM | 2 completed, next in 3 days | Claude: **Skip appointment** | Approve skip, then Send confirmation (simulated) |
| Gabe (Phase A Test), 202-555-0112 | `STG-PA-G` weekly, 10 AM | 2 completed, in 4 and 11 days | Claude: **Update cleaning instructions**, this and future, with a **Team message** to Team One in Spanish | Check the Spanish team message, then **Approve instructions & notify team**: "Text sent to Team One" |
| Hana (Phase A Test), 202-555-0113 | `STG-PA-H` weekly, 11 AM | 2 completed, next in 5 days | Claude: **Change team** ("Team Two") | Team Two is selected automatically; Approve team change |
| Ivan (Phase A Test), 202-555-0114 | `STG-PA-I` weekly, 9 AM, **Team Two** | 2 completed, next in 6 days | No proposal | Set up booking change → Update cleaning instructions, appointment, text; edit the team message (English); approve. The first team text is refused on purpose: "Team text not sent" → **Send again** |
| Jade (Phase A Test), 202-555-0115 | `STG-PA-J` one-time | in 5 days | Claude: Skip (not allowed for a one-time booking) | Change the Action to **Cancel** on the card, then Approve cancellation |
| Kim (Phase A Test), 202-555-0116 | Launch27 only (`990116`, fictional) | in 4 days | Claude: skip | Must show "Manual action required — Launch27" and no Approve |
| Lena (Phase A Test), 202-555-0117 | `STG-PA-L` one-time, 10 AM | in 6 days | Claude: **Reschedule** 3 days later at 2 PM | Approve reschedule, then Send confirmation (simulated) |

After the confirmation step the task stays open: close it with **Mark done**, tick the confirmation box, then **Confirm & close task**.

Two fictional teams are created: `Team One (Phase A Test)` (Spanish, fictional phone 202-555-0190; every booking except Ivan's) and `Team Two (Phase A Test)` (English, fictional phone 202-555-0199; Ivan's booking). Team texts go to staging's text simulator, never to a phone. The simulator refuses the first text to 202-555-0199 after each restart, so the failed-then-retried team text can be tried.
Payment status is `not_started` and no payment records exist, so nothing can be charged. Staging's text simulator records confirmations instead of sending them.
The fictional teams have a portal contact (phone and language) but no portal password, so nobody can sign in as them. On staging, the portal link inside a team text points to the live site's address (the existing link helper always does), so it doesn't open the staging portal.

## AI booking actions (autonomous)

All switches start **off**. Turn them on in **Settings → General → AI booking actions** (admin staff): the master switch plus Reschedule, Cancel, Skip and Cleaning instructions. Team changes and Launch27 bookings always stay with staff.

On the live site LeadFlow AI runs by itself right after its reply to a customer; nothing on the task cards starts it. Staging receives no real customer texts, so the same card in Settings has a **staging-only** button, **Staging test: let AI handle the waiting requests now**, which runs the AI for every Claude proposal still waiting, as if each request had just arrived (refused anywhere but staging).

- **Fiona** (skip), **Lena** (reschedule to 2 PM), **Gabe** (instructions; Team One texted in Spanish): done, verified and confirmed (simulated texts). The tasks stay under **Open** with a green **Completed by AI — Awaiting review**; open the card to see the request, the change, the verification, the team text, the confirmation and the time. Review it, then use **Claim** and **Mark done** (the confirmation box is still required). Reviewing never repeats the change or a text; under **Done** it then reads **Completed by AI · Reviewed**.
- **Jade** (skip on a one-time booking) and **Kim** (Launch27): **Not done automatically · needs staff**, with the reason. **Hana** (team change): left for staff.
- Anything AI only partly did (not verified, a text that failed, a possible fee or schedule conflict, another item still to do) shows **AI did part of this · staff action needed**, with "Done by AI" and "Staff still need to".
- Booking CRM updates by itself after an AI change (keep it open in another tab on Lena's appointment day to see it).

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

Every SQL statement the script sends is checked with the TiDB 7.5, 8.1 and 8.5 parsers (an earlier version failed on 7.5/8.1: ERROR 1064 at Step 3). Tested on a local TiDB, offline: create, create again and remove. The real app was then driven in a browser through every row above, in the stream and the right sidebar, with completed visits, prices and payments checked unchanged. The script also refuses a database that is missing a column, and a database that is not `leadflow_staging`.
