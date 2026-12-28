# Money Desk (owner-approved 2026-12-25, "Build it overnight")

Branch: `claude/money-desk` (from main 98633988).

## What it does
- **New board "💰 Money Desk"** in the Boards list, right after Sales (owner: "money desk should be a board not a page",
  "APPROVED AFTER SALES"). Same layout, chat and new-message number as the other boards. Team: Rafael (Sales lead),
  Sofia (Payment reports), Maya (Manager); they answer when @'d like on any board.
- **Every morning at 7:02 AM Eastern** the lists are posted into the board as five messages, laid out like the approved demo:
  - **Maya**: "Good morning! Here's the money on the table today. The biggest win is …" and four green tiles with each list's total.
  - **Rafael, list 1 — Quoted, not booked:** got a price from us in the last 14 days and never booked (not lost, not opted out).
    Order: biggest amount first.
  - **Rafael, list 2 — Regulars who stopped:** regulars who are late compared with how often they usually book.
    Shows "N visits late" and what they're worth a year. Order: most overdue first.
  - **Rafael, list 3 — One-time → regular:** one-time or deep clean in the last 30 days, nothing booked since. Shows the
    every-2-weeks price we'd offer and what that's worth a year. Order: most recent cleaning first.
  - **Sofia, list 4 — Money at risk:** this week's cleanings with no card, an expiring card or a failed charge, and
    cleanings finished in the last 2 days that weren't charged. Order: soonest first.
  - Each row: **Text** (or **Text card link** for no card / expiring card / failed charge) and **Open** (the customer's page).
    First 5 rows, then "Show all N".
  - Earlier days' lists stay in the board history as they were that morning.
- No separate page and no extra sidebar link (the page version was removed before release).
- **Text:** writes a draft (Instinct, from the list and the customer's last few texts; a plain draft if the AI is off or
  fails). Staff edit it, then press **Send**. Nothing is sent until Send. It goes out through the Inbox's existing
  "New message" send, from the same number. Then the row shows "✓ Texted today 9:14 AM by NAME".
- **Text card link:** creates the booking's card link (the same one as the Booking CRM's "Send by text") and sends it
  through that same existing send, after staff press Send.
- **9:01 AM Eastern, daily:** Maya posts one line on MIB Command (linking to the Money Desk board), e.g. "Money Desk: $8,420 quoted not booked, 6 regulars
  stopped ($31.2k a year), $1,250 at risk. Biggest win: the regulars." Once a day only. Nothing posted when all lists are empty.

## Sort orders (approved with "Build it overnight")
Quoted: biggest amount first · Regulars: most overdue first · One-time: most recent cleaning first · At risk: soonest first.
The board sits after Sales (owner: "APPROVED AFTER SALES"). Within a morning: Maya's summary, then lists 1–4.

