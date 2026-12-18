// Baseboard boards (owner, 2026-12-18): "build out the boards, for now put three of the ai that we are using as the top
// pictures for each of the other boards". Pure helpers (no React) shared by the board page and the tests.
import { BB_BOARDS } from "./shellModel";

/** The three AI employees in use (Maya, Felix, Mabel), shown at the top of every board for now. */
export const ROOM_AI = ["maya", "felix", "mabel"] as const;

/** Messages next to each other from the same person within this time read as one group (name shown once). */
export const GROUP_GAP_MS = 5 * 60 * 1000;

export type RoomMessage = { id: number; ts: number; from: string; role: string; body: string; threadParentId: number | null };
export type RoomRow =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: RoomMessage; grouped: boolean };

/** One of the eight boards by its address key (Command Chat has its own page). */
export function boardRoom(key: string | undefined) {
  return BB_BOARDS.find((board) => board.key === key && board.key !== "command") ?? null;
}

function dayKey(at: number) {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** "Today", "Yesterday" or "Tuesday, Dec 15" (local time). */
export function roomDayLabel(at: number, now = Date.now()): string {
  if (dayKey(at) === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday.getTime())) return "Yesterday";
  return new Date(at).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

/** Main messages only (thread replies stay in their thread), oldest first, with a day line before each new day. */
export function roomRows(messages: readonly RoomMessage[] | undefined, now = Date.now()): RoomRow[] {
  const main = (messages ?? []).filter((message) => !message.threadParentId).slice().sort((a, b) => a.ts - b.ts || a.id - b.id);
  const rows: RoomRow[] = [];
  let previous: RoomMessage | null = null;
  for (const message of main) {
    const newDay = !previous || dayKey(previous.ts) !== dayKey(message.ts);
    if (newDay) rows.push({ kind: "day", key: `day-${dayKey(message.ts)}`, label: roomDayLabel(message.ts, now) });
    const grouped = Boolean(previous && !newDay && previous.from === message.from && message.ts - previous.ts < GROUP_GAP_MS);
    rows.push({ kind: "message", key: `m-${message.id}`, message, grouped });
    previous = message;
  }
  return rows;
}

/** The newest message on the board, for "read up to here". */
export function newestMessageId(messages: readonly RoomMessage[] | undefined): number {
  return Math.max(0, ...(messages ?? []).filter((message) => !message.threadParentId).map((message) => message.id));
}

export function roomPlaceholder(label: string) {
  return `Message ${label}`;
}

export function roomInitials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
}
