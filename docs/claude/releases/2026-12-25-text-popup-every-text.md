# 2026-12-25 — New-text popup: every customer text counts, even after the AI answered

Base: main `cbdddc2688505e9c8872c7684e7885391e73c680` (AI salesperson model toggle).

## The problem
The owner texted in and got no popup. The texts list only knew each conversation's newest message, and the page checks
every 15 seconds. A text counted as new only if the newest message was still the customer's. The AI salesperson answers
within seconds, so by the next check the newest message was the AI's and the text never counted: no popup, no count,
no sound.

## The change (owner-approved: "Fix the popup")
- Server: the Command Chat texts list also sends `lastCustomerMessageTs` (when the customer last texted), a column every
  text-saving path already keeps up to date (server/sessionSummary.ts). Read only. No new query, no schema change.
- Page rule (client/src/lib/smsTextAlerts.ts): the popup, the sound, the desktop pop-up, the "N new texts" count and the
  blue dots use the time of the customer's last text. A text the AI already answered still counts, once. Without that
  time, the old rule applies.
- Kept as the owner asked: no sound and no list popping open for the conversation already open in front of you.
- Unchanged: opening the page is silent, staff and AI replies never alert, mute and the one-tab rule.

## Tests
- server/smsTextAlerts.test.ts: a text answered by the AI before the check still alerts once and counts as new, another
  AI reply doesn't alert again, opening the conversation clears it, a newer text counts again; old rule when the time is
  missing; the open-conversation rule is still there; the list sends the new field.
- server/commandChatCalledRecordFallback.test.ts: its fingerprint of the texts list code and its field list were updated
  for this one added field (as on 2026-12-19 for teamName).
- 16 test files on Command Chat texts: the same 20 offline failures as main (identical list), nothing new failing.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/text-popup-every-text origin/claude/text-popup-every-text
scripts/push-main-safe.sh cbdddc2688505e9c8872c7684e7885391e73c680 pre-production-2026-12-25-text-popup-every-text
```

## Rollback
- Code: redeploy `cbdddc26` in Railway, or use the tag above.
- Database: nothing to undo (no database change; the column was already there).
