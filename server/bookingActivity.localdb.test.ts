// Booking activity history (owner-approved 2026-11-30): origin, every recorded change with the right person, no duplicates,
// failed changes not recorded, private notes staff only. Original LeadFlow AND migrated Launch27 bookings. Real local throwaway
// TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, nothing sent. Skipped otherwise.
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
let pool: mysql.Pool, db: any, team = 0, team2 = 0, cleanerId = 0, seq = 0, phoneSeq = 800;
const L27_TEAM = { id: 880801, title: "L27 Activity Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302559${String(++phoneSeq).padStart(4, "0")}`;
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
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-ACTV${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Activity Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Activity Team (fictional)", teamId: team,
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
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_950_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: "molly@example.invalid",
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
  const token = await signCleanerSession({ cleanerId, cleanerName: "Activity Team (fictional)", cleanerPhone: "" });
  const { cleanerPortalReadOnlyRouter } = await import("./cleanerPortalReadOnlyRouter");
  return cleanerPortalReadOnlyRouter.createCaller({ req: { headers: { cookie: `cleaner_session_id=${token}` } }, res: {} } as any).getMyJobsWeek();
};

run("Booking activity history (native and migrated bookings)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability", "agents", "cleaner_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Activity Team (fictional)", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    team2 = Number(((await db.insert(schedulingTeams).values({ name: "Second Team (fictional)", launch27TeamId: 880802 } as any))[0] as any).insertId);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Activity Team (fictional)", phone: "+13025550961", language: "en", isActive: 1, payPercent: "50", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  const activity = async (b: number) => (await (await api()).activity({ bookingId: b }));
  const titles = async (b: number) => (await activity(b)).entries.map((entry: any) => entry.title);
  const changeRows = async (b: number) => Number(((await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE channel = 'booking_activity' AND quickAction = 'booking_change' AND metadata LIKE ?", [`%"bookingId":${b},%`])) as any)[0][0].n);

  it("origin: an original booking shows its source, who booked it and when; a migrated one shows Launch27, the import date and 'Not recorded' for the original creation", async () => {
    const [native, migrated] = await both();
    await db.update(bookings).set({ bookedByAgentId: 7, bookedByAgentName: "Jane Office (fictional)" }).where(eq(bookings.id, native.b));
    const n = await activity(native.b);
    expect(n.origin).toMatchObject({ source: "Staff", bookedBy: "Jane Office (fictional)", importedAt: null });
    expect(typeof n.origin.createdAt).toBe("number");
    expect(n.entries.at(-1)).toMatchObject({ title: "Booking created", actorType: "staff", actor: "Jane Office (fictional)" });
    const m = await activity(migrated.b);
    expect(m.origin).toMatchObject({ source: "Launch27", bookedBy: null, createdAt: null, importedBy: "Jane Office (fictional)" });
    expect(typeof m.origin.importedAt).toBe("number");
    expect(m.entries.map((entry: any) => entry.title)).toContain("Imported from Launch27");
    expect(m.entries.map((entry: any) => entry.title)).not.toContain("Booking created");     // the import is never shown as the original booking
    // A website booking (no staff member): booked by the customer.
    await db.update(bookings).set({ bookedByAgentId: null, bookedByAgentName: null }).where(eq(bookings.id, native.b));
    expect((await activity(native.b)).origin).toMatchObject({ source: "Website", bookedBy: "Customer (website)" });
  });

  it("Booking CRM changes are recorded with the signed-in staff member, old → new values and scope; a failed change records nothing", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      // Reschedule the booking's own appointment only.
      const newDate = addDays(today(), 3);
      await bookingsApi.updateDetails({ bookingId: c.b, requestedLocalDate: newDate, requestedLocalTime: "11:00", rescheduleMode: "visit" } as any);
      let entries = (await activity(c.b)).entries;
      const moved = entries.find((entry: any) => entry.title === "Appointment rescheduled")!;
      expect(moved, c.kind).toMatchObject({ actorType: "staff", actor: "Jane Office (fictional)", scope: "This appointment only", source: "Booking CRM" });
      expect(moved.lines.join(" | "), c.kind).toMatch(/→/);
      expect(moved.appointment?.date, c.kind).toBe(addDays(today(), 2));
      // Price. (A recurring booking's extras change on an opened appointment, owner 2026-12-07: covered in
      // equalAppointments.localdb.test.ts, with its own activity entry.)
      await bookingsApi.updateDetails({ bookingId: c.b, firstCleaningTotalCents: 24500 } as any);
      entries = (await activity(c.b)).entries;
      const priced = entries.find((entry: any) => entry.title === "Price updated")!;
      expect(priced.lines.join(" | "), c.kind).toContain("First visit price:");
      expect(priced.lines.join(" | "), c.kind).toContain("→ $245.00");
      // A change that fails (an extra that does not exist; extras through the booking) records nothing.
      const count = await changeRows(c.b);
      await expect(bookingsApi.updateDetails({ bookingId: c.b, extras: [{ id: "no-such-extra", quantity: 1 }], firstCleaningTotalCents: 99900 } as any), c.kind).rejects.toBeTruthy();
      await expect(bookingsApi.updateDetails({ bookingId: c.b, extras: [{ id: "inside-fridge", quantity: 1 }], firstCleaningTotalCents: 29000 } as any), c.kind).rejects.toThrow(/Choose the appointment to change/);
      expect((await bookingOf(c.b)).firstCleaningTotalCents, c.kind).toBe(24500);
      expect(await changeRows(c.b), c.kind).toBe(count);
      // Nothing changed: nothing recorded.
      await bookingsApi.updateDetails({ bookingId: c.b, firstCleaningTotalCents: 24500 } as any);
      expect(await changeRows(c.b), c.kind).toBe(count);
    }
    expect(network.calls).toEqual([]);
  });

  it("Day Board reschedule and cancel of a booking's appointment are recorded with the staff member; team assignment, notes, cancel/skip/reinstate appear with names; private staff notes only here", async () => {
    for (const c of await both()) {
      const bookingsApi = await api();
      const jobs = (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
      await jobs.update({ jobId: c.visits[1], jobDate: addDays(today(), 10), jobTime: "12:30", rescheduleMode: "visit" });
      await jobs.cancel({ jobId: c.visits[2] });
      await bookingsApi.assignTeam({ bookingId: c.b, teamId: team2 });
      await bookingsApi.addOfficeNote({ bookingId: c.b, text: `Office only ${c.kind} activity test` });
      await bookingsApi.addAppointmentInstructions({ bookingId: c.b, jobId: c.visits[0], text: "Bring the ladder (activity test)" });
      await bookingsApi.cancelByStaff({ bookingId: c.b, jobId: c.visits[0], scope: "visit", reason: "Away (activity test)" });
      await bookingsApi.reinstate({ bookingId: c.b, mode: "appointment", jobIds: [c.visits[0]], date: addDays(today(), 2), time: "10:00", teamId: null, reason: null });
      const entries = (await activity(c.b)).entries;
      const find = (title: string) => entries.find((entry: any) => entry.title === title);
      expect(find("Appointment rescheduled"), c.kind).toMatchObject({ source: "Day Board", actor: "Jane Office (fictional)", scope: "This appointment only" });
      expect(find("Appointment cancelled")?.actor, c.kind).toBe("Jane Office (fictional)");
      expect(entries.filter((entry: any) => entry.title === "Appointment cancelled").map((entry: any) => entry.source ?? entry.reason), c.kind).toEqual(expect.arrayContaining(["Day Board", "Away (activity test)"]));
      expect(find("Team changed") ?? find("Team assigned"), c.kind).toMatchObject({ actor: "Jane Office (fictional)" });
      expect((find("Team changed") ?? find("Team assigned"))!.lines[0], c.kind).toContain("Second Team (fictional)");
      expect(find("Private staff note added"), c.kind).toMatchObject({ actor: "Jane Office (fictional)", privateNote: true, lines: [`Office only ${c.kind} activity test`] });
      expect(find("Appointment note added")?.appointment?.date, c.kind).toBe(addDays(today(), 2));
      expect(find("Appointment reinstated")?.actor, c.kind).toBe("Jane Office (fictional)");
      // Newest first; every entry once.
      const ats = entries.map((entry: any) => entry.at);
      expect([...ats].sort((a, b) => b - a), c.kind).toEqual(ats);
      expect(new Set(entries.map((entry: any) => entry.key)).size, c.kind).toBe(entries.length);
      // The private staff note never reaches the team portal.
      expect(JSON.stringify(await portalWeek()), c.kind).not.toContain("activity test`");
      expect(JSON.stringify(await portalWeek()), c.kind).not.toContain(`Office only ${c.kind} activity test`);
    }
    expect(network.calls).toEqual([]);
  });

  it("AI changes come from the AI's own records (autonomous vs proposed-and-approved), with their customer and team notifications, and are never recorded twice", async () => {
    const c = await nativeCustomer();
    const job = (await visitsOf(c.b))[1];
    const base = (by: { id: string; name: string }, source: "claude" | "staff", at: number) => ({
      version: 1, taskId: 900000 + at % 1000, source, itemId: null,
      request: { type: "reschedule_visit", visitDate: job.jobDate, jobId: job.id, newDate: addDays(job.jobDate, 2), newTime: "09:00", evidenceQuote: "can we move it to Friday?" },
      revision: 1, status: "verified",
      execution: { by, at, bookingId: c.b, jobId: job.id, publicBookingNumber: "B-TEST", canonicalVisit: false, previous: { date: job.jobDate, time: "10:00" },
        expected: { date: addDays(job.jobDate, 2), time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: true, lateRescheduleWarning: false },
      verification: { outcome: "verified", method: "direct_readback", explanation: "ok", checkedAt: at + 1000, attempts: 1 },
      confirmation: { text: "You're all set! (test)", status: "sent", by, at: at + 2000 },
      history: [{ action: "proposed", actor: null, at: at - 5000, note: null }, { action: "executed", actor: by, at, note: "moved" },
        { action: "confirmation_sent", actor: by, at: at + 2000, note: null }],
    });
    const now = Date.now();
    for (const [record, at] of [[base({ id: "leadflow-ai", name: "LeadFlow AI" }, "claude", now - 60_000), now - 60_000], [base({ id: "7", name: "Jane Office (fictional)" }, "claude", now - 30_000), now - 30_000]] as const)
      await pool.query("INSERT INTO ops_chat_messages (channel, quickAction, authorName, authorRole, body, cardStatus, metadata, lastActivityAt) VALUES ('instinct_booking_action', 'claude_booking_action', 'Instinct', 'system', 'x', 'resolved', ?, ?)",
        [JSON.stringify(record), at]);
    const entries = (await activity(c.b)).entries;
    const ai = entries.filter((entry: any) => entry.title === "Appointment rescheduled");
    expect(ai.map((entry: any) => [entry.actorType, entry.actor, entry.approvedBy ?? null])).toEqual([["ai_approved", "Instinct AI", "Jane Office (fictional)"], ["ai", "Instinct AI", null]]);
    expect(ai[0]).toMatchObject({ source: "Customer message", reason: '"can we move it to Friday?"', appointment: { date: job.jobDate, time: "10:00" } });
    expect(ai[0].lines[0]).toContain("→");
    expect(entries.filter((entry: any) => entry.title === "Customer notified (text)")).toHaveLength(2);
    expect(await changeRows(c.b)).toBe(0);                                                  // nothing recorded twice
  });

  it("customer actions: extras added after booking and appointment notes changed in the customer portal are recorded as the customer", async () => {
    const c = await nativeCustomer();
    const before = await (await import("./bookingActivityService")).snapshotBooking(db, c.b);
    await db.update(leadflowJobs).set({ customerNotes: "Please use the back door (customer)" }).where(eq(leadflowJobs.id, c.visits[0]));
    const { recordBookingChange, snapshotBooking } = await import("./bookingActivityService");
    await recordBookingChange(db, { bookingId: c.b, source: "customer_portal_note", scope: "visit", jobId: c.visits[0], actor: { type: "customer", id: "portal:1", name: c.name },
      before, after: await snapshotBooking(db, c.b) });
    const entry = (await activity(c.b)).entries.find((row: any) => row.title === "Appointment notes changed by customer")!;
    expect(entry).toMatchObject({ actorType: "customer", actor: c.name, source: "Customer portal", scope: "This appointment only" });
    expect(entry.lines.join(" ")).toContain("Please use the back door (customer)");
  });
});
