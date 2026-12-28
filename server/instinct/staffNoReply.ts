/**
 * No staff reply in 15 minutes (owner-approved 2026-12-05). A staff text pauses Instinct for that customer.
 * If the customer then texts back and nobody has texted them for 15 minutes, the AI turns back on by itself (recorded like
 * "Turn AI back on", by "Instinct (no staff reply in 15 min)") and Instinct answers the customer's latest text through the
 * normal reply path, reading the whole conversation. It applies only to a pause from a staff text: a "Pause AI" press stays
 * as staff chose. A staff text in the 15 minutes moves the pause past the customer's text, so nothing happens.
 *
 * Pause ended (owner-approved 2026-12-24): the pause now lasts 15 minutes (any staff text, a Quo-app text or "Pause AI").
 * When it ends and the customer's text from during the pause still has no reply, Instinct answers it, recorded as
 * "Instinct (pause ended)". Only pauses that ended in the last 30 minutes are looked at, so old conversations are never
 * answered late.
 *
 * Runs from the existing 2-minute ETA job. The normal reply path re-checks that this text is still the latest turn and
 * claims it once, so a customer is never answered twice. Logged as [InstinctNoStaffReply].
 */
import { sql } from "drizzle-orm";
import { samePhone10 } from "../leads/phone10";
import type { CustomerSmsInput } from "./claudeCustomerSms";
import { customerSmsTurnAfter } from "./customerSmsFreshness";
import { maskPhone } from "./conversationPause";

export const STAFF_REPLY_WAIT_MS = 15 * 60_000;
export const NO_STAFF_REPLY_RESUMED_BY = "Instinct (no staff reply in 15 min)";
export const PAUSE_ENDED_RESUMED_BY = "Instinct (pause ended)";
/** Pauses that ended longer ago than this are left alone (so a release never answers old conversations). */
export const PAUSE_ENDED_LOOKBACK_MS = 30 * 60_000;

interface Executor { execute(query: any): Promise<any> }
const rows = (result: any): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
const log = (message: string) => console.log(`[InstinctNoStaffReply] ${message}`);
// Any text sent to the customer (Instinct, staff, an automatic message) counts as an answer.
const CONVERSATION_ROLES = new Set(["user", "customer", "assistant", "agent", "office", "system_outbound"]);
const turnIds = (turn: any): string[] => {
  let meta = turn.metadata;
  if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = null; } }
  return Array.from(new Set([turn, meta].filter(value => value && typeof value === "object")
    .flatMap(value => [value.opMsgId, value.openPhoneId, value.openPhoneMessageId, value.providerMessageId]).filter(id => typeof id === "string" && id)));
};

/** The customer's latest text in this conversation, when nothing was sent to them after it. */
export function unansweredCustomerText(messageHistory: unknown): { id: string; text: string; ts: number; receivingPhoneNumberId: string | null } | null {
  let history: unknown;
  try { history = typeof messageHistory === "string" ? JSON.parse(messageHistory) : messageHistory; } catch { return null; }
  if (!Array.isArray(history)) return null;
  const turns = history.filter(turn => turn && typeof turn === "object" && CONVERSATION_ROLES.has(turn.role));
  let latest: any = null;
  for (const turn of turns) if (!latest || customerSmsTurnAfter(history, turn, latest)) latest = turn;
  if (!latest || !["user", "customer"].includes(latest.role) || typeof latest.content !== "string" || !latest.content.trim()) return null;
  const ids = turnIds(latest);
  if (ids.length !== 1 || typeof latest.ts !== "number" || !Number.isFinite(latest.ts)) return null;
  const line = typeof latest.receivingPhoneNumberId === "string" ? latest.receivingPhoneNumberId : typeof latest.phoneNumberId === "string" ? latest.phoneNumberId : null;
  return { id: ids[0], text: latest.content, ts: latest.ts, receivingPhoneNumberId: line };
}

type WaitingText = { sessionId: number; text: NonNullable<ReturnType<typeof unansweredCustomerText>>; line: string };
const affected = (result: any): number => Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);

/** The customer's latest unanswered text across their recent conversations, when its time passes `fits`. */
async function latestUnansweredText(db: Executor, phone: string, fits: (ts: number) => boolean): Promise<WaitingText | null> {
  const sessions = rows(await db.execute(sql`SELECT id, messageHistory, lastInboundPhoneNumberId FROM conversation_sessions
    WHERE leadPhone = ${phone} AND ${samePhone10([phone])} ORDER BY updatedAt DESC LIMIT 5`));
  let best: WaitingText | null = null;
  for (const session of sessions) {
    const text = unansweredCustomerText(session.messageHistory);
    const line = text?.receivingPhoneNumberId ?? (typeof session.lastInboundPhoneNumberId === "string" ? session.lastInboundPhoneNumberId : null);
    if (!text || !line || !fits(text.ts)) continue;
    if (!best || text.ts > best.text.ts) best = { sessionId: Number(session.id), text, line };
  }
  return best;
}

