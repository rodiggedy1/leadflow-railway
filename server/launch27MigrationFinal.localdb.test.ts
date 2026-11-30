// The final Launch27 schedules (owner, 2026-11-30): extra visits in one period, different teams per visit, every 4 weeks
// (LeadFlow's own frequency now), unlinked teams with confirmation, forecast-only entries ignored, real duplicates blocked.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real functions, invented customers. Skipped otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
const fakeLaunch27 = vi.hoisted(() => ({ byDate: new Map<string, unknown[]>() }));
vi.mock("./launch27", async importOriginal => ({ ...(await importOriginal<object>()),
  getCompletedBookingsForDate: async (date: string) => { const rows = fakeLaunch27.byDate.get(date) ?? []; return { date, fetched: rows.length, bookings: rows }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, M: typeof import("./launch27MigrationService"), today: string, window: any, teamA = 0, teamB = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const entriesOf = (rows: Launch27Booking[]) => rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const actor = { agentId: 7, agentName: "Fictional Admin" };
const TEAM_A = { id: 880101, title: "L27 Team A", share: 50, bgColor: "#888" }, TEAM_B = { id: 880102, title: "L27 Team B", share: 50, bgColor: "#888" };
const TEAM_GONE = { id: 889999, title: "L27 Team Gone", share: 50, bgColor: "#888" };
let nextId = 9_600_000;
function l27(who: { phone: string; name: string; frequency: string }, date: string, time: string, o: Partial<Launch27Booking> = {}): Launch27Booking {
  return { id: nextId++, phone: who.phone, firstName: who.name, lastName: "Fictional", fullName: `${who.name} (fictional)`, email: `${who.name.toLowerCase()}@example.invalid`,
    serviceDate: iso(date, time), frequency: who.frequency, address: `${who.phone.slice(-2)} Fictional Way, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 150, baseRevenue: 150, bookingStatus: "assigned", completed: false, teams: [TEAM_A], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "Side door (fictional).", staffNotes: "", requestedTeam: null, hasStripeCard: false, stripeCustomerId: null, paymentBrand: null, paymentLast4: null,
    chargesOnHoldCents: 0, chargesOutstandingCents: 0, ...o };
}
const KIM = { phone: "+1 302 555 7201", name: "Kim", frequency: "Weekly" };
const DEE = { phone: "+1 302 555 7202", name: "Dee", frequency: "Weekly" };
const FRAN = { phone: "+1 302 555 7203", name: "Fran", frequency: "Every 4 Weeks" };
const UMA = { phone: "+1 302 555 7204", name: "Uma", frequency: "Every 2 Weeks" };
let kim: Launch27Booking[], dee: Launch27Booking[], fran: Launch27Booking[], uma: Launch27Booking[], forecast: Launch27Booking, all: Launch27Booking[];

run("Migration: the final Launch27 schedules", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "scheduling_teams", "ops_chat_messages", "app_settings", "leadflow_launch27_visit_notes"]) await pool.query(`DELETE FROM \`${table}\``);
    teamA = Number((await db.insert(schedulingTeams).values({ name: "Team A (fictional)", launch27TeamId: TEAM_A.id } as any))[0].insertId);
    teamB = Number((await db.insert(schedulingTeams).values({ name: "Team B (fictional)", launch27TeamId: TEAM_B.id } as any))[0].insertId);
    await db.insert(schedulingTeams).values({ name: "Team Gone (fictional, inactive)", launch27TeamId: TEAM_GONE.id, isActive: 0 } as any);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
    M = await import("./launch27MigrationService");
    today = (await import("./leadflowJobsService")).getEasternBusinessDate();
    window = M.migrationWindow({ days: 60 }, today);
    const s = window.startDate;
    // Kim, weekly: an extra visit in the first week (different time and price), Team A then Team B, and a Launch27 forecast without an ID.
    kim = [l27(KIM, addDays(s, 1), "09:00"), l27(KIM, addDays(s, 3), "14:00", { totalRevenue: 90 }),
      l27(KIM, addDays(s, 8), "09:00", { teams: [TEAM_B] }), l27(KIM, addDays(s, 15), "09:00", { teams: [TEAM_B] })];
    forecast = { ...l27(KIM, addDays(s, 22), "09:00", { teams: [TEAM_B] }), id: null as unknown as number };
    // Dee: two Launch27 visits at the same date and time: a duplicate, not two appointments.
    dee = [l27(DEE, addDays(s, 2), "10:00"), l27(DEE, addDays(s, 2), "10:00"), l27(DEE, addDays(s, 9), "10:00")];
    // Fran: every 4 weeks, $180.
    fran = [2, 30, 58].map(offset => l27(FRAN, addDays(s, offset), "11:00", { totalRevenue: 180, teams: [TEAM_B] }));
    // Uma: every 2 weeks, her Launch27 team has no active LeadFlow team.
    uma = [4, 18, 32].map(offset => l27(UMA, addDays(s, offset), "13:00", { teams: [TEAM_GONE] }));
    all = [...kim, forecast, ...dee, ...fran, ...uma];
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });

  it("preview: extra visit and different teams kept; forecast ignored; duplicate blocked; every 4 weeks is its own frequency; unlinked team asks to confirm", async () => {
    const preview = await M.previewLaunch27Migration(db, entriesOf(all), window, "launch27");
    const by = (name: string) => preview.schedules.find(row => row.customerName.startsWith(name))!;
    expect(by("Kim")).toMatchObject({ status: "ready", recurrence: "weekly", leadflowTeam: { id: teamA }, laterVisitAmountCents: 15000 });
    expect(by("Kim").visits.map(visit => visit.launch27BookingId)).toEqual(kim.map(row => row.id));              // the forecast is not a visit
    expect(by("Kim").flags.map(item => item.code)).toEqual(expect.arrayContaining(["extra_visits", "team_varies"]));
    expect(by("Kim").flags.find(item => item.code === "team_varies")!.message).toContain("Team A (fictional)");
    expect(by("Dee")).toMatchObject({ status: "blocked" });
    expect(by("Dee").flags.map(item => item.code)).toContain("duplicate_visit");
    expect(by("Fran")).toMatchObject({ status: "ready", recurrence: "fourweekly", laterVisitAmountCents: 18000, leadflowTeam: { id: teamB } });
    expect(by("Fran").flags.some(item => item.severity === "blocking")).toBe(false);
    expect(by("Uma")).toMatchObject({ status: "needs_confirmation", leadflowTeam: null });
    expect(by("Uma").flags.find(item => item.code === "team_not_linked")!.message).toMatch(/migrated without a team/);
  });

  it("migrates Kim and Fran exactly; Uma only after confirmation, without a team; Dee never", async () => {
    const entries = entriesOf(all);
    const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
    const key = (name: string) => preview.schedules.find(row => row.customerName.startsWith(name))!.key;
    const first = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: ["Kim", "Dee", "Fran", "Uma"].map(key), confirmDuplicates: [] });
    const outcome = (name: string) => first.outcomes.find(row => row.customerName.startsWith(name))!;
    expect(outcome("Dee").result).toBe("skipped");
    expect(outcome("Uma")).toMatchObject({ result: "skipped" });
    expect(outcome("Uma").reason).toMatch(/^Confirm first: No active LeadFlow team/);

    // Kim: every Launch27 visit exactly (date, time, price, its own team); later visits on Team A (the next visit's team).
    const [kimBooking] = await db.select().from(bookings).where(eq(bookings.id, outcome("Kim").bookingId!));
    expect((await db.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, kimBooking.id)))[0]).toMatchObject({ teamId: teamA });
    const kimVisits = await visitsOf(kimBooking.id);
    const fromLaunch27 = kimVisits.filter((row: any) => row.launch27BookingId !== null);
    expect(fromLaunch27.map((row: any) => [row.jobDate, row.serviceDateTime, row.jobTotalCents, row.teamId])).toEqual(
      kim.map(row => [entriesOf([row])[0].date, row.serviceDate, Math.round(row.totalRevenue * 100), row.teams[0].id === TEAM_A.id ? teamA : teamB]));
    const later = kimVisits.filter((row: any) => row.launch27BookingId === null);
    expect(later[0].jobDate).toBe(entriesOf([forecast])[0].date);                                              // LeadFlow's own visit on the forecast date
    expect(later.filter((row: any) => row.jobDate === later[0].jobDate)).toHaveLength(1);                     // once
    expect(later.every((row: any) => row.teamId === teamA && row.bookingStatus === "assigned" && row.jobTotalCents === 15000)).toBe(true);
    expect(new Set(kimVisits.map((row: any) => `${row.jobDate} ${row.serviceDateTime}`)).size).toBe(kimVisits.length);  // no duplicate appointment
    // The recurring-visit job continues on Team A, adding nothing twice.
    const { extendBookingHorizon, addBusinessDays } = await import("./nativeRecurrenceHorizon");
    expect((await db.transaction((tx: any) => extendBookingHorizon(tx, kimBooking.id, today, addBusinessDays(today, 90)))).created).toEqual([]);

    // Fran: LeadFlow's every-4-weeks frequency, her Launch27 dates exactly, then every 28 days on the same weekday at $180.
    const [franBooking] = await db.select().from(bookings).where(eq(bookings.id, outcome("Fran").bookingId!));
    expect(franBooking).toMatchObject({ recurrence: "fourweekly", firstCleaningTotalCents: 18000, futureVisitTotalCents: 18000 });
    const franVisits = await visitsOf(franBooking.id);
    expect(franVisits.slice(0, 3).map((row: any) => row.jobDate)).toEqual(fran.map(row => entriesOf([row])[0].date));
    const expected: string[] = []; for (let d = addDays(franVisits[2].jobDate, 28); d <= addDays(today, 90); d = addDays(d, 28)) expected.push(d);
    expect(franVisits.slice(3).map((row: any) => row.jobDate)).toEqual(expected);
    expect(franVisits.every((row: any) => row.frequency === "Four-weekly" && row.jobTotalCents === 18000 && row.teamId === teamB)).toBe(true);

    // Uma, confirmed: migrated without a team; every visit unassigned, ready for a team in LeadFlow.
    const confirmed = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: [key("Uma")], confirmDuplicates: [key("Uma")] });
    expect(confirmed.outcomes[0].result).toBe("migrated");
    const [umaBooking] = await db.select().from(bookings).where(eq(bookings.id, confirmed.outcomes[0].bookingId!));
    expect(umaBooking.assignmentStatus).toBe("unassigned");
    expect(await db.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, umaBooking.id))).toEqual([]);
    expect((await visitsOf(umaBooking.id)).every((row: any) => row.teamId === null && row.bookingStatus === "unassigned")).toBe(true);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("sync protection: Launch27's later every-4-weeks visit is recognised (no second copy); imported Launch27 'Every 4 Weeks' visits get no LeadFlow-made recurrence", async () => {
    const { importLaunch27JobsForDate, runEndOfDayLeadflowJobRecurrence, launch27BookingToLeadflowJob } = await import("./leadflowJobsService");
    const franDates = fran.map(row => entriesOf([row])[0].date);
    const nextDate = addDays(franDates[2], 28);
    const launch27Next = l27(FRAN, nextDate, "11:00", { totalRevenue: 180, teams: [TEAM_B] });
    fakeLaunch27.byDate.set(nextDate, [launch27Next]);
    expect(await importLaunch27JobsForDate(nextDate, { markMissing: true })).toMatchObject({ managedInLeadFlow: 1, created: 0, error: null });
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, nextDate))).filter((row: any) => row.customerPhone === "+13025557203")).toHaveLength(1);
    // Another customer still on Launch27, every 4 weeks, visit today: the end-of-day job leaves it alone (as before).
    const other = l27({ phone: "+1 302 555 7299", name: "Ola", frequency: "Every 4 Weeks" }, today, "09:00");
    const { staffNotes: _s, ...values } = launch27BookingToLeadflowJob(other, today);
    await db.insert(leadflowJobs).values(values);
    await runEndOfDayLeadflowJobRecurrence();
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.customerPhone, "+1 302 555 7299")))).toHaveLength(1);
  });

  it("\"Monthly\" in Launch27 but every 28 days (like Rebecca): migrates as every 4 weeks, without a team after confirmation; Launch27's later \"Monthly\" visit is recognised", async () => {
    const REB = { phone: "+1 302 555 7206", name: "Reb", frequency: "Monthly (10%OFF)" };
    const s = window.startDate;
    const reb = [3, 31, 59].map(offset => l27(REB, addDays(s, offset), "10:00", { totalRevenue: 170, teams: [TEAM_GONE] }));
    const entries = entriesOf(reb);
    const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
    const row = preview.schedules.find((schedule: any) => schedule.customerName.startsWith("Reb"))!;
    expect(row).toMatchObject({ status: "needs_confirmation", recurrence: "fourweekly", launch27Frequency: "Monthly (10%OFF)", leadflowTeam: null });
    expect(row.flags.map((flag: any) => flag.code)).not.toContain("every_four_weeks");
    const result = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor, scheduleKeys: [row.key], confirmDuplicates: [row.key] });
    expect(result.outcomes[0].result).toBe("migrated");
    const [rebBooking] = await db.select().from(bookings).where(eq(bookings.id, result.outcomes[0].bookingId!));
    expect(rebBooking).toMatchObject({ recurrence: "fourweekly", assignmentStatus: "unassigned", firstCleaningTotalCents: 17000 });
    const visits = await visitsOf(rebBooking.id);
    const launch27Dates = reb.map(row => entriesOf([row])[0].date);
    expect(visits.slice(0, 3).map((v: any) => v.jobDate)).toEqual(launch27Dates);
    const expected: string[] = []; for (let d = addDays(launch27Dates[2], 28); d <= addDays(today, 90); d = addDays(d, 28)) expected.push(d);
    expect(visits.slice(3).map((v: any) => v.jobDate)).toEqual(expected);                          // then every 28 days
    expect(visits.every((v: any) => v.frequency === "Four-weekly" && v.jobTotalCents === 17000 && v.teamId === null)).toBe(true);
    // Launch27's next visit, still labelled "Monthly", 28 days on: recognised as this booking's (no second copy).
    const { importLaunch27JobsForDate } = await import("./leadflowJobsService");
    const next = addDays(launch27Dates[2], 28);
    fakeLaunch27.byDate.set(next, [l27(REB, next, "10:00", { totalRevenue: 170, teams: [TEAM_GONE] })]);
    expect(await importLaunch27JobsForDate(next, { markMissing: true })).toMatchObject({ managedInLeadFlow: 1, created: 0, error: null });
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, next))).filter((v: any) => v.customerPhone === "+13025557206")).toHaveLength(1);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("team portal (owner, 2026-11-30): each visit is shown to the team on that visit, with its instructions; the booking's team only for a visit without one", async () => {
    await pool.query("DELETE FROM cleaner_profiles WHERE launch27TeamId IN (?, ?)", [TEAM_A.id, TEAM_B.id]);
    const cleanerA = Number((await db.insert(cleanerProfiles).values({ name: "Team A cleaner (fictional)", launch27TeamId: TEAM_A.id, isActive: 1, payPercent: "50" } as any))[0].insertId);
    const cleanerB = Number((await db.insert(cleanerProfiles).values({ name: "Team B cleaner (fictional)", launch27TeamId: TEAM_B.id, isActive: 1, payPercent: "45" } as any))[0].insertId);
    const { listOwnedLeadflowJobs, resolveOwnedLeadflowJob } = await import("./cleanerPortalJobResolver");
    const from = window.startDate, to = addDays(today, 120);
    const seen = async (cleaner: number, bookingId: number) => (await listOwnedLeadflowJobs(cleaner, from, to, "unavailable")).jobs
      .filter(row => row.job.bookingId === bookingId).map(row => row.job.id).sort((a, b) => a - b);
    const ids = (rows: any[]) => rows.map(row => row.id).sort((a, b) => a - b);
    const open = (rows: any[]) => rows.filter(row => !["cancelled", "rescheduled", "missing_from_launch27"].includes(row.bookingStatus) && row.jobDate >= from && row.jobDate <= to);

    // Kim: booking team A; two visits kept on Team B. Each team sees exactly the visits on its team, never the other's.
    const [kimBooking] = await db.select().from(bookings).where(eq(bookings.customerName, kim[0].fullName));
    const kimVisits = open(await visitsOf(kimBooking.id));
    const onB = kimVisits.filter((row: any) => row.teamId === teamB), onA = kimVisits.filter((row: any) => row.teamId === teamA);
    expect(onB.map((row: any) => row.launch27BookingId)).toEqual([kim[2].id, kim[3].id]);
    expect(onA.length + onB.length).toBe(kimVisits.length);
    expect(await seen(cleanerB, kimBooking.id)).toEqual(ids(onB));
    expect(await seen(cleanerA, kimBooking.id)).toEqual(ids(onA));
    // Opening a Team B visit: Team B gets it with its instructions; Team A is refused (before this change it was the other way round).
    const opened = await resolveOwnedLeadflowJob(cleanerB, `leadflow:${onB[0].id}`, "unavailable");
    expect(opened.job.customerNotes).toContain("Side door (fictional).");
    await expect(resolveOwnedLeadflowJob(cleanerA, `leadflow:${onB[0].id}`, "unavailable")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await listOwnedLeadflowJobs(cleanerB, from, to, "unavailable")).jobs.find(row => row.job.id === onB[0].id)!.payPercent).toBe("45"); // the visit team's pay (unchanged rule)

    // A visit without a team falls back to the booking's team (the default), and only that team.
    const spare = onA.at(-1);
    await db.update(leadflowJobs).set({ teamId: null }).where(eq(leadflowJobs.id, spare.id));
    expect(await seen(cleanerA, kimBooking.id)).toContain(spare.id);
    expect(await seen(cleanerB, kimBooking.id)).not.toContain(spare.id);
    await db.update(leadflowJobs).set({ teamId: teamA }).where(eq(leadflowJobs.id, spare.id));

    // An appointment explicitly marked unassigned is shown to no team: not the booking's default team, and not a team
    // still written on the visit.
    for (const values of [{ teamId: null, teamName: null, bookingStatus: "unassigned" }, { bookingStatus: "unassigned" }]) {
      await db.update(leadflowJobs).set(values as any).where(eq(leadflowJobs.id, spare.id));
      expect(await seen(cleanerA, kimBooking.id)).not.toContain(spare.id);
      expect(await seen(cleanerB, kimBooking.id)).not.toContain(spare.id);
      await expect(resolveOwnedLeadflowJob(cleanerA, `leadflow:${spare.id}`, "unavailable")).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await db.update(leadflowJobs).set({ teamId: teamA, teamName: spare.teamName, bookingStatus: spare.bookingStatus }).where(eq(leadflowJobs.id, spare.id));
    expect(await seen(cleanerA, kimBooking.id)).toContain(spare.id);

    // Uma: no team on the booking or its visits: no team sees them until one is assigned in LeadFlow.
    const [umaBooking] = await db.select().from(bookings).where(eq(bookings.customerName, uma[0].fullName));
    expect([...await seen(cleanerA, umaBooking.id), ...await seen(cleanerB, umaBooking.id)]).toEqual([]);

    // Fran: the booking's team changed in the CRM from Team B to Team A (the same steps as bookings.assignTeam):
    // her upcoming visits move to Team A, and the portal follows them.
    const [franBooking] = await db.select().from(bookings).where(eq(bookings.customerName, fran[0].fullName));
    expect(await seen(cleanerB, franBooking.id)).toEqual(ids(open(await visitsOf(franBooking.id))));
    const { syncNativeBookingOperationalProjection } = await import("./bookingLifecycleService");
    await db.transaction(async (tx: any) => {
      const now = new Date();
      await tx.update(bookingAssignments).set({ status: "unassigned", unassignedAt: now, updatedAt: now }).where(eq(bookingAssignments.bookingId, franBooking.id));
      await tx.insert(bookingAssignments).values({ bookingId: franBooking.id, teamId: teamA, teamName: "Team A (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
      await syncNativeBookingOperationalProjection(tx, franBooking, { teamId: teamA, teamName: "Team A (fictional)" });
    });
    const franUpcoming = open(await visitsOf(franBooking.id)).filter((row: any) => row.jobDate >= today);
    expect(franUpcoming.length).toBeGreaterThan(2);
    expect(franUpcoming.every((row: any) => row.teamId === teamA)).toBe(true);
    expect(await seen(cleanerA, franBooking.id)).toEqual(expect.arrayContaining(ids(franUpcoming)));
    expect((await seen(cleanerB, franBooking.id)).filter(id => franUpcoming.some((row: any) => row.id === id))).toEqual([]);
    expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });
});
