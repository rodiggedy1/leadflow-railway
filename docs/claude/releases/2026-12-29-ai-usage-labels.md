# AI cost change 4: a label for each kind of AI work (2026-12-29)

Owner-approved ("Implement the separate AI usage labels").

## What changes
Until now translations, card introductions, call summaries, emails and first replies were all counted as "customer_reply".
Each now has its own label (list: docs/claude/ai-cost/ROADMAP.md, step 4). AI work that was not counted at all now is:
confirmation replies, sorting conversations to a board, review replies, staff drafts and the weekly review.

Only the counting changes. What the AI is asked, what it answers, which model it uses and who sees it are the same. No customer
text is saved: counts, sizes, times and the label. A failure to save a count never affects the work. The salesperson is untouched.

## Saving
None by itself. It shows what each kind of work costs, before any talk of cheaper models.

## Check after the release
Run docs/claude/ai-cost/cost-by-kind.sql after a few hours; section "1 kind" lists the new labels.
The "customer_reply" figure will look lower than before because the other work is no longer counted in it. That drop is not a saving.

## Rollback
Code: redeploy the previous commit (or revert this one).
Database: nothing to undo. No table or column changes; the new labels are only values in the existing usage tables.
