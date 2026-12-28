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
 * Existing customers who asked to book a cleaning get the same follow-ups under their own switch (owner-approved 2026-12-27;
 * rules in customerBookingFollowUps.ts), and a "Waiting on customer" card when they still haven't answered after the last.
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
import { decideNudge, MAX_SILENCE_AGE_MS, NUDGE_STEPS, type NudgeDecision, type NudgeRow, type NudgeStage, type NudgeStatus } from "./conversationFollowUps";
import { CUSTOMER_STAGE_CODE, customerBookingSilence, WAITING_CARD_STEP, waitingCardBody, waitingCardDue } from "./customerBookingFollowUps";
import type { WaitingCardInput } from "./customerWaitingCard";
import { writeNudge, type NudgeRunner } from "./conversationFollowUpWriter";
import { FOLLOW_UP_SENDER_NAME } from "./leadFollowUpTextJob";
import { samePhone10 } from "./phone10";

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
/** Existing customers who asked to book (owner-approved 2026-12-27): their own switch, Off by default; same test numbers. */
export const CUSTOMER_MODE_SETTING = "customerFollowUpsMode";
export const CUSTOMER_SINCE_SETTING = "customerFollowUpsSince";
const STAGE_CODE: Record<NudgeStage, string> = { before_price: "before", after_price: "price", after_link: "link" };

// ─── Settings ────────────────────────────────────────────────────────────────────

export interface NudgeSettings { mode: FollowUpTextMode; sinceMs: number | null; testPhones: string[]; customerMode: FollowUpTextMode; customerSinceMs: number | null }

export async function readNudgeSettings(db: Executor): Promise<NudgeSettings> {
  const rows = rowsOf(await db.execute(sql`SELECT \`key\`, value FROM app_settings
    WHERE \`key\` IN (${NUDGE_MODE_SETTING}, ${NUDGE_SINCE_SETTING}, ${NUDGE_TEST_PHONES_SETTING}, ${CUSTOMER_MODE_SETTING}, ${CUSTOMER_SINCE_SETTING})`));
  const value = (key: string) => rows.find(row => row.key === key)?.value ?? null;
  return { mode: parseMode(value(NUDGE_MODE_SETTING)), sinceMs: num(value(NUDGE_SINCE_SETTING)), testPhones: parseTestPhones(value(NUDGE_TEST_PHONES_SETTING)),
    customerMode: parseMode(value(CUSTOMER_MODE_SETTING)), customerSinceMs: num(value(CUSTOMER_SINCE_SETTING)) };
}

async function writeSetting(db: Executor, key: string, value: string, label: string): Promise<void> {
  await db.execute(sql`INSERT INTO app_settings (\`key\`, value, label, description, fieldType)
    VALUES (${key}, ${value}, ${label}, ${"Follow-ups in conversations (Settings → General)."}, ${"text"})
    ON DUPLICATE KEY UPDATE value = VALUES(value)`);
}

