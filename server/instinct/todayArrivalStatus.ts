/**
 * "Where are the cleaners?" (gap #5, owner-approved 2026-12-05). Today's live arrival status for a customer's cleaning,
 * read only from what LeadFlow already records, so Instinct answers from facts and never guesses:
 *  - the cleaner app (on the way + ETA, arrived, started) for LeadFlow visits and Launch27 jobs,
 *  - Madison's ETA call result (saved on the job by the ETA engine),
 *  - a cleaner's running-late text (saved on the job by the running-late detector),
 *  - the cleaner's answer to a Get ETA text (saved the same way as the ETA call),
 *  - whether the team was already asked (Get ETA) today.
 * An ETA that has passed with no newer update counts as no update. Read-only: nothing is written or sent here.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, csMissions, leadflowJobs } from "../../drizzle/schema";
import type { getDb } from "../db";
import { extractUSDigits } from "../utils/phone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const ZONE = "America/New_York";
/** An ETA this long past, with no arrival and no newer update, is no longer a current update. */
export const ETA_STALE_AFTER_MS = 10 * 60_000;
/** Instinct asks the team only from this long before the start (earlier, the scheduled time is the answer). */
export const ASK_TEAM_FROM_MS_BEFORE_START = 60 * 60_000;
const OPEN_ASK = ["active", "waiting", "ready", "sending", "needs_attention"] as const;
/** Not happening: the same statuses the rest of LeadFlow treats as inactive (booking search, book again). */
const CANCELLED = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);

