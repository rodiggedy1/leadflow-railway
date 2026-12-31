# Header arrivals: text cards, 5-text list, livelier counters, one arrival column (2026-12-31)

Branch: `claude/header-arrivals` (from main 77db707c3). Screen-only change. No server, database, sending, AI or scheduled-job change.

## What changes (owner-approved: "let's do arrival cards", "keep leads open until closed", "same location for mentions as well")
- **New text = a small card** at the top right (photo, name, the message, Reply / Later / ✕) instead of the list
  dropping open by itself. A card tucks back into the texts button after 8 seconds; pointing at it holds it.
  Up to 3 cards stack as one with the others peeking behind; pointing at the stack spreads them out.
- **Texts button** shows "N texts waiting" (someone texted, nobody has replied yet), up to 3 faces, the count pops
  on a new text, and turns red when someone has waited over 15 minutes.
- **The list** shows the 5 most recent (people waiting first). "Show all N texts" opens the rest right there,
  with a scroll. It no longer sends you to the SMS inbox.
- **Leads button** shows a live timer for the oldest unclaimed lead (green, amber after 5 min, red after 15).
- **One column at the top right** for new-lead cards (top, stays until claimed or "Hide for me", as before),
  mention cards (middle) and text cards (bottom). They no longer cover each other; the column never grows past the screen.

## Files
- New: `client/src/baseboard/arrivalStack.tsx`, `client/src/baseboard/arrivals.css`
- Changed: `NewTextsButton.tsx`, `new-texts.css`, `BbShell.tsx`, `BoardLeadsRuntime.tsx` (wrapper + timer start only),
  `BbUtility.tsx`, `baseboard-utility.css`, `components/MentionAlerts.tsx` (wrapper only)
- Tests: `server/newTextsButton.test.ts` (rewritten), `server/boardLeadsPanel.test.ts` (one pinned line)

## Unchanged
New-text sound, what counts as unread, how the lead card claims/hides/rings, mention card behaviour, the
reply drawer, the reminder popup.

## Checks
Targeted tests pass (71); type check 579 (baseline); build passes; guard self-test passes; full suite has no new
failures (5 test files fail to load the same way on unchanged main); screenshots with invented data.

## Rollback
- Code: redeploy main 77db707c3 (the commit before this release).
- Database: nothing to roll back (no database change).
