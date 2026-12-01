// Up to 7 bedrooms and 7 bathrooms on the public booking page and the Booking CRM's New booking (owner, 2026-12-01).
// The pricing rule itself is unchanged: the bedroom base price + $30 per bathroom, × the service multiplier.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { calculatePublicBookingPrice } from "../shared/publicBookingPricing";
import { customerBookingLinkPricingSchema } from "../shared/bookingFunnel";

const price = (bedrooms: number, bathrooms: number, serviceId: "standard" | "deep" | "moveout" = "standard", recurrence: "one-time" | "weekly" | "biweekly" | "monthly" = "one-time") =>
  calculatePublicBookingPrice({ pricingMode: "home", serviceId, bedrooms, bathrooms, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);

describe("7 bedrooms and 7 bathrooms", () => {
  it("prices 6 and 7 bathrooms with the same $30 each; earlier sizes unchanged", () => {
    expect(price(5, 5).firstCleaningTotalCents).toBe(53900); // 389 + 5 × 30 (unchanged)
    expect(price(6, 6).firstCleaningTotalCents).toBe(62900); // 449 + 6 × 30
    expect(price(7, 7).firstCleaningTotalCents).toBe(76900); // 559 + 7 × 30
    expect(price(2, 7).firstCleaningTotalCents).toBe(41900); // 209 + 7 × 30
    expect(price(7, 7, "deep").firstCleaningTotalCents).toBe(92300); // 769 × 1.2 = 922.80
    expect(price(7, 7, "moveout").firstCleaningTotalCents).toBe(92300);
    expect(price(7, 7, "standard", "weekly").futureVisitTotalCents).toBe(61500); // 20% off
    expect(price(7, 7, "standard", "biweekly").futureVisitTotalCents).toBe(65400); // 15% off
    expect(price(7, 7, "standard", "monthly").futureVisitTotalCents).toBe(69200); // 10% off
  });
  it("still refuses more than 7 bedrooms or 7 bathrooms, and fewer than 1 bathroom", () => {
    expect(() => price(8, 2)).toThrow();
    expect(() => price(2, 8)).toThrow();
    expect(() => price(2, 0)).toThrow();
  });
  it("the booking checks accept 7 bathrooms and refuse 8", () => {
    const base = { pricingMode: "home", serviceId: "standard", bedrooms: 7, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" };
    const ok = (bathrooms: number) => customerBookingLinkPricingSchema.safeParse({ ...base, bathrooms }).success;
    expect(ok(7)).toBe(true);
    expect(ok(8)).toBe(false);
    for (const file of ["server/bookingCashAppRouter.ts", "server/bookingsRouter.ts", "server/internalExactBookingRouter.ts", "shared/bookingFunnel.ts"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/bathrooms: z\.number\(\)\.int\(\)\.min\(1\)\.max\(5\)/);
      expect(source, file).toMatch(/bathrooms: z\.number\(\)\.int\(\)\.min\(1\)\.max\(7\)/);
    }
  });
  it("every booking screen's bathroom counter goes to 7 (public page and the Booking CRM's New booking)", () => {
    for (const file of ["client/src/components/approved-book/FirstPage.tsx", "client/src/components/approved-book/SecondPage.tsx", "client/src/components/approved-book/ApprovedBookPayment.tsx",
      "client/src/components/internal-booking/InternalApprovedBookPayment.tsx", "client/src/components/internal-booking/InternalPublicBook.tsx", "client/src/pages/Book.tsx"]) {
      const source = readFileSync(file, "utf8"), at = source.search(/value=\{(flow\.)?bathrooms\}/);
      expect(at, file).toBeGreaterThan(0);
      expect(source.slice(at, at + 200), file).toContain("max={7}");
    }
    expect(readFileSync("client/src/pages/CustomerBookingLinksAdmin.tsx", "utf8")).toContain('label="Bathrooms" value={bathrooms} min={1} max={7}');
  });
});
