/**
 * Emergency mode (owner-approved 2026-12-25). A team can't make it to one or more of today's jobs, for any reason (owner: "it's
 * anything that means they can't make it to their job": car broke down, sick, family emergency, stuck, "can't make it"):
 *  1. It starts from a team's text, an "Emergency: team can't work" button on the Schedule, or by telling Maya.
 *  2. LeadFlow checks with that team which of today's jobs they can't make ("Sorry about the car, Rosa. Which of today's
 *     jobs can't you make? Emily in Arlington 1–3 PM, Dan in Bethesda 3–5 PM."), and the AI reads their answer. Staff can
 *     tick the jobs on the card instead. Completed jobs are left out.
 *  3. Each confirmed job's customer is texted right away: "Hi Emily, the team scheduled for today had a vehicle problem.
 *     We're sorting it out and will update you shortly."
 *  4. Every other team assigned to a job today is offered the jobs in one text (town only, no pay), except a team the
 *     customer tagged don't-send: "URGENT job today: 3 bed / 2 bath standard clean in Arlington, 1–3 PM. Can you take it?"
 *  5. Teams answer in their own words; the AI reads which job they mean, and asks back when it's unclear. The first team to
 *     accept gets the job: the table emergency_job_offers lets only one team win a job, even after a restart. The team is
 *     changed the existing way (the same one-visit change as a booking change, plus the Schedule's own day assignment), so
 *     the Schedule, Booking CRM and the cleaner portal update. The new team gets the address and instructions; the other
 *     teams get "Thanks, that job's been taken."
 *  6. The customer then gets "Another Maids in Black team will be there between 1–3 PM. Sorry for the change!" (or, when the
 *     new team can only come later, the new time and "Is that OK?").
 *  7. If nobody has taken a job 15 minutes after the offers went out, the office is notified (Command Chat).
 * One case (one Command Chat card, "emergency_case") per team per day; its state is kept on the card. Texts LeadFlow sends on
 * its own follow the Settings switch "AI texts on its own for urgent same-day problems" and its test numbers, and never go to
 * anyone who opted out or whose conversation staff have taken over; otherwise the card holds them for staff to send.
 * Logged as [Emergency].
 */
import { sql } from "drizzle-orm";
import type { getDb } from "./db";
import { autoTextCheck, firstName, type LockoutDeps } from "./lockoutCase";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rowsOf = (result: unknown): Record<string, any>[] => { const value = (result as any)?.[0]; return Array.isArray(value) ? value : []; };
const affected = (result: unknown): number => Number((result as any)?.[0]?.affectedRows ?? (result as any)?.affectedRows ?? 0);
const log = (message: string) => console.log(`[Emergency] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
/** The database refused a second row with the same unique key (the driver's error may be wrapped by the query layer). */
const isDuplicate = (error: unknown): boolean => {
  for (let current: any = error, depth = 0; current && depth < 4; current = current.cause, depth++) {
    if (current.code === "ER_DUP_ENTRY" || Number(current.errno) === 1062 || /duplicate entry/i.test(String(current.sqlMessage ?? current.message ?? ""))) return true;
  }
  return false;
};
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const ten = (phone: unknown) => { const digits = String(phone ?? "").replace(/\D/g, ""); return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits.length === 10 ? digits : ""; };
const e164 = (phone: unknown) => (ten(phone) ? `+1${ten(phone)}` : null);

export const EMERGENCY_CARD_ACTION = "emergency_case";
export const EMERGENCY_DEDUP_PREFIX = "emergency:";
/** Owner, 2026-12-25: "if nobody accepts notify the office in 15 minutes". */
export const EMERGENCY_NO_TAKER_MS = 15 * 60_000;
const INACTIVE_JOB = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27"]);

export type EmergencyJobState = "checking" | "not_affected" | "confirmed" | "offered" | "taken" | "office" | "closed";
export interface EmergencyJob {
  jobId: number; bookingId: number | null; customerName: string; customerPhone: string | null;
  address: string | null; town: string | null; time: string | null; timeLabel: string; service: string; instructions: string | null;
  state: EmergencyJobState;
  /** First customer text ("we're sorting it out") and second ("another team will be there"): claimed before sending. */
  customerFirst: "sending" | "sent" | "failed" | "held" | "skipped" | null;
  customerSecond: "sending" | "sent" | "failed" | "held" | "skipped" | null;
  offeredAt: number | null; offeredTo: string[]; skipped: string[];
  takenBy: { teamId: number; teamName: string; at: number; laterTime: string | null; by: string } | null;
  alertedAt: number | null;
}
export interface EmergencyText { at: number; to: string; body: string; status: "sent" | "failed" | "held" | "skipped"; detail: string | null; by: string }
export interface HeldText { id: string; kind: "ask_team" | "customer_first" | "customer_second" | "offer" | "taken" | "ask_back" | "reschedule"; phone: string; name: string; body: string; jobIds: number[]; teamId: number | null }
export interface EmergencyMeta {
  version: 1;
  date: string; teamId: number; teamName: string; brokenTeamPhone: string | null;
  reason: string; vehicle: boolean; evidenceQuote: string | null; startedBy: string; startedAt: number;
  step: "asking_team" | "working" | "closed";
  askedAt: number | null; asks: number;
  jobs: EmergencyJob[];
  texts: EmergencyText[];
  held: HeldText[];
  notes: Array<{ at: number; text: string }>;
  closedAt: number | null; closedBy: string | null;
}

// ── Wording (approved drafts, owner 2026-12-25) ──────────────────────────────────────────────────────────────────────

const VEHICLE = /\b(car|cars|vehicle|van|truck|flat|tire|tyre|tow|towed|engine|battery|broke ?down|breakdown|accident)\b/i;
export const isVehicleProblem = (reason: string) => VEHICLE.test(reason);

const clock = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return { text: m ? `${hour}:${String(m).padStart(2, "0")}` : String(hour), meridiem: h < 12 ? "AM" : "PM" };
};
/** "1 PM", "1–3 PM", "11 AM–1 PM". */
export function timeLabel(start: string | null, end: string | null): string {
  if (!start || !/^\d{2}:\d{2}$/.test(start)) return "today";
  const a = clock(start);
  if (!end || !/^\d{2}:\d{2}$/.test(end) || end <= start) return `${a.text} ${a.meridiem}`;
  const b = clock(end);
  return a.meridiem === b.meridiem ? `${a.text}–${b.text} ${b.meridiem}` : `${a.text} ${a.meridiem}–${b.text} ${b.meridiem}`;
}
/** The town from an address: "123 Main St, Arlington, VA 22201" → "Arlington". Null when it can't be told. */
export function townOf(address: string | null): string | null {
  const parts = String(address ?? "").split(",").map(part => part.trim()).filter(Boolean);
  for (const part of parts.slice(1).reverse()) {
    const cleaned = part.replace(/\b\d{5}(-\d{4})?\b/g, "").replace(/\b(VA|MD|DC|USA|US|United States|Virginia|Maryland)\b\.?/gi, "").replace(/\s+/g, " ").trim();
    if (/[a-z]/i.test(cleaned) && !/^\d/.test(cleaned) && !/\b(apt|unit|suite|ste|#)\b/i.test(cleaned)) return cleaned;
  }
  return null;
}
/** "3 bed / 2 bath standard clean". */
export function serviceLine(bedrooms: unknown, bathrooms: unknown, serviceName: string | null): string {
  const beds = Number(bedrooms), baths = Number(bathrooms);
  const size = Number.isFinite(beds) && beds > 0 ? `${beds} bed${Number.isFinite(baths) && baths > 0 ? ` / ${baths} bath` : ""}` : "";
  const service = String(serviceName ?? "").trim().toLowerCase().replace(/\bcleaning\b/g, "clean").replace(/\s+/g, " ") || "clean";
  return size ? `${size} ${service}` : service;
}
const place = (job: Pick<EmergencyJob, "town">) => (job.town ? ` in ${job.town}` : "");

export function askTeamText(teamName: string, vehicle: boolean, jobs: EmergencyJob[]): string {
  const list = jobs.map(job => `${firstName(job.customerName)}${place(job)} ${job.timeLabel}`).join(", ");
  return `${vehicle ? "Sorry about the car" : "Sorry to hear that"}, ${firstName(teamName)}. Which of today's jobs can't you make? ${list}.`;
}
export function customerFirstText(customerName: string, vehicle: boolean): string {
  return `Hi ${firstName(customerName)}, the team scheduled for today ${vehicle ? "had a vehicle problem" : "can't make it"}. We're sorting it out and will update you shortly.`;
}
export function offerText(jobs: EmergencyJob[]): string {
  if (jobs.length === 1) return `URGENT job today: ${jobs[0].service}${place(jobs[0])}, ${jobs[0].timeLabel}. Can you take it?`;
  return `URGENT jobs today: ${jobs.map(job => `${job.service}${place(job)}, ${job.timeLabel}`).join("; ")}. Can you take any of them?`;
}
export function takenText(job: EmergencyJob, offeredSeveral: boolean): string {
  return offeredSeveral ? `Thanks, that job's been taken (${job.town ? `${job.town}, ` : ""}${job.timeLabel}).` : "Thanks, that job's been taken.";
}
export function customerSecondText(job: EmergencyJob, laterTime: string | null): string {
  if (laterTime) return `Another Maids in Black team can be there at ${timeLabel(laterTime, null)} instead of ${job.timeLabel}. Is that OK?`;
  return `Another Maids in Black team will be there ${job.timeLabel.includes("–") ? "between" : "at"} ${job.timeLabel}. Sorry for the change!`;
}
/** To the team that got the job. */
export function wonText(job: EmergencyJob, laterTime: string | null): string {
  const notes = job.instructions ? ` Instructions: ${job.instructions.replace(/\s+/g, " ").slice(0, 400)}` : "";
  return `Thanks, it's yours! ${job.customerName}, ${job.address ?? "address in your job list"}, ${laterTime ? timeLabel(laterTime, null) : job.timeLabel}.${notes}`;
}
/** Asking the team again when their answer didn't say which jobs. */
export function askTeamAgainText(jobs: EmergencyJob[]): string {
  return `Sorry, which of today's jobs can't you make? ${jobs.map(job => `${firstName(job.customerName)}${place(job)} ${job.timeLabel}`).join(", ")}.`;
}
export function askBackText(jobs: EmergencyJob[]): string {
  return `Thanks! Which one can you take? ${jobs.map(job => `${job.town ?? job.service} ${job.timeLabel}`).join(", ")}.`;
}
export function rescheduleText(customerName: string): string {
  return `Hi ${firstName(customerName)}, we're so sorry, we couldn't find another team for today. Can we reschedule your cleaning? Just reply with a day that works for you.`;
}

