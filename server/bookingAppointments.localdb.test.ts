// Booking CRM appointments (owner-approved 2026-11-29): Booking CRM reads the same visit records as the Day Board.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), real booking changes, invented data. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./instinct/claudeCustomerTasksStore";
import * as actions from "./instinct/claudeBookingActions";
import { bookingAppointments, bookingIdsWithAppointments, nativeJobsOnDate } from "./bookingAppointmentsService";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb;
const ana = { id: "11", name: "Ana" };
let seq = 0, teamA = 0, teamB = 0, phoneSeq = 500;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();

async function series(phone: string, nextInDays: number, laterToo = false) {
  const n = ++seq, first = addDays(today(), nextInDays - 14), now = new Date();
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-AP${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "captured",
    customerName: `Fictional Appointment ${n}`, customerPhone: phone, customerEmail: "appt@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Test St`, companyNotes: "Gate code (test)", requestedLocalDate: first,
    requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: "10:00", timeZone: "America/New_York",
    firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: teamA, teamName: "Fictional Team A", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, "10:00"),
    customerName: `Fictional Appointment ${n}`, customerPhone: phone, customerEmail: "appt@example.invalid", jobAddress: `${n} Test St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Fictional Team A", teamId: teamA,
    customerNotes: "Gate code (test)", jobTotalCents: date === first ? 20000 : 18000, ...extra } as any))[0] as any).insertId);
  const done1 = await visit(first, { bookingStatus: "completed", nextOccurrenceCreatedAt: now });
  const done2 = await visit(addDays(first, 7), { bookingStatus: "completed", nextOccurrenceCreatedAt: now });
  const next = await visit(addDays(today(), nextInDays), laterToo ? { nextOccurrenceCreatedAt: now } : {});
  const later = laterToo ? await visit(addDays(today(), nextInDays + 7)) : null;
  return { b, first, done: [done1, done2], next, later, nextDate: addDays(today(), nextInDays) };
}
async function proposeAndRun(phone: string, request: Record<string, unknown>, team?: number) {
  const persistence = createClaudeCustomerTaskPersistence(), inbound = "please change my cleaning";
  const id = await db.transaction(async tx => {
    const n = ++seq;
    const taskId = await persistence.createTask(tx, { sessionId: 3900 + n, customerName: "Fictional", customerPhone: phone, sourceMessageId: `AP-${Date.now()}-${n}`,
      sourceText: inbound, receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it.", task: { title: "Booking change", items: [{ title: "Change", evidenceQuote: inbound }] } }, `ap-task:${Date.now()}:${n}`);
    return taskId!;
  });
  const record = await actions.setupBookingAction(db, id, { request: { jobId: null, newDate: null, newTime: null, evidenceQuote: null, ...request, ...(team ? { teamId: team } : {}) } as any, itemId: null }, ana);
  const view = await actions.getBookingActionView(db, id);
  await actions.executeBookingAction(db, id, { revision: record.revision, jobId: view!.assessment!.visit!.jobId, availabilityConfirmed: true, teamNotice: { cleanerProfileId: null, text: null } }, ana);
  expect((await actions.verifyBookingAction(db, id, ana, { env: { DATABASE_URL: url } })).status).toBe("verified");
}
const jobsOf = async (b: number) => db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b));
const bookingOf = async (b: number) => (await db.select().from(bookings).where(eq(bookings.id, b)))[0];
/** The Day Board's view of a visit (its own fields, from the same leadflow_jobs row). */
const dayBoardView = (job: typeof leadflowJobs.$inferSelect) => ({ date: job.jobDate, time: operationalBookingLocalTime(job.serviceDateTime), teamName: job.teamName,
  instructions: job.customerNotes, status: job.bookingStatus });

run("Booking CRM appointments = the Day Board's visit records", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool) as unknown as actions.BookingActionDb;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "cleaner_portal_job_progress", "scheduling_teams",
      "booking_payment_profiles", "payment_authorizations", "booking_cash_app_payments"]) await pool.query(`DELETE FROM \`${table}\``);
    teamA = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team A" } as any))[0] as any).insertId);
    teamB = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team B" } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("after skip / instructions / team changes, every appointment in Booking CRM equals its Day Board record; completed visits unchanged", async () => {
    const p1 = newPhone(), s1 = await series(p1, 3);
    const p2 = newPhone(), s2 = await series(p2, 4, true);
    const p3 = newPhone(), s3 = await series(p3, 5);
    const completedBefore = JSON.stringify(await Promise.all([...s1.done, ...s2.done, ...s3.done].map(async id => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0])));
    await proposeAndRun(p1, { type: "skip_visit", visitDate: s1.nextDate });
    await proposeAndRun(p2, { type: "update_instructions", visitDate: s2.nextDate, scope: "future", instructions: "Use the side door." });
    await proposeAndRun(p3, { type: "reassign_team", visitDate: s3.nextDate, scope: "visit", teamName: "Fictional Team B" }, teamB);

    for (const s of [s1, s2, s3]) {
      const booking = await bookingOf(s.b);
      const appointments = await bookingAppointments(db as any, booking, today());
      const rows = await jobsOf(s.b);
      expect(appointments.map(a => a.jobId).sort()).toEqual(rows.map(r => r.id).sort()); // every visit, nothing more
      for (const a of appointments) {
        const job = rows.find(r => r.id === a.jobId)!;
        expect({ date: a.date, time: a.time, teamName: a.teamName, instructions: a.instructions, status: a.status }).toEqual(dayBoardView(job));
        expect(a.bookingVisit).toBe(a.date === booking.requestedLocalDate);
      }
    }
    const a1 = await bookingAppointments(db as any, await bookingOf(s1.b), today());
    expect(a1.find(a => a.jobId === s1.next)).toMatchObject({ state: "skipped", changes: [{ kind: "skip_visit", label: "Skipped", by: "Ana", verified: true }] });
    const next1 = a1.find(a => a.date === addDays(s1.nextDate, 7))!;
    expect(next1).toMatchObject({ state: "scheduled", teamName: "Fictional Team A" });
    expect(next1.changes[0].label).toContain("Next visit kept on the usual schedule");
    expect(a1.filter(a => a.state === "completed")).toHaveLength(2);
    const a2 = await bookingAppointments(db as any, await bookingOf(s2.b), today());
    for (const id of [s2.next, s2.later!]) expect(a2.find(a => a.jobId === id)).toMatchObject({ instructions: "Gate code (test)\nUse the side door.",
      changes: [{ kind: "update_instructions", label: "Instructions added: Use the side door. (this and future appointments)" }] });
    const a3 = await bookingAppointments(db as any, await bookingOf(s3.b), today());
    expect(a3.find(a => a.jobId === s3.next)).toMatchObject({ teamName: "Fictional Team B", changes: [{ label: "Team changed from Fictional Team A to Fictional Team B" }] });
    expect(a3.find(a => a.date === addDays(s3.nextDate, 7))).toMatchObject({ teamName: "Fictional Team A" });
    const completedAfter = JSON.stringify(await Promise.all([...s1.done, ...s2.done, ...s3.done].map(async id => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0])));
    expect(completedAfter).toBe(completedBefore); // reading appointments never writes
  });

  it("team portal (owner, 2026-11-30): an appointment shows the general instructions plus its own added instructions; other appointments only the general ones", async () => {
    const { cleanerProfiles } = await import("../drizzle/schema");
    const { signCleanerSession } = await import("./_core/cleanerAuth");
    const { cleanerPortalReadOnlyRouter } = await import("./cleanerPortalReadOnlyRouter");
    await db.update(schedulingTeams).set({ launch27TeamId: 880301 } as any).where(eq(schedulingTeams.id, teamA));
    await pool.query("DELETE FROM cleaner_profiles WHERE launch27TeamId = 880301");
    const cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Fictional Team A cleaner", launch27TeamId: 880301, isActive: 1, payPercent: "50" } as any))[0] as any).insertId);
    const token = await signCleanerSession({ cleanerId, cleanerName: "Fictional Team A cleaner", cleanerPhone: "" });
    const week = async () => (await cleanerPortalReadOnlyRouter.createCaller({ req: { headers: { cookie: `cleaner_session_id=${token}` } }, res: {} } as any).getMyJobsWeek())
      .filter(job => job.customerName === name);
    const p = newPhone(), s = await series(p, 2, true), name = (await bookingOf(s.b)).customerName;
    await db.update(leadflowJobs).set({ jobDate: addDays(s.nextDate, 1), serviceDateTime: iso(addDays(s.nextDate, 1), "10:00") }).where(eq(leadflowJobs.id, s.later!)); // both in this week
    // Staff add instructions for this appointment only (the real booking change).
    await proposeAndRun(p, { type: "update_instructions", visitDate: s.nextDate, scope: "visit", instructions: "Bring the ladder (this visit only)." });
    let jobs = await week();
    expect(jobs.find(job => job.portalJobKey === `leadflow:${s.next}`)!.customerNotes).toBe("Gate code (test)\nBring the ladder (this visit only).");
    expect(jobs.find(job => job.portalJobKey === `leadflow:${s.later}`)!.customerNotes).toBe("Gate code (test)");
    // The general instructions are edited later: the portal shows the new ones (never the old copy) plus the visit's own.
    await db.update(bookings).set({ companyNotes: "New gate code 9999 (test)" }).where(eq(bookings.id, s.b));
    jobs = await week();
    expect(jobs.find(job => job.portalJobKey === `leadflow:${s.next}`)!.customerNotes).toBe("New gate code 9999 (test)\nBring the ladder (this visit only).");
    expect(jobs.find(job => job.portalJobKey === `leadflow:${s.later}`)!.customerNotes).toBe("New gate code 9999 (test)");
    // Instructions removed from the appointment are no longer shown.
    await db.update(leadflowJobs).set({ customerNotes: "Gate code (test)" }).where(eq(leadflowJobs.id, s.next));
    expect((await week()).find(job => job.portalJobKey === `leadflow:${s.next}`)!.customerNotes).toBe("New gate code 9999 (test)");
  });

  it("a visit cancelled outside a booking change shows Cancelled, not Skipped", async () => {
    const p = newPhone(), s = await series(p, 6);
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, s.next));
    const a = await bookingAppointments(db as any, await bookingOf(s.b), today());
    expect(a.find(x => x.jobId === s.next)).toMatchObject({ state: "cancelled", changes: [] });
  });

  it("day list: a booking's appointments are listed on their actual dates, once per booking per day", async () => {
    const p = newPhone(), s = await series(p, 8, true);
    expect((await nativeJobsOnDate(db as any, s.nextDate)).filter(j => j.bookingId === s.b).map(j => j.id)).toEqual([s.next]);
    expect((await nativeJobsOnDate(db as any, addDays(s.nextDate, 7))).filter(j => j.bookingId === s.b).map(j => j.id)).toEqual([s.later]);
    expect((await nativeJobsOnDate(db as any, s.first)).filter(j => j.bookingId === s.b)).toHaveLength(1); // the completed first visit, on its date
    expect(await bookingIdsWithAppointments(db as any, [s.b])).toEqual([s.b]); // so its booking-level row is not listed again
    // A second (duplicate) record for the same booking on the same day is still listed once.
    await db.insert(leadflowJobs).values({ origin: LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: s.b, jobDate: s.nextDate, serviceDateTime: iso(s.nextDate, "15:00"),
      customerName: "dup", bookingStatus: "assigned" } as any);
    expect((await nativeJobsOnDate(db as any, s.nextDate)).filter(j => j.bookingId === s.b)).toHaveLength(1);
    // A cancelled record earlier that day never stands in for the active appointment (the day list hides cancelled ones).
    await db.insert(leadflowJobs).values({ origin: LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: s.b, jobDate: s.nextDate, serviceDateTime: iso(s.nextDate, "07:00"),
      customerName: "cancelled earlier", bookingStatus: "cancelled" } as any);
    expect((await nativeJobsOnDate(db as any, s.nextDate)).filter(j => j.bookingId === s.b).map(j => j.id)).toEqual([s.next]);
    // Launch27 imported visits are never in the native day list (they keep their own rows, unchanged).
    await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 77001, bookingId: null, jobDate: s.nextDate, serviceDateTime: iso(s.nextDate, "11:00"),
      customerName: "Fictional L27", bookingStatus: "assigned" } as any);
    expect((await nativeJobsOnDate(db as any, s.nextDate)).every(j => j.bookingId !== null)).toBe(true);
  });
});
