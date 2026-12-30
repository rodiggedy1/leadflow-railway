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
- **"Short gap" is a step when we picked the date** (the new date is close to another cleaning). It goes once the schedule changed. Answers: Keep both /
  Schedule adjusted.
- Neither is asked of a coworker who requested the change in the chat: they saw it there.
- **Fees and money:** a teammate may record a coworker's decision only when they said it in words ("no fee", "charge her").
  Before, any message in the thread was enough. An OK'd text no longer ticks a schedule conflict that is still there.

## The confirmation goes out by itself when the customer asked (owner, 2026-12-30)

- **When a teammate moves, skips or cancels a cleaning, or changes extras or instructions, from a card because the customer
  asked for it, LeadFlow's standard confirmation goes to them by itself.** The same wording Instinct uses. They emailed: it is
  a reply in that same email conversation. Otherwise it is a text.
- **LeadFlow checks that they really asked.** The teammate quotes the customer; the code finds those words in what the customer
  wrote in the last 14 days (their texts, the card's email, their portal request). A new date must be in their words, or in our
  offer they said yes to. If not, nothing goes out and the message waits on the card with Send it / Don't send.
- **Not while someone in the office is texting them** (the AI pause): then it waits on the card too. An email reply still goes.
- **It couldn't be sent:** the change stays made, and "Tell the customer about this change" stays open.
- **Short gap, date picked by the customer:** only a note; it doesn't hold the card open. Also for changes Instinct makes.
- **The click settles "customer not told":** Send it means told, Don't send means no need. A separate card that only waited for
  that closes too. A conflict, short gap, fee or money question is answered first, then the buttons show.

## Limits

- "We texted them about that date" is read from the date or weekday in our text. A text without one leaves the step open for
  one tap or for the teammate.
- A phone call where the customer was told isn't recognized by code unless a teammate made it from the card; the teammate or
  one tap records it.
- What a customer asked for on a phone call isn't searched: that confirmation waits for a click.
- "Two days later" names no date, so it waits for a click.

## Cost

A confirmation that goes out by itself saves the turn that would write it. One Grant turn when a conflict or short gap is the only thing left, one Maya turn when a customer still isn't told after an hour.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
  Steps added to open cards stay as ordinary steps, which the previous version reads.
