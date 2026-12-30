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
 */
import { and, asc, eq, gte, inArray, like, sql } from "drizzle-orm";
import { bookings, opsChatMessages } from "../../drizzle/schema";
import { readBoardCardState } from "../../shared/boardCardState";
import { ADDED_STEP_ID, CHANGE_PART_CHANNEL, changeFlagOf } from "../../shared/claudeCustomerTasks";
import { threadMessages } from "../leads/conversationThread";
import { leadPhoneKey, listLeadCalls } from "../leads/leadCallStore";
import { PHONE10_INDEX_HINT, samePhone10 } from "../leads/phone10";
import { cardCustomerPhone } from "./cardAdmin";
import { handoffTeammate } from "./handoffs";
import { changeMetadata, easternTime, timersFromMetadata, type AgentTimer } from "./timers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Wait until it has been quiet this long, but no longer than the second after the first new thing. */
export const LOOK_QUIET_MS = 3 * 60_000;
export const LOOK_MAX_WAIT_MS = 15 * 60_000;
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
const isAi = (row: { authorName: string; authorRole: string | null }) => row.authorRole === "agent" && Boolean(handoffTeammate(row.authorName));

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

export type CardEvent = { at: number; text: string };
type ThreadRow = { id: number; cardId: number; authorName: string; authorRole: string | null; body: string; at: number; metadata: string | null };
export type OpenCard = { id: number; quickAction: string; metadata: string | null; cardStatus: string | null };
export type LookDue = { card: OpenCard; anchorId: number; claimedAt: number; tries: number; seen: number; upTo: number; retry: boolean; by: string; events: CardEvent[] };

/** What the card's teammate has already seen: their last look, or when they first picked it up. Null while they are on it. */
export function seenOnCard(rows: ThreadRow[], now: number): { anchorId: number; by: string; seen: number; claimedAt: number; tries: number; retry: boolean } | null {
  let seen = 0, anchor: ThreadRow | null = null;
  for (const row of rows) {
    const meta = objectOf(row.metadata), work = meta.agentFollowThrough;
    if (!work) continue;
    if (work.state === "working") return null;
    // A look that was cut off saw nothing: it is tried once more from where the last finished one left off (./resumeWork).
    if (work.look && work.state === "failed") continue;
    if (!work.handoff) anchor = row;
    // Counted from when they picked it up: what came in while they worked is still new.
    seen = Math.max(seen, work.look ? num(work.look.seen) : work.handoff ? 0 : row.at, num(meta.agentLook?.seen));
  }
  if (!anchor) return null;
  const look = objectOf(anchor.metadata).agentLook ?? {};
  const tries = num(look.tries), claimedAt = num(look.at);
  if (tries > 0 && now - claimedAt < LOOK_CUT_OFF_MS) return null;
  // Tried twice without an answer: left as it is until something newer comes in.
  if (tries >= LOOK_TRIES) return { anchorId: anchor.id, by: anchor.authorName, seen: Math.max(seen, num(look.upTo)), claimedAt, tries: 0, retry: false };
  return { anchorId: anchor.id, by: anchor.authorName, seen, claimedAt, tries, retry: tries > 0 };
}

/** Quiet long enough, or waited long enough. */
export function lookIsDue(events: readonly CardEvent[], now: number): boolean {
  if (!events.length) return false;
  const at = events.map((event) => event.at);
  return now - Math.max(...at) >= LOOK_QUIET_MS || now - Math.min(...at) >= LOOK_MAX_WAIT_MS;
}

// ── The open cards a teammate already worked ────────────────────────────────────────────────────────────────────────
let memory: { fullAt: number; readAt: number; open: number[] } | null = null;
let texts = new Map<string, { stamp: string; from: CardEvent[] }>();
type BookingChange = { phone: string; at: number; text: string };
let changes: { readAt: number; list: BookingChange[] } | null = null;
/** For tests: the next check reads everything again. */
export const forgetLooks = () => { memory = null; texts = new Map(); changes = null; };

async function openWorkedCards(db: Db, now: number): Promise<OpenCard[]> {
  const before = memory, full = !before || now - before.fullAt >= HOUR_MS;
  const since = full ? now - LOOK_DAYS * DAY_MS : before!.readAt - 5 * 60_000;
  const worked = await db.select({ key: opsChatMessages.activeDedupKey }).from(opsChatMessages).where(and(
    eq(opsChatMessages.authorRole, "agent"), gte(opsChatMessages.createdAt, new Date(since)), like(opsChatMessages.activeDedupKey, "follow:%"))) as Array<{ key: string | null }>;
  const ids = Array.from(new Set([...(full ? [] : before!.open), ...worked.map((row) => Number(String(row.key).slice(7)))])).filter((id) => Number.isSafeInteger(id) && id > 0);
  const cards: OpenCard[] = [];
  for (const some of chunks(ids)) {
    const rows = await db.select({ id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus,
      threadParentId: opsChatMessages.threadParentId, channel: opsChatMessages.channel }).from(opsChatMessages).where(inArray(opsChatMessages.id, some));
    // A later portal message under a card belongs to that card, which has its own row here.
    for (const row of rows) if (!row.threadParentId && row.channel !== CHANGE_PART_CHANNEL && LOOK_AGAIN_KINDS.has(String(row.quickAction)) && cardIsOpen(row)) cards.push(row);
  }
  memory = { fullAt: full ? now : before!.fullAt, readAt: now, open: cards.map((card) => card.id) };
  return cards;
}

