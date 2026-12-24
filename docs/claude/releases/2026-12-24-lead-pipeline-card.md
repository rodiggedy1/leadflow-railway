# "Leads right now" card in Command Chat (2026-12-24)

Branch `claude/lead-pipeline-card`, built from live `main` afa573f8. Approved by the owner: "approved with cal ring but
texting should mean the customer at leat resonded once (and not just the automated thumbtack message about buying the
lead)", "you can add bark for now but keep their numbers 0 until i tell you", "for thumbtack leads ... should really only
count the ones i bought".

## What changes
- Ask Maya in Command Chat "where are our leads?" (or similar). Her reply carries a live card:
  - today's leads (New York day) flowing from **Thumbtack, Website, Phone call, Google, Bark** into
    **New → Talking → Quoted → Booked / Lost**;
  - client photos on the faces, as in texts;
  - tap a face to open the existing text drawer for that lead.
- **Thumbtack counts only leads we bought.** A Thumbtack lead counts when its Thumbtack lead record shows a lead price
  above $0, matched by phone or Thumbtack ID. Opportunity texts (leads we didn't buy) never count.
- **Bark** is shown and always 0, with no faces, until the owner says otherwise.
- Yelp, email and texted-in leads are left out.
- Stages:
  - **Talking** means the customer wrote back at least once. Thumbtack's automatic "accept the lead on Thumbtack" text
    doesn't count as a reply. A phone-call lead counts as Talking, because the customer phoned in.
  - **Quoted** means we sent a price or a booking link.
  - **Booked** means a booking was made today, or the lead is marked booked.
  - **Lost** means the customer opted out.
- Rings:
  - **green**: the customer has replied, a text went either way in the last 15 minutes, and the lead isn't booked or
    lost;
  - **orange**: Madison is on a live call with them right now.
- **Dollars booked today** appear in large type at the top of the card and again under Booked.
  - The amount is the first-cleaning total of bookings made today through LeadFlow by today's leads.
  - A lead marked booked without a LeadFlow booking counts as booked but adds no dollars.
  - Maya can say the total too.
- The card refreshes every 30 seconds, only while it is on screen.

## What does not change
- **No database changes.** The card only reads existing records: lead conversations, Thumbtack lead records, bookings and
  booking links.
- No texts, calls, charges, scheduled jobs or wording sent to customers or staff.
- Madison's calls behave exactly as before. The Vapi webhook only notes "call started / call ended" in memory, and it
  sends the same replies. That note is cleared on restart, and any call older than an hour is dropped.
- Proactive updates (Maya posting the card on her own) are not part of this release.

## Files
- `server/leads/leadPipelineToday.ts` (new: read-only lookup and rules)
- `server/leads/liveCalls.ts` (new: in-memory live calls)
- `server/vapiWebhook.ts` (+7 lines: note call start/end)
- `server/leadBoardRouter.ts` (new read-only `pipelineToday` query)
- `server/maya/tools.ts`, `chat.ts`, `pageAccess.ts`, `doingLabels.ts` (new read-only `show_lead_pipeline` tool)
- `client/src/baseboard/LeadPipelineCard.tsx`, `lead-pipeline.css` (new card)
- `client/src/pages/CommandChatExactLive.tsx` (shows the card under Maya's reply; face opens the text drawer)
- `client/src/baseboard/CommandBoardLayout.tsx` (board layout: a tapped face opens the text drawer there too)
- Tests:
  - `server/leadPipelineToday.test.ts` (new);
  - `server/leadPipelineToday.localdb.test.ts` (new);
  - `server/mayaTools.test.ts` and `server/agentLookupsA.test.ts` (tool lists updated).

## Checks
- New tests: 23 offline, plus 2 on a local throwaway TiDB with invented leads. They show:
  - the right leads, sources, stages and rings;
  - Maya's reply carries the card;
  - nothing in the database changed.
- Full offline suite, with and without this change: the same tests fail in both runs (all existing failures, listed in
  docs/claude/BASELINE.md). Nothing new fails. The change adds 23 passing tests.
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- Local app with invented data:
  - the card draws with photos, counts and green rings;
  - its live data request succeeds;
  - tapping a face opens the text drawer.

## To confirm on staging (owner)
- Ask Maya "where are our leads?" in Command Chat. The card should appear under her reply.
- Bought Thumbtack leads should appear under Thumbtack. If one you bought is missing, tell Claude: the price may be stored
  differently from what the card expects.

## Owner release steps
Run these on your Mac, in your LeadFlow folder.

1. Get the branch:

   ```bash
   git fetch origin
   git checkout -B claude/lead-pipeline-card origin/claude/lead-pipeline-card
   ```

2. Release it. The script checks that `main` is still afa573f8 and that this is a fast-forward:

   ```bash
   scripts/push-main-safe.sh afa573f81077a54e3a8c7ddaba93cb0a917748bd pre-production-2026-12-24-lead-pipeline
   ```

3. After the deploy, ask Maya "where are our leads?" in Command Chat and check the card.

If the script says `main` changed (something else was released first), stop and tell Claude: the branch needs to be
rebuilt on the new `main` and checked again.

## Rollback
- **Code:** redeploy the previous production deploy (afa573f8) in Railway, or use the rollback tag the release script
  creates (`pre-production-2026-12-24-lead-pipeline`).
- **Database:** nothing to undo (no database changes; the card only reads).