/** The card's first-person line (also its message body). */
export function emergencyLine(meta: EmergencyMeta): string {
  const team = meta.teamName;
  if (meta.step === "closed") return meta.closedBy ? `${team}'s emergency is closed (${meta.closedBy}).` : `${team}'s emergency is closed.`;
  if (meta.step === "asking_team") return `${team} can't work today${meta.reason ? ` (${meta.reason})` : ""}. I asked them which jobs they can't make.`;
  const parts = meta.jobs.filter(job => !["not_affected", "checking"].includes(job.state)).map(job => {
    const who = firstName(job.customerName);
    if (job.state === "taken") return `${who}: taken by ${job.takenBy?.teamName ?? "another team"}`;
    if (job.state === "offered") return `${who}: offered to ${job.offeredTo.length} team${job.offeredTo.length === 1 ? "" : "s"}`;
    if (job.state === "office") return `${who}: nobody yet, over to you`;
    if (job.state === "closed") return `${who}: handled`;
    return `${who}: getting it covered`;
  });
  return `${team} can't work today${meta.reason ? ` (${meta.reason})` : ""}. ${parts.join(" · ") || "No jobs to cover."}`;
}

// ── Today's jobs and teams (the same team per job as the Schedule shows) ─────────────────────────────────────────────

export interface TodayJob {
  jobId: number; bookingId: number | null; teamId: number | null; teamName: string | null;
  customerName: string; customerPhone: string | null; address: string | null; time: string | null; timeLabel: string;
  service: string; instructions: string | null; portalStatus: string | null; serviceDateTime: string | null;
}
export interface TeamContact { teamId: number; name: string; launch27TeamId: number | null; phone: string | null; cleanerProfileId: number | null }

export async function readTodaysJobs(db: Db, date: string): Promise<TodayJob[]> {
  const { asc, eq } = await import("drizzle-orm");
  const { leadflowJobs, schedulingTeams, cleanerPortalJobProgress, bookings } = await import("../drizzle/schema");
  const { readBookingAssignmentsForSchedule, bookingTeamDefault } = await import("./leadflowScheduleAssignmentDefaults");
  const { operationalBookingLocalTime } = await import("./bookingRescheduleService");
  const { getPublicBookingArrivalPreference } = await import("../shared/publicBookingPricing");
  const rows = (await db.select({ job: leadflowJobs, portalStatus: cleanerPortalJobProgress.jobStatus }).from(leadflowJobs)
    .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    .where(eq(leadflowJobs.jobDate, date)).orderBy(asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id)))
    .filter(row => !INACTIVE_JOB.has(String(row.job.bookingStatus ?? "").trim().toLowerCase()));
  if (!rows.length) return [];
  const teams = await db.select().from(schedulingTeams);
  const ids = rows.map(row => row.job.id);
  const assigned = new Map(rowsOf(await db.execute(sql`SELECT leadflowJobId, teamId, teamName FROM schedule_assignments
    WHERE jobDate = ${date} AND leadflowJobId IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`)).map(row => [Number(row.leadflowJobId), row]));
  const bookingIds = Array.from(new Set(rows.flatMap(row => row.job.bookingId == null ? [] : [row.job.bookingId])));
  const byBooking = await readBookingAssignmentsForSchedule(db, bookingIds);
  const { inArray } = await import("drizzle-orm");
  const bookingRows = bookingIds.length ? await db.select({ id: bookings.id, priceSnapshot: bookings.priceSnapshot, requestedTimeZone: bookings.requestedTimeZone })
    .from(bookings).where(inArray(bookings.id, bookingIds)) : [];
  const bookingById = new Map(bookingRows.map(row => [row.id, row]));
  return rows.map(({ job, portalStatus }) => {
    const own = assigned.get(job.id);
    const fallback = own ? null : bookingTeamDefault(job, teams, byBooking.get(job.bookingId!));
    const booking = job.bookingId != null ? bookingById.get(job.bookingId) : undefined;
    const time = operationalBookingLocalTime(job.serviceDateTime, booking?.requestedTimeZone || "America/New_York");
    const window = booking ? getPublicBookingArrivalPreference(booking.priceSnapshot) : undefined;
    const label = window && window.startLocalTime === time ? timeLabel(window.startLocalTime, window.endLocalTime) : timeLabel(time, null);
    return {
      jobId: job.id, bookingId: job.bookingId ?? null,
      teamId: own ? Number(own.teamId) : fallback?.id ?? null, teamName: own ? String(own.teamName) : fallback?.name ?? null,
      customerName: job.customerName?.trim() || "the customer", customerPhone: e164(job.customerPhone), address: job.jobAddress ?? null,
      time, timeLabel: label, service: serviceLine(job.bedrooms, job.bathrooms, job.serviceName ?? null), instructions: job.customerNotes?.trim() || null,
      portalStatus: portalStatus ?? null, serviceDateTime: job.serviceDateTime ?? null,
    };
  });
}

/** Every active team's phone and cleaner portal profile (found as Settings → Team phones finds it). */
export async function readTeamContacts(db: Db): Promise<Map<number, TeamContact>> {
  const { listTeamPhones } = await import("./teamPhones");
  const phones = await listTeamPhones(db);
  const teams = rowsOf(await db.execute(sql`SELECT id, launch27TeamId FROM scheduling_teams WHERE isActive = 1 AND isArchived = 0`));
  const l27 = new Map(teams.map(row => [Number(row.id), row.launch27TeamId == null ? null : Number(row.launch27TeamId)]));
  const profiles = rowsOf(await db.execute(sql`SELECT id, launch27TeamId, phone FROM cleaner_profiles WHERE isActive = 1 ORDER BY id`));
  const out = new Map<number, TeamContact>();
  for (const row of phones) {
    const launch27TeamId = l27.get(row.teamId) ?? null;
    const profile = profiles.find(p => (launch27TeamId != null && launch27TeamId > 0 && Number(p.launch27TeamId) === launch27TeamId) || (row.phone && ten(p.phone) === ten(row.phone)));
    out.set(row.teamId, { teamId: row.teamId, name: row.teamName, launch27TeamId: launch27TeamId && launch27TeamId > 0 ? launch27TeamId : null,
      phone: e164(row.phone), cleanerProfileId: profile ? Number(profile.id) : null });
  }
  return out;
}

