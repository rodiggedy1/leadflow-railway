# Cards 3: a booking change's warnings are steps on the card (2026-12-30)

Goes on top of Cards 2.

- A schedule conflict, a possible late fee or money on a changed booking is a step on the card.
- Conflicts are checked again every 15 minutes, without AI. A solved one is ticked, and a finished card closes. A card with
  only a conflict left goes to Grant.
- Fees and money: a person answers with one tap. Nothing is charged or refunded by the tap, and AI teammates can't answer.
- No fee question when we caused the change (the team was off that day, had an emergency on that job, or the office moved the
  visit there in the three days before). The reason is noted on the card.

## Cost

One Grant turn when a conflict is the only thing left.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
  Steps added to open cards stay as ordinary steps, which the previous version reads.
