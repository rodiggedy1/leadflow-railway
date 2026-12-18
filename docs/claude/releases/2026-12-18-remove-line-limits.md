# Agent lines use the salesperson's AI call, unrequested limits removed, board scrolling and loading speed (2026-12-18)

Branch `claude/release-skills`, on top of `main` 942565a2. Release it with the usual owner steps, expecting `main` at
942565a2.

## The problem
- After 942565a2 the board cards showed no agent line at all.
- **Cause:** the line code made its own AI call with model `claude-haiku-5-5`. No line ever came back from it on
  production.
  - Before the card redesign this was hidden: when no line came back, the card showed a line written in code.
  - After the redesign it showed as "typing…" forever, and after 942565a2 as blank.
- The salesperson AI works on production with the same key.

## What changes
- **Agent lines (`server/boardAgentLines.ts`).** The line is now written by the salesperson's own call,
  `runInitialLeadDraftOn("messages_api", …)` in `server/instinct/claudeAgentClient.ts`, unchanged.
  - This means the same model (`claude-sonnet-5-5`), room, effort, answer format and error handling as the salesperson.
  - The file's own Claude call and its own model and token settings are removed. Nothing new is added.
- **Unrequested limits removed:**
  - every waiting line is written straight away (it was 4 at a time);
  - no 3,000-line memory cap;
  - lines are never cut short (the 300-character cut and the "under 200 characters" instruction are gone; the AI is
    still asked for "one or two short sentences");
  - no 30-second give-up of its own;
  - no minimum answer length (only an empty answer is refused);
  - nothing the AI reads is cut short: no character limits on names, titles, messages, transcripts, replies, card
    details or status, no 12-item or depth limit on card details, no 7,000-character total;
  - the board sends the card's full status (the 500 / 1,000 / 80 / 40-character caps in `server/opsChatRouter.ts`,
    `BoardCard.tsx` and `ClaudeCustomerTasks.tsx` are gone).
- **What the agent reads from the conversation (owner-agreed 2026-12-18):** the message that created the card and
  everything after it, in full. Older history is not re-read for every line. It was "last 8 messages, 300 characters
  each, up to 15 minutes after the request".
  - Older history as a short summary is the next step. The customer memory feature that would provide it is on
    staging only, not on production.
- **Board scroll pill and date bubble (`client/src/baseboard/BoardScrollPill.tsx`, styles in `baseboard-board.css`;
  owner approved the demo).** The boards hide the browser's scrollbar. A slim pill on the right edge (4px, faint)
  shows where you are in the feed, the same on every browser and always visible when the feed is longer than the screen.
  It widens to 8px when you point at it; you can drag it, or click the empty track to jump there. While you scroll, a
  dark bubble at the top shows the day you're looking at ("Today", "Yesterday", "Tue, Dec 15", the same labels as the
  day dividers) and fades 0.9 seconds after you stop. Respects the computer's "reduce motion" setting. The old Command
  Chat page keeps its own scrollbar, unchanged.
- **Where a board opens (`client/src/baseboard/boardScroll.ts`, wired in `CommandChatExactLive.tsx`).** Boards no
  longer open at the top:
  1. unread cards → it opens at the "New messages" line;
  2. nothing unread, and you were scrolled up on that board earlier in the same browser tab → back to that spot;
  3. otherwise → the newest card at the bottom.
  - While cards, lines and photos load, the view holds that spot until you scroll, click or type.
  - If you are at the bottom, it stays at the bottom as late lines and photos come in.
  - The old Command Chat page keeps its own first scroll, unchanged.
- **Board loading speed (owner: "can we do all 3?").** New boards only; the old Command Chat page is unchanged.
  1. **No waiting when switching boards.** Cards already loaded in this browser tab show at once. Only the very first
     load still waits (up to 1.5 seconds) for the live connection, so nothing new is missed; the reload when it
     connects is unchanged.
  2. **No waiting on the sorting.** A board draws straight away using the sorting this browser last saw for each card
     (`client/src/baseboard/boardRouteMemory.ts`); the fresh answer from the server replaces it about a second later.
     A card never sorted before waits for the fresh answer, as today. The "New messages" line and the "new below"
     count wait for the fresh answer so they stay correct.
  3. **Newest cards first.** A board draws its newest 50 cards, and 50 more each time you scroll near the top. Each
     card asks for its own line and details, so fewer cards drawn means far fewer requests at load. The view stays
     still when older cards are added. Jumping to an older message (search, pins) draws it first.
  - No server or database changes: the same requests as before, fewer of them at load.
