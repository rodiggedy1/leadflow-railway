/**
 * Lead history side panel (owner-approved 2026-12-24): when someone taps a person in the "Leads right now" card, a panel
 * on the right shows that lead's calls and texts on one list, newest first.
 *
 *  - Texts: every text in the lead's conversations (conversation_sessions.messageHistory, the same history the texts
 *    drawer shows). Automatic follow-up texts are already written there when they are sent, so they show up once.
 *    Internal notes and system lines are left out.
 *  - Calls: Quo-app and office-bridge calls (lead_call_attempts / twilio_lead_bridges, via listLeadCalls) with any result
 *    staff saved, plus calls Madison answered (voice_calls) with her summary.
 *
 * Read only: every statement here is a SELECT. Nothing sends, calls or changes anything.
 */
import { sql } from "drizzle-orm";
import { smsSenderLabel } from "../../shared/smsSenderProvenance";
import { leadPhoneKey, listLeadCalls, type StoredAttempt } from "./leadCallStore";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
};
const clean = (value: unknown, max: number): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const phoneVariants = (key: string) => [`+1${key}`, key, `1${key}`];

/** The most items the panel lists (newest kept). */
export const MAX_HISTORY_ITEMS = 300;
const MAX_TEXT_CHARS = 2000;

export type LeadHistoryText = { kind: "text"; id: string; atMs: number; from: "them" | "us"; sender: string | null; body: string; media: number };
export type LeadHistoryCall = {
  kind: "call"; id: string; atMs: number; direction: "incoming" | "outgoing"; by: string | null; via: "quo" | "office" | "madison";
  outcome: string; durationSec: number | null; result: string | null; note: string | null; summary: string | null;
};
export type LeadHistoryItem = LeadHistoryText | LeadHistoryCall;
export type LeadHistoryView = {
  name: string | null; phone: string | null; items: LeadHistoryItem[]; counts: { texts: number; calls: number }; more: number; generatedAtMs: number;
};

export type HistorySession = { id: number; messageHistory: unknown };
export type MadisonCallRow = { id: number; createdAtMs: number; durationSec: number | null; outcome: string | null; summary: string | null };

const THEM = new Set(["user", "customer"]);
const US = new Set(["assistant", "admin", "staff"]);

/** Pure: the texts in one conversation's saved history (notes and system lines left out). Exported for tests. */
export function historyTexts(sessionId: number, messageHistory: unknown): LeadHistoryText[] {
  let parsed: unknown = messageHistory;
  if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch { return []; } }
  if (!Array.isArray(parsed)) return [];
  const texts: LeadHistoryText[] = [];
  parsed.forEach((raw: any, index) => {
    const role = typeof raw?.role === "string" ? raw.role : "";
    const from = THEM.has(role) ? "them" : US.has(role) ? "us" : null;
    const atMs = typeof raw?.ts === "number" && Number.isFinite(raw.ts) ? raw.ts : typeof raw?.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
    if (!from || !Number.isFinite(atMs)) return;
    const body = typeof raw?.content === "string" ? raw.content.slice(0, MAX_TEXT_CHARS) : "";
    const media = Array.isArray(raw?.media) ? raw.media.length : 0;
    if (!body.trim() && !media) return;
    // Same sender line as the texts drawer ("Name · Claude draft", "Claude AI · Automatic", otherwise the sender's name).
    const sender = from === "us" ? smsSenderLabel({ role: "assistant", senderName: typeof raw?.senderName === "string" ? raw.senderName : undefined, smsProvenance: raw?.smsProvenance, opMsgId: typeof raw?.opMsgId === "string" ? raw.opMsgId : undefined }, "Agent") : null;
    texts.push({ kind: "text", id: `t:${sessionId}:${index}`, atMs, from, sender, body, media });
  });
  return texts;
}

/** Pure: a stored call as a history item. */
function callItem(call: StoredAttempt): LeadHistoryCall {
  return {
    kind: "call", id: `c:${call.callKey}`, atMs: call.startedAtMs, direction: call.direction, by: call.agentName,
    via: call.source === "bridge" ? "office" : "quo", outcome: call.outcome, durationSec: call.durationSec,
    result: call.result, note: call.resultNote, summary: null,
  };
}

