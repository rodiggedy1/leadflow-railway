# 2026-12-24 — AI teammates no longer text prices on their own

## The problem
Maya texted a lead a full price list right after the salesperson AI had asked them a question. When an AI teammate
picks up a new card on its own ("follow-through", server/maya/followThrough.ts), its instructions told it to answer
new leads with a price (item 36) and gave it the price tool (get_price). The owner: "kill that".

## The change
- server/maya/followThrough.ts
  - The price tool (get_price) is taken off the tools a teammate gets for a card they picked up on their own. If it
    is asked for anyway, it is refused.
  - Item 36 now says: new leads and price questions are handled by the salesperson AI; don't text a price.
  - Item 37 ("call me for a quote") still calls them back, but the teammate doesn't give a price themselves.
- Unchanged: the salesperson AI (Instinct) and its prices; Maya's price lookup when a person asks her in the chat;
  every other card item; Madison's price on phone calls.

## Tests
- server/agentFollowThrough.test.ts: new test (no get_price on a card; the list never says to text a price).
- Offline: agentFollowThrough, agentHandoffs, groupTexts, workingFaces, cardFold, doneCards, mayaTools,
  agentLookupsA: 175 passed, 1 failed. The failure (cardFold "against the hand-offs branch") fails the same way
  without this change; it compares against a branch that isn't in this checkout.
- Type check: 580 errors (baseline), none in the changed files.

## Release (owner)
```
git fetch origin
git checkout -B claude/no-agent-prices origin/claude/no-agent-prices
scripts/push-main-safe.sh 0e62a5cc8fae1907626ad7f5fd7a2b7da01ecd96 pre-production-2026-12-24-no-agent-prices
```

## Rollback
- Code: redeploy 0e62a5cc (the commit before this one) in Railway, or use the tag above.
- Database: nothing to undo (no database change).
