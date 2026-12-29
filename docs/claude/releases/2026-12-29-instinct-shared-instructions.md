# AI cost change 7: Instinct's instructions are stored once and reused (2026-12-29)

Owner-approved ("Build steps 6 and 7").

## Why
Claude can keep instructions it has already read and charge very little to reuse them, but only from the start up to the first
word that differs. Instinct's instructions had paragraphs in the middle that depend on the customer (a customer card, a cleaning
today, a returning customer, a cleaner texting, a confirmation waiting). Every combination was a different text, so everything
after that point was paid for again. The lines above cards had the same problem: they started with the agent's own voice.

## What changes
| Where | Before | Now |
|---|---|---|
| Replies to existing customers | This customer's paragraphs in the middle | The paragraphs every text shares first (stored once), this customer's last, marked as the same highest priority |
| Lines above cards | The agent's voice first, so each agent was stored separately | The shared rules and company knowledge first (stored once for all agents), then this card's rules and the agent's voice |

## What stays the same
- Every paragraph is still sent, word for word. Only the order changed, with a heading above this customer's paragraphs. In the
  lines above cards, one sentence that points at the agent's own instructions now names both places (top and end).
- The same paragraphs apply to the same customers. The same records, history, tools, model and settings.
- Nothing about a customer is ever in the stored part.
- New customers and the salesperson: exactly the same instructions in the same order as before.
- Calls, emails, drafts and board chat are untouched.

## What to watch after release
Moving a paragraph can change how much weight the AI gives it. Read a few of Instinct's replies to customers with a cleaning today,
to a returning customer who wants to book again, and to a cleaner. If any reads worse than before, roll back this change alone.

## Saving
Estimated at about $3 a day; measured together with the other changes (docs/claude/ai-cost/cost-by-kind.sql).

## Rollback
Code: redeploy the previous commit (or revert this one).
Database: nothing to undo. No table, column or saved data changes.
