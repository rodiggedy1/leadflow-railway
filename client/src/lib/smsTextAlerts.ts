/**
 * New-text alerts in Command Chat (owner-approved 2026-12-24): every new customer or cleaner text makes a sound and a desktop
 * pop-up, and the SMS tab (and the browser tab title) counts texts nobody has opened on this computer yet, like Quo's blue dot.
 * Pure rules only; the page wires them to its existing sound, desktop pop-ups and text list. Nothing here sends anything.
 */

export type AlertableTextConversation = {
  id: number;
  lastSenderRole: string | null;
  lastMsgTs: number | null;
  lastMessageTs?: number | null;
  /** When the customer (or cleaner) last texted, even if a reply came after it. */
  lastCustomerMessageTs?: number | null;
};

/** Where "seen" is kept in this browser. */
export const SMS_SEEN_STORAGE_KEY = "leadflow.commandChat.smsSeen.v1";
const MAX_SEEN = 500;

/** `since`: texts before this time never count (the first time this computer opened Command Chat). */
export type SmsSeenStore = { since: number; seen: Record<string, number> };

const textTime = (conversation: AlertableTextConversation): number => conversation.lastMsgTs ?? conversation.lastMessageTs ?? 0;
/** The newest message is from the customer (or cleaner), so it is a text that came in. */
const isIncoming = (conversation: AlertableTextConversation): boolean => conversation.lastSenderRole === "user";
/** When the customer last texted (owner, 2026-12-25: a text the AI answered within seconds still counts as a new text).
 * Without that time, the newest message counts only when it is the customer's (as before). 0 = no customer text. */
export const customerTime = (conversation: AlertableTextConversation): number =>
  conversation.lastCustomerMessageTs && conversation.lastCustomerMessageTs > 0 ? conversation.lastCustomerMessageTs
    : isIncoming(conversation) ? textTime(conversation) : 0;

export function loadSmsSeenStore(raw: string | null | undefined, now: number): SmsSeenStore {
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Number.isFinite(parsed.since) && parsed.seen && typeof parsed.seen === "object") {
      const seen: Record<string, number> = {};
      for (const [id, ts] of Object.entries(parsed.seen)) if (Number.isFinite(ts)) seen[id] = Number(ts);
      return { since: Number(parsed.since), seen };
    }
  } catch { /* unreadable: start fresh */ }
  return { since: now, seen: {} };
}

/** Opening a conversation marks its newest text as seen. Returns the same object when nothing changed. */
export function markSmsSeen(store: SmsSeenStore, conversation: AlertableTextConversation): SmsSeenStore {
  const ts = textTime(conversation), key = String(conversation.id);
  if (!ts || (store.seen[key] ?? 0) >= ts) return store;
  const entries = Object.entries({ ...store.seen, [key]: ts }).sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN);
  return { since: store.since, seen: Object.fromEntries(entries) };
}

/** Conversations with a text that came in and hasn't been opened on this computer. */
export function unreadSmsIds(store: SmsSeenStore, list: readonly AlertableTextConversation[]): number[] {
  return list.filter(conversation => customerTime(conversation) > Math.max(store.since, store.seen[String(conversation.id)] ?? 0))
    .map(conversation => conversation.id);
}

/** What the page last saw: each conversation's newest message time, plus the newest time overall when the page opened. */
export type SmsAlertSnapshot = { opened: number; times: Map<number, number> };

/**
 * Texts that arrived since the last refresh of the list. The first look when the page opens never alerts (nothing that was
 * already there makes a sound). Each text alerts once; a staff or AI reply never alerts.
 */
export function newIncomingTexts<T extends AlertableTextConversation>(previous: SmsAlertSnapshot | null, list: readonly T[]): { next: SmsAlertSnapshot; arrived: T[] } {
  const times = new Map(list.map(conversation => [conversation.id, customerTime(conversation)] as const));
  if (!previous) return { next: { opened: Math.max(0, ...list.map(textTime)), times }, arrived: [] };
  const arrived = list.filter(conversation => customerTime(conversation) > Math.max(previous.opened, previous.times.get(conversation.id) ?? 0));
  return { next: { opened: previous.opened, times }, arrived };
}
