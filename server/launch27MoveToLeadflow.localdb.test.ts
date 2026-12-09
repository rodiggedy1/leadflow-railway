// "Move to LeadFlow" on a Launch27 job (owner-approved 2026-12-09): migrate a customer from the Booking CRM (today's visit
// included unless started), add a leftover Launch27 job to an existing LeadFlow booking, delete a duplicate Launch27 copy,
// never touch a started or finished cleaning, and a deleted copy never comes back with Sync. Undo for both.
// Real local throwaway TiDB (127.0.0.1 only), real procedures, simulated Launch27 records (invented); every send is a recorder.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { bookings, cleanerPortalJobProgress, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], lateAssignment: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./fieldMgmtEngine", async importOriginal => ({ ...(await importOriginal<object>()),
  maybeTriggerLateAssignmentSms: async (...args: unknown[]) => { sent.lateAssignment.push(args); return { triggered: false, reason: "test" }; } }));
const fake = vi.hoisted(() => ({ byDate: new Map<string, unknown[]>() }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => { const rows = fake.byDate.get(date) ?? []; return { date, fetched: rows.length, bookings: rows }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, teamId = 0, annieBookingId = 0, annieNumber = "";
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time = "15:00") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
let nextId = 9_400_000;
const l27 = (date: string, o: Partial<Launch27Booking> = {}): Launch27Booking => ({ id: nextId++, phone: "+1 302 555 8101", firstName: "Annie", lastName: "Fict", fullName: "Annie Fict (fictional)",
  email: "annie@example.invalid", serviceDate: iso(date), frequency: "Weekly", address: "21 Fictional Lane, Testville, DE 19901", city: "", state: "", zip: "", totalRevenue: 160, baseRevenue: 160,
  bookingStatus: "assigned", completed: false, teams: [{ id: 880201, title: "L27 Team Move", share: 55, bgColor: "#888" }], serviceNames: ["3 bedrooms"], bedrooms: 3, bathrooms: 2, extras: [],
  customerNotes: "", staffNotes: "", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_FICTIONAL_MOVE", paymentBrand: "visa", paymentLast4: "4242", chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...o });
const addToDay = (booking: Launch27Booking, date: string) => fake.byDate.set(date, [...(fake.byDate.get(date) ?? []) as Launch27Booking[], booking]);
/** A Launch27 job already imported into LeadFlow (Day Board / Booking CRM), as the importer stores it. */
async function imported(booking: Launch27Booking, date: string, extra: Record<string, unknown> = {}) {
  const { launch27BookingToLeadflowJob } = await import("./leadflowJobsService");
  const { staffNotes: _notes, ...values } = launch27BookingToLeadflowJob(booking, date);
  await db.insert(leadflowJobs).values({ ...values, ...extra });
  const [row] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, booking.id));
  return row;
}
const api = async () => (await import("./launch27MigrationRouter")).launch27MigrationRouter.createCaller(ctx);
const jobOf = async (launch27BookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, launch27BookingId)))[0] ?? null;

