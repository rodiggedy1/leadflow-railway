# AI cost change 2: shorter tool answers, nothing left out (2026-12-29)

Owner-approved ("Proceed immediately with Changes 2, 3, 4 and 5").

## What changes
- Lists the AI teammates read are written as a table: each field name once instead of on every record. Same records, same values.
- An answer that is word for word one already read in the same request points to it instead of being repeated.
- One very long database record used to be too big to read at all. Now its start is shown, with how to read the rest in parts.
- `board_history`: with many matches, every best match is listed and the weaker ones (fewer of the words) are counted;
  asking with `all` lists them all. (Undone the same day: every match is listed again, see 2026-12-29-restore-ai-work.md.)
- `open_tasks` can be asked for one customer. Without a phone it lists everyone's, as before.
- `read_customer` still gives the whole conversation; what is open and booked now comes first.

Not touched: the salesperson, Instinct, the incoming-text webhook, the call list, the task list, permissions and approvals.

## Files
`server/maya/leanAnswer.ts` (new), `chat.ts`, `live.ts`, `tools.ts`, `boardMemory.ts`, `dataLookup.ts`.
Tests: `server/leanAnswers.test.ts` (new), `server/agentDayTexts.test.ts`.

## Risk
The AI reads lists in a new layout. It is told how, in the instructions all teammates share.

## Expected saving
About $8 a day (estimate, range $6 to $10).

## Rollback
**Code:** undo this release's commit with the usual release process.

**Database:** none needed. No table, data or setting changes.