## Restrictions and limits built in (owner asked: ✅ / my choice: ⚠️ — change any)
- ✅ Nothing is ever sent without a person pressing Send.
- ⚠️ Quoted list: last 14 days (from the demo).
- ⚠️ One-time list: last 30 days (from the demo); skips anyone with a later visit or a recurring visit in the last 150 days.
- ⚠️ Money at risk: from 2 days ago to 7 days ahead.
- ⚠️ Quoted amount is the price of one cleaning (quotes don't store how often, so no yearly figure as in the demo).
- ⚠️ One-time offer is priced as a standard cleaning every 2 weeks, normal condition; no offer shown when the home size isn't known.
- ⚠️ Regulars with a next visit already booked still show (the row says "next visit booked Jan 3").
- ⚠️ Up to 40 people kept per list; the count still shows the full number.
- ⚠️ "Texted" marks are kept 30 days.
- ⚠️ Our own phone-agent number (202) 851-9290 is left out of the lists (same as the Leads pipeline card).
- ⚠️ Lists are built and posted at 7:02 AM and the Maya line at 9:01 AM (just after the hour).
- ⚠️ Text / Text card link show only on today's lists. Earlier days' lists keep Open and say "This was the list on Dec 24."
  (a draft is made from today's list, so a person who dropped off isn't texted from an old list).
- ⚠️ If the 7:02 AM job doesn't run (server down at that time), that day's lists aren't posted to the board; the next
  morning's are. A draft from a card still works that day (it builds the list when needed).
- ⚠️ Not built from the demo: the "no answer yet" reply status per row (quoted rows show the lead's stage instead).

## What it does NOT do
- No automatic texts, no calls, no charges, no booking changes.
- No database schema change, no migration.
- The AI draft sends the customer's first name, the list facts and their last 6 texts to Claude (as Instinct already
  does); nothing else leaves the system.

## Production-visible changes
- Two new scheduled jobs (inside the existing runner, so off wherever scheduled jobs are off: PREVIEW_MODE / CRON_DISABLED):
  7:02 AM "money-desk" (reads, saves one `app_settings` row, posts five messages on the Money Desk board) and 9:01 AM
  "money-desk-line" (one MIB Command message + heartbeat).
- New board "money-desk": a new chat channel name in `ops_chat_messages` (free text field, no schema change); it appears
  in the Boards list, the sidebar numbers and the Threads page like the other boards.
- New data: `app_settings` rows `moneyDeskSnapshot` and `moneyDeskTexted`.
- New signed-in staff procedures: `moneyDesk.texted`, `moneyDesk.draft`, `moneyDesk.markTexted`.
- Shared board screen (`CommandChatExactLive.tsx`): one more card type under board messages (only for messages carrying
  `moneyDeskCard`; nothing else changes on other boards).
- Sends reuse `leads.sendWorkspaceMessage` and `bookingPaymentLink.create/send` unchanged.
- `server/maya/paymentsCheck.ts`: three existing helpers are now exported (no behavior change).

## Files
- server/money/moneyDesk.ts (lists, saving, drafts, Maya's line), server/money/moneyDeskBoard.ts (morning board posts),
  server/moneyDeskRouter.ts, server/routers.ts (2 lines), server/internalCron.ts (2 jobs), server/maya/paymentsCheck.ts (3 exports),
  server/boardRooms.ts + shared/boardTeams.ts (board after Sales, its team)
- client/src/baseboard/MoneyDeskCard.tsx, moneyDeskModel.ts, money-desk.css, shellModel.ts (Boards list),
  threadsModel.ts (board colour on Threads), client/src/pages/CommandChatExactLive.tsx (2 places: shows the card)
- Tests: server/moneyDesk.test.ts (14), server/moneyDeskUi.test.ts (13), server/moneyDesk.localdb.test.ts (9); board lists
  updated in baseboardBoard, baseboardRooms, boardTeammates, boardRouting and threadsInbox tests (one more board)

## Checks
- New tests: 27 offline pass; 9 on a local throwaway database pass (invented people, 555 numbers), including the five
  morning posts once a day. Threads page local database test: 9/9 pass.
- Full offline suite: 728 failures vs 727 on main before one test was updated; after updating it, the same tests fail as
  on main today; 0 new.
- Type check: 580 (baseline). Build: OK.
- Screenshots of the board cards with invented data at desktop and phone width: no sideways scrolling, no page errors.

## Rollback
- **Code:** redeploy main 986339888c4c4392a126911ca49900c48b468599.
- **Database:** nothing required. Optional cleanup (harmless if left):
  `DELETE FROM app_settings WHERE \`key\` IN ('moneyDeskSnapshot', 'moneyDeskTexted');`
  Maya's posted lines and the board's morning posts stay in history like any message (`activeDedupKey` starting
  `money-desk:` or `money-desk-board:`). Optional, to remove them too:
  `DELETE FROM ops_chat_messages WHERE activeDedupKey LIKE 'money-desk:%' OR activeDedupKey LIKE 'money-desk-board:%';`
