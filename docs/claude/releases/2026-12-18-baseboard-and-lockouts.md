# Release: Baseboard design (new pages and boards) + lockout flow, Part 1

Prepared 2026-12-18 at the owner's request ("prepare to push these staging updates to production"). Nothing here is
released until the owner runs the normal release. Claude cannot push to `main`.

- **Branch:** `claude/baseboard-metrics`, at the commit that adds this note.
- **Base:** built directly on production `main` at `d19ef342`. It is a straight fast-forward with no merge, and `main` has
  nothing the branch lacks.
- **Same as staging?** Once staging is updated to `f12f7d7e` (prepared, waiting for the owner's OK), staging's app
  code is identical to this release. The only differences are:
  - staging-only support files (invented data, test tools, staging docs) stay off production;
  - this branch also carries notes and extra tests: `CLAUDE.md`, `docs/claude/baseboard/PARITY.md`, and the
    `server/baseboard*Parity.test.ts` files.
- Two things in this release are **not on staging yet**, which is why staging should be updated first:
  - the Inbox's "Get Claude draft" box, AI summary line and sender labels, copied from Command Chat (built
    2026-12-17);
  - the lockout card's styling on the old Command Chat page (fixed 2026-12-18 during release prep).

## What staff will see change
Most of the new design lives at **new addresses**. Every old page stays where it is and works as today. Only two existing
addresses change.

| Address | After the release |
|---|---|
| `/admin/sms` (SMS / Inbox) | **New Baseboard Inbox.** Same conversations, same sending, notes, payment links, quick replies, Instinct card and pause switch. It is faster: the newest 50 load first, "Load more" gets the rest, and search covers everything. The old SMS page stays in the code for rollback. |
| `/admin/metrics` | **New Baseboard look.** Performance is first, today's cards are below it. Same numbers as before. |
| `/admin/command-chat` | Looks and works as today. The only new thing is the lockout card (below). |
| Settings → General | New box "Urgent same-day texts" (lockouts), **off**, with a list of test phones. |
| New pages | Home `/admin/home`, Leads `/admin/leads-board`, Calls, Emails, Schedule, Bookings, Invoices, Payroll (`/admin/<name>-board`), Tasks `/admin/tasks`, Customers `/admin/customers`, and the boards: Command Chat `/admin/boards/mib-command` plus Announcements, Same day operations, Sales, Renewals, Payments, Schedule, Outbound Sales, Office (`/admin/boards/<name>`). Each new page uses the same server calls as the page it copies. |

Not changed: Booking CRM, Day Board, Schedule CRM, Payroll Summary, Leads CRM, Invoices (old pages), the header menu,
pricing, payments, Stripe, Launch27, Quo, Vapi settings, logins, and every customer text except the lockout text below.

## What the server does differently
1. **Database: one new table, `conversation_boards`** (migration `0090`). It records which board each conversation is on.
   - It is created empty at deploy by the usual database-update step.
   - No existing table is changed.
   - Staging already ran this exact step successfully.
2. **Board sorting by AI (only while someone has a board page open).**
   - When a conversation has a new message, one short Claude Haiku call puts it on a board.
   - It runs at most two at a time, never blocks the page, and never sorts the same message twice.
   - It is used only if the `ANTHROPIC_API_KEY` setting already exists in production. Without it, conversations are sorted
     by simple rules (team member, customer, or new contact).
   - The cost is small: the cheapest model, about one call per conversation per new message.
3. **Lockouts.**
   - When Instinct reads a team text saying they can't get in, a lockout card appears in Command Chat.
   - With the switch **off** (the default), nothing is sent to the customer automatically. The card offers
     "Yes, text <name>".
   - The AI that reads team texts now also notices "we can't get in". That is one new item in what it looks for. Late
     notices and availability are read as before.
   - With the switch **on**, the approved text goes to the customer at once, and the 5-minute check with the team begins.
   - Calls happen only when someone presses "Yes, call <name>", using the existing AI Caller (Ava) unchanged.
   - New background check, once a minute: it looks for open lockout cases and does nothing when there are none.
   - On every incoming text there is one extra small database lookup for open lockout cases.
   - The lockout flow only starts if Instinct is reading team texts in production.
4. **AI Caller:** the code that places the call was moved into a shared function, unchanged, so the lockout button can use it.

## Checks done
All offline (no internet, no keys), on the exact branch tip.
- **Full test suite:** 102 failing files, all on `main`'s existing list of 102; **no new failures**. 13,040 tests pass.
- **Type check:** 581 errors, the same as `main`; none new.
- **Build:** succeeds.
- **Local test database** (127.0.0.1 only):
  - lockout flow: 12 of 12;
  - Instinct team texts: 9 of 9;
  - board routing: 5 of 5;
  - cleaner notices: 9 of 9.
- **Old Command Chat page:** an independent line-by-line review of every change to it found nothing different on
  `/admin/command-chat` except the new lockout card:
  - the board-only parts are switched off there;
  - all new styles are limited to the Baseboard pages.
  - The review found that the lockout card had no styling on that page. This is now fixed and tested, with screenshots.
- **Staging:**
  - every page and board in this release has been on staging (deploys succeeded);
  - the owner reviewed each page there;
  - migration `0090` ran there through the same pre-deploy step production uses.

## Release steps (owner)
1. **Back up the production database** in TiDB Cloud (a manual backup/snapshot) just before releasing.
2. **Confirm the starting point:** `main` on GitHub is still `d19ef342`. If not, stop and tell Claude.
3. **Pick a quiet time.** A deploy restarts the app, so texts arriving during the switchover can be answered a few minutes
   late.
4. **Release** the tip of `claude/baseboard-metrics` with `scripts/push-main-safe.sh` from your Mac, as usual. It is a
   fast-forward of `main`.
5. **Check right after:**
   - `/admin/command-chat` looks as usual;
   - `/admin/sms` opens the new Inbox and a reply sends;
   - `/admin/boards/mib-command` loads.
6. **Leave the lockout switch off** until you have tried it with your own test phones.

## Rollback
- **Code:** Railway → Production → Deployments → redeploy the previous successful deployment (`d19ef342`). The
  `pre-production-…` tag the release script creates marks that commit. Everything returns to today's pages.
- **Database:** nothing has to be undone. **Recommended: leave it.**
  - The old code never reads the new table, and a small extra table is harmless.
  - Leaving it also means a later re-release needs no database step.
  - Lockout cards already in Command Chat can stay. They are ordinary cards.
  - Only if you want everything gone, run this in TiDB Cloud **after** the code rollback, with the owner's approval:
    - `DROP TABLE conversation_boards;`
    - `DELETE FROM app_versioned_migration_ledger WHERE migration_id = '0090_create_conversation_boards';`
    - optionally `DELETE FROM app_settings WHERE `key` IN ('aiUrgentSameDayTexts','aiUrgentSameDayTestPhones');`
- **Texts or calls already made** by the lockout flow cannot be undone. That is why the switch starts off.
