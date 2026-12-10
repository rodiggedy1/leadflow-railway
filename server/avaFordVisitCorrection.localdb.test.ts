// One-time correction for booking MIB-D109A39F9040 (owner-approved 2026-12-10). Real local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1) with an invented copy of the situation. Skipped otherwise. Nothing is sent.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, completedJobs, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { addNativeCompletedVisits } from "./nativeCompletedJobsFeed";
import { AVA_FORD_CORRECTION, AVA_FORD_CORRECTION_NOTE, runAvaFordVisitCorrection, runAvaFordVisitCorrectionAtStartup } from "./avaFordVisitCorrection";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, teamId = 0, cleanerId = 0;
const TZ = "America/New_York";
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, TZ)).toISOString();

/** The booking as the Dec 6 mistake left it: booking and its first visit on Dec 9 12:30; later visits Dec 13, 20, 27 at 12:30. */
async function situation(options: { bookingDate?: string; secondAtWrongTime?: boolean; status?: string; visitOnRightDate?: boolean } = {}) {
  for (const table of ["bookings", "leadflow_jobs", "booking_assignments", "cleaner_portal_job_progress", "completed_jobs", "completed_job_batches", "ops_chat_messages", "cleaner_jobs"])
    await pool.query(`DELETE FROM \`${table}\``);
  const now = new Date("2026-12-06T15:00:00Z"), date = options.bookingDate ?? "2026-12-09";
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: AVA_FORD_CORRECTION.publicBookingNumber, idempotencyKey: "00000000-0000-4000-8000-000000000a0f",
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
    customerName: "Fictional Ava Testcustomer", customerPhone: "+13025550199", customerEmail: "ava@example.invalid", serviceId: "standard",
    serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "1 Invented Street Nw #902", companyNotes: null,
    requestedLocalDate: date, requestedLocalTime: "12:30", requestedTimeZone: TZ, requestedStartAt: businessLocalDateTimeToUtcMs(date, "12:30", TZ),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId, teamName: "Fictional Team A", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (jobDate: string, time = "12:30", extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: "native_booking", bookingId: b, jobDate, serviceDateTime: iso(jobDate, time), customerName: "Fictional Ava Testcustomer", customerPhone: "+13025550199",
    customerEmail: "ava@example.invalid", jobAddress: "1 Invented Street Nw #902", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]",
    frequency: "Weekly", bookingStatus: "assigned", teamName: "Fictional Team A", teamId, customerNotes: null, jobTotalCents: 20000, ...extra } as any))[0] as any).insertId);
  const earlier = await visit("2026-11-26", "14:30", { bookingStatus: "assigned" });
  const moved = await visit("2026-12-09", "12:30", options.status ? { bookingStatus: options.status } : {});
  const later = [await visit("2026-12-13"), await visit("2026-12-20"), await visit("2026-12-27")];
  if (options.secondAtWrongTime) await visit("2026-12-09", "12:30");
  if (options.visitOnRightDate) await visit("2026-12-03", "09:00", { bookingStatus: "cancelled" });
  return { b, earlier, moved, later };
}
const row = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const booking = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const everything = async () => ({
  bookings: await db.select().from(bookings), jobs: await db.select().from(leadflowJobs), progress: await db.select().from(cleanerPortalJobProgress),
  completed: await db.select().from(completedJobs), notes: await db.select().from(opsChatMessages),
});
const deps = () => ({
  reconcileFieldJobs: vi.fn(async () => undefined),
  mirrorCompleted: vi.fn(async () => 1),
  addCompletedVisits: vi.fn((database: any, date: string) => addNativeCompletedVisits(database, date)),
});