async function threadsOf(db: Db, cardIds: number[]): Promise<Map<number, ThreadRow[]>> {
  const out = new Map<number, ThreadRow[]>();
  for (const some of chunks(cardIds)) {
    const rows = await db.select({ id: opsChatMessages.id, cardId: opsChatMessages.threadParentId, authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole,
      body: opsChatMessages.body, createdAt: opsChatMessages.createdAt, metadata: opsChatMessages.metadata }).from(opsChatMessages)
      .where(inArray(opsChatMessages.threadParentId, some)).orderBy(asc(opsChatMessages.id));
    for (const row of rows) out.set(row.cardId, [...(out.get(row.cardId) ?? []), { ...row, at: msOf(row.createdAt) }]);
  }
  return out;
}

// ── What happened since ─────────────────────────────────────────────────────────────────────────────────────────────
const short = (text: string) => { const plain = text.replace(/\s+/g, " ").trim(); return plain.length > 300 ? `${plain.slice(0, 299)}…` : plain; };
const phoneForms = (key: string) => [`+1${key}`, key, `1${key}`];

/** The customers' own texts. A conversation is read again only when it changed since the last check. */
async function customerTexts(db: Db, phones: string[]): Promise<Map<string, CardEvent[]>> {
  const out = new Map<string, CardEvent[]>();
  for (const keys of chunks(phones, 100)) {
    const forms = keys.flatMap(phoneForms);
    const found = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} id, leadPhone, CAST(updatedAt AS CHAR) AS stamp FROM conversation_sessions
      WHERE leadPhone IN (${sql.join(forms.map((form) => sql`${form}`), sql`, `)}) AND ${samePhone10(forms)} ORDER BY id`));
    const stampOf = new Map<string, string>(), idsOf = new Map<string, number[]>();
    for (const row of found) {
      const key = leadPhoneKey(row.leadPhone);
      if (!key) continue;
      stampOf.set(key, `${stampOf.get(key) ?? ""}|${row.id}:${row.stamp}`);
      idsOf.set(key, [...(idsOf.get(key) ?? []), Number(row.id)]);
    }
    const changed = Array.from(stampOf.keys()).filter((key) => texts.get(key)?.stamp !== stampOf.get(key));
    for (const some of chunks(changed, 25)) {
      const rows = rowsOf(await db.execute(sql`SELECT id, leadPhone, messageHistory FROM conversation_sessions
        WHERE id IN (${sql.join(some.flatMap((key) => idsOf.get(key)!).map((id) => sql`${id}`), sql`, `)})`));
      for (const key of some) texts.set(key, { stamp: stampOf.get(key)!, from: threadMessages(rows.filter((row) => leadPhoneKey(row.leadPhone) === key).map((row) => row.messageHistory))
        .filter((message) => message.from === "customer").slice(-20).map((message) => ({ at: message.atMs, text: short(message.text) })) });
    }
    for (const key of keys) if (stampOf.has(key)) out.set(key, texts.get(key)?.from ?? []);
  }
  texts = new Map(Array.from(texts).filter(([key]) => phones.includes(key)));
  return out;
}

/** The newest text a person here sent each customer (LeadFlow or the phone app); AI and automatic texts are not in this list. */
async function staffTexts(db: Db, phones: string[]): Promise<Map<string, CardEvent>> {
  const out = new Map<string, CardEvent>();
  for (const keys of chunks(phones, 100)) {
    const rows = rowsOf(await db.execute(sql`SELECT phone, pausedAtMs, byName FROM instinct_conversation_pauses
      WHERE phone IN (${sql.join(keys.flatMap(phoneForms).map((form) => sql`${form}`), sql`, `)}) AND source IN ('leadflow', 'quo')`));
    for (const row of rows) {
      const key = leadPhoneKey(row.phone), at = Number(row.pausedAtMs);
      if (key && Number.isFinite(at) && at > (out.get(key)?.at ?? 0)) out.set(key, { at, text: `${String(row.byName ?? "").trim() || "Someone in the office"} texted the customer` });
    }
  }
  return out;
}

/** Booking changes by staff, the customer or the portal, with the customer's phone (read once each, then remembered). */
async function bookingChanges(db: Db, now: number): Promise<BookingChange[]> {
  const since = changes ? changes.readAt - 5 * 60_000 : now - 3 * DAY_MS;
  const rows = await db.select({ createdAt: opsChatMessages.createdAt, authorName: opsChatMessages.authorName, body: opsChatMessages.body, metadata: opsChatMessages.metadata })
    .from(opsChatMessages).where(and(eq(opsChatMessages.channel, "booking_activity"), gte(opsChatMessages.createdAt, new Date(since)))) as any[];
  const found = rows.filter((row) => !handoffTeammate(row.authorName))
    .map((row) => ({ bookingId: Number(objectOf(row.metadata).bookingId), at: msOf(row.createdAt), text: `${row.authorName} changed the booking: ${short(String(row.body ?? ""))}` }))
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
    if (phone) kept.set(`${phone}|${row.at}|${row.text}`, { phone, at: row.at, text: row.text });
  }
  changes = { readAt: now, list: Array.from(kept.values()) };
  return changes.list;
}

/** New in the card itself: a step added to it, a call result, a staff message the teammates haven't answered. */
export function eventsOnCard(card: Pick<OpenCard, "metadata">, rows: ThreadRow[], seen: number): CardEvent[] {
  const events: CardEvent[] = [];
  const items = objectOf(card.metadata).task?.items;
  for (const item of (Array.isArray(items) ? items : []) as Array<{ id?: unknown; title?: unknown; completedBy?: { name?: unknown } | null; completedAt?: unknown }>) {
    // A conflict, fee or money question on the card was answered (../instinct/changeFlags): what is left may be nothing now.
    if (changeFlagOf(item?.id) && item.completedBy && num(item.completedAt) > seen) events.push({ at: num(item.completedAt), text: `${String(item.completedBy.name ?? "Someone")} settled a step on the card: "${short(String(item.title ?? ""))}"` });
    const added = ADDED_STEP_ID.exec(String(item?.id));
    if (added && Number(added[3]) > seen) events.push({ at: Number(added[3]), text: `A step was added to the card: "${short(String(item.title ?? ""))}"` });
  }
  const lastAnswer = Math.max(0, ...rows.filter(isAi).map((row) => row.id));
  for (const row of rows) {
    if (row.at <= seen || row.authorRole === "system") continue;
    if (isAi(row)) { if (objectOf(row.metadata).agentCall) events.push({ at: row.at, text: `${row.authorName}'s call ended: ${short(row.body)}` }); }
    else if (row.id > lastAnswer && row.body.trim()) events.push({ at: row.at, text: `${row.authorName} wrote in the card's thread: "${short(row.body)}"` });
  }
  return events;
}

