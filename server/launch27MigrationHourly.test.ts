// Migration blockers (owner, 2026-11-30): Launch27 HOURLY services migrate as hourly bookings. Offline: no database, no
// network (the Launch27 reader runs against an in-memory transport with invented records).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("./_core/env", () => ({ ENV: { launch27Subdomain: "offline-fixture", launch27BearerToken: "offline-test-token" } }));

import { getCompletedBookingsForDate, launch27PricingParameters, type Launch27Booking } from "./launch27";
import { launch27HourlyLabel, migratedHomeLabel } from "./launch27MigrationRegistry";
import { isLaunch27HourlyService, launch27BedroomsFromName, launch27HomeSize, launch27HourlyDetails } from "./launch27MigrationService";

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

describe("legacy service formats (owner, 2026-11-30): every hourly variation, flat-rate home services", () => {
  const p = (name: string, quantity = 1) => ({ name, quantity });
  it.each([
    // [service name, Launch27 fields, expected]
    ["2 Maids for 1 Hour - (Minimum Call out)", [p("2 Maids"), p("1 Hour")], { hours: 1, cleaners: 2 }],          // dropdowns "2 Maids" and "1 Hour"
    ["2 Maids for 1 Hour - (Minimum Call out)", [], { hours: 1, cleaners: 2 }],                                     // from the service name
    ["2 Maids for 1 Hour - (Minimum Call out)", [p("3 Maids"), p("2 Hours")], { hours: 2, cleaners: 3 }],         // the booking's own choice wins
    ["2 Maids for 1 Hour - (Minimum Call out)", [p("Extra Hour", 2)], { hours: 3, cleaners: 2 }],                 // 1 hour + 2 extra hours
    ["Minimum Call Out", [p("Maids", 2), p("Hours", 3)], { hours: 3, cleaners: 2 }],
    ["Minimum Call Out", [], { hours: null, cleaners: null }],                                                      // nothing stated: nothing invented
    ["3 Maids", [p("Hours", 4)], { hours: 4, cleaners: 3 }],
    ["Hourly Service - $35 per hour per maid", [p("Hours", 3), p("Maids", 2)], { hours: 3, cleaners: 2 }],         // the earlier format still works
    ["Hourly Service - $35 per hour per maid", [p("Number of cleaners: 2"), p("Number of hours: 4")], { hours: 4, cleaners: 2 }],
    ["Cleaning by the hour", [p("Extra hour")], { hours: null, cleaners: null }],                                  // an extra without a base: unknown
    ["1.5 Hours with 1 Cleaner", [], { hours: 1.5, cleaners: 1 }],
  ] as const)("%s %j → %j", (name, params, expected) => expect(launch27HourlyDetails(booking([name], [...params]))).toEqual(expected));

  it.each([
    ["Four Bedroom Home: $189 Flat rate"], ["2 bedrooms"], ["Deep clean"], ["Move out - 3 bedrooms"], ["Studio Flat Rate"], ["Standard cleaning"],
  ])("%s is not an hourly service (keeps its home-size rules)", name => {
    expect(isLaunch27HourlyService({ serviceNames: [name], bedrooms: null })).toBe(false);
    expect(launch27HourlyDetails(booking([name], [p("Extra Hour"), p("Hours", 3)]))).toBeNull();
  });

  it.each([
    ["Four Bedroom Home: $189 Flat rate", 4], ["Two-bedroom apartment", 2], ["3BR condo", 3], ["1 Bedroom Home", 1], ["Ten Bedroom Estate", 10],
    ["2 bedrooms", 2], ["Studio Flat Rate", 0], ["Deep clean", null], ["Hourly Service", null],
  ] as const)("bedrooms stated in %s → %s", (name, expected) => expect(launch27BedroomsFromName(name)).toBe(expected));

  it("flat rate: bathrooms Launch27 never asked for are 'not recorded'; a bathroom field without a count still needs review", () => {
    const flat = booking(["Four Bedroom Home: $189 Flat rate"], []);
    expect(launch27HomeSize(flat)).toEqual({ bedrooms: 4, bathrooms: null, bathroomsRecorded: false });
    expect(launch27HomeSize(booking(["Four Bedroom Home: $189 Flat rate"], [p("Bathrooms", 0)]))).toEqual({ bedrooms: 4, bathrooms: null, bathroomsRecorded: true });
    expect(launch27HomeSize(booking(["Four Bedroom Home: $189 Flat rate"]))).toEqual({ bedrooms: 4, bathrooms: null, bathroomsRecorded: true }); // fields unknown: no assumption
    expect(launch27HomeSize(booking(["2 bedrooms"], [p("Bathrooms", 2)], { bedrooms: 2, bathrooms: 2 }))).toEqual({ bedrooms: 2, bathrooms: 2, bathroomsRecorded: true });
  });

  it("display: a migrated flat-rate booking shows 'bathrooms not recorded'; a migrated booking with both counts and native bookings show their usual line", () => {
    const marker = { version: 1, billedThrough: "launch27", launch27BookingIds: [1], phoneKey: "1", addressKey: "a" };
    expect(migratedHomeLabel({ version: "launch27-migration-v1", bedrooms: 4, bathrooms: 1, bathroomsRecorded: false, launch27Migration: marker })).toBe("4 bed · bathrooms not recorded");
    expect(migratedHomeLabel({ version: "launch27-migration-v1", bedrooms: 0, bathrooms: 1, bathroomsRecorded: false, launch27Migration: marker })).toBe("Studio · bathrooms not recorded");
    expect(migratedHomeLabel({ version: "launch27-migration-v1", bedrooms: 4, bathrooms: 2, launch27Migration: marker })).toBeNull();
    expect(migratedHomeLabel({ bedrooms: 4, bathrooms: 1, bathroomsRecorded: false })).toBeNull();                        // not migrated: untouched
  });
});

