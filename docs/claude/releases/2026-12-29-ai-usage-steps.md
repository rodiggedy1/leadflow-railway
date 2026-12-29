# AI cost monitoring, Step 0: a step-by-step record of every AI session (2026-12-29)

Owner-approved 2026-12-29 ("I approve A — the new `ai_usage_steps` table … permanent infrastructure for monitoring and
optimizing AI costs"). Branch `claude/ai-usage-steps`, from `main` bf9c4938. Not deployed.

## What changes for customers, staff and the AI
Nothing. Every request sent to the AI is byte-for-byte the same (a test compares them with and without the recording).
No change to prompts, tools, models, caching, texts, calls, cards, approvals or scheduled jobs.

## What it records
One new table, `ai_usage_steps`, numbers and labels only (no message text, no names, no phone numbers):
- one **call row** per AI request: model, fresh input, cache read, cache write (and its 1-hour part), output, stop reason,
  time taken, and the size in characters of the instructions, the tool list, the number of tools, and the conversation sent;
- one **tool row** per tool run: tool name, size of its answer in characters, time taken, failed or not, cut for size or not.
Each row points to its session row in the existing `ai_usage` table (`usageId`). Covered: board teammates (cards, chat,
meetings), Instinct texting replies, and the salesperson.

## How it is written
- One extra multi-row INSERT per AI session (up to 100 rows per statement), after the existing `ai_usage` row.
- Logging can never stop or slow the AI: it runs after the work is done, every error is caught, and a failure only logs
  `[ai-usage] steps not recorded` at most once every 10 minutes. Tested with the table missing: the AI turn still succeeds
  and the `ai_usage` row is still saved.
- The existing `ai_usage` table, its rows and its writes are unchanged.

## Estimated extra database cost
Assumptions: about 300 teammate sessions a day (about 6 AI calls and 6 tool runs each), about 1,059 Instinct calls a day
(1 row each), TiDB Serverless at about $0.10 per million Request Units, about 10–20 RU per multi-row INSERT.
- Rows: about 5,000 a day, in about 1,400 INSERT statements.
- Writes: about 15,000–30,000 RU a day, roughly **$0.002–$0.003 a day (about $0.10 a month)**.
- Storage: about 180 bytes a row with its 2 indexes, about 1 MB a day, about 30 MB a month, about 330 MB a year —
  well under $0.10 a month even after a year.
- Reads: none by the app. Only the owner's console queries below read it.

## Production effects
- Database: migration `0112_create_ai_usage_steps` creates the new table (CREATE TABLE IF NOT EXISTS, create-only, verified
  by the migration runner's checks). No other table is touched.
- Every Production deploy also does the usual things listed in CLAUDE.md (migration runner, Vapi re-register, jobs restart).

## Checks (all offline, no keys, no internet)
- New tests: `server/aiUsageSteps.test.ts` (17 tests) and `server/aiUsageSteps.localdb.test.ts` (3 tests on a throwaway local
  TiDB, including the real migration runner: applies once, skips on the next deploy, leaves `ai_usage` unchanged).
- Existing usage tests: `server/aiUsage.test.ts`, `server/aiUsage.localdb.test.ts` pass.
- Full suite: no new failures against the baseline. 8 tests in `server/cleanerRunningLate.test.ts` fail today on unchanged
  `main` too (they depend on the date and time); not related to this change.
- Type check: 580 errors, same as the baseline. Safety-guard self-test: 71/71 pass. Build: OK.
- The 7 console queries below were run against invented rows on the local TiDB; the dollar figures were checked by hand.

## Rollback
**Code rollback (owner):** revert the release commit on `main` with the usual release process. The app stops writing
steps; nothing else changes. The table stays (migrations are forward-only) and does no harm.

**Database rollback (owner only, optional, separate):** only if the owner wants the table gone after the code is reverted:
```sql
DROP TABLE ai_usage_steps;
```
Do not drop it while the new code is live: the app would only log the once-every-10-minutes warning, but the migration
runner would recreate it on the next deploy.

## After release (owner)
1. Let it run for one full day.
2. In the TiDB console, run the queries in `docs/claude/ai-cost/step-queries.sql` (read-only), one at a time:
   - Q1 cost per kind of work; Q2 what the first AI call carries; Q3 how cost builds call by call;
   - Q4 tool answer sizes and times; Q5 1-hour versus 5-minute cache writes; Q6 dollars per day (savings tracker);
   - Q7 check that every session has its steps.
3. Send the results; they decide the order and the expected savings of items A–E.
4. Optional: so Maya's `look_up_data` can read the new table, re-run step 2 of `docs/claude/lookup-user/` (same prefix as
   before) and run only the new `GRANT SELECT ... ai_usage_steps ...` line it prints.
