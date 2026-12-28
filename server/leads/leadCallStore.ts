/**
 * Leads Phase A (owner-approved 2026-12-13): records phone calls with leads and reads what the Command chat lead list needs.
 *
 *  - Quo app calls: the existing call webhooks also call recordQuoCallEvent (best-effort; a failure here is logged and never
 *    changes what the webhook does). Only calls with a known lead/customer phone are kept.
 *  - Office-bridge calls: read straight from twilio_lead_bridges (the bridge code is unchanged). When staff save a result for
 *    a bridge call, a row with callKey "bridge:<bridgeId>" holds that result.
 *  - Nothing here sends a text, places a call or changes a booking.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  CALL_RESULTS, classifyBridgeCall, classifyQuoCall,
  type CallOutcome, type CallResult, type LeadCallAttempt,
} from "./leadFollowUpRules";
import { PHONE10_INDEX_HINT, samePhone10 } from "./phone10";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const text = (value: unknown, max = 255): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
};

/** Last 10 digits of a US phone number, or null. */
export function leadPhoneKey(phone: unknown): string | null {
  if (typeof phone !== "string") return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/** The numbers a stored leadPhone may be written as (E.164, 10 digits, 11 digits). */
function phoneVariants(keys: string[]): string[] {
  return Array.from(new Set(keys.flatMap(key => [`+1${key}`, key, `1${key}`])));
}

/** Our own automated lines show up as inbound Quo calls; they are never a lead. */
const INTERNAL_NUMBERS = new Set(["2028519290"]);

// ─── Recording Quo calls ────────────────────────────────────────────────────────

export interface QuoCallLike {
  id?: unknown; direction?: unknown; status?: unknown; createdAt?: unknown; answeredAt?: unknown; completedAt?: unknown;
  duration?: unknown; from?: unknown; to?: unknown; userId?: unknown;
}

/** A webhook phone field as a number string: "+1…", ["+1…"] or { phoneNumber: "+1…" }. */
function phonesOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return list.map(item => typeof item === "string" ? item : typeof (item as any)?.phoneNumber === "string" ? (item as any).phoneNumber : null)
    .filter((item): item is string => item !== null);
}

/**
 * Who called whom (owner rule 2026-12-15): a call is ours ("outgoing") unless Quo clearly says the customer called us.
 * directionKnown is false when Quo did not say; the lead's number is then looked for on the "to" side first, then "from".
 */
export function quoCallAttempt(call: QuoCallLike, eventType: string): null | {
  callKey: string; leadPhone: string; leadPhones: string[]; direction: "outgoing" | "incoming"; directionKnown: boolean; startedAtMs: number;
  answeredAtMs: number | null; endedAtMs: number | null; durationSec: number | null; outcome: CallOutcome; openPhoneUserId: string | null;
} {
  const id = text(call.id, 80);
  if (!id) return null;
  const saysOutgoing = call.direction === "outgoing" || eventType === "call.initiated";
  const saysIncoming = !saysOutgoing && call.direction === "incoming";
  const direction: "outgoing" | "incoming" = saysIncoming ? "incoming" : "outgoing";
  const candidates = saysIncoming ? phonesOf(call.from) : saysOutgoing ? phonesOf(call.to) : [...phonesOf(call.to), ...phonesOf(call.from)];
  const leadPhones = Array.from(new Set(candidates.map(leadPhoneKey).filter((phone): phone is string => phone !== null && !INTERNAL_NUMBERS.has(phone))));
  if (!leadPhones.length) return null;
  const completed = eventType === "call.completed";
  const answeredAtMs = msOf(call.answeredAt);
  const durationSec = num(call.duration);
  const startedAtMs = msOf(call.createdAt) ?? Date.now();
  const endedAtMs = completed ? (msOf(call.completedAt) ?? Date.now()) : null;
  const outcome = classifyQuoCall({ status: call.status, answeredAtMs, durationSec, completed });
  return { callKey: `quo:${id}`, leadPhone: leadPhones[0], leadPhones, direction, directionKnown: saysOutgoing || saysIncoming, startedAtMs, answeredAtMs, endedAtMs, durationSec: completed ? durationSec : null, outcome, openPhoneUserId: text(call.userId, 80) };
}

