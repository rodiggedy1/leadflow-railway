// Release 2: Launch27 → LeadFlow booking migration — offline unit and source checks (no database, no network).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getLaunch27MigrationMarker, isMigratedBookingVisit, launch27AddressKey, launch27MigrationRecurrence, launch27PhoneKey, migratedScheduleOf, onLaunch27Cadence } from "./launch27MigrationRegistry";
import { groupLaunch27Schedules, launch27DiscountLabel, launch27Rhythm, migrationWindow } from "./launch27MigrationService";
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
    ["Every 4 Weeks", "fourweekly"], ["Every 4 weeks (10%OFF)", "fourweekly"], ["", null], ["Quarterly", null],
  ])("%s → %s", (name, expected) => expect(launch27MigrationRecurrence(name)).toBe(expected));
  it("keeps discount labels as text and never computes a price from them", () => {
    expect(launch27DiscountLabel("Weekly (20%OFF)")).toBe("20% off");
    expect(launch27DiscountLabel("Every 2 Weeks (15% off)")).toBe("15% off");
    expect(launch27DiscountLabel("Monthly")).toBeNull();
  });
  it("a Launch27 visit belongs to a migrated schedule only with the same phone, address, service, frequency AND rhythm", () => {
    const registry = { bookingIds: new Set([41]), entries: [{ bookingId: 41, phoneKey: launch27PhoneKey("+13025550101"), addressKey: launch27AddressKey("1 Test St, Testville"),
      serviceKey: "2 bedrooms", recurrence: "weekly" as const, anchorDate: "2026-12-07" }] };                 // a Monday, weekly
    const visit = { phone: "(302) 555-0101", address: "1 test st testville", frequency: "Weekly (20%OFF)", service: "2 Bedrooms", date: "2026-12-21" };
    expect(migratedScheduleOf(registry, visit)).toBe(41);                                                       // same schedule, two weeks later
    expect(migratedScheduleOf(registry, { ...visit, date: "2026-11-30" })).toBeNull();                         // never before the migration (history untouched)
    // A separate schedule of the same customer at the same address is never matched:
    expect(migratedScheduleOf(registry, { ...visit, date: "2026-12-24" })).toBeNull();                         // another weekday (Thursday weekly)
    expect(migratedScheduleOf(registry, { ...visit, service: "Deep clean" })).toBeNull();                       // another service
    expect(migratedScheduleOf(registry, { ...visit, frequency: "Monthly" })).toBeNull();                        // another frequency
    expect(migratedScheduleOf(registry, { ...visit, frequency: "One Time" })).toBeNull();                       // a one-time booking
    expect(migratedScheduleOf(registry, { ...visit, address: "2 Other St" })).toBeNull();
    expect(migratedScheduleOf(registry, { ...visit, phone: "(302) 555-0199" })).toBeNull();
    expect(migratedScheduleOf({ bookingIds: new Set(), entries: [] }, visit)).toBeNull();
    expect(isMigratedBookingVisit(registry, 41)).toBe(true);
    expect(isMigratedBookingVisit(registry, 42)).toBe(false);
  });
  it("\"Monthly\" in Launch27 with every visit exactly 28 days apart migrates as every 4 weeks; a real monthly schedule stays monthly (owner, 2026-11-30)", () => {
    const window = { startDate: "2026-12-01", endDate: "2027-03-31" };
    const group = (dates: string[], frequency = "Monthly (10%OFF)") =>
      groupLaunch27Schedules(dates.map((date, i) => ({ date, booking: booking(500 + i, `${date}T15:00:00.000Z`, { frequency }) })), window)[0];
    expect(group(["2026-12-07", "2027-01-04", "2027-02-01"])).toMatchObject({ recurrence: "fourweekly", launch27Frequency: "Monthly (10%OFF)", discountLabel: "10% off" });
    expect(group(["2026-12-07", "2027-01-07", "2027-02-07"]).recurrence).toBe("monthly");         // same date each month
    expect(group(["2026-12-07", "2027-01-04", "2027-02-07"]).recurrence).toBe("monthly");         // not every gap is 28 days
    expect(group(["2026-12-07"]).recurrence).toBe("monthly");                                     // one visit: nothing to tell
    expect(group(["2026-12-07", "2026-12-21"], "Every 2 Weeks").recurrence).toBe("biweekly");     // other frequencies untouched
    // Sync protection: Launch27 keeps labelling the later visits "Monthly"; they are recognised on the 28-day rhythm only.
    const registry = { bookingIds: new Set([51]), entries: [{ bookingId: 51, phoneKey: launch27PhoneKey("+13025550101"), addressKey: launch27AddressKey("1 Test St, Testville"),
      serviceKey: "2 bedrooms", recurrence: "fourweekly" as const, launch27Recurrence: "monthly" as const, anchorDate: "2026-12-07" }] };
    const visit = { phone: "(302) 555-0101", address: "1 test st testville", frequency: "Monthly (10%OFF)", service: "2 Bedrooms", date: "2027-03-01" };
    expect(migratedScheduleOf(registry, visit)).toBe(51);                                          // 12 weeks after the anchor
    expect(migratedScheduleOf(registry, { ...visit, date: "2027-03-07" })).toBeNull();             // the same date next month is not this schedule
    expect(migratedScheduleOf(registry, { ...visit, frequency: "Every 4 Weeks" })).toBeNull();     // another Launch27 frequency
  });
  it.each([
    ["weekly", "2026-12-07", "2026-12-28", true], ["weekly", "2026-12-07", "2026-12-29", false],
    ["biweekly", "2026-12-07", "2026-12-21", true], ["biweekly", "2026-12-07", "2026-12-14", false],
    ["triweekly", "2026-12-07", "2026-12-28", true], ["triweekly", "2026-12-07", "2026-12-21", false],
    ["monthly", "2026-12-05", "2027-01-05", true], ["monthly", "2026-12-05", "2027-01-06", false],
    ["monthly", "2027-01-31", "2027-02-28", true], ["monthly", "2027-01-31", "2027-02-27", false],
  ] as const)("rhythm: %s from %s → %s is %s", (recurrence, anchor, date, expected) => expect(onLaunch27Cadence(recurrence, anchor, date)).toBe(expected));
  it("reads the migration marker only when it is complete", () => {
    expect(getLaunch27MigrationMarker({ launch27Migration: { version: 1, billedThrough: "launch27", launch27BookingIds: [1], phoneKey: "1", addressKey: "a" } })).toMatchObject({ billedThrough: "launch27" });
    expect(getLaunch27MigrationMarker({ launch27Migration: { version: 2 } })).toBeNull();
    expect(getLaunch27MigrationMarker({})).toBeNull();
    expect(getLaunch27MigrationMarker("not json")).toBeNull();
  });
});

