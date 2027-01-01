/**
 * Look again (owner-approved 2026-12-30, "Build all five fixes", fixes 1 and 2). A card's AI teammate used to work it once,
 * right after it came in: whatever happened later (the customer answered, someone called, the booking changed, staff said
 * they handled it) was never read, so finished cards stayed open and old drafts stayed on them.
 *
 * - Something new on an open card an AI teammate already worked wakes the same teammate: a text from the customer, a text a
 *   person here sent them, a call, a booking change, a new step on the card, a call result, or a staff message in the card's
 *   thread nobody answered. It waits for a quiet moment first, so a run of texts is one look.
 * - They read the card, its thread and the customer's records as they are now, tick what is done, close it, or say what is
 *   still left. A look with nothing new to say posts nothing. Nothing new on the card: no AI call at all.
 * - Nothing closes by age or by a rule: the teammate decides from the records, with the same closing rules, tools and
 *   ask-first rule as when the card came in (./followThrough). A card a person claimed is only closed when they say so.
 * - No new table: what was seen is saved on the teammate's own message in the card's thread (metadata.agentLook), changed
 *   only if nobody changed it in between, so two servers never look at the same card twice.
 * - Corrected 2026-12-30 (owner-approved): what counts as news, and the brakes that keep an AI's own work from waking it, are
 *   decided in code (./cardNews). A customer's email wakes a card as a text does, also between a card with a phone and one
 *   with an email address when a booking has both.
 * - One thing a customer says or does is one look (owner, 2026-12-30: "stop waking up two ais for the same fucking problem").
 *   A customer with several open task cards had every card's teammate woken for the same text. Now one of them looks, knows
 *   the other cards and can tick steps there (../instinct/sameJob); on the other cards it's told with their next own news.
 *   Cleaners' phones are left out: they write about a different customer each time.
 */
import { and, asc, eq, gte, inArray, like, sql } from "drizzle-orm";
import { bookings, opsChatMessages } from "../../drizzle/schema";
import { readBoardCardState } from "../../shared/boardCardState";
import { CHANGE_PART_CHANNEL, changeFlagOf, isLaunch27ChangeTask, isPaymentRecoveryTask, type CustomerTask } from "../../shared/claudeCustomerTasks";
import { LEADFLOW_AI_ACTOR } from "../../shared/claudeBookingActions";
import { threadMessages, type ThreadMessage } from "../leads/conversationThread";
import { leadPhoneKey, listLeadCalls } from "../leads/leadCallStore";
import { PHONE10_INDEX_HINT, samePhone10 } from "../leads/phone10";
import { cardCustomerPhone } from "./cardAdmin";
import { addedStepNews, aiWindows, callIsMinor, customerNews, isAiRow, lookIsDue, onlyFromAi, shortText as short, whoDidIt, type CardEvent, type CardThreadRow as ThreadRow, type LookHistory, type Window } from "./cardNews";
import { unansweredTexts } from "./cardDuty";
import { CUSTOMER_EMAIL_RECEIPT_CHANNEL } from "../instinct/claudeCustomerEmail";
import { handoffTeammate } from "./handoffs";
import { boardPeople, threadAddressees } from "./chat";
import { changeMetadata, easternTime, timersFromMetadata, type AgentTimer } from "./timers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export { lookIsDue, LOOK_MAX_WAIT_MS, LOOK_QUIET_MS, type CardEvent } from "./cardNews";
/** How far back open cards are watched. */
export const LOOK_DAYS = 30;
/** A look still marked as running after this was cut off (a restart). It is tried once more, and then left. */
const LOOK_CUT_OFF_MS = 15 * 60_000;
const LOOK_TRIES = 2;
const HOUR_MS = 3_600_000, DAY_MS = 86_400_000;

/** Which cards a teammate comes back to by itself. Not the system cards (there is nothing to do on them), not the same-day
 * cards (over within hours, and the team arriving closes them) and not a new application (a person's decision). */
export const LOOK_AGAIN_KINDS: ReadonlySet<string> = new Set(["claude_customer_task", "customer_portal_message", "missed_call", "sms_undelivered", "unanswered_alarm",
  "customer_portal_reschedule_request", "customer_portal_add_extras_request", "launch27_change", "checkin_availability", "schedule_escalation_flag",
  "payment_recovery", "low_rating", "review_confirmed"]);

const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);
const objectOf = (value: unknown): Record<string, any> => {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, any> : {};
  } catch { return {}; }
};
const msOf = (value: unknown) => new Date(value as string | Date).getTime();
const chunks = <T,>(values: T[], size = 200): T[][] => Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

type CardLike = { quickAction: string | null; metadata?: string | null; cardStatus?: string | null };
/** Is this card still open? The task's own status, or the board card's Mark done. */
export function cardIsOpen(card: CardLike): boolean {
  if (card.cardStatus && card.cardStatus !== "active") return false;
  const meta = objectOf(card.metadata);
  if (card.quickAction === "claude_customer_task") return Boolean(meta.task) && meta.task.status !== "done";
  if (card.quickAction === "launch27_change" && meta.resolution) return false;
  return !readBoardCardState(card.metadata).doneBy;
}

/** The person who has this card (null when nobody, or an AI teammate, has it). */
export function personWithCard(card: CardLike): string | null {
  if (card.quickAction === "claude_customer_task") {
    const owner = objectOf(card.metadata).task?.owner;
    return owner && typeof owner.name === "string" && !/^[a-z]+-ai$/.test(String(owner.id)) ? owner.name : null;
  }
  const claimed = readBoardCardState(card.metadata).claimedBy;
  return claimed && !handoffTeammate(claimed) ? claimed : null;
}

export type CardStep = { id: string; title: string; done: boolean };
/** A task card's steps as they stand now (none on other cards). */
export function cardSteps(card: CardLike): CardStep[] {
  const items = objectOf(card.metadata).task?.items;
  return (Array.isArray(items) ? items : []).map((item: any) => ({ id: String(item?.id ?? ""), title: String(item?.title ?? "").slice(0, 200), done: Boolean(item?.completedBy) }));
}

export type OpenCard = { id: number; quickAction: string; metadata: string | null; cardStatus: string | null };
export type LookDue = { card: OpenCard; anchorId: number; claimedAt: number; tries: number; seen: number; upTo: number; retry: boolean; by: string; events: CardEvent[]; history: LookHistory };

