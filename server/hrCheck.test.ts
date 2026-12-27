// HR check (owner-approved 2026-12-20): the report from the facts, offline. Invented people and teams only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildHrReport, HR_CHECKS, payWeeks, type Applicant, type HrFacts, type PaidJob, type WeekJob } from "./maya/hrCheck";
import { easternToMs } from "./leads/leadFollowUpRules";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
const NOW = easternToMs(2026, 12, 22, 7, 0); // Tuesday 7:00 AM New York; pay week Sun 12-20 to Sat 12-26
const at = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);

let seq = 1;
const person = (over: Partial<Applicant>): Applicant => ({ id: seq++, name: "Test Person", city: "Arlington", stage: "Application Submitted", createdAtMs: NOW - 2 * DAY,
  aiScore: null, aiSummary: null, interviewDone: false, interviewScore: null, interviewSummary: null, scheduledCallAtMs: null,
  hasCleaning: 1, hasBankAccount: 1, isAuthorized: 1, consentBackground: 1, ...over });
const applicants = [
  person({ name: "Ana Apply", createdAtMs: NOW - 3 * HOUR, aiScore: 82, aiSummary: "Two years in hotels", hasCleaning: 1, consentBackground: null }),
  person({ name: "Ben Done", stage: "AI Interview", createdAtMs: NOW - 5 * DAY, interviewDone: true, interviewScore: 7, interviewSummary: "Friendly, has a car" }),
  person({ name: "Cara Today", stage: "Real Interview", createdAtMs: NOW - 8 * DAY, interviewDone: true, scheduledCallAtMs: at(22, 14) }),
  person({ name: "Dee Tomorrow", stage: "Real Interview", createdAtMs: NOW - 9 * DAY, interviewDone: true, scheduledCallAtMs: at(23, 10) }),
  person({ name: "Hap Later", stage: "Real Interview", createdAtMs: NOW - 9 * DAY, interviewDone: true, scheduledCallAtMs: at(24, 10) }),
  person({ name: "Eli Stuck", stage: "INTERVIEW_NUDGE_2", createdAtMs: NOW - 6 * DAY }),
  person({ name: "Fay Fresh", stage: "INTERVIEW_LINK_SENT", createdAtMs: NOW - 30 * HOUR }),
  person({ name: "Old Ola", stage: "INTERVIEW_NUDGE_2", createdAtMs: NOW - 40 * DAY }),
  person({ name: "Gus NoBank", stage: "Background Check", createdAtMs: NOW - 10 * DAY, interviewDone: true, hasBankAccount: 0, isAuthorized: 0 }),
  person({ name: "Ray Rejected", stage: "Rejected", createdAtMs: NOW - 4 * DAY, hasBankAccount: 0, scheduledCallAtMs: at(22, 16) }),
  person({ name: "Ida Active", stage: "Active", createdAtMs: NOW - 20 * DAY, interviewDone: true, consentBackground: 0 }),
];

const paid = (id: number, teamId: number, teamName: string, jobDate: string, finalPay: number, over: Partial<PaidJob> = {}): PaidJob =>
  ({ id, teamId, teamName, jobDate, customer: `Customer ${id}`, status: "assigned", jobRevenue: 180, manualAdj: 0, finalPay, ...over });
const job = (id: number, jobDate: string, over: Partial<WeekJob> = {}): WeekJob =>
  ({ id, bookingId: null, jobDate, customer: `Customer ${id}`, teamId: 501, teamName: "Team Alba", status: "assigned", priceCents: 18000, updatedAtMs: null, hasPayoutProfile: true, ...over });
const paidJobs = [
  paid(1, 501, "Team Alba", "2026-12-21", 90),
  paid(2, 501, "Team Alba", "2026-12-15", 80),
  paid(3, 502, "Team Rosa", "2026-12-16", 0, { jobRevenue: 0 }),
  paid(4, 502, "Team Rosa", "2026-12-24", 100),
  paid(9, 501, "Team Alba", "2026-12-17", 50),
  paid(10, 501, "Team Alba", "2026-12-18", 50.25),
];
const weekJobs = [
  job(1, "2026-12-21"), job(2, "2026-12-15", { updatedAtMs: at(18, 9) }), job(3, "2026-12-16", { teamId: 502, teamName: "Team Rosa" }),
  job(4, "2026-12-24", { teamId: 502, teamName: "Team Rosa" }),
  job(5, "2026-12-21", { teamId: null, teamName: null }),
  job(6, "2026-12-20", { teamId: 9, teamName: "Team Nine", status: "unassigned" }),
  job(7, "2026-12-26", { teamId: null, teamName: null }),
  job(8, "2026-12-17", { status: "cancelled", updatedAtMs: at(19, 8) }),
  job(9, "2026-12-17", { bookingId: 77, updatedAtMs: at(19, 8) }),
  job(10, "2026-12-18", { updatedAtMs: at(18, 17) }),
  job(11, "2026-12-19", { teamId: 503, teamName: "Team Nova", hasPayoutProfile: false }),
];
const done = (jobId: number, completedAtMs: number, over: Partial<HrFacts["completions"][number]> = {}) =>
  ({ jobId, completedAtMs, completedBy: "Team Alba", completedByPayrollTeamId: 501, recordedChangeAfter: false, ...over });
