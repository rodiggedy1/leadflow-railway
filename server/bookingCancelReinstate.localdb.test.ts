// Booking CRM cancellation with confirmation, the Cancelled tab and reinstatement (owner-approved 2026-11-30), for an
// original LeadFlow booking AND a booking migrated from Launch27, through the real Booking CRM procedures. Real local
// throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, nothing sent or charged. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerJobs, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, team2 = 0, cleanerId = 0, seq = 0, phoneSeq = 700;
const L27_TEAM = { id: 880701, title: "L27 Cancel Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302558${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const api = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
type Kind = "native" | "migrated";
type Customer = { kind: Kind; b: number; visits: number[]; past: number; name: string; general: string };

/** Upcoming visits at +2, +9 and +16 days (weekly) and one completed visit last week. */
async function nativeCustomer(): Promise<Customer> {
  const n = ++seq, phone = newPhone(), time = "10:00", now = new Date(), name = `Nora Native${n}`, first = addDays(today(), 2);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-CNCL${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Cancel Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Cancel Team (fictional)", teamId: team,
    customerNotes: "Gate code on file", jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  const visits = [await visit(first, { nextOccurrenceCreatedAt: now }), await visit(addDays(first, 7), { nextOccurrenceCreatedAt: now }), await visit(addDays(first, 14))];
  const past = await visit(addDays(today(), -5), { bookingStatus: "completed", customerNotes: "Gate code on file\nLast week's own note" });
  return { kind: "native", b, visits, past, name: `${name} Fictional`, general: "Gate code on file" };
}

/** The same, migrated from Launch27 through the real migration (customer notes and imported staff notes kept). */
async function migratedCustomer(): Promise<Customer> {
  const n = ++seq, phone = newPhone(), name = `Molly Migrated${n}`;
  const M = await import("./launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_900_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: "molly@example.invalid",
    serviceDate: iso(addDays(today(), offset), "10:00"), frequency: "Weekly", address: `${n} Migrated Ave, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [L27_TEAM], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "Gate code on file", staffNotes: "Imported staff note: alarm panel left of door", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_fictional",
    paymentBrand: "visa", paymentLast4: "4242", chargesOnHoldCents: 0, chargesOutstandingCents: 0 }));
  const entries = rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
  const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
  const schedule = preview.schedules.find((row: any) => row.customerName === `${name} Fictional`)!;
  expect(schedule.status).toBe("ready");
  const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Jane Office (fictional)" }, scheduleKeys: [schedule.key], confirmDuplicates: [] });
  expect(out.outcomes[0].result).toBe("migrated");
  const b = out.outcomes[0].bookingId!;
  const visits = (await visitsOf(b)).map((row: any) => row.id);
  const [head] = await visitsOf(b);
  const past = Number(((await db.insert(leadflowJobs).values({ ...head, id: undefined, jobDate: addDays(today(), -5), serviceDateTime: iso(addDays(today(), -5), "10:00"),
    bookingStatus: "completed", launch27BookingId: null, customerNotes: "Gate code on file\nLast week's own note", origin: LEADFLOW_JOB_ORIGIN_RECURRENCE } as any))[0] as any).insertId);
  return { kind: "migrated", b, visits, past, name: `${name} Fictional`, general: (await bookingOf(b)).specialRequestNotes.join("\n") };
}
const both = async () => [await nativeCustomer(), await migratedCustomer()];
const portalWeek = async () => {
  const { signCleanerSession } = await import("./_core/cleanerAuth");
  const token = await signCleanerSession({ cleanerId, cleanerName: "Cancel Team (fictional)", cleanerPhone: "" });
  const { cleanerPortalReadOnlyRouter } = await import("./cleanerPortalReadOnlyRouter");
  return cleanerPortalReadOnlyRouter.createCaller({ req: { headers: { cookie: `cleaner_session_id=${token}` } }, res: {} } as any).getMyJobsWeek();
};

run("Booking CRM cancel with confirmation, Cancelled tab and reinstate (native and migrated bookings)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability", "agents", "cleaner_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Cancel Team (fictional)", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    team2 = Number(((await db.insert(schedulingTeams).values({ name: "Second Team (fictional)", launch27TeamId: 880702 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: "Second Team (fictional)", phone: "+13025550952", language: "en", isActive: 1, payPercent: "50", launch27TeamId: 880702 } as any);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Cancel Team (fictional)", phone: "+13025550951", language: "en", isActive: 1, payPercent: "50", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  const rowsById = async (b: number) => Object.fromEntries((await visitsOf(b)).map((row: any) => [row.id, row]));
  const statusOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0]?.bookingStatus;
  const seriesOf = async (b: number) => (await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, b)))[0]?.status;
  /** The Day Board / Field Management operations row of a visit (cleaner_jobs, bookingId = -visit id), if active. Booking CRM
   * saves refresh these rows in the background (owner, 2026-12-11), so this first waits for that refresh to finish. */
  const opsActive = async (jobId: number) => (await (await import("./bookingsRouter")).settleBookingRefreshesForTests(),
    await db.select().from(cleanerJobs).where(eq(cleanerJobs.bookingId, -jobId)))
    .filter((row: any) => !["cancelled", "canceled", "rescheduled"].includes(String(row.bookingStatus).toLowerCase())).length;
  const inPortal = async (jobId: number) => (await portalWeek()).some((job: any) => job.portalJobKey === `leadflow:${jobId}`);
  const cancelled = async () => (await (await api()).cancelledList()).items;
  /** The Day Board's sync of a date (fills the operations rows Field Management and reminders run from). */
  const feed = async (date: string) => (await import("./qualityRouter")).syncNativeVisitsIntoCleanerJobs(db, date,
    { runId: `test-${date}-${Math.random()}`, implementation: "nativeVisitChange", requestRouteOrRuntimeCaller: "runtime:test", authenticatedActorId: null, targetDate: date } as any);

  it("cancel THIS appointment only, including the booking's first one: only it changes; later appointments, the booking and its schedule stay exactly as they were; then reinstate it", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      await feed(addDays(today(), 2));
      expect(await opsActive(c.visits[0]), c.kind).toBe(1);
      const before = await rowsById(c.b), bookingBefore = await bookingOf(c.b), seriesBefore = await seriesOf(c.b);
      const preview = await bookingsApi.cancellationPreview({ bookingId: c.b, jobId: c.visits[0] });
      expect(preview, c.kind).toMatchObject({ customerName: c.name, recurring: true, appointment: { jobId: c.visits[0], date: addDays(today(), 2), time: "10:00", firstVisit: true } });
      expect(preview.laterCount, c.kind).toBeGreaterThanOrEqual(2);
      await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[0], scope: "visit", reason: "Customer away (test)" });
      const after = await rowsById(c.b);
      expect(after[c.visits[0]].bookingStatus, c.kind).toBe("cancelled");
      // Every other appointment is exactly as it was (dates, prices, frequency, notes, team, status).
      for (const id of Object.keys(before).map(Number).filter(id => id !== c.visits[0])) expect(after[id], `${c.kind} ${id}`).toEqual(before[id]);
      expect(Object.keys(after).length, c.kind).toBe(Object.keys(before).length);                 // nothing created
      const bookingAfter = await bookingOf(c.b);
      for (const key of ["status", "requestedLocalDate", "requestedLocalTime", "paymentStatus", "firstCleaningTotalCents", "futureVisitTotalCents", "recurrence", "priceSnapshot"])
        expect((bookingAfter as any)[key], `${c.kind} ${key}`).toEqual((bookingBefore as any)[key]);
      expect(await seriesOf(c.b), c.kind).toBe(seriesBefore);
      // Gone from the Day Board / Field Management rows and the team portal; listed in the Cancelled tab with reason, who and when.
      expect(await opsActive(c.visits[0]), c.kind).toBe(0);
      expect(await inPortal(c.visits[0]), c.kind).toBe(false);
      expect(await inPortal(c.visits[1]) || addDays(today(), 9) > addDays(today(), 7), c.kind).toBe(true);
      const item = (await cancelled()).find((row: any) => row.jobId === c.visits[0]);
      expect(item, c.kind).toMatchObject({ type: "appointment", customerName: c.name, date: addDays(today(), 2), time: "10:00", reason: "Customer away (test)", by: "Jane Office (fictional)", migrated: c.kind === "migrated" });
      const history = (await bookingsApi.appointments({ bookingId: c.b })).appointments.find((row: any) => row.jobId === c.visits[0])!;
      expect(history.state, c.kind).toBe("cancelled");
      expect(history.changes.map((change: any) => change.label), c.kind).toContain("Cancelled (this appointment): Customer away (test)");
      // Reinstate: the same record comes back (no copy), on the Day Board rows and in the portal again.
      const re = await bookingsApi.reinstatePreview({ bookingId: c.b, jobId: c.visits[0] });
      expect(re, c.kind).toMatchObject({ mode: "appointment", appointments: [{ jobId: c.visits[0] }], date: addDays(today(), 2), time: "10:00" });
      await bookingsApi.reinstate({ bookingId: c.b, mode: "appointment", jobIds: [c.visits[0]], date: re.date, time: re.time!, teamId: null, reason: null });
      const back = await rowsById(c.b);
      expect(Object.keys(back).length, c.kind).toBe(Object.keys(before).length);
      expect({ ...back[c.visits[0]], updatedAt: null }, c.kind).toEqual({ ...before[c.visits[0]], updatedAt: null });
      expect(await opsActive(c.visits[0]), c.kind).toBe(1);
      expect(await inPortal(c.visits[0]), c.kind).toBe(true);
      expect((await cancelled()).some((row: any) => row.jobId === c.visits[0]), c.kind).toBe(false);
      expect((await bookingsApi.appointments({ bookingId: c.b })).appointments.find((row: any) => row.jobId === c.visits[0])!.changes.map((change: any) => change.label), c.kind).toContain("Reinstated");
    }
    expect(network.calls).toEqual([]);
  });

  it("cancel THIS AND ALL FUTURE appointments: earlier upcoming and past completed appointments untouched; no new appointments; reinstating restores only what that cancellation took (never an earlier separate cancellation)", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      // An unrelated earlier cancellation of one appointment.
      await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[2], scope: "visit", reason: "Holiday (test)" });
      await feed(addDays(today(), 9));
      const middle = await rowsById(c.b);
      const pastBefore = middle[c.past];
      const statusBefore = (await bookingOf(c.b)).status;
      await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[1], scope: "future", reason: "Moving away (test)" });
      const after = await rowsById(c.b);
      expect(after[c.visits[0]], c.kind).toEqual(middle[c.visits[0]]);                     // earlier upcoming appointment untouched
      expect(after[c.past], c.kind).toEqual(pastBefore);                                   // completed: untouched
      const later = Object.values(after).filter((row: any) => row.jobDate >= addDays(today(), 9));
      expect(later.every((row: any) => row.bookingStatus === "cancelled"), c.kind).toBe(true);
      expect(await seriesOf(c.b), c.kind).toBe("cancelled");
      expect((await bookingOf(c.b)).status, c.kind).toBe(statusBefore);                    // still has its earlier appointment
      // The schedule makes no new appointments while cancelled.
      const { extendBookingHorizon } = await import("./nativeRecurrenceHorizon");
      const horizon = await db.transaction((tx: any) => extendBookingHorizon(tx, c.b, today(), addDays(today(), 90)));
      expect(horizon.created, c.kind).toEqual([]);
      const items = await cancelled();
      expect(items.find((row: any) => row.bookingId === c.b && row.type === "recurring_schedule"), c.kind).toMatchObject({ reason: "Moving away (test)", by: "Jane Office (fictional)", date: addDays(today(), 9) });
      expect(items.find((row: any) => row.jobId === c.visits[2]), c.kind).toMatchObject({ type: "appointment", reason: "Holiday (test)" });
      // Reinstate the schedule: exactly the appointments that cancellation took; the earlier separate one stays cancelled.
      const re = await bookingsApi.reinstatePreview({ bookingId: c.b, jobId: c.visits[1] });
      expect(re.mode, c.kind).toBe("schedule");
      expect(re.appointments.map((row: any) => row.jobId), c.kind).not.toContain(c.visits[2]);
      expect(re.appointments.map((row: any) => row.jobId), c.kind).toContain(c.visits[1]);
      await bookingsApi.reinstate({ bookingId: c.b, mode: "schedule", jobIds: re.appointments.map((row: any) => row.jobId), date: re.date, time: re.time!, teamId: null, reason: null });
      const back = await rowsById(c.b);
      expect(back[c.visits[2]].bookingStatus, c.kind).toBe("cancelled");
      for (const row of re.appointments) expect(back[row.jobId].bookingStatus, c.kind).toBe("assigned");
      expect(back[c.past], c.kind).toEqual(pastBefore);
      expect(await seriesOf(c.b), c.kind).toBe("intent_pending");
      expect(Object.keys(back).length, c.kind).toBe(Object.keys(after).length);            // no copies
      const dates = Object.values(back).filter((row: any) => row.bookingStatus === "assigned").map((row: any) => row.jobDate);
      expect(new Set(dates).size, c.kind).toBe(dates.length);                              // one active appointment per date
      expect(await opsActive(c.visits[1]), c.kind).toBe(1);
      // The schedule carries on again.
      const resumed = await db.transaction((tx: any) => extendBookingHorizon(tx, c.b, today(), addDays(today(), 120)));
      expect(resumed.stopped === null || !/ended|cancelled/.test(resumed.stopped), `${c.kind} ${resumed.stopped}`).toBe(true);
    }
    expect(network.calls).toEqual([]);
  });

  it("cancelling from the first appointment cancels the booking (past completed kept); reinstate brings back the booking; a reinstated date that already has an appointment is refused", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      const pastBefore = (await rowsById(c.b))[c.past], statusBefore = (await bookingOf(c.b)).status;
      await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[0], scope: "future", reason: null });
      expect((await bookingOf(c.b)).status, c.kind).toBe("cancelled");
      expect((await rowsById(c.b))[c.past], c.kind).toEqual(pastBefore);
      expect((await cancelled()).find((row: any) => row.bookingId === c.b)?.type, c.kind).toBe("recurring_schedule");
      const re = await bookingsApi.reinstatePreview({ bookingId: c.b, jobId: null });
      // Moving the first restored appointment onto another restored appointment's date is refused, nothing changes.
      await expect(bookingsApi.reinstate({ bookingId: c.b, mode: "schedule", jobIds: re.appointments.map((row: any) => row.jobId), date: re.appointments[1].date, time: "10:00", teamId: null, reason: null }), c.kind)
        .rejects.toMatchObject({ code: "CONFLICT" });
      expect((await bookingOf(c.b)).status, c.kind).toBe("cancelled");
      await bookingsApi.reinstate({ bookingId: c.b, mode: "schedule", jobIds: re.appointments.map((row: any) => row.jobId), date: re.date, time: re.time!, teamId: null, reason: "Customer came back (test)" });
      expect((await bookingOf(c.b)).status, c.kind).toBe(statusBefore);                    // back to what it was
      expect(await statusOf(c.visits[0]), c.kind).toBe("assigned");
      expect((await rowsById(c.b))[c.past], c.kind).toEqual(pastBefore);
      expect((await cancelled()).some((row: any) => row.bookingId === c.b), c.kind).toBe(false);
    }
  });

  it("one-time booking: cancel, then reinstate on a new date with another team (same record, booking's team updated); the payment is only flagged", async () => {
    const bookingsApi = await api();
    const c = await nativeCustomer();
    await db.update(bookings).set({ recurrence: "one-time", paymentStatus: "authorized" }).where(eq(bookings.id, c.b));
    await pool.query("DELETE FROM leadflow_jobs WHERE bookingId = ? AND id NOT IN (?)", [c.b, c.visits[0]]);
    await db.update(leadflowJobs).set({ frequency: "One Time" }).where(eq(leadflowJobs.id, c.visits[0]));
    const bookingBefore = await bookingOf(c.b);
    const preview = await bookingsApi.cancellationPreview({ bookingId: c.b, jobId: null });
    expect(preview.recurring).toBe(false);
    expect(preview.paymentAttention.future.join(" ")).toContain("authorized");
    const result = await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[0], scope: "future", reason: "Changed plans (test)" });
    expect(result.record.kind).toBe("cancel_booking");
    expect(result.record.paymentAttention.join(" ")).toContain("authorized");
    expect((await bookingOf(c.b)).status).toBe("cancelled");
    expect((await bookingOf(c.b)).paymentStatus).toBe("authorized");                       // nothing charged, refunded or released
    expect((await cancelled()).find((row: any) => row.bookingId === c.b)).toMatchObject({ type: "one_time_booking", reason: "Changed plans (test)", paymentAttention: [expect.stringContaining("authorized")] });
    const re = await bookingsApi.reinstatePreview({ bookingId: c.b, jobId: c.visits[0] });
    expect(re.mode).toBe("schedule");
    const newDate = addDays(today(), 5);
    await bookingsApi.reinstate({ bookingId: c.b, mode: "schedule", jobIds: [c.visits[0]], date: newDate, time: "13:30", teamId: team2, reason: null });
    const visits = await visitsOf(c.b);
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ id: c.visits[0], jobDate: newDate, bookingStatus: "assigned", teamId: team2, teamName: "Second Team (fictional)", jobTotalCents: 18000, customerNotes: "Gate code on file" });
    expect(visits[0].serviceDateTime).toBe(iso(newDate, "13:30"));
    const after = await bookingOf(c.b);
    expect(after.status).toBe(bookingBefore.status);
    expect(after.paymentStatus).toBe("authorized");
    const [assignment] = await db.select().from(bookingAssignments).where(and(eq(bookingAssignments.bookingId, c.b), eq(bookingAssignments.status, "assigned")));
    expect(assignment.teamId).toBe(team2);
    await feed(newDate);                                                                     // that date's Day Board sync builds it
    expect(await opsActive(c.visits[0])).toBe(1);
  });

  it("cancelled before this release (old Cancel button): reinstating offers its future cancelled appointments except recorded skips; a booking without appointments simply becomes active again", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      await bookingsApi.skipAppointment({ bookingId: c.b, jobId: c.visits[1] });           // the existing Skip button (now recorded)
      expect((await cancelled()).find((row: any) => row.jobId === c.visits[1]), c.kind).toMatchObject({ type: "skipped_appointment", by: "Jane Office (fictional)" });
      const statusBefore = (await bookingOf(c.b)).status;
      await bookingsApi.cancel({ id: c.b });                                                 // the old whole-booking cancel (unchanged)
      const re = await bookingsApi.reinstatePreview({ bookingId: c.b, jobId: null });
      expect(re, c.kind).toMatchObject({ mode: "schedule", recorded: false });
      const ids = re.appointments.map((row: any) => row.jobId);
      expect(ids, c.kind).toContain(c.visits[0]);
      expect(ids, c.kind).not.toContain(c.visits[1]);                                       // the earlier skip stays skipped
      expect(ids, c.kind).not.toContain(c.past);                                            // nothing in the past
      await bookingsApi.reinstate({ bookingId: c.b, mode: "schedule", jobIds: ids, date: re.date, time: re.time!, teamId: null, reason: null });
      expect(await statusOf(c.visits[1]), c.kind).toBe("cancelled");
      expect(await statusOf(c.visits[0]), c.kind).toBe("assigned");
      expect((await bookingOf(c.b)).status, c.kind).toBe(statusBefore === "needs_attention" ? "confirmed" : statusBefore);
    }
    // A booking that never had an appointment (still waiting for a team).
    const bookingsApi = await api();
    const c = await nativeCustomer();
    await pool.query("DELETE FROM leadflow_jobs WHERE bookingId = ?", [c.b]);
    await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: null, scope: "future", reason: null });
    expect((await bookingOf(c.b)).status).toBe("cancelled");
    const re = await bookingsApi.reinstatePreview({ bookingId: c.b, jobId: null });
    await bookingsApi.reinstate({ bookingId: c.b, mode: "schedule", jobIds: [], date: re.date, time: re.time!, teamId: null, reason: null });
    expect((await bookingOf(c.b)).status).toBe("confirmed");
    expect(await visitsOf(c.b)).toEqual([]);
  });

  it("a monthly booking with no appointment record yet (needs attention, no team): the popup offers the scope; 'this appointment only' keeps the schedule going; reschedule moves only the date", async () => {
    const bookingsApi = await api();
    const c = await nativeCustomer();
    await db.update(bookings).set({ recurrence: "monthly", status: "needs_attention", assignmentStatus: "unassigned" }).where(eq(bookings.id, c.b));
    await pool.query("DELETE FROM leadflow_jobs WHERE bookingId = ?", [c.b]);
    await pool.query("DELETE FROM booking_assignments WHERE bookingId = ?", [c.b]);
    const bookingBefore = await bookingOf(c.b);
    const preview = await bookingsApi.cancellationPreview({ bookingId: c.b, jobId: null });
    expect(preview).toMatchObject({ recurring: true, notYetScheduled: true, appointment: { jobId: null, date: bookingBefore.requestedLocalDate, time: "10:00", firstVisit: true } });
    const { nextRecurringBusinessDate } = await import("./leadflowJobsService");
    const next = nextRecurringBusinessDate(bookingBefore.requestedLocalDate, "Monthly")!;
    expect(preview.scheduleNext).toBe(next);
    // This appointment only: the first is recorded cancelled; the schedule continues with the next monthly appointment.
    const result = await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: null, scope: "visit", reason: "Customer unavailable (test)" });
    expect(result.nextVisit?.date).toBe(next);
    let rows = await visitsOf(c.b);
    expect(rows.map((row: any) => [row.jobDate, row.bookingStatus])).toEqual([[bookingBefore.requestedLocalDate, "cancelled"], [next, "unassigned"]]);
    expect(rows[1]).toMatchObject({ jobTotalCents: 18000, frequency: "Monthly", customerNotes: "Gate code on file", serviceDateTime: iso(next, "10:00") });
    const after = await bookingOf(c.b);
    for (const key of ["status", "requestedLocalDate", "requestedLocalTime", "paymentStatus", "firstCleaningTotalCents", "futureVisitTotalCents", "recurrence"])
      expect((after as any)[key], key).toEqual((bookingBefore as any)[key]);
    expect(await seriesOf(c.b)).toBe("intent_pending");
    expect((await cancelled()).find((row: any) => row.bookingId === c.b)).toMatchObject({ type: "appointment", date: bookingBefore.requestedLocalDate, reason: "Customer unavailable (test)" });
    // Assigning a team later: the next appointment gets the team; the cancelled first one stays cancelled; nothing added.
    await bookingsApi.assignTeam({ bookingId: c.b, teamId: team });
    rows = await visitsOf(c.b);
    expect(rows.map((row: any) => [row.jobDate, row.bookingStatus, row.teamId])).toEqual([[bookingBefore.requestedLocalDate, "cancelled", null], [next, "assigned", team]]);
    // The schedule carries on from the next appointment.
    const { extendBookingHorizon } = await import("./nativeRecurrenceHorizon");
    const horizon = await db.transaction((tx: any) => extendBookingHorizon(tx, c.b, today(), addDays(today(), 75)));
    expect(horizon.stopped === null || !/ended|no visit/.test(horizon.stopped), String(horizon.stopped)).toBe(true);
    // And the first appointment can be reinstated (the same record).
    await bookingsApi.reinstate({ bookingId: c.b, mode: "appointment", jobIds: [rows[0].id], date: bookingBefore.requestedLocalDate, time: "10:00", teamId: null, reason: null });
    expect(await statusOf(rows[0].id)).toBe("unassigned");
    // A second monthly booking without a record: "Reschedule this appointment" moves only the booking's date and time.
    const d = await nativeCustomer();
    await db.update(bookings).set({ recurrence: "monthly", status: "needs_attention", assignmentStatus: "unassigned" }).where(eq(bookings.id, d.b));
    await pool.query("DELETE FROM leadflow_jobs WHERE bookingId = ?", [d.b]);
    await pool.query("DELETE FROM booking_assignments WHERE bookingId = ?", [d.b]);
    await bookingsApi.updateDetails({ bookingId: d.b, requestedLocalDate: addDays(today(), 6), requestedLocalTime: "14:30", rescheduleMode: "visit" } as any);
    const moved = await bookingOf(d.b);
    expect([moved.requestedLocalDate, moved.requestedLocalTime, moved.status, moved.recurrence]).toEqual([addDays(today(), 6), "14:30", "needs_attention", "monthly"]);
    expect(network.calls).toEqual([]);
  });

  it("refuses: cancelling a completed appointment, reinstating an appointment that is not cancelled, and reinstating onto a date that already has one", async () => {
    const bookingsApi = await api();
    const c = await nativeCustomer();
    await expect(bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.past, scope: "visit", reason: null })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bookingsApi.reinstate({ bookingId: c.b, mode: "appointment", jobIds: [c.visits[0]], date: addDays(today(), 2), time: "10:00", teamId: null, reason: null }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[1], scope: "visit", reason: null });
    await expect(bookingsApi.reinstate({ bookingId: c.b, mode: "appointment", jobIds: [c.visits[1]], date: addDays(today(), 2), time: "10:00", teamId: null, reason: null }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(await statusOf(c.visits[1])).toBe("cancelled");
  });
});