/** Pure: puts the lead's texts and calls on one list, newest first, without repeats. Exported for tests. */
export function buildLeadHistory(input: {
  name: string | null; phone: string | null; sessions: HistorySession[]; calls: StoredAttempt[]; madisonCalls: MadisonCallRow[]; nowMs: number;
}): LeadHistoryView {
  const seen = new Set<string>();
  const texts: LeadHistoryText[] = [];
  for (const session of input.sessions) {
    for (const text of historyTexts(session.id, session.messageHistory)) {
      // The same text can sit in two conversations for one phone; list it once.
      const key = `${text.from}|${text.atMs}|${text.body}`;
      if (seen.has(key)) continue;
      seen.add(key);
      texts.push(text);
    }
  }
  const callKeys = new Set<string>();
  const calls: LeadHistoryCall[] = [];
  for (const call of input.calls) {
    if (callKeys.has(call.callKey)) continue;
    callKeys.add(call.callKey);
    calls.push(callItem(call));
  }
  for (const row of input.madisonCalls) {
    calls.push({
      kind: "call", id: `v:${row.id}`, atMs: row.createdAtMs, direction: "incoming", by: "Madison", via: "madison",
      outcome: row.outcome ?? "no_action", durationSec: row.durationSec, result: null, note: null, summary: row.summary,
    });
  }
  const all: LeadHistoryItem[] = [...texts, ...calls].sort((a, b) => b.atMs - a.atMs || a.id.localeCompare(b.id));
  return {
    name: input.name, phone: input.phone, items: all.slice(0, MAX_HISTORY_ITEMS), counts: { texts: texts.length, calls: calls.length },
    more: Math.max(0, all.length - MAX_HISTORY_ITEMS), generatedAtMs: input.nowMs,
  };
}

/** Reads one lead's calls and texts (by its conversation and/or phone). Only SELECTs. */
export async function readLeadHistory(db: Executor, input: { sessionId: number | null; phone: string | null }, now = Date.now()): Promise<LeadHistoryView> {
  const sessionId = input.sessionId !== null && Number.isSafeInteger(input.sessionId) && input.sessionId > 0 ? input.sessionId : null;
  let key = leadPhoneKey(input.phone);
  let name: string | null = null;
  if (sessionId !== null) {
    const [row] = rowsOf(await db.execute(sql`SELECT leadPhone, leadName FROM conversation_sessions WHERE id = ${sessionId} LIMIT 1`));
    if (row) { key = key ?? leadPhoneKey(row.leadPhone); name = clean(row.leadName, 120); }
  }
  if (!key && sessionId === null) return buildLeadHistory({ name: null, phone: null, sessions: [], calls: [], madisonCalls: [], nowMs: now });

  const where = [
    sessionId !== null ? sql`id = ${sessionId}` : null,
    key ? sql`leadPhone IN (${sql.join(phoneVariants(key).map(p => sql`${p}`), sql`, `)})` : null,
  ].filter(Boolean);
  const sessionRows = rowsOf(await db.execute(sql`SELECT id, leadName, messageHistory FROM conversation_sessions
    WHERE ${sql.join(where as any[], sql` OR `)} ORDER BY createdAt DESC LIMIT 20`));
  const sessions: HistorySession[] = sessionRows.map(row => ({ id: Number(row.id), messageHistory: row.messageHistory }));
  name = name ?? sessionRows.map(row => clean(row.leadName, 120)).find(Boolean) ?? null;
  const sessionIds = sessions.map(session => session.id);

  const calls = await listLeadCalls(db, { phones: key ? [key] : [], sessionIds, sinceMs: 0 }, now);
  const voiceWhere = [
    sessionIds.length ? sql`sessionId IN (${sql.join(sessionIds.map(id => sql`${id}`), sql`, `)})` : null,
    key ? sql`callerPhone IN (${sql.join(phoneVariants(key).map(p => sql`${p}`), sql`, `)})` : null,
  ].filter(Boolean);
  const madisonCalls: MadisonCallRow[] = voiceWhere.length ? rowsOf(await db.execute(sql`SELECT id, durationSeconds, outcome, summary, createdAt
    FROM voice_calls WHERE ${sql.join(voiceWhere as any[], sql` OR `)} ORDER BY createdAt DESC LIMIT 100`)).map(row => ({
    id: Number(row.id), createdAtMs: msOf(row.createdAt) ?? 0, durationSec: row.durationSeconds === null || row.durationSeconds === undefined ? null : Number(row.durationSeconds),
    outcome: clean(row.outcome, 50), summary: clean(row.summary, 1500),
  })) : [];

  return buildLeadHistory({ name, phone: key ? `+1${key}` : null, sessions, calls, madisonCalls, nowMs: now });
}
