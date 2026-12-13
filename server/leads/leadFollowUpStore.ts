/**
 * Lead follow-ups (owner-approved 2026-12-13): "I have to check with my husband" → a follow-up on a day.
 *
 *  - Instinct notes one from the lead's text (leadFollowUp in its answer); staff set one with "Follow up…" on the lead card.
 *  - Kept in the existing lead_call_attempts table (no new table or column) as rows with source "followup":
 *    callbackAtMs = when it is due, resultNote = the reason, agentName = who set it, startedAtMs = when it was set,
 *    result "followup" while open, "followup_done" (Done) or "followup_replaced" (a newer follow-up replaced it).
 *    These rows are never read as calls (listLeadCalls leaves them out). They are written with direction "outgoing" and
 *    outcome "office_missed" so that older LeadFlow code (after a code rollback) never counts one as a call to the lead.
 *  - Nothing here sends a text, places a call or changes a booking.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { leadPhoneKey } from "./leadCallStore";
import type { LeadFollowUpFacts } from "./leadFollowUpRules";
import { noteDueAt, type LeadFollowUpNote } from "./leadFollowUpNote";

interface Executor { execute(query: any): Promise<any> }

export const FOLLOW_UP_SOURCE = "followup";
export const INSTINCT_FOLLOW_UP_BY = "Instinct";
/** Open follow-ups older than this (by when they were set) are no longer shown. */
export const FOLLOW_UP_MAX_AGE_MS = 120 * 86_400_000;
/** The latest a follow-up can be set for. */
export const FOLLOW_UP_MAX_AHEAD_MS = 180 * 86_400_000;

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const affectedOf = (result: any): number => Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);
const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const text = (value: unknown, max = 255): string | null => typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").slice(0, max) : null;

export interface StoredFollowUp extends LeadFollowUpFacts {
  key: string; sessionId: number | null; leadPhone: string;
}

export interface SetFollowUpInput {
  phone: string; sessionId: number | null; dueAtMs: number; reason?: string | null;
  byName: string; byAgentId: number | null;
  /** When it was set (Instinct: the customer's message). Defaults to now. */
  setAtMs?: number;
}

/** Save a follow-up for the lead, replacing any open one. Sends nothing. */
export async function setLeadFollowUp(db: Executor, input: SetFollowUpInput, now = Date.now()): Promise<StoredFollowUp> {
  const leadPhone = leadPhoneKey(input.phone);
  if (!leadPhone) throw new Error("This lead has no usable phone number.");
  const dueAtMs = num(input.dueAtMs);
  if (dueAtMs === null || dueAtMs <= now - 60_000) throw new Error("Pick a follow-up time in the future.");
  if (dueAtMs > now + FOLLOW_UP_MAX_AHEAD_MS) throw new Error("Pick a follow-up time within the next 6 months.");
  const setAtMs = Math.min(num(input.setAtMs) ?? now, now);
  const reason = text(input.reason ?? null, 120);
  const byName = text(input.byName) ?? "Staff";
  const sessionId = input.sessionId !== null && Number.isSafeInteger(input.sessionId) && input.sessionId > 0 ? input.sessionId : null;
  const key = `followup:${randomUUID()}`;
  await db.execute(sql`UPDATE lead_call_attempts SET result = 'followup_replaced', resultByName = ${byName}, endedAtMs = ${now}, updatedAtMs = ${now}
    WHERE source = ${FOLLOW_UP_SOURCE} AND leadPhone = ${leadPhone} AND result = 'followup'`);
  await db.execute(sql`INSERT INTO lead_call_attempts
      (callKey, source, sessionId, leadPhone, direction, agentId, agentName, startedAtMs, outcome, result, resultNote, callbackAtMs, createdAtMs, updatedAtMs)
    VALUES (${key}, ${FOLLOW_UP_SOURCE}, ${sessionId}, ${leadPhone}, 'outgoing', ${input.byAgentId}, ${byName}, ${setAtMs}, 'office_missed',
      'followup', ${reason}, ${dueAtMs}, ${now}, ${now})`);
  return { key, sessionId, leadPhone, dueAtMs, setAtMs, reason, byName };
}

