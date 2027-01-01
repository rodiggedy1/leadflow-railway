/**
 * Board routing (owner-approved 2026-12-18): Command Chat is the management and escalation center, not a master inbox.
 *
 * Every card in the Command Chat feed (texts, emails, AI calls and Quo calls arrive there as cards, and cleaners' texts
 * as team events) belongs to one conversation: one phone number or one email address. Each conversation is on ONE
 * departmental board at a time (table conversation_boards, migration 0090), and every card of it follows it.
 *
 * - Same Day Operations is worked out live on every load from today's appointments (each appointment's own date and the
 *   team on that appointment), so it changes even when no new message arrives.
 * - A conversation shows in Command Chat only while it has an open escalation (by staff, by the AI, or by an existing
 *   escalation card) or when the AI could not sort it. The departmental board is kept during an escalation; resolving
 *   sends it back there. Messages themselves are never changed, so the history stays.
 * - Boards load from the saved choice at once. A conversation is sorted again only when it has something newer than
 *   what it was sorted on; the AI runs after the answer has been sent (never blocking the page) and its result is saved.
 *
 * Nothing here sends, edits or deletes a message, and nothing changes the AI's replies to customers.
 */
import Anthropic from "@anthropic-ai/sdk";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { opsChatMessages } from "../drizzle/schema";
import { NATIVE_VISIT_TEAM_ONLY_FROM } from "./cleanerPortalOwnership";
import { CLAUDE_CUSTOMER_TASK_ACTION, isPaymentRecoveryTask } from "../shared/claudeCustomerTasks";
import { broadcastOpsUpdate } from "./sseBroadcast";
import { samePhone10 } from "./leads/phone10";
import { recordDirectAiCall } from "./aiUsageDirect";

export const COMMAND_BOARD = "command" as const;
export const SAME_DAY_BOARD = "same-day-operations" as const;
/** Boards a conversation can be sorted onto. Same Day Operations is live (today's appointments), never saved. */
export const SORTABLE_BOARDS = ["sales", "renewals", "payments", "schedule", "outbound-sales", "office"] as const;
export type SortableBoard = (typeof SORTABLE_BOARDS)[number];
export type RouteBoard = SortableBoard | typeof SAME_DAY_BOARD | "announcements" | typeof COMMAND_BOARD;

/** Cards whose arrival is itself an escalation to management (existing alarm and issue cards). */
export const ESCALATION_CARD_ACTIONS = new Set(["unanswered_alarm", "issue", "general_issue", "issue_engine_created"]);

/**
 * Where a card goes when it has no customer or cleaner on it (and the first guess for a brand-new conversation until it
 * is sorted). Management and system-health cards stay in Command Chat; anything unknown stays there too.
 */
export const CARD_BOARD_HINTS: Readonly<Record<string, RouteBoard>> = {
  new_lead: "sales", lead_assignment: "sales", announce_booking: "sales", follow_up_created: "sales", sales_agent_memory: "sales", madisons_move: "sales",
  cleaner_status: SAME_DAY_BOARD, eta_call_result: SAME_DAY_BOARD, stale_eta: SAME_DAY_BOARD, possible_noshow: SAME_DAY_BOARD,
  noshow_alert: SAME_DAY_BOARD, post_start_overdue: SAME_DAY_BOARD, portal_ghost: SAME_DAY_BOARD, lockout_case: SAME_DAY_BOARD,
  weekly_schedule: "schedule", schedule_escalation_flag: "schedule", booking_rescheduled: "schedule", customer_portal_reschedule_request: "schedule",
  booking_change: "schedule", booking_note: "schedule", launch27_change: "schedule", native_recurrence_run: "schedule", checkin_availability: "schedule",
  customer_portal_add_extras_request: "schedule", customer_portal_visit_changed: "schedule",
  payment_recovery: "payments", madison_payment_result: "payments", madison_invoice_result: "payments",
  low_rating: "renewals", review_confirmed: "renewals", reclean_request: "renewals",
  kudos_card: "announcements",
  new_application: "outbound-sales", sync_ok: COMMAND_BOARD,
  issue: COMMAND_BOARD, general_issue: COMMAND_BOARD, issue_engine_created: COMMAND_BOARD, issue_resolved: COMMAND_BOARD,
  unanswered_alarm: COMMAND_BOARD, escalation_nudge: COMMAND_BOARD, cron_error: COMMAND_BOARD, cron_failure: COMMAND_BOARD,
  sync_watchdog: COMMAND_BOARD, sync_mismatch: COMMAND_BOARD, gmail_reauth_required: COMMAND_BOARD, gmail_watch_expiring: COMMAND_BOARD,
  ops_summary: COMMAND_BOARD,
};

export function isSortableBoard(value: unknown): value is SortableBoard {
  return typeof value === "string" && (SORTABLE_BOARDS as readonly string[]).includes(value);
}

// ── Conversation keys ────────────────────────────────────────────────────────────────────────────────────────────────

/** "phone:+1XXXXXXXXXX" for a US number, else null. */
export function phoneKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length === 10 ? `phone:+1${digits}` : null;
}

/** "email:name@example.com" (lower case; "Name <a@b.com>" is read as a@b.com), else null. */
export function emailKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const inside = raw.match(/<([^<>]+)>/)?.[1] ?? raw;
  const value = inside.trim().toLowerCase();
  if (value.length > 180 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(value)) return null;
  return `email:${value}`;
}

