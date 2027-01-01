# Text cards: text message look (2027-01-01)

Owner: "Build this look" (after the SMS card demo).

## What changes
- The new-text cards at the top right of the boards now look like a phone's text notification:
  - a small green messages icon with "Text message" (or "Team text") and the time
  - the person's photo, name and message (up to 3 lines)
  - a small blue dot while they are waiting for a reply
  - once someone replied: what the conversation is about (when Command Chat has a summary) and a grey "Replied · …" line
- No Reply or Open buttons. A click anywhere on the card opens the same reply drawer that Reply opened; the card then goes,
  as it did after Reply.
- The X (close) and a small blue arrow show when the mouse is over a card; on touch screens they always show.
- Same slide-in as the other cards (unchanged), same tuck into the Texts button when a card goes (unchanged).

## Not changed
- Which texts get a card, the 3 newest staying, the Texts button, its count and the texts box it opens.
- Lead cards, task cards, mention cards and their shared card look.
- No server, database, text sending, AI or scheduled job changes.

## Files
- client/src/baseboard/NewTextsButton.tsx (the text card)
- client/src/baseboard/new-texts.css (its styles)
- server/newTextsButton.test.ts (tests)

## Tests
- Offline: newTextsButton, cardLook, boardTexts, smsTextAlerts, boardLeadsPanel: 101/101 pass.
- Type check: 579 errors (the same as before). Build: passes. Guard self-test: no failures. Protected files: unchanged.

## Rollback
- Code: revert this commit (`git revert <commit>`) and release as usual. The old cards with Reply/Open come back.
- Database: none (no database changes).
