# Finished cards stay open until you scroll past them (2026-12-29)

Owner: "the goal is ALL CARDS STAY OPEN UNTIL YOU SCROLL PAST IT".

Before, a card that finished before the page was opened or refreshed loaded as the green line, and its DONE animation only
played when you opened the line. Now every finished card that folds (closed by LeadFlow, an AI teammate, or a customer task)
is open until you scroll to it, however long ago it finished:

- You scroll to it: DONE plays, and after 3 seconds it folds into the green line.
- You scroll on before that: it folds behind you, without moving what you're reading.
- It's on your screen without you scrolling (the board just opened, or it closed while you watched): DONE plays and it stays
  open until you scroll.
- Once folded it stays the green line, also after a refresh. Clicking opens it without playing DONE again.

Each person's browser remembers this for itself (as before; up to 3,000 cards instead of 300). The first time after this
release, finished cards nobody folded on that browser are open once.

## Files
`client/src/baseboard/CardFold.tsx`, `cardFoldModel.ts`, `doneReceiptModel.ts`, `DoneReceipt.tsx`. Screen only: no server,
message, booking or database change.

## Rollback
**Code:** undo this release's commit with the usual release process, or redeploy the previous version.

**Database:** none.
