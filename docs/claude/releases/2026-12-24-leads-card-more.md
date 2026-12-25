# 2026-12-24 — Leads card: 10 per column, "+N more" opens the lead column, bought cards turn green

Base: main `bd5cd1be` (AI teammates no longer text prices on their own).

## The changes
1. **"Leads right now" card shows up to 10 people per column** (was 3). The rest still show as "+N more".
   - client/src/baseboard/LeadPipelineCard.tsx: `MAX_FACES = 10`.
2. **"+N more" opens the right-hand Leads column** instead of going to the Leads page.
   - New client/src/baseboard/leadsColumn.ts: a small context that opens the column.
   - client/src/baseboard/BbShell.tsx: the shell gives its existing "open Leads" action to the page.
   - Outside the board shell (old Command Chat page), "+N more" still links to the Leads page as before.
   - "Open Leads" at the bottom of the card is unchanged.
3. **A bought Thumbtack lead's card in the Leads column turns green.** Each Thumbtack card is linked to the customer's
   newest conversation. Once a bought lead starts texting, that can be a second copy (the inbox copy) that isn't
   marked Thumbtack, so the card lost its Bought / Not bought check. The Leads card counted the lead as bought because
   it looks at all the phone's conversations. Now the column does the same: a card on a conversation that isn't marked
   Thumbtack (created in the last 2 days) gets the status of that phone's Thumbtack lead.
   - server/leads/thumbtackBought.ts (`readThumbtackBought`). Reads only; same bought rule as before.
   - This is the most likely cause from the code. I could not look at Hani's real records (no production access),
     so check Hani's card after the release.

Unchanged: the bought rule itself, which conversation a card opens, claims, booked status, everything else on the card.

## Tests (offline, no internet, invented data)
- server/leadPipelineToday.test.ts: 10 per column; "+N more" is a button inside the shell, a Leads-page link outside it.
- server/thumbtackBoughtMarks.test.ts: inbox-copy card gets Bought from the phone's Thumbtack lead; stays Not bought while
  Thumbtack still blocks texts; a phone with no Thumbtack lead gets no mark; older non-Thumbtack leads cause no query.
- 9 lead/agent test files: 146 passed. All lead-board test files: 196 passed (localdb file skipped, needs a local DB).
- Shell test files: 4 failures, the same 4 that fail on main without this change (baseboardBoard styles,
  baseboardBoardParity spacing, smoothBoards outlines, smoothPages sidebar links).
- Type check: 580 errors (baseline), none in the changed files. Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/leads-card-more origin/claude/leads-card-more
scripts/push-main-safe.sh bd5cd1be8bdecb75beeda46e6928803eb9df1cdd pre-production-2026-12-24-leads-card-more
```

## Rollback
- Code: redeploy `bd5cd1be` in Railway, or use the tag above.
- Database: nothing to undo (no database change, reads only).
