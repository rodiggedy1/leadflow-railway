# Threads: Slack-style read / unread instead of Done (2026-12-24)

Branch `claude/threads-read-unread`, built from live `main` 1cde8de1. The owner chose this after the Done bug:
"let's go to slack read/unread".

## The bug it fixes
Mark done did not stick when an AI teammate from another board had replied in the thread. For example, Maya belongs
to Command Chat and replies in a Schedule thread, and her reply is saved under Command Chat. The done mark only counted
replies saved on the thread's own board. So the list saw a "newer" reply, brought the thread back, and the sidebar
count stayed the same. It was reproduced on a throwaway local database.

## What changes
- **Opening a thread marks it read** and takes it out of the Threads count (sidebar and tabs). This is unchanged; it
  already worked this way.
- **Mark unread** (or the U key) above the open thread and on each read card, the Slack way (owner: "do it the slack
  way"). It moves only your own read mark and the card stays where it is. There is no Mark read button: opening the
  thread marks it read.
- **Done is removed:** no Done tab, no Mark done button, no Undo, no E key.
- A thread's replies are counted on every board, which fixes the cause of the bug.
- The open thread stays in the Unread tab while it is open, so it doesn't vanish the moment opening marks it read.
- Keys: J / K move, U unread, F follow.

## What does not change
- No database schema change and no migration. Marks are stored in the same per-person read rows as before
  (`ops_chat_reads`). Old Done marks stay in the table and are ignored.
- No texts, calls, charges, scheduled jobs, AI, or wording sent to customers or staff.
- Follow / unfollow, the boards' own thread pane, and replying all work as before.

## Files
- `server/threadsInbox.ts` (no done mark; replies counted on every board; read-mark helper; a save updates every copy
  of the person's row)
- `server/opsChatRouter.ts` (`setThreadDone` replaced by `setThreadRead`)
- `client/src/pages/BaseboardThreads.tsx`, `client/src/baseboard/threadsModel.ts`, `client/src/baseboard/threads-page.css`
- Tests: `server/threadsInbox.test.ts`, `server/threadsRedesign.test.ts`, `server/threadsInbox.localdb.test.ts`

## Checks
- Threads tests: 40/40 pass offline.
- Local-database tests: 9/9 passed on a throwaway local TiDB with invented data. This ran before the work machine was
  replaced; the test file is unchanged since. The tests include:
  - an AI reply saved under another board now counts, and reading the thread covers it;
  - Mark unread brings back one new reply;
  - a duplicate read row can't keep a thread read.
- Related tests (36 files): the same 16 failures as live main 1cde8de1. Nothing new fails.
- Type check: 580 errors (baseline), none in the changed code. `pnpm build` passes.

## Owner release steps
1. Check `main` is still 1cde8de1.
2. Release the tip of `claude/threads-read-unread` with the usual release script. It is a fast-forward, no merge.
3. After the deploy, open Threads:
   - opening an unread thread takes it out of the sidebar count;
   - Mark unread puts it back in the count, and opening it again takes it out;
   - there is no Done button or Done tab.

## Rollback
- **Code:** redeploy the previous production deploy (1cde8de1) in Railway, or use the rollback tag the release
  script creates. That brings Done back, with its bug.
- **Database:** nothing to undo. Mark unread only changes each person's own `thread:<id>` read row, the same
  rows that opening a thread already writes.
