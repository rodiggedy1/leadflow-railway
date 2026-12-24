# "Leads right now" card: garden look, faces first, activity line (2026-12-24)

Branch `claude/lead-card-garden`, built from live `main` 96aaf38d (the card itself is already live).
- Owner's look: "A3 green header" (the calmer Storybook garden).
- Owner's tweak list.
- Final layout: "faces first and activity ticker".

## What the owner sees
- **Green header, shorter card.** Title, LIVE and "N today" on one line, the white "$ booked today" box and a minimize
  button on the right. No empty space at the bottom.
- **Map across the card, fewer numbers.** Each source is a small coloured tag with its count. Each stage reads
  "2 new", "4 talking", "1 quoted", "1 booked · $189", "0 lost". The faces sit in the circles. The dotted trails flow
  toward the next stage.
- **Who we're talking with now.** Under the map, one chip per live conversation: "On a call with Eli",
  "Just texted Maria · 2 min ago" or "Ava texted · 3 min ago". Tap a chip to open their texts.
- **Activity line.** A slowly moving line at the bottom shows the latest 10 things that happened:
  - "New Website lead: Ivy"
  - "Just texted Gus"
  - "Maria replied"
  - "Sent a price to Dev"
  - "Gia booked · $214"
  - "On a call with Eli"

  It pauses under the mouse. "Last 10" opens them as a list, and you can tap any row to open the texts.
- **Minimize.** The arrow button folds the card into one green bar showing live faces, the latest activity, "N today"
  and $. The arrow opens it again. Each computer remembers this.
- **No black name banner.** Tapping a face no longer leaves a name banner on top. The name shows on hover.
- **New sources:**
  - Follow-ups and Past customers are on the map and show 0 for now. Filling them in is to be discussed.
  - Bark still shows 0.
- **Thumbtack rule (owner's words):** count only leads where we did NOT get Thumbtack's "accept the lead" text.
  - The card still needs the lead to be bought.
  - A bought lead whose texts include that notice is left out, even if it was bought after the notice came in.
- Nothing moves for people who turn off motion on their device.

## What does not change
- No database changes. No new tables or columns. The card only reads.
- The only new read is the booking's created time, used for "booked" in the activity line.
- No texts, calls, charges, scheduled jobs, AI instructions or customer wording.
- Maya's "where are our leads?" reply, the refresh every few seconds and tap-to-open-texts work as before.

## Files
- `server/leads/leadPipelineToday.ts`: the new sources at 0, the Thumbtack notice rule, the latest 10 activities, who
  texted last.
- `client/src/baseboard/LeadPipelineCard.tsx`: layout, chips, activity line, list, minimize, no banner.
- `client/src/baseboard/lead-pipeline.css`: styles and animations.
- Tests: `server/leadPipelineToday.test.ts`, `server/leadPipelineToday.localdb.test.ts`.

## Checks
- `server/leadPipelineToday.test.ts`: 27 of 27 pass. New tests cover:
  - a Thumbtack lead with the notice is left out;
  - the activity list (each kind, newest first, 10 at most, Bark left out);
  - the wording "Just texted Maria", "Maria replied", "Maria booked · $214";
  - Follow-ups and Past customers at 0;
  - the minimize button, and no name banner.
- `server/leadPipelineToday.localdb.test.ts` on a real local TiDB: 2 of 2 pass. A bought Thumbtack lead with the notice
  is left out, the activity is in the right order and nothing in the database changed.
- `server/mayaTools.test.ts` and `server/agentLookupsA.test.ts` pass.
- `server/baseboardBoardParity.test.ts`: the only failure is the existing "looks jumbled" one, which also fails on
  `main` (docs/claude/BASELINE.md).
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- Local app with invented leads:
  - the card draws and its data request succeeds;
  - the activity line moves;
  - minimize folds it and reopens it;
  - tapping a face opens the text drawer with no banner left behind.

## Owner release steps
Run these on your Mac, in your LeadFlow folder.

1. Get the branch:

   ```bash
   git fetch origin
   git checkout -B claude/lead-card-garden origin/claude/lead-card-garden
   ```

2. Release it. The script checks that `main` is still 96aaf38d and that this is a fast-forward:

   ```bash
   scripts/push-main-safe.sh 96aaf38df2958a4b8716bdf36b05d43f0d080c3f pre-production-2026-12-24-lead-card-garden
   ```

3. After the deploy, ask Maya "where are our leads?" and check the card. Try the minimize arrow and "Last 10".

If the script says `main` changed (something else was released first), stop and tell Claude. The branch then needs to
be rebuilt on the new `main` and checked again.

## Rollback
- **Code:** redeploy the previous production deploy (96aaf38d) in Railway, or use the rollback tag the release script
  creates (`pre-production-2026-12-24-lead-card-garden`). The card goes back to the previous look and counts.
- **Database:** nothing to undo (no database changes).
- The minimize choice is stored only in each browser. It is harmless after a rollback.
