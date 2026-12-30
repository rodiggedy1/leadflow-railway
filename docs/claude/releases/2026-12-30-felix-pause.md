# Felix on his own: paused (2026-12-30)

Goes on top of main 707290e2. The owner: "Temporarily disable Felix's autonomous AI activity immediately … Keep all existing
operational alerts, board cards and ordinary automated notifications working. Keep Felix available for manual requests from staff.
Do not redirect his work to another AI employee. Do not delete any existing functionality or historical data. Make this reversible
with a simple switch."

## The switch

Settings → General → **Felix on his own**, next to "Maya and the board teammates". Admin staff only. **Off from the release on**
(no saved value counts as off). Turning it on saves `on:<time>`; off saves `off` (app_settings, key `felixOnOwn`). Takes effect
within a minute.

## While it's off, LeadFlow never starts Felix by itself

1. **New cards** (possible no-show, no-show, late ETA, past start time, ETA call result, lockout): not picked up by him.
2. **Looks again** on his cards when news comes in (a text, a call, a reminder): none.
3. **Work cut short** by a restart: not resumed for him.
4. **Never-picked-up sweep**: skips his cards.
5. **Hand-offs** from another teammate to Felix: not picked up; they time out as any unanswered ask does (the card says so).
6. **His timers**: when one comes due it ends with "Felix's own follow-ups are paused in Settings", no AI call. LeadFlow's own
   check that re-opens a card whose question went unanswered still runs. He can't set a new timer while off.
7. **The 7:00 AM morning check** runs without him. A person pressing Refresh on Home still asks him.

Nobody else is started in his place: his cards are only left for people.

## Not changed

- Every alert and card is made exactly as before (the same checks, texts to the office, team texts, office calls for lockouts and
  emergencies after 20 minutes, Get ETA). Arrival cards close themselves on the team's tap, as they did before AI teammates worked
  them (they no longer wait for Felix to finish first).
- Tagging @Felix, replying to him, or replying in a thread he worked still gets him, with all his tools. A call he places for such
  a request still reports back to him.
- Maya, Grant, Elena, Marcus, Amara, Bloom and Rafael: unchanged. The all-teammates switch: unchanged.
- No data is deleted or changed. No schema change. Nothing about customer texts.
- The inbound-text webhook, the call list and the task list files.

## Turning him back on

Flip the switch on. He picks up cards made from that moment on, not the ones that piled up while he was off (those stay for
people). His timers that came due while off are not re-run.

## Cost

Every Felix wake-up that LeadFlow started is gone: card sessions (about $0.23 each), looks again and timers. Over the 7 days before
this, Felix had 75 alert cards for 39 late cleanings. One small settings read a minute.

## Files

server/maya/felixPause.ts (new), followThrough.ts, live.ts, timers.ts, tools.ts, morning.ts; server/selfClosing.ts;
server/settingsRouter.ts; client/src/pages/SettingsExactLive.tsx.
Tests: server/felixPause.test.ts (offline), server/felixPause.localdb.test.ts (local database).

## Rollback

- Code: release main 707290e2 again (tag pre-production-2026-12-30-felix-pause). Felix then works on his own as before.
- Database: nothing to undo. Only if the switch was flipped, one app_settings row `felixOnOwn` exists; old code never reads it.
  It can stay, or be removed by the owner. Quicker than a code rollback: flip the switch on.
