/**
 * Follow-ups in conversations (owner-approved 2026-12-13): the job. Rules in conversationFollowUps.ts, the AI writer and
 * its code checks in conversationFollowUpWriter.ts.
 *
 * Runs every 5 minutes from internalCron.ts and does nothing unless the owner switched it on in Settings → General:
 *   off     – nothing at all (the default)
 *   preview – the AI writes each follow-up but nothing is sent and no staff task is created; the Settings box shows each
 *             would-be text (or decision) with the AI's reason
 *   on      – texts are sent from the main lead line; "needs a person" creates the lead's follow-up for staff now.
 *             With test numbers listed, only those numbers get real texts / tasks; the others are kept as "held"/preview.
 * Only silences that started after the switch was last set to preview/on are followed up, so turning it on never texts
 * old conversations. Each follow-up is claimed with a unique row BEFORE the AI is asked, and nothing is ever retried,
 * so no customer gets the same follow-up twice (even with two servers or overlapping runs).
 *
 * The rows go in the existing lead_followup_texts table (no new table or column): step c1–c3, planStartMs = when the
 * silence started, variant = where the conversation stopped (before/price/link), body = the text, error = the AI's short
 * reason (or the send error).
 */
import { sql } from "drizzle-orm";
import { findUnlistedLeads, leadPhoneKey, type LeadSessionFacts } from "./leadCallStore";
import { readBookedSince } from "./bookedSince";
import { isTextableLeadPhone, leadFirstName, parseMode, parseTestPhones, type FollowUpTextMode } from "./leadFollowUpTexts";
import { INSTINCT_FOLLOW_UP_BY, listOpenLeadFollowUps, setLeadFollowUp } from "./leadFollowUpStore";
import { threadMessages, type ThreadMessage } from "./conversationThread";
import { decideNudge, NUDGE_STEPS, type NudgeRow, type NudgeStage, type NudgeStatus, type NudgeStep } from "./conversationFollowUps";
import { writeNudge, type NudgeRunner } from "./conversationFollowUpWriter";
import { FOLLOW_UP_SENDER_NAME } from "./leadFollowUpTextJob";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const affected = (result: any): number => Number((Array.isArray(result) ? result[0]?.affectedRows : result?.affectedRows) ?? 0);
const phoneVariants = (keys: string[]) => Array.from(new Set(keys.flatMap(key => [`+1${key}`, key, `1${key}`])));
const DAY = 86_400_000;
/** Leads that arrived in the last 30 days (the silence rules then decide). */
export const LEAD_LOOKBACK_MS = 30 * DAY;
/** Messages from just before the lead arrived still belong to it (clock differences). */
export const BEFORE_LEAD_MS = 10 * 60_000;
/** At most this many AI follow-ups are written per run (spreads the work; the rest are picked up 5 minutes later). */
export const MAX_WRITES_PER_RUN = 10;

export const NUDGE_MODE_SETTING = "conversationFollowUpsMode";
export const NUDGE_SINCE_SETTING = "conversationFollowUpsSince";
export const NUDGE_TEST_PHONES_SETTING = "conversationFollowUpsTestPhones";
const STAGE_CODE: Record<NudgeStage, string> = { before_price: "before", after_price: "price", after_link: "link" };

// ─── Settings ────────────────────────────────────────────────────────────────────

export interface NudgeSettings { mode: FollowUpTextMode; sinceMs: number | null; testPhones: string[] }

export async function readNudgeSettings(db: Executor): Promise<NudgeSettings> {
  const rows = rowsOf(await db.execute(sql`SELECT \`key\`, value FROM app_settings
    WHERE \`key\` IN (${NUDGE_MODE_SETTING}, ${NUDGE_SINCE_SETTING}, ${NUDGE_TEST_PHONES_SETTING})`));
  const value = (key: string) => rows.find(row => row.key === key)?.value ?? null;
  return { mode: parseMode(value(NUDGE_MODE_SETTING)), sinceMs: num(value(NUDGE_SINCE_SETTING)), testPhones: parseTestPhones(value(NUDGE_TEST_PHONES_SETTING)) };
}

