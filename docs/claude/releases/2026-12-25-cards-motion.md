# 2026-12-25 — Leads and Follow-ups cards: movement

Base: main `81454659` (Follow-ups card one line per person).

## The change
Owner approved the motion demo ("Build the motion"). Look only.
- First time each card comes into view: the big numbers count up, the column lines draw in left to right, and the
  people ease in one column after another (about half a second). Once per card: not on the minute refresh, not when
  scrolling back.
- When fresh data arrives: a changed number ticks to its new value; a person who just arrived in a column glows softly
  (yellow), or green in Booked / Came back.
- Nothing moves for anyone whose computer is set to reduce motion.
- Follow-ups rows: names keep room first. With four or more full columns the step dots are left out (the full words
  stay on hover), and times never run into the next column.

Files: client/src/baseboard/ledgerMotion.tsx and ledger-motion.css (new), LeadPipelineCard.tsx, FollowUpsCard.tsx,
follow-ups.css. No server change, no database change, nothing about sending.

## Tests
- server/ledgerMotion.test.ts (new): numbers show their real value before moving (dollars too), every row has a steady
  key so only real arrivals glow, green for Booked / Came back, dots step aside with four full columns, both cards wired,
  entrance once, reduced motion respected. With server/followUpsCard.test.ts and server/leadPipelineToday.test.ts: 54 pass.
- Browser check with invented people (recorded video): entrance, number ticks, arrival glows; no page errors; rows stay
  inside their columns.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/cards-motion origin/claude/cards-motion
scripts/push-main-safe.sh 81454659 pre-production-2026-12-25-cards-motion
```

## Rollback
- Code: redeploy `81454659` in Railway, or use the tag above.
- Database: nothing to undo (no database change).
