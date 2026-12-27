/**
 * Quality check for the AI teammates (owner-approved 2026-12-20): a read-only lookup for chat and the morning check.
 * It never texts, assigns, changes or charges anything. Ten checks:
 * - new_complaints: complaints recorded in the last 24 hours (LeadFlow's quality records: texts, calls, emails, ratings,
 *   cleaner sign-offs), with whether we texted the customer since and any reclean or refund;
 * - open_complaints: complaints still open after 48 hours with no reclean and no refund recorded;
 * - complaint_customers_tomorrow: customers who complained in the last 60 days and have a cleaning tomorrow;
 * - low_ratings: 1-3 star ratings given yesterday with no text from us since (and nothing recorded on the complaint);
 * - requested_team / avoided_team: today's or tomorrow's notes clearly ask for (or not to send) a team and the assignment
 *   differs (the schedule's own team-request reader, shared/scheduleTeamRequest.ts, via readScheduleDaySignals); also a
 *   saved preferred team that isn't assigned, or a saved don't-send team that is, in the next 7 days (owner, 2026-12-25);
 * - same_team_after_complaint: the team a customer complained about in the last 90 days is with them today or tomorrow;
 * - called_out_team: a team marked off today or tomorrow on the schedule (a cleaner's text or staff) still has cleanings
 *   that day;
 * - first_time_low_team: a first-time customer today or tomorrow is with one of the 3 lowest-scoring teams of the latest
 *   published leaderboard week;
 * Today and tomorrow for these five team checks (owner, 2026-12-20: "just include today and tomorrow, that's it"); each
 * item says which day. complaint_customers_tomorrow stays tomorrow only. requested_team also lists, for the 5 days after
 * tomorrow, cleanings whose booking has a saved preferred team that isn't the team assigned (owner-approved 2026-12-25,
 * "Approve team plan": a 7-day look for preferred teams).
 * - team_trends: teams with 2+ complaints in 7 days, and the 3 lowest scores of the latest published week.
 * Only complaints about cleaning quality or team service count against a team (the leaderboard's own rule).
 * What counts as a complaint (owner, 2026-12-20): only a problem with the cleaning or with how the cleaners behaved.
 * Getting in (door codes, keys, lockboxes), arrival or timing, scheduling, billing and office problems are not
 * complaints: the last 24 hours of those are listed apart, in other_customer_issues, each with what it is about.
 */
import { sql } from "drizzle-orm";
import { isArrivalOrSchedulingOnly, mentionsCleaning } from "../../shared/teamQualityIncidents";
import { addDays, easternDate } from "./paymentsCheck";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const QUALITY_CHECKS = ["new_complaints", "open_complaints", "complaint_customers_tomorrow", "low_ratings", "requested_team", "avoided_team",
  "same_team_after_complaint", "called_out_team", "first_time_low_team", "team_trends"] as const;
export type QualityCheck = typeof QUALITY_CHECKS[number];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Owner-approved defaults (2026-12-20). */
export const QUALITY_DEFAULTS = { complaintCustomerDays: 60, sameTeamDays: 90, lowestTeams: 3, trendDays: 7, trendComplaints: 2, openAfterHours: 48 } as const;
/** A safety bound on the complaint records read at once (open ones never age out); the report says so when it's reached. */
export const QUALITY_SAFETY_ROWS = 5000;
const TEAM_CATEGORIES = new Set(["cleaning_quality", "team_service"]);
const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const OUR_ROLES = new Set(["assistant", "agent", "office", "admin", "staff", "system_outbound"]);
const ABOUT: Record<string, string> = { cleaning_quality: "cleaning quality", team_service: "team service", office_service: "office service",
  pricing_billing: "pricing or billing", scheduling: "scheduling", other: "other" };
const HOW: Record<string, string> = { sms: "text", email: "email", call: "call", rating: "rating", signoff: "cleaner sign-off", review: "review", staff: "staff" };

export type Complaint = { id: number; reportedAtMs: number; phone10: string | null; customer: string | null; channel: string; category: string; severity: string;
  said: string | null; teamId: number | null; teamName: string | null; cleaningDate: string | null; status: string; reclean: string; refund: string };
export type LowRating = { id: number; reportedAtMs: number; rating: number; phone10: string | null; customer: string | null; teamName: string | null; cleaningDate: string | null;
  complaintStatus: string; reclean: string; refund: string };
export type TeamRequest = { kind: "want" | "avoid"; teamId: number; teamName: string; quote: string };
export type TomorrowJob = { jobId: number; customer: string; phone10: string | null; time: string | null; teamId: number | null; teamName: string | null;
  teamRequest: TeamRequest | null; firstTime: boolean; day?: "today" | "tomorrow" };
