# Texts box back, text cards stay (2027-01-01)

Owner: "don't disappear the sms keep at least 3", "bring back the sms box that used to open at the top",
"just most recent excluding the thumbtack" one, "it does not need to open by itself because already have the text popups".

## What changes (screen only)
- New-text cards no longer tuck away after 8 seconds. The 3 newest stay on screen, one under another, until someone
  closes one (x) or presses Reply. A 4th new text moves the oldest card out.
- Clicking the Texts button opens the texts box under it again (the plain white list of rows): the 5 most recent texts,
  newest first, Show more for 10. Thumbtack's automatic "couldn't connect you yet" notice is left out. No "waiting" heading.
  It opens only on a click. Picking a person opens the same reply drawer and closes the box.

## Not changed
Server, database, sending, scheduled jobs, the waiting count and faces on the button, which texts get a card,
the reply drawer, Leads and Tasks lists.

## Tests
server/newTextsButton.test.ts (box rows, Thumbtack notice left out, no timer on cards, 3 cards shown in full),
server/cardLook.test.ts (pin updated). Type check 579, build ok, guard self-test ok, protected files unchanged.

## Rollback
- Code: revert this commit and release again.
- Database: none (no database change).
