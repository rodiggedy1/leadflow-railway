// Migration blockers (owner, 2026-11-30): Launch27 HOURLY services migrate as hourly bookings. Offline: no database, no
// network (the Launch27 reader runs against an in-memory transport with invented records).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("./_core/env", () => ({ ENV: { launch27Subdomain: "offline-fixture", launch27BearerToken: "offline-test-token" } }));

import { getCompletedBookingsForDate, launch27PricingParameters, type Launch27Booking } from "./launch27";
import { launch27HourlyLabel, migratedHourlyLabel } from "./launch27MigrationRegistry";
import { launch27HourlyDetails } from "./launch27MigrationService";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const raw = (services: unknown[]) => ({
  id: 7, service_date: "2026-12-03T14:00:00Z", booking_status: "assigned", completed: false, phone: "+1 202 555 0100",
  user: { id: 1, first_name: "Hana", last_name: "Hourly", name: "Hana Hourly", email: "h@example.invalid" },
  frequency: { id: 1, name: "Every 2 Weeks" }, address: { full_address: "1 Fixture St" }, summary: { total: 210, revenue: 210 },
  teams: [], services, customer_notes: "Ring twice", staff_notes: "Key under mat",
});
const HOURLY = [{ id: 30, name: "Hourly Service - $35 per hour per maid", price: 210, extras: [], pricing_parameters: [
  { id: 1, name: "Hours", quantity: 3, price: 0, total: 0 }, { id: 2, name: "Maids", quantity: 2, price: 0, total: 0 }] }];
const transport = (body: unknown) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status: 200 }));
const booking = (serviceNames: string[], pricingParameters?: Array<{ name: string; quantity: number }>, overrides: Partial<Launch27Booking> = {}) =>
  ({ serviceNames, bedrooms: null, bathrooms: null, ...(pricingParameters ? { pricingParameters } : {}), ...overrides }) as Launch27Booking;

describe("Launch27 reader: the read-only pricing parameters are added only when the migration asks", () => {
  it("every other caller gets exactly the same booking as before (no new field)", async () => {
    const result = await getCompletedBookingsForDate("2026-12-03", { includeAll: true, request: transport([raw(HOURLY)]) });
    expect(result.bookings[0]).not.toHaveProperty("pricingParameters");
    expect(result.bookings[0]).toMatchObject({ serviceNames: ["Hourly Service - $35 per hour per maid"], bedrooms: null, bathrooms: null, totalRevenue: 210 });
  });
  it("the migration's read adds the services' parameter names and quantities, from the same single GET", async () => {
    const request = transport([raw(HOURLY)]);
    const result = await getCompletedBookingsForDate("2026-12-03", { includeAll: true, pricingParameters: true, request });
    expect(result.bookings[0].pricingParameters).toEqual([{ name: "Hours", quantity: 3 }, { name: "Maids", quantity: 2 }]);
    expect(request).toHaveBeenCalledTimes(1);
    expect((request.mock.calls[0][1] as RequestInit | undefined)?.method ?? "GET").toBe("GET");
    const { pricingParameters: _p, ...rest } = result.bookings[0];
    const plain = await getCompletedBookingsForDate("2026-12-03", { includeAll: true, request: transport([raw(HOURLY)]) });
    expect(rest).toEqual(plain.bookings[0]);                                                     // everything else identical
  });
  it("reads parameters sent as JSON text and ignores malformed ones", () => {
    expect(launch27PricingParameters([{ pricing_parameters: '[{"name":"Hours","quantity":"2.5"}]' }, { pricing_parameters: "not json" },
      { pricing_parameters: [null, { name: 4 }, { name: "Cleaners", quantity: 1 }, { name: "x", quantity: "abc" }] }, null]))
      .toEqual([{ name: "Hours", quantity: 2.5 }, { name: "Cleaners", quantity: 1 }]);
    expect(launch27PricingParameters(undefined)).toEqual([]);
  });
});