/** What the card's teammate has already seen: their last look, or when they first picked it up. Null while they are on it. */
export function seenOnCard(rows: ThreadRow[], now: number): { anchorId: number; by: string; seen: number; claimedAt: number; tries: number; retry: boolean; history: LookHistory } | null {
  let seen = 0, anchor: ThreadRow | null = null, lookedAt = -1;
  const history = { looks: [] as number[], chain: 0, newsAt: 0 };
  for (const row of rows) {
    const meta = objectOf(row.metadata), work = meta.agentFollowThrough;
    if (!work) continue;
    if (work.state === "working") return null;
    // A look that was cut off saw nothing: it is tried once more from where the last finished one left off (./resumeWork).
    if (work.look && work.state === "failed") continue;
    if (!work.handoff) anchor = row;
    // Every look is noted on the message it started from: how many today, and how many in a row were only about the AI's own work.
    if (Array.isArray(meta.agentLook?.looks)) history.looks.push(...meta.agentLook.looks.filter((at: unknown) => num(at) > now - DAY_MS));
    history.newsAt = Math.max(history.newsAt, num(meta.agentLook?.newsAt));
    if (num(meta.agentLook?.at) > lookedAt) { lookedAt = num(meta.agentLook?.at); history.chain = num(meta.agentLook?.chain); }
    // Counted from when they picked it up: what came in while they worked is still new.
    seen = Math.max(seen, work.look ? num(work.look.seen) : work.handoff ? 0 : row.at, num(meta.agentLook?.seen));
  }
  if (!anchor) return null;
  history.looks = Array.from(new Set(history.looks)).sort((a, b) => a - b);
  const look = objectOf(anchor.metadata).agentLook ?? {};
  const tries = num(look.tries), claimedAt = num(look.at);
  if (tries > 0 && now - claimedAt < LOOK_CUT_OFF_MS) return null;
  // Tried twice without an answer: left as it is until something newer comes in.
  if (tries >= LOOK_TRIES) return { anchorId: anchor.id, by: anchor.authorName, seen: Math.max(seen, num(look.upTo)), claimedAt, tries: 0, retry: false, history };
  return { anchorId: anchor.id, by: anchor.authorName, seen, claimedAt, tries, retry: tries > 0, history };
}

// ── The open cards a teammate already worked ────────────────────────────────────────────────────────────────────────
let memory: { fullAt: number; readAt: number; open: number[] } | null = null;
let texts = new Map<string, { stamp: string; from: CardEvent[] }>();
type BookingChange = { phone: string; at: number; text: string; byAi: boolean };
let changes: { readAt: number; list: BookingChange[] } | null = null;
type CustomerEmail = { threadId: string; from: string; at: number; text: string };
let emails: { readAt: number; list: CustomerEmail[] } | null = null;
/** Email address → the phones on its bookings, asked once an hour at most (there is no quicker way to look it up). */
let phonesByEmail = new Map<string, { at: number; phones: string[] }>();
/** Task cards closed in the last day: whose they were, and up to when their teammate saw the customer's news. */
let closedCards = new Map<number, { phone: string; at: number; closedAt: number }>();
let cleanerPhones = new Map<string, { at: number; cleaner: boolean }>();
/** For tests: the next check reads everything again. */
export const forgetLooks = () => { memory = null; texts = new Map(); changes = null; emails = null; phonesByEmail = new Map(); closedCards = new Map(); cleanerPhones = new Map(); };

/** The phone a task card is about, when one thing the customer says is one look for all their cards (null: a card of its own). */
function sharedPhone(card: Pick<OpenCard, "quickAction" | "metadata">, phone: string | null): string | null {
  const task = card.quickAction === "claude_customer_task" ? objectOf(card.metadata).task as CustomerTask | undefined : undefined;
  return task && Array.isArray(task.items) && !isLaunch27ChangeTask(task) && !isPaymentRecoveryTask(task) ? phone : null;
}
/** Up to when an AI teammate has seen the customer's news, working this card. A look going on now counts too. */
export function coveredTo(rows: readonly ThreadRow[], now: number): number {
  let to = 0;
  for (const row of rows) {
    const meta = objectOf(row.metadata), work = meta.agentFollowThrough, look = meta.agentLook;
    if (!work) continue;
    to = Math.max(to, num(look?.seen), num(look?.tries) > 0 && now - num(look?.at) < LOOK_CUT_OFF_MS ? num(look?.upTo) : 0);
    // Nobody read anything for a card that was only kept by whoever made it, nor in a try that failed.
    if (work.state !== "failed" && !work.keepsChange && !work.handoff) to = Math.max(to, work.look ? num(work.look.seen) : row.at);
  }
  return to;
}
/** Is one of these a cleaner's or a team's phone? They write about another customer each job (owner, 2026-12-27). */
async function cleanersAmong(db: Db, phones: string[], now: number): Promise<Set<string>> {
  const missing = phones.filter((phone) => now - (cleanerPhones.get(phone)?.at ?? 0) >= HOUR_MS);
  for (const some of chunks(missing, 100)) {
    const found = new Set(rowsOf(await db.execute(sql`SELECT RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) AS phone FROM cleaner_profiles
      WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) IN (${sql.join(some.map((phone) => sql`${phone}`), sql`, `)})`)).map((row) => String(row.phone)));
    for (const phone of some) cleanerPhones.set(phone, { at: now, cleaner: found.has(phone) });
  }
  return new Set(phones.filter((phone) => cleanerPhones.get(phone)?.cleaner));
}

