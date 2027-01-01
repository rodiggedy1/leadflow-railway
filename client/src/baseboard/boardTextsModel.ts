// Texts search bar on the boards (owner-approved 2026-12-22, "Approve search bar"; the waiting strip, texts tab and ⌘K
// pop-up were dropped at the owner's request). The rules behind the list. Display only: nothing here sends a text, saves
// anything or changes a conversation.

/** The fields the boards read from a Command Chat text conversation (commandCenter.listCommandChatInbox). */
export type BoardTextConversation = {
  id: number;
  leadName: string | null;
  leadPhone: string | null;
  lastMessageText: string | null;
  lastMsgTs: number | null;
  lastMessageTs: number | null;
  hasUnanswered: boolean;
  aiSummary: string | null;
  personType: "team" | "customer";
  teamName?: string | null;
  /** Who wrote the newest message ("user": the customer or cleaner), and when the customer last texted (the list has both). */
  lastSenderRole?: string | null;
  lastCustomerMessageTs?: number | null;
};

/** The status pill turns red after this long waiting. */
export const LATE_AFTER_MS = 15 * 60_000;
/** How many texts the list shows before anything is typed (everyone waiting is always shown). */
export const RECENT_LIMIT = 30;

export function textTime(conversation: Pick<BoardTextConversation, "lastMsgTs" | "lastMessageTs">): number {
  return conversation.lastMsgTs ?? conversation.lastMessageTs ?? 0;
}

export function textName(conversation: Pick<BoardTextConversation, "personType" | "teamName" | "leadName">): string {
  return (conversation.personType === "team" ? conversation.teamName?.trim() : "") || conversation.leadName?.trim()
    || (conversation.personType === "team" ? "Team message" : "Customer conversation");
}

export function textPreview(conversation: Pick<BoardTextConversation, "aiSummary" | "lastMessageText">): string {
  return conversation.aiSummary?.trim() || conversation.lastMessageText?.trim() || "No message preview available.";
}

/** A customer is waiting on us when they texted last (the same blue dot as the old Command Chat list). Team texts get a
 *  Team tag instead. */
export function isWaiting(conversation: Pick<BoardTextConversation, "hasUnanswered" | "personType">): boolean {
  return conversation.hasUnanswered && conversation.personType !== "team";
}

export type TextStatus = { kind: "waiting" | "late"; label: string } | { kind: "replied"; label: "Replied" } | null;

/** The pill under each row: "Waiting 8m" (red from 15 minutes), "Replied", or nothing for team texts. */
export function textStatus(conversation: BoardTextConversation, now: number): TextStatus {
  if (conversation.personType === "team") return null;
  if (!conversation.hasUnanswered) return { kind: "replied", label: "Replied" };
  const waited = Math.max(0, now - textTime(conversation));
  return { kind: waited >= LATE_AFTER_MS ? "late" : "waiting", label: `Waiting ${waitLabel(waited)}` };
}

