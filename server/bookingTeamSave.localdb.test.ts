// Owner, 2026-12-03: a booking whose visit was moved off the booking's date (or has two visits on that date) could not
// be given a team or saved ("The canonical booking visit cannot be selected safely..."). Now it is saved: its open
// visits get the team and the booking's details, each keeps its own date and time, none is cancelled, and past or
// completed visits are untouched.
// Runs only against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1); skipped otherwise. Invented data.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, leadflowJobs } from "../drizzle/schema";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN, syncNativeBookingOperationalProjection } from "./bookingLifecycleService";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const today = () => getEasternBusinessDate();

/** An invented booking dated `date`, with visits on the given days (each with its own status, price and time). */
async function booking(recurrence: "one-time" | "weekly", date: string, visits: Array<{ date: string; status?: string; total?: number; time?: string }>) {
  const n = ++seq, now = new Date(), phone = `+1302556${String(1000 + n)}`;
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-T${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "unassigned",
    paymentStatus: "not_started", customerName: "Fictional Sara Prueba", customerPhone: phone, customerEmail: "sara@example.invalid",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Invented Way",
    requestedLocalDate: date, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York"), recurrence,
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000,
    priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const bookingId = Number(inserted.insertId);
  const ids: number[] = [];
  for (const visit of visits) ids.push(Number((await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId,
    jobDate: visit.date, serviceDateTime: iso(visit.date, visit.time ?? "10:00"), customerName: "Fictional Sara Prueba", customerPhone: phone,
    jobAddress: "9 Invented Way", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence),
    bookingStatus: visit.status ?? "unassigned", teamName: visit.status === "completed" ? "Team Old" : null, teamId: visit.status === "completed" ? 5 : null,
    customerNotes: "Original notes", jobTotalCents: visit.total ?? 20000 }))[0].insertId));
  return { bookingId, ids };
}
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const bookingRow = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
/** The steps of bookings.assignTeam, in one transaction: the assignment record, then the schedule. */
async function assignTeam(bookingId: number, teamId: number, teamName: string) {
  await db.transaction(async (tx: any) => {
    const now = new Date();
    await tx.insert(bookingAssignments).values({ bookingId, teamId, teamName, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
    await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, bookingId));
    const [row] = await tx.select().from(bookings).where(eq(bookings.id, bookingId));
    await syncNativeBookingOperationalProjection(tx, row, { teamId, teamName });
  });
}

