/**
 * Staff take over a customer's texts (owner-approved 2026-12-02).
 *
 *  - When staff text a customer (Command chat, any LeadFlow page, or the Quo app), Instinct stops answering that customer for
 *    3 hours. Every further staff text starts the 3 hours again. "Pause AI" does the same; "Turn AI back on" ends it at once.
 *  - The pause belongs to the customer's phone number, so it holds in every conversation with that customer.
 *  - While staff are typing to the customer, a reply Instinct has ready waits (up to 2 minutes). If they keep typing past that,
 *    Instinct stands down; if they stop without sending, it continues after one more pause check.
 *  - If the pause cannot be read (for example the database is briefly unavailable), Instinct behaves exactly as before and the
 *    problem is logged. Nothing here sends a text or changes a booking.
 */
import { sql } from "drizzle-orm";
import { normalizePhone } from "../utils/phone";
import { wasSentByLeadflow } from "../leadflowSentTexts";

export const INSTINCT_PAUSE_MS = 3 * 60 * 60 * 1000;
/** How long one "typing" signal from Command chat counts; the composer repeats it while staff keep typing. */
export const STAFF_TYPING_SIGNAL_MS = 6_000;
export const STAFF_TYPING_MAX_WAIT_MS = 120_000;
const STAFF_TYPING_POLL_MS = 1_000;
/** A Quo-app text matching something already in the conversation within this window is LeadFlow's own text, not staff's. */
const SAME_TEXT_WINDOW_MS = 30 * 60 * 1000;

export type InstinctPauseSource = "leadflow" | "quo_app" | "button";
export interface InstinctPauseState {
  paused: boolean;
  pausedUntilMs: number | null;
  pausedAtMs: number | null;
  source: InstinctPauseSource | null;
  byName: string | null;
  resumedAtMs: number | null;
  resumedByName: string | null;
}
interface Executor { execute(query: any): Promise<any> }

const resultRows = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const num = (value: unknown): number | null => value === null || value === undefined ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const name = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, 255) : null;
/** Last 4 digits only, for log lines. */
export const maskPhone = (phone: string): string => `…${phone.replace(/[^\d]/g, "").slice(-4)}`;

export function pausePhoneKey(phone: unknown): string | null {
  return typeof phone === "string" ? normalizePhone(phone) : null;
}

const NOT_PAUSED: InstinctPauseState = { paused: false, pausedUntilMs: null, pausedAtMs: null, source: null, byName: null, resumedAtMs: null, resumedByName: null };

export async function readInstinctPause(db: Executor, phone: string, now = Date.now()): Promise<InstinctPauseState> {
  const key = pausePhoneKey(phone);
  if (!key) return NOT_PAUSED;
  const [row] = resultRows(await db.execute(sql`SELECT pausedAtMs, pausedUntilMs, source, byName, resumedAtMs, resumedByName
    FROM instinct_conversation_pauses WHERE phone = ${key} LIMIT 1`));
  if (!row) return NOT_PAUSED;
  const pausedUntilMs = num(row.pausedUntilMs);
  const source = ["leadflow", "quo_app", "button"].includes(row.source) ? row.source as InstinctPauseSource : null;
  return { paused: pausedUntilMs !== null && pausedUntilMs > now, pausedUntilMs, pausedAtMs: num(row.pausedAtMs), source,
    byName: name(row.byName), resumedAtMs: num(row.resumedAtMs), resumedByName: name(row.resumedByName) };
}

/**
 * Pause Instinct for this customer for 3 hours from `at` (the time of the staff text, or now for the button).
 * An older event never shortens a longer pause, and never re-pauses a conversation someone handed back after it.
 * Returns false when nothing was stored (an old text whose 3 hours are already over, or an unusable phone).
 */
export async function pauseInstinct(db: Executor, input: { phone: string; source: InstinctPauseSource; byName?: string | null; byAgentId?: number | null; at?: number }, now = Date.now()): Promise<boolean> {
  const key = pausePhoneKey(input.phone);
  const at = Math.min(input.at ?? now, now);
  const until = at + INSTINCT_PAUSE_MS;
  if (!key || !Number.isFinite(at) || until <= now) return false;
  const byName = name(input.byName), byAgentId = Number.isSafeInteger(input.byAgentId) ? input.byAgentId! : null;
  // pausedUntilMs is assigned last, so every condition above it still compares with the stored (old) value.
  await db.execute(sql`INSERT INTO instinct_conversation_pauses (phone, pausedAtMs, pausedUntilMs, source, byName, byAgentId, updatedAtMs)
    VALUES (${key}, ${at}, ${until}, ${input.source}, ${byName}, ${byAgentId}, ${now})
    ON DUPLICATE KEY UPDATE
      pausedAtMs = IF(VALUES(pausedAtMs) > COALESCE(resumedAtMs, 0) AND VALUES(pausedUntilMs) > pausedUntilMs, VALUES(pausedAtMs), pausedAtMs),
      source = IF(VALUES(pausedAtMs) > COALESCE(resumedAtMs, 0) AND VALUES(pausedUntilMs) > pausedUntilMs, VALUES(source), source),
      byName = IF(VALUES(pausedAtMs) > COALESCE(resumedAtMs, 0) AND VALUES(pausedUntilMs) > pausedUntilMs, VALUES(byName), byName),
      byAgentId = IF(VALUES(pausedAtMs) > COALESCE(resumedAtMs, 0) AND VALUES(pausedUntilMs) > pausedUntilMs, VALUES(byAgentId), byAgentId),
      updatedAtMs = VALUES(updatedAtMs),
      pausedUntilMs = IF(VALUES(pausedAtMs) > COALESCE(resumedAtMs, 0) AND VALUES(pausedUntilMs) > pausedUntilMs, VALUES(pausedUntilMs), pausedUntilMs)`);
  return true;
}

