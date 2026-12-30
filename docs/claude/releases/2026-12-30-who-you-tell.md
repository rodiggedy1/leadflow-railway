# Whoever you tell does the whole job (2026-12-30)

Goes on top of Cards 5. The owner told Maya to do something, and Grant woke up and worked on it too.

- **Whoever makes the change keeps the card.** When an AI teammate changes a booking and only a schedule conflict or a short gap
  is left, the card gets that teammate's own line ("The booking change is made. Still open: …") and nobody else is woken for it.
  The teammate is told to say in their message what is still open. The card stays open and unclaimed, so staff can take it.
- It closes by itself once the conflict is gone, or when a person taps an answer on the card, as today.
- When the customer writes or a person answers in the card's thread, the same teammate comes back.
- **While that teammate still has to tell the customer,** nobody else starts on the conflict of that same change for the first hour.
  The "tell the customer" step already waited that hour.
- **A name is enough in a thread.** "maya close this" goes to Maya, also when someone else spoke there last. It never adds an answer:
  it only changes who gives it. "Maya's cleaning", "call Maya" and "grant her the discount" don't count as calling a teammate.

## Not changed

- A change the customer asked for by text or on a call, with a conflict left, still goes to Grant within a minute. The same goes for
  one whose confirmation text couldn't be sent.
- Asking a teammate with @, asking a colleague while working a card, and new schedule cards work as before.
- Nothing about what is sent to customers, or when.

## Limits

- A name in the main chat (outside a thread) works as before.
- A name followed by a capitalized word ("Maya Lopez wants Friday") is read as a customer's name.

## Cost

No new AI calls. One wake-up less for each such change.

## Files

server/maya/followThrough.ts, server/maya/tools.ts, server/maya/chat.ts, server/instinct/changeParts.ts.
Tests: server/calledByName.test.ts (new), server/instinct/bookingAutopilot.localdb.test.ts ("KEEPS THE CARD").

## Rollback

- **Code:** redeploy the previous version in Railway, or undo this change's commits with the usual release process.
- **Database:** nothing to undo. No new tables, columns or settings. The lines already written on cards stay as normal messages.
  A card kept this way is not picked up by a second teammate after a rollback; staff can still finish it.
