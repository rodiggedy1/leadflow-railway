# One-off invoice draft: real PDF and link before Confirm, one card (2026-12-25)

Branch: `claude/invoice-draft-pdf` (from main db3f42c8). Owner report: "it created two cards by mistake and it didn't show
the pdf of the invoice or the invoice link"; "i can't confirm if i can't see it". Owner chose "Real invoice before Confirm".
Scope kept to this ("keep the scope narrow"); weekly set-ups, reminders and the morning job are unchanged.

## What changes

1. **One card.** When the AI drafts an invoice and also looks up the person's invoices in the same reply, only the draft
   card shows (before, the person's list showed the same draft a second time).
2. **One-off invoice drafts make the real invoice right away, without emailing it.**
   - The PDF is attached to the AI's reply (the same PDF file card as other PDFs).
   - The card shows "Invoice <number> · made, not emailed yet", an "Open the PDF" link and the invoice link.
   - **Confirm and send** emails that same invoice (same number, link and due date) and posts it as before.
   - ⚠️ As chosen: **Cancel** emails nothing but leaves the made invoice unsent and open on the Invoices page (voiding doesn't
     exist yet). Its cleanings count as invoiced, so the same dates can't be drafted again.
   - The due date is set when the draft is made: 7 days from the draft day.
3. Weekly set-ups: unchanged (the card still shows last week as an example; nothing is made until the Monday run).

## Files

`server/invoiceSchedules.ts` (make the draft invoice; Confirm emails it; card data), `server/maya/tools.ts` (PDF under the
reply; one card; tool wording), `client/src/baseboard/InvoiceCards.tsx` (PDF and link on the draft card), tests
`server/invoiceSchedules.test.ts`, `server/invoiceSchedules.localdb.test.ts`. No database change.

## Tests

- Local TiDB: 15/15 (new: draft makes the invoice and doesn't email; the card shows number and link; Confirm a day later
  emails the same invoice once; a second click does nothing; Cancel emails nothing; payments off makes nothing).
- Offline: invoice, AI tools, boards, Invoices page and migration-order tests: 129/129. Type check 580 (baseline). Build OK.

## Rollback

- Code: release main db3f42c8 again.
- Database: nothing to undo (no schema change). Drafts made with this version keep their unsent invoices.

## Release (owner, on your Mac)

```
git fetch origin
git checkout -B claude/invoice-draft-pdf origin/claude/invoice-draft-pdf
scripts/push-main-safe.sh db3f42c8a40564fac0f5968855afa6f7866a34ea pre-production-2026-12-25-invoice-draft-pdf
```
