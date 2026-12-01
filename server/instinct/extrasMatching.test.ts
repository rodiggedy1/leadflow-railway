// Extras (owner-approved 2026-12-01): the customer's words matched to the booking price list, and the confirmation text.
import { describe, expect, it } from "vitest";
import { bookingConfirmationText, extrasDeltaCents, extrasWords, matchPricedExtra, resolveExtraChanges } from "../../shared/claudeBookingActions";

describe("extras", () => {
  it("matches the customer's words to the price list", () => {
    expect(matchPricedExtra("fridge")).toEqual({ id: "inside-fridge", label: "Inside Fridge", unitPriceCents: 4500 });
    expect(matchPricedExtra("Inside the oven")).toMatchObject({ id: "inside-oven" }); // small words are ignored
    expect(matchPricedExtra("inside oven")).toMatchObject({ id: "inside-oven" });
    expect(matchPricedExtra("laundry")).toMatchObject({ id: "laundry-load", unitPriceCents: 2500 });
    expect(matchPricedExtra("carpet shampoo")).toBeNull();
    expect(matchPricedExtra("inside")).toBeNull();                               // ambiguous: several "inside" extras
  });
  it("prices and words", () => {
    const items = resolveExtraChanges([{ name: "fridge", action: "add" }, { name: "interior windows", action: "add", quantity: 4 }, { name: "basement", action: "remove" }]);
    expect(extrasDeltaCents(items)).toBe(4500 + 4000 - 6000);
    expect(extrasWords(items)).toBe("add Inside Fridge; add Interior Windows ×4; remove Basement");
  });
  it("confirmation states the extra and the new price", () => {
    const items = resolveExtraChanges([{ name: "fridge", action: "add" }]);
    expect(bookingConfirmationText({ customerName: "Sarah Quinn", type: "update_instructions", date: "2026-12-10", time: "10:00", arrivalWindow: null, scope: "visit",
      extras: { items, afterCents: 24500 } })).toBe("Hi Sarah, done! We've added Inside Fridge to your cleaning on Thursday, December 10. The new price for that cleaning is $245.00. – Maids in Black");
  });
});
