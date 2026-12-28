/**
 * Threads page (owner-approved 2026-12-24, "Approve Threads plan"): every thread on Command Chat and the eight boards in
 * one list, like Slack's Threads view. Reading the list changes nothing. The only things saved are the viewer's own
 * marks, in the table the app already uses for "read up to here" (ops_chat_reads), under the viewer's own id:
 *   thread:<id>         read up to this reply (already written by the boards when a thread is opened)
 *   thread-follow:<id>  1 = following, 0 = unfollowed (only when the viewer chose; otherwise "in it" decides)
 * Read / unread like Slack (owner, 2026-12-24: "let's go to slack read/unread"): Mark read / Mark unread move the
 * viewer's own thread:<id> mark. The earlier thread-done:<id> marks are no longer read or written (rows left as they are).
 * No new table, no migration. Rollback: DELETE FROM ops_chat_reads WHERE channel LIKE 'thread-follow:%' OR channel LIKE 'thread-done:%';
 */
import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { opsChatMessages, opsChatReads } from "../drizzle/schema";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { mentionsName } from "../shared/threadTeammates";
import { BOARD_ROOM_KEYS } from "./boardRooms";
import { typersFor } from "./chatTyping";
import { COMMAND_CHANNEL, chatMessageFlags } from "./commandChatSlack";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;

/** Command Chat plus the eight boards. */
export const THREAD_CHANNELS: readonly string[] = [COMMAND_CHANNEL, ...BOARD_ROOM_KEYS];
/** The list shows threads with a reply in this many days; "Show older" asks for more. */
export const THREADS_WINDOW_DAYS = 30;
export const THREADS_MAX_WINDOW_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

export const readKey = (parentId: number) => `thread:${parentId}`;
export const followKey = (parentId: number) => `thread-follow:${parentId}`;

const AI_NAMES = new Set(["maya", ...Object.values(BOARD_TEAM_ROSTER).flatMap((board) => board.team.map((member) => member.name.toLowerCase()))]);
/**
 * Threads are started by people (owner, 2026-12-24: "threads are things started by people not bots"): the first post was
 * typed by a teammate, not written by an AI teammate, the system, or the app's own cards (new lead, booking, review,
 * dispatch alert, notes and activity records…), which are posted as "office" too but always carry a quickAction.
 * (cardStatus is no help: every message gets "active" by default, people's posts included.)
 */
export function isPersonStarted(row: { authorRole: string; quickAction?: string | null }): boolean {
  return row.authorRole === "office" && !row.quickAction;
}

/** True for posts written by an AI teammate (Maya, Grant, Felix…), not by a person. */
export function isAiPost(row: { authorName: string; authorRole: string }): boolean {
  return row.authorRole === "agent" && AI_NAMES.has(row.authorName.trim().toLowerCase());
}

export function boardLabelFor(channel: string): string {
  if (channel === COMMAND_CHANNEL) return "Command Chat";
  return BOARD_TEAM_ROSTER[channel]?.label ?? channel;
}
export function boardHrefFor(channel: string, parentId: number): string {
  const base = channel === COMMAND_CHANNEL ? "/admin/boards/mib-command" : `/admin/boards/${channel}`;
  return `${base}?thread=${parentId}`;
}

export type ThreadRow = { id: number; channel: string | null; authorName: string; authorRole: string; body: string; createdAt: Date; metadata: string | null; threadParentId: number | null };
export type Viewer = { names: readonly string[] };
export type ThreadMarks = { lastRead: number; follow: number | null };
export type ThreadWorking = { name: string; doing: string | null } | null;

export type ThreadSummary = {
  parentId: number;
  channel: string;
  boardLabel: string;
  boardHref: string;
  title: string;
  parentFrom: string;
  parentAi: boolean;
  parentTs: number;
  replyCount: number;
  lastReply: { id: number; from: string; ai: boolean; body: string; ts: number } | null;
  lastActivityTs: number;
  participants: string[];
  unread: boolean;
  newCount: number;
  inIt: boolean;
  following: boolean;
  mentioned: boolean;
  mine: boolean;
  waitingOnMe: boolean;
  /** The highest reply number in the thread: "read" saves this, as unread compares numbers, not times. */
  readUpTo: number;
  working: ThreadWorking;
  /** Every word of the thread (first message and all replies, with names), lower case, for the page's search. */
  searchText: string;
};

