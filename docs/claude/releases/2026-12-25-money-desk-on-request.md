# Money Desk on request (owner-approved 2026-12-25, "Add post on request")

Owner: "could i ask the bots to post their money desk reports at any time?", then "Add post on request".
Branch: `claude/money-desk` (on top of live main 97b8aa55, the Money Desk board).

## What it does
- On any board, "@Rafael post the money desk" (or @Sofia, @Maya, or any teammate) builds the four Money Desk lists fresh
  at that moment and posts them under the teammate's reply: Maya's totals, then lists 1–4, with the same Text /
  Text card link / Open buttons as the morning posts.
- The fresh lists become today's lists (the same as when the 7:02 AM job runs), so Text works on them and the drafts use them.
- Nothing is sent until someone presses Send. The teammate can't text anyone with it.
- Cards are posted on the board where you asked (my choice, see below).

## Restrictions and limits built in (owner asked: ✅ / my choice: ⚠️ — change any)
- ✅ Nothing is ever sent without a person pressing Send.
- ⚠️ The cards go on the board where you asked, not always on the Money Desk board.
- ⚠️ Any teammate on any board can post it (every board reads every page, as the owner set on 2026-12-21).
- ⚠️ Asking again rebuilds the lists each time (no limit on how often).
- The morning posts, sort orders and list rules are unchanged.

## Production-visible changes
- AI teammates get one new read-only lookup, `show_money_desk` (in the read-only list; gated like the Leads lookups).
- When used it saves today's lists to the existing `app_settings` row `moneyDeskSnapshot` (the same row the 7:02 AM job writes).
- The teammate's reply carries `moneyDeskCard` (kind "desk") in its message metadata; the board shows the cards.
- No new scheduled job, no new send, no database schema change, no migration.

## Files
- server/maya/tools.ts (the lookup), server/maya/chat.ts (cards under the reply), server/maya/pageAccess.ts,
  server/maya/doingLabels.ts ("Rafael is getting the Money Desk lists…"), server/money/moneyDeskBoard.ts (card shape)
- client/src/baseboard/MoneyDeskCard.tsx, moneyDeskModel.ts, money-desk.css (one spacing rule)
- Tests: server/moneyDeskUi.test.ts (+2), server/moneyDesk.localdb.test.ts (+1: "@Rafael post the money desk" on a real
  local database, reply carries the lists, nothing texted), tool lists in server/mayaTools.test.ts and server/agentLookupsA.test.ts,
  server/leadPipelineToday.test.ts (pinned line)

## Checks
- Related offline tests: 143 pass. Local database: Money Desk 10/10, Leads right now 3/3, Threads 9/9.
- Type check: 580 (baseline). Build: OK.
- Full offline suite vs live main 97b8aa55: the same 732 tests fail on both; 0 new (one pinned-line check in
  server/leadPipelineToday.test.ts updated for the extra card).
- Screenshots with invented data at desktop and phone width: no sideways scrolling, no page errors.

## Rollback
- **Code:** redeploy main 97b8aa55e0aa53e1aea3fe5e8f656892e0bb7e76.
- **Database:** nothing required. Replies posted with the cards stay in board history; with the old code they show as plain
  messages without the cards.
