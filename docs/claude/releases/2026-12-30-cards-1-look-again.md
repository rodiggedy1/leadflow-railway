# Cards 1: an AI teammate looks at its card again when something changes (2026-12-30)

Owner: "Build all five fixes". A teammate worked a card once, right after it came in, and never read what happened later.

- A new text, call, booking change, added step, call result or unanswered staff message on an open card brings the same
  teammate back after a quiet moment. They tick what is done, close the card, or say what is left now.
- Nothing closes by age. A card a person claimed is closed only by that person. A waiting reminder keeps a card open.

## Cost

One AI turn per change, none when nothing is new. Right after the release, open cards with newer activity are each looked at
once, one a minute. In `ai_usage` these turns have the kind `look:<card kind>`, so they can be measured apart.

## Files

server/maya: cardFollowUp.ts (new), followThrough.ts, timers.ts, live.ts, cardAdmin.ts, handoffs.ts.
Tests: server/cardFollowUp.localdb.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