// ── Dependencies ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type EmergencyReadRunner = (request: { systemPrompt: string; userPrompt: string; outputSchema: Record<string, unknown> }) => Promise<string>;
export interface EmergencyDeps extends Pick<LockoutDeps, "now" | "readSetting"> {
  send?: (to: string, body: string) => Promise<{ success: boolean; messageId?: string; error?: string }>;
  broadcast?: () => void;
  read?: EmergencyReadRunner;
  assign?: (db: Db, job: EmergencyJob, team: TeamContact, meta: EmergencyMeta, now: number) => Promise<{ ok: true } | { ok: false; reason: string }>;
  contacts?: (db: Db) => Promise<Map<number, TeamContact>>;
  todaysJobs?: (db: Db, date: string) => Promise<TodayJob[]>;
  avoided?: (db: Db, bookingIds: number[]) => Promise<Map<number, Array<{ teamId: number | null }>>>;
  escalate?: (db: Db, phone: string, reason: string, now: number) => Promise<void>;
}
const sendDefault: NonNullable<EmergencyDeps["send"]> = async (to, body) => (await import("./openphone")).sendSms({ to, content: body });
const broadcastDefault = () => { void import("./sseBroadcast").then(m => m.broadcastOpsUpdate("new_message", { channel: "command" })).catch(() => {}); };
const readDefault: EmergencyReadRunner = async request => {
  const { runInitialLeadDraft } = await import("./instinct/claudeAgentClient");
  return (await runInitialLeadDraft({ ...request, signal: AbortSignal.timeout(20_000), usageKind: "emergency" })).finalSmsText;
};
const avoidedDefault: NonNullable<EmergencyDeps["avoided"]> = async (db, bookingIds) => (await import("./teams/teamPreferences")).readAvoidedTeams(db, bookingIds);
const escalateDefault: NonNullable<EmergencyDeps["escalate"]> = async (db, phone, reason, now) => {
  const { phoneKey, escalateConversation } = await import("./boardRouting");
  const key = phoneKey(phone);
  if (key) await escalateConversation(db, key, "AI", `Emergency: ${reason}`, now);
};

// ── The card ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export function parseEmergencyMeta(value: unknown): EmergencyMeta | null {
  try {
    const meta = typeof value === "string" ? JSON.parse(value) : value;
    return meta && typeof meta === "object" && (meta as EmergencyMeta).version === 1 && Array.isArray((meta as EmergencyMeta).jobs) ? meta as EmergencyMeta : null;
  } catch { return null; }
}
const dedupKey = (date: string, teamId: number) => `${EMERGENCY_DEDUP_PREFIX}${date}:${teamId}`;

export async function readEmergencyCard(db: Db, id: number): Promise<{ id: number; raw: string; meta: EmergencyMeta; active: boolean } | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT id, metadata, cardStatus, quickAction FROM ops_chat_messages WHERE id = ${id} LIMIT 1`));
  if (!row || row.quickAction !== EMERGENCY_CARD_ACTION) return null;
  const meta = parseEmergencyMeta(row.metadata);
  return meta ? { id: Number(row.id), raw: String(row.metadata), meta, active: row.cardStatus === "active" } : null;
}

/** Change a case only if nobody else changed it meanwhile (a reply, a button and the minute check can race). */
async function update(db: Db, id: number, change: (meta: EmergencyMeta) => EmergencyMeta | null, deps: EmergencyDeps = {}): Promise<{ before: EmergencyMeta; after: EmergencyMeta } | null> {
  const now = (deps.now ?? Date.now)();
  for (let attempt = 0; attempt < 5; attempt++) {
    const card = await readEmergencyCard(db, id);
    if (!card || !card.active) return null;
    const after = change(structuredClone(card.meta));
    if (!after) return null;
    const closed = after.step === "closed";
    const result = await db.execute(sql`UPDATE ops_chat_messages SET metadata = ${JSON.stringify(after)}, body = ${emergencyLine(after)}, lastActivityAt = ${now}
      ${closed ? sql`, cardStatus = 'resolved', activeDedupKey = NULL` : sql``} WHERE id = ${id} AND cardStatus = 'active' AND metadata = ${card.raw}`);
    if (affected(result) === 1) { (deps.broadcast ?? broadcastDefault)(); return { before: card.meta, after }; }
  }
  log(`card #${id}: changed by someone else five times; left as it is`);
  return null;
}

async function activeCases(db: Db): Promise<Array<{ id: number; meta: EmergencyMeta }>> {
  return rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages
    WHERE activeDedupKey LIKE ${`${EMERGENCY_DEDUP_PREFIX}%`} AND quickAction = ${EMERGENCY_CARD_ACTION} AND cardStatus = 'active' ORDER BY id LIMIT 30`))
    .map(row => ({ id: Number(row.id), meta: parseEmergencyMeta(row.metadata) })).filter((row): row is { id: number; meta: EmergencyMeta } => row.meta !== null);
}

const note = (meta: EmergencyMeta, at: number, text: string) => { meta.notes.push({ at, text: text.slice(0, 300) }); };
const jobOf = (meta: EmergencyMeta, jobId: number) => meta.jobs.find(job => job.jobId === jobId);

/** All confirmed jobs are dealt with: the case closes on its own. */
function closeIfDone(meta: EmergencyMeta, now: number): EmergencyMeta {
  if (meta.step !== "working") return meta;
  const open = meta.jobs.some(job => ["confirmed", "offered", "office"].includes(job.state));
  if (!open) { meta.step = "closed"; meta.closedAt = now; meta.closedBy = meta.closedBy ?? null; }
  return meta;
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One text. "auto": only when LeadFlow may text this person on its own (switch, test numbers, opt-out, AI pause); otherwise it
 * is held on the card for staff. "button": staff pressed a button (an opted-out person is still never texted).
 */
async function deliver(db: Db, id: number, item: Omit<HeldText, "id">, mode: "auto" | "button", by: string, deps: EmergencyDeps): Promise<"sent" | "failed" | "held" | "skipped"> {
  const check = await autoTextCheck(db, item.phone, deps);
  if (!check.ok && (check.optedOut || mode === "auto")) return holdOrSkip(db, id, item, check, by, deps);
  return sendNow(db, id, item, by, deps);
}
async function holdOrSkip(db: Db, id: number, item: Omit<HeldText, "id">, check: { reason: string | null; optedOut: boolean }, by: string, deps: EmergencyDeps): Promise<"held" | "skipped"> {
  const now = (deps.now ?? Date.now)();
  const status = check.optedOut ? "skipped" as const : "held" as const;
  await update(db, id, meta => {
    if (status === "held") meta.held.push({ ...item, id: `${now}-${meta.held.length}-${item.kind}` });
    meta.texts.push({ at: now, to: item.name, body: item.body, status, detail: check.reason, by });
    return meta;
  }, deps);
  return status;
}
async function sendNow(db: Db, id: number, item: Omit<HeldText, "id">, by: string, deps: EmergencyDeps): Promise<"sent" | "failed"> {
  let status: "sent" | "failed" = "failed", detail: string | null = null;
  try {
    const result = await (deps.send ?? sendDefault)(item.phone, item.body);
    status = result.success ? "sent" : "failed";
    detail = result.success ? null : (result.error ?? "not accepted").slice(0, 160);
  } catch (error) { detail = errorText(error); }
  await update(db, id, meta => { meta.texts.push({ at: (deps.now ?? Date.now)(), to: item.name, body: item.body, status, detail, by }); return meta; }, deps);
  log(`card #${id}: ${item.kind} text to ${item.name} ${status}${detail ? ` (${detail})` : ""}`);
  return status;
}