async function writeSetting(db: Executor, key: string, value: string, label: string): Promise<void> {
  await db.execute(sql`INSERT INTO app_settings (\`key\`, value, label, description, fieldType)
    VALUES (${key}, ${value}, ${label}, ${"Follow-ups in conversations (Settings → General)."}, ${"text"})
    ON DUPLICATE KEY UPDATE value = VALUES(value)`);
}

/** Switching to preview or on (from any other mode) restarts the clock: only silences from now on get follow-ups. */
export async function saveNudgeSettings(db: Executor, input: { mode: FollowUpTextMode; testPhones: string }, now = Date.now()): Promise<NudgeSettings> {
  const current = await readNudgeSettings(db);
  const testPhones = parseTestPhones(input.testPhones);
  if (input.mode !== current.mode) {
    if (input.mode !== "off") await writeSetting(db, NUDGE_SINCE_SETTING, String(now), "Conversation follow-ups: silences from");
    await writeSetting(db, NUDGE_MODE_SETTING, input.mode, "Conversation follow-ups: mode");
  }
  await writeSetting(db, NUDGE_TEST_PHONES_SETTING, testPhones.join(", "), "Conversation follow-ups: test numbers");
  return readNudgeSettings(db);
}

// ─── Reading what the rules need ────────────────────────────────────────────────

export interface PhoneFacts { isBooked: boolean; isLost: boolean; optedOut: boolean; histories: unknown[] }

/** Also read by the follow-ups card (./followUpBoard), which only reads. */
export async function readPhoneFacts(db: Executor, leads: Array<LeadSessionFacts & { createdAtMs: number }>, activeSinceMs: number): Promise<Map<string, PhoneFacts>> {
  const keys = leads.map(lead => leadPhoneKey(lead.leadPhone)!);
  const facts = new Map<string, PhoneFacts>(keys.map(key => [key, { isBooked: false, isLost: false, optedOut: false, histories: [] }]));
  if (!keys.length) return facts;
  const variants = phoneVariants(keys).map(p => sql`${p}`);
  // Only phones with a conversation that changed since the switch can have a silence that started after it.
  const changed = rowsOf(await db.execute(sql`SELECT DISTINCT leadPhone FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND updatedAt >= ${new Date(activeSinceMs)} LIMIT 1000`));
  const active = Array.from(new Set(changed.map(row => leadPhoneKey(row.leadPhone)).filter((key): key is string => key !== null && facts.has(key))));
  if (!active.length) return facts;
  const activeVariants = phoneVariants(active).map(p => sql`${p}`);
  // All of their conversations since the lead arrived (the lead's and the inbox copy), so the AI sees the whole thread.
  const oldestLead = Math.min(...leads.filter(lead => active.includes(leadPhoneKey(lead.leadPhone)!)).map(lead => lead.createdAtMs));
  const sessions = rowsOf(await db.execute(sql`SELECT leadPhone, isBooked, smsOptOut, stage, messageHistory
    FROM conversation_sessions WHERE leadPhone IN (${sql.join(activeVariants, sql`, `)}) AND updatedAt >= ${new Date(oldestLead - DAY)}
    ORDER BY updatedAt DESC LIMIT 600`));
  for (const row of sessions) {
    const entry = facts.get(leadPhoneKey(row.leadPhone) ?? "");
    if (!entry) continue;
    if (Number(row.isBooked) === 1) entry.isBooked = true;
    if (Number(row.smsOptOut) === 1) entry.optedOut = true;
    if (row.stage === "LOST" || row.stage === "NOT_INTERESTED") entry.isLost = true;
    entry.histories.push(row.messageHistory);
  }
  const optOuts = rowsOf(await db.execute(sql`SELECT phone FROM sms_opt_outs WHERE phone IN (${sql.join(activeVariants, sql`, `)})`));
  for (const row of optOuts) { const entry = facts.get(leadPhoneKey(row.phone) ?? ""); if (entry) entry.optedOut = true; }
  const bookings = rowsOf(await db.execute(sql`SELECT customerPhone FROM bookings
    WHERE customerPhone IN (${sql.join(activeVariants, sql`, `)}) AND createdAt >= ${new Date(oldestLead - DAY)} AND status NOT IN ('cancelled', 'canceled')`));
  for (const row of bookings) { const entry = facts.get(leadPhoneKey(row.customerPhone) ?? ""); if (entry) entry.isBooked = true; }
  // Also booked in Launch27, on the schedule or in the booking records (owner, 2026-12-25).
  for (const key of Array.from(await readBookedSince(db, active, oldestLead - DAY))) { const entry = facts.get(key); if (entry) entry.isBooked = true; }
  return facts;
}