- **Saved board feed (owner: "Build speed plan"; `client/src/baseboard/boardFeedStore.ts`, wired in
  `CommandChatExactLive.tsx`).** The same approach as Slack and WhatsApp Web. The boards keep a copy of the feed in the
  browser's own storage (IndexedDB). Opening a board, even after a reload or in a new tab, shows that copy at once with
  no spinner and no 1.5-second wait. The fresh feed from the server replaces it as soon as it arrives (same request,
  same 1.5-second wait for the live connection, but now in the background).
  - Sounds, desktop pop-ups, the "New messages" line and the "new below" count wait for the fresh feed, so nothing
    already in the saved copy alerts again.
  - One copy, for the person signed in on that browser; saving it removes anyone else's.
  - Removed on sign-out (boards menu and agent workspace) and whenever the page finds you are signed out.
  - Boards only; the old Command Chat page never reads it. No server or database changes.
- **Skills** (instructions for Claude, no effect on the app):
  - `.claude/skills/release-restrictions`: list every restriction, assumption and blocker before each release;
    unrequested restrictions are recommended, never built in;
  - `.claude/skills/board-agents`: agents are AI, no fixed lines, no "typing…" text, no unrequested caps.

## Restrictions, assumptions and blockers

### Restrictions in the changed code
| What it does | Where | Who asked |
|---|---|---|
| A failed line is retried after 1 minute | `server/boardAgentLines.ts` `RETRY_MS` | Owner approved 2026-12-18 |
| The AI settings (model, room, effort, refusal and cut-off handling) are the salesperson's | `server/instinct/claudeAgentClient.ts` `runMessagesApiDraft` | Owner: "reuse what we already have" |
| The conversation the agent reads starts at the message that created the card | `boardAgentLines.ts` `recentConversation` | Owner agreed 2026-12-18 |
| An empty answer is refused and retried | `boardAgentLines.ts` `readLineAnswer` | Not a limit: there is no line to show |
| Ids, links, tokens, phone numbers and emails in a card's details are not sent to the AI; links in messages become "[link]" | `boardAgentLines.ts` `HIDDEN_KEY`, `cardFacts`, `noteFacts` | NOT asked: kept from the card release as a recommendation (keeps secrets and contact details out of the AI and out of the line). Owner to decide |
| The board feed's scroll pill is 4px (8px when pointed at), never shorter than 36px; the date bubble fades 0.9s after scrolling stops | `BoardScrollPill.tsx`, `boardScroll.ts` `SCROLL_PILL_MIN_PX`, `DATE_BUBBLE_HIDE_MS` | Owner approved the demo with these sizes 2026-12-18 |
| The spot you left a board at is remembered only in that browser tab, until it is reloaded | `boardScroll.ts` `savedSpots` | Owner chose my proposal 2026-12-18 (nothing saved to the server) |
| "Near the bottom" means within 250px, the same as the rest of the page | `boardScroll.ts` `NEAR_BOTTOM_PX` | Same value the page already used |
| A board first draws its newest 50 cards, then 50 more each time you scroll within 400px of the top | `boardScroll.ts` `BOARD_FIRST_DRAW`, `BOARD_DRAW_MORE`, `BOARD_DRAW_MORE_AT_PX` | Owner asked for newest-first loading; the numbers are my choice (recommendation, easy to change) |
| The saved feed is removed on sign-out and kept for the signed-in person only | `boardFeedStore.ts` `forgetBoardFeeds`, `saveBoardFeed` | My recommendation; owner chose "Build speed plan" after I flagged it |
| The saved copy is updated 1 second after the feed last changed; sign-out waits at most 1 second for it to be removed | `CommandChatExactLive.tsx`, `boardFeedStore.ts` `FORGET_WAIT_MS` | My choice (so saving never slows the page and signing out never hangs); easy to change |
| The browser remembers the sorting of the newest 1,500 cards (board name only) | `boardRouteMemory.ts` `REMEMBERED_ROUTES` | Part of step 2; the number is my choice. Phone numbers, emails, escalation names and reasons are NOT kept (recommendation, not asked) |

