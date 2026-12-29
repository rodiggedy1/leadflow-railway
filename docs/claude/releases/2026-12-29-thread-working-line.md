# Agents show when they work in a thread; reminders find "Diane Ruiz" (2026-12-29)

Owner: "Show when the agents are working in threads" and "The reminder tool is not taking Diane Ruiz".

## What changes
1. **Threads.** When an agent picks up a card on their own, the card's open thread now shows the same line as the board's main
   chat, just above the reply box: "Felix is typing", then what they're doing ("Felix is looking up the customer"). It goes
   away when they reply. Before, only their photo at the top of the board showed it. Answering a person in a thread already
   showed this line and is unchanged. The board's main chat gets no new line.
2. **Names.** "Diane Ruiz" now finds the staff login "Diane" (and "Rohan Gupta" finds "Rohan G") when only one login fits. A
   different last name never matches. Used by reminders and by giving a task to someone. The reminder popup also reaches a
   person who is signed in with the full name while the staff list has the short one.

## Not changed
No texts, emails or calls, no wording to customers, no switches, no scheduled jobs, no settings. The inbound-text webhook, the
call list and the task list are untouched.

## Files
- server/maya/followThrough.ts (the line in the card's thread)
- server/maya/remindersAndTeams.ts (name matching), server/opsChatRouter.ts (reminder popup)
- Tests: workingFaces, agentRemindersTeams, opsChatNewFeatures, agentHandoffs.localdb

## Checks
- Real browser on a local copy with invented data and a scripted stand-in for the AI: both cases show the line and clear it.
- Full offline suite: nothing new failing compared with the live version, apart from one known time-of-day test
  (cleanerRunningLate). Type errors stay at 580. Build passes.
- Local database: hand-offs, follow-through and finished cards pass, except the known outdated "portal: one card per booking"
  test, which fails on the live version too.

## Rollback
- Code: redeploy 7b539edd in Railway.
- Database: nothing to undo (no migration, no new data shape).
