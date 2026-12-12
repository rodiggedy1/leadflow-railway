// The team on an appointment date is the only truth (owner-approved 2026-12-12). Real local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data. Skipped otherwise. Nothing is sent.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { cleanerPortalJobOwnership, findCleanerPortalTeam, NATIVE_VISIT_TEAM_ONLY_FROM } from "./cleanerPortalOwnership";
import { PER_VISIT_TEAM_PAYROLL_FROM } from "./leadflowJobsRouter";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));
// A pause point inside "Assign team"'s own transaction (after it locked the booking and wrote the assignment, before it
// writes the team onto the appointments), so a booking save can be started while the assignment is in progress, exactly
// as when two staff actions overlap. The real code runs unchanged; only the timing is held.
const gate = vi.hoisted(() => ({ armed: false, reached: null as null | (() => void), release: null as null | Promise<void> }));
vi.mock("./bookingNotesService", async importOriginal => {
  const real = await importOriginal<typeof import("./bookingNotesService")>();
  return { ...real, keepingAppointmentInstructions: async (...args: Parameters<typeof real.keepingAppointmentInstructions>) => {
    if (gate.armed) { gate.armed = false; gate.reached?.(); await gate.release; }
    return real.keepingAppointmentInstructions(...args);
  } };
});

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, consuelo = 0, maria = 0, seq = 0;
const CONSUELO_L27 = 770701, MARIA_L27 = 770702;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time = "14:30") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const api = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const CONSUELO = () => ({ id: consuelo, name: "Consuelo Team (fictional)" });
const MARIA = () => ({ id: maria, name: "Maria Team (fictional)" });
/** The appointments the team's portal shows (the same ownership rule as every portal read and action). */
async function portalJobs(l27: number, ids: number[]) {
  const [profile] = await db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, l27));
  const team = await findCleanerPortalTeam(db, profile.id);
  const rows = await db.select({ id: leadflowJobs.id }).from(leadflowJobs).where(and(cleanerPortalJobOwnership(team!)));
  return rows.map((row: { id: number }) => row.id).filter((id: number) => ids.includes(id));
}
const payroll = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller({ req: {}, res: {}, user: null } as any);

