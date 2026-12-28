/**
 * Baseboard boards (owner, 2026-12-18): "build out the boards" and "put the numbers next to the boards (new messages)".
 *
 * Eight team chat rooms next to Command Chat. Each one is an ordinary ops chat channel (the channel is already a free
 * text field, so nothing changes in the database structure). Messages are sent and listed with the existing
 * opsChat.sendMessage / opsChat.listChannelMessages; read positions use the same per-person "chat:" read rows that
 * Command Chat's "New messages" line uses (commandChatSlack.markChannelRead), one row per board.
 *
 * The AI does not act in these rooms yet: the owner gives the rules for each board next.
 */
import { and, desc, eq, gt, gte, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { opsChatMessages, opsChatReads } from "../drizzle/schema";
import { COMMAND_CHANNEL, channelReaderId, type ChatIdentity } from "./commandChatSlack";
import { routeFeed } from "./boardRouting";
import { isHiddenBoardCard } from "../shared/boardHiddenCards";

/** The eight boards, in the owner's order. Keys are the chat channel names (and the page address /admin/boards/<key>). */
export const BOARD_ROOM_KEYS = [
  "announcements",
  "same-day-operations",
  "sales",
  // Owner, 2026-12-25: Money Desk is a board, after Sales.
  "money-desk",
  "renewals",
  "payments",
  "schedule",
  "outbound-sales",
  "office",
] as const;
export type BoardRoomKey = (typeof BOARD_ROOM_KEYS)[number];

/** Every board with a number in the sidebar: Command Chat plus the eight boards. */
export const COUNTED_BOARD_CHANNELS = [COMMAND_CHANNEL, ...BOARD_ROOM_KEYS] as const;

/** Someone who has never opened a board sees the last day's messages as new (not the board's whole history). */
export const FIRST_VISIT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The sidebar shows "99+" above this, so counting stops one past it. */
export const UNREAD_COUNT_LIMIT = 99;

export function isBoardRoomKey(value: string): value is BoardRoomKey {
  return (BOARD_ROOM_KEYS as readonly string[]).includes(value);
}

/** Where counting starts for one board: after the last message this person has seen, or the last day on a first visit. */
export type UnreadStart = { afterId: number } | { since: Date };

export function unreadStarts(
  reads: ReadonlyArray<{ channel: string | null; lastReadMessageId: number }>,
  now: number,
): Record<string, UnreadStart> {
  const starts: Record<string, UnreadStart> = {};
  for (const channel of COUNTED_BOARD_CHANNELS) {
    const read = reads.find((row) => row.channel === channel);
    starts[channel] = read ? { afterId: read.lastReadMessageId } : { since: new Date(now - FIRST_VISIT_WINDOW_MS) };
  }
  return starts;
}

// The Drizzle database; kept loose like commandChatSlack.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/**
 * The fields the board feed's hidden-card rules read (owner-approved 2026-12-21: a board number must not count a card
 * the board never shows, or the number comes back after you read the board). The rules only read the text of system
 * messages and of unanswered alarms, so only those bring their text along.
 */
const HIDDEN_CARD_FIELDS = {
  quickAction: opsChatMessages.quickAction,
  role: opsChatMessages.authorRole,
  body: sql<string | null>`CASE WHEN ${opsChatMessages.authorRole} = 'system' OR ${opsChatMessages.quickAction} = 'unanswered_alarm' THEN ${opsChatMessages.body} ELSE NULL END`,
};

/** How many recent Command Chat cards are sorted onto boards for the numbers (the feed shows about this many). */
export const ROUTED_COUNT_WINDOW = 600;

function isAfterStart(start: UnreadStart, id: number, createdAt: Date): boolean {
  return "afterId" in start ? id > start.afterId : createdAt.getTime() >= start.since.getTime();
}

/**
 * New messages per board for the signed-in person: main messages (not thread replies) written by someone else,
 * after the last one they saw. Board routing (owner-approved 2026-12-18): Command Chat's cards count on the board
 * each conversation is routed to (server/boardRouting.ts), next to that board's own chat. If routing can't be read,
 * the numbers fall back to counting each channel on its own, as before.
 */
