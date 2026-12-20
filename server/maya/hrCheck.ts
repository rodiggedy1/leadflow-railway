/**
 * HR check for the AI teammates (owner-approved 2026-12-20): a read-only lookup for chat and the morning check, for the
 * Human resources board (Amara: hiring, Diego: payroll). It never texts, moves an applicant, changes pay or writes
 * anything. It reads LeadFlow's own records:
 * - the hiring pipeline (candidates; archived applicants are left out; no phone, email or street address), and
 * - payroll exactly as the Payroll page works it out (leadflowPayrollProjection in ../leadflowJobsRouter, unchanged), plus
 *   the pay adjustments, the pay % history and the team app's completion records.
 * Hiring (Amara):
 * - new_applications: applications of the last 24 hours, with the AI score and summary and the requirement answers;
 * - waiting_on_decision: finished the AI interview but still at the AI interview step (nobody moved them on);
 * - interviews_scheduled: interviews scheduled today and tomorrow;
 * - stuck_applicants: applied 3 to 30 days ago and never did the AI interview (after the link and the reminders);
 * - missing_requirements: open applicants of the last 30 days who answered "No" on bank account, work authorization or
 *   background-check consent;
 * - hiring_numbers: applications of the last 7 days, and how many people are at each step now (LeadFlow doesn't record
 *   when someone moved to a step, so this is where people are now, not "hired last week").
 * Payroll (Diego), for this pay week and last (Sunday to Saturday, as the Payroll page):
 * - unpaid_cleanings: cleanings up to today that won't be paid (no team, marked unassigned, or the team has no payout
 *   profile);
 * - zero_pay: cleanings up to today with $0 or negative pay;
 * - pay_adjustments: pay adjustments added yesterday;
 * - pay_percent_changes: pay % changes made yesterday;
 * - pay_totals: pay per team, this pay week so far and last pay week (the Payroll page's numbers);
 * - pay_changed_after_done: cleanings the team marked complete in the team app that then dropped off payroll (now
 *   cancelled, rescheduled or missing from Launch27), moved to another team, lost their team, or whose record changed on
 *   a later day than the cleaning with no staff, customer, AI or team-portal change recorded (a sign of a system change).
 *   LeadFlow doesn't save the pay at completion, so the old amount can't be shown (owner, 2026-12-20: no database change).
 */
import { sql } from "drizzle-orm";
import { addDays, easternDate } from "./paymentsCheck";
import { easternToMs } from "../leads/leadFollowUpRules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const HIRING_CHECKS = ["new_applications", "waiting_on_decision", "interviews_scheduled", "stuck_applicants", "missing_requirements", "hiring_numbers"] as const;
export const PAYROLL_CHECKS = ["unpaid_cleanings", "zero_pay", "pay_adjustments", "pay_percent_changes", "pay_totals", "pay_changed_after_done"] as const;
export const HR_CHECKS = [...HIRING_CHECKS, ...PAYROLL_CHECKS] as const;
export type HrCheck = typeof HR_CHECKS[number];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Owner-approved defaults (2026-12-20). */
export const HR_DEFAULTS = { stuckAfterDays: 3, openApplicantDays: 30, numbersDays: 7, listLimit: 25, completionGraceMinutes: 10 } as const;

/** The AI interview step (the link, its two reminders and the interview itself). */
export const AI_INTERVIEW_STAGES = ["Application Submitted", "AI Interview", "INTERVIEW_LINK_SENT", "INTERVIEW_NUDGE_1", "INTERVIEW_NUDGE_2"] as const;
/** Changes made by a person, the customer, the team portal or the AI (system and Launch27 entries don't explain a change). */
const PERSON_ACTORS = new Set(["staff", "ai", "ai_approved", "customer", "team"]);
const CLOSED_STAGES = new Set(["Rejected", "Onboarding", "Active"]);
const STAGE_LABEL: Record<string, string> = {
  "Application Submitted": "Application submitted", "AI Interview": "AI interview", INTERVIEW_LINK_SENT: "AI interview (link sent)",
  INTERVIEW_NUDGE_1: "AI interview (reminded once)", INTERVIEW_NUDGE_2: "AI interview (reminded twice)", "Real Interview": "Real interview",
  "Background Check": "Background check", "Paid Test Clean": "Paid test clean", Onboarding: "Onboarding", Active: "Active", Rejected: "Rejected",
};
export const stageLabel = (stage: string) => STAGE_LABEL[stage] ?? stage;
/** Statuses the Payroll page leaves out (the same filter as leadflowPayrollProjection). */
export const OFF_PAYROLL_STATUSES = ["cancelled", "rescheduled", "missing_from_launch27"] as const;

