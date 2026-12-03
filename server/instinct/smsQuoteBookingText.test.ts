// Instinct books new cleanings by text (owner-approved 2026-12-03): the customer's text and the Settings switch. Offline.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { renderSmsBookingQuoteSummary, renderSmsBookingReservedSummary } from "./bookingQuotePresentation";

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

describe("Settings switch", () => {
  it("'AI: book new cleanings by text' is ON by default; anything but \"false\" keeps it on", () => {
    const settings = readFileSync(resolve(import.meta.dirname, "../settingsRouter.ts"), "utf8");
    expect(settings).toMatch(/key: "instinctBooksNewCustomers",\n\s+value: "true",\n\s+label: "AI: book new cleanings by text",/);
    const app = readFileSync(resolve(import.meta.dirname, "claudeCustomerSmsApplication.ts"), "utf8");
    expect(app).toContain('getSetting(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING, "true")).trim() !== "false"');
  });
});