export interface StoredRow extends NudgeRow { leadPhone: string; body: string | null }

export async function readRows(db: Executor, keys: string[]): Promise<StoredRow[]> {
  if (!keys.length) return [];
  return rowsOf(await db.execute(sql`SELECT leadPhone, planStartMs, step, status, reason, body, COALESCE(sentAtMs, createdAtMs) AS at
    FROM lead_followup_texts WHERE leadPhone IN (${sql.join(keys.map(p => sql`${p}`), sql`, `)})`))
    .map(row => ({ leadPhone: String(row.leadPhone), planStartMs: Number(row.planStartMs), step: String(row.step), status: String(row.status),
      reason: row.reason ?? null, body: row.body ?? null, at: Number(row.at) }));
}

// ─── The run ────────────────────────────────────────────────────────────────────

export interface NudgeDeps {
  /** Claude: writes the follow-up (runInitialLeadDraft in production). */
  writer: NudgeRunner;
  sendSms(input: { to: string; content: string }): Promise<{ success: boolean; messageId?: string; error?: string }>;
  appendToConversation(input: { phone: string; name: string | null; message: string; sentAtMs: number; messageId?: string }): Promise<void>;
  /** Instinct is paused for the phone (a staff text in the last 15 minutes, or Pause AI). */
  isPaused(phone: string): Promise<boolean>;
}

export interface NudgeRunSummary {
  mode: FollowUpTextMode; leads: number; written: number; sent: number; previewed: number; held: number; toStaff: number;
  stopped: number; waiting: number; skipped: number; failed: number; lostClaims: number;
}

async function claimRow(db: Executor, row: { leadPhone: string; sessionId: number; planStartMs: number; step: NudgeStep; stage: NudgeStage; status: NudgeStatus; reason: string | null; dueAtMs: number }, now: number): Promise<boolean> {
  const result = await db.execute(sql`INSERT IGNORE INTO lead_followup_texts
    (leadPhone, sessionId, planStartMs, step, variant, status, reason, body, dueAtMs, createdAtMs, updatedAtMs)
    VALUES (${row.leadPhone}, ${row.sessionId}, ${row.planStartMs}, ${row.step}, ${STAGE_CODE[row.stage]}, ${row.status}, ${row.reason}, ${null}, ${row.dueAtMs}, ${now}, ${now})`);
  return affected(result) === 1;
}

async function finishRow(db: Executor, key: { leadPhone: string; planStartMs: number; step: NudgeStep }, update: { status: NudgeStatus; reason: string | null; body: string | null; note: string | null; sentAtMs: number | null; messageId: string | null }, now: number): Promise<void> {
  await db.execute(sql`UPDATE lead_followup_texts SET status = ${update.status}, reason = ${update.reason}, body = ${update.body ? update.body.slice(0, 640) : null},
      error = ${update.note ? update.note.slice(0, 255) : null}, sentAtMs = ${update.sentAtMs}, quoMessageId = ${update.messageId}, updatedAtMs = ${Math.max(now, Date.now())}
    WHERE leadPhone = ${key.leadPhone} AND planStartMs = ${key.planStartMs} AND step = ${key.step}`);
}

