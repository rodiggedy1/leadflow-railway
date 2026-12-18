// Board routing (owner-approved 2026-12-18): "Command Chat must no longer function as the master inbox displaying every
// conversation ... Every incoming message should be classified and routed directly to the appropriate departmental
// board." Pure helpers (no React) that decide which feed items each Baseboard board shows, from the server's routing
// answer (opsChat.boardRouting, server/boardRouting.ts). The production Command Chat page does not use these.
import { BB_BOARDS } from "./shellModel";

/** The board the owner's Command Chat keeps (management, exceptions and escalations). */
export const COMMAND_BOARD_KEY = "command";
/** Boards a conversation can be sent back to (Same day operations is worked out from today's appointments). Same list as server/boardRouting.ts. */
export const SORTABLE_BOARD_KEYS = ["sales", "renewals", "payments", "schedule", "outbound-sales", "office"] as const;
export type SortableBoardKey = (typeof SORTABLE_BOARD_KEYS)[number];

/** What the server says about one feed item ("m:<messageId>" or "s:<sessionId>"). */
export type FeedRoute = {
  board: string;
  key: string | null;
  escalation: { by: string | null; reason: string | null; atMs: number } | null;
  unsorted: boolean;
};
export type FeedRoutes = Record<string, FeedRoute>;

type FeedMessage = { id: number; quickAction: string | null };

/** Board name for a key ("sales" → "Sales"). */
export function boardLabel(key: string): string {
  return BB_BOARDS.find((board) => board.key === key)?.label ?? key;
}

/** The Command Chat messages and cleaner conversations to ask the server about (newest first, within its limits). */
export function routeRequest(messages: readonly { id: number }[], teamSessionIds: readonly number[]) {
  const messageIds = Array.from(new Set(messages.map((message) => message.id).filter((id) => id > 0))).sort((a, b) => b - a).slice(0, 600);
  const sessions = Array.from(new Set(teamSessionIds.filter((id) => Number.isInteger(id) && id > 0))).slice(0, 300);
  return { messageIds: messageIds.sort((a, b) => a - b), teamSessionIds: sessions.sort((a, b) => a - b) };
}

/**
 * Whether a board shows one Command Chat message or card.
 * - Your own message that is still sending (id ≤ 0) and this board's own team chat always show.
 * - Otherwise the server's answer decides. Until a new item has an answer, a staff message (no card) shows on Command
 *   Chat and nowhere else, and a card waits for its answer.
 * - If routing can't be read at all, Command Chat shows everything (nothing is ever hidden by a fault).
 */
export function boardShowsMessage(boardKey: string, message: FeedMessage, routes: FeedRoutes | null, roomIds: ReadonlySet<number>, routingFailed: boolean): boolean {
  if (message.id <= 0 || roomIds.has(message.id)) return true;
  const route = routes?.[`m:${message.id}`];
  if (route) return route.board === boardKey;
  if (boardKey !== COMMAND_BOARD_KEY) return false;
  return routingFailed || !message.quickAction;
}

/** Whether a board shows a cleaner's text conversation (same rules; Command Chat shows them all if routing fails). */
export function boardShowsTeamEvent(boardKey: string, sessionId: number, routes: FeedRoutes | null, routingFailed: boolean): boolean {
  const route = routes?.[`s:${sessionId}`];
  if (route) return route.board === boardKey;
  return routingFailed && boardKey === COMMAND_BOARD_KEY;
}

/** The route for a timeline item, if any. */
export function routeFor(routes: FeedRoutes | null, item: { kind: "message"; id: number } | { kind: "team"; sessionId: number }): FeedRoute | null {
  if (!routes) return null;
  return (item.kind === "message" ? routes[`m:${item.id}`] : routes[`s:${item.sessionId}`]) ?? null;
}

/**
 * The controls under a conversation's newest item on this board: Command Chat resolves escalations and sorts what the
 * AI wasn't sure about; every other board can send a conversation to Command Chat. Items without a person have none.
 */
export type RouteControl = { kind: "resolve"; key: string; by: string | null; reason: string | null } | { kind: "sort"; key: string } | { kind: "escalate"; key: string } | null;

export function routeControl(boardKey: string, route: FeedRoute | null): RouteControl {
  if (!route?.key) return null;
  if (boardKey === COMMAND_BOARD_KEY) {
    if (route.escalation) return { kind: "resolve", key: route.key, by: route.escalation.by, reason: route.escalation.reason };
    if (route.unsorted) return { kind: "sort", key: route.key };
    return null;
  }
  return { kind: "escalate", key: route.key };
}

/** Timeline ids (in order) that are the newest shown item of their conversation, so each conversation gets one set of controls. */
export function newestOfEachConversation(entries: readonly { id: string; route: FeedRoute | null }[]): Set<string> {
  const newest = new Map<string, string>();
  for (const entry of entries) if (entry.route?.key) newest.set(entry.route.key, entry.id);
  return new Set(newest.values());
}
