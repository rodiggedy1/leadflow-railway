/* Baseboard Inbox (/admin/sms) — data helpers.
   The conversation parsing, lane rules and media helpers below are copied unchanged from
   client/src/pages/SmsExactLive.tsx (the previous Inbox page, kept in the repo for rollback),
   so the new design shows exactly the same data. Only the filter/label helpers at the end are new. */
import { getUnansweredUrgencyWindow } from "@shared/csAtRisk";
import { smsSenderLabel } from "@shared/smsSenderProvenance";

export type Lane = "New" | "Needs Response" | "Waiting on Customer" | "At Risk";
export type MsgSender = "client" | "agent" | "system" | "cleaner" | "note";
export type CustomerMission = "payment" | "quote" | "agreement";
export type RawMessage = { role: string; content: string; ts?: number; senderName?: string; media?: string[]; opMsgId?: string; smsProvenance?: unknown };
export type CallEntry = { id: number; outcome: string; summary: string | null; durationSeconds: number; recordingUrl: string | null; transcript: string | null; createdAt: number };
export type PaymentLinkConfirmCard = { recipientName: string; recipientFirstName: string; recipientPhone: string; paymentLinkUrl: string; expiresAt: number; smsText: string };
export type ThreadMessage = { sender: MsgSender; text: string; time: string; ts?: number; senderName?: string; media?: string[]; senderLabel?: string };

export type LiveConversation = {
  id: number;
  name: string;
  initials: string;
  phone: string;
  queue: string | null;
  lastMessage: string;
  wait: string;
  lastMsgTs?: number;
  hasUnanswered: boolean;
  csResolvedAt?: string | Date | null;
  csStatusTier?: string | null;
  lastSenderRole?: string | null;
  lastCustomerMessageTs?: number | null;
  messageCount?: number | null;
  createdAt?: string | Date | number | null;
  messages: ThreadMessage[];
  chips: string[];
  latestInteractionType?: "call" | "sms";
  latestCallCreatedAt?: number | null;
  latestCallDuration?: number | null;
  latestCallSummary?: string | null;
  latestCallRecordingUrl?: string | null;
  lastInboundPhoneNumberId?: string | null;
  personType?: "team" | "customer";
};

export const CUSTOMER_PORTRAITS = [
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/gUCwvRBUvWDZUkGx.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/ypcLWxzXhQzCCWcC.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/DOtabpUhLIcbLXur.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/CucZtKJOfkDlJvMg.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bCfFsxIPapKjJReA.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bvdqcqtPZSJhgtqq.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/VjRgwvLUkGAKxnVA.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/qRwiNDAHRQQTxPbz.png",
] as const;

export const QUOTE_BASE_PRICE: Record<number, number> = { 1: 119, 2: 209, 3: 229, 4: 279, 5: 319, 6: 379, 7: 419 };
export const QUOTE_BATH_PRICE = 30;
export const QUOTE_SERVICE_SURCHARGES: Record<string, number> = { "Standard Cleaning": 0, "Deep Cleaning": 60, "Move-In/Move-Out": 60, "Post-Construction Cleaning": 60 };
export const QUOTE_SERVICE_TYPES = ["Standard Cleaning", "Deep Cleaning", "Move-In/Move-Out", "Post-Construction Cleaning"];
export const QUOTE_BATH_OPTIONS = [1, 1.5, 2, 2.5, 3, 3.5, 4];
export const QUOTE_EXTRA_KEYS = ["clean_inside_oven", "clean_inside_cabinets", "clean_inside_full_fridge", "clean_interior_windows", "clean_finished_basement", "move_in_move_out", "i_have_pets", "same_day_booking"];

export function customerPortraitFor(value: string) {
  const hash = Array.from(value).reduce((total, character) => total + character.charCodeAt(0), 0);
  return CUSTOMER_PORTRAITS[Math.abs(hash) % CUSTOMER_PORTRAITS.length];
}

export function mediaDisplayUrl(url: string) {
  return url.includes(".r2.dev/") || url.includes("r2.cloudflarestorage.com") || url.includes("storage.vapi.ai")
    ? `/api/media-proxy?url=${encodeURIComponent(url)}`
    : url;
}