export const CONVERSATION_KEY_PATTERN = /^(phone:\+1\d{10}|email:[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+)$/;

/** The person's own fields on a card, most specific first (our mailbox and line numbers are never among them). */
const PHONE_FIELDS = ["customerPhone", "leadPhone", "callerPhone", "cleanerPhone", "contactPhone", "fromPhone", "phone"] as const;
const EMAIL_FIELDS = ["fromEmail", "senderEmail", "customerEmail", "email"] as const;

export type CardContact = { key: string | null; vapiCallId: string | null; emailThreadId: string | null; sessionId: number | null };

/** Reads who a card is about from its saved details. Looks one or two levels deep (e.g. a task's email block). */
export function contactFromMetadata(metadata: string | null | undefined): CardContact {
  const empty: CardContact = { key: null, vapiCallId: null, emailThreadId: null, sessionId: null };
  if (!metadata) return empty;
  let parsed: unknown;
  try { parsed = JSON.parse(metadata); } catch { return empty; }
  if (!parsed || typeof parsed !== "object") return empty;
  const levels: Array<Record<string, unknown>> = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || depth > 2) return;
    levels.push(value as Record<string, unknown>);
    for (const child of Object.values(value as Record<string, unknown>)) visit(child, depth + 1);
  };
  visit(parsed, 0);
  const pick = <T>(read: (record: Record<string, unknown>) => T | null): T | null => {
    for (const record of levels) { const found = read(record); if (found !== null) return found; }
    return null;
  };
  const key = pick((record) => {
    for (const field of PHONE_FIELDS) { const found = phoneKey(record[field]); if (found) return found; }
    return null;
  }) ?? pick((record) => {
    for (const field of EMAIL_FIELDS) { const found = emailKey(record[field]); if (found) return found; }
    return null;
  });
  const vapiCallId = pick((record) => typeof record.vapiCallId === "string" && record.vapiCallId ? record.vapiCallId
    : typeof record.callId === "string" && record.callId ? record.callId : null);
  const emailThreadId = pick((record) => typeof record.threadId === "string" && record.threadId ? record.threadId : null);
  const sessionId = pick((record) => typeof record.sessionId === "number" && Number.isSafeInteger(record.sessionId) && record.sessionId > 0 ? record.sessionId : null);
  return { key, vapiCallId, emailThreadId, sessionId };
}

// ── Decisions (pure) ─────────────────────────────────────────────────────────────────────────────────────────────────

export type BoardRow = {
  conversationKey: string;
  board: string;
  decidedBy: string;
  reason: string | null;
  lastItemAtMs: number;
  escalatedAtMs: number | null;
  escalatedBy: string | null;
  escalationReason: string | null;
  resolvedAtMs: number | null;
  resolvedBy: string | null;
};

export function escalationOpen(row: Pick<BoardRow, "escalatedAtMs" | "resolvedAtMs"> | null | undefined): boolean {
  return Boolean(row?.escalatedAtMs) && (!row!.resolvedAtMs || row!.resolvedAtMs < row!.escalatedAtMs!);
}

/** The board a conversation shows on right now: an open escalation first, then today's appointments, then its board. */
export function displayBoard(row: BoardRow | null, sameDayToday: boolean, fallback: RouteBoard): RouteBoard {
  if (escalationOpen(row)) return COMMAND_BOARD;
  if (sameDayToday) return SAME_DAY_BOARD;
  const saved = row?.board;
  if (saved && (isSortableBoard(saved) || saved === COMMAND_BOARD)) return saved as RouteBoard;
  return fallback;
}

/** The first board for a brand-new conversation, before the AI has read it. */
export function firstBoard(facts: { isCleaner: boolean; isCustomer: boolean; hint: RouteBoard | null }): { board: SortableBoard; reason: string } {
  if (facts.isCleaner) return { board: "schedule", reason: "Cleaner" };
  if (facts.hint && isSortableBoard(facts.hint)) return { board: facts.hint, reason: "Card type" };
  if (!facts.isCustomer) return { board: "sales", reason: "New contact" };
  return { board: "schedule", reason: "Existing customer" };
}

/** A conversation needs sorting when it has never been sorted, has something newer, or was only given a first guess. */
export function needsSorting(row: BoardRow | null, newestItemAtMs: number): boolean {
  if (!row) return true;
  if (newestItemAtMs > row.lastItemAtMs) return true;
  return row.decidedBy === "rules";
}

// ── Today's appointments (live) ──────────────────────────────────────────────────────────────────────────────────────

const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);

/** Eastern date (YYYY-MM-DD) of a moment. */
export function easternDate(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

export type TodayJob = { customerPhone: string | null; customerEmail: string | null; bookingId: number | null; teamId: number | null };
export type CleanerTeam = { phone: string | null; launch27TeamId: number | null; schedulingTeamId: number | null };

/**
 * Who is in Same Day Operations today: customers with an appointment today and cleaners whose team is on one of today's
 * appointments. The same ownership rule as the cleaner portal (cleanerPortalJobOwnership): an imported Launch27 visit
 * belongs to its Launch27 team; a LeadFlow visit to the team on the visit itself (an Unassigned visit is nobody's). The
 * old booking-team fallback only applies before NATIVE_VISIT_TEAM_ONLY_FROM, which is in the past.
 */
export function sameDayKeys(jobs: readonly TodayJob[], cleaners: readonly CleanerTeam[]): Set<string> {
  const keys = new Set<string>();
  for (const job of jobs) {
    const phone = phoneKey(job.customerPhone);
    if (phone) keys.add(phone);
    const email = emailKey(job.customerEmail);
    if (email) keys.add(email);
  }
  for (const cleaner of cleaners) {
    const phone = phoneKey(cleaner.phone);
    if (!phone) continue;
    const works = jobs.some((job) => job.teamId !== null && (job.bookingId === null
      ? cleaner.launch27TeamId !== null && job.teamId === cleaner.launch27TeamId
      : cleaner.schedulingTeamId !== null && job.teamId === cleaner.schedulingTeamId));
    if (works) keys.add(phone);
  }
  return keys;
}

type DayCache = { date: string; at: number; sameDay: Set<string>; cleaners: Set<string> };
let dayCache: DayCache | null = null;
const DAY_CACHE_MS = 60_000;

async function loadToday(db: any, now: number): Promise<DayCache> {
  const date = easternDate(now);
  if (dayCache && dayCache.date === date && now - dayCache.at < DAY_CACHE_MS) return dayCache;
  if (date < NATIVE_VISIT_TEAM_ONLY_FROM) throw new Error("BOARD_ROUTING_DATE_BEFORE_PER_VISIT_TEAMS");
  const jobs = rowsOf(await db.execute(sql`SELECT customerPhone, customerEmail, bookingId, teamId FROM leadflow_jobs
    WHERE jobDate = ${date} AND bookingStatus NOT IN ('cancelled', 'rescheduled', 'missing_from_launch27')`))
    .map((row: any): TodayJob => ({ customerPhone: row.customerPhone ?? null, customerEmail: row.customerEmail ?? null,
      bookingId: row.bookingId === null || row.bookingId === undefined ? null : Number(row.bookingId),
      teamId: row.teamId === null || row.teamId === undefined ? null : Number(row.teamId) }));
  const cleaners = rowsOf(await db.execute(sql`SELECT cp.phone, cp.launch27TeamId, st.id AS schedulingTeamId FROM cleaner_profiles cp
    LEFT JOIN scheduling_teams st ON st.launch27TeamId = cp.launch27TeamId WHERE cp.isActive = 1 AND cp.phone IS NOT NULL`))
    .map((row: any): CleanerTeam => ({ phone: row.phone ?? null,
      launch27TeamId: row.launch27TeamId === null || row.launch27TeamId === undefined ? null : Number(row.launch27TeamId),
      schedulingTeamId: row.schedulingTeamId === null || row.schedulingTeamId === undefined ? null : Number(row.schedulingTeamId) }));
  dayCache = { date, at: now, sameDay: sameDayKeys(jobs, cleaners), cleaners: new Set(cleaners.map((c) => phoneKey(c.phone)).filter((k): k is string => Boolean(k))) };
  return dayCache;
}

// ── Saved rows ───────────────────────────────────────────────────────────────────────────────────────────────────────

function toRow(row: any): BoardRow {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    conversationKey: String(row.conversationKey), board: String(row.board), decidedBy: String(row.decidedBy), reason: row.reason ?? null,
    lastItemAtMs: Number(row.lastItemAtMs ?? 0), escalatedAtMs: num(row.escalatedAtMs), escalatedBy: row.escalatedBy ?? null,
    escalationReason: row.escalationReason ?? null, resolvedAtMs: num(row.resolvedAtMs), resolvedBy: row.resolvedBy ?? null,
  };
}

