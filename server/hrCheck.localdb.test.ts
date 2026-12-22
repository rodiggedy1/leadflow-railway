// HR check on a REAL local TiDB (owner-approved 2026-12-20): Amara's and Diego's read-only hr_check over LeadFlow's own
// hiring and payroll records. Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database
// (mysql://root@127.0.0.1:<port>/<db>). Nothing leaves this machine: no texts, no calls. Invented people and teams only.
// Existing tables only (no new ones).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { type ChatRow, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { hrCheck, HR_CHECKS } from "./maya/hrCheck";
import { leadflowPayrollProjection } from "./leadflowJobsRouter";
import { easternToMs } from "./leads/leadFollowUpRules";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = easternToMs(2026, 12, 22, 7, 0); // Tuesday 7:00 AM New York; pay week Sun 12-20 to Sat 12-26
const at = (day: number, hour: number, minute = 0) => new Date(easternToMs(2026, 12, day, hour, minute));
const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
const TABLES = ["candidates", "leadflow_jobs", "cleaner_profiles", "scheduling_teams", "cleaner_portal_job_progress", "leadflow_job_payroll_adjustments", "app_settings",
  "bookings", "booking_assignments", "ops_chat_messages"];
const AMARA: Teammate = { name: "Amara", role: "Hiring", channel: "outbound-sales", place: "the Human resources board" };
const DIEGO: Teammate = { name: "Diego", role: "Payroll", channel: "outbound-sales", place: "the Human resources board" };