/** Switching to preview or on (from any other mode) restarts the clock: only silences from now on get follow-ups. */
export async function saveNudgeSettings(db: Executor, input: { mode: FollowUpTextMode; testPhones: string; customerMode?: FollowUpTextMode }, now = Date.now()): Promise<NudgeSettings> {
  const current = await readNudgeSettings(db);
  const testPhones = parseTestPhones(input.testPhones);
  if (input.mode !== current.mode) {
    if (input.mode !== "off") await writeSetting(db, NUDGE_SINCE_SETTING, String(now), "Conversation follow-ups: silences from");
    await writeSetting(db, NUDGE_MODE_SETTING, input.mode, "Conversation follow-ups: mode");
  }
  if (input.customerMode !== undefined && input.customerMode !== current.customerMode) {
    if (input.customerMode !== "off") await writeSetting(db, CUSTOMER_SINCE_SETTING, String(now), "Customer booking follow-ups: silences from");
    await writeSetting(db, CUSTOMER_MODE_SETTING, input.customerMode, "Customer booking follow-ups: mode");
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
    WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants(keys))} AND updatedAt >= ${new Date(activeSinceMs)} LIMIT 1000`));
  const active = Array.from(new Set(changed.map(row => leadPhoneKey(row.leadPhone)).filter((key): key is string => key !== null && facts.has(key))));
  if (!active.length) return facts;
  const activeVariants = phoneVariants(active).map(p => sql`${p}`);
  // All of their conversations since the lead arrived (the lead's and the inbox copy), so the AI sees the whole thread.
  const oldestLead = Math.min(...leads.filter(lead => active.includes(leadPhoneKey(lead.leadPhone)!)).map(lead => lead.createdAtMs));
  const sessions = rowsOf(await db.execute(sql`SELECT leadPhone, isBooked, smsOptOut, stage, messageHistory
    FROM conversation_sessions WHERE leadPhone IN (${sql.join(activeVariants, sql`, `)}) AND ${samePhone10(phoneVariants(active))} AND updatedAt >= ${new Date(oldestLead - DAY)}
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
  // Booked since this lead arrived: LeadFlow bookings, the schedule (Launch27 or LeadFlow), the booking records and booked
  // conversations (owner, 2026-12-25; one check shared with the never-replied texts job and the Follow-ups card).
  const from = new Map(leads.filter(lead => active.includes(leadPhoneKey(lead.leadPhone)!)).map(lead => [leadPhoneKey(lead.leadPhone)!, lead.createdAtMs] as [string, number]));
  for (const key of Array.from(await readBookedSince(db, from))) { const entry = facts.get(key); if (entry) entry.isBooked = true; }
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
  /** Posts the "Waiting on customer" card (existing customers only; customerWaitingCard.ts in production). */
  postWaitingCard?(input: WaitingCardInput): Promise<void>;
}

export interface NudgeRunSummary {
  mode: FollowUpTextMode; leads: number; written: number; sent: number; previewed: number; held: number; toStaff: number;
  stopped: number; waiting: number; skipped: number; failed: number; lostClaims: number;
  /** Existing customers who asked to book (customerBookingFollowUps.ts): their switch, how many were looked at, cards. */
  customerMode: FollowUpTextMode; customers: number; cards: number;
}

async function claimRow(db: Executor, row: { leadPhone: string; sessionId: number; planStartMs: number; step: string; variant: string | null; status: NudgeStatus; reason: string | null; dueAtMs: number }, now: number): Promise<boolean> {
  const result = await db.execute(sql`INSERT IGNORE INTO lead_followup_texts
    (leadPhone, sessionId, planStartMs, step, variant, status, reason, body, dueAtMs, createdAtMs, updatedAtMs)
    VALUES (${row.leadPhone}, ${row.sessionId}, ${row.planStartMs}, ${row.step}, ${row.variant}, ${row.status}, ${row.reason}, ${null}, ${row.dueAtMs}, ${now}, ${now})`);
  return affected(result) === 1;
}

async function finishRow(db: Executor, key: { leadPhone: string; planStartMs: number; step: string }, update: { status: NudgeStatus; reason: string | null; body: string | null; note: string | null; sentAtMs: number | null; messageId: string | null }, now: number): Promise<void> {
  await db.execute(sql`UPDATE lead_followup_texts SET status = ${update.status}, reason = ${update.reason}, body = ${update.body ? update.body.slice(0, 640) : null},
      error = ${update.note ? update.note.slice(0, 255) : null}, sentAtMs = ${update.sentAtMs}, quoMessageId = ${update.messageId}, updatedAtMs = ${Math.max(now, Date.now())}
    WHERE leadPhone = ${key.leadPhone} AND planStartMs = ${key.planStartMs} AND step = ${key.step}`);
}

async function optedOutNow(db: Executor, key: string): Promise<boolean> {
  const variants = phoneVariants([key]).map(p => sql`${p}`);
  if (rowsOf(await db.execute(sql`SELECT 1 AS x FROM sms_opt_outs WHERE phone IN (${sql.join(variants, sql`, `)}) LIMIT 1`)).length) return true;
  return rowsOf(await db.execute(sql`SELECT 1 AS x FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants([key]))} AND smsOptOut = 1 LIMIT 1`)).length > 0;
}