/** "Done" on a follow-up: closes the lead's open follow-up. Returns false when there was none. Sends nothing. */
export async function finishLeadFollowUp(db: Executor, input: { phone: string; byName: string }, now = Date.now()): Promise<boolean> {
  const leadPhone = leadPhoneKey(input.phone);
  if (!leadPhone) throw new Error("This lead has no usable phone number.");
  const result = await db.execute(sql`UPDATE lead_call_attempts SET result = 'followup_done', resultByName = ${text(input.byName) ?? "Staff"}, endedAtMs = ${now}, updatedAtMs = ${now}
    WHERE source = ${FOLLOW_UP_SOURCE} AND leadPhone = ${leadPhone} AND result = 'followup'`);
  return affectedOf(result) > 0;
}

function storedFollowUp(row: any): StoredFollowUp {
  return {
    key: String(row.callKey), sessionId: num(row.sessionId), leadPhone: String(row.leadPhone), dueAtMs: num(row.callbackAtMs) ?? 0,
    setAtMs: num(row.startedAtMs) ?? 0, reason: text(row.resultNote, 120), byName: text(row.agentName),
  };
}

/** Open follow-ups of these leads (by phone or conversation), newest first. */
export async function listOpenLeadFollowUps(db: Executor, input: { phones: string[]; sessionIds: number[] }, now = Date.now()): Promise<StoredFollowUp[]> {
  const phones = Array.from(new Set(input.phones.map(leadPhoneKey).filter((p): p is string => p !== null))).slice(0, 2000);
  const sessionIds = Array.from(new Set(input.sessionIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 2000);
  if (!phones.length && !sessionIds.length) return [];
  const where = [
    phones.length ? sql`leadPhone IN (${sql.join(phones.map(p => sql`${p}`), sql`, `)})` : null,
    sessionIds.length ? sql`sessionId IN (${sql.join(sessionIds.map(id => sql`${id}`), sql`, `)})` : null,
  ].filter(Boolean);
  const rows = rowsOf(await db.execute(sql`SELECT callKey, sessionId, leadPhone, agentName, startedAtMs, resultNote, callbackAtMs
    FROM lead_call_attempts WHERE source = ${FOLLOW_UP_SOURCE} AND result = 'followup' AND startedAtMs >= ${now - FOLLOW_UP_MAX_AGE_MS}
      AND (${sql.join(where as any[], sql` OR `)})
    ORDER BY startedAtMs DESC LIMIT 2000`));
  return rows.map(storedFollowUp);
}

/** Every open follow-up (for leads that are no longer on the Command chat list), newest first. */
export async function listAllOpenLeadFollowUps(db: Executor, limit = 200, now = Date.now()): Promise<StoredFollowUp[]> {
  const rows = rowsOf(await db.execute(sql`SELECT callKey, sessionId, leadPhone, agentName, startedAtMs, resultNote, callbackAtMs
    FROM lead_call_attempts WHERE source = ${FOLLOW_UP_SOURCE} AND result = 'followup' AND startedAtMs >= ${now - FOLLOW_UP_MAX_AGE_MS}
    ORDER BY startedAtMs DESC LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`));
  return rows.map(storedFollowUp);
}

/** The newest open follow-up for one lead (matched by conversation or phone). */
export function followUpFor(followUps: StoredFollowUp[], sessionId: number | null, phoneKey: string | null): StoredFollowUp | null {
  return followUps
    .filter(item => (sessionId !== null && item.sessionId === sessionId) || (phoneKey !== null && item.leadPhone === phoneKey))
    .reduce<StoredFollowUp | null>((latest, item) => !latest || item.setAtMs > latest.setAtMs ? item : latest, null);
}

/** Instinct's follow-up note on a lead's text, saved as the lead's follow-up (set at the time of that text). Sends nothing. */
export async function saveInstinctLeadFollowUp(db: Executor, input: { phone: string; sessionId: number | null; receivedAtMs: number; note: LeadFollowUpNote }, now = Date.now()): Promise<StoredFollowUp> {
  const receivedAtMs = Number.isFinite(input.receivedAtMs) ? Math.min(input.receivedAtMs, now) : now;
  return setLeadFollowUp(db, {
    phone: input.phone, sessionId: input.sessionId, dueAtMs: Math.max(noteDueAt(input.note, receivedAtMs), now),
    reason: input.note.reason, byName: INSTINCT_FOLLOW_UP_BY, byAgentId: null, setAtMs: receivedAtMs,
  }, now);
}
