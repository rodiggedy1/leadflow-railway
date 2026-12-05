/**
 * "Where are the cleaners?" Part 3 (gap #5, owner-approved 2026-12-05). The cleaner answers Instinct's Get ETA text:
 *  - the time is read with the same reader as Madison's ETA call ("in 20 minutes" also counts, worked out to a clock time),
 *  - the ETA is saved on the job and the customer gets Madison's existing ETA text (the same shared code as the ETA call),
 *  - checked before done: the text service accepted the customer text with a message ID; only then is the mission completed.
 * Anything else (an unclear answer, staff handling the customer, opted out, a failed send) → no automatic customer text;
 * the Get ETA card is ready for staff with the existing suggested reply, plus a staff task. Every outcome is logged.
 */
import { and, eq, sql } from "drizzle-orm";
import { cleanerJobs, csMissions, type CsMission, type CsMissionStage } from "../../drizzle/schema";
import { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rows = (result: unknown): Record<string, any>[] => (result as any)[0];
const log = (message: string) => console.log(`[InstinctETA] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const quote = (text: string) => `"${text.trim().replace(/\s+/g, " ").slice(0, 200)}"`;

const CLOCK_TIME = /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])/i;
/**
 * A relative arrival ("in 20 minutes", "15-20 min", "half an hour", "an hour") as an Eastern clock time, rounded up to the
 * next 5 minutes (never earlier than the cleaner said). The later number of a range is used. null when the text gives a clock
 * time or no relative time.
 */
export function relativeArrival(text: string | null | undefined, nowMs: number): string | null {
  if (!text || CLOCK_TIME.test(text)) return null;
  const t = text.toLowerCase();
  let minutes: number | null = null;
  const range = t.match(/\b(\d{1,3})(?:\s*(?:-|–|to|or)\s*(\d{1,3}))?\s*(?:min|mins|minute|minutes|mn)\b/);
  if (range) minutes = Math.max(Number(range[1]), Number(range[2] ?? 0));
  else if (/\b(?:an?|one|1)\s+hour\s+and\s+(?:a\s+)?half\b|\b1\.5\s*(?:hours?|hrs?)\b/.test(t)) minutes = 90;
  else if (/\bhalf\s+(?:an\s+)?hour\b/.test(t)) minutes = 30;
  else if (/\b(?:an?|one|1)\s+(?:hour|hr)\b/.test(t)) minutes = 60;
  else { const hours = t.match(/\b(\d)\s*(?:hours?|hrs?)\b/); if (hours) minutes = Number(hours[1]) * 60; }
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0 || minutes > 240) return null;
  const step = 5 * 60_000;
  const at = Math.ceil((nowMs + minutes * 60_000) / step) * step;
  return new Date(at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true });
}

export type RelayOutcome = "relayed" | "already_updated" | "not_waiting" | "cancelled" | "staff";
export interface RelayDeps {
  now?: () => number;
  readTime?: (text: string, scheduledTimeET: string) => Promise<{ arrivalTime: string | null; cleanerStatement: string; unclear: boolean }>;
  isPaused?: (db: Db, phone: string) => Promise<boolean>;
}

/** The cleaner's answer to Instinct's Get ETA text. Never throws to the caller's webhook path (errors → staff task). */
export async function relayCleanerEtaAnswer(inboundText: string, mission: CsMission, deps: RelayDeps = {}): Promise<RelayOutcome> {
  const db = await getDb();
  if (!db) { log(`mission #${mission.id}: database unavailable; the answer stays for staff`); return "staff"; }
  const nowMs = (deps.now ?? Date.now)();
  const engine = await import("../missionEngine");
  const { sourceForMission, createEtaWaitTask, answeredAnotherWay } = await import("./etaRequest");
  const { suggestedEtaReply } = await import("../missions/getEta");

  // Only one answer is handled per ask (two quick texts from the cleaner can never send two customer texts).
  const [claim] = await db.execute(sql`UPDATE cs_missions SET status = 'active', updatedAt = NOW(3)
    WHERE id = ${mission.id} AND status = 'waiting' AND agentName = 'Instinct'`) as unknown as [{ affectedRows?: number }];
  if (claim?.affectedRows !== 1) { log(`mission #${mission.id}: not waiting any more; this answer is not relayed`); return "not_waiting"; }

  const stages = (mission.stages as CsMissionStage[]).map(stage => ({ ...stage }));
  const stage = (id: string) => stages.find(s => s.id === id);
  if (stage("1")) stage("1")!.status = "done";
  if (stage("2")) stage("2")!.status = "done";
  const source = await sourceForMission(db, mission).catch(() => null);
  const taskKey = `cs-eta-wait:v1:${mission.id}`;
  const toStaff = async (reason: string, suggestedReply = suggestedEtaReply(mission.customerName, inboundText.trim()), status: "ready" | null = "ready") => {
    const s3 = stage("3");
    if (s3) { s3.status = "ready"; s3.suggestedReply = suggestedReply; }
    if (status) await engine.advanceStages(mission.id, stages, status); else await engine.advanceStages(mission.id, stages);
    log(`mission #${mission.id}: handed to staff — ${reason}`);
    if (source) await createEtaWaitTask(db, source, reason, taskKey).catch(error => console.error(`[InstinctETA] mission #${mission.id}: staff task failed:`, errorText(error)));
    else log(`mission #${mission.id}: the customer's text wasn't found, so only the Get ETA card is ready (no task)`);
    return "staff" as const;
  };

  try {
    const [job] = await db.select().from(cleanerJobs).where(eq(cleanerJobs.id, Number(mission.jobId))).limit(1);
    const { easternDate } = await import("./todayArrivalStatus");
    if (!job || job.jobDate !== easternDate(nowMs)) {
      await engine.cancelMission(mission.id);
      log(`mission #${mission.id}: the cleaning is not today any more; ask cancelled, nothing sent`);
      return "cancelled";
    }
    const customerPhone = mission.customerPhone ?? job.customerPhone ?? "";
    const isPaused = deps.isPaused ?? (async (database: Db, phone: string) => (await import("./conversationPause")).isInstinctPausedSafely(database as never, phone));
    if (customerPhone && await isPaused(db, customerPhone))
      return await toStaff(`Staff are handling this customer, so the cleaner's answer wasn't texted automatically. ${job.cleanerName ?? "The cleaner"} said: ${quote(inboundText)}. Send it from the Get ETA card if it's still needed.`);
    const optedOut = rows(await db.execute(sql`SELECT
      (SELECT COUNT(*) FROM conversation_sessions WHERE id = ${mission.sessionId} AND smsOptOut <> 0) AS session,
      (SELECT COUNT(*) FROM sms_opt_outs WHERE phone = ${customerPhone}) AS phone`))[0];
    if (Number(optedOut?.session) > 0 || Number(optedOut?.phone) > 0)
      return await toStaff(`The customer has opted out of texts, so the ETA wasn't texted. ${job.cleanerName ?? "The cleaner"} said: ${quote(inboundText)}.`);

    // The team updated the customer another way just now (they arrived, or an ETA text already went out): no second text.
    const answered = await answeredAnotherWay(db, mission, nowMs);
    if (answered) {
      const s3 = stage("3"); if (s3) s3.status = "done";
      await engine.advanceStages(mission.id, stages);
      await engine.completeMission(mission.id);
      log(`mission #${mission.id}: the customer was already updated (${answered}); no second text`);
      return "already_updated";
    }

    // The time: a relative answer worked out here; otherwise the ETA call's reader.
    let arrivalTime = relativeArrival(inboundText, nowMs);
    if (!arrivalTime) {
      const { extractCleanerStatus, formatTimeET, parseServiceDateTime } = await import("../fieldMgmtEngine");
      const scheduled = job.serviceDateTime ? parseServiceDateTime(job.serviceDateTime) : null;
      const readTime = deps.readTime ?? extractCleanerStatus;
      const read = await readTime(inboundText, scheduled ? formatTimeET(scheduled) : "the scheduled time");
      if (read.unclear || !read.arrivalTime?.trim())
        return await toStaff(`${job.cleanerName ?? "The cleaner"}'s answer wasn't a clear arrival time: ${quote(inboundText)}. Check with the team and text the customer the ETA.`);
      arrivalTime = relativeArrival(read.arrivalTime, nowMs) ?? read.arrivalTime.trim();
    }

    // Send exactly once: the same lock staff use on the Get ETA card.
    const s3 = stage("3");
    if (s3) { s3.status = "ready"; s3.suggestedReply = ""; }
    await engine.advanceStages(mission.id, stages, "ready");
    if (!await engine.claimSending(mission.id)) { log(`mission #${mission.id}: staff are already sending from the Get ETA card; not sent twice`); return "staff"; }

    const { applyCleanerArrivalTime } = await import("../fieldMgmtEngine");
    const { ENV } = await import("../_core/env");
    const applied = await applyCleanerArrivalTime(db, job, { arrivalTime, etaSource: "cleaner_sms", smsStep: `eta_sms_mission_${mission.id}`,
      fromNumberId: source?.receivingPhoneNumberId ?? ENV.openPhoneCsNumberId });
    if (applied.outcome === "unparsed" || applied.outcome === "wrong_date") {
      await engine.revertSending(mission.id);
      return await toStaff(`${job.cleanerName ?? "The cleaner"}'s answer couldn't be turned into a time for today: ${quote(inboundText)}. Check with the team and text the customer the ETA.`, undefined, null);
    }
    if (applied.outcome === "sent" && applied.messageId) {
      if (s3) { s3.status = "done"; s3.suggestedReply = applied.smsBody ?? ""; }
      await engine.advanceStages(mission.id, stages);
      await engine.completeMission(mission.id);
      log(`mission #${mission.id}: ETA ${applied.etaTimeStr} (${applied.status}) saved and texted to the customer (message ${applied.messageId})`);
      return "relayed";
    }
    if (applied.outcome === "already_sent") {
      if (s3) { s3.status = "done"; s3.suggestedReply = applied.smsBody ?? ""; }
      await engine.advanceStages(mission.id, stages);
      await engine.completeMission(mission.id);
      log(`mission #${mission.id}: the ETA text for this ask was already sent; not sent twice`);
      return "already_updated";
    }
    if (applied.outcome === "sent") {
      // Accepted without a message ID: it may have gone out, so it is never offered for a second send.
      if (s3) s3.suggestedReply = applied.smsBody ?? "";
      await engine.advanceStages(mission.id, stages);
      await engine.flagMission(mission.id, "customer_text_unconfirmed", { releaseDedupKey: false });
      log(`mission #${mission.id}: the customer ETA text was accepted without a message ID; staff must check`);
      if (source) await createEtaWaitTask(db, source, `The ETA text to the customer (${applied.etaTimeStr}) may not have gone out (no message ID came back). Check the conversation before texting again.`, taskKey);
      return "staff";
    }
    // No customer phone on the job, or the text failed: the card is ready with Madison's text for staff to send.
    await engine.revertSending(mission.id);
    return await toStaff(applied.outcome === "no_customer_phone"
      ? `The ETA (${applied.etaTimeStr}) was saved, but the job has no customer phone, so it wasn't texted. Text the customer the ETA.`
      : `The ETA (${applied.etaTimeStr}) was saved, but the text to the customer failed (${String(applied.error ?? "unknown error").slice(0, 80)}). Send it from the Get ETA card.`,
      applied.smsBody ?? suggestedEtaReply(mission.customerName, String(applied.etaTimeStr)), null);
  } catch (error) {
    log(`mission #${mission.id}: relay failed (${errorText(error)})`);
    try {
      const [now] = await db.select({ status: csMissions.status }).from(csMissions).where(and(eq(csMissions.id, mission.id))).limit(1);
      if (now?.status === "sending") await engine.revertSending(mission.id);
      return await toStaff(`Something went wrong passing on ${mission.cleanerName ?? "the cleaner"}'s answer: ${quote(inboundText)}. Check the Get ETA card and text the customer the ETA.`,
        undefined, now?.status === "sending" ? null : "ready");
    } catch (fallbackError) {
      console.error(`[InstinctETA] mission #${mission.id}: fallback failed too:`, errorText(fallbackError));
      return "staff";
    }
  }
}
