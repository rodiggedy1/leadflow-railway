import { TRPCError } from "@trpc/server";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { cleanerPortalJobProgress, leadflowJobs } from "../drizzle/schema";
import { cleanerProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { portalJobKeySchema, resolveOwnedLeadflowJob } from "./cleanerPortalJobResolver";
import "./retiredStatusProcedureBlock";
import { sendSms } from "./openphone";
import { getOrCreateCustomerPortalMagicLink } from "./customerPortalService";
import { broadcastOpsUpdate } from "./sseBroadcast";
import { mirrorTeamAppStatus } from "./teamAppFieldJobStatus";

// Start driving: 10, 15, 20, 30, 45 or 60 minutes, or a longer one under "Other" (owner, 2026-12-26).
const ETA_CHOICES: readonly number[] = [10, 15, 20, 30, 45, 60, 75, 90, 120];
// Running late: how many minutes to add to the ETA the customer was given (owner, 2026-12-26).
const LATE_CHOICES: readonly number[] = [10, 15, 20, 30];


function firstName(value: string) {
  return value.trim().split(/\s+/)[0] || "there";
}

function formatEtaTime(timestamp: number) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(timestamp));
}

export function currentEasternDate(now = new Date()) {
  const raw = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [month, day, year] = raw.split("/");
  return `${year}-${month}-${day}`;
}

export function canUpdatePortalProgress(jobDate: string, now = new Date()) {
  return jobDate === currentEasternDate(now);
}

/** Start driving, Running late, I've arrived and Start job are for today's jobs only (owner, 2026-12-26). */
function requireToday(job: { jobDate: string }) {
  if (!canUpdatePortalProgress(job.jobDate)) throw new TRPCError({ code: "BAD_REQUEST", message: "Job progress can only be updated on the scheduled service date." });
}

/** The new arrival time after Running late: the time the customer was given (or now, if that has passed) plus the minutes. */
export function lateEtaTimestamp(currentEta: number | null | undefined, addMinutes: number, nowMs = Date.now()) {
  return Math.max(currentEta ?? 0, nowMs) + addMinutes * 60_000;
}

/** The running-late text Instinct already sends customers (server/fieldMgmtEngine.ts), word for word. */
export function runningLateText(customerName: string, etaTimeStr: string) {
  return `Hi ${firstName(customerName)}! Your cleaning team is running a little behind and now expects to arrive around ${etaTimeStr}. ` +
    `Thank you for your patience — we'll keep you updated.`;
}

async function saveProgress(input: {
  cleanerId: number;
  teamId: number;
  leadflowJobId: number;
  jobStatus: "on_the_way" | "arrived" | "in_progress";
  etaTimestamp?: number;
  etaTimeStr?: string;
  arrivedAt?: Date;
  startedAt?: Date;
  visit: Parameters<typeof mirrorTeamAppStatus>[0];
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Portal progress is temporarily unavailable." });
  const existingRows = await db.select().from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, input.leadflowJobId)).limit(1);
  const existing = existingRows[0];
  const now = new Date();
  const record = {
    leadflowJobId: input.leadflowJobId,
    cleanerProfileId: input.cleanerId,
    teamId: input.teamId,
    jobStatus: input.jobStatus,
    etaTimestamp: input.etaTimestamp ?? existing?.etaTimestamp ?? null,
    etaTimeStr: input.etaTimeStr ?? existing?.etaTimeStr ?? null,
    arrivedAt: input.arrivedAt ?? existing?.arrivedAt ?? null,
    startedAt: input.startedAt ?? existing?.startedAt ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await db.insert(cleanerPortalJobProgress).values(record).onDuplicateKeyUpdate({ set: {
    cleanerProfileId: record.cleanerProfileId,
    teamId: record.teamId,
    jobStatus: record.jobStatus,
    etaTimestamp: record.etaTimestamp,
    etaTimeStr: record.etaTimeStr,
    arrivedAt: record.arrivedAt,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
  } });
  // The same status on the visit's field job, so check-in reminders, no-show alerts and ETA calls see it (sends nothing).
  await mirrorTeamAppStatus(input.visit, input.jobStatus, { etaTimestamp: input.etaTimestamp, etaTimeStr: input.etaTimeStr });
  broadcastOpsUpdate("job_update", { jobId: input.leadflowJobId });
  return record;
}

async function notifyClient(input: { db: NonNullable<Awaited<ReturnType<typeof getDb>>>; customerName: string; customerPhone: string | null; customerEmail: string | null; content: string }) {
  if (!input.customerPhone) return { customerNotified: false, notificationError: null as string | null, notificationMessageId: null as string | null };
  let portalLink: string | null = null;
  try {
    portalLink = await getOrCreateCustomerPortalMagicLink(input.db, {
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      customerEmail: input.customerEmail,
    });
  } catch (error) {
    console.error("[CleanerPortalProgress] Customer portal link generation failed; sending status text without a link.", error);
  }
  const content = portalLink ? `${input.content}\n\nOpen My Home: ${portalLink}` : input.content;
  const result = await sendSms({ to: input.customerPhone, content });
  return {
    customerNotified: result.success,
    notificationError: result.success ? null : (result.error ?? "The customer message could not be sent."),
    notificationMessageId: result.messageId ?? null,
  };
}

