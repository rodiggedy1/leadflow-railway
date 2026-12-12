// New-assignment text names the real day (owner-approved 2026-12-12). Real local throwaway TiDB (127.0.0.1),
// invented data. Skipped otherwise. Nothing is sent: no network and no texting keys.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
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
let pool: mysql.Pool, db: any, consuelo = 0, maria = 0, seq = 0;
const CONSUELO_L27 = 770701, MARIA_L27 = 770702;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time = "14:30") => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const api = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const CONSUELO = () => ({ id: consuelo, name: "Consuelo Team (fictional)" });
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

run("New-assignment text names the real day", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "cleaner_portal_job_progress", "app_settings", "agents", "cleaner_jobs", "leadflow_job_payroll_adjustments", "step_locks", "field_mgmt_log"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    consuelo = Number(((await db.insert(schedulingTeams).values({ name: "Consuelo Team (fictional)", launch27TeamId: CONSUELO_L27 } as any))[0] as any).insertId);
    maria = Number(((await db.insert(schedulingTeams).values({ name: "Maria Team (fictional)", launch27TeamId: MARIA_L27 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values({ name: "Consuelo Team (fictional)", phone: "+13025550971", language: "en", isActive: 1, payPercent: "50", launch27TeamId: CONSUELO_L27 } as any);
    await db.insert(cleanerProfiles).values({ name: "Maria Team (fictional)", phone: "+13025550972", language: "en", isActive: 1, payPercent: "50", launch27TeamId: MARIA_L27 } as any);
  });
  afterAll(async () => { await pool?.end(); });

  /** The new-assignment text LeadFlow recorded for this appointment (recorded just before it is sent). */
  async function assignmentText(visitId: number) {
    const { cleanerJobs, fieldMgmtLog } = await import("../drizzle/schema");
    for (let i = 0; i < 80; i++) {
      const [row] = await db.select({ sms: fieldMgmtLog.smsSent }).from(fieldMgmtLog).innerJoin(cleanerJobs, eq(cleanerJobs.id, fieldMgmtLog.cleanerJobId))
        .where(and(eq(cleanerJobs.bookingId, -visitId), eq(fieldMgmtLog.step, "assignment_sms" as any)));
      if (row) return row.sms as string;
      await sleep(250);
    }
    return null;
  }

  it("assigning a team to tomorrow's appointment says 'tomorrow'; later days are named; same day still says 'today'", async () => {
    const { reconcileNativeFieldJobs } = await import("./nativeOperationsRefresh");
    const tomorrow = addDays(today(), 1), later = addDays(today(), 3);
    // Days with field jobs already (tomorrow always has them from the 5-minute check; a later day once its list exists).
    await booking({ date: tomorrow, defaultTeam: CONSUELO(), visits: [{ date: tomorrow, team: CONSUELO() }] });
    await booking({ date: later, defaultTeam: CONSUELO(), visits: [{ date: later, team: CONSUELO() }] });
    await reconcileNativeFieldJobs([tomorrow, later], "test");

    const t = await booking({ date: tomorrow });
    const l = await booking({ date: later });
    await reconcileNativeFieldJobs([tomorrow, later], "test");
    await (await api()).assignTeam({ bookingId: t.b, teamId: maria });
    await (await api()).assignTeam({ bookingId: l.b, teamId: maria });
    const tomorrowText = await assignmentText(t.visits[0]);
    const laterText = await assignmentText(l.visits[0]);
    const laterLabel = new Date(`${later}T17:00:00Z`).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
    expect(tomorrowText).toMatch(/^Hey Maria — you've just been assigned a cleaning at 2:30 PM tomorrow\.\n\nBefore you arrive:\n• Review notes\n• Bring full supplies\n• Be ready to check in \+ upload photos\n\nSet your status to "On the Way" in the app\.\n/);
    expect(laterText).toMatch(new RegExp(`^Hey Maria — you've just been assigned a cleaning at 2:30 PM on ${laterLabel}\\.\n`));

    // Same day (only while there is still time left today for the cleaning).
    const etNow = new Date().toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour12: false });
    if (etNow < "23:00") {
      const d = await booking({ date: today() });
      await db.update(leadflowJobs).set({ serviceDateTime: iso(today(), "23:45") }).where(eq(leadflowJobs.id, d.visits[0]));
      await (await api()).assignTeam({ bookingId: d.b, teamId: maria });
      expect(await assignmentText(d.visits[0])).toMatch(/^Hey Maria — you've just been assigned a cleaning at 11:45 PM today\.\n/);
    }
  });
});