async function loadRows(db: any, keys: readonly string[]): Promise<Map<string, BoardRow>> {
  const map = new Map<string, BoardRow>();
  for (let index = 0; index < keys.length; index += 300) {
    const chunk = keys.slice(index, index + 300);
    const rows = rowsOf(await db.execute(sql`SELECT * FROM conversation_boards WHERE conversationKey IN (${sql.join(chunk.map((k) => sql`${k}`), sql`, `)})`));
    for (const row of rows) map.set(String(row.conversationKey), toRow(row));
  }
  return map;
}

/** Someone actually chose this board: the sorter (sure of it) or a person. Not LeadFlow's first guess, and not the
 * Schedule board a conversation is parked on when a manager flag is closed. */
export const boardWasChosen = (row: Pick<BoardRow, "decidedBy" | "reason"> | null): boolean =>
  row?.decidedBy === "ai" || (row?.decidedBy === "staff" && /^Sorted by /.test(row.reason ?? ""));

/**
 * The board a card's conversation is on right now, for choosing who works an Instinct task (owner-approved 2027-01-01,
 * ./maya/taskRouting): an open manager flag is Command Chat's, a cleaning today is Same day operations', else the board
 * someone chose for it. Null when that isn't known: no contact on the card, never really sorted, or it couldn't be read.
 * Read-only.
 */
export async function sortedBoardOf(db: any, metadata: string | null | undefined, now = Date.now()): Promise<RouteBoard | null> {
  try {
    const key = contactFromMetadata(metadata).key;
    if (!key) return null;
    const row = (await loadRows(db, [key])).get(key) ?? null;
    if (escalationOpen(row)) return COMMAND_BOARD;
    if ((await loadToday(db, now)).sameDay.has(key)) return SAME_DAY_BOARD;
    return row && boardWasChosen(row) ? displayBoard(row, false, COMMAND_BOARD) : null;
  } catch {
    return null;
  }
}

const clip = (value: string | null | undefined, length: number) => (value ? value.replace(/\s+/g, " ").trim().slice(0, length) : null);
const phoneVariants = (key: string) => { const ten = key.slice(-10); return [`+1${ten}`, `1${ten}`, ten]; };

async function existingCustomers(db: any, keys: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const phones = keys.filter((k) => k.startsWith("phone:"));
  const emails = keys.filter((k) => k.startsWith("email:")).map((k) => k.slice(6));
  if (phones.length) {
    const tens = phones.map((k) => k.slice(-10));
    const rows = rowsOf(await db.execute(sql`SELECT DISTINCT RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10) AS ten FROM leadflow_jobs
      WHERE RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10) IN (${sql.join(tens.map((t) => sql`${t}`), sql`, `)})`));
    for (const row of rows) found.add(`phone:+1${row.ten}`);
  }
  if (emails.length) {
    const rows = rowsOf(await db.execute(sql`SELECT DISTINCT LOWER(customerEmail) AS email FROM leadflow_jobs
      WHERE LOWER(customerEmail) IN (${sql.join(emails.map((e) => sql`${e}`), sql`, `)})`));
    for (const row of rows) found.add(`email:${row.email}`);
  }
  return found;
}

// ── Routing the feed ─────────────────────────────────────────────────────────────────────────────────────────────────

export type RouteEntry = {
  board: RouteBoard;
  key: string | null;
  escalation: { by: string | null; reason: string | null; atMs: number } | null;
  unsorted: boolean;
  /** Other boards that also show this card (a declined payment also shows on Payments). */
  alsoOn?: string[];
};

/**
 * Declined payments (owner, 2026-12-20: the Payment declined card for a customer with a cleaning today was only on Same
 * day operations). The card and its task always show on Payments; while the conversation is on Same day operations
 * (a cleaning today) or raised to Command Chat, they show there too. The declined card itself (the one with Retry and
 * the card link) also always shows on Command Chat (owner, 2026-12-20); its task does not.
 */
