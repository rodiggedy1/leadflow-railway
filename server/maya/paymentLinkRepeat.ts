/**
 * No second card link in a day (owner, 2026-12-23). One declined card got three texts with the same link: staff pressed
 * Send by text, Elena sent it again the same minute, then Instinct sent it again. Before an agent sends a card link, it
 * looks in the customer's conversation for a card link that already went out (from anyone) in the last 24 hours.
 */
import { and, gt, sql } from "drizzle-orm";
import { conversationSessions } from "../../drizzle/schema";

export const PAYMENT_LINK_REPEAT_WINDOW_MS = 24 * 60 * 60_000;
/** Every card link (Booking CRM, Instinct, agents) uses this path. */
const CARD_LINK_PATH = "/add-payment/";

export type SentCardLink = { at: number; by: string };

/** The newest card link we sent (any sender, not the customer) since `sinceMs`, from saved conversation histories. */
export function lastCardLinkSent(histories: unknown[], sinceMs: number): SentCardLink | null {
  let last: SentCardLink | null = null;
  for (const raw of histories) {
    let entries: unknown;
    try { entries = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { continue; }
    if (!Array.isArray(entries)) continue;
    for (const entry of entries as Array<Record<string, unknown>>) {
      if (!entry || entry.role === "user" || typeof entry.content !== "string" || !entry.content.includes(CARD_LINK_PATH)) continue;
      const at = typeof entry.ts === "number" ? entry.ts : NaN;
      if (!Number.isFinite(at) || at < sinceMs) continue;
      if (!last || at > last.at) last = { at, by: typeof entry.senderName === "string" && entry.senderName.trim() ? entry.senderName.trim() : "LeadFlow" };
    }
  }
  return last;
}

/** The card link this customer got in the last 24 hours, if any. A failed read means none (the link is sent as before). */
export async function recentCardLinkText(db: unknown, phone: string, nowMs = Date.now()): Promise<SentCardLink | null> {
  const phone10 = phone.replace(/\D/g, "").slice(-10);
  if (phone10.length !== 10) return null;
  const since = nowMs - PAYMENT_LINK_REPEAT_WINDOW_MS;
  try {
    const rows: Array<{ messageHistory: unknown }> = await (db as any).select({ messageHistory: conversationSessions.messageHistory }).from(conversationSessions)
      .where(and(sql`RIGHT(REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', ''), 10) = ${phone10}`, gt(conversationSessions.updatedAt, new Date(since))));
    return lastCardLinkSent(rows.map((row) => row.messageHistory), since);
  } catch (error) {
    console.warn("[Agents] Could not check for an earlier card link:", (error as Error).message);
    return null;
  }
}