describe("Launch27 migration: window and grouping", () => {
  it("starts today (owner, 2026-12-09: no 'tomorrow' rule), never in the past, and is capped at 90 days", () => {
    expect(migrationWindow({}, "2026-12-01")).toMatchObject({ startDate: "2026-12-01", days: 45 });
    expect(migrationWindow({ startDate: "2026-12-01" }, "2026-12-01").startDate).toBe("2026-12-01");
    expect(migrationWindow({ days: 500 }, "2026-12-01").days).toBe(90);
    expect(() => migrationWindow({ startDate: "2026-11-30" }, "2026-12-01")).toThrow(/past/);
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

describe("Launch27 migration: rescheduled visits (owner, 2026-11-30)", () => {
  // 2026-12-07 is a Monday. Every Launch27 visit is kept on its own date; only the continuation follows the regular rhythm.
  it.each([
    ["weekly, all regular", "weekly", ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"], { anchorDate: "2026-12-07", offRhythm: [], extraVisits: [], continuation: null, problem: null }],
    ["weekly, a middle visit moved to Tuesday", "weekly", ["2026-12-07", "2026-12-15", "2026-12-21", "2026-12-28"], { anchorDate: "2026-12-07", offRhythm: ["2026-12-15"], extraVisits: [], continuation: null, problem: null }],
    ["weekly, the last visit moved to Wednesday: continue on the next Monday", "weekly", ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-30"],
      { anchorDate: "2026-12-07", offRhythm: ["2026-12-30"], extraVisits: [], continuation: "2027-01-04", problem: null }],
    ["weekly, the last visit moved earlier (Saturday before): continue on the following Monday", "weekly", ["2026-12-07", "2026-12-14", "2026-12-19"],
      { anchorDate: "2026-12-07", offRhythm: ["2026-12-19"], extraVisits: [], continuation: "2026-12-28", problem: null }],
    ["weekly, the first visit moved: the rhythm starts at the first regular visit", "weekly", ["2026-12-08", "2026-12-14", "2026-12-21"],
      { anchorDate: "2026-12-14", offRhythm: ["2026-12-08"], extraVisits: [], continuation: null, problem: null }],
    ["weekly, the customer moved to Tuesdays for good: the latest rhythm wins", "weekly", ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-29", "2027-01-05"],
      { anchorDate: "2026-12-29", offRhythm: ["2026-12-07", "2026-12-14", "2026-12-21"], extraVisits: [], continuation: null, problem: null }],
    ["weekly, two of the last three visits moved (all three differ): the most common weekday overall", "weekly", ["2026-12-03", "2026-12-10", "2026-12-18", "2026-12-24", "2027-01-02"],
      { anchorDate: "2026-12-03", offRhythm: ["2026-12-18", "2027-01-02"], extraVisits: [], continuation: "2027-01-07", problem: null }],
    ["biweekly, a visit moved two days", "biweekly", ["2026-12-07", "2026-12-23", "2027-01-04"], { anchorDate: "2026-12-07", offRhythm: ["2026-12-23"], extraVisits: [], continuation: null, problem: null }],
    ["biweekly, two visits and no majority: the latest visit's rhythm", "biweekly", ["2026-12-07", "2026-12-23"], { anchorDate: "2026-12-23", offRhythm: ["2026-12-07"], extraVisits: [], continuation: null, problem: null }],
    ["triweekly, the last visit moved a day later", "triweekly", ["2026-12-07", "2026-12-28", "2027-01-19"], { anchorDate: "2026-12-07", offRhythm: ["2027-01-19"], extraVisits: [], continuation: "2027-02-08", problem: null }],
    ["monthly, a middle visit moved", "monthly", ["2026-12-15", "2027-01-17", "2027-02-15"], { anchorDate: "2026-12-15", offRhythm: ["2027-01-17"], extraVisits: [], continuation: null, problem: null }],
    ["monthly, the last visit moved earlier: continue on the 15th of the next month", "monthly", ["2026-12-15", "2027-01-15", "2027-02-12"],
      { anchorDate: "2026-12-15", offRhythm: ["2027-02-12"], extraVisits: [], continuation: "2027-03-15", problem: null }],
    ["monthly on the 31st, all regular (short months use their last day)", "monthly", ["2027-01-31", "2027-02-28", "2027-03-31"], { anchorDate: "2027-01-31", offRhythm: [], extraVisits: [], continuation: null, problem: null }],
  ] as const)("%s", (_name, recurrence, dates, expected) => expect(launch27Rhythm(recurrence, [...dates])).toEqual(expected));

  it.each([
    ["an extra visit in one week (Wednesday next to Monday)", "weekly", ["2026-12-07", "2026-12-09", "2026-12-14"], ["2026-12-09"], []],
    ["two visits on the same day", "weekly", ["2026-12-07", "2026-12-07", "2026-12-14"], ["2026-12-07"], []],
    ["an extra visit in one month", "monthly", ["2026-12-15", "2027-01-05", "2027-01-15"], ["2027-01-05"], []],
    ["an extra visit, and the last visit moved", "weekly", ["2026-12-07", "2026-12-08", "2026-12-14", "2026-12-23"], ["2026-12-08"], ["2026-12-23"]],
  ] as const)("kept (owner, 2026-11-30): %s", (_name, recurrence, dates, extras, moved) => {
    const rhythm = launch27Rhythm(recurrence, [...dates])!;
    expect(rhythm.problem).toBeNull();
    expect(rhythm.extraVisits).toEqual([...extras]);
    expect(rhythm.offRhythm).toEqual([...moved]);
  });

  it("a moved monthly visit when the regular day is after the 28th still needs review", () => {
    const rhythm = launch27Rhythm("monthly", ["2026-12-30", "2027-01-27", "2027-03-30"])!;
    expect(rhythm.problem).toMatch(/don't follow/);
    expect(rhythm.continuation).toBeNull();
  });

  it("every 4 weeks: a 28-day rhythm on the same weekday, moved visits handled like any other frequency", () => {
    expect(launch27Rhythm("fourweekly", ["2026-12-07", "2027-01-04", "2027-02-01"])).toEqual({ anchorDate: "2026-12-07", offRhythm: [], extraVisits: [], continuation: null, problem: null });
    expect(launch27Rhythm("fourweekly", ["2026-12-07", "2027-01-04", "2027-02-03"])).toMatchObject({ offRhythm: ["2027-02-03"], continuation: "2027-03-01" });
    expect(onLaunch27Cadence("fourweekly", "2026-12-07", "2027-03-01")).toBe(true);
    expect(onLaunch27Cadence("fourweekly", "2026-12-07", "2027-01-07")).toBe(false);                    // not calendar monthly
  });

  it("one-time bookings and unknown frequencies have no rhythm", () => {
    expect(launch27Rhythm("one-time", ["2026-12-07"])).toBeNull();
    expect(launch27Rhythm("weekly", [])).toBeNull();
  });

  it("the continuation and Launch27's later regular visits are on the stored rhythm, so sync protection recognises them", () => {
    const rhythm = launch27Rhythm("weekly", ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-30"])!;
    for (const date of [rhythm.continuation!, "2027-01-11", "2027-01-18"]) expect(onLaunch27Cadence("weekly", rhythm.anchorDate, date)).toBe(true);
    const shifted = launch27Rhythm("weekly", ["2026-12-08", "2026-12-14", "2026-12-21"])!;
    expect(onLaunch27Cadence("weekly", shifted.anchorDate, "2026-12-28")).toBe(true);   // the Monday rhythm, not the moved Tuesday
  });
});

describe("Launch27 migration: safety (source checks)", () => {
  const service = read("./launch27MigrationService.ts");
  const router = read("./launch27MigrationRouter.ts");
  const registry = read("./launch27MigrationRegistry.ts");
  it("every migration endpoint is admin-only", () => {
    // 4 booking-migration endpoints + 5 card/billing endpoints (owner-approved 2026-12-02) + 7 "Move to LeadFlow" endpoints
    // (owner-approved 2026-12-09) + 3 Launch27-change settings endpoints (owner-approved 2026-12-15) + moving one job as it is
    // (owner, 2026-12-27), all admin-only.
    // The one exception: closing a "Changed in Launch27" Command Chat card, which every office staff member can do (it only
    // marks the card done; the visit itself is moved or cancelled by the existing Booking CRM actions), and reading the
    // customer name and booking number a card is about (owner, 2026-12-16; read only, the same staff who use Booking CRM).
    const levels = router.match(/: (adminAgentProcedure|bookingsAgentProcedure|agentProcedure|publicProcedure|protectedProcedure)\b/g);
    expect(levels).toEqual([...Array(20).fill(": adminAgentProcedure"), ": bookingsAgentProcedure", ": bookingsAgentProcedure"]);
    expect(router).toMatch(/changeCardBookings: bookingsAgentProcedure\.input\([^\n]*\)\n\s*\.query\(/);
    expect(router).toMatch(/resolveChangeCard: bookingsAgentProcedure\.input/);
    expect(router.match(/bookingsAgentProcedure\./g)).toHaveLength(2);
  });
  it("sends nothing and touches no payment code: no messaging, Stripe, charge, hold or invoice calls", () => {
    for (const text of [service, router, registry]) {
      expect(text).not.toMatch(/openphone|sendSms|sendEmail|gmail|twilio|vapi|sendBookingCompletionNotifications|BookingNotification\w*Send/i);
      expect(text).not.toMatch(/stripe\.|paymentIntents|chargeSavedCard|placeHold|captureHold|createInvoice|bookingPaymentEngine|bookingPaymentAdmin/i);
    }
    // The payment profile is only read (undo check) and removed with an undone booking; it is never filled in.
    expect(service).not.toMatch(/update\(bookingPaymentProfiles\)|insert\(bookingPaymentProfiles\)/);
  });
  it("Launch27 is only read, through the existing reader; there is no simulated source in the release", () => {
    expect(service).toContain('getCompletedBookingsForDate(date, { includeAll: true, pricingParameters: true })');
    expect(service).toContain("if (!ENV.launch27BearerToken) return null;");
    expect(service + read("./launch27MigrationRouter.ts") + read("../client/src/components/Launch27MigrationPanel.tsx")).not.toMatch(/simulat/i);
    expect(service).not.toMatch(/fetch\(|axios|method: "(POST|PUT|PATCH|DELETE)"/);
  });
  it("migration requires Recurring visits to be on, and reuses the Release 1 job for later visits", () => {
    expect(service).toContain("if (!await nativeRecurrenceEnabled(db))");
    expect(service).toContain("extendBookingHorizon(tx, bookingId, today");
  });
  it("the importer and the Live Text Monitor skip new Launch27 visits of migrated schedules; the AI treats migrated visits as LeadFlow visits", () => {
    expect(read("./leadflowJobsService.ts")).toContain("if (existing.length === 0 && migratedScheduleOf(migrated, { phone: booking.phone, address: booking.address, frequency: booking.frequency, service: booking.serviceNames.join(\", \"), date }) !== null) { managedInLeadFlow++; continue; }");
    expect(read("./liveTextMonitorSyncRepository.ts")).toContain("if (!existing && managedInLeadFlow({ staffNotes, ...values })) continue;");
    expect(read("./instinct/claudeBookingActions.ts")).toContain("AND (bookingId IS NULL OR bookingId NOT IN (SELECT id FROM bookings WHERE source = 'launch27_migration'))");
  });
  it("operations use the LeadFlow visit of migrated bookings; classic payroll reads only its own table; changes refresh operations at once", () => {
    const quality = read("./qualityRouter.ts"), payroll = read("./legacyPayrollProcedures.ts"), bookingsRouter = read("./bookingsRouter.ts");
    expect(quality).toContain("const bookings = result.bookings.filter((booking) => !managedInLeadFlow.has(booking.id));");
    // Owner, 2026-12-05: every active LeadFlow visit is on the operations list; a Launch27 row no longer keeps it off.
    expect(quality).not.toContain("launch27Phones.has(");
    // Payroll is not changed by the migration: classic payroll is exactly as before, and the operations feed stores no pay for native visits.
    expect(payroll).not.toContain("MIGRATED_VISIT_ROW");
    expect(payroll.match(/sql`\(\$\{cleanerJobs\.bookingId\} IS NULL OR \$\{cleanerJobs\.bookingId\} > 0\)`/g)).toHaveLength(2);
    expect(quality).not.toMatch(/migratedVisitPayFields|calculateEffectivePayroll\(\{ jobDate: visit\./);
    // 6 before, plus staff cancel and reinstate from the Booking CRM (owner, 2026-11-30): they refresh operations at once too.
    // Plus unassigning one appointment (owner-approved 2026-12-06), and one appointment's extras (owner, 2026-12-07),
    // and Edit details (name, address, email; owner, 2026-12-16).
    expect(bookingsRouter.match(/await publishNativeBookingRefresh\((persisted\.booking\.id|input\.bookingId|input\.id)\);/g)).toHaveLength(11);
    expect(read("./leadflowJobsRouter.ts").match(/await refreshNativeOperations\(\{ visitIds: \[(job|result)\.id\] \}/g)).toHaveLength(2);
    // A recurring schedule change (owner, 2026-11-30) refreshes every appointment it moved; otherwise the one visit.
    expect(read("./instinct/claudeBookingActions.ts")).toContain('refreshNativeOperations({ visitIds: result.record.execution?.series?.moved.map(move => move.jobId) ?? [input.jobId] }, "AI booking action")');
    // The refresh itself sends nothing.
    expect(read("./nativeOperationsRefresh.ts")).not.toMatch(/sendSms|openphone|twilio|vapi|notify/i);
  });
  it("completed-jobs syncs skip Launch27 copies of migrated visits (no second review request)", () => {
    expect(read("./launch27Router.ts")).toContain("const validBookings = result.bookings.filter((b) => !managedInLeadFlow.has(b.id))");
    expect(read("./cronSync.ts")).toContain("const allBookings = result.bookings.filter((b) => !managedInLeadFlow.has(b.id));");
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
