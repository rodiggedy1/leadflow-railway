/**
 * Internal Cron Scheduler
 *
 * Runs all scheduled jobs directly inside the server process using node-cron.
 * This is more reliable than depending on an external HTTP-based scheduler
 * because it survives redeploys without needing to re-register anything.
 *
 * Schedules (all times in ET via timezone option):
 *  - silence-followup  : every 5 minutes (active lead nudge)
 *  - scheduled-followup: 9 AM ET daily (circle-back SMS)
 *  - always-on-send    : 10 AM ET Mon–Sat (campaign SMS batch)
 *
 * Note: always-on groups are gated by their isActive flag in the DB.
 * No campaign messages will be sent unless a group is explicitly activated
 * in the admin UI (Campaigns → Always-On).
 */

import cron from "node-cron";
import { runNurtureEnrollment, runNurtureSend } from "./nurtureCron";
import { runSilenceFollowUp, runScheduledFollowUp, runFollowUpDueAlerts } from "./followUpCron";
import { runFollowUpReminders } from "./followUpsRouter";
import { enrollNewlyEligible } from "./alwaysOnEngine";
import { generatePendingBatches } from "./campaignApproval";
import { sendTrackerLinksForToday } from "./trackerCron";
import { warmAiInsightsCache } from "./commandCenterRouter";
import { warmMetricsAiAlerts } from "./metricsRouter";
import { bootstrapVapiAssistant } from "./vapiService";
import {
  FIELD_MGMT_ENABLED,
  runPreJobReminders,
  runClientPreJobNotifications,
  runMidJobNudges,
  runExceptionHandling,
  runNoShowEscalation,
  runCheckinCalls,
  runPostStartEscalation,
  sendClientEtaApproachingSms,
  runEtaCallTrigger,
  recoverMissingEtaRecordings,
} from "./fieldMgmtEngine";
import { getDb } from "./db";
import { syncRuns, cronHeartbeats } from "../drizzle/schema";
import { cleanerJobs } from "../drizzle/schema";
import { runUnclaimedLeadEscalation, purgeEscalationNudges } from "./unclaimedLeadEscalation";
import { runScheduleConfirmSend, runScheduleConfirmNudge } from "./scheduleConfirmEngine";
import { postOpsSummary } from "./opsSummaryEngine";
import { runEscalationCalls } from "./escalationEngine";
import { runMessageIntegrityCheck } from "./messageIntegrityEngine";
import { isWatchdogMorningWarmup } from "./cronWatchdogWindow";
import { setupGmailWatch, alertInvalidGrant } from "./gmailService";
import { opsReminders, opsChatMessages, agents, jobAlerts, gmailState, conversationSessions, madisonSmsDrafts } from "../drizzle/schema";
import { and, eq, isNull, lte, lt, gte, isNotNull, desc, sql, ne, inArray, or } from "drizzle-orm";

/** "Cron failed: <job>" cards on Command Chat. Off (owner, 2026-12-19); set to true to bring them back. */
export const CRON_ERROR_CARDS_ON = false;

export async function recordHeartbeat(jobName: string, resultSummary: string, didWork: boolean): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.insert(cronHeartbeats).values({
      jobName,
      resultSummary: resultSummary.slice(0, 500),
      didWork: didWork ? 1 : 0,
      ranAt: new Date(),
    });
    // If this is an error, post a red card to Command Chat so it's never silent.
    // Deduplicate within 30 minutes per job so repeated failures don't spam.
    // Turned off (owner, 2026-12-19: "I just don't want these stupid cards showing all the time"): the failure is still
    // saved in cron_heartbeats and in the server log; no card and no owner notification.
    if (CRON_ERROR_CARDS_ON && resultSummary.startsWith("error:")) {
      try {
        const THIRTY_MIN_MS = 30 * 60 * 1000;
        const recentCutoff = new Date(Date.now() - THIRTY_MIN_MS);
        const existing = await db
          .select({ id: opsChatMessages.id })
          .from(opsChatMessages)
          .where(
            and(
              eq(opsChatMessages.quickAction as any, "cron_error"),
              gte(opsChatMessages.createdAt, recentCutoff)
            )
          )
          .limit(1);
        // Only check for same job within the window
        const existingForJob = existing.length > 0
          ? await db
              .select({ id: opsChatMessages.id })
              .from(opsChatMessages)
              .where(
                and(
                  eq(opsChatMessages.quickAction as any, "cron_error"),
                  gte(opsChatMessages.createdAt, recentCutoff)
                )
              )
              .limit(1)
          : [];
        // Check specifically for this job name in metadata
        const recentForThisJob = await db
          .select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata })
          .from(opsChatMessages)
          .where(
            and(
              eq(opsChatMessages.quickAction as any, "cron_error"),
              gte(opsChatMessages.createdAt, recentCutoff)
            )
          )
          .limit(20);
        const alreadyPosted = recentForThisJob.some((row) => {
          try { return JSON.parse(row.metadata ?? "{}").jobName === jobName; } catch { return false; }
        });
        if (!alreadyPosted) {
          const errorMsg = resultSummary.replace(/^error:\s*/, "");
          await db.insert(opsChatMessages).values({
            channel: "command",
            authorName: "System",
            authorRole: "system",
            body: `❌ Cron failed: ${jobName} — ${errorMsg}`,
            quickAction: "cron_error",
            metadata: JSON.stringify({ jobName, errorMsg, ranAt: new Date().toISOString() }),
          } as any);
          const { broadcastOpsUpdate } = await import("./sseBroadcast");
          broadcastOpsUpdate("new_message");
          // Also notify owner
          try {
            const { notifyOwner } = await import("./_core/notification");
            await notifyOwner({ title: `❌ Cron failed: ${jobName}`, content: errorMsg });
          } catch { /* non-fatal */ }
        }
      } catch (cardErr) {
        console.error(`[InternalCron] Failed to post cron_error card for ${jobName} (non-fatal):`, cardErr);
      }
    }
  } catch (err) {
    console.error(`[InternalCron] Failed to record heartbeat for ${jobName} (non-fatal):`, err);
  }
}

async function recordSyncRun(params: {
  runType: "launch27-sync" | "always-on-send";
  status: "success" | "partial" | "error" | "skipped";
  message?: string;
  errorDetail?: string;
  recordsInserted?: number;
  recordsSkipped?: number;
  smsSent?: number;
  smsFailed?: number;
  groupBreakdown?: Record<string, { sent: number; failed: number }>;
  enrollmentBreakdown?: Record<string, number>;
  targetDate?: string;
  durationMs?: number;
  startedAt: Date;
}): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.insert(syncRuns).values({
      runType: params.runType,
      status: params.status,
      message: params.message ?? null,
      errorDetail: params.errorDetail ?? null,
      recordsInserted: params.recordsInserted ?? 0,
      recordsSkipped: params.recordsSkipped ?? 0,
      smsSent: params.smsSent ?? 0,
      smsFailed: params.smsFailed ?? 0,
      groupBreakdown: params.groupBreakdown ? JSON.stringify(params.groupBreakdown) : null,
      enrollmentBreakdown: params.enrollmentBreakdown ? JSON.stringify(params.enrollmentBreakdown) : null,
      targetDate: params.targetDate ?? null,
      durationMs: params.durationMs ?? null,
      startedAt: params.startedAt,
      completedAt: new Date(),
    });
  } catch (err) {
    console.error("[InternalCron] Failed to record sync run (non-fatal):", err);
  }
}

let _cronStarted = false;

