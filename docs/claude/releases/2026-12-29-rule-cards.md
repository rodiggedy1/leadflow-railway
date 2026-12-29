# Cards with a clear rule answered without AI (AI cost change 6)

Owner-approved 2026-12-29 ("Build steps 6 and 7"). Released on its own, after the shared Instinct instructions (change 7).

## What it does

Some cards have one clear answer that is already in LeadFlow's records. LeadFlow can write that answer itself, in the
teammate's message under the card, without paying for an AI turn.

**The switch is off when this is released.** While it is off, the AI works every card exactly as before. LeadFlow only saves
what it would have said, so the two can be compared on real cards: Settings → General → "Cards answered without AI".

| Card | LeadFlow answers when | Otherwise |
|---|---|---|
| Gmail signed out, inbox alerts off or ending, sync found missing cleanings | Always: what broke and what a person needs to do | Alerts ending in under 13 hours go to the AI |
| A change made in Launch27 (moved, cancelled, added) | The days are after today: says it already matches, or exactly what is different | Changes that touch today, new bookings and visits it can't find go to the AI |
| Late, no-show and ETA cards | The team is there or on its way; the ETA is on time and the customer was told; or an earlier card for the same cleaning was answered in the last 30 minutes, is still waiting, and nobody has written there since | Everything else goes to the AI. A call result that says late, unclear or no answer always does, unless the team has since arrived |

Every other card (customer texts, tasks, missed calls, lockouts, ratings, portal messages, applications) always goes to the AI.

## What it never does

It never texts, calls, emails, charges, closes a card or changes a booking. When a person is needed, the card stays open and
the staff online are tagged, as when the AI asks. A question asked under the card is still answered by the AI. If a record or
the switch can't be read, the AI works the card.

## Before turning it on

1. Leave the switch off for a day or two.
2. Open Settings → General → "Cards answered without AI". Each card shows LeadFlow's answer beside the AI's.
3. Look at the ones marked "Different". The usual reason is that the AI did something extra, such as texting a team. If that
   extra work matters, keep the switch off and say which card it was.
4. Turn it on. It applies from the next card. Turning it off is just as quick.

The box shows what the AI cost on the compared cards. That is the most the switch can save on them.

## Files

server/maya/ruleCards.ts (new), server/maya/followThrough.ts, server/selfClosing.ts (one function shared),
server/settingsRouter.ts, client/src/pages/SettingsExactLive.tsx. Tests: server/ruleCards.test.ts, server/ruleCards.localdb.test.ts.

## Rollback

- **Fastest:** turn the switch off in Settings. No release needed.
- **Code:** redeploy the previous version in Railway.
- **Database:** nothing to undo. No new tables or columns. The switch is one settings row, and the saved comparisons are extra
  notes on the teammates' own messages; older code ignores both.
