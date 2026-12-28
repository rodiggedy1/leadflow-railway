/**
 * "Today's jobs" card (owner, 2026-12-26: "design a card for same day operations board that shows the status of the jobs
 * and where the teams are ... where i can ask, show me the status of today's jobs"; demo approved with "it looks good man,
 * just proceed and build it"). Maya's show_todays_jobs puts the live card under her reply; the card reads this every 30
 * seconds through leadflowJobs.todaysJobsCard (the Day Board's own permission).
 *
 * Read-only: it never sends, calls or changes anything.
 *
 * Where a team is comes only from the team app (cleaner_portal_job_progress: On the Way, Arrived, In Progress, Completed,
 * with the ETA the team gave and the arrived/started times). There is no GPS. The same jobs as the Day Board and Maya's
 * schedule_for_day: today's date (New York time) without cancelled, rescheduled or missing-from-Launch27 visits.
 *
 * Two notes come from the team app's own data, not from a guess about the job:
 * - late: the team's ETA is more than 5 minutes after the booked time, and they haven't arrived yet;
 * - no check-in: the booked time passed more than 15 minutes ago and the team hasn't tapped anything yet.
 */
import { and, asc, eq, notInArray } from "drizzle-orm";
import { cleanerPortalJobProgress, leadflowJobs } from "../drizzle/schema";
import { getEasternBusinessDate } from "./leadflowJobsService";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;

/** The Day Board's statuses (client/src/pages/DayBoardExactLive.tsx LiveStatus), with "not_started" for no tap yet. */
export type TodaysJobStatus = "not_started" | "on_the_way" | "arrived" | "in_progress" | "running_late" | "finishing_up" | "completed" | "issue";

export type TodaysJob = {
  id: number;
  bookingId: number | null;
  customerName: string;
  area: string | null;
  serviceName: string | null;
  teamName: string | null;
  /** Booked start, and the start plus the Day Board's estimated length (for drawing the block). */
  startMs: number | null;
  endMs: number | null;
  status: TodaysJobStatus;
  etaMs: number | null;
  arrivedAtMs: number | null;
  startedAtMs: number | null;
  /** When the latest team-app tap was saved (the finish time once the status is Completed). */
  tapAtMs: number | null;
  /** Minutes the team's ETA is after the booked time (only before they arrive). */
  lateMinutes: number | null;
  /** Minutes since the booked time with no tap at all (only after 15 minutes). */
  noCheckinMinutes: number | null;
};

export type TodaysJobsCard = {
  date: string;
  generatedAtMs: number;
  jobs: TodaysJob[];
  counts: { total: number; done: number; cleaning: number; onTheWay: number; toStart: number; needYou: number };
};

export const LATE_AFTER_MINUTES = 5;
export const NO_CHECKIN_AFTER_MINUTES = 15;

/** The Day Board's status rules (DayBoardExactLive normalizeStatus + leadflowJobsRouter dayBoardStatus). */
export function jobStatus(bookingStatus: string | null, progressStatus: string | null): TodaysJobStatus {
  const status = progressStatus ?? (bookingStatus === "completed" ? "completed" : null);
  if (status === "issue_at_property" || status === "no_show") return "issue";
  if (status === "wrapping_up") return "finishing_up";
  if (status === "on_the_way" || status === "arrived" || status === "in_progress" || status === "running_late"
    || status === "finishing_up" || status === "completed" || status === "issue") return status;
  return "not_started";
}

/** The Day Board's estimated cleaning length in minutes (DayBoardExactLive estimateDuration). */
export function estimatedMinutes(serviceName: string | null, bedrooms: number | null): number {
  const rooms = bedrooms ?? 2;
  const kind = (serviceName ?? "").toLowerCase();
  if (kind.includes("deep") || kind.includes("move")) return Math.max(120, 60 + rooms * 45);
  if (kind.includes("standard") || kind.includes("recurring")) return Math.max(90, 45 + rooms * 30);
  return 90 + rooms * 20;
}