async function openWorkedCards(db: Db, now: number): Promise<OpenCard[]> {
  const before = memory, full = !before || now - before.fullAt >= HOUR_MS;
  const since = full ? now - LOOK_DAYS * DAY_MS : before!.readAt - 5 * 60_000;
  const worked = await db.select({ key: opsChatMessages.activeDedupKey }).from(opsChatMessages).where(and(
    eq(opsChatMessages.authorRole, "agent"), gte(opsChatMessages.createdAt, new Date(since)), like(opsChatMessages.activeDedupKey, "follow:%"))) as Array<{ key: string | null }>;
  const ids = Array.from(new Set([...(full ? [] : before!.open), ...worked.map((row) => Number(String(row.key).slice(7)))])).filter((id) => Number.isSafeInteger(id) && id > 0);
  const cards: OpenCard[] = [], closed: Array<{ id: number; phone: string; closedAt: number }> = [];
  for (const some of chunks(ids)) {
    const rows = await db.select({ id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus,
      threadParentId: opsChatMessages.threadParentId, channel: opsChatMessages.channel }).from(opsChatMessages).where(inArray(opsChatMessages.id, some));
    // A later portal message under a card belongs to that card, which has its own row here.
    for (const row of rows) if (!row.threadParentId && row.channel !== CHANGE_PART_CHANNEL && LOOK_AGAIN_KINDS.has(String(row.quickAction))) {
      if (cardIsOpen(row)) { cards.push(row); continue; }
      const phone = sharedPhone(row, leadPhoneKey(cardCustomerPhone(row.metadata))), closedAt = num(objectOf(row.metadata).task?.completedAt);
      if (phone && closedAt > now - DAY_MS && !closedCards.has(row.id)) closed.push({ id: row.id, phone, closedAt });
    }
  }
  closedCards = new Map(Array.from(closedCards).filter(([id, entry]) => entry.closedAt > now - DAY_MS && !cards.some((card) => card.id === id)));
  if (closed.length) {
    const threads = await threadsOf(db, closed.map(({ id }) => id));
    for (const { id, phone, closedAt } of closed) closedCards.set(id, { phone, closedAt, at: coveredTo(threads.get(id) ?? [], now) });
  }
  memory = { fullAt: full ? now : before!.fullAt, readAt: now, open: cards.map((card) => card.id) };
  return cards;
}

async function threadsOf(db: Db, cardIds: number[]): Promise<Map<number, ThreadRow[]>> {
  const out = new Map<number, ThreadRow[]>();
  for (const some of chunks(cardIds)) {
    const rows = await db.select({ id: opsChatMessages.id, cardId: opsChatMessages.threadParentId, authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole,
      body: opsChatMessages.body, createdAt: opsChatMessages.createdAt, metadata: opsChatMessages.metadata, replyToId: opsChatMessages.replyToId }).from(opsChatMessages)
      .where(inArray(opsChatMessages.threadParentId, some)).orderBy(asc(opsChatMessages.id));
    for (const row of rows) out.set(row.cardId, [...(out.get(row.cardId) ?? []), { ...row, at: msOf(row.createdAt) }]);
  }
  return out;
}

/** The start of the customer's next cleaning in the coming two weeks (null: none, or no phone). */
export async function nextCleaningAt(db: Db, phone: string | null, now: number): Promise<number | null> {
  const key = leadPhoneKey(phone);
  if (!key) return null;
  const { easternToMs, easternWallTime } = await import("../leads/leadFollowUpRules");
  const dayOf = (ms: number) => { const wall = easternWallTime(ms); return `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`; };
  const rows = rowsOf(await db.execute(sql`SELECT jobDate, serviceDateTime, bookingStatus FROM leadflow_jobs WHERE jobDate BETWEEN ${dayOf(now)} AND ${dayOf(now + 14 * DAY_MS)}
    AND RIGHT(REGEXP_REPLACE(customerPhone, '[^0-9]', ''), 10) = ${key}`));
  const starts = rows.filter((row) => !NOT_COMING.has(String(row.bookingStatus).trim().toLowerCase())).flatMap((row) => {
    const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(row.jobDate)), time = /[T ](\d{2}):(\d{2})/.exec(String(row.serviceDateTime ?? ""));
    return day ? [easternToMs(Number(day[1]), Number(day[2]), Number(day[3]), time ? Number(time[1]) : 9, time ? Number(time[2]) : 0)] : [];
  }).filter((at) => at > now);
  return starts.length ? Math.min(...starts) : null;
}
const NOT_COMING = new Set(["cancelled", "canceled", "rescheduled", "skipped", "completed", "missing_from_launch27"]);

/** Our texts this customer hasn't answered (null: no phone, or no conversation). */
export async function unansweredBy(db: Db, phone: string | null): Promise<{ count: number; when: string | null } | null> {
  const messages = await textsWith(db, phone);
  if (!messages) return null;
  const { count, lastAt } = unansweredTexts(messages);
  return { count, when: lastAt ? easternTime(lastAt) : null };
}
/** The whole text conversation with this customer, oldest first (null: none). */
export async function textsWith(db: Db, phone: string | null): Promise<ThreadMessage[] | null> {
  const key = leadPhoneKey(phone);
  if (!key) return null;
  const forms = phoneForms(key);
  const rows = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} messageHistory FROM conversation_sessions WHERE leadPhone IN (${sql.join(forms.map((form) => sql`${form}`), sql`, `)}) AND ${samePhone10(forms)}`));
  return rows.length ? threadMessages(rows.map((row) => row.messageHistory)) : null;
}

export const cardThread = async (db: Db, cardId: number): Promise<ThreadRow[]> => (await threadsOf(db, [cardId])).get(cardId) ?? [];

// ── What happened since ─────────────────────────────────────────────────────────────────────────────────────────────
const phoneForms = (key: string) => [`+1${key}`, key, `1${key}`];

/** The customers' own texts. A conversation is read again only when it changed since the last check. */
async function customerTexts(db: Db, phones: string[], forget = true): Promise<Map<string, CardEvent[]>> {
  const out = new Map<string, CardEvent[]>();
  for (const keys of chunks(phones, 100)) {
    const forms = keys.flatMap(phoneForms);
    const found = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} id, leadPhone, CAST(updatedAt AS CHAR) AS stamp, TIMESTAMPDIFF(SECOND, updatedAt, NOW()) < 3 AS fresh FROM conversation_sessions
      WHERE leadPhone IN (${sql.join(forms.map((form) => sql`${form}`), sql`, `)}) AND ${samePhone10(forms)} ORDER BY id`));
    // Saved a moment ago: read again next time, because another text in that same second has the same time.
    const stampOf = new Map<string, string>(), idsOf = new Map<string, number[]>();
    for (const row of found) {
      const key = leadPhoneKey(row.leadPhone);
      if (!key) continue;
      stampOf.set(key, `${stampOf.get(key) ?? ""}|${row.id}:${row.stamp}${Number(row.fresh) ? `:${Date.now()}` : ""}`);
      idsOf.set(key, [...(idsOf.get(key) ?? []), Number(row.id)]);
    }
    const changed = Array.from(stampOf.keys()).filter((key) => texts.get(key)?.stamp !== stampOf.get(key));
    for (const some of chunks(changed, 25)) {
      const rows = rowsOf(await db.execute(sql`SELECT id, leadPhone, messageHistory FROM conversation_sessions
        WHERE id IN (${sql.join(some.flatMap((key) => idsOf.get(key)!).map((id) => sql`${id}`), sql`, `)})`));
      for (const key of some) texts.set(key, { stamp: stampOf.get(key)!, from: customerNews(threadMessages(rows.filter((row) => leadPhoneKey(row.leadPhone) === key).map((row) => row.messageHistory))) });
    }
    for (const key of keys) if (stampOf.has(key)) out.set(key, texts.get(key)?.from ?? []);
  }
  if (forget) texts = new Map(Array.from(texts).filter(([key]) => phones.includes(key)));
  return out;
}

