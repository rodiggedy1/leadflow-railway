# Texts list fix — 2026-12-31

Branch: `claude/texts-list-fix` (from main 363dbb70a, the header arrivals release).

## What changes
1. **Thumbtack's automatic notice is not someone waiting.** "We couldn't connect you yet. To contact this customer,
   accept the lead on Thumbtack." no longer counts toward the waiting number, the faces on the texts button,
   the arrival cards or the "Waiting for a reply" section. Same exact-sentence rule as the server's
   `isThumbtackRelayNotice`. The conversation still shows as a normal row.
2. **The texts list is just the most recent texts, newest first** (owner: "just put the most recent"): no
   waiting-first order, no section headings. Plain white rows with thin dividers, red time when someone has waited
   over 15 minutes.
3. **No more "Show all 3,442 texts".** The list shows the 5 most recent; "Show more" opens the 10 most recent in
   place. The full history stays in the inbox.

Files: client/src/baseboard/NewTextsButton.tsx, client/src/baseboard/new-texts.css, server/newTextsButton.test.ts.
No server, database, scheduled job, integration or customer-message change.

## Checks
- Targeted offline tests: 73/73 (newTextsButton, boardLeadsPanel, mentionAlerts, baseboardCommandBar, baseboardSameHeader).
- Type check: 579 errors (baseline). Build passes. Guard self-test 70/70.
- Protected files (webhooks, voiceRouter, claudeCustomerTasksRouter): no diff.
- Screenshots with invented data only.

## Rollback
- **Code:** redeploy main at 363dbb70a43db9f51714c19987bf6b3890af5e3c (tag pre-production-20261231-texts-list-fix).
- **Database:** nothing to undo — no database change.
