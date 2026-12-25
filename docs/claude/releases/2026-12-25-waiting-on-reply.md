# Waiting on reply (owner-approved 2026-12-25, "Build it like this")

Branch: `claude/waiting-on-reply` (from main 2aecb173).

## What it does
- **Top bar, every board and page:** a "⏳ Waiting on reply N" button. Amber when anyone is waiting.
- **The list:** customers we asked a question by text who haven't answered. Most recent question at the top (owner, 2026-12-25). Each row shows the name, the
  line (Customer line, Thumbtack, Website…), the question, who asked (Instinct or the staff member), and how long
  (red over a day, amber in hours). Buttons: **Open** (the same text drawer as the Texts list), **Done**, **Not needed**.
- **Rule:** our text is the last one, it has a "?", and the customer hasn't answered for 1 hour (owner, 2026-12-25; first version 4), counting only
  9 AM–8 PM Eastern. New leads and the customer-service line, booked customers included. Cleaners' line left out.
  Opted-out customers left out. A row goes away by itself when the customer replies. Done / Not needed hides it until
  we ask a new question. Conversations with no activity in the last 7 days are not read (owner, 2026-12-25; first version 30).
- **9 AM Eastern, daily:** Maya posts one line on the MIB Command board, e.g. "3 customers haven't answered us. Oldest:
  2 days." Nothing is posted when nobody is waiting. Once a day only (restarts or two servers can't post it twice).

## What it does NOT do
- Sends no texts, places no calls, changes no conversation. (Automatic follow-up texts were not approved.)
- No database schema change, no migration.

## Production-visible changes
- New scheduled job: 9:00 AM ET "WaitingOnReply" (inside the existing scheduled-jobs runner, so it is off wherever
  scheduled jobs are off: PREVIEW_MODE / CRON_DISABLED). Writes one board message a day and one heartbeat row.
- New data: one `app_settings` row `waitingOnReplyDismissed` (created on the first Done / Not needed).
- New read-only query `leadBoard.waitingOnReply` (cached 60 seconds on the server) and mutation
  `leadBoard.dismissWaitingOnReply` (signed-in staff).

## Files
- server/leads/waitingOnReply.ts (rules, reader, Done, Maya's line), server/leads/waitingOnReplyCache.ts
- server/leadBoardRouter.ts (2 procedures), server/internalCron.ts (9 AM job)
- client/src/baseboard/WaitingOnReplyButton.tsx, waitingOnReplyModel.ts, waiting-on-reply.css, BbShell.tsx (1 line)
- Tests: server/waitingOnReply.test.ts (14), server/waitingOnReplyUi.test.ts (7), server/waitingOnReply.localdb.test.ts (3)

## Checks
- New tests: 21 offline pass; 3 on a local throwaway database pass.
- 43 related existing test files: same 6 failures as main (pre-existing), nothing new.
- Type check: 580 (baseline). Build: OK.

## Rollback
- **Code:** redeploy main 2aecb17343450881c6f98758c4ce8ada48b3e740.
- **Database:** nothing required. Optional cleanup (harmless if left):
  `DELETE FROM app_settings WHERE \`key\` = 'waitingOnReplyDismissed';`
  Maya's posted lines stay in the board history like any message.