async function optedOutNow(db: Executor, key: string): Promise<boolean> {
  const variants = phoneVariants([key]).map(p => sql`${p}`);
  if (rowsOf(await db.execute(sql`SELECT 1 AS x FROM sms_opt_outs WHERE phone IN (${sql.join(variants, sql`, `)}) LIMIT 1`)).length) return true;
  return rowsOf(await db.execute(sql`SELECT 1 AS x FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND smsOptOut = 1 LIMIT 1`)).length > 0;
}

function leadDetails(lead: LeadSessionFacts): string | null {
  const parts = [lead.leadSource ? `came from ${lead.leadSource}` : null, lead.serviceType, lead.bedrooms ? `${lead.bedrooms} bed` : null, lead.bathrooms ? `${lead.bathrooms} bath` : null, lead.city ? `city ${lead.city}` : null];
  const text = parts.filter(Boolean).join(", ");
  return text ? text.slice(0, 200) : null;
}

let running = false;

export async function runConversationFollowUps(db: Executor, deps: NudgeDeps, now = Date.now()): Promise<NudgeRunSummary> {
  const settings = await readNudgeSettings(db);
  const summary: NudgeRunSummary = { mode: settings.mode, leads: 0, written: 0, sent: 0, previewed: 0, held: 0, toStaff: 0, stopped: 0, waiting: 0, skipped: 0, failed: 0, lostClaims: 0 };
  if (settings.mode === "off" || settings.sinceMs === null || running) return summary;
  running = true;
  try {
    const sinceMs = settings.sinceMs;
    const leads = (await findUnlistedLeads(db, { sinceMs: now - LEAD_LOOKBACK_MS, excludeSessionIds: [], excludePhones: [], limit: 300 }))
      .filter((lead): lead is LeadSessionFacts & { createdAtMs: number } => lead.createdAtMs !== null)
      .filter(lead => isTextableLeadPhone(lead.leadPhone) && !lead.isBooked && !lead.optedOut);
    summary.leads = leads.length;
    if (!leads.length) return summary;
    const facts = await readPhoneFacts(db, leads, sinceMs);
    const active = leads.filter(lead => facts.get(leadPhoneKey(lead.leadPhone)!)!.histories.length > 0);
    if (!active.length) return summary;
    const keys = active.map(lead => leadPhoneKey(lead.leadPhone)!);
    const rows = await readRows(db, keys);
    const followUps = await listOpenLeadFollowUps(db, { phones: keys, sessionIds: active.map(lead => lead.id) }, now);

    for (const lead of active) {
      if (summary.written >= MAX_WRITES_PER_RUN) break;
      const key = leadPhoneKey(lead.leadPhone)!;
      const phoneFacts = facts.get(key)!;
      const messages: ThreadMessage[] = threadMessages(phoneFacts.histories).filter(m => m.atMs >= lead.createdAtMs - BEFORE_LEAD_MS);
      const phoneRows = rows.filter(row => row.leadPhone === key);
      const openFollowUp = followUps.some(item => item.leadPhone === key || item.sessionId === lead.id);
      const baseFacts = {
        messages, isBooked: phoneFacts.isBooked, isLost: phoneFacts.isLost || !!lead.lostReason || lead.stage === "LOST" || lead.stage === "NOT_INTERESTED",
        optedOut: phoneFacts.optedOut, openFollowUp, rows: phoneRows, sinceMs,
      };
      let decision = decideNudge({ ...baseFacts, paused: false }, now);
      if (decision.action === "write" && await deps.isPaused(`+1${key}`)) decision = decideNudge({ ...baseFacts, paused: true }, now);
      if (decision.action === "none" || decision.action === "wait") continue;
      const rowKey = { leadPhone: key, planStartMs: decision.anchorMs, step: decision.step };
      const base = { ...rowKey, sessionId: lead.id, stage: decision.stage, dueAtMs: decision.dueAtMs };
      if (decision.action === "skip") {
        if (await claimRow(db, { ...base, status: "skipped", reason: decision.reason }, now)) summary.skipped += 1;
        else summary.lostClaims += 1;
        continue;
      }

      // Claim first, then ask the AI: a second server or an overlapping run can never write or send the same follow-up.
      if (!(await claimRow(db, { ...base, status: "sending", reason: null }, now))) { summary.lostClaims += 1; continue; }
      summary.written += 1;
      const live = settings.mode === "on" && (!settings.testPhones.length || settings.testPhones.includes(key));
      const earlierFollowUps = phoneRows.filter(row => row.planStartMs === decision.anchorMs && row.body && (row.status === "preview" || row.status === "held")).map(row => row.body!);
      let result;
      try {
        result = await writeNudge({ firstName: leadFirstName(lead.leadName), step: decision.step, stage: decision.stage, messages, earlierFollowUps, leadDetails: leadDetails(lead), now, checkIn: decision.checkIn }, deps.writer);
      } catch (error) {
        await finishRow(db, rowKey, { status: "failed", reason: "ai_error", body: null, note: error instanceof Error ? error.message : String(error), sentAtMs: null, messageId: null }, now);
        summary.failed += 1;
        continue;
      }
      const note = result.reason || null;
      if (result.kind === "unusable") {
        await finishRow(db, rowKey, { status: "failed", reason: "ai_unusable", body: null, note, sentAtMs: null, messageId: null }, now);
        summary.failed += 1;
        continue;
      }
      if (result.kind === "staff") {
        if (live) {
          try {
            await setLeadFollowUp(db, { phone: key, sessionId: lead.id, dueAtMs: now, reason: `Follow up by hand: ${note ?? "we promised to get back to them"}`.slice(0, 120), byName: INSTINCT_FOLLOW_UP_BY, byAgentId: null }, now);
          } catch (error) {
            await finishRow(db, rowKey, { status: "failed", reason: "staff_task_failed", body: null, note: error instanceof Error ? error.message : String(error), sentAtMs: null, messageId: null }, now);
            summary.failed += 1;
            continue;
          }
        }
        await finishRow(db, rowKey, { status: live ? "staff" : "preview_staff", reason: "needs_staff", body: null, note, sentAtMs: null, messageId: null }, now);
        summary.toStaff += 1;
        continue;
      }
      if (result.kind === "leave_alone") {
        await finishRow(db, rowKey, { status: live ? "waiting" : "preview_wait", reason: "customer_will_reach_out", body: null, note, sentAtMs: null, messageId: null }, now);
        summary.waiting += 1;
        continue;
      }
      if (result.kind === "skip") {
        await finishRow(db, rowKey, { status: live ? "stopped" : "preview_stop", reason: "not_needed", body: null, note, sentAtMs: null, messageId: null }, now);
        summary.stopped += 1;
        continue;
      }
      if (result.kind !== "send") continue;
      if (!live) {
        const status: NudgeStatus = settings.mode === "preview" ? "preview" : "held";
        await finishRow(db, rowKey, { status, reason: status === "preview" ? "preview_mode" : "not_a_test_number", body: result.text, note, sentAtMs: null, messageId: null }, now);
        if (status === "preview") summary.previewed += 1; else summary.held += 1;
        continue;
      }
      // A last look right before sending: an opt-out or a pause that arrived while the AI was writing stops the text.
      if (await optedOutNow(db, key)) {
        await finishRow(db, rowKey, { status: "skipped", reason: "opted_out", body: result.text, note, sentAtMs: null, messageId: null }, now);
        summary.skipped += 1;
        continue;
      }
      if (await deps.isPaused(`+1${key}`)) {
        await finishRow(db, rowKey, { status: "skipped", reason: "paused", body: result.text, note, sentAtMs: null, messageId: null }, now);
        summary.skipped += 1;
        continue;
      }
      let sent: { success: boolean; messageId?: string; error?: string };
      try { sent = await deps.sendSms({ to: `+1${key}`, content: result.text }); }
      catch (error) { sent = { success: false, error: error instanceof Error ? error.message : String(error) }; }
      const sentAtMs = Date.now();
      if (!sent.success) {
        await finishRow(db, rowKey, { status: "failed", reason: "send_failed", body: result.text, note: (sent.error ?? "unknown"), sentAtMs: null, messageId: null }, now);
        summary.failed += 1;
        continue;
      }
      await finishRow(db, rowKey, { status: "sent", reason: null, body: result.text, note, sentAtMs, messageId: sent.messageId ?? null }, now);
      summary.sent += 1;
      await deps.appendToConversation({ phone: `+1${key}`, name: lead.leadName, message: result.text, sentAtMs, messageId: sent.messageId }).catch(error => {
        console.error("[ConversationFollowUps] Sent, but could not add the text to the conversation:", error instanceof Error ? error.message : String(error));
      });
    }
    return summary;
  } finally {
    running = false;
  }
}