/** The newest text a person here sent each customer (LeadFlow or the phone app); AI and automatic texts are not in this list. */
async function staffTexts(db: Db, phones: string[]): Promise<Map<string, CardEvent & { by: string }>> {
  const out = new Map<string, CardEvent & { by: string }>();
  for (const keys of chunks(phones, 100)) {
    const rows = rowsOf(await db.execute(sql`SELECT phone, pausedAtMs, byName FROM instinct_conversation_pauses
      WHERE phone IN (${sql.join(keys.flatMap(phoneForms).map((form) => sql`${form}`), sql`, `)}) AND source IN ('leadflow', 'quo')`));
    for (const row of rows) {
      const key = leadPhoneKey(row.phone), at = Number(row.pausedAtMs);
      const by = String(row.byName ?? "").trim() || "Someone in the office";
      if (key && Number.isFinite(at) && at > (out.get(key)?.at ?? 0)) out.set(key, { at, by, text: `${by} texted the customer` });
    }
  }
  return out;
}

/** What a person here texted (owner-approved 2027-01-01: "Both inbound and outbound messages should be treated as potentially
 * meaningful. Suppress wake-ups when code can conclusively determine that the activity is routine, redundant, unrelated or
 * already accounted for, such as sending the exact draft Maya prepared."):
 * - the message waiting on this card, word for word: recorded as sent by code, no look;
 * - a message already sent from this card, word for word: no look;
 * - anything else: a look, as before, now with their words;
 * - their words not found: as before. */
const staffSeen = new Map<string, CardEvent>();
export async function staffTextNews(db: Db, cardId: number, phone: string, staff: CardEvent & { by: string }, seen: number): Promise<CardEvent> {
  const key = `${cardId}:${staff.at}`, known = staffSeen.get(key);
  if (known) return known;
  try {
    const { staffWording, matchOnCard } = await import("./cardRepeats");
    const words = staffWording((await textsWith(db, phone)) ?? [], staff.at, seen);
    if (!words) return { at: staff.at, text: staff.text };
    const { sendsOnCard } = await import("./cardSends");
    const match = matchOnCard(await sendsOnCard(db, cardId), phone, words);
    const recorded = match?.waiting ? await (await import("./followThrough")).recordSentByHand(db, cardId, match, staff.by) : false;
    const event: CardEvent = !match ? { at: staff.at, text: `${staff.by} texted the customer: "${short(words)}"` }
      : match.waiting && !recorded ? { at: staff.at, text: `${staff.by} texted the customer: "${short(words)}"` }
      : { at: staff.at, minor: true, text: `${staff.by} texted the customer the message ${match.waiting ? "that was waiting on" : "already sent from"} this card` };
    if (event.minor) { if (staffSeen.size > 500) staffSeen.clear(); staffSeen.set(key, event); }
    return event;
  } catch (error) {
    console.warn(`[After the card] card ${cardId}: a text from the office wasn't read:`, error instanceof Error ? error.message : error);
    return { at: staff.at, text: staff.text };
  }
}

/** Booking changes by staff, the customer or the portal, with the customer's phone (read once each, then remembered). */
async function bookingChanges(db: Db, now: number): Promise<BookingChange[]> {
  const since = changes ? changes.readAt - 5 * 60_000 : now - 3 * DAY_MS;
  const rows = await db.select({ createdAt: opsChatMessages.createdAt, authorName: opsChatMessages.authorName, body: opsChatMessages.body, metadata: opsChatMessages.metadata })
    .from(opsChatMessages).where(and(eq(opsChatMessages.channel, "booking_activity"), gte(opsChatMessages.createdAt, new Date(since)))) as any[];
  const found = rows.filter((row) => !handoffTeammate(row.authorName))
    .map((row) => ({ bookingId: Number(objectOf(row.metadata).bookingId), at: msOf(row.createdAt), byAi: row.authorName === LEADFLOW_AI_ACTOR.name, text: `${row.authorName} changed the booking: ${short(String(row.body ?? ""))}` }))
    .filter((row) => Number.isSafeInteger(row.bookingId) && row.bookingId > 0);
  const phones = new Map<number, string>();
  for (const ids of chunks(Array.from(new Set(found.map((row) => row.bookingId))))) {
    for (const row of await db.select({ id: bookings.id, phone: bookings.customerPhone }).from(bookings).where(inArray(bookings.id, ids))) {
      const key = leadPhoneKey(row.phone);
      if (key) phones.set(row.id, key);
    }
  }
  const kept = new Map((changes?.list ?? []).filter((row) => row.at >= now - LOOK_DAYS * DAY_MS).map((row) => [`${row.phone}|${row.at}|${row.text}`, row]));
  for (const row of found) {
    const phone = phones.get(row.bookingId);
    if (phone) kept.set(`${phone}|${row.at}|${row.text}`, { phone, at: row.at, text: row.text, byAi: row.byAi });
  }
  changes = { readAt: now, list: Array.from(kept.values()) };
  return changes.list;
}

