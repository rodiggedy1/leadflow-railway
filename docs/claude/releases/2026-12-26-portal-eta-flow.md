# Team portal: Start driving flow (2026-12-26)

Branch `claude/portal-eta-flow`, from `main` at 505dd5ec. Approved by the owner on 2026-12-26.

## What changes for teams

- **Before Start driving**, a job shows the town only (for example "Bethesda, MD 20814"), with the line
  "Street address unlocks when you tap Start driving". Tomorrow's jobs and the week list show the town only.
- **Start driving** opens a sheet: 10 / 15 / 20 / 30 / 45 / 60 minutes, each with its clock time, and a preview of
  the customer's text. "Send ETA and start driving" sends the existing on-the-way text (wording unchanged) and
  unlocks the full street address and **Navigate** (Google Maps driving directions).
- **Leave by** banner on a job not yet started: job time minus 25 minutes.
- **Running late** (while driving): +10 / 15 / 20 / 30 minutes. Sends Instinct's existing running-late text, word
  for word, with the new time. New trigger, approved by the owner. One text per tap.
- **I've arrived** unlocks the door code, entry details and the customer's instructions (shown as a locked box
  until then). Arrival text unchanged.
- **Previous job**: starting to drive to the next job while another job today is still open completes that job
  first. If it has no sign-off, the sheet says "Dana has no sign-off yet" with **Get sign-off** and **Customer was
  not home**. The sign-off rule itself is unchanged.
- **No address on a job**: Navigate shows "No address on this job: call the office."
- Start driving, Running late, I've arrived (in the portal) and Start job only work on the day of the job.
- Photos, sign-off and Mark job complete are unchanged.

## Where the address is locked (server)

- `server/portalJobLock.ts` (new): the rules.
- Today / Tomorrow / This week lists (`server/cleanerPortalReadOnlyRouter.ts`).
- The message panel's job lookup (`server/cleanerPortalMessagesRouter.ts`).
- The four older team job routes and the notes/checklist translation routes (`server/cleanerRouter.ts`).
- **Not changed:** Instinct's view of a cleaner's jobs (`readCleanerJobsToday`), so a cleaner who texts Instinct can
  still get the address and entry details. Separate item for the owner.

## Checks

- New tests: `server/portalEtaFlow.test.ts` (19).
- Three older portal tests updated for the approved lock (notes now need arrival; the ETA sheet wording; the
  address follows the refreshed list).
- Portal, cleaner, message and Instinct test files: 148 failing before, the same 148 after (all pre-existing).
- Type check: 580 errors before and after. Build passes.

## Production effects

- No database change. No migration. No new scheduled job. No new environment variable.
- New customer text trigger: Running late (existing wording).

## Rollback

- **Code:** re-release `main` at `505dd5ec` (the commit before this change) with the usual release steps.
- **Database:** nothing to undo. Progress rows written by Start driving / Running late are the same kind the
  portal already writes (status on_the_way, ETA time).

## Follow-up: cards in the demo's look (2026-12-26, owner: "there are too many buttons")

Commit after c7d1afd8 on the same branch. Screen only, plus the town finder.

- Today page: dark day header (team, date, "0 of 3 cleanings done", today's team pay total), then the yellow
  "Leave by … for …" bar. The "First job is ready" box and the two number boxes are gone (desktop keeps the totals
  in the side column).
- Each card: time, a chip (Locked / On the way / Running late / Arrived / In progress / Done), name, town,
  "service · beds / baths", a small "Team pay" line, and the grey lock line. One action by stage:
  next job → **Start driving**; while driving → **Navigate** + **I've arrived**, with a small **Running late?** link;
  arrived or working → **Open job**. Other cards have no button; tapping a card opens it. Only one job shows
  Start driving at a time, and none while the team is already on the way somewhere.
- **Contact client** left the cards; it is still in the job screen.
- Town finder: addresses written without commas ("12 Elm St Bethesda MD 20814") now show "Bethesda, MD 20814";
  if no town can be found it shows the state and zip, never the street.
- Tests: 3 new in `server/portalEtaFlow.test.ts`; two text checks in `server/cleanerPortalTomorrowViewContract.test.ts`
  updated for the new cards (Tomorrow cards still only open read-only details; finished jobs still open).
  Portal/Instinct set: 148 failing before and after (same tests). Type check 580. Build passes.
- Rollback: code: re-release `c7d1afd8` (the release before this follow-up), or `505dd5ec` to remove the whole
  Start driving flow. Database: nothing.
