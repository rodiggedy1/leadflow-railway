import { describe, expect, it } from "vitest";
import {
  getConsecutiveBusinessDates,
  findUniqueRecurringPlaceholder,
  isActiveLaunch27Booking,
  launch27BookingTotalCents,
  launch27BookingToLeadflowJob,
  nextRecurringBusinessDate,
  shouldMarkImportedLaunch27JobMissing,
} from "./leadflowJobsService";
import { normalizeLaunch27Extras, normalizeLaunch27PricingExtras } from "./launch27";

const booking = (overrides: Partial<Parameters<typeof isActiveLaunch27Booking>[0]> = {}) => ({
  id: 42,
  phone: "+12025550100",
  firstName: "Casey",
  lastName: "Smith",
  fullName: "Casey Smith",
  email: "casey@example.com",
  serviceDate: "2026-09-06T15:30:00Z",
  frequency: "Weekly",
  address: "100 Main St",
  city: "Washington",
  state: "DC",
  zip: "20001",
  totalRevenue: 145,
  baseRevenue: 145,
  bookingStatus: "assigned",
  completed: false,
  teams: [{ id: 9, title: "Team Casey", share: 55, bgColor: "#000000" }],
  serviceNames: ["2 bedroom"],
  bedrooms: 2,
  bathrooms: 1,
  extras: ["clean_inside_oven"],
  customerNotes: "Front desk will let you in",
  staffNotes: "Use the rear service entrance",
  requestedTeam: null,
  hasStripeCard: false,
  stripeCustomerId: null,
  paymentBrand: null,
  paymentLast4: null,
  chargesOnHoldCents: 0,
  chargesOutstandingCents: 0,
  ...overrides,
});

