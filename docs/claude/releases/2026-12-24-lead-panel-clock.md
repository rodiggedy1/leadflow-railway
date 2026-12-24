# 2026-12-24 — Lead side panel: same clock as the texts drawer

Base: main `6c6c9249` (Lead side panel).

## The change
The owner saw the lead side panel show texts 3 hours later than the texts drawer. The panel used Eastern time, while the
drawer shows times on the computer's own clock. Owner approved ("Fix the panel clock"): the panel now uses the
computer's own clock for its times and its day headings (Today / Yesterday), the same as the drawer.

File: client/src/baseboard/LeadHistoryPanel.tsx (time zone setting only). Nothing else changes: no server change, no
database change, nothing about sending.

## Tests
- server/leadHistoryPanel.test.ts: new check that the panel's times match the drawer's formatTime, run on an Eastern and
  on a Pacific clock, and that the panel names no fixed time zone. The panel, lead reader and Leads card tests pass (52).
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/lead-panel-clock origin/claude/lead-panel-clock
scripts/push-main-safe.sh 6c6c9249 pre-production-2026-12-24-lead-panel-clock
```
(Use the full base commit ID if the script asks for it.)

## Rollback
- Code: redeploy `6c6c9249` in Railway, or use the tag above.
- Database: nothing to undo (no database change).