export type Applicant = {
  id: number; name: string; city: string | null; stage: string; createdAtMs: number; aiScore: number | null; aiSummary: string | null;
  interviewDone: boolean; interviewScore: number | null; interviewSummary: string | null; scheduledCallAtMs: number | null;
  hasCleaning: number | null; hasBankAccount: number | null; isAuthorized: number | null; consentBackground: number | null;
};
/** One cleaning as the Payroll page pays it. */
export type PaidJob = { id: number; teamId: number; teamName: string; jobDate: string; customer: string; status: string; jobRevenue: number; manualAdj: number; finalPay: number };
/** One cleaning in the two pay weeks (paid or not). */
export type WeekJob = { id: number; bookingId: number | null; jobDate: string; customer: string | null; teamId: number | null; teamName: string | null; status: string; priceCents: number; updatedAtMs: number | null; hasPayoutProfile: boolean };
export type Adjustment = { jobId: number; jobDate: string | null; customer: string | null; teamName: string | null; amountCents: number; reason: string; by: string; atMs: number };
export type PercentChange = { team: string; from: string | null; to: string | null; effectiveDate: string; by: string; atMs: number };
/** A cleaning the team marked complete in the team app. */
export type Completion = { jobId: number; completedAtMs: number; completedBy: string | null; completedByPayrollTeamId: number | null; recordedChangeAfter: boolean };
export type HrFacts = {
  applicants: Applicant[];
  weekJobs: WeekJob[]; paidJobs: PaidJob[]; adjustments: Adjustment[]; percentChanges: PercentChange[]; completions: Completion[];
};

const when = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const daysAgo = (nowMs: number, ms: number) => Math.max(0, Math.floor((nowMs - ms) / DAY));
const money = (dollars: number) => `${dollars < 0 ? "-" : ""}$${Math.abs(dollars).toFixed(2)}`;
const cents = (value: number) => money(value / 100);
const answer = (value: number | null) => value === 1 ? "Yes" : value === 0 ? "No" : "Not answered";
const limited = <T,>(items: T[]) => ({ total: items.length, items: items.slice(0, HR_DEFAULTS.listLimit),
  ...(items.length > HR_DEFAULTS.listLimit ? { note: `Showing the first ${HR_DEFAULTS.listLimit} of ${items.length}.` } : {}) });
const dayStart = (date: string) => { const [y, m, d] = date.split("-").map(Number); return easternToMs(y, m, d); };
/** The Sunday that starts the pay week of a New York date (as the Payroll page). */
export const payWeekStart = (date: string) => addDays(date, -new Date(`${date}T12:00:00Z`).getUTCDay());

/** The pay weeks the check covers for a moment. */
export function payWeeks(nowMs: number) {
  const today = easternDate(nowMs);
  const thisWeek = payWeekStart(today), lastWeek = addDays(thisWeek, -7);
  return { today, yesterday: addDays(today, -1), thisWeek, thisWeekEnd: addDays(thisWeek, 6), lastWeek, lastWeekEnd: addDays(lastWeek, 6) };
}