function leadDetails(lead: LeadSessionFacts): string | null {
  const parts = [lead.leadSource ? `came from ${lead.leadSource}` : null, lead.serviceType, lead.bedrooms ? `${lead.bedrooms} bed` : null, lead.bathrooms ? `${lead.bathrooms} bath` : null, lead.city ? `city ${lead.city}` : null];
  const text = parts.filter(Boolean).join(", ");
  return text ? text.slice(0, 200) : null;
}

let running = false;

/** One phone that may get a follow-up: a new lead, or an existing customer who asked to book. */
interface Target {
  key: string; sessionId: number; name: string | null; details: string | null;
  /** Existing customers only: when they asked to book (for the card). */
  customer: { requestAtMs: number } | null;
}

/** Writes, checks and sends (or previews) one due follow-up. The same steps for leads and existing customers. */
async function followUpOne(db: Executor, deps: NudgeDeps, target: Target, decision: Extract<NudgeDecision, { action: "write" | "skip" }>, messages: ThreadMessage[], phoneRows: StoredRow[], live: boolean, mode: FollowUpTextMode, summary: NudgeRunSummary, now: number): Promise<void> {
  const key = target.key;
  const rowKey = { leadPhone: key, planStartMs: decision.anchorMs, step: decision.step };
  const base = { ...rowKey, sessionId: target.sessionId, variant: (target.customer ? CUSTOMER_STAGE_CODE : STAGE_CODE)[decision.stage], dueAtMs: decision.dueAtMs };
  if (decision.action === "skip") {
    if (await claimRow(db, { ...base, status: "skipped", reason: decision.reason }, now)) summary.skipped += 1;
    else summary.lostClaims += 1;
    return;
  }

  // Claim first, then ask the AI: a second server or an overlapping run can never write or send the same follow-up.
  if (!(await claimRow(db, { ...base, status: "sending", reason: null }, now))) { summary.lostClaims += 1; return; }
  summary.written += 1;
  const earlierFollowUps = phoneRows.filter(row => row.planStartMs === decision.anchorMs && row.body && (row.status === "preview" || row.status === "held")).map(row => row.body!);
  let result;
  try {
    result = await writeNudge({ firstName: leadFirstName(target.name), step: decision.step, stage: decision.stage, messages, earlierFollowUps, leadDetails: target.details, now, checkIn: decision.checkIn }, deps.writer);
  } catch (error) {
    await finishRow(db, rowKey, { status: "failed", reason: "ai_error", body: null, note: error instanceof Error ? error.message : String(error), sentAtMs: null, messageId: null }, now);
    summary.failed += 1;
    return;
  }
  const note = result.reason || null;
  if (result.kind === "unusable") {
    await finishRow(db, rowKey, { status: "failed", reason: "ai_unusable", body: null, note, sentAtMs: null, messageId: null }, now);
    summary.failed += 1;
    return;
  }
  if (result.kind === "staff") {
    if (live) {
      try {
        // A lead goes on the lead's follow-up list; an existing customer gets the "Waiting on customer" card now.
        if (target.customer) await postWaitingCardOnce(db, deps, target, decision.anchorMs, phoneRows, messages, note ?? "we promised to get back to them", now);
        else await setLeadFollowUp(db, { phone: key, sessionId: target.sessionId, dueAtMs: now, reason: `Follow up by hand: ${note ?? "we promised to get back to them"}`.slice(0, 120), byName: INSTINCT_FOLLOW_UP_BY, byAgentId: null }, now);
      } catch (error) {
        await finishRow(db, rowKey, { status: "failed", reason: "staff_task_failed", body: null, note: error instanceof Error ? error.message : String(error), sentAtMs: null, messageId: null }, now);
        summary.failed += 1;
        return;
      }
    }
    await finishRow(db, rowKey, { status: live ? "staff" : "preview_staff", reason: "needs_staff", body: null, note, sentAtMs: null, messageId: null }, now);
    summary.toStaff += 1;
    return;
  }
  if (result.kind === "leave_alone") {
    await finishRow(db, rowKey, { status: live ? "waiting" : "preview_wait", reason: "customer_will_reach_out", body: null, note, sentAtMs: null, messageId: null }, now);
    summary.waiting += 1;
    return;
  }
  if (result.kind === "skip") {
    await finishRow(db, rowKey, { status: live ? "stopped" : "preview_stop", reason: "not_needed", body: null, note, sentAtMs: null, messageId: null }, now);
    summary.stopped += 1;
    return;
  }
  if (result.kind !== "send") return;
  if (!live) {
    const status: NudgeStatus = mode === "preview" ? "preview" : "held";
    await finishRow(db, rowKey, { status, reason: status === "preview" ? "preview_mode" : "not_a_test_number", body: result.text, note, sentAtMs: null, messageId: null }, now);
    if (status === "preview") summary.previewed += 1; else summary.held += 1;
    return;
  }
  // A last look right before sending: an opt-out or a pause that arrived while the AI was writing stops the text.
  if (await optedOutNow(db, key)) {
    await finishRow(db, rowKey, { status: "skipped", reason: "opted_out", body: result.text, note, sentAtMs: null, messageId: null }, now);
    summary.skipped += 1;
    return;
  }
  if (await deps.isPaused(`+1${key}`)) {
    await finishRow(db, rowKey, { status: "skipped", reason: "paused", body: result.text, note, sentAtMs: null, messageId: null }, now);
    summary.skipped += 1;
    return;
  }
  let sent: { success: boolean; messageId?: string; error?: string };
  try { sent = await deps.sendSms({ to: `+1${key}`, content: result.text }); }
  catch (error) { sent = { success: false, error: error instanceof Error ? error.message : String(error) }; }
  const sentAtMs = Date.now();
  if (!sent.success) {
    await finishRow(db, rowKey, { status: "failed", reason: "send_failed", body: result.text, note: (sent.error ?? "unknown"), sentAtMs: null, messageId: null }, now);
    summary.failed += 1;
    return;
  }
  await finishRow(db, rowKey, { status: "sent", reason: null, body: result.text, note, sentAtMs, messageId: sent.messageId ?? null }, now);
  summary.sent += 1;
  await deps.appendToConversation({ phone: `+1${key}`, name: target.name, message: result.text, sentAtMs, messageId: sent.messageId }).catch(error => {
    console.error("[ConversationFollowUps] Sent, but could not add the text to the conversation:", error instanceof Error ? error.message : String(error));
  });
}