/** Short wait label: "now", "4m", "1h 5m", "2d". */
export function waitLabel(waitedMs: number): string {
  const minutes = Math.max(0, Math.floor(waitedMs / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Time on the right of a row: "now", "8 min", "2 h", "1 day", "9 days". */
export function timeLabel(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

const digits = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");

/** Last ten digits of a phone number, or null. */
export function phoneTen(value: string | null | undefined): string | null {
  const all = digits(value);
  return all.length >= 10 ? all.slice(-10) : null;
}

/** Instant search over the loaded list: name, phone number (any digits typed), the latest text and its summary. */
export function matchesText(conversation: BoardTextConversation, query: string): boolean {
  const words = query.trim().toLowerCase();
  if (!words) return true;
  const typedDigits = digits(words);
  if (typedDigits.length >= 3 && typedDigits.length === words.replace(/[\s()+.-]/g, "").length) {
    return digits(conversation.leadPhone).includes(typedDigits);
  }
  return [textName(conversation), conversation.leadPhone, conversation.lastMessageText, conversation.aiSummary]
    .some((value) => value?.toLowerCase().includes(words));
}

/** Where a match is, for highlighting: [before, match, after], or null. */
export function highlightParts(text: string, query: string): [string, string, string] | null {
  const words = query.trim().toLowerCase();
  if (!words) return null;
  const at = text.toLowerCase().indexOf(words);
  if (at < 0) return null;
  return [text.slice(0, at), text.slice(at, at + words.length), text.slice(at + words.length)];
}

/** The list under the search bar, newest first (owner-approved 2026-12-22: waiting-first put months-old texts on top).
 *  The same people as before: with nothing typed, everyone waiting plus the newest texts up to RECENT_LIMIT; anyone
 *  waiting keeps their Waiting tag. */
export function searchTexts(conversations: readonly BoardTextConversation[], query: string): BoardTextConversation[] {
  const matching = conversations.filter((conversation) => matchesText(conversation, query));
  const newest = (left: BoardTextConversation, right: BoardTextConversation) => textTime(right) - textTime(left);
  if (query.trim()) return [...matching].sort(newest);
  const waiting = matching.filter(isWaiting);
  const rest = matching.filter((conversation) => !isWaiting(conversation)).sort(newest);
  return [...waiting, ...rest.slice(0, Math.max(0, RECENT_LIMIT - waiting.length))].sort(newest);
}

/** A result from the search of past texts (leads.searchCsInbox, the old inbox's search). */
export type DeepSearchRow = {
  id: number; leadPhone: string | null; leadName: string | null; lastMessageText: string | null; lastMessageTs: number | null;
  leadSource: string | null; csQueue: string | null;
};

/** Shapes a past-text result for the reply drawer when the person is not in the loaded list (for example a resolved
 *  conversation). */
export function deepResultConversation(row: DeepSearchRow) {
  return {
    id: row.id, leadName: row.leadName, leadPhone: row.leadPhone, leadSource: row.leadSource, lastMessageText: row.lastMessageText,
    lastMsgTs: row.lastMessageTs, lastMessageTs: row.lastMessageTs, lastSenderRole: null, hasUnanswered: false, aiSummary: null,
    personType: (row.csQueue === "Teams" ? "team" : "customer") as "team" | "customer", teamName: null, lastInboundPhoneNumberId: null,
    receivedAt: row.lastMessageTs ?? 0, calledAt: null,
  };
}

/** "Found in past texts": people from the past-text search who are not already in the list. Someone in the loaded list
 *  (but not shown) opens with their loaded conversation. One row per phone number. */
export function pastTextResults(
  shown: readonly BoardTextConversation[], loaded: readonly BoardTextConversation[], rows: readonly DeepSearchRow[],
): BoardTextConversation[] {
  const seen = new Set(shown.map((conversation) => phoneTen(conversation.leadPhone)).filter(Boolean));
  const known = new Map(loaded.map((conversation) => [phoneTen(conversation.leadPhone), conversation] as const));
  const found: BoardTextConversation[] = [];
  for (const row of rows) {
    const ten = phoneTen(row.leadPhone);
    if (!ten || seen.has(ten)) continue;
    seen.add(ten);
    found.push(known.get(ten) ?? deepResultConversation(row));
  }
  return found;
}

/** Texts on every page (owner, 2026-12-22: "put texts on everything"). On a page without the boards' text list, a text
 *  picked in the top bar search opens on the Command board, in the same reply drawer, through this link. */
export const OPEN_TEXT_PARAM = "openText";
const OPEN_TEXT_KEYS = [OPEN_TEXT_PARAM, "phone", "name"] as const;

export function openTextHref(conversation: Pick<BoardTextConversation, "id" | "leadPhone" | "leadName">): string {
  const params = new URLSearchParams({ [OPEN_TEXT_PARAM]: String(conversation.id) });
  if (conversation.leadPhone) params.set("phone", conversation.leadPhone);
  if (conversation.leadName) params.set("name", conversation.leadName);
  return `/admin/boards/mib-command?${params.toString()}`;
}

export type OpenTextRequest = { id: number; phone: string | null; name: string | null };

export function readOpenText(search: string): OpenTextRequest | null {
  const params = new URLSearchParams(search);
  const raw = params.get(OPEN_TEXT_PARAM);
  if (raw === null) return null;
  const id = Number(raw);
  return { id: Number.isInteger(id) && id > 0 ? id : 0, phone: params.get("phone"), name: params.get("name") };
}

/** The address without the link's words, once the text is open. */
export function withoutOpenText(search: string): string {
  const params = new URLSearchParams(search);
  for (const key of OPEN_TEXT_KEYS) params.delete(key);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/** The conversation to open: the loaded one with that number (else that id), else the past text the link describes. */
export function openTextConversation(loaded: readonly BoardTextConversation[], request: OpenTextRequest): BoardTextConversation | null {
  const ten = phoneTen(request.phone);
  const found = (ten ? loaded.find((conversation) => phoneTen(conversation.leadPhone) === ten) : undefined)
    ?? (request.id ? loaded.find((conversation) => conversation.id === request.id) : undefined);
  if (found) return found;
  if (!request.phone) return null;
  return deepResultConversation({ id: request.id, leadPhone: request.phone, leadName: request.name, lastMessageText: null, lastMessageTs: null, leadSource: null, csQueue: null });
}

/**
 * A name the browser has never seen for the top bar search box. Chrome keeps words typed into a box under the box's
 * name and lists them under it (owner, 2026-12-25: "it still is putting this list there"); a new name each time the
 * box loses focus leaves it nothing to list.
 */
export const freshSearchName = () => `bb-search-${Math.random().toString(36).slice(2, 10)}`;