/** Hand the text to Instinct's normal reply path, in the background (writing the reply must not hold up the 2-minute job). */
function answer(dispatch: (input: CustomerSmsInput) => Promise<{ outcome: string }>, phone: string, best: WaitingText, now: number): void {
  const input: CustomerSmsInput = { sessionId: best.sessionId, providerMessageId: best.text.id, fromPhone: phone, receivingPhoneNumberId: best.line,
    inboundText: best.text.text, createdAt: new Date(best.text.ts).toISOString(), receivedAt: now, isCleaner: false, direction: "incoming" };
  void dispatch(input).then(outcome => log(`session ${best.sessionId}: reply ${outcome.outcome}`))
    .catch(error => console.error(`[InstinctNoStaffReply] session ${best.sessionId}: reply failed:`, error instanceof Error ? error.message.slice(0, 200) : "unknown"));
}

export interface StaffNoReplyDeps {
  now?: () => number;
  /** Instinct's normal reply path (default: the same one an incoming text uses). */
  dispatch?: (input: CustomerSmsInput) => Promise<{ outcome: string }>;
}

export async function runStaffNoReplyFollowUps(db: Executor, deps: StaffNoReplyDeps = {}): Promise<{ checked: number; resumed: number }> {
  const now = (deps.now ?? Date.now)();
  const dispatch = deps.dispatch ?? (async (input: CustomerSmsInput) => (await import("./claudeCustomerSmsApplication")).dispatchClaudeCustomerSms(input));
  // Paused by a staff text, still paused, and the staff text is at least 15 minutes old.
  const pauses = rows(await db.execute(sql`SELECT phone, pausedAtMs FROM instinct_conversation_pauses
    WHERE source = 'leadflow' AND pausedUntilMs > ${now} AND pausedAtMs <= ${now - STAFF_REPLY_WAIT_MS} ORDER BY pausedAtMs LIMIT 100`));
  let resumed = 0;
  for (const pause of pauses) {
    const phone = String(pause.phone), pausedAtMs = Number(pause.pausedAtMs);
    try {
      // The customer texted after the staff text, and that text has waited 15 minutes with nothing sent since.
      const best = await latestUnansweredText(db, phone, ts => ts > pausedAtMs && ts <= now - STAFF_REPLY_WAIT_MS);
      if (!best) continue;
      // Turn the AI back on only if the pause is still the same one (a staff text or Pause AI since then wins).
      const result = await db.execute(sql`UPDATE instinct_conversation_pauses SET resumedAtMs = ${now}, resumedByName = ${NO_STAFF_REPLY_RESUMED_BY},
        pausedUntilMs = LEAST(pausedUntilMs, ${now}), updatedAtMs = ${now}
        WHERE phone = ${phone} AND source = 'leadflow' AND pausedAtMs = ${pausedAtMs} AND pausedUntilMs > ${now}`);
      if (affected(result) !== 1) continue;
      resumed++;
      log(`no staff reply for 15 min to ${maskPhone(phone)} (session ${best.sessionId}) — AI turned back on; Instinct answers the latest text`);
      answer(dispatch, phone, best, now);
    } catch (error) {
      console.error(`[InstinctNoStaffReply] check failed for ${maskPhone(phone)}:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
    }
  }

  // Pause ended (owner, 2026-12-24): any pause (staff text, Quo-app text, Pause AI) that ended in the last 30 minutes and was
  // not already handed back, where the customer texted during the pause and still has no reply.
  const ended = rows(await db.execute(sql`SELECT phone, pausedAtMs, pausedUntilMs FROM instinct_conversation_pauses
    WHERE pausedUntilMs <= ${now} AND pausedUntilMs > ${now - PAUSE_ENDED_LOOKBACK_MS}
      AND (resumedAtMs IS NULL OR resumedAtMs < pausedAtMs) ORDER BY pausedUntilMs LIMIT 100`));
  for (const pause of ended) {
    const phone = String(pause.phone), pausedAtMs = Number(pause.pausedAtMs), pausedUntilMs = Number(pause.pausedUntilMs);
    try {
      const best = await latestUnansweredText(db, phone, ts => ts > pausedAtMs && ts < pausedUntilMs);
      if (!best) continue;
      // Record it once, only if the pause is still the same ended one (a new staff text since then wins).
      const result = await db.execute(sql`UPDATE instinct_conversation_pauses SET resumedAtMs = ${now}, resumedByName = ${PAUSE_ENDED_RESUMED_BY}, updatedAtMs = ${now}
        WHERE phone = ${phone} AND pausedAtMs = ${pausedAtMs} AND pausedUntilMs = ${pausedUntilMs} AND pausedUntilMs <= ${now}
          AND (resumedAtMs IS NULL OR resumedAtMs < pausedAtMs)`);
      if (affected(result) !== 1) continue;
      resumed++;
      log(`pause ended for ${maskPhone(phone)} (session ${best.sessionId}) with a customer text waiting — Instinct answers it`);
      answer(dispatch, phone, best, now);
    } catch (error) {
      console.error(`[InstinctNoStaffReply] pause-ended check failed for ${maskPhone(phone)}:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
    }
  }
  return { checked: pauses.length + ended.length, resumed };
}
