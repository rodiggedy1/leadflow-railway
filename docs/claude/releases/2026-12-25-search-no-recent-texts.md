# 2026-12-25 — Top bar search: no browser word list, no recent texts when empty

Branch: `claude/search-no-recent-texts-v2`: one plain commit (no merge commits) on top of main
`65f3db878d25e474e2b16ff174e85a4912a8fed0` (bookings release, which already includes the popup fix). The first branch,
`claude/search-no-recent-texts`, was on the older main and is not used.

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

## Release (owner)
```
git fetch origin
git checkout -B claude/search-no-recent-texts-v2 origin/claude/search-no-recent-texts-v2
scripts/push-main-safe.sh 65f3db878d25e474e2b16ff174e85a4912a8fed0 pre-production-2026-12-25-search-no-recent-texts
```

## Rollback
- Code: redeploy `65f3db87` (bookings release, the main before this one) in Railway, or use the tag above.
- Database: nothing (no database change).
