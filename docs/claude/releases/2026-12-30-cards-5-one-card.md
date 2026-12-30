# Cards 5: one job on one card across texts, emails and calls (2026-12-30)

Goes on top of Cards 4.

- A teammate on a task card is shown the same customer's other open task cards (same phone or email, also through their
  bookings) and says when one is the very same job. The newer card is then closed into the older one, which gets its message
  and any step it didn't have.
- Kept apart: a different request (new day, new card), a cleaner's phone, booking changes, declined payments, and a newer card
  that a person has, that someone is on, or that has a reminder waiting.

## Corrections before release (2026-12-30)

- **Two issues about one appointment stay two cards.** The teammate is told so in both places where it decides.
- **Nothing is lost in a merge.** The older card gets the whole message (it was cut at 1,500 characters), everything said on the newer
  card, its files, what was already done there and what the teammate still had to say.
- **Every open step moves over**, unless the teammate says the older card already has it. Before, a step it forgot to name was
  ticked without anyone doing it. A money step always moves over, unless the older card has the very same one.
- **Anything waiting keeps the newer card open:** a message or call with buttons still to click, an OK, a question, a plan, a group text, an invoice set-up, a colleague, a
  reminder, a person's ownership, or something that didn't go through.
- What someone already sent, or chose not to send, with the buttons on the newer card is written on the older one. An open step that
  moves over is settled before the older card's own buttons can close it.
- The older card's teammate comes back to it once, because of the merge. A person who has it is tagged.

## Limits

- Whether two cards are the same job is the AI's judgment. When it's wrong, the closed card can be reopened as today.
- A merged email card is answered from the card that stays, as a new email rather than in the old email thread.

## Cost

One turn on the older card after a merge, in place of all later turns on the second card; otherwise only a few more lines to read when the customer has another open card.

## Files

server/instinct/sameJob.ts (new), server/maya/followThrough.ts. Tests: server/sameJob.localdb.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
  Cards already closed into another one stay closed; their message and open steps are on the card that stayed open.