run("a booking whose visit is not on the booking's date can be given a team and saved (owner, 2026-12-03)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments"]) await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("one-time booking moved to another day (Sarah's case): the team is saved on it, its day and time stay, it is NOT cancelled", async () => {
    const b = await booking("one-time", addDays(today(), 3), [{ date: addDays(today(), 5), time: "13:30" }]);
    await assignTeam(b.bookingId, 7, "BZA Cleaning (fictional)");
    const visit = await job(b.ids[0]);
    expect(visit).toMatchObject({ teamId: 7, teamName: "BZA Cleaning (fictional)", bookingStatus: "assigned", jobDate: addDays(today(), 5), jobTotalCents: 20000 });
    expect(visit.serviceDateTime).toBe(iso(addDays(today(), 5), "13:30"));
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b.bookingId)))).toHaveLength(1);
    // Choosing another team later works too.
    await assignTeam(b.bookingId, 8, "Team Other (fictional)");
    expect(await job(b.ids[0])).toMatchObject({ teamId: 8, bookingStatus: "assigned", jobDate: addDays(today(), 5) });
  });

  it("\"Save booking updates\" on that booking works: price, extras and notes are saved; the visit keeps its day and is not cancelled", async () => {
    const b = await booking("one-time", addDays(today(), 3), [{ date: addDays(today(), 6), time: "09:00" }]);
    await assignTeam(b.bookingId, 7, "BZA Cleaning (fictional)");
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: b.bookingId, firstCleaningTotalCents: 39865, companyNotes: "Use the side door",
      extras: [{ id: "inside-oven", quantity: 1 }] } as any));
    const visit = await job(b.ids[0]);
    expect(visit).toMatchObject({ jobDate: addDays(today(), 6), bookingStatus: "assigned", teamId: 7, jobTotalCents: 39865 });
    expect(visit.serviceDateTime).toBe(iso(addDays(today(), 6), "09:00"));
    expect(visit.customerNotes).toContain("Use the side door");
    expect(visit.extras).toContain("inside-oven");
    expect(await bookingRow(b.bookingId)).toMatchObject({ firstCleaningTotalCents: 39865, requestedLocalDate: addDays(today(), 3) });
  });

  it("two visits on the booking's date: both get the team (nothing refused, nothing cancelled)", async () => {
    const date = addDays(today(), 4);
    const b = await booking("one-time", date, [{ date }, { date, time: "14:00" }]);
    await assignTeam(b.bookingId, 7, "BZA Cleaning (fictional)");
    for (const id of b.ids) expect(await job(id)).toMatchObject({ teamId: 7, bookingStatus: "assigned", jobDate: date, jobTotalCents: 20000 });
  });

  it("recurring booking whose first visit moved: first-visit price on it, future price on later visits, past completed visit untouched", async () => {
    const b = await booking("weekly", addDays(today(), 2), [
      { date: addDays(today(), -5), status: "completed", total: 19500 },
      { date: addDays(today(), 3), time: "11:00" },
      { date: addDays(today(), 9), total: 18000 },
    ]);
    await assignTeam(b.bookingId, 7, "BZA Cleaning (fictional)");
    expect(await job(b.ids[0])).toMatchObject({ teamId: 5, teamName: "Team Old", bookingStatus: "completed", jobTotalCents: 19500 });
    // The earliest visit is the completed one, so both upcoming visits are later visits (future price), with their own days.
    expect(await job(b.ids[1])).toMatchObject({ teamId: 7, jobDate: addDays(today(), 3), jobTotalCents: 18000 });
    expect(await job(b.ids[2])).toMatchObject({ teamId: 7, jobDate: addDays(today(), 9), jobTotalCents: 18000 });
    const fresh = await booking("weekly", addDays(today(), 2), [{ date: addDays(today(), 3) }, { date: addDays(today(), 10) }]);
    await assignTeam(fresh.bookingId, 7, "BZA Cleaning (fictional)");
    expect(await job(fresh.ids[0])).toMatchObject({ teamId: 7, bookingStatus: "assigned", jobDate: addDays(today(), 3), jobTotalCents: 20000 });
    expect(await job(fresh.ids[1])).toMatchObject({ teamId: 7, jobDate: addDays(today(), 10), jobTotalCents: 18000 });
  });

  it("a booking with a set amount keeps each visit's amount; cancelled or skipped visits are untouched", async () => {
    const b = await booking("one-time", addDays(today(), 3), [{ date: addDays(today(), 5), total: 12345 }, { date: addDays(today(), 6), status: "cancelled", total: 20000 }]);
    await pool.query("UPDATE bookings SET manualAmountOverrides = ? WHERE id = ?", [JSON.stringify({ version: 1, revision: 1, visits: [], seriesRules: [], history: [] }), b.bookingId]);
    await assignTeam(b.bookingId, 7, "BZA Cleaning (fictional)");
    expect(await job(b.ids[0])).toMatchObject({ teamId: 7, jobTotalCents: 12345, jobDate: addDays(today(), 5) });
    expect(await job(b.ids[1])).toMatchObject({ teamId: null, bookingStatus: "cancelled" });
  });

  it("a normal booking (its visit on its date) is saved exactly as before", async () => {
    const date = addDays(today(), 3);
    const b = await booking("one-time", date, [{ date }]);
    await assignTeam(b.bookingId, 7, "BZA Cleaning (fictional)");
    expect(await job(b.ids[0])).toMatchObject({ teamId: 7, bookingStatus: "assigned", jobDate: date, jobTotalCents: 20000 });
  });
});
