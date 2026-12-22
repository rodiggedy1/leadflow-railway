# Maya's line written by an AI (2026-12-18)

Branch `claude/instinct-team-note`: three commits on top of `main` c4768209 (board fixes 3, already released). Release it with
the usual owner steps in docs/claude/RELEASE_PROCESS.md, expecting `main` at c4768209.

## What staff will see
On the Baseboard boards, the sentence above each task card is now written by a small AI, the way a teammate would say it in a
group chat: what came in, what was already handled, and what is still needed ("can someone…"). Until the AI line is ready
(a few seconds), or if it can't be written, the card shows the same line as today. Cards older than 14 days keep today's line.

The old Command Chat page (/admin/command-chat), the task popup, Claim / Take over / Mark done, Instinct, task creation and
every text message are unchanged.

## How it works
- New read-only lookup `opsChat.boardAgentLine` (server/boardAgentLines.ts). It reads the task, the conversation and whether
  the sender is one of our cleaners, then asks the AI (`claude-haiku-5-5`, the same one the board sorting uses) for one line.
- It only reads. No database writes, no schema change, no sends, no changes to tasks.
- Lines are kept in the server's memory. After a restart each card's line is written again the first time it is shown.
- It runs only when the AI key is set. At most 2 lines are written at a time, at most 4,000 a day; a failed card waits
  10 minutes before trying again.
- A card's line is written again only when the card changes (claimed, a step done, finished, or its status line changes).

## Checks
- New tests: server/boardAgentLines.test.ts (12). Updated source check: server/baseboardTaskIntro.test.ts.
- Full offline suite: 102 failing files, all on the baseline list, none new; 13,111 tests passed. Type check: 581 (unchanged).
  Build: OK.

## Staging
Staging has no AI key, so there it only shows today's line (the no-key path, which the tests cover). The first real AI lines
will appear on production. Nothing else on the page depends on them.

## Owner release steps
1. Check `main` is still c4768209.
2. Release the tip of `claude/instinct-team-note` (the commit that adds these steps) with the usual steps in docs/claude/RELEASE_PROCESS.md (fast-forward, no merge).
3. After the deploy, open a board with a few task cards. Within about 10 seconds the line above each card should change to the
   AI's wording. If a line reads wrong, send a screenshot; if they are all wrong, roll back (below).

## Rollback
- Code: redeploy c4768209 (the current release), or revert this commit. Cards go back to today's line.
- Database: nothing to undo (nothing is written).
