/**
 * Leads Phase B1 (owner-approved 2026-12-13): sends the automatic follow-up texts (rules in leadFollowUpTexts.ts).
 *
 * Runs every 5 minutes from internalCron.ts and does nothing unless the owner switched it on in Settings:
 *   off     – nothing at all (the default)
 *   preview – nothing is sent; each text that would have gone out is logged as "preview" for the Settings outbox
 *   on      – texts are sent from the main lead line. With test numbers listed, only those numbers get real texts;
 *             the others are logged as "held".
 * Only leads that arrived after the switch was last set to preview/on are ever texted, so turning it on can never text
 * old leads. Each step for a lead is claimed with a unique row before anything is sent, and nothing is ever retried, so
 * no lead gets the same text twice (even with two servers or overlapping runs).
 */
import { sql } from "drizzle-orm";
import type { LeadCallAttempt } from "./leadFollowUpRules";
import { findUnlistedLeads, leadPhoneKey, listLeadCalls, type LeadSessionFacts } from "./leadCallStore";
import { readBookedSince } from "./bookedSince";
import {
  decideFollowUpText, FOLLOW_UP_STEPS, followUpTextBody, isOptOutText, isTextableLeadPhone, leadFirstName, nextStep, offerVariant, parseMode,
  parseTestPhones, serviceWords, stepPlannedAt,
  type ConversationMessage, type FollowUpStep, type FollowUpTextMode, type FollowUpTextStatus,
} from "./leadFollowUpTexts";
import { samePhone10 } from "./phone10";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const affected = (result: any): number => Number((Array.isArray(result) ? result[0]?.affectedRows : result?.affectedRows) ?? 0);
const phoneVariants = (keys: string[]) => Array.from(new Set(keys.flatMap(key => [`+1${key}`, key, `1${key}`])));
const DAY = 86_400_000;
/** The plan lasts 7 days; look back a little further so the last text and its skip are recorded. */
export const LOOKBACK_MS = 9 * DAY;

export const FOLLOW_UP_MODE_SETTING = "leadFollowUpTextsMode";
export const FOLLOW_UP_SINCE_SETTING = "leadFollowUpTextsSince";
export const FOLLOW_UP_TEST_PHONES_SETTING = "leadFollowUpTextsTestPhones";
export const FOLLOW_UP_SENDER_NAME = "Madison (automatic follow-up)";

// ─── Settings ────────────────────────────────────────────────────────────────────

export interface FollowUpTextSettings { mode: FollowUpTextMode; sinceMs: number | null; testPhones: string[] }

export async function readFollowUpTextSettings(db: Executor): Promise<FollowUpTextSettings> {
  const rows = rowsOf(await db.execute(sql`SELECT \`key\`, value FROM app_settings
    WHERE \`key\` IN (${FOLLOW_UP_MODE_SETTING}, ${FOLLOW_UP_SINCE_SETTING}, ${FOLLOW_UP_TEST_PHONES_SETTING})`));
  const value = (key: string) => rows.find(row => row.key === key)?.value ?? null;
  return { mode: parseMode(value(FOLLOW_UP_MODE_SETTING)), sinceMs: num(value(FOLLOW_UP_SINCE_SETTING)), testPhones: parseTestPhones(value(FOLLOW_UP_TEST_PHONES_SETTING)) };
}

async function writeSetting(db: Executor, key: string, value: string, label: string): Promise<void> {
  await db.execute(sql`INSERT INTO app_settings (\`key\`, value, label, description, fieldType)
    VALUES (${key}, ${value}, ${label}, ${"Automatic lead follow-up texts (Settings → General)."}, ${"text"})
    ON DUPLICATE KEY UPDATE value = VALUES(value)`);
}

/** Switching to preview or on (from any other mode) restarts the clock: only leads arriving from now on get texts. */
export async function saveFollowUpTextSettings(db: Executor, input: { mode: FollowUpTextMode; testPhones: string }, now = Date.now()): Promise<FollowUpTextSettings> {
  const current = await readFollowUpTextSettings(db);
  const testPhones = parseTestPhones(input.testPhones);
  if (input.mode !== current.mode) {
    if (input.mode !== "off") await writeSetting(db, FOLLOW_UP_SINCE_SETTING, String(now), "Automatic lead texts: leads from");
    await writeSetting(db, FOLLOW_UP_MODE_SETTING, input.mode, "Automatic lead texts: mode");
  }
  await writeSetting(db, FOLLOW_UP_TEST_PHONES_SETTING, testPhones.join(", "), "Automatic lead texts: test numbers");
  return readFollowUpTextSettings(db);
}

