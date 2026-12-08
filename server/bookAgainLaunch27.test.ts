// Book again from a Launch27 visit (owner-approved 2026-12-08): the popup's starting values from a Launch27 visit, with no database.
import { describe, expect, it } from "vitest";
import { bookAgain, launch27VisitDetails, launch27VisitLocalTime, launch27VisitNumber, type BookAgainInput } from "./bookAgainService";

type Visit = Parameters<typeof launch27VisitDetails>[0];
const visit = (overrides: Partial<Visit> = {}): Visit => ({
  id: 901, origin: "launch27_import", launch27BookingId: 450113, bookingSeriesId: null, bookingId: null, jobDate: "2026-09-28",
  serviceDateTime: "2026-09-28T08:30:00-04:00", customerName: "Fictional Connor", customerPhone: "(301) 555-0142", customerEmail: "connor@example.invalid",
  jobAddress: "  4701  Fictional Ave #1727,\n Chevy Chase, MD 20815 ", serviceName: "1 bedroom", bedrooms: 1, bathrooms: 2, extras: "[]", frequency: "One Time",
  bookingStatus: "completed", teamName: "Fictional Team", teamId: 77, customerNotes: null, jobTotalCents: 15900, hasStripeCard: 0, paymentBrand: null, paymentLast4: null,
  customerRating: null, reviewChipsSelected: null, reviewFreeText: null, reviewDrafts: null, reviewDraftPicked: null, reviewDraftText: null, reviewCopied: 0,
  reviewThumbtackOpenedAt: null, reviewCompletionSmsClaimedAt: null, reviewCompletionSmsSentAt: null, missingFromLaunch27At: null, nextOccurrenceCreatedAt: null,
  createdAt: new Date(), updatedAt: new Date(), ...overrides,
} as Visit);

describe("Book again from a Launch27 visit: the popup's starting values", () => {
  it("a one-time home cleaning: same size, service, time, address and price; nothing to check", () => {
    const { details, frequencyAvailable, notices } = launch27VisitDetails(visit());
    expect(details).toEqual({ serviceId: "standard", pricingMode: "home", bedrooms: 1, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1,
      extras: {}, frequency: "one-time", arrivalPreference: null, requestedLocalTime: "08:30", address: "4701 Fictional Ave #1727, Chevy Chase, MD 20815", specialRequestNotes: [] });
    expect(frequencyAvailable).toBe(true);
    expect(notices).toEqual([]);
  });

  it("recurring: every 2 weeks and weekly are kept; a rhythm new bookings don't offer starts as one time and is flagged", () => {
    expect(launch27VisitDetails(visit({ frequency: "Every 2 weeks (10% off)" })).details.frequency).toBe("biweekly");
    expect(launch27VisitDetails(visit({ frequency: "Weekly (15% off)" })).details.frequency).toBe("weekly");
    const three = launch27VisitDetails(visit({ frequency: "Every 3 weeks" }));
    expect(three.details.frequency).toBe("one-time");
    expect(three.frequencyAvailable).toBe(false);
  });

  it("deep and move-out services are recognised by name; any other name is a standard cleaning", () => {
    expect(launch27VisitDetails(visit({ serviceName: "Deep Cleaning - 3 bedrooms" })).details.serviceId).toBe("deep");
    expect(launch27VisitDetails(visit({ serviceName: "Move In/Move Out" })).details.serviceId).toBe("moveout");
    expect(launch27VisitDetails(visit({ serviceName: "Something new from Launch27" })).details.serviceId).toBe("standard");
  });

  it("extras: the ones with one clear LeadFlow extra are copied; the rest are listed for staff, never dropped silently", () => {
    const { details, notices } = launch27VisitDetails(visit({ extras: JSON.stringify(["clean_inside_oven", "inside_fridge", "inside_cabinets", "wash_windows_interior", "laundry"]) }));
    expect(details.extras).toEqual({ "inside-oven": 1, "inside-fridge": 1, "inside-cabinets": 1 });
    expect(notices).toEqual(["Launch27 extras not copied: Wash windows interior, Laundry. Add them if they're still needed."]);
    expect(launch27VisitDetails(visit({ extras: "not json" })).details.extras).toEqual({});
  });

  it("home size not recorded: the bedrooms come from the service name, and a missing count is flagged instead of guessed silently", () => {
    const named = launch27VisitDetails(visit({ serviceName: "Three Bedroom Home: $189 Flat rate", bedrooms: null, bathrooms: null }));
    expect(named.details.bedrooms).toBe(3);
    expect(named.notices).toEqual([`Launch27 doesn't record the bathrooms for this visit ("Three Bedroom Home: $189 Flat rate"): check the home size.`]);
    const unknown = launch27VisitDetails(visit({ serviceName: "Standard Cleaning", bedrooms: null, bathrooms: null }));
    expect(unknown.details).toMatchObject({ bedrooms: 2, bathrooms: 1 });
    expect(unknown.notices[0]).toContain("bedrooms or bathrooms");
  });

  it("hourly services keep the cleaners and hours, and are flagged for a check", () => {
    const { details, notices } = launch27VisitDetails(visit({ serviceName: "2 Maids for 3 Hours", bedrooms: null, bathrooms: null }));
    expect(details).toMatchObject({ pricingMode: "hourly", maidCount: 2, hourCount: 3 });
    expect(notices[0]).toContain("Hourly service");
  });

  it("no email, no price, no phone: still a starting point, each gap flagged", () => {
    const { notices } = launch27VisitDetails(visit({ customerEmail: null, jobTotalCents: 0, customerPhone: null }));
    expect(notices).toEqual(["Launch27 has no price for this visit: enter the price, or use the standard price.", "No valid phone number in Launch27: the booking needs one."]);
  });

  it("customer notes are kept whole, split into parts the booking accepts", () => {
    const long = "a".repeat(2500);
    expect(launch27VisitDetails(visit({ customerNotes: long })).details.specialRequestNotes.map(part => part.length)).toEqual([1000, 1000, 500]);
  });

  it("the start time is read in Eastern time; a missing or broken time falls back to 8:30", () => {
    expect(launch27VisitLocalTime("2026-09-28T12:30:00Z")).toBe("08:30");
    expect(launch27VisitLocalTime("2026-12-15T15:00:00Z")).toBe("10:00");
    expect(launch27VisitLocalTime(null)).toBeNull();
    expect(launch27VisitLocalTime("soon")).toBeNull();
    expect(launch27VisitDetails(visit({ serviceDateTime: null })).details.requestedLocalTime).toBe("08:30");
  });

  it("the visit's number is the one staff see", () => {
    expect(launch27VisitNumber({ id: 5, launch27BookingId: 450113 })).toBe("L27-450113");
    expect(launch27VisitNumber({ id: 5, launch27BookingId: null })).toBe("LF-5");
  });
});

describe("Book again: exactly one source", () => {
  const base = { idempotencyKey: "00000000-0000-4000-8000-000000000001", requestedLocalDate: "2026-12-20", details: launch27VisitDetails(visit()).details, priceCents: null, expectedTotalCents: 1 };
  const agent = { agentId: 1, agentName: "Fictional" };
  const noDb = new Proxy({}, { get() { throw new Error("database touched"); } }) as never;
  it("neither or both: refused before anything is read or written", async () => {
    await expect(bookAgain(noDb, base as BookAgainInput, agent)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bookAgain(noDb, { ...base, sourceBookingId: 1, sourceLaunch27JobId: 2 } as BookAgainInput, agent)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
