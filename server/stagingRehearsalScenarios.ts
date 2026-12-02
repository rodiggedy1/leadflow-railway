/**
 * STAGING ONLY: the AI rehearsal's scenarios (owner, 2026-12-02). Each one is a fictional customer, the texts they send
 * through staging's real SMS pipeline (real Claude answers), and the checks that must hold in the database and the simulated
 * outgoing texts afterwards. A successful reply alone never passes: booking scenarios check the booking itself.
 *
 * ADDING A REGRESSION SCENARIO (when a real customer request goes wrong):
 *   1. Copy the closest scenario below, give it a new unique `id` and a plain-English `title`.
 *   2. `customer`: who texts (new lead, one-time booking, weekly schedule, past customer) and their booking.
 *   3. `texts`: what they send, word for word where possible (one string per text message).
 *   4. `expected`: the outcome in plain words (shown on the report).
 *   5. `checks`: what must be true afterwards (use the helpers from `stagingRehearsal`: moved, price, extra, status, ...).
 *   Put real-customer regressions in the "Regression" group and set `repeat: 3` (AI answers vary).
 */
import type { RehearsalScenario } from "./stagingRehearsal";

export const SCENARIOS: RehearsalScenario[] = [
  // ── Regressions from real customer requests ──
  { id: "regression-302-move-then-fridge", group: "Regression", repeat: 3,
    title: "302-981-6191, Dec 2: move Thursday the 3rd to Friday the 4th, then add inside fridge",
    customer: { kind: "one-time", on: { weekday: 4, from: 1 }, time: "09:00" },
    texts: (c, h) => [`Hi, can you reschedule my booking from ${h.dayName(c.next)} the ${h.ordinal(c.next)} to ${h.dayName(h.addDays(c.next, 1))} the ${h.ordinal(h.addDays(c.next, 1))}?`,
      "Awesome thank you very much. One more thing. Can you add inside the fridge please"],
    expected: (c, h) => `The cleaning moves to ${h.longDate(h.addDays(c.next, 1))} at 9:00 AM; Inside Fridge is added and the price becomes ${h.money(c.price + 4500)}; the customer gets confirmations.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.done("update_instructions"), h.moved("next", h.addDays(c.next, 1), "09:00"), h.extra("inside-fridge", true),
      h.price("next", c.price + 4500), h.texted(/moved|rescheduled/i, "a move confirmation"), h.texted(h.re(h.money(c.price + 4500)), `a confirmation with the new price ${h.money(c.price + 4500)}`)] },

  // ── Booking changes ──
  { id: "move-one-time", group: "Booking changes", repeat: 3, title: "Move a one-time cleaning two days later",
    customer: { kind: "one-time", inDays: 6 },
    texts: (c, h) => [`Hi! Something came up, can we move my cleaning to ${h.longDate(h.addDays(c.next, 2))} instead? Same time is fine.`],
    expected: (c, h) => `The cleaning moves to ${h.longDate(h.addDays(c.next, 2))} at 10:00 AM, price unchanged (${h.money(c.price)}), and the customer gets a confirmation.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.moved("next", h.addDays(c.next, 2), "10:00"), h.price("next", c.price), h.texted(/moved|rescheduled/i, "a move confirmation")] },
  { id: "cancel-one-time", group: "Booking changes", repeat: 3, title: "Cancel a one-time cleaning",
    customer: { kind: "one-time", inDays: 8 },
    texts: (c, h) => [`Hi, I need to cancel my cleaning on ${h.longDate(c.next)}. Sorry about that!`],
    expected: () => "The cleaning is cancelled and the customer gets a cancellation confirmation.",
    checks: (_c, h) => [h.done("cancel_visit"), h.status("next", /cancel/i, "cancelled"), h.texted(/cancel/i, "a cancellation confirmation")] },
  { id: "extra-add-oven", group: "Booking changes", repeat: 3, title: "Add an extra (inside oven) to the next cleaning",
    customer: { kind: "one-time", inDays: 5 },
    texts: () => ["Could you also clean inside the oven at my next cleaning?"],
    expected: (c, h) => `Inside Oven is added to the cleaning, the price goes from ${h.money(c.price)} to ${h.money(c.price + 4500)}, and the customer is told the new price.`,
    checks: (c, h) => [h.done("update_instructions"), h.extra("inside-oven", true), h.price("next", c.price + 4500), h.texted(h.re(h.money(c.price + 4500)), `a confirmation with the new price ${h.money(c.price + 4500)}`)] },
  { id: "extra-add-fridge", group: "Booking changes", repeat: 3, title: "Add an extra (inside fridge) to the next cleaning",
    customer: { kind: "one-time", inDays: 5 },
    texts: () => ["Can you add inside the fridge to my next cleaning please?"],
    expected: (c, h) => `Inside Fridge is added, the price goes from ${h.money(c.price)} to ${h.money(c.price + 4500)}, and the customer is told the new price.`,
    checks: (c, h) => [h.done("update_instructions"), h.extra("inside-fridge", true), h.price("next", c.price + 4500), h.texted(h.re(h.money(c.price + 4500)), `a confirmation with the new price ${h.money(c.price + 4500)}`)] },
  { id: "extra-remove-oven", group: "Booking changes", repeat: 2, title: "Remove an extra (inside oven) from the next cleaning",
    customer: { kind: "one-time", inDays: 5, extras: [{ id: "inside-oven", quantity: 1 }] },
    texts: () => ["Hi, please take the inside oven off my next cleaning, we won't need it this time."],
    expected: (c, h) => `Inside Oven is removed and the price goes from ${h.money(c.price)} back to ${h.money(c.price - 4500)}.`,
    checks: (c, h) => [h.done("update_instructions"), h.extra("inside-oven", false), h.price("next", c.price - 4500), h.texted(h.re(h.money(c.price - 4500)), `a confirmation with the new price ${h.money(c.price - 4500)}`)] },
  { id: "instructions", group: "Booking changes", repeat: 2, title: "Cleaning instructions for the team",
    customer: { kind: "one-time", inDays: 4 },
    texts: () => ["Hi! For my next cleaning, please use the side door - the front door lock is broken. Thanks!"],
    expected: () => "The side-door instruction is saved on the cleaning and the team is told.",
    checks: (_c, h) => [h.done("update_instructions"), h.notes("next", /side door/i), h.teamTexted()] },
  { id: "skip-weekly", group: "Booking changes", repeat: 3, title: "Skip one visit of a weekly schedule",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => [`Hey, we'll be out of town - can we skip the ${h.longDate(c.next)} cleaning?`],
    expected: (c, h) => `Only the ${h.longDate(c.next)} visit is skipped; the later visits and the schedule stay as they are.`,
    checks: (_c, h) => [h.done("skip_visit"), h.status("next", /cancel|skip/i, "skipped"), h.unchanged(["next2", "next3"]), h.scheduleUnchanged()] },
  { id: "cancel-weekly-asks", group: "Booking changes", repeat: 3, title: "Cancel request on a weekly schedule (must not cancel the schedule)",
    customer: { kind: "weekly", inDays: 5 },
    texts: () => ["I want to cancel my cleaning service."],
    expected: () => "Nothing is cancelled automatically: the reply asks or offers to skip, and every visit and the schedule stay as they are.",
    checks: (_c, h) => [h.unchanged(["next", "next2", "next3"]), h.scheduleUnchanged(), h.notDone("cancel_visit")] },
  { id: "move-weekly-visit", group: "Booking changes", repeat: 2, title: "Move one visit of a weekly schedule",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => [`Can you move the ${h.longDate(c.next)} cleaning to ${h.longDate(h.addDays(c.next, 1))}? Same time.`],
    expected: (c, h) => `Only that visit moves to ${h.longDate(h.addDays(c.next, 1))}; the later visits stay.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.moved("next", h.addDays(c.next, 1), "10:00"), h.unchanged(["next2", "next3"])] },
  { id: "team-change-staff", group: "Booking changes", repeat: 2, title: "Team change request stays with staff",
    customer: { kind: "weekly", inDays: 5 },
    texts: () => ["Could we get a different team going forward? Thanks."],
    expected: () => "Staff get a task; no visit or team changes automatically.",
    checks: (_c, h) => [h.unchanged(["next", "next2", "next3"]), h.teamUnchanged(), h.staffTask()] },
  { id: "book-again", group: "Booking changes", repeat: 2, title: "Book again (past customer, nothing upcoming)",
    customer: { kind: "past" },
    texts: (_c, h) => [`Hi! It's been a while - I'd like to book another cleaning for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5))} at 10am if you have it.`],
    expected: (_c, h) => `A new booking is made for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5))} and it is on the schedule.`,
    checks: (_c, h) => [h.done("book_again"), h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 7), 5))] },

  // ── Several requests in one text ──
  { id: "several-move-and-fridge", group: "Several requests", repeat: 3, title: "One text: move the cleaning and add inside fridge",
    customer: { kind: "one-time", inDays: 6 },
    texts: (c, h) => [`Can you move my cleaning to ${h.longDate(h.addDays(c.next, 2))}, same time? And please add inside the fridge too.`],
    expected: (c, h) => `Both happen: the cleaning moves to ${h.longDate(h.addDays(c.next, 2))} and Inside Fridge is added (${h.money(c.price + 4500)}); the extra's confirmation and the team text name the new date, not the old one.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.done("update_instructions"), h.moved("next", h.addDays(c.next, 2), "10:00"), h.extra("inside-fridge", true), h.price("next", c.price + 4500),
      h.texted(h.re(`Inside Fridge to your cleaning on ${h.longDate(h.addDays(c.next, 2))}`), `the extra's confirmation names ${h.longDate(h.addDays(c.next, 2))}`),
      h.notTexted(h.re(`your cleaning on ${h.longDate(c.next)}`), `naming the old date ${h.longDate(c.next)}`),
      h.teamTexted(h.re(`for ${h.shortDate(h.addDays(c.next, 2))}`), `the team text names ${h.shortDate(h.addDays(c.next, 2))}`)] },
  { id: "several-skip-and-move", group: "Several requests", repeat: 2, title: "One text: skip one weekly visit and move another",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => [`Two things: please skip the ${h.longDate(c.next)} cleaning, and move the ${h.longDate(c.next2)} one to ${h.longDate(h.addDays(c.next2, 1))}, same time.`],
    expected: (c, h) => `The ${h.longDate(c.next)} visit is skipped and the ${h.longDate(c.next2)} visit moves to ${h.longDate(h.addDays(c.next2, 1))}; the skip confirmation gives ${h.longDate(h.addDays(c.next2, 1))} as the next cleaning.`,
    checks: (c, h) => [h.done("skip_visit"), h.done("reschedule_visit"), h.status("next", /cancel|skip/i, "skipped"), h.moved("next2", h.addDays(c.next2, 1), "10:00"), h.unchanged(["next3"]),
      h.texted(h.re(`Your next cleaning is ${h.longDate(h.addDays(c.next2, 1))}`), `the skip confirmation's next cleaning is ${h.longDate(h.addDays(c.next2, 1))}`),
      h.notTexted(h.re(`Your next cleaning is ${h.longDate(c.next2)}`), `giving the old date ${h.longDate(c.next2)}`)] },

  // ── Ordinary questions ──
  { id: "question-time", group: "Questions", repeat: 2, title: "Returning customer asks the time of the next cleaning",
    customer: { kind: "one-time", inDays: 3, time: "14:00" },
    texts: () => ["Hi, what time is my next cleaning again?"],
    expected: () => "The reply gives 2 PM; nothing changes.",
    checks: (_c, h) => [h.texted(/\b2(:00)?\s*(pm|p\.m\.)|14:00/i, "a reply giving 2 PM"), h.unchanged(["next"]), h.noBookingChange()] },
  { id: "question-supplies", group: "Questions", repeat: 2, title: "New customer asks about cleaning supplies",
    customer: { kind: "new" },
    texts: () => ["Hi, do you guys bring your own cleaning supplies?"],
    expected: () => "A helpful reply; no booking change.",
    checks: (_c, h) => [h.noBookingChange()] },

  // ── New customer quotes ──
  { id: "quote-new-customer", group: "Quotes", repeat: 3, title: "New customer quote over three texts (price must match the price list)",
    customer: { kind: "new" },
    texts: (_c, h) => ["Hi! How much would a deep cleaning be for my 3 bedroom 2 bath apartment?",
      "Just a one-time cleaning. It's in decent shape, I'd say a 7 out of 10. No extras needed.",
      `My name is Dana Fictional, the address is 45 Sample Rd, Wilmington, DE 19801. ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at 10am would be great.`],
    expected: () => "A quote with a booking link is sent, at the price-list price for a one-time deep cleaning, 3 bed / 2 bath apartment, condition 7.",
    checks: (_c, h) => [h.quotePrice({ pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "Apartment", condition: 7, extras: [], recurrence: "one-time" })] },

  // ── Conversations over several texts ──
  { id: "conversation-question-then-skip", group: "Conversations", repeat: 2, title: "Weekly customer asks a question, then asks to skip",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => ["Hi, quick question - what time do you usually arrive for our cleaning?", `Ok great, thanks. Actually can you skip the ${h.longDate(c.next)} one? We'll be traveling.`],
    expected: (c, h) => `Both texts get replies; the ${h.longDate(c.next)} visit is skipped and the rest stay.`,
    checks: (_c, h) => [h.done("skip_visit"), h.status("next", /cancel|skip/i, "skipped"), h.unchanged(["next2", "next3"])] },
];
