# Threads page redesign (2026-12-24)

Branch `claude/threads-redesign`, built from live `main` 84baff5b. Approved by the owner after the demo
("Build it like demo"; "make sure this section is good on the real site the list overflows horizontally").

## What changes (screen only)
- The first thread opens by itself instead of an empty "Pick a thread" screen. It does not do this on a phone, where
  the open thread covers the list, or after you close the thread yourself.
- New cards: each one is a separate white card with a coloured edge and a coloured chip for its board, a bigger title,
  the last reply, and a footer showing replies, who's waiting on whom, Follow and Done.
- A green ring slides to the card you open, and the thread slides in from the direction you moved.
- **Mark done** button (or the E key) above the open thread. The card folds away and the next thread opens. **Undo**
  shows for 5 seconds. The Done tab shows **Reopen**.
- Keys: J / K move, E done, F follow.
- The tabs wrap onto a second line instead of running off the side. The list never scrolls sideways (checked at
  1440, 1180 and 1024 wide and on a phone).
- Movement switches off for anyone whose computer is set to reduce motion.

## What does not change
- No database changes and no new server code. Mark done and Follow use the same saves as before.
- No texts, calls, charges, scheduled jobs, AI or wording sent to customers or staff.
- Replying in a thread is the same boards' thread pane as before.

## Files
- `client/src/pages/BaseboardThreads.tsx`
- `client/src/baseboard/threadsModel.ts` (board colours, which thread to open, next thread after Mark done)
- `client/src/baseboard/threads-page.css`
- `server/threadsRedesign.test.ts` (new tests)

## Checks
- New tests plus the existing Threads tests: 39/39 pass offline.
- Full offline suite: the same failing list as live main 84baff5b. Nothing new fails.
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- Browser click-through with invented data, with no page errors:
  - first thread opens;
  - J moves;
  - Mark done opens the next thread and shows Undo;
  - Undo brings the thread back;
  - E works;
  - Done tab shows Reopen;
  - phone tap/back works;
  - no sideways overflow at any width.

## Owner release steps
1. Check `main` is still 84baff5b.
2. Release the tip of `claude/threads-redesign` with the usual release script. The expected live commit is
   84baff5bc5e237b843f4ebbabd99b44b6447767c. It is a fast-forward, no merge.
3. After the deploy, open Threads:
   - the first thread is open;
   - the tabs fit with no sideways scroll;
   - Mark done folds the card away and Undo brings it back.

## Rollback
- **Code:** redeploy the previous production deploy (84baff5b) in Railway, or use the rollback tag that
  push-main-safe.sh creates.
- **Database:** nothing to undo (no database changes).