async function claimArrivalSms(input: { db: NonNullable<Awaited<ReturnType<typeof getDb>>>; leadflowJobId: number }) {
  const claimResult = await input.db.update(cleanerPortalJobProgress).set({
    arrivalSmsClaimedAt: new Date(),
    updatedAt: new Date(),
  }).where(and(
    eq(cleanerPortalJobProgress.leadflowJobId, input.leadflowJobId),
    isNull(cleanerPortalJobProgress.arrivalSmsClaimedAt),
  ));
  const claimHeader = (claimResult as any)?.[0];
  const claimed = claimHeader?.affectedRows ?? claimHeader?.rowsAffected ?? (claimResult as any)?.affectedRows ?? (claimResult as any)?.rowsAffected ?? 0;
  return claimed === 1;
}

async function recordArrivalSmsResult(input: {
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
  leadflowJobId: number;
  success: boolean;
  messageId: string | null;
  error: string | null;
}) {
  await input.db.update(cleanerPortalJobProgress).set({
    arrivalSmsSentAt: input.success ? new Date() : null,
    arrivalSmsMessageId: input.messageId,
    arrivalSmsError: input.error,
    updatedAt: new Date(),
  }).where(eq(cleanerPortalJobProgress.leadflowJobId, input.leadflowJobId));
}

async function claimEtaSms(input: { db: NonNullable<Awaited<ReturnType<typeof getDb>>>; leadflowJobId: number; minutes: number }) {
  const claimResult = await input.db.update(cleanerPortalJobProgress).set({
    etaSmsClaimedMinutes: input.minutes,
    updatedAt: new Date(),
  }).where(and(
    eq(cleanerPortalJobProgress.leadflowJobId, input.leadflowJobId),
    or(
      isNull(cleanerPortalJobProgress.etaSmsClaimedMinutes),
      ne(cleanerPortalJobProgress.etaSmsClaimedMinutes, input.minutes),
    ),
  ));
  const claimHeader = (claimResult as any)?.[0];
  const claimed = claimHeader?.affectedRows ?? claimHeader?.rowsAffected ?? (claimResult as any)?.affectedRows ?? (claimResult as any)?.rowsAffected ?? 0;
  return claimed === 1;
}

async function recordEtaSmsResult(input: {
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
  leadflowJobId: number;
  minutes: number;
  success: boolean;
  messageId: string | null;
  error: string | null;
}) {
  await input.db.update(cleanerPortalJobProgress).set({
    etaSmsSentMinutes: input.success ? input.minutes : null,
    etaSmsMessageId: input.messageId,
    etaSmsError: input.error,
    updatedAt: new Date(),
  }).where(eq(cleanerPortalJobProgress.leadflowJobId, input.leadflowJobId));
}

/**
 * The cleaner app's "Arrived" step: marks the job arrived and sends the customer the usual "your team has arrived" text once.
 * Also used when a cleaner texts that they've arrived and Instinct answers (owner, 2026-12-05); same checks, same text.
 */
export async function markCleanerArrived(cleanerId: number, portalJobKey: string, options: { todayOnly?: boolean } = {}) {
  const { db, cleaner, job } = await resolveOwnedLeadflowJob(cleanerId, portalJobKey, "Portal progress is temporarily unavailable.");
  if (options.todayOnly) requireToday(job);
  const progress = await saveProgress({ cleanerId: cleaner.id, teamId: cleaner.teamId!, leadflowJobId: job.id, jobStatus: "arrived", arrivedAt: new Date(), visit: job });
  if (!job.customerPhone) return { ...progress, customerNotified: false, notificationError: null as string | null, notificationAlreadySent: false, notificationMessageId: null as string | null };
  const claimed = await claimArrivalSms({ db, leadflowJobId: job.id });
  if (!claimed) return { ...progress, customerNotified: false, notificationError: null as string | null, notificationAlreadySent: true, notificationMessageId: null as string | null };
  const notification = await notifyClient({ db, customerName: job.customerName, customerPhone: job.customerPhone, customerEmail: job.customerEmail, content: `Hi ${firstName(job.customerName)}! Your Maids in Black team has arrived for your cleaning at ${job.jobAddress ?? "your address"}.` });
  await recordArrivalSmsResult({
    db,
    leadflowJobId: job.id,
    success: notification.customerNotified,
    messageId: notification.notificationMessageId,
    error: notification.notificationError,
  });
  return { ...progress, customerNotified: notification.customerNotified, notificationError: notification.notificationError, notificationAlreadySent: false, notificationMessageId: notification.notificationMessageId };
}