/** "Chevy Chase" from "12 Oak St, Chevy Chase, MD 20815": the town, never the street. */
export function areaOf(address: string | null): string | null {
  const parts = (address ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[1].replace(/\s+\d{5}(-\d{4})?$/, "") || null;
  return null;
}

const ms = (value: Date | string | null | undefined): number | null => {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
};
const noTeam = (team: string | null) => !team || !team.trim() || /^unassigned$/i.test(team.trim());

export type TodaysJobRow = {
  id: number; bookingId: number | null; customerName: string | null; jobAddress: string | null; serviceDateTime: string | null;
  serviceName: string | null; bedrooms: number | null; teamName: string | null; bookingStatus: string | null;
  progressStatus: string | null; etaTimestamp: number | null; arrivedAt: Date | null; startedAt: Date | null; progressUpdatedAt: Date | null;
};

/** The card from the rows (kept apart from the query so it can be tested without a database). */
export function buildTodaysJobs(date: string, rows: readonly TodaysJobRow[], nowMs: number): TodaysJobsCard {
  const jobs = rows.map((row): TodaysJob => {
    const startMs = ms(row.serviceDateTime);
    const status = jobStatus(row.bookingStatus, row.progressStatus);
    const etaMs = row.etaTimestamp && Number.isFinite(row.etaTimestamp) ? row.etaTimestamp : null;
    const beforeArrival = status === "not_started" || status === "on_the_way" || status === "running_late";
    const lateBy = startMs !== null && etaMs !== null ? Math.round((etaMs - startMs) / 60_000) : null;
    const sinceStart = startMs !== null ? Math.floor((nowMs - startMs) / 60_000) : null;
    return {
      id: row.id, bookingId: row.bookingId ?? null, customerName: (row.customerName ?? "").trim() || "Client", area: areaOf(row.jobAddress),
      serviceName: row.serviceName, teamName: noTeam(row.teamName) ? null : row.teamName!.trim(),
      startMs, endMs: startMs === null ? null : startMs + estimatedMinutes(row.serviceName, row.bedrooms) * 60_000,
      status, etaMs, arrivedAtMs: ms(row.arrivedAt), startedAtMs: ms(row.startedAt), tapAtMs: row.progressStatus ? ms(row.progressUpdatedAt) : null,
      lateMinutes: beforeArrival && lateBy !== null && lateBy > LATE_AFTER_MINUTES ? lateBy : null,
      noCheckinMinutes: status === "not_started" && !row.progressStatus && sinceStart !== null && sinceStart > NO_CHECKIN_AFTER_MINUTES ? sinceStart : null,
    };
  });
  const is = (...statuses: TodaysJobStatus[]) => jobs.filter((job) => statuses.includes(job.status)).length;
  return {
    date, generatedAtMs: nowMs, jobs,
    counts: {
      total: jobs.length,
      done: is("completed"),
      cleaning: is("arrived", "in_progress", "finishing_up"),
      onTheWay: is("on_the_way", "running_late"),
      toStart: is("not_started"),
      needYou: jobs.filter(needsYou).length,
    },
  };
}

/** A job someone should look at: an issue, a late team, no check-in, or no team on a job that isn't done. */
export function needsYou(job: TodaysJob): boolean {
  return job.status === "issue" || job.status === "running_late" || job.lateMinutes !== null || job.noCheckinMinutes !== null
    || (job.teamName === null && job.status !== "completed");
}

export async function readTodaysJobs(db: Db, nowMs: number): Promise<TodaysJobsCard> {
  const date = getEasternBusinessDate(new Date(nowMs));
  const rows = await db.select({
    id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, customerName: leadflowJobs.customerName, jobAddress: leadflowJobs.jobAddress,
    serviceDateTime: leadflowJobs.serviceDateTime, serviceName: leadflowJobs.serviceName, bedrooms: leadflowJobs.bedrooms,
    teamName: leadflowJobs.teamName, bookingStatus: leadflowJobs.bookingStatus,
    progressStatus: cleanerPortalJobProgress.jobStatus, etaTimestamp: cleanerPortalJobProgress.etaTimestamp,
    arrivedAt: cleanerPortalJobProgress.arrivedAt, startedAt: cleanerPortalJobProgress.startedAt, progressUpdatedAt: cleanerPortalJobProgress.updatedAt,
  }).from(leadflowJobs)
    .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    // The Day Board's own filter (schedule_for_day uses it too).
    .where(and(eq(leadflowJobs.jobDate, date), notInArray(leadflowJobs.bookingStatus, ["cancelled", "rescheduled", "missing_from_launch27"])))
    .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));
  return buildTodaysJobs(date, rows as TodaysJobRow[], nowMs);
}

const clock = (time: number | null) => time === null ? "no time" : new Date(time).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });

/** What Maya reads: the counts and the jobs that need someone, in plain words. */
export function todaysJobsForMaya(card: TodaysJobsCard) {
  const attention = card.jobs.filter(needsYou).map((job) => {
    const who = `${job.customerName} (${clock(job.startMs)}${job.area ? `, ${job.area}` : ""})`;
    if (job.status === "issue") return `${who}: ${job.teamName ?? "the team"} reported an issue`;
    if (job.teamName === null) return `${who}: no team assigned`;
    if (job.lateMinutes !== null) return `${who}: ${job.teamName} running about ${job.lateMinutes} min late, ETA ${clock(job.etaMs)}`;
    if (job.status === "running_late") return `${who}: ${job.teamName} marked running late`;
    return `${who}: ${job.teamName} hasn't checked in yet (${job.noCheckinMinutes} min past the booked time)`;
  });
  const teams = new Map<string, string>();
  for (const job of card.jobs) {
    if (!job.teamName) continue;
    const active = job.status === "on_the_way" || job.status === "running_late" || job.status === "arrived" || job.status === "in_progress" || job.status === "finishing_up";
    if (active) teams.set(job.teamName, `${job.status.replace(/_/g, " ")} at ${job.customerName}`);
    else if (!teams.has(job.teamName)) teams.set(job.teamName, "between jobs");
  }
  return {
    date: card.date, jobs: card.counts.total, done: card.counts.done, cleaningNow: card.counts.cleaning, onTheWay: card.counts.onTheWay,
    stillToStart: card.counts.toStart, needAttention: attention, teamsNow: Array.from(teams).map(([team, now]) => `${team}: ${now}`),
    note: "Where teams are comes from their team-app taps (On the Way, Arrived, In Progress, Completed); there is no GPS.",
  };
}
