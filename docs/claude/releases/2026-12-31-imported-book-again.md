# Book again and Reclean on imported visits (2026-12-31)

Branch: `claude/l27-book-again-now` (from main `0585a652f`).

## What changes (plain language)

Owner: "l27 imports should act the same as leadflow bookings … it's just one booking."

A booking imported from the old system (shown in the Booking CRM as "Launch27 import") now has the same
**Book again** and **Reclean** buttons as a LeadFlow booking:

- In the booking drawer's Actions menu (Booking section).
- In the Booking CRM search results.
- On both Booking pages (the current one and the Baseboard one).

Pressing either opens the same popup as today. It is filled from the imported visit: service, home size, extras,
time, address, customer notes, price, the visit's team (when exactly one active LeadFlow team is linked to it) and the
customer's saved card (by phone). Anything the old system doesn't record is listed in the popup for staff to check
(for example: extras that have no LeadFlow match, a missing bathroom count, an hourly service, no price, no phone, or
upcoming cleanings still in the old system). The popup also says: "This creates a LeadFlow booking that LeadFlow manages
and bills. Don't also book it in Launch27."

The result is an ordinary LeadFlow booking — exactly what Book again / Reclean already create today. Book again sends the
usual booking confirmation; Reclean sends none (unchanged). Nothing is charged; a saved card is only attached.

The imported visit itself is only read. It is never changed, and no note is written on it (the new booking gets the note
"Booked again from Launch27 visit L27-…" or "Reclean from Launch27 visit L27-…"). A visit that is already part of a
LeadFlow booking is refused (book again from that booking instead).

LeadFlow bookings work exactly as before.

## Files

- server/bookAgainService.ts — reads an imported visit as the source; exactly one source per request.
- server/bookingsRouter.ts — `bookAgainDraft` and `bookAgain` take a booking id or an imported visit id (exactly one).
- client/src/components/BookAgainDialog.tsx — accepts either source; shows the note and the things to check.
- client/src/components/BookingCrmSearch.tsx — buttons on imported results.
- client/src/pages/BookingsCRMExactLive.tsx, client/src/pages/BaseboardBookings.tsx — buttons in the drawer; popup wiring.
- Tests: server/bookAgainImported.test.ts (new), server/bookAgain.localdb.test.ts (7 new local-database cases),
  and the pinned button text in server/reclean.test.ts, server/bookingDrawerV10.test.ts, server/baseboardBookingsParity.test.ts.

No database change, no new scheduled job, no change to texts' wording or triggers, payments, pricing or any outside service.

## Checks

- New and updated tests pass offline; local throwaway database: 14 of 14.
- Full offline suite: no failure that isn't already on main.
- Type check: 579 errors (same as main, none new). Build OK. Safety guard self-test 70/70.
- Protected files and migrations: no change.

## Rollback

- **Code:** revert the release commit on main (or redeploy the previous main commit `0585a652f`). The buttons disappear
  from imported visits again; LeadFlow bookings are unaffected either way.
- **Database:** none needed. No schema change and no data migration. Bookings already made from imported visits are
  ordinary LeadFlow bookings and stay valid after a code rollback.
