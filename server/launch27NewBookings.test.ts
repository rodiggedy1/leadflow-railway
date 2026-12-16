// New bookings in Launch27 by customers not in LeadFlow (owner-approved 2026-12-16): the rules, offline (no database, no network).
import { describe, expect, it } from "vitest";
import type { Launch27Booking } from "./launch27";
import {
  buildOthersPicture, launch27NewBookingTaskItem, launch27NewBookingTaskTitle, newBookingCardText, newLaunch27Bookings, type OthersPicture,
} from "./launch27ChangeWatch";

const TODAY = "2026-12-16";
const pic = (visits: Record<string, string>, start = TODAY, end = "2026-12-29"): OthersPicture => ({ v: 1, start, end, visits });
const booking = (patch: Partial<Launch27Booking>): Launch27Booking => ({ id: 1, phone: "(302) 555-0199", address: "9 Other Rd, Wilmington", serviceNames: ["2 bedrooms, 1 bathroom"],
  frequency: "One time", serviceDate: "2026-12-17T15:30:00Z", bookingStatus: "assigned", completed: false, totalRevenue: 180, fullName: "Nina New", ...patch } as Launch27Booking);

describe("buildOthersPicture: every customer who is NOT migrated", () => {
  it("keeps other customers' visits (real ID or forecast) and leaves out migrated ones, phone-less ones and days outside the window", () => {
    const entries = [
      { date: "2026-12-17", booking: booking({ id: 501 }) },
      { date: "2026-12-18", booking: booking({ id: 502, phone: "302-555-0100" }) },             // migrated (by the check below)
      { date: "2026-12-19", booking: booking({ id: undefined as never }) },                         // a forecast without an ID
      { date: "2026-12-20", booking: booking({ id: 503, bookingStatus: "cancelled" }) },
      { date: "2026-12-21", booking: booking({ id: 504, phone: "" }) },                            // no phone
      { date: "2027-02-01", booking: booking({ id: 505 }) },                                       // outside the window
    ];
    const out = buildOthersPicture(entries, { start: TODAY, end: "2026-12-29" }, b => b.phone === "302-555-0100");
    expect(out.visits).toEqual({
      "501": "2026-12-17|3025550199|active",
      "f:3025550199:2026-12-19": "2026-12-19|3025550199|active",
      "503": "2026-12-20|3025550199|cancelled",
    });
  });
});

describe("newLaunch27Bookings: only real new bookings", () => {
  it("a new customer books (Thu, Dec 17) → one new booking", () => {
    expect(newLaunch27Bookings(pic({}), pic({ "601": "2026-12-17|3025550199|active" }), TODAY)).toEqual([{ phone: "3025550199", ids: [601] }]);
  });
  it("a customer already in Launch27 books another cleaning → new booking", () => {
    const before = pic({ "700": "2026-12-20|3025550111|active" });
    const after = pic({ "700": "2026-12-20|3025550111|active", "701": "2026-12-22|3025550111|active" });
    expect(newLaunch27Bookings(before, after, TODAY)).toEqual([{ phone: "3025550111", ids: [701] }]);
  });
  it("Launch27's own recurring visit (a forecast becoming a real booking on the same day) → nothing", () => {
    const before = pic({ "f:3025550111:2026-12-23": "2026-12-23|3025550111|active" });
    const after = pic({ "702": "2026-12-23|3025550111|active" });
    expect(newLaunch27Bookings(before, after, TODAY)).toEqual([]);
  });
  it("a day that only just came into view → nothing (the window moved, nobody booked)", () => {
    expect(newLaunch27Bookings(pic({}, TODAY, "2026-12-29"), pic({ "703": "2026-12-30|3025550111|active" }, TODAY, "2026-12-30"), TODAY)).toEqual([]);
  });
  it("a visit rescheduled in Launch27 that got a new ID → nothing", () => {
    const before = pic({ "704": "2026-12-18|3025550111|active" });
    expect(newLaunch27Bookings(before, pic({ "705": "2026-12-19|3025550111|active" }), TODAY)).toEqual([]);
    expect(newLaunch27Bookings(before, pic({ "704": "2026-12-18|3025550111|cancelled", "705": "2026-12-19|3025550111|active" }), TODAY)).toEqual([]);
  });
  it("a reschedule by one customer never hides another customer's new booking", () => {
    const before = pic({ "704": "2026-12-18|3025550111|active" });
    const after = pic({ "705": "2026-12-19|3025550111|active", "706": "2026-12-19|3025550222|active" });
    expect(newLaunch27Bookings(before, after, TODAY)).toEqual([{ phone: "3025550222", ids: [706] }]);
  });
  it("a recurring booking made in Launch27 → one group per customer, earliest visit first", () => {
    const after = pic({ "803": "2026-12-31|3025550199|active", "801": "2026-12-17|3025550199|active", "802": "2026-12-24|3025550199|active" }, TODAY, "2027-01-05");
    expect(newLaunch27Bookings(pic({}, TODAY, "2027-01-05"), after, TODAY)).toEqual([{ phone: "3025550199", ids: [801, 802, 803] }]);
  });
  it("cancelled, done or past new visits, and visits already in the previous picture → nothing", () => {
    const before = pic({ "900": "2026-12-18|3025550199|active" }, "2026-12-14");
    const after = pic({ "900": "2026-12-18|3025550199|active", "901": "2026-12-19|3025550199|cancelled", "902": "2026-12-15|3025550199|active", "903": "2026-12-19|3025550199|done" }, "2026-12-14");
    expect(newLaunch27Bookings(before, after, TODAY)).toEqual([]);
  });
});

describe("the card and task wording", () => {
  it("names the customer, the visit and the Launch27 booking number; marks a new customer", () => {
    const text = newBookingCardText(booking({ id: 601 }), { date: "2026-12-17", time: "10:30" }, 0, true);
    expect(text).toBe("New customer: Nina New booked a cleaning in Launch27 for Thu, Dec 17 at 10:30 AM · 2 bedrooms, 1 bathroom · One time · 9 Other Rd, Wilmington · $180.00. Launch27 booking #601.");
    expect(newBookingCardText(booking({ id: 801, fullName: "", firstName: "Ann", lastName: "Old", totalRevenue: 0 }), { date: "2026-12-17", time: null }, 2, false))
      .toBe("Ann Old booked a cleaning in Launch27 for Thu, Dec 17 · 2 bedrooms, 1 bathroom · One time · 9 Other Rd, Wilmington. Plus 2 more new visits. Launch27 booking #801.");
    expect(launch27NewBookingTaskTitle("Nina New")).toBe("New booking in Launch27: Nina New");
    expect(launch27NewBookingTaskItem("X.")).toBe("X. See the New booking in Launch27 card in Command Chat.");
  });
});
