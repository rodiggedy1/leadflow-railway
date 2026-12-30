# Cards 2: a reminder or a staff reply can finish the card (2026-12-30)

Goes on top of Cards 1.

- A reminder on an open card wakes the teammate with the whole card in front of them, so it can end with the card closed.
- A report from a card tags a person on duty instead of "@Instinct".
- "I handled it" in an open card's thread closes the card in the name of the person who said it. A card someone else has
  stays theirs.

## Cost

No extra turns: the reminder and the reply already used one.

## Corrections before release (2026-12-30)

- **"I handled it" ticks only what the person covered.** On a card with several open steps the teammate names the steps, or
  says the person covered all of it. When it isn't clear, it asks one question and ticks nothing.
- **Money is never settled by a general "I handled it".** A refund, charge, fee, credit, invoice or damage step stays open until
  a person says what was decided: in that message, earlier in the card's thread, or as the answer to the question about it. The
  same holds when the teammate comes back to the card after such a message, and when an OK'd text goes out. The Mark done
  button works as before.
- **The card says who it waits for:** the customer (with when the teammate checks), your OK, or you.
- **Waiting for the customer always has a check.** The teammate chooses the time, or LeadFlow does: about 3 hours when their
  cleaning is within a day (half the time left when it is sooner), the next morning within 3 days, 2 days within two weeks,
  else 3 days. The check goes by itself when they answer, and costs nothing when the card was closed meanwhile.
- **No repeated messages to the customer.** At the check the teammate is told how many of our texts are unanswered. At most
  one follow-up is proposed, always for a person's OK; after that it asks a person whether to call or close.
- **Checks that find nothing come further apart** (after three in a row: 2 hours, a day, 3 days, then weekly). They never
  stop, and a check a person asked for keeps its time.
- An OK'd text that asks the customer something leaves the card waiting for their answer.

## Limits

- Only the words are checked in code, so a decision said in an unusual way gets one more question.
- A card that waits for a coworker tags them once; it does not nag them.

## Cost (after the corrections)

A check on a customer's answer is one look (about $0.29) when it comes due and the card is still open.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
