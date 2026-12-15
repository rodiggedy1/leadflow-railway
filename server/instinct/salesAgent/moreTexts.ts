/**
 * The salesperson's 2nd and 3rd texts (owner-approved 2026-12-15). The first text of a reply goes through the existing
 * text service exactly as before (claim, checks, staff pause, the Quo send, saved in the conversation). Only after it was
 * accepted, each further text follows about 2 seconds later, but only if, right before each one:
 *  - the salesperson switch and the text service are still on;
 *  - the AI is not paused for this customer (a staff text or "Pause AI");
 *  - the customer has not texted again, nobody else has texted them since (staff, another automatic text), and they
 *    have not opted out.
 * Otherwise the rest is not sent (never an error, never a staff task: the customer already has the first text).
 * Each text is sent with the existing sendSms (so it is noted as LeadFlow's own text and never pauses the AI as a staff
 * text would) and saved in the conversation with Quo's message ID, the same way as the first one (Command Chat is
 * refreshed). It runs in the background while the conversation is still held for this text, so the customer's next text
 * is answered after it, seeing these texts.
 */
import { sql } from "drizzle-orm";
import { normalizePhone } from "../../utils/phone";
import { customerSmsHistory, customerSmsIds, customerSmsTurnAfter } from "../customerSmsFreshness";

type Db = NonNullable<Awaited<ReturnType<typeof import("../../db").getDb>>>;
const rowsOf = (result: unknown): Record<string, any>[] => { const value = (result as any)?.[0]; return Array.isArray(value) ? value : []; };

/** Pause between texts, like a person sending a second text. */
export const MORE_TEXTS_GAP_MS = 2_000;
const SEND_TIMEOUT_MS = 30_000;

export interface MoreTextsTarget {
  sessionId: number;
  /** The customer (E.164). */
  customerPhone: string;
  receivingPhoneNumberId: string;
  receivingPhoneNumber: string;
  /** Quo ID of the customer's text being answered. */
  answeringMessageId: string;
}
export interface MoreTextsDeps {
  send(input: { to: string; content: string; fromNumberId: string }): Promise<{ success: boolean; messageId?: string; error?: string }>;
  /** Null when the next text may go; otherwise why not (a short code for the log). */
  mayContinue(target: MoreTextsTarget, ownMessageIds: string[]): Promise<string | null>;
  record(target: MoreTextsTarget, text: string, messageId: string): Promise<void>;
  /** Quo's ID of the first text (sent and saved by the text service), or null if it isn't recorded as sent. */
  firstTextId(target: MoreTextsTarget): Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  gapMs?: number;
  nowMs?: () => number;
}
export interface MoreTextsResult {
  sent: Array<{ messageId: string; sendMs: number }>;
  /** Why the remaining texts were not sent, or null when all were. */
  stopped: string | null;
}

/** Sends `texts` (the 2nd, 3rd…) after the first text, `firstMessageId`, was accepted. Never throws. */
export async function sendMoreTexts(texts: string[], target: MoreTextsTarget, firstMessageId: string | null, deps: MoreTextsDeps): Promise<MoreTextsResult> {
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const now = deps.nowMs ?? Date.now;
  const own = firstMessageId ? [firstMessageId] : [];
  const sent: MoreTextsResult["sent"] = [];
  for (const text of texts) {
    try {
      await sleep(deps.gapMs ?? MORE_TEXTS_GAP_MS);
      const reason = await deps.mayContinue(target, own);
      if (reason) return { sent, stopped: reason };
      const started = now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let response: Awaited<ReturnType<MoreTextsDeps["send"]>>;
      try {
        response = await Promise.race([deps.send({ to: target.customerPhone, content: text, fromNumberId: target.receivingPhoneNumberId }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("SEND_TIMEOUT")), SEND_TIMEOUT_MS); })]);
      } finally { if (timer) clearTimeout(timer); }
      if (!response.success || typeof response.messageId !== "string" || !response.messageId.trim()) return { sent, stopped: "SEND_FAILED" };
      own.push(response.messageId);
      sent.push({ messageId: response.messageId, sendMs: now() - started });
      await deps.record(target, text, response.messageId);
    } catch (error) {
      const code = error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "ERROR";
      console.error(`[SalesAgent] session ${target.sessionId}: further text stopped (${code}):`, error instanceof Error ? error.message.slice(0, 160) : "unknown");
      return { sent, stopped: code };
    }
  }
  return { sent, stopped: null };
}

const CUSTOMER_ROLES = new Set(["user", "customer"]);
const OUR_ROLES = new Set(["assistant", "agent", "office", "admin", "staff"]);

