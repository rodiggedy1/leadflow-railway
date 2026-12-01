// Booking CRM search (owner-approved 2026-12-01): every booking on every date, read-only. parseSearch runs everywhere; the
// search itself runs on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1) with invented data, else skipped.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { bookings, leadflowJobs } from "../drizzle/schema";
import { parseSearch, searchBookings, SEARCH_LIMIT } from "./bookingSearchService";

describe("parseSearch", () => {
  it("phone in any format becomes digits (a leading US 1 ignored); names become words; L27 numbers are recognised", () => {
    for (const phone of ["(202) 555-0147", "202-555-0147", "2025550147", "+1 202 555 0147", "1-202-555-0147"]) expect(parseSearch(phone)).toEqual({ phone: "2025550147", tokens: [], l27Id: null });
    expect(parseSearch("0147")).toEqual({ phone: "0147", tokens: [], l27Id: null });
    expect(parseSearch("12")).toMatchObject({ phone: null, tokens: ["12"] }); // too short for a phone: matched as text
    expect(parseSearch("  Lisa   Columbia ")).toEqual({ phone: null, tokens: ["lisa", "columbia"], l27Id: null });
    expect(parseSearch("L27-778899")).toEqual({ phone: null, tokens: ["l27-778899"], l27Id: 778899 });
    expect(parseSearch("a b c d e f g").tokens).toHaveLength(5);
  });
});

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const TODAY = "2026-12-01";
const addDays = (days: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
let seq = 0;
async function booking(values: { name: string; phone: string; email?: string; address: string; number?: string; status?: string; recurrence?: string; date?: string }) {
  const n = ++seq, now = new Date();
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: values.number ?? `MIB-SRCH${String(n).padStart(5, "0")}`,
    idempotencyKey: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, commandHash: "a".repeat(64), source: "public", status: values.status ?? "confirmed",
    availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started", customerName: values.name, customerPhone: values.phone,
    customerEmail: values.email ?? `search${n}@example.invalid`, serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [],
    address: values.address, requestedLocalDate: values.date ?? addDays(-14), requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: 0,
    recurrence: values.recurrence ?? "biweekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 11500, futureVisitTotalCents: 11500, priceSnapshot: {}, createdAt: now, updatedAt: now });
  return Number((inserted as any).insertId);
}
const visit = (values: { bookingId: number | null; date: string; status?: string; name: string; phone: string; address: string; l27?: number; email?: string }) =>
  db.insert(leadflowJobs).values({ origin: values.bookingId ? "native_booking" : "launch27", bookingId: values.bookingId, launch27BookingId: values.l27 ?? null, jobDate: values.date,
    serviceDateTime: `${values.date}T15:00:00.000Z`, customerName: values.name, customerPhone: values.phone, customerEmail: values.email ?? null, jobAddress: values.address,
    serviceName: "Standard cleaning", frequency: "Every 2 Weeks", bookingStatus: values.status ?? "assigned", jobTotalCents: 11500, hasStripeCard: 0 });
const keys = (results: Array<{ key: string }>) => results.map(result => result.key);
const snapshot = async () => JSON.stringify([(await pool.query("SELECT * FROM bookings ORDER BY id"))[0], (await pool.query("SELECT * FROM leadflow_jobs ORDER BY id"))[0]]);

run("searchBookings on a local database", () => {
  let lisa = 0, past = 0, cancelled = 0;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    lisa = await booking({ name: "Lisa Steltenpohl", phone: "+12025550147", email: "lisa.s@example.invalid", address: "9413 Clocktower Ln, Columbia, MD, 21046", number: "MIB-69418E891138" });
    const lisaVisit = (date: string, status?: string) => visit({ bookingId: lisa, date, status, name: "Lisa Steltenpohl", phone: "+12025550147", address: "9413 Clocktower Ln, Columbia, MD, 21046" });
    await lisaVisit(addDays(-13), "completed"); await lisaVisit(addDays(1), "cancelled"); await lisaVisit(addDays(15)); await lisaVisit(addDays(29));
    past = await booking({ name: "Paula Pastdate", phone: "+13015550100", address: "1 Old Rd, Laurel, MD" });
    await visit({ bookingId: past, date: addDays(-40), status: "completed", name: "Paula Pastdate", phone: "+13015550100", address: "1 Old Rd, Laurel, MD" });
    cancelled = await booking({ name: "Carl Cancelled", phone: "+13015550199", address: "5 Gone St, Bowie, MD", status: "cancelled" });
    await booking({ name: "Nadia Noappointments", phone: "+14105550111", address: "7 New Ave, Columbia, MD", date: addDays(3), status: "needs_attention" });
    // Launch27-imported visits (no LeadFlow booking): one customer, three visits, plus a migrated visit that belongs to Lisa's booking.
    for (const [days, status] of [[-7, "completed"], [7, "assigned"], [21, "assigned"]] as const)
      await visit({ bookingId: null, date: addDays(days), status, name: "Larry Launch", phone: "(410) 555-0122", address: "22 Import Way, Ellicott City, MD", l27: 778899 + days, email: "larry@example.invalid" });
    await visit({ bookingId: lisa, date: addDays(43), name: "Lisa Steltenpohl", phone: "+12025550147", address: "9413 Clocktower Ln, Columbia, MD, 21046", l27: 555001 });
    await visit({ bookingId: null, date: addDays(2), name: "Wild 100% _Card", phone: "+14105550133", address: "3 Percent Pl" });
  });
  afterAll(async () => { await pool?.end(); });

  it("finds a booking on any date by part of the name, any case, and opens its next upcoming appointment (skipping a cancelled one)", async () => {
    const before = await snapshot();
    for (const query of ["stel", "STELTENPOHL", "lisa", "Lisa Steltenpohl"]) {
      const results = await searchBookings(db, query, TODAY);
      expect(results[0]).toMatchObject({ kind: "booking", key: `booking:${lisa}`, number: "MIB-69418E891138", date: addDays(15), upcoming: true, inactive: false });
      expect(results.filter(result => result.customerName === "Lisa Steltenpohl")).toHaveLength(1); // the migrated visit is not a second result
    }
    expect(await snapshot()).toBe(before); // read-only
  });
  it("matches the phone in any format, email, address, several words, and the booking number (exact number first)", async () => {
    for (const phone of ["(202) 555-0147", "202-555-0147", "2025550147", "+1 202 555 0147", "0147"]) expect(keys(await searchBookings(db, phone, TODAY))).toEqual([`booking:${lisa}`]);
    expect(keys(await searchBookings(db, "lisa.s@", TODAY))).toEqual([`booking:${lisa}`]);
    expect(keys(await searchBookings(db, "clocktower", TODAY))).toEqual([`booking:${lisa}`]);
    expect(keys(await searchBookings(db, "lisa columbia", TODAY))).toEqual([`booking:${lisa}`]); // every word must match somewhere
    expect(keys(await searchBookings(db, "MIB-69418E891138", TODAY))).toEqual([`booking:${lisa}`]);
    expect((await searchBookings(db, "columbia", TODAY)).map(result => result.customerName).sort()).toEqual(["Lisa Steltenpohl", "Nadia Noappointments"]);
  });
  it("past-only, cancelled and not-yet-scheduled bookings open on the right day", async () => {
    expect((await searchBookings(db, "paula", TODAY))[0]).toMatchObject({ key: `booking:${past}`, date: addDays(-40), upcoming: false, inactive: false });
    expect((await searchBookings(db, "carl", TODAY))[0]).toMatchObject({ key: `booking:${cancelled}`, inactive: true, status: "cancelled" });
    expect((await searchBookings(db, "nadia", TODAY))[0]).toMatchObject({ kind: "booking", date: addDays(3), upcoming: true });
  });
  it("Launch27 visits: one result per customer, opening their next visit; also found by phone, email and L27 number", async () => {
    const [larry, ...others] = await searchBookings(db, "larry", TODAY);
    expect(others).toEqual([]);
    expect(larry).toMatchObject({ kind: "launch27", number: `L27-${778899 + 7}`, date: addDays(7), upcoming: true, frequency: "Every 2 Weeks" });
    expect(larry.key).toMatch(/^leadflow:job:\d+$/);
    expect(keys(await searchBookings(db, "410.555.0122", TODAY))).toEqual([larry.key]);
    expect(keys(await searchBookings(db, "larry@example", TODAY))).toEqual([larry.key]);
    expect((await searchBookings(db, `L27-${778899 + 21}`, TODAY)).map(result => result.date)).toEqual([addDays(21)]);
  });
  it("search text is never a pattern: % and _ match only themselves", async () => {
    expect((await searchBookings(db, "%%", TODAY)).map(result => result.customerName)).toEqual([]);
    expect((await searchBookings(db, "100%", TODAY)).map(result => result.customerName)).toEqual(["Wild 100% _Card"]);
    expect((await searchBookings(db, "_c", TODAY)).map(result => result.customerName)).toEqual(["Wild 100% _Card"]);
  });
  // Owner, 2026-12-01: past visits must be findable (Elizabeth Jones's October job was folded into her next visit).
  it("every result shows its last and next visit and lists all visits, past and upcoming, each openable on its own day", async () => {
    const liz = await booking({ name: "Elizabeth Jones", phone: "+12405550123", address: "4 Maple Ct, Bethesda, MD" });
    const lizVisit = (date: string, status?: string) => visit({ bookingId: liz, date, status, name: "Elizabeth Jones", phone: "+12405550123", address: "4 Maple Ct, Bethesda, MD" });
    await lizVisit("2026-10-14", "completed"); await lizVisit("2026-10-28", "cancelled"); await lizVisit(addDays(8)); await lizVisit(addDays(22));
    const [result] = await searchBookings(db, "elizabeth jones", TODAY);
    expect(result).toMatchObject({ key: `booking:${liz}`, date: addDays(8), upcoming: true,
      last: { key: `booking:${liz}`, date: "2026-10-14", status: "completed", upcoming: false, inactive: false },
      next: { key: `booking:${liz}`, date: addDays(8), upcoming: true, inactive: false }, visitCount: 4 });
    expect(result.visits.map(v => `${v.date}:${v.status}`)).toEqual([`${addDays(22)}:assigned`, `${addDays(8)}:assigned`, "2026-10-28:cancelled", "2026-10-14:completed"]);
    expect(result.visits.find(v => v.date === "2026-10-28")!.inactive).toBe(true);
    // The same for a Launch27 customer's imported visits.
    for (const [date, status, l27] of [["2026-10-09", "completed", 661001], [addDays(6), "assigned", 661002]] as const)
      await visit({ bookingId: null, date, status, name: "Elizabeth Joneson", phone: "(301) 555-0177", address: "9 Oak St, Rockville, MD", l27 });
    const [imported] = await searchBookings(db, "joneson", TODAY);
    expect(imported).toMatchObject({ kind: "launch27", last: { date: "2026-10-09", status: "completed" }, next: { date: addDays(6) }, visitCount: 2 });
    expect(imported.visits.map(v => v.key)).toHaveLength(2);
    expect(imported.visits.every(v => /^leadflow:job:\d+$/.test(v.key))).toBe(true);
  });
  it("a booking is found by its visits' own name, phone or address too", async () => {
    const b = await booking({ name: "Beth J.", phone: "+12025550999", address: "1 Elm St" });
    await visit({ bookingId: b, date: "2026-10-20", status: "completed", name: "Bethany Jonesworth", phone: "+12025550888", address: "77 Willow Way, Silver Spring, MD" });
    for (const query of ["jonesworth", "willow way", "(202) 555-0888"]) expect((await searchBookings(db, query, TODAY)).map(r => r.key)).toContain(`booking:${b}`);
  });
  it("a full name finds an old visit among hundreds of newer visits of customers with the same surname", async () => {
    for (let index = 0; index < 400; index++) await visit({ bookingId: null, date: addDays(1 + (index % 80)), name: `Common Smithers ${index}`, phone: `+1410556${String(index).padStart(4, "0")}`, address: `${index} Busy Rd` });
    await visit({ bookingId: null, date: "2026-10-03", status: "completed", name: "Old Smithers", phone: "+14105559999", address: "1 Quiet Ln" });
    const names = (await searchBookings(db, "old smithers", TODAY)).map(r => r.customerName);
    expect(names).toEqual(["Old Smithers"]);
  });
  it("at most 20 results, and fast with thousands of bookings", async () => {
    const values = Array.from({ length: 3000 }, (_, index) => index);
    for (let start = 0; start < values.length; start += 500) {
      const rows = values.slice(start, start + 500).map(index => `(${[`'MIB-BULK${index}'`, `'00000000-0000-4000-9000-${String(index).padStart(12, "0")}'`, `'${"b".repeat(64)}'`, "'public'", "'confirmed'", "'requested'", "'assigned'", "'not_started'",
        `'Bulk Customer ${index}'`, `'+1555${String(index).padStart(7, "0")}'`, `'bulk${index}@example.invalid'`, "'standard'", "'Standard'", 2, 1, "'[]'", "'[]'", `'${index} Bulk Rd'`, `'${addDays(index % 60)}'`, "'09:00'", "'America/New_York'", 0, "'weekly'", "'v2'", 10000, "'{}'", "NOW(3)", "NOW(3)"].join(",")})`);
      await pool.query(`INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, status, availabilityStatus, assignmentStatus, paymentStatus, customerName, customerPhone, customerEmail,
        serviceId, serviceName, bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, recurrence, pricingVersion,
        firstCleaningTotalCents, priceSnapshot, createdAt, updatedAt) VALUES ${rows.join(",")}`);
    }
    const started = Date.now();
    const results = await searchBookings(db, "bulk customer", TODAY);
    const took = Date.now() - started;
    console.log(`[search] 3000+ bookings: ${results.length} results in ${took} ms`);
    expect(results).toHaveLength(SEARCH_LIMIT);
    expect(took).toBeLessThan(1500);
    expect(keys(await searchBookings(db, "Bulk Customer 2999", TODAY))[0]).toMatch(/^booking:\d+$/);
    expect((await searchBookings(db, "Bulk Customer 2999", TODAY))[0].customerName).toBe("Bulk Customer 2999"); // the exact name first
  });
});
