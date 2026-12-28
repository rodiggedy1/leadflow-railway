/**
 * Cleaner notices (owner-approved 2026-12-16). A text from one of our cleaners that says
 *  - they're running late for one of today's jobs → right after Instinct's reply LeadFlow sends that job's customer the
 *    EXISTING "running late" text (the same one the team app's Running late button sends, same wording, same 2-minute guard);
 *  - they're off, available again, or can only start at a certain time on some days → LeadFlow records it on the team
 *    schedule, the same day marks staff set on the schedule page. When the team already has cleanings on a day they're off
 *    (or before their new start time), a staff task says which ones to move.
 * A small separate AI read decides this, so Instinct's own answer format is unchanged; Instinct's reply is only told what
 * LeadFlow will do (cleanerToday.leadflowWillDo). Anything unclear is left out (Instinct then answers as before, adding a task
 * when it can't help). Logged as [CleanerNotice].
 * Lockouts (owner-approved 2026-12-18): a text that says the team is at one of today's jobs but can't get in starts the
 * lockout case (server/lockoutCase.ts): LeadFlow texts the customer, checks back with the team and offers a call.
 * Emergencies (owner-approved 2026-12-25): a text that says the team can't make it to today's jobs, for any reason, starts emergency
 * mode (server/emergencyCase.ts): LeadFlow asks the team which jobs, tells those customers and offers the jobs to other teams.
 */