export type LeaderboardWeek = { weekStart: string; teams: Array<{ teamId: number; name: string; total: number }> } | null;
export type QualityFacts = { complaints: Complaint[]; ratings: LowRating[]; lastTextedAt: Map<string, number>; tomorrow: TomorrowJob[];
  offTeams: Map<number, string | null>; leaderboard: LeaderboardWeek;
  /** Today's cleanings and teams marked off today, for the five team checks (owner, 2026-12-20). */
  today?: TomorrowJob[]; offTeamsToday?: Map<number, string | null>;
  /** Cleanings from today through 7 days ahead whose booking's saved preferred team isn't the team assigned (owner-approved 2026-12-25). */
  preferredAhead?: PreferredAheadJob[];
  /** Cleanings from today through 7 days ahead with a team the customer is tagged don't send (owner, 2026-12-25). */
  avoidedAhead?: AvoidedAheadJob[];
  /** The complaint records reached QUALITY_SAFETY_ROWS (older ones not read). */
  complaintsCapped?: boolean };
export type PreferredAheadJob = { date: string; jobId: number; customer: string; phone10: string | null; time: string | null; teamName: string | null; preferred: string; quote: string | null };
export type AvoidedAheadJob = { date: string; jobId: number; customer: string; phone10: string | null; time: string | null; teamName: string; quote: string | null };

