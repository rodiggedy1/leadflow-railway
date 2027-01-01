# Release note — Quiet cards: right check times, no repeat messages, lighter start (2027-01-01)

Branch: `claude/quiet-cards`, built on `claude/board-routing` (6d76c8cf8), which is built on main 26bf5fa91. Releasing this
branch releases the board-routing fix too. Server-only change.

Owner asked (approved with corrections): checks must respect the task's real appointment; staff texts and Maya's own
actions shouldn't start another AI session when code can tell they are routine; no duplicate drafts for the same
outstanding question, including messages already sent; routine updates in code; waiting costs nothing; a door-code card
shouldn't start with the customer's whole file loaded, with full access kept; looks and hand-offs keep the card's
objective, findings, done actions, open steps and what it waits for. Models, autonomous actions, approvals and checks
unchanged, and no new AI classification call.

## What changes

**A. Checks land before the card's own appointment** (`server/maya/cardAppointment.ts`, `cardDuty.ts`, `followThrough.ts`)
- A card's appointment comes from, in order: the visit Maya names when she finishes (new optional `appointment` in
  finish_card, checked on the schedule against the card's phones; an unverified one is not used), the visit of the card's
  booking change, or the visit a card message was written for. Not the earliest booking of either phone.
- Every "did the customer answer?" check on that card lands early enough: 3 hours before the start, or 5 PM the day
  before a cleaning that starts before 11 AM. Maya's own chosen check time is moved up to that too. Too late for that:
  soon, still before the appointment.
- No appointment known: exactly as before (the contact's next cleaning).
- The parking case: a Saturday 10 AM cleaning now gets its check by Friday 5 PM, not the Monday after.

**B. Quiet when nothing new happened** (`cardRepeats.ts`, `cardSends.ts`, `cardFollowUp.ts`, `followThrough.ts`)
- The same message is never put on a card twice for the same person: refused when the same (or nearly the same) words
  are already waiting on the card, were already sent from it, or were already texted to them since the card opened.
  The waiting one stays as it is. A follow-up or reminder that says something new is allowed.
- A staff text to the customer:
  - the exact message waiting on the card, sent by hand: recorded as sent by that person, the step and the card are
    updated in code exactly as if they clicked Send — no AI;
  - a message already sent from the card: no AI;
  - anything else: Maya looks, and now sees the words ("Jo texted the customer: ...");
  - can't tell (words not found, record failed): Maya looks, as before.
- Customer replies, people asking Maya, call results and due follow-ups wake her as before.

**C. A lighter start, with continuity** (`cardBrief.ts`, `cardAdmin.ts`, `cardStands.ts`, `tools.ts`, `pageReaders.ts`)
- A card starts with: the clock, the contact, the texts around the card, upcoming visits, today's status, open tasks
  and the reading rules. Left one read away: the customer card (prices, payment, last cleaning), the last past booking,
  the quote in progress and the salesperson's memory. The note names what was left out and how to read it.
- A look at a card again starts from the news (3 messages before it, instead of 10), with a new "Where this card
  stands" block: what the card is for, its appointment, what was found, done and sent, what waits for a click, the
  steps done and open, and what it waits for. Hand-offs get the same block.
- read_customer's description: read what the question needs (door code, access, times, team: booking_notes or
  upcoming_visits first); nothing in the file is ever off limits. booking_notes gains `current_only` (notes as they are
  now, without the history); left out, everything as before.

## Not changed
Sonnet and Haiku settings, tools and their access, autonomous actions, approval (ask-first) rules, checks before sending,
the every-minute job, customer wording, the database, and the protected files.

## Files
New: `server/maya/cardAppointment.ts`, `server/maya/cardRepeats.ts`, `server/maya/cardStands.ts`,
`server/quietCards.test.ts`, `server/quietCardsRepeats.test.ts`, this note. Changed: `server/maya/cardDuty.ts`,
`followThrough.ts`, `cardSends.ts`, `cardFollowUp.ts`, `cardBrief.ts`, `cardAdmin.ts`, `tools.ts`, `pageReaders.ts`;
updated expectations in `server/cardAdmin.test.ts`, `server/aiCostPhase1.test.ts`, `server/aiCostHaikuWorks.test.ts`, `server/cardFollowUp.localdb.test.ts`.

## Checks
- New tests: 28 in `quietCards.test.ts` and `quietCardsRepeats.test.ts`, with invented people (the parking case, check
  times, which appointment counts, repeat refusal for waiting/sent/texted messages, follow-ups still allowed, hand-sent
  drafts, staff texts that matter still waking Maya, "where this card stands", the starter records).
- Full offline suite: the same failing tests as main, plus one (`cleanerRunningLate`, ETA parsing) that fails on main too
  at this time of day; more tests passing. Type check: 579 (same as main). Build OK. Guard self-test: no FAIL.
  Protected files: no change.

## Rollback — code
Revert the one commit on main (`git revert <sha>`) and release as usual. To undo board routing too, revert its commit as well.

## Rollback — database
None. No migration, no new table or setting. The named appointment is saved inside the card message's existing
metadata; older code ignores it.
