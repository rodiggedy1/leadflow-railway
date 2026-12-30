# One AI per card, and "I'm on it" wording (2026-12-30)

Branch: `claude/one-ai-voice` (from main 7ae0e2d84ad52ca932fb71f0c0d35271aafdbf8f).

## What the owner asked
- "maya handled it and then grant completed. two ais for the same problem"
- "the language of the agents is always "can someone handle this" vs "i'm working on this now" or I'm taking care of this"
- "if it's something they are doing the language should reflect it"

## What changes
1. **One teammate per booking-change card.** The 15-minute re-check that ticks and closes booking-change cards
   (server/instinct/changeFlags.ts) now does it in the name of the card's own teammate (Maya), not Grant.
   Same rules, same timing; only the name on the tick and on "closed by" changes.
2. **First-person wording when the agent is doing the work.** The one-line intro an agent writes on a new card
   (server/boardAgentLines.ts) is told when that agent is handling the card herself (Maya, on a customer task nobody
   else has claimed). She then says what she is doing ("I'm moving her cleaning to 12:30 now"), never
   "can someone grab this". "Can someone…" stays only for things a person must do.

## Not changed
- No database change, no new tables, no settings or switches.
- No customer texts, no pricing, no scheduled-job timing, no integrations.
- Inbound-text webhook, call list and task list files: no change.
- Lines already written on old cards stay as they are (lines are written once and never rewritten). New cards get the new wording.

## Tests
- boardAgentLines.test.ts: new tests for the "handling it herself" facts and wording, and that it is off once a person
  claims the card, once it is finished, for another agent, and when Instinct already did every step.
- agentPostDesign.test.ts: the pinned-instructions check now allows exactly this wording change.
- bookingAutopilot.localdb.test.ts: cards ticked and closed by the re-check now show Maya.

## Code rollback
Re-release main as it was: 7ae0e2d84ad52ca932fb71f0c0d35271aafdbf8f.

## Database rollback
Nothing to undo. No schema or data change. Cards ticked or closed as Maya while this was live keep that name.
