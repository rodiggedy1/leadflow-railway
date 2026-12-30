# Two things the earlier releases cut, put back (2026-12-29)

Owner: "review the previous cost optimization releases for similar unintended reductions in functionality" and "I am willing to
accept lower cost savings to preserve the full capabilities of the system."

## 1. Searching the board's history (cut by AI cost change 2)

With many matches, the AI teammates got only the best ones listed. The weaker ones were counted, and the AI had to ask again to
see them. Now every match is listed again, best first. The rest of change 2 (tables, no repeated answers) removed nothing and stays.

## 2. Cards that closed before the AI looked at them (self-closing cards, release 1)

| Card | Before self-closing | Since release 1 | Now |
|---|---|---|---|
| No check-in, still not started, late-team call result | A tap on "On my way" or "Arrived" left the card open, so Felix always looked at it: told the customer, got an ETA, checked again | The tap closed it, also when Felix had not looked yet | It closes on the first check after Felix has worked it |
| My Home request to move or add extras, text that didn't deliver, imported booking change, sync alert, Gmail notice, "our reply didn't send" task | The teammate always looked at it | Solved in its first minutes, it could close before the teammate looked | It closes on the first check after the teammate has worked it |
| No-show, no ETA | A tap took the card away | The same | The same |

A card doesn't wait when a person claimed it, when the AI teammates are switched off, or after 30 minutes (no teammate picks up
a card that old). What counts as proof is unchanged.

## Files

server/maya/boardMemory.ts, server/selfClosing.ts.
Tests: server/leanAnswers.test.ts, server/selfClosing.localdb.test.ts.

## Cost

Slightly more AI use than now: longer history answers, and Felix works the cards he was missing.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
