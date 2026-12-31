/**
 * Board memory (owner-approved 2026-12-21: "agents should know the full history and details of their respective boards").
 *
 * 1. Recent activity: every time a board's AI teammate answers, they first read what happened on their board lately: the
 *    main chat (people and AI teammates), its thread replies (owner, 2026-12-27: "threads aren't read") and the cards on
 *    that board, oldest first, capped. Messages already in the conversation they are answering are left out so nothing
 *    is read twice. Each line also says what an AI teammate did with it (a proposal made, a text sent).
 * 2. History search (board_history tool): search the board's whole history by words, person and dates, threads
 *    included. A teammate searches their own board; Maya in Command Chat (who reads everything) can search any board.
 *    Not literal (owner, 2026-12-27: "search is too literal"): a message matches on any of the words, in its text or in
 *    what was done with it (names, links), with plural and -ing/-ed endings ignored; the most words matched come first.
 *
 * Read-only: nothing here writes to the database, sorts a conversation or sends anything. Which board a card is on is
 * read from the boards' saved choices (conversation_boards) with the same rules the boards use (./boardRouting
 * displayBoard and paymentRoute); a conversation the boards have never sorted yet counts on the board its card type
 * points to. Same day operations: a customer with a cleaning today.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, like, lt, lte, or, sql } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import {
  CARD_BOARD_HINTS, COMMAND_BOARD, contactFromMetadata, displayBoard, easternDate, emailKey, escalationOpen, isPaymentCard,
  isSortableBoard, PAYMENTS_BOARD, paymentRoute, phoneKey, SAME_DAY_BOARD, type BoardRow, type RouteBoard,
} from "../boardRouting";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** How much recent activity a teammate reads before answering. */
export const RECENT_DAYS = 3;
export const RECENT_CHAT_MESSAGES = 30;
export const RECENT_CARDS = 20;
/** How many cards are looked at to find the ones on a board (newest first). */
const CARDS_SCANNED = 400;
const LINE_LENGTH = 280;
/** board_history (owner, 2026-12-27: "Remove the caps that hide data"): every match. Safety bounds only: at most this many
 * messages are read from each source, and the answer stays under HISTORY_MAX_CHARS (the best matches first); either one
 * reached is said in the answer's note. */
export const HISTORY_SAFETY_ROWS = 5000;
export const HISTORY_MAX_CHARS = 150_000;
const HISTORY_MAX_DAYS = 400;

const FAILED_ACTION = "maya_failed";

export type MemoryRow = { id: number; channel: string | null; authorName: string; authorRole: string; body: string; quickAction: string | null;
  metadata: string | null; threadParentId: number | null; createdAt: Date | string | number; sessionId?: number | null };