export const cleanerPortalProgressRouter = router({
  getForJob: cleanerProcedure.input(z.object({ portalJobKey: portalJobKeySchema })).query(async ({ ctx, input }) => {
    const { db, job } = await resolveOwnedLeadflowJob(ctx.cleaner.cleanerId, input.portalJobKey, "Portal progress is temporarily unavailable.");
    const rows = await db.select({ jobStatus: cleanerPortalJobProgress.jobStatus, etaTimestamp: cleanerPortalJobProgress.etaTimestamp, etaTimeStr: cleanerPortalJobProgress.etaTimeStr, arrivedAt: cleanerPortalJobProgress.arrivedAt, startedAt: cleanerPortalJobProgress.startedAt }).from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1);
    return rows[0] ?? null;
  }),
  setEta: cleanerProcedure.input(z.object({ portalJobKey: portalJobKeySchema, minutes: z.number().int().refine(value => ETA_CHOICES.includes(value), "Choose one of the listed arrival times.") })).mutation(async ({ ctx, input }) => {
    const { db, cleaner, job } = await resolveOwnedLeadflowJob(ctx.cleaner.cleanerId, input.portalJobKey, "Portal progress is temporarily unavailable.");
    requireToday(job);
    const etaTimestamp = Date.now() + input.minutes * 60_000;
    const etaTimeStr = formatEtaTime(etaTimestamp);
    const progress = await saveProgress({ cleanerId: cleaner.id, teamId: cleaner.teamId!, leadflowJobId: job.id, jobStatus: "on_the_way", etaTimestamp, etaTimeStr, visit: job });
    if (!job.customerPhone) return { ...progress, customerNotified: false, notificationError: null as string | null, notificationAlreadySent: false };
    const claimed = await claimEtaSms({ db, leadflowJobId: job.id, minutes: input.minutes });
    if (!claimed) return { ...progress, customerNotified: false, notificationError: null as string | null, notificationAlreadySent: true };
    const notification = await notifyClient({ db, customerName: job.customerName, customerPhone: job.customerPhone, customerEmail: job.customerEmail, content: `Hi ${firstName(job.customerName)}! Your Maids in Black team is on the way and will arrive at ${job.jobAddress ?? "your address"} around ${etaTimeStr}.` });
    await recordEtaSmsResult({
      db,
      leadflowJobId: job.id,
      minutes: input.minutes,
      success: notification.customerNotified,
      messageId: notification.notificationMessageId,
      error: notification.notificationError,
    });
    return { ...progress, customerNotified: notification.customerNotified, notificationError: notification.notificationError, notificationAlreadySent: false };
  }),
  markArrived: cleanerProcedure.input(z.object({ portalJobKey: portalJobKeySchema })).mutation(async ({ ctx, input }) => {
    const { notificationMessageId: _messageId, ...result } = await markCleanerArrived(ctx.cleaner.cleanerId, input.portalJobKey, { todayOnly: true });
    return result;
  }),
  startJob: cleanerProcedure.input(z.object({ portalJobKey: portalJobKeySchema })).mutation(async ({ ctx, input }) => {
    const { cleaner, job } = await resolveOwnedLeadflowJob(ctx.cleaner.cleanerId, input.portalJobKey, "Portal progress is temporarily unavailable.");
    requireToday(job);
    const progress = await saveProgress({ cleanerId: cleaner.id, teamId: cleaner.teamId!, leadflowJobId: job.id, jobStatus: "in_progress", startedAt: new Date(), visit: job });
    return { ...progress, customerNotified: false, notificationError: null as string | null };
  }),
  /**
   * Running late (owner, 2026-12-26): adds minutes to the ETA the customer was given and texts them the late text Instinct
   * already uses. Only while the team is on the way. One text per tap.
   */
  runningLate: cleanerProcedure.input(z.object({ portalJobKey: portalJobKeySchema, addMinutes: z.number().int().refine(value => LATE_CHOICES.includes(value), "Choose one of the listed delays.") })).mutation(async ({ ctx, input }) => {
    const { db, cleaner, job } = await resolveOwnedLeadflowJob(ctx.cleaner.cleanerId, input.portalJobKey, "Portal progress is temporarily unavailable.");
    requireToday(job);
    const rows = await db.select({ jobStatus: cleanerPortalJobProgress.jobStatus, etaTimestamp: cleanerPortalJobProgress.etaTimestamp }).from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1);
    if (rows[0]?.jobStatus !== "on_the_way") throw new TRPCError({ code: "BAD_REQUEST", message: "Tap Start driving first, then you can update your ETA." });
    const etaTimestamp = lateEtaTimestamp(rows[0].etaTimestamp, input.addMinutes);
    const etaTimeStr = formatEtaTime(etaTimestamp);
    const progress = await saveProgress({ cleanerId: cleaner.id, teamId: cleaner.teamId!, leadflowJobId: job.id, jobStatus: "on_the_way", etaTimestamp, etaTimeStr, visit: job });
    if (!job.customerPhone) return { ...progress, customerNotified: false, notificationError: null as string | null };
    const notification = await notifyClient({ db, customerName: job.customerName, customerPhone: job.customerPhone, customerEmail: job.customerEmail, content: runningLateText(job.customerName, etaTimeStr) });
    return { ...progress, customerNotified: notification.customerNotified, notificationError: notification.notificationError };
  }),
});