run("Ava Ford one-time correction (invented copy)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["scheduling_teams", "cleaner_profiles"]) await pool.query(`DELETE FROM \`${table}\``);
    teamId = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team A", launch27TeamId: 990201 } as any))[0] as any).insertId);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Fictional Team A", launch27TeamId: 990201, isActive: 1 } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => vi.restoreAllMocks());

  it("puts the visit back on Dec 3 at 2:30 PM, restores the booking date, records it Completed like the team app; later visits untouched; sends nothing", async () => {
    const s = await situation();
    const untouched = await Promise.all([s.earlier, ...s.later].map(row));
    const d = deps();
    const outcome = await runAvaFordVisitCorrection(db, d, new Date("2026-12-11T15:00:00Z"));
    expect(outcome).toMatchObject({ status: "corrected", bookingId: s.b, jobId: s.moved, fieldJobs: 1, completedJobsAdded: 1 });
    expect(await row(s.moved)).toMatchObject({ jobDate: "2026-12-03", serviceDateTime: "2026-12-03T19:30:00.000Z", bookingStatus: "assigned", teamId });
    expect(await booking(s.b)).toMatchObject({ requestedLocalDate: "2026-12-03", requestedLocalTime: "14:30",
      requestedStartAt: Date.parse("2026-12-03T19:30:00.000Z"), status: "confirmed", recurrence: "weekly", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000 });
    expect(await Promise.all([s.earlier, ...s.later].map(row))).toEqual(untouched);
    expect(await db.select().from(cleanerPortalJobProgress)).toEqual([expect.objectContaining({ leadflowJobId: s.moved, cleanerProfileId: cleanerId, teamId: 990201, jobStatus: "completed" })]);
    // Completed Jobs list: one row for Dec 3, stored as already sent (no review text).
    expect(await db.select().from(completedJobs)).toEqual([expect.objectContaining({ jobDate: "2026-12-03", phone: "+13025550199", status: "SENT", reviewSkipped: 1 })]);
    // Field jobs: the Dec 9 row off and Dec 3 on (no new-assignment text), then Completed on the Dec 3 visit.
    expect(d.reconcileFieldJobs).toHaveBeenCalledWith(["2026-12-09", "2026-12-03"], "Ava Ford correction");
    expect(d.mirrorCompleted).toHaveBeenCalledWith(expect.objectContaining({ id: s.moved, bookingId: s.b, jobDate: "2026-12-03" }));
    // Activity: the explanation is on the booking.
    const notes = await db.select().from(opsChatMessages);
    expect(notes).toHaveLength(1);
    expect(JSON.parse(notes[0].metadata)).toMatchObject({ kind: "office_note", bookingId: s.b, text: AVA_FORD_CORRECTION_NOTE });
  });

  it("runs only once: on the next restart it changes nothing", async () => {
    const s = await situation();
    await runAvaFordVisitCorrection(db, deps());
    const after = await everything();
    const d = deps();
    expect(await runAvaFordVisitCorrection(db, d)).toEqual({ status: "skipped", reason: expect.stringContaining("already corrected or changed since") });
    expect(await everything()).toEqual(after);
    expect(d.reconcileFieldJobs).not.toHaveBeenCalled();
    expect(d.mirrorCompleted).not.toHaveBeenCalled();
    expect(await row(s.moved)).toMatchObject({ jobDate: "2026-12-03" });
  });

  it.each([
    ["the booking is no longer on Dec 9 12:30", { bookingDate: "2026-12-10" }, "not 2026-12-09 12:30"],
    ["two visits on Dec 9 at 12:30", { secondAtWrongTime: true }, "2 visits on 2026-12-09"],
    ["the visit was cancelled", { status: "cancelled" }, "is cancelled"],
    ["a visit already on Dec 3", { visitOnRightDate: true }, "already has a visit on 2026-12-03"],
  ])("changes nothing when %s", async (_label, options, reason) => {
    await situation(options);
    const before = await everything();
    const d = deps();
    expect(await runAvaFordVisitCorrection(db, d)).toEqual({ status: "skipped", reason: expect.stringContaining(reason) });
    expect(await everything()).toEqual(before);
    expect(d.reconcileFieldJobs).not.toHaveBeenCalled();
  });

  it("the startup step with the real helpers: the field jobs list has the visit on Dec 3 as Completed, nothing on Dec 9, and no text is sent", async () => {
    process.env.DATABASE_URL = url;
    network.calls.length = 0;
    const s = await situation();
    const { reconcileNativeFieldJobs } = await import("./nativeOperationsRefresh");
    await reconcileNativeFieldJobs(["2026-12-09"], "test: as the mistake left it");
    const outcome = await runAvaFordVisitCorrectionAtStartup();
    expect(outcome).toMatchObject({ status: "corrected", jobId: s.moved, completedJobsAdded: 1 });
    const field = await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -s.moved));
    expect(field.map((job: any) => [job.jobDate, job.jobStatus])).toEqual([["2026-12-03", "completed"]]);
    expect(await runAvaFordVisitCorrectionAtStartup()).toMatchObject({ status: "skipped" });
    expect(network.calls).toEqual([]);
  });

  it("the written undo (docs/claude/recovery/ava-ford-visit-correction/undo.sql) puts everything back as the mistake left it", async () => {
    const s = await situation();
    const visitsBefore = await db.select().from(leadflowJobs), bookingBefore = await booking(s.b);
    await runAvaFordVisitCorrection(db, deps());
    expect(await db.select().from(completedJobs)).toHaveLength(1);
    const { readFileSync } = await import("node:fs");
    const script = readFileSync(new URL("../docs/claude/recovery/ava-ford-visit-correction/undo.sql", import.meta.url), "utf8")
      .split("\n").filter(line => !line.trim().startsWith("--")).join("\n");
    const connection = await mysql.createConnection({ uri: url!, multipleStatements: true });
    try { await connection.query(script); } finally { await connection.end(); }
    const strip = (rows: any[]) => rows.map(({ updatedAt, ...rest }: any) => rest);
    expect(strip(await db.select().from(leadflowJobs))).toEqual(strip(visitsBefore));
    const { updatedAt: _a, ...bookingNow } = await booking(s.b), { updatedAt: _b, ...bookingThen } = bookingBefore;
    expect(bookingNow).toEqual(bookingThen);
    expect(await db.select().from(cleanerPortalJobProgress)).toEqual([]);
    expect(await db.select().from(completedJobs)).toEqual([]);
    expect(await db.select().from(cleanerJobs)).toEqual([]);
    // And the correction would act again (the guards see the mistake again).
    expect(await runAvaFordVisitCorrection(db, deps())).toMatchObject({ status: "corrected" });
  });

  it("changes nothing when the team app recorded progress on the visit since", async () => {
    const s = await situation();
    const now = new Date();
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: s.moved, cleanerProfileId: cleanerId, teamId: 990201, jobStatus: "on_the_way", createdAt: now, updatedAt: now } as any);
    const before = await everything();
    expect(await runAvaFordVisitCorrection(db, deps())).toEqual({ status: "skipped", reason: expect.stringContaining("progress") });
    expect(await everything()).toEqual(before);
  });
});
