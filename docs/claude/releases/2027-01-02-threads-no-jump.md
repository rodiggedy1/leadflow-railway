# Threads list holds still (2027-01-02)

Branch: `claude/threads-no-jump` (from main 06f777e1c). Screen only: no server, database, texts, calls or scheduled jobs change.

## Why it jumped
1. On the Unread tab, a card you read dropped out of the list as soon as you clicked the next one, so every card below it
   moved up one card's height.
2. Clicking a card near the top or bottom edge scrolled the list to bring it fully into view.

## What changes
- Every thread you open stays in the current tab until you pick another tab or leave the page (on Unread it stays where it
  is, just no longer blue). New unread threads still come in. Board filter and search still apply.
- Clicking a card never scrolls the list. J / K and the thread that opens by itself still bring a card into view.
- Unchanged: read/unread marks, counts, Mark unread, Mark all as read, Follow.

## Files
- client/src/baseboard/threadsModel.ts (`filterThreads` takes a set of threads to keep)
- client/src/pages/BaseboardThreads.tsx
- server/threadsRedesign.test.ts (2 new tests), server/threadReadFixes.test.ts (one source line updated)

## Checks
Threads tests 67 passed; full suite 763 failures, identical to main; tsc 579; build OK; guard 71/0; protected files unchanged.

## Rollback
- Code: revert this commit and release as usual.
- Database: none (nothing in the database changes).
