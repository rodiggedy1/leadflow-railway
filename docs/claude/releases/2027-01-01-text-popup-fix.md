# New-text pop-up fix (2027-01-01)

## Why
Since the text-card change of 2026-12-31 (commit 363dbb70a), a new-text card only popped up if the text was still
unanswered when the page refreshed its text list (every 15 seconds). Instinct usually answers within seconds, so most
new texts showed no card. The sound kept working because it follows the 2026-12-25 rule ("every customer text, even
after the AI answered").

## What changes
`arrivedTexts` in client/src/baseboard/NewTextsButton.tsx: a card pops up for every new customer or cleaner text not yet
opened on this computer, answered or not. If Instinct already replied, the card shows the conversation's latest message.

## Not changed
The "N texts waiting" count and faces, the 8-second tuck-away, the 3-card stack, no card for the conversation already
open, no card for Thumbtack's automatic notice, the Texts list, sounds, desktop pop-ups. No server, database, sending or
scheduled-job change.

## Tests
server/newTextsButton.test.ts: new regression test (a text Instinct answered before the refresh still pops up; fails on
the old code). cardLook, boardTexts and smsTextAlerts tests pass. Type check 579, build passes.

## Rollback
- Code: revert this commit on main and release again.
- Database: none (no database change).
