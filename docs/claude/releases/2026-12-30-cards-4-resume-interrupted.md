# Cards 4: work cut off partway is picked up again (2026-12-30)

Goes on top of Cards 3.

- What a teammate does on a card is noted as it happens. Cut off, they try once more about two minutes later and do only the rest.
- A text, email, call or booking is never repeated, also when it isn't known whether it went out.
- Cut off a second time, a person is tagged by name with the reason.
- Booking changes cut off before they were finished are verified and noted every five minutes, without AI. Their confirmation
  goes out only within two hours, and only if nobody texted the customer since.

## Cost

At most one extra AI turn per interrupted card. Right after the release, open cards that failed in the last 7 days get one try.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
