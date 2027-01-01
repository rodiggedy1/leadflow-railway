# AI cost: "Haiku works, Sonnet for hard cases" + Phase 4 (2027-01-01)

Goes on top of main 67d9d2677. Branch: `claude/ai-cost-haiku-works`. The owner: "Haiku works, Sonnet handles complexity …
Fix the Phase 2 execution problem … Preserve functionality … Complete Phase 4 as part of this work … Settings and
measurement … The immediate target is below $15/day, without sacrificing functionality."

## Why

Last 24 hours before this change: $33.70. Three jobs were $23.33 of it, all on Sonnet 5.6: new cards $9.45 (56 sessions,
3.41 AI calls each), card reassessments $7.63 on Sonnet (+$0.26 for Haiku's checks) and board answers $6.25.
Haiku 5.5 costs 1/20 of Sonnet 5.6 per token (up to 100K tokens per request).

## What changes

1. **New choice in Settings → General → AI models: "Haiku works, Sonnet for hard cases"**, for new cards
   (`card_work`), card reassessments (`card_recheck`) and board answers (`board_answer`), each chosen on its own.
   It is the new default for those three. Every other job is unchanged.
   - Haiku does the work from start to finish with **every tool the teammate already has** (nothing removed, no new approval
     step, automatic customer confirmations stay automatic, every check in the card runner unchanged).
   - Haiku has one extra tool, `hand_to_sonnet`, for requests that are ambiguous, conflicting, complicated, sensitive or need
     judgment beyond it. Its description says plainly that a straightforward reschedule, skip, note, visit instruction or team
     notice is Haiku's to do. Using a tool never forces Sonnet by itself.
   - When Haiku hands over, or can't finish (an AI error, a refusal, the step limit), **Sonnet 5.6 carries on from where
     Haiku got to**: the same conversation with everything Haiku looked up (reused, not read again) and a note saying why.
     The step Haiku was asking for when it handed over never runs. **An action that worked is never done again**: the same
     call (same tool, same details) is answered "Already done" instead of running.
   - **Sonnet from the start** (no Haiku) for work code can tell is sensitive: payment-recovery cards, a card with an open
     money step, an open conflict / fee / money flag, and work being resumed after an earlier try.
   - Going back: pick Sonnet 5.6 for any of the three in Settings; it applies within 30 seconds, no redeploy.
2. **Phase 2 execution fix** (why new cards averaged 3.41 AI calls):
   - The card notes now lead with `resolve_card`: give every step and how the card ends in one call; LeadFlow does the steps
     in order with every check and finishes only if all worked (unchanged behavior of resolve_card).
   - Acting and finishing in the **same** call is allowed: `finish_card` may come last after other tools, and counts only
     when everything before it worked. If one didn't, `finish_card` isn't run and the AI is told why, so it decides what to do.
     (Before, the notes said "call finish_card, by itself", which forced an extra AI call on every card.)
   - The preloaded customer records are described as current ("don't read them again; look up only what isn't there").
3. **Phase 4: no AI when code can tell nothing needs doing.** Already in main and kept: closed cards, minor news, the AI's
   own work, waiting timers on closed cards, cards Instinct fully handled. New: a **repeated reminder** — the same check by the
   same teammate on the same card within 30 minutes, with nobody (staff or customer) writing since and the last try not
   failed — is settled by code with no AI call. A reminder a person asked for is always looked at. The original roadmap's
   "quick Haiku check" items are covered by Haiku now doing reassessments itself.
   **Left out on purpose:** "timers with no time fire at the start of the working day" — it changes a scheduled job and
   the hour was never picked. Say if you want it, and at what hour.
4. **Measurement** (`docs/claude/ai-cost/cost-by-kind.sql`, parts 9 to 9e): hand-overs and why (`asked`, `failed`,
   `sensitive`, `resumed`), escalation rate, corrections (Sonnet carried on after Haiku had already done something that
   worked), AI calls per session and per piece of work, spending by model (Haiku's over-100K price shown apart), and work code
   settled with no AI. Recorded as extra rows in the existing `ai_usage_steps` table (row types `route` and `skip`) and an
   `ai_usage` row with model `code` for a code skip. **No schema change.**

## Expected cost (estimate; measure after release)

If Haiku finishes about 80–85% of the three jobs and Sonnet carries on for the rest, those three go from about $23/day to
about $5–7/day, so the day from about $34 to about $15–17, lower with fewer calls per card. It depends on how often Haiku
hands over and on request sizes (Haiku costs 5x for a request over 100K tokens: part 9d shows it). **Not measured with the
real models**: tests here are offline with a scripted AI. Watch parts 9b and 9d for the first days.

## Important after release

If Settings → AI models was ever saved, the three jobs keep their saved choice (Sonnet), and the new default does not apply.
Open Settings → AI models and pick **"Haiku works, Sonnet for hard cases"** for New cards, Card reassessments and Board
answers.

## Files

`shared/aiModels.ts`, `server/settingsRouter.ts`, `client/src/pages/SettingsExactLive.tsx` (choice + price note),
`server/maya/chat.ts` (hand-over, carry-on, no repeats, finishing after the work), `server/maya/followThrough.ts` (routing,
card notes, repeated-reminder skip), `server/maya/handoffs.ts` and `server/maya/cardAdmin.ts` (wording),
`server/maya/cardDuty.ts` (repeated-reminder rule), `server/aiUsage.ts` (route/skip rows), the cost query, tests
(`server/aiCostHaikuWorks.test.ts`; Phase 2/3 tests updated to the approved new defaults and wording).
Untouched: Felix (still paused), the texting AI and salesperson, scheduled jobs, integrations, pricing, payments, customer
message wording, the protected files.

## Checks

Offline tests: new file 100% pass; full suite no new failures against main (one timing test in the salesperson failed once in
the full run and passes on its own; it is not touched). Type check 579 (unchanged). Build OK. Guard self-test 70/70.
Protected files: no change.

## Rollback

- **Code:** fastest: Settings → AI models → Sonnet 5.6 for New cards, Card reassessments and Board answers (within 30
  seconds). Full: revert this commit on main and release again.
- **Database:** none needed (no schema change). The extra `route`/`skip` rows in `ai_usage_steps` and `code` rows in
  `ai_usage` are harmless counts and can stay. Optional, to reset every AI model choice to defaults (this also clears any
  other choices saved there):

  ```sql
  DELETE FROM app_settings WHERE `key` = 'aiModelRouting';
  ```
