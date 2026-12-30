# Cards 1: an AI teammate looks at its card again when something changes (2026-12-30)

Owner: "Build all five fixes". A teammate worked a card once, right after it came in, and never read what happened later.

- A new text, call, booking change, added step, call result or unanswered staff message on an open card brings the same
  teammate back after a quiet moment. They tick what is done, close the card, or say what is left now.
- Nothing closes by age. A card a person claimed is closed only by that person. A waiting reminder keeps a card open.

## Corrections before release (owner, 2026-12-30: "make all six corrections before we release anything")

Decided in code, before any AI call (server/maya/cardNews.ts):

- **No loops.** An AI's own steps, booking changes and messages never wake it on the same card. News that is only an AI's work
  (a call result, a step added to the customer's other card) wakes it at most twice in a row, until a customer or coworker does
  something. The second time it is told to name who has to act.
- **Ask before calling** (owner, 2026-12-30: "it should not be able to call without permission either"). From a card an AI never calls anyone
  (customer, team, cleaner or staff) on its own; it says who it would call and what it would say. Before, only same-day cards had
  this rule. A person's yes, or telling it to call, is the OK. Unchanged: team texts, ETA requests, Instinct's own texts, and the
  automatic same-day texts and calls.
- **No repeat calls.** From a card, an AI can't call the same number again unless something came in since or a person wrote.
- **At most five looks in a day at full speed**, then an hour apart. A coworker's message on the card is never held back.
- **What isn't news by itself:** the same automatic reply again, a double send, "Liked …" on a statement, a plain thank-you to a
  statement, our own unanswered call. They are told with the next real news. "Ok", "yes" and a thumbs-up always count.
- **Emails wake a card, as texts do**: the customer's emails, and a coworker's reply from Gmail or LeadFlow. When a booking has
  both the email and the phone, an email also wakes the text card and a text wakes the email card.
- **Cards nobody ever picked up.** An unclaimed task older than 30 minutes with no teammate on it belonged to no one. Each is
  now picked up once, one at a time, and the teammate is told it isn't new.
- Two texts in the same second: the second could be missed until the next text. Fixed.

Limits: an email in a new Gmail conversation is only noticed when Instinct took it. Only the newest email in a conversation is
seen when Instinct didn't take it.

## Cost

One AI turn per change, none when nothing is new. Right after the release, open cards with newer activity are each looked at
once, one a minute. In `ai_usage` these turns have the kind `look:<card kind>`, so they can be measured apart.

## Files

server/maya: cardFollowUp.ts (new), cardNews.ts (new), followThrough.ts, timers.ts, live.ts, cardAdmin.ts, handoffs.ts.
Tests: server/cardFollowUp.localdb.test.ts, server/cardNews.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
