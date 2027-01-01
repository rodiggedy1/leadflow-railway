# Release note — Who a board message is for, decided in code (2027-01-01)

Branch: `claude/board-routing`, from main 26bf5fa91. Server-only change.

Owner asked: "Maya is waking up unnecessarily when I address human teammates… I want deterministic routing before any AI
execution. Messages addressed to humans should not wake an AI. Messages addressed to a specific AI should only wake that
AI. Replies to human teammates should not wake Maya. General staff conversations should not automatically wake Maya.
Existing customer-driven tasks, autonomous actions and meaningful card updates must continue working. Do not use Haiku to
decide whether Sonnet should respond when the intended recipient is already known." Then: "Build the routing fix".

## What changes
One check in code (`boardAddressee` in server/maya/chat.ts) decides who a coworker's message is for, before any AI runs.
Both the instant chat answer and the card "look again" use it. In order:
1. A message from the system or an AI teammate wakes no AI (as before).
2. **@ tags decide.** Only the tagged AI teammates wake. A message that tags only people wakes no AI, even as a
   quote-reply to an AI or in a thread an AI is in.
3. **A name at the start or end works like a tag.** "Maya, can you check this?" goes to Maya only; "Jo, did you call her?"
   or "thanks Rita" goes to people. Coworkers' names come from the active team list. Talking *about* someone ("Jo called
   her already", "ask Rita") doesn't count. Names that are also words ("Will", "May") count only with a comma or greeting.
4. **Quote-reply:** to an AI's message goes to that AI; to a coworker's message goes to people.
5. **A thread message with nothing of the above** goes to an AI only if the line right before it is that AI's message (or
   its "joined the thread" line), or the same person's own message that went to that AI. After a coworker's message it
   is staff talking: nobody wakes. An AI removed from the thread waits for an @, its name or a quote-reply.
6. **Main chat with no @:** nothing wakes, as today (the message doesn't reach the AI at all; the names rule applies in
   threads and quote-replies).
7. **Card "look again":** a coworker's message in a card's thread counts as news only when rules 1-5 say it is for an AI.
   Customer texts, emails, calls, booking changes, staff texts to the customer, steps and call results are unchanged.
8. **No Haiku check when the recipient is known:** a card look caused by a message that code already knows is for the AI
   skips the "Haiku checks" step and goes straight to the model chosen in Settings.

Accepted side effect: a plain thread message reaches the AI only when it directly follows the AI (or continues the same
person's talk with it). Otherwise use "Maya," or @Maya. "I handled it" right after the AI's card post still closes it.

## Not changed
The router (server/opsChatRouter.ts), "Add teammate", new customer cards being picked up, reminders and timers, the
every-minute job, prompts, tools, sends, models and Settings, the database, and the protected files.

## Files
`server/maya/chat.ts` (the check, the answer path), `server/maya/cardFollowUp.ts` (card news), `server/maya/cardNews.ts`
(a `toAi` mark on news), `server/maya/followThrough.ts` (skip the Haiku check), new `server/boardAddressee.test.ts`,
updated expectations in 7 existing test files (old "no @ needed after a coworker" behaviour), this note.

## Checks
- New tests: 22 pass (every rule above, coworker names, quote-replies, join/leave, card threads, card news, wiring).
- Routing test files: all pass except the one failure already on main (agentTyping, line 138).
- Full offline suite: exactly the same failing tests as main; 22 more passing. Type check: 579 (same as main). Build OK.
  Guard self-test: no FAIL. Protected files: no change.

## Rollback — code
Revert the one commit on main (`git revert <sha>`) and release as usual. The old routing comes back at once.

## Rollback — database
None. No database change, no migration, no new setting.
