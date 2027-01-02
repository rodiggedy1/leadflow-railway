// Threads page (owner-approved 2026-12-24): tabs, groups and small helpers for the list. Display only; nothing is saved here.
import { BOARD_TEAMS, teammatePhoto, type RoomBot } from "./boardRoom";

export type ThreadsTab = "all" | "unread" | "waiting" | "mentions" | "mine";
export const THREADS_TABS: ReadonlyArray<{ key: ThreadsTab; label: string }> = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "waiting", label: "Waiting on you" },
  { key: "mentions", label: "@Mentions" },
  { key: "mine", label: "Mine" },
];

/** The list line the server sends (server/threadsInbox.ts ThreadSummary). */
export type ThreadItem = {
  parentId: number; channel: string; boardLabel: string; boardHref: string; title: string; parentFrom: string; parentAi: boolean; parentTs: number;
  replyCount: number; lastReply: { id: number; from: string; ai: boolean; body: string; ts: number } | null; lastActivityTs: number; participants: string[];
  unread: boolean; newCount: number; inIt: boolean; following: boolean; mentioned: boolean; mine: boolean; waitingOnMe: boolean;
  working: { name: string; doing: string | null } | null;
  searchText?: string;
};

/** Which threads a tab shows. Read / unread like Slack (owner, 2026-12-24: "let's go to slack read/unread"); no Done. */
export function inTab(thread: ThreadItem, tab: ThreadsTab): boolean {
  if (tab === "unread") return thread.following && thread.unread;
  if (tab === "waiting") return thread.waitingOnMe;
  if (tab === "mentions") return thread.mentioned;
  if (tab === "mine") return thread.mine;
  return true;
}

export function matchesSearch(thread: ThreadItem, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  // Owner, 2026-12-27: search every word of the thread (first message and all replies), not only its first and last lines.
  const text = [thread.title, thread.boardLabel, thread.parentFrom, thread.lastReply?.body ?? "", thread.lastReply?.from ?? "", ...thread.participants, thread.searchText ?? ""].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

/** keepId: the open thread stays in its tab while it is open (like Slack's Unreads), even after opening marked it read. */
/** `keep`: threads that stay in the tab even if they no longer fit it: the open one, and (owner, 2027-01-02: "it jumps")
 *  every thread you opened since you picked this tab, so reading a card on Unread never pulls it out from under you. */
export function filterThreads(threads: readonly ThreadItem[], tab: ThreadsTab, board: string, query: string, keep: number | null | ReadonlySet<number> = null): ThreadItem[] {
  const kept = (id: number) => (typeof keep === "number" ? keep === id : keep ? keep.has(id) : false);
  return threads.filter((thread) => (board === "all" || thread.channel === board) && (inTab(thread, tab) || kept(thread.parentId)) && matchesSearch(thread, query));
}

export type ThreadGroup = { key: "waiting" | "today" | "yesterday" | "earlier"; label: string; items: ThreadItem[] };
const dayKey = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`; };

/**
 * Today, Yesterday and Earlier, newest reply first (owner, 2026-12-27: most recently answered threads at the top).
 * "Waiting on you" is its own tab; it no longer pins old threads above new ones.
 */
export function groupThreads(threads: readonly ThreadItem[], _tab: ThreadsTab, now = Date.now()): ThreadGroup[] {
  const today = dayKey(now);
  const yesterday = dayKey(now - 24 * 60 * 60 * 1000);
  const groups: ThreadGroup[] = [
    { key: "waiting", label: "Waiting on you", items: [] },
    { key: "today", label: "Today", items: [] },
    { key: "yesterday", label: "Yesterday", items: [] },
    { key: "earlier", label: "Earlier", items: [] },
  ];
  for (const thread of threads) {
    const day = dayKey(thread.lastActivityTs);
    const group = day === today ? groups[1] : day === yesterday ? groups[2] : groups[3];
    group.items.push(thread);
  }
  for (const group of groups) group.items.sort((a, b) => b.lastActivityTs - a.lastActivityTs);
  return groups.filter((group) => group.items.length);
}

/** "2m", "3h", "Tue", "Dec 3". */
export function shortAgo(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24 && dayKey(at) === dayKey(now)) return `${hours}h`;
  const date = new Date(at);
  if (now - at < 6 * 24 * 60 * 60 * 1000) return date.toLocaleDateString(undefined, { weekday: "short" });
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** The AI teammates who can be brought into a thread on this board (Command Chat: Maya), same as the board's "Add teammate". */
export function threadTeamFor(channel: string): readonly RoomBot[] {
  if (channel === "command") return [{ name: "Maya", role: "Manager", photo: teammatePhoto("Maya") ?? "" }];
  return BOARD_TEAMS[channel] ?? [];
}

// Threads redesign (owner-approved 2026-12-24 after the demo: "Build it like demo"). Display only.
/** Each board's colour on its thread cards (stripe and label). Unknown boards use the Baseboard green. */
const BOARD_TONES: Record<string, { color: string; bg: string }> = {
  command: { color: "#315a49", bg: "#eef4f0" },
  announcements: { color: "#55606e", bg: "#eef0f3" },
  "same-day-operations": { color: "#c2553d", bg: "#fbece8" },
  sales: { color: "#7a4fc9", bg: "#f2ecfb" },
  "money-desk": { color: "#2e7d32", bg: "#e8f5e9" },
  renewals: { color: "#16857a", bg: "#e6f5f3" },
  payments: { color: "#a86f1d", bg: "#fbf1e1" },
  schedule: { color: "#2f6fd6", bg: "#eaf1fc" },
  "outbound-sales": { color: "#b0527a", bg: "#f9ebf1" },
  office: { color: "#6b7a2a", bg: "#f2f4e4" },
};
export function boardTone(channel: string): { color: string; bg: string } {
  return BOARD_TONES[channel] ?? BOARD_TONES.command;
}

/**
 * Which thread the page shows. The one already open stays open while it is in the list. Otherwise the first thread in
 * the list opens, so the page is never an empty "Pick a thread" screen. A thread opened from a link (?thread=) that is
 * not in the list at all is left as it is, so the page can say so.
 */
export function pickOpenThread(ordered: readonly ThreadItem[], all: readonly ThreadItem[], openId: number | null): number | null {
  if (openId !== null && ordered.some((thread) => thread.parentId === openId)) return openId;
  if (openId !== null && !all.some((thread) => thread.parentId === openId)) return openId;
  return ordered[0]?.parentId ?? null;
}

export function replyLabel(count: number): string {
  return `${count} ${count === 1 ? "reply" : "replies"}`;
}

/** The photo links stored on a message (a JSON list, or one link). */
export function mediaList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [value];
  }
}
export function attachmentUrl(url: string): string {
  return url.includes(".r2.dev/") ? `/api/media-proxy?url=${encodeURIComponent(url)}` : url;
}
