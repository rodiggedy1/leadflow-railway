# Repeat invoices, reminder emails and per-person invoice status (2026-12-25)

Branch: `claude/invoice-schedules` (from main cadcfe34). Owner approved the plan ("Approve with defaults"), the three
new tables, the morning job and the reminder wording; then added "a pdf created of the invoice" and "a link to it
posted in chat with the pdf".

## What it does

1. **Say it in plain words on any board**, e.g. "create an invoice every week for <customer> and email it to her, with
   reminders until it's paid". The AI teammate drafts a set-up and shows a card: who, email, every Monday, due 7 days
   later, reminders on, and an example of last week's invoice. **Nothing goes to the customer until a person presses
   Confirm.** Cancel throws the draft away. A one-off invoice ("invoice her for last week") works the same way
   (Confirm and send).
2. **Every Monday at 8:07 AM New York** a job bills the previous Monday–Sunday for each confirmed weekly set-up, using
   the existing invoice system (same invoice, same email with the PDF attached, same pay link). It never bills the same
   week twice. If there were no cleanings, nothing is sent and a note goes on the board.
3. **Each new invoice is posted on the board** where it was set up: the PDF card (same as other PDFs), the amount and
   week, whether the email went, and "Invoice link: …".
4. **Reminder emails** every 3 days once the invoice is past due, until it is paid or void. Wording (approved):
   Subject "Reminder: invoice [number] from Maids in Black"; body "Hi [first name], a friendly reminder that invoice
   [number] for [week] ([amount]) is still open. You can view and pay it here: [pay link]. If you've already paid,
   thank you, and please ignore this note. Maids in Black". The balance is re-checked right before each reminder.
5. **Per-person status**: on the Invoices page, after "Search all" with a name/email/phone/number, a "Repeat invoices &
   reminders" panel lists the person's invoices (Paid / Open / Overdue / Part paid, emailed when, reminders sent) and
   their set-ups, with Pause / Resume / Stop and Turn on / Stop reminders. The same panel can be posted on a board by
   the AI ("what's the invoice status for <customer>?").

## Restrictions — who asked for what

- ✅ Owner asked: nothing goes to a customer without a person confirming (part of "Approve with defaults").
- ⚠️ My choice (in the approved plan): reminders every 3 days after the due date.
- ⚠️ Existing rule kept, not new: only admins (the owner or an active admin) can confirm a set-up, see invoice
  status, or turn reminders on — the same people who can see the Invoices page today. Pause, Stop, Cancel and
  "Stop reminders" are open to anyone in the chat (they only stop sending).
- Nothing else added. The Settings on/off switch was only a recommendation; it was not built.

## Files

New: `server/invoiceSchedules.ts` (the rules), `server/invoiceSchedulesLive.ts` (connects them to the real invoice,
email, PDF and chat pieces), `server/invoiceScheduleRouter.ts`, `client/src/baseboard/InvoiceCards.tsx`,
`client/src/baseboard/invoice-cards.css`, migrations 0097–0099 (+ postconditions), tests
`server/invoiceSchedules.test.ts` and `server/invoiceSchedules.localdb.test.ts`.
Changed: `server/routers.ts` (mount), `server/internalCron.ts` (the 8:07 AM job), `server/maya/tools.ts` (5 tools),
`server/maya/chat.ts` (card metadata on replies), `server/maya/doingLabels.ts`, `server/maya/pageAccess.ts`,
`client/src/pages/CommandChatExactLive.tsx` (shows the cards), `client/src/pages/BaseboardInvoices.tsx` (the panel),
`server/versioned-migrations/manifest.json`, docs `PARITY.md`; tests that list the AI's tools or the migration order
were updated to include the new ones.

## Database (owner-approved: three new tables, nothing else changed)

- `0097_create_invoice_schedules` — the set-ups (draft / active / paused / stopped / done / cancelled).
- `0098_create_invoice_schedule_runs` — one row per set-up per week billed; a unique key stops double billing.
- `0099_create_invoice_reminders` — one row per invoice with reminders on (how many sent, when).

No existing table is changed. The migration runner adds these at boot like other migrations.

## Tests

- Offline: invoiceSchedules 14/14; the nearby files (tools, boards, migrations, Invoices page, chat) compared with main:
  no new failures (the 3 tool-list tests and 2 migration-order tests were updated for the new tools/tables).
- Local TiDB: invoiceSchedules.localdb 14/14 (weekly bill, no double billing, reminders stop when paid, part paid,
  no cleanings, unconfirmed email not re-sent, stuck run taken over, pause/resume/stop, one-off, refusals,
  per-invoice reminders, person view, the three tables' shape).
- Type check: 580 (baseline). Build: passes.

## Rollback

- **Code**: redeploy the previous main. The job, tools, cards and panel disappear. Invoices already sent stay sent and
  payable as before.
- **Database**: forward-only. Old code ignores the three tables, so leaving them is safe. To remove them (only after
  the code is rolled back, and only if wanted):

```sql
DROP TABLE invoice_reminders;
DROP TABLE invoice_schedule_runs;
DROP TABLE invoice_schedules;
```

## Release (owner, on your Mac)

Owner asked to release straight to production (skipping staging). The script checks that `main` is still cadcfe34
and that this is a fast-forward:

```
git fetch origin
git checkout -B claude/invoice-schedules origin/claude/invoice-schedules
scripts/push-main-safe.sh cadcfe342494e711d52f7ca4c3f3e040b22b359b pre-production-2026-12-25-invoice-schedules
```

After the deploy: the three tables are added at boot. Nothing is sent until someone confirms a set-up on a board, so the
8:07 AM job does nothing on day one.

## Staging test (invented customer and your own test email only)

1. On a board: "create an invoice every week for <invented customer> and email it to <your test email>".
2. Check the card, press Confirm. Try Pause / Resume / Stop.
3. Invoices page → Search all → the invented name → the panel shows the set-up and invoices.
