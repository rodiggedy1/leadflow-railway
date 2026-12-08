/**
 * Staff texts sent from the Quo app (owner, 2026-12-08): they pause Instinct for that customer for 3 hours, exactly like a
 * staff text sent from LeadFlow. LeadFlow's own texts (Instinct's replies, booking confirmations, reminders and every other
 * text LeadFlow sends) never do.
 *
 *  - Every text LeadFlow sends goes through sendSms, which notes it here (recipient + wording before the send, and Quo's
 *    message ID after it) for 30 minutes, in memory only.
 *  - When an outgoing text appears in Quo that LeadFlow did not send, it was typed by staff in the Quo app: Instinct is paused.
 *  - Only texts sent after this server started count, so a restart never mistakes LeadFlow's own earlier texts for staff texts.
 *  - Never throws, never sends a text, never delays the webhook. A failure is logged and nothing else changes.
 */
import { normalizePhone } from "../utils/phone";

export const OWN_TEXT_MEMORY_MS = 30 * 60_000;
const serverStartedAtMs = Date.now();
const ownIds = new Map<string, number>();
const ownTexts = new Map<string, number>();

const textKey = (phone: string, content: string) => `${normalizePhone(phone)}\n${content.trim()}`;
function forget(now: number) {
  for (const map of [ownIds, ownTexts]) map.forEach((at, key) => { if (now - at > OWN_TEXT_MEMORY_MS) map.delete(key); });
}

/** sendSms, right before the send. */
export function noteOwnText(to: string, content: string, now = Date.now()): void {
  try { forget(now); if (to && content?.trim()) ownTexts.set(textKey(to, content), now); } catch { /* never blocks a send */ }
}
/** sendSms, after Quo accepted the text. */
export function noteOwnTextId(messageId: string | undefined, now = Date.now()): void {
  try { if (messageId) ownIds.set(messageId, now); } catch { /* never blocks a send */ }
}

export interface QuoOutgoingText { id?: string; text?: string; body?: string; createdAt?: string; direction?: string }

/** True when this outgoing Quo text was typed by staff in the Quo app (not sent by this LeadFlow server). */
export function isQuoStaffText(leadPhone: string, msg: QuoOutgoingText, now = Date.now()): boolean {
  if (msg?.direction !== "outgoing") return false;
  const content = String(msg.text ?? msg.body ?? "");
  const at = msg.createdAt ? Date.parse(msg.createdAt) : NaN;
  if (!content.trim() || !Number.isFinite(at) || at < serverStartedAtMs) return false;
  forget(now);
  if (msg.id && ownIds.has(msg.id)) return false;
  return !ownTexts.has(textKey(leadPhone, content));
}

/** Pauses Instinct for this customer when the text is a Quo-app staff text. Returns whether it was one. Never throws. */
export async function pauseForQuoStaffText(leadPhone: string, msg: QuoOutgoingText, senderName: string | null,
  deps: { record?: (input: { phone: string; source: "quo"; byName: string | null; at: number }) => Promise<void> } = {}): Promise<boolean> {
  try {
    if (!isQuoStaffText(leadPhone, msg)) return false;
    const byName = senderName && senderName !== "OpenPhone" ? senderName : null;
    const input = { phone: leadPhone, source: "quo" as const, byName, at: Date.parse(msg.createdAt!) };
    if (deps.record) await deps.record(input);
    else {
      const [{ getDb }, { recordStaffText }] = await Promise.all([import("../db"), import("./conversationPause")]);
      await recordStaffText(await getDb(), input);
    }
    return true;
  } catch (error) {
    console.error("[InstinctPause] could not check a Quo-app text:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return false;
  }
}
