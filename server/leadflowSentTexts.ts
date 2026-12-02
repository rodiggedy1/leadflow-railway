/**
 * A short in-memory note of the texts LeadFlow itself sends (owner, 2026-12-02). Quo reports every outgoing text, including
 * the ones LeadFlow sent through its API, so this is how a text typed by staff in the Quo app is told apart from LeadFlow's
 * own (Instinct, reminders, follow-ups). Remembering never changes or blocks a send. No database; nothing leaves the process.
 */
import { createHash } from "node:crypto";

export const LEADFLOW_SENT_MEMORY_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 5_000;
const sent = new Map<string, number>();

const digits = (phone: string): string => phone.replace(/[^\d]/g, "").slice(-10);
const key = (phone: string, content: string): string =>
  `${digits(phone)}:${createHash("sha256").update(content.trim()).digest("hex")}`;

/** Called right before LeadFlow asks Quo to send a text. */
export function rememberLeadflowText(to: string, content: string, now = Date.now()): void {
  try {
    if (!to || !content?.trim()) return;
    if (sent.size >= MAX_ENTRIES) {
      sent.forEach((at, k) => { if (now - at > LEADFLOW_SENT_MEMORY_MS) sent.delete(k); });
      if (sent.size >= MAX_ENTRIES) sent.delete(sent.keys().next().value as string);
    }
    sent.set(key(to, content), now);
  } catch { /* remembering is best-effort and never affects the send */ }
}

/** True when LeadFlow itself sent this exact text to this number in the last 30 minutes. */
export function wasSentByLeadflow(to: string, content: string, now = Date.now()): boolean {
  if (!to || !content?.trim()) return false;
  const at = sent.get(key(to, content));
  return at !== undefined && now - at <= LEADFLOW_SENT_MEMORY_MS;
}

/** Tests only. */
export function resetLeadflowSentTextsForTests(): void { sent.clear(); }
