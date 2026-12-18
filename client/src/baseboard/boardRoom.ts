// Baseboard boards (owner, 2026-12-18): "build out the boards" and "give me a different team of three bots for each
// board. you can keep maya felix and mabel for same day operations". Pure helpers (no React) shared by the board page,
// the sidebar and the tests.
import { BB_BOARDS } from "./shellModel";
import maya from "@/assets/baseboard-home/maya.jpg";
import felix from "@/assets/baseboard-home/felix.jpg";
import mabel from "@/assets/baseboard-home/mabel.jpg";
import bloom from "@/assets/baseboard-home/bloom.jpg";
// The owner's role portraits (2026-12-18, company_role_portraits_15.zip), named here.
import vivian from "@/assets/board-bots/vivian.jpg";
import desmond from "@/assets/board-bots/desmond.jpg";
import elena from "@/assets/board-bots/elena.jpg";
import amara from "@/assets/board-bots/amara.jpg";
import diego from "@/assets/board-bots/diego.jpg";
import kai from "@/assets/board-bots/kai.jpg";
import zuri from "@/assets/board-bots/zuri.jpg";
import scarlett from "@/assets/board-bots/scarlett.jpg";
import rafael from "@/assets/board-bots/rafael.jpg";
import leela from "@/assets/board-bots/leela.jpg";
import marcus from "@/assets/board-bots/marcus.jpg";
import sofia from "@/assets/board-bots/sofia.jpg";
import grant from "@/assets/board-bots/grant.jpg";
import arjun from "@/assets/board-bots/arjun.jpg";
import nia from "@/assets/board-bots/nia.jpg";

export type RoomBot = { name: string; role: string; photo: string };
const bot = (name: string, photo: string, role: string): RoomBot => ({ name, role, photo });

/**
 * Each board's three AI teammates, shown at the top of the board and in the sidebar. There are 16 pictures for 21
 * places, so five appear on a second board with an extra role ("when you run out you can give them extra roles").
 */
export const BOARD_TEAMS: Record<string, readonly [RoomBot, RoomBot, RoomBot]> = {
  "announcements": [bot("Vivian", vivian, "Company updates"), bot("Desmond", desmond, "Operations news"), bot("Leela", leela, "Team news")],
  "same-day-operations": [bot("Maya", maya, "Customer success"), bot("Felix", felix, "Operations"), bot("Mabel", mabel, "Invoicing")],
  "sales": [bot("Rafael", rafael, "Sales lead"), bot("Scarlett", scarlett, "Marketing"), bot("Bloom", bloom, "New inquiries")],
  "renewals": [bot("Marcus", marcus, "Customer success"), bot("Diego", diego, "Renewal offers"), bot("Zuri", zuri, "Win-back ideas")],
  "payments": [bot("Elena", elena, "Finance lead"), bot("Arjun", arjun, "Accountant"), bot("Sofia", sofia, "Payment reports")],
  "schedule": [bot("Grant", grant, "Scheduling lead"), bot("Kai", kai, "Route planning"), bot("Sofia", sofia, "Schedule numbers")],
  "outbound-sales": [bot("Amara", amara, "Outbound lead"), bot("Scarlett", scarlett, "Campaigns"), bot("Diego", diego, "Call lists")],
  "office": [bot("Nia", nia, "Office assistant"), bot("Leela", leela, "People and hiring"), bot("Desmond", desmond, "Office manager")],
};

/** A board's three AI teammates (Command Chat has its own people). */
export function boardTeam(key: string | undefined): readonly RoomBot[] {
  return (key && BOARD_TEAMS[key]) || [];
}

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
