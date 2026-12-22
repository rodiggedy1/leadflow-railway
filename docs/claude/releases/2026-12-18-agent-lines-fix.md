# Fix: agent lines stuck on "typing…" (2026-12-18)

Branch `claude/board-lines-fix`, on top of `main` 020b3af3 (the board cards release). Release it with the usual owner
steps, expecting `main` at 020b3af3.

## What was wrong
The AI that writes each agent's line thinks before it answers, and that thinking counts toward its answer length. The line
writer allowed only 200 tokens, so the AI usually ran out of room before it wrote the line.

Before today, a hidden backup line covered this up. The cards release removed the backup, so every card stayed on
"… is typing…".

## What changes
- **Room to answer.** The line writer gives the AI room to answer (1024) and asks it to think briefly (effort "low").
- **No "typing…" text.** Until a line is ready, the card shows the agent's name and time. The line appears when it is
  written.
- **Limits removed** (the owner never asked for them):
  - no daily cap;
  - no queue cap;
  - the board keeps checking until every card's line arrives;
  - a line the AI could not write is tried again after a minute (it was 10 minutes).
- **Faster.** Lines are written 4 at a time (it was 2), so a busy board fills in faster.
- **Unchanged:**
  - the real "X is typing…" shown when someone is typing in chat;
  - Claim / Mark done;
  - the card look.

**Files:**
- `server/boardAgentLines.ts`
- `client/src/baseboard/BoardCard.tsx`
- `client/src/components/ClaudeCustomerTasks.tsx`
- `client/src/baseboard/baseboard-board.css`
- `client/src/baseboard/board-card.css`
- tests: `boardAgentLines`, `boardCards`

No database change and no new settings.

## Checks
- **Related tests:** 109 of 109 pass. They include new ones for the answer room, for "no typing text", and for "keeps
  waiting and retries".
- **Type check:** 581 errors, unchanged.
- **Build:** OK.

## Owner release steps
1. Check `main` is still 020b3af3.
2. Release the tip of `claude/board-lines-fix` with the usual release script. The expected live commit is
   020b3af3a2c0432a15342f32b6d9297839e93f03. It is a fast-forward, no merge.
3. After the deploy, open MIB Command. No card should say "typing…", and the agents' lines should appear within a minute.

## Rollback
- **Code:** redeploy 020b3af3 in Railway. The cards go back to "typing…".
- **Database:** nothing to undo. Nothing is written.
