# Reschedules are made, not asked of the team (2026-12-30)

A customer emailed asking to push tomorrow's arrival to a later window. The AI teammate texted the cleaning team to ask first
instead of moving it. The owner: "it should not do this it should just reschedule for the client."

## What changed

Two lines of the AI teammates' work list (server/maya/followThrough.ts), the one they follow on every card:

- **16. Reschedule request** now covers the portal, texts, emails and calls (it said "portal" only). Move the cleaning with the
  booking change, the same way Instinct does. Never ask or text the team first, and never wait for them to say yes.
- **21. Arrival time change** (also for tomorrow): do it right away and confirm. Never ask or text the team first. LeadFlow tells
  the team itself.
- Only when the booking change says it can't be done (no slot, a clash) is it left for a person, with what was found.

## Not changed

The booking change itself, its checks, the confirmation to the customer and the team notice LeadFlow already sends. Instinct (the
texting AI) already moved these directly. No new tool, permission or switch.

## Already-open card

The card in the screenshot was handled before this release. Someone needs to move that arrival by hand, or tell the teammate in
its thread to move it.

## Also in this release: one line from the change card

The change card release kept My Home cards open by passing the "fold" setting twice on one line of
client/src/pages/CommandChatExactLive.tsx. It worked, but it added one type-check error (580 instead of 579). It is now written
once (`keepOpen ? null : …`). Same behaviour: My Home change cards stay open, every other card folds as before.

## Tests

- server/agentFollowThrough.test.ts: a new check for the two lines.
- server/changeCards.test.ts and server/leadflowClosedCards.test.ts: the expected wiring line updated to the single setting.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No tables, columns or settings.
