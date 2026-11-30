// Release 2: Launch27 → LeadFlow booking migration — offline unit and source checks (no database, no network).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getLaunch27MigrationMarker, isMigratedLaunch27Occurrence, launch27AddressKey, launch27MigrationRecurrence, launch27PhoneKey } from "./launch27MigrationRegistry";
import { groupLaunch27Schedules, launch27DiscountLabel, migrationWindow } from "./launch27MigrationService";
import type { Launch27Booking } from "./launch27";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const booking = (id: number, serviceDate: string, overrides: Partial<Launch27Booking> = {}): Launch27Booking => ({
  id, phone: "+1 (302) 555-0101", firstName: "A", lastName: "B", fullName: "A B", email: "a@example.invalid", serviceDate, frequency: "Weekly (20%OFF)",
  address: "1 Test St, Testville", city: "", state: "", zip: "", totalRevenue: 150, baseRevenue: 150, bookingStatus: "assigned", completed: false,
  teams: [], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [], customerNotes: "", staffNotes: "", requestedTeam: null,
  hasStripeCard: false, stripeCustomerId: null, paymentBrand: null, paymentLast4: null, chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...overrides,
});

describe("Launch27 migration: frequencies, discounts and identity", () => {
  it.each([
    ["One Time", "one-time"], ["Onetime", "one-time"], ["Weekly", "weekly"], ["Weekly (20%OFF)", "weekly"], ["Every Week", "weekly"],
    ["Bi-Weekly", "biweekly"], ["Biweekly (15% OFF)", "biweekly"], ["Every 2 Weeks", "biweekly"], ["Every other week", "biweekly"],
    ["Tri-Weekly", "triweekly"], ["Every 3 Weeks (10% off)", "triweekly"], ["Monthly (10%OFF)", "monthly"], ["Every Month", "monthly"],
    ["Every 4 Weeks", null], ["", null], ["Quarterly", null],
  ])("%s → %s", (name, expected) => expect(launch27MigrationRecurrence(name)).toBe(expected));
  it("keeps discount labels as text and never computes a price from them", () => {
    expect(launch27DiscountLabel("Weekly (20%OFF)")).toBe("20% off");
    expect(launch27DiscountLabel("Every 2 Weeks (15% off)")).toBe("15% off");
    expect(launch27DiscountLabel("Monthly")).toBeNull();
  });
  it("matches a migrated customer's later Launch27 recurring visits by phone + address only; one-time bookings are never skipped", () => {
    const identities = new Set([`${launch27PhoneKey("+13025550101")}|${launch27AddressKey("1 Test St, Testville")}`]);
    expect(isMigratedLaunch27Occurrence(identities, { phone: "(302) 555-0101", address: "1 test st testville", frequency: "Weekly" })).toBe(true);
    expect(isMigratedLaunch27Occurrence(identities, { phone: "(302) 555-0101", address: "1 test st testville", frequency: "One Time" })).toBe(false);
    expect(isMigratedLaunch27Occurrence(identities, { phone: "(302) 555-0101", address: "2 Other St", frequency: "Weekly" })).toBe(false);
    expect(isMigratedLaunch27Occurrence(identities, { phone: "(302) 555-0199", address: "1 Test St, Testville", frequency: "Weekly" })).toBe(false);
    expect(isMigratedLaunch27Occurrence(new Set(), { phone: "(302) 555-0101", address: "1 Test St, Testville", frequency: "Weekly" })).toBe(false);
  });
  it("reads the migration marker only when it is complete", () => {
    expect(getLaunch27MigrationMarker({ launch27Migration: { version: 1, billedThrough: "launch27", launch27BookingIds: [1], phoneKey: "1", addressKey: "a" } })).toMatchObject({ billedThrough: "launch27" });
    expect(getLaunch27MigrationMarker({ launch27Migration: { version: 2 } })).toBeNull();
    expect(getLaunch27MigrationMarker({})).toBeNull();
    expect(getLaunch27MigrationMarker("not json")).toBeNull();
  });
});

