# Saved sales comparisons (staging only)

Staging keeps comparison results in memory only: a redeploy clears them. Files here keep them.

- `compare-1797218415149-rebuilt.json` — the ORIGINAL comparison (2026-12-14): current AI vs the first
  new salesperson (no memory), test scenarios v1, 23 conversations. Rebuilt from the pasted report
  because staging restarted; re-scoring it reproduces the reported figures. It can be graded again
  any time from Settings → Sales comparison → "Regrade a saved comparison…" (conversations are not rerun).
- `compare-1797234723418.json` — the v2 comparison (2026-12-14): current AI vs the new salesperson WITH
  memory, test scenarios v2, 23 conversations, $5.40, 671 Claude calls, graded, with per-text intent checks
  and memory records. Downloaded from staging; the fictional test phone numbers and the staging card-link
  codes were removed before saving. Regrade the same way as above.

Fictional test customers only; no phone numbers, keys or real customer data.
