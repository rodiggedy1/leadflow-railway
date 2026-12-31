# AI cost, Phase 3: a model per job, chosen in Settings (2026-12-31)

Goes on top of main abf216e4f (Phase 2). The owner: "Proceed with Phase 3 — model routing. Introduce model selection per
function in Settings. Use cheaper models for routine work where they can reliably perform the same functions. Preserve
Sonnet for complex reasoning and escalation. Preserve all existing tools, data access, autonomous actions and approval
rules. Keep Felix paused. Preserve all Phase 1 and Phase 2 improvements. Verify actual model pricing, including
long-context pricing. Make switching models straightforward and reversible through Settings without redeployment."

## Prices (checked on Anthropic's pricing page, 2026-12-31; dollars per million tokens)

| Model | Input | Cache write (5 min) | Cache write (1 hour) | Cache read | Output |
|---|---|---|---|---|---|
| Sonnet 5.6 | 2.00 | 2.50 | 4.00 | 0.10 | 10.00 |
| Haiku 5.5, request of 100K tokens or less | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| Haiku 5.5, request over 100K tokens | 0.50 | 0.625 | 1.00 | 0.05 | 2.50 |
| Opus 5.6 | 4.00 | 5.00 | 8.00 | 0.20 | 20.00 |

- Long requests: Sonnet 5.6 and Opus 5.6 have no long-context surcharge (the full 1M tokens at the same price). Haiku 5.5
  costs 5x when one request is over 100K tokens; the count includes cached and cache-written tokens.
- Haiku 5.5 is 20x cheaper than Sonnet 5.6 per token at normal sizes. Opus 5.6 is 2x Sonnet.

## What changes

1. **Settings → General → "AI models"** (admin staff only, next to the AI salesperson's box). One drop-down per AI job,
   in three groups (customer texts, board teammates, background jobs), each showing its default and a price note.
   A change is saved in one `app_settings` row (`aiModelRouting`, created on the first save) and applies from the next AI
   call within 30 seconds: no redeploy. Choosing Sonnet 5.6 everywhere puts everything back as it was.
2. **Defaults** (everything that decides, acts or writes to people stays on Sonnet 5.6):

   | Job | Default |
   |---|---|
   | Replies to customer texts, first reply to a new lead, customer emails, calls, cleaner texts, lead follow-ups, emergency cover, Money Desk texts, staff reply drafts | Sonnet 5.6 |
   | Answers in board chat (and approved plans), working a new card, morning check and meeting | Sonnet 5.6 |
   | Coming back to a card | "Haiku checks, Sonnet acts" |
   | English under Spanish texts, card opening lines, complaint check, confirmation replies, sorting cards onto boards | Haiku 5.5 |
   | Weekly communication review | Sonnet 5.6 |

   Translation, confirmation replies and board sorting already ran on Haiku (board sorting and confirmation replies since
   their start); the new Haiku jobs are card opening lines and the complaint check, plus the card check below.
3. **"Haiku checks, Sonnet acts" (coming back to a card).** Haiku reads the card and may look things up. It may finish
   alone only with "nothing new" with nothing done, ticked, dropped, merged or scheduled. The moment it wants to do
   anything else (a text, a booking change, a reminder, resolve_card, a hand-off, a written answer), none of it runs:
   Sonnet 5.6 takes the card over from the start with the full card and every tool. Reminder-triggered looks and resumed
   work go straight to Sonnet.
4. **Sonnet takes over when a cheaper model fails.** Instinct drafts (no tools): a refusal, cut-off, unreadable answer or
   AI error on Haiku or Opus sends the same request to Sonnet 5.6 once. Board teammates: if the cheaper model fails after
   only lookups, Sonnet 5.6 starts the request again; if it had already done something, the failure stands, as before
   (nothing is ever done twice).
5. **Cost records** keep each call's real model (a handed-over request has two rows). `docs/claude/ai-cost/cost-by-kind.sql`
   now prices every call by its own model, Haiku's over-100K price included, and adds a by-model section (8).

## Not changed

- Every tool, every lookup, every autonomous action and approval rule, which cards wake an AI and when. Felix's pause.
  Phase 1 and Phase 2. Effort and answer-length settings.
- The AI salesperson keeps its own model box (Sonnet 5.6 / Opus 5.6), untouched.
- Review replies (answers to online reviews) keep their own saved agent and model; they are not in the list (weekly, low
  cost).
- Webhooks, the call and task list files, scheduled jobs, customer wording. No schema change, no migration.

## Tests

- `server/aiCostPhase3.test.ts` (offline, 19): defaults and allowed choices; model ids and prices; lenient reading of the
  saved row; 30-second copy cleared on save; defaults if the row can't be read; the salesperson's own box; Instinct
  sends the chosen model, takes a Settings change on the next request, hands a Haiku refusal / cut-off / 529 / 400 to
  Sonnet once, never retries Sonnet's own failure or a cancelled request; teammates: Sonnet restarts after
  lookups-only failures, never after an action, "Haiku checks, Sonnet acts" never runs Haiku's step; what the check may
  finish alone; wiring of every AI call, the Settings box and the cost query.
- `server/aiCostPhase3.localdb.test.ts` (local TiDB, 5): first pickup on the chosen model (Sonnet, Opus); Haiku finds
  nothing new: checked, one Haiku call, nothing posted; Haiku wants to text: nothing sent, Sonnet does the work;
  Haiku answers in words: Sonnet takes over; Sonnet chosen: Sonnet only.
- `server/boardAgentLines.test.ts`: the older tests keep Sonnet chosen; one new test for the Haiku default with Sonnet
  taking over. Five other tests updated where they quote a line this release changes (the Settings column, board
  sorting's model, the meeting's model, the session client's protected text).
- Card database suites (cardFollowUp, aiCostPhase2, agentsFinishCards): pass. Full suite: no new failures compared with
  main. Type check 579 (as main). Build OK. Guard self-test all PASS.

## Rollback

- **Quick, no redeploy:** Settings → General → AI models → choose Sonnet 5.6 for each job (within 30 seconds).
- **Code:** revert this commit on main (or redeploy main abf216e4f). Every job goes back to its previous model.
- **Database:** nothing needs undoing. The only data is the optional `app_settings` row `aiModelRouting`; old code
  ignores it. To remove it anyway: `DELETE FROM app_settings WHERE \`key\` = 'aiModelRouting';`

## Measuring

As agreed, measured together with Phases 1 and 2, with `docs/claude/ai-cost/cost-by-kind.sql` (section 8 shows each job
by model).