### Assumptions
- **The salesperson's call works for lines on production.** It works there for the salesperson, with the same key and
  model. This could not be tested against the real AI from the development sandbox.
- **Cost:** each line is one salesperson-sized call to `claude-sonnet-5-5` at low effort. That costs more per line than
  Haiku would, but Haiku never returned a line.
- **Usage log:** each line adds one `[claude-usage]` line to the production log, the same as each salesperson reply.
- **Memory grows until the next restart.** Lines are kept in the server's memory with no cap. Every deploy clears them.
- **Board scrolling** was checked in a real browser on a small test page with invented cards that load late; not on
  the real boards with real data. The scroll pill and date bubble were checked the same way (no browser bar, pill
  follows the feed, drag, track click, bubble day and fade), not on the real boards.
- **Board opening order:** the board opens at once (at the bottom or your earlier spot) and moves to the "New messages"
  line when where you stopped reading arrives, a moment later, unless you already scrolled, clicked or typed.
- **Remembered sorting can be a second out of date:** if a conversation was moved to another board since this browser
  last looked, its card can show on the old board for about a second until the fresh answer arrives. Escalate/resolve
  buttons appear with the fresh answer.
- **Speed was not measured on real data.** The changes were checked in a real browser on test pages with invented cards
  (200 cards, newest 50 first, older added on scroll without the view jumping, also with the browser's own
  scroll-holding turned off as on Safari). Not measured on the real boards.
- **Saved feed on staff computers:** customer names and message text stay in each staff member's browser until they
  sign out. Owner chose this after I flagged it.
- **Saved copy can be out of date for a moment:** after a reload, cards that changed, closed or were deleted since the
  copy was saved show for about 1.5 to 2 seconds until the fresh feed replaces them. Agent lines on cards are not saved;
  they load as before.
- **Saved feed was checked in a real browser** (save, reload, read back 500 invented messages, a second person's
  sign-in removing the first copy, sign-out clearing it) and by tests; not end-to-end on the real boards.
- **Many lines at once.** A board with many new cards sends that many AI requests at once. If the AI service turns
  some away, those lines retry after 1 minute.

### Blockers
None.

### What happens when the AI fails
The card shows the agent's name and time with no line, and tries again a minute later. There is no backup text and no
"typing…".

### Not in this release (recommendation)
- **Download only what's new** (speed plan step 3): today every refresh downloads the newest 500 messages. The server
  could send only messages newer than the ones the browser already has. Needs a server change; separately.
- **Save agent lines too:** after a reload, each card asks for its line again. They could be saved with the feed.

The board-sorting AI (`server/boardRouting.ts`, `BOARD_SORT_MODEL`) makes its own call with the same
`claude-haiku-5-5` model. It most likely fails on production the same way, in which case conversations stay where the
rules put them. Recommend moving it onto the same salesperson call, separately.

## Checks
- **Related tests:** 138 of 138 pass, offline (19 for where a board opens, the scroll pill and date bubble, and the
  three speed changes; 7 for the saved board feed). Tests of the page and sign-out files: same 121 old failures before
  and after this change, nothing new. They check:
  - the line goes through the salesperson's call (its model, room and effort);
  - nothing the AI reads is cut short, and the board and router send the full status;
  - the conversation starts at the message that created the card;
  - a short answer like "On it." is accepted.
- **Type check:** 581 errors, the same as the baseline.
- **Build:** passes. The only warning is the old duplicate `customerNotes` warning.

## Rollback
- **Saved board feed only:** redeploy 8d7eff2d in Railway. Copies already saved in browsers are then simply unused
  (nothing reads them); staff can remove them by clearing the site's data in their browser.
- **Saved board feed and scroll pill:** redeploy 1444be05 in Railway (the speed release).
- **Code, everything in this document:** redeploy 942565a2 in Railway.
- **Database:** nothing to undo; nothing is written.