async function escalate(db: Db, id: number, phone: string | null, reason: string, deps: EmergencyDeps): Promise<void> {
  const now = (deps.now ?? Date.now)();
  if (phone) {
    try { await (deps.escalate ?? escalateDefault)(db, phone, reason, now); }
    catch (error) { log(`card #${id}: couldn't raise it to Command Chat (${errorText(error)})`); }
  }
  // The card itself moves up in Command Chat with the reason on it.
  await update(db, id, meta => { note(meta, now, `Office: ${reason}`); return meta; }, deps);
}

// ── Starting a case ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface EmergencyStart {
  teamId: number; reason: string | null; evidenceQuote?: string | null; startedBy: string;
  /** Staff ticked these jobs (no need to ask the team). */
  jobIds?: number[] | null;
}

/** One case per team per day. Asks the team which jobs they can't make, unless staff ticked them. */
export async function startEmergency(db: Db, input: EmergencyStart, deps: EmergencyDeps = {}): Promise<{ cardId: number | null; alreadyOpen: boolean; error: string | null }> {
  const now = (deps.now ?? Date.now)();
  const date = easternDate(now);
  const key = dedupKey(date, input.teamId);
  const [open] = rowsOf(await db.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${key} LIMIT 1`));
  if (open) {
    await update(db, Number(open.id), meta => { note(meta, now, `${input.startedBy} reported it again${input.reason ? `: ${input.reason}` : ""}.`); return meta; }, deps);
    if (input.jobIds?.length) await confirmJobs(db, Number(open.id), input.jobIds, input.startedBy, deps);
    return { cardId: Number(open.id), alreadyOpen: true, error: null };
  }
  const contacts = await (deps.contacts ?? readTeamContacts)(db);
  const team = contacts.get(input.teamId);
  if (!team) return { cardId: null, alreadyOpen: false, error: "That team isn't an active team." };
  const all = await (deps.todaysJobs ?? readTodaysJobs)(db, date);
  const own = all.filter(job => job.teamId === input.teamId && job.portalStatus !== "completed");
  if (!own.length) return { cardId: null, alreadyOpen: false, error: `${team.name} has no jobs left today.` };
  const reason = (input.reason ?? "").trim().slice(0, 120);
  const jobs: EmergencyJob[] = own.map(job => ({ jobId: job.jobId, bookingId: job.bookingId, customerName: job.customerName, customerPhone: job.customerPhone,
    address: job.address, town: townOf(job.address), time: job.time, timeLabel: job.timeLabel, service: job.service, instructions: job.instructions, state: "checking",
    customerFirst: null, customerSecond: null, offeredAt: null, offeredTo: [], skipped: [], takenBy: null, alertedAt: null }));
  const meta: EmergencyMeta = { version: 1, date, teamId: team.teamId, teamName: team.name, brokenTeamPhone: team.phone, reason, vehicle: isVehicleProblem(reason),
    evidenceQuote: input.evidenceQuote?.slice(0, 300) ?? null, startedBy: input.startedBy, startedAt: now, step: "asking_team", askedAt: null, asks: 0,
    jobs, texts: [], held: [], notes: [], closedAt: null, closedBy: null };
  let cardId: number;
  try {
    const inserted = await db.execute(sql`INSERT INTO ops_chat_messages (channel, authorName, authorRole, quickAction, body, metadata, cardStatus, activeDedupKey, lastActivityAt)
      VALUES ('command', 'LeadFlow AI', 'system', ${EMERGENCY_CARD_ACTION}, ${emergencyLine(meta)}, ${JSON.stringify(meta)}, 'active', ${key}, ${now})`);
    cardId = Number((inserted as any)?.[0]?.insertId ?? (inserted as any)?.insertId);
  } catch (error) {
    if (isDuplicate(error)) return { cardId: null, alreadyOpen: true, error: null };
    throw error;
  }
  log(`card #${cardId}: ${team.name} can't work today (${own.length} job(s)); started by ${input.startedBy}`);
  (deps.broadcast ?? broadcastDefault)();
  if (input.jobIds?.length) { await confirmJobs(db, cardId, input.jobIds, input.startedBy, deps); return { cardId, alreadyOpen: false, error: null }; }
  await askTeam(db, cardId, deps);
  return { cardId, alreadyOpen: false, error: null };
}

async function askTeam(db: Db, id: number, deps: EmergencyDeps): Promise<void> {
  const now = (deps.now ?? Date.now)();
  const claimed = await update(db, id, meta => meta.step === "asking_team" ? { ...meta, askedAt: now, asks: meta.asks + 1 } : null, deps);
  if (!claimed) return;
  const meta = claimed.after;
  if (!meta.brokenTeamPhone) {
    await update(db, id, current => { note(current, now, `${current.teamName} has no phone number. Tick the jobs they can't make on the card.`); return current; }, deps);
    return;
  }
  const jobs = meta.jobs.filter(job => job.state === "checking");
  await deliver(db, id, { kind: "ask_team", phone: meta.brokenTeamPhone, name: meta.teamName,
    body: meta.asks > 1 ? askTeamAgainText(jobs) : askTeamText(meta.teamName, meta.vehicle, jobs), jobIds: [], teamId: meta.teamId },
    "auto", "LeadFlow AI", deps);
}

// ── Which jobs (confirmed by the team or ticked by staff) ────────────────────────────────────────────────────────────

/** These jobs are the ones to cover: the customers are told, and the other teams are offered them. */
export async function confirmJobs(db: Db, id: number, jobIds: number[], by: string, deps: EmergencyDeps = {}): Promise<{ ok: boolean }> {
  const now = (deps.now ?? Date.now)();
  const wanted = new Set(jobIds);
  const done = await update(db, id, meta => {
    if (meta.step === "closed") return null;
    let changed = false;
    for (const job of meta.jobs) {
      if (wanted.has(job.jobId) && (job.state === "checking" || job.state === "not_affected")) { job.state = "confirmed"; changed = true; }
      else if (job.state === "checking") { job.state = "not_affected"; changed = true; }
    }
    if (!changed && meta.step === "working") return null;
    meta.step = "working";
    // An answer to the team's check is no longer needed once the jobs are known.
    meta.held = meta.held.filter(item => item.kind !== "ask_team");
    note(meta, now, `${by} confirmed the jobs to cover: ${meta.jobs.filter(job => job.state === "confirmed").map(job => firstName(job.customerName)).join(", ") || "none"}.`);
    return closeIfDone(meta, now);
  }, deps);
  if (!done) return { ok: false };
  const confirmed = done.after.jobs.filter(job => job.state === "confirmed").map(job => job.jobId);
  for (const jobId of confirmed) await textCustomerFirst(db, id, jobId, deps);
  if (confirmed.length) await offerJobs(db, id, confirmed, "auto", "LeadFlow AI", deps);
  return { ok: true };
}

async function textCustomerFirst(db: Db, id: number, jobId: number, deps: EmergencyDeps): Promise<void> {
  const claimed = await update(db, id, meta => { const job = jobOf(meta, jobId); if (!job || job.customerFirst) return null; job.customerFirst = "sending"; return meta; }, deps);
  if (!claimed) return;
  const job = jobOf(claimed.after, jobId)!;
  const status = job.customerPhone
    ? await deliver(db, id, { kind: "customer_first", phone: job.customerPhone, name: job.customerName, body: customerFirstText(job.customerName, claimed.after.vehicle), jobIds: [jobId], teamId: null }, "auto", "LeadFlow AI", deps)
    : "skipped";
  await update(db, id, meta => { const current = jobOf(meta, jobId); if (current) current.customerFirst = status; return meta; }, deps);
}

// ── Offers ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Teams assigned to at least one job today, except the team that can't work (days off and free time aren't checked). */
async function eligibleTeams(db: Db, meta: EmergencyMeta, deps: EmergencyDeps): Promise<TeamContact[]> {
  const contacts = await (deps.contacts ?? readTeamContacts)(db);
  const today = await (deps.todaysJobs ?? readTodaysJobs)(db, meta.date);
  const working = new Set(today.flatMap(job => job.teamId != null && job.teamId !== meta.teamId ? [job.teamId] : []));
  return Array.from(working).flatMap(teamId => { const contact = contacts.get(teamId); return contact ? [contact] : []; })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Offer these jobs to every eligible team, one text per team listing the jobs it may take. A team is never sent the same job
 * twice: its offer row (one per job per team) is written before the text, and the database refuses a second one.
 */
export async function offerJobs(db: Db, id: number, jobIds: number[], mode: "auto" | "button", by: string, deps: EmergencyDeps = {}, again = false,
  onlyTeamIds: number[] | null = null): Promise<{ offered: number }> {
  const card = await readEmergencyCard(db, id);
  if (!card?.active) return { offered: 0 };
  const meta = card.meta;
  const jobs = meta.jobs.filter(job => jobIds.includes(job.jobId) && ["confirmed", "offered", "office"].includes(job.state));
  if (!jobs.length) return { offered: 0 };
  const teams = await eligibleTeams(db, meta, deps);
  const avoided = await (deps.avoided ?? avoidedDefault)(db, jobs.flatMap(job => job.bookingId ? [job.bookingId] : []));
  const now = (deps.now ?? Date.now)();
  const plan = new Map<number, { team: TeamContact; jobs: EmergencyJob[] }>();
  const skipped = new Map<number, string[]>();
  for (const job of jobs) {
    const dontSend = new Set((job.bookingId ? avoided.get(job.bookingId) ?? [] : []).map(row => row.teamId));
    for (const team of teams) {
      if (onlyTeamIds && !onlyTeamIds.includes(team.teamId)) continue;
      if (dontSend.has(team.teamId)) { skipped.set(job.jobId, [...(skipped.get(job.jobId) ?? []), `${team.name} (don't-send)`]); continue; }
      if (!team.phone) { skipped.set(job.jobId, [...(skipped.get(job.jobId) ?? []), `${team.name} (no phone)`]); continue; }
      const entry = plan.get(team.teamId) ?? { team, jobs: [] };
      entry.jobs.push(job);
      plan.set(team.teamId, entry);
    }
  }
  let offered = 0;
  for (const { team, jobs: teamJobs } of Array.from(plan.values())) {
    // Opted out: never. Not allowed on its own: held on the card, and no offer row is written until it is really sent.
    const check = await autoTextCheck(db, team.phone, deps);
    if (!check.ok && (check.optedOut || mode === "auto")) {
      await holdOrSkip(db, id, { kind: "offer", phone: team.phone!, name: team.name, body: offerText(teamJobs), jobIds: teamJobs.map(job => job.jobId), teamId: team.teamId }, check, by, deps);
      if (check.optedOut) for (const job of teamJobs) skipped.set(job.jobId, [...(skipped.get(job.jobId) ?? []), `${team.name} (opted out)`]);
      continue;
    }
    const fresh: EmergencyJob[] = [];
    for (const job of teamJobs) {
      const inserted = await db.execute(sql`INSERT IGNORE INTO emergency_job_offers (caseId, leadflowJobId, teamId, teamName, teamPhone, status, offeredAtMs)
        VALUES (${id}, ${job.jobId}, ${team.teamId}, ${team.name}, ${team.phone}, 'offered', ${now})`);
      // "Offer again" reminds a team already offered (its row stays as it is).
      if (affected(inserted) === 1 || again) fresh.push(job);
    }
    if (!fresh.length) continue;
    const status = await sendNow(db, id, { kind: "offer", phone: team.phone!, name: team.name, body: offerText(fresh), jobIds: fresh.map(job => job.jobId), teamId: team.teamId }, by, deps);
    if (status === "sent") {
      offered++;
      await update(db, id, current => {
        for (const job of fresh) { const target = jobOf(current, job.jobId); if (target && !target.offeredTo.includes(team.name)) target.offeredTo.push(team.name); }
        return current;
      }, deps);
    }
  }
  const sentAt = (deps.now ?? Date.now)();
  await update(db, id, current => {
    for (const job of jobs) {
      const target = jobOf(current, job.jobId);
      if (!target || target.state === "taken") continue;
      target.skipped = Array.from(new Set([...target.skipped, ...(skipped.get(job.jobId) ?? [])]));
      if (target.offeredTo.length) { target.state = "offered"; if (again || !target.offeredAt) { target.offeredAt = sentAt; target.alertedAt = null; } }
    }
    return current;
  }, deps);
  // Nobody can be offered a job at all: it goes straight to the office.
  const after = await readEmergencyCard(db, id);
  for (const job of after?.meta.jobs.filter(job => jobIds.includes(job.jobId) && job.state === "confirmed" && !job.offeredTo.length
    && !after.meta.held.some(item => item.kind === "offer" && item.jobIds.includes(job.jobId))) ?? []) {
    await toOffice(db, id, job.jobId, plan.size ? `I couldn't text any team about ${firstName(job.customerName)}'s job.` : `There's no other team working today to offer ${firstName(job.customerName)}'s job to.`, deps);
  }
  return { offered };
}

async function toOffice(db: Db, id: number, jobId: number, reason: string, deps: EmergencyDeps): Promise<void> {
  const now = (deps.now ?? Date.now)();
  const done = await update(db, id, meta => {
    const job = jobOf(meta, jobId);
    if (!job || job.state === "taken" || job.alertedAt) return null;
    job.state = "office"; job.alertedAt = now;
    return meta;
  }, deps);
  if (done) await escalate(db, id, jobOf(done.after, jobId)?.customerPhone ?? null, reason, deps);
}

// ── Accepting (first team wins) ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Give the job to this team if nobody has it yet. Only one team can win a job: the winner's offer row carries the job's own
 * key, and the database refuses a second row with the same key. Returns "won", "taken" (someone else has it) or "closed".
 */
export async function acceptJob(db: Db, id: number, jobId: number, teamId: number, laterTime: string | null, by: string, deps: EmergencyDeps = {}): Promise<"won" | "taken" | "closed"> {
  const card = await readEmergencyCard(db, id);
  const job = card?.meta ? jobOf(card.meta, jobId) : undefined;
  if (!card?.active || !job || !["confirmed", "offered", "office"].includes(job.state)) return job?.state === "taken" ? "taken" : "closed";
  const contacts = await (deps.contacts ?? readTeamContacts)(db);
  const team = contacts.get(teamId);
  if (!team) return "closed";
  const now = (deps.now ?? Date.now)();
  await db.execute(sql`INSERT IGNORE INTO emergency_job_offers (caseId, leadflowJobId, teamId, teamName, teamPhone, status, offeredAtMs)
    VALUES (${id}, ${jobId}, ${teamId}, ${team.name}, ${team.phone}, 'offered', ${now})`);
  try {
    const claim = await db.execute(sql`UPDATE emergency_job_offers SET status = 'won', wonKey = ${`${id}:${jobId}`}, decidedAtMs = ${now}
      WHERE caseId = ${id} AND leadflowJobId = ${jobId} AND teamId = ${teamId} AND status IN ('offered', 'declined')`);
    if (affected(claim) !== 1) return "taken";
  } catch (error) {
    if (isDuplicate(error)) return "taken";
    throw error;
  }
  await db.execute(sql`UPDATE emergency_job_offers SET status = 'taken', decidedAtMs = ${now} WHERE caseId = ${id} AND leadflowJobId = ${jobId} AND status = 'offered'`);
  const won = await update(db, id, meta => {
    const target = jobOf(meta, jobId);
    if (!target) return null;
    target.state = "taken";
    target.takenBy = { teamId, teamName: team.name, at: now, laterTime, by };
    meta.held = meta.held.filter(item => !(item.kind === "offer" && item.jobIds.length === 1 && item.jobIds[0] === jobId));
    note(meta, now, `${team.name} took ${firstName(target.customerName)}'s job${laterTime ? ` (can come at ${timeLabel(laterTime, null)})` : ""}${by === team.name ? "" : ` (${by})`}.`);
    return meta;
  }, deps);
  if (!won) { log(`card #${id}: ${team.name} won job ${jobId} but the card couldn't be updated; finish it by hand`); return "won"; }
  log(`card #${id}: ${team.name} took job ${jobId}`);
  const target = jobOf(won.after, jobId)!;
  const assigned = await (deps.assign ?? assignVisit)(db, target, team, won.after, now);
  if (!assigned.ok) await escalate(db, id, target.customerPhone, `${team.name} took ${firstName(target.customerName)}'s job. I couldn't finish the team change: ${assigned.reason}`, deps);
  // The team that got it is told right away, with the address.
  if (team.phone) await deliver(db, id, { kind: "taken", phone: team.phone, name: team.name, body: wonText(target, laterTime), jobIds: [jobId], teamId }, "auto", "LeadFlow AI", deps);
  // The other teams that were offered this job.
  const others = rowsOf(await db.execute(sql`SELECT teamId, teamName, teamPhone FROM emergency_job_offers WHERE caseId = ${id} AND leadflowJobId = ${jobId} AND status = 'taken' AND teamId <> ${teamId}`));
  const offeredCounts = new Map(rowsOf(await db.execute(sql`SELECT teamId, COUNT(*) AS n FROM emergency_job_offers WHERE caseId = ${id} GROUP BY teamId`)).map(row => [Number(row.teamId), Number(row.n)]));
  for (const other of others) {
    if (!other.teamPhone) continue;
    await deliver(db, id, { kind: "taken", phone: String(other.teamPhone), name: String(other.teamName), body: takenText(target, (offeredCounts.get(Number(other.teamId)) ?? 1) > 1), jobIds: [jobId], teamId: Number(other.teamId) }, "auto", "LeadFlow AI", deps);
  }
  await textCustomerSecond(db, id, jobId, deps);
  await update(db, id, meta => closeIfDone(meta, (deps.now ?? Date.now)()), deps);
  return "won";
}

async function textCustomerSecond(db: Db, id: number, jobId: number, deps: EmergencyDeps): Promise<void> {
  const claimed = await update(db, id, meta => { const job = jobOf(meta, jobId); if (!job || job.customerSecond) return null; job.customerSecond = "sending"; return meta; }, deps);
  if (!claimed) return;
  const job = jobOf(claimed.after, jobId)!;
  const later = job.takenBy?.laterTime ?? null;
  const status = job.customerPhone
    ? await deliver(db, id, { kind: "customer_second", phone: job.customerPhone, name: job.customerName, body: customerSecondText(job, later), jobIds: [jobId], teamId: null }, "auto", "LeadFlow AI", deps)
    : "skipped";
  await update(db, id, meta => { const current = jobOf(meta, jobId); if (current) current.customerSecond = status; return meta; }, deps);
  // A later time is a question to the customer: their answer comes to the office.
  if (later && status === "sent") await escalate(db, id, job.customerPhone, `${firstName(job.customerName)} was asked whether ${timeLabel(later, null)} is OK. Watch for the answer.`, deps);
}

/**
 * The team change, the existing way: a LeadFlow visit gets the same one-visit team change a booking change makes (later visits
 * keep their team), and the Schedule gets the day's assignment for that visit, as dragging the job on the Schedule does. A
 * Launch27 visit only gets the Schedule's day assignment (its team lives in Launch27). Then the screens and the team's job list
 * refresh.
 */
export async function assignVisit(db: Db, job: EmergencyJob, team: TeamContact, meta: EmergencyMeta, now: number): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { eq } = await import("drizzle-orm");
  const { leadflowJobs, bookings, scheduleAssignments } = await import("../drizzle/schema");
  const { planVisitChange, applyVisitChange } = await import("./bookingVisitChangeService");
  const { operationalBookingLocalTime } = await import("./bookingRescheduleService");
  const { estimateDurationHours } = await import("./leadflowScheduleRouter");
  let launch27Visit = false;
  try {
    const problem = await db.transaction(async tx => {
      const [visit] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, job.jobId)).limit(1).for("update");
      if (!visit) return "the visit can't be found";
      if (visit.jobDate !== meta.date) return "the visit is no longer today";
      if (visit.bookingId == null) launch27Visit = true;
      else if (visit.teamId !== team.teamId) {
        const [booking] = await tx.select().from(bookings).where(eq(bookings.id, visit.bookingId)).limit(1).for("update");
        if (!booking) return "the booking can't be found";
        const bookingJobs = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)).for("update");
        const timeZone = booking.requestedTimeZone || "America/New_York";
        const previousTime = operationalBookingLocalTime(visit.serviceDateTime, timeZone);
        if (!previousTime) return "the visit's time is unavailable";
        const plan = await planVisitChange(tx, { kind: "reassign_team", scope: "visit", booking, job: visit, bookingJobs, today: meta.date, previousTime, timeZone,
          instructions: null, team: { id: team.teamId, name: team.name }, forUpdate: true });
        if (plan.manual.length) return plan.manual.join(" ");
        await applyVisitChange(tx, plan, { booking, instructions: null, team: { id: team.teamId, name: team.name }, actorAgentId: null, now: new Date(now) });
      }
      const start = visit.serviceDateTime ? Date.parse(visit.serviceDateTime) : NaN;
      const arrival = Number.isFinite(start) ? start : null;
      const departure = arrival == null ? null : arrival + estimateDurationHours(visit.serviceName ?? null, visit.bedrooms ?? null) * 3_600_000;
      const [route] = rowsOf(await tx.execute(sql`SELECT COALESCE(MAX(routeOrder), -1) AS last FROM schedule_assignments WHERE jobDate = ${meta.date} AND teamId = ${team.teamId}`));
      const routeOrder = Number(route?.last ?? -1) + 1;
      await tx.execute(sql`INSERT INTO ${scheduleAssignments} (jobDate, leadflowJobId, teamId, teamName, routeOrder, estimatedArrivalMs, estimatedDepartureMs, driveTimeSecs, isManual, rationale)
        VALUES (${meta.date}, ${job.jobId}, ${team.teamId}, ${team.name}, ${routeOrder}, ${arrival}, ${departure}, NULL, 1, NULL)
        ON DUPLICATE KEY UPDATE teamId = ${team.teamId}, teamName = ${team.name}, routeOrder = ${routeOrder}, estimatedArrivalMs = ${arrival},
          estimatedDepartureMs = ${departure}, driveTimeSecs = NULL, isManual = 1, rationale = NULL`);
      return null;
    });
    if (problem) return { ok: false, reason: problem };
  } catch (error) {
    return { ok: false, reason: errorText(error) };
  }
  try { (await import("./cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
  try { const { broadcastOpsUpdate } = await import("./sseBroadcast"); broadcastOpsUpdate("booking_funnel_update"); broadcastOpsUpdate("job_update"); } catch { /* refresh only */ }
  // No usual new-assignment texts: they include a "your team is on the way" text to the customer, who already gets the two
  // emergency texts. The new team gets emergency mode's own text with the address and instructions.
  if (!launch27Visit) await (await import("./nativeOperationsRefresh")).refreshNativeOperations({ visitIds: [job.jobId] }, "Emergency cover", { assignmentText: false });
  return launch27Visit ? { ok: false, reason: `it's a Launch27 visit. The Schedule shows ${team.name}; change the team in Launch27 too so their cleaner portal and pay follow.` } : { ok: true };
}

// ── Reading team texts (AI) ──────────────────────────────────────────────────────────────────────────────────────────

const normalize = (value: string) => value.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim();
const isObj = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const keyOf = (jobId: number) => `J${jobId}`;
const jsonFrom = (raw: string) => { const start = raw.indexOf("{"), end = raw.lastIndexOf("}"); return start >= 0 && end > start ? JSON.parse(raw.slice(start, end + 1)) : null; };

export const WHICH_JOBS_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["cantMake", "all", "none", "evidenceQuote"],
  properties: { cantMake: { type: "array", items: { type: "string" } }, all: { type: "boolean" }, none: { type: "boolean" }, evidenceQuote: { type: "string" } },
};
export const WHICH_JOBS_PROMPT = `A cleaning team told our office (Maids in Black) they can't work today, and we asked them which of today's jobs they can't make. Read their reply as JSON:
- cantMake: the jobKeys of the jobs they say they can't make (match the customer's name, the town or the time).
- all: true when they say they can't make any of them ("none", "all of them", "I can't do any").
- none: true when they say they can make all of them after all.
- evidenceQuote: the exact words of the reply that say it ("" when it doesn't say).
Never guess: when it isn't clear which jobs, leave cantMake empty and both flags false.`;

export const OFFER_REPLY_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["aboutOffer", "takes", "declines", "unclear", "evidenceQuote"],
  properties: {
    aboutOffer: { type: "boolean" },
    takes: { type: "array", items: { type: "object", additionalProperties: false, required: ["jobKey", "time"], properties: { jobKey: { type: "string" }, time: { type: "string" } } } },
    declines: { type: "boolean" }, unclear: { type: "boolean" }, evidenceQuote: { type: "string" },
  },
};
export const OFFER_REPLY_PROMPT = `We offered a cleaning team one or more urgent jobs for today (offered). Read the team's reply as JSON:
- aboutOffer: true when the reply answers the offer (yes, no, which one, a time). False when it's about something else.
- takes: the jobs they agree to take, by jobKey (match the town, time or kind of clean; when only one job was offered, a plain yes means that one). time: "" when they can come at the offered time, or the 24-hour HH:MM they say they can come instead when it's later.
- declines: true when they say no to all of it.
- unclear: true when they want a job but it isn't clear which one.
- evidenceQuote: the exact words of the reply that say it ("" when nothing).
Never guess.`;