const rowsOf = (result: unknown): Array<Record<string, unknown>> => {
  if (Array.isArray(result) && Array.isArray(result[0])) return result[0] as Array<Record<string, unknown>>;
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  return ((result as { rows?: unknown[] } | null)?.rows ?? []) as Array<Record<string, unknown>>;
};
const msOf = (value: MemoryRow["createdAt"]) => { const date = value instanceof Date ? value : new Date(value); return Number.isFinite(date.getTime()) ? date.getTime() : 0; };
const clip = (value: string, length = LINE_LENGTH) => { const flat = value.replace(/\s+/g, " ").trim(); return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat; };
export function easternStamp(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const FIELDS = {
  id: opsChatMessages.id, channel: opsChatMessages.channel, authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole,
  body: opsChatMessages.body, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata,
  threadParentId: opsChatMessages.threadParentId, createdAt: opsChatMessages.createdAt, sessionId: opsChatMessages.sessionId,
};

// ── Which board a card is on (pure; the same rules as boardRouting.routeFeed, read-only) ─────────────────────────────

/** The boards a Command Chat card shows on, from its conversation's saved row (null: never sorted) and today's customers. */
export function cardBoards(card: Pick<MemoryRow, "quickAction" | "metadata">, key: string | null, row: BoardRow | null, sameDayToday: boolean): string[] {
  const hint: RouteBoard | undefined = card.quickAction ? CARD_BOARD_HINTS[card.quickAction] : undefined;
  const chargeCard = card.quickAction === "payment_recovery";
  const both = (entry: { board: string; alsoOn?: string[] }) => [entry.board, ...(entry.alsoOn ?? [])];
  const unsorted: RouteBoard = hint && isSortableBoard(hint) ? hint : "schedule";
  if (key && card.quickAction === "lockout_case") return [escalationOpen(row) ? COMMAND_BOARD : SAME_DAY_BOARD];
  if (key && isPaymentCard(card)) {
    const board = displayBoard(row, sameDayToday, PAYMENTS_BOARD);
    return both(paymentRoute({ board, key, escalation: null, unsorted: false }, chargeCard));
  }
  if (key) return [displayBoard(row, sameDayToday, unsorted)];
  if (isPaymentCard(card)) return both(paymentRoute({ board: PAYMENTS_BOARD, key: null, escalation: null, unsorted: false }, chargeCard));
  return [hint ?? COMMAND_BOARD];
}

/** Which of these Command Chat cards are on `board`. Reads saved board choices and today's cleanings; writes nothing. */
export async function cardsOnBoard(db: Db, cards: MemoryRow[], board: string, nowMs: number): Promise<MemoryRow[]> {
  if (!cards.length) return [];
  const contacts = new Map<number, ReturnType<typeof contactFromMetadata>>(cards.map((card) => {
    const contact = contactFromMetadata(card.metadata);
    return [card.id, { ...contact, sessionId: card.sessionId ?? contact.sessionId }];
  }));
  // A text-conversation card carries its conversation's session, not the phone.
  const sessionIds = Array.from(new Set(Array.from(contacts.values()).filter((c) => !c.key && c.sessionId).map((c) => c.sessionId as number)));
  const sessionPhone = new Map<number, string>();
  if (sessionIds.length) {
    const rows = rowsOf(await db.execute(sql`SELECT id, leadPhone FROM conversation_sessions WHERE id IN (${sql.join(sessionIds.map((id) => sql`${id}`), sql`, `)})`));
    for (const row of rows) { const key = phoneKey(row.leadPhone); if (key) sessionPhone.set(Number(row.id), key); }
  }
  const keyOf = new Map<number, string | null>();
  for (const card of cards) {
    const contact = contacts.get(card.id)!;
    keyOf.set(card.id, contact.key ?? (contact.sessionId ? sessionPhone.get(contact.sessionId) ?? null : null));
  }
  const keys = Array.from(new Set(Array.from(keyOf.values()).filter((key): key is string => Boolean(key))));
  const saved = new Map<string, BoardRow>();
  for (let index = 0; index < keys.length; index += 300) {
    const chunk = keys.slice(index, index + 300);
    const rows = rowsOf(await db.execute(sql`SELECT conversationKey, board, decidedBy, reason, lastItemAtMs, escalatedAtMs, escalatedBy, escalationReason, resolvedAtMs, resolvedBy
      FROM conversation_boards WHERE conversationKey IN (${sql.join(chunk.map((key) => sql`${key}`), sql`, `)})`));
    const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
    for (const row of rows) {
      saved.set(String(row.conversationKey), { conversationKey: String(row.conversationKey), board: String(row.board), decidedBy: String(row.decidedBy ?? ""),
        reason: (row.reason as string | null) ?? null, lastItemAtMs: Number(row.lastItemAtMs ?? 0), escalatedAtMs: num(row.escalatedAtMs),
        escalatedBy: (row.escalatedBy as string | null) ?? null, escalationReason: (row.escalationReason as string | null) ?? null,
        resolvedAtMs: num(row.resolvedAtMs), resolvedBy: (row.resolvedBy as string | null) ?? null });
    }
  }
  // Same day operations: customers with a cleaning today (the Day Board's own filter).
  const today = new Set<string>();
  if (keys.length) {
    const rows = rowsOf(await db.execute(sql`SELECT customerPhone, customerEmail FROM leadflow_jobs
      WHERE jobDate = ${easternDate(nowMs)} AND bookingStatus NOT IN ('cancelled', 'rescheduled', 'missing_from_launch27')`));
    for (const row of rows) {
      const phone = phoneKey(row.customerPhone); if (phone) today.add(phone);
      const email = emailKey(row.customerEmail); if (email) today.add(email);
    }
  }
  return cards.filter((card) => {
    const key = keyOf.get(card.id) ?? null;
    return cardBoards(card, key, key ? saved.get(key) ?? null : null, key ? today.has(key) : false).includes(board);
  });
}

// ── Recent activity (read before every answer) ───────────────────────────────────────────────────────────────────────

/** What an AI teammate did with a message (its saved actions that worked), in their own summary words. */
export function actionsDone(metadata: string | null): string[] {
  if (!metadata) return [];
  try {
    const list = (JSON.parse(metadata) as { mayaActions?: unknown }).mayaActions;
    if (!Array.isArray(list)) return [];
    return list.flatMap((action) => action && typeof action === "object" && (action as { ok?: unknown }).ok !== false
      && typeof (action as { summary?: unknown }).summary === "string" && (action as { summary: string }).summary.trim() ? [(action as { summary: string }).summary.trim()] : []);
  } catch { return []; }
}

/** One line of activity as the teammate reads it. A thread reply says which thread (its first words, when known). */
export function activityLine(row: MemoryRow, threadTitles?: Map<number, string>): string {
  const card = row.quickAction ? ` · ${row.quickAction.replace(/_/g, " ")} card` : "";
  const title = row.threadParentId ? threadTitles?.get(row.threadParentId) : undefined;
  const thread = row.threadParentId ? (title ? ` · in the thread "${clip(title, 80)}"` : ` · in a thread`) : "";
  const done = actionsDone(row.metadata);
  const did = done.length ? ` · did: ${clip(done.join("; "))}` : "";
  return `- ${easternStamp(msOf(row.createdAt))} · ${row.authorName}${card}${thread}: ${clip(row.body) || "(no text)"}${did}`;
}

/** The first words of each thread's first message, for the thread replies in `rows`. Read-only. */
async function threadTitlesFor(db: Db, rows: MemoryRow[]): Promise<Map<number, string>> {
  const titles = new Map<number, string>();
  for (const row of rows) if (!row.threadParentId) titles.set(row.id, row.body);
  const missing = Array.from(new Set(rows.flatMap((row) => row.threadParentId && !titles.has(row.threadParentId) ? [row.threadParentId] : [])));
  if (missing.length) {
    const parents = await db.select({ id: opsChatMessages.id, body: opsChatMessages.body }).from(opsChatMessages)
      .where(inArray(opsChatMessages.id, missing)) as Array<{ id: number; body: string }>;
    for (const parent of parents) titles.set(Number(parent.id), String(parent.body ?? ""));
  }
  return titles;
}

/** The recent-activity block, or null when there is nothing to add. */
export function recentActivityBlock(place: string, rows: MemoryRow[], threadTitles?: Map<number, string>): string | null {
  if (!rows.length) return null;
  const sorted = rows.slice().sort((a, b) => msOf(a.createdAt) - msOf(b.createdAt) || a.id - b.id);
  return [
    `[Recent activity on ${place} (its main chat, its threads and its cards from the last ${RECENT_DAYS} days, oldest first; for anything older or more detail use board_history). For your background only: answer the message below.]`,
    ...sorted.map((row) => activityLine(row, threadTitles)),
    "[End of recent activity. The conversation you are answering follows.]",
  ].join("\n");
}

/**
 * What happened on the board lately, before `beforeId` and leaving out `skipIds` (the conversation being answered):
 * the main chat (no cards, no failure notes), its thread replies and the cards on this board. Command Chat's cards are
 * its own board's. Thread replies are read as many as main chat messages (RECENT_CHAT_MESSAGES), newest kept.
 */
/** A card's work (owner-approved 2026-12-31, AI cost Phase 1: "full access to information, minimal context loaded upfront"):
 * the recent activity about this card and its customer. `names`: the customer's name(s) as the records hold them. */
export type ActivityFocus = { cardId: number; phone?: string | null; sessionId?: number | null; names?: string[] };

/** Whether a line is about the card or its customer: the card itself or its thread, a card or message for the same phone, or
 * one that names the customer or gives their number. */
export function aboutFocus(row: MemoryRow, focus: ActivityFocus): boolean {
  if (row.id === focus.cardId || row.threadParentId === focus.cardId) return true;
  const phone = phoneKey(focus.phone ?? null);
  const contact = contactFromMetadata(row.metadata);
  if (phone && contact.key === phone) return true;
  // A text-conversation card carries its conversation, not the phone.
  if (focus.sessionId && (contact.sessionId ?? row.sessionId ?? null) === focus.sessionId) return true;
  const body = row.body ?? "";
  const digits = phone ? phone.slice(-10) : null;
  if (digits && body.replace(/\D/g, "").includes(digits)) return true;
  const text = body.toLowerCase();
  return (focus.names ?? []).some((name) => { const full = name.trim().toLowerCase(); return full.length >= 4 && full.includes(" ") && text.includes(full); });
}

/** The lines about the card and its customer (thread replies under one of them too), and how many others there were. */
export function focusedRows(rows: MemoryRow[], focus: ActivityFocus): { rows: MemoryRow[]; others: number } {
  const about = new Set(rows.filter((row) => aboutFocus(row, focus)).map((row) => row.id));
  for (const row of rows) if (row.threadParentId && about.has(row.threadParentId)) about.add(row.id);
  const kept = rows.filter((row) => about.has(row.id));
  return { rows: kept, others: rows.length - kept.length };
}

/** The recent-activity block of a card's work: only what is about the card and its customer, and what else there is. */
export function focusedActivityBlock(place: string, rows: MemoryRow[], focus: ActivityFocus, threadTitles?: Map<number, string>): string | null {
  const { rows: kept, others } = focusedRows(rows, focus);
  if (!rows.length) return null;
  const rest = others ? ` ${others} other ${others === 1 ? "line" : "lines"} from those days ${others === 1 ? "is" : "are"} about other things and ${others === 1 ? "isn't" : "aren't"} shown here: board_history has ${others === 1 ? "it" : "them"}, and anything older.` : "";
  if (!kept.length) return `[Recent activity on ${place}: nothing in its main chat, its threads or its cards from the last ${RECENT_DAYS} days was about this card or this customer.${rest}]`;
  const sorted = kept.slice().sort((a, b) => msOf(a.createdAt) - msOf(b.createdAt) || a.id - b.id);
  return [
    `[Recent activity on ${place} about this card and this customer (its main chat, its threads and its cards from the last ${RECENT_DAYS} days, oldest first).${rest} For your background only: answer the message below.]`,
    ...sorted.map((row) => activityLine(row, threadTitles)),
    "[End of recent activity. The conversation you are answering follows.]",
  ].join("\n");
}

export async function recentBoardActivity(db: Db, input: { channel: string; place: string; beforeId: number; skipIds: Iterable<number>; nowMs: number; focus?: ActivityFocus }): Promise<string | null> {
  const skip = new Set(input.skipIds);
  const since = new Date(input.nowMs - RECENT_DAYS * 24 * 60 * 60 * 1000);
  const chat = await db.select(FIELDS).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, input.channel), isNull(opsChatMessages.threadParentId), isNull(opsChatMessages.dmThread), isNull(opsChatMessages.cleanerJobId),
      isNull(opsChatMessages.quickAction), lt(opsChatMessages.id, input.beforeId), gte(opsChatMessages.createdAt, since)))
    .orderBy(desc(opsChatMessages.id)).limit(RECENT_CHAT_MESSAGES) as MemoryRow[];
  const scanned = await db.select(FIELDS).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, COMMAND_BOARD), isNull(opsChatMessages.threadParentId), isNotNull(opsChatMessages.quickAction),
      lt(opsChatMessages.id, input.beforeId), gte(opsChatMessages.createdAt, since)))
    .orderBy(desc(opsChatMessages.id)).limit(CARDS_SCANNED) as MemoryRow[];
  const cards = (await cardsOnBoard(db, scanned.filter((row) => row.quickAction !== FAILED_ACTION), input.channel, input.nowMs)).slice(0, RECENT_CARDS);
  const replies = await db.select(FIELDS).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, input.channel), isNotNull(opsChatMessages.threadParentId), isNull(opsChatMessages.dmThread), isNull(opsChatMessages.cleanerJobId),
      lt(opsChatMessages.id, input.beforeId), gte(opsChatMessages.createdAt, since)))
    .orderBy(desc(opsChatMessages.id)).limit(RECENT_CHAT_MESSAGES) as MemoryRow[];
  const rows = [...chat, ...cards, ...replies].filter((row) => !skip.has(row.id) && row.quickAction !== FAILED_ACTION);
  if (input.focus) {
    const kept = focusedRows(rows, input.focus).rows;
    return focusedActivityBlock(input.place, rows, input.focus, await threadTitlesFor(db, kept));
  }
  return recentActivityBlock(input.place, rows, await threadTitlesFor(db, rows));
}

