// Baseboard utility bar (prototype v33.2, owner 2026-12-18): Search panel, Notifications, Tasks page and Customers page.
// Pure helpers only, so the rules can be tested without the app. Every figure comes from data LeadFlow already has.
import type { CustomerTask } from "@shared/claudeCustomerTasks";

export const TASKS_HREF = "/admin/tasks";
export const AI_CALLS_HREF = "/admin/ai-calls";
export const CUSTOMERS_HREF = "/admin/customers";
export const BOARD_HREF = "/admin/boards/mib-command";
export const BOARD_ROOM = "Command Chat"; // was "#mib-command" (renamed by the owner, 2026-12-18)

// Private conversations open on the Command board (owner, 2026-12-25: "Fix board DM links"), by the person's staff
// number (never their email); the board opens the chat in its side panel and takes the number off the address.
export const dmBoardHref = (agentId: number) => `${BOARD_HREF}?dm=${agentId}`;
export function readOpenDm(search: string): number | null {
  const value = Number(new URLSearchParams(search).get("dm"));
  return Number.isInteger(value) && value > 0 ? value : null;
}
export function withoutOpenDm(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("dm");
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

// ── Time ────────────────────────────────────────────────────────────────────────
/** "9:18 AM" today, "Dec 16" before today (prototype notification and task rows). */
export function shortWhen(ts: number, now = Date.now()): string {
  const date = new Date(ts);
  const sameDay = date.toLocaleDateString("en-US", { timeZone: "America/New_York" }) === new Date(now).toLocaleDateString("en-US", { timeZone: "America/New_York" });
  return sameDay
    ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
}

/** The Eastern date (YYYY-MM-DD) a moment falls on; the Tasks page date filter compares with this. */
export function easternDay(ts: number): string {
  return new Date(ts).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

export function initialsOf(name: string): string {
  return name.split(/\s+/).filter((word) => /^[A-Za-z\u00C0-\u024F]/.test(word)).slice(0, 2).map((word) => word[0]!.toUpperCase()).join("") || "?";
}

export function firstLineOf(body: string): string {
  return body.split("\n").map((line) => line.replace(/[*_`]/g, "").trim()).find(Boolean) ?? "";
}

// ── Notifications ───────────────────────────────────────────────────────────────
/** The same "@Name" rule Command Chat uses for its mention bell (CommandChatExactLive mentionPattern). */
export function mentionPatternFor(names: readonly string[]): RegExp | null {
  const clean = names.map((name) => name.trim()).filter(Boolean);
  if (!clean.length) return null;
  return new RegExp(`@(${clean.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?:\\b|\\s|$)`, "i");
}

/** Command Chat stores the newest mention you have seen under this key; the bell shares it, so both agree. */
export const mentionSeenKey = (callerName: string) => `cmd_lastSeenMsgId_${callerName}`;

export type NoticeKind = "mention" | "thread" | "dm";
export type Notice = { key: string; kind: NoticeKind; title: string; body: string; where: string; ts: number; who: string; photoUrl: string | null; unread: boolean; href: string };

type RootMessage = { id: number; ts: number; from: string; body: string; threadParentId: number | null };
type ThreadInfo = { parentId: number; parentBody: string; lastReplyFrom: string | null; lastReplyBody: string | null; lastReplyTs: number; hasUnread: boolean };
type DmInfo = { key: string; agentId: number; name: string; photoUrl: string | null; unread: number; lastMessage: { body: string; ts: number; mine: boolean } | null };

export function buildNotices({ messages, threads, people, myNames, lastSeenMentionId, photoFor, dmHref }: {
  messages: readonly RootMessage[]; threads: readonly ThreadInfo[]; people: readonly DmInfo[];
  myNames: readonly string[]; lastSeenMentionId: number; photoFor: (name: string) => string | null; dmHref: string | ((agentId: number) => string);
}): Notice[] {
  const pattern = mentionPatternFor(myNames);
  const mine = new Set(myNames.map((name) => name.trim().toLowerCase()));
  const mentions: Notice[] = pattern ? messages
    .filter((message) => !message.threadParentId && message.id > 0 && !mine.has(message.from.trim().toLowerCase()) && pattern.test(message.body))
    .map((message) => ({ key: `mention-${message.id}`, kind: "mention" as const, title: "Mentioned you", body: firstLineOf(message.body), where: BOARD_ROOM, ts: message.ts,
      who: message.from, photoUrl: photoFor(message.from), unread: message.id > lastSeenMentionId, href: BOARD_HREF })) : [];
  const threadNotices: Notice[] = threads.filter((thread) => thread.lastReplyFrom && !mine.has(thread.lastReplyFrom.trim().toLowerCase())).map((thread) => ({
    key: `thread-${thread.parentId}`, kind: "thread" as const, title: `${thread.lastReplyFrom} replied in a thread`, body: firstLineOf(thread.lastReplyBody ?? thread.parentBody),
    // Owner, 2026-12-27: a thread reply opens that thread on the board (the board reads ?thread=), not just the board.
    where: BOARD_ROOM, ts: thread.lastReplyTs, who: thread.lastReplyFrom ?? "", photoUrl: photoFor(thread.lastReplyFrom ?? ""), unread: thread.hasUnread, href: `${BOARD_HREF}?thread=${thread.parentId}`,
  }));
  const dms: Notice[] = people.filter((person) => person.lastMessage && !person.lastMessage.mine).map((person) => ({
    key: `dm-${person.key}`, kind: "dm" as const, title: `Message from ${person.name}`, body: firstLineOf(person.lastMessage!.body), where: "Direct message",
    ts: person.lastMessage!.ts, who: person.name, photoUrl: person.photoUrl, unread: person.unread > 0, href: typeof dmHref === "function" ? dmHref(person.agentId) : dmHref,
  }));
  return [...mentions, ...threadNotices, ...dms].sort((a, b) => b.ts - a.ts).slice(0, 40);
}

export type NoticeFilter = "all" | "unread" | "mentions";
export function filterNotices(notices: readonly Notice[], filter: NoticeFilter): Notice[] {
  return notices.filter((notice) => filter === "all" || (filter === "unread" ? notice.unread : notice.kind === "mention"));
}

// ── Tasks page ──────────────────────────────────────────────────────────────────
/** Prototype statuses mapped onto LeadFlow's task states. A task with a booking change waiting for staff is
 *  "Needs approval"; nobody has taken it yet is "Needs attention"; claimed is "In progress"; done is "Completed". */
export type TaskRowStatus = "completed" | "approval" | "attention" | "progress";
export const TASK_STATUS_LABEL: Record<TaskRowStatus, string> = { completed: "Completed", approval: "Needs approval", attention: "Needs attention", progress: "In progress" };

export function taskRowStatus(task: Pick<CustomerTask, "status">, hasBookingChange: boolean): TaskRowStatus {
  if (task.status === "done") return "completed";
  if (hasBookingChange) return "approval";
  return task.status === "unclaimed" ? "attention" : "progress";
}

export type TaskFilter = "all" | "confirm" | "attention" | "progress" | "confirmed";
export const TASK_FILTERS: ReadonlyArray<{ key: TaskFilter; label: string }> = [
  { key: "all", label: "All" }, { key: "confirm", label: "To confirm" }, { key: "attention", label: "Needs attention" },
  { key: "progress", label: "In progress" }, { key: "confirmed", label: "Confirmed" },
];
const FILTER_STATUS: Record<Exclude<TaskFilter, "all">, TaskRowStatus> = { confirm: "approval", attention: "attention", progress: "progress", confirmed: "completed" };

export function matchesTaskFilter(status: TaskRowStatus, filter: TaskFilter): boolean {
  return filter === "all" || FILTER_STATUS[filter] === status;
}

export function taskStats(statuses: readonly TaskRowStatus[]) {
  return {
    total: statuses.length,
    completed: statuses.filter((status) => status === "completed").length,
    toConfirm: statuses.filter((status) => status === "approval").length,
    attention: statuses.filter((status) => status === "attention").length,
  };
}

export type TaskChannel = "sms" | "phone" | "ai" | "email";
export function taskChannel(task: CustomerTask): TaskChannel {
  if ("call" in task) return task.call.provider === "openphone" ? "phone" : "ai";
  return "email" in task ? "email" : "sms";
}
export const TASK_CHANNEL_LABEL: Record<TaskChannel, string> = { sms: "SMS", phone: "Phone call", ai: "AI call", email: "Email" };

// ── Customers page ──────────────────────────────────────────────────────────────
/** Recurring unless the recorded frequency says one time (or nothing is recorded). */
export function isRecurring(frequency: string | null | undefined): boolean {
  const value = (frequency ?? "").trim().toLowerCase();
  return Boolean(value) && !/one[\s-]*time|once|single/.test(value);
}

export type CustomerFilter = "all" | "recurring" | "one-time";
export function matchesCustomerFilter(frequency: string | null, filter: CustomerFilter): boolean {
  return filter === "all" || (filter === "recurring") === isRecurring(frequency);
}

export function upcomingCount(customers: ReadonlyArray<{ lastServiceDate: string; status: string }>, today: string): number {
  return customers.filter((customer) => customer.lastServiceDate >= today && !/cancel/i.test(customer.status)).length;
}

export function normalizedPhone(phone: string | null | undefined): string {
  return (phone ?? "").replace(/[^\d]/g, "").slice(-10);
}
export function displayPhone(phone: string | null | undefined): string {
  const value = normalizedPhone(phone);
  return value.length === 10 ? `(${value.slice(0, 3)}) ${value.slice(3, 6)}-${value.slice(6)}` : phone || "No phone recorded";
}
export function customerHref(phone: string, name: string, tab?: string): string {
  const params = new URLSearchParams({ phone, name });
  if (tab) params.set("tab", tab);
  return `${CUSTOMERS_HREF}?${params.toString()}`;
}

/** "Open conversation" from a task away from Command Chat (Tasks page, tasks panel on any page): texts open the customer's
 *  page on its messages tab, emails open the Emails board, calls have no conversation to open. */
export function taskConversationHref(task: CustomerTask): string | null {
  if ("call" in task) return null;
  if ("email" in task) return "/admin/emails-board";
  return task.customerPhone ? customerHref(task.customerPhone, task.customerName || "Customer", "messages") : null;
}