/** The "Waiting on customer" card, at most once per silence: claimed in lead_followup_texts first (step "cw"). */
async function postWaitingCardOnce(db: Executor, deps: NudgeDeps, target: Target, anchorMs: number, phoneRows: StoredRow[], messages: ThreadMessage[], staffReason: string | null, now: number): Promise<boolean> {
  const cardKey = { leadPhone: target.key, planStartMs: anchorMs, step: WAITING_CARD_STEP };
  if (!(await claimRow(db, { ...cardKey, sessionId: target.sessionId, variant: null, status: "card", reason: staffReason ? "needs_staff" : "no_reply", dueAtMs: now }, now))) return false;
  const followUpsSent = phoneRows.filter(row => row.planStartMs === anchorMs && row.status === "sent").length;
  const lastText = [...messages].sort((a, b) => a.atMs - b.atMs).reverse().find(m => m.from === "us")?.text ?? null;
  const requestAtMs = target.customer?.requestAtMs ?? anchorMs;
  try {
    if (!deps.postWaitingCard) throw new Error("No card poster");
    await deps.postWaitingCard({ phone: target.key, name: target.name, sessionId: target.sessionId, anchorMs, requestAtMs,
      body: waitingCardBody({ name: target.name, phone: target.key, requestAtMs, followUpsSent, lastText, staffReason }), staffReason });
  } catch (error) {
    await finishRow(db, cardKey, { status: "failed", reason: "card_failed", body: null, note: error instanceof Error ? error.message : String(error), sentAtMs: null, messageId: null }, now);
    throw error;
  }
  return true;
}