const SEARCH_TEXT_MAX = 2000;
/** The thread's words for search (owner, 2026-12-27: "searching for names … does not find the thread"). */
export function threadSearchText(parent: ThreadRow, replies: readonly ThreadRow[]): string {
  const rows = [parent, ...replies].filter((row) => !deleted(row));
  return rows.map((row) => `${row.authorName} ${row.body ?? ""}`).join(" ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, SEARCH_TEXT_MAX);
}

const LINE_MAX = 200;
export function firstLine(body: string | null | undefined, max = LINE_MAX): string {
  const line = (body ?? "").split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function isMe(name: string, viewer: Viewer): boolean {
  const key = name.trim().toLowerCase();
  return Boolean(key) && viewer.names.some((mine) => mine.trim().toLowerCase() === key);
}
function mentionsMe(body: string | null | undefined, viewer: Viewer): boolean {
  return viewer.names.some((name) => name.trim() && mentionsName(body, name));
}
function deleted(row: ThreadRow): boolean {
  return chatMessageFlags(row.metadata).deleted;
}

/**
 * "Waiting on you": the newest reply is an AI teammate's, it asks a question, and it is aimed at you — it @'s you, or
 * you were the last person (not an AI) to post in the thread. A rule, not mind-reading.
 */
export function isWaitingOnMe(parent: ThreadRow, replies: readonly ThreadRow[], viewer: Viewer): boolean {
  const last = replies[replies.length - 1];
  if (!last || !isAiPost(last) || deleted(last) || !last.body.includes("?")) return false;
  if (mentionsMe(last.body, viewer)) return true;
  const people = [parent, ...replies.slice(0, -1)].filter((row) => !isAiPost(row) && row.authorRole !== "system");
  const lastPerson = people[people.length - 1];
  return Boolean(lastPerson && isMe(lastPerson.authorName, viewer));
}

/** One thread's line in the list. Pure: everything it needs is passed in. */
export function summarizeThread(parent: ThreadRow, replies: readonly ThreadRow[], marks: ThreadMarks, viewer: Viewer, working: ThreadWorking): ThreadSummary {
  const channel = parent.channel ?? COMMAND_CHANNEL;
  const shown = replies.filter((row) => !deleted(row));
  const last = shown[shown.length - 1] ?? null;
  const all = [parent, ...replies];
  const mine = isMe(parent.authorName, viewer) || replies.some((row) => isMe(row.authorName, viewer));
  const mentioned = all.some((row) => !isMe(row.authorName, viewer) && !deleted(row) && mentionsMe(row.body, viewer));
  const inIt = mine || mentioned;
  const following = marks.follow === null ? inIt : marks.follow === 1;
  const fromOthers = replies.filter((row) => row.id > marks.lastRead && !isMe(row.authorName, viewer) && !deleted(row));
  const unread = fromOthers.length > 0;
  const participants: string[] = [];
  for (const row of [...all].reverse()) {
    if (row.authorRole === "system") continue;
    if (!participants.some((name) => name.toLowerCase() === row.authorName.toLowerCase())) participants.push(row.authorName);
  }
  const parentDeleted = deleted(parent);
  return {
    parentId: parent.id,
    channel,
    boardLabel: boardLabelFor(channel),
    boardHref: boardHrefFor(channel, parent.id),
    title: parentDeleted ? "Deleted message" : (firstLine(parent.body, 140) || "Card"),
    parentFrom: parent.authorName,
    parentAi: isAiPost(parent),
    parentTs: parent.createdAt.getTime(),
    replyCount: shown.length,
    lastReply: last ? { id: last.id, from: last.authorName, ai: isAiPost(last), body: firstLine(last.body), ts: last.createdAt.getTime() } : null,
    lastActivityTs: last ? last.createdAt.getTime() : parent.createdAt.getTime(),
    participants: participants.slice(0, 6),
    unread,
    newCount: fromOthers.length,
    inIt,
    following,
    mentioned,
    mine,
    // Read means you clicked the card (owner, 2026-12-27): a read thread is not "waiting on you" until a new reply comes.
    waitingOnMe: unread && isWaitingOnMe(parent, replies, viewer),
    readUpTo: replies.reduce((max, row) => Math.max(max, row.id), 0),
    working,
    searchText: threadSearchText(parent, replies),
  };
}

export type ThreadsInboxCounts = { unread: number; waiting: number; mentions: number };
/** Numbers for the tabs and the sidebar: only threads you follow (unread = new replies you have not read). */
export function threadsCounts(threads: readonly ThreadSummary[]): ThreadsInboxCounts {
  const open = threads.filter((thread) => thread.following);
  return {
    unread: open.filter((thread) => thread.unread).length,
    waiting: open.filter((thread) => thread.waitingOnMe).length,
    mentions: open.filter((thread) => thread.mentioned && thread.unread).length,
  };
}

export type FollowedReply = { parentId: number; channel: string; boardHref: string; title: string; replyId: number; from: string; ai: boolean; body: string; ts: number; newCount: number };
/**
 * Followed threads with a new reply from someone else (owner, 2026-12-28, "does a post in a thread give a notification
 * without an @ … see what Slack does"): the newest reply of each, for the small "replied in a thread you follow" card.
 * Replies that @ you are left out: the @ card already shows them.
 */
export function followedReplies(threads: readonly ThreadSummary[], viewer: Viewer, limit = 10): FollowedReply[] {
  return threads
    .filter((thread) => thread.following && thread.unread && thread.lastReply && !isMe(thread.lastReply.from, viewer) && !mentionsMe(thread.lastReply.body, viewer))
    .slice(0, limit)
    .map((thread) => ({
      parentId: thread.parentId, channel: thread.channel, boardHref: thread.boardHref, title: thread.title,
      replyId: thread.lastReply!.id, from: thread.lastReply!.from, ai: thread.lastReply!.ai, body: thread.lastReply!.body, ts: thread.lastReply!.ts,
      newCount: thread.newCount,
    }));
}

function workingIn(parentId: number, now: number): ThreadWorking {
  const typing = typersFor(readKey(parentId), "", now);
  const name = typing.agents[0];
  return name ? { name, doing: typing.doing?.[name] ?? null } : null;
}

/**
 * The list for one viewer: threads on Command Chat and the boards with a reply in the last `days` days, newest first.
 * Read-only. Uses the (channel, createdAt) index; the parents are read by id.
 */
export async function loadThreadsInbox(db: Db, viewer: Viewer & { readerId: string }, options: { days?: number; now?: number } = {}): Promise<{ threads: ThreadSummary[]; counts: ThreadsInboxCounts; days: number }> {
  const now = options.now ?? Date.now();
  const days = Math.min(Math.max(Math.round(options.days ?? THREADS_WINDOW_DAYS), 1), THREADS_MAX_WINDOW_DAYS);
  const since = new Date(now - days * DAY_MS);
  const columns = {
    id: opsChatMessages.id, channel: opsChatMessages.channel, authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole,
    body: opsChatMessages.body, createdAt: opsChatMessages.createdAt, metadata: opsChatMessages.metadata, threadParentId: opsChatMessages.threadParentId,
  };
  const parentColumns = { ...columns, quickAction: opsChatMessages.quickAction };
  const recent: ThreadRow[] = await db.select(columns).from(opsChatMessages).where(and(
    inArray(opsChatMessages.channel, [...THREAD_CHANNELS]),
    gte(opsChatMessages.createdAt, since),
    isNotNull(opsChatMessages.threadParentId),
    isNull(opsChatMessages.cleanerJobId),
    isNull(opsChatMessages.dmThread),
  ));
  const parentIds = Array.from(new Set(recent.map((row) => row.threadParentId!).filter(Boolean)));
  if (!parentIds.length) return { threads: [], counts: { unread: 0, waiting: 0, mentions: 0 }, days };

  const parents: ThreadRow[] = (await db.select(parentColumns).from(opsChatMessages).where(and(
    inArray(opsChatMessages.id, parentIds),
    isNull(opsChatMessages.threadParentId),
    isNull(opsChatMessages.cleanerJobId),
    isNull(opsChatMessages.dmThread),
    // Owner, 2026-12-27 ("add cards"): threads under cards and agents' posts are listed too, not only threads people started.
  ))).filter((row: ThreadRow & { quickAction: string | null }) => row.channel && THREAD_CHANNELS.includes(row.channel));
  if (!parents.length) return { threads: [], counts: { unread: 0, waiting: 0, mentions: 0 }, days };

  // Older replies of these threads (a thread started before the window): same index, from the oldest parent on.
  const oldest = parents.reduce((min, row) => Math.min(min, row.createdAt.getTime()), since.getTime());
  const replies: ThreadRow[] = oldest < since.getTime()
    ? await db.select(columns).from(opsChatMessages).where(and(
      inArray(opsChatMessages.channel, [...THREAD_CHANNELS]),
      gte(opsChatMessages.createdAt, new Date(oldest)),
      inArray(opsChatMessages.threadParentId, parents.map((row) => row.id)),
    ))
    : recent;
  const byParent = new Map<number, ThreadRow[]>();
  for (const row of replies) {
    if (!row.threadParentId) continue;
    const list = byParent.get(row.threadParentId) ?? [];
    list.push(row);
    byParent.set(row.threadParentId, list);
  }

  const keys = parents.flatMap((row) => [readKey(row.id), followKey(row.id)]);
  const marks = new Map<string, number>();
  for (let start = 0; start < keys.length; start += 900) {
    const rows: Array<{ channel: string | null; lastReadMessageId: number }> = await db
      .select({ channel: opsChatReads.channel, lastReadMessageId: opsChatReads.lastReadMessageId })
      .from(opsChatReads)
      .where(and(eq(opsChatReads.callerId, viewer.readerId), isNull(opsChatReads.cleanerJobId), inArray(opsChatReads.channel, keys.slice(start, start + 900))));
    for (const row of rows) if (row.channel) marks.set(row.channel, Math.max(marks.get(row.channel) ?? 0, row.lastReadMessageId));
  }

  const threads = parents.map((parent) => {
    const list = (byParent.get(parent.id) ?? []).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);
    return summarizeThread(parent, list, {
      lastRead: marks.get(readKey(parent.id)) ?? 0,
      follow: marks.has(followKey(parent.id)) ? marks.get(followKey(parent.id))! : null,
    }, viewer, workingIn(parent.id, now));
  }).filter((thread) => thread.replyCount > 0)
    .sort((a, b) => b.lastActivityTs - a.lastActivityTs);
  return { threads, counts: threadsCounts(threads), days };
}

/** Saves one of the viewer's own marks (follow / read). Touches only that viewer's rows for that thread (all of them, so a
 * second copy of the row can never keep an old, higher read mark: the list reads the highest). */
export async function saveThreadMark(db: Db, viewer: { readerId: string; name: string }, key: string, value: number): Promise<void> {
  const where = and(eq(opsChatReads.callerId, viewer.readerId), eq(opsChatReads.channel, key), isNull(opsChatReads.cleanerJobId));
  const existing = await db.select({ id: opsChatReads.id }).from(opsChatReads).where(where).limit(1);
  if (existing.length) {
    await db.update(opsChatReads).set({ lastReadMessageId: value, callerName: viewer.name, updatedAt: new Date() }).where(where);
  } else {
    await db.insert(opsChatReads).values({ callerId: viewer.readerId, callerName: viewer.name, channel: key, cleanerJobId: null, lastReadMessageId: value });
  }
}

/** The thread's newest reply id, or null when it is not a thread on Command Chat or a board (cards included, 2026-12-27). Counts replies saved
 * under any board, like the list does (an AI teammate from another board, e.g. Maya, saves its reply under its own board). */
export async function latestReplyId(db: Db, parentId: number): Promise<number | null> {
  const [parent] = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, createdAt: opsChatMessages.createdAt, threadParentId: opsChatMessages.threadParentId, dmThread: opsChatMessages.dmThread, cleanerJobId: opsChatMessages.cleanerJobId,
    authorRole: opsChatMessages.authorRole, quickAction: opsChatMessages.quickAction })
    .from(opsChatMessages).where(eq(opsChatMessages.id, parentId)).limit(1);
  if (!parent || parent.threadParentId || parent.dmThread || parent.cleanerJobId != null || !parent.channel || !THREAD_CHANNELS.includes(parent.channel)) return null;
  const rows: Array<{ id: number }> = await db.select({ id: opsChatMessages.id }).from(opsChatMessages)
    .where(and(inArray(opsChatMessages.channel, [...THREAD_CHANNELS]), gte(opsChatMessages.createdAt, parent.createdAt), eq(opsChatMessages.threadParentId, parentId)));
  return rows.reduce((max, row) => Math.max(max, row.id), 0);
}