/** The conversation check before each further text (read-only). Null = it may go. */
export function conversationStopReason(session: Record<string, any> | undefined, target: MoreTextsTarget, ownMessageIds: string[]): string | null {
  if (!session || normalizePhone(session.leadPhone) !== target.customerPhone) return "CONVERSATION_CHANGED";
  if (Number(session.smsOptOut) !== 0) return "OPTED_OUT";
  const history = customerSmsHistory(session.messageHistory);
  if (!history) return "CONVERSATION_UNREADABLE";
  const anchor = history.find(turn => CUSTOMER_ROLES.has(turn.role) && customerSmsIds(turn).includes(target.answeringMessageId));
  if (!anchor) return "CONVERSATION_CHANGED";
  const own = new Set(ownMessageIds);
  for (const turn of history) {
    if (turn === anchor || !customerSmsTurnAfter(history, turn, anchor)) continue;
    if (CUSTOMER_ROLES.has(turn.role)) return "CUSTOMER_TEXTED_AGAIN";
    if (OUR_ROLES.has(turn.role) && !customerSmsIds(turn).some(id => own.has(id))) return "ANOTHER_TEXT_SENT";
  }
  return null;
}

/** The live checks and saving, on LeadFlow's database and services. */
export function databaseMoreTextsDeps(db: Db, switchOn: () => Promise<boolean>): MoreTextsDeps {
  return {
    send: async input => (await import("../../openphone")).sendSms(input),
    firstTextId: async target => {
      const [draft] = rowsOf(await db.execute(sql`SELECT outboundOpenPhoneId FROM madison_sms_drafts WHERE inboundOpenPhoneId = ${target.answeringMessageId}
        AND status = 'SENT' LIMIT 1`));
      return typeof draft?.outboundOpenPhoneId === "string" && draft.outboundOpenPhoneId ? draft.outboundOpenPhoneId : null;
    },
    mayContinue: async (target, ownMessageIds) => {
      if (!(await import("../claudeCustomerSms")).claudeCustomerSmsConfig()) return "TEXT_SERVICE_OFF";
      if (!await switchOn()) return "SWITCH_OFF";
      if (await (await import("../conversationPause")).isInstinctPausedSafely(db, target.customerPhone)) return "AI_PAUSED";
      const [session] = rowsOf(await db.execute(sql`SELECT leadPhone, smsOptOut, messageHistory FROM conversation_sessions WHERE id = ${target.sessionId}`));
      const reason = conversationStopReason(session, target, ownMessageIds);
      if (reason) return reason;
      if (rowsOf(await db.execute(sql`SELECT id FROM sms_opt_outs WHERE phone = ${target.customerPhone} LIMIT 1`)).length) return "OPTED_OUT";
      return null;
    },
    // Saved like the first text (claudeCustomerTasksStore.recordAcceptance); a text already saved (for example by the Quo
    // sync, with the same ID) is not added twice.
    record: (target, text, messageId) => db.transaction(async tx => {
      const [session] = rowsOf(await tx.execute(sql`SELECT leadPhone, messageHistory FROM conversation_sessions WHERE id = ${target.sessionId} FOR UPDATE`));
      if (!session || normalizePhone(session.leadPhone) !== target.customerPhone) throw new Error("CONVERSATION_CHANGED");
      const history = customerSmsHistory(session.messageHistory);
      if (!history) throw new Error("CONVERSATION_UNREADABLE");
      if (history.some(turn => customerSmsIds(turn).includes(messageId))) return;
      const now = Date.now();
      const entry = { role: "assistant", content: text, ts: now, senderName: "Instinct", opMsgId: messageId,
        fromNumberId: target.receivingPhoneNumberId, receivingPhoneNumberId: target.receivingPhoneNumberId,
        from: target.receivingPhoneNumber, to: [target.customerPhone] };
      const changed = (await tx.execute(sql`UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(${JSON.stringify(entry)} AS JSON)),
        lastMessageText = ${text.slice(0, 255)}, lastMessageTs = ${now}, lastMessageRole = 'assistant',
        messageCount = messageCount + 1 WHERE id = ${target.sessionId} AND leadPhone = ${session.leadPhone}`) as any)?.[0];
      if (changed?.affectedRows !== 1) throw new Error("HISTORY_SAVE_FAILED");
    }).then(async () => {
      // Command Chat shows the new text right away (the same refresh as after a customer's text).
      try { (await import("../../sseBroadcast")).broadcastOpsUpdate("lead_update"); } catch { /* a refresh never changes the send */ }
    }),
  };
}
