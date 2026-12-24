# 2026-12-24 — Leads card: lead cost for the day and cost per lead

Base: main `2eb28d5d` (Leads card replies: one-line intro with the card, the rest as a second message).

## The change
Owner: "put the lead cost for the day as well and cost per lead" — "cost per lead will be the blended cost i.e total
lead cost/total leads".

Two more big numbers on the "Leads right now" card, after "new":
- **lead cost**: what today's leads cost = the Thumbtack lead price of each bought Thumbtack lead on the card.
- **per lead**: lead cost ÷ all leads on the card today (every source). "—" when there are no leads yet.

The agents' lead lookup (show_lead_pipeline) also gets both numbers, so they can say them.

Where the price comes from: Thumbtack sends it with every new lead (the "Thumbtack lead price" already shown in lead
details). It is matched to the lead by phone, each Thumbtack lead counted once. Unbought Thumbtack leads are not on the
card and don't count (same rule as the card's Thumbtack count). Bark stays out, like its count. Other sources have no
price recorded in LeadFlow, so they count as $0 in the total and as leads in the per-lead number.

- server/leads/leadPipelineToday.ts: `priceCents`, `thumbtackLeadCosts` (one read-only query, same shape as the Leads
  page's own Thumbtack query, only when a bought Thumbtack lead is on the card), `costCents` per lead and in total.
- client/src/baseboard/LeadPipelineCard.tsx: "lead cost" and "per lead" numbers.

Unchanged: who counts as bought, stages, the columns, everything else on the card. Reads only; no database change.

## Tests (offline, invented data)
- server/leadPipelineToday.test.ts: total and blended per lead ($66 / 4 = $17; Bark out; no leads = none), price
  reading ("$22.00", "$1,250.50", "$0.00", junk), Thumbtack prices by phone (same lead once, older days out, bad rows
  skipped, one SELECT), the card shows "$66 lead cost" / "$11 per lead" / "— per lead", the reader reads Thumbtack's
  lead events once, last, only for cost.
- server/leadPipelineToday.localdb.test.ts: Ava's $22 lead counts; unbought Hana's $22 doesn't (needs a local
  test database; skipped here).
- 9 lead/agent test files: 140 passed. Type check: 580 errors (baseline). Build: OK.
- Look checked with invented leads at a wide and a narrow chat width.

## Release (owner)
```
git fetch origin
git checkout -B claude/leads-card-cost origin/claude/leads-card-cost
scripts/push-main-safe.sh 2eb28d5da93103b211df1d63841d3a24c2f8c814 pre-production-2026-12-24-leads-card-cost
```

## Rollback
- Code: redeploy `2eb28d5d` in Railway, or use the tag above.
- Database: nothing to undo (no database change, reads only).