// ── Emails ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const emailOf = (value: unknown) => { const text = String(value ?? "").trim().toLowerCase(); return text.includes("@") ? text : null; };
type CardEmail = { threadId: string | null; from: string[]; mailbox: string | null };
/** The email conversation an email card is about (null on other cards). */
export function cardEmail(metadata: string | null): CardEmail | null {
  const email = objectOf(metadata).task?.email;
  if (!email) return null;
  return { threadId: typeof email.threadId === "string" ? email.threadId : null, mailbox: emailOf(email.mailboxEmail),
    from: Array.from(new Set([emailOf(email.fromEmail), emailOf(email.replyToEmail)].flatMap((from) => from ?? []))) };
}

/** Customers' emails as Instinct received them (read once each, then remembered). */
async function customerEmails(db: Db, now: number): Promise<CustomerEmail[]> {
  const since = emails ? emails.readAt - 5 * 60_000 : now - 3 * DAY_MS;
  const field = (name: string) => sql`JSON_UNQUOTE(JSON_EXTRACT(metadata, ${`$.binding.${name}`}))`;
  const rows = rowsOf(await db.execute(sql`SELECT ${field("threadId")} AS threadId, ${field("fromEmail")} AS fromEmail, ${field("createdAt")} AS at, LEFT(${field("inboundText")}, 600) AS body
    FROM ops_chat_messages WHERE channel = ${CUSTOMER_EMAIL_RECEIPT_CHANNEL} AND createdAt >= ${new Date(since)} AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.type')) = 'receipt'`));
  const kept = new Map((emails?.list ?? []).filter((row) => row.at >= now - LOOK_DAYS * DAY_MS).map((row) => [`${row.threadId}|${row.at}`, row]));
  for (const row of rows) {
    const from = emailOf(row.fromEmail), at = Number(row.at);
    if (from && Number.isFinite(at)) kept.set(`${row.threadId}|${at}`, { threadId: String(row.threadId), from, at, text: `The customer emailed: "${short(String(row.body ?? ""))}"` });
  }
  emails = { readAt: now, list: Array.from(kept.values()) };
  return emails.list;
}

async function phonesOf(db: Db, addresses: string[], now: number): Promise<Map<string, string[]>> {
  const missing = addresses.filter((email) => now - (phonesByEmail.get(email)?.at ?? 0) >= HOUR_MS);
  for (const some of chunks(missing, 100)) {
    const rows = await db.select({ phone: bookings.customerPhone, email: bookings.customerEmail }).from(bookings).where(inArray(sql`LOWER(${bookings.customerEmail})`, some)) as Array<{ phone: unknown; email: unknown }>;
    for (const email of some) phonesByEmail.set(email, { at: now, phones: Array.from(new Set(rows.filter((row) => emailOf(row.email) === email).flatMap((row) => leadPhoneKey(row.phone) ?? []))) });
  }
  return new Map(addresses.map((email) => [email, phonesByEmail.get(email)?.phones ?? []]));
}

/** The newest email in each card's own Gmail thread, when Instinct didn't take it: the customer's, or a coworker's reply.
 * What Instinct or an AI teammate sent isn't news. */
async function newestInThreads(db: Db, wanted: Array<{ threadId: string; mailbox: string | null; seen: number }>): Promise<Map<string, CardEvent>> {
  const out = new Map<string, CardEvent>();
  for (const some of chunks(wanted, 100)) {
    const rows = rowsOf(await db.execute(sql`SELECT threadId, senderEmail, lastMessageAt, snippet FROM gmail_thread_meta WHERE threadId IN (${sql.join(some.map((entry) => sql`${entry.threadId}`), sql`, `)})`));
    for (const row of rows) {
      const entry = some.find((other) => other.threadId === row.threadId), at = Number(row.lastMessageAt), from = emailOf(row.senderEmail);
      if (!entry || !(at > entry.seen) || !from) continue;
      if (from !== entry.mailbox) { out.set(row.threadId, { at, text: `The customer emailed: "${short(String(row.snippet ?? ""))}"` }); continue; }
      const [sent] = rowsOf(await db.execute(sql`SELECT agentName FROM gmail_sent_log WHERE threadId = ${row.threadId} AND sentAt BETWEEN ${new Date(at - 5 * 60_000)} AND ${new Date(at + 5 * 60_000)} ORDER BY id DESC LIMIT 1`));
      const by = String(sent?.agentName ?? "").trim();
      if (by === "Instinct" || (by && handoffTeammate(by))) continue;
      out.set(row.threadId, { at, text: `${by || "Someone in the office"} emailed the customer: "${short(String(row.snippet ?? ""))}"` });
    }
  }
  return out;
}

/** New in the card itself: a step added to it, a call result, a staff message the teammates haven't answered. `others`: when AI
 * teammates worked the customer's other cards. `people`: the active team's names (for "Jo, …"). */
export function eventsOnCard(card: Pick<OpenCard, "metadata">, rows: ThreadRow[], seen: number, others: readonly Window[] = [], people: readonly string[] = []): CardEvent[] {
  const events: CardEvent[] = [];
  const items = objectOf(card.metadata).task?.items, own = aiWindows(rows);
  for (const item of (Array.isArray(items) ? items : []) as Array<{ id?: unknown; title?: unknown; completedBy?: { id?: unknown; name?: unknown } | null; completedAt?: unknown }>) {
    // A warning of a booking change was settled (../instinct/changeFlags): what is left may be nothing now. By LeadFlow's own
    // check or an AI teammate it counts as an AI's doing, never by this card's own teammate.
    if (changeFlagOf(item?.id) && item.completedBy && num(item.completedAt) > seen) {
      const at = num(item.completedAt), byAi = /-ai$/.test(String(item.completedBy.id ?? "")), who = byAi ? whoDidIt(at, own, others, true) : "someone";
      if (who) events.push({ at, text: `${String(item.completedBy.name ?? "Someone")} settled a step on the card: "${short(String(item.title ?? ""))}"`, ...(who === "ai" ? { from: "ai" as const, ...(items.some((other: { completedBy?: unknown }) => !other.completedBy) ? { minor: true as const } : {}) } : { from: "person" as const }) });
    }
    const added = addedStepNews(item, own, others);
    if (added && added.at > seen) events.push(added);
  }
  const lastAnswer = Math.max(0, ...rows.filter(isAiRow).map((row) => row.id));
  // A staff message is news only when it is for an AI teammate (owner, 2027-01-01: boardAddressee): an @, a name, a
  // quote-reply, or a plain reply right after the teammate. Staff talking to each other on the card wakes nobody.
  const addressed = threadAddressees(rows.map((row) => ({ ...row, threadParentId: row.cardId })), people);
  for (const row of rows) {
    if (row.at <= seen || row.authorRole === "system") continue;
    // The same request came in again on another card, which was closed into this one (../instinct/sameJob).
    if (objectOf(row.metadata).sameJob) { if (objectOf(row.metadata).sameJob.news) events.push({ at: row.at, text: `Another card about this was closed into this one: "${short(row.body)}"` }); }
    else if (isAiRow(row)) { if (objectOf(row.metadata).agentCall) events.push({ at: row.at, from: "ai", text: `${row.authorName}'s call ended: ${short(row.body)}` }); }
    else if (row.id > lastAnswer && row.body.trim() && addressed.get(row.id)?.to === "ai") events.push({ at: row.at, from: "person", toAi: true, text: `${row.authorName} wrote in the card's thread: "${short(row.body)}"` });
  }
  return events;
}

