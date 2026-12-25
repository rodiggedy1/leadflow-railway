# 2026-12-25 — Texts list: newest at the top

Base: main `5517c662` (the "N new texts" list).

## The change
The owner saw the newest texts at the bottom of the texts list, under "Earlier", with older unopened texts above them.
Owner: "most recent at the top please". The list is now one list, newest text at the top. Unopened texts keep their
blue dot wherever they fall; the "Earlier" heading is gone. The same texts are shown as before (every unopened one,
plus the 8 most recent opened ones). The button, the count, opening by itself and staying open are unchanged.

File: client/src/baseboard/NewTextsButton.tsx (order only). No server change, no database change, nothing about sending.

## Tests
- server/newTextsButton.test.ts: newest-first order with new and opened texts mixed, dots only on unopened texts,
  no "Earlier" heading, no count when nothing is new. It and server/boardTexts.test.ts pass (23).
- Browser check with invented people: after opening the newest text it stays at the top, without its dot.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/new-texts-newest-first origin/claude/new-texts-newest-first
scripts/push-main-safe.sh 5517c662fda31afc786e7c65714272dc72d49f21 pre-production-2026-12-25-new-texts-newest-first
```

## Rollback
- Code: redeploy `5517c662` in Railway, or use the tag above.
- Database: nothing to undo (no database change).