// ─── Reading what the rules need ────────────────────────────────────────────────

const CUSTOMER_ROLES = new Set(["user", "customer"]);
const OUR_ROLES = new Set(["assistant", "admin", "staff"]);

export function conversationMessages(messageHistory: unknown): ConversationMessage[] {
  let parsed: unknown = messageHistory;
  if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch { return []; } }
  if (!Array.isArray(parsed)) return [];
  const messages: ConversationMessage[] = [];
  for (const raw of parsed as any[]) {
    const role = typeof raw?.role === "string" ? raw.role : "";
    const from = CUSTOMER_ROLES.has(role) ? "customer" : OUR_ROLES.has(role) ? "us" : null;
    const atMs = typeof raw?.ts === "number" && Number.isFinite(raw.ts) ? raw.ts : typeof raw?.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
    if (!from || !Number.isFinite(atMs)) continue;
    messages.push({ from, atMs, text: typeof raw?.content === "string" ? raw.content : "" });
  }
  return messages;
}

export interface PhoneFacts { isBooked: boolean; isLost: boolean; optedOut: boolean; messages: ConversationMessage[] }

/** Also read by the follow-ups card (./followUpBoard), which only reads. */
/** `starts`: each phone's plan start; a booking counts only from there (owner, 2026-12-25). Without it, `sinceMs`. */
export async function readPhoneFacts(db: Executor, phoneKeys: string[], sinceMs: number, starts?: Map<string, number>): Promise<Map<string, PhoneFacts>> {
  const facts = new Map<string, PhoneFacts>(phoneKeys.map(key => [key, { isBooked: false, isLost: false, optedOut: false, messages: [] }]));
  if (!phoneKeys.length) return facts;
  const variants = phoneVariants(phoneKeys).map(p => sql`${p}`);
  const sessions = rowsOf(await db.execute(sql`SELECT leadPhone, isBooked, smsOptOut, stage, lostReason, messageHistory, updatedAt
    FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants(phoneKeys))} AND updatedAt >= ${new Date(sinceMs)}
    ORDER BY updatedAt DESC LIMIT 500`));
  for (const row of sessions) {
    const entry = facts.get(leadPhoneKey(row.leadPhone) ?? "");
    if (!entry) continue;
    if (Number(row.isBooked) === 1) entry.isBooked = true;
    if (Number(row.smsOptOut) === 1) entry.optedOut = true;
    if (row.stage === "LOST" || row.stage === "NOT_INTERESTED") entry.isLost = true;
    entry.messages.push(...conversationMessages(row.messageHistory));
  }
  const optOuts = rowsOf(await db.execute(sql`SELECT phone FROM sms_opt_outs WHERE phone IN (${sql.join(variants, sql`, `)})`));
  for (const row of optOuts) { const entry = facts.get(leadPhoneKey(row.phone) ?? ""); if (entry) entry.optedOut = true; }
  // Booked since this phone's plan started: LeadFlow bookings, the schedule (Launch27 or LeadFlow), the booking records
  // and booked conversations (owner, 2026-12-25; one check shared with the went-quiet job and the Follow-ups card).
  const from = new Map(phoneKeys.map(key => [key, starts?.get(key) ?? sinceMs] as [string, number]));
  for (const key of Array.from(await readBookedSince(db, from))) { const entry = facts.get(key); if (entry) entry.isBooked = true; }
  return facts;
}

export interface TextRow { leadPhone: string; planStartMs: number; step: FollowUpStep; status: FollowUpTextStatus; at: number }

export async function readTextRows(db: Executor, phoneKeys: string[]): Promise<TextRow[]> {
  if (!phoneKeys.length) return [];
  return rowsOf(await db.execute(sql`SELECT leadPhone, planStartMs, step, status, COALESCE(sentAtMs, createdAtMs) AS at
    FROM lead_followup_texts WHERE leadPhone IN (${sql.join(phoneKeys.map(p => sql`${p}`), sql`, `)})`))
    .map(row => ({ leadPhone: String(row.leadPhone), planStartMs: Number(row.planStartMs), step: row.step as FollowUpStep, status: row.status as FollowUpTextStatus, at: Number(row.at) }));
}

// ─── The run ────────────────────────────────────────────────────────────────────

