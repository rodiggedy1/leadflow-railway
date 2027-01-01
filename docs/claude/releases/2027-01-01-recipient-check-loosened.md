# Recipient check loosened (owner, 2027-01-01: "you took it too far")

## What was wrong
The number check (server/maya/recipientCheck.ts) trusted a phone number only if it was on a customer, booking, lead,
cleaner, team or applicant record, or in a text conversation the person wrote in themselves. A prospect who only phoned
in, and was then texted by our team, looked like an invented number, so an approved text was blocked. It also refused
whenever the AI gave no name, even for a known number.

## What changed
- Callers count: a number in voice_calls, missed_calls, callback_tasks or openphone_call_recordings is a known number.
  Read last, only when no other record holds the number, exact stored forms only (voice_calls and missed_calls are indexed).
- Team texts count: a text conversation where a person on our team texted them counts (staff name, or "OpenPhone" for
  Quo-app texts). Texts from Instinct, LeadFlow AI, Jade, automatic follow-ups and AI teammates still don't.
- A name is only needed to catch a mix-up: with no name, a number or email on any record is used; with a name, it is
  refused only when the number is on record for a different named person. A record with no name saved never blocks.
- Unchanged: invented numbers found nowhere are refused; a number on record for someone else is refused; record keys,
  the card's own customer, numbers the team wrote in the chat, non-US numbers (team-given only), and the re-check before
  queued calls and group texts all work as before.

## Files
server/maya/recipientCheck.ts, server/recipientCheck.test.ts, this note.

## Checks
recipientCheck tests 36 passed; full offline suite: no new failures (only the two clock-dependent cleanerRunningLate
tests, which fail on unchanged main too); tsc 579; build OK; guard 71 PASS; protected files unchanged.

## Rollback
- Code: revert this commit.
- Database: none (read-only lookups; no schema or data change).