/** The emails that may be about these cards, and which phones their senders booked with. An email problem never stops the looks. */
async function emailsFor(db: Db, watched: Array<{ seen: number; email: CardEmail | null }>, now: number): Promise<{ list: CustomerEmail[]; threads: Map<string, CardEvent>; phones: Map<string, string[]> }> {
  try {
    const oldest = Math.min(...watched.map((entry) => entry.seen));
    const list = (await customerEmails(db, now)).filter((row) => row.at > oldest);
    const threads = await newestInThreads(db, watched.flatMap(({ seen, email }) => (email?.threadId ? [{ threadId: email.threadId, mailbox: email.mailbox, seen }] : [])));
    return { list, threads, phones: await phonesOf(db, Array.from(new Set([...list.map((row) => row.from), ...watched.flatMap(({ email }) => email?.from ?? [])])), now) };
  } catch (error) {
    console.warn("[After the card] emails not read for the open cards:", error instanceof Error ? error.message : error);
    return { list: [], threads: new Map(), phones: new Map() };
  }
}

/** Who has the next move on the card, as its teammate last said. */
function waitsFor(rows: readonly ThreadRow[]): string | null {
  let last: { at: number; for: string | null } = { at: -1, for: null };
  for (const row of rows) {
    const work = objectOf(row.metadata).agentFollowThrough;
    if (work && !work.handoff && work.state !== "failed" && num(work.at) >= last.at) last = { at: num(work.at), for: typeof work.waitingFor?.for === "string" ? work.waitingFor.for : null };
  }
  return last.for;
}

/** Open cards with something new since their teammate last looked, the longest waiting first. */
export async function cardsToLookAt(db: Db, now: number): Promise<LookDue[]> {
  const cards = await openWorkedCards(db, now);
  if (!cards.length) return [];
  const threads = await threadsOf(db, cards.map((card) => card.id));
  const watched = cards.flatMap((card) => {
    const seen = seenOnCard(threads.get(card.id) ?? [], now);
    return seen ? [{ card, ...seen, phone: leadPhoneKey(cardCustomerPhone(card.metadata)), email: cardEmail(card.metadata) }] : [];
  });
  if (!watched.length) return [];
  const mail = await emailsFor(db, watched, now);
  // An email card's customer by phone, when their bookings name exactly one.
  for (const entry of watched) if (!entry.phone && entry.email) { const known = Array.from(new Set(entry.email.from.flatMap((from) => mail.phones.get(from) ?? []))); if (known.length === 1) entry.phone = known[0]!; }
  const phones = Array.from(new Set(watched.flatMap((entry) => (entry.phone ? [entry.phone] : []))));
  const oldest = Math.min(...watched.map((entry) => entry.seen));
  const none = { wrote: new Map<string, CardEvent[]>(), sent: new Map<string, CardEvent & { by: string }>(), called: [] as Awaited<ReturnType<typeof listLeadCalls>>, changed: [] as BookingChange[] };
  if (phones.length) {
    [none.wrote, none.sent, none.called, none.changed] = await Promise.all([customerTexts(db, phones), staffTexts(db, phones),
      listLeadCalls(db, { phones, sessionIds: [], sinceMs: oldest }, now), bookingChanges(db, now)]);
  }
  const { wrote, sent, called, changed } = none;
  // One thing the customer says is one look: up to when another of their task cards' teammates already saw it.
  const phoneOn = new Map(watched.map((entry) => [entry.card.id, entry.phone]));
  const mine = new Map(cards.map((card) => [card.id, sharedPhone(card, phoneOn.get(card.id) ?? leadPhoneKey(cardCustomerPhone(card.metadata)))]));
  const seenBy = [...Array.from(mine).flatMap(([id, phone]) => (phone ? [{ id, phone, at: coveredTo(threads.get(id) ?? [], now) }] : [])),
    ...Array.from(closedCards).map(([id, entry]) => ({ id, phone: entry.phone, at: entry.at }))];
  const several = Array.from(new Set(seenBy.map((entry) => entry.phone))).filter((phone) => seenBy.filter((entry) => entry.phone === phone).length > 1);
  const cleaners = several.length ? await cleanersAmong(db, several, now) : new Set<string>();
  const oneLook = (card: OpenCard) => { const phone = mine.get(card.id); return phone && several.includes(phone) && !cleaners.has(phone) ? phone : null; };
  const due: LookDue[] = [];
  const people = await boardPeople(db);
  const windows = new Map(cards.map((card) => [card.id, { phone: leadPhoneKey(cardCustomerPhone(card.metadata)), at: aiWindows(threads.get(card.id) ?? []) }]));
  for (const { card, seen, phone, email, anchorId, by, claimedAt, tries, retry, history } of watched) {
    const own = windows.get(card.id)?.at ?? [], others = phone ? Array.from(windows).flatMap(([id, entry]) => (id !== card.id && entry.phone === phone ? entry.at : [])) : [];
    const events = eventsOnCard(card, threads.get(card.id) ?? [], seen, others, people), onCard = new Set(events);
    for (const row of mail.list) if (row.at > seen && (email?.threadId === row.threadId || email?.from.includes(row.from) || (phone && mail.phones.get(row.from)?.includes(phone)))) events.push({ at: row.at, text: row.text });
    const newest = email?.threadId ? mail.threads.get(email.threadId) : undefined;
    if (newest && newest.at > seen && !mail.list.some((row) => row.threadId === email!.threadId && Math.abs(row.at - newest.at) < 1000)) events.push(newest);
    if (phone) {
      for (const text of wrote.get(phone) ?? []) if (text.at > seen) events.push({ ...text, text: `The customer texted: "${text.text}"${text.answered ? " (already answered by us)" : ""}` });
      const staff = sent.get(phone);
      if (staff && staff.at > seen) events.push(await staffTextNews(db, card.id, phone, staff, seen));
      for (const call of called) {
        if (leadPhoneKey(call.leadPhone) !== phone || call.startedAtMs <= seen) continue;
        events.push({ at: call.startedAtMs + (call.durationSec ?? 0) * 1000, ...(callIsMinor(call) ? { minor: true as const } : {}),
          text: call.direction === "incoming" ? `The customer called (${call.outcome})` : `${call.agentName ?? "Someone in the office"} called the customer (${call.outcome})` });
      }
      for (const change of changed) {
        if (change.phone !== phone || change.at <= seen) continue;
        const who = change.byAi ? whoDidIt(change.at, own, others, false) : "someone";
        if (who) events.push({ at: change.at, text: change.text, ...(who === "ai" ? { from: "ai" as const, minor: true as const } : {}) });
      }
    }
    const together = oneLook(card), waits = waitsFor(threads.get(card.id) ?? []);
    const covered = together ? Math.max(0, ...seenBy.flatMap((entry) => (entry.phone === together && entry.id !== card.id ? [entry.at] : []))) : 0;
    for (const [index, event] of Array.from(events.entries())) {
      if (onCard.has(event)) continue;
      // Seen on another of their cards; or the card waits for a person here, and the customer already has their answer.
      const told = (together && event.at <= covered) || (event.answered && (waits === "staff" || waits === "approval"));
      events[index] = { ...event, ...(together ? { shared: true as const } : {}), ...(told ? { minor: true as const } : {}) };
    }
    events.sort((a, b) => a.at - b.at);
    if (lookIsDue(events, now, history)) due.push({ card, anchorId, by, claimedAt, tries, retry, seen, upTo: events[events.length - 1]!.at, events, history });
  }
  // News for several of their cards at once: one look. The card with news of its own goes first (it sees the rest too), then
  // the one waiting for the customer, then the newest.
  for (const phone of Array.from(new Set(due.flatMap(({ card }) => oneLook(card) ?? [])))) {
    const theirs = due.filter(({ card }) => oneLook(card) === phone), onlyShared = theirs.filter(({ events }) => events.every((event) => event.minor || event.shared));
    if (!onlyShared.length || theirs.length < 2) continue;
    const waiting = (look: LookDue) => (waitsFor(threads.get(look.card.id) ?? []) === "customer" ? 1 : 0);
    const first = onlyShared.length < theirs.length ? null : onlyShared.slice().sort((a, b) => waiting(b) - waiting(a) || b.card.id - a.card.id)[0];
    for (const look of onlyShared) if (look !== first) due.splice(due.indexOf(look), 1);
  }
  if (!due.length) return [];
  // A booking change LeadFlow is still making stays with that flow; the look comes right after.
  const running = await (await import("../instinct/changeParts")).changesRunning(db, due.map(({ card }) => card).filter((card) => card.quickAction === "claude_customer_task"));
  return due.filter(({ card }) => !running.has(card.id)).sort((a, b) => a.events[0]!.at - b.events[0]!.at);
}

