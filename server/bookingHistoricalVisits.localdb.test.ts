// Whole-booking edits and history (owner, 2026-11-30). This test first PROVED (2026-11-29) that whole-booking edits
// rewrote visits that had already happened. The owner then approved the fix with the rolling 90-day schedule: those edits
// now change only visits from today on that are still active; completed and earlier visits keep their team, notes, price
// and status (payroll, leaderboards and history read them).
// Runs only against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1); skipped otherwise. Invented data.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, leadflowJobs } from "../drizzle/schema";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN, syncNativeBookingOperationalProjection } from "./bookingLifecycleService";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
let seq = 0;

/** A weekly booking that started two weeks ago: two completed visits (Team A, Consuelo-style history) and one upcoming. */
async function runningWeeklySeries() {
  const n = ++seq, today = getEasternBusinessDate(), first = addDays(today, -14), now = new Date();
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-H${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "assigned",
    paymentStatus: "captured", customerName: "Fictional Hana Ito", customerPhone: `+1302555${String(7000 + n)}`, customerEmail: "hana@example.invalid",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "1 Test Lane",
    requestedLocalDate: first, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"), recurrence: "weekly",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const bookingId = Number(inserted.insertId);
  await db.insert(bookingSeries).values({ bookingId, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: "10:00",
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId, teamId: 1, teamName: "Team A", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, status: string, total: number) => Number((await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId,
    jobDate: date, serviceDateTime: iso(date, "10:00"), customerName: "Fictional Hana Ito", customerPhone: `+1302555${String(7000 + n)}`, jobAddress: "1 Test Lane",
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: status,
    teamName: "Team A", teamId: 1, customerNotes: "Original notes", jobTotalCents: total }))[0].insertId);
  const completedFirst = await visit(first, "completed", 20000);
  const completedSecond = await visit(addDays(today, -7), "completed", 19500); // that visit had a one-off price
  const upcoming = await visit(addDays(today, 7), "assigned", 18000);
  return { bookingId, completedFirst, completedSecond, upcoming };
}
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];

run("whole-booking edits never rewrite completed or earlier visits of a running recurring series", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments"]) await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("team assignment (the steps of bookings.assignTeam) moves only the upcoming visit to the new team", async () => {
    const s = await runningWeeklySeries();
    await db.transaction(async (tx: any) => {
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, s.bookingId));
      await syncNativeBookingOperationalProjection(tx, booking, { teamId: 2, teamName: "Team B" });
    });
    const first = await job(s.completedFirst), second = await job(s.completedSecond), next = await job(s.upcoming);
    // History stays exactly as it was (payroll and leaderboard read these rows).
    expect(first).toMatchObject({ teamId: 1, teamName: "Team A", bookingStatus: "completed", jobTotalCents: 20000 });
    expect(second).toMatchObject({ teamId: 1, teamName: "Team A", bookingStatus: "completed", jobTotalCents: 19500 });
    expect(next).toMatchObject({ teamId: 2, teamName: "Team B", bookingStatus: "assigned" });
  });

  it("a notes-only booking edit (updateCanonicalBookingDetails) changes only the upcoming visit's notes", async () => {
    const s = await runningWeeklySeries();
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: s.bookingId, companyNotes: "Use the side door" } as any));
    const first = await job(s.completedFirst), second = await job(s.completedSecond), next = await job(s.upcoming);
    expect(first).toMatchObject({ customerNotes: "Original notes", bookingStatus: "completed", jobTotalCents: 20000 });
    expect(second).toMatchObject({ customerNotes: "Original notes", bookingStatus: "completed", jobTotalCents: 19500 });
    expect(next.customerNotes).toContain("Use the side door");
  });
});
