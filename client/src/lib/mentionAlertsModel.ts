// Mention cards (owner-approved 2026-12-26: "i need mentions to have an in app popup ... folks miss their mentions now").
// Pure rules, no React: which Command Chat messages get a card, when the "While you were away" card shows, and how
// "seen" is shared with Command Chat's own mention counter and the bell (the same browser-storage key, see mentionSeenKey).
import { firstLineOf, mentionPatternFor } from "@/baseboard/utilityModel";

export type FeedMessage = { id: number; ts: number; from: string; body: string; threadParentId: number | null; metadata?: string | null };
export type MentionAlert = { id: number; ts: number; from: string; text: string; parentId: number | null; where: string };

/** Older mentions never get a card, even if you never opened them. */
export const MENTION_CARD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Cards shown in full or as rows before "+N more". */
export const MENTION_CARDS_SHOWN = 3;
/** Opening Command Chat from a card elsewhere: the board page with the message's thread open. */
export const OPEN_MENTION_EVENT = "leadflow:open-mention";
export type OpenMentionDetail = { messageId: number; parentId: number | null };

const deleted = (metadata: string | null | undefined) => Boolean(metadata && metadata.includes("chatDeleted"));
export const plainText = (body: string) => body.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();

/** Mentions of me in Command Chat (and its threads), newest first: not mine, not deleted, not seen, not handled, not old. */
export function findMentionAlerts({ messages, myNames, seenId, handled, now }: {
  messages: readonly FeedMessage[]; myNames: readonly string[]; seenId: number; handled: ReadonlySet<number>; now: number;
}): MentionAlert[] {
  const pattern = mentionPatternFor(myNames);
  if (!pattern) return [];
  const mine = new Set(myNames.map((name) => name.trim().toLowerCase()).filter(Boolean));
  const byId = new Map(messages.map((message) => [message.id, message]));
  return messages
    .filter((message) => message.id > 0 && message.id > seenId && !handled.has(message.id) && now - message.ts <= MENTION_CARD_MAX_AGE_MS
      && !mine.has(message.from.trim().toLowerCase()) && !deleted(message.metadata) && pattern.test(message.body))
    .map((message) => {
      const parent = message.threadParentId ? byId.get(message.threadParentId) : undefined;
      const topic = parent ? firstLineOf(parent.body).slice(0, 48) : "";
      return {
        id: message.id, ts: message.ts, from: message.from, text: plainText(message.body), parentId: message.threadParentId ?? null,
        where: message.threadParentId ? (topic ? `Thread · ${topic}` : "Thread") : "Command Chat",
      };
    })
    .sort((a, b) => b.id - a.id);
}

/**
 * After you open or dismiss cards: the newest message you have now seen, for the shared key. It only moves past a
 * mention once every mention up to it is handled, so dismissing the newest never hides an older one in Command Chat.
 */
export function nextSeenId(alerts: readonly Pick<MentionAlert, "id">[], handled: ReadonlySet<number>, seenId: number): number {
  let seen = seenId;
  for (const id of alerts.map((alert) => alert.id).sort((a, b) => a - b)) {
    if (!handled.has(id)) break;
    seen = Math.max(seen, id);
  }
  return seen;
}

/** Two or more mentions that came in while LeadFlow was in the background (or before it opened) show as one card. */
export function awayGroup(alerts: readonly MentionAlert[], awayIds: ReadonlySet<number>): MentionAlert[] {
  const group = alerts.filter((alert) => awayIds.has(alert.id));
  return group.length >= 2 ? group : [];
}

/** "now", "4 min ago", then the time of day. */
export function mentionWhen(ts: number, now: number): string {
  const minutes = Math.floor((now - ts) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
}

/** The tab title while LeadFlow is in the background and a mention is waiting. */
export const mentionTabTitle = (count: number) => `(${count > 99 ? "99+" : count}) @ Mentioned you`;

/** Several tabs open: only the first to see a new id plays its sound (shared through browser storage). */
export function claimSound(storage: Pick<Storage, "getItem" | "setItem"> | null, key: string, id: number): boolean {
  if (!storage) return true;
  try {
    if ((Number(storage.getItem(key)) || 0) >= id) return false;
    storage.setItem(key, String(id));
    return true;
  } catch {
    return true;
  }
}

/** Handled (opened or dismissed) mention ids, kept per person in browser storage; the newest 200 are enough. */
export function readHandled(storage: Pick<Storage, "getItem"> | null, key: string): Set<number> {
  try {
    const parsed = JSON.parse(storage?.getItem(key) ?? "[]") as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id) && id > 0) : []);
  } catch {
    return new Set();
  }
}
export function writeHandled(storage: Pick<Storage, "setItem"> | null, key: string, handled: ReadonlySet<number>) {
  try { storage?.setItem(key, JSON.stringify(Array.from(handled).sort((a, b) => b - a).slice(0, 200))); } catch { /* browser storage is optional */ }
}
export const handledKey = (callerName: string) => `mention_cards_done_${callerName}`;
export const MENTION_SOUND_KEY = "mention_card_sounded";
export const SUPER_ALERT_SOUND_KEY = "super_alert_sounded";

// Thread follow cards (owner, 2026-12-28: "does a post in a thread give a notification without an @ … see what Slack
// does"): like Slack, a new reply in a thread you follow (you started it, replied in it, were @'d in it, or pressed
// Follow) shows a small card, without a sound. Replies that @ you get the @ card instead (the server leaves them out).
export type FollowedReply = { parentId: number; channel: string; boardHref: string; title: string; replyId: number; from: string; ai: boolean; body: string; ts: number; newCount: number };
export const followHandledKey = (callerName: string) => `thread_follow_cards_done_${callerName}`;
/** Cards to show: replies that came in after LeadFlow opened (`known` holds what was already there), not dismissed. */
export function findFollowAlerts(replies: readonly FollowedReply[], known: ReadonlySet<number>, handled: ReadonlySet<number>): FollowedReply[] {
  return replies.filter((reply) => reply.replyId > 0 && !known.has(reply.replyId) && !handled.has(reply.replyId))
    .sort((a, b) => b.replyId - a.replyId)
    .slice(0, MENTION_CARDS_SHOWN);
}
