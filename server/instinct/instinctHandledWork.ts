/**
 * Cleaner texts and YES confirmations (audit gaps #1 and #2, owner-approved 2026-12-05).
 * #1 A text from one of our cleaners (cleaner_profiles phone, last 10 digits, the same match the inbound-text webhook uses):
 *    Instinct sees that cleaner's jobs today exactly as the cleaner app shows them (time, address, instructions with entry
 *    codes) and answers from them. "I'm here" runs the cleaner app's own Arrived step, which sends the customer the usual
 *    "your team has arrived" text; it counts as done only when the text service accepted it (a message ID).
 * #2 A reply to our "Reply YES to confirm" text: Instinct sees the pending confirmation. On YES, LeadFlow records it (if not
 *    already recorded) and reads it back; Instinct replies "Thanks, you're confirmed ...".
 * When Instinct handled it without a staff task, a "Handled by Instinct" card (its items ticked by LeadFlow AI) is closed
 * by LeadFlow AI right away (owner, 2026-12-26: "the things the agent does they just close them"; it keeps its green line
 * and still opens). Anything that couldn't be done or checked is a normal staff task instead. Logged as [InstinctHandled].
 */
import { sql } from "drizzle-orm";
import type { getDb } from "../db";
import type { ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rows = (result: unknown): Record<string, any>[] => (result as any)[0] ?? [];
const log = (message: string) => console.log(`[InstinctHandled] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
/** A confirmation text sent longer ago than this is not "pending" any more. */
const CONFIRMATION_WINDOW_MS = 48 * 3_600_000;
const ARRIVED_ALREADY = new Set(["arrived", "in_progress", "completed", "finished"]);

type PortalJob = Awaited<ReturnType<typeof import("../cleanerPortalReadOnlyRouter").readCleanerJobsToday>>[number];
export interface HandledWorkDeps {
  now?: () => number;
  /** The cleaner app's Today list for one cleaner (default: the portal's own reader). */
  readJobsToday?: (cleanerId: number) => Promise<PortalJob[]>;
  /** The cleaner app's Arrived step (default: the portal's own). */
  markArrived?: (cleanerId: number, portalJobKey: string) => Promise<{ customerNotified: boolean; notificationError: string | null; notificationAlreadySent: boolean; notificationMessageId: string | null }>;
  /** Lockout case sends, settings and clock (tests). */
  lockout?: import("../lockoutCase").LockoutDeps;
}
const readJobsDefault = async (cleanerId: number) => (await import("../cleanerPortalReadOnlyRouter")).readCleanerJobsToday(cleanerId);
const markArrivedDefault = async (cleanerId: number, key: string) => (await import("../cleanerPortalProgressRouter")).markCleanerArrived(cleanerId, key);

/** Cleaner profiles with this phone number (last 10 digits). */
async function cleanersForPhone(db: Db, phone: string): Promise<Array<{ id: number; name: string }>> {
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return [];
  return rows(await db.execute(sql`SELECT id, name FROM cleaner_profiles
    WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) = ${digits} ORDER BY isActive DESC, id LIMIT 5`))
    .map(row => ({ id: Number(row.id), name: String(row.name ?? "").trim() || "Cleaner" }));
}

/** The jobs as Instinct sees them: what the cleaner app shows, without pay. */
function modelJob(job: PortalJob): Record<string, unknown> {
  const fields: Record<string, unknown> = { jobKey: job.portalJobKey, time: job.time || null, customerName: job.customerName,
    customerPhone: job.customerPhone || null, address: job.address || null, service: job.serviceName, bedrooms: job.bedrooms,
    bathrooms: job.bathrooms, extras: job.extras.length ? job.extras : null, bookingStatus: job.bookingStatus, status: job.jobStatus,
    instructions: job.customerNotes, staffNotes: job.staffNotes };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined && value !== ""));
}

/** The cleaner's own jobs today, by cleaner, for the cleaner who sent this text (null when the number isn't a cleaner's). */
async function cleanerJobsToday(db: Db, phone: string, deps: HandledWorkDeps): Promise<{ cleaner: { id: number; name: string }; jobs: PortalJob[] } | null> {
  const cleaners = await cleanersForPhone(db, phone);
  if (!cleaners.length) return null;
  const readJobs = deps.readJobsToday ?? readJobsDefault;
  let first: { cleaner: { id: number; name: string }; jobs: PortalJob[] } | null = null, failure: unknown = null;
  for (const cleaner of cleaners) {
    try {
      const jobs = await readJobs(cleaner.id);
      if (jobs.length) return { cleaner, jobs };
      first ??= { cleaner, jobs };
    } catch (error) { failure = error; }
  }
  if (first) return first;
  throw failure;
}

/** bookingContext.cleanerToday for a text from one of our cleaners; null for anyone else. */
export async function readCleanerTodayForInstinct(db: Db, phone: string, deps: HandledWorkDeps = {}): Promise<Record<string, unknown> | null> {
  const found = await cleanerJobsToday(db, phone, deps);
  if (!found) return null;
  return { cleanerName: found.cleaner.name, jobs: found.jobs.map(modelJob) };
}

/**
 * Texts (owner-approved 2026-12-16): the same cleanerToday, plus what LeadFlow will do because of this text (running late,
 * days off or available, start time; read by cleanerNotices). leadflowWillDo is shown to Instinct; the notice itself is kept
 * beside the record for the after-reply step. A failed read leaves cleanerToday exactly as before.
 */
export async function readCleanerTodayWithNotice(db: Db, phone: string, inboundText: string, deps: HandledWorkDeps & {
  readNotice?: (input: { inboundText: string; cleanerName: string; jobs: import("./cleanerNotices").CleanerNoticeJob[] }) => Promise<import("./cleanerNotices").CleanerNotice | null>;
} = {}): Promise<Record<string, unknown> | null> {
  const found = await cleanerJobsToday(db, phone, deps);
  if (!found) return null;
  const cleanerToday: Record<string, unknown> = { cleanerName: found.cleaner.name, jobs: found.jobs.map(modelJob) };
  const notices = await import("./cleanerNotices");
  const jobs = found.jobs.map(job => ({ jobKey: job.portalJobKey, time: job.time || null, customerName: job.customerName, status: job.jobStatus,
    customerPhone: job.customerPhone || null, address: job.address || null }));
  const notice = await (deps.readNotice ?? (input => notices.readCleanerNotice(input)))({ inboundText, cleanerName: found.cleaner.name, jobs }).catch(() => null);
  // Lockouts (owner-approved 2026-12-18): an open case for this team (LeadFlow asked them "did you get in?").
  const lockout = await import("../lockoutCase");
  const openLockouts = await lockout.openLockoutLinesForTeam(db, phone).catch(() => [] as string[]);
  if (!notice) {
    if (openLockouts.length) cleanerToday.leadflowWillDo = openLockouts;
    return cleanerToday;
  }
  const noAccessJob = notice.noAccess ? jobs.find(job => job.jobKey === notice.noAccess!.jobKey) : undefined;
  const lockoutTextsCustomer = noAccessJob ? (await lockout.autoTextCheck(db, noAccessJob.customerPhone ?? null, deps.lockout)).ok : false;
  cleanerToday.leadflowWillDo = [...notices.noticeForInstinct(notice, jobs, { lockoutTextsCustomer }), ...openLockouts];
  notices.attachCleanerNotice(cleanerToday, { notice, cleanerId: found.cleaner.id, cleanerName: found.cleaner.name, jobs });
  return cleanerToday;
}

export interface PendingConfirmation { id: number; date: string; day: string; time: string | null; alreadyConfirmed: boolean }

/** The newest confirmation text we sent this number in the last 48 hours, for a cleaning today or later that is still on. */
export async function readPendingConfirmation(db: Db, phone: string, nowMs = Date.now()): Promise<PendingConfirmation | null> {
  const { normalizePhone } = await import("../utils/phone");
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const today = easternDate(nowMs);
  const [row] = rows(await db.execute(sql`SELECT c.id, c.jobDate, c.smsConfirmedAt, c.aiOutcome, j.serviceDateTime
    FROM confirmation_calls c JOIN leadflow_jobs j ON j.id = c.leadflowJobId
    WHERE c.calledPhone = ${normalized} AND c.smsFollowupSent = 1 AND c.smsFollowupAt >= ${nowMs - CONFIRMATION_WINDOW_MS}
      AND c.jobDate >= ${today} AND j.jobDate = c.jobDate AND j.bookingStatus NOT IN ('cancelled', 'rescheduled')
    ORDER BY c.smsFollowupAt DESC, c.id DESC LIMIT 1`));
  if (!row) return null;
  const { timeForPortal } = await import("../cleanerPortalReadOnlyRouter");
  const date = String(row.jobDate);
  const tomorrow = easternDate(nowMs + 86_400_000);
  const day = date === today ? "today" : date === tomorrow ? "tomorrow"
    : new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
  return { id: Number(row.id), date, day, time: timeForPortal(row.serviceDateTime ?? null) || null,
    alreadyConfirmed: row.smsConfirmedAt != null || row.aiOutcome === "confirmed" };
}

/** bookingContext.appointmentConfirmation: what Instinct is told about the pending confirmation (null when there is none). */
export async function readPendingConfirmationForInstinct(db: Db, phone: string): Promise<Record<string, unknown> | null> {
  const pending = await readPendingConfirmation(db, phone);
  if (!pending) return null;
  return { date: pending.date, day: pending.day, ...(pending.time ? { time: pending.time } : {}), alreadyConfirmed: pending.alreadyConfirmed };
}

/** Records the customer's YES (the same fields the existing confirmation-reply handler sets), then reads it back. */
export async function recordAppointmentConfirmation(db: Db, phone: string, nowMs = Date.now(), label = "Confirmed via SMS ✓"): Promise<{ confirmation: PendingConfirmation | null; verified: boolean }> {
  const confirmation = await readPendingConfirmation(db, phone, nowMs);
  if (!confirmation) return { confirmation: null, verified: false };
  if (!confirmation.alreadyConfirmed) {
    await db.execute(sql`UPDATE confirmation_calls SET smsConfirmedAt = ${nowMs}, aiOutcome = 'confirmed', aiOutcomeLabel = ${label}
      WHERE id = ${confirmation.id} AND smsConfirmedAt IS NULL`);
  }
  const [after] = rows(await db.execute(sql`SELECT smsConfirmedAt, aiOutcome FROM confirmation_calls WHERE id = ${confirmation.id} LIMIT 1`));
  return { confirmation, verified: Boolean(after) && (after.smsConfirmedAt != null || after.aiOutcome === "confirmed") };
}

/** "I'm here": the cleaner app's Arrived step for that job (the customer gets the usual "team has arrived" text once). */
export async function markArrivedFromText(db: Db, phone: string, jobKey: string, deps: HandledWorkDeps = {}): Promise<{ done: boolean; title: string }> {
  const found = await cleanerJobsToday(db, phone, deps);
  const job = found?.jobs.find(entry => entry.portalJobKey === jobKey);
  if (!found || !job) return { done: false, title: "The cleaner said they've arrived, but that job isn't on their jobs today. Check with the cleaner and text the customer that the team has arrived." };
  const place = `${job.customerName}${job.address ? ` at ${job.address}` : ""}`;
  if (ARRIVED_ALREADY.has(job.jobStatus)) return { done: true, title: `${place} was already marked arrived in the cleaner app; the customer wasn't texted again.` };
  try {
    const result = await (deps.markArrived ?? markArrivedDefault)(found.cleaner.id, jobKey);
    if (result.notificationAlreadySent) return { done: true, title: `Marked ${found.cleaner.name} arrived at ${place}. The customer already got the "team has arrived" text earlier; not sent again.` };
    if (result.customerNotified && result.notificationMessageId) return { done: true, title: `Marked ${found.cleaner.name} arrived at ${place} and texted the customer that the team has arrived (message ID ${result.notificationMessageId}).` };
    return { done: false, title: `Marked ${found.cleaner.name} arrived at ${place}, but the "team has arrived" text to the customer didn't go out (${result.notificationError ?? (job.customerPhone ? "no message ID" : "no customer phone on the booking")}). Text the customer that the team has arrived.` };
  } catch (error) {
    return { done: false, title: `The cleaner said they've arrived at ${place}, but marking it arrived failed (${errorText(error)}). Text the customer that the team has arrived.` };
  }
}