// ── History search (board_history tool) ──────────────────────────────────────────────────────────────────────────────

export const BOARD_HISTORY_TOOL = {
  name: "board_history",
  description: `Search your board's whole history: its main chat, its threads and the cards that were on it (every match; a note says when the answer couldn't hold them all). Use it when someone asks what happened, what was said or decided, or who did what on this board (proposals made, texts sent), or when you need more than the recent activity you were given. Give words to look for, a person, dates, or any mix. A message matches on any of the words, in its text or in what was done with it; the ones matching the most words come first, then the newest. With no words it lists everything in the dates (the last ${HISTORY_MAX_DAYS} days if none are given), newest first. Read-only.`,
  input_schema: { type: "object" as const, properties: {
    query: { type: "string", description: "Words to look for in the messages and cards, e.g. a name and a topic: \"Vinu proposal\" (optional)." },
    person: { type: "string", description: "Only messages by this person or teammate, by name (optional)." },
    from: { type: "string", description: "First day, YYYY-MM-DD New York time (optional)." },
    to: { type: "string", description: "Last day, YYYY-MM-DD New York time (optional; the same as from when only from is given)." },
    board: { type: "string", description: "Command Chat only: another board to search, by name (optional; your own board otherwise)." },
  } },
};

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (character) => `\\${character}`);
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));