/** Open cards with something new since their teammate last looked, the longest waiting first. */
export async function cardsToLookAt(db: Db, now: number): Promise<LookDue[]> {
  const cards = await openWorkedCards(db, now);
  if (!cards.length) return [];
  const threads = await threadsOf(db, cards.map((card) => card.id));
  const watched = cards.flatMap((card) => {
    const seen = seenOnCard(threads.get(card.id) ?? [], now);
    return seen ? [{ card, ...seen, phone: leadPhoneKey(cardCustomerPhone(card.metadata)) }] : [];
  });
  if (!watched.length) return [];
  const phones = Array.from(new Set(watched.flatMap((entry) => (entry.phone ? [entry.phone] : []))));
  const oldest = Math.min(...watched.map((entry) => entry.seen));
  const none = { wrote: new Map<string, CardEvent[]>(), sent: new Map<string, CardEvent>(), called: [] as Awaited<ReturnType<typeof listLeadCalls>>, changed: [] as BookingChange[] };
  if (phones.length) {
    [none.wrote, none.sent, none.called, none.changed] = await Promise.all([customerTexts(db, phones), staffTexts(db, phones),
      listLeadCalls(db, { phones, sessionIds: [], sinceMs: oldest }, now), bookingChanges(db, now)]);
  }
  const { wrote, sent, called, changed } = none;
  const due: LookDue[] = [];
  for (const { card, seen, phone, anchorId, by, claimedAt, tries, retry } of watched) {
    const events = eventsOnCard(card, threads.get(card.id) ?? [], seen);
    if (phone) {
      for (const text of wrote.get(phone) ?? []) if (text.at > seen) events.push({ at: text.at, text: `The customer texted: "${text.text}"` });
      const staff = sent.get(phone);
      if (staff && staff.at > seen) events.push(staff);
      for (const call of called) {
        if (leadPhoneKey(call.leadPhone) !== phone || call.startedAtMs <= seen) continue;
        events.push({ at: call.startedAtMs + (call.durationSec ?? 0) * 1000,
          text: call.direction === "incoming" ? `The customer called (${call.outcome})` : `${call.agentName ?? "Someone in the office"} called the customer (${call.outcome})` });
      }
      for (const change of changed) if (change.phone === phone && change.at > seen) events.push({ at: change.at, text: change.text });
    }
    events.sort((a, b) => a.at - b.at);
    if (lookIsDue(events, now)) due.push({ card, anchorId, by, claimedAt, tries, retry, seen, upTo: events[events.length - 1]!.at, events });
  }
  if (!due.length) return [];
  // A booking change LeadFlow is still making stays with that flow; the look comes right after.
  const running = await (await import("../instinct/changeParts")).changesRunning(db, due.map(({ card }) => card).filter((card) => card.quickAction === "claude_customer_task"));
  return due.filter(({ card }) => !running.has(card.id)).sort((a, b) => a.events[0]!.at - b.events[0]!.at);
}