/**
 * Store (or update) one Quo call with a lead. Returns false when the call is not with a known lead/customer phone.
 * Safe to call for every ringing/answered/completed event of the same call: the row is keyed by the Quo call id,
 * and a finished outcome is never replaced by "pending". A later event in which Quo clearly says "outgoing" turns the call
 * into our call, so a call wrongly first seen as "they called us" is corrected (owner rule 2026-12-15). An event without
 * a direction never changes a stored direction.
 */
export async function recordQuoCallEvent(db: Executor, call: QuoCallLike, eventType: string, now = Date.now()): Promise<boolean> {
  const attempt = quoCallAttempt(call, eventType);
  if (!attempt) return false;
  const sessions = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} id, leadPhone FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(phoneVariants(attempt.leadPhones).map(v => sql`${v}`), sql`, `)}) AND ${samePhone10(phoneVariants(attempt.leadPhones))}
    ORDER BY updatedAt DESC LIMIT 50`));
  // The first candidate number that belongs to a lead wins ("to" before "from" when Quo did not give a direction).
  const leadPhone = attempt.leadPhones.find(phone => sessions.some(row => leadPhoneKey(row.leadPhone) === phone));
  const session = leadPhone ? sessions.find(row => leadPhoneKey(row.leadPhone) === leadPhone) : undefined;
  if (!session || !leadPhone) return false;
  if (!attempt.directionKnown) console.log(`[LeadCalls] Quo ${eventType} gave no call direction (${attempt.callKey}); a call not seen before counts as ours`);
  let agentId: number | null = null, agentName: string | null = null;
  if (attempt.openPhoneUserId) {
    const [agent] = rowsOf(await db.execute(sql`SELECT id, name FROM agents WHERE openPhoneUserId = ${attempt.openPhoneUserId} LIMIT 1`));
    if (agent) { agentId = num(agent.id); agentName = text(agent.name); }
  }
  await db.execute(sql`INSERT INTO lead_call_attempts
      (callKey, source, sessionId, leadPhone, direction, agentId, agentName, startedAtMs, answeredAtMs, endedAtMs, durationSec, outcome, createdAtMs, updatedAtMs)
    VALUES (${attempt.callKey}, 'quo', ${num(session.id)}, ${leadPhone}, ${attempt.direction}, ${agentId}, ${agentName},
      ${attempt.startedAtMs}, ${attempt.answeredAtMs}, ${attempt.endedAtMs}, ${attempt.durationSec}, ${attempt.outcome}, ${now}, ${now})
    ON DUPLICATE KEY UPDATE
      direction = IF(${attempt.directionKnown && attempt.direction === "outgoing" ? 1 : 0} = 1, 'outgoing', direction),
      agentId = COALESCE(VALUES(agentId), agentId),
      agentName = COALESCE(VALUES(agentName), agentName),
      answeredAtMs = COALESCE(VALUES(answeredAtMs), answeredAtMs),
      endedAtMs = COALESCE(VALUES(endedAtMs), endedAtMs),
      durationSec = COALESCE(VALUES(durationSec), durationSec),
      outcome = IF(VALUES(outcome) = 'pending', outcome, VALUES(outcome)),
      updatedAtMs = VALUES(updatedAtMs)`);
  return true;
}

// ─── Reading calls for the lead list ───────────────────────────────────────────

export interface StoredAttempt extends LeadCallAttempt { sessionId: number | null; leadPhone: string; resultNote: string | null; resultByName: string | null }

function storedResult(value: unknown): CallResult | null {
  return CALL_RESULTS.includes(value as CallResult) ? value as CallResult : null;
}

/** Calls with these leads since `sinceMs`: Quo/manual rows plus office-bridge calls (with any saved result). Follow-ups
 * (source "followup", see leadFollowUpStore) are not calls and are left out. */
export async function listLeadCalls(db: Executor, input: { phones: string[]; sessionIds: number[]; sinceMs: number }, now = Date.now()): Promise<StoredAttempt[]> {
  const phones = Array.from(new Set(input.phones.map(leadPhoneKey).filter((p): p is string => p !== null)));
  const sessionIds = Array.from(new Set(input.sessionIds.filter(id => Number.isSafeInteger(id) && id > 0)));
  if (!phones.length && !sessionIds.length) return [];
  const where = [
    phones.length ? sql`leadPhone IN (${sql.join(phones.map(p => sql`${p}`), sql`, `)})` : null,
    sessionIds.length ? sql`sessionId IN (${sql.join(sessionIds.map(id => sql`${id}`), sql`, `)})` : null,
  ].filter(Boolean);
  const rows = rowsOf(await db.execute(sql`SELECT callKey, source, sessionId, leadPhone, direction, agentName, startedAtMs, durationSec, outcome,
      result, resultNote, callbackAtMs, resultByName
    FROM lead_call_attempts WHERE (${sql.join(where as any[], sql` OR `)}) AND startedAtMs >= ${input.sinceMs}
      AND source <> 'followup'
    ORDER BY startedAtMs DESC LIMIT 5000`));
  const bridgeOverlays = new Map<string, any>();
  const attempts: StoredAttempt[] = [];
  for (const row of rows) {
    if (row.source === "bridge") { bridgeOverlays.set(String(row.callKey), row); continue; }
    attempts.push({
      callKey: String(row.callKey), source: row.source === "manual" ? "manual" : "quo", direction: row.direction === "incoming" ? "incoming" : "outgoing",
      startedAtMs: num(row.startedAtMs) ?? 0, durationSec: num(row.durationSec), outcome: String(row.outcome) as CallOutcome,
      result: storedResult(row.result), callbackAtMs: num(row.callbackAtMs), agentName: text(row.agentName),
      sessionId: num(row.sessionId), leadPhone: String(row.leadPhone), resultNote: text(row.resultNote, 500), resultByName: text(row.resultByName),
    });
  }
  const bridgeWhere = [
    phones.length ? sql`leadPhone IN (${sql.join(phoneVariants(phones).map(p => sql`${p}`), sql`, `)})` : null,
    sessionIds.length ? sql`sessionId IN (${sql.join(sessionIds.map(id => sql`${id}`), sql`, `)})` : null,
  ].filter(Boolean);
  const bridges = rowsOf(await db.execute(sql`SELECT bridgeId, sessionId, leadPhone, state, failureCode, customerCallStartedAt, completedAt, createdAt
    FROM twilio_lead_bridges WHERE (${sql.join(bridgeWhere as any[], sql` OR `)}) AND createdAt >= ${new Date(input.sinceMs)}
    ORDER BY createdAt DESC LIMIT 2000`));
  for (const bridge of bridges) {
    const createdAtMs = msOf(bridge.createdAt) ?? now;
    const classified = classifyBridgeCall({ state: String(bridge.state), failureCode: text(bridge.failureCode, 80), customerCallStartedAtMs: msOf(bridge.customerCallStartedAt), completedAtMs: msOf(bridge.completedAt), createdAtMs }, now);
    const callKey = `bridge:${bridge.bridgeId}`;
    const overlay = bridgeOverlays.get(callKey);
    attempts.push({
      callKey, source: "bridge", direction: "outgoing", startedAtMs: msOf(bridge.customerCallStartedAt) ?? createdAtMs,
      durationSec: classified.durationSec, outcome: classified.outcome, result: storedResult(overlay?.result), callbackAtMs: num(overlay?.callbackAtMs),
      agentName: text(overlay?.agentName), sessionId: num(bridge.sessionId), leadPhone: leadPhoneKey(bridge.leadPhone) ?? "",
      resultNote: text(overlay?.resultNote, 500), resultByName: text(overlay?.resultByName),
    });
  }
  return attempts.sort((a, b) => a.startedAtMs - b.startedAtMs);
}

// ─── Saving a result ("Voicemail", "Talked", "Callback", "Not interested") ─────

export interface SaveResultInput {
  phone: string; sessionId: number | null; callKey: string | null; result: CallResult; note?: string | null; callbackAtMs?: number | null;
  byName: string; byAgentId: number | null;
}

export async function saveLeadCallResult(db: Executor, input: SaveResultInput, now = Date.now()): Promise<{ callKey: string }> {
  const leadPhone = leadPhoneKey(input.phone);
  if (!leadPhone) throw new Error("This lead has no usable phone number.");
  if (!CALL_RESULTS.includes(input.result)) throw new Error("Unknown call result.");
  const note = text(input.note ?? null, 500);
  const callbackAtMs = input.result === "callback" ? num(input.callbackAtMs) : null;
  if (input.result === "callback" && (callbackAtMs === null || callbackAtMs <= now - 60_000)) throw new Error("Pick a callback time in the future.");
  const byName = text(input.byName) ?? "Staff";

  if (input.callKey?.startsWith("bridge:")) {
    const bridgeId = input.callKey.slice("bridge:".length);
    const [bridge] = rowsOf(await db.execute(sql`SELECT bridgeId, sessionId, leadPhone, customerCallStartedAt, createdAt FROM twilio_lead_bridges WHERE bridgeId = ${bridgeId} LIMIT 1`));
    if (!bridge || leadPhoneKey(bridge.leadPhone) !== leadPhone) throw new Error("That call was not found for this lead.");
    const startedAtMs = msOf(bridge.customerCallStartedAt) ?? msOf(bridge.createdAt) ?? now;
    await db.execute(sql`INSERT INTO lead_call_attempts
        (callKey, source, sessionId, leadPhone, direction, agentId, agentName, startedAtMs, outcome, result, resultNote, callbackAtMs, resultByName, createdAtMs, updatedAtMs)
      VALUES (${input.callKey}, 'bridge', ${num(bridge.sessionId)}, ${leadPhone}, 'outgoing', ${input.byAgentId}, ${byName}, ${startedAtMs}, 'pending',
        ${input.result}, ${note}, ${callbackAtMs}, ${byName}, ${now}, ${now})
      ON DUPLICATE KEY UPDATE result = VALUES(result), resultNote = VALUES(resultNote), callbackAtMs = VALUES(callbackAtMs),
        resultByName = VALUES(resultByName), updatedAtMs = VALUES(updatedAtMs)`);
    return { callKey: input.callKey };
  }
  if (input.callKey) {
    const result = await db.execute(sql`UPDATE lead_call_attempts SET result = ${input.result}, resultNote = ${note}, callbackAtMs = ${callbackAtMs},
        resultByName = ${byName}, updatedAtMs = ${now}
      WHERE callKey = ${input.callKey} AND leadPhone = ${leadPhone} AND source IN ('quo', 'manual')`);
    const affected = Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);
    if (affected < 1) throw new Error("That call was not found for this lead.");
    return { callKey: input.callKey };
  }
  // No recorded call (for example a call from a personal phone): save the result as a call made now.
  const callKey = `manual:${randomUUID()}`;
  const outcome: CallOutcome = input.result === "voicemail" ? "voicemail" : "answered";
  await db.execute(sql`INSERT INTO lead_call_attempts
      (callKey, source, sessionId, leadPhone, direction, agentId, agentName, startedAtMs, outcome, result, resultNote, callbackAtMs, resultByName, createdAtMs, updatedAtMs)
    VALUES (${callKey}, 'manual', ${input.sessionId}, ${leadPhone}, 'outgoing', ${input.byAgentId}, ${byName}, ${now}, ${outcome},
      ${input.result}, ${note}, ${callbackAtMs}, ${byName}, ${now}, ${now})`);
  return { callKey };
}

// ─── Lead facts from conversation_sessions ─────────────────────────────────────

export interface LeadSessionFacts {
  id: number; leadPhone: string | null; leadName: string | null; leadSource: string | null; stage: string | null;
  isBooked: boolean; optedOut: boolean; lostReason: string | null; customerSpokeLast: boolean; lastCustomerMessageAtMs: number | null;
  createdAtMs: number | null; serviceType: string | null; bedrooms: string | null; bathrooms: string | null; quotedPrice: string | null; address: string | null;
  /** Found leads only: the city from the "City: …" note Thumbtack text leads carry (null when there is none). */
  city?: string | null;
  /** Who claimed the lead (conversation_sessions.assignedAgentName), or null. */
  claimedBy?: string | null;
}

const SESSION_COLUMNS = sql`id, leadPhone, leadName, leadSource, stage, isBooked, smsOptOut, lostReason, lastMessageRole, lastCustomerReplyAt, createdAt,
  serviceType, bedrooms, bathrooms, quotedPrice, address, assignedAgentName`;

function sessionFacts(row: any): LeadSessionFacts {
  return {
    id: Number(row.id), leadPhone: text(row.leadPhone, 30), leadName: text(row.leadName), leadSource: text(row.leadSource, 50), stage: text(row.stage, 40),
    isBooked: Number(row.isBooked) === 1, optedOut: Number(row.smsOptOut) === 1, lostReason: text(row.lostReason, 50),
    customerSpokeLast: row.lastMessageRole === "user", lastCustomerMessageAtMs: num(row.lastCustomerReplyAt), createdAtMs: msOf(row.createdAt),
    serviceType: text(row.serviceType, 100), bedrooms: text(row.bedrooms, 50), bathrooms: text(row.bathrooms, 50), quotedPrice: text(row.quotedPrice, 20), address: text(row.address, 300),
    claimedBy: text(row.assignedAgentName),
  };
}

/** Sessions by id, plus the newest session for each phone that has no session id. */
export async function readLeadSessions(db: Executor, input: { sessionIds: number[]; phones: string[] }): Promise<{ byId: Map<number, LeadSessionFacts>; byPhone: Map<string, LeadSessionFacts> }> {
  const byId = new Map<number, LeadSessionFacts>(), byPhone = new Map<string, LeadSessionFacts>();
  const ids = Array.from(new Set(input.sessionIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 1000);
  if (ids.length) {
    for (const row of rowsOf(await db.execute(sql`SELECT ${SESSION_COLUMNS} FROM conversation_sessions WHERE id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`))) {
      const facts = sessionFacts(row);
      byId.set(facts.id, facts);
    }
  }
  const phones = Array.from(new Set(input.phones.map(leadPhoneKey).filter((p): p is string => p !== null))).slice(0, 1000);
  if (phones.length) {
    const rows = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} ${SESSION_COLUMNS} FROM conversation_sessions
      WHERE leadPhone IN (${sql.join(phoneVariants(phones).map(p => sql`${p}`), sql`, `)}) AND ${samePhone10(phoneVariants(phones))} ORDER BY updatedAt DESC LIMIT 3000`));
    for (const row of rows) {
      const facts = sessionFacts(row);
      const key = leadPhoneKey(facts.leadPhone);
      if (key && !byPhone.has(key)) byPhone.set(key, facts); // newest first
    }
  }
  return { byId, byPhone };
}