describe("Launch27 migration: window and grouping", () => {
  it("starts tomorrow at the earliest (today's and past visits stay as they are) and is capped at 90 days", () => {
    expect(migrationWindow({}, "2026-12-01")).toMatchObject({ startDate: "2026-12-02", days: 45 });
    expect(migrationWindow({ days: 500 }, "2026-12-01").days).toBe(90);
    expect(() => migrationWindow({ startDate: "2026-12-01" }, "2026-12-01")).toThrow(/tomorrow/);
  });
  it("groups one customer's visits at one address and frequency into one schedule, ignores inactive or out-of-window visits", () => {
    const window = { startDate: "2026-12-02", endDate: "2026-12-31" };
    const entries = [
      { date: "2026-12-03", booking: booking(1, "2026-12-03T14:00:00Z") },
      { date: "2026-12-10", booking: booking(2, "2026-12-10T14:00:00Z") },
      { date: "2026-12-10", booking: booking(2, "2026-12-10T14:00:00Z") },                                 // duplicate read
      { date: "2026-12-17", booking: booking(3, "2026-12-17T14:00:00Z", { bookingStatus: "cancelled" }) },  // inactive
      { date: "2027-01-07", booking: booking(4, "2027-01-07T14:00:00Z") },                                 // outside the window
      { date: "2026-12-05", booking: booking(5, "2026-12-05T15:00:00Z", { frequency: "One Time" }) },
      { date: "2026-12-06", booking: booking(6, "2026-12-06T15:00:00Z", { frequency: "One Time" }) },
    ];
    const schedules = groupLaunch27Schedules(entries, window);
    expect(schedules.map(schedule => schedule.occurrences.map(occurrence => occurrence.launch27BookingId))).toEqual([[1, 2], [5], [6]]);
    expect(schedules[0]).toMatchObject({ recurrence: "weekly", discountLabel: "20% off" });
    expect(schedules[0].occurrences.map(occurrence => [occurrence.localTime, occurrence.amountCents])).toEqual([["09:00", 15000], ["09:00", 15000]]);
    expect(new Set(schedules.map(schedule => schedule.key)).size).toBe(3);
    expect(groupLaunch27Schedules(entries, window).map(schedule => schedule.key)).toEqual(schedules.map(schedule => schedule.key)); // stable keys
  });
});

describe("Launch27 migration: safety (source checks)", () => {
  const service = read("./launch27MigrationService.ts");
  const router = read("./launch27MigrationRouter.ts");
  const registry = read("./launch27MigrationRegistry.ts");
  it("every migration endpoint is admin-only", () => {
    expect(router.match(/: (adminAgentProcedure|bookingsAgentProcedure|agentProcedure|publicProcedure|protectedProcedure)\b/g)).toEqual(Array(4).fill(": adminAgentProcedure"));
  });
  it("sends nothing and touches no payment code: no messaging, Stripe, charge, hold or invoice calls", () => {
    for (const text of [service, router, registry]) {
      expect(text).not.toMatch(/openphone|sendSms|sendEmail|gmail|twilio|vapi|sendBookingCompletionNotifications|BookingNotification\w*Send/i);
      expect(text).not.toMatch(/stripe\.|paymentIntents|chargeSavedCard|placeHold|captureHold|createInvoice|bookingPaymentEngine|bookingPaymentAdmin/i);
    }
    // The payment profile is only read (undo check) and removed with an undone booking; it is never filled in.
    expect(service).not.toMatch(/update\(bookingPaymentProfiles\)|insert\(bookingPaymentProfiles\)/);
  });
  it("Launch27 is only read, through the existing reader; a simulated source is used only when Launch27 is not connected", () => {
    expect(service).toContain('getCompletedBookingsForDate(date, { includeAll: true })');
    expect(service).toMatch(/if \(ENV\.launch27BearerToken\) \{[\s\S]*?kind: "launch27"[\s\S]*?\}\n  const \[row\] = await db\.select/);
    expect(service).not.toMatch(/fetch\(|axios|method: "(POST|PUT|PATCH|DELETE)"/);
  });
  it("migration requires Recurring visits to be on, and reuses the Release 1 job for later visits", () => {
    expect(service).toContain("if (!await nativeRecurrenceEnabled(db))");
    expect(service).toContain("extendBookingHorizon(tx, bookingId, today");
  });
  it("the importer and the Live Text Monitor skip new Launch27 visits of migrated schedules; the AI treats migrated visits as LeadFlow visits", () => {
    expect(read("./leadflowJobsService.ts")).toContain("if (existing.length === 0 && isMigratedLaunch27Occurrence(migratedIdentities, booking)) { managedInLeadFlow++; continue; }");
    expect(read("./liveTextMonitorSyncRepository.ts")).toContain("if (!existing && managedInLeadFlow({ staffNotes, ...values })) continue;");
    expect(read("./instinct/claudeBookingActions.ts")).toContain("AND (bookingId IS NULL OR bookingId NOT IN (SELECT id FROM bookings WHERE source = 'launch27_migration'))");
  });
  it("the Booking CRM labels migrated bookings as billed through Launch27, and payment buttons are unchanged", () => {
    const crm = read("../client/src/pages/BookingsCRMExactLive.tsx");
    expect(crm).toContain("<strong>Billed through Launch27.</strong>");
    expect(crm).toContain('? "Billed through Launch27"');
    expect(read("./bookingsRouter.ts")).toContain("billedThroughLaunch27: row.source === LAUNCH27_MIGRATION_SOURCE,");
    const panel = read("../client/src/components/Launch27MigrationPanel.tsx");
    expect(panel).not.toMatch(/trpc\.(bookingPayment\w*|stripe|invoice|cashApp)\./);
    expect(panel.match(/trpc\.\w+\.\w+/g)?.every(call => call.startsWith("trpc.launch27Migration."))).toBe(true);
  });
});