// ─── Reading the log (Settings box) ─────────────────────────────────────────────

export interface NudgeLogRow {
  leadPhone: string; sessionId: number | null; leadName: string | null; step: NudgeStep; stage: string | null; status: string; reason: string | null;
  body: string | null; note: string | null; dueAtMs: number | null; sentAtMs: number | null; createdAtMs: number;
}

export async function listRecentNudges(db: Executor, limit = 60): Promise<NudgeLogRow[]> {
  return rowsOf(await db.execute(sql`SELECT t.leadPhone, t.sessionId, t.step, t.variant, t.status, t.reason, t.body, t.error, t.dueAtMs, t.sentAtMs, t.createdAtMs,
      s.leadName
    FROM lead_followup_texts t LEFT JOIN conversation_sessions s ON s.id = t.sessionId
    WHERE t.step IN (${sql.join(NUDGE_STEPS.map(step => sql`${step}`), sql`, `)})
    ORDER BY t.createdAtMs DESC LIMIT ${Math.max(1, Math.min(200, limit))}`)).map(row => ({
    leadPhone: String(row.leadPhone), sessionId: num(row.sessionId), leadName: row.leadName ?? null, step: row.step as NudgeStep, stage: row.variant ?? null,
    status: String(row.status), reason: row.reason ?? null, body: row.body ?? null, note: row.error ?? null, dueAtMs: num(row.dueAtMs),
    sentAtMs: num(row.sentAtMs), createdAtMs: Number(row.createdAtMs),
  }));
}

