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
  /** Other boards that also show it (a declined payment also shows on Payments, owner 2026-12-20). */
  alsoOn?: string[];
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
  // A raised new-booking notice shows on Command Chat and on Sales (owner, 2026-12-18).
  if (route && boardKey === NEW_BOOKING_BOARD && newBookingNotice(route.escalation?.reason)) return true;
  if (route) return route.board === boardKey || Boolean(route.alsoOn?.includes(boardKey));
  if (boardKey !== COMMAND_BOARD_KEY) return false;
  return routingFailed || !message.quickAction;
}

/** Whether a board shows a cleaner's text conversation. Command Chat shows every team text (owner-approved 2026-12-19);
 *  the other boards keep their own rule (Schedule, or Same Day Operations when the team works today). */
export function boardShowsTeamEvent(boardKey: string, sessionId: number, routes: FeedRoutes | null, routingFailed: boolean): boolean {
  if (boardKey === COMMAND_BOARD_KEY) return true;
  const route = routes?.[`s:${sessionId}`];
  return route ? route.board === boardKey : false;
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
export type RouteControl = { kind: "resolve"; key: string; by: string | null; reason: string | null; at: number } | { kind: "sort"; key: string } | { kind: "escalate"; key: string } | null;

export function routeControl(boardKey: string, route: FeedRoute | null): RouteControl {
  if (!route?.key) return null;
  if (boardKey === COMMAND_BOARD_KEY) {
    if (route.escalation) return { kind: "resolve", key: route.key, by: route.escalation.by, reason: route.escalation.reason, at: route.escalation.atMs };
    if (route.unsorted) return { kind: "sort", key: route.key };
    return null;
  }
  // Already in Command Chat (a new-booking notice also shown on Sales): nothing to send.
  if (route.escalation) return null;
  return { kind: "escalate", key: route.key };
}

/** Timeline ids (in order) that are the newest shown item of their conversation, so each conversation gets one set of controls. */
export function newestOfEachConversation(entries: readonly { id: string; route: FeedRoute | null }[]): Set<string> {
  const newest = new Map<string, string>();
  for (const entry of entries) if (entry.route?.key) newest.set(entry.route.key, entry.id);
  return new Set(newest.values());
}

// ── AI employee wording for routing cards (owner, 2026-12-18: "get rid of this card and build a regular card introduced
// by ai ... make the actions showing the ai operating like a real employee"). Display only; nothing is sent or saved.

// Owner, 2026-12-19 (Rizalina, support staff, was called the customer): only fields that name the customer. A sender
// (senderName, fromName), a cleaner (cleanerName) or a bare "name" can be one of our staff, so they are never read here.
const NAME_FIELDS = ["customerName", "leadName", "callerName", "contactName"] as const;

/** Who a feed card is about (the customer), from its saved details (one or two levels deep), or null. */
export function nameFromMetadata(metadata: string | null | undefined): string | null {
  if (!metadata) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(metadata); } catch { return null; }
  const levels: Array<Record<string, unknown>> = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || depth > 2) return;
    levels.push(value as Record<string, unknown>);
    for (const child of Object.values(value as Record<string, unknown>)) visit(child, depth + 1);
  };
  visit(parsed, 0);
  for (const field of NAME_FIELDS) {
    for (const record of levels) {
      const value = record[field];
      if (typeof value === "string" && value.trim() && !/^[+\d\s().-]+$/.test(value.trim()) && !value.includes("@")) return value.trim().slice(0, 60);
    }
  }
  return null;
}

/** "Sheila Grant" → "Sheila"; null → null. */
export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}

/** Escalations made by the AI or an automatic alert (not by a person on the team). */
export function escalatedByAi(by: string | null | undefined): boolean {
  const who = by?.trim() ?? "";
  return !who || /^(ai|instinct|claude|leadflow|system)$/i.test(who) || /\b(bot|ai|monitor|alarm|engine|alert)s?\b/i.test(who);
}

export type EscalationIntro = { fromAi: boolean; line: string; detail: string | null };

const CUSTOMER_SUBJECT = /^(?:the\s+|an?\s+)?(?:(?:existing|new|current|returning|recurring|regular)\s+)?(?:customer|client|caller|lead)\b/i;

/**
 * What is happening, in the AI's words (owner, 2026-12-18), from the note the AI wrote when it raised the conversation:
 * "Customer is cancelling all service…" becomes "Sheila is cancelling all service… I need a manager to decide."
 * An unanswered-text alarm reads "Michael has been waiting 25 minutes for a reply: “…”. Can someone answer?".
 */
