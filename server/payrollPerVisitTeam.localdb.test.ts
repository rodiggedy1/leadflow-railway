// Payroll per appointment team (owner-approved 2026-11-30): from PER_VISIT_TEAM_PAYROLL_FROM each native appointment is
// paid to the team on that appointment, with the existing calculation and that team's existing payout percentage.
// Unassigned appointments earn no pay; nothing is counted twice; earlier pay weeks are unchanged.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real payroll procedures, invented data. Skipped otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { bookingAssignments, bookings, cleanerProfiles, leadflowJobPayrollAdjustments, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { calculateEffectivePayroll } from "./payrollCalculator";

vi.mock("./_core/agentAuth", () => ({ getAgentFromRequest: vi.fn(async () => ({ agentId: 1, agentName: "Fictional Admin", agentEmail: "a@example.invalid", isAdmin: true })) }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: vi.fn(async () => { throw new Error("no texts in this test"); }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, caller: any;
const L27_A = 880401, L27_B = 880402;
let teamA = 0, teamB = 0, seq = 0;
const ids: Record<string, number> = {};
const WEEK = "2026-12-06", OLD_WEEK = "2026-11-15";      // a pay week under the new rule, and an earlier one

async function booking(name: string, team: number) {
  const n = ++seq, now = new Date();
  const [ins] = await db.insert(bookings).values({ publicBookingNumber: `B-PAY${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: name, customerPhone: `+130255588${String(n).padStart(2, "0")}`, customerEmail: "pay@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Payroll Way`, companyNotes: null, requestedLocalDate: OLD_WEEK, requestedLocalTime: "10:00",
    requestedTimeZone: "America/New_York", requestedStartAt: 0, recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 15000, futureVisitTotalCents: 15000,
    priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const id = Number(ins.insertId);
  await db.insert(bookingAssignments).values({ bookingId: id, teamId: team, teamName: team === teamA ? "Pay Team A" : "Pay Team B", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  return id;
}
async function visit(key: string, bookingId: number | null, jobDate: string, teamId: number | null, cents: number, bookingStatus = "completed") {
  const teamName = teamId === null ? null : teamId === teamA ? "Pay Team A" : teamId === teamB ? "Pay Team B" : "L27 Pay Team B";
  const [ins] = await db.insert(leadflowJobs).values({ origin: bookingId === null ? "launch27_import" : "native_booking", bookingId, launch27BookingId: bookingId === null ? 9_900_000 + (++seq) : null,
    jobDate, serviceDateTime: `${jobDate}T15:00:00.000Z`, customerName: `Payroll ${key}`, bookingStatus, teamId, teamName, jobTotalCents: cents, hasStripeCard: 0 } as any);
  ids[key] = Number(ins.insertId);
}
const pay = (jobDate: string, cents: number, percent: number, adjustmentCents = 0) =>
  calculateEffectivePayroll({ jobDate, jobRevenue: cents / 100, payPercent: percent, manualAdjustment: adjustmentCents / 100 }).finalPay;
const round = (value: number) => Math.round(value * 100) / 100;

run("Payroll: each appointment paid to its own team", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_assignments", "scheduling_teams", "cleaner_profiles", "leadflow_job_payroll_adjustments"]) await pool.query(`DELETE FROM \`${table}\``);
    teamA = Number((await db.insert(schedulingTeams).values({ name: "Pay Team A", launch27TeamId: L27_A } as any))[0].insertId);
    teamB = Number((await db.insert(schedulingTeams).values({ name: "Pay Team B", launch27TeamId: L27_B } as any))[0].insertId);
    await db.insert(cleanerProfiles).values([{ name: "Pay Team A", launch27TeamId: L27_A, isActive: 1, payPercent: "50" }, { name: "Pay Team B", launch27TeamId: L27_B, isActive: 1, payPercent: "40" }] as any);
    // Ordinary booking (Team A on the booking and every appointment).
    const ordinary = await booking("Payroll Ordinary (fictional)", teamA);
    await visit("o1", ordinary, "2026-12-08", teamA, 20000); await visit("o2", ordinary, "2026-12-12", teamA, 18000, "assigned");
    await visit("oOld", ordinary, "2026-11-17", teamA, 20000);
    // Mixed booking (booking team A): one appointment on A, one on B, one marked unassigned (stale team B), one without a team.
    const mixed = await booking("Payroll Mixed (fictional)", teamA);
    await visit("m1", mixed, "2026-12-07", teamA, 15000); await visit("m2", mixed, "2026-12-09", teamB, 15000);
    await visit("m3", mixed, "2026-12-10", teamB, 15000, "unassigned"); await visit("m4", mixed, "2026-12-11", null, 15000, "unassigned");
    await visit("mOld", mixed, "2026-11-18", teamB, 15000);                                 // earlier week: the old rule (not paid)
    // An imported Launch27 job on Team B (unchanged rule) and an adjustment on the Team B appointment.
    await visit("imp", null, "2026-12-08", L27_B, 10000);
    await db.insert(leadflowJobPayrollAdjustments).values({ leadflowJobId: ids.m2, amountCents: 500, reason: "Fictional bonus", createdByAgentId: 1, createdByAgentName: "Fictional Admin", createdAt: new Date() } as any);
    const { leadflowJobsRouter } = await import("./leadflowJobsRouter");
    caller = leadflowJobsRouter.createCaller({ req: {}, res: {}, user: null } as any);
  });
  afterAll(async () => { await pool?.end(); });

  it("dumps the payroll results (used to compare before and after the change)", async () => {
    const out: Record<string, unknown> = {};
    for (const week of [WEEK, OLD_WEEK]) {
      out[`summary ${week}`] = (await caller.getPayrollSummary({ weekStart: week })).rows;
      for (const team of [L27_A, L27_B]) out[`detail ${week} ${team}`] = await caller.getPayrollTeamDetail({ weekStart: week, teamId: team }).catch((e: any) => e.code);
    }
    for (const key of Object.keys(ids)) out[`payout ${key}`] = await caller.getPayrollPayoutSummary({ jobId: ids[key], source: "leadflow" }).catch((e: any) => e.code);
    if (process.env.PAYROLL_DUMP) writeFileSync(process.env.PAYROLL_DUMP, JSON.stringify(out, (k, v) => k === "leadflowJobId" || k === "id" ? undefined : v, 2));
  });

  it("a mixed-team booking pays each appointment to its own team; unassigned appointments earn nothing; nothing counted twice", async () => {
    const team = async (l27: number) => caller.getPayrollTeamDetail({ weekStart: WEEK, teamId: l27 });
    const a = await team(L27_A), b = await team(L27_B);
    expect(a.jobs.map((j: any) => j.id).sort()).toEqual([ids.m1, ids.o1, ids.o2].sort());
    expect(b.jobs.map((j: any) => j.id).sort()).toEqual([ids.m2, ids.imp].sort());
    const all = [...a.jobs, ...b.jobs].map((j: any) => j.id);
    expect(new Set(all).size).toBe(all.length);                                             // no appointment twice
    expect(all).not.toContain(ids.m3); expect(all).not.toContain(ids.m4);                   // unassigned: no pay
    // The existing calculation with each team's own percentage (A 50%, B 40%), adjustments included once.
    expect(a.jobs.find((j: any) => j.id === ids.m1)).toMatchObject({ payoutPct: 50, finalPay: pay("2026-12-07", 15000, 50) });
    expect(b.jobs.find((j: any) => j.id === ids.m2)).toMatchObject({ payoutPct: 40, manualAdj: 5, finalPay: pay("2026-12-09", 15000, 40, 500) });
    expect(a.totalFinalPay).toBe(round(pay("2026-12-07", 15000, 50) + pay("2026-12-08", 20000, 50) + pay("2026-12-12", 18000, 50)));
    expect(b.totalFinalPay).toBe(round(pay("2026-12-09", 15000, 40, 500) + pay("2026-12-08", 10000, 40)));
    const summary = await caller.getPayrollSummary({ weekStart: WEEK });
    expect(summary.rows.map((r: any) => [r.teamId, r.jobs, r.finalPay])).toEqual(
      expect.arrayContaining([[L27_A, 3, a.totalFinalPay], [L27_B, 2, b.totalFinalPay]]));
    // The per-appointment payout box: Team B's appointment uses Team B's percentage; the unassigned one has no pay.
    expect(await caller.getPayrollPayoutSummary({ jobId: ids.m2, source: "leadflow" })).toMatchObject({ canAdjust: true, basePayCents: Math.round(pay("2026-12-09", 15000, 40) * 100), adjustmentCents: 500 });
    expect(await caller.getPayrollPayoutSummary({ jobId: ids.m3, source: "leadflow" })).toMatchObject({ canAdjust: false, unavailableReason: "This appointment is unassigned.", basePayCents: null });
  });

  it("an earlier pay week is calculated exactly as before (the previous rule)", async () => {
    const a = await caller.getPayrollTeamDetail({ weekStart: OLD_WEEK, teamId: L27_A });
    expect(a.jobs.map((j: any) => j.id)).toEqual([ids.oOld]);
    await expect(caller.getPayrollTeamDetail({ weekStart: OLD_WEEK, teamId: L27_B })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await caller.getPayrollPayoutSummary({ jobId: ids.mOld, source: "leadflow" })).toMatchObject({ canAdjust: false, unavailableReason: "This native booking no longer has an active assignment to the stored team." });
  });
});