export const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
export const easternTime = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit", hour12: true });
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : new Date(String(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
};

/** A LeadFlow visit today with its cleaner-app progress (if any). */
export interface PortalVisitRow {
  id: number; launch27BookingId: number | null; serviceDateTime: string | null; teamName: string | null; bookingStatus: string | null;
  missingFromSourceAt: unknown; progressStatus: string | null; progressEtaTimestamp: number | null; progressEtaTimeStr: string | null;
  arrivedAt: unknown; startedAt: unknown; progressUpdatedAt: unknown;
}
/** A field-management job today (ETA calls, running-late texts, Get ETA answers and Launch27 cleaner taps land here). */
export interface FieldJobRow {
  id: number; bookingId: number | null; serviceDateTime: string | null; cleanerName: string | null; teamName: string | null;
  customerName: string | null; bookingStatus: string | null; jobStatus: string | null; etaTimestamp: number | null; etaTimeStr: string | null;
  etaSource: string | null; etaVerifiedAt: unknown; delayMinutes: number | null; updatedAt: unknown; completedAt: unknown; cleanerPhone: string | null;
}
export interface EtaAskRow { id: number; jobId: number | null; status: string; createdAt: unknown }

export type ArrivalStatus = "no_update" | "arrival_time_given" | "on_the_way" | "running_late" | "arrived" | "cleaning_in_progress" | "finished" | "issue_reported";
/** What Instinct sees for one of today's cleanings (plain words and Eastern times only; no ids). */
export interface TodayCleaningArrival {
  scheduledTime?: string;
  team?: string;
  status: ArrivalStatus;
  expectedArrival?: string;
  expectedArrivalFrom?: "cleaner app" | "call with the cleaner" | "cleaner's text";
  updatedAt?: string;
  runningLateBy?: string;
  arrivedAt?: string;
  startedAt?: string;
  /** The last ETA given has passed with no arrival and no newer update. */
  earlierEtaPassed?: string;
  /** The team was already asked for an ETA at this time today and hasn't answered yet. */
  teamAskedAt?: string;
}
/** allowed: no update and Instinct may ask the team now. already_asked: wait for the answer. too_early: more than an hour
 * before the start (the scheduled time is the answer). not_needed: there is an update. not_possible: staff must check. */
export type AskTeam = "allowed" | "already_asked" | "too_early" | "not_needed" | "not_possible";
export interface TodayArrival { currentTime: string; cleanings: TodayCleaningArrival[]; askTeam: AskTeam }
/** Who to ask (internal; never shown to Instinct). */
export interface EtaAskTarget { cleanerJobId: number; cleanerPhone: string; cleanerName: string | null; customerName: string | null }
/** Each field-management job's status (internal; never shown to Instinct). */
export interface JobArrival { cleanerJobId: number; status: ArrivalStatus; expectedArrivalFrom?: TodayCleaningArrival["expectedArrivalFrom"] }
export interface TodayArrivalResult { arrival: TodayArrival | null; askTarget: EtaAskTarget | null; jobs?: JobArrival[]; reason?: string; trace?: string }

const RANK: Record<ArrivalStatus, number> = { no_update: 0, arrival_time_given: 1, running_late: 1, on_the_way: 1, arrived: 3, issue_reported: 4, cleaning_in_progress: 5, finished: 6 };
function fieldStatus(job: FieldJobRow): ArrivalStatus {
  if (job.completedAt || job.jobStatus === "completed") return "finished";
  switch (job.jobStatus) {
    case "in_progress": case "finishing_up": case "wrapping_up": return "cleaning_in_progress";
    case "arrived": return "arrived";
    case "issue_at_property": return "issue_reported";
    case "on_the_way": return "on_the_way";
    case "running_late": return "running_late";
    default: return "no_update";
  }
}
function portalStatus(visit: PortalVisitRow | null): ArrivalStatus {
  if (!visit) return "no_update";
  if (visit.progressStatus === "in_progress") return "cleaning_in_progress";
  if (visit.progressStatus === "arrived") return "arrived";
  if (visit.progressStatus === "on_the_way") return "on_the_way";
  return "no_update";
}

type Eta = { atMs: number | null; text: string | null; from: NonNullable<TodayCleaningArrival["expectedArrivalFrom"]>; updatedMs: number };
function latestEta(visit: PortalVisitRow | null, job: FieldJobRow | null): Eta | null {
  const found: Eta[] = [];
  if (visit && (visit.progressEtaTimestamp || visit.progressEtaTimeStr))
    found.push({ atMs: visit.progressEtaTimestamp ?? null, text: visit.progressEtaTimeStr, from: "cleaner app", updatedMs: msOf(visit.progressUpdatedAt) ?? 0 });
  if (job && (job.etaTimestamp || job.etaTimeStr)) {
    const verified = msOf(job.etaVerifiedAt), updated = msOf(job.updatedAt) ?? 0;
    // A running-late text saved after the last verified ETA is the newest word from the cleaner.
    const lateText = job.jobStatus === "running_late" && (!verified || updated > verified);
    const from = lateText ? "cleaner's text" : job.etaSource === "eta_call" ? "call with the cleaner" : job.etaSource === "cleaner_sms" ? "cleaner's text" : "cleaner app";
    found.push({ atMs: job.etaTimestamp ?? null, text: job.etaTimeStr, from, updatedMs: lateText ? updated : verified ?? updated });
  }
  return found.sort((a, b) => b.updatedMs - a.updatedMs)[0] ?? null;
}

/** One cleaning's status for Instinct. */
export function cleaningArrival(visit: PortalVisitRow | null, job: FieldJobRow | null, openAsk: EtaAskRow | null, nowMs: number): TodayCleaningArrival {
  const scheduledMs = msOf(visit?.serviceDateTime ?? null) ?? msOf(job?.serviceDateTime ?? null);
  const team = visit?.teamName ?? job?.teamName ?? null;
  const fromPortal = portalStatus(visit), fromField = job ? fieldStatus(job) : "no_update";
  let status: ArrivalStatus = RANK[fromField] > RANK[fromPortal] ? fromField : fromPortal;
  const out: TodayCleaningArrival = { ...(scheduledMs ? { scheduledTime: easternTime(scheduledMs) } : {}), ...(team ? { team } : {}), status };
  const arrivedMs = msOf(visit?.arrivedAt), startedMs = msOf(visit?.startedAt);
  if (arrivedMs && RANK[status] >= RANK.arrived) out.arrivedAt = easternTime(arrivedMs);
  if (startedMs && RANK[status] >= RANK.cleaning_in_progress) out.startedAt = easternTime(startedMs);

  if (RANK[status] < RANK.arrived) {
    const eta = latestEta(visit, job);
    const lateBy = status === "running_late" && job?.delayMinutes && job.delayMinutes > 0 ? job.delayMinutes : null;
    if (eta && eta.atMs !== null && eta.atMs < nowMs - ETA_STALE_AFTER_MS) {
      // The ETA has passed and nobody has said anything newer: not a current update (never repeat it as the answer).
      out.earlierEtaPassed = easternTime(eta.atMs);
      status = "no_update";
    } else if (eta) {
      out.expectedArrival = eta.atMs !== null ? easternTime(eta.atMs) : String(eta.text);
      out.expectedArrivalFrom = eta.from;
      if (eta.updatedMs) out.updatedAt = easternTime(eta.updatedMs);
      // A saved time with no other status: the team gave a time (not necessarily on the way yet).
      if (status === "no_update") status = "arrival_time_given";
    } else if (lateBy && scheduledMs && scheduledMs + lateBy * 60_000 < nowMs - ETA_STALE_AFTER_MS) {
      status = "no_update";
    } else if (status === "running_late" && !lateBy) {
      const reported = msOf(job?.updatedAt);
      if (reported && reported < nowMs - 30 * 60_000) status = "no_update";
    } else if (status === "on_the_way") {
      // "On the way" with no time at all, long ago, is not a current update either.
      const reported = msOf(visit?.progressUpdatedAt) ?? msOf(job?.updatedAt);
      if (reported && reported < nowMs - 60 * 60_000) status = "no_update";
    }
    if (status === "running_late" && lateBy) out.runningLateBy = `${lateBy} minutes`;
    out.status = status;
    if (status === "no_update") { delete out.expectedArrival; delete out.expectedArrivalFrom; delete out.updatedAt; delete out.runningLateBy; }
  }
  const askedMs = msOf(openAsk?.createdAt);
  if (askedMs && RANK[out.status] < RANK.arrived) out.teamAskedAt = easternTime(askedMs);
  return out;
}

const sameStart = (a: string | null, b: string | null) => { const x = msOf(a), y = msOf(b); return x !== null && x === y; };

/**
 * Today's cleanings for this customer, matched across the LeadFlow visit and the field-management job (same Launch27
 * booking, or the same start time), plus whether Instinct may ask the team. Pure; tested without a database.
 */
export function projectTodayArrival(input: { nowMs: number; visits: PortalVisitRow[]; jobs: FieldJobRow[]; asks: EtaAskRow[] }): TodayArrivalResult {
  const visits = input.visits.filter(v => !CANCELLED.has(String(v.bookingStatus ?? "").toLowerCase()) && !v.missingFromSourceAt);
  // A field job fed from a LeadFlow visit (negative booking ID) counts only while that visit is active today: a cancelled,
  // skipped or moved visit's leftover row is not a second cleaning.
  const activeVisitIds = new Set(visits.map(v => v.id));
  const leftovers = input.jobs.filter(j => j.bookingId !== null && j.bookingId < 0 && !activeVisitIds.has(-j.bookingId));
  const jobs = input.jobs.filter(j => !CANCELLED.has(String(j.bookingStatus ?? "").toLowerCase()) && !leftovers.includes(j));
  const pairs: Array<{ visit: PortalVisitRow | null; job: FieldJobRow | null }> = [];
  const used = new Set<number>();
  for (const visit of visits) {
    const job = jobs.find(j => !used.has(j.id) && j.bookingId === -visit.id)
      ?? jobs.find(j => !used.has(j.id) && ((visit.launch27BookingId && j.bookingId === visit.launch27BookingId) || sameStart(j.serviceDateTime, visit.serviceDateTime)))
      ?? (visits.length === 1 && jobs.length === 1 && !used.has(jobs[0].id) ? jobs[0] : null);
    if (job) used.add(job.id);
    pairs.push({ visit, job });
  }
  for (const job of jobs) if (!used.has(job.id)) pairs.push({ visit: null, job });
  if (!pairs.length) return { arrival: null, askTarget: null, reason: "no cleaning today", trace: leftovers.length ? `${leftovers.length} leftover field job(s) ignored` : undefined };
  pairs.sort((a, b) => (msOf(a.visit?.serviceDateTime ?? a.job?.serviceDateTime ?? null) ?? 0) - (msOf(b.visit?.serviceDateTime ?? b.job?.serviceDateTime ?? null) ?? 0));

  const askFor = (job: FieldJobRow | null) => job ? input.asks.filter(a => a.jobId === job.id) : [];
  const cleanings = pairs.map(({ visit, job }) => cleaningArrival(visit, job,
    askFor(job).find(a => (OPEN_ASK as readonly string[]).includes(a.status)) ?? null, input.nowMs));

  let askTeam: AskTeam = "not_possible";
  let askTarget: EtaAskTarget | null = null;
  let reason = `${pairs.length} cleanings today`;
  if (pairs.length === 1) {
    const [{ visit, job }] = pairs, cleaning = cleanings[0];
    const startMs = msOf(visit?.serviceDateTime ?? null) ?? msOf(job?.serviceDateTime ?? null);
    const target = job?.cleanerPhone && extractUSDigits(job.cleanerPhone)
      ? { cleanerJobId: job.id, cleanerPhone: job.cleanerPhone, cleanerName: job.cleanerName, customerName: job.customerName } : null;
    if (cleaning.status !== "no_update") askTeam = "not_needed";
    // Already asked (also by a staff member): the customer asking again texts the team again (owner, 2026-12-05).
    else if (askFor(job).length) { askTeam = "already_asked"; askTarget = target; }
    else if (startMs && input.nowMs < startMs - ASK_TEAM_FROM_MS_BEFORE_START) askTeam = "too_early";
    else if (target) { askTeam = "allowed"; askTarget = target; }
    reason = askTeam !== "not_possible" ? askTeam : !job ? "the cleaning has no field job today (not in today's field jobs list)" : "the team has no phone number";
  } else if (cleanings.every(c => c.status !== "no_update")) askTeam = "not_needed";
  const jobArrivals = pairs.flatMap(({ job }, index) => job ? [{ cleanerJobId: job.id, status: cleanings[index].status,
    ...(cleanings[index].expectedArrivalFrom ? { expectedArrivalFrom: cleanings[index].expectedArrivalFrom } : {}) }] : []);
  // For the log only (never shown to Instinct): each cleaning's start, status, field job and whether a team phone was found.
  const trace = pairs.map(({ visit, job }, index) => `${easternTime(msOf(visit?.serviceDateTime ?? job?.serviceDateTime ?? null) ?? input.nowMs)} `
    + `${visit ? `visit #${visit.id} ${visit.bookingStatus ?? ""}` : "no visit"}, ${job ? `field job #${job.id} ${job.bookingStatus ?? ""}, team phone ${job.cleanerPhone && extractUSDigits(job.cleanerPhone) ? "yes" : "no"}` : "no field job"}, ${cleanings[index].status}`)
    .join("; ") + (leftovers.length ? `; ${leftovers.length} leftover field job(s) ignored` : "");
  return { arrival: { currentTime: easternTime(input.nowMs), cleanings, askTeam }, askTarget, jobs: jobArrivals, reason, trace };
}

const teamProfile = alias(cleanerProfiles, "team_profile");

/** Read today's records for this phone and project them. Null arrival = no cleaning today. */
export async function readTodayArrivalStatus(db: Db, phone: string, nowMs = Date.now(), options: { readOnly?: boolean } = {}): Promise<TodayArrivalResult> {
  const digits = extractUSDigits(typeof phone === "string" ? phone : "");
  if (!digits) return { arrival: null, askTarget: null };
  const today = easternDate(nowMs);
  let [visits, jobs] = await readToday(db, digits, today);
  // A LeadFlow appointment today that is not on the field jobs list yet is put on it now (the same automatic check that
  // runs every 5 minutes; it sends nothing), so the team can be asked without anyone touching the booking.
  // readOnly (the board agents' customer picture, 2026-12-18): skip this; the 5-minute check still does it.
  const missing = visits.filter(v => v.nativeBookingId !== null && !CANCELLED.has(String(v.bookingStatus ?? "").toLowerCase()) && !v.missingFromSourceAt
    && !jobs.some(j => j.bookingId === -v.id));
  if (missing.length && !options.readOnly) {
    await (await import("../nativeOperationsRefresh")).reconcileNativeFieldJobs([today], "Instinct reading today's cleaning");
    [visits, jobs] = await readToday(db, digits, today);
  }
  const jobIds = jobs.map(j => j.id);
  // Every ask for these jobs (a job is one day's cleaning), in any status, so one ask per cleaning holds after it is
  // answered or closed by staff.
  const asks = jobIds.length ? await db.select({ id: csMissions.id, jobId: csMissions.jobId, status: csMissions.status, createdAt: csMissions.createdAt })
    .from(csMissions)
    .where(and(eq(csMissions.missionType, "GET_ETA"), inArray(csMissions.jobId, jobIds))) : [];
  const result = projectTodayArrival({ nowMs, visits: visits as PortalVisitRow[], jobs: jobs as FieldJobRow[], asks: asks as EtaAskRow[] });
  console.log(`[InstinctETA] today for …${digits.slice(-4)} at ${easternTime(nowMs)}: askTeam=${result.arrival?.askTeam ?? "none"} (${result.reason ?? ""})${result.trace ? ` — ${result.trace}` : ""}`);
  return result;
}

/** Today's LeadFlow visits and field jobs for this phone (read-only). */
function readToday(db: Db, digits: string, today: string) {
  return Promise.all([
    db.select({
      id: leadflowJobs.id, nativeBookingId: leadflowJobs.bookingId, launch27BookingId: leadflowJobs.launch27BookingId, serviceDateTime: leadflowJobs.serviceDateTime, teamName: leadflowJobs.teamName,
      bookingStatus: leadflowJobs.bookingStatus, missingFromSourceAt: leadflowJobs.missingFromLaunch27At, progressStatus: cleanerPortalJobProgress.jobStatus,
      progressEtaTimestamp: cleanerPortalJobProgress.etaTimestamp, progressEtaTimeStr: cleanerPortalJobProgress.etaTimeStr,
      arrivedAt: cleanerPortalJobProgress.arrivedAt, startedAt: cleanerPortalJobProgress.startedAt, progressUpdatedAt: cleanerPortalJobProgress.updatedAt,
    }).from(leadflowJobs)
      .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
      .where(and(eq(leadflowJobs.jobDate, today), sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${digits}`))
      .orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id)),
    db.select({
      id: cleanerJobs.id, bookingId: cleanerJobs.bookingId, serviceDateTime: cleanerJobs.serviceDateTime, cleanerName: cleanerJobs.cleanerName,
      teamName: cleanerJobs.teamName, customerName: cleanerJobs.customerName, bookingStatus: cleanerJobs.bookingStatus, jobStatus: cleanerJobs.jobStatus,
      etaTimestamp: cleanerJobs.etaTimestamp, etaTimeStr: cleanerJobs.etaTimeStr, etaSource: cleanerJobs.etaSource, etaVerifiedAt: cleanerJobs.etaVerifiedAt,
      delayMinutes: cleanerJobs.delayMinutes, updatedAt: cleanerJobs.updatedAt, completedAt: cleanerJobs.completedAt,
      // The team's phone from Settings → Team phones (team's profile by Launch27 team ID); else the job's own profile.
      cleanerPhone: sql<string | null>`COALESCE(NULLIF(${teamProfile.phone}, ''), ${cleanerProfiles.phone})`,
    }).from(cleanerJobs)
      .leftJoin(cleanerProfiles, eq(cleanerProfiles.id, cleanerJobs.cleanerProfileId))
      .leftJoin(teamProfile, and(eq(teamProfile.launch27TeamId, cleanerJobs.teamId), eq(teamProfile.isActive, 1)))
      .where(and(eq(cleanerJobs.jobDate, today), sql`RIGHT(REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', ''), 10) = ${digits}`))
      .orderBy(asc(cleanerJobs.id)),
  ]);
}
