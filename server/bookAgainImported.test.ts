// Book again and Reclean on imported visits (owner, 2026-12-31: "l27 imports should act the same as leadflow bookings…
// it's just one booking"; first built 2026-12-08). Offline: no database, no network. Invented data only.
// The booking itself (from a visit, on a local database) is tested in bookAgain.localdb.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bookAgain, launch27VisitDetails, launch27VisitLocalTime, launch27VisitNumber, type BookAgainInput } from "./bookAgainService";

type Visit = Parameters<typeof launch27VisitDetails>[0];
const visit = (overrides: Partial<Visit> = {}): Visit => ({
  id: 901, origin: "launch27_import", launch27BookingId: 450113, bookingSeriesId: null, bookingId: null, jobDate: "2026-09-28",
  serviceDateTime: "2026-09-28T08:30:00-04:00", customerName: "Casey Lark", customerPhone: "(301) 555-0142", customerEmail: "casey@example.invalid",
  jobAddress: "  12  Example Lane #3,\n Testville, MD 20000 ", serviceName: "1 bedroom", bedrooms: 1, bathrooms: 2, extras: "[]", frequency: "One Time",
  bookingStatus: "completed", teamName: "Rita & Jo", teamId: 77, customerNotes: null, jobTotalCents: 15900,
  createdAt: new Date(), updatedAt: new Date(), ...overrides,
} as Visit);

