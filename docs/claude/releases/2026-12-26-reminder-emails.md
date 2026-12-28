# Reminder emails + My Home moves and skips right away (2026-12-26)

Branch `claude/reminder-emails`, from `main` at 61e0dc45. Approved by the owner on 2026-12-26 ("Approved"; database
change approved: "database approval is fine").

## What changes for customers

- **Reminder emails, 3 days and 1 day before each cleaning**, sent at 9 AM New York through the office Gmail, in the
  approved mockup's design. **Off until switched on** in Settings ("Reminder emails: 3 days and 1 day before each
  cleaning"). Nothing is emailed by the release itself.
  - One email per address, cleaning day and kind (3-day / 1-day). Each cleaning is checked again just before sending
    (moved, cancelled or completed: no email). No catch-up: a cleaning booked 2 days ahead gets only the 1-day email.
  - A failed send is recorded and never retried. No fees are mentioned in the email.
  - Buttons: **Reschedule**, **Skip this one** (recurring) / **Cancel** (one-time), **Add to calendar** (Apple, Google,
    Outlook). They open My Home through the customer's existing one-year magic link, at that cleaning. Customers with no
    phone on file get the My Home sign-in page.
  - "Changes on the day of your cleaning? Please text us at 202-888-5362."
  - **Stop email reminders** (footer): My Home asks to confirm, then lists the address; texts are not affected.
- **My Home Reschedule moves the cleaning right away** (owner), except on the day itself ("please text us"). Only that
  one cleaning moves; the regular schedule stays. The $70 warning within 24 hours stays (owner).
- **New Skip / Cancel in My Home**, same same-day rule. Uses the Booking CRM's own cancel step, so it shows in the
  Cancelled tab and booking history and staff can reinstate it. Nothing is charged or refunded.
- Cleanings that exist only in the old booking system: Reschedule keeps the existing request popup; Skip/Cancel says
  "please text us".

- **Send me a test email** (owner, Settings, admin only): sends the real reminder email (3-day or 1-day) to one typed address
  right away, switch on or off. If that address has an upcoming cleaning, the email is for that cleaning (buttons signed in
  to that customer's My Home); otherwise a sample cleaning whose buttons open the My Home sign-in page, so no customer's
  sign-in link goes to another address. Nothing is recorded; the real reminders still go out as usual.

## What changes for the office

- The Command Chat card and the office text still come for every My Home change, now saying what was done:
  "Customer moved their cleaning in My Home" / "skipped a cleaning" / "cancelled their cleaning", with the old and new
  time, team-check note and the $70 note when it applied. The card goes to the Schedule board. Grant does not act on it
  (nothing left to do).
- Booking history shows these changes as "My Home (customer)".

## Production effects

- **Database:** two new tables, created by migrations 0100 and 0101 at deploy (additive, `CREATE TABLE IF NOT EXISTS`):
  `customer_reminder_emails` (one row per reminder email) and `customer_email_reminder_optouts` (stopped addresses).
  No existing table changes.
- **New scheduled job:** 9:00 AM New York daily ("reminder-emails" heartbeat). Does nothing while the switch is off.
- **New customer email trigger** (when switched on). New Settings rows: the switch (default off) and its last run.
- **Customer-facing change right away:** My Home reschedule is instant (not a request) and Skip/Cancel is new.
- No new environment variable. Gmail, texts and Stripe integrations unchanged.

## Checks

- New tests: `server/customerReminderEmails.test.ts` (14, offline) and `server/customerReminderEmails.localdb.test.ts`
  (8, local throwaway database, including the test email: own cleaning, sample, bad address, nothing recorded; fake email sender, office text stubbed): sends once per kind, skips other days / no
  email / stopped / cancelled, re-runs send nothing, failure not retried, switch off sends nothing, move only that
  cleaning (first and later visits), same-day refused, old-system cleanings stay a request, someone else's cleaning not
  found, skip keeps the rest, one-time cancel cancels the booking, stop list.
- Related portal / board / settings / cancel / activity tests: the same 17 failing before and after (pre-existing).
  Deployment-health test: the same 6 failing on `main` and on this branch.
- Migration files match their manifest fingerprints; both migrations applied cleanly to a local throwaway database.
- Type check: 580 errors before and after. Build passes.

## Rollback

- **Code:** switch "Reminder emails" off in Settings (stops all emails at once, no release needed). To remove the My Home
  changes too, re-release `main` at `61e0dc45` with the usual release steps.
- **Database:** nothing to undo. The two new tables stay and are simply unused by the older code. Changes customers
  made in My Home are normal booking changes (visible in history; cancels can be reinstated in the Cancelled tab).

## After release (owner)

1. Optional: Settings → Reminder emails → "Send me a test email" to your own address, and check it on your phone.
2. Settings → turn on "Reminder emails". The next 9 AM run sends; "Last run" shows the counts.
3. Optional first check: move a test cleaning of your own in My Home and confirm the Command Chat card.