let phoneSeq = 0;
async function applicant(first: string, createdAt: Date, extra: Record<string, unknown> = {}) {
  phoneSeq += 1;
  const row = { firstName: first, lastName: "Invented", phone: `+1202555${4000 + phoneSeq}`, email: `${first.toLowerCase()}@example.invalid`, streetAddress: "1 Invented St",
    city: "Arlington", state: "VA", stage: "Application Submitted", hasCleaning: 1, hasBankAccount: 1, isAuthorized: 1, consentBackground: 1, createdAt, ...extra };
  const columns = Object.keys(row);
  await pool.query(`INSERT INTO candidates (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row));
}
async function job(id: number, date: string, teamId: number | null, teamName: string | null, updatedAt: Date, options: { bookingId?: number; status?: string; cents?: number } = {}) {
  await pool.query(`INSERT INTO leadflow_jobs (id, origin, bookingId, jobDate, serviceDateTime, customerName, customerPhone, bookingStatus, teamId, teamName, jobTotalCents, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, '+12025550000', ?, ?, ?, ?, ?)`, [id, options.bookingId ? "native_schedule" : "launch27", options.bookingId ?? null, date, `${date} 09:00`,
    `Customer ${id}`, options.status ?? "assigned", teamId, teamName, options.cents ?? 18000, updatedAt]);
}
async function booking(id: number) {
  await pool.query(`INSERT INTO bookings (id, publicBookingNumber, idempotencyKey, commandHash, source, paymentMethod, customerName, customerPhone, customerEmail, serviceId, serviceName,
    bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents,
    priceSnapshot, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'staff', 'card', ?, '+12025550000', ?, 'std', 'Standard', 2, 1, '[]', '[]', '1 Invented St', '2026-12-01', '09:00',
    'America/New_York', 0, 'v1', 18000, '{}', ?, ?)`, [id, `MIB-${id}`, `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, "c".repeat(64), `Customer B${id}`,
    `b${id}@example.invalid`, at(1, 10), at(1, 10)]);
}
async function completed(jobId: number, profileId: number, teamId: number, when: Date) {
  await pool.query(`INSERT INTO cleaner_portal_job_progress (leadflowJobId, cleanerProfileId, teamId, jobStatus, createdAt, updatedAt) VALUES (?, ?, ?, 'completed', ?, ?)`,
    [jobId, profileId, teamId, when, when]);
}
async function counts() {
  const result: Record<string, number> = {};
  for (const table of TABLES) { const [rows]: any = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``); result[table] = Number(rows[0].n); }
  return result;
}
const row = (authorName: string): ChatRow => ({ id: 1, channel: "outbound-sales", cleanerJobId: null, dmThread: null, authorName, authorRole: "office",
  body: "hr?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });
const names = (section: any) => section.items.map((item: any) => item.name).sort();
const money = (dollars: number) => `${dollars < 0 ? "-" : ""}$${Math.abs(dollars).toFixed(2)}`;

run("HR check on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); // the app's own setting (server/db.ts: local time)
    db = drizzle(pool);
    for (const table of TABLES) await pool.query(`DELETE FROM \`${table}\``);

    // Hiring.
    await applicant("Ana", new Date(NOW - 3 * HOUR), { aiScore: 82, aiSummary: "Two years in hotels" });
    await applicant("Ben", new Date(NOW - 5 * DAY), { stage: "AI Interview", interviewScore: 7, interviewSummary: "Friendly, has a car" });
    await applicant("Cara", new Date(NOW - 8 * DAY), { stage: "Real Interview", interviewScore: 8, scheduledCallAt: at(22, 14) });
    await applicant("Eli", new Date(NOW - 6 * DAY), { stage: "INTERVIEW_NUDGE_2" });
    await applicant("Gus", new Date(NOW - 10 * DAY), { stage: "Background Check", interviewScore: 6, hasBankAccount: 0 });
    await applicant("Zed", new Date(NOW - HOUR), { archived: 1 }); // archived: left out everywhere

    // Payroll: two teams with payout profiles; one team with no profile.
    await pool.query("INSERT INTO scheduling_teams (id, name, launch27TeamId) VALUES (1, 'Team Alba', 501), (2, 'Team Rosa', 502)");
    await pool.query("INSERT INTO cleaner_profiles (id, name, launch27TeamId, payPercent) VALUES (11, 'Team Alba', 501, '50'), (12, 'Team Rosa', 502, '50')");
    await job(1, "2026-12-21", 501, "Team Alba", at(21, 16));
    await job(2, "2026-12-15", 501, "Team Alba", at(18, 9)); // changed three days after it was done, nothing recorded
    await completed(2, 11, 501, at(15, 15));
    await job(3, "2026-12-16", 502, "Team Rosa", at(16, 16));
    await job(5, "2026-12-21", null, null, at(21, 18)); // done, then its team was taken off
    await completed(5, 11, 501, at(21, 15));
    await job(6, "2026-12-20", 509, "Team Nine", at(20, 16)); // no payout profile
    await job(7, "2026-12-26", null, null, at(20, 16)); // later this week: not yet
    await job(8, "2026-12-17", 501, "Team Alba", at(19, 8), { status: "cancelled" }); // done, then cancelled
    await completed(8, 11, 501, at(17, 15));
    await booking(900); await job(20, "2026-12-21", 1, "Team Alba", at(21, 16), { bookingId: 900 }); // Rosa completed it; Alba is paid
    await completed(20, 12, 502, at(21, 15));
    await booking(901); await job(21, "2026-12-16", 1, "Team Alba", at(19, 10), { bookingId: 901 }); // changed later, nothing recorded
    await completed(21, 11, 501, at(16, 15));
    await booking(902); await job(22, "2026-12-16", 1, "Team Alba", at(19, 10), { bookingId: 902 }); // changed later by staff (recorded)
    await completed(22, 11, 501, at(16, 15));
    await pool.query(`INSERT INTO booking_assignments (bookingId, teamId, teamName, status, assignedByAgentId, assignedAt, createdAt, updatedAt) VALUES (902, 1, 'Team Alba', 'assigned', 3, ?, ?, ?)`,
      [at(19, 10), at(19, 10), at(19, 10)]);
    await pool.query(`INSERT INTO leadflow_job_payroll_adjustments (leadflowJobId, amountCents, reason, createdByAgentId, createdByAgentName, createdAt) VALUES
      (2, -1500, 'Left early', 3, 'Jo Park', ?), (3, -50000, 'Damage', 3, 'Jo Park', ?)`, [at(21, 11), at(16, 18)]);
    await pool.query("INSERT INTO app_settings (`key`, value, label) VALUES ('payPercentHistory', ?, 'Pay % history')",
      [JSON.stringify([{ profileId: 12, from: "45", to: "50", effectiveDate: "2026-12-21", at: at(21, 9).getTime(), by: "Jo Park" }])]);
  });
  afterAll(async () => { await pool?.end(); });

  it("Amara's hiring checks from the real candidates table (archived applicants left out, no contact details)", async () => {
    const report: any = await hrCheck(db, NOW);
    expect(names(report.new_applications)).toEqual(["Ana Invented"]);
    expect(report.new_applications.items[0]).toMatchObject({ aiScore: 82, city: "Arlington" });
    expect(names(report.waiting_on_decision)).toEqual(["Ben Invented"]);
    expect(report.interviews_scheduled.items).toEqual([expect.objectContaining({ name: "Cara Invented", day: "today" })]);
    expect(names(report.stuck_applicants)).toEqual(["Eli Invented"]);
    expect(report.missing_requirements.items).toEqual([expect.objectContaining({ name: "Gus Invented", missing: ["No bank account"] })]);
    expect(report.hiring_numbers.appliedLast7Days).toBe(3); // Ana, Ben, Eli (Zed is archived)
    const hiring = JSON.stringify([report.new_applications, report.waiting_on_decision, report.interviews_scheduled, report.stuck_applicants, report.missing_requirements, report.hiring_numbers]);
    expect(hiring).not.toMatch(/Zed|\+1202|example\.invalid|Invented St/);
  });

  it("Diego's payroll checks use the Payroll page's own numbers", async () => {
    const report: any = await hrCheck(db, NOW);
    expect(report.unpaid_cleanings.items.map((item: any) => [item.date, item.why])).toEqual([["2026-12-20", "Its team has no payout profile"], ["2026-12-21", "No team on it"]]);
    expect(report.zero_pay.items.map((item: any) => item.customer)).toEqual(["Customer 3"]);
    expect(report.pay_adjustments.items).toEqual([expect.objectContaining({ customer: "Customer 2", amount: "-$15.00", reason: "Left early", by: "Jo Park" })]);
    expect(report.pay_percent_changes.items).toEqual([expect.objectContaining({ team: "Team Rosa", from: "45%", to: "50%", appliesFrom: "2026-12-21" })]);
    // The totals are what the Payroll page's summary adds up, team by team.
    for (const [weekStart, section] of [["2026-12-13", report.pay_totals.lastPayWeek], ["2026-12-20", report.pay_totals.thisPayWeekSoFar]] as const) {
      const projection = await leadflowPayrollProjection(db as any, weekStart);
      const byTeam = new Map<number, { team: string; cleanings: number; pay: number }>();
      for (const item of projection.jobs) {
        const entry = byTeam.get(item.teamId) ?? { team: item.teamName, cleanings: 0, pay: 0 };
        entry.cleanings += 1; entry.pay += item.finalPay; byTeam.set(item.teamId, entry);
      }
      const expected = Array.from(byTeam.values()).sort((a, b) => a.team.localeCompare(b.team)).map((entry) => ({ team: entry.team, cleanings: entry.cleanings, pay: money(Math.round(entry.pay * 100) / 100) }));
      expect(section.teams).toEqual(expected);
      expect(expected.length).toBeGreaterThan(0);
    }
  });

  it("Diego: pay that changed after the cleaning was done", async () => {
    const report: any = await hrCheck(db, NOW, ["pay_changed_after_done"]);
    const rows = report.pay_changed_after_done.items.map((item: any) => [item.customer, item.problem]).sort((a: any, b: any) => a[0].localeCompare(b[0]));
    expect(rows.map((item: any) => item[0])).toEqual(["Customer 2", "Customer 20", "Customer 21", "Customer 5", "Customer 8"]);
    const problem = (customer: string) => rows.find((item: any) => item[0] === customer)[1];
    expect(problem("Customer 8")).toBe("Dropped off payroll: now cancelled");
    expect(problem("Customer 5")).toBe("Won't be paid: no team on it");
    expect(problem("Customer 20")).toMatch(/Team Rosa completed it; Team Alba is paid/);
    expect(problem("Customer 2")).toMatch(/no staff, customer, AI or team-portal change recorded/);
    expect(problem("Customer 21")).toMatch(/no staff, customer, AI or team-portal change recorded/);
  });

  it("Amara and Diego can run it from chat (all or some checks); nothing is written, texted or called", async () => {
    const before = await counts();
    for (const teammate of [AMARA, DIEGO]) {
      const tools = await createMayaTools(db, row("Jo Park"), { teammate, nowMs: () => NOW });
      expect(tools.definitions.some((tool) => tool.name === "hr_check")).toBe(true);
      const all: any = (await tools.run("hr_check", {})).output;
      expect(Object.keys(all)).toEqual(["today", "yesterday", "payWeek", "note", ...HR_CHECKS]);
      const some: any = (await tools.run("hr_check", { checks: ["pay_totals", "new_applications", "not_a_check"] })).output;
      expect(Object.keys(some)).toEqual(["today", "yesterday", "payWeek", "note", "new_applications", "pay_totals"]);
    }
    expect(await counts()).toEqual(before);
    expect(fakes.sendSms).not.toHaveBeenCalled();
    const source = readFileSync(new URL("./maya/hrCheck.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\bdb\.(insert|update|delete)\(|\b(INSERT|UPDATE|DELETE|REPLACE)\s/);
    expect(source).not.toMatch(/sendSms|openphone|startAgentCall/i);
  });
});
