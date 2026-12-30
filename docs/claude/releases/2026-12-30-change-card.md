# The change card (2026-12-30)

The owner approved the "My Home change card" demo and said "Build groups A and B", then: "for these ones can you keep them open and
don't close these ones. also need the same cards in threads". Display only: nothing here changes a booking, sends a text or changes
what the office text says.

## What it looks like

One look for a skipped, moved or cancelled cleaning, or a new team: was → now tiles with a date stamp, small chips (service, team,
address, reason), then "What happened" with its steps, then "Open booking". Finished ones show Done and the stamp; ones a person must
finish show "Over to you" and keep Claim (needed for Mark done).

## Where it shows

- **Group A (arrives done):** a customer's skip, move or cancel in My Home; booking changes made by the AI text agent and by Madison on
  calls (the existing receipt card gets the tiles); a Launch27 change LeadFlow already shows; an emergency team swap (the new team on
  the taken job).
- **Group B (opens "Over to you"):** a My Home request to move a cleaning that is too soon to move by itself; an AI change waiting
  for approval; a Launch27 change not shown yet; a cancelled cleaning whose payment needs a look ("Open the Cancelled tab").
- Cleaner start-time changes: nothing to change. A cleaner's notice never moves a visit, so there is no card for it.

## Open, and in threads

- My Home change and request cards never fold into a green line, also after you scroll past them.
- The Launch27 and emergency cards fold only as they did before.
- Opening a thread on a My Home card shows the same card at the top of the thread.

## Not changed

Customer texts and emails, the office text, when cards are made, Claim and Mark done, the customer portal, the inbound-text webhook,
the call list and the task list files.

## Files

New: client/src/baseboard/ChangeCard.tsx, changeCardModel.ts, change-card.css, BoardChangeCards.tsx; server/changeCards.test.ts.
Changed: client/src/pages/CommandChatExactLive.tsx, baseboard/DoneReceipt.tsx, BoardBookingChange.tsx, BoardSystemCards.tsx,
EmergencyCaseCard.tsx, components/ClaudeCustomerTasks.tsx; server/customerPortalVisitChange.ts (adds the card's details to the
office message it already posts; the words are unchanged); server/customerReminderEmails.localdb.test.ts.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings. My Home messages posted after the release carry a few extra
  details for the card; older code ignores them and shows the plain message.
