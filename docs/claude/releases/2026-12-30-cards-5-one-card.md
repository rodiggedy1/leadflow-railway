# Cards 5: one job on one card across texts, emails and calls (2026-12-30)

Goes on top of Cards 4.

- A teammate on a task card is shown the same customer's other open task cards (same phone or email, also through their
  bookings) and says when one is the very same job. The newer card is then closed into the older one, which gets its message
  and any step it didn't have.
- Kept apart: a different request (new day, new card), a cleaner's phone, booking changes, declined payments, and a newer card
  that a person has, that someone is on, or that has a reminder waiting.

## Cost

No extra turns; a few more lines to read when the customer has another open card.

## Files

server/instinct/sameJob.ts (new), server/maya/followThrough.ts. Tests: server/sameJob.localdb.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
  Cards already closed into another one stay closed; their message and open steps are on the card that stayed open.