export async function boardUnreadCounts(db: Db, identity: ChatIdentity, now = Date.now()): Promise<Record<string, number>> {
  const reads: Array<{ channel: string | null; lastReadMessageId: number }> = await db
    .select({ channel: opsChatReads.channel, lastReadMessageId: opsChatReads.lastReadMessageId })
    .from(opsChatReads)
    .where(and(
      eq(opsChatReads.callerId, channelReaderId(identity)),
      inArray(opsChatReads.channel, [...COUNTED_BOARD_CHANNELS]),
      isNull(opsChatReads.cleanerJobId),
    ));
  const starts = unreadStarts(reads, now);
  const myNames = Array.from(new Set(identity.names.map((name) => name.trim().toLowerCase()).filter(Boolean)));
  const counts = await Promise.all(COUNTED_BOARD_CHANNELS.map(async (channel) => {
    const start = starts[channel]!;
    const rows: Array<{ id: number; quickAction?: string | null; role?: string | null; body?: string | null }> = await db
      .select({ id: opsChatMessages.id, ...HIDDEN_CARD_FIELDS })
      .from(opsChatMessages)
      .where(and(
        eq(opsChatMessages.channel, channel),
        isNull(opsChatMessages.threadParentId),
        "afterId" in start ? gt(opsChatMessages.id, start.afterId) : gte(opsChatMessages.createdAt, start.since),
        myNames.length ? notInArray(sql`LOWER(${opsChatMessages.authorName})`, myNames) : undefined,
      ))
      .limit(UNREAD_COUNT_LIMIT + 1);
    return [channel, rows.filter((row) => !isHiddenBoardCard(row)).length] as const;
  }));
  const result: Record<string, number> = Object.fromEntries(counts);
  try {
    const afterIds = Object.values(starts).flatMap((start) => "afterId" in start ? [start.afterId] : []);
    const sinces = Object.values(starts).flatMap((start) => "since" in start ? [start.since.getTime()] : []);
    const cards: Array<{ id: number; createdAt: Date | string; quickAction?: string | null; role?: string | null; body?: string | null }> = await db
      .select({ id: opsChatMessages.id, createdAt: opsChatMessages.createdAt, ...HIDDEN_CARD_FIELDS })
      .from(opsChatMessages)
      .where(and(
        eq(opsChatMessages.channel, COMMAND_CHANNEL),
        isNull(opsChatMessages.threadParentId),
        or(
          afterIds.length ? gt(opsChatMessages.id, Math.min(...afterIds)) : undefined,
          sinces.length ? gte(opsChatMessages.createdAt, new Date(Math.min(...sinces))) : undefined,
        ),
        myNames.length ? notInArray(sql`LOWER(${opsChatMessages.authorName})`, myNames) : undefined,
      ))
      .orderBy(desc(opsChatMessages.id))
      .limit(ROUTED_COUNT_WINDOW);
    const { refs } = await routeFeed(db, { messageIds: cards.map((card) => Number(card.id)), teamSessionIds: [] }, now);
    const routed: Record<string, number> = { [COMMAND_CHANNEL]: 0 };
    for (const card of cards) {
      if (isHiddenBoardCard(card)) continue; // the board never shows it, so it is never "seen"
      const route = refs[`m:${Number(card.id)}`];
      // A card can also show on other boards (a declined payment also shows on Payments, owner 2026-12-20).
      for (const board of [route?.board ?? COMMAND_CHANNEL, ...(route?.alsoOn ?? [])]) {
        const start = starts[board];
        if (!start || !isAfterStart(start, Number(card.id), card.createdAt instanceof Date ? card.createdAt : new Date(card.createdAt))) continue;
        routed[board] = (routed[board] ?? 0) + 1;
      }
    }
    result[COMMAND_CHANNEL] = 0;
    for (const [board, count] of Object.entries(routed)) {
      if (board in result) result[board] = Math.min(UNREAD_COUNT_LIMIT + 1, result[board]! + count);
    }
  } catch (error) {
    console.warn("[boardRooms] routed board numbers unavailable; counting each channel on its own:", error instanceof Error ? error.message : error);
  }
  return result;
}