export const PAYMENTS_BOARD = "payments" as const;
export function isPaymentCard(card: { quickAction: string | null; metadata: string | null }): boolean {
  if (card.quickAction === "payment_recovery") return true;
  if (card.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION || !card.metadata) return false;
  try { return isPaymentRecoveryTask((JSON.parse(card.metadata) as { task?: Record<string, unknown> })?.task ?? null); } catch { return false; }
}
export function paymentRoute(entry: RouteEntry, chargeCard = false): RouteEntry {
  const board = entry.board === COMMAND_BOARD || entry.board === SAME_DAY_BOARD ? entry.board : PAYMENTS_BOARD;
  const alsoOn = [PAYMENTS_BOARD, ...(chargeCard ? [COMMAND_BOARD] : [])].filter((other) => other !== board);
  return alsoOn.length ? { ...entry, board, alsoOn } : { ...entry, board };
}

type FeedCard = { id: number; quickAction: string | null; metadata: string | null; sessionId: number | null; authorName: string; authorRole: string; body: string; atMs: number;
  /** When the card last changed: an open text-conversation card resurfaces with each new text (its lastActivityAt). */
  activityMs: number };

/** The text-conversation card that resurfaces with each new text while it is open (opsChat listChannelMessages' order). */
export const RESURFACING_CARD_ACTION = "madison_sms_draft";
export function cardActivityMs(card: { quickAction: string | null; cardStatus?: string | null; lastActivityAt?: unknown; atMs: number }): number {
  const activity = Number(card.lastActivityAt);
  return card.quickAction === RESURFACING_CARD_ACTION && card.cardStatus === "active" && Number.isFinite(activity) ? Math.max(card.atMs, activity) : card.atMs;
}

/**
 * Which board each feed item is on. Refs: "m:<messageId>" for a Command Chat card or message, "s:<sessionId>" for a
 * cleaner's text conversation. Saved choices are read and returned at once; anything newer is queued for the AI after.
 */