/** Where a new lead can come from. Existing-customer and staff conversations are never listed as new leads. */
export const NEW_LEAD_SOURCES = ["form", "widget", "widget-popup", "webform", "quoteform", "thumbtack", "thumbtack-sms", "bark", "bark-sms", "yelp", "email", "inbound-sms", "ai_call", "voice"] as const;

/**
 * Lead conversations from the last `days` days that are not on the Command chat list yet (for example leads that only
 * texted or called, or whose card scrolled out of the loaded chat). A phone that already had an older conversation
 * (a returning customer) is left out.
 */
/** Pure: the city from a lead note such as "City: Cherry Hill | Link: …" (Thumbtack text leads). Exported for tests. */
export function cityFromLeadNote(note: unknown): string | null {
  if (typeof note !== "string") return null;
  const match = /(?:^|\|)\s*City:\s*([^|\n]+)/i.exec(note);
  return match ? text(match[1], 80) : null;
}

export async function findUnlistedLeads(db: Executor, input: { sinceMs: number; excludeSessionIds: number[]; excludePhones: string[]; limit?: number }): Promise<LeadSessionFacts[]> {
  const rows = rowsOf(await db.execute(sql`SELECT ${SESSION_COLUMNS}, barkQA FROM conversation_sessions
    WHERE createdAt >= ${new Date(input.sinceMs)} AND isBooked = 0
      AND leadSource IN (${sql.join(NEW_LEAD_SOURCES.map(s => sql`${s}`), sql`, `)})
    ORDER BY createdAt DESC LIMIT 400`));
  const excludeIds = new Set(input.excludeSessionIds), excludePhones = new Set(input.excludePhones.map(leadPhoneKey).filter(Boolean) as string[]);
  const candidates: LeadSessionFacts[] = [];
  const seenPhones = new Set<string>();
  for (const row of rows) {
    const facts = { ...sessionFacts(row), city: cityFromLeadNote(row.barkQA) };
    const key = leadPhoneKey(facts.leadPhone);
    if (!key || excludeIds.has(facts.id) || excludePhones.has(key) || seenPhones.has(key) || INTERNAL_NUMBERS.has(key)) continue;
    seenPhones.add(key);
    candidates.push(facts);
  }
  if (!candidates.length) return [];
  const firstSeen = new Map<string, number>();
  const history = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} leadPhone, MIN(createdAt) AS firstAt FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(phoneVariants(candidates.map(c => leadPhoneKey(c.leadPhone)!)).map(p => sql`${p}`), sql`, `)}) AND ${samePhone10(phoneVariants(candidates.map(c => leadPhoneKey(c.leadPhone)!)))} GROUP BY leadPhone`));
  for (const row of history) {
    const key = leadPhoneKey(row.leadPhone), at = msOf(row.firstAt);
    if (key && at !== null) firstSeen.set(key, Math.min(firstSeen.get(key) ?? at, at));
  }
  const DAY = 86_400_000;
  return candidates
    .filter(c => { const first = firstSeen.get(leadPhoneKey(c.leadPhone)!); return first === undefined || c.createdAtMs === null || first >= c.createdAtMs - DAY; })
    .slice(0, input.limit ?? 100);
}

/**
 * Tab alerts (owner-approved 2026-12-15): when staff last texted each lead, by phone key. Read only. It uses the record
 * LeadFlow already keeps for every staff text (instinct_conversation_pauses, written by LeadFlow sends and Quo-app staff
 * texts). AI texts and the "Pause AI" button are not staff texts and are left out.
 */
export async function listLastStaffTextTimes(db: Executor, phones: string[]): Promise<Map<string, number>> {
  const keys = Array.from(new Set(phones.map(leadPhoneKey).filter((p): p is string => p !== null)));
  const byPhone = new Map<string, number>();
  if (!keys.length) return byPhone;
  const rows = rowsOf(await db.execute(sql`SELECT phone, pausedAtMs FROM instinct_conversation_pauses
    WHERE phone IN (${sql.join(phoneVariants(keys).map(p => sql`${p}`), sql`, `)}) AND source IN ('leadflow', 'quo')`));
  for (const row of rows) {
    const key = leadPhoneKey(row.phone), at = num(row.pausedAtMs);
    if (key && at !== null) byPhone.set(key, Math.max(byPhone.get(key) ?? at, at));
  }
  return byPhone;
}

/** For the call webhooks: never throws, never delays the webhook. */
export function recordQuoCallEventSafely(db: Executor, call: QuoCallLike, eventType: string): void {
  recordQuoCallEvent(db, call, eventType).catch(error => {
    console.error("[LeadCalls] Could not record a Quo call with a lead:", error instanceof Error ? error.message : String(error));
  });
}