export function startInternalCron(): void {
  if (_cronStarted) {
    console.warn("[InternalCron] startInternalCron() called more than once — ignoring duplicate registration.");
    return;
  }
  _cronStarted = true;

  // ── Kill switch: set CRON_DISABLED=true in Railway env vars to stop all cron jobs ──
  if (process.env.CRON_DISABLED === "true") {
    console.warn("[InternalCron] CRON_DISABLED=true — all cron jobs are OFF");
    return;
  }
  // One-time cleanup: remove all escalation_nudge messages (feature disabled)
  purgeEscalationNudges().catch(() => {});
  // ── Nurture enrollment: every 5 minutes ────────────────────────────────────
  // Finds leads whose speed-to-lead window has passed (15+ min) and enrolls
  // them in the 30-day nurture sequence if not already enrolled.
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const result = await runNurtureEnrollment();
      if (result.enrolled > 0) {
        console.log(`[InternalCron] NurtureEnrollment — checked: ${result.checked}, enrolled: ${result.enrolled}, errors: ${result.errors}`);
      }
      await recordHeartbeat("nurture-enrollment", `checked: ${result.checked}, enrolled: ${result.enrolled}, errors: ${result.errors}`, result.enrolled > 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] NurtureEnrollment failed:", msg);
      await recordHeartbeat("nurture-enrollment", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Nurture send: every 5 minutes ────────────────────────────────────────────
  // Fires any nurture messages whose nextSendAt <= now, advances the sequence,
  // and handles exit conditions (booked, opted-out, day30, human takeover).
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const result = await runNurtureSend();
      if (result.sent > 0 || result.ended > 0) {
        console.log(`[InternalCron] NurtureSend — checked: ${result.checked}, sent: ${result.sent}, ended: ${result.ended}, errors: ${result.errors}`);
      }
      await recordHeartbeat("nurture-send", `checked: ${result.checked}, sent: ${result.sent}, ended: ${result.ended}, errors: ${result.errors}`, result.sent > 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] NurtureSend failed:", msg);
      await recordHeartbeat("nurture-send", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Field jobs list: every 5 minutes (owner, 2026-12-05) ─────────────────────
  // Every active LeadFlow appointment of today and tomorrow is on the field jobs list, without Sync or re-saving a booking.
  // It only fills in the list (no new-assignment text); the field automations then work from it as they always have.
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const { reconcileNativeFieldJobs, nativeFieldJobsCheckDates } = await import("./nativeOperationsRefresh");
      const result = await reconcileNativeFieldJobs(nativeFieldJobsCheckDates(), "scheduled check");
      await recordHeartbeat("native-field-jobs", `dates: ${result.dates.join(", ")}, added: ${result.created}, removed: ${result.removed}, errors: ${result.errors.length}`, result.created + result.removed > 0);
    } catch (err) {
      console.error("[InternalCron] Field jobs check failed:", err);
      await recordHeartbeat("native-field-jobs", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Completed jobs list: every hour (owner, 2026-12-06) ─────────────────────
  // Completed LeadFlow appointments are on the Completed Jobs list without Sync: the team app's Complete step adds them
  // at once, and this adds any still missing (earlier completions included). Stored as already sent: nothing is texted.
  cron.schedule("0 20 * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { reconcileNativeCompletedJobs } = await import("./nativeCompletedJobsFeed");
      const result = await reconcileNativeCompletedJobs(db);
      await recordHeartbeat("native-completed-jobs", `dates: ${result.dates.join(", ") || "none"}, added: ${result.inserted}, skipped: ${result.skipped}`, result.inserted > 0);
    } catch (err) {
      console.error("[InternalCron] Completed jobs check failed:", err);
      await recordHeartbeat("native-completed-jobs", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Silence follow-up: every 5 minutes ──────────────────────────────────────
  // Nudges leads who haven't replied 5+ minutes after the AI sent a message.
  // ── Ops follow-up due-time reminders: every 5 minutes ────────────────────────
  // Sends owner notification + activity log entry when a follow-up hits its dueAt.
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const result = await runFollowUpReminders();
      if (result.sent > 0) {
        console.log(`[InternalCron] FollowUpReminders — checked: ${result.checked}, sent: ${result.sent}`);
      }
      await recordHeartbeat("followup-reminders", `checked: ${result.checked}, sent: ${result.sent}`, result.sent > 0);
    } catch (err) {
      console.error("[InternalCron] FollowUpReminders failed:", err);
    }
  }, { timezone: "America/New_York" });

  cron.schedule("0 */5 * * * *", async () => {
    try {
      const result = await runSilenceFollowUp();
      const summary = `checked: ${result.checked}, sent: ${result.sent}, errors: ${result.errors}`;
      if (result.sent > 0) {
        console.log(`[InternalCron] SilenceFollowUp — ${summary}`);
      }
      await recordHeartbeat("silence-followup", summary, result.sent > 0);
    } catch (err) {
      console.error("[InternalCron] SilenceFollowUp failed:", err);
      await recordHeartbeat("silence-followup", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Follow-up due alerts: 8 AM ET daily ───────────────────────────────────────
  // Creates notification bell alerts for each follow-up due today (1 hr before SMS).
  cron.schedule("0 0 8 * * *", async () => {
    console.log("[InternalCron] Running FollowUpDueAlerts...");
    try {
      const result = await runFollowUpDueAlerts();
      const summary = `checked: ${result.checked}, alerted: ${result.alerted}`;
      console.log(`[InternalCron] FollowUpDueAlerts — ${summary}`);
      await recordHeartbeat("followup-due-alerts", summary, result.alerted > 0);
    } catch (err) {
      console.error("[InternalCron] FollowUpDueAlerts failed:", err);
      await recordHeartbeat("followup-due-alerts", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Scheduled follow-up: 9 AM ET daily ──────────────────────────────────────────
  // Sends circle-back SMS to leads with followUpDate = today.
  cron.schedule("0 0 9 * * *",async () => {
    console.log("[InternalCron] Running ScheduledFollowUp...");
    try {
      const result = await runScheduledFollowUp();
      const summary = `checked: ${result.checked}, sent: ${result.sent}, errors: ${result.errors}`;
      console.log(`[InternalCron] ScheduledFollowUp — ${summary}`);
      await recordHeartbeat("scheduled-followup", summary, result.sent > 0);
    } catch (err) {
      console.error("[InternalCron] ScheduledFollowUp failed:", err);
      await recordHeartbeat("scheduled-followup", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Always-On batch generation: 10 AM ET Mon–Sat ───────────────────────────
  // Creates pending approval batches for admin review. Does NOT send SMS directly.
  // Admin must approve each batch in Campaigns → Always-On before SMS goes out.
  // GATED: only groups with isActive=1 in the DB will generate batches.
  cron.schedule("0 0 10 * * 1-6", async () => {
    console.log("[InternalCron] Running AlwaysOn batch generation (approval mode)...");
    const genStartedAt = new Date();
    try {
      const results = await generatePendingBatches();
      const totalRecipients = results.reduce((sum, r) => sum + r.recipientCount, 0);

      const heartbeatSummary = results.length > 0
        ? `generated ${results.length} pending batch(es) — ${totalRecipients} recipients awaiting approval`
        : "no batches generated (all groups inactive or empty)";
      await recordHeartbeat("always-on-send", heartbeatSummary, results.length > 0);

      await recordSyncRun({
        runType: "always-on-send",
        status: "skipped",
        message: results.length > 0
          ? `Generated ${results.length} pending batch(es) for approval — ${totalRecipients} recipients total`
          : "No batches generated (all groups inactive or empty)",
        smsSent: 0,
        smsFailed: 0,
        startedAt: genStartedAt,
        durationMs: Date.now() - genStartedAt.getTime(),
      });

      console.log(`[InternalCron] AlwaysOn batch generation — ${results.length} batch(es) pending approval`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] AlwaysOn batch generation failed:", msg);
      await recordHeartbeat("always-on-send", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Tracker link SMS: 8 AM ET daily — sends tracking link to clients from CS number ──
  cron.schedule("0 0 8 * * *", async () => {
    console.log("[InternalCron] Running TrackerLinkSend...");
    try {
      const result = await sendTrackerLinksForToday();
      const summary = `date: ${result.date}, sent: ${result.sent}, skipped: ${result.skipped}, errors: ${result.errors.length}`;
      console.log(`[InternalCron] TrackerLinkSend — ${summary}`);
      await recordHeartbeat("tracker-link-send", summary, result.sent > 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] TrackerLinkSend failed:", msg);
      await recordHeartbeat("tracker-link-send", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] TrackerLinkSend: ENABLED (8 AM ET daily, CS number)");

  // ── AI teammates' morning update (owner-approved 2026-12-19): 7:00 AM ET daily ───────────────────────────────────
  // Each AI teammate with duties checks them (lookups only), posts its update in its chat and Home plays it (ElevenLabs).
  // Once a day: the run is claimed in app_settings, so a restart or a second server never runs it twice. Does nothing
  // until someone gives a teammate duties; off with the AI teammates' switch in Settings. Sends no texts and places no calls.
  cron.schedule("0 0 7 * * *", async () => {
    try {
      const { startMorningUpdatesLive } = await import("./maya/live");
      const started = await startMorningUpdatesLive("schedule");
      if (!started.started) { console.log(`[InternalCron] MorningUpdate — not run: ${started.reason}`); return; }
      const result = await started.done;
      const summary = `checked: ${result.checked}, failed: ${result.failed}`;
      console.log(`[InternalCron] MorningUpdate — ${summary}`);
      await recordHeartbeat("agent-morning-update", summary, result.checked > 0);
    } catch (err) {
      console.error("[InternalCron] MorningUpdate failed:", err);
      await recordHeartbeat("agent-morning-update", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] MorningUpdate: scheduled (7 AM ET daily; only teammates with duties)");

  // ── Waiting on reply (owner-approved 2026-12-25): 9:00 AM ET daily ────────────────────────────────────────────────────
  // Maya posts one line on the MIB Command board saying how many customers haven't answered our question and the oldest
  // wait; nothing when nobody is waiting. Once a day (the message carries the day's unique key). Reads conversations
  // only; sends no texts and places no calls.
  cron.schedule("0 0 9 * * *", async () => {
    try {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return;
      const { postWaitingOnReplyMorningLine } = await import("./leads/waitingOnReply");
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      const result = await postWaitingOnReplyMorningLine(db, Date.now(), (event, data) => broadcastOpsUpdate(event as never, data as never));
      const summary = `waiting: ${result.count}, posted: ${result.posted}`;
      console.log(`[InternalCron] WaitingOnReply — ${summary}`);
      await recordHeartbeat("waiting-on-reply-line", summary, true);
    } catch (err) {
      console.error("[InternalCron] WaitingOnReply failed:", err);
      await recordHeartbeat("waiting-on-reply-line", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] WaitingOnReply: scheduled (9 AM ET daily; one Maya line when customers haven't answered)");

  // ── Money Desk (owner-approved 2026-12-25): lists built at 7:02 AM ET, Maya's line at 9:01 AM ET ─────────────────────
  // Reads LeadFlow's own records and stores the day's lists in app_settings ("moneyDeskSnapshot"); the 9 AM line is one
  // Maya message on the MIB Command board, once a day (the message carries the day's unique key). Sends no texts.
  cron.schedule("0 2 7 * * *", async () => {
    try {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return;
      const { refreshMoneyDesk } = await import("./money/moneyDesk");
      const snapshot = await refreshMoneyDesk(db, Date.now());
      // Cohorts (owner-approved 2026-12-28): the board is the cohort studio; the cohorts are rebuilt (new people tagged)
      // and Maya posts one short line. The four lists stay on the board's Reports tab. Sends no texts.
      const { refreshCohorts, cohortSummaries, postCohortMorningLine } = await import("./money/moneyCohorts");
      const { readTextedMarks } = await import("./money/moneyDesk");
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      const nowMs = Date.now();
      const { people, store } = await refreshCohorts(db, nowMs);
      const cohorts = cohortSummaries(people, store, await readTextedMarks(db), nowMs);
      const board = await postCohortMorningLine(db, cohorts, store.day, (event, data) => broadcastOpsUpdate(event as never, data as never));
      const summary = `${snapshot.cards.map(card => `${card.key}: ${card.count}`).join(", ")}; cohorts: ${cohorts.map(item => `${item.key} ${item.count} (+${item.newCount})`).join(", ")}; board line: ${board.posted}`;
      console.log(`[InternalCron] MoneyDesk — ${summary}`);
      await recordHeartbeat("money-desk", summary, true);
    } catch (err) {
      console.error("[InternalCron] MoneyDesk failed:", err);
      await recordHeartbeat("money-desk", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });
  cron.schedule("0 1 9 * * *", async () => {
    try {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return;
      const { postMoneyDeskMorningLine } = await import("./money/moneyDesk");
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      const result = await postMoneyDeskMorningLine(db, Date.now(), (event, data) => broadcastOpsUpdate(event as never, data as never));
      console.log(`[InternalCron] MoneyDesk line — posted: ${result.posted}`);
      await recordHeartbeat("money-desk-line", `posted: ${result.posted}`, true);
    } catch (err) {
      console.error("[InternalCron] MoneyDesk line failed:", err);
      await recordHeartbeat("money-desk-line", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] MoneyDesk: scheduled (lists 7:02 AM ET, Maya line 9:01 AM ET)");

  // ── Invoices (owner-approved 2026-12-25, "Approve with defaults"): weekly invoices and reminder emails at 8:07 AM ET ────
  // Each confirmed weekly set-up bills the 7 days before its send day (Monday by default) once, emails it with its PDF and
  // posts it on its board; then reminder emails for past-due invoices (every 3 days until paid). ./invoiceSchedules.
  cron.schedule("0 7 8 * * *", async () => {
    try {
      const { runInvoiceMorning } = await import("./invoiceSchedules");
      const { liveInvoiceDeps } = await import("./invoiceSchedulesLive");
      const result = await runInvoiceMorning(liveInvoiceDeps());
      const summary = `invoices: ${result.invoices}, nothing to bill: ${result.noCleanings}, failed: ${result.failed}, email unsure: ${result.unsure}; reminders sent: ${result.reminders.sent}, stopped: ${result.reminders.stopped}, unsure: ${result.reminders.unsure}`;
      console.log(`[InternalCron] Invoices — ${summary}`);
      await recordHeartbeat("invoice-schedules", summary, true);
    } catch (err) {
      console.error("[InternalCron] Invoices failed:", err);
      await recordHeartbeat("invoice-schedules", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] Invoices: scheduled (8:07 AM ET daily; weekly invoices and reminder emails)");

  // ── Cleaning reminder emails (owner-approved 2026-12-26): 9:00 AM ET daily. Does nothing unless switched on (Settings,
  // "customerReminderEmails", off by default). Each upcoming cleaning 3 days and 1 day away gets one email, never twice.
  // ./customerReminderEmails.
  cron.schedule("0 0 9 * * *", async () => {
    try {
      const { runReminderEmailsIfEnabled } = await import("./customerReminderEmails");
      const { liveReminderDeps } = await import("./customerReminderEmailsLive");
      const result = await runReminderEmailsIfEnabled(liveReminderDeps());
      const summary = result
        ? `sent: ${result.sent}, failed: ${result.failed}, stopped by customer: ${result.optedOut}, already sent: ${result.already}, changed: ${result.changed}, no email: ${result.skipped}`
        : "switched off, nothing sent";
      console.log(`[InternalCron] ReminderEmails — ${summary}`);
      await recordHeartbeat("reminder-emails", summary, true);
    } catch (err) {
      console.error("[InternalCron] ReminderEmails failed:", err);
      await recordHeartbeat("reminder-emails", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] ReminderEmails: scheduled (9:00 AM ET daily; runs only when switched on in Settings)");

  // ── Native recurring visits, rolling 90 days (owner-approved 2026-11-30): 11:40 PM ET nightly. Does nothing unless the
  // owner has switched it on (Settings → General, "nativeRecurrenceHorizon", off by default). Native bookings only.
  cron.schedule("0 40 23 * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { runNativeRecurrenceIfEnabled } = await import("./nativeRecurrenceHorizon");
      const summary = await runNativeRecurrenceIfEnabled(db, "nightly");
      if (!summary) console.log("[InternalCron] NativeRecurrence: switched off, nothing done");
    } catch (err) {
      console.error("[InternalCron] NativeRecurrence failed:", err instanceof Error ? err.message : String(err));
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] NativeRecurrence: scheduled (11:40 PM ET nightly; runs only when switched on in Settings)");

  // ── Launch27 changes by migrated customers (owner-approved 2026-12-15): the next 14 days every 30 minutes, 6 AM–9:30 PM ET,
  // and all 90 days nightly at 2:10 AM ET. Does nothing unless switched on (Settings → Migration, "launch27ChangeWatch", off
  // by default). Reads Launch27 only; raises Command Chat cards for changes made in Launch27 that LeadFlow doesn't show.
  // Never changes a visit, never sends anything.
  const launch27ChangeWatch = (label: string, scope: "near" | "full") => async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { runLaunch27ChangeWatchIfEnabled } = await import("./launch27ChangeWatch");
      await runLaunch27ChangeWatchIfEnabled(db, label, {}, scope);
    } catch (err) {
      console.error("[InternalCron] Launch27ChangeWatch failed:", err instanceof Error ? err.message : String(err));
    }
  };
  cron.schedule("0 */30 6-21 * * *", launch27ChangeWatch("30-minute check", "near"), { timezone: "America/New_York" });
  cron.schedule("0 10 2 * * *", launch27ChangeWatch("nightly check", "full"), { timezone: "America/New_York" });
  console.log("[InternalCron] Launch27ChangeWatch: scheduled (next 14 days every 30 min 6 AM–9:30 PM ET, all 90 days nightly 2:10 AM ET; runs only when switched on in Settings)");

  // ── Automatic lead follow-up texts (Leads Phase B1, owner-approved 2026-12-13): every 5 minutes. Does nothing unless the
  // owner set Settings → General → "Automatic lead follow-up texts" to Preview or On (Off by default). The rules only send
  // Mon–Sat 8 AM–7 PM ET, and only to leads that arrived after it was switched on.
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { runLeadFollowUpTexts } = await import("./leads/leadFollowUpTextJob");
      const { sendSms } = await import("./openphone");
      const { appendCsOutboundMessage } = await import("./sms/appendCsOutboundMessage");
      const summary = await runLeadFollowUpTexts(db, {
        sendSms: ({ to, content }) => sendSms({ to, content }),
        appendToConversation: ({ phone, name, message, sentAtMs, messageId }) => appendCsOutboundMessage({
          db: db as any, recipientPhone: phone, recipientName: name ?? undefined, message, senderName: "Madison (automatic follow-up)", sentAt: sentAtMs, openPhoneMessageId: messageId,
        }),
      });
      if (summary.mode !== "off" && (summary.sent || summary.previewed || summary.held || summary.failed || summary.skipped)) {
        console.log(`[InternalCron] LeadFollowUpTexts (${summary.mode}): sent ${summary.sent}, preview ${summary.previewed}, held ${summary.held}, skipped ${summary.skipped}, failed ${summary.failed}`);
      }
    } catch (err) {
      console.error("[InternalCron] LeadFollowUpTexts failed:", err instanceof Error ? err.message : String(err));
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] LeadFollowUpTexts: scheduled (every 5 min; does nothing unless switched on in Settings)");

  // ── Follow-ups in conversations (owner-approved 2026-12-13): every 5 minutes. Does nothing unless the owner set
  // Settings → General → "Follow-ups in conversations" to Preview or On (Off by default). Only silences that started after
  // it was switched on, 9 AM–8 PM ET; the AI writes each follow-up and code checks it before anything is sent.
  cron.schedule("30 */5 * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { productionNudgeDeps, readNudgeSettings, runConversationFollowUps } = await import("./leads/conversationFollowUpJob");
      const nudgeSettings = await readNudgeSettings(db);
      if (nudgeSettings.mode === "off" && nudgeSettings.customerMode === "off") return;
      const summary = await runConversationFollowUps(db, await productionNudgeDeps(db));
      if (summary.written || summary.skipped || summary.failed || summary.cards) {
        console.log(`[InternalCron] ConversationFollowUps (${summary.mode}): written ${summary.written}, sent ${summary.sent}, preview ${summary.previewed}, held ${summary.held}, to staff ${summary.toStaff}, stopped ${summary.stopped}, waiting ${summary.waiting}, skipped ${summary.skipped}, failed ${summary.failed}, customer cards ${summary.cards}`);
      }
    } catch (err) {
      console.error("[InternalCron] ConversationFollowUps failed:", err instanceof Error ? err.message : String(err));
    }
  }, { timezone: "America/New_York" });
  console.log("[InternalCron] ConversationFollowUps: scheduled (every 5 min; does nothing unless switched on in Settings)");

  // ── AI Insights cache warm-up: DISABLED (AI Center page hidden, saving LLM tokens) ──
  // cron.schedule("0 0,30 * * * *", async () => { ... }, { timezone: "America/New_York" });
  console.log("[InternalCron] AiCacheWarmUp: DISABLED (AI Center hidden)");

  // ── Field Management: every 5 minutes, 6 AM–10 PM ET ─────────────────────────
  // Runs all time-based field management steps:
  //   - Pre-job reminders (T-2hrs)
  //   - Mid-job nudges (45-60min after arrived)
  //   - Exception handling (30min before, no check-in)
  //   - No-show escalation (10min before, no on_the_way)
  // GATED: FIELD_MGMT_ENABLED must be true in fieldMgmtEngine.ts
  cron.schedule("0 */5 6-22 * * *", async () => {
    if (!FIELD_MGMT_ENABLED) return;
    const tickStart = Date.now();

    // Run all tasks independently — one failure must not block or fail the others.
    // Promise.allSettled guarantees all settle regardless of individual rejections.
    type TaskResult =
      | { sent: number; checked: number }
      | { called: number; checked: number }
      | { acted: number; checked: number };

    async function runTask<T extends TaskResult>(
      name: string,
      fn: () => Promise<T>
    ): Promise<T | null> {
      const t0 = Date.now();
      try {
        const result = await fn();
        const ms = Date.now() - t0;
        const work = 'sent' in result ? result.sent : 'called' in result ? result.called : result.acted;
        if (work > 0) console.log(`[FieldMgmt/${name}] ${JSON.stringify(result)} (${ms}ms)`);
        return result;
      } catch (err) {
        const ms = Date.now() - t0;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[FieldMgmt/${name}] FAILED after ${ms}ms: ${msg}`);
        // Record a sub-task error heartbeat so the watchdog can detect per-task failures
        await recordHeartbeat(`field-mgmt/${name}`, `error: ${msg}`, false).catch(() => {});
        return null;
      }
    }

    const [remindersR, clientPreJobR, nudgesR, exceptionsR, noshowR, checkinCallsR, postStartR] =
      await Promise.allSettled([
        runTask('reminders',    runPreJobReminders),
        runTask('clientPreJob', runClientPreJobNotifications),
        runTask('nudges',       runMidJobNudges),
        runTask('exceptions',   runExceptionHandling),
        runTask('noshow',       runNoShowEscalation),
        runTask('checkinCalls', runCheckinCalls),
        runTask('postStart',    runPostStartEscalation),
      ]);

    const reminders    = remindersR.status    === 'fulfilled' ? remindersR.value    : null;
    const clientPreJob = clientPreJobR.status === 'fulfilled' ? clientPreJobR.value : null;
    const nudges       = nudgesR.status       === 'fulfilled' ? nudgesR.value       : null;
    const exceptions   = exceptionsR.status   === 'fulfilled' ? exceptionsR.value   : null;
    const noshow       = noshowR.status       === 'fulfilled' ? noshowR.value       : null;
    const checkinCalls = checkinCallsR.status === 'fulfilled' ? checkinCallsR.value : null;
    const postStart    = postStartR.status    === 'fulfilled' ? postStartR.value    : null;

    const fmt = (r: TaskResult | null, key: 'sent' | 'called' | 'acted') =>
      r ? `${(r as any)[key]}/${r.checked}` : 'ERR';

    const summary = [
      `reminders: ${fmt(reminders, 'sent')}`,
      `clientPreJob: ${fmt(clientPreJob, 'sent')}`,
      `nudges: ${fmt(nudges, 'sent')}`,
      `exceptions: ${fmt(exceptions, 'sent')}`,
      `noshow: ${fmt(noshow, 'sent')}`,
      `checkinCalls: ${fmt(checkinCalls, 'called')}`,
      `postStart: ${fmt(postStart, 'acted')}`,
    ].join(", ");

    const totalWork =
      (reminders?.sent ?? 0) + (clientPreJob?.sent ?? 0) + (nudges?.sent ?? 0) +
      (exceptions?.sent ?? 0) + (noshow?.sent ?? 0) +
      ((checkinCalls as any)?.called ?? 0) + ((postStart as any)?.acted ?? 0);
    const hasErrors = [remindersR, clientPreJobR, nudgesR, exceptionsR, noshowR, checkinCallsR, postStartR]
      .some(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value === null));

    const tickMs = Date.now() - tickStart;
    if (totalWork > 0 || hasErrors) {
      console.log(`[InternalCron] FieldMgmt — ${summary} (${tickMs}ms)${hasErrors ? ' [some tasks errored]' : ''}`);
    }
    const heartbeatSummary = hasErrors ? `partial_error: ${summary}` : summary;
    await recordHeartbeat("field-mgmt", heartbeatSummary, totalWork > 0);
  }, { timezone: "America/New_York" });

  // ── Unclaimed lead escalation: DISABLED per user request ────────────────────
  // (was: posts a ⚠️ nudge if a new_lead card sits unclaimed for 5+ min)

  // ── Lockouts: every minute (owner-approved 2026-12-18) ──────────────────────
  // The 5-minute steps of open lockout cases (server/lockoutCase.ts): ask the team whether they got in, raise it to
  // Command Chat when they didn't, and pick up call results. Nothing to do (and no work) while no case is open.
  cron.schedule("30 * * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { runLockoutChecks } = await import("./lockoutCase");
      const result = await runLockoutChecks(db);
      if (result.checked > 0) console.log(`[InternalCron] Lockout checks — open cases: ${result.checked}`);
    } catch (err) {
      console.error("[InternalCron] Lockout checks failed:", err);
    }
  }, { timezone: "America/New_York" });

  // ── Emergencies: every minute (owner-approved 2026-12-25) ───────────────────
  // A team can't work today (server/emergencyCase.ts): if nobody has taken a job 15 minutes after it was offered, the office
  // is told; a case from an earlier day closes. Nothing to do (one read) while no case is open.
  cron.schedule("40 * * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const { runEmergencyChecks } = await import("./emergencyCase");
      const result = await runEmergencyChecks(db);
      if (result.checked > 0) console.log(`[InternalCron] Emergency checks — open cases: ${result.checked}`);
    } catch (err) {
      console.error("[InternalCron] Emergency checks failed:", err);
    }
  }, { timezone: "America/New_York" });

  // ── AI teammates calling the office: every minute (owner-approved 2026-12-26) ──
  // A lockout or emergency card waiting 20 minutes for a person, with nobody on the staff responding, rings the whole office
  // once (server/maya/teammateCalls.ts). Nothing to do (one read) while no such card is open.
  cron.schedule("50 * * * * *", async () => {
    try {
      const { liveTeammateCallDeps, runTeammateCallChecks } = await import("./maya/teammateCalls");
      const deps = await liveTeammateCallDeps();
      if (!deps.db) return;
      const result = await runTeammateCallChecks(deps);
      if (result.called > 0) console.log(`[InternalCron] AI teammate calls to the office: ${result.called}`);
    } catch (err) {
      console.error("[InternalCron] AI teammate call checks failed:", err);
    }
  }, { timezone: "America/New_York" });

  // ── AI teammate timers: every minute (owner-approved 2026-12-20) ────────────
  // A timer an AI teammate set for itself ("if she doesn't text back in 5 minutes, call her", server/maya/timers.ts) is
  // started in the app when it is set; this catches any the app lost on a restart. A timer is claimed before it runs, so
  // it never runs twice. Nothing to do (one indexed read) while no timer is waiting.
  cron.schedule("15 * * * * *", async () => {
    try {
      const { fireDueAgentTimersLive } = await import("./maya/live");
      const fired = await fireDueAgentTimersLive();
      if (fired > 0) console.log(`[InternalCron] AI teammate timers checked: ${fired}`);
    } catch (err) {
      console.error("[InternalCron] AI teammate timers failed:", err);
    }
    // After the card (owner-approved 2026-12-22, server/maya/followThrough.ts): the AI teammate who covers each new card
    // picks it up and does the work. Follows the AI teammates' switch; each card is claimed first, so never twice.
    try {
      const { followThroughLive } = await import("./maya/live");
      const started = await followThroughLive();
      if (started > 0) console.log(`[InternalCron] AI teammates picked up new cards: ${started}`);
    } catch (err) {
      console.error("[InternalCron] AI teammate card pickup failed:", err);
    }
    // Group texts (owner-approved 2026-12-23, server/groupTexts.ts): one a restart interrupted carries on (anyone it was
    // being sent to at that moment is marked "unsure", never resent on its own), and the summary line is posted once
    // everyone has answered. Nothing to do (one indexed read) while no group text is sending.
    try {
      const { resumeGroupTextsLive } = await import("./groupTextLive");
      const moved = await resumeGroupTextsLive();
      if (moved > 0) console.log(`[InternalCron] Group texts checked: ${moved}`);
    } catch (err) {
      console.error("[InternalCron] Group texts check failed:", err);
    }
    // Self-closing cards (owner-approved 2026-12-29, server/selfClosing.ts): open cards the records prove are handled are
    // marked done with the reason. Reads records and marks cards only: no texts, calls, charges, booking changes or AI.
    try {
      const { closeHandledCardsLive } = await import("./selfClosing");
      const closed = await closeHandledCardsLive();
      if (closed > 0) console.log(`[InternalCron] Cards LeadFlow closed: ${closed}`);
    } catch (err) {
      console.error("[InternalCron] Self-closing cards failed:", err);
    }
  }, { timezone: "America/New_York" });

  // ── Ops Reminder fire: every minute ────────────────────────────────────────
  // Atomic claim pattern: stamp firedAt FIRST (UPDATE WHERE firedAt IS NULL),
  // check affectedRows — only insert the chat message if we claimed the row.
  // This prevents duplicate fires if a DB flake causes the update to fail after
  // the insert already succeeded, or if two processes race on the same row.
  cron.schedule("0 * * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const now = Date.now();
      const due = await db
        .select()
        .from(opsReminders)
        .where(and(lte(opsReminders.triggerAt, now), isNull(opsReminders.firedAt)))
        .limit(20);
      let fired = 0;
      for (const r of due) {
        // Atomic claim: stamp firedAt only if still NULL — safe against races and DB flakes
        const claimResult = await db.execute(
          sql`UPDATE ops_reminders SET firedAt = ${now} WHERE id = ${r.id} AND firedAt IS NULL`
        );
        const claimed = (claimResult as any)?.[0]?.affectedRows ?? (claimResult as any)?.rowsAffected ?? 0;
        if (claimed === 0) continue; // another process already claimed this reminder
        await db.insert(opsChatMessages).values({
          channel: r.channel,
          authorName: r.authorName,
          authorRole: "system",
          body: `⏰ Reminder from ${r.authorName}: ${r.body}`,
          quickAction: "reminder",
          metadata: JSON.stringify({ reminderBody: r.body, setBy: r.authorName }),
        });
        fired++;
      }
      if (fired > 0) {
        console.log(`[InternalCron] OpsReminders fired: ${fired}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] OpsReminders failed:", msg);
    }
  });

  // ── First-run AI warmup: DISABLED (AI Center page hidden, saving LLM tokens) ──
  // setTimeout(async () => { await warmAiInsightsCache(); }, 60_000);
  console.log("[InternalCron] AiCacheWarmUp startup warmup: DISABLED (AI Center hidden)");

  // ── On-call badge TTL: every 5 minutes ─────────────────────────────────────
  // Safety net: clear any on-call badge older than 2 hours.
  // Handles cases where call.completed was missed (server restart, webhook drop).
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
      const cutoff = Date.now() - TWO_HOURS_MS;
      const stale = await db
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(and(isNotNull(agents.onCallSince), lt(agents.onCallSince, cutoff)));
      if (stale.length > 0) {
        await db
          .update(agents)
          .set({ onCallSince: null, onCallCallId: null } as any)
          .where(and(isNotNull(agents.onCallSince), lt(agents.onCallSince, cutoff)));
        const { broadcastOpsUpdate } = await import("./sseBroadcast");
        broadcastOpsUpdate("agent_status");
        console.log(`[InternalCron] OnCallTTL — cleared ${stale.length} stale badge(s): ${stale.map((a: { name: string }) => a.name).join(", ")}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] OnCallTTL failed:", msg);
    }
  });
  // ── Stale ETA check: every 5 minutes ──────────────────────────────────────
  // Posts a stale_eta alert card to CommandChat for on_the_way jobs where ETA has passed.
  // Uses job_alerts table with UNIQUE (cleanerJobId, alertType) + INSERT ON DUPLICATE KEY UPDATE
  // (no-op) to guarantee exactly-once posting regardless of concurrent cron executions.
  cron.schedule("0 */5 * * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      const now = Date.now();
      // Today-only guard: only alert for jobs whose ETA is from today (ET).
      // Prior-day on_the_way jobs are zombie data; the nightly auto-close cron handles them.
      const todayET = new Date(new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" }));
      const todayStartMs = todayET.getTime();
      // Find on_the_way jobs with a passed ETA that started today
      const staleJobs = await db
        .select({ id: cleanerJobs.id, cleanerName: cleanerJobs.cleanerName, customerName: cleanerJobs.customerName, etaTimestamp: cleanerJobs.etaTimestamp })
        .from(cleanerJobs)
        .where(and(
          eq(cleanerJobs.jobStatus, "on_the_way"),
          lte(cleanerJobs.etaTimestamp, now),
          gte(cleanerJobs.etaTimestamp, todayStartMs),
          isNotNull(cleanerJobs.etaTimestamp)
        ));
      for (const job of staleJobs) {
        if (!job.etaTimestamp) continue;
        const cleanerFirst = (job.cleanerName ?? "Team").split(" ")[0];
        const etaStr = new Date(job.etaTimestamp).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
        // TiDB-compatible dedup: SELECT first, then INSERT.
        // TiDB returns affectedRows=1 for both first insert AND no-op ON DUPLICATE KEY UPDATE,
        // so we cannot rely on affectedRows to detect duplicates. Instead, check existence
        // before inserting. The UNIQUE constraint still prevents actual duplicate rows.
        const existing = await db
          .select({ id: jobAlerts.id })
          .from(jobAlerts)
          .where(and(eq(jobAlerts.cleanerJobId, job.id), eq(jobAlerts.alertType, "stale_eta")))
          .limit(1);
        if (existing.length > 0) continue; // already alerted for this job
        // First time — insert the job_alerts row to claim this alert
        try {
          await db.insert(jobAlerts)
            .values({ cleanerJobId: job.id, alertType: "stale_eta" })
            .onDuplicateKeyUpdate({ set: { cleanerJobId: job.id } }); // race guard
        } catch {
          continue; // another concurrent tick won the race — skip
        }
        // Re-check after insert to handle the race window between SELECT and INSERT
        const claimed = await db
          .select({ id: jobAlerts.id })
          .from(jobAlerts)
          .where(and(eq(jobAlerts.cleanerJobId, job.id), eq(jobAlerts.alertType, "stale_eta")))
          .limit(1);
        if (claimed.length === 0) continue; // shouldn't happen, but be safe
        // Guard: only post the opsChatMessages if none already exists for this job+action
        const { stillOpenForLeadFlow } = await import("./selfClosing");
        const existingMsg = await db
          .select({ id: opsChatMessages.id })
          .from(opsChatMessages)
          .where(and(
            eq(opsChatMessages.cleanerJobId, job.id),
            eq(opsChatMessages.quickAction as any, "stale_eta"),
            // One LeadFlow already closed (kept since 2026-12-29) doesn't stop a new one, as when it was deleted.
            stillOpenForLeadFlow
          ))
          .limit(1);
        if (existingMsg.length > 0) continue; // message already posted
        // Post the chat message
        const [msgResult] = await db.insert(opsChatMessages).values({
          channel: "command",
          from: "System",
          authorName: "System",
          authorRole: "system",
          body: `⚠️ ${job.cleanerName ?? "Team"} ETA passed — still on the way${job.customerName ? ` for ${job.customerName}` : ""}`,
          metadata: JSON.stringify({ cleanerJobId: job.id, cleanerName: job.cleanerName, customerName: job.customerName, etaStr }),
          cleanerJobId: job.id,
          quickAction: "stale_eta",
        } as any);
        // Back-fill postedMessageId on the job_alerts row for traceability
        const insertedMsgId = (msgResult as any).insertId;
        if (insertedMsgId) {
          await db.update(jobAlerts)
            .set({ postedMessageId: insertedMsgId })
            .where(and(eq(jobAlerts.cleanerJobId, job.id), eq(jobAlerts.alertType, "stale_eta")));
        }
        const { broadcastOpsUpdate } = await import("./sseBroadcast");
        broadcastOpsUpdate("new_message");
        console.log(`[InternalCron] StaleETA — posted alert for job ${job.id} (${cleanerFirst}, ETA was ${etaStr})`);
      }

      // ── ETA Approaching: fire client SMS 5 min before ETA ─────────────────
      // Finds on_the_way or running_late jobs whose ETA is within the next 5 minutes
      // (i.e. etaTimestamp is between now and now+5min) and sends a warm reassurance
      // SMS to the client. Dedup is handled inside sendClientEtaApproachingSms via
      // tryClaimStep("client_eta_approaching") — fires once per job, never twice.
      if (FIELD_MGMT_ENABLED) {
        const fiveMinMs = 5 * 60 * 1000;
        const approachingJobs = await db
          .select({ id: cleanerJobs.id })
          .from(cleanerJobs)
          .where(and(
            isNotNull(cleanerJobs.etaTimestamp),
            gte(cleanerJobs.etaTimestamp, now),
            lte(cleanerJobs.etaTimestamp, now + fiveMinMs),
            gte(cleanerJobs.etaTimestamp, todayStartMs)
          ));
        for (const aj of approachingJobs) {
          sendClientEtaApproachingSms(aj.id).catch(err =>
            console.error(`[InternalCron] EtaApproaching SMS error for job ${aj.id}:`, err)
          );
        }
        if (approachingJobs.length > 0) {
          console.log(`[InternalCron] EtaApproaching — queued SMS for ${approachingJobs.length} job(s)`);
        }
      }
    } catch (err) {
      console.error("[InternalCron] StaleETA check failed:", err);
    }
  }, { timezone: "America/New_York" });

  // ── Nightly zombie-job cleanup: 11:30 PM ET daily ───────────────────────────
  // Auto-closes any on_the_way jobs from prior days that were never resolved.
  // These are jobs where the cleaner went on_the_way but never marked arrived —
  // typically caused by reschedules or cancellations in Launch27 that the cleaner
  // app never received. Marking them completed prevents stale ETA alerts from
  // firing the next day and keeps field mgmt queries clean.
  cron.schedule("0 30 23 * * *", async () => {
    try {
      const db = await getDb();
      if (!db) return;
      // Midnight ET = start of today
      const todayET = new Date(new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" }));
      const todayStartMs = todayET.getTime();
      // Find all on_the_way jobs whose ETA is before today
      const zombies = await db
        .select({ id: cleanerJobs.id })
        .from(cleanerJobs)
        .where(and(
          eq(cleanerJobs.jobStatus, "on_the_way"),
          lt(cleanerJobs.etaTimestamp, todayStartMs),
          isNotNull(cleanerJobs.etaTimestamp)
        ));
      if (zombies.length === 0) {
        await recordHeartbeat("zombie-job-cleanup", "no zombies found", false);
        return;
      }
      const zombieIds = zombies.map(z => z.id);
      // Close them to 'completed' (safe default — job date has passed)
      await db.execute(
        `UPDATE cleaner_jobs SET jobStatus = 'completed', updatedAt = NOW() WHERE id IN (${zombieIds.join(",")})`
      );
      // Clean up any lingering job_alerts and ops_chat_messages for these jobs
      for (const id of zombieIds) {
        await db.delete(jobAlerts).where(and(eq(jobAlerts.cleanerJobId, id), eq(jobAlerts.alertType, "stale_eta")));
      }
      // The late-ETA cards are marked done with the reason and kept (owner-approved 2026-12-29; they used to be deleted).
      const { closeLateEtaCardsOvernight } = await import("./selfClosing");
      await closeLateEtaCardsOvernight(db, zombieIds);
      const summary = `closed ${zombies.length} zombie jobs: [${zombieIds.join(",")}]`;
      console.log(`[InternalCron] ZombieJobCleanup — ${summary}`);
      await recordHeartbeat("zombie-job-cleanup", summary, true);
    } catch (err) {
      console.error("[InternalCron] ZombieJobCleanup failed:", err);
    }
  }, { timezone: "America/New_York" });

  // ── Metrics AI alerts pre-generation: every hour ────────────────────────────
  // Pre-generates AI growth alerts for all 5 time ranges (today/7d/30d/90d/12m)
  // and stores them in metrics_ai_alerts so the Metrics page serves from cache.
  cron.schedule("0 0 * * * *", async () => {
    try {
      const result = await warmMetricsAiAlerts();
      const summary = `generated: ${result.generated}, errors: ${result.errors}`;
      console.log(`[InternalCron] MetricsAiAlerts — ${summary}`);
      await recordHeartbeat("metrics-ai-alerts", summary, result.generated > 0);
    } catch (err) {
      console.error("[InternalCron] MetricsAiAlerts failed:", err);
      await recordHeartbeat("metrics-ai-alerts", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Vapi assistant hourly refresh ──────────────────────────────────────────
  // Re-bootstraps the Vapi assistant every hour so the system prompt's
  // current date/time context is never more than 1 hour stale.
  cron.schedule("0 30 * * * *", async () => {
    try {
      const webhookUrl = process.env.VAPI_WEBHOOK_URL ?? "https://quote.maidinblack.com/api/webhooks/vapi";
      await bootstrapVapiAssistant(webhookUrl);
      console.log("[InternalCron] VapiRefresh — assistant prompt refreshed");
      await recordHeartbeat("vapi-refresh", "assistant prompt refreshed", true);
    } catch (err) {
      console.error("[InternalCron] VapiRefresh failed:", err);
      await recordHeartbeat("vapi-refresh", `error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  }, { timezone: "America/New_York" });

  // The hourly "Schedule Sync Alert" watchdog was removed (owner-approved 2026-12-06): it checked the Launch27
  // today-sync-jobs run, which no longer exists, so it only raised false alerts. Field jobs are now kept current by the
  // native-field-jobs check (every 5 minutes, above).

  // ── Field-Mgmt + ETA watchdog: every 5 minutes ─────────────────────────────
  // Monitors field-mgmt (5-min cron) and eta-call-trigger (2-min cron) separately.
  // Posts a stale alert to Command Chat if either heartbeat is older than its threshold.
  // Posts a recovery message once healthy ticks resume.
  // Deduplicates: one alert per incident, one recovery per recovery.
  if (FIELD_MGMT_ENABLED) {
    // Track last-alerted state per job so we can send a recovery message
    const watchdogState: Record<string, { alertedAt: number; recovered: boolean }> = {};

    async function checkCronWatchdog(
      db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
      jobName: string,
      staleThresholdMs: number,
      quickAction: string,
      label: string
    ) {
      const [lastRow] = await db
        .select({ ranAt: cronHeartbeats.ranAt, resultSummary: cronHeartbeats.resultSummary })
        .from(cronHeartbeats)
        .where(eq(cronHeartbeats.jobName, jobName))
        .orderBy(desc(cronHeartbeats.ranAt))
        .limit(1);

      const lastRanAt = lastRow?.ranAt ? new Date(lastRow.ranAt).getTime() : 0;
      const minutesSince = Math.floor((Date.now() - lastRanAt) / 60_000);
      const isStale = Date.now() - lastRanAt > staleThresholdMs;
      const state = watchdogState[jobName] ?? { alertedAt: 0, recovered: true };

      if (!isStale) {
        // Healthy — if we previously alerted, post a recovery message once
        if (state.alertedAt > 0 && !state.recovered) {
          const lastRunStr = new Date(lastRanAt).toLocaleTimeString("en-US", {
            hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York"
          });
          await db.insert(opsChatMessages).values({
            channel: "command",
            authorName: "System",
            authorRole: "system",
            body: `✅ ${label} recovered — last successful run: ${lastRunStr}`,
            quickAction: quickAction as any,
            metadata: JSON.stringify({ jobName, recovered: true, lastRunStr }),
          } as any);
          const { broadcastOpsUpdate } = await import("./sseBroadcast");
          broadcastOpsUpdate("new_message");
          console.log(`[InternalCron] FieldMgmtWatchdog — ${jobName} RECOVERED (last run ${minutesSince}m ago)`);
          watchdogState[jobName] = { alertedAt: state.alertedAt, recovered: true };
        }
        await recordHeartbeat(`${jobName}-watchdog`, `ok: ${minutesSince}m ago`, false);
        return;
      }

      // Stale — check if we already posted an active alert (dedup within 30 min)
      const DEDUP_MS = 30 * 60 * 1000;
      const recentAlert = await db
        .select({ id: opsChatMessages.id })
        .from(opsChatMessages)
        .where(and(
          eq(opsChatMessages.quickAction as any, quickAction),
          gte(opsChatMessages.createdAt, new Date(Date.now() - DEDUP_MS))
        ))
        .limit(1);

      if (recentAlert.length > 0) {
        await recordHeartbeat(`${jobName}-watchdog`, `stale (${minutesSince}m) — alert already active`, false);
        return;
      }

      // Post the stale alert
      const lastRunStr = lastRanAt > 0
        ? new Date(lastRanAt).toLocaleTimeString("en-US", {
            hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York"
          })
        : "never";
      const lastError = lastRow?.resultSummary?.startsWith("error:") ? lastRow.resultSummary : null;
      const errorNote = lastError ? ` Last error: ${lastError.replace(/^error:\s*/, "")}` : "";

      await db.insert(opsChatMessages).values({
        channel: "command",
        authorName: "System",
        authorRole: "system",
        body: `🚨 ${label} has not run in ${minutesSince} minutes (last run: ${lastRunStr}).${errorNote} ETA calls and field management may be stalled.`,
        quickAction: quickAction as any,
        metadata: JSON.stringify({ jobName, minutesSince, lastRunStr, lastError }),
      } as any);
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      broadcastOpsUpdate("new_message");
      try {
        const { notifyOwner } = await import("./_core/notification");
        await notifyOwner({
          title: `🚨 ${label} stalled`,
          content: `Has not run in ${minutesSince} minutes (last: ${lastRunStr}).${errorNote}`,
        });
      } catch { /* non-fatal */ }
      console.warn(`[InternalCron] FieldMgmtWatchdog — ${jobName} STALE: ${minutesSince}m ago. Alert posted.`);
      watchdogState[jobName] = { alertedAt: Date.now(), recovered: false };
      await recordHeartbeat(`${jobName}-watchdog`, `ALERT: stale ${minutesSince}m (${lastRunStr})`, true);
    }

    cron.schedule("0 */5 6-22 * * *", async () => {
      // Skip 6:00 and 6:05 AM ET: the last run is still last night's, which is normal.
      if (isWatchdogMorningWarmup()) return;
      try {
        const db = await getDb();
        if (!db) return;
        // field-mgmt: stale if no heartbeat in 10 minutes (fires every 5 min)
        await checkCronWatchdog(db, "field-mgmt", 10 * 60 * 1000, "field_mgmt_watchdog", "Field Management cron");
        // eta-call-trigger: stale if no heartbeat in 6 minutes (fires every 2 min)
        await checkCronWatchdog(db, "eta-call-trigger", 6 * 60 * 1000, "eta_trigger_watchdog", "ETA Call Trigger");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[InternalCron] FieldMgmtWatchdog failed:", msg);
      }
    }, { timezone: "America/New_York" });
  }

  // ── Daily 7 AM ET: ops summary card ────────────────────────────────────────
  // Posts the daily ops summary to Command Chat (confirmed / unconfirmed / unassigned).
  // Fires immediately when all cleaners confirm; this 7 AM cron is the fallback.
  cron.schedule("0 0 7 * * *", async () => {
    console.log("[InternalCron] Running OpsSummary (7 AM fallback)...");
    try {
      const result = await postOpsSummary();
      const summary = `posted: ${result.posted}, date: ${result.date}, confirmed: ${result.confirmed}, unconfirmed: ${result.unconfirmed}`;
      console.log(`[InternalCron] OpsSummary — ${summary}`);
      await recordHeartbeat("ops-summary", summary, result.posted);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] OpsSummary failed:", msg);
      await recordHeartbeat("ops-summary", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Daily 6 PM ET: schedule confirmation SMS to cleaners ────────────────────
  // Sends "please confirm your schedule for tomorrow" SMS to all cleaners with jobs.
  cron.schedule("0 0 18 * * *", async () => {
    console.log("[InternalCron] Running ScheduleConfirmSend (6 PM)...");
    try {
      const result = await runScheduleConfirmSend();
      const summary = `teamsSent: ${result.teamsSent}, teamsFailed: ${result.teamsFailed}, missingPhone: ${result.teamsMissingPhone}`;
      console.log(`[InternalCron] ScheduleConfirmSend — ${summary}`);
      await recordHeartbeat("schedule-confirm-send", summary, result.teamsSent > 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] ScheduleConfirmSend failed:", msg);
      await recordHeartbeat("schedule-confirm-send", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Daily 8 PM ET: schedule confirmation nudge to still-unconfirmed cleaners ─
  // Re-sends confirmation request to cleaners who haven't replied since the 6 PM SMS.
  cron.schedule("0 0 20 * * *", async () => {
    console.log("[InternalCron] Running ScheduleConfirmNudge (8 PM)...");
    try {
      const result = await runScheduleConfirmNudge();
      const summary = `nudgesSent: ${result.nudgesSent}, alreadyConfirmed: ${result.alreadyConfirmed}, alreadyNudged: ${result.alreadyNudged}, errors: ${result.errors}`;
      console.log(`[InternalCron] ScheduleConfirmNudge — ${summary}`);
      await recordHeartbeat("schedule-confirm-nudge", summary, result.nudgesSent > 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] ScheduleConfirmNudge failed:", msg);
      await recordHeartbeat("schedule-confirm-nudge", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // NOTE: schedule-escalation is triggered exclusively via /api/cron/schedule-escalation
  // (cronSync.ts). Do NOT add an internal cron here — it would fire twice at 8 PM.

  // ── Daily 2 AM ET: message integrity check ─────────────────────────────────
  // Compares last-7-days message counts per active session against OpenPhone.
  // Flags sessions where OpenPhone has more messages than the DB (potential gaps).
  cron.schedule("0 0 2 * * *", async () => {
    console.log("[InternalCron] Running MessageIntegrityCheck (2 AM)...");
    try {
      const result = await runMessageIntegrityCheck();
      const summary = `checked: ${result.checked}, gaps: ${result.gaps}, errors: ${result.errors}`;
      console.log(`[InternalCron] MessageIntegrityCheck — ${summary}`);
      await recordHeartbeat("message-integrity", summary, result.gaps > 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[InternalCron] MessageIntegrityCheck failed:", msg);
      await recordHeartbeat("message-integrity", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Gmail watch reconciliation: every 12 hours (6 AM + 6 PM ET) ─────────────
  // Renews the Gmail Pub/Sub watch if it expires within 48 hours or is missing.
  // Decision is based solely on gmailState.watchExpiration — no heartbeat heuristic.
  // This is idempotent and self-healing after outages or deployments.
  cron.schedule("0 0 6,18 * * *", async () => {
    await runGmailWatchReconciliation();
  }, { timezone: "America/New_York" });

  // ── Daily Gmail health check: 9 AM ET ──────────────────────────────────────
  // Makes a lightweight authenticated API call to detect revoked OAuth tokens.
  // Also warns if the watch expires within 48 hours (belt-and-suspenders with reconciliation).
  cron.schedule("0 0 9 * * *", async () => {
    await runGmailHealthCheck();
  }, { timezone: "America/New_York" });

  // ── ETA call trigger: every 2 minutes ─────────────────────────────────────
  // Fires eta_call_1 for jobs 28–32 min before scheduled start, and eta_call_2
  // (retry) 3 minutes after eta_call_1 completed with no answer.
  if (FIELD_MGMT_ENABLED) {
    cron.schedule("*/2 * * * *", async () => {
      const t0 = Date.now();
      try {
        const result = await runEtaCallTrigger();
        const ms = Date.now() - t0;
        // Record a success heartbeat every tick so the watchdog can detect staleness
        const summary = result
          ? `fired: ${(result as any).fired ?? 0}, checked: ${(result as any).checked ?? 0} (${ms}ms)`
          : `ok (${ms}ms)`;
        await recordHeartbeat("eta-call-trigger", summary, !!(result && (result as any).fired > 0));
      } catch (err) {
        const ms = Date.now() - t0;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[InternalCron] EtaCallTrigger failed after ${ms}ms:`, msg);
        await recordHeartbeat("eta-call-trigger", `error: ${msg}`, false);
      }
      // "Where are the cleaners?" (owner, 2026-12-05): Instinct's ETA asks with no cleaner answer after 15 minutes become a
      // staff task. Separate from the ETA calls above, so a failure in one never stops the other.
      try {
        const db = await getDb();
        if (db) {
          const followUp = await (await import("./instinct/etaRequest")).runInstinctEtaFollowUps(db);
          if (followUp.tasks > 0) console.log(`[InstinctETA] follow-up: ${followUp.tasks} staff task(s) from ${followUp.checked} unanswered ask(s)`);
        }
      } catch (err) {
        console.error("[InstinctETA] follow-up check failed:", err instanceof Error ? err.message.slice(0, 200) : String(err));
      }
      // Text bookings (owner-approved 2026-12-16): no card 3 hours after Instinct booked a later cleaning → one staff task.
      // Separate, so a failure here never stops the other checks.
      try {
        const db = await getDb();
        if (db) {
          const cards = await (await import("./instinct/textBookingCardCheck")).runTextBookingCardChecks(db);
          if (cards.tasks > 0) console.log(`[TextBookingCheck] ${cards.tasks} staff task(s) for bookings with no card`);
        }
      } catch (err) {
        console.error("[TextBookingCheck] check failed:", err instanceof Error ? err.message.slice(0, 200) : String(err));
      }
      // No staff reply in 15 minutes (owner, 2026-12-05): the AI turns back on and Instinct answers the customer's latest text.
      try {
        const db = await getDb();
        if (db) {
          const noReply = await (await import("./instinct/staffNoReply")).runStaffNoReplyFollowUps(db);
          if (noReply.resumed > 0) console.log(`[InstinctNoStaffReply] AI turned back on for ${noReply.resumed} customer(s)`);
        }
      } catch (err) {
        console.error("[InstinctNoStaffReply] check failed:", err instanceof Error ? err.message.slice(0, 200) : String(err));
      }
    }, { timezone: "America/New_York" });
  }

  // ── ETA recording recovery: every 2 minutes ──────────────────────────────
  // Backfills recordingUrl for ETA calls where Vapi had not finished processing
  // the recording when the end-of-call-report webhook fired.
  // Phase 1: polls Vapi GET /call/{id} for calls missing a recording URL.
  // Phase 2: patches the matching ops_chat_messages metadata so the audio
  //          player in Command Chat and the ETA modal shows the recording.
  if (FIELD_MGMT_ENABLED) {
    cron.schedule("*/2 * * * *", async () => {
      const t0 = Date.now();
      try {
        await recoverMissingEtaRecordings();
        const ms = Date.now() - t0;
        await recordHeartbeat("eta-recording-recovery", `ok (${ms}ms)`, false);
      } catch (err) {
        const ms = Date.now() - t0;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[InternalCron] EtaRecordingRecovery failed after ${ms}ms:`, msg);
        await recordHeartbeat("eta-recording-recovery", `error: ${msg}`, false);
      }
    }, { timezone: "America/New_York" });
  }

  // ── Startup Gmail reconciliation ────────────────────────────────────────────
  // Run once immediately so a deployment doesn't wait up to 12 hours to discover
  // an expired watch. Fire-and-forget — never blocks server startup.
  setTimeout(() => {
    runGmailWatchReconciliation().catch((err) =>
      console.error("[InternalCron] Startup Gmail reconciliation failed:", err)
    );
  }, 15_000); // 15s delay — let DB connections stabilise first

  console.log("[InternalCron] All schedules registered:");
  console.log("  - SilenceFollowUp:    every 5 minutes");
  console.log("  - ScheduledFollowUp:  9 AM ET daily");
  console.log("  - Launch27 job sync:  manual only (all automatic schedules disabled)");
  console.log("  - AlwaysOnSend:       10 AM ET Mon-Sat (gated by isActive flag)");
  console.log("  - TrackerLinkSend:    8 AM ET daily");
  console.log("  - AiCacheWarmUp:      every 30 minutes");
  console.log(`  - FieldMgmt:          every 5 min 6AM-10PM ET (ENABLED=${FIELD_MGMT_ENABLED})`);
  console.log("  - MetricsAiAlerts:    every hour (all 5 ranges)");
  console.log("  - VapiRefresh:        every hour at :30 (system prompt time context)");
  console.log("  - OpsSummary:         7 AM ET daily (fallback; also fires when all cleaners confirm)");
  console.log("  - ScheduleConfirm:    5 PM ET daily");
  console.log("  - ScheduleConfirmNudge: 7 PM ET daily");
  console.log("  - ScheduleEscalation: 8 PM ET daily");
  console.log("  - GmailWatchReconcile: 6 AM + 6 PM ET daily (+ startup)");
  console.log("  - GmailHealthCheck:   9 AM ET daily");
  console.log(`  - EtaCallTrigger:     every 2 min (ENABLED=${FIELD_MGMT_ENABLED})`);
  console.log(`  - EtaRecordingRecovery: every 2 min (ENABLED=${FIELD_MGMT_ENABLED})`);
  console.log("  - UnansweredAlarm:     every 5 min (all hours)");
  console.log("  - OutboundSyncRecon:   every 2 min (OpenPhone/Quo reply reconciliation)");

  // ── Unanswered message alarm: every 5 minutes ─────────────────────────────
  // Creates a persistent alarm card in Command Chat when a customer message
  // has been waiting >= 30 minutes with no outbound reply.
  // Auto-resolves when lastMessageRole flips to "assistant" (actual send).
  // Escalation thresholds (30m, 45m, 60m, 90m) bump lastActivityAt so the
  // card resurfaces at the top of the feed.
  cron.schedule("0 */5 * * * *", async () => {
    try {
      await runUnansweredAlarmCron();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[UnansweredAlarm] Cron failed:", msg);
      await recordHeartbeat("unanswered-alarm", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });

  // ── Outbound sync reconciliation: every 2 minutes ───────────────────────────────
  // Proactively reconciles sessions where the agent replied in OpenPhone/Quo
  // without going through LeadFlow. OpenPhone does not fire a webhook for
  // outbound messages, so this cron polls the OpenPhone API for all currently-
  // unanswered sessions and runs the full "conversation answered" cleanup
  // (session summary, card dismissal, broadcast) whenever a new outbound
  // message is found.
  //
  // Overlap guard: in-memory boolean. Safe because Railway is configured with
  // 1 replica (railway.json has no numReplicas). If replicas are ever scaled
  // to N > 1, replace this with a DB advisory lock.
  cron.schedule("0 */2 * * * *", async () => {
    try {
      await runOutboundSyncReconciliation();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[OutboundSync] Cron failed:", msg);
      await recordHeartbeat("outbound-sync-reconciliation", `error: ${msg}`, false);
    }
  }, { timezone: "America/New_York" });
}

// ── Gmail watch reconciliation ────────────────────────────────────────────────
/**
 * Checks gmailState.watchExpiration and renews the Gmail Pub/Sub watch if:
 *   - watchExpiration is missing / zero (DB state unknown or never written)
 *   - watchExpiration is within 48 hours of now
 *
 * On invalid_grant or auth failure: calls alertInvalidGrant() which posts a
 * re-auth card to Command Chat (deduped per hour inside that function).
 *
 * Structured log output for easy diagnosis without opening the DB.
 */
export async function runGmailWatchReconciliation(): Promise<void> {
  const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
  const now = Date.now();
  try {
    const db = await getDb();
    if (!db) {
      console.warn("[GmailWatchReconcile] DB unavailable — skipping");
      return;
    }

    const topicName = process.env.GMAIL_PUBSUB_TOPIC ?? "";
    if (!topicName) {
      console.error("[GmailWatchReconcile] GMAIL_PUBSUB_TOPIC not set — cannot renew watch");
      await recordHeartbeat("gmail-watch-reconcile", "error: GMAIL_PUBSUB_TOPIC not set", false);
      return;
    }

    const [state] = await db.select().from(gmailState).where(eq(gmailState.id, 1));
    const watchExpiration = state?.watchExpiration ?? 0;
    const expiresAt = watchExpiration > 0 ? new Date(watchExpiration).toISOString() : "(not set)";
    const hoursRemaining = watchExpiration > 0
      ? ((watchExpiration - now) / (60 * 60 * 1000)).toFixed(1)
      : "N/A";

    const needsRenewal = !watchExpiration || watchExpiration <= now + FORTY_EIGHT_HOURS_MS;

    if (!needsRenewal) {
      console.log(
        `[GmailWatchReconcile] Action: Skipped (healthy) | Current expiration: ${expiresAt} | Hours remaining: ${hoursRemaining}`
      );
      await recordHeartbeat(
        "gmail-watch-reconcile",
        `skipped: watch healthy, expires ${expiresAt} (${hoursRemaining}h remaining)`,
        false
      );
      return;
    }

    console.log(
      `[GmailWatchReconcile] Action: Renewing | Current expiration: ${expiresAt} | Hours remaining: ${hoursRemaining}`
    );

    const { historyId, expiration } = await setupGmailWatch(topicName);
    const newExpiresAt = new Date(Number(expiration)).toISOString();

    await db
      .update(gmailState)
      .set({ historyId, watchExpiration: Number(expiration) })
      .where(eq(gmailState.id, 1));

    console.log(
      `[GmailWatchReconcile] Action: Renewed | New expiration: ${newExpiresAt} | historyId: ${historyId}`
    );
    await recordHeartbeat(
      "gmail-watch-reconcile",
      `renewed: old=${expiresAt}, new=${newExpiresAt}, historyId=${historyId}`,
      true
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isAuthError =
      msg.toLowerCase().includes("invalid_grant") ||
      msg.toLowerCase().includes("invalid grant") ||
      msg.toLowerCase().includes("unauthorized_client") ||
      msg.toLowerCase().includes("token has been expired") ||
      msg.toLowerCase().includes("token has been revoked");

    if (isAuthError) {
      console.error(`[GmailWatchReconcile] Auth failure — ${msg}`);
      await alertInvalidGrant("gmail-watch-reconcile");
      await recordHeartbeat("gmail-watch-reconcile", `error: auth failure — ${msg}`, false);
    } else {
      console.error(`[GmailWatchReconcile] Error — ${msg}`);
      await recordHeartbeat("gmail-watch-reconcile", `error: ${msg}`, false);
    }
  }
}

// ── Daily Gmail health check ──────────────────────────────────────────────────
/**
 * Makes a lightweight authenticated Gmail API call (users.getProfile) to verify
 * the OAuth token is still valid. Detects revoked tokens before the watch expires.
 *
 * Also checks watchExpiration and posts a warning card if fewer than 48 hours remain
 * (belt-and-suspenders with the reconciliation job).
 */
async function runGmailHealthCheck(): Promise<void> {
  const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();
  try {
    const db = await getDb();
    if (!db) {
      console.warn("[GmailHealthCheck] DB unavailable — skipping");
      return;
    }

    // ── 1. Authenticated probe ────────────────────────────────────────────────
    // Import google client directly — we need errors to propagate, not be swallowed.
    const { google } = await import("googleapis");
    const { ENV } = await import("./_core/env");
    const { getDb: _db } = await import("./db");
    const { gmailState: _gs } = await import("../drizzle/schema");
    const { eq: _eq } = await import("drizzle-orm");

    // Resolve refresh token (env var takes priority, then DB)
    let refreshToken: string | null = ENV.gmailRefreshToken || null;
    if (!refreshToken) {
      const _dbConn = await _db();
      if (_dbConn) {
        const [_state] = await _dbConn.select().from(_gs).where(_eq(_gs.id, 1));
        refreshToken = _state?.refreshToken ?? null;
      }
    }

    if (!refreshToken) {
      console.error("[GmailHealthCheck] No refresh token found — OAuth not completed");
      await alertInvalidGrant("gmail-health-check: no refresh token");
      await recordHeartbeat("gmail-health-check", "error: no refresh token", false);
      return;
    }

    const oauth2Client = new google.auth.OAuth2(
      ENV.gmailClientId,
      ENV.gmailClientSecret,
      ENV.gmailRedirectUri
    );
    oauth2Client.setCredentials({ refresh_token: refreshToken });
    const gmail = google.gmail({ version: "v1", auth: oauth2Client });

    let emailAddress: string;
    try {
      const profile = await gmail.users.getProfile({ userId: "me" });
      emailAddress = profile.data.emailAddress ?? "(unknown)";
    } catch (authErr) {
      const authMsg = authErr instanceof Error ? authErr.message : String(authErr);
      const isAuthError =
        authMsg.toLowerCase().includes("invalid_grant") ||
        authMsg.toLowerCase().includes("invalid grant") ||
        authMsg.toLowerCase().includes("unauthorized_client") ||
        authMsg.toLowerCase().includes("token has been expired") ||
        authMsg.toLowerCase().includes("token has been revoked") ||
        (authErr as any)?.response?.status === 401 ||
        (authErr as any)?.response?.status === 403;

      if (isAuthError) {
        console.error(`[GmailHealthCheck] Auth failure — ${authMsg}`);
        await alertInvalidGrant("gmail-health-check");
        await recordHeartbeat("gmail-health-check", `error: auth failure — ${authMsg}`, false);
      } else {
        console.error(`[GmailHealthCheck] API error — ${authMsg}`);
        await recordHeartbeat("gmail-health-check", `error: api error — ${authMsg}`, false);
      }
      return;
    }

    // ── 2. Watch expiration check ─────────────────────────────────────────────
    const [state] = await db.select().from(gmailState).where(eq(gmailState.id, 1));
    const watchExpiration = state?.watchExpiration ?? 0;
    const expiresAt = watchExpiration > 0 ? new Date(watchExpiration).toISOString() : "(not set)";
    const hoursRemaining = watchExpiration > 0
      ? ((watchExpiration - now) / (60 * 60 * 1000)).toFixed(1)
      : "N/A";

    // Post a warning card if watch expires within 48 hours (deduped per 24h)
    if (!watchExpiration || watchExpiration <= now + FORTY_EIGHT_HOURS_MS) {
      const recentCutoff = new Date(now - TWENTY_FOUR_HOURS_MS);
      const existing = await db
        .select({ id: opsChatMessages.id })
        .from(opsChatMessages)
        .where(
          and(
            eq(opsChatMessages.quickAction as any, "gmail_watch_expiring"),
            gte(opsChatMessages.createdAt, recentCutoff)
          )
        )
        .limit(1);

      if (existing.length === 0) {
        const expiryLabel = !watchExpiration
          ? "watch expiration is not set"
          : `watch expires in ${hoursRemaining} hours (${expiresAt})`;
        await db.insert(opsChatMessages).values({
          channel: "command",
          authorName: "System",
          authorRole: "system",
          body: `⚠️ Gmail Watch Expiring Soon\n\nThe Gmail Pub/Sub watch will expire within 48 hours (${expiryLabel}).\nThe reconciliation cron will renew it automatically at the next 6 AM or 6 PM ET tick.\nIf email stops working before then, visit: https://quote.maidinblack.com/api/gmail/watch/setup`,
          quickAction: "gmail_watch_expiring",
          metadata: JSON.stringify({ expiresAt, hoursRemaining }),
        } as any);
        const { broadcastOpsUpdate } = await import("./sseBroadcast");
        broadcastOpsUpdate("new_message", { channel: "command" });
      }
    }

    console.log(
      `[GmailHealthCheck] ok | account: ${emailAddress} | watch expires: ${expiresAt} | hours remaining: ${hoursRemaining}`
    );
    await recordHeartbeat(
      "gmail-health-check",
      `ok: authenticated as ${emailAddress}, watch expires ${expiresAt} (${hoursRemaining}h remaining)`,
      false
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[GmailHealthCheck] Unexpected error — ${msg}`);
    await recordHeartbeat("gmail-health-check", `error: ${msg}`, false);
  }
}

// ── Unanswered message alarm ──────────────────────────────────────────────────
/**
 * Every 5 minutes:
 *  1. Finds sessions where the last message is from a customer AND it's been
 *     >= 30 minutes with no outbound reply.
 *  2. Upserts one alarm card per session into opsChatMessages.
 *     - activeDedupKey = "unanswered_alarm:<sessionId>" ensures one active card.
 *     - lastActivityAt is only bumped when the card is first created OR when
 *       the alarm crosses a new escalation threshold (45m, 60m, 90m).
 *  3. Auto-resolves (sets cardStatus="dismissed", clears activeDedupKey) for
 *     any alarm cards whose session now has lastMessageRole != "user" or is
 *     csResolvedAt IS NOT NULL (meaning an outbound was sent or session closed).
 *
 * No AI. No schema migration. No manual dismiss in v1.
 */

const ALARM_THRESHOLDS_MS = [
  30 * 60 * 1000,   // 30 min  — first alarm
  45 * 60 * 1000,   // 45 min  — escalation 1
  60 * 60 * 1000,   // 60 min  — escalation 2
  90 * 60 * 1000,   // 90 min  — escalation 3
];

function alarmThresholdIndex(ageMs: number): number {
  let idx = -1;
  for (let i = 0; i < ALARM_THRESHOLDS_MS.length; i++) {
    if (ageMs >= ALARM_THRESHOLDS_MS[i]) idx = i;
  }
  return idx;
}

function alarmBody(leadName: string | null, preview: string | null, ageMs: number): string {
  const m = Math.floor(ageMs / 60000);
  let label: string;
  if (m >= 90) {
    const h = Math.floor(m / 60);
    const rm = m % 60;
    label = `🚨🚨 OVERDUE — ${h}h${rm > 0 ? ` ${rm}m` : ""}`;
  } else if (m >= 60) {
    label = `🔴 UNANSWERED — ${m} MIN`;
  } else if (m >= 45) {
    label = `🔴 UNANSWERED — ${m} MIN`;
  } else {
    label = `🚨 UNANSWERED — ${m} MIN`;
  }
  const name = leadName || "Unknown";
  const msg = preview ? `"${preview.slice(0, 100)}"` : "(no preview)";
  return `${label}\n${name}\n${msg}`;
}

/**
 * Our own sending line (owner, 2026-12-19). Its texts to the office line are LeadFlow's automatic notices ("New booking: …"),
 * which already show as cards the moment they happen, so they never raise an unanswered alarm 30 minutes later. The same
 * line is already ignored by the AI drafts (madisonSmsAgent.ts) and Instinct (instinct/claudeCustomerSms.ts).
 */
const ALARM_IGNORED_LINES = new Set(["7259009272"]);

/** Whether texts from this number never raise the unanswered alarm (our own automatic notices). */
export function alarmIgnoresPhone(phone: string | null | undefined): boolean {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return ALARM_IGNORED_LINES.has(digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits);
}

/**
 * The unanswered-text alarm is turned off (owner, 2026-12-19: "turn off the unanswered text notification altogether").
 * The job still runs on its schedule, but only to clear the alarms already showing: no new alarm cards, and no Madison
 * card is raised or bumped for waiting. Set back to true to turn the alarm on again.
 */
export const UNANSWERED_ALARM_ON = false;

export async function runUnansweredAlarmCron(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const now = Date.now();
  const THIRTY_MIN_MS = 30 * 60 * 1000;
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

  // ── Step 1: Find sessions that need an alarm ──────────────────────────────
  const unansweredRows = !UNANSWERED_ALARM_ON ? [] : await db
    .select({
      id: conversationSessions.id,
      leadName: conversationSessions.leadName,
      leadPhone: conversationSessions.leadPhone,
      lastCustomerMessageTs: conversationSessions.lastCustomerMessageTs,
      lastMessageText: conversationSessions.lastMessageText,
    })
    .from(conversationSessions)
    .where(
      and(
        eq(conversationSessions.lastMessageRole, "user"),
        isNull(conversationSessions.csResolvedAt),
        lte(conversationSessions.lastCustomerMessageTs, now - THIRTY_MIN_MS),
        gte(conversationSessions.lastCustomerMessageTs, now - THIRTY_DAYS_MS),
      )
    );
  // Our own automatic notices are not unanswered customers; an alarm already open for one is dismissed below.
  const unanswered = unansweredRows.filter(s => !alarmIgnoresPhone(s.leadPhone));

  const unansweredSessionIds = new Set(unanswered.map(s => s.id));

  // ── Step 2: Clear unanswered metadata from Madison cards that are now answered ──
  // Find all active madison_sms_draft cards that have unansweredSince in metadata
  const escalatedCards = await db
    .select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata, sessionId: opsChatMessages.sessionId })
    .from(opsChatMessages)
    .where(
      and(
        eq(opsChatMessages.quickAction as any, "madison_sms_draft"),
        eq(opsChatMessages.cardStatus, "active"),
        sql`JSON_EXTRACT(${opsChatMessages.metadata}, '$.unansweredSince') IS NOT NULL`,
      )
    );

  for (const card of escalatedCards) {
    const sid = card.sessionId;
    if (!sid || !unansweredSessionIds.has(sid)) {
      // Session is now answered — strip unanswered metadata
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(card.metadata ?? "{}"); } catch { /* ignore */ }
      delete meta.unansweredSince;
      delete meta.unansweredMinutes;
      delete meta.thresholdIndex;
      await db
        .update(opsChatMessages)
        .set({ metadata: JSON.stringify(meta) })
        .where(eq(opsChatMessages.id, card.id));
    }
  }

  // Also auto-dismiss legacy unanswered_alarm cards for sessions that are now answered
  const legacyAlarms = await db
    .select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata })
    .from(opsChatMessages)
    .where(
      and(
        eq(opsChatMessages.quickAction as any, "unanswered_alarm"),
        eq(opsChatMessages.cardStatus, "active"),
      )
    );
  for (const alarm of legacyAlarms) {
    let meta: { sessionId?: number } = {};
    try { meta = JSON.parse(alarm.metadata ?? "{}"); } catch { /* ignore */ }
    if (!meta.sessionId || !unansweredSessionIds.has(meta.sessionId)) {
      await db.update(opsChatMessages).set({ cardStatus: "dismissed", activeDedupKey: null }).where(eq(opsChatMessages.id, alarm.id));
    }
  }

  // ── Step 3: Escalate unanswered sessions ──────────────────────────────────
  let escalated = 0;
  let fallback = 0;

  for (const session of unanswered) {
    const ageMs = now - (session.lastCustomerMessageTs ?? 0);
    const thresholdIdx = alarmThresholdIndex(ageMs);
    if (thresholdIdx < 0) continue;

    const unansweredMinutes = Math.floor(ageMs / 60000);
    const unansweredSince = session.lastCustomerMessageTs ?? now;

    // ── Path A: Find active madison_sms_draft card for this session ──────────
    // Match by sessionId (new cards) OR activeDedupKey (older cards where sessionId was not populated)
    const madisonDedupKey = `madison_sms_draft:${session.id}`;
    const [madisonCard] = await db
      .select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata, lastActivityAt: opsChatMessages.lastActivityAt })
      .from(opsChatMessages)
      .where(
        and(
          eq(opsChatMessages.quickAction as any, "madison_sms_draft"),
          eq(opsChatMessages.cardStatus, "active"),
          or(
            eq(opsChatMessages.sessionId, session.id),
            eq(opsChatMessages.activeDedupKey, madisonDedupKey),
          ),
        )
      )
      .limit(1);

    if (madisonCard) {
      // Escalate: add/update unanswered metadata and bump lastActivityAt if threshold crossed
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(madisonCard.metadata ?? "{}"); } catch { /* ignore */ }
      const prevThreshold = typeof meta.thresholdIndex === "number" ? meta.thresholdIndex : -1;
      meta.unansweredSince = unansweredSince;
      meta.unansweredMinutes = unansweredMinutes;
      meta.thresholdIndex = thresholdIdx;
      const shouldBump = thresholdIdx > prevThreshold;
      await db
        .update(opsChatMessages)
        .set({
          metadata: JSON.stringify(meta),
          ...(shouldBump ? { lastActivityAt: now } : {}),
        })
        .where(eq(opsChatMessages.id, madisonCard.id));
      escalated++;
      continue;
    }

    // ── Path B: No active card — check if a DRAFT_READY draft exists ─────────
    const [draftReady] = await db
      .select({ id: madisonSmsDrafts.id, sessionId: madisonSmsDrafts.sessionId })
      .from(madisonSmsDrafts)
      .where(
        and(
          eq(madisonSmsDrafts.sessionId, session.id),
          eq(madisonSmsDrafts.status, "DRAFT_READY"),
        )
      )
      .orderBy(desc(madisonSmsDrafts.createdAt))
      .limit(1);

    if (draftReady) {
      // Resurface the Madison card from the existing draft
      const { postDraftCardForAlarm } = await import("./madisonSmsAgent");
      try {
        await postDraftCardForAlarm(draftReady.id, unansweredSince, unansweredMinutes, thresholdIdx);
        escalated++;
        continue;
      } catch (err) {
        console.error("[UnansweredAlarm] postDraftCardForAlarm failed:", err);
        // fall through to Path C
      }
    }

    // ── Path C: Fallback — create legacy unanswered_alarm card ───────────────
    // Skip if agent already marked this exact inbound message as "no reply needed".
    // Suppression is scoped to (sessionId, lastCustomerMessageTs) — a new customer
    // message produces a different lastCustomerMessageTs and gets a fresh alarm.
    const [alreadyDismissed] = await db
      .select({ id: opsChatMessages.id })
      .from(opsChatMessages)
      .where(and(
        eq(opsChatMessages.quickAction as any, "unanswered_alarm"),
        eq(opsChatMessages.cardStatus as any, "dismissed"),
        sql`JSON_EXTRACT(${opsChatMessages.metadata}, '$.sessionId') = ${session.id}`,
        sql`JSON_EXTRACT(${opsChatMessages.metadata}, '$.lastCustomerMessageTs') = ${session.lastCustomerMessageTs}`,
        sql`JSON_UNQUOTE(JSON_EXTRACT(${opsChatMessages.metadata}, '$.handledReason')) = 'no_reply_needed'`,
      ))
      .limit(1);
    if (alreadyDismissed) {
      console.log(`[UnansweredAlarm] Skipping Path C for session ${session.id} — already dismissed as no_reply_needed`);
      continue;
    }
    const dedupKey = `unanswered_alarm:${session.id}:${session.lastCustomerMessageTs ?? 0}`;
    const body = alarmBody(session.leadName ?? null, session.lastMessageText ?? null, ageMs);
    const metadataJson = JSON.stringify({
      sessionId: session.id,
      leadName: session.leadName ?? null,
      leadPhone: session.leadPhone ?? null,
      lastMessagePreview: (session.lastMessageText ?? "").slice(0, 120),
      lastCustomerMessageTs: session.lastCustomerMessageTs,
      thresholdIndex: thresholdIdx,
    });
    await db
      .insert(opsChatMessages)
      .values({
        channel: "command",
        authorName: "System",
        authorRole: "system",
        body,
        quickAction: "unanswered_alarm" as any,
        metadata: metadataJson,
        sessionId: session.id,
        lastActivityAt: now,
        cardStatus: "active",
        activeDedupKey: dedupKey,
      } as any)
      .onDuplicateKeyUpdate({
        set: { body, metadata: metadataJson, cardStatus: "active", activeDedupKey: dedupKey, lastActivityAt: now },
      });
    fallback++;
  }

  if (escalated > 0 || fallback > 0) {
    const { broadcastOpsUpdate } = await import("./sseBroadcast");
    broadcastOpsUpdate("new_message", { channel: "command" });
  }
  console.log(`[UnansweredAlarm] unanswered: ${unanswered.length}, escalated: ${escalated}, fallback: ${fallback}`);
  await recordHeartbeat(
    "unanswered-alarm",
    `unanswered: ${unanswered.length}, escalated: ${escalated}, fallback: ${fallback}`,
    escalated > 0 || fallback > 0
  );
}


// ── Outbound sync reconciliation ─────────────────────────────────────────────
/**
 * runOutboundSyncReconciliation
 *
 * Every 2 minutes: for all sessions that currently look unanswered
 * (lastMessageRole = 'user', csResolvedAt IS NULL, recent enough to matter),
 * call syncAllOutboundMessages to check whether an agent replied directly in
 * OpenPhone/Quo. If new outbound messages are found, syncAllOutboundMessages
 * will call handleSyncedOutboundReply which persists the session summary,
 * dismisses Madison/alarm cards, and broadcasts Command Chat refresh.
 *
 * This makes LeadFlow eventually consistent with OpenPhone within ~2 minutes
 * even when the customer never sends another message.
 *
 * Overlap guard: in-memory boolean. Safe for 1 Railway replica.
 * If replicas are ever scaled to N > 1, replace with a DB advisory lock.
 */
let _outboundSyncRunning = false;

export async function runOutboundSyncReconciliation(): Promise<void> {
  if (_outboundSyncRunning) {
    console.log("[OutboundSync] Previous run still active — skipping this tick");
    return;
  }
  _outboundSyncRunning = true;
  const t0 = Date.now();
  let sessionsChecked = 0;
  let sessionsWithNewOutbound = 0;
  let outboundMessagesAdded = 0;
  let cardsCleared = 0;
  let errors = 0;

  try {
    const db = await getDb();
    if (!db) return;

    const now = Date.now();
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

    // Query only sessions that currently look unanswered — keeps the set small.
    // No minimum age cutoff: an agent may reply in Quo within minutes of the
    // customer texting, and we want LeadFlow to know within the next 2-min tick.
    const unanswered = await db
      .select({
        id: conversationSessions.id,
        leadPhone: conversationSessions.leadPhone,
      })
      .from(conversationSessions)
      .where(
        and(
          eq(conversationSessions.lastMessageRole, "user"),
          isNull(conversationSessions.csResolvedAt),
          gte(conversationSessions.lastCustomerMessageTs, now - THIRTY_DAYS_MS),
        )
      )
      .limit(50); // safety cap — should be well under 50 in normal operation

    sessionsChecked = unanswered.length;

    // Import syncAllOutboundMessages lazily to avoid circular dependency
    const { syncAllOutboundMessages } = await import("./webhooks");

    for (const session of unanswered) {
      if (!session.leadPhone) continue;
      try {
        const result = await syncAllOutboundMessages(session.leadPhone, session.id);
        if (result && result.added > 0) {
          sessionsWithNewOutbound++;
          outboundMessagesAdded += result.added;
          if (result.newestOutboundTs !== null) cardsCleared++;
        }
      } catch (err) {
        errors++;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[OutboundSync] Error for session ${session.id} (${session.leadPhone}): ${msg}`);
      }
    }
  } finally {
    _outboundSyncRunning = false;
  }

  const durationMs = Date.now() - t0;
  const summary = `checked: ${sessionsChecked}, withNewOutbound: ${sessionsWithNewOutbound}, msgAdded: ${outboundMessagesAdded}, cardsCleared: ${cardsCleared}, errors: ${errors}, duration: ${durationMs}ms`;

  if (sessionsWithNewOutbound > 0 || errors > 0) {
    console.log(`[OutboundSync] ${summary}`);
  }

  await recordHeartbeat(
    "outbound-sync-reconciliation",
    summary,
    sessionsWithNewOutbound > 0,
  );
}