describe("Book again from an imported visit: the popup's starting values", () => {
  it("a one-time home cleaning: same size, service, time, address and price; nothing to check", () => {
    const { details, frequencyAvailable, notices } = launch27VisitDetails(visit());
    expect(details).toEqual({ serviceId: "standard", pricingMode: "home", bedrooms: 1, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1,
      extras: {}, frequency: "one-time", arrivalPreference: null, requestedLocalTime: "08:30", address: "12 Example Lane #3, Testville, MD 20000", specialRequestNotes: [] });
    expect(frequencyAvailable).toBe(true);
    expect(notices).toEqual([]);
  });

  it("recurring: every 2 weeks and weekly are kept; a rhythm new bookings don't offer starts as one time", () => {
    expect(launch27VisitDetails(visit({ frequency: "Every 2 weeks (10% off)" })).details.frequency).toBe("biweekly");
    expect(launch27VisitDetails(visit({ frequency: "Weekly (15% off)" })).details.frequency).toBe("weekly");
    const three = launch27VisitDetails(visit({ frequency: "Every 3 weeks" }));
    expect(three.details.frequency).toBe("one-time");
    expect(three.frequencyAvailable).toBe(false);
  });

  it("deep and move-out services are recognised by name; any other name is a standard cleaning", () => {
    expect(launch27VisitDetails(visit({ serviceName: "Deep Cleaning - 3 bedrooms" })).details.serviceId).toBe("deep");
    expect(launch27VisitDetails(visit({ serviceName: "Move In/Move Out" })).details.serviceId).toBe("moveout");
    expect(launch27VisitDetails(visit({ serviceName: "Something new" })).details.serviceId).toBe("standard");
  });

  it("extras with one clear LeadFlow extra are copied; the rest are listed for staff, never dropped silently", () => {
    const { details, notices } = launch27VisitDetails(visit({ extras: JSON.stringify(["clean_inside_oven", "inside_fridge", "inside_cabinets", "wash_windows_interior", "laundry"]) }));
    expect(details.extras).toEqual({ "inside-oven": 1, "inside-fridge": 1, "inside-cabinets": 1 });
    expect(notices).toEqual(["Launch27 extras not copied: Wash windows interior, Laundry. Add them if they're still needed."]);
    expect(launch27VisitDetails(visit({ extras: "not json" })).details.extras).toEqual({});
  });

  it("home size not recorded: bedrooms from the service name; a missing count is flagged instead of guessed silently", () => {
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

  it("no price, no phone: still a starting point, each gap flagged", () => {
    const { notices } = launch27VisitDetails(visit({ customerEmail: null, jobTotalCents: 0, customerPhone: null }));
    expect(notices).toEqual(["Launch27 has no price for this visit: enter the price, or use the standard price.", "No valid phone number in Launch27: the booking needs one."]);
  });

  it("customer notes are kept whole, in parts the booking accepts", () => {
    expect(launch27VisitDetails(visit({ customerNotes: "a".repeat(2500) })).details.specialRequestNotes.map(part => part.length)).toEqual([1000, 1000, 500]);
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
  const agent = { agentId: 1, agentName: "Jo Park" };
  const noDb = new Proxy({}, { get() { throw new Error("database touched"); } }) as never;
  it("neither or both: refused before anything is read or written", async () => {
    await expect(bookAgain(noDb, base as BookAgainInput, agent)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bookAgain(noDb, { ...base, sourceBookingId: 1, sourceLaunch27JobId: 2 } as BookAgainInput, agent)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bookAgain(noDb, { ...base, sourceLaunch27JobId: 2, reclean: { priceCents: 0 } } as BookAgainInput, agent)).rejects.toThrow("database touched");
  });
});

describe("Imported visits get the same Book again and Reclean buttons as LeadFlow bookings", () => {
  const page = readFileSync("client/src/pages/BookingsCRMExactLive.tsx", "utf8");
  const search = readFileSync("client/src/components/BookingCrmSearch.tsx", "utf8");
  const dialog = readFileSync("client/src/components/BookAgainDialog.tsx", "utf8");
  const baseboard = readFileSync("client/src/pages/BaseboardBookings.tsx", "utf8");
  const router = readFileSync("server/bookingsRouter.ts", "utf8");
  const service = readFileSync("server/bookAgainService.ts", "utf8");
  it("drawer Actions menu: both buttons for LeadFlow bookings and imports, each with its own source", () => {
    expect(page).toContain('{(active.source === "booking" || active.source === "leadflow") && onBookAgain && <button type="button" className="bcr-book-again"');
    expect(page).toContain('onClick={() => onBookAgain(active.source === "booking" ? { bookingId: active.id } : { launch27JobId: active.id })}>Book again</button>}');
    expect(page).toContain('{(active.source === "booking" || active.source === "leadflow") && onReclean && <button type="button" className="bcr-book-again"');
    expect(page).toContain('onClick={() => onReclean(active.source === "booking" ? { bookingId: active.id } : { launch27JobId: active.id })}>Reclean</button>}');
  });
  it("search: an imported result gets both buttons too", () => {
    expect(search).toContain(': result.key.startsWith("leadflow:job:") ? { launch27JobId: Number(result.key.slice("leadflow:job:".length)) } : null;');
    expect(search).toContain('result.kind === "booking" ? { bookingId: Number(result.key.slice("booking:".length)) }');
  });
  it("both Booking pages open the popup with the source they were given", () => {
    for (const file of [page, baseboard]) {
      expect(file).toContain("useState<BookAgainSource | null>(null);");
      expect(file).toContain("<BookAgainDialog {...(recleanFor ?? bookAgainFor)!} reclean={recleanFor !== null}");
    }
  });
  it("the popup reads and books from the visit, says it's a LeadFlow booking now, and shows what to check", () => {
    expect(dialog).toContain("const source = bookingId !== undefined ? { bookingId } : { launch27JobId: launch27JobId! };");
    expect(dialog).toContain("{ sourceLaunch27JobId: launch27JobId! }");
    expect(dialog).toContain("This creates a LeadFlow booking that LeadFlow manages and bills. Don't also book it in Launch27.");
    expect(dialog).toContain("{draft.data.notices.map(notice => <p key={notice} className=\"bka-note\">{notice}</p>)}");
  });
  it("server: exactly one source on both routes; Reclean on an import uses the visit's own team; the visit itself is never written", () => {
    expect(router).toContain(": bookAgainDraftFromLaunch27(db, input.launch27JobId!, getEasternBusinessDate());");
    expect(router.match(/Choose the booking or the Launch27 visit to book again\./g)).toHaveLength(2);
    expect(service).toContain("lastTeam: team ? { id: team.id, name: team.name as string | null } : null,");
    expect(service).toContain("if (source.bookingId !== null) await addOfficeNote(tx as never, { bookingId: source.bookingId,");
    expect(service).not.toMatch(/update\(leadflowJobs\)|insert\(leadflowJobs\)|delete\(leadflowJobs\)/);
  });
});