export function isVideoMedia(url: string) {
  return /\.(mp4|webm|mov)(?:[?#]|$)/i.test(url);
}

export function imageMediaUrls(urls: string[]) {
  return urls.filter(url => !isVideoMedia(url));
}

export function isTeamMember(conversation: LiveConversation) {
  return conversation.queue === "Teams" || conversation.personType === "team";
}

export function relativeTime(timestamp?: number | null) {
  if (!timestamp) return "—";
  const age = Math.max(0, Date.now() - timestamp);
  if (age < 60_000) return "now";
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m`;
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h`;
  return `${Math.floor(age / 86_400_000)}d`;
}

function conversationTime(row: Record<string, unknown>, lastMessage?: RawMessage) {
  const callTime = row.latestInteractionType === "call" ? Number(row.latestCallCreatedAt ?? 0) : 0;
  return callTime || Number(row.lastMsgTs ?? 0) || lastMessage?.ts || 0;
}

export function toThreadMessages(rawMessages: RawMessage[]): ThreadMessage[] {
  return rawMessages.map(message => ({
    sender: message.role === "user" ? "client" : message.role === "assistant" ? "agent" : message.role === "note" ? "note" : "system",
    text: message.content,
    time: message.ts ? new Date(message.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
    ts: message.ts,
    senderName: message.senderName,
    media: message.media ?? [],
    // Same sender line as Command chat (owner, 2026-12-17): "Name · Claude draft" for a reviewed Claude draft,
    // "Claude AI · Automatic" for an automatic one, otherwise the sender name ("Agent" when unknown, as before).
    ...(message.role === "assistant" ? { senderLabel: smsSenderLabel(message, "Agent") } : {}),
  }));
}

export function toConversation(row: Record<string, unknown>, names: Record<string, string>): LiveConversation {
  let rawMessages: RawMessage[] = [];
  try { rawMessages = JSON.parse(String(row.messageHistory ?? "[]")); } catch { rawMessages = []; }
  const lastMessage = rawMessages.at(-1);
  const phone = String(row.leadPhone ?? "");
  const phone10 = phone.replace(/[^\d]/g, "").slice(-10);
  const name = names[phone10] || String(row.leadName ?? "") || phone || "Unknown";
  const effectiveTime = conversationTime(row, lastMessage);
  const unanswered = Boolean(row.hasUnanswered ?? (lastMessage?.role === "user"));
  return {
    id: Number(row.id),
    name,
    initials: name.split(/\s+/).filter(Boolean).map(word => word[0]).join("").slice(0, 2).toUpperCase() || "?",
    phone,
    queue: typeof row.csQueue === "string" ? row.csQueue : null,
    lastMessage: lastMessage?.content || String(row.lastMessageText ?? ""),
    wait: relativeTime(effectiveTime),
    lastMsgTs: Number(row.lastMsgTs ?? 0) || undefined,
    hasUnanswered: unanswered,
    csResolvedAt: (row.csResolvedAt as string | Date | null | undefined) ?? null,
    csStatusTier: typeof row.csStatusTier === "string" ? row.csStatusTier : null,
    lastSenderRole: typeof row.lastSenderRole === "string" ? row.lastSenderRole : null,
    lastCustomerMessageTs: Number(row.lastCustomerMessageTs ?? 0) || null,
    messageCount: Number(row.messageCount ?? rawMessages.length) || null,
    createdAt: (row.createdAt as string | Date | number | null | undefined) ?? null,
    messages: toThreadMessages(rawMessages),
    chips: [typeof row.csStatusTier === "string" ? row.csStatusTier : null, unanswered ? "Needs Reply" : null].filter(Boolean) as string[],
    latestInteractionType: row.latestInteractionType === "call" ? "call" : "sms",
    latestCallCreatedAt: Number(row.latestCallCreatedAt ?? 0) || null,
    latestCallDuration: Number(row.latestCallDuration ?? 0) || null,
    latestCallSummary: typeof row.latestCallSummary === "string" ? row.latestCallSummary : null,
    latestCallRecordingUrl: typeof row.latestCallRecordingUrl === "string" ? row.latestCallRecordingUrl : null,
    lastInboundPhoneNumberId: typeof row.lastInboundPhoneNumberId === "string" ? row.lastInboundPhoneNumberId : null,
    personType: row.personType === "team" ? "team" : "customer",
  };
}

function getCreatedTimestamp(conversation: LiveConversation) {
  if (!conversation.createdAt) return 0;
  return typeof conversation.createdAt === "number" ? conversation.createdAt : new Date(conversation.createdAt).getTime();
}

export function getLane(conversation: LiveConversation, now: number): Lane {
  const day = 24 * 60 * 60 * 1000;
  if (conversation.latestInteractionType === "call" && conversation.latestCallCreatedAt) {
    const isFresh = now - conversation.latestCallCreatedAt < day && getCreatedTimestamp(conversation) >= now - day && (conversation.messageCount ?? 999) <= 2;
    return isFresh ? "New" : "Needs Response";
  }
  if (conversation.csResolvedAt) return "Waiting on Customer";
  const urgency = getUnansweredUrgencyWindow({
    lastSenderRole: conversation.lastSenderRole,
    lastCustomerMessageTs: conversation.lastCustomerMessageTs,
    now,
  });
  if (urgency === "at_risk") return "At Risk";
  if (urgency === "needs_response") return "Needs Response";
  const isNew = conversation.lastSenderRole === "user" && getCreatedTimestamp(conversation) >= now - day && (conversation.messageCount ?? 999) <= 2;
  return isNew ? "New" : "Waiting on Customer";
}

/** Same rule the old board used: resolved threads leave the inbox unless a newer call came in. */
export function isActiveConversation(conversation: LiveConversation) {
  if (!conversation.csResolvedAt) return true;
  const resolved = new Date(conversation.csResolvedAt).getTime();
  return conversation.latestInteractionType === "call" && (conversation.latestCallCreatedAt ?? 0) > resolved;
}

/* ── New for the Baseboard design ───────────────────────────────────────── */

/** The prototype's four filters, plus Team and Resolved so nothing the old page could show is lost. */
export const INBOX_FILTERS = ["All messages", "Unread", "Needs reply", "Unassigned", "Team", "Resolved"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export function matchesSearch(conversation: LiveConversation, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${conversation.name} ${conversation.phone} ${conversation.lastMessage} ${conversation.csStatusTier ?? ""}`.toLowerCase().includes(needle);
}

export function matchesFilter(conversation: LiveConversation, filter: InboxFilter, now: number, lastAgentName: string | null | undefined, agentsLoaded: boolean) {
  const active = isActiveConversation(conversation);
  if (filter === "Resolved") return !active;
  if (!active) return false;
  if (filter === "All messages") return true;
  if (filter === "Unread") return conversation.hasUnanswered;
  if (filter === "Team") return isTeamMember(conversation);
  if (filter === "Unassigned") return agentsLoaded && !lastAgentName;
  const lane = getLane(conversation, now);
  return lane === "Needs Response" || lane === "At Risk";
}

/** Newest first — the same order the old board lanes used. */
export function sortConversations(conversations: LiveConversation[]) {
  return [...conversations].sort((a, b) => (b.latestCallCreatedAt ?? b.lastMsgTs ?? 0) - (a.latestCallCreatedAt ?? a.lastMsgTs ?? 0));
}

/** The small status line on the right of a row (the old board showed this as the lane). */
export function rowStatus(conversation: LiveConversation, now: number): { label: string; tone: "new" | "reply" | "risk" } | null {
  if (!isActiveConversation(conversation)) return null;
  const lane = getLane(conversation, now);
  if (lane === "At Risk") return { label: "At risk", tone: "risk" };
  if (lane === "Needs Response") return { label: "Needs reply", tone: "reply" };
  if (lane === "New") return { label: "New", tone: "new" };
  return null;
}

export function callDurationLabel(seconds?: number | null) {
  if (!seconds) return "Call";
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function rowTime(conversation: LiveConversation, now: number) {
  const ts = conversation.latestInteractionType === "call" && conversation.latestCallCreatedAt ? conversation.latestCallCreatedAt : conversation.lastMsgTs;
  if (!ts) return conversation.wait;
  const date = new Date(ts);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  if (sameDay) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (now - ts < 6 * 86_400_000) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** "Today", "Yesterday" or a short date — the divider pills in the conversation. */
export function dayLabel(ts: number | undefined, now: number) {
  if (!ts) return "Earlier";
  const date = new Date(ts);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(now - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

export function tierLabel(tier: string | null | undefined) {
  return tier ? tier.replaceAll("_", " ") : null;
}
