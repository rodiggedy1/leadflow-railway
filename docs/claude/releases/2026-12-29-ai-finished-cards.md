# Self-closing cards, Release 2: no double work with the AI teammates (2026-12-29)

Owner-approved ("Approve both releases"). Goes on top of Release 1 (`2026-12-29-self-closing-cards.md`).

- **Your OK closes the card.** An AI teammate writes a text and asks for an OK. Once someone answers in the card's thread and
  the message has gone out, the card is marked done, if that OK was the only thing left. The teammate marks that when it
  finishes the card (one optional field), so there is no extra AI call.
  The card takes the time it was finished, so the board still plays its done moment and then folds it into the green line.
- **Finished means done.** Board cards an AI teammate fully handles are marked done in its name, as customer tasks already
  are: portal messages, unanswered alarms, check-in availability, schedule flags, low ratings, confirmed reviews.

A card stays open when the text didn't go out, something in the answer failed, a reminder was set, two texts are waiting,
another teammate hasn't answered, or a different person claimed it.

No check-in, late and overdue cards, missed calls, Launch27 changes and system cards never close on a teammate's word: only
their own proof (Release 1) closes them. New applications and lockouts stay with a person. A portal request to move or add
extras closes when the booking shows the change, or after an OK'd message.

No customer wording, ask-first rule, switch or scheduled job changes. No table changes.

## Files
`server/maya/followThrough.ts`, `server/maya/handoffs.ts`, `server/maya/chat.ts`, `server/boardCardActions.ts`.
Tests: `server/agentsFinishCards.localdb.test.ts` (new), `server/agentsCloseTasks.test.ts` (one line updated).

## Rollback
**Code:** undo this release's commit with the usual release process. Release 1 keeps working on its own.

**Database:** none needed. Cards already closed stay closed.
