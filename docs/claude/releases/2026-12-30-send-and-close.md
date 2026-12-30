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
5. **More work on an open card is a new message on the board** (owner, 2026-12-30: "it adds to the existing card with no
   notification ... no notification is made to the count on the boards ... this has to be fixed for all cards with multiple
   requests"; "this should go for all cards with multiple tasks"). When a customer's later text adds a request, a change or an
   ETA ask to their open card, the card's AI teammate posts one new message in that board's main chat, quoting the card: "Riz
   came back with another request: "…". I've added it to their card." It counts on the card's board like any message. One
   message per text, however many things it adds. When the teammate comes back to the card about it, that message then says
   how it ended, in their words. Nothing is sent to the customer by it. (server/instinct/cardUpdates.ts, called from
   server/instinct/claudeCustomerTasksStore.ts addToOpenTask and server/instinct/changeParts.ts addRequestToOpenCard;
   server/maya/followThrough.ts)
6. **Leftovers no longer keep the card open once the customer has the final time.** When a later change on the same cleaning is
   made and its confirmation goes out, the earlier change's "tell the customer" step is ticked ("The customer knows about this
   change"), an earlier change whose own text didn't go out counts as told, and any draft text still waiting on the card from
   before that confirmation (with the old time) no longer goes out (shown as replaced, like a teammate's older draft). Then
   the card closes, also when an AI teammate (Maya) has it, in that teammate's name; it gets the usual green "done" and folds
   when you scroll past it. A person who claimed the card still closes it themselves. (server/instinct/changeParts.ts,
   server/maya/cardSends.ts withdrawCardSends)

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
- severalBookingChanges.localdb.test.ts: a customer moves the cleaning, the first text doesn't go out, Maya has the card with a
  draft saying the old time; the customer moves it again: one new message on the board (and only one), the final time texted
  once, the old draft replaced, the card done in Maya's name; Maya's finish note replaces the message text; the same text read
  again posts nothing more.
- cardUpdates.test.ts: the message wording and its one-per-text key; the earlier "tell the customer" step is ticked only by a
  later text that went out for the same cleaning after that change.

## Rollback
- Code: re-release main 45cdf3bc4759dd8fe96d764ccb5a5961fa38ac83 with the usual release script.
- Items 5 and 6 (the card fix) were released after items 1-4. To undo only the card fix, re-release main
  396c17cf6ca9ac9814c3ec250cb1c403a4fa193b. Board messages it already posted stay as ordinary messages.
- Database: nothing to undo (no schema or data change). Texts already sent can't be unsent.