export function escalationSentence(reason: string, name: string | null | undefined): string {
  const first = firstNameOf(name);
  const raw = reason.trim();
  const waiting = raw.match(/UNANSWERED\s*[—–-]\s*(\d+)\s*MIN/i);
  if (waiting) {
    const preview = raw.match(/"([^"\n]+)"/)?.[1]?.trim();
    return `${first ?? "A customer"} has been waiting ${waiting[1]} minutes for a reply${preview ? `: “${preview}”` : ""}. Can someone jump in? 🙏`;
  }
  let text = raw.replace(/\s+/g, " ");
  if (CUSTOMER_SUBJECT.test(text)) text = first ? text.replace(CUSTOMER_SUBJECT, first) : text.replace(CUSTOMER_SUBJECT, (found) => `The ${found.replace(/^(?:the|an?)\s+/i, "").toLowerCase()}`);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.!?]$/.test(text)) text += ".";
  return `${text} ${/manag/i.test(text) ? "Can a manager take this one?" : "I need a manager to decide on this one."}`;
}

// New-booking notices (owner, 2026-12-18): our own "New booking: …" text to the office line goes unanswered, so the
// unanswered-text alarm raises it. On the boards Maya celebrates it and asks for a check, and it also shows on Sales.
// Display only: the alarm, the text and the booking are unchanged.
export const NEW_BOOKING_LINE = "Congrats, there was a new booking folks. Can we double check this looks good?";
export const NEW_BOOKING_BOARD = "sales";
export const NEW_BOOKING_CHECK_LINE = "Resolve it here once the booking is checked and I'll send it back to its board.";

/** "… \"New booking: Brad · Deep Cleaning · …\"" → "New booking: Brad · Deep Cleaning · …"; anything else → null. */
export function newBookingNotice(text: string | null | undefined): string | null {
  const match = text?.match(/New booking:\s*([^"\n]+)/);
  const rest = match?.[1]?.trim();
  return rest ? `New booking: ${rest}` : null;
}

/**
 * How an escalation reads on Command Chat. The AI speaks in the first person; a person's escalation is shown as theirs.
 * `sameAsCard`: the reason is the card right above (an alarm or issue card), so it isn't repeated.
 */
export function escalationIntro(input: { name: string | null; by: string | null; reason: string | null; sameAsCard: boolean }): EscalationIntro {
  const first = firstNameOf(input.name);
  const whose = first ? `${first}'s conversation` : "this conversation";
  const reason = input.reason?.trim() || null;
  const booking = newBookingNotice(reason);
  // When the booking card is right above (it already says the congrats line), Maya doesn't repeat it.
  if (booking) return input.sameAsCard
    ? { fromAi: true, line: NEW_BOOKING_CHECK_LINE, detail: null }
    : { fromAi: true, line: NEW_BOOKING_LINE, detail: booking };
  if (escalatedByAi(input.by)) {
    if (input.sameAsCard || !reason) return { fromAi: true, line: `I flagged ${whose} for a manager. Once it's sorted, hit Resolve and I'll send it back to its board.`, detail: null };
    // Owner, 2026-12-18: "the ai should never just say that, say what is happening" — the AI's own note, with the name.
    return { fromAi: true, line: escalationSentence(reason, input.name), detail: null };
  }
  return { fromAi: false, line: `Sending ${whose} to management.`, detail: reason };
}

/**
 * Owner-approved 2026-12-21 (a 10:46 AM "Needs a manager" card sat under a 3:07 PM card): the manager card sits under the
 * conversation's newest card, so it shows that card's time, and says when it was first raised once the conversation has
 * moved on. Its line is written again for the new moment (a new line id), so it speaks to where things stand now.
 */
export function escalationTiming(key: string, raisedAt: number, newestAt: number | null | undefined): { shownAt: number; movedOn: boolean; lineId: string } {
  const shownAt = Math.max(raisedAt, newestAt ?? raisedAt);
  const movedOn = shownAt - raisedAt >= 60_000;
  return { shownAt, movedOn, lineId: movedOn ? `escalation:${key}:${raisedAt}:${shownAt}` : `escalation:${key}:${raisedAt}` };
}

/** How a conversation the AI couldn't place reads on Command Chat. */
export function unsortedIntro(name: string | null): string {
  const first = firstNameOf(name);
  return `I wasn't sure which board ${first ? `${first}'s conversation` : "this conversation"} belongs on. Can you pick one? I'll keep it there from now on.`;
}

/** The Sales board's AI lead introduces a lead that needs someone now (Leads "Act now"), in the first person. */
export function leadMomentLine(reason: string | null | undefined, name: string | null | undefined, followUpReason?: string | null): string | null {
  const first = firstNameOf(name) ?? "A lead";
  switch (reason) {
    case "replied": return `${first} texted back and is waiting on us. Can someone jump in? 🙏`;
    case "missed_call": return `${first} called and we missed it 😬 Can someone give them a call back?`;
    case "follow_up_due": return `⏰ Time to follow up with ${first}${followUpReason?.trim() ? `: ${followUpReason.trim()}` : "."}`;
    case "callback_due": return `${first}'s callback is due now. Can someone give them a ring? 📞`;
    default: return null;
  }
}