run("Move to LeadFlow on a Launch27 job", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    const { ENV } = await import("./_core/env");
    (ENV as any).launch27BearerToken = "test-placeholder-not-a-key";
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "scheduling_teams", "cleaner_profiles",
      "cleaner_jobs", "completed_jobs", "completed_job_batches", "ops_chat_messages", "app_settings", "agents", "confirmation_calls", "schedule_assignments", "leadflow_launch27_visit_notes",
      "cleaner_portal_job_progress", "cleaner_portal_job_signoffs"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    teamId = Number((await db.insert(schedulingTeams).values({ name: "Team Move (fictional)", launch27TeamId: 880201 } as any))[0].insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 'test', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 'test', 'text')");
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate();
    // Annie: her weekly schedule was migrated earlier (Wednesday-ish rhythm from today+2).
    const A = [2, 9, 16].map(offset => l27(addDays(today, offset)));
    const M = await import("./launch27MigrationService");
    const window = M.migrationWindow({ days: 21 }, today);
    const entries = A.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
    const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
    const result = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", scheduleKeys: [preview.schedules[0].key], confirmDuplicates: [], actor: { agentId: 7, agentName: "Fictional Admin" } });
    expect(result.outcomes[0].result).toBe("migrated");
    annieBookingId = result.outcomes[0].bookingId!; annieNumber = result.outcomes[0].publicBookingNumber!;
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("Annie, choice 1: a leftover Launch27 job becomes an appointment of her LeadFlow booking (date, time, price, team kept); Sync never re-imports it; Undo puts it back", async () => {
    // A leftover Launch27 job (Launch27 still lists it as every 2 weeks, so the migrated-schedule match doesn't catch it).
    const date = addDays(today, 3);
    const leftover = l27(date, { frequency: "Every 2 weeks", totalRevenue: 185, serviceDate: iso(date, "11:30") });
    const row = await imported(leftover, date);
    const caller = await api();
    const state = await caller.moveState({ jobId: row.id });
    expect(state).toMatchObject({ blocked: null, canAddVisit: true, bookings: [{ id: annieBookingId, publicBookingNumber: annieNumber, migrated: true, visitOnDate: false }] });
    const result = await caller.moveVisit({ jobId: row.id, bookingId: annieBookingId });
    expect(result).toMatchObject({ jobId: row.id, publicBookingNumber: annieNumber, teamName: "Team Move (fictional)" });
    const after = await jobOf(leftover.id);
    expect(after).toMatchObject({ id: row.id, bookingId: annieBookingId, origin: "leadflow_recurrence", jobDate: date, serviceDateTime: row.serviceDateTime, jobTotalCents: 18500,
      teamId, teamName: "Team Move (fictional)", bookingStatus: "assigned" });
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, annieBookingId));
    expect(booking.manualAmountOverrides.visits).toContainEqual({ jobId: row.id, date, firstVisit: false, amountCents: 18500, protected: false });
    // The Booking CRM shows it as one of her appointments, at its own price.
    const appointments = await (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx).appointments({ bookingId: annieBookingId }) as any;
    expect(appointments.appointments.find((item: any) => item.jobId === row.id)).toMatchObject({ amountCents: 18500 });
    // Sync from Launch27 for that date: the job stays LeadFlow's and no second copy appears.
    fake.byDate.set(date, [leftover]);
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    await importLaunch27JobsForDate(date);
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, date))).toHaveLength(1);
    expect(await jobOf(leftover.id)).toMatchObject({ bookingId: annieBookingId, jobTotalCents: 18500 });
    // The completed-jobs and field-jobs syncs treat Launch27's record of it as LeadFlow's.
    const { migratedLaunch27CopyIds } = await import("./launch27MigrationRegistry");
    expect((await migratedLaunch27CopyIds(db, [leftover], date)).has(leftover.id)).toBe(true);
    // Undo: back to the Launch27 job it was, and its fixed price leaves the booking.
    const records = await caller.moveRecords();
    const record = records.find(item => item.kind === "moved" && item.date === date)!;
    expect(await caller.undoMove({ recordId: record.id })).toMatchObject({ result: "undone" });
    expect(await jobOf(leftover.id)).toMatchObject({ id: row.id, bookingId: null, origin: "launch27_import", jobTotalCents: 18500, teamId: 880201, customerName: row.customerName });
    const [restored] = await db.select().from(bookings).where(eq(bookings.id, annieBookingId));
    expect(restored.manualAmountOverrides.visits.some((visit: any) => visit.jobId === row.id)).toBe(false);
    expect((await migratedLaunch27CopyIds(db, [leftover], date)).has(leftover.id)).toBe(false);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("Annie, choice 2: adding a duplicate on a date her booking already has is refused; deleting the copy removes it, keeps a full copy, and Sync never brings it back; Put back restores it", async () => {
    const date = addDays(today, 9);                                  // Annie's booking has a visit that day
    const duplicate = l27(date, { frequency: "Every 2 weeks", serviceDate: iso(date, "09:00") });
    const row = await imported(duplicate, date);
    const caller = await api();
    const state = await caller.moveState({ jobId: row.id });
    expect(state.bookings).toEqual([expect.objectContaining({ id: annieBookingId, visitOnDate: true })]);
    await expect(caller.moveVisit({ jobId: row.id, bookingId: annieBookingId })).rejects.toThrow(/already has a visit on/);
    expect(await jobOf(duplicate.id)).toMatchObject({ bookingId: null, origin: "launch27_import" });     // unchanged
    expect(await caller.removeCopy({ jobId: row.id, confirmed: true })).toMatchObject({ jobId: row.id, date });
    expect(await jobOf(duplicate.id)).toBeNull();
    const [message] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "launch27_copy_removed"));
    expect(JSON.parse(message.metadata).row).toMatchObject({ id: row.id, launch27BookingId: duplicate.id, jobTotalCents: 16000, customerName: row.customerName });
    // Sync from Launch27 (Day Board import) and the Live Text Monitor never bring it back; the field/completed-job syncs skip it.
    fake.byDate.set(date, [duplicate]);
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    const imported1 = await importLaunch27JobsForDate(date);
    expect(imported1.created).toBe(0);
    expect(await jobOf(duplicate.id)).toBeNull();
    const { migratedLaunch27CopyIds } = await import("./launch27MigrationRegistry");
    expect((await migratedLaunch27CopyIds(db, [duplicate], date)).has(duplicate.id)).toBe(true);
    // Annie's own LeadFlow visit that day is untouched.
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, date))).filter((visit: any) => visit.bookingId === annieBookingId)).toHaveLength(1);
    // Put back: the same row returns exactly.
    const record = (await caller.moveRecords()).find(item => item.kind === "removed")!;
    expect(await caller.undoMove({ recordId: record.id })).toMatchObject({ result: "undone" });
    expect(await jobOf(duplicate.id)).toMatchObject({ id: row.id, bookingId: null, origin: "launch27_import", jobTotalCents: 16000, serviceDateTime: row.serviceDateTime });
    expect(await caller.undoMove({ recordId: record.id })).toMatchObject({ result: "already_undone" });
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("a customer not in LeadFlow yet is migrated from the drawer, today's not-yet-started visit included, with the migration page's own migration", async () => {
    const days = [0, 7, 14].map(offset => addDays(today, offset));
    const bea = days.map(date => l27(date, { phone: "+1 302 555 8102", fullName: "Bea Fict (fictional)", email: "bea@example.invalid", address: "22 Fictional Lane, Testville, DE 19901", totalRevenue: 140 }));
    bea.forEach((booking, index) => addToDay(booking, days[index]));
    const todayRow = await imported(bea[0], today);
    const caller = await api();
    expect(await caller.moveState({ jobId: todayRow.id })).toMatchObject({ blocked: null, bookings: [] });
    const preview = await caller.movePreview({ jobId: todayRow.id });
    expect(preview.schedule).toMatchObject({ status: "ready", firstVisit: { date: today, amountCents: 14000 } });
    expect(preview.schedule!.visits.map(visit => visit.date)).toEqual(days);
    const outcome = await caller.moveMigrate({ jobId: todayRow.id, scheduleKey: preview.schedule!.key });
    expect(outcome).toMatchObject({ result: "migrated", visitsConverted: 1, visitsCreated: 2 });
    // Today's job is the same row, now the booking's first appointment (history, photos and portal activity stay with it).
    expect(await jobOf(bea[0].id)).toMatchObject({ id: todayRow.id, bookingId: outcome!.bookingId, jobDate: today, jobTotalCents: 14000, teamId });
    // Nothing was sent to the team or the customer.
    expect(sent.sms).toEqual([]); expect(sent.lateAssignment).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("today's visit the team has started stays in Launch27; Move to LeadFlow moves the customer from the next visit", async () => {
    const days = [0, 7, 14].map(offset => addDays(today, offset));
    const cy = days.map(date => l27(date, { phone: "+1 302 555 8103", fullName: "Cy Fict (fictional)", email: "cy@example.invalid", address: "23 Fictional Lane, Testville, DE 19901" }));
    cy.forEach((booking, index) => addToDay(booking, days[index]));
    const started = await imported(cy[0], today);
    const now = new Date();
    await db.insert(cleanerPortalJobProgress).values({ leadflowJobId: started.id, cleanerProfileId: 1, teamId, jobStatus: "on_the_way", createdAt: now, updatedAt: now });
    const caller = await api();
    expect((await caller.moveState({ jobId: started.id })).blocked).toMatch(/already started/);
    await expect(caller.removeCopy({ jobId: started.id, confirmed: true })).rejects.toThrow(/already started/);
    // The migration page (window from today): Cy's schedule starts at the next visit; today's stays a Launch27 job.
    const page = await caller.preview({ days: 21 });
    const schedule = page.schedules.find(item => item.customerName.startsWith("Cy"))!;
    expect(schedule.visits.map(visit => visit.date)).toEqual(days.slice(1));
    // The migration page no longer lists Annie (already in LeadFlow) but still counts her.
    expect(page.totals.migrated).toBeGreaterThanOrEqual(1);
    // "Move to LeadFlow" on the started job isn't refused (owner, 2026-12-09: "just move it"): Cy's upcoming visits move;
    // the started visit stays exactly as it is.
    const preview = await caller.movePreview({ jobId: started.id });
    expect(preview.schedule!.visits.map(visit => visit.date)).toEqual(days.slice(1));
    const outcome = await caller.moveMigrate({ jobId: started.id, scheduleKey: preview.schedule!.key });
    expect(outcome).toMatchObject({ result: "migrated" });
    expect(await jobOf(cy[0].id)).toMatchObject({ id: started.id, bookingId: null, origin: "launch27_import" });
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("a finished cleaning is never moved or deleted", async () => {
    const dee = l27(today, { phone: "+1 302 555 8104", fullName: "Dee Fict (fictional)", address: "24 Fictional Lane", bookingStatus: "completed", completed: true });
    const finished = await imported(dee, today, { bookingStatus: "completed" });
    const caller = await api();
    expect((await caller.moveState({ jobId: finished.id })).blocked).toMatch(/finished/);
    await expect(caller.removeCopy({ jobId: finished.id, confirmed: true })).rejects.toThrow(/finished/);
    // Annie's leftover that was signed off by the team: same.
    const date = addDays(today, 4);
    const signedOff = await imported(l27(date, { frequency: "Every 2 weeks" }), date);
    const now = new Date();
    await pool.query("INSERT INTO cleaner_portal_job_signoffs (leadflowJobId, cleanerProfileId, teamId, signedOffAt, createdAt, updatedAt, customerNotHome) VALUES (?, 1, ?, ?, ?, ?, 0)", [signedOff.id, teamId, now, now, now]);
    await expect(caller.moveVisit({ jobId: signedOff.id, bookingId: annieBookingId })).rejects.toThrow(/finished/);
    await expect(caller.removeCopy({ jobId: signedOff.id, confirmed: true })).rejects.toThrow(/finished/);
    expect(await jobOf((signedOff as any).launch27BookingId)).toMatchObject({ id: signedOff.id, bookingId: null });
    // A past job stays as it is too.
    const past = await imported(l27(addDays(today, -3), { frequency: "Every 2 weeks" }), addDays(today, -3));
    expect((await caller.moveState({ jobId: past.id })).blocked).toMatch(/passed/);
    // "Move to LeadFlow" on it isn't refused: it reads the customer's upcoming visits (from today) and leaves the past job alone.
    const fromPast = await caller.movePreview({ jobId: past.id });
    expect(fromPast.schedule?.visits.every(visit => visit.date >= today) ?? true).toBe(true);
    expect(await jobOf((past as any).launch27BookingId)).toMatchObject({ id: past.id, bookingId: null });
    // Deleting a copy needs a LeadFlow booking for that customer (otherwise it isn't a copy).
    const lone = await imported(l27(addDays(today, 5), { phone: "+1 302 555 8105", fullName: "Eve Fict (fictional)", address: "25 Fictional Lane" }), addDays(today, 5));
    await expect(caller.removeCopy({ jobId: lone.id, confirmed: true })).rejects.toThrow(/no LeadFlow booking/);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });
});
