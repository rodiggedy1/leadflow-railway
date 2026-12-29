# AI cost change 5: a card's paperwork done by LeadFlow, not by the AI (2026-12-29)

Owner-approved ("Automate administrative paperwork in code without weakening action verification, approval requirements or
task completion accuracy").

## What changes (only for cards the AI teammates pick up)
| Step | Before | Now |
|---|---|---|
| Reading the customer's records and open tasks | One or two AI steps on every card | Read by LeadFlow first, in full, when the card holds the customer's phone |
| Claiming a task card | An AI step | LeadFlow claims it in the teammate's name at their first step |
| Ticking finished items | One AI step per item | The AI names what it finished; LeadFlow ticks exactly those |
| Closing the task | An AI step | LeadFlow, with the check that was already there |
| The message under the card | An extra AI step after finishing | Written in the finishing step |

## What stays the same
- The AI still decides what is done, what a person must do, and what it says. Closing a task ticks its items, as before.
- Asking a person before texting or emailing a customer, the same-day rules, and what always stays with a person.
- A task with something left for a person (a failed step, a timer, a task for staff) stays open.
- Every tool, all customer history and all lookups stay available. Records too long to include first, or a card without a phone:
  the AI looks them up itself, as before.
- One check is new: if the AI's list of finished items doesn't add up (an item that can't be ticked, or "handled" with an item left
  out), the task stays open as "Needs you" until the AI corrects it.
- Chat questions from staff, Instinct and the salesperson are untouched.

## One thing you may notice
A task card shows as claimed by the AI teammate as soon as it takes its first step. The instructions always asked for that, but
the AI sometimes skipped it. If a person claims the task first, the teammate is stopped before that step and told who has it.

## Saving
Estimated at about $1.60 a day; measured together with the other changes.

## Rollback
Code: redeploy the previous commit (or revert this one).
Database: nothing to undo. No table or column changes; tasks are claimed, ticked and closed by the same code as before.