export interface WhichJobsAnswer { jobIds: number[]; all: boolean; none: boolean }
export function validateWhichJobs(raw: unknown, text: string, jobs: EmergencyJob[]): WhichJobsAnswer | null {
  if (!isObj(raw)) return null;
  const quote = typeof raw.evidenceQuote === "string" ? raw.evidenceQuote.trim() : "";
  if (!quote || !normalize(text).includes(normalize(quote))) return null;
  if (raw.all === true) return { jobIds: jobs.map(job => job.jobId), all: true, none: false };
  if (raw.none === true) return { jobIds: [], all: false, none: true };
  const keys = new Set(Array.isArray(raw.cantMake) ? raw.cantMake.filter((key): key is string => typeof key === "string") : []);
  const jobIds = jobs.filter(job => keys.has(keyOf(job.jobId))).map(job => job.jobId);
  return jobIds.length ? { jobIds, all: false, none: false } : null;
}
export interface OfferAnswer { aboutOffer: boolean; takes: Array<{ jobId: number; laterTime: string | null }>; declines: boolean; unclear: boolean }
export function validateOfferReply(raw: unknown, text: string, offered: EmergencyJob[]): OfferAnswer | null {
  if (!isObj(raw)) return null;
  if (raw.aboutOffer !== true) return { aboutOffer: false, takes: [], declines: false, unclear: false };
  const quote = typeof raw.evidenceQuote === "string" ? raw.evidenceQuote.trim() : "";
  if (!quote || !normalize(text).includes(normalize(quote))) return null;
  const takes: OfferAnswer["takes"] = [];
  for (const entry of Array.isArray(raw.takes) ? raw.takes.filter(isObj) : []) {
    const job = offered.find(one => keyOf(one.jobId) === entry.jobKey);
    const time = typeof entry.time === "string" ? entry.time.trim() : "";
    if (!job || takes.some(one => one.jobId === job.jobId)) continue;
    const later = /^\d{2}:\d{2}$/.test(time) && time >= "06:00" && time <= "20:00" && (!job.time || time > job.time) ? time : null;
    takes.push({ jobId: job.jobId, laterTime: later });
  }
  return { aboutOffer: true, takes, declines: raw.declines === true && !takes.length, unclear: raw.unclear === true && !takes.length };
}