export async function runConversationFollowUps(db: Executor, deps: NudgeDeps, now = Date.now()): Promise<NudgeRunSummary> {
  const settings = await readNudgeSettings(db);
  const summary: NudgeRunSummary = { mode: settings.mode, leads: 0, written: 0, sent: 0, previewed: 0, held: 0, toStaff: 0, stopped: 0, waiting: 0, skipped: 0, failed: 0, lostClaims: 0,
    customerMode: settings.customerMode, customers: 0, cards: 0 };
  const leadsOn = settings.mode !== "off" && settings.sinceMs !== null;
  const customersOn = settings.customerMode !== "off" && settings.customerSinceMs !== null;
  if ((!leadsOn && !customersOn) || running) return summary;
  running = true;
  try {
    const leads = (await findUnlistedLeads(db, { sinceMs: now - LEAD_LOOKBACK_MS, excludeSessionIds: [], excludePhones: [], limit: 300 }))
      .filter((lead): lead is LeadSessionFacts & { createdAtMs: number } => lead.createdAtMs !== null)
      .filter(lead => isTextableLeadPhone(lead.leadPhone) && !lead.isBooked && !lead.optedOut);
    if (leadsOn) await leadPass(db, deps, settings, leads, summary, now);
    // A phone that is a new lead is followed up as a lead, never also as a customer.
    if (customersOn) await customerPass(db, deps, settings, new Set(leads.map(lead => leadPhoneKey(lead.leadPhone)!)), summary, now);
    return summary;
  } finally {
    running = false;
  }
}

async function leadPass(db: Executor, deps: NudgeDeps, settings: NudgeSettings, leads: Array<LeadSessionFacts & { createdAtMs: number }>, summary: NudgeRunSummary, now: number): Promise<void> {
  const sinceMs = settings.sinceMs!;
  summary.leads = leads.length;
  if (!leads.length) return;
  const facts = await readPhoneFacts(db, leads, sinceMs);
  const active = leads.filter(lead => facts.get(leadPhoneKey(lead.leadPhone)!)!.histories.length > 0);
  if (!active.length) return;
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
    const live = settings.mode === "on" && (!settings.testPhones.length || settings.testPhones.includes(key));
    await followUpOne(db, deps, { key, sessionId: lead.id, name: lead.leadName, details: leadDetails(lead), customer: null }, decision, messages, phoneRows, live, settings.mode, summary, now);
  }
}

/** Existing customers: their texts from this long ago are read (the AI sees the latest 40). */
export const CUSTOMER_HISTORY_MS = 30 * DAY;
const CUSTOMER_DETAILS = "existing customer (has cleaned with us before), texting our main line; asked to book or reschedule a cleaning";

/**
 * Existing customers who asked to book (owner-approved 2026-12-27): main-line conversations (not cleaners) that changed
 * since the switch, where the latest exchange was a booking request and our last text waits on them
 * (customerBookingSilence). The same rules, writer and send steps as leads; stops when they booked after asking. After
 * the last follow-up, a day without a reply puts a "Waiting on customer" card on the board.
 */