/** Did this card's customer write or call since then (texts, emails, the portal, a call that got through)? Whoever answered them. */
export async function customerWroteSince(db: Db, card: { metadata?: string | null }, since: number, now: number): Promise<boolean> {
  const email = cardEmail(card.metadata ?? null), mail = await emailsFor(db, [{ seen: since, email }], now);
  const known = Array.from(new Set((email?.from ?? []).flatMap((from) => mail.phones.get(from) ?? [])));
  const phone = leadPhoneKey(cardCustomerPhone(card.metadata)) ?? (known.length === 1 ? known[0]! : null);
  if (mail.list.some((row) => row.at > since && (email?.threadId === row.threadId || email?.from.includes(row.from) || (phone && mail.phones.get(row.from)?.includes(phone))))) return true;
  if (email?.threadId && mail.threads.get(email.threadId)?.text.startsWith("The customer emailed")) return true;
  if (!phone) return false;
  const [wrote, called] = await Promise.all([customerTexts(db, [phone], false), listLeadCalls(db, { phones: [phone], sessionIds: [], sinceMs: since }, now)]);
  return (wrote.get(phone) ?? []).some((text) => text.at > since) || called.some((call) => call.direction === "incoming" && call.startedAtMs > since && !callIsMinor(call));
}

/** How many looks in a row, this one included, were only about an AI's own work. */
export const lookChain = (due: Pick<LookDue, "history" | "events">) => (onlyFromAi(due.events) ? due.history.chain + 1 : 0);
/** Takes the look: only one server gets it. */
export async function claimLook(db: Db, due: Pick<LookDue, "anchorId" | "claimedAt" | "tries" | "seen" | "upTo" | "history" | "events">, now: number): Promise<boolean> {
  return changeMetadata(db, due.anchorId, (metadata) => num(metadata.agentLook?.at) !== due.claimedAt ? null
    // What is done during the look is noted beside it (./resumeWork): kept for a second try, empty for a new look.
    : { ...metadata, agentLook: { at: now, seen: due.seen, upTo: due.upTo, tries: due.tries + 1,
      looks: [...due.history.looks, now].slice(-20), chain: due.tries ? due.history.chain : lookChain(due),
      // Only news that changed the open work starts the quiet checks again (owner-approved 2027-01-01): set after the look, by
      // ./followThrough lookAgain, when the look was not quiet.
      newsAt: due.history.newsAt ?? 0 },
      agentWork: due.tries && Array.isArray(metadata.agentWork) ? metadata.agentWork : [] });
}

/** The look is over: everything up to here was seen. */
export async function finishLook(db: Db, anchorId: number, seen: number, now: number): Promise<void> {
  await changeMetadata(db, anchorId, ({ agentWork: _noted, ...metadata }) => ({ ...metadata, agentLook: { ...metadata.agentLook, at: now, seen, tries: 0 } }));
}

