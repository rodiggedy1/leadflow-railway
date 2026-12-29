# Cards with a clear rule answered without AI (AI cost change 6)

Owner-approved 2026-12-29 ("Build steps 6 and 7"). Released on its own, after the skip and cancel fix.
**No switch** (owner, 2026-12-29: "just remove the switch"): it works from the first new card after the release.

## What it does

Some cards have one clear answer that is already in LeadFlow's records. LeadFlow writes that answer itself, in the teammate's
message under the card, without paying for an AI turn.

| Card | LeadFlow answers when | Otherwise |
|---|---|---|
| Gmail signed out, inbox alerts off or ending, sync found missing cleanings | Always: what broke and what a person needs to do | Alerts ending in under 13 hours go to the AI |
| A change made in Launch27 (moved, cancelled, added) | The days are after today: says it already matches, or exactly what is different | Changes that touch today, new bookings and visits it can't find go to the AI |
| Late, no-show and ETA cards | The team is there or on its way; the ETA is on time and the customer was told; or an earlier card for the same cleaning was answered in the last 30 minutes, is still waiting, and nobody has written there since | Everything else goes to the AI. A call result that says late, unclear or no answer always does, unless the team has since arrived |

Every other card (customer texts, tasks, missed calls, lockouts, ratings, portal messages, applications) always goes to the AI.

## What it never does

It never texts, calls, emails, charges, closes a card or changes a booking. When a person is needed, the card stays open and
the staff online are tagged, as when the AI asks. A question asked under the card is still answered by the AI. If a record
can't be read, the AI works the card.

## Risk

Low to medium. On these cards the AI sometimes did something extra, such as texting a team. LeadFlow only writes the answer.
It has not been compared with the AI on real cards first, because the side-by-side comparison went with the switch.

## Files

server/maya/ruleCards.ts (new), server/maya/followThrough.ts, server/selfClosing.ts (one function shared).
Tests: server/ruleCards.test.ts, server/ruleCards.localdb.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this release's commits with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
