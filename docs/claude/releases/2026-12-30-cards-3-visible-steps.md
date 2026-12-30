# Cards 3: a booking change's warnings are steps on the card (2026-12-30)

Goes on top of Cards 2.

- A schedule conflict, a possible late fee or money on a changed booking is a step on the card.
- Conflicts are checked again every 15 minutes, without AI. A solved one is ticked, and a finished card closes. A card with
  only a conflict left goes to Grant.
- Fees and money: a person answers with one tap. Nothing is charged or refunded by the tap, and AI teammates can't answer.
- No fee question when we caused the change (the team was off that day, had an emergency on that job, or the office moved the
  visit there in the three days before). The reason is noted on the card.

## Corrections before release (2026-12-30)

- **"Customer not told" is a step.** When a teammate moves, skips or cancels a cleaning (or changes extras) from a card and no
  text went out, the card stays open with "Tell the customer about this change". LeadFlow ticks it, without AI, once the
  confirmation went out or we texted them about that date. Whoever made the change has an hour to do it before another
  teammate starts. Answers: Customer knows / No need to tell.
- **"Short gap" is a step** (the new date is close to another cleaning). It goes once the schedule changed. Answers: Keep both /
  Schedule adjusted.
- Neither is asked of a coworker who requested the change in the chat: they saw it there.
- **Fees and money:** a teammate may record a coworker's decision only when they said it in words ("no fee", "charge her").
  Before, any message in the thread was enough. An OK'd text no longer ticks a schedule conflict that is still there.

## Limits

- "We texted them about that date" is read from the date or weekday in our text. A text without one leaves the step open for
  one tap or for the teammate.
- A phone call where the customer was told isn't recognized by code; the teammate or one tap records it.

## Cost

One Grant turn when a conflict or short gap is the only thing left, one Maya turn when a customer still isn't told after an hour.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
  Steps added to open cards stay as ordinary steps, which the previous version reads.
