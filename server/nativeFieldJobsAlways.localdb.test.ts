// Owner, 2026-12-05: every active LeadFlow appointment is on its day's field jobs list without Sync, re-saving or reopening a
// booking; the automatic check never sends anything and never adds a row twice.
// Real local throwaway TiDB (127.0.0.1 only), real code; every send is a recorder. Invented data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq, inArray } from "drizzle-orm";
import { cleanerJobs, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";

const sent = vi.hoisted(() => ({ sms: [] as unknown[], assignmentTexts: [] as number[], network: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { sent.sms.push(args); return { success: false }; } }));
vi.mock("./fieldMgmtEngine", async importOriginal => ({ ...(await importOriginal<object>()),
  maybeTriggerLateAssignmentSms: async (id: number) => { sent.assignmentTexts.push(id); return { triggered: false, reason: "test" }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Fictional Admin", agentEmail: "admin@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, today: string, tomorrow: string, later: string;
let nativeTeam = 0, linkedTeam = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const rowsOn = async (date: string) => db.select().from(cleanerJobs).where(eq(cleanerJobs.jobDate, date));
const rowsFor = async (visitIds: number[]) => db.select().from(cleanerJobs).where(inArray(cleanerJobs.bookingId, visitIds.map(id => -id)));

/** A stored LeadFlow appointment, exactly as the Booking CRM keeps it; nobody saves it again. */
async function appointment(o: { date: string; teamId?: number | null; teamName?: string | null; at?: string; migratedFromLaunch27?: number; status?: string; phone?: string }) {
  const n = ++seq;
  const [res] = await db.insert(leadflowJobs).values({ origin: o.migratedFromLaunch27 ? "launch27_import" : "native", bookingId: 810000 + n, launch27BookingId: o.migratedFromLaunch27 ?? null,
    jobDate: o.date, serviceDateTime: o.at ?? inHours(3), customerName: `Customer ${n} (fictional)`, customerPhone: o.phone ?? `+1302555${String(4000 + n).padStart(4, "0")}`,
    jobAddress: `${n} Fictional Way`, bookingStatus: o.status ?? (o.teamId ? "assigned" : "unassigned"), teamId: o.teamId ?? null, teamName: o.teamName ?? null, jobTotalCents: 15000 });
  return Number(res.insertId);
}
const check = async (dates: string[]) => (await import("./nativeOperationsRefresh")).reconcileNativeFieldJobs(dates, "test check");

run("every Booking CRM appointment is on the field jobs list, automatically", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", (...args: unknown[]) => { sent.network.push(args); throw new Error("network forbidden in this test"); });
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool);
    process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "scheduling_teams", "cleaner_profiles", "cleaner_jobs", "confirmation_calls", "schedule_assignments", "agents"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Fictional Admin', 'admin@example.invalid', 'x', 1, 1)");
    // A team made in LeadFlow (never linked to Launch27) with its phone saved in Settings → Team phones, and a team with a link.
    nativeTeam = Number((await db.insert(schedulingTeams).values({ name: "Native Team (fictional)" } as any))[0].insertId);
    await db.insert(cleanerProfiles).values({ name: "Native Team (fictional)", phone: "+13025558801", isActive: 1 } as any);
    linkedTeam = Number((await db.insert(schedulingTeams).values({ name: "Linked Team (fictional)", launch27TeamId: 770101 } as any))[0].insertId);
    await db.insert(cleanerProfiles).values({ name: "L27 Linked Team", launch27TeamId: 770101, phone: "+13025558802", isActive: 1 } as any);
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    today = getEasternBusinessDate(); tomorrow = addDays(today, 1); later = addDays(today, 5);
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pool?.end(); });
  beforeEach(() => { sent.sms = []; sent.assignmentTexts = []; });

  it("existing appointments never re-saved, on days with NO field jobs: the automatic check puts every one on, sends nothing, and never adds a row twice", async () => {
    expect(await rowsOn(today)).toEqual([]); expect(await rowsOn(tomorrow)).toEqual([]);
    const ids = {
      nativeTeam: await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)" }),
      linkedTeam: await appointment({ date: today, teamId: linkedTeam, teamName: "Linked Team (fictional)" }),
      migratedCustomer: await appointment({ date: today, teamId: linkedTeam, teamName: "Linked Team (fictional)", migratedFromLaunch27: 990001 }),
      unassigned: await appointment({ date: today }),
      tomorrowNewCustomer: await appointment({ date: tomorrow, teamId: nativeTeam, teamName: "Native Team (fictional)" }),
      cancelled: await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)", status: "cancelled" }),
    };
    const { nativeFieldJobsCheckDates } = await import("./nativeOperationsRefresh");
    expect(nativeFieldJobsCheckDates()).toEqual([today, tomorrow]);
    const first = await check(nativeFieldJobsCheckDates());
    expect(first).toMatchObject({ created: 5, removed: 0, errors: [] });
    const rows = await rowsFor(Object.values(ids));
    const byVisit = (id: number) => rows.filter((row: any) => row.bookingId === -id);
    expect(byVisit(ids.nativeTeam)).toMatchObject([{ jobDate: today, teamName: "Native Team (fictional)", teamId: null, bookingStatus: "assigned" }]);
    expect(byVisit(ids.linkedTeam)).toMatchObject([{ jobDate: today, teamId: 770101, bookingStatus: "assigned" }]);
    expect(byVisit(ids.migratedCustomer)).toMatchObject([{ jobDate: today, bookingStatus: "assigned" }]);
    expect(byVisit(ids.unassigned)).toMatchObject([{ jobDate: today, bookingStatus: "unassigned" }]);
    expect(byVisit(ids.tomorrowNewCustomer)).toMatchObject([{ jobDate: tomorrow, bookingStatus: "assigned" }]);
    expect(byVisit(ids.cancelled)).toEqual([]);
    // Nothing is sent: no new-assignment text, no customer text.
    expect(sent.assignmentTexts).toEqual([]); expect(sent.sms).toEqual([]);
    // Again, and several at the same moment (scheduled check + list opened + Instinct): still one row each, nothing sent.
    await Promise.all([check([today, tomorrow]), check([today]), check([today]), check([tomorrow, today])]);
    expect((await rowsFor(Object.values(ids))).length).toBe(5);
    expect((await rowsFor(Object.values(ids))).map((row: any) => row.id).sort()).toEqual(rows.map((row: any) => row.id).sort());
    expect(sent.assignmentTexts).toEqual([]); expect(sent.sms).toEqual([]); expect(sent.network).toEqual([]);
  });

  it("changes made anywhere are reflected without Sync: rescheduled, cancelled, reinstated and re-teamed appointments", async () => {
    const moved = await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)" });
    const cancelled = await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)" });
    const reteamed = await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)" });
    await check([today, tomorrow]);
    expect(await rowsFor([moved, cancelled, reteamed])).toHaveLength(3);
    await db.update(leadflowJobs).set({ jobDate: tomorrow, serviceDateTime: inHours(27) }).where(eq(leadflowJobs.id, moved));
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, cancelled));
    await db.update(leadflowJobs).set({ teamId: linkedTeam, teamName: "Linked Team (fictional)" }).where(eq(leadflowJobs.id, reteamed));
    await check([today, tomorrow]);
    expect(await rowsFor([moved])).toMatchObject([{ jobDate: tomorrow }]);
    expect(await rowsFor([cancelled])).toEqual([]);
    expect(await rowsFor([reteamed])).toMatchObject([{ jobDate: today, teamId: 770101 }]);
    // Reinstated: back on the list.
    await db.update(leadflowJobs).set({ bookingStatus: "assigned" }).where(eq(leadflowJobs.id, cancelled));
    await check([today, tomorrow]);
    expect(await rowsFor([cancelled])).toMatchObject([{ jobDate: today, bookingStatus: "assigned" }]);
    expect(sent.assignmentTexts).toEqual([]); expect(sent.sms).toEqual([]);
  });

  it("a booking change on a day with no field jobs puts it on at once; only the changed booking gets the usual new-assignment text, today only", async () => {
    await pool.query("DELETE FROM cleaner_jobs");
    const changedToday = await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)" });
    const otherToday = await appointment({ date: today, teamId: linkedTeam, teamName: "Linked Team (fictional)" });
    const { refreshNativeOperations } = await import("./nativeOperationsRefresh");
    const visit = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, changedToday)))[0];
    expect((await refreshNativeOperations({ bookingIds: [visit.bookingId] }, "booking change")).dates).toEqual([today]);
    const [changedRow] = await rowsFor([changedToday]);
    const [otherRow] = await rowsFor([otherToday]);
    expect(changedRow).toMatchObject({ bookingStatus: "assigned" }); expect(otherRow).toMatchObject({ bookingStatus: "assigned" });
    expect(sent.assignmentTexts).toEqual([changedRow.id]);                     // not the other appointment swept in
    // A booking for a later day with no field jobs: not texted days early (the list for that day fills when it is opened).
    const laterVisit = await appointment({ date: later, teamId: nativeTeam, teamName: "Native Team (fictional)", at: new Date(Date.parse(`${later}T15:00:00Z`)).toISOString() });
    const laterBooking = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, laterVisit)))[0].bookingId;
    sent.assignmentTexts = [];
    await refreshNativeOperations({ bookingIds: [laterBooking] }, "booking change");
    expect(sent.assignmentTexts).toEqual([]);
    // Opening the field jobs list for that day shows it.
    const list = await (await import("./qualityRouter")).qualityRouter.createCaller(ctx).getJobsForDate({ date: later });
    expect(list.map((job: any) => job.bookingId)).toContain(-laterVisit);
    expect(sent.assignmentTexts).toEqual([]); expect(sent.sms).toEqual([]);
  });

  it("an appointment whose team cannot be worked out this time keeps its row (never removed because of a failed lookup)", async () => {
    const visit = await appointment({ date: today, teamId: nativeTeam, teamName: "Native Team (fictional)" });
    await check([today]);
    const [before] = await rowsFor([visit]);
    // A second active profile with the same name makes the team's profile ambiguous.
    const [dup] = await db.insert(cleanerProfiles).values({ name: "Native Team (fictional)", isActive: 1 } as any);
    const result = await check([today]);
    expect(result.errors.join(" ")).toContain("AMBIGUOUS_NAME");
    expect(await rowsFor([visit])).toMatchObject([{ id: before.id }]);
    await db.delete(cleanerProfiles).where(eq(cleanerProfiles.id, Number(dup.insertId)));
  });
});
