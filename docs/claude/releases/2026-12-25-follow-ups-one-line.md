# 2026-12-25 — Follow-ups card: one line per person

Base: main `955e9bd3` (texts list newest first).

## The change
Owner: "the extra line under the name makes it feel messy." Each person in the Follow-ups card is now one line:
face (with the same never-replied / went-quiet / date dot), name, small dots for the plan's texts (filled = sent,
ring = next, pale = later), and a short time on the right ("late" in red when the text should have gone over an hour
ago, "25 min", "10:30 AM", "Fri"). The full words ("Follow-up 2 of 3 · overdue since Dec 16") stay on hover, and
clicking still opens the same side panel. Up to 14 people per column before "+N more" (was 10). Empty columns are
narrower and say "Nobody". The "texts are off" note is a soft yellow box. A small key at the bottom explains the dots.

Files: client/src/baseboard/FollowUpsCard.tsx, client/src/baseboard/follow-ups.css (look only).
No server change, no database change, nothing about sending.

## Tests
- server/followUpsCard.test.ts: one-line rows, full words kept in the tooltip, dots, red "late", narrow empty
  columns with "Nobody", short times. It and server/leadPipelineToday.test.ts pass (50).
- Browser check with invented people, wide and narrow: rows 32px, nothing spills sideways, side panel opens, no errors.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/follow-ups-one-line origin/claude/follow-ups-one-line
scripts/push-main-safe.sh 955e9bd365d388d1a738d47727c91f024ed5ad4f pre-production-2026-12-25-follow-ups-one-line
```

## Rollback
- Code: redeploy `955e9bd3` in Railway, or use the tag above.
- Database: nothing to undo (no database change).