/** The report from the facts (no database; tested on its own). */
export function buildHrReport(input: { nowMs: number; facts: HrFacts; checks?: HrCheck[] }) {
  const { nowMs, facts } = input;
  const weeks = payWeeks(nowMs);
  const { today, yesterday } = weeks;
  const yesterdayStart = dayStart(yesterday), todayStart = dayStart(today), dayAfterTomorrow = dayStart(addDays(today, 2));
  const wanted = new Set(input.checks?.length ? input.checks : HR_CHECKS);
  const report: Record<string, unknown> = {
    today, yesterday,
    payWeek: `This pay week ${weeks.thisWeek} to ${weeks.thisWeekEnd}; last pay week ${weeks.lastWeek} to ${weeks.lastWeekEnd}.`,
    note: "Read-only: from LeadFlow's hiring pipeline and payroll records (the Payroll page's own numbers). Nothing was texted, moved or changed.",
  };

  // ── Hiring ──
  const live = facts.applicants;
  const early = new Set<string>(AI_INTERVIEW_STAGES);
  const recent = (a: Applicant) => a.createdAtMs >= nowMs - HR_DEFAULTS.openApplicantDays * DAY;
  const person = (a: Applicant) => ({ name: a.name, city: a.city, step: stageLabel(a.stage), applied: when(a.createdAtMs) });
  if (wanted.has("new_applications")) {
    report.new_applications = limited(live.filter((a) => a.createdAtMs >= nowMs - DAY).sort((a, b) => b.createdAtMs - a.createdAtMs).map((a) => ({
      ...person(a), aiScore: a.aiScore, aiSummary: a.aiSummary,
      answers: { cleaningExperience: answer(a.hasCleaning), bankAccount: answer(a.hasBankAccount), workAuthorization: answer(a.isAuthorized), backgroundCheckConsent: answer(a.consentBackground) },
    })));
  }
  if (wanted.has("waiting_on_decision")) {
    report.waiting_on_decision = limited(live.filter((a) => a.interviewDone && early.has(a.stage)).sort((a, b) => a.createdAtMs - b.createdAtMs).map((a) => ({
      ...person(a), daysSinceApplied: daysAgo(nowMs, a.createdAtMs), interviewScore: a.interviewScore, interviewSummary: a.interviewSummary, aiScore: a.aiScore,
    })));
  }
  if (wanted.has("interviews_scheduled")) {
    report.interviews_scheduled = limited(live.filter((a) => a.stage !== "Rejected" && a.scheduledCallAtMs !== null && a.scheduledCallAtMs >= todayStart && a.scheduledCallAtMs < dayAfterTomorrow)
      .sort((a, b) => a.scheduledCallAtMs! - b.scheduledCallAtMs!).map((a) => ({ ...person(a), interviewAt: when(a.scheduledCallAtMs!), day: a.scheduledCallAtMs! < dayStart(addDays(today, 1)) ? "today" : "tomorrow" })));
  }
  if (wanted.has("stuck_applicants")) {
    report.stuck_applicants = limited(live.filter((a) => !a.interviewDone && early.has(a.stage) && recent(a) && a.createdAtMs <= nowMs - HR_DEFAULTS.stuckAfterDays * DAY)
      .sort((a, b) => a.createdAtMs - b.createdAtMs).map((a) => ({ ...person(a), daysSinceApplied: daysAgo(nowMs, a.createdAtMs), interviewScheduled: a.scheduledCallAtMs ? when(a.scheduledCallAtMs) : null })));
  }
  if (wanted.has("missing_requirements")) {
    report.missing_requirements = limited(live.filter((a) => !CLOSED_STAGES.has(a.stage) && recent(a)).map((a) => ({ a, missing: [
      a.hasBankAccount === 0 ? "No bank account" : null, a.isAuthorized === 0 ? "Not authorized to work" : null, a.consentBackground === 0 ? "No background-check consent" : null,
    ].filter((item): item is string => Boolean(item)) })).filter((row) => row.missing.length).sort((x, y) => y.a.createdAtMs - x.a.createdAtMs)
      .map(({ a, missing }) => ({ ...person(a), missing })));
  }
  if (wanted.has("hiring_numbers")) {
    const byStep: Record<string, number> = {};
    for (const a of live) byStep[stageLabel(a.stage)] = (byStep[stageLabel(a.stage)] ?? 0) + 1;
    report.hiring_numbers = {
      appliedLast7Days: live.filter((a) => a.createdAtMs >= nowMs - HR_DEFAULTS.numbersDays * DAY).length,
      atEachStepNow: byStep,
      note: "LeadFlow doesn't record when someone moved to a step, so this shows where people are now (archived applicants left out).",
    };
  }

  // ── Payroll ──
  const paidById = new Map(facts.paidJobs.map((job) => [job.id, job]));
  const upToToday = (job: { jobDate: string }) => job.jobDate <= today;
  const weekOf = (date: string) => date >= weeks.thisWeek ? "this pay week" : "last pay week";
  const active = (job: WeekJob) => !(OFF_PAYROLL_STATUSES as readonly string[]).includes(job.status.trim().toLowerCase());
  const unpaidReason = (job: WeekJob) => job.teamId === null ? "No team on it"
    : job.status.trim().toLowerCase() === "unassigned" ? "Marked unassigned"
      : !job.hasPayoutProfile ? "Its team has no payout profile" : "Not on the Payroll page";
  if (wanted.has("unpaid_cleanings")) {
    report.unpaid_cleanings = limited(facts.weekJobs.filter((job) => active(job) && upToToday(job) && !paidById.has(job.id)).sort((a, b) => a.jobDate.localeCompare(b.jobDate))
      .map((job) => ({ date: job.jobDate, week: weekOf(job.jobDate), customer: job.customer, team: job.teamName, price: cents(job.priceCents), why: unpaidReason(job) })));
  }
  if (wanted.has("zero_pay")) {
    report.zero_pay = limited(facts.paidJobs.filter((job) => upToToday(job) && job.finalPay <= 0).sort((a, b) => a.jobDate.localeCompare(b.jobDate))
      .map((job) => ({ date: job.jobDate, week: weekOf(job.jobDate), customer: job.customer, team: job.teamName, price: money(job.jobRevenue), adjustments: money(job.manualAdj), pay: money(job.finalPay) })));
  }
  if (wanted.has("pay_adjustments")) {
    report.pay_adjustments = limited(facts.adjustments.filter((row) => row.atMs >= yesterdayStart && row.atMs < todayStart).sort((a, b) => a.atMs - b.atMs)
      .map((row) => ({ at: when(row.atMs), cleaningDate: row.jobDate, customer: row.customer, team: row.teamName, amount: cents(row.amountCents), reason: row.reason, by: row.by })));
  }
  if (wanted.has("pay_percent_changes")) {
    report.pay_percent_changes = limited(facts.percentChanges.filter((row) => row.atMs >= yesterdayStart && row.atMs < todayStart).sort((a, b) => a.atMs - b.atMs)
      .map((row) => ({ at: when(row.atMs), team: row.team, from: row.from ? `${row.from}%` : "not set", to: row.to ? `${row.to}%` : "not set", appliesFrom: row.effectiveDate, by: row.by })));
  }
  if (wanted.has("pay_totals")) {
    const totals = (from: string, to: string) => {
      const teams = new Map<string, { team: string; cleanings: number; pay: number }>();
      for (const job of facts.paidJobs.filter((item) => item.jobDate >= from && item.jobDate <= to)) {
        const row = teams.get(String(job.teamId)) ?? { team: job.teamName, cleanings: 0, pay: 0 };
        row.cleanings += 1; row.pay += job.finalPay;
        teams.set(String(job.teamId), row);
      }
      const rows = Array.from(teams.values()).sort((a, b) => a.team.localeCompare(b.team));
      return { from, to, teams: rows.map((row) => ({ team: row.team, cleanings: row.cleanings, pay: money(Math.round(row.pay * 100) / 100) })),
        total: money(Math.round(rows.reduce((sum, row) => sum + row.pay, 0) * 100) / 100) };
    };
    report.pay_totals = { thisPayWeekSoFar: totals(weeks.thisWeek, weeks.thisWeekEnd), lastPayWeek: totals(weeks.lastWeek, weeks.lastWeekEnd),
      note: "The Payroll page's numbers (this pay week includes cleanings scheduled later this week)." };
  }
  if (wanted.has("pay_changed_after_done")) {
    const jobsById = new Map(facts.weekJobs.map((job) => [job.id, job]));
    const rows: Array<Record<string, unknown>> = [];
    for (const done of facts.completions) {
      const job = jobsById.get(done.jobId);
      if (!job) continue;
      const paid = paidById.get(job.id) ?? null;
      const base = { date: job.jobDate, customer: job.customer, completedBy: done.completedBy, completedAt: when(done.completedAtMs), teamNow: job.teamName,
        priceNow: cents(job.priceCents), payNow: paid ? money(paid.finalPay) : "$0.00 (not on payroll)" };
      const status = job.status.trim().toLowerCase();
      if ((OFF_PAYROLL_STATUSES as readonly string[]).includes(status)) { rows.push({ ...base, problem: `Dropped off payroll: now ${status.replace(/_/g, " ")}` }); continue; }
      if (!paid) { rows.push({ ...base, problem: `Won't be paid: ${unpaidReason(job).toLowerCase()}` }); continue; }
      if (done.completedByPayrollTeamId !== null && paid.teamId !== done.completedByPayrollTeamId) {
        rows.push({ ...base, problem: `Paid to a different team than the one that completed it (${done.completedBy ?? "unknown"} completed it; ${paid.teamName} is paid)` });
        continue;
      }
      const changedLaterDay = job.updatedAtMs !== null && job.updatedAtMs > done.completedAtMs + HR_DEFAULTS.completionGraceMinutes * 60_000
        && easternDate(job.updatedAtMs) > job.jobDate;
      if (changedLaterDay && !done.recordedChangeAfter) {
        rows.push({ ...base, problem: `Changed on ${when(job.updatedAtMs!)}, after it was done, with no staff, customer, AI or team-portal change recorded (possible system change; check its price and team)` });
      }
    }
    report.pay_changed_after_done = { ...limited(rows),
      about: "Cleanings in this pay week and last that the team marked complete in the team app. LeadFlow doesn't save the pay at completion, so the old amount can't be shown." };
  }
  return report;
}

