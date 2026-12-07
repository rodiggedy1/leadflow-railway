// Unassign one appointment (owner-approved 2026-12-06). Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1),
// invented data. Skipped otherwise. Nothing is sent.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN, syncNativeBookingOperationalProjection } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { cleanerPortalJobOwnership } from "./cleanerPortalOwnership";
import { recordBookingChange, snapshotBooking } from "./bookingActivityService";
import { keepingUnassignedVisits, unassignVisit, VisitUnassignError } from "./bookingVisitUnassign";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, teamA = 0;
let seq = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string) => new Date(businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York")).toISOString();

async function weekly() {
  const n = ++seq, first = addDays(today(), 2), now = new Date();
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-UN${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
    customerName: `Fictional Unassign ${n}`, customerPhone: `+1302555${String(700 + n).padStart(4, "0")}`, customerEmail: "unassign@example.invalid", serviceId: "standard",
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Test St`, companyNotes: null, requestedLocalDate: first,
    requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: teamA, teamName: "Fictional Team A", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date),
    customerName: `Fictional Unassign ${n}`, customerPhone: "+13025550000", customerEmail: "unassign@example.invalid", jobAddress: `${n} Test St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Fictional Team A", teamId: teamA,
    customerNotes: null, jobTotalCents: date === first ? 20000 : 18000, ...extra } as any))[0] as any).insertId);
  const past = await visit(addDays(today(), -5), { bookingStatus: "completed" });
  const firstVisit = await visit(first);
  const second = await visit(addDays(first, 7));
  const third = await visit(addDays(first, 14));
  return { b, past, firstVisit, second, third };
}
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const teamAppIds = async (b: number) => (await db.select({ id: leadflowJobs.id }).from(leadflowJobs)
  .where(and(eq(leadflowJobs.bookingId, b), cleanerPortalJobOwnership({ cleanerProfileId: 1, launch27TeamId: 990101, schedulingTeamId: teamA } as any)))).map((row: any) => row.id).sort();
const unassign = (bookingId: number, jobId: number) => db.transaction((tx: any) => unassignVisit(tx, { bookingId, jobId, today: today() }));
const saveBookingDetails = (b: number) => db.transaction(async (tx: any) => {
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, b));
  return keepingUnassignedVisits(tx, b, today(), () => syncNativeBookingOperationalProjection(tx, booking, { teamId: teamA, teamName: "Fictional Team A" }));
});

run("Unassign one appointment", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "leadflow_jobs", "booking_assignments", "scheduling_teams", "ops_chat_messages"]) await pool.query(`DELETE FROM \`${table}\``);
    teamA = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team A", launch27TeamId: 990101 } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });

  it("takes the team off only that appointment; it leaves the team's app; the booking's team and other appointments are unchanged", async () => {
    const s = await weekly();
    expect(await teamAppIds(s.b)).toEqual([s.past, s.firstVisit, s.second, s.third].sort());
    const others = await Promise.all([s.past, s.firstVisit, s.third].map(job));
    expect(await unassign(s.b, s.second)).toMatchObject({ changed: true, previousTeam: "Fictional Team A" });
    expect(await job(s.second)).toMatchObject({ teamId: null, teamName: null, bookingStatus: "unassigned" });
    expect(await Promise.all([s.past, s.firstVisit, s.third].map(job))).toEqual(others);
    expect(await teamAppIds(s.b)).toEqual([s.past, s.firstVisit, s.third].sort());
    const [assignment] = await db.select().from(bookingAssignments).where(and(eq(bookingAssignments.bookingId, s.b), eq(bookingAssignments.status, "assigned")));
    expect(assignment).toMatchObject({ teamId: teamA, teamName: "Fictional Team A" });
    expect((await db.select().from(bookings).where(eq(bookings.id, s.b)))[0].assignmentStatus).toBe("assigned");
    // Booking Activity: what the router records around the change.
    const other = await weekly();
    const before = await snapshotBooking(db, other.b);
    await unassign(other.b, other.third);
    const record = await recordBookingChange(db, { bookingId: other.b, source: "booking_crm", actor: { type: "staff", id: "11", name: "Ana" }, scope: "visit",
      jobId: other.third, before, after: await snapshotBooking(db, other.b) });
    expect(record?.changes).toEqual([{ field: "teamName", label: "Appointment team", before: "Fictional Team A", after: "Unassigned" }]);
    // Again: nothing changes.
    expect(await unassign(s.b, s.second)).toMatchObject({ changed: false });
  });

  it("works on the booking's first appointment too", async () => {
    const s = await weekly();
    await unassign(s.b, s.firstVisit);
    expect(await job(s.firstVisit)).toMatchObject({ teamId: null, teamName: null, bookingStatus: "unassigned" });
    expect(await teamAppIds(s.b)).toEqual([s.past, s.second, s.third].sort());
  });

  it("refuses a past or completed appointment, a cancelled one, and one from another booking", async () => {
    const s = await weekly(), other = await weekly();
    await expect(unassign(s.b, s.past)).rejects.toBeInstanceOf(VisitUnassignError);
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, s.third));
    await expect(unassign(s.b, s.third)).rejects.toThrow("not scheduled");
    await expect(unassign(s.b, other.second)).rejects.toThrow("not found");
    expect(await job(other.second)).toMatchObject({ teamId: teamA, bookingStatus: "assigned" });
  });

  it("stays Unassigned when the booking's details are saved; the other appointments keep the booking's team; a cancelled one stays cancelled", async () => {
    const s = await weekly();
    await unassign(s.b, s.second);
    await db.update(leadflowJobs).set({ teamId: null, teamName: null }).where(eq(leadflowJobs.id, s.third)); // a stray team-less row gets the team as before
    await saveBookingDetails(s.b);
    expect(await job(s.second)).toMatchObject({ teamId: null, teamName: null, bookingStatus: "unassigned" });
    expect(await job(s.firstVisit)).toMatchObject({ teamId: teamA, bookingStatus: "assigned" });
    expect(await job(s.third)).toMatchObject({ teamId: teamA, teamName: "Fictional Team A", bookingStatus: "assigned" });
    // Without the wrapper, the same save puts the team back (the behaviour this keeps from happening).
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, s.b));
    await db.transaction((tx: any) => syncNativeBookingOperationalProjection(tx, booking, { teamId: teamA, teamName: "Fictional Team A" }));
    expect(await job(s.second)).toMatchObject({ teamId: teamA, bookingStatus: "assigned" });
    // A save that cancels later appointments still cancels them.
    await unassign(s.b, s.second);
    await db.update(bookings).set({ futureVisitTotalCents: null }).where(eq(bookings.id, s.b));
    await saveBookingDetails(s.b);
    expect((await job(s.second)).bookingStatus).toBe("cancelled");
  });
});
