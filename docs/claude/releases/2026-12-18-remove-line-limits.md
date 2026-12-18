# Agent lines use the salesperson's AI call, unrequested limits removed, no black board scrollbar (2026-12-18)

Branch `claude/release-skills`, on top of `main` 942565a2. Release it with the usual owner steps, expecting `main` at
942565a2.

## The problem
- After 942565a2 the board cards showed no agent line at all.
- **Cause:** the line code made its own AI call with model `claude-haiku-5-5`. No line ever came back from it on
  production.
  - Before the card redesign this was hidden: when no line came back, the card showed a line written in code.
  - After the redesign it showed as "typing…" forever, and after 942565a2 as blank.
- The salesperson AI works on production with the same key.

## What changes
- **Agent lines (`server/boardAgentLines.ts`).** The line is now written by the salesperson's own call,
  `runInitialLeadDraftOn("messages_api", …)` in `server/instinct/claudeAgentClient.ts`, unchanged.
  - This means the same model (`claude-sonnet-5-5`), room, effort, answer format and error handling as the salesperson.
  - The file's own Claude call and its own model and token settings are removed. Nothing new is added.
- **Unrequested limits removed:**
  - every waiting line is written straight away (it was 4 at a time);
  - no 3,000-line memory cap;
  - lines are never cut short (the 300-character cut and the "under 200 characters" instruction are gone; the AI is
    still asked for "one or two short sentences");
  - no 30-second give-up of its own.
- **Board scrollbar (`client/src/baseboard/baseboard-board.css`).** The black scrollbar inherited from the old dark
  Command Chat page is hidden on the boards. The feed still scrolls with the mouse wheel or trackpad. The old Command
  Chat page is unchanged.
- **Skills** (instructions for Claude, no effect on the app):
  - `.claude/skills/release-restrictions`: list every restriction, assumption and blocker before each release;
    unrequested restrictions are recommended, never built in;
  - `.claude/skills/board-agents`: agents are AI, no fixed lines, no "typing…" text, no unrequested caps.

## Restrictions, assumptions and blockers

### Restrictions in the changed code
| What it does | Where | Who asked |
|---|---|---|
| A failed line is retried after 1 minute | `server/boardAgentLines.ts` `RETRY_MS` | Owner approved 2026-12-18 |
| The AI settings (model, room, effort, refusal and cut-off handling) are the salesperson's | `server/instinct/claudeAgentClient.ts` `runMessagesApiDraft` | Owner: "reuse what we already have" |
| An answer shorter than 8 characters is treated as a failure and retried | `boardAgentLines.ts` `readLineAnswer` | NOT asked: recommendation (it stops a blank or "ok" from showing as a line) |
| What the AI reads is trimmed:<br>• name 60 characters<br>• titles and steps 160<br>• their message 800<br>• call transcript 1,500<br>• our reply 400<br>• status 500 (1,000 for cards with no message)<br>• card message 900<br>• each detail 300<br>• each past message 300<br>• last 8 messages<br>• messages up to 15 minutes after the request<br>• all facts 7,000 | `boardAgentLines.ts` `taskFacts`, `cardFacts`, `noteFacts`, `recentConversation` | NOT asked: recommendation (keeps each AI call small and fast) |
| The status text the board sends is capped: 500 characters for task and card lines, 1,000 for note lines; agent name 40, subject 80 | `server/opsChatRouter.ts` `boardAgentLine`, `boardCardLine`, `boardNoteLine` | NOT asked: recommendation |
| The board feed's scrollbar is hidden | `client/src/baseboard/baseboard-board.css` | Owner asked 2026-12-18 |

The three "NOT asked" rows are waiting for the owner's decision.

### Assumptions
- **The salesperson's call works for lines on production.** It works there for the salesperson, with the same key and
  model. This could not be tested against the real AI from the development sandbox.
- **Cost:** each line is one salesperson-sized call to `claude-sonnet-5-5` at low effort. That costs more per line than
  Haiku would, but Haiku never returned a line.
- **Usage log:** each line adds one `[claude-usage]` line to the production log, the same as each salesperson reply.
- **Memory grows until the next restart.** Lines are kept in the server's memory with no cap. Every deploy clears them.
- **Many lines at once.** A board with many new cards sends that many AI requests at once. If the AI service turns
  some away, those lines retry after 1 minute.

### Blockers
None.

### What happens when the AI fails
The card shows the agent's name and time with no line, and tries again a minute later. There is no backup text and no
"typing…".

### Not in this release (recommendation)
The board-sorting AI (`server/boardRouting.ts`, `BOARD_SORT_MODEL`) makes its own call with the same
`claude-haiku-5-5` model. It most likely fails on production the same way, in which case conversations stay where the
rules put them. Recommend moving it onto the same salesperson call, separately.

## Checks
- **Related tests:** 110 of 110 pass, offline. They now check that the line goes through the salesperson's call (its
  model, room and effort).
- **Type check:** 581 errors, the same as the baseline.
- **Build:** passes. The only warning is the old duplicate `customerNotes` warning.

## Rollback
- **Code:** redeploy 942565a2 in Railway.
- **Database:** nothing to undo; nothing is written.
