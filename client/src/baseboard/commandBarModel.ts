// Top bar "Command bar" (owner-approved 2026-12-22, "Build option B" / "Approve top bar"; no page name, owner): one
// search in the middle that searches texts, customers, boards and pages (and, on boards, board messages), and Leads /
// Tasks counters on the right. These are the bar's plain rules, kept apart from the screen code so they can be tested.
import { BB_BOARDS, BB_NAV_ITEMS, type BbNavKey } from "./shellModel";

export type GoToRow = { key: string; label: string; href: string; kind: "board" | "page" };

const GO_TO_LIMIT = 6;

/** "Go to" rows: with nothing typed, every board (what the old search panel listed); with words typed, the boards and
 *  left-menu pages whose names match (a leading "#" is ignored, as before). */
export function goToRows(query: string): GoToRow[] {
  const boards: GoToRow[] = BB_BOARDS.map((board) => ({ key: `board-${board.key}`, label: board.label, href: board.href, kind: "board" }));
  const term = query.trim().toLowerCase().replace(/^#/, "").trim();
  if (!term) return boards;
  const pages: GoToRow[] = BB_NAV_ITEMS.map((item) => ({ key: `page-${item.key}`, label: item.label, href: item.href, kind: "page" }));
  return [...boards, ...pages].filter((row) => row.label.toLowerCase().includes(term)).slice(0, GO_TO_LIMIT);
}

/** ⌘K on a Mac, Ctrl+K elsewhere: jump into the search. */
export function isSearchShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
}

/** The Bookings page already uses ⌘K for its own booking search, so the top bar leaves it to that page there. */
export function shortcutOnPage(active: BbNavKey | null): boolean {
  return active !== "bookings";
}

export function shortcutHint(platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? "⌘K" : "Ctrl K";
}

/** Counter wording: "27 leads", "1 task", or just "Leads" / "Tasks" when nothing is open. */
export function counterLabel(count: number, one: string, many: string): string {
  if (!count) return many.charAt(0).toUpperCase() + many.slice(1);
  return `${count > 99 ? "99+" : count} ${count === 1 ? one : many}`;
}