async function customerPass(db: Executor, deps: NudgeDeps, settings: NudgeSettings, leadKeys: Set<string>, summary: NudgeRunSummary, now: number): Promise<void> {
  const sinceMs = settings.customerSinceMs!;
  const changedSince = new Date(Math.max(sinceMs, now - MAX_SILENCE_AGE_MS));
  const sessions = rowsOf(await db.execute(sql`SELECT id, leadPhone, leadName FROM conversation_sessions
    WHERE leadSource = ${"cs-inbound"} AND (csQueue IS NULL OR csQueue <> ${"Teams"}) AND updatedAt >= ${changedSince}
    ORDER BY updatedAt DESC LIMIT 300`));
  const byKey = new Map<string, { id: number; name: string | null }>();
  for (const row of sessions) {
    const key = leadPhoneKey(row.leadPhone);
    if (!key || byKey.has(key) || leadKeys.has(key) || !isTextableLeadPhone(row.leadPhone)) continue;
    byKey.set(key, { id: Number(row.id), name: row.leadName ?? null });
  }
  summary.customers = byKey.size;
  if (!byKey.size) return;
  const keys = Array.from(byKey.keys());
  const variants = phoneVariants(keys).map(p => sql`${p}`);
  const histories = new Map<string, unknown[]>(keys.map(key => [key, []]));
  const optedOut = new Set<string>();
  for (const row of rowsOf(await db.execute(sql`SELECT leadPhone, smsOptOut, messageHistory FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants(keys))} AND updatedAt >= ${new Date(now - CUSTOMER_HISTORY_MS)} ORDER BY updatedAt DESC LIMIT 600`))) {
    const key = leadPhoneKey(row.leadPhone) ?? "";
    if (!histories.has(key)) continue;
    histories.get(key)!.push(row.messageHistory);
    if (Number(row.smsOptOut) === 1) optedOut.add(key);
  }
  for (const row of rowsOf(await db.execute(sql`SELECT phone FROM sms_opt_outs WHERE phone IN (${sql.join(variants, sql`, `)})`))) {
    const key = leadPhoneKey(row.phone); if (key) optedOut.add(key);
  }
  // Silences that already have follow-ups keep going after our own follow-up texts (see customerBookingSilence).
  const rows = await readRows(db, keys);
  const candidates: Array<{ key: string; messages: ThreadMessage[]; anchorMs: number; requestAtMs: number }> = [];
  for (const key of keys) {
    const messages = threadMessages(histories.get(key)!).filter(m => m.atMs >= now - CUSTOMER_HISTORY_MS);
    const started = new Set(rows.filter(row => row.leadPhone === key).map(row => row.planStartMs));
    const silence = customerBookingSilence(messages, started);
    if (silence.anchorMs === null || silence.anchorMs < sinceMs) continue;
    candidates.push({ key, messages, anchorMs: silence.anchorMs, requestAtMs: silence.requestAtMs });
  }
  if (!candidates.length) return;
  const booked = await readBookedSince(db, new Map(candidates.map(c => [c.key, c.requestAtMs] as [string, number])));
  const followUps = await listOpenLeadFollowUps(db, { phones: candidates.map(c => c.key), sessionIds: candidates.map(c => byKey.get(c.key)!.id) }, now);

  for (const candidate of candidates) {
    if (summary.written >= MAX_WRITES_PER_RUN) break;
    const { key, messages } = candidate;
    const session = byKey.get(key)!;
    const phoneRows = rows.filter(row => row.leadPhone === key);
    const baseFacts = {
      messages, isBooked: booked.has(key), isLost: false, optedOut: optedOut.has(key),
      openFollowUp: followUps.some(item => item.leadPhone === key || item.sessionId === session.id), rows: phoneRows, sinceMs,
      anchorMs: candidate.anchorMs, stageFromMs: candidate.requestAtMs,
    };
    let decision = decideNudge({ ...baseFacts, paused: false }, now);
    if (decision.action === "write" && await deps.isPaused(`+1${key}`)) decision = decideNudge({ ...baseFacts, paused: true }, now);
    const live = settings.customerMode === "on" && (!settings.testPhones.length || settings.testPhones.includes(key));
    const target: Target = { key, sessionId: session.id, name: session.name, details: CUSTOMER_DETAILS, customer: { requestAtMs: candidate.requestAtMs } };
    if (decision.action === "none") {
      // All three follow-ups are done, the silence is unchanged (no reply, not booked, not opted out): a day later, the card.
      if (decision.reason !== "finished" || !waitingCardDue(phoneRows, candidate.anchorMs, now)) continue;
      if (!live) {
        if (await claimRow(db, { leadPhone: key, planStartMs: candidate.anchorMs, step: WAITING_CARD_STEP, sessionId: session.id, variant: null, status: "preview_card", reason: "no_reply", dueAtMs: now }, now)) summary.cards += 1;
        continue;
      }
      try { if (await postWaitingCardOnce(db, deps, target, candidate.anchorMs, phoneRows, messages, null, now)) summary.cards += 1; }
      catch { summary.failed += 1; }
      continue;
    }
    if (decision.action === "wait") continue;
    await followUpOne(db, deps, target, decision, messages, phoneRows, live, settings.customerMode, summary, now);
  }
}

