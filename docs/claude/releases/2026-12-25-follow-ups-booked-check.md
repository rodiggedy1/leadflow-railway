# 2026-12-25 — Follow-ups: people who booked come off (card and texts)

Base: main `568d5fa4e9e3d71464e28549082155a19e08f538` (Leads and Follow-ups cards movement).

## The problem (owner, 2026-12-25)
"Some of the people on this list booked service. You're not checking properly." The Follow-ups card, and the automatic
follow-up texts, only counted someone as booked if their conversation was marked Booked or they had a LeadFlow booking.
People booked in Launch27 (or only in the booking records the Leads card counts) stayed on the list, and could still be
sent never-replied follow-up texts. Staff follow-up dates only looked at one conversation's Booked flag.

## The change (owner-approved: "Fix card and texts")
New shared check `server/leads/bookedSince.ts`. A phone counts as booked if, at or after THAT person's own conversation /
follow-up plan started (less 10 minutes), any of:
- a conversation for the phone was marked Booked,
- a LeadFlow booking was made (not cancelled),
- a cleaning was added to the schedule — Launch27 or LeadFlow job, not cancelled,
- a booking record reached stage booked (the same record the Leads card counts; a cancelled one is stage cancelled).
Bookings from before the conversation never count, so a returning customer asking for a new cleaning stays in. Visits
that only continue a schedule they already had do not count either: LeadFlow's automatic repeats, and a recurring
Launch27 visit whose phone already had that same recurring schedule before the conversation.
Schedule numbers are matched on their last 10 digits (written many ways there); bookings, booking records and
conversations store one format and are matched exactly, using their phone indexes.

Pre-release check (owner, 2026-12-25) found and fixed: the first version used one window for everyone (back to the
oldest lead, up to 30 days) and also counted any visit dated in that window, so an existing customer's earlier or
already-scheduled visit could wrongly stop their follow-ups. It now uses each person's own start, and only bookings made
after it. The old LeadFlow-bookings check in both jobs used the same shared window; it is now part of this check.

Known limit: Launch27 visits carry the time they were imported, not the time they were booked. A brand-new booking shows
up as booked from its import (the daily import). A customer who changes the frequency of an existing Launch27 schedule
during the conversation counts as booked.

Used by:
- the never-replied texts job (`leadFollowUpTextJob.ts`) and the went-quiet follow-ups job (`conversationFollowUpJob.ts`):
  booked people get no further follow-up texts (their next step is recorded as skipped, "booked", as before);
- the Follow-ups card: all groups (it reads through the same two functions), plus staff follow-up dates.

Reads only. No database change, no new table or column, no change to wording, timing or switches.

## Tests
- `server/leads/bookedSince.test.ts` (new, 14 tests, invented 555 numbers): schedule booking found whatever the number's
  format; cancelled ignored; booking records / LeadFlow bookings / another booked conversation each count; 10-minute
  margin; bookings, records, conversations and one-time visits from before the start do not count; the next visit of a
  recurring schedule they already had does not count; a new recurring schedule does; each person judged from their own
  start; 4 queries (5th only for a new recurring visit), indexed phone matching, only SELECTs; both text jobs and all
  four card groups pass each person's start; only these three files use the check.
- Lead and follow-up tests: 245 pass (40 local-database tests skipped: no local database here).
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
