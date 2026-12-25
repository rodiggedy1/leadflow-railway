# 2026-12-25 — Private messages: reactions, replies, day dividers, "New" line, status, and a new look

Branch: `claude/dm-upgrades`: one plain commit (no merge commits) on top of main
`6826058f` (staff calls release).

## What it does (owner, 2026-12-25: "Build top five" and "also improve the design as well")
In a private conversation between two office staff (MIB Command board side panel and the classic Command Chat page):
1. **Reactions.** Hover a message: 👍 and ✅ in one tap, or 🙂+ for more. Reactions show as small pills under the
   message (yours are green; hover a pill to see who). Tap a pill to add or remove yours.
2. **Replies.** Hover → ↩ Reply. A "Replying to …" bar appears above the typing box (Esc or ✕ cancels). The reply
   shows a quote of the original; click the quote to jump to it. If the original is edited or deleted, the quote
   follows.
3. **Day dividers.** "Today", "Yesterday", then "Wednesday, December 23".
4. **"New" line.** A red line marks where your unread messages start, and the panel opens there.
5. **Status in the header.** "Active now", "Away", "On a call", or "Last seen 5m ago" next to the name.
6. **New look.** Slack-style rows: photo or initials on the left, name and time, then the message; back-to-back
   messages from the same person within 5 minutes are grouped. Bigger text (15px), a rounded typing box that grows as
   you type, an intro at the top of the conversation, and a cleaner header. Light on the board, dark on the classic
   page. Your own messages are on the left with your name ("You"), like Slack, instead of right-aligned.

Unchanged: who can read a private conversation (only the two people), sending, photos and files, edit and delete,
"Seen", "Typing…", the 📞 call button, search, live updates, and the private-messages list.

## How it works
- Server `server/commandChatSlack.ts`:
  - Reactions go in the existing `ops_chat_reactions` table. Only the two people in the conversation can react, only
    with an emoji (at most 8 characters, no letters or digits), and not on a deleted message.
  - Replies use the existing `replyToId`, `replyToBody` and `replyToAuthor` columns on `ops_chat_messages`. A reply
    may only quote a message from the same private conversation that isn't deleted. Editing or deleting the original
    updates the quote (same as the team channel already does).
  - The conversation now also returns your own read position (`myLastReadId`, from the existing `ops_chat_reads`), so
    the page knows where the "New" line goes.
- Router `server/opsChatRouter.ts`: new `toggleDirectMessageReaction`; `sendDirectMessage` accepts `replyToId`.
  Live updates stay `{ channel: "dm" }` (no names, no text).
- Screen `client/src/components/CommandChatSlack.tsx` (panel rewritten) + new `client/src/components/dm-panel.css`
  (every rule starts at the private panel, so nothing else on any page changes). `CommandChatExactLive.tsx` passes
  "last seen" time and your photo to the panel.

**No database change.** No new tables, columns or migrations. No outside services. No change to texts, calls,
scheduled jobs, sign-in or payments.

## Checks
- New page tests in `server/commandChatSlackUi.test.ts` (6): status wording, day labels, grouping rules, reaction
  tap, the rendered conversation (avatars, dividers, New line, quotes, pills, buttons), and that every new style rule
  stays inside the private panel.
- New database tests in `server/commandChatSlack.localdb.test.ts` (3, on a throwaway local database with invented
  people): reactions (only the two people; deleted messages and non-emoji refused; second tap removes), replies (same
  conversation only; quote follows edit and delete; nothing saved when refused), and the "New" line position. All 16
  tests in that file pass.
- Chat and board test files (54): main has 10 failing tests; this branch has the same 10 failing (all already failing
  on main) and every other test passes, including the new ones.
- Type check: 580 (baseline). Build: OK.
- Checked how it looks in a browser with invented people (light board, dark page, narrow screen; hover toolbar,
  reply bar, reaction tap). Not checked: the live staging or production site.

## Rollback
- **Code:** redeploy the previous main (`6826058f`) the usual way (docs/claude/RELEASE_PROCESS.md), or revert this
  one commit on a `claude/*` branch and release that.
- **Database:** nothing to undo. No schema change. Reactions added while this was live stay in
  `ops_chat_reactions` (the old screen doesn't show private-message reactions) and replies keep their quote columns
  (the old screen ignores them). They are harmless and can stay.
