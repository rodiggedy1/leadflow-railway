// Owner, 2026-12-04: one-time booking MIB-BB869E6D9903 had two identical jobs on the same day (Booking CRM "All visits (2)",
// two cards in the cleaner's portal). Cause: a team or details save at the same moment the booking was put on the schedule
// read an outdated picture and added a second job. Now the save sees the job, and an exact copy (same booking, same day,
// same time) is cancelled when the booking is saved, keeping the original (or the copy a cleaner already started).
// Runs only against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1); skipped otherwise. Invented data.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN, placeNativeBookingOnSchedule, syncNativeBookingOperationalProjection } from "./bookingLifecycleService";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, team = 0, cleaner = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "10:30") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();

async function booking(recurrence: "one-time" | "weekly" = "one-time") {
  const n = ++seq, now = new Date(), date = addDays(getEasternBusinessDate(), 1);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 5, bathrooms: 6, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [ins] = await db.insert(bookings).values({ publicBookingNumber: `B-D${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "unassigned", paymentStatus: "not_started",
    customerName: "Fictional Sarah Prueba", customerPhone: `+1302559${1000 + n}`, customerEmail: "s@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 5, bathrooms: 6, extras: [], specialRequestNotes: [], address: `${n} Invented Street`, requestedLocalDate: date, requestedLocalTime: "10:30",
    requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(date, "10:30", "America/New_York"), recurrence,
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 47168, futureVisitTotalCents: recurrence === "one-time" ? null : 40000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  return { id: Number(ins.insertId), date };
}
async function job(bookingId: number, date: string, opts: { time?: string; status?: string; withTeam?: boolean } = {}) {
  return Number((await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId, jobDate: date, serviceDateTime: iso(date, opts.time),
    customerName: "Fictional Sarah Prueba", jobAddress: "Invented Street", serviceName: "Standard cleaning", bedrooms: 5, bathrooms: 6, extras: "[]",
    frequency: nativeBookingFrequency("one-time"), bookingStatus: opts.status ?? "assigned", teamId: opts.withTeam === false ? null : team,
    teamName: opts.withTeam === false ? null : "Team Yolanda (fictional)", jobTotalCents: 47168 }))[0].insertId);
}
const jobsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.id - b.id);
const bookingRow = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const place = (id: number) => db.transaction((tx: any) => placeNativeBookingOnSchedule(tx, id));
/** bookings.assignTeam's steps (the transaction starts, then locks the booking, records the team and updates the schedule). */
const assignTeam = (id: number, waitMs = 0) => db.transaction(async (tx: any) => {
  await tx.execute("SELECT 1"); if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
  const [row] = await tx.select().from(bookings).where(eq(bookings.id, id)).for("update");
  const now = new Date();
  await tx.insert(bookingAssignments).values({ bookingId: id, teamId: team, teamName: "Team Yolanda (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  await syncNativeBookingOperationalProjection(tx, row, { teamId: team, teamName: "Team Yolanda (fictional)" });
});
/** "Save booking updates" on a booking without a team (its schedule step). */
const saveDetails = (id: number, waitMs = 0) => db.transaction(async (tx: any) => {
  await tx.execute("SELECT 1"); if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
  const [row] = await tx.select().from(bookings).where(eq(bookings.id, id)).for("update");
  await syncNativeBookingOperationalProjection(tx, row, null);
});
async function portal(date: string) {
  const { listOwnedLeadflowJobs } = await import("./cleanerPortalJobResolver");
  return (await listOwnedLeadflowJobs(cleaner, date, date, "unavailable")).jobs.map(row => row.job.id);
}

run("one booking never shows the same cleaning twice (owner, 2026-12-04)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_assignments", "scheduling_teams", "cleaner_profiles", "cleaner_portal_job_progress"]) await pool.query(`DELETE FROM \`${table}\``);
    team = Number((await db.insert(schedulingTeams).values({ name: "Team Yolanda (fictional)", launch27TeamId: 960001 } as any))[0].insertId);
    cleaner = Number((await db.insert(cleanerProfiles).values({ name: "Yolanda (fictional)", launch27TeamId: 960001, isActive: 1, payPercent: "50" } as any))[0].insertId);
  });
  afterAll(async () => { await pool?.end(); });

  it("a team save or a details save at the same moment the booking is put on the schedule leaves exactly ONE job", async () => {
    for (let i = 0; i < 5; i++) {
      const a = await booking(); await Promise.all([assignTeam(a.id, 150), place(a.id)]);
      expect(await jobsOf(a.id)).toHaveLength(1);
      expect((await jobsOf(a.id))[0]).toMatchObject({ teamId: team, bookingStatus: "assigned" });
      const b = await booking(); await Promise.all([saveDetails(b.id, 150), place(b.id)]);
      expect(await jobsOf(b.id)).toHaveLength(1);
    }
  });

  it("Sarah's case: two identical jobs on the booking's day; saving the team cancels the extra copy and her portal shows ONE", async () => {
    const b = await booking();
    const original = await job(b.id, b.date), copy = await job(b.id, b.date);
    expect(await portal(b.date)).toEqual(expect.arrayContaining([original, copy]));
    await assignTeam(b.id);
    const rows = await jobsOf(b.id);
    expect(rows.find((row: any) => row.id === original)).toMatchObject({ bookingStatus: "assigned", teamId: team, jobDate: b.date });
    expect(rows.find((row: any) => row.id === copy)).toMatchObject({ bookingStatus: "cancelled", jobDate: b.date });
    const shown = await portal(b.date);
    expect(shown).toContain(original); expect(shown).not.toContain(copy);
  });

  it("\"Save booking updates\" also cleans up the copy (an Unassigned copy of a job without a team too)", async () => {
    const b = await booking();
    const original = await job(b.id, b.date, { status: "unassigned", withTeam: false }), copy = await job(b.id, b.date, { status: "unassigned", withTeam: false });
    await saveDetails(b.id);
    const rows = await jobsOf(b.id);
    expect(rows.find((row: any) => row.id === original)).toMatchObject({ bookingStatus: "unassigned" });
    expect(rows.find((row: any) => row.id === copy)).toMatchObject({ bookingStatus: "cancelled" });
  });

  it("the copy a cleaner already started is the one kept; if both were started nothing is cancelled", async () => {
    const b = await booking();
    const original = await job(b.id, b.date), started = await job(b.id, b.date);
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: started, cleanerProfileId: cleaner, teamId: 960001, jobStatus: "on_the_way", createdAt: new Date(), updatedAt: new Date() } as any);
    await assignTeam(b.id);
    const rows = await jobsOf(b.id);
    expect(rows.find((row: any) => row.id === started)).toMatchObject({ bookingStatus: "assigned" });
    expect(rows.find((row: any) => row.id === original)).toMatchObject({ bookingStatus: "cancelled" });

    const both = await booking();
    const one = await job(both.id, both.date), two = await job(both.id, both.date);
    await db.insert(cleanerPortalJobProgress).values([{ leadflowJobId: one, cleanerProfileId: cleaner, teamId: 960001, jobStatus: "on_the_way", createdAt: new Date(), updatedAt: new Date() }, { leadflowJobId: two, cleanerProfileId: cleaner, teamId: 960001, jobStatus: "on_the_way", createdAt: new Date(), updatedAt: new Date() }] as any);
    await assignTeam(both.id);
    for (const row of await jobsOf(both.id)) expect(row.bookingStatus).toBe("assigned");
  });

  it("jobs at different times, and completed or cancelled jobs, are never cancelled as copies", async () => {
    const b = await booking();
    const morning = await job(b.id, b.date), afternoon = await job(b.id, b.date, { time: "14:00" });
    await assignTeam(b.id);
    for (const row of await jobsOf(b.id)) expect(row.bookingStatus).toBe("assigned");
    expect((await jobsOf(b.id)).map((row: any) => row.id)).toEqual([morning, afternoon]);

    const c = await booking();
    const done = await job(c.id, c.date, { status: "completed" }), open = await job(c.id, c.date);
    await assignTeam(c.id);
    const rows = await jobsOf(c.id);
    expect(rows.find((row: any) => row.id === done)).toMatchObject({ bookingStatus: "completed" });
    expect(rows.find((row: any) => row.id === open)).toMatchObject({ bookingStatus: "assigned" });
  });
});