export async function routeFeed(db: any, input: { messageIds: readonly number[]; teamSessionIds: readonly number[] }, now = Date.now()): Promise<{ refs: Record<string, RouteEntry> }> {
  const refs: Record<string, RouteEntry> = {};
  const messageIds = Array.from(new Set(input.messageIds)).slice(0, 600);
  const teamSessionIds = Array.from(new Set(input.teamSessionIds)).slice(0, 300);
  const cards: FeedCard[] = messageIds.length ? (await db.select({
    id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata, sessionId: opsChatMessages.sessionId,
    authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole, body: opsChatMessages.body, createdAt: opsChatMessages.createdAt,
    lastActivityAt: opsChatMessages.lastActivityAt, cardStatus: opsChatMessages.cardStatus,
  }).from(opsChatMessages).where(and(inArray(opsChatMessages.id, messageIds), eq(opsChatMessages.channel, COMMAND_BOARD), isNull(opsChatMessages.threadParentId))))
    .map((row: any): FeedCard => {
      const atMs = row.createdAt instanceof Date ? row.createdAt.getTime() : Number(new Date(row.createdAt));
      return { id: Number(row.id), quickAction: row.quickAction ?? null, metadata: row.metadata ?? null,
        sessionId: row.sessionId === null || row.sessionId === undefined ? null : Number(row.sessionId), authorName: String(row.authorName ?? ""),
        authorRole: String(row.authorRole ?? ""), body: String(row.body ?? ""), atMs,
        activityMs: cardActivityMs({ quickAction: row.quickAction ?? null, cardStatus: row.cardStatus ?? null, lastActivityAt: row.lastActivityAt ?? null, atMs }) };
    })
    : [];

  // Who each card is about.
  const contacts = new Map<number, CardContact>(cards.map((card) => {
    const contact = contactFromMetadata(card.metadata);
    return [card.id, { ...contact, sessionId: card.sessionId ?? contact.sessionId }];
  }));
  const sessionIds = new Set<number>(teamSessionIds);
  const vapiIds = new Set<string>();
  const threadIds = new Set<string>();
  for (const contact of Array.from(contacts.values())) {
    if (contact.key) continue;
    if (contact.sessionId) sessionIds.add(contact.sessionId);
    else if (contact.vapiCallId) vapiIds.add(contact.vapiCallId);
    else if (contact.emailThreadId) threadIds.add(contact.emailThreadId);
  }
  const sessionPhone = new Map<number, string>();
  if (sessionIds.size) {
    const rows = rowsOf(await db.execute(sql`SELECT id, leadPhone FROM conversation_sessions WHERE id IN (${sql.join(Array.from(sessionIds).map((id) => sql`${id}`), sql`, `)})`));
    for (const row of rows) { const key = phoneKey(row.leadPhone); if (key) sessionPhone.set(Number(row.id), key); }
  }
  const callPhone = new Map<string, string>();
  if (vapiIds.size) {
    const rows = rowsOf(await db.execute(sql`SELECT vapiCallId, callerPhone FROM voice_calls WHERE vapiCallId IN (${sql.join(Array.from(vapiIds).map((id) => sql`${id}`), sql`, `)})`));
    for (const row of rows) { const key = phoneKey(row.callerPhone); if (key) callPhone.set(String(row.vapiCallId), key); }
  }
  const threadEmail = new Map<string, string>();
  if (threadIds.size) {
    const rows = rowsOf(await db.execute(sql`SELECT threadId, senderEmail FROM gmail_thread_meta WHERE threadId IN (${sql.join(Array.from(threadIds).map((id) => sql`${id}`), sql`, `)})`));
    for (const row of rows) { const key = emailKey(row.senderEmail); if (key) threadEmail.set(String(row.threadId), key); }
  }
  const cardKey = new Map<number, string>();
  for (const card of cards) {
    const contact = contacts.get(card.id)!;
    const key = contact.key ?? (contact.sessionId ? sessionPhone.get(contact.sessionId) : undefined)
      ?? (contact.vapiCallId ? callPhone.get(contact.vapiCallId) : undefined)
      ?? (contact.emailThreadId ? threadEmail.get(contact.emailThreadId) : undefined);
    if (key) cardKey.set(card.id, key);
  }

  // Everything known about each conversation in this feed.
  type Convo = { newestAtMs: number; newestActivityMs: number; hint: RouteBoard | null; escalation: { atMs: number; by: string; reason: string | null } | null; cardBodies: SortCard[]; isTeamEvent: boolean };
  const convos = new Map<string, Convo>();
  const convo = (key: string) => { let found = convos.get(key); if (!found) { found = { newestAtMs: 0, newestActivityMs: 0, hint: null, escalation: null, cardBodies: [], isTeamEvent: false }; convos.set(key, found); } return found; };
  for (const card of [...cards].sort((a, b) => a.atMs - b.atMs)) {
    const key = cardKey.get(card.id);
    if (!key) continue;
    const entry = convo(key);
    entry.newestAtMs = Math.max(entry.newestAtMs, card.atMs);
    entry.newestActivityMs = Math.max(entry.newestActivityMs, card.activityMs);
    const hint = card.quickAction ? CARD_BOARD_HINTS[card.quickAction] ?? null : null;
    if (hint && isSortableBoard(hint)) entry.hint = hint;
    if (card.quickAction && ESCALATION_CARD_ACTIONS.has(card.quickAction)) entry.escalation = { atMs: card.atMs, by: card.authorName || "Ops Bot", reason: clip(card.body, 255) };
    entry.cardBodies.push({ atMs: card.atMs, text: clip(card.body, 300) ?? "" });
  }
  for (const sessionId of teamSessionIds) {
    const key = sessionPhone.get(sessionId);
    if (key) convo(key).isTeamEvent = true;
  }

  const keys = Array.from(convos.keys());
  const [rows, today] = await Promise.all([loadRows(db, keys), loadToday(db, now)]);

  // New conversations get a first board now (so they never wait); escalation cards open an escalation once.
  const unsortedNew = keys.filter((key) => !rows.has(key));
  const customers = unsortedNew.length ? await existingCustomers(db, unsortedNew) : new Set<string>();
  const firstRows: BoardRow[] = unsortedNew.map((key) => {
    const entry = convos.get(key)!;
    const first = firstBoard({ isCleaner: today.cleaners.has(key) || entry.isTeamEvent, isCustomer: customers.has(key), hint: entry.hint });
    return { conversationKey: key, board: first.board, decidedBy: "rules", reason: first.reason, lastItemAtMs: entry.newestAtMs,
      escalatedAtMs: null, escalatedBy: null, escalationReason: null, resolvedAtMs: null, resolvedBy: null };
  });
  for (let index = 0; index < firstRows.length; index += 200) {
    const chunk = firstRows.slice(index, index + 200);
    // Another server may have saved the same conversation a moment ago: theirs is kept.
    await db.execute(sql`INSERT INTO conversation_boards (conversationKey, board, decidedBy, reason, lastItemAtMs, createdAtMs, updatedAtMs)
      VALUES ${sql.join(chunk.map((row) => sql`(${row.conversationKey}, ${row.board}, 'rules', ${row.reason}, ${row.lastItemAtMs}, ${now}, ${now})`), sql`, `)}
      ON DUPLICATE KEY UPDATE id = id`);
  }
  for (const row of firstRows) rows.set(row.conversationKey, row);
  for (const key of keys) {
    const entry = convos.get(key)!;
    const row = rows.get(key)!;
    const signal = entry.escalation;
    if (signal && signal.atMs > (row.escalatedAtMs ?? 0) && signal.atMs > (row.resolvedAtMs ?? 0)) {
      await openEscalation(db, key, { atMs: signal.atMs, by: signal.by, reason: signal.reason }, now);
      rows.set(key, { ...row, escalatedAtMs: signal.atMs, escalatedBy: clip(signal.by, 64), escalationReason: signal.reason, resolvedAtMs: null, resolvedBy: null });
    }
    const current = rows.get(key)!;
    // Owner-approved 2026-12-21: while a conversation is raised to a manager, every new text in it (its card resurfacing)
    // has the AI look again, so a raised problem that has since been handled is closed. Otherwise sorting is unchanged.
    const open = escalationOpen(current);
    const newest = open ? Math.max(entry.newestAtMs, entry.newestActivityMs) : entry.newestAtMs;
    if (needsSorting(current, newest)) queueSort({ key, itemAtMs: Math.max(newest, row.lastItemAtMs), cardBodies: entry.cardBodies.slice(-3),
      ...sortContext(current),
      openFlag: open ? { atMs: current.escalatedAtMs!, by: current.escalatedBy, reason: current.escalationReason } : null,
      isCleaner: today.cleaners.has(key) || entry.isTeamEvent });
  }
  void drainSortQueue(db);

  const entryFor = (key: string, fallback: RouteBoard): RouteEntry => {
    const row = rows.get(key) ?? null;
    const open = escalationOpen(row);
    return {
      board: displayBoard(row, today.sameDay.has(key), fallback), key,
      escalation: open ? { by: row!.escalatedBy, reason: row!.escalationReason, atMs: row!.escalatedAtMs! } : null,
      unsorted: !open && row?.board === COMMAND_BOARD,
    };
  };
  for (const card of cards) {
    const key = cardKey.get(card.id);
    // A lockout (owner-approved 2026-12-18) is always a same-day problem, even when the job isn't a LeadFlow one; while it
    // is raised (escalated) it shows in Command Chat like any escalation, and goes back to Same Day Operations when resolved.
    if (key && card.quickAction === "lockout_case") { const entry = entryFor(key, SAME_DAY_BOARD); refs[`m:${card.id}`] = entry.escalation ? entry : { ...entry, board: SAME_DAY_BOARD }; continue; }
    const chargeCard = card.quickAction === "payment_recovery";
    if (key && isPaymentCard(card)) { refs[`m:${card.id}`] = paymentRoute(entryFor(key, PAYMENTS_BOARD), chargeCard); continue; }
    if (key) { refs[`m:${card.id}`] = entryFor(key, "schedule"); continue; }
    if (isPaymentCard(card)) { refs[`m:${card.id}`] = paymentRoute({ board: PAYMENTS_BOARD, key: null, escalation: null, unsorted: false }, chargeCard); continue; }
    const hint = card.quickAction ? CARD_BOARD_HINTS[card.quickAction] : undefined;
    // Staff messages and team-status posts are the management conversation; unknown system cards stay there too.
    refs[`m:${card.id}`] = { board: hint ?? COMMAND_BOARD, key: null, escalation: null, unsorted: false };
  }
  for (const sessionId of teamSessionIds) {
    const key = sessionPhone.get(sessionId);
    refs[`s:${sessionId}`] = key ? entryFor(key, "schedule") : { board: "schedule", key: null, escalation: null, unsorted: false };
  }
  return { refs };
}

