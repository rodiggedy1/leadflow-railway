// Owner, 2026-12-03: "assignment is per job, not for the entire series. There is no way an Unassigned status should apply
// to a job when the actual date is assigned." A cleaner saw 1 job for tomorrow while the office saw 3: her other jobs had
// her team on them but were still marked Unassigned, so her portal hid them. Now: a job with a team is Assigned, and her
// portal shows every job with her team on it.
// Runs only against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1); skipped otherwise. Invented data.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN, syncNativeBookingOperationalProjection } from "./bookingLifecycleService";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, teamY = 0, teamO = 0, cleanerY = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string) => new Date(businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York")).toISOString();
const today = () => getEasternBusinessDate();

/** An invented weekly booking dated `date` with the given visits (team: "Y" = Yolanda's team, "O" = another, null = none). */
async function booking(date: string, visits: Array<{ date: string; status: string; team: "Y" | "O" | null }>, bookingTeam: "Y" | null = null) {
  const n = ++seq, now = new Date(), phone = `+1302557${String(1000 + n)}`;
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-V${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: bookingTeam ? "assigned" : "unassigned",
    paymentStatus: "not_started", customerName: `Fictional Customer ${n}`, customerPhone: phone, customerEmail: "c@example.invalid",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Invented Way`,
    requestedLocalDate: date, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York"), recurrence: "weekly",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const bookingId = Number(inserted.insertId);
  if (bookingTeam) await db.insert(bookingAssignments).values({ bookingId, teamId: teamY, teamName: "Team Yolanda (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const ids: number[] = [];
  for (const visit of visits) {
    const teamId = visit.team === "Y" ? teamY : visit.team === "O" ? teamO : null;
    ids.push(Number((await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId, jobDate: visit.date, serviceDateTime: iso(visit.date),
      customerName: `Fictional Customer ${n}`, customerPhone: phone, jobAddress: `${n} Invented Way`, serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1,
      extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: visit.status, teamId,
      teamName: visit.team === "Y" ? "Team Yolanda (fictional)" : visit.team === "O" ? "Team Other (fictional)" : null, jobTotalCents: 18000 }))[0].insertId));
  }
  return { bookingId, ids };
}
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const bookingRow = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
/** What Yolanda's portal lists for these days (the real portal query). */
async function portal(from: string, to: string) {
  const { listOwnedLeadflowJobs } = await import("./cleanerPortalJobResolver");
  return (await listOwnedLeadflowJobs(cleanerY, from, to, "unavailable")).jobs.map(row => row.job.id);
}
/** The steps of bookings.assignTeam, in one transaction: the assignment record, then the schedule. */
async function assignTeam(bookingId: number) {
  await db.transaction(async (tx: any) => {
    const now = new Date();
    await tx.insert(bookingAssignments).values({ bookingId, teamId: teamY, teamName: "Team Yolanda (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
    await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, bookingId));
    await syncNativeBookingOperationalProjection(tx, await bookingRow(bookingId), { teamId: teamY, teamName: "Team Yolanda (fictional)" });
  });
}

run("a job with a team is Assigned and shows in that team's portal (owner, 2026-12-03)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "scheduling_teams", "cleaner_profiles", "cleaner_portal_job_progress"])
      await pool.query(`DELETE FROM \`${table}\``);
    teamY = Number((await db.insert(schedulingTeams).values({ name: "Team Yolanda (fictional)", launch27TeamId: 990001 } as any))[0].insertId);
    teamO = Number((await db.insert(schedulingTeams).values({ name: "Team Other (fictional)", launch27TeamId: 990002 } as any))[0].insertId);
    cleanerY = Number((await db.insert(cleanerProfiles).values({ name: "Yolanda (fictional)", launch27TeamId: 990001, isActive: 1, payPercent: "50" } as any))[0].insertId);
  });
  afterAll(async () => { await pool?.end(); });

  it("choosing the team for a booking booked without one: EVERY upcoming job becomes Assigned and shows in her portal", async () => {
    const first = addDays(today(), 1);
    const b = await booking(first, [{ date: first, status: "unassigned", team: null }, { date: addDays(first, 7), status: "unassigned", team: null }, { date: addDays(first, 14), status: "unassigned", team: null }]);
    await assignTeam(b.bookingId);
    for (const id of b.ids) expect(await job(id)).toMatchObject({ teamId: teamY, bookingStatus: "assigned" });
    const shown = await portal(first, addDays(first, 14));
    for (const id of b.ids) expect(shown).toContain(id);
  });

  it("jobs an older save left as Unassigned WITH her team on them show in her portal now (no data change needed)", async () => {
    const tomorrow = addDays(today(), 1);
    const stuck = await booking(addDays(today(), -6), [{ date: tomorrow, status: "unassigned", team: "Y" }], "Y");
    const stuckNoBookingTeam = await booking(addDays(today(), -6), [{ date: tomorrow, status: "unassigned", team: "Y" }]);
    // Unchanged: a job WITHOUT a team, marked Unassigned, is not shown to the booking's team; another team's job is not hers.
    const noTeam = await booking(tomorrow, [{ date: tomorrow, status: "unassigned", team: null }], "Y");
    const other = await booking(tomorrow, [{ date: tomorrow, status: "assigned", team: "O" }], "Y");
    const shown = await portal(tomorrow, tomorrow);
    expect(shown).toContain(stuck.ids[0]); expect(shown).toContain(stuckNoBookingTeam.ids[0]);
    expect(shown).not.toContain(noTeam.ids[0]); expect(shown).not.toContain(other.ids[0]);
  });

  it("\"Save booking updates\" on a booking without a booking-wide team keeps each job's own team Assigned", async () => {
    const first = addDays(today(), 2);
    const b = await booking(first, [{ date: first, status: "assigned", team: "Y" }, { date: addDays(first, 7), status: "assigned", team: "O" }, { date: addDays(first, 14), status: "unassigned", team: null }]);
    await db.transaction(async (tx: any) => syncNativeBookingOperationalProjection(tx, await bookingRow(b.bookingId), null));
    expect(await job(b.ids[0])).toMatchObject({ teamId: teamY, bookingStatus: "assigned" });
    expect(await job(b.ids[1])).toMatchObject({ teamId: teamO, bookingStatus: "assigned" });
    expect(await job(b.ids[2])).toMatchObject({ teamId: null, bookingStatus: "unassigned" });
    expect(await portal(first, first)).toContain(b.ids[0]);
  });

  it("the rolling schedule continues a job that has a team as Assigned (even from a job an older save left Unassigned)", async () => {
    const first = addDays(today(), 1);
    const b = await booking(first, [{ date: first, status: "unassigned", team: "Y" }], "Y");
    await db.insert(bookingSeries).values({ bookingId: b.bookingId, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: "10:00",
      timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: new Date(), updatedAt: new Date() } as any);
    const { extendBookingHorizon } = await import("./nativeRecurrenceHorizon");
    const result = await db.transaction((tx: any) => extendBookingHorizon(tx, b.bookingId, today(), addDays(first, 14)));
    expect(result.created.length).toBeGreaterThan(0);
    for (const created of result.created) expect(await job(created.jobId)).toMatchObject({ teamId: teamY, bookingStatus: "assigned" });
    // A job without a team still continues as Unassigned (unchanged).
    const none = await booking(first, [{ date: first, status: "unassigned", team: null }]);
    await db.insert(bookingSeries).values({ bookingId: none.bookingId, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: "10:00",
      timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: new Date(), updatedAt: new Date() } as any);
    const noneResult = await db.transaction((tx: any) => extendBookingHorizon(tx, none.bookingId, today(), addDays(first, 14)));
    for (const created of noneResult.created) expect(await job(created.jobId)).toMatchObject({ teamId: null, bookingStatus: "unassigned" });
  });
});