import { sql } from "drizzle-orm";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rows = (result: unknown): Record<string, any>[] => (result as any)[0] ?? [];
const log = (message: string) => console.log(`[CleanerNotice] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
export const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Statuses after which the team is already there: no running-late text. */
const ARRIVED_ALREADY = new Set(["arrived", "in_progress", "completed", "finished", "finishing_up", "wrapping_up"]);
/** How far ahead a text may set availability, and how many days one entry may cover. */
const MAX_DAYS_AHEAD = 120;
const MAX_SPAN_DAYS = 31;
/** Statuses after which the team is already inside: no lockout. ("arrived" is fine: they're at the door.) */
const INSIDE_ALREADY = new Set(["in_progress", "completed", "finished", "finishing_up", "wrapping_up"]);
/** A customer who got a running-late text this recently isn't texted again. */
const RECENT_LATE_TEXT_MS = 30 * 60_000;

export interface CleanerNoticeJob { jobKey: string; time?: string | null; customerName?: string | null; status?: string | null; customerPhone?: string | null; address?: string | null }
export interface CleanerAvailabilityChange { kind: "off" | "available" | "start_time"; from: string; to: string | null; startTime: string | null }
export interface CleanerNotice {
  runningLate: { jobKey: string; minutes: number } | null;
  /** The team is at this job and can't get in (lockout). */
  noAccess: { jobKey: string } | null;
  availability: CleanerAvailabilityChange[];
  /** The team can't work today (emergency mode); left out when the text doesn't say so. */
  cantWorkToday?: { reason: string } | null;
  /** The cleaner's own words that say it (part of their text). */
  evidenceQuote: string;
}

export const CLEANER_NOTICE_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["runningLate", "noAccess", "availability", "cantWorkToday", "evidenceQuote"],
  properties: {
    runningLate: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["jobKey", "minutes"],
      properties: { jobKey: { type: "string" }, minutes: { type: "integer" } } }] },
    noAccess: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["jobKey"], properties: { jobKey: { type: "string" } } }] },
    availability: { type: "array", items: { type: "object", additionalProperties: false, required: ["kind", "from", "to", "startTime"],
      properties: { kind: { type: "string", enum: ["off", "available", "start_time"] }, from: { type: "string" }, to: { type: "string" }, startTime: { type: "string" } } } },
    cantWorkToday: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string" } } }] },
    evidenceQuote: { type: "string" },
  },
};

export const CLEANER_NOTICE_SYSTEM_PROMPT = `You read one text message that one of our cleaning teams sent the office (Maids in Black). Report only what the text itself clearly says, as JSON:
- runningLate: the team says they will be late for one of today's jobs (jobs, by jobKey). Give it only when it's clear which job (the job they name, or their only job today that hasn't started) and about how late: minutes = how many minutes after that job's time they expect to get there (if they give an arrival time, the difference from the job's time; "a few minutes" is 10). Otherwise null. Not for "on my way", "I'm here", arrived, finished, questions, or being late in the past.
- noAccess: the team says they are at one of today's jobs now and can't get in: nobody answers the door, they're locked out, or the key, code or lockbox doesn't work. Give { jobKey } only when it's clear which job (the job they name, or their only job today that hasn't started). Otherwise null. Not for parking, running late, asking for the entry code before they get there, or a problem they already solved.
- availability: each change to the days they can work that the text clearly states, for today (today) or later, using calendar to turn day names into dates. kind "off": they can't work those days. kind "available": they can work those days (for example back from time off, or free on a day they don't usually work). kind "start_time": on those days they can only start at startTime (24-hour HH:MM). from and to are YYYY-MM-DD (the same date for one day); to is "" only for a start time with no end ("from now on"). startTime is "" unless kind is start_time. An empty list when the text doesn't say.
- cantWorkToday: the team says they can't make it to one or more of today's jobs that haven't started, for any reason at all (for example their car broke down, a flat tire, an accident, they're sick or hurt, a family emergency, a child at home, stuck somewhere, no ride, or just "can't make it", "won't be able to come", "have to cancel today"). Give { reason } with what happened in a few words ("" when they don't say why). Otherwise null. Not for only running late, can't get into a job they're at, or days off they tell us about ahead of time for another day.
- evidenceQuote: the exact words of the text that say it, copied from the text ("" when you report nothing).
Never guess: when a day, a job or a time isn't clear, leave it out.`;

const isObj = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const normalize = (value: string) => value.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim();
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
const validDate = (value: string) => DATE.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;

/** What the AI read, checked: unclear or out-of-range parts are left out. Null when nothing usable is left. */
export function validateCleanerNotice(raw: unknown, input: { inboundText: string; jobs: CleanerNoticeJob[]; today: string }): CleanerNotice | null {
  if (!isObj(raw)) return null;
  const quote = typeof raw.evidenceQuote === "string" ? raw.evidenceQuote.trim() : "";
  // The words must be the cleaner's own (Instinct never acts on words that aren't in the text).
  if (!quote || !normalize(input.inboundText).includes(normalize(quote))) return null;
  let runningLate: CleanerNotice["runningLate"] = null;
  if (isObj(raw.runningLate)) {
    const jobKey = typeof raw.runningLate.jobKey === "string" ? raw.runningLate.jobKey.trim() : "";
    const minutes = Number(raw.runningLate.minutes);
    const job = input.jobs.find(entry => entry.jobKey === jobKey);
    if (job && Number.isInteger(minutes) && minutes >= 5 && minutes <= 240 && !ARRIVED_ALREADY.has(String(job.status ?? ""))) runningLate = { jobKey, minutes };
  }
  let noAccess: CleanerNotice["noAccess"] = null;
  if (isObj(raw.noAccess)) {
    const jobKey = typeof raw.noAccess.jobKey === "string" ? raw.noAccess.jobKey.trim() : "";
    const job = input.jobs.find(entry => entry.jobKey === jobKey);
    if (job && !INSIDE_ALREADY.has(String(job.status ?? ""))) noAccess = { jobKey };
  }
  const availability: CleanerAvailabilityChange[] = [];
  const last = addDays(input.today, MAX_DAYS_AHEAD);
  for (const entry of Array.isArray(raw.availability) ? raw.availability.filter(isObj).slice(0, 5) : []) {
    const kind = entry.kind === "off" || entry.kind === "available" || entry.kind === "start_time" ? entry.kind : null;
    const from = typeof entry.from === "string" ? entry.from.trim() : "";
    const toText = typeof entry.to === "string" ? entry.to.trim() : "";
    const startTime = typeof entry.startTime === "string" ? entry.startTime.trim() : "";
    if (!kind || !validDate(from) || from < input.today || from > last) continue;
    if (!toText && kind !== "start_time") continue;
    if (toText && (!validDate(toText) || toText < from || daysBetween(from, toText) > MAX_SPAN_DAYS - 1)) continue;
    if (kind === "start_time" ? !TIME.test(startTime) || startTime < "05:00" || startTime > "20:00" : startTime) continue;
    availability.push({ kind, from, to: toText || null, startTime: kind === "start_time" ? startTime : null });
  }
  let cantWorkToday: CleanerNotice["cantWorkToday"] = null;
  if (isObj(raw.cantWorkToday) && input.jobs.some(job => !INSIDE_ALREADY.has(String(job.status ?? "")))) {
    const reason = typeof raw.cantWorkToday.reason === "string" ? raw.cantWorkToday.reason.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    cantWorkToday = { reason };
  }
  if (!runningLate && !noAccess && !availability.length && !cantWorkToday) return null;
  return { runningLate, noAccess, availability, ...(cantWorkToday ? { cantWorkToday } : {}), evidenceQuote: quote };
}

export type CleanerNoticeRunner = (request: { systemPrompt: string; userPrompt: string; outputSchema: Record<string, unknown> }) => Promise<string>;
const defaultRunner: CleanerNoticeRunner = async request => {
  const { runInitialLeadDraft } = await import("./claudeAgentClient");
  return (await runInitialLeadDraft({ ...request, signal: AbortSignal.timeout(20_000), usageKind: "cleaner_notice" })).finalSmsText;
};

/** The model's view of today and the next three weeks (to turn "Tuesday" into a date). */
function calendar(today: string): Array<{ date: string; day: string }> {
  return Array.from({ length: 22 }, (_, index) => {
    const date = addDays(today, index);
    return { date, day: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(new Date(`${date}T12:00:00Z`)) };
  });
}

/** The AI read of one cleaner text. Never throws: a failed or unclear read is null (Instinct then answers as before). */
export async function readCleanerNotice(input: { inboundText: string; cleanerName: string; jobs: CleanerNoticeJob[] }, runner: CleanerNoticeRunner = defaultRunner,
  nowMs = Date.now()): Promise<CleanerNotice | null> {
  const today = easternDate(nowMs);
  if (!input.inboundText.trim()) return null;
  try {
    const raw = await runner({ systemPrompt: CLEANER_NOTICE_SYSTEM_PROMPT, outputSchema: CLEANER_NOTICE_SCHEMA,
      userPrompt: JSON.stringify({ text: input.inboundText, team: input.cleanerName, today, calendar: calendar(today),
        jobs: input.jobs.map(job => ({ jobKey: job.jobKey, time: job.time ?? null, customer: job.customerName ?? null, status: job.status ?? null })) }) });
    const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
    const notice = start >= 0 && end > start ? validateCleanerNotice(JSON.parse(raw.slice(start, end + 1)), { inboundText: input.inboundText, jobs: input.jobs, today }) : null;
    if (notice) log(`read: ${notice.runningLate ? `running late ${notice.runningLate.minutes} min (${notice.runningLate.jobKey})` : "not late"}; ${notice.noAccess ? `can't get in (${notice.noAccess.jobKey})` : "no lockout"}; ${notice.availability.length} availability change(s)${notice.cantWorkToday ? "; can't work today" : ""}`);
    return notice;
  } catch (error) {
    log(`read failed (${errorText(error)}); Instinct answers as before`);
    return null;
  }
}

const dayLabel = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
export const rangeLabel = (from: string, to: string | null) => !to ? `from ${dayLabel(from)} on` : to === from ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;
export const clockLabel = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
};

/** What Instinct is told LeadFlow does right after its reply (cleanerToday.leadflowWillDo). */
export function noticeForInstinct(notice: CleanerNotice, jobs: CleanerNoticeJob[], options: { lockoutTextsCustomer?: boolean } = {}): string[] {
  const lines: string[] = [];
  if (notice.noAccess) {
    const job = jobs.find(entry => entry.jobKey === notice.noAccess!.jobKey);
    const place = `the ${job?.time ? `${job.time} ` : ""}job (${job?.customerName ?? "today's job"})`;
    lines.push(options.lockoutTextsCustomer
      ? `The team can't get into ${place}: text that customer right away to call or text back, then check back with the team in 5 minutes.`
      : `The team can't get into ${place}: tell the office in Command Chat right away so staff can reach the customer.`);
  }
  if (notice.runningLate) {
    const job = jobs.find(entry => entry.jobKey === notice.runningLate!.jobKey);
    lines.push(`Text the customer of the ${job?.time ? `${job.time} ` : ""}job (${job?.customerName ?? "today's job"}) the usual text that the team is running about ${notice.runningLate.minutes} minutes behind.`);
  }
  if (notice.cantWorkToday) {
    lines.push("The team can't work today: LeadFlow starts emergency mode. It asks the team which of today's jobs they can't make, tells those customers and offers the jobs to the other teams. Don't ask them which jobs yourself.");
  }
  for (const change of notice.availability) {
    lines.push(change.kind === "off" ? `Mark the team off on the schedule: ${rangeLabel(change.from, change.to)}.`
      : change.kind === "available" ? `Mark the team available on the schedule: ${rangeLabel(change.from, change.to)}.`
      : `Set the team's earliest start to ${clockLabel(change.startTime!)} on the schedule: ${rangeLabel(change.from, change.to)}.`);
  }
  return lines;
}

/** The notice behind a cleanerToday record (kept beside it, never sent to the AI). */
export interface AttachedCleanerNotice { notice: CleanerNotice; cleanerId: number; cleanerName: string; jobs: CleanerNoticeJob[] }
const notices = new WeakMap<object, AttachedCleanerNotice>();
export function attachCleanerNotice(cleanerToday: object, value: AttachedCleanerNotice): void { notices.set(cleanerToday, value); }
export function cleanerNoticeOf(cleanerToday: unknown): AttachedCleanerNotice | null {
  return cleanerToday && typeof cleanerToday === "object" ? notices.get(cleanerToday) ?? null : null;
}

// ── Carrying it out (after Instinct's reply is sent) ─────────────────────────────────────────────────────────────────

export interface CleanerNoticeDeps {
  now?: () => number;
  /** The team app's Running late customer text (default: fieldMgmtEngine.sendRunningLateSms). */
  sendRunningLate?: (cleanerJobId: number) => Promise<void>;
}
const sendRunningLateDefault = async (cleanerJobId: number) => (await import("../fieldMgmtEngine")).sendRunningLateSms(cleanerJobId);
export type NoticeItem = { title: string; done: boolean };

/** Running late: the field job for that LeadFlow visit today gets the delay, then the team app's own running-late text. */
export async function textRunningLate(db: Db, cleanerName: string, job: CleanerNoticeJob, minutes: number, deps: CleanerNoticeDeps = {}): Promise<NoticeItem> {
  const now = deps.now ?? Date.now;
  const place = `${job.customerName ?? "the customer"}${job.time ? ` (${job.time})` : ""}`;
  const fallback = (why: string): NoticeItem => ({ done: false,
    title: `${cleanerName} said they're running about ${minutes} minutes late for ${place}, but ${why}. Text the customer that the team is running late.` });
  const visitId = Number(/^leadflow:(\d+)$/.exec(job.jobKey)?.[1]);
  if (!Number.isSafeInteger(visitId) || visitId <= 0) return fallback("that job couldn't be found");
  try {
    const today = easternDate(now());
    const [visit] = rows(await db.execute(sql`SELECT id, launch27BookingId FROM leadflow_jobs WHERE id = ${visitId} LIMIT 1`));
    if (!visit) return fallback("that job couldn't be found");
    const l27 = visit.launch27BookingId == null ? null : Number(visit.launch27BookingId);
    const [field] = rows(await db.execute(sql`SELECT id, jobStatus, customerPhone FROM cleaner_jobs WHERE jobDate = ${today}
      AND (bookingId = ${-visitId}${l27 ? sql` OR bookingId = ${l27}` : sql``}) AND (bookingStatus IS NULL OR bookingStatus NOT IN ('cancelled', 'canceled'))
      ORDER BY (bookingId = ${-visitId}) DESC, id ASC LIMIT 1`));
    if (!field) return fallback("that job isn't on today's field list");
    const fieldId = Number(field.id);
    if (ARRIVED_ALREADY.has(String(field.jobStatus ?? ""))) return { done: true, title: `${place}: the team is already marked arrived, so the customer wasn't texted that they're running late.` };
    const digits = String(field.customerPhone ?? "").replace(/\D/g, "").slice(-10);
    if (digits.length !== 10) return fallback("there's no customer phone on that job");
    // One running-late text per customer per half hour (the team app's button may already have sent it).
    const [recent] = rows(await db.execute(sql`SELECT l.firedAt FROM field_mgmt_log l JOIN cleaner_jobs c ON c.id = l.cleanerJobId
      WHERE c.jobDate = ${today} AND RIGHT(REGEXP_REPLACE(c.customerPhone, '[^0-9]', ''), 10) = ${digits}
        AND l.step LIKE 'client_running_late_%' AND l.success = 1 AND l.firedAt >= ${new Date(now() - RECENT_LATE_TEXT_MS)} ORDER BY l.id DESC LIMIT 1`));
    if (recent) return { done: true, title: `${place}: the customer already got the "running late" text in the last 30 minutes; not sent again.` };
    // The same record the team app's Running late button writes.
    await db.execute(sql`UPDATE cleaner_jobs SET jobStatus = 'running_late', delayMinutes = ${minutes} WHERE id = ${fieldId}`);
    const started = now();
    await (deps.sendRunningLate ?? sendRunningLateDefault)(fieldId);
    const [sent] = rows(await db.execute(sql`SELECT success, openPhoneMessageId, errorDetail FROM field_mgmt_log WHERE cleanerJobId = ${fieldId}
      AND step LIKE 'client_running_late_%' AND firedAt >= ${new Date(started - 1000)} ORDER BY id DESC LIMIT 1`));
    if (sent && Number(sent.success) === 1 && sent.openPhoneMessageId) {
      return { done: true, title: `Texted ${place} that the team is running about ${minutes} minutes behind (the team app's usual running-late text, message ID ${sent.openPhoneMessageId}).` };
    }
    return fallback(sent ? `the running-late text didn't go out (${String(sent.errorDetail ?? "no message ID").slice(0, 120)})` : "the running-late text wasn't sent");
  } catch (error) {
    return fallback(`it couldn't be done (${errorText(error)})`);
  }
}

type ScheduleTeam = { id: number; name: string; portal: import("../cleanerPortalOwnership").CleanerPortalTeam };
/** The cleaner's team on the schedule page (the cleaner portal's own team lookup). */
async function scheduleTeam(db: Db, cleanerId: number): Promise<ScheduleTeam | null> {
  const { findCleanerPortalTeam } = await import("../cleanerPortalOwnership");
  const team = await findCleanerPortalTeam(db, cleanerId);
  if (!team?.schedulingTeamId) return null;
  const [row] = rows(await db.execute(sql`SELECT id, name FROM scheduling_teams WHERE id = ${team.schedulingTeamId} LIMIT 1`));
  return row ? { id: Number(row.id), name: String(row.name ?? "").trim() || "the team", portal: team } : null;
}

const datesOf = (from: string, to: string) => Array.from({ length: daysBetween(from, to) + 1 }, (_, index) => addDays(from, index));
/** HH:MM in New York for a visit's start (null when it can't be read). */
function startClock(serviceDateTime: unknown): string | null {
  const ms = Date.parse(String(serviceDateTime ?? ""));
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
}

/** The team's booked cleanings on those dates (still on the schedule), for the staff task: the cleanings the team app shows
 * that team (its own ownership rule: Launch27 imports by Launch27 team, LeadFlow visits by schedule team). */
async function bookedVisits(db: Db, team: ScheduleTeam, dates: string[]): Promise<Array<{ date: string; customerName: string; start: string | null }>> {
  if (!dates.length) return [];
  const { cleanerPortalJobOwnership } = await import("../cleanerPortalOwnership");
  const { leadflowJobs } = await import("../../drizzle/schema");
  const { and, asc, inArray } = await import("drizzle-orm");
  const found = await db.select({ jobDate: leadflowJobs.jobDate, customerName: leadflowJobs.customerName, serviceDateTime: leadflowJobs.serviceDateTime })
    .from(leadflowJobs).where(and(cleanerPortalJobOwnership(team.portal), inArray(leadflowJobs.jobDate, dates),
      sql`LOWER(TRIM(${leadflowJobs.bookingStatus})) NOT IN ('cancelled', 'canceled', 'rescheduled')`))
    .orderBy(asc(leadflowJobs.jobDate), asc(leadflowJobs.serviceDateTime));
  return found.map(row => ({ date: String(row.jobDate), customerName: String(row.customerName ?? "a customer"), start: startClock(row.serviceDateTime) }));
}
const visitList = (visits: Array<{ date: string; customerName: string; start: string | null }>) => visits.slice(0, 8)
  .map(visit => `${dayLabel(visit.date)}${visit.start ? ` ${clockLabel(visit.start)}` : ""} ${visit.customerName}`).join("; ") + (visits.length > 8 ? `; and ${visits.length - 8} more` : "");

/** Days off / available / earliest start on the schedule page's own records; a task item for cleanings already booked. */
export async function recordAvailability(db: Db, cleanerId: number, cleanerName: string, changes: CleanerAvailabilityChange[], quote: string,
  deps: CleanerNoticeDeps = {}): Promise<{ teamName: string | null; items: NoticeItem[] }> {
  const now = deps.now ?? Date.now;
  const said = `"${quote.slice(0, 200)}"`;
  let team: ScheduleTeam | null = null;
  try { team = await scheduleTeam(db, cleanerId); } catch (error) { log(`team lookup failed (${errorText(error)})`); }
  if (!team) {
    return { teamName: null, items: changes.map(change => ({ done: false, title: `${cleanerName} texted ${said}, but their team couldn't be found on the schedule. Record it on the schedule page: ${describe(change)}.` })) };
  }
  const items: NoticeItem[] = [];
  for (const change of changes) {
    try {
      if (change.kind === "off" || change.kind === "available") {
        const dates = datesOf(change.from, change.to!);
        const off = change.kind === "off";
        const note = `${off ? "Off" : "Available"} — ${cleanerName} texted ${said}`.slice(0, 500);
        for (const date of dates) {
          // The schedule page's "Unavailable" mark (which booking changes also respect) and its day note.
          if (off) await db.execute(sql`INSERT INTO team_day_unavailability (teamId, date) VALUES (${team.id}, ${date}) ON DUPLICATE KEY UPDATE teamId = teamId`);
          else await db.execute(sql`DELETE FROM team_day_unavailability WHERE teamId = ${team.id} AND date = ${date}`);
          await db.execute(sql`INSERT INTO team_day_override (teamId, date, isAvailable, note) VALUES (${team.id}, ${date}, ${off ? 0 : 1}, ${note})
            ON DUPLICATE KEY UPDATE isAvailable = VALUES(isAvailable), note = VALUES(note)`);
        }
        items.push({ done: true, title: `Marked ${team.name} ${off ? "off" : "available"} on the schedule: ${rangeLabel(change.from, change.to)}.` });
        if (off) {
          const booked = await bookedVisits(db, team, dates);
          if (booked.length) items.push({ done: false, title: `${team.name} already has ${booked.length} cleaning${booked.length === 1 ? "" : "s"} on ${dates.length === 1 ? "that day" : "those days"}: ${visitList(booked)}. Move ${booked.length === 1 ? "it" : "them"} to another team.` });
        }
      } else {
        const time = change.startTime!;
        let dates: string[];
        if (change.to) {
          dates = datesOf(change.from, change.to);
          for (const date of dates) {
            await db.execute(sql`INSERT INTO team_day_config (teamId, date, earliestStartTime) VALUES (${team.id}, ${date}, ${time})
              ON DUPLICATE KEY UPDATE earliestStartTime = VALUES(earliestStartTime)`);
          }
        } else {
          // "From now on": the team's own earliest start (the schedule page's team limits).
          await db.execute(sql`UPDATE scheduling_teams SET earliestStartTime = ${time} WHERE id = ${team.id}`);
          dates = datesOf(change.from, addDays(change.from, 13));
        }
        items.push({ done: true, title: `Set ${team.name}'s earliest start to ${clockLabel(time)} on the schedule: ${rangeLabel(change.from, change.to)}.` });
        const early = (await bookedVisits(db, team, dates)).filter(visit => visit.start !== null && visit.start < time);
        if (early.length) items.push({ done: false, title: `${team.name} already has ${early.length} cleaning${early.length === 1 ? "" : "s"} before ${clockLabel(time)}${change.to ? "" : " in the next two weeks"}: ${visitList(early)}. Move ${early.length === 1 ? "it" : "them"} or check with the team.` });
      }
    } catch (error) {
      items.push({ done: false, title: `${cleanerName} texted ${said}, but it couldn't be recorded (${errorText(error)}). Record it on the schedule page: ${describe(change)}.` });
    }
  }
  log(`${team.name}: ${items.map(item => `${item.done ? "done" : "staff"}: ${item.title}`).join(" | ").slice(0, 400)} at ${new Date(now()).toISOString()}`);
  return { teamName: team.name, items };
}

function describe(change: CleanerAvailabilityChange): string {
  return change.kind === "off" ? `off ${rangeLabel(change.from, change.to)}` : change.kind === "available" ? `available ${rangeLabel(change.from, change.to)}`
    : `earliest start ${clockLabel(change.startTime!)} ${rangeLabel(change.from, change.to)}`;
}

/** Task title used for availability notices: the Command Chat team-availability icon lists these. */
export const TEAM_AVAILABILITY_TASK_TITLE = "Team availability from a cleaner's text";

/** Team availability added to the person's open task (one task per person, owner 2026-12-19): these items' ids start
 * with this, so the team-availability icon still lists them. */
export const AVAILABILITY_ITEM_PREFIX = "availability";

export interface TeamAvailabilityNote { taskId: number; at: number; from: string | null; said: string; items: Array<{ title: string; done: boolean }>; needsStaff: boolean }

/** The team-availability records of the last 14 days (newest first), for the Command Chat icon. Read-only.
 * `all`: every record of the 14 days, for the AI teammates' lookups (owner, 2026-12-27: "Remove the caps that hide data");
 * the icon keeps its newest 40. */
export async function listTeamAvailabilityNotes(db: Db, nowMs = Date.now(), options: { all?: boolean } = {}): Promise<TeamAvailabilityNote[]> {
  const { CLAUDE_CUSTOMER_TASK_ACTION, ADDED_STEP_ID } = await import("../../shared/claudeCustomerTasks");
  const found = rows(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION}
    AND (body LIKE ${`${TEAM_AVAILABILITY_TASK_TITLE}%`} OR metadata LIKE ${`%"id":"${AVAILABILITY_ITEM_PREFIX}-%`})
    AND createdAt >= ${new Date(nowMs - 14 * 86_400_000)} ORDER BY id DESC${options.all ? sql`` : sql` LIMIT 40`}`));
  const notes: TeamAvailabilityNote[] = [];
  for (const row of found) {
    try {
      const meta = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
      const task = meta?.task;
      if (!task) continue;
      const from = typeof task.customerName === "string" && task.customerName.trim() ? task.customerName.trim() : null;
      const allItems: any[] = Array.isArray(task.items) ? task.items : [];
      const addedLater = (item: any) => /^(added|handled|availability)-/.test(String(item?.id ?? ""));
      if (String(task.title ?? "").startsWith(TEAM_AVAILABILITY_TASK_TITLE)) {
        notes.push({ taskId: Number(row.id), at: Number(task.receivedAt) || 0, from, said: String(task.sourceText ?? ""),
          items: allItems.filter(item => !addedLater(item)).map((item: any) => ({ title: String(item?.title ?? ""), done: Boolean(item?.completedBy) })),
          needsStaff: task.status !== "done" });
      }
      // Added to an open task (one task per person): one note per text, from its availability items only.
      const byText = new Map<string, any[]>();
      for (const item of allItems.filter(item => String(item?.id ?? "").startsWith(`${AVAILABILITY_ITEM_PREFIX}-`))) {
        const key = String(item.id).split("-").slice(0, 2).join("-"); byText.set(key, [...(byText.get(key) ?? []), item]);
      }
      for (const items of Array.from(byText.values())) {
        const first = items[0];
        notes.push({ taskId: Number(row.id), at: Number(ADDED_STEP_ID.exec(String(first.id))?.[3]) || Number(first.completedAt) || Number(task.receivedAt) || 0, from,
          said: String(first.evidenceQuote ?? ""), items: items.map((item: any) => ({ title: String(item?.title ?? ""), done: Boolean(item?.completedBy) })),
          needsStaff: task.status !== "done" && items.some((item: any) => !item?.completedBy) });
      }
    } catch { /* an unreadable record is left out */ }
  }
  return notes.sort((a, b) => b.at - a.at);
}