async function readReply(prompt: string, schema: Record<string, unknown>, payload: unknown, deps: EmergencyDeps): Promise<unknown> {
  try { return jsonFrom(await (deps.read ?? readDefault)({ systemPrompt: prompt, userPrompt: JSON.stringify(payload), outputSchema: schema })); }
  catch (error) { log(`read failed (${errorText(error)})`); return null; }
}

/**
 * A text from a team while an emergency is open: the team that can't work saying which jobs, or a team answering an offer.
 * Returns true when emergency mode answered it (the usual AI reply is then skipped, so the team doesn't get two answers).
 */
export async function handleEmergencyTeamText(db: Db, fromPhone: string, text: string, deps: EmergencyDeps = {}): Promise<boolean> {
  const digits = ten(fromPhone);
  if (!digits || !text.trim()) return false;
  const cases = await activeCases(db);
  if (!cases.length) return false;
  // 1. The team that can't work, while LeadFlow waits for which jobs.
  for (const { id, meta } of cases) {
    if (meta.step !== "asking_team" || ten(meta.brokenTeamPhone) !== digits) continue;
    const jobs = meta.jobs.filter(job => job.state === "checking");
    const answer = validateWhichJobs(await readReply(WHICH_JOBS_PROMPT, WHICH_JOBS_SCHEMA, { reply: text,
      jobs: jobs.map(job => ({ jobKey: keyOf(job.jobId), customer: firstName(job.customerName), town: job.town, time: job.timeLabel })) }, deps), text, jobs);
    const now = (deps.now ?? Date.now)();
    if (answer?.none) {
      await update(db, id, current => { for (const job of current.jobs) if (job.state === "checking") job.state = "not_affected";
        note(current, now, `${current.teamName} said they can make their jobs after all: "${text.trim().slice(0, 160)}"`); current.step = "closed"; current.closedAt = now; current.closedBy = current.teamName; return current; }, deps);
      return true;
    }
    if (answer?.jobIds.length) { await update(db, id, current => { note(current, now, `${current.teamName} replied: "${text.trim().slice(0, 160)}"`); return current; }, deps); await confirmJobs(db, id, answer.jobIds, meta.teamName, deps); return true; }
    await update(db, id, current => { note(current, now, `${current.teamName} replied: "${text.trim().slice(0, 160)}" (not clear which jobs)`); return current; }, deps);
    if (meta.asks < 2) await askTeam(db, id, deps);
    else await escalate(db, id, null, `${meta.teamName}'s answer doesn't say which jobs. Tick them on the card.`, deps);
    return true;
  }
  // 2. A team answering an offer.
  const ids = cases.map(entry => entry.id);
  const rows = rowsOf(await db.execute(sql`SELECT caseId, leadflowJobId, teamId, teamName, status FROM emergency_job_offers
    WHERE caseId IN (${sql.join(ids.map(value => sql`${value}`), sql`, `)}) AND teamPhone = ${`+1${digits}`} ORDER BY offeredAtMs DESC`));
  if (!rows.length) return false;
  const caseId = Number(rows[0].caseId);
  const meta = cases.find(entry => entry.id === caseId)!.meta;
  const teamId = Number(rows[0].teamId), teamName = String(rows[0].teamName);
  const mine = rows.filter(row => Number(row.caseId) === caseId);
  const offered = meta.jobs.filter(job => mine.some(row => Number(row.leadflowJobId) === job.jobId));
  const answer = validateOfferReply(await readReply(OFFER_REPLY_PROMPT, OFFER_REPLY_SCHEMA, { reply: text,
    offered: offered.map(job => ({ jobKey: keyOf(job.jobId), job: job.service, town: job.town, time: job.timeLabel, startsAt: job.time, stillOpen: job.state !== "taken" })) }, deps), text, offered);
  if (!answer || !answer.aboutOffer) return false;
  const now = (deps.now ?? Date.now)();
  const phone = `+1${digits}`;
  if (answer.takes.length) {
    for (const take of answer.takes) {
      const result = await acceptJob(db, caseId, take.jobId, teamId, take.laterTime, teamName, deps);
      if (result !== "won") {
        const job = offered.find(one => one.jobId === take.jobId)!;
        await deliver(db, caseId, { kind: "taken", phone, name: teamName, body: takenText(job, offered.length > 1), jobIds: [job.jobId], teamId }, "auto", "LeadFlow AI", deps);
      }
    }
    return true;
  }
  if (answer.declines) {
    await db.execute(sql`UPDATE emergency_job_offers SET status = 'declined', decidedAtMs = ${now} WHERE caseId = ${caseId} AND teamId = ${teamId} AND status = 'offered'`);
    await update(db, caseId, current => { note(current, now, `${teamName} said no: "${text.trim().slice(0, 120)}"`); return current; }, deps);
    return true;
  }
  if (answer.unclear) {
    const open = offered.filter(job => job.state !== "taken");
    if (open.length) await deliver(db, caseId, { kind: "ask_back", phone, name: teamName, body: askBackText(open), jobIds: open.map(job => job.jobId), teamId }, "auto", "LeadFlow AI", deps);
    return true;
  }
  return false;
}