describe("hourly detection, hours and cleaners (never guessed)", () => {
  it.each([
    [["Hourly Service - $35 per hour per maid"], [{ name: "Hours", quantity: 3 }, { name: "Maids", quantity: 2 }], { hours: 3, cleaners: 2 }],
    [["Hourly cleaning"], [{ name: "Number of hours", quantity: 4 }, { name: "Number of cleaners", quantity: 1 }], { hours: 4, cleaners: 1 }],
    [["Hourly Service"], [{ name: "Hours", quantity: 2.5 }, { name: "Bathrooms", quantity: 1 }], { hours: 2.5, cleaners: null }],
    [["Hourly Service"], [], { hours: null, cleaners: null }],
    [["Hourly Service"], undefined, { hours: null, cleaners: null }],
  ] as const)("%j with %j → %j", (names, params, expected) => expect(launch27HourlyDetails(booking([...names], params ? [...params] : undefined))).toEqual(expected));
  it("anything that isn't an hourly service is not hourly (and keeps the missing-details check)", () => {
    expect(launch27HourlyDetails(booking(["2 bedrooms"]))).toBeNull();
    expect(launch27HourlyDetails(booking(["Deep clean"], [{ name: "Hours", quantity: 3 }]))).toBeNull();
  });
  it("labels: 'Hourly · X cleaners · Y hours', leaving out what Launch27 didn't list", () => {
    expect(launch27HourlyLabel({ maidCount: 2, hourCount: 3 })).toBe("Hourly · 2 cleaners · 3 hours");
    expect(launch27HourlyLabel({ maidCount: 1, hourCount: 1 })).toBe("Hourly · 1 cleaner · 1 hour");
    expect(launch27HourlyLabel({ maidCount: null, hourCount: 2.5 })).toBe("Hourly · 2.5 hours");
    expect(launch27HourlyLabel({ maidCount: null, hourCount: null })).toBe("Hourly");
  });
});

describe("display: only migrated hourly bookings get the label; native bookings are unchanged", () => {
  const marker = { version: 1, billedThrough: "launch27", launch27BookingIds: [1], phoneKey: "1", addressKey: "a" };
  it("a migrated hourly booking shows its label", () => {
    expect(migratedHourlyLabel({ version: "launch27-migration-v1", pricingMode: "hourly", maidCount: 2, hourCount: 3, launch27Migration: marker })).toBe("Hourly · 2 cleaners · 3 hours");
  });
  it("a migrated non-hourly booking, and a native hourly booking, get none", () => {
    expect(migratedHourlyLabel({ version: "launch27-migration-v1", launch27Migration: marker })).toBeNull();
    expect(migratedHourlyLabel({ version: "booking-widget-v1", input: { pricingMode: "hourly", maidCount: 2, hourCount: 3 }, breakdown: {}, serviceName: "Standard" })).toBeNull();
    expect(migratedHourlyLabel({ pricingMode: "hourly", maidCount: 2, hourCount: 3 })).toBeNull();
  });
  it("the Bookings screens use the label only when the server sends it (migrated bookings only)", () => {
    const router = read("./bookingsRouter.ts");
    expect(router).toContain("migratedHourlyLabel: row.source === LAUNCH27_MIGRATION_SOURCE ? migratedHourlyLabel(row.priceSnapshot) : null");
    for (const file of ["../client/src/components/NativeBookingsWorkspace.tsx", "../client/src/pages/BookingsCRMExactLive.tsx"])
      expect(read(file).match(/\.migratedHourlyLabel\s*\?/g)?.length).toBe(2);
  });
  it("the migrated snapshot is never a public pricing snapshot, so no price is recalculated", async () => {
    const { isPublicBookingPriceSnapshot } = await import("../shared/publicBookingPricing");
    expect(isPublicBookingPriceSnapshot({ version: "launch27-migration-v1", serviceName: "Hourly", pricingMode: "hourly", maidCount: 2, hourCount: 3, launch27Migration: marker })).toBe(false);
  });
});