export interface SendDeps {
  sendSms(input: { to: string; content: string }): Promise<{ success: boolean; messageId?: string; error?: string }>;
  appendToConversation(input: { phone: string; name: string | null; message: string; sentAtMs: number; messageId?: string }): Promise<void>;
}

export interface RunSummary {
  mode: FollowUpTextMode; leads: number; sent: number; previewed: number; held: number; skipped: number; failed: number; lostClaims: number;
}

/** Claims a step with its row. False when another run already claimed it. */
async function claimStep(db: Executor, row: { leadPhone: string; sessionId: number; planStartMs: number; step: FollowUpStep; variant: string | null; status: FollowUpTextStatus; reason: string | null; body: string | null; dueAtMs: number | null }, now: number): Promise<boolean> {
  const result = await db.execute(sql`INSERT IGNORE INTO lead_followup_texts
    (leadPhone, sessionId, planStartMs, step, variant, status, reason, body, dueAtMs, createdAtMs, updatedAtMs)
    VALUES (${row.leadPhone}, ${row.sessionId}, ${row.planStartMs}, ${row.step}, ${row.variant}, ${row.status}, ${row.reason}, ${row.body}, ${row.dueAtMs}, ${now}, ${now})`);
  return affected(result) === 1;
}

let running = false;

export async function runLeadFollowUpTexts(db: Executor, deps: SendDeps, now = Date.now()): Promise<RunSummary> {
  const settings = await readFollowUpTextSettings(db);
  const summary: RunSummary = { mode: settings.mode, leads: 0, sent: 0, previewed: 0, held: 0, skipped: 0, failed: 0, lostClaims: 0 };
  if (settings.mode === "off" || settings.sinceMs === null || running) return summary;
  running = true;
  try {
    const sinceMs = Math.max(settings.sinceMs, now - LOOKBACK_MS);
    const leads = (await findUnlistedLeads(db, { sinceMs, excludeSessionIds: [], excludePhones: [], limit: 300 }))
      .filter((lead): lead is LeadSessionFacts & { createdAtMs: number } => lead.createdAtMs !== null && lead.createdAtMs >= settings.sinceMs!)
      .filter(lead => isTextableLeadPhone(lead.leadPhone)); // never text an ID such as "bark-sms-…" (owner-approved 2026-12-13)
    summary.leads = leads.length;
    if (!leads.length) return summary;
    const keys = leads.map(lead => leadPhoneKey(lead.leadPhone)!);
    const rows = await readTextRows(db, keys);
    const calls = await listLeadCalls(db, { phones: keys, sessionIds: [], sinceMs: sinceMs - DAY }, now);
    const callsByPhone = new Map<string, LeadCallAttempt[]>();
    for (const call of calls) { const list = callsByPhone.get(call.leadPhone) ?? []; list.push(call); callsByPhone.set(call.leadPhone, list); }

    // A phone keeps one plan: a second lead conversation from the same phone (within a day, see findUnlistedLeads) never
    // starts the texts over.
    const planStartOf = (lead: { leadPhone: string | null; createdAtMs: number }) => {
      const key = leadPhoneKey(lead.leadPhone)!;
      // Only this plan's own steps: the table also holds the follow-ups in conversations (c1–c3), whose rows start at
      // the silence, not at the lead (owner-approved 2026-12-13).
      const earlier = rows.filter(row => row.leadPhone === key && row.planStartMs >= now - LOOKBACK_MS && FOLLOW_UP_STEPS.includes(row.step)).map(row => row.planStartMs);
      return Math.min(lead.createdAtMs, ...earlier);
    };
    // Cheap first pass: only leads whose next step is planned by now need the conversation read.
    const due = leads.filter(lead => {
      const key = leadPhoneKey(lead.leadPhone)!;
      const planStart = planStartOf(lead);
      const done = new Set(rows.filter(row => row.leadPhone === key && row.planStartMs === planStart).map(row => row.step));
      const step = nextStep(done);
      if (!step) return false;
      if (step === "t1") {
        const called = (callsByPhone.get(key) ?? []).some(call => call.direction === "outgoing" && call.startedAtMs >= planStart - 60_000);
        return called || stepPlannedAt("t2", planStart, offerVariant(key), null)! <= now;
      }
      return stepPlannedAt(step, planStart, offerVariant(key), null)! <= now;
    });
    if (!due.length) return summary;
    const phoneFacts = await readPhoneFacts(db, due.map(lead => leadPhoneKey(lead.leadPhone)!), sinceMs - DAY,
      new Map(due.map(lead => [leadPhoneKey(lead.leadPhone)!, planStartOf(lead)] as [string, number])));

    for (const lead of due) {
      const key = leadPhoneKey(lead.leadPhone)!;
      const leadRows = rows.filter(row => row.leadPhone === key);
      const planStart = planStartOf(lead);
      const facts = phoneFacts.get(key)!;
      const autoTimes = leadRows.filter(row => ["sent", "sending", "preview", "held"].includes(row.status)).map(row => row.at);
      const decision = decideFollowUpText({
        phoneKey: key, planStartMs: planStart,
        doneSteps: new Set(leadRows.filter(row => row.planStartMs === planStart).map(row => row.step)),
        attempts: callsByPhone.get(key) ?? [], isBooked: facts.isBooked || lead.isBooked, isLost: facts.isLost,
        optedOut: facts.optedOut || lead.optedOut, messages: facts.messages,
        lastAutoTextAtMs: autoTimes.length ? Math.max(...autoTimes) : null,
      }, now);
      if (decision.action === "wait" || !decision.step) continue;
      const variant = decision.step === "offer" ? offerVariant(key) : null;
      const base = { leadPhone: key, sessionId: lead.id, planStartMs: planStart, step: decision.step, variant };
      if (decision.action === "skip") {
        if (await claimStep(db, { ...base, status: "skipped", reason: decision.reason, body: null, dueAtMs: decision.dueAtMs }, now)) summary.skipped += 1;
        else summary.lostClaims += 1;
        continue;
      }
      const body = followUpTextBody(decision.step, { firstName: leadFirstName(lead.leadName), service: serviceWords(lead.serviceType) });
      const status: FollowUpTextStatus = settings.mode === "preview" ? "preview" : settings.testPhones.length && !settings.testPhones.includes(key) ? "held" : "sending";
      const reason = status === "preview" ? "preview_mode" : status === "held" ? "not_a_test_number" : null;
      if (!(await claimStep(db, { ...base, status, reason, body, dueAtMs: decision.dueAtMs }, now))) { summary.lostClaims += 1; continue; }
      if (status === "preview") { summary.previewed += 1; continue; }
      if (status === "held") { summary.held += 1; continue; }
      // A last look right before sending: an opt-out that arrived since the read above stops the text.
      if (await optedOutNow(db, key)) {
        await finishStep(db, base, { status: "skipped", reason: "opted_out", sentAtMs: null, messageId: null, error: null }, now);
        summary.skipped += 1;
        continue;
      }
      let result: { success: boolean; messageId?: string; error?: string };
      try { result = await deps.sendSms({ to: `+1${key}`, content: body }); }
      catch (error) { result = { success: false, error: error instanceof Error ? error.message : String(error) }; }
      const sentAtMs = Date.now();
      if (!result.success) {
        await finishStep(db, base, { status: "failed", reason: "send_failed", sentAtMs: null, messageId: null, error: (result.error ?? "unknown").slice(0, 255) }, now);
        summary.failed += 1;
        continue;
      }
      await finishStep(db, base, { status: "sent", reason: null, sentAtMs, messageId: result.messageId ?? null, error: null }, now);
      summary.sent += 1;
      await deps.appendToConversation({ phone: `+1${key}`, name: lead.leadName, message: body, sentAtMs, messageId: result.messageId }).catch(error => {
        console.error("[LeadTexts] Sent, but could not add the text to the conversation:", error instanceof Error ? error.message : String(error));
      });
    }
    return summary;
  } finally {
    running = false;
  }
}

