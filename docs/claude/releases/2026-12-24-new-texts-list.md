# 2026-12-24 — New Command Chat: "N new texts" list that opens by itself

Base: main `65ec2625` (Lead side panel clock).

## The change
The owner said nothing on the new (board) Command Chat shows that a text came in. Owner approved option C ("C list
opens itself"):
- The top bar gets a "N new texts" button, which turns blue when there are unopened texts.
- When a customer or cleaner text comes in, the list opens by itself. It stays open until the owner closes it (✕, or
  the button again). Clicking elsewhere does not close it.
- New texts are listed first with a blue dot, newest first. Already-opened texts come under "Earlier" (up to 8).
- Clicking a person opens their existing texts drawer, and the list stays open so the owner can answer several people
  in turn. Opening a person removes their blue dot, using the same "seen" record as before.
- The sound, the tab-title count and the desktop pop-ups are unchanged. The old Command Chat layout is unchanged.

Files: client/src/baseboard/NewTextsButton.tsx and new-texts.css (new); BbShell.tsx (the button in the top bar);
BoardTexts.tsx and CommandBoardLayout.tsx (one optional field); CommandChatExactLive.tsx (passes the unread list and
counts new arrivals inside the existing new-text alert). No server change, no database change, nothing about sending.

## Tests
- server/newTextsButton.test.ts (new): order of new and earlier texts, button wording, the list's rows, dots and
  buttons, that it only opens/closes as described, that it is in the top bar, and that the sound line is unchanged.
- server/boardTexts.test.ts: its check of the texts line now includes the new field.
- Browser check with invented people: opens by itself on new texts, stays open after picking a person and after a
  click elsewhere, closes with ✕, reopens on the next text; fits on a 390px phone screen.
- The top-bar and texts test files pass, apart from 4 tests that fail the same way on main.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/sms-alert-board origin/claude/sms-alert-board
scripts/push-main-safe.sh 65ec2625777edba2db633962350d020c0e4b5e72 pre-production-2026-12-24-new-texts-list
```

## Rollback
- Code: redeploy `65ec2625` in Railway, or use the tag above.
- Database: nothing to undo (no database change).
