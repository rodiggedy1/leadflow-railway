# Elena checks declined payments again (2026-12-29)

Owner: "Restore Elena's check". She stopped picking up Payment declined cards on 2026-12-28 (25c1f193). That release said she
could only draft the link text. She also checked the next day whether the new card was added, and wrote one reminder.

## What happens on a Payment declined card

| | Since 2026-12-28 | Now |
|---|---|---|
| First link text (Booking CRM card) | Mabel asks, the "Yes, text the link" button sends it after Confirm & send | The same. Elena doesn't ask for it a second time |
| First link text (Payments page hold) | Nobody drafts it | Elena drafts it and asks for an OK, as before 2026-12-28 |
| Looking at the customer's texts and records | Nobody | Elena |
| Next day | Nobody checks | Elena checks whether a new card was added. If not, she writes one reminder and asks for an OK |

Elena still sends nothing to a customer without a person's OK. Only new cards: declined payments from before this release are
not picked up, unless the same payment is declined again or a new card is added.

## Files

server/maya/followThrough.ts.
Tests: server/agentFollowThrough.test.ts, server/paymentLinkQuestion.test.ts, server/agentFollowThrough.localdb.test.ts.

## Cost

One AI turn when a payment is declined and one the next day.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