// ─── Production connections (used by the 5-minute job and "Run now") ────────────

/** How long the AI may take for one answer before the follow-up is marked failed (never retried). */
const WRITER_TIMEOUT_MS = 60_000;

export async function productionNudgeDeps(db: Executor): Promise<NudgeDeps> {
  const [{ sendSms }, { appendCsOutboundMessage }, { runInitialLeadDraft }, { readInstinctPause }] = await Promise.all([
    import("../openphone"), import("../sms/appendCsOutboundMessage"), import("../instinct/claudeAgentClient"), import("../instinct/conversationPause"),
  ]);
  return {
    writer: async ({ systemPrompt, userPrompt, outputSchema }) =>
      (await runInitialLeadDraft({ systemPrompt, userPrompt, outputSchema, cacheTtl: "1h", signal: AbortSignal.timeout(WRITER_TIMEOUT_MS) })).finalSmsText,
    sendSms: ({ to, content }) => sendSms({ to, content }),
    appendToConversation: ({ phone, name, message, sentAtMs, messageId }) => appendCsOutboundMessage({
      db: db as any, recipientPhone: phone, recipientName: name ?? undefined, message, senderName: FOLLOW_UP_SENDER_NAME, sentAt: sentAtMs, openPhoneMessageId: messageId,
    }),
    // Unlike Instinct's replies, a follow-up waits when the pause can't be read (it is never urgent).
    isPaused: async phone => {
      try { return (await readInstinctPause(db, phone)).paused; }
      catch { return true; }
    },
  };
}
