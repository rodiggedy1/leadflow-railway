/**
 * Staff take over a customer's texts (owner-approved 2026-12-02, simplified the same day).
 *
 *  - When staff send a text from LeadFlow (Command chat or any LeadFlow page), Instinct stops answering that customer for
 *    15 minutes (owner, 2026-12-24; was 3 hours). Every further staff text starts the 15 minutes again. "Pause AI" does the same; "Turn AI back on" ends it at once.
 *  - The pause belongs to the customer's phone number, so it holds in every conversation with that customer.
 *  - If the pause cannot be read (for example the database is briefly unavailable), Instinct behaves exactly as before and the
 *    problem is logged. Nothing here sends a text or changes a booking.
 */
import { sql } from "drizzle-orm";
import { normalizePhone } from "../utils/phone";

// Owner, 2026-12-24: 15 minutes (was 3 hours). When it ends, a customer text still waiting is answered (staffNoReply.ts).
export const INSTINCT_PAUSE_MS = 15 * 60 * 1000;

// "quo": a staff text typed in the Quo app (owner, 2026-12-08; see quoStaffTexts.ts).
export type InstinctPauseSource = "leadflow" | "button" | "quo";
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
  const source = ["leadflow", "button", "quo"].includes(row.source) ? row.source as InstinctPauseSource : null;
  return { paused: pausedUntilMs !== null && pausedUntilMs > now, pausedUntilMs, pausedAtMs: num(row.pausedAtMs), source,
    byName: name(row.byName), resumedAtMs: num(row.resumedAtMs), resumedByName: name(row.resumedByName) };
}

/**
 * Pause Instinct for this customer for 15 minutes from `at` (the time of the staff text, or now for the button).
 * An older event never shortens a longer pause, and never re-pauses a conversation someone handed back after it.
 * Returns false when nothing was stored (an old text whose 15 minutes are already over, or an unusable phone).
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