// ── Reading the facts (reads only) ──
const rowsOf = (result: unknown): Array<Record<string, unknown>> => {
  const value = result as { rows?: unknown } | unknown[];
  if (Array.isArray(value) && Array.isArray(value[0])) return value[0] as Array<Record<string, unknown>>;
  if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  return Array.isArray((value as { rows?: unknown })?.rows) ? (value as { rows: Array<Record<string, unknown>> }).rows : [];
};
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
};
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
const num = (value: unknown) => value === null || value === undefined || value === "" ? null : Number(value);
const flag = (value: unknown) => value === null || value === undefined ? null : Number(value);

/** Reads the facts. Reads only. */
export async function loadHrFacts(db: Db, nowMs: number): Promise<HrFacts> {
  const weeks = payWeeks(nowMs);
  const applicants: Applicant[] = rowsOf(await db.execute(sql`SELECT id, firstName, lastName, city, stage, createdAt, aiScore, aiSummary, interviewScore, interviewSummary,
      (interviewScore IS NOT NULL OR interviewSummary IS NOT NULL OR interviewTranscript IS NOT NULL) AS interviewDone, scheduledCallAt,
      hasCleaning, hasBankAccount, isAuthorized, consentBackground
    FROM candidates WHERE archived = 0`)).map((row) => ({
    id: Number(row.id), name: [text(row.firstName), text(row.lastName)].filter(Boolean).join(" ") || "Applicant", city: text(row.city), stage: text(row.stage) ?? "Application Submitted",
    createdAtMs: msOf(row.createdAt) ?? 0, aiScore: num(row.aiScore), aiSummary: text(row.aiSummary), interviewDone: Number(row.interviewDone) === 1,
    interviewScore: num(row.interviewScore), interviewSummary: text(row.interviewSummary), scheduledCallAtMs: msOf(row.scheduledCallAt),
    hasCleaning: flag(row.hasCleaning), hasBankAccount: flag(row.hasBankAccount), isAuthorized: flag(row.isAuthorized), consentBackground: flag(row.consentBackground),
  }));

  // The Payroll page's own projection, for both pay weeks (unchanged code).
  const { leadflowPayrollProjection } = await import("../leadflowJobsRouter");
  const paidJobs: PaidJob[] = [];
  for (const weekStart of [weeks.lastWeek, weeks.thisWeek]) {
    const projection = await leadflowPayrollProjection(db, weekStart);
    for (const job of projection.jobs) paidJobs.push({ id: job.id, teamId: job.teamId, teamName: job.teamName, jobDate: job.jobDate, customer: job.customer,
      status: job.status, jobRevenue: job.jobRevenue, manualAdj: job.manualAdj, finalPay: job.finalPay });
  }

  // Every cleaning in the two pay weeks, and whether its team has a payout profile (as the projection joins it).
  const weekJobs: WeekJob[] = rowsOf(await db.execute(sql`SELECT j.id, j.bookingId, j.jobDate, j.customerName, j.teamId, j.teamName, j.bookingStatus, j.jobTotalCents, j.updatedAt,
      (cp.id IS NOT NULL) AS hasProfile
    FROM leadflow_jobs j
    LEFT JOIN scheduling_teams st ON j.bookingId IS NOT NULL AND st.id = j.teamId
    LEFT JOIN cleaner_profiles cp ON (j.bookingId IS NULL AND cp.launch27TeamId = j.teamId) OR (j.bookingId IS NOT NULL AND cp.launch27TeamId = st.launch27TeamId)
    WHERE j.jobDate >= ${weeks.lastWeek} AND j.jobDate <= ${weeks.thisWeekEnd}`)).map((row) => ({
    id: Number(row.id), bookingId: num(row.bookingId), jobDate: String(row.jobDate), customer: text(row.customerName), teamId: num(row.teamId), teamName: text(row.teamName),
    status: text(row.bookingStatus) ?? "", priceCents: Number(row.jobTotalCents ?? 0), updatedAtMs: msOf(row.updatedAt), hasPayoutProfile: Number(row.hasProfile) === 1,
  }));
  const jobById = new Map(weekJobs.map((job) => [job.id, job]));

  const yesterdayStart = new Date(dayStart(weeks.yesterday)), todayStart = new Date(dayStart(weeks.today));
  const adjustments: Adjustment[] = rowsOf(await db.execute(sql`SELECT a.leadflowJobId, a.amountCents, a.reason, a.createdByAgentName, a.createdAt, j.jobDate, j.customerName, j.teamName
    FROM leadflow_job_payroll_adjustments a LEFT JOIN leadflow_jobs j ON j.id = a.leadflowJobId
    WHERE a.createdAt >= ${yesterdayStart} AND a.createdAt < ${todayStart}`)).map((row) => ({
    jobId: Number(row.leadflowJobId), jobDate: text(row.jobDate), customer: text(row.customerName), teamName: text(row.teamName),
    amountCents: Number(row.amountCents), reason: text(row.reason) ?? "", by: text(row.createdByAgentName) ?? "Staff", atMs: msOf(row.createdAt) ?? 0,
  }));

  const profiles = new Map<number, { name: string; payrollTeamId: number | null }>();
  for (const row of rowsOf(await db.execute(sql`SELECT id, name, launch27TeamId FROM cleaner_profiles`))) {
    profiles.set(Number(row.id), { name: text(row.name) ?? `Profile ${row.id}`, payrollTeamId: num(row.launch27TeamId) });
  }
  const { loadPayPercentHistory } = await import("../payPercentHistory");
  const history = await loadPayPercentHistory(db);
  const percentChanges: PercentChange[] = [];
  for (const [profileId, changes] of Array.from(history.entries())) {
    for (const change of changes) percentChanges.push({ team: profiles.get(profileId)?.name ?? `Profile ${profileId}`, from: change.from, to: change.to,
      effectiveDate: change.effectiveDate, by: change.by, atMs: change.at });
  }

  // Team-app completions of these cleanings; for a LeadFlow booking, whether anyone recorded a change after completion.
  const completions: Completion[] = [];
  if (weekJobs.length) {
    const completedRows = rowsOf(await db.execute(sql`SELECT leadflowJobId, cleanerProfileId, updatedAt FROM cleaner_portal_job_progress
      WHERE jobStatus = 'completed' AND leadflowJobId IN (${sql.join(weekJobs.map((job) => sql`${job.id}`), sql`, `)})`));
    const { bookingActivity } = await import("../bookingActivityService");
    const activityCache = new Map<number, Array<{ at: number; category: string; actorType: string }>>();
    for (const row of completedRows) {
      const job = jobById.get(Number(row.leadflowJobId));
      const completedAtMs = msOf(row.updatedAt);
      if (!job || completedAtMs === null) continue;
      const profile = profiles.get(Number(row.cleanerProfileId)) ?? null;
      let recordedChangeAfter = false;
      const changedLater = job.updatedAtMs !== null && job.updatedAtMs > completedAtMs + HR_DEFAULTS.completionGraceMinutes * 60_000 && easternDate(job.updatedAtMs) > job.jobDate;
      if (changedLater && job.bookingId !== null) {
        if (!activityCache.has(job.bookingId)) {
          const activity = await bookingActivity(db, job.bookingId);
          activityCache.set(job.bookingId, (activity?.entries ?? []).map((entry) => ({ at: entry.at, category: entry.category, actorType: entry.actorType })));
        }
        recordedChangeAfter = activityCache.get(job.bookingId)!.some((entry) => entry.at > completedAtMs && PERSON_ACTORS.has(entry.actorType)
          && entry.category !== "notification" && entry.category !== "import");
      }
      completions.push({ jobId: job.id, completedAtMs, completedBy: profile?.name ?? null, completedByPayrollTeamId: profile?.payrollTeamId ?? null, recordedChangeAfter });
    }
  }
  return { applicants, weekJobs, paidJobs, adjustments, percentChanges, completions };
}

/** The check for the AI teammates. Reads only. */
export async function hrCheck(db: Db, nowMs: number, checks?: HrCheck[]) {
  return buildHrReport({ nowMs, facts: await loadHrFacts(db, nowMs), checks });
}
