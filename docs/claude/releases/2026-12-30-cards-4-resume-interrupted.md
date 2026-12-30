# Cards 4: work cut off partway is picked up again (2026-12-30)

Goes on top of Cards 3.

- What a teammate does on a card is noted as it happens. Cut off, they try once more about two minutes later and do only the rest.
- A text, email, call or booking is never repeated, also when it isn't known whether it went out.
- Cut off a second time, a person is tagged by name with the reason.
- Booking changes cut off before they were finished are verified and noted every five minutes, without AI. Their confirmation
  goes out only within two hours, and only if nobody texted the customer since.

## Corrections before release (2026-12-30)

- **Already done another way.** A skip, cancellation or move that LeadFlow left to staff, and that was then made in the Booking CRM or
  on another card, is ticked by reading the schedule every 15 minutes, without AI. The change itself is set aside, so it can't be
  made twice. If no text of ours names the date, "Tell the customer" stays as a step.
- A look that was cut off keeps the loop rules of Cards 1 and the waiting rules of Cards 2 on its second try.
- A cut-off change that landed close to another cleaning gets its short-gap step too.

## With the Send it / Don't send buttons (owner, 2026-12-30)

- A message written for a click and then cut off never went to anyone. The second try writes it again; the card shows it once.
- A confirmation that was going out by itself when it was cut off, by text or email, is never sent again: a person checks.
- A change a teammate made from a card and that was cut off before the customer heard: "Tell the customer about this change"
  stays as a step, which one tap or the buttons settle.

## Limits

- Permanent schedule changes, team changes, notes and extras made elsewhere aren't recognized; the teammate or a person ticks them.
- Something that may have gone out is never sent again. A person checks it, even when it turns out it never went.

## Cost

At most one extra AI turn per interrupted card. Right after the release, open cards that failed in the last 7 days get one try.

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commit with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings.
