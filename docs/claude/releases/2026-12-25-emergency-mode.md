# Emergency mode: a team can't make it today (owner-approved 2026-12-25)

Branch: `claude/emergency-mode` (from main 3abde13d).

## What it does
- **Starts when** a team texts that they can't make it today, for any reason ("my car broke down", "I'm sick", "family
  emergency", "can't make it"), or when staff press **Emergency: team can't work** on the Schedule, or ask Maya.
- **Checks which jobs.** LeadFlow texts the team: "Sorry about the car, Rosa. Which of today's jobs can't you make? Emily
  in Arlington 1–3 PM, Dan in Bethesda 3–5 PM." Completed jobs are left out. Staff can also tick the jobs themselves
  (on the Schedule popup or on the card), and then the team isn't asked.
- **Tells each customer:** "Hi Emily, the team scheduled for today had a vehicle problem. We're sorting it out and will
  update you shortly." (For any reason other than the car: "...can't make it.")
- **Offers the jobs** to every other team that has a job today (days off are ignored, no free-time check), except teams
  the customer tagged don't-send. Town and time only, no pay: "URGENT job today: 3 bed / 2 bath standard clean in
  Arlington, 1–3 PM. Can you take it?" Several jobs go in one text. Teams answer in their own words (no codes); the AI
  reads the answer and asks back if it isn't clear which job.
- **First team to accept gets it.** The database itself refuses a second winner, even if two teams answer at the same
  second or the server restarts. The team is changed the existing way (Schedule, Booking CRM and cleaner portal refresh).
  The new team gets the address and instructions; the other teams get "Thanks, that job's been taken."
- **Tells the customer:** "Another Maids in Black team will be there between 1–3 PM. Sorry for the change!" If the new
  team can only come later, the text gives the new time and asks if that's OK, and the office is told to watch for the answer.
- **The card in Command Chat** (posted by Felix) shows each job: offered to N teams / taken by X / nobody yet, every text
  sent word for word, and the buttons **Offer again**, **Assign a team myself**, **Text Emily to reschedule**, **Close**.
- **Nobody takes a job in 15 minutes:** the office is told (once per offer).