describe("isolated LeadFlow jobs import", () => {
  it("preserves mapped, named, and unknown Launch27 extras", () => {
    expect(normalizeLaunch27Extras([
      { id: 74, name: "Clean finished basement" },
      { id: 999, name: "Inside the garage" },
      { id: 1000 },
    ])).toEqual([
      "clean_finished_basement",
      "inside_the_garage",
      "launch27_extra_1000",
    ]);
    expect(normalizeLaunch27Extras(JSON.stringify([{ id: 82, name: "Inside oven" }]))).toEqual(["clean_inside_oven"]);
    expect(normalizeLaunch27PricingExtras([
      { id: 81, name: "Clean inside full fridge" },
      { id: 74, name: "Clean finished basement" },
      { id: 3, name: "3 bedrooms" },
      { id: 4, name: "2 bathrooms" },
    ])).toEqual(["clean_inside_full_fridge", "clean_finished_basement"]);
  });

  it("builds exactly 30 consecutive calendar dates including the start date", () => {
    const dates = getConsecutiveBusinessDates("2026-09-06");
    expect(dates).toHaveLength(30);
    expect(dates[0]).toBe("2026-09-06");
    expect(dates[29]).toBe("2026-10-05");
  });

  it("imports assigned active bookings and excludes terminal or rescheduled ones", () => {
    expect(isActiveLaunch27Booking(booking())).toBe(true);
    expect(isActiveLaunch27Booking(booking({ bookingStatus: "cancelled" }))).toBe(false);
    expect(isActiveLaunch27Booking(booking({ bookingStatus: "canceled" }))).toBe(false);
    expect(isActiveLaunch27Booking(booking({ bookingStatus: "rescheduled" }))).toBe(false);
    expect(isActiveLaunch27Booking(booking({ bookingStatus: "completed", completed: false }))).toBe(false);
    expect(isActiveLaunch27Booking(booking({ completed: true }))).toBe(false);
  });

  it("maps Launch27 team assignments and card-on-file details into an isolated job record", () => {
    const mapped = launch27BookingToLeadflowJob(booking({
      teams: [
        { id: 9, title: "Team Casey", share: 55, bgColor: "#000000" },
        { id: 10, title: "Team Jordan", share: 45, bgColor: "#111111" },
      ],
      hasStripeCard: true,
      paymentBrand: "Visa",
      paymentLast4: "4242",
    }), "2026-09-06");
    expect(mapped).toMatchObject({
      origin: "launch27_import",
      launch27BookingId: 42,
      bookingSeriesId: null,
      jobDate: "2026-09-06",
      teamName: "Team Casey, Team Jordan",
      jobTotalCents: 14500,
      hasStripeCard: 1,
      paymentBrand: "Visa",
      paymentLast4: "4242",
      customerNotes: "Front desk will let you in",
      staffNotes: "Use the rear service entrance",
      missingFromLaunch27At: null,
    });
  });

  it("preserves a terminal Launch27 booking status and its assigned team in the mapped record", () => {
    const mapped = launch27BookingToLeadflowJob(booking({
      bookingStatus: "completed",
      completed: true,
      teams: [{ id: 12, title: "Team Morgan", share: 100, bgColor: "#222222" }],
    }), "2026-09-06");
    expect(mapped).toMatchObject({
      bookingStatus: "completed",
      teamId: 12,
      teamName: "Team Morgan",
    });
  });

  it("uses the exact current Launch27 booking total, in cents, for the matching Bookings row", () => {
    expect(launch27BookingTotalCents(booking({ totalRevenue: 725 }))).toBe(72500);
    expect(launch27BookingToLeadflowJob(booking({ totalRevenue: 725 }), "2026-09-13").jobTotalCents).toBe(72500);
  });

  it("marks only an absent nonterminal imported Launch27 ID as source-missing", () => {
    const returned = new Set([1002]);
    expect(shouldMarkImportedLaunch27JobMissing({ launch27BookingId: 1001, bookingStatus: "assigned" }, returned)).toBe(true);
    expect(shouldMarkImportedLaunch27JobMissing({ launch27BookingId: 1002, bookingStatus: "completed" }, returned)).toBe(false);
    expect(shouldMarkImportedLaunch27JobMissing({ launch27BookingId: 1003, bookingStatus: "cancelled" }, returned)).toBe(false);
    expect(shouldMarkImportedLaunch27JobMissing({ launch27BookingId: 1004, bookingStatus: "canceled" }, returned)).toBe(false);
    expect(shouldMarkImportedLaunch27JobMissing({ launch27BookingId: 1005, bookingStatus: "rescheduled" }, returned)).toBe(false);
    expect(shouldMarkImportedLaunch27JobMissing({ launch27BookingId: null, bookingStatus: "assigned" }, returned)).toBe(false);
  });

  it("uses the displayed recurring interval and never creates a next date for one-time work", () => {
    expect(nextRecurringBusinessDate("2026-09-06", "Weekly (20%OFF)")).toBe("2026-09-13");
    expect(nextRecurringBusinessDate("2026-09-06", "Bi-weekly (15%OFF)")).toBe("2026-09-20");
    expect(nextRecurringBusinessDate("2026-09-06", "Tri-weekly (10%OFF)")).toBe("2026-09-27");
    expect(nextRecurringBusinessDate("2026-09-06", "Monthly (10%OFF)")).toBe("2026-10-06");
    expect(nextRecurringBusinessDate("2026-09-06", "One time")).toBeNull();
  });

  it("every 4 weeks (owner, 2026-11-30): LeadFlow's 'Four-weekly' is every 28 days on the same weekday; Launch27's 'Every 4 Weeks' text stays without a LeadFlow-made recurrence", () => {
    expect(nextRecurringBusinessDate("2026-09-06", "Four-weekly")).toBe("2026-10-04");
    expect(nextRecurringBusinessDate("2026-12-28", "four-weekly")).toBe("2027-01-25");
    expect(new Date("2026-10-04T12:00:00Z").getUTCDay()).toBe(new Date("2026-09-06T12:00:00Z").getUTCDay());
    expect(nextRecurringBusinessDate("2026-09-06", "Every 4 Weeks")).toBeNull();                 // as before: imported Launch27 visits are untouched
    expect(nextRecurringBusinessDate("2026-09-06", "Monthly")).toBe("2026-10-06");                // calendar monthly unchanged
  });

  it("promotes exactly one same-visit recurrence placeholder even when its team assignment changed", () => {
    const placeholder = {
      ...launch27BookingToLeadflowJob(booking({ teams: [{ id: 7, title: "Martha Calderon", share: 55, bgColor: "#000" }] }), "2026-09-13"),
      id: 91,
      origin: "leadflow_recurrence" as const,
      launch27BookingId: null,
    } as any;
    const officialVisit = launch27BookingToLeadflowJob(booking({ id: 722, teams: [{ id: 8, title: "Team Alba M", share: 55, bgColor: "#111" }] }), "2026-09-13");
    expect(findUniqueRecurringPlaceholder([placeholder], officialVisit)?.id).toBe(91);
  });

  it("does not promote a recurrence placeholder when more than one row has the same visit identity", () => {
    const first = { ...launch27BookingToLeadflowJob(booking(), "2026-09-13"), id: 91, origin: "leadflow_recurrence" as const, launch27BookingId: null } as any;
    const second = { ...launch27BookingToLeadflowJob(booking(), "2026-09-13"), id: 92, origin: "leadflow_recurrence" as const, launch27BookingId: null } as any;
    const officialVisit = launch27BookingToLeadflowJob(booking({ id: 722 }), "2026-09-13");
    expect(findUniqueRecurringPlaceholder([first, second], officialVisit)).toBeNull();
  });
});
