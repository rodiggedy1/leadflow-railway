// Instinct books new cleanings by text (owner-approved 2026-12-03): the customer's text and the Settings switch. Offline.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { bathroomsShown, renderSmsBookingQuoteSummary, renderSmsBookingReservedSummary } from "./bookingQuotePresentation";

const input: CreateCustomerBookingLinkInput = {
  customerName: "Rosa Prueba", customerPhone: "+13025550111", address: "45 Invented Lane, Testville, DE 19901",
  requestedLocalDate: "2026-12-08", requestedLocalTime: "09:00", notes: [],
  pricing: { pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" },
};
const snapshot = createPublicBookingPriceSnapshot(input.pricing);
const URL = "https://your-site.example/add-payment/bp1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

describe("Instinct booked the cleaning: the customer's text", () => {
  it("English: reserved for the date and time, the same details, and the payment link to finalize (no charge today)", () => {
    const text = renderSmsBookingReservedSummary(input, snapshot, URL, "en");
    expect(text.startsWith("You're booked! 🎉 Your cleaning is reserved for Tuesday, December 8 at 9:00 AM. Here are the details:\n\n📅 Date: Tuesday, December 8\n⏰ Time: 9:00 AM\n📍 Address: 45 Invented Lane, Testville, DE 19901\n")).toBe(true);
    expect(text).toContain(`💵 Total: ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: snapshot.breakdown.firstCleaningTotalCents % 100 ? 2 : 0 }).format(snapshot.breakdown.firstCleaningTotalCents / 100)}`);
    expect(text.endsWith(`Last step to finalize your booking: add your card, Apple Pay or Google Pay here to secure it (no charge today): 👇\n🔗 ${URL}`)).toBe(true);
    expect(text.split(URL)).toHaveLength(2);
  });

  it("Spanish", () => {
    // The time keeps the same (narrow) space the existing quote text uses before "a.m."; compared as plain spaces.
    const text = renderSmsBookingReservedSummary(input, snapshot, URL, "es").replace(/[  ]/g, " ");
    expect(text.startsWith("¡Listo! 🎉 Tu limpieza está reservada para el martes, 8 de diciembre a las 9:00 a.m. Estos son los detalles:")).toBe(true);
    expect(text.endsWith(`Último paso para finalizar tu reserva: agrega tu tarjeta, Apple Pay o Google Pay aquí para asegurarla (sin cargo hoy): 👇\n🔗 ${URL}`)).toBe(true);
  });

  it("the same facts as today's quote text (only the opening, the labels and the last step differ)", () => {
    const today = renderSmsBookingQuoteSummary(input, snapshot, "https://your-site.example/book/mib-x", "en");
    const facts = (text: string) => text.split("\n").filter(line => /^(📍|🧹|🛏️|💵)/.test(line));
    expect(facts(renderSmsBookingReservedSummary(input, snapshot, URL, "en"))).toEqual(facts(today));
  });
});

describe("Booking text shows the cleaning scope with half bathrooms (owner, 2026-12-08; display only)", () => {
  it("reads half bathrooms from the confirmed notes only when they agree with the priced count", () => {
    expect(bathroomsShown(1, ["Cleaning 1 bedroom, 1 full bath + 1 half bath"])).toBe("1.5");
    expect(bathroomsShown(1, ["Scope: 1 bed / 1.5 baths"])).toBe("1.5");
    expect(bathroomsShown(2, ["2 baths plus a powder room"])).toBe("2.5");
    expect(bathroomsShown(1, ["Cleaning 1 dormitorio y 1 baño completo + 1 medio baño"])).toBe("1.5");
    // The whole home is 2.5 baths but only 1 is being cleaned (priced 1): the priced count is shown.
    expect(bathroomsShown(1, ["Home is 3 bed 2.5 bath; cleaning first floor only"])).toBe("1");
    expect(bathroomsShown(2, ["1 full bath + 1 half bath"])).toBe("2");
    expect(bathroomsShown(2, ["2 full baths and 2 half baths"])).toBe("2");
    expect(bathroomsShown(2, [])).toBe("2");
    expect(bathroomsShown(2, null)).toBe("2");
    expect(bathroomsShown(2, ["Customer has 2 dogs; gate code 1234"])).toBe("2");
  });

  it("the You're booked text shows 1 bed / 1.5 bath; the price is exactly the same as without the note", () => {
    const pricing = { ...input.pricing, bedrooms: 1, bathrooms: 1 };
    const scoped = { ...input, pricing, notes: ["Customer asked for 1 bedroom and 1 full bath + 1 half bath"] };
    const snap = createPublicBookingPriceSnapshot(pricing);
    const total = (text: string) => text.split("\n").find(line => line.startsWith("💵"));
    const en = renderSmsBookingReservedSummary(scoped, snap, URL, "en");
    expect(en).toContain("🛏️ Home size: 1 bed / 1.5 bath\n");
    expect(total(en)).toBe(total(renderSmsBookingReservedSummary({ ...scoped, notes: [] }, snap, URL, "en")));
    expect(renderSmsBookingReservedSummary({ ...scoped, notes: [] }, snap, URL, "en")).toContain("/ 1 bath\n");
    expect(renderSmsBookingReservedSummary(scoped, snap, URL, "es")).toContain(" / 1.5 baños\n");
    expect(renderSmsBookingQuoteSummary(scoped, snap, "https://your-site.example/book/mib-x", "en")).toContain(" / 1.5 bath\n");
    expect(snap.input.bathrooms).toBe(1);
  });
});

describe("Settings switch", () => {
  it("'AI: book new cleanings by text' is ON by default; anything but \"false\" keeps it on", () => {
    const settings = readFileSync(resolve(import.meta.dirname, "../settingsRouter.ts"), "utf8");
    expect(settings).toMatch(/key: "instinctBooksNewCustomers",\n\s+value: "true",\n\s+label: "AI: book new cleanings by text",/);
    const app = readFileSync(resolve(import.meta.dirname, "claudeCustomerSmsApplication.ts"), "utf8");
    expect(app).toContain('getSetting(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING, "true")).trim() !== "false"');
  });
});
