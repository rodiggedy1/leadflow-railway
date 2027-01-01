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

## Commit 2 — Instinct's tasks go to the teammate whose work they are

**Who picks up an Instinct task** (new `server/maya/taskRouting.ts`, used in `followThrough.ts`). Decided in code when the
card is picked up, from facts already on it; no AI decides.
- Something still open on it is a booking change, or a schedule conflict, short gap or untold change one left: **Grant**
  (Scheduling lead: moving, skipping or adding cleanings, arrival times, team requests).
- Otherwise something still open is money or payments (a fee or money decision, a refund or charge, a card link, a
  receipt, a declined or expired card): **Elena** (Finance lead). A price alone isn't: adding an extra at $35 is schedule
  work.
- Otherwise the board the customer's conversation is on: Schedule → **Grant**, Payments → **Elena**, Renewals →
  **Marcus** (Customer success lead there).
- Everything else stays with **Maya**, as before: Command Chat (an open manager flag, or never sorted), Same day
  operations (Felix stays paused), Sales, Quality control, Office. Felix is never chosen.
- Steps already finished don't count. A board counts only when the sorter or a person chose it, not LeadFlow's first
  guess for an existing customer or the Schedule board a conversation is parked on when a manager flag is closed.
- Anything that can't be read leaves the card with Maya. A card a teammate made or changed stays theirs (unchanged).

**The card never switches hands.** The teammate who picks it up is the author of its "On it…" message (existing field,
no schema change). Their later looks and reminders already follow that. Now these follow it too:
- news on the card (`instinct/cardUpdates.ts`),
- the 15-minute booking-change check's ticks and close (`instinct/changeFlags.ts`),
- the card's one-line note: Maya no longer says "I'm on it" about a card Grant is working (`boardAgentLines.ts`).

**Maya's hand-off area** (`handoffs.ts`) no longer lists "Instinct's tasks"; the rest is the same.

Teammates work their cards with the same tools, the same ask-first rules and the same models as Maya did.
The task card itself still shows Maya as the one who posted it (screen, unchanged).

## Not changed
Models and model settings, tools and their access, autonomous actions, approval (ask-first) rules, customer wording,
the every-minute job, the database, and the protected files.

## Files (commit 2)
New: `server/maya/taskRouting.ts`, `server/instinctTaskRouting.test.ts`. Changed: `server/boardRouting.ts` (read-only
`sortedBoardOf`, `boardWasChosen`), `server/maya/followThrough.ts`, `server/maya/handoffs.ts`,
`server/instinct/cardUpdates.ts`, `server/instinct/changeFlags.ts`, `server/boardAgentLines.ts`; updated expectations in
`server/quietAiTeammates.test.ts`, `server/agentPostDesign.test.ts`; this note.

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

## Checks (commit 2)
- New tests: 19 in `instinctTaskRouting.test.ts` (the map against the roster and hand-off areas, every board, Felix
  never chosen, open steps only, a price alone not money, the sorter's board only, read-only lookups, unreadable cards
  staying with Maya, the pickup author kept for news, ticks and the one-line note).
- Every offline test that touches follow-through, hand-offs, boards, card news or flags: no new failures against main.

## Checks (both commits)
- Full offline suite, type check (579 errors, same as main), build, safety-guard self-test, protected files unchanged:
  see the report with this release.

## Rollback — code
Revert the commit (`git revert <sha>`) and release as usual. Either commit can be reverted alone: revert commit 2 first
if both go.

## Rollback — database
None. No migration, no new table or setting. Quiet checks are noted inside the existing message metadata
(`quietChecks`); older code ignores them. Posts already signed "LeadFlow" stay so. After reverting commit 2, cards
already picked up by Grant, Elena or Marcus stay with them until they close (their "On it…" message names them), and
new Instinct tasks go to Maya again.