/** "Turn AI back on": ends the pause now and records who did it. */
export async function resumeInstinct(db: Executor, input: { phone: string; byName?: string | null }, now = Date.now()): Promise<void> {
  const key = pausePhoneKey(input.phone);
  if (!key) return;
  await db.execute(sql`UPDATE instinct_conversation_pauses SET resumedAtMs = ${now}, resumedByName = ${name(input.byName)},
    pausedUntilMs = LEAST(pausedUntilMs, ${now}), updatedAtMs = ${now} WHERE phone = ${key}`);
}

/** A staff text was sent: pause Instinct for this customer. Never throws (a send must never fail because of this). */
export async function recordStaffText(db: Executor | null | undefined, input: { phone: string; source: InstinctPauseSource; byName?: string | null; byAgentId?: number | null; at?: number }): Promise<void> {
  try {
    if (!db) throw new Error("database unavailable");
    const stored = await pauseInstinct(db, input);
    if (stored) {
      const until = new Date(Math.min(input.at ?? Date.now(), Date.now()) + INSTINCT_PAUSE_MS).toISOString();
      console.log(`[InstinctPause] ${name(input.byName) ?? "Staff"} texted ${maskPhone(input.phone)} (${input.source}) — Instinct paused for this customer until ${until}`);
    }
  } catch (error) {
    console.error(`[InstinctPause] could not record the staff text to ${maskPhone(input.phone)}:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
  }
}

/**
 * A signed-in staff member is sending a text from LeadFlow (Command chat or any LeadFlow page). Called by the existing
 * manual-send check right before the send, so the send code itself is unchanged. Finds the customer's phone from the
 * conversation when only its number is known. Never throws and never blocks or changes the send.
 */
export async function recordStaffSendSafely(input: { sessionId?: number; phone?: string; byName?: string | null; byAgentId?: number | null }): Promise<void> {
  try {
    const { getDb } = await import("../db");
    const db = await getDb();
    let phone = typeof input.phone === "string" ? input.phone : null;
    if (!phone && db && Number.isSafeInteger(input.sessionId) && input.sessionId! > 0) {
      const [row] = resultRows(await db.execute(sql`SELECT leadPhone FROM conversation_sessions WHERE id = ${input.sessionId} LIMIT 1`));
      phone = typeof row?.leadPhone === "string" ? row.leadPhone : null;
    }
    if (!phone || !pausePhoneKey(phone)) return;
    await recordStaffText(db, { phone, source: "leadflow", byName: input.byName, byAgentId: input.byAgentId });
  } catch (error) {
    console.error("[InstinctPause] could not record a LeadFlow staff text:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
  }
}

/** For Instinct: true only when a pause is in force. A read failure is logged and Instinct answers as before. */
export async function isInstinctPausedSafely(db: Executor, phone: string, now = Date.now()): Promise<boolean> {
  try { return (await readInstinctPause(db, phone, now)).paused; }
  catch (error) {
    console.error(`[InstinctPause] could not read the pause for ${maskPhone(phone)}; Instinct answers as before:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return false;
  }
}

/**
 * Is this outgoing text (reported by Quo) one that staff typed in the Quo app? Only when Quo names a staff user, LeadFlow did
 * not send it itself, and the same words are not already in the conversation from LeadFlow. When unsure it says no, so
 * Instinct is never paused by LeadFlow's own texts.
 */
export function isStaffTextFromQuoApp(input: { phone: string; text: string; sentAtMs: number; staffUser: boolean;
  history: Array<{ role?: unknown; content?: unknown; ts?: unknown }>; now?: number }): boolean {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!input.staffUser || !text) return false;
  if (wasSentByLeadflow(input.phone, text, input.now ?? Date.now())) return false;
  return !input.history.some(turn => !!turn && turn.role !== "user" && turn.role !== "customer"
    && typeof turn.content === "string" && turn.content.trim() === text
    && Math.abs(Number(turn.ts ?? 0) - input.sentAtMs) <= SAME_TEXT_WINDOW_MS);
}

// ── Typing (in memory; LeadFlow runs as one server) ──────────────────────────
const typing = new Map<string, { name: string; until: number }>();

export function noteStaffTyping(phone: string, staffName: string | null, isTyping: boolean, now = Date.now()): void {
  const key = pausePhoneKey(phone);
  if (!key) return;
  if (isTyping) typing.set(key, { name: name(staffName) ?? "Staff", until: now + STAFF_TYPING_SIGNAL_MS });
  else typing.delete(key);
}

/** The name of whoever is typing to this customer right now, or null. */
export function staffTypingNow(phone: string, now = Date.now()): string | null {
  const key = pausePhoneKey(phone);
  if (!key) return null;
  const entry = typing.get(key);
  if (!entry) return null;
  if (entry.until <= now) { typing.delete(key); return null; }
  return entry.name;
}

/** Waits while staff are typing to this customer. `stillTyping` = they were still typing when the 2 minutes ran out. */
export async function waitWhileStaffTyping(phone: string, options: { maxMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ waitedMs: number; stillTyping: boolean; typist: string | null }> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const start = now(), maxMs = options.maxMs ?? STAFF_TYPING_MAX_WAIT_MS;
  let typist = staffTypingNow(phone, start), first: string | null = typist;
  while (typist) {
    if (now() - start >= maxMs) return { waitedMs: now() - start, stillTyping: true, typist };
    await sleep(options.pollMs ?? STAFF_TYPING_POLL_MS);
    typist = staffTypingNow(phone, now());
  }
  return { waitedMs: now() - start, stillTyping: false, typist: first };
}

/** Tests only. */
export function resetStaffTypingForTests(): void { typing.clear(); }
