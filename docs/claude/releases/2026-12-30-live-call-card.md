# Live call card: see an AI teammate's call while it happens (2026-12-30)

Branch `claude/live-call-card`, from main `026e5574` (the thread text card).

## What the owner asked
"i need something in command chat when the ai is calling. right now it posts the card but i feel this is an oportunity
for a cooler experience when the ai is on a call." Then, after the demo: "Build the call card".

## What changes
1. **A live card above the typing box** while a board teammate (Maya, Felix, …) is on a call they were asked to make,
   in the board and in the thread where they were asked:
   - Ringing: amber rings round the teammate's photo, "Maya is calling Nora …", "Ringing…", and what the call is about.
   - Answered: green, a running timer, moving sound bars, who is talking ("Nora is talking"), and the last 3 things said.
   - When the call ends, the card goes and the usual result message (summary, recording, transcript) is posted, as before.
2. **The teammate's photo at the top of the board** says "Calling…" or "On a call · 1:31" while the call runs.
3. On staging, a pretend call shows the same card with "Staging: a pretend call, nobody is dialled."

Not done: the phone in the left sidebar from the demo (the sidebar only refreshes every 30 seconds, too slow for a live
call). The photo at the top of the board shows the call instead.

## How it works
- No Vapi setting changes. Vapi already sends its live call updates (status, who is speaking, what was said) to our
  existing call webhook by default; until now we ignored them. The webhook now passes each one to a small in-memory list,
  which only keeps calls a board teammate started. Every other call (Madison's, the AI Calls page's) is ignored. Nothing
  else in the webhook changes.
- The board already asks the server every 3 seconds who is typing; the same answer now also carries the live calls.
- Nothing is saved to the database. If the server restarts mid-call, the card is simply gone; the result message
  still comes as before. A call is never kept on the list longer than 25 minutes.

## Files
- server/maya/liveCalls.ts (new): the in-memory list of live calls.
- server/maya/calls.ts: adds the call to the list when placed, marks it answered, takes it off before the result post.
- server/vapiWebhook.ts: one line passes each message to the list (before everything else; nothing else changed).
- server/opsChatRouter.ts: the typing answer also carries the live calls (only when there are any).
- client/src/baseboard/LiveCallCard.tsx, client/src/baseboard/live-call.css (new): the card and the header label.
- client/src/components/CommandChatSlackExtras.tsx, client/src/pages/CommandChatExactLive.tsx: show them.
- Tests: server/liveCallCard.test.ts (new); server/agentTyping.test.ts, server/boardMayaTag.test.ts and
  server/workingFaces.test.ts now check the new lines.

Nothing changes in: the inbound-text webhook, call list, task list, database tables, scheduled jobs, the Vapi assistant
or call settings, how calls are placed, the result message, or any customer communication.

## Rollback
- **Code:** re-release main `026e5574291e727effe2ae8144060486f4af95e0`.
- **Database:** none. No tables, columns or saved settings change.
