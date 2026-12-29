# Self-closing cards, Release 1: close on proof (2026-12-29)

Owner-approved ("Approve both releases"). LeadFlow looks at open cards once a minute (one step added to the existing
every-minute check) and marks a card done when the records prove it is handled, with the reason on the card:
"Closed by LeadFlow: team arrived 9:12". Unclear means it stays open. No AI calls. It never texts, calls, charges or changes
a booking. The incoming-text webhook, the call list and the task list code are unchanged.

| Card | Proof |
|---|---|
| No check-in, possible no-show, overdue, late ETA, "couldn't get an ETA" | Team marks on the way or arrived (late ETA: arrived only) |
| Missed call | We talked to them, or sent a real text (the automatic one doesn't count) |
| Callback | An answered call (voicemail or a text doesn't count) |
| "Our reply didn't send" | Someone replied afterwards; other steps on the task stay open |
| Portal request to move or add extras | The booking shows exactly that change |
| Text didn't deliver | A later text to them is delivered |
| Launch27 change | LeadFlow now matches it |
| Gmail sign-in, sync mismatch | It works again |

No check-in and late ETA cards are now kept as closed instead of deleted. Open cards from the last 30 days are checked, so
the first minute after release can close a batch of old ones.

## What it looks like
Owner, 2026-12-29: "you should add the green line to the cards leadflow closes". On the boards, a card LeadFlow closed plays
the same done moment as an AI teammate's card (DONE stamp), then folds into the green line with the reason: "Team arrived
9:12 AM, closed by LeadFlow". Click the line to open the card again. Follow-up the same day (owner: "all cards
stay open until you scroll past it"): see `2026-12-29-cards-stay-open.md`. Cards a person marks done look as before.

## Files
Screen: `client/src/baseboard/leadflowClosed.ts` (new), `DoneReceipt.tsx`, `BoardCard.tsx`, `BoardSystemCards.tsx`,
`client/src/pages/CommandChatExactLive.tsx`. Server:
`server/selfClosingRules.ts` (the rules), `server/selfClosing.ts` (the check), `server/boardCardActions.ts` (one new
function), `server/cleanerRouter.ts`, `server/teamAppFieldJobStatus.ts`, `server/internalCron.ts`,
`server/launch27ChangeWatch.ts`, `client/src/components/Launch27ChangeCard.tsx`.

## Database cost (measured on a local copy with 40,000 messages, 6,000 missed calls, 50,000 calls)
A normal minute is about 14 small reads and 11 RU; the full look once an hour about 200 RU; about 20,000 RU a day.

## Known limits
- Calls are only logged for numbers LeadFlow knows, so some callbacks still need a click.
- Portal messages and emails do not close just because someone replied.

## Rollback
**Code:** undo this release's commit with the usual release process. Cards already closed stay closed.

**Database:** none needed (no table changes). Optional, owner only, and only after the code is undone:
`docs/claude/rollback/self-closing-cards-reopen.sql` reopens just the cards LeadFlow closed.