/** A booking like Vince Day's: one-time, "Needs attention", one appointment (today unless `date`), no team yet. */
async function booking(input: { date?: string; recurrence?: "one-time" | "weekly"; status?: string; defaultTeam?: { id: number; name: string } | null;
  visits?: Array<{ date: string; team: { id: number; name: string } | null; status?: string }> } = {}) {
  const n = ++seq, date = input.date ?? today(), now = new Date(), recurrence = input.recurrence ?? "one-time";
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-TT${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "popup", status: input.status ?? "needs_attention", availabilityStatus: "requested", assignmentStatus: input.defaultTeam ? "assigned" : "unassigned",
    paymentStatus: "not_started", customerName: `Victor Truth${n} Fictional`, customerPhone: `+1302556${String(100 + n).padStart(4, "0")}`, customerEmail: "victor@example.invalid",
    serviceId: "deep", serviceName: "Deep Cleaning", bedrooms: 3, bathrooms: 2, extras: [], specialRequestNotes: [], address: `${n} Truth Ln`, companyNotes: null,
    requestedLocalDate: date, requestedLocalTime: "14:30", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(date, "14:30", "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 49000, futureVisitTotalCents: recurrence === "one-time" ? null : 45000, priceSnapshot: {},
    bookedByAgentId: 7, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  if (input.defaultTeam) await db.insert(bookingAssignments).values({ bookingId: b, teamId: input.defaultTeam.id, teamName: input.defaultTeam.name, status: "assigned",
    assignedAt: now, createdAt: now, updatedAt: now });
  const visits: number[] = [];
  for (const visit of input.visits ?? [{ date, team: null }]) visits.push(Number(((await db.insert(leadflowJobs).values({
    origin: visit.date === date ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: visit.date, serviceDateTime: iso(visit.date),
    customerName: `Victor Truth${n} Fictional`, customerPhone: `+1302556${String(100 + n).padStart(4, "0")}`, customerEmail: "victor@example.invalid", jobAddress: `${n} Truth Ln`,
    serviceName: "Deep Cleaning", bedrooms: 3, bathrooms: 2, extras: "[]", frequency: nativeBookingFrequency(recurrence),
    bookingStatus: visit.status ?? (visit.team ? "assigned" : "unassigned"), teamId: visit.team?.id ?? null, teamName: visit.team?.name ?? null,
    customerNotes: null, jobTotalCents: 49000 } as any))[0] as any).insertId));
  return { b, visits };
}

run("The team on an appointment date is the only truth", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "cleaner_portal_job_progress", "app_settings", "agents", "cleaner_jobs", "leadflow_job_payroll_adjustments"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    consuelo = Number(((await db.insert(schedulingTeams).values({ name: "Consuelo Team (fictional)", launch27TeamId: CONSUELO_L27 } as any))[0] as any).insertId);
    maria = Number(((await db.insert(schedulingTeams).values({ name: "Maria Team (fictional)", launch27TeamId: MARIA_L27 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: "Consuelo Team (fictional)", phone: "+13025550971", language: "en", isActive: 1, payPercent: "50", launch27TeamId: CONSUELO_L27 } as any);
    await db.insert(cleanerProfiles).values({ name: "Maria Team (fictional)", phone: "+13025550972", language: "en", isActive: 1, payPercent: "50", launch27TeamId: MARIA_L27 } as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; gate.armed = false; });

  it("a booking save that overlaps Assign team never puts the appointment back to Unassigned (the race)", async () => {
    const { b, visits: [visit] } = await booking();
    expect(await job(visit)).toMatchObject({ teamId: null, bookingStatus: "unassigned" });
    let reached!: () => void;
    const atGate = new Promise<void>(resolve => { reached = resolve; });
    let release!: () => void;
    gate.release = new Promise<void>(resolve => { release = resolve; });
    gate.reached = reached; gate.armed = true;

    // 1. Staff picks Consuelo: Assign team locks the booking, records the assignment and pauses before writing the team.
    const assigning = (await api()).assignTeam({ bookingId: b, teamId: consuelo });
    await atGate;
    // 2. Meanwhile an ordinary booking save starts (a price change): it waits for the booking behind Assign team.
    let saveDone = false;
    const saving = (await api()).updateDetails({ bookingId: b, extras: [], firstCleaningTotalCents: 51000 }).finally(() => { saveDone = true; });
    await sleep(1500);
    expect(saveDone).toBe(false);   // the save really is waiting behind Assign team
    // 3. Assign team finishes; then the save goes through.
    release();
    await expect(assigning).resolves.toMatchObject({ teamName: "Consuelo Team (fictional)" });
    await saving;

    // The save changed the price and nothing else: the appointment keeps Consuelo.
    expect(await job(visit)).toMatchObject({ teamId: consuelo, teamName: "Consuelo Team (fictional)", bookingStatus: "assigned", jobTotalCents: 51000 });
    const [assignment] = await db.select().from(bookingAssignments).where(and(eq(bookingAssignments.bookingId, b), eq(bookingAssignments.status, "assigned")));
    expect(assignment).toMatchObject({ teamId: consuelo });
    expect(network.calls).toEqual([]);
  });

  it("Vince's case: an appointment unassigned on its own, then Assign team with the same team gives it that team everywhere", async () => {
    const date = addDays(today(), 3);
    const { b, visits: [visit] } = await booking({ date, defaultTeam: CONSUELO(), visits: [{ date, team: CONSUELO() }] });
    await (await api()).unassignAppointment({ bookingId: b, jobId: visit });
    // Booking default Consuelo, appointment Unassigned: nobody's, everywhere.
    expect(await job(visit)).toMatchObject({ teamId: null, teamName: null, bookingStatus: "unassigned" });
    expect(await portalJobs(CONSUELO_L27, [visit])).toEqual([]);
    expect(await (await payroll()).getPayrollPayoutSummary({ jobId: visit, source: "leadflow" })).toMatchObject({ canAdjust: false, basePayCents: null }); // no team: nobody is paid
    const day = await (await api()).dayAppointments({ date });
    expect(day.appointments.find((item: any) => item.jobId === visit)).toMatchObject({ teamId: null, teamName: null });
    await expect((await api()).teamPortalProfile({ source: "booking", id: b, jobId: visit })).rejects.toMatchObject({ code: "NOT_FOUND", message: "This appointment is unassigned." });

    // Staff picks Consuelo again (the same team as the booking's): the existing Assign team saves it onto the appointment.
    await (await api()).assignTeam({ bookingId: b, teamId: consuelo });
    expect(await job(visit)).toMatchObject({ teamId: consuelo, teamName: "Consuelo Team (fictional)", bookingStatus: "assigned" });
    expect(await portalJobs(CONSUELO_L27, [visit])).toEqual([visit]);
    expect(await portalJobs(MARIA_L27, [visit])).toEqual([]);
    expect(await (await payroll()).getPayrollPayoutSummary({ jobId: visit, source: "leadflow" })).toMatchObject({ canAdjust: true });
    const after = await (await api()).dayAppointments({ date });
    expect(after.appointments.find((item: any) => item.jobId === visit)).toMatchObject({ teamId: consuelo, teamName: "Consuelo Team (fictional)" });
    const appointments = await (await api()).appointments({ bookingId: b });
    expect(appointments.appointments.find((item: any) => item.jobId === visit)).toMatchObject({ teamId: consuelo, teamName: "Consuelo Team (fictional)" });
    expect(await (await api()).teamPortalProfile({ source: "booking", id: b, jobId: visit })).toMatchObject({ jobId: visit, teamName: "Consuelo Team (fictional)" });
    expect(network.calls).toEqual([]);
  });

  it("the portal link is the shown appointment's own team, not the booking's default team", async () => {
    const date = addDays(today(), 4), later = addDays(date, 7);
    const { b, visits: [first, second] } = await booking({ date, recurrence: "weekly", defaultTeam: CONSUELO(), visits: [{ date, team: CONSUELO() }, { date: later, team: MARIA() }] });
    expect(await (await api()).teamPortalProfile({ source: "booking", id: b, jobId: second })).toMatchObject({ source: "booking", id: b, jobId: second, teamName: "Maria Team (fictional)" });
    expect(await (await api()).teamPortalProfile({ source: "booking", id: b, jobId: first })).toMatchObject({ jobId: first, teamName: "Consuelo Team (fictional)" });
    // Without an appointment (as before): the booking's team.
    expect(await (await api()).teamPortalProfile({ source: "booking", id: b })).toMatchObject({ teamName: "Consuelo Team (fictional)" });
    // Another booking's appointment is refused.
    const other = await booking({ date, defaultTeam: MARIA(), visits: [{ date, team: MARIA() }] });
    await expect((await api()).teamPortalProfile({ source: "booking", id: b, jobId: other.visits[0] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("no fallback: an appointment without a team (from the per-visit date) is in no team's portal, older ones keep the old rule", async () => {
    expect(NATIVE_VISIT_TEAM_ONLY_FROM).toBe(PER_VISIT_TEAM_PAYROLL_FROM); // the same date as payroll
    const date = addDays(today(), 5);
    // An appointment with no team but not marked Unassigned (an older save could leave one like that).
    const current = await booking({ date, defaultTeam: CONSUELO(), visits: [{ date, team: null, status: "assigned" }] });
    expect(await portalJobs(CONSUELO_L27, current.visits)).toEqual([]);
    // Before the per-visit date: unchanged (the booking's team), as in payroll.
    const old = await booking({ date: "2026-11-20", defaultTeam: CONSUELO(), visits: [{ date: "2026-11-20", team: null, status: "assigned" }] });
    expect(await portalJobs(CONSUELO_L27, old.visits)).toEqual(old.visits);
  });

  it("ordinary booking saves never change or remove an appointment's team", async () => {
    const date = addDays(today(), 6), later = addDays(date, 7), last = addDays(date, 14);
    const { b, visits } = await booking({ date, recurrence: "weekly", defaultTeam: CONSUELO(),
      visits: [{ date, team: CONSUELO() }, { date: later, team: MARIA() }, { date: last, team: CONSUELO() }] });
    await (await api()).unassignAppointment({ bookingId: b, jobId: visits[2] });
    const before = await Promise.all(visits.map(job));
    await (await api()).updateDetails({ bookingId: b, extras: [], firstCleaningTotalCents: 52000 });
    await (await api()).updateDetails({ bookingId: b, extras: [], companyNotes: "Gate code changed (fictional)" } as any);
    const after = await Promise.all(visits.map(job));
    expect(after.map(row => [row.teamId, row.teamName, row.bookingStatus])).toEqual(before.map(row => [row.teamId, row.teamName, row.bookingStatus]));
    expect(after.map(row => row.teamName)).toEqual(["Consuelo Team (fictional)", "Maria Team (fictional)", null]);
    expect(network.calls).toEqual([]);
  });

  it("the AI (phone and texts) is told the appointment's team, not the booking's default team", async () => {
    const { readVoiceCustomerBookingContext } = await import("./instinct/voiceCustomerBookingLookup");
    const date = addDays(today(), 2);
    const unassigned = await booking({ date, status: "confirmed", defaultTeam: CONSUELO(), visits: [{ date, team: null }] });
    const [row] = await db.select({ phone: bookings.customerPhone }).from(bookings).where(eq(bookings.id, unassigned.b));
    const context = await readVoiceCustomerBookingContext(db, row.phone);
    expect(context.upcomingBooking).toBeTruthy();
    expect(JSON.stringify(context)).not.toContain("Consuelo");
    const other = await booking({ date, status: "confirmed", defaultTeam: CONSUELO(), visits: [{ date, team: MARIA() }] });
    const [row2] = await db.select({ phone: bookings.customerPhone }).from(bookings).where(eq(bookings.id, other.b));
    const context2 = await readVoiceCustomerBookingContext(db, row2.phone);
    expect(context2.upcomingBooking).toMatchObject({ teamName: "Maria Team (fictional)" });
    expect(JSON.stringify(context2)).not.toContain("Consuelo");
  });

  it("Command Chat team card: an Unassigned appointment leaves the team's 'Today's schedule' (Talia Harris, GoGreen)", async () => {
    const date = today();
    // Booking default Consuelo; this appointment Unassigned (like Talia's), plus one Consuelo appointment and one Maria one.
    const talia = await booking({ date, defaultTeam: CONSUELO(), visits: [{ date, team: CONSUELO() }] });
    const kept = await booking({ date, defaultTeam: CONSUELO(), visits: [{ date, team: CONSUELO() }] });
    const elsewhere = await booking({ date, defaultTeam: CONSUELO(), visits: [{ date, team: MARIA() }] });
    const cancelled = await booking({ date, defaultTeam: CONSUELO(), visits: [{ date, team: CONSUELO(), status: "cancelled" }] });
    await (await api()).unassignAppointment({ bookingId: talia.b, jobId: talia.visits[0] });
    const ours = [talia.visits[0], kept.visits[0], elsewhere.visits[0], cancelled.visits[0]];

    // The cause: with no Schedule placement, the Schedule data the card used gives a job the booking's default team
    // (bookingTeamDefault, leadflowScheduleRouter.getSchedule) — so the Unassigned appointment showed on Consuelo's card.
    const { bookingTeamDefault, readBookingAssignmentsForSchedule } = await import("./leadflowScheduleAssignmentDefaults");
    const teams = await db.select().from(schedulingTeams);
    const defaults = await readBookingAssignmentsForSchedule(db, [talia.b]);
    expect(await job(talia.visits[0])).toMatchObject({ teamId: null, bookingStatus: "unassigned" });
    expect(bookingTeamDefault(await job(talia.visits[0]), teams, defaults.get(talia.b))).toMatchObject({ id: consuelo });

    // The fix: the card lists the team's own appointments (the team portal's rule).
    const [profile] = await db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, CONSUELO_L27));
    const jobsApi = (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
    const card = await jobsApi.teamDayRoute({ cleanerProfileId: profile.id, date });
    expect(card?.teamName).toBe("Consuelo Team (fictional)");
    expect(card!.jobs.map((job: any) => job.id).filter((id: number) => ours.includes(id))).toEqual([kept.visits[0]]);
    // Assigned again: back on the card at once.
    await (await api()).assignTeam({ bookingId: talia.b, teamId: consuelo });
    const again = await jobsApi.teamDayRoute({ cleanerProfileId: profile.id, date });
    expect(again!.jobs.map((job: any) => job.id).filter((id: number) => ours.includes(id)).sort()).toEqual([talia.visits[0], kept.visits[0]].sort());
    // Maria's card has only Maria's appointment.
    const [mariaProfile] = await db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, MARIA_L27));
    const maria = await jobsApi.teamDayRoute({ cleanerProfileId: mariaProfile.id, date });
    expect(maria!.jobs.map((job: any) => job.id).filter((id: number) => ours.includes(id))).toEqual([elsewhere.visits[0]]);
    expect(network.calls).toEqual([]);
  });
});
