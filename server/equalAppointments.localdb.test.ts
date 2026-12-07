// Phase 2 (owner, 2026-12-07): every appointment is operationally equal. For an original LeadFlow booking AND a booking
// migrated from Launch27, through the real staff procedures: completing, moving, price editing, booking saves and team
// assignment, extras for one appointment or this and future, and switching to one-time. Real local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, nothing sent or charged. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, opsChatMessages, paymentAuthorizations, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { operationalBookingLocalTime } from "./bookingRescheduleService";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, team2 = 0, cleanerId = 0, seq = 0, phoneSeq = 700;
const L27_TEAM = { id: 880801, title: "L27 Equal Team", share: 50, bgColor: "#888" };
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
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-EQAP${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Equal Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Equal Team (fictional)", teamId: team,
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
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const timeOf = async (id: number) => operationalBookingLocalTime((await job(id)).serviceDateTime);
const dayBoard = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const editPrice = async (bookingId: number, date: string, from: number, to: number, scope: "visit" | "subsequent" = "visit") => {
  const revision = ((await bookingOf(bookingId)).manualAmountOverrides as any)?.revision ?? 0;
  return (await api()).updateManualAmount({ bookingId, expectedDate: date, expectedAmountCents: from, expectedRevision: revision, amountCents: to, scope, requestId: randomUUID() });
};
const lastActivity = async (b: number) => (await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_activity")))
  .map((row: any) => JSON.parse(row.metadata)).filter((record: any) => record.bookingId === b).at(-1);
/** What must stay as it was on an appointment: its date, time, price, team and extras. */
const fixed = async (id: number) => { const row = await job(id); return { date: row.jobDate, time: await timeOf(id), price: row.jobTotalCents, team: row.teamId, extras: row.extras, status: row.bookingStatus }; };

run("Phase 2: every appointment is operationally equal (native and migrated bookings)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability", "agents", "cleaner_jobs"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Equal Team (fictional)", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    team2 = Number(((await db.insert(schedulingTeams).values({ name: "Second Team (fictional)", launch27TeamId: 880802 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: "Second Team (fictional)", phone: "+13025550962", language: "en", isActive: 1, payPercent: "50", launch27TeamId: 880802 } as any);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Equal Team (fictional)", phone: "+13025550961", language: "en", isActive: 1, payPercent: "50", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("2. Rescheduling from the Booking CRM moves only the chosen appointment — the first, a middle or the last — never the booking or the others", async () => {
    for (const c of await both()) for (const [index, target] of c.visits.entries()) {
      const booking = await bookingOf(c.b);
      const others = await Promise.all(c.visits.filter(id => id !== target).map(fixed));
      const from = (await job(target)).jobDate, to = addDays(from, 1);
      await (await dayBoard()).update({ jobId: target, jobDate: to, jobTime: "15:00", rescheduleMode: "visit", source: "booking_crm" });
      expect(await job(target), `${c.kind} #${index}`).toMatchObject({ jobDate: to, bookingStatus: "assigned" });
      expect(await timeOf(target)).toBe("15:00");
      expect(await Promise.all(c.visits.filter(id => id !== target).map(fixed)), `${c.kind} #${index}`).toEqual(others);
      expect(await bookingOf(c.b)).toMatchObject({ requestedLocalDate: booking.requestedLocalDate, requestedLocalTime: booking.requestedLocalTime, recurrence: booking.recurrence });
      expect(await lastActivity(c.b)).toMatchObject({ source: "booking_crm", scope: "visit", jobId: target });
      await (await dayBoard()).update({ jobId: target, jobDate: from, jobTime: "10:00", rescheduleMode: "visit", source: "booking_crm" }); // back, for the next one
    }
    // The Day Board itself still records its own source.
    const c = await nativeCustomer();
    await (await dayBoard()).update({ jobId: c.visits[1], jobTime: "11:00", rescheduleMode: "visit" });
    expect(await lastActivity(c.b)).toMatchObject({ source: "day_board" });
  });

  it("2. \"This and subsequent\" from any appointment moves it and the later ones; earlier ones stay (the existing choice)", async () => {
    for (const c of await both()) for (const [index, target] of c.visits.entries()) {
      const fresh = index === 0 ? c : (c.kind === "native" ? await nativeCustomer() : await migratedCustomer());
      const id = fresh.visits[index];
      const earlier = await Promise.all(fresh.visits.slice(0, index).map(fixed));
      const later = await Promise.all(fresh.visits.slice(index + 1).map(async other => (await job(other)).jobDate));
      const from = (await job(id)).jobDate;
      await (await dayBoard()).update({ jobId: id, jobDate: addDays(from, 1), jobTime: "10:00", rescheduleMode: "subsequent", source: "booking_crm" });
      expect((await job(id)).jobDate, `${c.kind} #${index}`).toBe(addDays(from, 1));
      expect(await Promise.all(fresh.visits.slice(index + 1).map(async other => (await job(other)).jobDate)), `${c.kind} #${index}`).toEqual(later.map(date => addDays(date, 1)));
      expect(await Promise.all(fresh.visits.slice(0, index).map(fixed)), `${c.kind} #${index}`).toEqual(earlier);
      expect(await lastActivity(fresh.b)).toMatchObject({ source: "booking_crm", scope: "schedule", jobId: id });
      void target;
    }
  });

  it("3. Every appointment's price stays editable after the first appointment was moved", async () => {
    for (const c of await both()) {
      const first = await job(c.visits[0]);
      await (await dayBoard()).update({ jobId: c.visits[0], jobDate: addDays(first.jobDate, 1), rescheduleMode: "visit" });
      for (const id of c.visits) {
        const row = await job(id);
        await editPrice(c.b, row.jobDate, row.jobTotalCents, row.jobTotalCents - 500);
        expect((await job(id)).jobTotalCents, c.kind).toBe(row.jobTotalCents - 500);
      }
    }
  });

  it("4/7. A booking save changes only what was changed: dates, times, prices, teams and extras stay; Assign team gives every upcoming appointment the team", async () => {
    for (const c of await both()) {
      const [first, second, third] = c.visits;
      // Appointment-level changes made earlier: the first moved to 14:00, the second has its own team and extras.
      await (await dayBoard()).update({ jobId: first, jobTime: "14:00", rescheduleMode: "visit" });
      await db.update(leadflowJobs).set({ teamId: team2, teamName: "Second Team (fictional)", extras: '["inside-fridge"]' }).where(eq(leadflowJobs.id, second));
      const before = await Promise.all(c.visits.map(fixed));

      // General instructions: reach every upcoming appointment; nothing else changes.
      await (await api()).updateDetails({ bookingId: c.b, companyNotes: "New gate code 4321 (fictional)" });
      expect(await Promise.all(c.visits.map(fixed)), c.kind).toEqual(before);
      for (const id of c.visits) expect((await job(id)).customerNotes, c.kind).toContain("New gate code 4321 (fictional)");
      expect((await job(c.past)).customerNotes).toBe("Gate code on file\nLast week's own note");

      // Extras have one way in: on a recurring booking, never through the booking (staff open the appointment and use its
      // extras save, with its scope choice and price difference). Refused; nothing changes.
      const bookingBefore = await bookingOf(c.b);
      await expect((await api()).updateDetails({ bookingId: c.b, extras: [{ id: "inside-oven", quantity: 1 }] }))
        .rejects.toThrow("Choose the appointment to change: open it from its day, then change its extras.");
      expect(await Promise.all(c.visits.map(fixed)), c.kind).toEqual(before);
      expect((await bookingOf(c.b)).extras, c.kind).toEqual(bookingBefore.extras);

      // Assign team (as before): every upcoming appointment gets the team; nothing else is reset.
      const team3 = Number(((await db.insert(schedulingTeams).values({ name: `Third Team ${c.kind} (fictional)` } as any))[0] as any).insertId);
      await (await api()).assignTeam({ bookingId: c.b, teamId: team3 });
      for (const id of c.visits) expect(await job(id), c.kind).toMatchObject({ teamId: team3, bookingStatus: "assigned" });
      expect((await job(c.past)).teamId).not.toBe(team3);
      expect((await job(second)).extras, c.kind).toBe('["inside-fridge"]');
      expect(await timeOf(first), c.kind).toBe("14:00");
      for (const id of c.visits) expect((await job(id)).jobDate).toBe(before[c.visits.indexOf(id)].date);
      expect(await Promise.all(c.visits.map(async id => (await job(id)).jobTotalCents))).toEqual(before.map(row => row.price));
      expect((await job(c.past)).bookingStatus).toBe("completed");
    }
  });

  it("4/7. A booking save never changes a recurring booking's appointment prices (Edit price does); a one-time booking's follows it", async () => {
    const c = await nativeCustomer();
    const [first, second, third] = c.visits;
    await db.update(leadflowJobs).set({ jobTotalCents: 20000 }).where(eq(leadflowJobs.id, first));
    await db.update(leadflowJobs).set({ jobTotalCents: 16500 }).where(eq(leadflowJobs.id, third)); // its own price, set earlier
    await (await api()).updateDetails({ bookingId: c.b, firstCleaningTotalCents: 21000 });
    expect([(await job(first)).jobTotalCents, (await job(second)).jobTotalCents, (await job(third)).jobTotalCents]).toEqual([20000, 18000, 16500]);
    // Edit price keeps its two choices exactly: this appointment, or this and all future.
    await editPrice(c.b, (await job(second)).jobDate, 18000, 17000, "visit");
    expect([(await job(first)).jobTotalCents, (await job(second)).jobTotalCents, (await job(third)).jobTotalCents]).toEqual([20000, 17000, 16500]);
    await editPrice(c.b, (await job(second)).jobDate, 17000, 15000, "subsequent");
    expect([(await job(first)).jobTotalCents, (await job(second)).jobTotalCents, (await job(third)).jobTotalCents]).toEqual([20000, 15000, 15000]);
    // A one-time booking's cleaning follows the booking's price, as before.
    const one = await nativeCustomer();
    await db.update(bookings).set({ recurrence: "one-time", futureVisitTotalCents: null }).where(eq(bookings.id, one.b));
    await db.update(leadflowJobs).set({ jobTotalCents: 20000 }).where(eq(leadflowJobs.id, one.visits[0]));
    await (await api()).updateDetails({ bookingId: one.b, firstCleaningTotalCents: 21000 });
    expect((await job(one.visits[0])).jobTotalCents).toBe(21000);
    // A one-time booking's extras are saved with the booking, with its price, as before.
    await (await api()).updateDetails({ bookingId: one.b, extras: [{ id: "inside-oven", quantity: 1 }], firstCleaningTotalCents: 25500 });
    expect(await job(one.visits[0])).toMatchObject({ extras: '["inside-oven"]', jobTotalCents: 25500 });
  });

  it("5. Extras on the selected appointment only (default), or this and future, with the price changed by the extras' list price", async () => {
    for (const c of await both()) {
      const [first, second, third] = c.visits;
      const prices = await Promise.all(c.visits.map(async id => (await job(id)).jobTotalCents));
      const firstBefore = await fixed(first), bookingBefore = await bookingOf(c.b);
      // This appointment only: the middle one gets Inside Fridge ($45).
      await (await api()).updateAppointmentExtras({ bookingId: c.b, jobId: second, previous: [], extras: [{ id: "inside-fridge", quantity: 1 }], scope: "visit" });
      expect(await job(second), c.kind).toMatchObject({ extras: '["inside-fridge"]', jobTotalCents: prices[1] + 4500 });
      expect(await fixed(first)).toEqual(firstBefore);
      expect(await job(third)).toMatchObject({ extras: "[]", jobTotalCents: prices[2] });
      expect((await bookingOf(c.b)).extras).toEqual(bookingBefore.extras);
      expect(await lastActivity(c.b)).toMatchObject({ source: "booking_crm_extras", scope: "visit", jobId: second });
      // Someone else's change meanwhile is never overwritten.
      await expect((await api()).updateAppointmentExtras({ bookingId: c.b, jobId: second, previous: [], extras: [{ id: "basement", quantity: 1 }], scope: "visit" })).rejects.toThrow(/changed by someone else/);
      // This and future, from the middle one: Inside Oven ($45) added to it and the last, each on its own price; the first is untouched.
      await (await api()).updateAppointmentExtras({ bookingId: c.b, jobId: second, previous: [{ id: "inside-fridge", quantity: 1 }],
        extras: [{ id: "inside-fridge", quantity: 1 }, { id: "inside-oven", quantity: 1 }], scope: "future" });
      expect((await job(second)).extras).toBe('["inside-fridge","inside-oven"]');
      expect((await job(third)).extras).toBe('["inside-oven"]');
      expect((await job(second)).jobTotalCents, c.kind).toBe(prices[1] + 9000);
      expect((await job(third)).jobTotalCents, c.kind).toBe(prices[2] + 4500);
      expect(await fixed(first)).toEqual(firstBefore);
      // Removing on one appointment lowers only its price.
      await (await api()).updateAppointmentExtras({ bookingId: c.b, jobId: third, previous: [{ id: "inside-oven", quantity: 1 }], extras: [], scope: "visit" });
      expect(await job(third)).toMatchObject({ extras: "[]", jobTotalCents: prices[2] });
      expect((await job(second)).jobTotalCents).toBe(prices[1] + 9000);
    }
    // A past or completed appointment, or a one-time booking, is refused.
    const c = await nativeCustomer();
    await expect((await api()).updateAppointmentExtras({ bookingId: c.b, jobId: c.past, previous: [], extras: [{ id: "basement", quantity: 1 }], scope: "visit" })).rejects.toThrow(/upcoming/);
    await db.update(bookings).set({ recurrence: "one-time" }).where(eq(bookings.id, c.b));
    await expect((await api()).updateAppointmentExtras({ bookingId: c.b, jobId: c.visits[0], previous: [], extras: [{ id: "basement", quantity: 1 }], scope: "visit" })).rejects.toThrow(/one-time/);
  });

  it("5. This and future: each appointment keeps its own price and other extras, an extra it has is not charged twice, removal only where it is, appointments added later included", async () => {
    for (const c of await both()) {
      const [first, second, third] = c.visits;
      // The last already has Inside Oven at its own price; the middle has Basement of its own.
      await db.update(leadflowJobs).set({ extras: '["inside-oven"]', jobTotalCents: 16500 }).where(eq(leadflowJobs.id, third));
      await db.update(leadflowJobs).set({ extras: '["basement"]', jobTotalCents: 18000 }).where(eq(leadflowJobs.id, second));
      const firstBefore = await fixed(first);
      // Add Inside Oven and Inside Fridge ($45 each) from the middle one, this and future.
      await (await api()).updateAppointmentExtras({ bookingId: c.b, jobId: second, previous: [{ id: "basement", quantity: 1 }],
        extras: [{ id: "basement", quantity: 1 }, { id: "inside-fridge", quantity: 1 }, { id: "inside-oven", quantity: 1 }], scope: "future" });
      expect(await job(second), c.kind).toMatchObject({ extras: '["basement","inside-fridge","inside-oven"]', jobTotalCents: 27000 });
      expect(await job(third), c.kind).toMatchObject({ extras: '["inside-fridge","inside-oven"]', jobTotalCents: 21000 }); // Oven not charged twice
      expect(await fixed(first)).toEqual(firstBefore);
      // Remove Basement and Inside Oven, this and future: off only where each was.
      await (await api()).updateAppointmentExtras({ bookingId: c.b, jobId: second, previous: [{ id: "basement", quantity: 1 }, { id: "inside-fridge", quantity: 1 }, { id: "inside-oven", quantity: 1 }],
        extras: [{ id: "inside-fridge", quantity: 1 }], scope: "future" });
      const basement = 100 * (await import("../shared/publicBookingPricing")).PUBLIC_BOOKING_PRICED_EXTRAS["basement"].unitPrice;
      expect(await job(second), c.kind).toMatchObject({ extras: '["inside-fridge"]', jobTotalCents: 27000 - basement - 4500 });
      expect(await job(third), c.kind).toMatchObject({ extras: '["inside-fridge"]', jobTotalCents: 16500 });
      expect(await fixed(first)).toEqual(firstBefore);
    }

    // Payment holds and charges are never touched by an extras change (the Charge rules of Phase 1 read the new price).
    {
      const p = await nativeCustomer();
      const hold = { customerPhone: "+13025550000", stripeCustomerId: "cus_fictional", stripePaymentMethodId: "pm_fictional", operation: "authorization" };
      await db.insert(paymentAuthorizations).values({ ...hold, jobLabel: `visit ${p.visits[1]}`, amountCents: 18000, status: "authorized", stripePaymentIntentId: "pi_hold_fictional" } as any);
      await db.insert(paymentAuthorizations).values({ ...hold, jobLabel: `visit ${p.visits[2]}`, amountCents: 18000, status: "captured", stripePaymentIntentId: "pi_paid_fictional" } as any);
      const payments = await db.select().from(paymentAuthorizations);
      await (await api()).updateAppointmentExtras({ bookingId: p.b, jobId: p.visits[1], previous: [], extras: [{ id: "inside-fridge", quantity: 1 }], scope: "future" });
      expect(await db.select().from(paymentAuthorizations)).toEqual(payments);
      expect([(await job(p.visits[1])).jobTotalCents, (await job(p.visits[2])).jobTotalCents]).toEqual([22500, 22500]);
    }

    // Appointments the schedule adds later get the same extras and the same difference on their normal price.
    const c = await nativeCustomer();
    await db.update(leadflowJobs).set({ nextOccurrenceCreatedAt: new Date() }).where(eq(leadflowJobs.id, c.past)); // a past visit that already continued
    await db.update(leadflowJobs).set({ extras: '["inside-oven"]', jobTotalCents: 16500 }).where(eq(leadflowJobs.id, c.visits[2]));
    await (await api()).updateAppointmentExtras({ bookingId: c.b, jobId: c.visits[1], previous: [],
      extras: [{ id: "inside-fridge", quantity: 1 }, { id: "inside-oven", quantity: 1 }], scope: "future" });
    expect((await job(c.visits[2])).jobTotalCents).toBe(21000);
    const { extendNativeRecurrenceHorizon } = await import("./nativeRecurrenceHorizon");
    const run1 = await extendNativeRecurrenceHorizon(db, { bookingIds: [c.b] });
    expect(run1.visitsCreated).toBeGreaterThan(0);
    for (const id of run1.createdJobIds) expect(await job(id)).toMatchObject({ extras: '["inside-fridge","inside-oven"]', jobTotalCents: 18000 + 4500 });
    // The existing appointments keep their own prices.
    expect([(await job(c.visits[0])).jobTotalCents, (await job(c.visits[1])).jobTotalCents, (await job(c.visits[2])).jobTotalCents]).toEqual([18000, 27000, 21000]);
    // "This appointment only" never reaches appointments added later.
    const d = await nativeCustomer();
    await db.update(leadflowJobs).set({ nextOccurrenceCreatedAt: new Date() }).where(eq(leadflowJobs.id, d.past));
    await (await api()).updateAppointmentExtras({ bookingId: d.b, jobId: d.visits[2], previous: [], extras: [{ id: "inside-fridge", quantity: 1 }], scope: "visit" });
    const run2 = await extendNativeRecurrenceHorizon(db, { bookingIds: [d.b] });
    expect(run2.visitsCreated).toBeGreaterThan(0);
    // (New visits copy the last visit's extras, as they always have; the price stays the booking's normal price.)
    for (const id of run2.createdJobIds) expect((await job(id)).jobTotalCents).toBe(18000);
  });

  it("6. Switching to one-time keeps the chosen appointment as it is, cancels the other upcoming ones and leaves history untouched", async () => {
    for (const c of await both()) for (const keep of [0, 2]) {
      const fresh = keep === 0 ? c : (c.kind === "native" ? await nativeCustomer() : await migratedCustomer());
      const kept = fresh.visits[keep];
      await (await dayBoard()).update({ jobId: kept, jobTime: "13:00", rescheduleMode: "visit" });
      await db.update(leadflowJobs).set({ jobTotalCents: 17500 }).where(eq(leadflowJobs.id, kept));
      const keptBefore = await fixed(kept), pastBefore = await job(fresh.past);
      await (await api()).updateDetails({ bookingId: fresh.b, recurrence: "one-time", keepJobId: kept });
      expect(await fixed(kept), `${c.kind} keep #${keep}`).toEqual(keptBefore);
      for (const id of fresh.visits.filter(id => id !== kept)) expect((await job(id)).bookingStatus, `${c.kind} keep #${keep}`).toBe("cancelled");
      expect(await job(fresh.past)).toEqual(pastBefore);
      expect(await bookingOf(fresh.b)).toMatchObject({ recurrence: "one-time", requestedLocalDate: keptBefore.date, requestedLocalTime: "13:00", firstCleaningTotalCents: 17500, futureVisitTotalCents: null });
    }
    // Only when switching a recurring booking to one-time, and only an upcoming appointment of this booking.
    const c = await nativeCustomer(), other = await nativeCustomer();
    await expect((await api()).updateDetails({ bookingId: c.b, recurrence: "biweekly", keepJobId: c.visits[1] })).rejects.toThrow(/only when switching/);
    await expect((await api()).updateDetails({ bookingId: c.b, recurrence: "one-time", keepJobId: c.past })).rejects.toThrow(/no longer upcoming/);
    await expect((await api()).updateDetails({ bookingId: c.b, recurrence: "one-time", keepJobId: other.visits[0] })).rejects.toThrow(/no longer upcoming/);
    expect((await bookingOf(c.b)).recurrence).toBe("weekly");
    // Without a choice, switching works as before.
    await (await api()).updateDetails({ bookingId: c.b, recurrence: "one-time" });
    expect((await bookingOf(c.b)).recurrence).toBe("one-time");
    expect((await job(c.visits[0])).bookingStatus).toBe("assigned");
  });
});