export type WaitingReminder = { messageId: number; timer: AgentTimer };
/** Reminders on this card still waiting. */
export async function waitingReminders(db: Db, cardId: number): Promise<WaitingReminder[]> {
  const rows = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.threadParentId, cardId), like(opsChatMessages.metadata, "%\"agentTimers\"%"))) as Array<{ id: number; metadata: string | null }>;
  return (Array.isArray(rows) ? rows : []).flatMap((row) => timersFromMetadata(row.metadata).filter((timer) => timer.status === "waiting").map((timer) => ({ messageId: row.id, timer })));
}

export type LookNoteInput = { teammate: string; events: readonly CardEvent[]; retry?: boolean; owner: string | null; reminders: readonly WaitingReminder[]; steps: readonly CardStep[]; last?: boolean;
  /** Their own reminder on the card is up: what it says (./timers timerWakeNote). */
  reminder?: string;
  /** A person asked for that reminder: it always gets an answer. */
  personAsked?: boolean };
/** What the teammate reads first when they come back to a card (./followThrough adds the card, its thread and the records). */
export function lookOpening(input: LookNoteInput): string[] {
  return [
    input.reminder ? `${input.reminder}\n\n[It's on a card that is still open, so look at the whole card too, as ${input.teammate}.]`
      : `[Something new came in on a card you already worked, so you're looking at it again, as ${input.teammate}. Nobody asked you.]`,
    ...(input.events.length ? ["NEW SINCE YOU LAST LOOKED:", ...input.events.slice(-15).map((event) => `- ${easternTime(event.at)}: ${event.text}`)] : []),
    ...(input.steps.length ? [`THE CARD'S STEPS NOW: ${input.steps.map((step) => `${step.id} ${step.done ? "(done)" : "(open)"} "${step.title}"`).join("; ")}`] : []),
    ...(input.reminders.length ? [`REMINDERS STILL WAITING ON THIS CARD: ${input.reminders.map(({ timer }) => `${timer.id} (${easternTime(timer.dueAt)}): "${timer.check}"`).join("; ")}`] : []),
  ];
}

/** How to come back to a card. */
export function lookRules(input: Pick<LookNoteInput, "owner" | "retry" | "last" | "reminder" | "personAsked">): string[] {
  return [
    "COMING BACK TO A CARD:",
    "- Read what happened since: the thread, the customer's texts and calls, the bookings. Work out what this card is still about and what is already settled, by anyone: you, Instinct, a coworker by text or by phone, or the customer who changed their mind.",
    "- Never do anything twice. Don't text, call, book or change what is already done; check the records first.",
    "- A step that is done, by anyone, goes in done_items. Never tick a step you can't see is done.",
    "- Everything settled: finish_card \"handled\", so the card closes. Say who or what settled it.",
    // Owner-approved 2027-01-01: "Stop requiring agents to repeatedly restate unresolved issues, tag the same staff members and
    // summarize previously completed work."
    "- Something still open: do your part now, then finish_card \"needs_you\". If that changed what is left, say in one or two sentences what changed; rewrite a draft the news made out of date, or say it isn't needed anymore. Don't repeat what is still the same or what was done before: the card already shows it.",
    "- A text marked (already answered by us) got its reply, from Instinct or the office: don't answer it again or redo what was done. Only see whether it changes what is open on this card.",
    "- A promise a coworker made, a refund, a payment, a complaint or a question nobody answered is not settled because time passed or the customer went quiet.",
    "- Say who has the next move with waiting_for. For the customer, LeadFlow sets a check for you; don't write to them again before they had time to answer.",
    "- A waiting reminder that no longer makes sense: put its id in drop_reminders. Keep one that is still needed; the card then stays open until it's checked.",
    // Also when their own or LeadFlow's check is up (owner-approved 2027-01-01); a reminder a person asked for always gets an answer.
    ...(input.personAsked ? [] : ["- Nothing that came in, or nothing since your last check, changes what is left: finish_card \"needs_you\" with nothing_new true. Nothing is posted and your last message stays."]),
    ...(input.owner ? [`- ${input.owner} HAS THIS CARD. It's theirs to close: don't take over what they are doing. Tick what is done, and if nothing is left say so and ask @${input.owner} whether to close it.`] : []),
    ...(input.last ? ["- THIS IS YOUR LAST LOOK FOR NOW: only your own work was new, twice in a row. You won't be woken again until the customer or a coworker does something. If you haven't already told the person who has to do what is left, on this card, tag them once with it. If you already did, use nothing_new."] : []),
    ...(input.retry ? ["- Your last try at this look was cut off partway. Something may already have gone out: check the records and the thread before each step."] : []),
  ];
}

/** For a teammate answering in the thread of an open card (owner-approved 2026-12-30, fix 2): "I handled it" closes the card in
 * the name of the person who said it. Null when the thread is not an open card's. */
export function cardThreadNote(card: CardLike & { id: number }, author: string): string | null {
  if (!card.quickAction || !cardIsOpen(card)) return null;
  const owner = personWithCard(card), open = cardSteps(card).filter((step) => !step.done);
  return [
    `THIS THREAD IS ON A CARD THAT IS STILL OPEN (id ${card.id}).${owner ? ` ${owner} has it.` : ""}${open.length ? ` Its open steps: ${open.map((step) => `${step.id} "${step.title}"`).join("; ")}.` : ""}`,
    `When ${author} says it is handled, done or not needed anymore, close it before you reply: complete_task with taskId ${card.id}, forPerson "${author}" and a short note of what they said${open.length > 1 ? " (whole_card true only when their words cover every open step)" : ""}.${owner && owner !== author ? ` ${owner} has this card, so close it only when ${owner} says so, or when ${author} says they are taking it over from ${owner}.` : ""}`,
    "If they say only part of it is done, give just those steps in items: the card stays open, and you say what is left. If you can't tell which steps they mean, ask one short question that names them.",
    "\"I handled it\" never settles money by itself (a refund, a charge, a fee, a credit): ask what was decided. A question, a plan (\"I'll call them\") or an OK for a text is not \"handled\". Never close it on your own.",
  ].join(" ");
}