async function openEscalation(db: any, key: string, escalation: { atMs: number; by: string; reason: string | null }, now: number) {
  await db.execute(sql`UPDATE conversation_boards SET escalatedAtMs = ${escalation.atMs}, escalatedBy = ${clip(escalation.by, 64)},
    escalationReason = ${clip(escalation.reason, 255)}, resolvedAtMs = NULL, resolvedBy = NULL, updatedAtMs = ${now}
    WHERE conversationKey = ${key} AND (resolvedAtMs IS NULL OR resolvedAtMs < ${escalation.atMs}) AND (escalatedAtMs IS NULL OR escalatedAtMs < ${escalation.atMs})`);
}

// ── Staff actions ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A person sends a conversation to Command Chat. Its departmental board is kept. */
export async function escalateConversation(db: any, key: string, by: string, reason: string, now = Date.now()) {
  if (!CONVERSATION_KEY_PATTERN.test(key)) throw new Error("BAD_CONVERSATION_KEY");
  await db.execute(sql`INSERT INTO conversation_boards (conversationKey, board, decidedBy, reason, lastItemAtMs, createdAtMs, updatedAtMs)
    VALUES (${key}, ${COMMAND_BOARD}, 'staff', 'Escalated before it was sorted', 0, ${now}, ${now}) ON DUPLICATE KEY UPDATE id = id`);
  await db.execute(sql`UPDATE conversation_boards SET escalatedAtMs = ${now}, escalatedBy = ${clip(by, 64)}, escalationReason = ${clip(reason, 255)},
    resolvedAtMs = NULL, resolvedBy = NULL, updatedAtMs = ${now} WHERE conversationKey = ${key}`);
  return { ok: true as const };
}

/**
 * Management resolves it: it leaves the active Command Chat list and returns to its departmental board. A conversation the
 * AI could not sort is given a board here (`board`).
 */
export async function resolveConversation(db: any, key: string, by: string, board: SortableBoard | null, now = Date.now()) {
  if (!CONVERSATION_KEY_PATTERN.test(key)) throw new Error("BAD_CONVERSATION_KEY");
  await db.execute(sql`UPDATE conversation_boards SET resolvedAtMs = ${now}, resolvedBy = ${clip(by, 64)}, updatedAtMs = ${now}
    WHERE conversationKey = ${key} AND escalatedAtMs IS NOT NULL AND (resolvedAtMs IS NULL OR resolvedAtMs < escalatedAtMs)`);
  if (board) {
    await db.execute(sql`UPDATE conversation_boards SET board = ${board}, decidedBy = 'staff', reason = ${clip(`Sorted by ${by}`, 255)}, updatedAtMs = ${now}
      WHERE conversationKey = ${key}`);
  } else {
    // Never leave a resolved conversation without a departmental board.
    await db.execute(sql`UPDATE conversation_boards SET board = 'schedule', decidedBy = 'staff', reason = ${clip(`Resolved by ${by}`, 255)}, updatedAtMs = ${now}
      WHERE conversationKey = ${key} AND board = ${COMMAND_BOARD}`);
  }
  return { ok: true as const };
}

// ── The AI sort (after the answer, never blocking) ───────────────────────────────────────────────────────────────────

type SortCard = { atMs: number; text: string };
type SortJob = {
  key: string; itemAtMs: number; cardBodies: SortCard[]; isCleaner: boolean;
  /** Messages after this were not seen at the last sort (0: never sorted by the AI or staff). */
  newSinceMs: number;
  /** The last time a manager resolved this conversation, and what it was raised for. */
  resolved: { atMs: number; by: string | null; reason: string | null } | null;
  /** The conversation is raised to a manager right now (owner-approved 2026-12-21): when, by whom and why. */
  openFlag?: { atMs: number; by: string | null; reason: string | null } | null;
};

/**
 * What the sorter is told besides the messages (owner, 2026-12-20: a heart reaction to today's schedule brought back
 * yesterday's resolved emergency, because the sorter saw no dates and no sign it was handled).
 */
export function sortContext(row: BoardRow): Pick<SortJob, "newSinceMs" | "resolved"> {
  return {
    newSinceMs: row.decidedBy === "rules" ? 0 : row.lastItemAtMs,
    resolved: row.resolvedAtMs ? { atMs: row.resolvedAtMs, by: row.resolvedBy, reason: row.escalationReason } : null,
  };
}

/** "Sun, Dec 20, 4:44 AM" (Eastern time). */
export function sortTime(ms: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}
/** A message's time in ms (some older history entries are in seconds), or 0 when it has none. */
const historyMs = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : 0; };
/** One line of the conversation as the sorter reads it: "[Sun, Dec 20, 4:44 AM] NEW Them: …". */
export function sortLine(atMs: number, newSinceMs: number, text: string): string {
  const when = atMs > 0 ? `[${sortTime(atMs)}] ` : "";
  return `${when}${atMs > newSinceMs ? "NEW " : ""}${text}`;
}
const pending = new Map<string, SortJob>();
const inFlight = new Set<string>();
const retryAfter = new Map<string, number>();
const SORT_CONCURRENCY = 2;
const SORT_RETRY_MS = 10 * 60_000;
export const BOARD_SORT_MODEL = "claude-haiku-5-5";

function queueSort(job: SortJob) {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return;
  if (inFlight.has(job.key) || (retryAfter.get(job.key) ?? 0) > Date.now()) return;
  pending.set(job.key, job);
}

