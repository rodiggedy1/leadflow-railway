# One problem, one AI teammate (2026-12-30)

Goes on top of Cards 5. The owner told Maya to do something, and Grant woke up and worked on it too. Then: "stop waking up two ais
for the same fucking problem. find everywhere that is happening and stop it", and "i don't want to keep cards open causeof a team
overlap", "unless it's a prferred team".

## A team overlap no longer keeps a card open

- When a cleaning moves to a day the team is off, already booked or full, the change is made, the card gets a note, and it closes.
  Nobody is woken.
- Only when that team is the customer's saved preferred team does it stay a step on the card, for a person. No AI is woken for it.
- Open cards that only wait for such an overlap close by themselves at the first check after the release (every 15 minutes, no AI).

## One AI per problem

1. **Whoever makes a booking change keeps its card.** Nobody else is woken for what it left (a short gap, a preferred-team conflict).
   A customer's own change that leaves only those wakes nobody either: it is one tap for a person.
2. **No more asking a second teammate.** A teammate working a card could ask another one for a part, which woke that one too. Every
   teammate has the same tools, so whoever has the card now does all of it. Asks already made are still finished.
3. **A card an AI teammate makes for the office stays theirs.** It used to be picked up by an AI again. It stays open for a person,
   and what a person writes on it comes back to the teammate who made it.
4. **What one AI does never wakes another.** A step an AI adds, or a booking an AI changes, is told with the next real news.
   A call result, and an ETA the team didn't answer, still wake the card's teammate.
5. **One text, one look.** A text, call, email or booking change woke the teammate of every open task card that customer had. Now one
   teammate looks, sees the customer's other cards and can tick steps there. The other cards hear it with their next own news.
   Money steps can't be ticked from another card. Cleaners' phones work as before.
6. **Instinct already answered.** While a card waits for a person here, a text Instinct already answered doesn't wake the card's
   teammate as well, unless its words may settle something ("never mind", "already", "cancel", "refund", "yes" and others).
7. **A name is enough in a thread.** "maya close this" goes to Maya, also when someone else spoke there last. Only who answers
   changes; it never adds an answer.

## Not changed

- Late, no-show and arrival alerts all still go to the AI, each one (owner, 2026-12-29). Missed calls are untouched.
- Tagging two teammates in one message still gets two answers.
- Nothing about what is sent to customers, or when. No action, permission or safeguard is taken away, except asking a second
  teammate (2 above). No switch.
- The inbound-text webhook, the call list and the task list files.

## Limits

- One late cleaning can still make several alerts, and each wakes the same teammate (Felix).
- A low rating and a separate complaint text about the same cleaning are still two cards.
- Only task cards share one look; a portal message or a failed-text card about the same customer is still looked at by itself.
- With several cards, the one look has to notice what the news means for the other cards. When it doesn't, those stay open for a
  person or their next news; nothing closes because of it.
- An answered text that settles something in words the list doesn't know is only read with the next news.
- A customer's change whose confirmation text failed is picked up after an hour, as today.

## Cost

No new AI calls. Fewer wake-ups: each one is about $0.13 to $0.29. How many fewer depends on the day; the usage report
(docs/claude/ai-cost/cost-by-kind.sql) shows it after a full day.

## Files

server/maya/followThrough.ts, handoffs.ts, cardFollowUp.ts, cardNews.ts, tools.ts, chat.ts; server/instinct/bookingAutopilot.ts,
changeFlags.ts, changeParts.ts, sameJob.ts.
Tests: server/calledByName.test.ts (new); bookingAutopilot, severalBookingChanges, recurringReschedule, cardFollowUp, agentHandoffs and
resumeWork on a local database; cardNews, changeFlagSteps, agentHandoffs, sharedInstructions offline.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commits with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings. The lines already written on cards stay as normal messages, and
  cards that closed for a team overlap stay closed (they can be reopened from the card). A card kept by its maker is not picked up
  by a second teammate after a rollback; staff can still finish it.
