# Release note — Quiet AI teammates (2027-01-01)

Branch: `claude/quiet-ai-teammates`, built on main 945fee93a. Server-only change. Two commits, each can be undone alone.

Owner asked (approved with corrections): an AI employee acts when there is useful work, speaks when there is something
useful to say, and otherwise stays quiet. Less unnecessary activity, not less intelligence or functionality. Autonomous
actions, tools, approval rules and model settings unchanged; no new AI gatekeeper.

## Commit 1 — quiet checks, no repeats, LeadFlow signs what code posts

**Checks that find nothing new post nothing** (`followThrough.ts`, `cardFollowUp.ts`, `live.ts`)
- When a teammate's own reminder or LeadFlow's customer check comes due and nothing changed, they may finish with
  "nothing new": nothing is posted and their last message stays. A reminder a person asked for always answers them.
- The quiet check is noted on the message that held the reminder, and when the card still waits for the customer the
  next check is set there (the card's line shows the new time).

**Three quiet checks, then no more automatic checks** (`cardDuty.ts`)
- LeadFlow's check on the customer's answer: the first as before, the second at least 3 days later, the third at least
  7 days later. After three in a row that found nothing, no more: the card stays open, "waiting for the customer",
  with no next check. If the card's appointment is still ahead, one last check comes at the latest time it still helps
  before it (3 hours before, or 5 PM the day before an early cleaning), once.
- Only a change that mattered starts the count again: a person writing on the card, or news after which the teammate
  posted something. News they found changed nothing (finished with "nothing new") leaves the count where it was.
- A teammate's own reminders keep their existing spacing.

**No restating, no tagging the same person again** (instructions only)
- Coming back to a card: "If that changed what is left, say in one or two sentences what changed ... Don't repeat what
  is still the same or what was done before: the card already shows it." (was: "say only what is still left, as it
  stands now").
- Last look: tag the person once, only if not already told on this card; else "nothing new".
- The finish message: "one or two short sentences on what is new since your last message" (was: one to three
  sentences on what changed, what you did and what is left).

**Texts Instinct already answered** (`cardFollowUp.ts`)
- Shown as "The customer texted: "..." (already answered by us)", with the rule: don't answer it again or redo what was
  done; only see whether it changes what is open on the card.
- Nothing is skipped by code: a reply alone doesn't prove the request was resolved, so the look still happens (when
  uncertain, existing behavior is kept). The existing rule stays: while a card waits for a person here, an answered
  text isn't news by itself.

**One reminder per purpose** (`followThrough.ts`, `cardDuty.ts`)
- set_timer on a card is refused when a reminder still waiting on the same card checks the same thing (same words,
  whatever the case, punctuation or spacing); it names the existing one. Reminders for different purposes on one card
  are allowed. A reminder a person asked for is never refused. Elena's next-day check on a card link is unchanged.

**LeadFlow signs what code posts** (`money/moneyDesk.ts`, `money/moneyDeskBoard.ts`, `money/moneyCohorts.ts`,
`leads/waitingOnReply.ts`, `leads/customerWaitingCard.ts`)
- The Money Desk morning line, the Money Desk board greeting, the cohorts morning line, the "customers haven't answered
  us" morning line and the "customer waiting" card are signed "LeadFlow" instead of "Maya" (same role, same look).
- Kept as they are: everything an AI teammate writes, and the card-news line (its teammate later rewrites it in their
  own words). The Money Desk board's four list posts keep their teammates' names.
- Side effect: a reply under one of these posts with no name or @ no longer wakes Maya by itself (she wasn't the one
  who wrote it). "Maya, ..." or @Maya still does.

## Not changed
Models and model settings, tools and their access, autonomous actions, approval (ask-first) rules, customer wording,
the every-minute job, the database, and the protected files.

## Files (commit 1)
New: `server/quietAiTeammates.test.ts`, this note. Changed: `server/maya/cardDuty.ts`, `cardFollowUp.ts`,
`followThrough.ts`, `live.ts`, `server/money/moneyDesk.ts`, `moneyDeskBoard.ts`, `moneyCohorts.ts`,
`server/leads/waitingOnReply.ts`, `customerWaitingCard.ts`; updated expectations in `server/moneyDeskUi.test.ts`,
`server/moneyDesk.localdb.test.ts`, `server/waitingOnReply.localdb.test.ts`,
`server/leads/customerBookingFollowUps.localdb.test.ts`, `server/cardReminders.localdb.test.ts`.

## Checks (commit 1)
- New tests: 22 in `quietAiTeammates.test.ts` (three-check stop and the appointment's last check, the count kept through
  unrelated news and reset by a person, quiet checks posting nothing, person-asked reminders always answering, the
  reworded rules, answered texts, same-purpose reminders, LeadFlow authors).
- See the last section for the full suite, type check, build and guard.

## Rollback — code
Revert the commit (`git revert <sha>`) and release as usual. Either commit can be reverted alone.

## Rollback — database
None. No migration, no new table or setting. Quiet checks are noted inside the existing message metadata
(`quietChecks`); older code ignores them. Posts already signed "LeadFlow" stay so.