const digits10 = (phone: unknown) => { const d = String(phone ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : null; };
const phoneLabel = (phone10: string | null) => phone10 ? `(${phone10.slice(0, 3)}) ${phone10.slice(3, 6)}-${phone10.slice(6)}` : null;
const clip = (text: string | null | undefined, max = 200) => !text ? null : text.length > max ? `${text.slice(0, max - 1)}…` : text;
const when = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const daysAgo = (nowMs: number, ms: number) => Math.max(0, Math.floor((nowMs - ms) / DAY));
// Owner, 2026-12-27: "Remove the caps that hide data" — every row.
const limited = <T,>(items: T[]) => ({ total: items.length, items });
const complaintView = (complaint: Complaint) => ({ customer: complaint.customer, phone: phoneLabel(complaint.phone10), reported: when(complaint.reportedAtMs),
  how: HOW[complaint.channel] ?? complaint.channel, about: ABOUT[complaint.category] ?? complaint.category, severity: complaint.severity,
  ...(complaint.said ? { said: complaint.said } : {}), team: complaint.teamName, ...(complaint.cleaningDate ? { cleaningDate: complaint.cleaningDate } : {}) });
// Getting in: door/gate/garage/alarm codes, lockboxes, keypads, no key, locked out, "couldn't get in".
const ACCESS = /\b(?:(?:door|gate|garage|alarm|access|entry|building|lock ?box|key ?pad) ?codes?|lock ?box(?:es)?|key ?pad|no key|locked out|let (?:them|the cleaners|the team|us) in|(?:couldn'?t|could not|can'?t|cannot|unable to|didn'?t|did not) (?:get|gain|go) (?:in|inside|into|access)(?! touch))\b/i;
/** A problem with getting in, and nothing about the cleaning itself. */
export function isAccessOnly(text: string | null | undefined): boolean {
  const value = (text ?? "").replace(/[’‘]/g, "'");
  return ACCESS.test(value) && !mentionsCleaning(value);
}
/** A complaint: about the cleaning or the cleaners, not only about getting in, arrival, timing or scheduling. */
export function isComplaint(complaint: Pick<Complaint, "category" | "said">): boolean {
  return TEAM_CATEGORIES.has(complaint.category) && !isAccessOnly(complaint.said) && !isArrivalOrSchedulingOnly(complaint.said);
}
/** What a customer issue that isn't a complaint is about. */
export function issueAbout(complaint: Pick<Complaint, "category" | "said">): string {
  if (isAccessOnly(complaint.said)) return "getting in (access)";
  if (TEAM_CATEGORIES.has(complaint.category) && isArrivalOrSchedulingOnly(complaint.said)) return "arrival or timing";
  return ABOUT[complaint.category] ?? complaint.category;
}
const jobView = (job: TomorrowJob) => job.day === "today"
  ? { day: "today", customer: job.customer, phone: phoneLabel(job.phone10), ...(job.time ? { time: job.time } : {}), teamToday: job.teamName ?? "no team assigned" }
  : { ...(job.day ? { day: "tomorrow" } : {}), customer: job.customer, phone: phoneLabel(job.phone10), ...(job.time ? { time: job.time } : {}), teamTomorrow: job.teamName ?? "no team assigned" };

/** The report from the facts (no database; tested on its own). */
export function buildQualityReport(input: { today: string; nowMs: number; facts: QualityFacts; checks?: QualityCheck[] }) {
  const { today, nowMs, facts } = input;
  const tomorrow = addDays(today, 1), yesterday = addDays(today, -1);
  const wanted = new Set(input.checks?.length ? input.checks : QUALITY_CHECKS);
  const textedSince = (phone10: string | null, ms: number) => Boolean(phone10 && (facts.lastTextedAt.get(phone10) ?? 0) > ms);
  const complaints = facts.complaints.filter(isComplaint);
  const byPhone = new Map<string, Complaint[]>();
  for (const complaint of complaints) if (complaint.phone10) byPhone.set(complaint.phone10, [...(byPhone.get(complaint.phone10) ?? []), complaint]);
  // The five team checks look at today's and tomorrow's cleanings, today first (owner, 2026-12-20).
  const teamDays: TomorrowJob[] = [...(facts.today ?? []).map((job) => ({ ...job, day: "today" as const })), ...facts.tomorrow.map((job) => ({ ...job, day: "tomorrow" as const }))];
  const teamCovers = `today (${today}) and tomorrow (${tomorrow})`;
  const report: Record<string, unknown> = { today, tomorrow,
    note: "From LeadFlow's own records (quality records, schedule, notes, texts, published leaderboard). Read-only: nothing was texted, assigned or changed." };
  if (facts.complaintsCapped) report.more = `Only the newest ${QUALITY_SAFETY_ROWS} complaint records were read; older open complaints may be missing.`;

  if (wanted.has("new_complaints")) {
    const items = complaints.filter((complaint) => complaint.reportedAtMs >= nowMs - DAY).sort((a, b) => b.reportedAtMs - a.reportedAtMs)
      .map((complaint) => ({ ...complaintView(complaint), textedBackSince: textedSince(complaint.phone10, complaint.reportedAtMs), reclean: complaint.reclean, refund: complaint.refund,
        status: complaint.status }));
    report.new_complaints = { covers: "the last 24 hours", rule: "only problems with the cleaning or with how the cleaners behaved", ...limited(items) };
    const others = facts.complaints.filter((complaint) => !isComplaint(complaint) && complaint.reportedAtMs >= nowMs - DAY).sort((a, b) => b.reportedAtMs - a.reportedAtMs)
      .map((complaint) => ({ ...complaintView(complaint), about: issueAbout(complaint), textedBackSince: textedSince(complaint.phone10, complaint.reportedAtMs), status: complaint.status }));
    report.other_customer_issues = { covers: "the last 24 hours",
      note: "Not complaints: problems with getting in, arrival or timing, scheduling, billing or the office. Call each what it is about, never a complaint.", ...limited(others) };
  }
  if (wanted.has("open_complaints")) {
    const items = complaints.filter((complaint) => complaint.status === "open" && complaint.reportedAtMs <= nowMs - QUALITY_DEFAULTS.openAfterHours * HOUR
      && complaint.reclean === "none" && complaint.refund === "none").sort((a, b) => a.reportedAtMs - b.reportedAtMs)
      .map((complaint) => ({ ...complaintView(complaint), daysOpen: daysAgo(nowMs, complaint.reportedAtMs), textedBackSince: textedSince(complaint.phone10, complaint.reportedAtMs) }));
    report.open_complaints = { rule: `open for more than ${QUALITY_DEFAULTS.openAfterHours} hours with no reclean and no refund recorded`, ...limited(items) };
  }
  if (wanted.has("complaint_customers_tomorrow")) {
    const items = facts.tomorrow.flatMap((job) => {
      const recent = (job.phone10 ? byPhone.get(job.phone10) ?? [] : []).filter((complaint) => complaint.reportedAtMs >= nowMs - QUALITY_DEFAULTS.complaintCustomerDays * DAY)
        .sort((a, b) => b.reportedAtMs - a.reportedAtMs);
      if (!recent.length) return [];
      const latest = recent[0];
      return [{ ...jobView(job), complaints: recent.length, latestComplaint: { daysAgo: daysAgo(nowMs, latest.reportedAtMs), about: ABOUT[latest.category] ?? latest.category,
        teamComplainedAbout: latest.teamName, ...(latest.said ? { said: latest.said } : {}) } }];
    });
    report.complaint_customers_tomorrow = { date: tomorrow, covers: `complaints in the last ${QUALITY_DEFAULTS.complaintCustomerDays} days`, ...limited(items) };
  }
  if (wanted.has("low_ratings")) {
    const given = facts.ratings.filter((rating) => rating.rating >= 1 && rating.rating <= 3 && easternDate(rating.reportedAtMs) === yesterday);
    const items = given.filter((rating) => !textedSince(rating.phone10, rating.reportedAtMs) && rating.complaintStatus === "open" && rating.reclean === "none" && rating.refund === "none")
      .map((rating) => ({ customer: rating.customer, phone: phoneLabel(rating.phone10), stars: rating.rating, rated: when(rating.reportedAtMs), team: rating.teamName,
        ...(rating.cleaningDate ? { cleaningDate: rating.cleaningDate } : {}) }));
    report.low_ratings = { date: yesterday, lowRatings: given.length, rule: "1-3 stars, no text from us since and nothing recorded on the complaint", ...limited(items) };
  }
  if (wanted.has("requested_team")) {
    const asked = teamDays.filter((job) => job.teamRequest?.kind === "want" && job.teamRequest.teamId !== job.teamId);
    const items = asked.map((job) => ({ ...jobView(job), asked: job.teamRequest!.teamName, notes: job.teamRequest!.quote }));
    // Saved preferred teams, today through the next 7 days (owner-approved 2026-12-25); a cleaning already listed from its notes once.
    const listed = new Set(asked.map((job) => job.jobId));
    const ahead = (facts.preferredAhead ?? []).filter((job) => !listed.has(job.jobId)).map((job) => ({ day: job.date, customer: job.customer, phone: phoneLabel(job.phone10), ...(job.time ? { time: job.time } : {}),
      teamThatDay: job.teamName ?? "no team assigned", asked: job.preferred, notes: job.quote ?? "Preferred team" }));
    report.requested_team = { covers: `${teamCovers}; saved preferred teams through ${addDays(today, 7)}`, ...limited([...items, ...ahead]) };
  }
  if (wanted.has("avoided_team")) {
    const notSent = teamDays.filter((job) => job.teamRequest?.kind === "avoid" && job.teamRequest.teamId === job.teamId);
    const items = notSent.map((job) => ({ ...jobView(job), notes: job.teamRequest!.quote }));
    // Saved don't-send teams, today through the next 7 days (owner, 2026-12-25); a cleaning already listed from its notes once.
    const listed = new Set(notSent.map((job) => job.jobId));
    const ahead = (facts.avoidedAhead ?? []).filter((job) => !listed.has(job.jobId)).map((job) => ({ day: job.date, customer: job.customer, phone: phoneLabel(job.phone10), ...(job.time ? { time: job.time } : {}),
      teamThatDay: job.teamName, notes: job.quote ?? "Don't send" }));
    report.avoided_team = { covers: `${teamCovers}; saved don't-send teams through ${addDays(today, 7)}`, ...limited([...items, ...ahead]) };
  }
  if (wanted.has("same_team_after_complaint")) {
    const items = teamDays.flatMap((job) => {
      if (job.teamId === null || !job.phone10) return [];
      const match = (byPhone.get(job.phone10) ?? []).filter((complaint) => complaint.teamId === job.teamId && TEAM_CATEGORIES.has(complaint.category)
        && complaint.reportedAtMs >= nowMs - QUALITY_DEFAULTS.sameTeamDays * DAY).sort((a, b) => b.reportedAtMs - a.reportedAtMs)[0];
      return match ? [{ ...jobView(job), complained: when(match.reportedAtMs), about: ABOUT[match.category], ...(match.said ? { said: match.said } : {}) }] : [];
    });
    report.same_team_after_complaint = { cleanings: teamCovers, covers: `complaints in the last ${QUALITY_DEFAULTS.sameTeamDays} days`, ...limited(items) };
  }
  if (wanted.has("called_out_team")) {
    const teams = new Map<string, { day: "today" | "tomorrow"; team: string; markedOff: string | null; cleanings: ReturnType<typeof jobView>[] }>();
    for (const job of teamDays) {
      const off = job.day === "today" ? facts.offTeamsToday ?? new Map<number, string | null>() : facts.offTeams;
      if (job.teamId === null || !off.has(job.teamId)) continue;
      const key = `${job.day}:${job.teamId}`;
      const entry = teams.get(key) ?? { day: job.day ?? "tomorrow", team: job.teamName ?? `team ${job.teamId}`, markedOff: off.get(job.teamId) ?? null, cleanings: [] };
      entry.cleanings.push(jobView(job));
      teams.set(key, entry);
    }
    report.called_out_team = { covers: teamCovers, rule: "marked off that day on the schedule (from a cleaner's text or by staff) but still has cleanings that day", ...limited(Array.from(teams.values())) };
  }
  const ranked = facts.leaderboard?.teams.slice().sort((a, b) => a.total - b.total || a.name.localeCompare(b.name)) ?? [];
  const lowest = ranked.slice(0, QUALITY_DEFAULTS.lowestTeams);
  const lowestIds = new Set(lowest.map((team) => team.teamId));
  const noLeaderboard = "No leaderboard week is published yet, so team scores can't be checked.";
  if (wanted.has("first_time_low_team")) {
    const items = facts.leaderboard ? teamDays.filter((job) => job.firstTime && job.teamId !== null && lowestIds.has(job.teamId))
      .map((job) => ({ ...jobView(job), teamScore: lowest.find((team) => team.teamId === job.teamId)!.total })) : [];
    report.first_time_low_team = { covers: teamCovers, ...(facts.leaderboard ? { lowestTeams: lowest.map((team) => team.name), scoresFrom: `the week of ${facts.leaderboard.weekStart}` }
      : { note: noLeaderboard }), ...limited(items) };
  }
  if (wanted.has("team_trends")) {
    const counts = new Map<number, { team: string; complaints: number }>();
    for (const complaint of complaints) {
      if (complaint.teamId === null || !TEAM_CATEGORIES.has(complaint.category) || complaint.reportedAtMs < nowMs - QUALITY_DEFAULTS.trendDays * DAY) continue;
      const entry = counts.get(complaint.teamId) ?? { team: complaint.teamName ?? `team ${complaint.teamId}`, complaints: 0 };
      entry.complaints += 1; counts.set(complaint.teamId, entry);
    }
    report.team_trends = {
      complaintsInLast7Days: Array.from(counts.values()).filter((entry) => entry.complaints >= QUALITY_DEFAULTS.trendComplaints).sort((a, b) => b.complaints - a.complaints),
      ...(facts.leaderboard ? { lowestScores: lowest.map((team) => ({ team: team.name, score: team.total })), scoresFrom: `the week of ${facts.leaderboard.weekStart}` } : { lowestScores: [], note: noLeaderboard }),
    };
  }
  return report;
}

// ── Reading the records (read-only) ────────────────────────────────────────────────────────────────────────────────

async function rowsOf(db: Db, query: ReturnType<typeof sql>): Promise<Array<Record<string, any>>> {
  const result = await db.execute(query);
  const first = Array.isArray(result) ? result[0] : (result as { rows?: unknown[] }).rows;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
}
const PHONE10 = (column: ReturnType<typeof sql>) => sql`RIGHT(REGEXP_REPLACE(COALESCE(${column}, ''), '[^0-9]', ''), 10)`;
const inList = (values: Array<string | number>) => sql.join(values.map((value) => sql`${value}`), sql`, `);
const json = (value: unknown): any => { try { return typeof value === "string" ? JSON.parse(value) : Buffer.isBuffer(value) ? JSON.parse(value.toString("utf8")) : value; } catch { return null; } };
const startClock = (serviceDateTime: unknown) => /\b(\d{1,2}:\d{2})/.exec(String(serviceDateTime ?? ""))?.[1] ?? null;
const turnMs = (turn: any) => { const value = turn?.ts ?? turn?.timestamp ?? turn?.at; const ms = typeof value === "number" ? value : Date.parse(String(value ?? "")); return Number.isFinite(ms) ? ms : 0; };

export async function loadQualityFacts(db: Db, nowMs: number, checks: Set<QualityCheck>): Promise<QualityFacts> {
  const today = easternDate(nowMs), tomorrow = addDays(today, 1);
  const needTomorrow = ["complaint_customers_tomorrow", "requested_team", "avoided_team", "same_team_after_complaint", "called_out_team", "first_time_low_team"].some((check) => checks.has(check as QualityCheck));
  const needToday = ["requested_team", "avoided_team", "same_team_after_complaint", "called_out_team", "first_time_low_team"].some((check) => checks.has(check as QualityCheck));
  const needLeaderboard = checks.has("first_time_low_team") || checks.has("team_trends");
  const teams = await rowsOf(db, sql`SELECT id, name, launch27TeamId FROM scheduling_teams`);
  const teamName = new Map(teams.map((team) => [Number(team.id), String(team.name)]));
  const byLaunch27 = new Map<number, number[]>();
  for (const team of teams) if (team.launch27TeamId != null) byLaunch27.set(Number(team.launch27TeamId), [...(byLaunch27.get(Number(team.launch27TeamId)) ?? []), Number(team.id)]);

  // Complaints: one row per complaint (not further messages about it), never dismissed ones or bare supporting signals.
  // Owner, 2026-12-27: "Remove the caps that hide data" — every row: the other reads below have no row limit (each has its
  // own dates or phones); this one keeps a safety bound because open complaints never age out, and says when it's reached.
  const since = nowMs - Math.max(QUALITY_DEFAULTS.sameTeamDays, QUALITY_DEFAULTS.complaintCustomerDays) * DAY;
  const complaintRows = await rowsOf(db, sql`SELECT t.id, t.reportedAtMs, t.channel, t.category, t.severity, t.evidenceQuote, t.evidenceText, t.teamId, t.status, t.recleanStatus, t.refundStatus,
      COALESCE(t.customerPhone, j.customerPhone) AS phone, COALESCE(t.customerName, j.customerName) AS customer, j.jobDate
    FROM team_quality_incidents t LEFT JOIN leadflow_jobs j ON j.id = t.leadflowJobId
    WHERE t.primaryId IS NULL AND t.status <> 'dismissed' AND t.category <> 'unclassified' AND (t.reportedAtMs >= ${since} OR t.status = 'open')
    ORDER BY t.reportedAtMs DESC LIMIT ${QUALITY_SAFETY_ROWS}`);
  const complaintsCapped = complaintRows.length >= QUALITY_SAFETY_ROWS;
  const complaints: Complaint[] = complaintRows.map((row) => ({ id: Number(row.id), reportedAtMs: Number(row.reportedAtMs), phone10: digits10(row.phone), customer: row.customer ?? null,
    channel: String(row.channel), category: String(row.category), severity: String(row.severity), said: clip(row.evidenceQuote ?? row.evidenceText), teamId: row.teamId == null ? null : Number(row.teamId),
    teamName: row.teamId == null ? null : teamName.get(Number(row.teamId)) ?? null, cleaningDate: row.jobDate ?? null, status: String(row.status),
    reclean: String(row.recleanStatus), refund: String(row.refundStatus) }));

  // Low ratings from the customer portal (each rating is its own record, merged into a complaint when there is one).
  const ratings: LowRating[] = !checks.has("low_ratings") ? [] : (await rowsOf(db, sql`SELECT t.id, t.reportedAtMs, t.sourceRef, j.customerName, j.customerPhone, j.teamName, j.jobDate,
      p.status, p.recleanStatus, p.refundStatus
    FROM team_quality_incidents t LEFT JOIN leadflow_jobs j ON j.id = t.leadflowJobId LEFT JOIN team_quality_incidents p ON p.id = COALESCE(t.primaryId, t.id)
    WHERE t.detector = 'portal_rating' AND t.reportedAtMs >= ${nowMs - 3 * DAY} ORDER BY t.reportedAtMs DESC`)).map((row) => ({
    id: Number(row.id), reportedAtMs: Number(row.reportedAtMs), rating: Number(json(row.sourceRef)?.rating) || 0, phone10: digits10(row.customerPhone), customer: row.customerName ?? null,
    teamName: row.teamName ?? null, cleaningDate: row.jobDate ?? null, complaintStatus: String(row.status ?? "open"), reclean: String(row.recleanStatus ?? "none"), refund: String(row.refundStatus ?? "none") }));

  // The day's cleanings (the schedule's own list) with the team that goes: a LeadFlow visit's own team, a Launch27
  // import's team by its Launch27 team ID (the team app's ownership rule, server/cleanerPortalOwnership.ts).
  // Tomorrow's for every check that needs it; today's too for the five team checks (owner, 2026-12-20).
  const dayJobs = async (date: string): Promise<TomorrowJob[]> => {
    const jobRows = (await rowsOf(db, sql`SELECT id, bookingId, customerName, customerPhone, serviceDateTime, teamId, teamName, bookingStatus FROM leadflow_jobs
      WHERE jobDate = ${date} ORDER BY serviceDateTime, id`)).filter((row) => !INACTIVE.has(String(row.bookingStatus ?? "").trim().toLowerCase()));
    let requests = new Map<number, TeamRequest>();
    if (jobRows.length && (checks.has("requested_team") || checks.has("avoided_team"))) {
      const { readScheduleDaySignals } = await import("../scheduleDaySignals");
      requests = new Map((await readScheduleDaySignals(db, date, nowMs)).flatMap((signal: any) => signal.teamRequest
        ? [[signal.jobId, { kind: signal.teamRequest.kind, teamId: signal.teamRequest.teamId, teamName: signal.teamRequest.teamName, quote: signal.teamRequest.quote }] as [number, TeamRequest]] : []));
    }
    const phones = Array.from(new Set(jobRows.map((row) => digits10(row.customerPhone)).filter((phone): phone is string => Boolean(phone))));
    const returning = new Set<string>();
    if (phones.length && checks.has("first_time_low_team")) {
      for (const row of await rowsOf(db, sql`SELECT DISTINCT ${PHONE10(sql`customerPhone`)} AS phone10 FROM leadflow_jobs WHERE jobDate < ${date}
          AND LOWER(TRIM(bookingStatus)) NOT IN ('cancelled', 'canceled', 'rescheduled', 'missing_from_launch27', 'skipped') AND ${PHONE10(sql`customerPhone`)} IN (${inList(phones)})`)) returning.add(String(row.phone10));
      for (const row of await rowsOf(db, sql`SELECT DISTINCT ${PHONE10(sql`customerPhone`)} AS phone10 FROM cleaner_jobs WHERE jobDate < ${date}
          AND ${PHONE10(sql`customerPhone`)} IN (${inList(phones)})`)) returning.add(String(row.phone10));
    }
    return jobRows.map((row) => {
      const raw = row.teamId == null ? null : Number(row.teamId);
      const matches = raw === null ? [] : row.bookingId == null ? byLaunch27.get(raw) ?? [] : teamName.has(raw) ? [raw] : [];
      const teamId = matches.length === 1 ? matches[0] : null;
      const phone10 = digits10(row.customerPhone);
      return { jobId: Number(row.id), customer: String(row.customerName ?? "a customer"), phone10, time: startClock(row.serviceDateTime), teamId,
        teamName: teamId !== null ? teamName.get(teamId) ?? null : row.teamName ?? null, teamRequest: requests.get(Number(row.id)) ?? null,
        firstTime: Boolean(phone10 && !returning.has(phone10)) };
    });
  };
  const tomorrowJobs: TomorrowJob[] = needTomorrow ? await dayJobs(tomorrow) : [];
  const todayJobs: TomorrowJob[] = needToday ? await dayJobs(today) : [];

  // Saved preferred teams, today through 7 days ahead (owner-approved 2026-12-25): LeadFlow bookings only, where the
  // assigned team differs (or none is assigned). Saved don't-send teams (owner, 2026-12-25): where that team is assigned.
  // Unreadable preferences: left out, the rest of the report is unchanged.
  const preferredAhead: PreferredAheadJob[] = [];
  const avoidedAhead: AvoidedAheadJob[] = [];
  if (checks.has("requested_team") || checks.has("avoided_team")) {
    const aheadRows = (await rowsOf(db, sql`SELECT id, bookingId, jobDate, customerName, customerPhone, serviceDateTime, teamId, teamName, bookingStatus FROM leadflow_jobs
      WHERE jobDate >= ${today} AND jobDate <= ${addDays(today, 7)} AND bookingId IS NOT NULL ORDER BY jobDate, serviceDateTime, id`))
      .filter((row) => !INACTIVE.has(String(row.bookingStatus ?? "").trim().toLowerCase()) && String(row.bookingStatus ?? "").trim().toLowerCase() !== "completed");
    if (aheadRows.length) {
      const { readAvoidedTeams, readTeamPreferences } = await import("../teams/teamPreferences");
      const bookingIdsAhead = aheadRows.map((row) => Number(row.bookingId));
      const [preferences, avoided] = await Promise.all([
        checks.has("requested_team") ? readTeamPreferences(db, bookingIdsAhead).catch(() => new Map()) : new Map(),
        checks.has("avoided_team") ? readAvoidedTeams(db, bookingIdsAhead).catch(() => new Map()) : new Map()]);
      for (const row of aheadRows) {
        const preference = preferences.get(Number(row.bookingId));
        const assigned = row.teamId == null ? null : Number(row.teamId);
        const notSent = assigned === null ? undefined : (avoided.get(Number(row.bookingId)) ?? []).find((one: { teamId: number | null }) => one.teamId === assigned) as { quote: string | null } | undefined;
        if (notSent && assigned !== null) avoidedAhead.push({ date: String(row.jobDate), jobId: Number(row.id), customer: String(row.customerName ?? "a customer"),
          phone10: digits10(row.customerPhone), time: startClock(row.serviceDateTime), teamName: teamName.get(assigned) ?? row.teamName ?? `Team ${assigned}`, quote: clip(notSent.quote) });
        if (!preference || preference.teamId == null || preference.teamId === assigned) continue;
        preferredAhead.push({ date: String(row.jobDate), jobId: Number(row.id), customer: String(row.customerName ?? "a customer"), phone10: digits10(row.customerPhone),
          time: startClock(row.serviceDateTime), teamName: assigned !== null ? teamName.get(assigned) ?? row.teamName ?? null : null,
          preferred: teamName.get(preference.teamId) ?? preference.teamName ?? `Team ${preference.teamId}`, quote: clip(preference.quote) });
      }
    }
  }

  // Teams marked off that day on the schedule page (a cleaner's text records it there too, with its note).
  const offTeamsOn = async (date: string) => {
    const off = new Map<number, string | null>();
    for (const row of await rowsOf(db, sql`SELECT teamId FROM team_day_unavailability WHERE date = ${date}`)) off.set(Number(row.teamId), null);
    for (const row of await rowsOf(db, sql`SELECT teamId, isAvailable, note FROM team_day_override WHERE date = ${date}`)) {
      if (Number(row.isAvailable) === 0) off.set(Number(row.teamId), clip(row.note) ?? null);
      else if (Number(row.isAvailable) === 1 && off.get(Number(row.teamId)) === null) off.delete(Number(row.teamId));
    }
    return off;
  };
  const offTeams = checks.has("called_out_team") ? await offTeamsOn(tomorrow) : new Map<number, string | null>();
  const offTeamsToday = checks.has("called_out_team") ? await offTeamsOn(today) : new Map<number, string | null>();

  // When we last texted each customer (the customer's text conversations), for "texted back since".
  const lastTextedAt = new Map<string, number>();
  const textPhones = Array.from(new Set([...complaints.filter((complaint) => complaint.reportedAtMs >= nowMs - 30 * DAY || complaint.status === "open").map((complaint) => complaint.phone10),
    ...ratings.map((rating) => rating.phone10)].filter((phone): phone is string => Boolean(phone))));
  if (textPhones.length && (checks.has("new_complaints") || checks.has("open_complaints") || checks.has("low_ratings"))) {
    for (const row of await rowsOf(db, sql`SELECT leadPhone, messageHistory FROM conversation_sessions WHERE ${PHONE10(sql`leadPhone`)} IN (${inList(textPhones)})
        ORDER BY updatedAt DESC`)) {
      const phone10 = digits10(row.leadPhone);
      const history = json(row.messageHistory);
      if (!phone10 || !Array.isArray(history)) continue;
      for (const turn of history) if (OUR_ROLES.has(String(turn?.role ?? ""))) lastTextedAt.set(phone10, Math.max(lastTextedAt.get(phone10) ?? 0, turnMs(turn)));
    }
  }

  // The latest published leaderboard week: the same scores the leaderboard page shows (shared/teamLeaderboard.ts).
  let leaderboard: LeaderboardWeek = null;
  if (needLeaderboard) {
    const [latest] = await rowsOf(db, sql`SELECT r.weekStart, r.publication FROM team_review_weeks w
      INNER JOIN team_review_runs r ON r.id = w.latestPublicationId AND r.weekStart = w.weekStart
      WHERE r.status = 'published' AND r.publication IS NOT NULL ORDER BY w.weekStart DESC LIMIT 1`);
    const teamsInWeek = json(latest?.publication)?.publication?.teams;
    if (latest && Array.isArray(teamsInWeek)) {
      const { rankTeamScores } = await import("../../shared/teamLeaderboard");
      leaderboard = { weekStart: String(latest.weekStart), teams: rankTeamScores(teamsInWeek).flatMap((team) => team.score.total === null || !Number.isInteger(Number(team.id)) ? []
        : [{ teamId: Number(team.id), name: team.name, total: Math.round(team.score.total * 10) / 10 }]) };
    }
  }
  return { complaints, ratings, lastTextedAt, tomorrow: tomorrowJobs, offTeams, leaderboard, today: todayJobs, offTeamsToday, preferredAhead, avoidedAhead, complaintsCapped };
}

/** The quality check: reads the records and builds the report. Never texts, assigns, changes or charges anything. */
export async function qualityCheck(db: Db, nowMs: number, checks?: QualityCheck[]) {
  const wanted = new Set<QualityCheck>(checks?.length ? checks : QUALITY_CHECKS);
  const facts = await loadQualityFacts(db, nowMs, wanted);
  return buildQualityReport({ today: easternDate(nowMs), nowMs, facts, checks: Array.from(wanted) });
}