/** New York midnight of a YYYY-MM-DD day, in ms. */
export function easternMidnightMs(day: string): number {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  // The offset of New York from UTC at that moment (-4 or -5 hours).
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date(utcMidnight));
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  return utcMidnight + (24 - hour) % 24 * 60 * 60 * 1000;
}

export type HistoryInput = { query?: unknown; person?: unknown; from?: unknown; to?: unknown };

/** Small words that say nothing about what to find (they would match almost every message). */
const COMMON_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "what", "when", "who", "did", "was", "were", "has", "have", "had",
  "are", "you", "your", "our", "his", "her", "their", "them", "they", "about", "any", "all", "can", "could", "would", "should", "into", "onto",
  "out", "but", "not", "its", "it's", "of", "to", "in", "on", "at", "by", "or", "an", "is", "be", "do", "we", "me", "my", "it", "as", "so", "up"]);

/** The words to look for: lower case, without punctuation, common small words, or plural and -ing/-ed endings. */
export function searchWords(query: string): string[] {
  const stems = query.toLowerCase().split(/[\s,;:!?"()[\]{}<>/\\|*=~`^]+/)
    .map((word) => word.replace(/^['.\-]+|['.\-]+$/g, "").replace(/'s$/, ""))
    .filter((word) => word.length > 1 && !COMMON_WORDS.has(word))
    .map((word) => word.length > 5 && /ing$/.test(word) ? word.slice(0, -3)
      : word.length > 4 && /ed$/.test(word) ? word.slice(0, -2)
      : word.length > 4 && /ies$/.test(word) ? word.slice(0, -3)
      : word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word);
  return Array.from(new Set(stems)).slice(0, 8);
}

/** The values saved with a message (names, phones, links, what was said), without the field names: a word like "card" or
 * "task" matched every card through its saved field names (AI cost Phase 1, owner-approved 2026-12-31). */
export function savedValues(metadata: string | null): string {
  if (!metadata) return "";
  try {
    const out: string[] = [];
    const walk = (value: unknown) => {
      if (typeof value === "string") out.push(value);
      else if (typeof value === "number" || typeof value === "boolean") out.push(String(value));
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(JSON.parse(metadata));
    return out.join("\n");
  } catch { return metadata; }
}

/** How many of the words a message has, in its text, in what was done with it or in its saved values. */
export function wordsMatched(row: Pick<MemoryRow, "body" | "metadata">, words: string[]): number {
  const text = `${row.body ?? ""}\n${actionsDone(row.metadata).join("\n")}\n${savedValues(row.metadata)}`.toLowerCase();
  return words.filter((word) => text.includes(word)).length;
}

/** Searches one board's history. `board` is the chat channel; its cards live in Command Chat's feed. */
/** `shown`: the messages already given by board_history in this request (AI cost Phase 1): listed again in one short line. */
export async function searchBoardHistory(db: Db, board: string, input: HistoryInput, nowMs: number, shown?: Set<number>): Promise<{ results: string[]; total: number; board: string; note?: string } | { error: string }> {
  const query = typeof input.query === "string" ? input.query.trim().slice(0, 100) : "";
  const person = typeof input.person === "string" ? input.person.trim().slice(0, 80) : "";
  const fromDay = typeof input.from === "string" ? input.from.trim() : "";
  const toDay = typeof input.to === "string" && input.to.trim() ? input.to.trim() : fromDay;
  if ((fromDay && !isDay(fromDay)) || (toDay && !isDay(toDay))) return { error: "Give dates as YYYY-MM-DD." };
  if (fromDay && toDay && toDay < fromDay) return { error: "The last day is before the first day." };
  const startMs = fromDay ? easternMidnightMs(fromDay) : nowMs - HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000;
  const endMs = toDay ? easternMidnightMs(toDay) + 24 * 60 * 60 * 1000 - 1 : nowMs;
  const words = searchWords(query);
  // Any of the words, in the text or the saved details (what was done, names, links); ranked below.
  // Lower case on both sides, so "dana" finds "Dana" whatever the column's collation.
  const textMatch = words.length ? or(...words.flatMap((word) => [sql`LOWER(${opsChatMessages.body}) LIKE ${`%${escapeLike(word)}%`}`,
    sql`LOWER(${opsChatMessages.metadata}) LIKE ${`%${escapeLike(word)}%`}`])) : undefined;
  // Owner, 2026-12-27: "Remove the caps that hide data" — every row (up to the safety bound, said in the note).
  const personMatch = person ? like(opsChatMessages.authorName, `%${escapeLike(person)}%`) : undefined;
  const when = and(gte(opsChatMessages.createdAt, new Date(startMs)), lte(opsChatMessages.createdAt, new Date(endMs)));
  // The board's own chat (main chat and threads; never private messages).
  const chat = await db.select(FIELDS).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, board), isNull(opsChatMessages.dmThread), isNull(opsChatMessages.cleanerJobId), when,
      or(isNull(opsChatMessages.quickAction), sql`${opsChatMessages.quickAction} <> ${FAILED_ACTION}`), textMatch, personMatch))
    .orderBy(desc(opsChatMessages.id)).limit(HISTORY_SAFETY_ROWS) as MemoryRow[];
  // The cards that were on this board (Command Chat's feed; Command Chat's own messages are already in `chat`).
  let cards: MemoryRow[] = [];
  let scannedAll = true;
  if (board !== COMMAND_BOARD) {
    const scanned = await db.select(FIELDS).from(opsChatMessages)
      .where(and(eq(opsChatMessages.channel, COMMAND_BOARD), isNull(opsChatMessages.threadParentId), isNotNull(opsChatMessages.quickAction),
        sql`${opsChatMessages.quickAction} <> ${FAILED_ACTION}`, when, textMatch, personMatch))
      .orderBy(desc(opsChatMessages.id)).limit(HISTORY_SAFETY_ROWS) as MemoryRow[];
    scannedAll = scanned.length < HISTORY_SAFETY_ROWS;
    cards = await cardsOnBoard(db, scanned, board, nowMs);
  }
  const score = new Map([...chat, ...cards].map((row) => [row.id, words.length ? wordsMatched(row, words) : 0]));
  const all = [...chat, ...cards].filter((row) => !words.length || score.get(row.id)! > 0)
    .sort((a, b) => score.get(b.id)! - score.get(a.id)! || msOf(b.createdAt) - msOf(a.createdAt) || b.id - a.id);
  const titles = await threadTitlesFor(db, all);
  // Every match, best first, while the answer stays readable in one go (the note says when it doesn't).
  const results: string[] = [];
  let size = 0;
  let again = 0;
  for (const row of all) {
    const seen = shown?.has(row.id) ?? false;
    const line = seen ? `- ${easternStamp(msOf(row.createdAt))} · ${row.authorName}: (already shown above)` : activityLine(row, titles);
    if (size + line.length > HISTORY_MAX_CHARS) break;
    results.push(line);
    size += line.length + 3;
    if (seen) again += 1;
    else shown?.add(row.id);
  }
  const readAll = chat.length < HISTORY_SAFETY_ROWS && scannedAll;
  const note = [
    results.length < all.length ? `Showing the first ${results.length} of ${all.length} found (all of them don't fit in one answer); narrow it down with words, a person or dates for the rest.` : null,
    readAll ? null : `Only the newest ${HISTORY_SAFETY_ROWS} messages were searched; narrow it down with dates for older ones.`,
    again ? `${again} of these were already in an earlier board_history answer in this request, still above, so they are listed in one short line.` : null,
  ].filter(Boolean).join(" ");
  return { results, total: all.length, board, ...(note ? { note } : {}) };
}