/** Is any team text worth reading for emergency mode right now? (A quick check before the usual reply.) */
export async function emergencyWaitingOn(db: Db, fromPhone: string): Promise<boolean> {
  const digits = ten(fromPhone);
  if (!digits) return false;
  const cases = await activeCases(db);
  if (cases.some(entry => entry.meta.step === "asking_team" && ten(entry.meta.brokenTeamPhone) === digits)) return true;
  if (!cases.length) return false;
  const [row] = rowsOf(await db.execute(sql`SELECT id FROM emergency_job_offers WHERE caseId IN (${sql.join(cases.map(entry => sql`${entry.id}`), sql`, `)})
    AND teamPhone = ${`+1${digits}`} LIMIT 1`));
  return Boolean(row);
}

// ── Card buttons ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** [Send these texts]: the texts LeadFlow held because it may not text on its own (opted-out people still never). */
export async function sendHeldTexts(db: Db, id: number, by: string, deps: EmergencyDeps = {}): Promise<{ sent: number }> {
  const taken = await update(db, id, meta => meta.held.length ? { ...meta, held: [] } : null, deps);
  if (!taken) return { sent: 0 };
  let sent = 0;
  const offers = taken.before.held.filter(item => item.kind === "offer");
  for (const item of taken.before.held.filter(entry => entry.kind !== "offer")) {
    // A team's "which jobs" question is no longer needed once the jobs are known; a customer text only once.
    if (item.kind === "ask_team" && taken.before.step !== "asking_team") continue;
    const status = await deliver(db, id, item, "button", by, deps);
    if (status === "sent") sent++;
    if (item.kind === "customer_first" || item.kind === "customer_second") {
      const field = item.kind === "customer_first" ? "customerFirst" : "customerSecond";
      await update(db, id, meta => { const job = jobOf(meta, item.jobIds[0]); if (job) job[field] = status; return meta; }, deps);
    }
  }
  // Held offers: one offer per team, each job only to the teams it was held for (an offer row is written as it is sent).
  if (offers.length) {
    const jobIds = Array.from(new Set(offers.flatMap(item => item.jobIds)));
    const teamIds = Array.from(new Set(offers.flatMap(item => item.teamId == null ? [] : [item.teamId])));
    sent += (await offerJobs(db, id, jobIds, "button", by, deps, false, teamIds)).offered;
  }
  return { sent };
}
/** [Offer again]: the same job to every eligible team again (teams already offered get a reminder). */
export async function offerAgain(db: Db, id: number, jobId: number, by: string, deps: EmergencyDeps = {}) {
  await update(db, id, meta => { const job = jobOf(meta, jobId); if (!job || job.state === "taken") return null; job.state = job.offeredTo.length ? "offered" : "confirmed"; return meta; }, deps);
  return offerJobs(db, id, [jobId], "button", by, deps, true);
}
/** [Assign a team myself]. */
export async function assignTeamFromButton(db: Db, id: number, jobId: number, teamId: number, by: string, deps: EmergencyDeps = {}) {
  return acceptJob(db, id, jobId, teamId, null, by, deps);
}
/** [Text Emily to reschedule]. */
export async function textToReschedule(db: Db, id: number, jobId: number, by: string, deps: EmergencyDeps = {}): Promise<"sent" | "failed" | "held" | "skipped" | "closed"> {
  const card = await readEmergencyCard(db, id);
  const job = card?.active ? jobOf(card.meta, jobId) : undefined;
  if (!job || !job.customerPhone || job.state === "taken") return "closed";
  const status = await deliver(db, id, { kind: "reschedule", phone: job.customerPhone, name: job.customerName, body: rescheduleText(job.customerName), jobIds: [jobId], teamId: null }, "button", by, deps);
  if (status === "sent") await update(db, id, meta => { const target = jobOf(meta, jobId); if (target) target.state = "closed"; note(meta, (deps.now ?? Date.now)(), `${by} asked ${firstName(job.customerName)} to reschedule.`); return closeIfDone(meta, (deps.now ?? Date.now)()); }, deps);
  return status;
}
/** Staff tick the jobs on the card (instead of waiting for the team's answer). */
export async function confirmJobsFromButton(db: Db, id: number, jobIds: number[], by: string, deps: EmergencyDeps = {}) {
  return confirmJobs(db, id, jobIds, by, deps);
}
export async function closeEmergency(db: Db, id: number, by: string, deps: EmergencyDeps = {}): Promise<boolean> {
  const now = (deps.now ?? Date.now)();
  return Boolean(await update(db, id, meta => ({ ...meta, step: "closed", closedAt: now, closedBy: by }), deps));
}

