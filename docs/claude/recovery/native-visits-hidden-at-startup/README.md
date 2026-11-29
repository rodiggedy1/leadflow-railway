# Recovery: native visits hidden by production restarts

## What happened
Every production start runs a review step (`markSyntheticRecurrenceRowsNotInLaunch27`, `server/leadflowJobsService.ts`).
It marks LeadFlow-made recurring rows of **Launch27 customers** as "missing from Launch27" so staff review them.
It also matched the next visits of **native LeadFlow bookings** that LeadFlow creates when a visit is moved or skipped
("next visit kept on the usual schedule"). Those visits then disappeared from the Day Board, Booking CRM, the team
portal, the customer portal and team pay. Staging never showed it: the step does not run when `PREVIEW_MODE=true`.

**Fix (separate release, `claude/native-visit-startup-fix`):** the step now skips any visit linked to a native
booking. The existing review of Launch27 customers' rows is unchanged. The fix does not bring hidden visits back;
this script does.

## Order (important)
1. The fix is released and production has restarted on it. Before that, the next restart would hide them again.
2. Take a TiDB Cloud backup of the production database.
3. `bash recover-hidden-native-visits.sh` (report only). It changes nothing. Review the list (or send it to Claude).
4. `bash recover-hidden-native-visits.sh --restore`: brings back the safe visits dated today or later.
5. Only if you decide to: `bash recover-hidden-native-visits.sh --restore --include-past` (see "Past visits").
6. Check two or three restored visits on the Day Board and in Booking CRM.

It asks for the database's `DATABASE_URL` (hidden, never saved) and, before any change, for the database name to be
typed. It needs the mysql client 8.4 (`brew install mysql-client@8.4`).

## Exactly what it looks at
Only visits that are **all** of: made by LeadFlow (`origin = leadflow_recurrence`), linked to a native booking, no
Launch27 ID, and currently `missing_from_launch27`. Launch27 visits, cancelled, skipped and rescheduled visits, and
every other record are never written.

## Which visits come back, and which stay hidden
A hidden visit comes back only if all of these are true. Otherwise it stays hidden and is listed with the reason:
- its booking exists and is not cancelled or completed;
- the booking is still recurring and its recurring schedule was not ended;
- it is not dated before the booking's own date;
- no other visit of the same booking exists on the same day (for example one staff recreated by hand).

It comes back as **assigned** if the booking has its team assignment, otherwise **unassigned**. That is how LeadFlow
sets every native visit. Team, time, notes and amount were never changed by the restart and are not touched.

Restoring sends nothing: no customer or team text, no charge. The visit simply shows again where it used to.

## Past visits
Hidden visits dated before today are listed separately and are **not** restored by default. Bringing them back makes
them count again in team pay and visit history for those dates, which may differ from a payroll already paid. Decide
after seeing the list; then use `--include-past`.

## Safety built in
- Report mode only reads.
- A restore is one transaction. It first re-checks every picked visit against the same rules. If anything changed
  since the report, or any row count differs, nothing is saved.
- Before a restore it writes an undo file (`native-visit-recovery-undo-<database>-<time>.txt`). The file holds visit IDs
  and their original hidden-at times only, no customer data. Keep it.
- `bash recover-hidden-native-visits.sh --undo <file>` hides those visits again with their original times. It skips any
  visit staff changed since. It needs the typed database name and refuses an undo file made for another database.

## Rollback
- **Code:** redeploy the previous release, or release the `pre-production-…` tag. The fix has no database change.
  Old code would hide native next visits again at its next start, so a code rollback should be followed by this
  report again after the fix is back.
- **Database (the recovery):** `--undo` with the undo file. If that is not possible, the TiDB backup from step 2.

## Tested (offline, local TiDB)
The script was run against invented data covering every case above:
- report, restore, restore again (no change) and `--include-past`;
- undo, including visits staff changed after the restore, and an exact hidden-at time put back;
- a wrong database name, an undo file for another database and a bad connection string, all refused;
- staff changing a picked visit between the report and the restore: the whole restore was undone;
- 120 hidden visits restored and undone in one transaction;
- bookings, schedules and team assignments unchanged.

Every SQL statement it sends parses with the TiDB 7.5, 8.1 and 8.5 parsers.

The real built app was also started the way production starts (`PREVIEW_MODE` unset, scheduled jobs off, no internet),
old code against fixed code:
- The old code hid the native next visits.
- The fixed code changed only the Launch27 row.
- After a recovery, restarts of the fixed code kept the visits visible; the old code would hide them again.
