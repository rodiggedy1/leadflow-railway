# "Leads right now": design A, Ledger (2026-12-24)

Branch `claude/leads-ledger`, built on live `main` 02fe2c99 (design D, "Maya says it"). The owner asked for A to be built so
they can compare it with D. Release it only if the owner picks A. It replaces D.

## What the owner sees
Under Maya's reply, with no box:
- **Big numbers:** leads today, $ booked today (green), new (blue), and "Live · updated 10:42 AM".
- **One column per stage** (New, Talking, Quoted, Booked, Lost):
  - each has a coloured line on top, the count and its name; Booked also shows its $;
  - each lists up to 3 people, newest and live conversations first, with:
    - their face, with a small source dot;
    - their name;
    - a short note: "Texting now", "On a call with Madison", "$214 · Thumbtack" or "Website · 25 min ago";
  - "+2 more" links to the Leads page;
  - tapping a person opens their texts;
  - the green and orange rings stay, and lost faces are grey;
  - empty stages stay, faded.
- **Bottom line:** where the leads came from ("4 Thumbtack · 1 Website · 1 Phone call · 0 Google · 0 Bark") and
  Open Leads.
- **Narrow chat** (under 620px wide): the columns become rows (count on the left, people side by side), so nothing
  gets squeezed.

D's sentence, Latest line and Call button are not part of A.

## What does not change
- The data: the same lookup (`leadBoard.pipelineToday`), the same Thumbtack bought rule and the same counts.
- Maya's tool and instructions.
- No database, texting, calling, payment, scheduled job or customer wording changes.

## Files
- `client/src/baseboard/LeadPipelineCard.tsx`: the Ledger look. The data, refresh and opener code are unchanged.
- `client/src/baseboard/lead-pipeline.css`: the Ledger styles, including the narrow-chat rows.
- `server/leadPipelineToday.test.ts`: the card tests now check design A.

## Checks
- `server/leadPipelineToday.test.ts` and related tests (Maya tools, agent lookups, Thumbtack marks, leads sidebar
  pins): 85 of 85 pass across 5 files.
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- Screenshots with invented leads, wide (860px) and narrow (600px), checked by eye.

## Owner release steps (only if you pick A)
Run these on your Mac, in your LeadFlow folder.

1. Get the branch:

   ```bash
   git fetch origin
   git checkout -B claude/leads-ledger origin/claude/leads-ledger
   ```

2. Release it. The script checks that `main` is still 02fe2c99 and that this is a fast-forward:

   ```bash
   scripts/push-main-safe.sh 02fe2c99fce605224b138067005d78705e59c46a pre-production-2026-12-24-leads-ledger
   ```

3. After the deploy, ask Maya "where are our leads?" and check the new reply.

If the script says `main` changed, stop and tell Claude.

## Rollback
- **Code:** redeploy the previous production deploy (02fe2c99, design D) in Railway, or use the rollback tag the release
  script creates (`pre-production-2026-12-24-leads-ledger`).
- **Database:** nothing to undo (no database changes).