describe("display: only migrated hourly bookings get the label; native bookings are unchanged", () => {
  const marker = { version: 1, billedThrough: "launch27", launch27BookingIds: [1], phoneKey: "1", addressKey: "a" };
  it("a migrated hourly booking shows its label", () => {
    expect(migratedHomeLabel({ version: "launch27-migration-v1", pricingMode: "hourly", maidCount: 2, hourCount: 3, launch27Migration: marker })).toBe("Hourly · 2 cleaners · 3 hours");
  });
  it("a migrated non-hourly booking, and a native hourly booking, get none", () => {
    expect(migratedHomeLabel({ version: "launch27-migration-v1", launch27Migration: marker })).toBeNull();
    expect(migratedHomeLabel({ version: "booking-widget-v1", input: { pricingMode: "hourly", maidCount: 2, hourCount: 3 }, breakdown: {}, serviceName: "Standard" })).toBeNull();
    expect(migratedHomeLabel({ pricingMode: "hourly", maidCount: 2, hourCount: 3 })).toBeNull();
  });
  it("the Bookings screens use the label only when the server sends it (migrated bookings only)", () => {
    const router = read("./bookingsRouter.ts");
    expect(router).toContain("migratedHomeLabel: row.source === LAUNCH27_MIGRATION_SOURCE ? migratedHomeLabel(row.priceSnapshot) : null");
    for (const file of ["../client/src/components/NativeBookingsWorkspace.tsx", "../client/src/pages/BookingsCRMExactLive.tsx"])
      expect(read(file).match(/\.migratedHomeLabel\s*\?/g)?.length).toBe(2);
  });
  it("the migrated snapshot is never a public pricing snapshot, so no price is recalculated", async () => {
    const { isPublicBookingPriceSnapshot } = await import("../shared/publicBookingPricing");
    expect(isPublicBookingPriceSnapshot({ version: "launch27-migration-v1", serviceName: "Hourly", pricingMode: "hourly", maidCount: 2, hourCount: 3, launch27Migration: marker })).toBe(false);
  });
});
