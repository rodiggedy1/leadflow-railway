# Text cards stay put, on every page (2027-01-01)

Owner: "why the sms popup does not stay, isn't it supposed to stay?" then "Every page".

## What was wrong
The new-text cards lived only in the open page's memory. Switching board, going to another page or refreshing the
browser wiped them, even though nothing had been closed or opened.

## What changes (screen only)
- The cards are worked out from the texts themselves: the 3 newest texts not yet opened on this computer, newer than
  this computer's first look, and not closed with the X. A board switch, page change or refresh shows the same cards.
- Every customer or cleaner text still gets a card, even when Instinct already answered it (as before).
- Opening a card (or the text) clears its card on this computer, in every open tab. Other computers keep their own
  cards until someone opens or closes them there (the "opened" mark has always been per computer).
- The X is remembered in this browser (conversation number and text time only). The same person texting again brings
  the card back. Closing one lets the next unopened text in.
- The cards show on every Baseboard page, not only the boards. Off the boards, a click opens the text in the existing
  reply drawer on the Command board (the same link the top bar search uses).
- A card already shown does not slide in again when the page changes.
- No new buttons. The Texts button, its count and its texts box are unchanged, and stay on the boards only.

## Files
- client/src/baseboard/NewTextsButton.tsx: card rules (arrivalCards, closed-card store), TextArrivalCards; the button
  no longer keeps its own card list.
- client/src/baseboard/PageTextCards.tsx (new): loads the same text list off the boards (same query, 15-second refresh),
  reads the boards' "opened" mark without changing it.
- client/src/baseboard/BbShell.tsx: draws the cards on every page.
- client/src/baseboard/new-texts.css: no second slide-in for a card already shown.
- client/src/baseboard/boardTextsModel.ts: two optional fields the text list already has (types only).
- client/src/lib/smsTextAlerts.ts: the existing "customer texted at" helper is exported (no change in behavior).
- client/src/baseboard/arrivalStack.tsx: comment only.
- server/newTextsButton.test.ts: tests updated and added.

## Risk
Low to moderate, screen only. No server, database, sending or scheduled-job change. Pages other than the boards now ask
for the text list every 15 seconds while open (the boards already did). A computer that has unopened texts will show
up to 3 cards after a refresh, where before a refresh showed none.

## Checks
- Text card tests: 53 passed (newTextsButton + cardLook).
- Full offline suite vs main: no new failures except the clock-dependent cleaner-late time parser, which fails the same
  way on unchanged main code at this hour.
- Type check: 579 (unchanged). Build: passed. Guard self-test: all pass. Protected files: unchanged.

## Rollback
- Code: revert this commit (git revert <sha>) and release as usual.
- Database: none (no database change).
- Browser storage: the new key leadflow.baseboard.textCards.v1 is simply ignored after a rollback.

## Added: the last exchange on answered cards (owner, 2027-01-01)
"it has the client name and message and then the instinct reply at the bottom in smaller text"

- An answered text's card now shows the customer's last text as the main line and, under it in smaller grey text,
  a reply arrow and "Instinct replied · <reply>" (or the staff member's name when a person replied).
- Where it comes from: the same conversation history the reply drawer already loads (leads.getCsConversation), read only,
  kept 30 minutes, so opening the card's drawer is instant too. Loaded only for answered cards (at most 3 on screen).
  No server change, no new query, no database change.
- Until the history loads, or if it can't be read, the card shows exactly what it showed before.
- Files: client/src/baseboard/textCardHistory.ts (new), NewTextsButton.tsx, new-texts.css, server/newTextsButton.test.ts.
- Rollback: revert this commit (code). Database: nothing to undo.
