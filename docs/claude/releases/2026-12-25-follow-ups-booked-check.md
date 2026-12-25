# 2026-12-25 — Follow-ups: people who booked come off (card and texts)

Base: main `568d5fa4e9e3d71464e28549082155a19e08f538` (Leads and Follow-ups cards movement).

## The problem (owner, 2026-12-25)
"Some of the people on this list booked service. You're not checking properly." The Follow-ups card, and the automatic
follow-up texts, only counted someone as booked if their conversation was marked Booked or they had a LeadFlow booking.
People booked in Launch27 (or only in the booking records the Leads card counts) stayed on the list, and could still be
sent never-replied follow-up texts. Staff follow-up dates only looked at one conversation's Booked flag.

## The change (owner-approved: "Fix card and texts")
New shared check `server/leads/bookedSince.ts`. A phone counts as booked since the lead came in if any of:
- a conversation for the phone is marked Booked,
- a LeadFlow booking (not cancelled),
- a cleaning on the schedule — Launch27 or LeadFlow job, not cancelled — added since then or dated on/after that day,
- a booking record at stage booked (the same record the Leads card counts).
Phone numbers are matched on their last 10 digits, so differently written numbers match.

Used by:
- the never-replied texts job (`leadFollowUpTextJob.ts`) and the went-quiet follow-ups job (`conversationFollowUpJob.ts`):
  booked people get no further follow-up texts (their next step is recorded as skipped, "booked", as before);
- the Follow-ups card: all groups (it reads through the same two functions), plus staff follow-up dates.

Reads only. No database change, no new table or column, no change to wording, timing or switches.

## Tests
- `server/leads/bookedSince.test.ts` (new, invented 555 numbers): Launch27/schedule booking found whatever the number's
  format, cancelled ignored, booking records / LeadFlow bookings / another booked conversation each count, nobody booked
  stays on, only SELECTs, New York day for the schedule; both text jobs mark a Launch27-booked phone as booked; the card's
  staff dates use the check.
- Lead and follow-up tests: 204 pass (40 local-database tests skipped: no local database here).
- `server/followUpCron.test.ts` fails 9 tests offline on main too (not touched here).
- Type check: 580 (baseline). Build: OK.

## Release (owner)
```
git fetch origin
git checkout -B claude/follow-ups-booked-check origin/claude/follow-ups-booked-check
scripts/push-main-safe.sh 568d5fa4e9e3d71464e28549082155a19e08f538 pre-production-2026-12-25-follow-ups-booked-check
```

## Rollback
- Code: redeploy `568d5fa4` in Railway, or use the tag above.
- Database: nothing to undo (no database change; nothing is written by this change).