export interface InstinctHandledWork {
  binding: ClaudeCustomerSmsGenerationBinding;
  /** The text came from one of our cleaners and Instinct saw their jobs today. */
  cleanerText: boolean;
  confirmAppointment: boolean;
  arrivedJobKey: string | null;
  /** Instinct's reply already added a staff task for this text. */
  staffTask: boolean;
  /** Said on an AI phone call with Madison (owner, 2026-12-06), not texted. */
  byPhone?: boolean;
  /** Running late / days off / start time read from a cleaner's text (owner-approved 2026-12-16). */
  cleanerNotice?: import("./cleanerNotices").AttachedCleanerNotice | null;
}

/**
 * After the reply was sent: do and check the work, then show it. All done and no staff task → the green "Handled by
 * Instinct" card. Anything not done → a staff task (what was done stays ticked). Returns what was created.
 */
export async function runInstinctHandledWork(db: Db, work: InstinctHandledWork, deps: HandledWorkDeps = {}): Promise<"card" | "task" | "none"> {
  const now = deps.now ?? Date.now;
  const { binding } = work;
  const items: Array<{ title: string; done: boolean }> = [];
  let title = "";
  if (work.confirmAppointment) {
    title = work.byPhone ? "Appointment confirmed by phone" : "Appointment confirmed by text";
    try {
      const { confirmation, verified } = await recordAppointmentConfirmation(db, binding.fromPhone, now(), work.byPhone ? "Confirmed by phone ✓" : undefined);
      const when = confirmation ? `${confirmation.day}${confirmation.time ? ` at ${confirmation.time}` : ""}` : "";
      items.push(!confirmation ? { done: false, title: "Instinct told the customer they're confirmed, but no pending confirmation was found to record. Check the Confirmation Calls page." }
        : verified ? { done: true, title: `${confirmation.alreadyConfirmed ? "Already recorded" : "Recorded"} as confirmed on the Confirmation Calls page: cleaning ${when} (${confirmation.date}).` }
        : { done: false, title: `Instinct told the customer they're confirmed for ${when}, but it couldn't be recorded. Mark it confirmed on the Confirmation Calls page.` });
    } catch (error) {
      items.push({ done: false, title: `Instinct told the customer they're confirmed, but recording it failed (${errorText(error)}). Mark it confirmed on the Confirmation Calls page.` });
    }
  }
  // Lockouts (owner-approved 2026-12-18): the case (its own Command Chat card) starts first. When it texted the customer,
  // the usual "your team has arrived" text for that job isn't sent as well (one text per problem).
  let lockoutStarted = false, lockoutTextedJob: string | null = null;
  const noAccess = work.cleanerNotice?.notice.noAccess;
  if (work.cleanerNotice && noAccess) {
    const { cleanerId, cleanerName, jobs, notice } = work.cleanerNotice;
    const job = jobs.find(entry => entry.jobKey === noAccess.jobKey);
    if (job) {
      try {
        const { startLockoutCase } = await import("../lockoutCase");
        const started = await startLockoutCase(db, { jobKey: job.jobKey, customerName: job.customerName ?? null, customerPhone: job.customerPhone ?? null,
          address: job.address ?? null, jobTime: job.time ?? null, cleanerId, cleanerName, cleanerPhone: binding.fromPhone, evidenceQuote: notice.evidenceQuote }, deps.lockout);
        lockoutStarted = started.cardId !== null;
        if (started.customerTexted) lockoutTextedJob = job.jobKey;
      } catch (error) {
        log(`session ${binding.sessionId}: the lockout case couldn't start (${errorText(error)})`);
        title ||= "Team can't get in";
        items.push({ done: false, title: `${cleanerName} said they can't get into ${job.customerName ?? "today's job"}${job.time ? ` (${job.time})` : ""}, but LeadFlow couldn't start the lockout steps. Text or call the customer.` });
      }
    }
  }
  // Emergencies (owner-approved 2026-12-25): the team can't work today. Emergency mode (its own Command Chat card) asks
  // them which jobs, tells those customers and offers the jobs to the other teams.
  const cantWork = work.cleanerNotice?.notice.cantWorkToday;
  if (work.cleanerNotice && cantWork) {
    const { cleanerName, notice } = work.cleanerNotice;
    try {
      const emergency = await import("../emergencyCase");
      const teamId = await emergency.teamIdForPhone(db, binding.fromPhone);
      const started = teamId ? await emergency.startEmergency(db, { teamId, reason: cantWork.reason || null, evidenceQuote: notice.evidenceQuote, startedBy: cleanerName }) : null;
      if (!started || started.error) {
        title ||= "Team can't work today";
        items.push({ done: false, title: `${cleanerName} said they can't work today${cantWork.reason ? ` (${cantWork.reason})` : ""}, but LeadFlow couldn't start emergency mode${started?.error ? `: ${started.error}` : " (their team wasn't found)"}. Use Emergency on the Schedule.` });
      }
    } catch (error) {
      log(`session ${binding.sessionId}: emergency mode couldn't start (${errorText(error)})`);
      title ||= "Team can't work today";
      items.push({ done: false, title: `${cleanerName} said they can't work today, but LeadFlow couldn't start emergency mode. Use Emergency on the Schedule.` });
    }
  }
  if (work.arrivedJobKey && work.arrivedJobKey !== lockoutTextedJob) {
    title ||= "Cleaner arrived: customer texted";
    items.push(await markArrivedFromText(db, binding.fromPhone, work.arrivedJobKey, deps));
  }
  let availabilityItems: Array<{ title: string; done: boolean }> = [];
  if (work.cleanerNotice) {
    const notices = await import("./cleanerNotices");
    const { notice, cleanerId, cleanerName, jobs } = work.cleanerNotice;
    if (notice.runningLate) {
      title ||= "Cleaner running late: customer texted";
      const job = jobs.find(entry => entry.jobKey === notice.runningLate!.jobKey);
      items.push(job ? await notices.textRunningLate(db, cleanerName, job, notice.runningLate.minutes, deps)
        : { done: false, title: `${cleanerName} said they're running late, but that job isn't on their jobs today. Text the customer that the team is running late.` });
    }
    if (notice.availability.length) {
      availabilityItems = (await notices.recordAvailability(db, cleanerId, cleanerName, notice.availability, notice.evidenceQuote, deps)).items;
    }
  }
  // Days off / available / start time: their own record, listed by the Command Chat team-availability icon. When all of it
  // was recorded it is closed by LeadFlow AI right away (nothing for staff to do); cleanings to move keep it open as a task.
  if (availabilityItems.length) await recordAvailabilityTask(db, binding, availabilityItems, now);
  if (work.cleanerText && !items.length && availabilityItems.length) return availabilityItems.every(item => item.done) ? "card" : "task";
  // The lockout card is the record of a lockout: no second "Handled by Instinct" card for it.
  if (lockoutStarted && !items.length) return "none";
  if (work.cleanerText && !items.length) {
    title = "Answered a cleaner's question";
    items.push({ done: true, title: "Answered from the cleaner's jobs today, as the cleaner app shows them." });
  }
  if (!items.length) return "none";
  const allDone = items.every(item => item.done);
  if (allDone && work.staffTask) { log(`session ${binding.sessionId}: done (${items.map(item => item.title).join("; ")}); Instinct's staff task for this text is already open`); return "none"; }
  const { createInstinctTask, sourceFromBinding } = await import("./etaRequest");
  const id = await createInstinctTask(db, sourceFromBinding(binding), { title: allDone ? title : `${title} — needs staff`, items },
    `instinct-handled:v1:msg:${binding.providerMessageId}`.slice(0, 128), now, { closeWhenAllDone: true, mergeIntoOpenTask: { itemPrefix: "handled" } });
  log(`session ${binding.sessionId}: ${allDone ? "handled" : "needs staff"}${id === null ? " (card already exists)" : ` — task #${id}`}`);
  return id === null ? "none" : allDone ? "card" : "task";
}

async function recordAvailabilityTask(db: Db, binding: ClaudeCustomerSmsGenerationBinding, items: Array<{ title: string; done: boolean }>, now: () => number): Promise<void> {
  const { createInstinctTask, sourceFromBinding } = await import("./etaRequest");
  const { TEAM_AVAILABILITY_TASK_TITLE, AVAILABILITY_ITEM_PREFIX } = await import("./cleanerNotices");
  const allDone = items.every(item => item.done);
  const id = await createInstinctTask(db, sourceFromBinding(binding), { title: allDone ? TEAM_AVAILABILITY_TASK_TITLE : `${TEAM_AVAILABILITY_TASK_TITLE} — needs staff`, items },
    `instinct-availability:v1:msg:${binding.providerMessageId}`.slice(0, 128), now, { closeWhenAllDone: true, mergeIntoOpenTask: { itemPrefix: AVAILABILITY_ITEM_PREFIX } });
  log(`session ${binding.sessionId}: team availability ${allDone ? "recorded" : "recorded, cleanings to move"}${id === null ? " (already recorded)" : ` — task #${id}`}`);
}

/** Background start after the reply is sent: never awaited by the reply, never throws. */
export function startInstinctHandledWorkInBackground(work: InstinctHandledWork): void {
  void (async () => {
    const { getDb } = await import("../db");
    const db = await getDb();
    if (!db) { log(`session ${work.binding.sessionId}: database unavailable; nothing recorded`); return; }
    try { await runInstinctHandledWork(db, work); }
    catch (error) { console.error(`[InstinctHandled] session ${work.binding.sessionId}: failed:`, errorText(error)); }
  })();
}
