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
- An OK'd text that asks the customer something: see "One click" below.

## One click: Send it / Don't send (owner, 2026-12-30)

- **What an AI teammate wants to send or say from a card is shown on the card, word for word, with two buttons:** Send it /
  Don't send for a text, an email (with its subject and PDFs), a portal answer or a card link; Call / Don't call for a call.
  They are on the card, in its thread and in the task popup. Nothing goes out before a click.
  It is the same card as always: the words are in a grey panel like the customer's own message, and the buttons are in the
  card's bottom row, Send it on the right. While they wait, Claim and Mark done are one click away in Open task.
- **Either button finishes the card.** Send it sends exactly what was shown and closes the card with "Jo sent it"; Don't send
  closes it with "Jo chose not to send it". No AI turn. A booking change already made stays.
- **After Call** the card closes when the call is over. Nobody answered, or something new came up: the teammate says so on
  the card. If no result comes back within 35 minutes, the teammate checks.
- **It couldn't be sent:** the card stays open and says why. Trying again never repeats a part that already went out.
- **Never twice.** Two people clicking, or a click and a "yes" in the thread, send it once.
- **The buttons wait for everything else.** With an undecided refund or another open step, the card says what to settle first.
  Something the customer asks for after the buttons appeared is looked at first too; the click never closes it unseen.
- **Other words:** ask in the thread. The new words replace the old ones on the card.
- **A message that asks the customer something** also closes the card. When they haven't answered by the follow-up time, the
  card opens again by itself and its teammate looks at it. When they answered, nothing happens and it costs nothing.
- **Unchanged:** every text that already goes out by itself (ETA requests, Instinct's replies and confirmations, running late,
  arrival, lockout, booking texts, reminders, lead follow-ups) and texts to teams and cleaners.

## Limits

- Only the words are checked in code, so a decision said in an unusual way gets one more question.
- A card that waits for a coworker tags them once; it does not nag them.

- No check-in, late, overdue, missed-call and similar cards still close only by their own proof: the click sends or drops the
  message, and the card stays until then.
- If the app restarts in the second a message is going out, the card says it isn't certain and asks to check the conversation.
  It is never sent again by itself.

## Cost (after the corrections)

A check on a customer's answer is one look (about $0.29) when it comes due and the card is still open.
A click costs nothing; the "yes" in the thread it replaces was an AI turn (about $0.13 to $0.29).

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
  Messages still waiting for a click then show without buttons; a "yes" in the card's thread sends them as before.