/**
 * "Mark all as read" on the Threads page (owner-approved 2026-12-27): every unread thread in the viewer's list, read up to
 * its newest reply. Only the viewer's own thread:<id> marks move; a thread can still be marked unread one by one.
 */
export function allReadMarks(threads: readonly ThreadSummary[]): Array<{ parentId: number; mark: number }> {
  return threads.filter((thread) => thread.unread && thread.readUpTo > 0).map((thread) => ({ parentId: thread.parentId, mark: thread.readUpTo }));
}

/**
 * The viewer's new read mark for Mark read / Mark unread, or null when it is not a thread. Read: up to the newest reply.
 * Unread: just before the newest reply someone else wrote (the thread shows at least one new reply), or 0 when nobody
 * else has replied. Message ids, not times, as the list compares them (server/threadsInbox.ts summarizeThread).
 */
export async function threadReadMark(db: Db, parentId: number, viewer: Viewer, read: boolean): Promise<number | null> {
  const latest = await latestReplyId(db, parentId);
  if (latest === null) return null;
  if (read) return latest;
  const [parent] = await db.select({ createdAt: opsChatMessages.createdAt }).from(opsChatMessages).where(eq(opsChatMessages.id, parentId)).limit(1);
  const rows: Array<{ id: number; authorName: string; metadata: string | null }> = await db
    .select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, metadata: opsChatMessages.metadata })
    .from(opsChatMessages)
    .where(and(inArray(opsChatMessages.channel, [...THREAD_CHANNELS]), gte(opsChatMessages.createdAt, parent.createdAt), eq(opsChatMessages.threadParentId, parentId)));
  const fromOthers = rows.filter((row) => !isMe(row.authorName, viewer) && !chatMessageFlags(row.metadata).deleted);
  const newest = fromOthers.reduce((max, row) => Math.max(max, row.id), 0);
  return newest > 0 ? newest - 1 : 0;
}