export type SortAnswer = { board: SortableBoard | null; needsManagement: boolean; reason: string };

export const SORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["board", "confident", "needsManagement", "reason", "flagHandled", "handledNote"],
  properties: {
    board: { type: "string", enum: [...SORTABLE_BOARDS] },
    confident: { type: "boolean" },
    needsManagement: { type: "boolean" },
    reason: { type: "string" },
    flagHandled: { type: "boolean" },
    handledNote: { type: "string" },
  },
} as const;

export const SORT_INSTRUCTIONS = [
  "You sort one conversation from Maids in Black, a home cleaning company, onto the one department board that should handle it now.",
  "Boards:",
  "- sales: someone asking for a price or quote, or booking for the first time.",
  "- renewals: an existing customer stopping, pausing or cancelling their regular service, unhappy in a way that risks losing them, or coming back after a break.",
  "- payments: charges, cards, invoices, receipts, refunds, billing.",
  "- schedule: future appointments: booking another cleaning, rescheduling, skipping, confirming, changing extras; cleaners' availability and days off.",
  "- outbound-sales (Human resources): job applicants and people asking about working here, hiring and interviews; cleaners' pay, payroll and pay questions. Cleaners' availability and days off stay on schedule.",
  "- office (Quality control): customer complaints and dissatisfaction, poor cleaning quality or missed areas, reclean requests and their follow-ups, negative reviews and low ratings, complaints about a specific cleaning team, damage and service-quality concerns.",
  "Sort by what the latest messages are about. Today's appointments are handled elsewhere automatically; still pick the best board above.",
  "Each message shows when it was sent (Eastern time). Messages marked NEW arrived since this conversation was last sorted; the others were already seen. Decide needsManagement from the NEW messages and use the earlier ones as background.",
  "If a manager already resolved an earlier problem in this conversation (shown under \"Already handled\"), it needs management again only when the NEW messages show it is still going on or has come back.",
  "Set confident to false when you cannot tell which board it belongs to.",
  "Set needsManagement to true only for: an emergency (injury, property damage, theft, police, a safety risk), a threat of legal action, a chargeback or a bad public review, the person asking for a manager or the owner, a request for an exception to company policy (a refund or fee waiver outside policy), or a serious complaint that needs oversight. Routine requests are never management.",
  "reason: one short plain sentence (under 15 words) saying why.",
  // Owner-approved 2026-12-21: a "Needs a manager" card stayed up all day after the problem was dealt with.
  "If the conversation is raised to a manager right now (shown under \"Open manager flag\"), set flagHandled to true only when the messages since it was raised show that problem is settled: someone dealt with it and nothing about it is still waiting on a manager. If it is still going on, or you cannot tell, set it to false. With no open manager flag, set it to false.",
  "handledNote: when flagHandled is true, one or two short sentences you post to the team as Maya, our AI teammate, in the first person, saying you closed the manager flag and why, the way a coworker would in a group chat. First names only, no phone numbers. Otherwise an empty string.",
].join("\n");

export function readSortAnswer(value: unknown): SortAnswer | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.confident !== "boolean" || typeof record.needsManagement !== "boolean") return null;
  const board = isSortableBoard(record.board) && record.confident ? record.board : null;
  return { board, needsManagement: record.needsManagement, reason: clip(typeof record.reason === "string" ? record.reason : "", 200) ?? "" };
}

/** The open-flag check (owner-approved 2026-12-21): closed only when the AI says it is handled and wrote the note. */
export function readFlagCheck(value: unknown): { handled: boolean; note: string } {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const note = clip(typeof record.handledNote === "string" ? record.handledNote : "", 600) ?? "";
  return { handled: record.flagHandled === true && note.length > 0, note };
}

/** Who closes a handled flag: Maya, Command Chat's AI teammate (the escalation card is hers). */
export const FLAG_CLOSER = "Maya";

/**
 * Maya closes a manager flag the AI found handled (owner-approved 2026-12-21), the same way a manager's Resolve does, and
 * says so in Command Chat. Only that same flag while still open: a newer raise or a person's Resolve in between wins.
 */
export async function closeHandledFlag(db: any, key: string, flagAtMs: number, note: string, now = Date.now()): Promise<boolean> {
  const result = await db.execute(sql`UPDATE conversation_boards SET resolvedAtMs = ${now}, resolvedBy = ${FLAG_CLOSER}, updatedAtMs = ${now}
    WHERE conversationKey = ${key} AND escalatedAtMs = ${flagAtMs} AND (resolvedAtMs IS NULL OR resolvedAtMs < escalatedAtMs)`);
  const header = Array.isArray(result) ? result[0] : result;
  if (!(Number(header?.affectedRows ?? 0) > 0)) return false;
  // A conversation the AI was never sure about keeps no Command Chat board once closed (as Resolve does).
  await db.execute(sql`UPDATE conversation_boards SET board = 'schedule', decidedBy = 'staff', reason = ${clip(`Resolved by ${FLAG_CLOSER}`, 255)}, updatedAtMs = ${now}
    WHERE conversationKey = ${key} AND board = ${COMMAND_BOARD}`);
  await db.insert(opsChatMessages).values({ channel: COMMAND_BOARD, authorName: FLAG_CLOSER, authorRole: "agent", body: note.slice(0, 4000),
    metadata: JSON.stringify({ closedManagerFlag: { conversation: key, raisedAtMs: flagAtMs } }) });
  try { broadcastOpsUpdate("new_message", { channel: COMMAND_BOARD }); } catch { /* the board refreshes on its own */ }
  return true;
}

