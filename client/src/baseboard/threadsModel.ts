// Threads page (owner-approved 2026-12-24): tabs, groups and small helpers for the list. Display only; nothing is saved here.
import { BOARD_TEAMS, teammatePhoto, type RoomBot } from "./boardRoom";

export type ThreadsTab = "all" | "unread" | "waiting" | "mentions" | "mine" | "done";
export const THREADS_TABS: ReadonlyArray<{ key: ThreadsTab; label: string }> = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "waiting", label: "Waiting on you" },
  { key: "mentions", label: "@Mentions" },
  { key: "mine", label: "Mine" },
  { key: "done", label: "Done" },
];

/** The list line the server sends (server/threadsInbox.ts ThreadSummary). */
export type ThreadItem = {
  parentId: number; channel: string; boardLabel: string; boardHref: string; title: string; parentFrom: string; parentAi: boolean; parentTs: number;
  replyCount: number; lastReply: { id: number; from: string; ai: boolean; body: string; ts: number } | null; lastActivityTs: number; participants: string[];
  unread: boolean; newCount: number; inIt: boolean; following: boolean; mentioned: boolean; mine: boolean; waitingOnMe: boolean; done: boolean;
  working: { name: string; doing: string | null } | null;
};

/** Which threads a tab shows. Done threads only show under Done (and All keeps them out too, like an inbox). */
export function inTab(thread: ThreadItem, tab: ThreadsTab): boolean {
  if (tab === "done") return thread.done;
  if (thread.done) return false;
  if (tab === "unread") return thread.following && thread.unread;
  if (tab === "waiting") return thread.waitingOnMe;
  if (tab === "mentions") return thread.mentioned;
  if (tab === "mine") return thread.mine;
  return true;
}

export function matchesSearch(thread: ThreadItem, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [thread.title, thread.boardLabel, thread.parentFrom, thread.lastReply?.body ?? "", thread.lastReply?.from ?? "", ...thread.participants].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

export function filterThreads(threads: readonly ThreadItem[], tab: ThreadsTab, board: string, query: string): ThreadItem[] {
  return threads.filter((thread) => (board === "all" || thread.channel === board) && inTab(thread, tab) && matchesSearch(thread, query));
}

export type ThreadGroup = { key: "waiting" | "today" | "yesterday" | "earlier"; label: string; items: ThreadItem[] };
const dayKey = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`; };

/** Waiting on you first (outside the Done tab), then Today, Yesterday and Earlier by the last reply. */
export function groupThreads(threads: readonly ThreadItem[], tab: ThreadsTab, now = Date.now()): ThreadGroup[] {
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
    const group = tab !== "done" && thread.waitingOnMe ? groups[0] : day === today ? groups[1] : day === yesterday ? groups[2] : groups[3];
    group.items.push(thread);
  }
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