// ── The every-minute check ───────────────────────────────────────────────────────────────────────────────────────────

/** Nobody has taken a job 15 minutes after the offers went out: the office is told. A case from an earlier day closes. */
export async function runEmergencyChecks(db: Db, deps: EmergencyDeps = {}): Promise<{ checked: number }> {
  const now = (deps.now ?? Date.now)();
  const today = easternDate(now);
  const cases = await activeCases(db);
  for (const { id, meta } of cases) {
    try {
      if (meta.date < today) { await update(db, id, current => ({ ...current, step: "closed", closedAt: now, closedBy: "end of day" }), deps); continue; }
      for (const job of meta.jobs) {
        if (job.state === "offered" && job.offeredAt && !job.alertedAt && now - job.offeredAt >= EMERGENCY_NO_TAKER_MS)
          await toOffice(db, id, job.jobId, `nobody has taken ${firstName(job.customerName)}'s job (${job.timeLabel}) 15 minutes after I offered it.`, deps);
      }
      // The team that can't work hasn't said which jobs after 15 minutes: the office ticks them.
      if (meta.step === "asking_team" && meta.askedAt && now - meta.askedAt >= EMERGENCY_NO_TAKER_MS && !meta.notes.some(entry => entry.text.startsWith("Office: no answer")))
        await update(db, id, current => { note(current, now, `Office: no answer from ${current.teamName} yet. Tick the jobs they can't make on the card.`); return current; }, deps);
    } catch (error) { log(`card #${id}: check failed (${errorText(error)})`); }
  }
  return { checked: cases.length };
}

/** The team a phone belongs to (its team phone, or a cleaner on that team), for a team's own text. */
export async function teamIdForPhone(db: Db, phone: string): Promise<number | null> {
  const digits = ten(phone);
  if (!digits) return null;
  const contacts = await readTeamContacts(db);
  const own = Array.from(contacts.values()).find(team => ten(team.phone) === digits);
  if (own) return own.teamId;
  const profile = rowsOf(await db.execute(sql`SELECT phone, launch27TeamId FROM cleaner_profiles WHERE isActive = 1 AND phone IS NOT NULL`)).find(row => ten(row.phone) === digits);
  const l27 = profile?.launch27TeamId == null ? null : Number(profile.launch27TeamId);
  return l27 ? Array.from(contacts.values()).find(team => team.launch27TeamId === l27)?.teamId ?? null : null;
}

// ── For the screens ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The Schedule's "Emergency: team can't work" popup: today's teams with jobs left, and those jobs. */
export async function todaysTeamsWithJobs(db: Db, deps: Pick<EmergencyDeps, "now" | "todaysJobs"> = {}) {
  const date = easternDate((deps.now ?? Date.now)());
  const jobs = (await (deps.todaysJobs ?? readTodaysJobs)(db, date)).filter(job => job.teamId != null && job.portalStatus !== "completed");
  const teams = new Map<number, { teamId: number; teamName: string; jobs: Array<{ jobId: number; customerName: string; town: string | null; timeLabel: string }> }>();
  for (const job of jobs) {
    const entry = teams.get(job.teamId!) ?? { teamId: job.teamId!, teamName: job.teamName ?? "Team", jobs: [] };
    entry.jobs.push({ jobId: job.jobId, customerName: job.customerName, town: townOf(job.address), timeLabel: job.timeLabel });
    teams.set(job.teamId!, entry);
  }
  return { date, teams: Array.from(teams.values()).sort((a, b) => a.teamName.localeCompare(b.teamName)) };
}

/** The card: its state, and the teams staff can pick for "Assign a team myself" (any active team but the one that can't work). */
export async function emergencyCardView(db: Db, id: number) {
  const card = await readEmergencyCard(db, id);
  if (!card) return null;
  const contacts = await readTeamContacts(db);
  const teams = Array.from(contacts.values()).filter(team => team.teamId !== card.meta.teamId)
    .map(team => ({ teamId: team.teamId, name: team.name })).sort((a, b) => a.name.localeCompare(b.name));
  return { id: card.id, active: card.active, meta: card.meta, teams };
}