async function optedOutNow(db: Executor, key: string): Promise<boolean> {
  const variants = phoneVariants([key]).map(p => sql`${p}`);
  const optOut = rowsOf(await db.execute(sql`SELECT 1 AS x FROM sms_opt_outs WHERE phone IN (${sql.join(variants, sql`, `)}) LIMIT 1`));
  if (optOut.length) return true;
  const flagged = rowsOf(await db.execute(sql`SELECT 1 AS x FROM conversation_sessions WHERE leadPhone IN (${sql.join(variants, sql`, `)}) AND ${samePhone10(phoneVariants([key]))} AND smsOptOut = 1 LIMIT 1`));
  return flagged.length > 0;
}

async function finishStep(db: Executor, key: { leadPhone: string; planStartMs: number; step: FollowUpStep }, update: { status: FollowUpTextStatus; reason: string | null; sentAtMs: number | null; messageId: string | null; error: string | null }, now: number): Promise<void> {
  await db.execute(sql`UPDATE lead_followup_texts SET status = ${update.status}, reason = ${update.reason}, sentAtMs = ${update.sentAtMs},
      quoMessageId = ${update.messageId}, error = ${update.error}, updatedAtMs = ${Math.max(now, Date.now())}
    WHERE leadPhone = ${key.leadPhone} AND planStartMs = ${key.planStartMs} AND step = ${key.step}`);
}

