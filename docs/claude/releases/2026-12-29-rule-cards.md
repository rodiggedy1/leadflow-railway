# Gmail notices answered without AI (AI cost change 6, corrected)

Owner-approved 2026-12-29 ("Build steps 6 and 7"), then corrected before release the same day. Owner: "The purpose of rule-based
cards is to eliminate unnecessary AI spending, not eliminate actions that the AI previously performed. ... If ordinary code
cannot safely reproduce the complete behavior, send the card to the AI as before." **No switch.**

## What it does

Three Gmail notices have one job: say what broke and what a person needs to do. That is what the AI's own instructions ask of it
on them ("you can't fix these. Write one plain line on what broke and what a person needs to do, once"). LeadFlow writes that
line itself and tags the staff online, as before.

| Card | LeadFlow answers | Still the AI |
|---|---|---|
| Gmail signed out | Sign in again, and where | |
| Inbox alerts could not be renewed | What to do | Any other job that failed |
| Inbox alerts ending | They renew by themselves (13 hours or more left), or they ended | Under 13 hours left |

**Every other card goes to the AI with all its tools, as before.**

## What the first version took away, and why it went back to the AI

It was never released. These cards would have been answered by LeadFlow:

| Card | What the AI does that would have been lost |
|---|---|
| Late, no-show, stale ETA and overdue cards when the team was "there or on its way" | Texting the team, getting an ETA, writing the customer's late message for an OK, checking again in 10 minutes, reading what the customer wrote |
| A second card for the same cleaning within 30 minutes | A fresh look, a new follow-up to the team, a new decision |
| An ETA the customer was already told | Reading the conversation, checking again later |
| A change made in Launch27, matching or not | Checking the records, explaining it, asking a teammate, making or preparing the change |
| Sync found missing cleanings | Looking up whether they exist, were renamed or were cancelled |

## Saving

Close to nothing: these three cards are rare. The earlier estimate (about $4.60 a day at most) came from the cards that are
back with the AI.

## Files

server/maya/ruleCards.ts (new), server/maya/followThrough.ts.
Tests: server/ruleCards.test.ts (every other card kind goes to the AI), server/ruleCards.localdb.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commits with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
