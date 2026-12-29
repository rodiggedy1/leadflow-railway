# AI cost change 1: one shared copy of the AI teammates' instructions (2026-12-29)

Owner-approved to build ("Approved. Build Change 1 on its own branch"). Not to be released without the owner's approval.

## What changes
Each AI teammate's instructions are almost the same text, but the name came first, so the AI stored and charged for a full
copy per teammate. Now the common part goes first, word for word the same for everyone, and is kept for an hour. What is only
for one teammate (name, job, chat, voice, manager line, pages, duties) follows under YOUR ROLE.

- Nothing is left out: a test compares every line of every teammate's own instructions on every board.
- Tools, data, history, permissions and approvals are the same. Each kind of card is offered the same tools as before.
- `ask_teammate` now lists all teammates for everyone, so the list can be shared. Asking yourself was already refused in
  code and still is.
- Not touched: the salesperson, Instinct, the incoming-text webhook, the call list and the task list.

## Files
`server/maya/chat.ts`, `live.ts`, `morning.ts`, `followThrough.ts`, `handoffs.ts`. Tests: `server/sharedInstructions.test.ts`
(new) and five existing tests whose pinned wording changed.

## Risk
The order of the instructions changes, so wording of answers can shift a little. Each stored copy costs more to write
(one hour instead of five minutes); if teammates worked less than about once an hour the saving would shrink.

## Measuring
Run the cost query in the TiDB console just before the release, and again a full day after. Expected: about $10 a day less,
seen as fewer cache-write tokens on the first AI call of each teammate session (Q2 and Q5 in `docs/claude/ai-cost/step-queries.sql`).

## Rollback
**Code:** undo this release's commit with the usual release process.

**Database:** none needed. No table, data or setting changes.
