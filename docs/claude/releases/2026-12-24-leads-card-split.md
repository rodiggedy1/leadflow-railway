# 2026-12-24 — Leads card: one-line intro with the card, summary as a second message

Base: main `171fc1c4` (Leads card: 10 per column, "+N more" opens the lead column, bought cards turn green).

## The change
Owner: "can they just put the 1 line intro of the leads and then a second message with the summary?"

When an agent's reply carries the "Leads right now" card:
1. **First message, with the card:** the reply's first paragraph only (e.g. "@Rohan, here's today so far:").
2. **Second message, right after, same agent:** the rest of the reply (who is waiting on a reply, backlog, the question).
   A plain message: no card, no quote.

- server/maya/chat.ts: new `splitLeadPipelineReply`; `postReply` posts the two messages only for card replies.
  A one-paragraph reply stays one message, as before. Plans and every other reply are unchanged.
- server/maya/tools.ts: one sentence in the card tool's instructions: start with one short intro line, no numbers
  (the card shows them); anything else after a blank line.

Unchanged: the card, the agents, what they can do, the database, customer texts. The second message gives the same
in-app alert / phone notification a normal agent message does.

## Tests (offline, invented data)
- server/leadPipelineToday.test.ts: the split (intro + rest, one paragraph stays whole, spaces trimmed), card stays on
  the first message, second is plain, only card replies split, the new instruction sentence.
- server/leadPipelineToday.localdb.test.ts: a longer card reply posts 2 messages (intro + card, then the rest).
  Runs only with a local test database (none in this session; skipped).
- 11 agent test files: 219 passed. 1 failure (agentTyping "reply path stops typing") fails the same way on main without
  this change.
- Type check: 580 errors (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/leads-card-split origin/claude/leads-card-split
scripts/push-main-safe.sh 171fc1c4eb93c51d29696fa7c696c22c93d37bcf pre-production-2026-12-24-leads-card-split
```

## Rollback
- Code: redeploy `171fc1c4` in Railway, or use the tag above.
- Database: nothing to undo (no database change).
