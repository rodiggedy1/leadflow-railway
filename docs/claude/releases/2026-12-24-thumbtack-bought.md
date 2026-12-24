# Thumbtack "bought" fix: quoted leads back on the card, Bought / Not bought marks (2026-12-24)

Branch `claude/thumbtack-bought`, built on live `main` ed8f0f32 (the faces-first "Leads right now" card).

## Why
The owner reported that the quoted people were gone from the "Leads right now" card.
- **Cause:** the previous release hid every Thumbtack lead whose texts included Thumbtack's "accept the lead on Thumbtack"
  notice. That notice also lands in the texts of leads we buy afterwards, so bought and quoted leads (Maria) were hidden.
- **The old "bought" test didn't work either.** It used the lead price, but every Thumbtack lead has a price, bought or
  not. Refund links and status are on every lead too.

## The rule now (owner-approved)
A Thumbtack lead is **bought** when the line is connected:
- we texted them, at least **1 minute** passed, and the notice did **not** come back after our latest text; or
- the customer's own text came through after a notice (a lead bought later).

It is **not bought** when the notice answered our latest text and the customer hasn't written since. A "New Thumbtack
opportunity" text alert that was never texted is not bought either.

Right after our first text (under 1 minute), or before we have texted at all, the lead is still being checked. It has
no mark and is not counted yet.

## What the owner sees
- **"Leads right now" card:** only bought Thumbtack leads show and count. Quoted Thumbtack leads like Maria are back.
- **Leads sidebar:** every Thumbtack card shows a mark after the name:
  - **Bought:** a green pill, and the whole card is lightly green with a green edge;
  - **Not bought:** a grey pill.

  Other sources get no mark.
- The card and the sidebar use the same rule, so they always agree.

## What does not change
- No database changes. Everything is read-only.
- No texts, calls, charges, scheduled jobs, AI instructions or customer wording change.
- Thumbtack's notice is still never treated as the customer replying.
- Website, Phone, Google and Bark counting is unchanged.

## Watch for
If Thumbtack sends its notice only once per lead, a second text from us to an unbought lead would turn it "Bought"
after 1 minute. If you see an unbought lead marked Bought, tell Claude. The fix is to make a notice stick until the
customer writes (not done, because it wasn't asked for).

## Files
- `server/leads/thumbtackBought.ts` (new): the rule, plus the sidebar's read-only lookup.
- `server/leads/leadPipelineToday.ts`: the card uses the rule. The lead-price lookup is removed.
- `server/leadBoardRouter.ts`: the leads list sends each Thumbtack card's status. If the lookup fails, cards show no mark.
- `client/src/components/leadFollowUpModel.ts`: the status field and the mark helper.
- `client/src/baseboard/BoardLeadsRuntime.tsx` and `baseboard-leads-panel.css`: the pill and the green card.
- Tests:
  - `server/leadPipelineToday.test.ts`;
  - `server/leadPipelineToday.localdb.test.ts`;
  - `server/thumbtackBoughtMarks.test.ts` (new);
  - `server/boardLeadsLookPins.test.ts`, where the pinned name line now includes the mark.

## Checks
- `server/leadPipelineToday.test.ts`: 32 of 32 pass. The cases covered:
  - bought (1 minute, no notice);
  - checking (under 1 minute, not texted);
  - not bought (notice after our text);
  - bought later (the customer wrote after the notice: the Maria case);
  - we texted again after the notice and no new notice came;
  - the opportunity alert;
  - the reader with invented leads: Ava, Maria and Ian count; Hana, Ben, Cara and Jo don't; no lead-price lookup.
- `server/thumbtackBoughtMarks.test.ts`: 5 of 5 pass. They cover the pill wording, the green card and the sidebar
  lookup (bought, not bought, checking, another texts copy), reads only, and the router wiring.
- `server/leadPipelineToday.localdb.test.ts` on a local TiDB: 2 of 2 pass. Maria is counted as quoted, Ben and Hana
  are not, and nothing in the database changed.
- Leads sidebar, follow-up and Maya tests pass: 161 of 161 across 9 files.
- Type check: 580 errors (baseline), none in the changed files. `pnpm build` passes.
- Full offline suite compared with live `main` ed8f0f32, run the same way: the same 731 tests fail on both (they were
  already failing), there are no new failures, and this branch adds 10 passing tests.

## Owner release steps
Run these on your Mac, in your LeadFlow folder.

1. Get the branch:

   ```bash
   git fetch origin
   git checkout -B claude/thumbtack-bought origin/claude/thumbtack-bought
   ```

2. Release it. The script checks that `main` is still ed8f0f32 and that this is a fast-forward:

   ```bash
   scripts/push-main-safe.sh ed8f0f32095b5eb52eb1ad15476a9bd7f747ca94 pre-production-2026-12-24-thumbtack-bought
   ```

3. After the deploy:
   - ask Maya "where are our leads?" and check that the quoted Thumbtack leads are back;
   - open the leads sidebar and check the Bought / Not bought marks.

If the script says `main` changed (something else was released first), stop and tell Claude.

## Rollback
- **Code:** redeploy the previous production deploy (ed8f0f32) in Railway, or use the rollback tag the release script
  creates (`pre-production-2026-12-24-thumbtack-bought`). The card goes back to hiding Thumbtack leads with the notice,
  and the sidebar marks disappear.
- **Database:** nothing to undo (no database changes).
