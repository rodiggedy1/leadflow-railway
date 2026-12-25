# 2026-12-25 — Top bar search: no browser word list, no recent texts when empty

Branch: `claude/search-no-recent-texts`. Built on main `94d56325` (popup fix). Release AFTER the bookings release
(`claude/pipeline-every-booking-v2`) is confirmed; then Claude puts this branch on top of the new main as plain
commits (no merge commits) and gives the final base sha and tag.

## The change (owner, 2026-12-25)
1. Chrome's list of words typed before ("nancy", "sar", …) no longer opens under the search box. Chrome keeps that
   list per box name; the box now gets a new random name each time it loses focus, so Chrome has nothing to list.
2. Clicking the empty search box shows the boards only. Recent texts are no longer listed there (they are under the
   texts button). Typing still finds texts, past texts, customers, boards and pages exactly as before.

Unchanged: ⌘K / Ctrl K, arrow keys and Enter, board and page links, opening a text in the reply drawer, the board
message search. Nothing sends, saves or changes data.

## Files
- `client/src/baseboard/BoardTexts.tsx` — box name renewed on blur; no "Recent texts" group when nothing is typed.
- `client/src/baseboard/boardTextsModel.ts` — `freshSearchName()`.
- `server/boardTexts.test.ts` — tests for both.

## Checks
- Search tests (7 files): same 1 failure as main (board "team messages… spacing" parity test, already failing), plus 2
  new passing.
- Type check: 580 (baseline). Build: OK.

## Rollback
- Code: redeploy the main before this release in Railway, or use its pre-production tag.
- Database: nothing (no database change).
