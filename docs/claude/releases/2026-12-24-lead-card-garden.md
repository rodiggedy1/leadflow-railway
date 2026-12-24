# "Leads right now" card: calm garden look (2026-12-24)

Branch `claude/lead-card-garden`, built from live `main` 96aaf38d (the card itself is already live). Owner's pick from
the design options: "A3 green header" (the calmer Storybook garden, matching the rest of the app).

## What changes (look only)
- Header: the same dark green as the app. Title, LIVE and time on the first line, the three counts as soft chips under
  them, and the white "$ booked today" box on the right.
- Lines from each source and between stages are a soft colour band with a dotted trail on top. The trail slowly flows
  toward the next stage when leads went that way.
- Stages are soft tinted circles (blue New, green Talking, purple Quoted, gold Booked, rose Lost) that breathe very
  slightly. A soft ring pulses around Talking while someone is talking.
- The booked dollars under Booked are gold, to match the Booked circle. The big amount at the top is unchanged.
- Light grey-green card body and footer.
- People who turn off motion on their device see no animation.

## What does not change
- Same data, counts, rules, faces, rings, refresh and tap-to-open-texts. No server change.
- No database changes. No texts, calls, charges, scheduled jobs or customer wording.

## Files
- `client/src/baseboard/LeadPipelineCard.tsx` (colours, header layout, dotted trails, Talking pulse)
- `client/src/baseboard/lead-pipeline.css` (styles and animations)

## Checks
- `server/leadPipelineToday.test.ts`: 23 of 23 pass.
- `server/baseboardBoardParity.test.ts`: the only failure is the existing "looks jumbled" one, which also fails on `main`
  (docs/claude/BASELINE.md).
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- Local app with invented leads: the card draws in the new look, its data request succeeds and tapping a face opens the
  text drawer.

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

3. After the deploy, ask Maya "where are our leads?" and check the card.

If the script says `main` changed (something else was released first), stop and tell Claude: the branch needs to be
rebuilt on the new `main` and checked again.

## Rollback
- **Code:** redeploy the previous production deploy (96aaf38d) in Railway, or use the rollback tag the release script
  creates (`pre-production-2026-12-24-lead-card-garden`). The card goes back to the previous look.
- **Database:** nothing to undo (no database changes).
