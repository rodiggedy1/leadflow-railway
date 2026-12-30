# Text card in Threads: always a Send button, cleaner look (2026-12-30)

Branch `claude/thread-send-card`, from main `26a88922` (the Felix pause).

## What the owner asked
"this card is ugly. this is in threads. plus there is nothing to click to send the the text on the card."
"and also make the card better looking"

## What changes
1. **The buttons always show.** Before, a text an AI teammate wrote for a card showed no Send button when something
   else on the card was still open ("Something else on this card is still open."). Now Send it / Don't send are always
   there. When something else on the card is still open, the click sends the text and the card stays open (a small line
   says so), so nothing on the card is buried. Same on the board card and in the task popup.
   Unchanged: an undecided refund or fee, a booking warning, or something the customer asked for after the text was
   written still hold the buttons back with a short reason, as before.
2. **New look in Threads**, and on the board where the same message card stands on its own under a card (owner: "if
   there is a place that uses this card on the board put it on the board as well"). Board cards that carry the message
   inside their own frame (customer tasks, with more data) keep their look; only their buttons follow point 1. One line for who it goes to (name, then number), a "Needs your OK" tag, the text shown as
   an outgoing text bubble, and the two buttons. After the click: "Sent" tag and "Jo Park sent it · time".
   Emails and calls show the same way, in a plain grey box with the subject.

## Files
- shared/cardSends.ts: the "still open" block removed; new `cardSendKeepsOpen` and its note.
- server/maya/cardSends.ts, server/maya/followThrough.ts: the click passes `keepOpen`; then the card stays open and the
  teammate's work is marked as waiting on staff (the same path a send that doesn't close the card already used).
- client/src/baseboard/CardSends.tsx, client/src/baseboard/board-card.css: the new thread card (`.bcd-send*`, scoped).
- Tests: server/cardSends.test.ts (rules + the card on screen), server/cardSends.localdb.test.ts (the click sends and
  the card stays open).

Nothing changes in: the inbound-text webhook, call list, task list, database tables, scheduled jobs, wording of any
customer text, or who may click.

## Rollback
- **Code:** re-release main `26a88922358c2784d656c4b6d92ea65ca67d1712` (the Felix pause stays in).
- **Database:** none. No tables, columns or saved settings change.
