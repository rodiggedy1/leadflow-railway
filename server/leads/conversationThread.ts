/**
 * One phone's text conversation, read from all of its saved conversations (owner-approved 2026-12-13).
 *
 * A phone's texts are saved in more than one place: the lead conversation (e.g. Thumbtack) and the customer-service inbox
 * copy that the Quo webhook adds for every text we send. The same text is therefore often saved twice, with the same Quo
 * message ID (or, for older copies, the same words a few seconds apart). Those are duplicate RECORDS of one text, not two
 * sends, so they are counted once here. Nothing about sending changes.
 *
 * Pure functions only: no database, nothing is sent.
 */
import type { ConversationMessage } from "./leadFollowUpTexts";

const CUSTOMER_ROLES = new Set(["user", "customer"]);
const OUR_ROLES = new Set(["assistant", "admin", "staff"]);
/** Two records with the same sender and words this close together are one text saved twice. */
export const SAME_TEXT_WINDOW_MS = 2 * 60_000;

export interface ThreadMessage extends ConversationMessage {
  /** Quo message ID when the record has one. */
  id: string | null;
}

/**
 * Thumbtack's automatic notice ("We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.")
 * arrives from the customer's relay number but was not written by the customer. Same exact-sentence test as the
 * inbound webhook (server/webhooks.ts): spacing, apostrophe style and case ignored.
 */
export function isThumbtackRelayNotice(text: unknown): boolean {
  return typeof text === "string" && text.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim().toLowerCase()
    === "we couldn't connect you yet. to contact this customer, accept the lead on thumbtack.";
}

function parseHistory(messageHistory: unknown): ThreadMessage[] {
  let parsed: unknown = messageHistory;
  if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch { return []; } }
  if (!Array.isArray(parsed)) return [];
  const messages: ThreadMessage[] = [];
  for (const raw of parsed as any[]) {
    const role = typeof raw?.role === "string" ? raw.role : "";
    const from = CUSTOMER_ROLES.has(role) ? "customer" : OUR_ROLES.has(role) ? "us" : null;
    const atMs = typeof raw?.ts === "number" && Number.isFinite(raw.ts) ? raw.ts : typeof raw?.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
    if (!from || !Number.isFinite(atMs)) continue;
    const idValue = typeof raw?.opMsgId === "string" ? raw.opMsgId : typeof raw?.openPhoneId === "string" ? raw.openPhoneId : "";
    messages.push({ from, atMs, text: typeof raw?.content === "string" ? raw.content : "", id: idValue.trim() || null });
  }
  return messages;
}

const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * All texts with the phone, oldest first, each counted once: records with the same Quo message ID, or with the same
 * sender and words within two minutes of each other, are one text. A later identical text (more than two minutes
 * apart, different ID) is kept: it may have been sent again.
 */
export function threadMessages(histories: unknown[]): ThreadMessage[] {
  const all = histories.flatMap(parseHistory).sort((a, b) => a.atMs - b.atMs);
  const kept: ThreadMessage[] = [];
  const ids = new Set<string>();
  for (const message of all) {
    if (message.id && ids.has(message.id)) continue;
    const twin = kept.find(other => other.from === message.from && Math.abs(other.atMs - message.atMs) <= SAME_TEXT_WINDOW_MS
      && sameWords(other.text, message.text) && (!other.id || !message.id || other.id === message.id));
    if (twin) {
      if (!twin.id && message.id) { twin.id = message.id; ids.add(message.id); }
      continue;
    }
    if (message.id) ids.add(message.id);
    kept.push({ ...message });
  }
  return kept;
}