export async function conversationText(db: any, job: SortJob): Promise<string> {
  const lines: string[] = [];
  if (job.key.startsWith("phone:")) {
    const sessions = rowsOf(await db.execute(sql`SELECT messageHistory FROM conversation_sessions WHERE leadPhone IN (${sql.join(phoneVariants(job.key).map((v) => sql`${v}`), sql`, `)}) AND ${samePhone10(phoneVariants(job.key))}
      ORDER BY updatedAt DESC LIMIT 2`));
    const messages: Array<{ role: string; content: string; ts: number }> = [];
    for (const session of sessions) {
      let history: unknown = session.messageHistory;
      if (typeof history === "string") { try { history = JSON.parse(history); } catch { history = []; } }
      if (!Array.isArray(history)) continue;
      for (const message of history) {
        if (!message || typeof message !== "object") continue;
        const content = clip(typeof message.content === "string" ? message.content : "", 400);
        if (!content) continue;
        messages.push({ role: message.role === "user" || message.role === "customer" ? "Them" : "Us", content, ts: historyMs(message.ts) });
      }
    }
    messages.sort((a, b) => a.ts - b.ts);
    for (const message of messages.slice(-8)) lines.push(sortLine(message.ts, job.newSinceMs, `${message.role}: ${message.content}`));
  }
  if (job.cardBodies.length) lines.push("", "Latest staff cards about this conversation:", ...job.cardBodies.map((card) => `- ${sortLine(card.atMs, job.newSinceMs, card.text)}`));
  if (job.resolved) lines.push("", `Already handled: a manager${job.resolved.by ? ` (${job.resolved.by})` : ""} resolved this conversation on ${sortTime(job.resolved.atMs)}${job.resolved.reason ? `. It had been raised for: ${job.resolved.reason}` : "."}`);
  if (job.openFlag) lines.push("", `Open manager flag: raised on ${sortTime(job.openFlag.atMs)}${job.openFlag.by ? ` by ${escalatedByAiName(job.openFlag.by) ? "our AI" : job.openFlag.by}` : ""}${job.openFlag.reason ? ` for: ${job.openFlag.reason}` : "."}`);
  return lines.join("\n").slice(0, 6000);
}

async function sortOne(db: any, job: SortJob): Promise<void> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return;
  const customers = await existingCustomers(db, [job.key]);
  const text = await conversationText(db, job);
  // The name on file, for Maya's note when she closes a flag (first names only).
  const name = job.openFlag && job.key.startsWith("phone:") ? await savedName(db, job.key).catch(() => null) : null;
  const facts = [`Now: ${sortTime(Date.now())} (Eastern time)`, `Person: ${job.isCleaner ? "one of our cleaners" : customers.has(job.key) ? "an existing customer" : "not a customer yet"}`,
    `Contact: ${job.key.startsWith("email:") ? "email" : "phone (texts and calls)"}`, ...(name ? [`Name on file: ${name}`] : [])].join("\n");
  const sdk = new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0 });
  const question = `${facts}\n\nConversation (oldest first):\n${text || "(no message text)"}`;
  const startedMs = Date.now();
  // AI cost Phase 3: the model chosen in Settings → AI models (Haiku 5.5 unless changed).
  const model = await (await import("./aiModels")).modelFor("board_sorting").catch(() => BOARD_SORT_MODEL);
  const message = await sdk.messages.create({
    model,
    max_tokens: 300,
    system: SORT_INSTRUCTIONS,
    output_config: { format: { type: "json_schema", schema: SORT_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: question }],
  } as any);
  recordDirectAiCall({ kind: "board_sorting", model, message, startedMs, systemChars: SORT_INSTRUCTIONS.length, messageChars: question.length });
  const block = (message.content as Array<{ type: string; text?: string }>).find((part) => part.type === "text");
  let parsed: unknown = null;
  try { parsed = JSON.parse(block?.text ?? ""); } catch { parsed = null; }
  const answer = readSortAnswer(parsed);
  if (!answer) throw new Error("BOARD_SORT_UNREADABLE");
  const now = Date.now();
  const board = answer.board ?? COMMAND_BOARD;
  const reason = clip(answer.board ? answer.reason : `AI not sure: ${answer.reason}`, 255);
  // A person's choice for the same message wins; anything older is replaced.
  await db.execute(sql`UPDATE conversation_boards SET board = ${board}, decidedBy = 'ai', reason = ${reason}, lastItemAtMs = ${job.itemAtMs}, updatedAtMs = ${now}
    WHERE conversationKey = ${job.key} AND (lastItemAtMs < ${job.itemAtMs} OR (lastItemAtMs = ${job.itemAtMs} AND decidedBy = 'rules'))`);
  if (answer.needsManagement) await openEscalation(db, job.key, { atMs: job.itemAtMs, by: "AI", reason: answer.reason }, now);
  else if (job.openFlag) {
    const check = readFlagCheck(parsed);
    if (check.handled) await closeHandledFlag(db, job.key, job.openFlag.atMs, check.note, now);
  }
}

/** Who raised a flag reads as "our AI" when it was the AI or an automatic alert: the board's rule (boardFeed escalatedByAi). */
export function escalatedByAiName(by: string): boolean {
  const who = by.trim();
  return !who || /^(ai|instinct|claude|leadflow|system)$/i.test(who) || /\b(bot|ai|monitor|alarm|engine|alert)s?\b/i.test(who);
}

async function savedName(db: any, key: string): Promise<string | null> {
  const [row] = rowsOf(await db.execute(sql`SELECT leadName FROM conversation_sessions WHERE leadPhone IN (${sql.join(phoneVariants(key).map((v) => sql`${v}`), sql`, `)}) AND ${samePhone10(phoneVariants(key))}
    AND leadName IS NOT NULL ORDER BY updatedAt DESC LIMIT 1`));
  return clip(typeof row?.leadName === "string" ? row.leadName : null, 80);
}

async function drainSortQueue(db: any): Promise<void> {
  while (inFlight.size < SORT_CONCURRENCY && pending.size) {
    const [key, job] = pending.entries().next().value as [string, SortJob];
    pending.delete(key);
    inFlight.add(key);
    void sortOne(db, job)
      .catch(() => { retryAfter.set(key, Date.now() + SORT_RETRY_MS); console.warn("[board-routing] sort failed; kept the current board"); })
      .finally(() => { inFlight.delete(key); void drainSortQueue(db); });
  }
}

/** Tests only. */
export function resetBoardRoutingForTests() { pending.clear(); inFlight.clear(); retryAfter.clear(); dayCache = null; }
