# "Leads right now": design D, Maya says it (2026-12-24)

Branch `claude/leads-sentence`, built on live `main` cb7b76ad (the Thumbtack bought fix).

## Why
The owner didn't like the "Leads right now" card: it felt like a box, and the scrolling line at the bottom wasn't useful.
Out of four new designs the owner picked D, "Maya says it", and approved the plan.

## What the owner sees
When someone asks Maya where the leads are, her reply shows, with no box:
- **One sentence with counts and faces,** for example "**6 leads** so far today. **1 new** (face), **1 talking** (face),
  **2 quoted** (faces), **1 booked** (face) for **$214**, and **1 lost** (face)."
  - Stages with no leads are left out.
  - Each stage shows up to 3 faces, then "+2".
  - Tapping a face opens that lead's texts, as before.
  - The green ring (texting now) and orange ring (Madison on a call) stay. Lost faces are grey.
- **A thin coloured bar** by stage.
- **"From 4 Thumbtack · 1 Website · 1 Phone call"** and **"Live · updated 10:42 AM"**.
- **"Latest":** the newest change on one line, for example "Sent a price to Dana · 4 min ago". Tapping it opens the texts.
- **Two buttons:**
  - **Call (name):** for the newest new lead. It opens that lead's texts, where the existing Call button is. It never
    starts a call itself.
  - **Open Leads:** the Leads page.
- It refreshes about every 30 seconds while it's on screen, as before.

Removed: the green header, LIVE pill, flow map, scrolling activity line, "Last 10" list and minimize button.

As agreed with the owner, the "Nudge" button and a second Maya message on each change are not included. Nudge would send
real texts to customers, so it needs the owner's wording and its own approval. Separate posts would need a new
background job.

## What does not change
- The data: the same lookup (`leadBoard.pipelineToday`), the same Thumbtack bought rule and the same counts.
- Maya's tool and instructions.
- No database, texting, calling, payment, scheduled job or customer wording changes.

## Files
- `client/src/baseboard/LeadPipelineCard.tsx`: the new look. The data, refresh and opener code are unchanged.
- `client/src/baseboard/lead-pipeline.css`: the new styles. The old card styles are removed.
- `server/leadPipelineToday.test.ts`: the card tests now check the new design.

## Checks
- `server/leadPipelineToday.test.ts`: 32 of 32 pass. New cases cover:
  - the sentence, with empty stages left out;
  - faces, rings and grey lost faces;
  - the bar;
  - sources (Bark left out at 0);
  - the Latest line;
  - Call (opens texts) and Open Leads;
  - no box, ticker or minimize;
  - the no-leads, loading and failure states.
- Related tests (Maya tools, agent lookups, Thumbtack marks, leads sidebar pins): 84 of 84 pass across 5 files.
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- A screenshot with invented leads, at chat width, checked by eye.

## Owner release steps
Run these on your Mac, in your LeadFlow folder.

1. Get the branch:

   ```bash
   git fetch origin
   git checkout -B claude/leads-sentence origin/claude/leads-sentence
   ```

2. Release it. The script checks that `main` is still cb7b76ad and that this is a fast-forward:

   ```bash
   scripts/push-main-safe.sh cb7b76ad542dc215f3a037fdfc4966e2df2f9503 pre-production-2026-12-24-leads-sentence
   ```

3. After the deploy, ask Maya "where are our leads?" and check the new reply.

If the script says `main` changed (something else was released first), stop and tell Claude.

## Rollback
- **Code:** redeploy the previous production deploy (cb7b76ad) in Railway, or use the rollback tag the release script
  creates (`pre-production-2026-12-24-leads-sentence`). The old card comes back.
- **Database:** nothing to undo (no database changes).
