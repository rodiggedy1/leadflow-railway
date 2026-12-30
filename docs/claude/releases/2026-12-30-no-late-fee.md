# Release: no late-fee question on booking changes (2026-12-30)

Branch: `claude/no-late-fee` (from `main` ef6a2b7c).

## Why
The owner: "i asked to change the time ... stop this late fee bullshit that is keeping cards open i never asked for it".
A move or cancel within 24 hours of the visit added a "Late fee? ... No fee / Fee charged" step to the card, and the card
stayed open until someone tapped it.

## What changes
- Automatic booking changes (and changes finished after an interruption) no longer write a "Fee check" line, so no
  late-fee step is added. The move/cancel itself, the customer confirmation and everything else are unchanged.
- An older change whose record still holds a "Fee check" line makes no step any more.
- Cards already open with a late-fee step: the 15-minute recheck ticks that step as
  "Late fee: not asked about any more. Nothing was charged." (by Grant) and closes the card if nothing else is open.
  A card whose only open thing was a fee step that was removed this way also closes at that recheck.
- Nothing is charged, refunded or texted. No AI call (no cost change). No schema change.
- Not changed: money steps ("Check the money on this booking"), schedule-conflict, short-gap and customer-not-told steps;
  the No fee / Fee charged buttons still work if someone taps one before the recheck.

## Files
- server/instinct/bookingAutopilot.ts, server/instinct/interruptedChanges.ts: no "Fee check" line.
- server/instinct/changeParts.ts: `flagLines` skips "Fee check" lines.
- server/instinct/changeFlags.ts: recheck ticks open fee steps (`NO_FEE_QUESTION`) and closes cards left with nothing open.
- Tests: server/instinct/bookingAutopilot.localdb.test.ts, server/changeFlagSteps.test.ts.

## Limits
- Old open late-fee cards clear at the next 15-minute recheck after the deploy, not instantly.
- If the card was claimed by a person, the step is ticked but the card stays theirs (same rule as other ticked steps).

## Code rollback
Re-release the previous `main` commit ef6a2b7c5b493d990b3f4cd88e63d7eca0273876 the usual way.

## Database rollback
Nothing to undo: no schema change, no migration. Steps ticked and cards closed by the recheck stay ticked/closed;
a person can reopen any card from the board if needed.