const facts: HrFacts = {
  applicants, weekJobs, paidJobs,
  adjustments: [
    { jobId: 2, jobDate: "2026-12-15", customer: "Customer 2", teamName: "Team Alba", amountCents: -1500, reason: "Left early", by: "Jo Park", atMs: at(21, 11) },
    { jobId: 1, jobDate: "2026-12-21", customer: "Customer 1", teamName: "Team Alba", amountCents: 2000, reason: "Parking", by: "Jo Park", atMs: at(20, 11) },
  ],
  percentChanges: [
    { team: "Team Rosa", from: "45", to: "50", effectiveDate: "2026-12-21", by: "Jo Park", atMs: at(21, 9) },
    { team: "Team Alba", from: "50", to: "55", effectiveDate: "2026-12-22", by: "Jo Park", atMs: at(22, 6) },
  ],
  completions: [
    done(8, at(17, 15)), // later cancelled
    done(5, at(21, 15)), // its team was taken off
    done(1, at(21, 15), { completedBy: "Team Rosa", completedByPayrollTeamId: 502 }), // paid to another team
    done(2, at(15, 15)), // changed three days later, nothing recorded: a system change
    done(9, at(17, 15), { recordedChangeAfter: true }), // changed later, but staff recorded it
    done(10, at(18, 15)), // changed the same day (status sync): not listed
  ],
};
const run = (checks?: typeof HR_CHECKS[number][]) => buildHrReport({ nowMs: NOW, facts, checks }) as any;
const names = (section: any) => section.items.map((item: any) => item.name).sort();

