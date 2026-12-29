# AI cost change 3: never pay twice for the same translation or call summary (2026-12-29)

Owner-approved ("I also approve the new database table for persistent translations and schedule call summaries").

## What changes
A new table, `ai_saved_answers`, keeps the finished answer with a fingerprint of the exact text it was made from. The same
text later, also after a restart or for another person, gets the saved answer. When the text changes, it is made again.

| Content | Before | Now |
|---|---|---|
| English line under Spanish texts | Lost at every restart; only the newest 1,000 kept | Saved for good |
| Call summaries on the schedule | Written again on every schedule load | Written once for the same calls; a new call makes a new one |
| Cleaners' checklist in Spanish or Portuguese | Translated again on every opening | Translated once |
| Cleaners' job notes in Spanish or Portuguese | Translated again on every opening | Translated once |

Failed answers are never saved. If the table cannot be read or written, everything works as before.
What the AI is asked, the wording people see, and who may see a job or its notes do not change. Not touched: the salesperson.

Only the text translations are on the Claude bill. The other three are on the OpenAI bill.

## Files
`server/savedAiAnswers.ts` (new), `smsTranslate.ts`, `schedulingRouter.ts`, `cleanerRouter.ts`, migration `0113_create_ai_saved_answers`.
Tests: `server/savedAiAnswers.test.ts`, `server/savedAiAnswers.localdb.test.ts` (new), `server/aiUsageSteps.test.ts`.

## Risk
A summary or translation that came out poorly stays until its text changes. Before, a reload could give another wording.

## Rollback
**Code:** undo this release's commit with the usual release process. The table can stay; nothing else uses it.

**Database (optional, only after the code is rolled back):** `docs/claude/rollback/ai-saved-answers.sql` drops the table.
What is lost: saved translations and summaries, which are made again when needed.
