# 2026-12-25 — "Leads right now" counts every booking made today

Base: main `cbdddc2688505e9c8872c7684e7885391e73c680` (salesperson Opus choice).

## The change (owner-approved: "yes you should count every booking")
Before: the card's "booked today" and Booked column only counted bookings by **today's new leads**. A booking made
on the website booking page without a quote conversation, by staff, or from a lead that came in on an earlier day
was not shown.

Now:
- The card also reads every LeadFlow booking made today (New York time) from the `bookings` table.
- Each one that isn't one of today's leads shows as a face in the **Booked** column, with its dollars and how it
  was booked ("$214 · Website", "· Booking link", "· Staff", or the staff member's first name). No source dot.
- "$ booked today" and the Booked count include them.
- **Unchanged:** "leads today", the source counts, lead cost and cost per lead (these bookings are not leads).
- Not counted: unfinished website checkouts (pending payment / expired), cancelled bookings, Launch27 customers
  moved into LeadFlow, free re-cleans. Bookings still only in Launch27 (not made in LeadFlow) are not on the card.
- A person with two bookings today shows once with both amounts added. Today's leads that booked stay on their lead
  (not counted twice).
- Maya's lead summary gets the same list (first names, how booked, amount), so "booked today" matches the card.
- Clicking one of these faces opens the same side panel (calls and texts by their phone number).
- If the bookings read fails, the card shows exactly as before (today's leads only) and logs a warning.

READ ONLY: one more SELECT (bookings joined to booking_funnel_records). Nothing is saved, sent or changed. No schema
change, no new setting, no scheduled job, no customer message.

Files: `server/leads/leadPipelineToday.ts`, `client/src/baseboard/LeadPipelineCard.tsx`,
`client/src/baseboard/LeadHistoryPanel.tsx` (shows "Website" etc. instead of a lead source for these faces).

## Tests
- `server/leadPipelineToday.test.ts`: 4 new tests — how-booked words; which bookings count (website, staff, link) and
  which don't (unfinished, cancelled, moved from Launch27, re-cleans, today's leads, the same booking twice);
  reading with invented rows (reads only, no leads today still shows bookings); the card (Booked column, dollars,
  leads/cost per lead unchanged, no "No leads yet" when there are bookings).
- `server/leadPipelineToday.localdb.test.ts` (real SQL on a throwaway local TiDB): a website booking by a non-lead is
  counted, an unfinished checkout isn't, and nothing in the database changed. 3/3 pass.
- 38 related test files (pipeline, history panel, Maya, lead board): same 2 offline failures as main (identical
  list), plus 4 new passing.
- Type check: 580 (baseline). Build: OK.

## Release (owner)
Note: the popup fix (`claude/text-popup-every-text`) is also waiting and uses the same base. Release one first; then
ask Claude to put the other on top of the new main before releasing it (the base sha must be the current main).
```
git fetch origin
git checkout -B claude/pipeline-every-booking origin/claude/pipeline-every-booking
scripts/push-main-safe.sh cbdddc2688505e9c8872c7684e7885391e73c680 pre-production-2026-12-25-pipeline-every-booking
```

## Rollback
- Code: redeploy `cbdddc26` in Railway, or use the tag above.
- Database: nothing (read only, no schema change, nothing written).