describe("HR check report", () => {
  it("covers this pay week and last, Sunday to Saturday", () => {
    expect(payWeeks(NOW)).toMatchObject({ today: "2026-12-22", yesterday: "2026-12-21", thisWeek: "2026-12-20", thisWeekEnd: "2026-12-26", lastWeek: "2026-12-13", lastWeekEnd: "2026-12-19" });
    expect(payWeeks(easternToMs(2026, 12, 20, 0, 5)).thisWeek).toBe("2026-12-20");
    expect(payWeeks(easternToMs(2026, 12, 19, 23, 55)).thisWeek).toBe("2026-12-13");
  });

  it("runs all twelve checks when none are named, and only the named ones otherwise", () => {
    const all = run();
    expect(Object.keys(all)).toEqual(["today", "yesterday", "payWeek", "note", ...HR_CHECKS]);
    const some = run(["zero_pay", "new_applications"]);
    expect(Object.keys(some)).toEqual(["today", "yesterday", "payWeek", "note", "new_applications", "zero_pay"]);
  });

  it("Amara: new applications, waiting on a decision, interviews, stuck applicants, missing requirements, numbers", () => {
    const report = run(["new_applications", "waiting_on_decision", "interviews_scheduled", "stuck_applicants", "missing_requirements", "hiring_numbers"]);
    expect(report.new_applications.items).toEqual([expect.objectContaining({ name: "Ana Apply", city: "Arlington", aiScore: 82, aiSummary: "Two years in hotels",
      answers: { cleaningExperience: "Yes", bankAccount: "Yes", workAuthorization: "Yes", backgroundCheckConsent: "Not answered" } })]);
    expect(report.waiting_on_decision.items).toEqual([expect.objectContaining({ name: "Ben Done", step: "AI interview", daysSinceApplied: 5, interviewScore: 7, interviewSummary: "Friendly, has a car" })]);
    expect(report.interviews_scheduled.items.map((item: any) => [item.name, item.day])).toEqual([["Cara Today", "today"], ["Dee Tomorrow", "tomorrow"]]);
    expect(report.stuck_applicants.items).toEqual([expect.objectContaining({ name: "Eli Stuck", step: "AI interview (reminded twice)", daysSinceApplied: 6 })]);
    expect(report.missing_requirements.items).toEqual([expect.objectContaining({ name: "Gus NoBank", missing: ["No bank account", "Not authorized to work"] })]);
    expect(report.hiring_numbers.appliedLast7Days).toBe(5); // Ana, Ben, Eli, Fay, Ray
    expect(report.hiring_numbers.atEachStepNow).toMatchObject({ "Real interview": 3, "AI interview (reminded twice)": 2, Rejected: 1, Active: 1 });
  });

  it("never shows applicants' phone numbers, emails or addresses", () => {
    const text = JSON.stringify(run(["new_applications", "waiting_on_decision", "interviews_scheduled", "stuck_applicants", "missing_requirements"]));
    expect(text).not.toMatch(/phone|email|street|zip/i);
  });

  it("Diego: cleanings that won't be paid, with the reason (future and cancelled cleanings left out)", () => {
    const report = run(["unpaid_cleanings"]);
    expect(report.unpaid_cleanings.items.map((item: any) => [item.date, item.why])).toEqual([
      ["2026-12-19", "Its team has no payout profile"], ["2026-12-20", "Marked unassigned"], ["2026-12-21", "No team on it"]]);
    expect(report.unpaid_cleanings.items[0]).toMatchObject({ week: "last pay week", team: "Team Nova", price: "$180.00" });
  });

  it("Diego: $0 pay, yesterday's adjustments and pay % changes", () => {
    const report = run(["zero_pay", "pay_adjustments", "pay_percent_changes"]);
    expect(report.zero_pay.items).toEqual([expect.objectContaining({ date: "2026-12-16", team: "Team Rosa", pay: "$0.00", week: "last pay week" })]);
    expect(report.pay_adjustments.items).toEqual([expect.objectContaining({ cleaningDate: "2026-12-15", amount: "-$15.00", reason: "Left early", by: "Jo Park" })]);
    expect(report.pay_percent_changes.items).toEqual([expect.objectContaining({ team: "Team Rosa", from: "45%", to: "50%", appliesFrom: "2026-12-21", by: "Jo Park" })]);
  });

  it("Diego: pay totals per team, as the Payroll page adds them up", () => {
    const report = run(["pay_totals"]);
    expect(report.pay_totals.thisPayWeekSoFar).toEqual({ from: "2026-12-20", to: "2026-12-26", total: "$190.00",
      teams: [{ team: "Team Alba", cleanings: 1, pay: "$90.00" }, { team: "Team Rosa", cleanings: 1, pay: "$100.00" }] });
    expect(report.pay_totals.lastPayWeek).toEqual({ from: "2026-12-13", to: "2026-12-19", total: "$180.25",
      teams: [{ team: "Team Alba", cleanings: 3, pay: "$180.25" }, { team: "Team Rosa", cleanings: 1, pay: "$0.00" }] });
  });

  it("Diego: pay that changed after the cleaning was done", () => {
    const report = run(["pay_changed_after_done"]);
    const rows = report.pay_changed_after_done.items.map((item: any) => [item.customer, item.problem]);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual(["Customer 8", "Dropped off payroll: now cancelled"]);
    expect(rows[1]).toEqual(["Customer 5", "Won't be paid: no team on it"]);
    expect(rows[2][1]).toMatch(/^Paid to a different team than the one that completed it \(Team Rosa completed it; Team Alba is paid\)/);
    expect(rows[3][0]).toBe("Customer 2");
    expect(rows[3][1]).toMatch(/after it was done, with no staff, customer, AI or team-portal change recorded/);
    expect(report.pay_changed_after_done.items[3]).toMatchObject({ payNow: "$80.00", completedBy: "Team Alba" });
    expect(report.pay_changed_after_done.about).toMatch(/doesn't save the pay at completion/);
  });

  it("lists every item and says how many there are (owner, 2026-12-27: \"Remove the caps that hide data\")", () => {
    const many = Array.from({ length: 60 }, (_, i) => person({ name: `Many ${i}`, createdAtMs: NOW - HOUR }));
    const report = buildHrReport({ nowMs: NOW, facts: { ...facts, applicants: many }, checks: ["new_applications"] }) as any;
    expect(report.new_applications.total).toBe(60);
    expect(report.new_applications.note).toBeUndefined();
    expect(report.new_applications.items).toHaveLength(60);
    expect(names(report.new_applications)).toHaveLength(60);
  });

  it("is read-only and wired as a lookup for chat and the morning check", () => {
    const source = read("server/maya/hrCheck.ts");
    expect(source).not.toMatch(/\bdb\.(insert|update|delete)\(|\b(INSERT|UPDATE|DELETE|REPLACE)\s/);
    expect(source).not.toMatch(/sendSms|openphone|startAgentCall|updateCandidate/i);
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain('case "hr_check": {');
    expect(tools).toMatch(/const READ_ONLY = \[[^\]]*"hr_check"/);
    expect(read("server/maya/morning.ts")).toMatch(/MORNING_LOOKUPS = \[[^\]]*"hr_check"/);
    // The Payroll page's projection is only exported, not changed.
    expect(read("server/leadflowJobsRouter.ts")).toContain("export async function leadflowPayrollProjection(db: Db, weekStart: string, requestedTeamId?: number) {");
  });
});
