/**
 * No staff reply in 15 minutes (owner-approved 2026-12-05). A staff text pauses Instinct for that customer for 3 hours.
 * If the customer then texts back and nobody has texted them for 15 minutes, the AI turns back on by itself (recorded like
 * "Turn AI back on", by "Instinct (no staff reply in 15 min)") and Instinct answers the customer's latest text through the
 * normal reply path, reading the whole conversation. It applies only to a pause from a staff text: a "Pause AI" press stays
 * as staff chose. A staff text in the 15 minutes moves the pause past the customer's text, so nothing happens.
 * Runs from the existing 2-minute ETA job. The normal reply path re-checks that this text is still the latest turn and
 * claims it once, so a customer is never answered twice. Logged as [InstinctNoStaffReply].
 */
import { sql } from "drizzle-orm";
import type { CustomerSmsInput } from "./claudeCustomerSms";
import { customerSmsTurnAfter } from "./customerSmsFreshness";
import { maskPhone } from "./conversationPause";

export const STAFF_REPLY_WAIT_MS = 15 * 60_000;
export const NO_STAFF_REPLY_RESUMED_BY = "Instinct (no staff reply in 15 min)";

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
      const sessions = rows(await db.execute(sql`SELECT id, messageHistory, lastInboundPhoneNumberId FROM conversation_sessions
        WHERE leadPhone = ${phone} ORDER BY updatedAt DESC LIMIT 5`));
      let best: { sessionId: number; text: NonNullable<ReturnType<typeof unansweredCustomerText>>; line: string } | null = null;
      for (const session of sessions) {
        const text = unansweredCustomerText(session.messageHistory);
        const line = text?.receivingPhoneNumberId ?? (typeof session.lastInboundPhoneNumberId === "string" ? session.lastInboundPhoneNumberId : null);
        // The customer texted after the staff text, and that text has waited 15 minutes with nothing sent since.
        if (!text || !line || text.ts <= pausedAtMs || text.ts > now - STAFF_REPLY_WAIT_MS) continue;
        if (!best || text.ts > best.text.ts) best = { sessionId: Number(session.id), text, line };
      }
      if (!best) continue;
      // Turn the AI back on only if the pause is still the same one (a staff text or Pause AI since then wins).
      const result = await db.execute(sql`UPDATE instinct_conversation_pauses SET resumedAtMs = ${now}, resumedByName = ${NO_STAFF_REPLY_RESUMED_BY},
        pausedUntilMs = LEAST(pausedUntilMs, ${now}), updatedAtMs = ${now}
        WHERE phone = ${phone} AND source = 'leadflow' AND pausedAtMs = ${pausedAtMs} AND pausedUntilMs > ${now}`);
      if (Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0) !== 1) continue;
      resumed++;
      log(`no staff reply for 15 min to ${maskPhone(phone)} (session ${best.sessionId}) — AI turned back on; Instinct answers the latest text`);
      const input: CustomerSmsInput = { sessionId: best.sessionId, providerMessageId: best.text.id, fromPhone: phone, receivingPhoneNumberId: best.line,
        inboundText: best.text.text, createdAt: new Date(best.text.ts).toISOString(), receivedAt: now, isCleaner: false, direction: "incoming" };
      // In the background: writing the reply can take a while and must not hold up the 2-minute job.
      void dispatch(input).then(outcome => log(`session ${best!.sessionId}: reply ${outcome.outcome}`))
        .catch(error => console.error(`[InstinctNoStaffReply] session ${best!.sessionId}: reply failed:`, error instanceof Error ? error.message.slice(0, 200) : "unknown"));
    } catch (error) {
      console.error(`[InstinctNoStaffReply] check failed for ${maskPhone(phone)}:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
    }
  }
  return { checked: pauses.length, resumed };
}