// ─── Reading the log (Settings box) ─────────────────────────────────────────────

export interface NudgeLogRow {
  leadPhone: string; sessionId: number | null; leadName: string | null; step: string; stage: string | null; status: string; reason: string | null;
  body: string | null; note: string | null; dueAtMs: number | null; sentAtMs: number | null; createdAtMs: number;
}

export async function listRecentNudges(db: Executor, limit = 60): Promise<NudgeLogRow[]> {
  return rowsOf(await db.execute(sql`SELECT t.leadPhone, t.sessionId, t.step, t.variant, t.status, t.reason, t.body, t.error, t.dueAtMs, t.sentAtMs, t.createdAtMs,
      s.leadName
    FROM lead_followup_texts t LEFT JOIN conversation_sessions s ON s.id = t.sessionId
    WHERE t.step IN (${sql.join([...NUDGE_STEPS, WAITING_CARD_STEP].map(step => sql`${step}`), sql`, `)})
    ORDER BY t.createdAtMs DESC LIMIT ${Math.max(1, Math.min(200, limit))}`)).map(row => ({
    leadPhone: String(row.leadPhone), sessionId: num(row.sessionId), leadName: row.leadName ?? null, step: String(row.step), stage: row.variant ?? null,
    status: String(row.status), reason: row.reason ?? null, body: row.body ?? null, note: row.error ?? null, dueAtMs: num(row.dueAtMs),
    sentAtMs: num(row.sentAtMs), createdAtMs: Number(row.createdAtMs),
  }));
}

// ─── Production connections (used by the 5-minute job and "Run now") ────────────

/** How long the AI may take for one answer before the follow-up is marked failed (never retried). */
const WRITER_TIMEOUT_MS = 60_000;

export async function productionNudgeDeps(db: Executor): Promise<NudgeDeps> {
  const [{ sendSms }, { appendCsOutboundMessage }, { runInitialLeadDraft }, { readInstinctPause }, { postCustomerWaitingCard }, { broadcastOpsUpdate }] = await Promise.all([
    import("../openphone"), import("../sms/appendCsOutboundMessage"), import("../instinct/claudeAgentClient"), import("../instinct/conversationPause"),
    import("./customerWaitingCard"), import("../sseBroadcast"),
  ]);
  return {
    writer: async ({ systemPrompt, userPrompt, outputSchema }) =>
      (await runInitialLeadDraft({ systemPrompt, userPrompt, outputSchema, cacheTtl: "1h", signal: AbortSignal.timeout(WRITER_TIMEOUT_MS), usageKind: "follow_up" })).finalSmsText,
    sendSms: ({ to, content }) => sendSms({ to, content }),
    appendToConversation: ({ phone, name, message, sentAtMs, messageId }) => appendCsOutboundMessage({
      db: db as any, recipientPhone: phone, recipientName: name ?? undefined, message, senderName: FOLLOW_UP_SENDER_NAME, sentAt: sentAtMs, openPhoneMessageId: messageId,
    }),
    // Unlike Instinct's replies, a follow-up waits when the pause can't be read (it is never urgent).
    isPaused: async phone => {
      try { return (await readInstinctPause(db, phone)).paused; }
      catch { return true; }
    },
    postWaitingCard: input => postCustomerWaitingCard(db as any, input, (event, data) => broadcastOpsUpdate(event as never, data as never)),
  };
}