/** Takes the look: only one server gets it. */
export async function claimLook(db: Db, due: Pick<LookDue, "anchorId" | "claimedAt" | "tries" | "seen" | "upTo">, now: number): Promise<boolean> {
  return changeMetadata(db, due.anchorId, (metadata) => num(metadata.agentLook?.at) !== due.claimedAt ? null
    // What is done during the look is noted beside it (./resumeWork): kept for a second try, empty for a new look.
    : { ...metadata, agentLook: { at: now, seen: due.seen, upTo: due.upTo, tries: due.tries + 1 }, agentWork: due.tries && Array.isArray(metadata.agentWork) ? metadata.agentWork : [] });
}

/** The look is over: everything up to here was seen. */
export async function finishLook(db: Db, anchorId: number, seen: number, now: number): Promise<void> {
  await changeMetadata(db, anchorId, ({ agentWork: _noted, ...metadata }) => ({ ...metadata, agentLook: { at: now, seen, tries: 0 } }));
}

export type WaitingReminder = { messageId: number; timer: AgentTimer };
/** Reminders on this card still waiting. */
export async function waitingReminders(db: Db, cardId: number): Promise<WaitingReminder[]> {
  const rows = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.threadParentId, cardId), like(opsChatMessages.metadata, "%\"agentTimers\"%"))) as Array<{ id: number; metadata: string | null }>;
  return (Array.isArray(rows) ? rows : []).flatMap((row) => timersFromMetadata(row.metadata).filter((timer) => timer.status === "waiting").map((timer) => ({ messageId: row.id, timer })));
}

export type LookNoteInput = { teammate: string; events: readonly CardEvent[]; retry?: boolean; owner: string | null; reminders: readonly WaitingReminder[]; steps: readonly CardStep[];
  /** Their own reminder on the card is up: what it says (./timers timerWakeNote). */
  reminder?: string };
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
export function lookRules(input: Pick<LookNoteInput, "owner" | "retry" | "reminder">): string[] {
  return [
    "COMING BACK TO A CARD:",
    "- Read what happened since: the thread, the customer's texts and calls, the bookings. Work out what this card is still about and what is already settled, by anyone: you, Instinct, a coworker by text or by phone, or the customer who changed their mind.",
    "- Never do anything twice. Don't text, call, book or change what is already done; check the records first.",
    "- A step that is done, by anyone, goes in done_items. Never tick a step you can't see is done.",
    "- Everything settled: finish_card \"handled\", so the card closes. Say who or what settled it.",
    "- Something still open: do your part now, then finish_card \"needs_you\" and say only what is still left, as it stands now. Your message replaces what you said before: rewrite a draft the news made out of date, or say it isn't needed anymore.",
    "- A promise a coworker made, a refund, a payment, a complaint or a question nobody answered is not settled because time passed or the customer went quiet.",
    "- A waiting reminder that no longer makes sense: put its id in drop_reminders. Keep one that is still needed; the card then stays open until it's checked.",
    ...(input.reminder ? [] : ["- What came in has nothing to do with this card, or changes nothing on it: finish_card \"needs_you\" with nothing_new true. Then nothing is posted."]),
    ...(input.owner ? [`- ${input.owner} HAS THIS CARD. It's theirs to close: don't take over what they are doing. Tick what is done, and if nothing is left say so and ask @${input.owner} whether to close it.`] : []),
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
    `When ${author} says it is handled, done or not needed anymore, close it before you reply: complete_task with taskId ${card.id}, forPerson "${author}" and a short note of what they said.${owner && owner !== author ? ` ${owner} has this card, so close it only when ${owner} says so, or when ${author} says they are taking it over from ${owner}.` : ""}`,
    "If they say only part of it is done, don't close it: say what is still open. A question, a plan (\"I'll call them\") or an OK for a text is not \"handled\". Never close it on your own.",
  ].join(" ");
}
