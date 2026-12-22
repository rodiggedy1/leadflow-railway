// Texts on the boards (owner-approved 2026-12-22, "Approve board texts"): the rules behind the waiting strip, the texts
// dock and quick find. Display only: nothing here sends a text, saves anything or changes a conversation.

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
};

export type TextsTab = "waiting" | "team" | "all";
export type TextsScope = "board" | "all";
export type WaitTone = "fresh" | "amber" | "red";
export type StripMode = "waiting" | "caught-up" | "quiet";

/** The strip only shows people waiting from the last day; older ones stay in the dock's Waiting list. */
export const STRIP_WINDOW_MS = 24 * 60 * 60_000;
export const AMBER_AFTER_MS = 5 * 60_000;
export const RED_AFTER_MS = 15 * 60_000;
/** How long "All caught up" is spelled out before it fades to a small check. */
export const CAUGHT_UP_SHOW_MS = 6_000;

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

/** A customer is waiting on us when they texted last (the same blue dot as the old Command Chat list). Team texts are
 *  shown in their own Team tab, not as waiting customers. */
export function isWaiting(conversation: Pick<BoardTextConversation, "hasUnanswered" | "personType">): boolean {
  return conversation.hasUnanswered && conversation.personType !== "team";
}

export function waitTone(waitedMs: number): WaitTone {
  if (waitedMs >= RED_AFTER_MS) return "red";
  if (waitedMs >= AMBER_AFTER_MS) return "amber";
  return "fresh";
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

/** "just now", "4 min ago", "2 hr ago", "yesterday", "3 days ago". */
export function agoLabel(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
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

/** Which board each conversation is on (opsChat.textBoards), by its last ten phone digits. Missing = unknown. */
export type BoardOf = Readonly<Record<string, string | null>>;

/** Keeps conversations on this board, or all of them. With no board answer yet, "This board" shows nothing rather
 *  than guessing. */
export function inScope(conversation: BoardTextConversation, scope: TextsScope, boardKey: string, boards: BoardOf | null): boolean {
  if (scope === "all") return true;
  const ten = phoneTen(conversation.leadPhone);
  return Boolean(ten && boards && boards[ten] === boardKey);
}

export type TextsGroups = { waiting: BoardTextConversation[]; team: BoardTextConversation[]; all: BoardTextConversation[] };

/** Waiting (longest wait first), Team and All (newest first). */
export function groupTexts(conversations: readonly BoardTextConversation[]): TextsGroups {
  const all = [...conversations].sort((left, right) => textTime(right) - textTime(left));
  return {
    waiting: all.filter(isWaiting).sort((left, right) => textTime(left) - textTime(right)),
    team: all.filter((conversation) => conversation.personType === "team"),
    all,
  };
}

/** The strip's people: waiting within the last day, longest wait first. */
export function stripPeople(conversations: readonly BoardTextConversation[], now: number): BoardTextConversation[] {
  return groupTexts(conversations).waiting.filter((conversation) => now - textTime(conversation) <= STRIP_WINDOW_MS);
}

/** Newest moment a conversation was answered or handled (the last conversation that is not waiting). */
export function lastReplyAt(conversations: readonly BoardTextConversation[]): number | null {
  let newest = 0;
  for (const conversation of conversations) if (!conversation.hasUnanswered) newest = Math.max(newest, textTime(conversation));
  return newest || null;
}

/** Full strip while someone waits; "All caught up" spelled out for a few seconds after the last one is answered (or on
 *  arrival); then just a quiet check. */
export function stripMode(waitingCount: number, caughtUpSinceMs: number | null, now: number): StripMode {
  if (waitingCount > 0) return "waiting";
  if (caughtUpSinceMs !== null && now - caughtUpSinceMs < CAUGHT_UP_SHOW_MS) return "caught-up";
  return "quiet";
}

/** Ids that are waiting now but were not a moment ago (each gets one soft pulse). */
export function newlyWaiting(before: ReadonlySet<number> | null, now: readonly BoardTextConversation[]): number[] {
  if (!before) return [];
  return now.filter((conversation) => !before.has(conversation.id)).map((conversation) => conversation.id);
}

/** A key press that should open the dock (T) — never while typing, and never with a modifier. */
export function isDockKey(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, typing: boolean): boolean {
  return !typing && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "t" || event.key === "T");
}

/** ⌘K / Ctrl K opens quick find. */
export function isFindKey(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === "k" || event.key === "K");
}

/** A result from the deeper search of past texts (leads.searchCsInbox), shaped for the reply drawer when the person is not
 *  in the loaded list (for example a resolved conversation). */
export type DeepSearchRow = {
  id: number; leadPhone: string | null; leadName: string | null; lastMessageText: string | null; lastMessageTs: number | null;
  leadSource: string | null; csQueue: string | null;
};

export function deepResultConversation(row: DeepSearchRow) {
  return {
    id: row.id, leadName: row.leadName, leadPhone: row.leadPhone, leadSource: row.leadSource, lastMessageText: row.lastMessageText,
    lastMsgTs: row.lastMessageTs, lastMessageTs: row.lastMessageTs, lastSenderRole: null, hasUnanswered: false, aiSummary: null,
    personType: (row.csQueue === "Teams" ? "team" : "customer") as "team" | "customer", teamName: null, lastInboundPhoneNumberId: null,
    receivedAt: row.lastMessageTs ?? 0, calledAt: null,
  };
}
