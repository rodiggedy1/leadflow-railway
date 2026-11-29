// PROOF (owner, 2026-11-29, Phase 2 / Phase A requirement 1): the EXISTING whole-booking edits rewrite visits that
// already happened. This test documents the legacy behavior exactly as it is today; it does NOT fix it (the owner asked
// not to change the legacy booking edit in this release). The new Phase A booking changes never use these paths for a
// running recurring series (see claudeBookingActions.phaseA.localdb.test.ts, which checks completed visits stay untouched).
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

run("KNOWN LEGACY BEHAVIOR: whole-booking edits rewrite completed visits of a running recurring series", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments"]) await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("team assignment (the steps of bookings.assignTeam) moves COMPLETED visits to the new team and re-opens the first one", async () => {
    const s = await runningWeeklySeries();
    await db.transaction(async (tx: any) => {
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, s.bookingId));
      await syncNativeBookingOperationalProjection(tx, booking, { teamId: 2, teamName: "Team B" });
    });
    const first = await job(s.completedFirst), second = await job(s.completedSecond), next = await job(s.upcoming);
    // The bug: history is rewritten (payroll and leaderboard read these rows).
    expect(first).toMatchObject({ teamId: 2, teamName: "Team B", bookingStatus: "assigned" }); // completed -> "assigned"
    expect(second).toMatchObject({ teamId: 2, teamName: "Team B", bookingStatus: "completed", jobTotalCents: 18000 }); // price 19500 -> 18000
    expect(next).toMatchObject({ teamId: 2, teamName: "Team B" });
  });

  it("a notes-only booking edit (updateCanonicalBookingDetails) also rewrites the completed visits' notes, price and status", async () => {
    const s = await runningWeeklySeries();
    const { updateCanonicalBookingDetails } = await import("./bookingsRouter");
    await db.transaction((tx: any) => updateCanonicalBookingDetails(tx, { bookingId: s.bookingId, companyNotes: "Use the side door" } as any));
    const first = await job(s.completedFirst), second = await job(s.completedSecond);
    expect(first.customerNotes).toBe("Use the side door");
    expect(first.bookingStatus).toBe("assigned");
    expect(second.customerNotes).toBe("Use the side door");
    expect(second.jobTotalCents).not.toBe(19500); // the completed visit is re-priced (seen locally: 19500 -> 19100)
  });
});
