# New-booking card (2026-12-31)

Owner, 2026-12-31: new bookings showed as a plain line ("🎉 New booking! … $140.00 · Standard Cleaning · 2027-01-07 at
08:30"). "i would rather use our new card … never close it." Approved plan: "yes".

## What changes

- On the boards (and in Threads), every new-booking post (`announce_booking`) now shows as the change card that My Home
  changes use: Done pill and stamp, "<Customer> booked a cleaning", a green date box (day + time or arrival window),
  chips (service, price, rooms, how often, address), a short "What happened" list and an **Open booking** link.
  Maya delivers it with her usual one-line intro (the same single saved AI line every board card already gets).
- It **never folds** into the green line (the same `keepOpen` the My Home cards use).
- Website/LeadFlow bookings: the Command Chat post's metadata also saves a `card` object (date, time, window, service,
  bedrooms, bathrooms, address, recurrence, Cash App paid, booking number). Older posts and posts from other places
  (My Home service bookings, the header "announce" button, the sales chat) get the same card from the name, amount and
  note they already carry.

## What does not change

- The customer's "You're booked!" text, the two office texts, who receives them, the delivery ledger, and the post's body.
- The celebration pop-up and sound, the old Command Chat page, the booking counts.
- No database change, no new setting, no scheduled job, nothing sent.

## Files

- `server/bookingCompletionNotifications.ts`: the `card` object in the post's metadata.
- `client/src/baseboard/changeCardModel.ts`: `readNewBooking`, `newBookingView`.
- `client/src/baseboard/BoardChangeCards.tsx`: `NewBookingCard`, `NEW_BOOKING`, status for Maya's line.
- `client/src/pages/CommandChatExactLive.tsx`: board feed + thread root use the new card, kept open.
- Tests: `server/newBookingCard.test.ts` (new); `server/bookingArrivalNotificationWindows.test.ts` (expects the `card`
  object; the pinned code fingerprint updated for this reviewed change).

## Checks

- New and related tests pass offline; full suite: 0 new failures vs main.
- Type check: 579 (unchanged). Build OK. Guard self-test 70/70. Protected files and migrations: no diff.

## Rollback

- Code: revert the commit (or release the previous main). Posts saved with the extra `card` data simply show as the old
  line again; nothing else reads it.
- Database: none. No schema change and no data written other than the extra metadata on new booking posts, which is
  harmless to leave in place.
