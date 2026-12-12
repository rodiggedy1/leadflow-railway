// Booking CRM notes (owner-approved 2026-11-30): general cleaning instructions, instructions for one appointment and
// private office notes, for an original LeadFlow booking AND a booking migrated from Launch27, through the real Booking CRM
// procedures. Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, nothing sent. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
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
let pool: mysql.Pool, db: any, team = 0, team2 = 0, cleanerId = 0, seq = 0, phoneSeq = 500;
const L27_TEAM = { id: 880601, title: "L27 Notes Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302557${String(++phoneSeq).padStart(4, "0")}`;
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
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-NOTE${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Notes Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Notes Team (fictional)", teamId: team,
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
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_800_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: "molly@example.invalid",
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
  const token = await signCleanerSession({ cleanerId, cleanerName: "Notes Team (fictional)", cleanerPhone: "" });
  const { cleanerPortalReadOnlyRouter } = await import("./cleanerPortalReadOnlyRouter");
  return cleanerPortalReadOnlyRouter.createCaller({ req: { headers: { cookie: `cleaner_session_id=${token}` } }, res: {} } as any).getMyJobsWeek();
};

run("Booking CRM notes: general instructions, one appointment's instructions, office notes (native and migrated bookings)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability", "agents", "cleaner_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Notes Team (fictional)", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    team2 = Number(((await db.insert(schedulingTeams).values({ name: "Second Team (fictional)" } as any))[0] as any).insertId);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Notes Team (fictional)", phone: "+13025550941", language: "en", isActive: 1, payPercent: "50", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("existing notes are shown as they are (customer's booking notes, imported Launch27 staff notes); nothing is changed by opening them", async () => {
    const [native, migrated] = await both();
    const bookingsApi = await api();
    const before = JSON.stringify([...await visitsOf(native.b), ...await visitsOf(migrated.b)]);
    const n = await bookingsApi.notes({ bookingId: native.b });
    expect(n.general).toEqual({ text: "Gate code on file", updatedBy: null, updatedAt: null });
    expect(n.office).toEqual([]);
    const m = await bookingsApi.notes({ bookingId: migrated.b });
    expect(m.general.text).toBeNull();                                          // Launch27's customer notes are the customer's booking notes
    expect(m.customerNotes).toEqual(["Gate code on file"]);
    expect(m.launch27StaffNotes).toBe("Imported staff note: alarm panel left of door");
    expect(JSON.stringify([...await visitsOf(native.b), ...await visitsOf(migrated.b)])).toBe(before);
  });

  it("general instructions: saved on their own, onto every upcoming appointment, keeping each appointment's own instructions; past ones unchanged; works when the first visit was moved", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      // An appointment-only instruction (staff, recorded) on visit 2, and a line added on the Day Board on visit 3.
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[1], text: "Bring the ladder" });
      const [v3] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.visits[2]));
      await db.update(leadflowJobs).set({ customerNotes: `${v3.customerNotes}\nKey under the mat (Day Board)` }).where(eq(leadflowJobs.id, c.visits[2]));
      // The booking's first visit was moved a day later (this used to make every booking save fail).
      const moved = addDays(today(), 3);
      await db.update(leadflowJobs).set({ jobDate: moved, serviceDateTime: iso(moved, "10:00") }).where(eq(leadflowJobs.id, c.visits[0]));
      const pastBefore = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.past)))[0];
      const bookingBefore = await bookingOf(c.b);
      const expected = (await bookingsApi.notes({ bookingId: c.b })).general.text;
      const result = await bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "Use the side door. No bleach.", expectedText: expected });
      const upcoming = (await visitsOf(c.b)).filter((row: any) => row.jobDate >= today() && row.bookingStatus === "assigned").length;
      expect(upcoming, c.kind).toBeGreaterThanOrEqual(3);
      expect(result, c.kind).toMatchObject({ changed: true, updatedVisits: upcoming, by: { name: "Jane Office (fictional)" } });
      const general = [c.kind === "migrated" ? "Gate code on file" : "", "Use the side door. No bleach."].filter(Boolean).join("\n");
      const notes = Object.fromEntries((await visitsOf(c.b)).map((row: any) => [row.id, row.customerNotes]));
      expect(notes[c.visits[0]], c.kind).toBe(general);
      expect(notes[c.visits[1]], c.kind).toBe(`${general}\nBring the ladder`);
      expect(notes[c.visits[2]], c.kind).toBe(`${general}\nKey under the mat (Day Board)`);
      expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.past)))[0], c.kind).toEqual(pastBefore);   // past appointment untouched
      const after = await bookingOf(c.b);
      expect(after.companyNotes, c.kind).toBe("Use the side door. No bleach.");
      // Only the notes changed on the booking: price, extras, schedule and customer's own notes are as they were.
      for (const key of ["firstCleaningTotalCents", "futureVisitTotalCents", "extras", "requestedLocalDate", "requestedLocalTime", "recurrence", "specialRequestNotes", "priceSnapshot", "status", "paymentStatus"])
        expect((after as any)[key], `${c.kind} ${key}`).toEqual((bookingBefore as any)[key]);
      const shown = await bookingsApi.notes({ bookingId: c.b });
      expect(shown.general, c.kind).toMatchObject({ text: "Use the side door. No bleach.", updatedBy: "Jane Office (fictional)" });
      expect(typeof shown.general.updatedAt).toBe("number");
      // Someone else saved meanwhile: a save based on the old text is refused, nothing is overwritten.
      await expect(bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "Stale edit", expectedText: expected }), c.kind).rejects.toMatchObject({ code: "CONFLICT" });
      expect((await bookingOf(c.b)).companyNotes, c.kind).toBe("Use the side door. No bleach.");
      // Clearing them keeps the customer's notes and each appointment's own instructions.
      await bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "", expectedText: "Use the side door. No bleach." });
      const cleared = Object.fromEntries((await visitsOf(c.b)).map((row: any) => [row.id, row.customerNotes]));
      const base = c.kind === "migrated" ? "Gate code on file" : null;
      expect(cleared[c.visits[0]], c.kind).toBe(base);
      expect(cleared[c.visits[1]], c.kind).toBe([base, "Bring the ladder"].filter(Boolean).join("\n"));
    }
    expect(network.calls).toEqual([]);
  });

  it("instructions for one appointment: only that appointment; recorded with who and when; shown in the CRM appointment history and the team portal; past, started and other bookings' appointments refused", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      const before = Object.fromEntries((await visitsOf(c.b)).map((row: any) => [row.id, row.customerNotes]));
      const added = await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[0], text: "Please also clean inside the oven" });
      expect(added, c.kind).toMatchObject({ jobId: c.visits[0], text: "Please also clean inside the oven", by: { name: "Jane Office (fictional)" } });
      const after = Object.fromEntries((await visitsOf(c.b)).map((row: any) => [row.id, row.customerNotes]));
      expect(after[c.visits[0]], c.kind).toBe(`${before[c.visits[0]]}\nPlease also clean inside the oven`);
      for (const id of [c.visits[1], c.visits[2], c.past]) expect(after[id], c.kind).toBe(before[id]);
      const shown = await bookingsApi.notes({ bookingId: c.b });
      expect(shown.appointments[0], c.kind).toMatchObject({ jobId: c.visits[0], text: "Please also clean inside the oven", by: "Jane Office (fictional)", source: "staff" });
      const appointment = (await bookingsApi.appointments({ bookingId: c.b })).appointments.find((row: any) => row.jobId === c.visits[0])!;
      expect(appointment.changes.map((change: any) => [change.label, change.by]), c.kind).toContainEqual(["Instructions added: Please also clean inside the oven", "Jane Office (fictional)"]);
      const job = (await portalWeek()).find((row: any) => row.portalJobKey === `leadflow:${c.visits[0]}`);
      expect(job?.customerNotes, c.kind).toBe(`${c.general}\nPlease also clean inside the oven`);
      // Refused: a past appointment and another booking's appointment. Allowed (owner): an appointment the cleaners started.
      await expect(bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.past, text: "x" }), c.kind).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const other = (await nativeCustomer()).visits[1];
      await expect(bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: other, text: "x" }), c.kind).rejects.toMatchObject({ code: "NOT_FOUND" });
      await pool.query("INSERT INTO cleaner_portal_job_progress (leadflowJobId, cleanerProfileId, teamId, jobStatus, startedAt, createdAt, updatedAt) VALUES (?, ?, ?, 'in_progress', NOW(), NOW(), NOW())", [c.visits[1], cleanerId, team]);
      await expect(bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[1], text: "Started visit note" }), c.kind).resolves.toMatchObject({ jobId: c.visits[1] });
    }
    expect(network.calls).toEqual([]);
  });

  it("a price/extras save and a team change keep each appointment's own instructions (they used to be erased)", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[1], text: "Bring the ladder" });
      const [v3] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.visits[2]));
      await db.update(leadflowJobs).set({ customerNotes: `${v3.customerNotes}\nKey under the mat (Day Board)` }).where(eq(leadflowJobs.id, c.visits[2]));
      const pastBefore = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.past)))[0];
      // "Save booking updates" (price only; the notes are not part of it any more). A recurring booking's extras change on
      // an opened appointment (owner, 2026-12-07), here this and future appointments.
      await bookingsApi.updateDetails({ bookingId: c.b, firstCleaningTotalCents: 23500 } as any);
      await expect(bookingsApi.updateDetails({ bookingId: c.b, extras: [{ id: "inside-fridge", quantity: 1 }] } as any)).rejects.toThrow(/Choose the appointment to change/);
      await bookingsApi.updateAppointmentExtras({ bookingId: c.b, jobId: c.visits[1], previous: [], extras: [{ id: "inside-fridge", quantity: 1 }], scope: "future" });
      let notes = Object.fromEntries((await visitsOf(c.b)).map((row: any) => [row.id, row.customerNotes]));
      expect(notes[c.visits[1]], c.kind).toBe(`${c.general}\nBring the ladder`);
      expect(notes[c.visits[2]], c.kind).toBe(`${c.general}\nKey under the mat (Day Board)`);
      expect((await bookingOf(c.b)).companyNotes, c.kind).toBe(c.kind === "native" ? "Gate code on file" : null);   // notes untouched by the price save
      await bookingsApi.assignTeam({ bookingId: c.b, teamId: team2 });
      notes = Object.fromEntries((await visitsOf(c.b)).map((row: any) => [row.id, row.customerNotes]));
      expect(notes[c.visits[1]], c.kind).toBe(`${c.general}\nBring the ladder`);
      expect(notes[c.visits[2]], c.kind).toBe(`${c.general}\nKey under the mat (Day Board)`);
      expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.past)))[0], c.kind).toEqual(pastBefore);
    }
    expect(network.calls).toEqual([]);
  });

  it("the appointment picker lists every upcoming visit with its date and time (original and migrated); none once there are none", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      const notes = await bookingsApi.notes({ bookingId: c.b });
      const expected = (await visitsOf(c.b)).filter((row: any) => row.jobDate >= today() && row.bookingStatus === "assigned").map((row: any) => row.id);
      expect(expected.length, c.kind).toBeGreaterThanOrEqual(3);
      expect(notes.upcoming.map((visit: any) => visit.jobId), c.kind).toEqual(expected);
      expect(notes.upcoming[0], c.kind).toMatchObject({ jobId: c.visits[0], date: addDays(today(), 2), time: "10:00" });
      // The same list as the Appointments section (never the completed past visit).
      const shownUpcoming = (await bookingsApi.appointments({ bookingId: c.b })).appointments.filter((row: any) => row.state === "scheduled").map((row: any) => row.jobId);
      expect(notes.upcoming.map((visit: any) => visit.jobId), c.kind).toEqual(shownUpcoming);
      expect(notes.upcoming.map((visit: any) => visit.jobId), c.kind).not.toContain(c.past);
      // An appointment note carries its appointment's date and time.
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[1], text: "Picker test note" });
      expect((await bookingsApi.notes({ bookingId: c.b })).appointments[0], c.kind).toMatchObject({ jobId: c.visits[1], jobDate: addDays(today(), 9), jobTime: "10:00" });
      // Same day, any status (owner): a visit today that is already marked completed can still take a note.
      const sameDay = (await visitsOf(c.b)).find((row: any) => row.id === c.visits[0]);
      await db.update(leadflowJobs).set({ jobDate: today(), serviceDateTime: iso(today(), "08:00"), bookingStatus: "completed" }).where(eq(leadflowJobs.id, c.visits[0]));
      expect((await bookingsApi.notes({ bookingId: c.b })).upcoming.map((visit: any) => visit.jobId), c.kind).toContain(c.visits[0]);
      await expect(bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[0], text: "Same-day note" }), c.kind).resolves.toMatchObject({ jobId: c.visits[0], jobDate: today() });
      await db.update(leadflowJobs).set({ jobDate: sameDay.jobDate, serviceDateTime: sameDay.serviceDateTime, bookingStatus: sameDay.bookingStatus }).where(eq(leadflowJobs.id, c.visits[0]));
      // All upcoming visits cancelled: nothing to pick.
      await pool.query("UPDATE leadflow_jobs SET bookingStatus = 'cancelled' WHERE bookingId = ? AND jobDate >= ?", [c.b, today()]);
      expect((await bookingsApi.notes({ bookingId: c.b })).upcoming, c.kind).toEqual([]);
    }
  });

  it("general note 'add a line' adds to the current instructions and can never overwrite them (even if someone saved meanwhile)", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      const start = (await bookingsApi.notes({ bookingId: c.b })).general.text;
      await bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "Line from Jane", expectedText: null, append: true });
      // A second person adds a line from an older screen (expectedText is stale): still only added, nothing lost.
      await bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "Line from Sam", expectedText: "stale", append: true });
      const general = [start, "Line from Jane", "Line from Sam"].filter(Boolean).join("\n");
      expect((await bookingOf(c.b)).companyNotes, c.kind).toBe(general);
      const visit = (await visitsOf(c.b)).find((row: any) => row.id === c.visits[0]);
      expect(visit.customerNotes, c.kind).toBe([c.kind === "migrated" ? "Gate code on file" : "", general].filter(Boolean).join("\n"));
      await expect(bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "  ", expectedText: null, append: true }), c.kind).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("office notes: staff only, added (never overwritten) with who and when; never in any cleaner or customer data", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      const secret = `Office only ${c.kind}: customer disputes every invoice`;
      await bookingsApi.addOfficeNote({ bookingId: c.b, text: secret });
      await bookingsApi.addOfficeNote({ bookingId: c.b, text: `${secret} (second note)` });
      const shown = await bookingsApi.notes({ bookingId: c.b });
      expect(shown.office.map((note: any) => [note.text, note.by]), c.kind).toEqual([[`${secret} (second note)`, "Jane Office (fictional)"], [secret, "Jane Office (fictional)"]]);
      // Nowhere a cleaner or customer response reads from: the visits, the booking, the operations rows, the team portal.
      const [[visitHits]] = await pool.query("SELECT COUNT(*) AS n FROM leadflow_jobs WHERE customerNotes LIKE ?", [`%${secret}%`]) as any;
      const [[bookingHits]] = await pool.query("SELECT COUNT(*) AS n FROM bookings WHERE companyNotes LIKE ? OR CAST(specialRequestNotes AS CHAR) LIKE ?", [`%${secret}%`, `%${secret}%`]) as any;
      const [[opsHits]] = await pool.query("SELECT COUNT(*) AS n FROM cleaner_jobs WHERE CONCAT_WS(' ', customerNotes, staffNotes) LIKE ?", [`%${secret}%`]).catch(() => [[{ n: 0 }]]) as any;
      expect([Number(visitHits.n), Number(bookingHits.n), Number(opsHits.n)], c.kind).toEqual([0, 0, 0]);
      expect(JSON.stringify(await portalWeek()), c.kind).not.toContain("disputes every invoice");
      // Stored only in its own staff channel (not a channel any chat, cleaner or customer screen lists).
      const [rows] = await pool.query("SELECT channel FROM ops_chat_messages WHERE metadata LIKE ?", [`%disputes every invoice%`]) as any;
      expect(Array.from(new Set(rows.map((row: any) => row.channel)))).toEqual(["booking_notes"]);
      expect(rows.length).toBeGreaterThanOrEqual(2);
    }
    expect(network.calls).toEqual([]);
  });

  // ───────────── Edit and delete (owner, 2026-12-12) ─────────────
  const titlesOf = async (b: number) => (await (await api()).activity({ bookingId: b })).entries.map((entry: any) => entry.title);
  const visitNotes = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0].customerNotes as string | null;
  const portalJob = async (id: number) => (await portalWeek()).find((job: any) => job.portalJobKey === `leadflow:${id}`) as any;

  it("appointment notes: edit and delete on today's or upcoming appointments only, on that appointment only; the portal and Activity follow; a stale screen never overwrites", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      // A: this week's appointment (shown in the team portal's week); B: a later one with the same note; C: untouched.
      const [A, C, B] = c.visits;
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: A, text: "Bring the ladder" });
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: B, text: "Bring the ladder" });
      const entry = (await bookingsApi.notes({ bookingId: c.b })).appointments.find((row: any) => row.jobId === A)!;
      expect(entry, c.kind).toMatchObject({ text: "Bring the ladder", source: "staff", changeable: true, edited: null });
      const otherBefore = await visitNotes(B), firstBefore = await visitNotes(C), pastBefore = await visitNotes(c.past);

      const edited = await bookingsApi.changeNote({ type: "appointment", bookingId: c.b, jobId: A, source: "staff", at: entry.at, expectedText: "Bring the ladder", text: "Bring the tall ladder" });
      expect(edited.changed, c.kind).toBe(true);
      expect(await visitNotes(A), c.kind).toContain("Bring the tall ladder");
      expect((await visitNotes(A))!.split("\n"), c.kind).not.toContain("Bring the ladder");
      expect([await visitNotes(B), await visitNotes(C), await visitNotes(c.past)], c.kind).toEqual([otherBefore, firstBefore, pastBefore]);
      const shown = (await bookingsApi.notes({ bookingId: c.b })).appointments.find((row: any) => row.jobId === A)!;
      expect(shown, c.kind).toMatchObject({ text: "Bring the tall ladder", at: entry.at, edited: { by: "Jane Office (fictional)" } });
      expect((await portalJob(A)).customerNotes, c.kind).toContain("Bring the tall ladder");
      expect((await portalJob(A)).customerNotes.split("\n"), c.kind).not.toContain("Bring the ladder");

      // Someone working from the old text is stopped; nothing changes.
      await expect(bookingsApi.changeNote({ type: "appointment", bookingId: c.b, jobId: A, source: "staff", at: entry.at, expectedText: "Bring the ladder", text: "Overwrite" }), c.kind)
        .rejects.toMatchObject({ code: "CONFLICT" });
      expect(await visitNotes(A), c.kind).toContain("Bring the tall ladder");

      await bookingsApi.changeNote({ type: "appointment", bookingId: c.b, jobId: A, source: "staff", at: entry.at, expectedText: "Bring the tall ladder", text: null });
      expect(await visitNotes(A) ?? "", c.kind).not.toContain("ladder");
      expect(await visitNotes(B), c.kind).toBe(otherBefore);                       // the other appointment keeps its own note
      expect((await bookingsApi.notes({ bookingId: c.b })).appointments.filter((row: any) => row.jobId === A), c.kind).toEqual([]);
      expect((await portalJob(A)).customerNotes ?? "", c.kind).not.toContain("ladder");
      expect(await visitNotes(B), c.kind).toContain("Bring the ladder");
      const titles = await titlesOf(c.b);
      expect(titles, c.kind).toEqual(expect.arrayContaining(["Appointment note edited", "Appointment note deleted"]));
      // A deleted note cannot be edited again.
      await expect(bookingsApi.changeNote({ type: "appointment", bookingId: c.b, jobId: A, source: "staff", at: entry.at, expectedText: "Bring the tall ladder", text: "Back" }), c.kind)
        .rejects.toMatchObject({ code: "CONFLICT" });
      await expect(bookingsApi.changeNote({ type: "appointment", bookingId: c.b, jobId: B, source: "staff", at: entry.at - 1, expectedText: "x", text: "  " }), c.kind)
        .rejects.toMatchObject({ code: "BAD_REQUEST" });

      // A past appointment's note (added while it was upcoming) is locked: shown, but no change is accepted and the visit is untouched.
      const at = Date.now() - 6 * 86_400_000;
      await pool.query("INSERT INTO ops_chat_messages (channel, quickAction, authorName, authorRole, body, cardStatus, metadata, lastActivityAt) VALUES ('booking_notes', 'booking_note', 'Jane', 'office', 'x', 'resolved', ?, ?)",
        [JSON.stringify({ version: 1, kind: "appointment_instructions", bookingId: c.b, jobId: c.past, jobDate: addDays(today(), -5), text: "Last week's own note", by: { id: "7", name: "Jane Office (fictional)" }, at }), at]);
      expect((await bookingsApi.notes({ bookingId: c.b })).appointments.find((row: any) => row.jobId === c.past), c.kind).toMatchObject({ changeable: false });
      for (const text of ["Changed", null]) await expect(bookingsApi.changeNote({ type: "appointment", bookingId: c.b, jobId: c.past, source: "staff", at, expectedText: "Last week's own note", text }), c.kind)
        .rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await visitNotes(c.past), c.kind).toBe(pastBefore);
    }
    expect(network.calls).toEqual([]);
  });

  it("staff notes: edit and delete, still never shown to cleaners; Activity records it as private", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      await bookingsApi.addOfficeNote({ bookingId: c.b, text: "Office: prefers calls" });
      const note = (await bookingsApi.notes({ bookingId: c.b })).office[0];
      await bookingsApi.changeNote({ type: "staff", bookingId: c.b, at: note.at, expectedText: "Office: prefers calls", text: "Office: prefers calls after 5pm, secret code 4417" });
      const shown = (await bookingsApi.notes({ bookingId: c.b })).office;
      expect(shown.map((row: any) => row.text), c.kind).toEqual(["Office: prefers calls after 5pm, secret code 4417"]);
      expect(shown[0].edited, c.kind).toMatchObject({ by: "Jane Office (fictional)" });
      expect(JSON.stringify(await portalWeek()), c.kind).not.toContain("4417");
      const [[visitHits]] = await pool.query("SELECT COUNT(*) AS n FROM leadflow_jobs WHERE customerNotes LIKE '%4417%'") as any;
      expect(Number(visitHits.n), c.kind).toBe(0);
      await expect(bookingsApi.changeNote({ type: "staff", bookingId: c.b, at: note.at, expectedText: "Office: prefers calls", text: null }), c.kind).rejects.toMatchObject({ code: "CONFLICT" });
      await bookingsApi.changeNote({ type: "staff", bookingId: c.b, at: note.at, expectedText: shown[0].text, text: null });
      expect((await bookingsApi.notes({ bookingId: c.b })).office, c.kind).toEqual([]);
      const entries = (await (await api()).activity({ bookingId: c.b })).entries.filter((entry: any) => entry.title.startsWith("Private staff note"));
      expect(entries.map((entry: any) => entry.title).sort(), c.kind).toEqual(["Private staff note added", "Private staff note deleted", "Private staff note edited"]);
      expect(entries.every((entry: any) => entry.privateNote), c.kind).toBe(true);
    }
    expect(network.calls).toEqual([]);
  });

  it("customer notes: delete only, from the booking and today's/upcoming appointments (own lines kept, past untouched); blocked for office-form bookings", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      if (c.kind === "native") await db.update(bookings).set({ specialRequestNotes: ["Please use the side door"] }).where(eq(bookings.id, c.b));
      const customer = (await bookingOf(c.b)).specialRequestNotes[0] as string;
      for (const id of c.visits) {
        const current = await visitNotes(id);
        if (!(current ?? "").includes(customer)) await db.update(leadflowJobs).set({ customerNotes: [customer, current].filter(Boolean).join("\n") }).where(eq(leadflowJobs.id, id));
      }
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[0], text: "Water the plants" });
      const pastBefore = await visitNotes(c.past), generalBefore = (await bookingOf(c.b)).companyNotes;
      await expect(bookingsApi.changeNote({ type: "customer", bookingId: c.b, expectedText: "Not this note" }), c.kind).rejects.toMatchObject({ code: "CONFLICT" });
      await bookingsApi.changeNote({ type: "customer", bookingId: c.b, expectedText: customer });
      expect((await bookingOf(c.b)).specialRequestNotes, c.kind).toEqual([]);
      expect((await bookingOf(c.b)).companyNotes, c.kind).toBe(generalBefore);
      for (const id of c.visits) expect((await visitNotes(id) ?? "").split("\n"), `${c.kind} ${id}`).not.toContain(customer);
      expect(await visitNotes(c.visits[0]), c.kind).toContain("Water the plants");
      if (generalBefore) expect(await visitNotes(c.visits[0]), c.kind).toContain(generalBefore);
      expect(await visitNotes(c.past), c.kind).toBe(pastBefore);
      expect(((await portalJob(c.visits[0])).customerNotes ?? "").split("\n"), c.kind).not.toContain(customer);
      expect((await bookingsApi.notes({ bookingId: c.b })).customerNotes, c.kind).toEqual([]);
      expect(await titlesOf(c.b), c.kind).toContain("Customer note deleted");
    }
    // A booking made in the office booking form: its payment record checks the customer's note, so it is not deleted.
    const office = await nativeCustomer();
    const snapshot = { ...(await bookingOf(office.b)).priceSnapshot, internalExactForm: { version: 1 } };
    await db.update(bookings).set({ specialRequestNotes: ["Office form note"], priceSnapshot: snapshot }).where(eq(bookings.id, office.b));
    const bookingsApi = await api();
    expect((await bookingsApi.notes({ bookingId: office.b })).customerNotesDeletable).toBe(false);
    await expect(bookingsApi.changeNote({ type: "customer", bookingId: office.b, expectedText: "Office form note" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await bookingOf(office.b)).specialRequestNotes).toEqual(["Office form note"]);
    expect(network.calls).toEqual([]);
  });

  it("Launch27 note: edit and delete LeadFlow's copy; the team portal follows; the booking's saved migration details are unchanged", async () => {
    const [, c] = await both();
    const bookingsApi = await api();
    const original = "Imported staff note: alarm panel left of door";
    const snapshotBefore = JSON.stringify((await bookingOf(c.b)).priceSnapshot);
    expect((await portalJob(c.visits[0])).staffNotes).toBe(original);
    await bookingsApi.changeNote({ type: "launch27", bookingId: c.b, expectedText: original, text: "Alarm panel is now in the garage" });
    expect(await bookingsApi.notes({ bookingId: c.b })).toMatchObject({ launch27StaffNotes: "Alarm panel is now in the garage", launch27Edited: { by: "Jane Office (fictional)" } });
    expect((await portalJob(c.visits[0])).staffNotes).toBe("Alarm panel is now in the garage");
    await expect(bookingsApi.changeNote({ type: "launch27", bookingId: c.b, expectedText: original, text: null })).rejects.toMatchObject({ code: "CONFLICT" });
    await bookingsApi.changeNote({ type: "launch27", bookingId: c.b, expectedText: "Alarm panel is now in the garage", text: null });
    expect((await bookingsApi.notes({ bookingId: c.b })).launch27StaffNotes).toBeNull();
    expect((await portalJob(c.visits[0])).staffNotes).toBeNull();
    expect(JSON.stringify((await bookingOf(c.b)).priceSnapshot)).toBe(snapshotBefore);
    expect(await titlesOf(c.b)).toEqual(expect.arrayContaining(["Launch27 note edited", "Launch27 note deleted"]));
    // A booking that never came from Launch27 has no Launch27 note to change.
    const native = await nativeCustomer();
    await expect(bookingsApi.changeNote({ type: "launch27", bookingId: native.b, expectedText: "x", text: "y" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(network.calls).toEqual([]);
  });

  it("general note: delete clears it from the booking and today's/upcoming appointments, keeping their own notes", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      await bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "Shoes off inside", expectedText: null, append: true });
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[1], text: "Fridge inside" });
      const pastBefore = await visitNotes(c.past);
      const expected = (await bookingsApi.notes({ bookingId: c.b })).general.text;
      await bookingsApi.saveGeneralInstructions({ bookingId: c.b, text: "", expectedText: expected, append: false });
      expect((await bookingOf(c.b)).companyNotes, c.kind).toBeNull();
      for (const id of c.visits) expect(await visitNotes(id) ?? "", `${c.kind} ${id}`).not.toContain("Shoes off inside");
      expect(await visitNotes(c.visits[1]), c.kind).toContain("Fridge inside");
      expect(await visitNotes(c.past), c.kind).toBe(pastBefore);
      expect(await titlesOf(c.b), c.kind).toContain("General note cleared");
    }
  });
});
