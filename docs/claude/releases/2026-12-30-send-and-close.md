# Finish the request, send the confirmation, close the card (2026-12-30)

Branch: `claude/send-and-close` (from main 45cdf3bc4759dd8fe96d764ccb5a5961fa38ac83).

## What the owner asked
- "after it fixes the schedule it should just send the text, this is a simple request that was done, it should not hold up
  the text messsage. it should send the text messge and close."
- "this rule goes for everythign. finisht the fucking task and send the conirmation text message."
- On the line "the automatic change didn't go through. I'm moving it by hand now": "what's this nonsense. write a proper thing."
- "do an audiot of all the tasks like this"

## What changes
1. **Booking changes from the customer's own card are confirmed by themselves.** When an AI teammate moves, skips, cancels or
   adds extras to a cleaning from the customer's own card (their text, call, email or portal request), LeadFlow's standard
   confirmation now goes to them every time, and the card closes. Before, it went only if the customer's exact words named the
   new date, so a time-only move ("push it to 4:30") was never confirmed and the card stayed open "Over to you".
   (server/instinct/customerAsked.ts, server/maya/tools.ts)
2. **Same for a new booking and an ETA on the customer's own card.** The "You're booked" text (with the payment link) and the
   team's arrival time now go to the customer by themselves from their own card. (server/maya/tools.ts)
2b. **Visit instructions (gate code, pets, door unlocked).** Saved on the cleaning, the team texted (for today's cleaning;
   for a later day the team sees it on the job, as before), the customer gets the standard "thank you! We've added your
   instructions" confirmation, and the card closes (owner, 2026-12-30: "team should be told and the customer gets a
   confirmation and the task closed"). Instinct already did this for customers who text in; it now also holds when Maya works
   the customer's card.
3. **The card closes once the request is done and the customer is told.** The teammate is told that things the customer didn't
   ask about (for example, no team on the schedule yet) never keep the card open. (server/maya/followThrough.ts)
4. **Proper wording on the card line.** The agent never describes how LeadFlow works inside ("automatic change", "didn't go
   through", "by hand", statuses). It says what the customer wants and what it is doing, for example "Dana wants today's
   cleaning pushed from 12:30 to 4:30. Moving it now and I'll text her once it's set." (server/boardAgentLines.ts)

## Kept on purpose (unchanged)
- While someone in the office is texting that customer (the AI pause), nothing goes to them by itself; it waits on the card.
- A request a person types in the chat ("Maya, move Dana to Monday"): that person still chooses whether the customer is texted.
- Cards that aren't the customer's own (alerts, office tasks): as before.
- Free-written texts, emails, portal replies, payment links and calls from a card still wait for a person's Send/Don't send.
- No database change, no settings, no switches. Pricing, payments and scheduled-job timing unchanged.
- Inbound-text webhook, call list and task list files: no change.
- Cards already open and lines already written don't change. New work follows the new rule.

## Tests
- bookingAutopilot.localdb.test.ts: on the customer's own card the change is confirmed by text and the card closes, including a
  time-only move with no date in their words, and a gate code saved from their card (team texted, customer confirmed,
  closed); during the AI pause or from an alert card nobody is texted and the card stays.
- mayaTools.test.ts: on the customer's own card, the You're booked text and the ETA answer go to the customer; not during the
  pause, and not from another card.
- agentPostDesign.test.ts: the pinned line instructions allow exactly the new wording rule.

## Rollback
- Code: re-release main 45cdf3bc4759dd8fe96d764ccb5a5961fa38ac83 with the usual release script.
- Database: nothing to undo (no schema or data change). Texts already sent can't be unsent.