// ─── Reading the log (Settings outbox, lead cards) ──────────────────────────────

export interface FollowUpTextRow {
  leadPhone: string; sessionId: number | null; step: FollowUpStep; variant: string | null; status: FollowUpTextStatus; reason: string | null;
  body: string | null; dueAtMs: number | null; sentAtMs: number | null; createdAtMs: number; error: string | null; leadName: string | null;
}

function textRow(row: any): FollowUpTextRow {
  return {
    leadPhone: String(row.leadPhone), sessionId: num(row.sessionId), step: row.step as FollowUpStep, variant: row.variant ?? null,
    status: row.status as FollowUpTextStatus, reason: row.reason ?? null, body: row.body ?? null, dueAtMs: num(row.dueAtMs),
    sentAtMs: num(row.sentAtMs), createdAtMs: Number(row.createdAtMs), error: row.error ?? null, leadName: row.leadName ?? null,
  };
}

export async function listRecentFollowUpTexts(db: Executor, limit = 60): Promise<FollowUpTextRow[]> {
  return rowsOf(await db.execute(sql`SELECT t.leadPhone, t.sessionId, t.step, t.variant, t.status, t.reason, t.body, t.dueAtMs, t.sentAtMs, t.createdAtMs, t.error,
      s.leadName
    FROM lead_followup_texts t LEFT JOIN conversation_sessions s ON s.id = t.sessionId
    WHERE t.step IN (${sql.join(FOLLOW_UP_STEPS.map(step => sql`${step}`), sql`, `)})
    ORDER BY t.createdAtMs DESC LIMIT ${Math.max(1, Math.min(200, limit))}`)).map(textRow);
}

export async function listFollowUpTextsForPhones(db: Executor, phones: string[], sinceMs: number): Promise<FollowUpTextRow[]> {
  const keys = Array.from(new Set(phones.map(leadPhoneKey).filter((p): p is string => p !== null))).slice(0, 1000);
  if (!keys.length) return [];
  return rowsOf(await db.execute(sql`SELECT leadPhone, sessionId, step, variant, status, reason, body, dueAtMs, sentAtMs, createdAtMs, error, NULL AS leadName
    FROM lead_followup_texts WHERE leadPhone IN (${sql.join(keys.map(p => sql`${p}`), sql`, `)}) AND createdAtMs >= ${sinceMs}
    ORDER BY createdAtMs ASC LIMIT 4000`)).map(textRow);
}

// ─── STOP on the main lead lines ────────────────────────────────────────────────

/**
 * A customer texted STOP (or similar, the whole message) to one of the two main lines. Records the opt-out the same way the
 * other inbound path does (sms_opt_outs + smsOptOut on that phone's conversations) so no automatic text, campaign or
 * Instinct reply goes to them. Sends nothing: Quo/the carrier already confirms the opt-out to the customer.
 */
export async function recordInboundOptOut(db: Executor, fromPhone: unknown, text: unknown): Promise<boolean> {
  if (!isOptOutText(text)) return false;
  const key = leadPhoneKey(fromPhone);
  if (!key) return false;
  await db.execute(sql`INSERT IGNORE INTO sms_opt_outs (phone) VALUES (${`+1${key}`})`);
  await db.execute(sql`UPDATE conversation_sessions SET smsOptOut = 1
    WHERE leadPhone IN (${sql.join(phoneVariants([key]).map(p => sql`${p}`), sql`, `)}) AND smsOptOut = 0`);
  return true;
}

/** For the inbound webhook: never throws, never delays it. */
export function recordInboundOptOutSafely(db: Executor, fromPhone: unknown, text: unknown): void {
  if (!isOptOutText(text)) return;
  recordInboundOptOut(db, fromPhone, text)
    .then(recorded => { if (recorded) console.log(`[LeadTexts] Opt-out recorded for a customer who texted STOP (…${String(leadPhoneKey(fromPhone) ?? "").slice(-4)})`); })
    .catch(error => console.error("[LeadTexts] Could not record an opt-out:", error instanceof Error ? error.message : String(error)));
}

