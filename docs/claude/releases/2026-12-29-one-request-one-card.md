# One request, one card, one agent (2026-12-29)

Owner-approved ("Build both fixes", fix 2 of 2).

## The problem
When a customer asked for two booking changes in one text, LeadFlow made two cards. One could be finished and closed while
the other stayed open, and an AI teammate then picked that one up on its own. A repeat of the same request, or a change sent
in a later text, also made another card. Staff saw two cards and two agents for one request, and each pickup is a paid AI run.

## What changes
| Situation | Before | Now |
|---|---|---|
| Several changes in one text or call | A card for each change | One card with a step for each change |
| One change works, another doesn't | One card closed, one open | The one card stays open, with the finished step ticked and the other waiting for staff |
| All changes work | Each card closed by LeadFlow AI | The one card closes when every step is done |
| A change plus another request ("also send me the receipt") | The other request moved to a new card | It stays on the same card, which stays open until it is done |
| The same skip, cancel, move or book-again asked again | A new card | Joins the open card, on a later day too. Nothing is made or texted twice |
| The same change again after LeadFlow couldn't make it | A new card | Tried once more on the same step |
| Another change in a later text that day | A new card | Added to the open card as a new step |
| A teammate makes a booking change for a customer with an open card | A new card | Goes on that card |
| An AI teammate picking up the card on its own | Could pick up the second card | Waits until every booking change is made, then one teammate does what is left. If a change still needs staff, it stays with staff |

Each change is still made, checked and confirmed on its own, so the customer texts are the same as before, one for each change
made. Not changed: customer wording, booking rules, prices, payments, switches, the incoming-text webhook, the call list and
the task list code. A new text with a different request on a later day still gets its own card, and so do a cleaner's texts.
Agents asking each other for help is not changed.

Cards that already exist stay as they are.

## Files
New `server/instinct/changeParts.ts`. Changed: `server/instinct/claudeCustomerTasksStore.ts`, `claudeBookingActions.ts`,
`bookingAutopilot.ts`; `server/maya/followThrough.ts`, `handoffs.ts`, `tools.ts`; `shared/claudeCustomerTasks.ts`; screens
`ClaudeCustomerTasks.tsx`, `ClaudeBookingChangePanel.tsx`, `TaskPopupLayout.tsx`, `BoardBookingChange.tsx`, `doneReceiptModel.ts`.

Tests: `instinct/severalBookingChanges.localdb.test.ts` (new cases on a local database: one of two changes failing, both
working, the same request again, a later change, a retry, staff approving one part, a team clash), and the tests that described
the separate cards.

## How the parts are saved
No new table or column. Each extra change is a row in the existing board messages table under its own channel name
(`instinct_change_part`), so boards, lists and agents never show it as a card. The card's step names it.

## Risk
Medium: this is the path for every booking change by text and call.

## Rollback
**Code:** undo this release's commit with the usual release process.

**Database:** nothing has to be undone, and no table changed. Cards already combined stay combined. The older code can't show the
extra changes on those cards: the steps stay listed on the card, and an unfinished one has to be made by hand in the booking.
Before rolling back, finish the open cards that have more than one booking change.