## Restrictions built in (✅ you asked for it · ⚠️ my choice — tell me to change any)
- ✅ Any reason a team can't make it starts it, not only the car.
- ✅ No no-show alert (teams don't always mark their arrival).
- ✅ Offers go to every team with a job today, except the team that can't work; days off ignored; no free-time filter.
- ✅ Teams the customer tagged don't-send are skipped.
- ✅ Town only and no pay in the offer; no YES codes; the AI asks back when unclear.
- ✅ First to accept wins; the others get "that job's been taken".
- ✅ Office told after 15 minutes with no taker.
- ✅ Same safety as other urgent texts: follows the "texting on my own" switch (aiUrgentSameDayTexts) and its test
  numbers. **When that switch is off, nothing is texted on its own: every text waits on the card under "Send these
  texts" for staff to press.** People who opted out are never texted, not even from a button. Same sender as every text.
- ⚠️ Wording for reasons other than the car: "Sorry to hear that, Rosa." to the team, "can't make it" to the customer.
- ⚠️ The text to the team that got the job: "Thanks, it's yours! Emily Carter, 12 Elm St, Arlington, VA 22201, 1–3 PM.
  Instructions: …" (the visit's instructions).
- ⚠️ When a team was offered several jobs, the "taken" text adds which one: "Thanks, that job's been taken (Arlington, 1–3 PM)."
- ⚠️ The reschedule text: "Hi Emily, we're so sorry, we couldn't find another team for today. Can we reschedule your
  cleaning? Just reply with a day that works for you." (sent only when staff press the button).
- ⚠️ The ask-back text: "Thanks! Which one can you take? Arlington 1–3 PM, Bethesda 3–5 PM."
- ⚠️ If the team's answer doesn't say which jobs, they are asked once more ("Sorry, which of today's jobs can't you
  make? …"), then the card asks staff to tick them. If they don't answer in 15 minutes, the card says so.
- ⚠️ If the team says they can make it after all, the case closes and nobody else is texted.
- ⚠️ A later time from a team counts only between 6 AM and 8 PM and later than the booked time.
- ⚠️ Launch27 visits: the Schedule shows the new team, and the card asks staff to change the team in Launch27 too
  (their portal and pay follow Launch27).
- ⚠️ The usual "new assignment" texts are not sent for an emergency change (they include a second customer text).
- ⚠️ One case per team per day; a second report of the same team adds a note to the open card.
- ⚠️ Cases left open close at the end of the day.
- ⚠️ English only.
- ⚠️ Order: the card's steps are oldest at the top (like the lockout card); the Schedule popup and "Assign a team myself"
  list teams A to Z; jobs are listed by time. Tell me if you want a different order.

## Production-visible changes
- **Database: one new table** `emergency_job_offers` (migration 0096, create-table only, approved). One row per job
  offered to a team. Cards are ordinary Command Chat messages.
- **New scheduled job:** every minute (at :40 seconds) a check for jobs nobody has taken after 15 minutes. It only reads
  and updates emergency cards; it does nothing when no emergency is open. It is off wherever scheduled jobs are off.
- **New texts** (listed above), all through the usual sender and the urgent-text switch.
- **Team texts:** while an emergency is waiting on a team, that team's text is read by emergency mode first; when it
  answers it, the usual AI reply is skipped so the team doesn't get two answers.
- The cleaner-text reader (Instinct) gets one more item, "can't work today", and Maya gets one tool, `team_emergency`.
- New procedures `emergencyCase.*` (signed-in staff only).
- No calls, no payments, no pricing change.

## Files
- New: server/emergencyCase.ts, server/emergencyCaseRouter.ts, client/src/baseboard/EmergencyCaseCard.tsx,
  client/src/baseboard/EmergencyStartPopup.tsx, server/versioned-migrations/0096_create_emergency_job_offers.sql
  (+ .postconditions.json, manifest entry)
- Changed: server/webhooks.ts, server/internalCron.ts, server/routers.ts, server/instinct/cleanerNotices.ts,
  server/instinct/instinctHandledWork.ts, server/maya/tools.ts, server/maya/doingLabels.ts,
  server/leadflowScheduleRouter.ts (one function exported, unchanged), client/src/pages/CommandChatExactLive.tsx,
  client/src/pages/LeadflowScheduleCRMExactLive.tsx
- Tests: server/emergencyCase.test.ts (25, offline), server/emergencyCase.localdb.test.ts (11, local database); updated
  server/mayaTools.test.ts, agentLookupsA.test.ts, teamPreferences.test.ts (0095 is no longer the last migration),
  scheduleCustomerCardColor.test.ts (records the two approved file changes).

## Tests run
- New offline tests 25/25; new local-database tests 11/11 (invented data, fake text service, no AI). One of them checks
  the new table with the same after-checks the deploy runs, so the deploy will not stop on it.
- Every migration-related test (46 files): same results as main, nothing new failing.
  They cover: two teams accepting at the same moment (only one wins), a restart re-running the offers (nothing sent
  twice), switch off (texts wait), test numbers only, opted-out people never texted, the 15-minute alert.
- Nearby existing tests (34 files: Schedule, Command Chat, webhooks, scheduled jobs, Maya, cleaner texts, lockouts):
  the same 19 failures as on main, none new. Local-database tests for lockouts, cleaner texts and Instinct's handled
  work: all pass.
- Type check: 580 errors, same as main. Build: passes.
- Not checked in a browser: the card and the Schedule popup. Please look at them on staging.

## Release (owner, on the Mac)
Main was 3abde13d when this was prepared and this branch sits directly on top of it. If main has moved, tell Claude
first and do not release.

Steps, one at a time:

```bash
cd ~/leadflow-railway
```

```bash
git fetch origin
```

```bash
git checkout -B claude/emergency-mode origin/claude/emergency-mode
```

```bash
scripts/push-main-safe.sh 3abde13da82f771cbbe396b8643dd09da1ff8de6 pre-production-20261225-emergency-mode
```

What happens on deploy: the usual boot steps, plus the migration runner creates `emergency_job_offers` (one new empty
table). Nothing is texted at deploy; nothing happens until a team reports it can't work or staff start a case.

After deploy, quick checks:
1. The site loads and Command Chat opens.
2. Schedule shows the **Emergency: team can't work** button; open it and close it without starting.
3. Settings → the urgent same-day texts switch is where you want it (off = every emergency text waits for a button).

## Rollback
- **Code:** redeploy the main commit from before this release (the usual way, from its pre-production tag). The button,
  card, Maya tool, team-text reading and the every-minute check all go away. Open emergency cards stay in Command Chat as
  plain messages.
- **Database:** nothing needs undoing; the new table is harmless when unused. Optional, only after the code rollback and
  only if you want it gone: `DROP TABLE emergency_job_offers;` (deletes the offer history).
