# 2026-12-25 — AI salesperson: choose Sonnet 5.6 or Opus 5.6

Base: main `c629eb7408c05edb9fd6f7ab71fcaa69bdb62616` (Follow-ups booked check).

## The change (owner-approved: "build it")
Settings → AI salesperson gets a new toggle, **Use Opus 5.6**. Off (the default) = Sonnet 5.6, exactly as today.
On = the AI salesperson's replies to new customers (prices, questions, booking, payment link) are written by Opus 5.6.
- Saved as the app setting `instinctSalesAgentModel` (`sonnet` / `opus`) in the existing settings table. No schema change.
  The row is only created the first time the toggle is pressed.
- Read on every reply; takes effect from the next text. Anything but `opus`, or a failed read, = Sonnet 5.6.
- Only the salesperson reads it. Maya, the board teammates, the existing AI for existing customers, follow-ups and
  Madison stay on Sonnet 5.6 (unchanged code).
- Same request otherwise (same instructions, effort "medium", tools, checks). Admin staff only, like the other AI switches.
- To try it on your own phone first: put your number in "Test numbers only" in the same box.

Cost: Opus 5.6 is 2x Sonnet 5.6 per token ($4 / $20 per million vs $2 / $10), for the salesperson's replies only.
Note: Opus 5.6 needs the Anthropic account to keep data for 30 days. If the account is set to zero retention, Opus
calls fail; a failed reply falls back to the existing holding text and a staff task (as for any AI error). Turn the
toggle off to go back.

## Tests
- `server/instinct/salesAgent/live.test.ts`: Sonnet unless the setting says opus; a failed read = Sonnet; each reply uses
  the chosen model; Maya / existing AI / default model unchanged; Settings call is admin-only and saves sonnet|opus;
  the box shows the toggle. Existing Settings expectations updated for the third setting.
- `server/instinct/salesAgent/switchCard.test.ts`: fake tRPC gained the new save call.
- AI and settings tests (server/instinct, settings, sonnet56, boardAgentLines): same 140 offline failures as main
  (identical list, need keys / a database), plus 4 new passing.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/bookings-opus-test origin/claude/bookings-opus-test
scripts/push-main-safe.sh c629eb7408c05edb9fd6f7ab71fcaa69bdb62616 pre-production-2026-12-25-salesperson-opus-choice
```

## Rollback
- Quick: turn "Use Opus 5.6" off in Settings (no deploy).
- Code: redeploy `c629eb74` in Railway, or use the tag above.
- Database: nothing required. Optional clean-up: delete the one `instinctSalesAgentModel` row from app_settings (owner,
  only if wanted; the old code never reads it).
