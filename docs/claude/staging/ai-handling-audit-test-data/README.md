# Staging-only test data for the AI Handling Audit page

Staging receives no real customer texts, so it has no customer tasks of its own. This script adds 8 fictional "(Audit Test)" tasks dated today, so the page has something to show. Nothing is sent or charged and no booking is changed.

On your Mac, in the repository folder:

```
bash docs/claude/staging/ai-handling-audit-test-data/staging-ai-handling-audit-test-data.sh
```

Paste the **staging** DATABASE_URL when asked (Railway > staging > leadflow-staging > Variables). It refuses any database other than `leadflow_staging`.

Then open **/admin/ai-handling-audit** on the staging site, signed in as an admin.

| Task (fictional) | Expected on the page |
|---|---|
| Gate code + parking (text) | Handled by AI |
| Move Thursday to Friday (text) | Needed staff: "LeadFlow couldn't match exactly one appointment." |
| Bring a ladder (text) | Needed staff: no automatic action |
| Oven question with an address (text) | Needed staff: no automatic action |
| Cancel next week (email) | Needed staff: AI doesn't make booking changes from emails or staff calls |
| Change the team (text) | Needed staff: AI is not allowed to make this kind of change on its own |
| Bathroom not cleaned (text, complaint label) | Left out while "Exclude complaints" is ticked |
| Charge my other card (text) | Left out while "Exclude payment issues" is ticked |

With both boxes ticked (the default): **6 requests, 1 handled by AI, 5 needed staff, 16.7%**. Untick both: **8 requests**. **Download CSV**: the name, gate code, phone number and address are replaced by [name], [code], [phone], [address], [unit].

The tasks also show as cards in Command Chat. Don't approve their changes (there is no real booking behind them).

To remove everything again:

```
bash docs/claude/staging/ai-handling-audit-test-data/staging-ai-handling-audit-test-data.sh --remove
```
