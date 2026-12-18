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
import { and, eq, gt, gte, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { opsChatMessages, opsChatReads } from "../drizzle/schema";
import { COMMAND_CHANNEL, channelReaderId, type ChatIdentity } from "./commandChatSlack";

/** The eight boards, in the owner's order. Keys are the chat channel names (and the page address /admin/boards/<key>). */
export const BOARD_ROOM_KEYS = [
  "announcements",
  "same-day-operations",
  "sales",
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
 * New messages per board for the signed-in person: main messages (not thread replies) written by someone else,
 * after the last one they saw. Read-only.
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
    const rows: Array<{ id: number }> = await db
      .select({ id: opsChatMessages.id })
      .from(opsChatMessages)
      .where(and(
        eq(opsChatMessages.channel, channel),
        isNull(opsChatMessages.threadParentId),
        "afterId" in start ? gt(opsChatMessages.id, start.afterId) : gte(opsChatMessages.createdAt, start.since),
        myNames.length ? notInArray(sql`LOWER(${opsChatMessages.authorName})`, myNames) : undefined,
      ))
      .limit(UNREAD_COUNT_LIMIT + 1);
    return [channel, rows.length] as const;
  }));
  return Object.fromEntries(counts);
}
