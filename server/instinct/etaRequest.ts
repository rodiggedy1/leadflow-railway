/**
 * "Where are the cleaners?" (gap #5, owner-approved 2026-12-05).
 * Part 2: after Instinct's reply ("I'm checking with the team") is sent, LeadFlow starts the EXISTING Get ETA mission (the
 * same one staff start with the Get ETA button): it texts the cleaner with the existing wording. Only when today's status
 * allows it (exactly one cleaning today, no update, not started, a cleaner phone on file, never asked before). One ask per
 * cleaning: the mission's own dedup key, plus "any earlier ask for this job" in today's status.
 * Anything that stops the ask becomes a staff task ("Customer is waiting for an ETA"), so the customer is never left waiting.
 * Part 4: an Instinct ask with no answer after 15 minutes becomes the same staff task (from the 2-minute ETA job).
 * Asked again (owner, 2026-12-05): when the customer asks again after the team was asked, LeadFlow texts the team again
 * (same Get ETA text, on the same request so the answer still reaches the customer; a new request if the earlier one is
 * closed) and adds a staff task "Customer is waiting for an ETA" for each new ask.
 * Every outcome is logged with [InstinctETA].
 */
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { csMissions, type CsMission } from "../../drizzle/schema";
import type { getDb } from "../db";
import type { ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { easternTime } from "./todayArrivalStatus";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const CAPABILITY = "claude_customer_reply_v1";
export const INSTINCT_ETA_AGENT = "Instinct";
export const ETA_WAIT_TASK_TITLE = "Customer is waiting for an ETA";
/** No answer from the cleaner after this long: staff take over (owner, 2026-12-05, decision 2). */
export const ETA_NO_ANSWER_AFTER_MS = 15 * 60_000;
const FOLLOW_UP_WINDOW_MS = 12 * 3_600_000;
const rows = (result: unknown): Record<string, any>[] => (result as any)[0];
const log = (message: string) => console.log(`[InstinctETA] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
export const etaMissionKey = (cleanerJobId: number) => `GET_ETA:job:${cleanerJobId}`;
/** AI phone calls (owner, 2026-12-06): Madison starts the same Get ETA. Its mission carries this title, and tasks about the
 * call use a "vapi-call:" message ID (there is no customer text behind them). */
export const CALL_ETA_TITLE = "Get ETA (phone call)";
export const CALL_SOURCE_PREFIX = "vapi-call:";
/** The customer service line (the number Madison answers), used as the line staff reply from on call tasks. */
export const CS_LINE_NUMBER = "+12028885362";

/** The customer's text a task is about (same identity fields as Instinct's own tasks). */
export interface EtaTaskSource {
  sessionId: number; customerName: string | null; customerPhone: string; sourceMessageId: string; sourceText: string;
  receivedAt: number; receivingPhoneNumberId: string; receivingPhoneNumber: string;
}
export const sourceFromBinding = (binding: ClaudeCustomerSmsGenerationBinding): EtaTaskSource => ({
  sessionId: binding.sessionId, customerName: binding.customerName, customerPhone: binding.fromPhone, sourceMessageId: binding.providerMessageId,
  sourceText: binding.inboundText, receivedAt: binding.receivedAt, receivingPhoneNumberId: binding.receivingPhoneNumberId,
  receivingPhoneNumber: binding.receivingPhoneNumber });

/** The customer text that led to this mission: Instinct's latest reply receipt in the conversation from before the mission.
 * A mission Madison started on a phone call: the call itself (from the mission's own customer, session and time). */
export async function sourceForMission(db: Db, mission: Pick<CsMission, "sessionId" | "createdAt"> & Partial<Pick<CsMission, "id" | "title" | "customerPhone" | "customerName">>): Promise<EtaTaskSource | null> {
  if (mission.title === CALL_ETA_TITLE) {
    if (!mission.customerPhone || !mission.id) return null;
    const { ENV } = await import("../_core/env");
    return { sessionId: mission.sessionId, customerName: mission.customerName ?? null, customerPhone: mission.customerPhone,
      sourceMessageId: `${CALL_SOURCE_PREFIX}eta-mission:${mission.id}`, sourceText: "Phone call with Madison: the customer asked when the team will arrive.",
      receivedAt: new Date(mission.createdAt).getTime(), receivingPhoneNumberId: ENV.openPhoneCsNumberId, receivingPhoneNumber: CS_LINE_NUMBER };
  }
  const [receipt] = rows(await db.execute(sql`SELECT resolvedContext FROM madison_sms_drafts WHERE sessionId = ${mission.sessionId}
    AND capability = ${CAPABILITY} AND createdAt <= ${new Date(new Date(mission.createdAt).getTime() + 1000)} ORDER BY id DESC LIMIT 1`));
  if (!receipt) return null;
  try {
    const binding = typeof receipt.resolvedContext === "string" ? JSON.parse(receipt.resolvedContext) : receipt.resolvedContext;
    if (!binding || typeof binding.providerMessageId !== "string" || typeof binding.fromPhone !== "string") return null;
    return sourceFromBinding(binding as ClaudeCustomerSmsGenerationBinding);
  } catch { return null; }
}

/**
 * Staff task "Customer is waiting for an ETA" (once per key; never closed automatically). The reply shown on the card is
 * Instinct's reply to that text, as sent. Returns the task ID, or null when it already exists.
 */
export async function createEtaWaitTask(db: Db, source: EtaTaskSource, reason: string, dedupKey: string): Promise<number | null> {
  // Joins the person's open card from today, if any (owner, 2026-12-27: one card per person).
  return createInstinctTask(db, source, { title: ETA_WAIT_TASK_TITLE, items: [{ title: reason }] }, dedupKey, Date.now, { mergeIntoOpenTask: { itemPrefix: "eta" } });
}

/**
 * A task on the customer's text (once per key; never closed automatically: it stays under Open until staff mark it done).
 * Items Instinct already did and checked are ticked by LeadFlow AI (owner, 2026-12-05): a task whose items are all ticked
 * that way shows as the green "Handled by Instinct" card. The reply shown is Instinct's reply to that text, as sent.
 */
export async function createInstinctTask(db: Db, source: EtaTaskSource, content: { title: string; items: Array<{ title: string; done?: boolean }> },
  dedupKey: string, now: () => number = Date.now,
  /** closeWhenAllDone (owner, 2026-12-16, team availability from a cleaner's text): when every item was done and checked,
   * LeadFlow AI closes the task right away (it is kept under Done; nothing waits for staff). */
  options: { closeWhenAllDone?: boolean;
    /** One task per person (owner, 2026-12-19): when the person's conversation already has an open task, these items are
     * added to it (ticked ones stay ticked) instead of a new card. `itemPrefix` marks the added items. */
    mergeIntoOpenTask?: { itemPrefix: string; onMerged?: (taskId: number) => void } } = {}): Promise<number | null> {
  const { createClaudeCustomerTaskPersistence } = await import("./claudeCustomerTasksStore");
  const { LEADFLOW_AI_ACTOR } = await import("../../shared/claudeBookingActions");
  const persistence = createClaudeCustomerTaskPersistence();
  try {
    let merged = false;
    const id = await db.transaction(async tx => {
      // Same lock order as Instinct's reply (conversation first), so a simultaneous text can't make a second card.
      if (options.mergeIntoOpenTask && source.sessionId) await tx.execute(sql`SELECT id FROM conversation_sessions WHERE id = ${source.sessionId} FOR UPDATE`);
      if (rows(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${dedupKey} FOR UPDATE`)).length) return null;
      if (options.mergeIntoOpenTask) {
        const { openTaskForConversation, addToOpenTask, taskWithAddedWork } = await import("./claudeCustomerTasksStore");
        // Already added to a card (open or since closed): nothing new, as when the card's own key exists.
        if (await taskWithAddedWork(tx as never, source.sessionId, dedupKey, options.mergeIntoOpenTask.itemPrefix)) return null;
        const open = await openTaskForConversation(tx as never, source.sessionId, now(), source.sourceMessageId);
        if (open) {
          merged = true;
          return addToOpenTask(tx as never, open, { key: dedupKey, sourceMessageId: source.sourceMessageId, text: source.sourceText,
            items: content.items, itemPrefix: options.mergeIntoOpenTask.itemPrefix }, now());
        }
      }
      const [receipt] = rows(await tx.execute(sql`SELECT status, generatedDraft, outboundOpenPhoneId FROM madison_sms_drafts
        WHERE inboundOpenPhoneId = ${source.sourceMessageId} AND capability = ${CAPABILITY} LIMIT 1`));
      const sent = receipt?.status === "SENT" && typeof receipt.generatedDraft === "string" && receipt.generatedDraft.trim();
      const replyText = sent ? String(receipt.generatedDraft) : source.sourceMessageId.startsWith(CALL_SOURCE_PREFIX)
        ? "No text was sent: Madison answered the customer on the phone call." : "No reply was sent for this message.";
      const taskId = await persistence.createTask(tx as never, source, { replyText,
        task: { title: content.title, items: content.items.map(item => ({ title: item.title, evidenceQuote: source.sourceText })) } }, dedupKey);
      if (taskId === null) throw new Error("INSTINCT_TASK_NOT_CREATED");
      const task = persistence.parseTask(await persistence.taskRow(tx as never, taskId));
      const at = now();
      content.items.forEach((item, index) => {
        const saved = task.items[index];
        if (!item.done || !saved) return;
        saved.completedBy = LEADFLOW_AI_ACTOR; saved.completedAt = at;
        task.activity.push({ action: "item_completed", actor: LEADFLOW_AI_ACTOR, at, note: saved.id });
      });
      if (options.closeWhenAllDone && content.items.every(item => item.done)) {
        const actor = { ...LEADFLOW_AI_ACTOR };
        task.owner = actor; task.status = "done"; task.claimedAt = at; task.completedAt = at; task.completedBy = actor;
        task.completionNote = "Recorded by LeadFlow AI; nothing left for staff.";
        task.activity.push({ action: "claimed", actor, at, note: null }, { action: "completed", actor, at, note: task.completionNote });
      }
      await persistence.saveTask(tx as never, { ...task, reply: sent
        ? { text: replyText, status: "sent", providerMessageId: receipt.outboundOpenPhoneId ?? null }
        : { text: replyText, status: "suppressed", providerMessageId: null } } as never);
      return taskId;
    });
    if (id !== null && merged) {
      options.mergeIntoOpenTask?.onMerged?.(id);
      try { (await import("../sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ }
    } else if (id !== null) {
      console.log(`[InstinctTask] task #${id} created for session ${source.sessionId}: ${content.title} (${content.items.map(item => `${item.done ? "done" : "to do"}: ${item.title}`).join("; ").slice(0, 400)})`);
      try { (await import("../sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ }
    }
    return id;
  } catch (error) {
    const value = error as { code?: string; cause?: { code?: string } };
    if ((value?.code ?? value?.cause?.code) === "ER_DUP_ENTRY") return null;
    throw error;
  }
}

export interface EtaRequestDeps {
  now?: () => number;
  readStatus?: (db: Db, phone: string, nowMs: number) => Promise<import("./todayArrivalStatus").TodayArrivalResult>;
  isPaused?: (db: Db, phone: string) => Promise<boolean>;
  /** The Get ETA card's title (default "Get ETA"; Madison's calls use CALL_ETA_TITLE). */
  missionTitle?: string;
  /** Who asks (default Instinct: the cleaner's answer is texted to the customer). Any other name (Maya when the team didn't
   * ask her to text the customer, owner 2026-12-19): the answer goes on the Get ETA card for staff, like a staff ask. */
  agentName?: string;
}
export type EtaRequestOutcome = "asked" | "asked_again" | "already_asked" | "not_needed" | "paused" | "task" | "failed_task";
const STILL_WAITING = ["active", "waiting", "needs_attention"];
/** Did the Get ETA text to the cleaner go out (stage 1 done, waiting for the answer)? */
const cleanerTexted = (mission: { status?: string | null; stages?: unknown } | undefined) => mission?.status === "waiting"
  && Array.isArray(mission.stages) && (mission.stages as Array<{ id: string; status: string }>).some(s => s.id === "1" && s.status === "done");

/** Part 2: start the existing Get ETA for this customer's cleaning today, or hand it to staff. */
export async function startInstinctEtaRequest(db: Db, binding: ClaudeCustomerSmsGenerationBinding, deps: EtaRequestDeps = {}): Promise<EtaRequestOutcome> {
  const nowMs = (deps.now ?? Date.now)();
  const source = sourceFromBinding(binding);
  const taskKey = (suffix: string) => `cs-eta-wait:v1:msg:${binding.providerMessageId}:${suffix}`.slice(0, 128);
  const isPaused = deps.isPaused ?? (async (database: Db, phone: string) => (await import("./conversationPause")).isInstinctPausedSafely(database as never, phone));
  if (await isPaused(db, binding.fromPhone)) { log(`session ${binding.sessionId}: staff are handling this customer; team not asked`); return "paused"; }
  const readStatus = deps.readStatus ?? (async (database: Db, phone: string, at: number) => (await import("./todayArrivalStatus")).readTodayArrivalStatus(database, phone, at));
  const { arrival, askTarget } = await readStatus(db, binding.fromPhone, nowMs);
  // Re-checked now (the status may have changed while Instinct was writing).
  if (arrival?.askTeam === "not_needed") { log(`session ${binding.sessionId}: an update arrived meanwhile; team not asked`); return "not_needed"; }
  const again = arrival?.askTeam === "already_asked";
  if (!arrival || (arrival.askTeam !== "allowed" && !again) || !askTarget) {
    const why = !arrival ? "no cleaning found today" : again ? "the team has no phone number" : arrival.askTeam.replace("_", " ");
    await createEtaWaitTask(db, source, `Instinct told the customer it's checking with the team, but couldn't ask the team automatically (${why}). Check with the team and text the customer the ETA.`, taskKey("not-asked"));
    return "task";
  }

  const { createMission } = await import("../missionEngine");
  const { getEtaHandler, buildInitialStages } = await import("../missions/getEta");
  const customerName = binding.customerName ?? askTarget.customerName;
  let created: { missionId: number; created: boolean };
  try {
    created = await createMission({ sessionId: binding.sessionId, agentId: 0, agentName: deps.agentName ?? INSTINCT_ETA_AGENT, title: deps.missionTitle ?? "Get ETA", emoji: "🚕", missionType: "GET_ETA",
      jobId: askTarget.cleanerJobId, cleanerPhone: askTarget.cleanerPhone, cleanerName: askTarget.cleanerName ?? undefined, customerPhone: binding.fromPhone,
      customerName: customerName ?? undefined, activeDedupKey: etaMissionKey(askTarget.cleanerJobId), stages: buildInitialStages(askTarget.cleanerName, customerName) });
  } catch (error) {
    const value = error as { code?: string; cause?: { code?: string } };
    if ((value?.code ?? value?.cause?.code) === "ER_DUP_ENTRY") { log(`job ${askTarget.cleanerJobId}: an ask started at the same moment; not asked twice`); return "already_asked"; }
    log(`job ${askTarget.cleanerJobId}: Get ETA could not be started (${errorText(error)})`);
    await createEtaWaitTask(db, source, "Instinct told the customer it's checking with the team, but the ETA request couldn't be started. Check with the team and text the customer the ETA.", taskKey("start-failed"));
    return "failed_task";
  }
  if (!created.created) {
    if (again) return askTeamAgain(db, created.missionId, askTarget, source, nowMs, taskKey("asked-again"));
    log(`job ${askTarget.cleanerJobId}: Get ETA mission #${created.missionId} already open; not asked twice`); return "already_asked";
  }

  const [mission] = await db.select().from(csMissions).where(eq(csMissions.id, created.missionId)).limit(1);
  try { if (mission && getEtaHandler.onCreate) await getEtaHandler.onCreate(mission as CsMission); }
  catch (error) { log(`mission #${created.missionId}: texting the cleaner failed (${errorText(error)})`); }
  const [after] = await db.select({ status: csMissions.status, failureReason: csMissions.failureReason, stages: csMissions.stages })
    .from(csMissions).where(eq(csMissions.id, created.missionId)).limit(1);
  if (!cleanerTexted(after)) {
    log(`mission #${created.missionId}: the cleaner was not texted (${after?.failureReason ?? after?.status ?? "unknown"})`);
    await createEtaWaitTask(db, source, `Instinct told the customer it's checking with the team, but the text to ${askTarget.cleanerName ?? "the cleaner"} didn't go out (${after?.failureReason ?? "unknown reason"}). Check with the team and text the customer the ETA.`, `cs-eta-wait:v1:${created.missionId}`);
    return "failed_task";
  }
  log(`mission #${created.missionId}: asked ${askTarget.cleanerName ?? "the cleaner"} for an ETA for session ${binding.sessionId} (job ${askTarget.cleanerJobId})${again ? " (customer asked again)" : ""}`);
  try { (await import("../sseBroadcast")).broadcastOpsUpdate("cs_mission_update", { sessionId: binding.sessionId }); } catch { /* refresh only */ }
  if (!again) return "asked";
  await createEtaWaitTask(db, source, `The customer asked again for the ETA. LeadFlow texted ${askTarget.cleanerName ?? "the team"} again at ${easternTime(nowMs)}.`, taskKey("asked-again"));
  return "asked_again";
}

/** The customer asked again while the team's Get ETA is still open: text the team again on it, and tell staff. */
async function askTeamAgain(db: Db, missionId: number, askTarget: NonNullable<import("./todayArrivalStatus").TodayArrivalResult["askTarget"]>,
  source: EtaTaskSource, nowMs: number, taskKey: string): Promise<EtaRequestOutcome> {
  const team = askTarget.cleanerName ?? "the team";
  const [mission] = await db.select().from(csMissions).where(eq(csMissions.id, missionId)).limit(1);
  if (!mission || !STILL_WAITING.includes(mission.status)) {
    // The team already answered (being sent to the customer, or on the Get ETA card for staff): no second text.
    log(`mission #${missionId}: customer asked again; the team already answered (${mission?.status ?? "not found"}), not texted again`);
    await createEtaWaitTask(db, source, `The customer asked again for the ETA. ${team} already answered; see the Get ETA card and text the customer the ETA.`, taskKey);
    return "asked_again";
  }
  const { getEtaHandler } = await import("../missions/getEta");
  // The team's current phone (it may have been changed in Settings → Team phones since the first text).
  if (mission.cleanerPhone !== askTarget.cleanerPhone) await db.update(csMissions).set({ cleanerPhone: askTarget.cleanerPhone, cleanerName: askTarget.cleanerName ?? mission.cleanerName }).where(eq(csMissions.id, missionId));
  try { if (getEtaHandler.onCreate) await getEtaHandler.onCreate({ ...mission, cleanerPhone: askTarget.cleanerPhone, cleanerName: askTarget.cleanerName ?? mission.cleanerName } as CsMission); }
  catch (error) { log(`mission #${missionId}: texting the cleaner again failed (${errorText(error)})`); }
  const [after] = await db.select({ status: csMissions.status, failureReason: csMissions.failureReason, stages: csMissions.stages })
    .from(csMissions).where(eq(csMissions.id, missionId)).limit(1);
  if (!cleanerTexted(after)) {
    log(`mission #${missionId}: customer asked again; the cleaner was not texted (${after?.failureReason ?? after?.status ?? "unknown"})`);
    await createEtaWaitTask(db, source, `The customer asked again for the ETA, but the text to ${team} didn't go out (${after?.failureReason ?? "unknown reason"}). Check with the team and text the customer the ETA.`, taskKey);
    return "failed_task";
  }
  log(`mission #${missionId}: customer asked again; texted ${team} again for session ${source.sessionId} (job ${askTarget.cleanerJobId})`);
  try { (await import("../sseBroadcast")).broadcastOpsUpdate("cs_mission_update", { sessionId: source.sessionId }); } catch { /* refresh only */ }
  await createEtaWaitTask(db, source, `The customer asked again for the ETA. LeadFlow texted ${team} again at ${easternTime(nowMs)}.`, taskKey);
  return "asked_again";
}

/** Background start after the reply is sent: never awaited by the reply, never throws. */
export function startInstinctEtaRequestInBackground(binding: ClaudeCustomerSmsGenerationBinding): void {
  void (async () => {
    const { getDb } = await import("../db");
    const db = await getDb();
    if (!db) { log(`session ${binding.sessionId}: database unavailable; team not asked`); return; }
    try { await startInstinctEtaRequest(db, binding); }
    catch (error) {
      log(`session ${binding.sessionId}: ETA request failed (${errorText(error)})`);
      try { await createEtaWaitTask(db, sourceFromBinding(binding), "Instinct told the customer it's checking with the team, but something went wrong asking the team. Check with the team and text the customer the ETA.", `cs-eta-wait:v1:msg:${binding.providerMessageId}:error`.slice(0, 128)); }
      catch (taskError) { console.error(`[InstinctETA] session ${binding.sessionId}: staff task could not be created either:`, errorText(taskError)); }
    }
  })();
}

/**
 * The team updated the customer another way since the ask: they arrived or started, or a customer ETA text already went out
 * for this job in the last 10 minutes (the cleaner app's on-the-way text, the ETA call, or a Get ETA answer). Returns what
 * happened, or null. (The follow-up looks back to the ask itself.)
 */
export async function answeredAnotherWay(db: Db, mission: Pick<CsMission, "jobId" | "customerPhone">, nowMs: number, sinceMs = nowMs - 10 * 60_000): Promise<string | null> {
  if (!mission.jobId) return null;
  const recent = rows(await db.execute(sql`SELECT step FROM field_mgmt_log WHERE cleanerJobId = ${mission.jobId} AND success = 1
    AND firedAt >= ${new Date(sinceMs)} AND (step IN ('client_on_the_way', 'client_eta_update', 'client_running_late_call')
      OR step LIKE 'eta\_sms\_%') LIMIT 1`));
  if (recent.length) return `customer already texted (${recent[0].step})`;
  if (!mission.customerPhone) return null;
  const { readTodayArrivalStatus } = await import("./todayArrivalStatus");
  const job = (await readTodayArrivalStatus(db, mission.customerPhone, nowMs)).jobs?.find(entry => entry.cleanerJobId === mission.jobId);
  if (!job) return null;
  if (["arrived", "cleaning_in_progress", "finished"].includes(job.status)) return job.status;
  if (job.status === "on_the_way" && job.expectedArrivalFrom === "cleaner app") return "on the way in the cleaner app";
  return null;
}

/**
 * Part 4 (owner, 2026-12-05, decision 2): Instinct's asks with no cleaner answer after 15 minutes → staff task, once per
 * mission. Run by the 2-minute ETA job. Staff missions are not touched.
 */
export async function runInstinctEtaFollowUps(db: Db, nowMs = Date.now()): Promise<{ checked: number; tasks: number }> {
  const open = await db.select().from(csMissions).where(and(eq(csMissions.missionType, "GET_ETA"), eq(csMissions.agentName, INSTINCT_ETA_AGENT),
    inArray(csMissions.status, ["active", "waiting", "needs_attention"]), lte(csMissions.createdAt, new Date(nowMs - ETA_NO_ANSWER_AFTER_MS)),
    gte(csMissions.createdAt, new Date(nowMs - FOLLOW_UP_WINDOW_MS)))).limit(100);
  let tasks = 0;
  for (const mission of open) {
    try {
      const key = `cs-eta-wait:v1:${mission.id}`;
      if (rows(await db.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${key} LIMIT 1`)).length) continue;
      const answered = await answeredAnotherWay(db, mission, nowMs, new Date(mission.createdAt).getTime());
      if (answered) {
        const { completeMission } = await import("../missionEngine");
        await completeMission(mission.id);
        log(`mission #${mission.id}: the team updated the customer another way (${answered}); ask closed, no task`);
        continue;
      }
      const source = await sourceForMission(db, mission);
      if (!source) { log(`mission #${mission.id}: no answer after 15 minutes, but the customer's text wasn't found; no task`); continue; }
      const minutes = Math.round((nowMs - new Date(mission.createdAt).getTime()) / 60_000);
      const reason = mission.status === "needs_attention"
        ? `The ETA request to ${mission.cleanerName ?? "the cleaner"} needs attention (${mission.failureReason ?? "see the Get ETA card"}). Check with the team and text the customer the ETA.`
        : `${mission.cleanerName ?? "The cleaner"} hasn't answered the ETA text after ${minutes} minutes. Check with the team and text the customer the ETA.`;
      if (await createEtaWaitTask(db, source, reason, key) !== null) tasks++;
    } catch (error) { log(`mission #${mission.id}: follow-up check failed (${errorText(error)})`); }
  }
  return { checked: open.length, tasks };
}
