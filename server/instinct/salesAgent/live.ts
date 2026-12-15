/**
 * The new salesperson on real texts (owner-approved 2026-12-15). Wiring only: the salesperson itself (./agent, ./tools,
 * ./booking, ./memory, ./policy) is the frozen version compared on staging, unchanged.
 *
 * Who answers a customer's text (decided once per text, inside the existing text service, so only one AI ever writes,
 * books or sends for it):
 *  - the new salesperson, only when ALL hold: its Settings switch is ON (OFF by default; a failed read = OFF), the AI is
 *    not paused for this customer (the existing check, made before any AI runs), and the number is a NEW customer: no
 *    LeadFlow booking, no imported Launch27 / LeadFlow visit, no customer portal account, and not a team member. Bookings
 *    the salesperson itself made in this conversation still count as new while no card is saved on them;
 *  - the existing AI otherwise, unchanged. Any read failure here also means the existing AI.
 * Everything around the reply is the existing text service, unchanged: the claim, the line check, the staff task store,
 * the Quo send, failure tasks, the holding text, the staff pause and takeover (a staff text or "Pause AI" while it writes
 * stops the reply, and a paused customer is never booked).
 *
 * Its memory (verified prices, bookings, earlier texts) is kept by LeadFlow in one hidden ops_chat_messages row per
 * conversation, the same way the existing quote state is kept (no database change). Texts it did not answer itself (staff
 * texts during a pause, the holding text, texts before the switch was turned on) are added to its memory before it answers.
 */
import { createHash } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, cleanerProfiles, customerPortalAccounts, leadflowJobs, opsChatMessages } from "../../../drizzle/schema";
import type { CustomerReplyPlan } from "../../../shared/claudeCustomerTasks";
import { extractUSDigits, normalizePhone } from "../../utils/phone";
import type { ClaudeCustomerReplyInput, ClaudeCustomerSmsGenerationBinding } from "../claudeCustomerSmsGeneration";
import { createSalesAgentClient, runSalesAgentTurn, type SalesAgentClient, type SalesAgentMessage, type SalesAgentReply } from "./agent";
import { createSalesAgentBooker, type SalesAgentBooker, type SalesAgentBooking } from "./booking";
import { bookingKey, emptyMemory, type SalesAgentMemory } from "./memory";
import { databaseSalesAgentReaders } from "./readers";
import type { SalesAgentReaders } from "./tools";

type Db = NonNullable<Awaited<ReturnType<typeof import("../../db").getDb>>>;

/** Settings switch (app_settings): OFF unless staff turn it on. */
export const SALES_AGENT_SWITCH_SETTING = "instinctSalesAgentNewCustomers";
export const SALES_AGENT_MEMORY_ACTION = "sales_agent_memory";
export const SALES_AGENT_MEMORY_CHANNEL = "instinct_sms";
const MEMORY_BODY = "Private sales agent memory";
/** How long a text waits for the same conversation's previous text to finish (the reply itself has 120 s in all). */
export const SALES_AGENT_LOCK_WAIT_MS = 60_000;

const rowsOf = (result: unknown): Record<string, any>[] => { const value = (result as any)?.[0]; return Array.isArray(value) ? value : []; };

/** On only when staff turned it on. A failed read: off (the existing AI answers). */
export async function salesAgentSwitchOn(read?: (key: string, fallback: string) => Promise<string>): Promise<boolean> {
  try {
    const value = await (read ?? (await import("../../settingsRouter")).getSetting)(SALES_AGENT_SWITCH_SETTING, "false");
    return value.trim() === "true";
  } catch { return false; }
}

// ── Who is a new customer ────────────────────────────────────────────────────────────────────────────────────────────
// The same rule as smsQuoteBooking's private `replaceable` (an earlier booking from the same conversation may be replaced
// only while no card is saved); a test checks that rule there has not changed.
const CLOSED = new Set(["cancelled", "expired"]);
const NO_CARD = new Set(["not_started", "setup_pending", "failed"]);
/** Website checkouts that were never finished do not make someone a customer (as readReturningCustomer). */
const NOT_A_BOOKING = new Set(["pending_payment", "expired"]);
type BookingRow = { id: number; status: string; bookedByAgentName: string | null; paymentStatus: string };
type ProfileRow = { bookingId: number; paymentStatus: string; stripePaymentMethodId: string | null; authorizedAt: number | null; capturedAt: number | null };
export function untouchedOwnBooking(booking: BookingRow, profile: ProfileRow | undefined, agentName: string): boolean {
  return booking.status === "needs_attention" && booking.bookedByAgentName === agentName
    && NO_CARD.has(booking.paymentStatus) && !!profile && NO_CARD.has(profile.paymentStatus) && !profile.stripePaymentMethodId && !profile.authorizedAt && !profile.capturedAt;
}

export type CustomerKind = { isNew: true } | { isNew: false; reason: "team_member" | "portal_account" | "booking" | "visit" | "unreadable" };
/** Read-only. `ownBookingIds`: bookings the salesperson made in this conversation (from its memory). */
export async function readCustomerKind(db: Db, phone: string, ownBookingIds: number[]): Promise<CustomerKind> {
  try {
    const normalized = normalizePhone(phone);
    const digits = extractUSDigits(phone);
    if (!normalized || !digits) return { isNew: false, reason: "unreadable" };
    const [team, accounts, bookingRows, jobRows] = await Promise.all([
      db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(sql`RIGHT(REGEXP_REPLACE(${cleanerProfiles.phone}, '[^0-9]', ''), 10) = ${digits}`).limit(1),
      db.select({ id: customerPortalAccounts.id }).from(customerPortalAccounts).where(eq(customerPortalAccounts.customerPhone, normalized)).limit(1),
      db.select({ id: bookings.id, status: bookings.status, bookedByAgentName: bookings.bookedByAgentName, paymentStatus: bookings.paymentStatus })
        .from(bookings).where(eq(bookings.customerPhone, normalized)),
      db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId }).from(leadflowJobs)
        .where(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${digits}`),
    ]);
    if (team.length) return { isNew: false, reason: "team_member" };
    if (accounts.length) return { isNew: false, reason: "portal_account" };
    const own = new Set(ownBookingIds);
    const ownRows = (bookingRows as BookingRow[]).filter(row => own.has(row.id));
    const profiles = ownRows.length ? await db.select({ bookingId: bookingPaymentProfiles.bookingId, paymentStatus: bookingPaymentProfiles.paymentStatus,
      stripePaymentMethodId: bookingPaymentProfiles.stripePaymentMethodId, authorizedAt: bookingPaymentProfiles.authorizedAt, capturedAt: bookingPaymentProfiles.capturedAt })
      .from(bookingPaymentProfiles).where(inArray(bookingPaymentProfiles.bookingId, ownRows.map(row => row.id))) as ProfileRow[] : [];
    const { INSTINCT_BOOKING_AGENT_NAME } = await import("../smsQuoteBooking");
    // Its own bookings are left out while cancelled / replaced, or untouched (no card saved).
    const ignored = new Set(ownRows.filter(row => CLOSED.has(row.status)
      || untouchedOwnBooking(row, profiles.find(profile => profile.bookingId === row.id), INSTINCT_BOOKING_AGENT_NAME)).map(row => row.id));
    if ((bookingRows as BookingRow[]).some(row => !ignored.has(row.id) && (own.has(row.id) || !NOT_A_BOOKING.has(row.status)))) return { isNew: false, reason: "booking" };
    if (jobRows.some(row => row.bookingId === null || !ignored.has(row.bookingId))) return { isNew: false, reason: "visit" };
    return { isNew: true };
  } catch { return { isNew: false, reason: "unreadable" }; }
}

// ── Memory (hidden row, the existing quote-state pattern) ────────────────────────────────────────────────────────────
export type SalesAgentIdentity = { sessionId: number; customerPhone: string; receivingPhoneNumberId: string };
export interface StoredSalesAgentMemory { id: number | null; revision: number; historyLength: number; memory: SalesAgentMemory }
export const salesAgentMemoryKey = (identity: SalesAgentIdentity) =>
  `sales-agent:v1:${createHash("sha256").update(JSON.stringify(["openphone", identity.sessionId, identity.customerPhone, identity.receivingPhoneNumberId])).digest("hex")}`;

function parseStored(row: Record<string, any>): StoredSalesAgentMemory {
  const envelope = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
  const memory = envelope?.memory;
  if (envelope?.kind !== "sales-agent-memory" || envelope.version !== 1 || !Number.isSafeInteger(envelope.revision) || !Number.isSafeInteger(envelope.historyLength)
    || !memory || !["turns", "quotes", "actions", "lookups", "details", "otherVerifiedCents"].every(field => Array.isArray(memory[field]))) {
    throw new Error("SALES_AGENT_MEMORY_UNREADABLE");
  }
  return { id: Number(row.id), revision: envelope.revision, historyLength: envelope.historyLength, memory };
}

/** This conversation's memory, or an empty one. Throws when the row exists but can't be read (never silently forgotten). */
export async function readSalesAgentMemory(db: Db, identity: SalesAgentIdentity): Promise<StoredSalesAgentMemory> {
  const found = rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE activeDedupKey = ${salesAgentMemoryKey(identity)}
    AND quickAction = ${SALES_AGENT_MEMORY_ACTION} AND channel = ${SALES_AGENT_MEMORY_CHANNEL}`));
  return found.length ? parseStored(found[0]) : { id: null, revision: 0, historyLength: 0, memory: emptyMemory() };
}

/** Saves the memory (revision + 1). If someone else saved in between (only when a wait for the lock ran out), this save
 * still wins, but keeps every booking the other one recorded, so a booking is never forgotten. */
export async function saveSalesAgentMemory(db: Db, identity: SalesAgentIdentity, expectedRevision: number, historyLength: number,
  memory: SalesAgentMemory, nowMs = Date.now()): Promise<number> {
  const key = salesAgentMemoryKey(identity);
  return db.transaction(async tx => {
    const found = rowsOf(await tx.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE activeDedupKey = ${key}
      AND quickAction = ${SALES_AGENT_MEMORY_ACTION} AND channel = ${SALES_AGENT_MEMORY_CHANNEL} FOR UPDATE`));
    let current: StoredSalesAgentMemory | null = null;
    if (found.length) { try { current = parseStored(found[0]); } catch { current = null; } }
    let saved = memory;
    if (current && current.revision !== expectedRevision) {
      console.warn(`[SalesAgent] memory for session ${identity.sessionId} changed meanwhile (revision ${current.revision}, expected ${expectedRevision}); bookings kept`);
      const known = new Set(memory.actions.flatMap(action => action.booking ? [action.booking.bookingId] : []));
      const missing = current.memory.actions.filter(action => action.booking && !known.has(action.booking.bookingId));
      saved = { ...memory, actions: [...missing, ...memory.actions] };
    }
    const revision = (current?.revision ?? expectedRevision) + 1;
    const metadata = JSON.stringify({ kind: "sales-agent-memory", version: 1, revision, historyLength, memory: saved });
    if (found.length) {
      await tx.execute(sql`UPDATE ops_chat_messages SET metadata = ${metadata}, lastActivityAt = ${nowMs} WHERE id = ${Number(found[0].id)}`);
    } else {
      await tx.insert(opsChatMessages).values({ channel: SALES_AGENT_MEMORY_CHANNEL, quickAction: SALES_AGENT_MEMORY_ACTION, authorName: "Instinct",
        authorRole: "system", body: MEMORY_BODY, sessionId: identity.sessionId, activeDedupKey: key, cardStatus: "active", lastActivityAt: nowMs, metadata });
    }
    return revision;
  });
}

// ── The conversation as the salesperson reads it ─────────────────────────────────────────────────────────────────────
const CUSTOMER_ROLES = new Set(["user", "customer"]);
const OUR_ROLES = new Set(["assistant", "agent", "office", "admin", "staff"]);
/** The saved conversation (already checked by the text service) as customer / our texts, oldest first. */
export function salesHistory(conversation: unknown): SalesAgentMessage[] {
  if (!Array.isArray(conversation)) return [];
  const history: SalesAgentMessage[] = [];
  for (const turn of conversation as Array<Record<string, unknown> | null>) {
    const role = typeof turn?.role === "string" ? turn.role : "";
    const text = typeof turn?.content === "string" ? turn.content.trim() : "";
    if (!text) continue;
    if (CUSTOMER_ROLES.has(role)) history.push({ from: "customer", text });
    else if (OUR_ROLES.has(role)) history.push({ from: "agent", text });
  }
  return history;
}

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
/** Adds the texts after `historyLength` that the salesperson did not answer itself (all but the text being answered). */
export function withUnseenTexts(stored: SalesAgentMemory, history: SalesAgentMessage[], historyLength: number): SalesAgentMemory {
  const memory: SalesAgentMemory = structuredClone(stored);
  const firstCustomer = history.findIndex(message => message.from === "customer");
  // First text it answers: everything from the customer's first text on (earlier texts are our opening, read by the agent).
  const start = memory.turns.length === 0 && historyLength === 0 ? (firstCustomer < 0 ? history.length : firstCustomer) : Math.min(historyLength, history.length);
  const unseen = history.slice(start, -1);
  const last = memory.turns[memory.turns.length - 1];
  if (last?.reply && unseen[0]?.from === "agent" && same(unseen[0].text, last.reply)) unseen.shift();   // its own reply, as sent
  for (const message of unseen) {
    if (message.from === "customer") {
      memory.turns.push({ text: memory.turns.length + 1, customer: message.text, reply: null, intent: null, exchange: [] });
      continue;
    }
    const turn = memory.turns[memory.turns.length - 1];
    if (!turn) continue;
    const note = `[LeadFlow note: our team texted the customer:] ${message.text}`;
    turn.reply = turn.reply ? `${turn.reply}\n\n${note}` : note;
  }
  return memory;
}

// ── One conversation at a time (production runs one server) ──────────────────────────────────────────────────────────
const locks = new Map<string, Promise<void>>();
/** Waits (at most `maxWaitMs`) for the same conversation's previous text to finish. Returns the release function. */
export async function acquireSalesAgentLock(key: string, signal?: AbortSignal, maxWaitMs = SALES_AGENT_LOCK_WAIT_MS): Promise<() => void> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => mine);
  locks.set(key, tail);
  const done = () => { release(); if (locks.get(key) === tail) locks.delete(key); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([previous, new Promise<void>(resolve => { timer = setTimeout(resolve, maxWaitMs); }),
      new Promise<void>((_, reject) => { onAbort = () => reject(new Error("CANCELLED")); if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true }); })]);
  } catch (error) { done(); throw error; }
  finally { if (timer) clearTimeout(timer); if (onAbort) signal?.removeEventListener("abort", onAbort); }
  return done;
}

// ── Per text ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface LiveSalesAgentDeps {
  switchOn?: () => Promise<boolean>;
  customerKind?: (phone: string, ownBookingIds: number[]) => Promise<CustomerKind>;
  client?: () => SalesAgentClient | null;
  readers?: (phone: string, sessionId: number) => SalesAgentReaders;
  /** Booking allowed for this number (default: the existing text-booking switch "instinctBooksNewCustomers" and not paused). */
  bookingAllowed?: (phone: string) => Promise<boolean>;
  booker?: (phone: string, allowed: (phone: string) => Promise<boolean>) => SalesAgentBooker;
  readMemory?: (identity: SalesAgentIdentity) => Promise<StoredSalesAgentMemory>;
  saveMemory?: (identity: SalesAgentIdentity, expectedRevision: number, historyLength: number, memory: SalesAgentMemory) => Promise<number>;
  runTurn?: typeof runSalesAgentTurn;
  nowMs?: () => number;
  lockWaitMs?: number;
}
type ReplyGenerator = (input: ClaudeCustomerReplyInput) => Promise<CustomerReplyPlan>;

/** Created once per incoming text by the text service. `choose` decides who answers; `finish` runs after the send. */
export function createLiveSalesAgent(db: Db, deps: LiveSalesAgentDeps = {}) {
  const readMemory = deps.readMemory ?? (identity => readSalesAgentMemory(db, identity));
  const saveMemory = deps.saveMemory ?? ((identity, expected, length, memory) => saveSalesAgentMemory(db, identity, expected, length, memory));
  let turn: { identity: SalesAgentIdentity; release: () => void; revision: number; textNo: number; replyRecorded: boolean; historyLength: number } | null = null;

  /** Releases the conversation (always) and, when the reply was not sent, marks it unsent in the memory. Never throws. */
  async function finish(outcome: string | undefined): Promise<void> {
    const current = turn;
    turn = null;
    if (!current) return;
    try {
      if (current.replyRecorded && outcome !== "accepted" && outcome !== "uncertain") {
        const stored = await readMemory(current.identity);
        const recorded = stored.memory.turns.find(t => t.text === current.textNo);
        if (recorded?.reply) {
          recorded.reply = null;
          await saveMemory(current.identity, stored.revision, stored.historyLength, stored.memory);
        }
      }
    } catch (error) { console.error("[SalesAgent] memory not updated after an unsent reply:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
    finally { current.release(); }
  }

  /** Decides once for this text. Returns the salesperson's reply generator, or null for the existing AI. */
  async function choose(binding: ClaudeCustomerSmsGenerationBinding, signal?: AbortSignal): Promise<ReplyGenerator | null> {
    if (turn) return null;
    try { if (!await (deps.switchOn ?? (() => salesAgentSwitchOn()))()) return null; } catch { return null; }
    const client = (deps.client ?? (() => process.env.ANTHROPIC_API_KEY?.trim() ? createSalesAgentClient(process.env.ANTHROPIC_API_KEY.trim()) : null))();
    if (!client) { console.warn("[SalesAgent] switch is on but no Claude key is set; the existing AI answers"); return null; }
    const identity: SalesAgentIdentity = { sessionId: binding.sessionId, customerPhone: binding.fromPhone, receivingPhoneNumberId: binding.receivingPhoneNumberId };
    const release = await acquireSalesAgentLock(salesAgentMemoryKey(identity), signal, deps.lockWaitMs);
    let stored: StoredSalesAgentMemory;
    try {
      try { stored = await readMemory(identity); }
      catch (error) {
        // A memory row it can't read: the existing AI answers (never a salesperson without its booking record).
        console.error(`[SalesAgent] memory unreadable for session ${binding.sessionId}; the existing AI answers:`, error instanceof Error ? error.message.slice(0, 120) : "unknown");
        release(); return null;
      }
      const own = stored.memory.actions.flatMap(action => action.booking ? [action.booking.bookingId] : []);
      const kind = await (deps.customerKind ?? ((phone, ids) => readCustomerKind(db, phone, ids)))(binding.fromPhone, own);
      if (!kind.isNew) { release(); return null; }
    } catch { release(); return null; }
    turn = { identity, release, revision: stored.revision, textNo: 0, replyRecorded: false, historyLength: stored.historyLength };
    console.log(`[SalesAgent] the new salesperson answers session ${binding.sessionId} (new customer)`);
    return input => answer(input, binding, client, stored, signal);
  }

  async function answer(input: ClaudeCustomerReplyInput, binding: ClaudeCustomerSmsGenerationBinding, client: SalesAgentClient,
    stored: StoredSalesAgentMemory, signal?: AbortSignal): Promise<CustomerReplyPlan> {
    const current = turn!;
    const history = salesHistory(input.context.originalConversation);
    const memory = withUnseenTexts(stored.memory, history, stored.historyLength);
    const textNo = memory.turns.length + 1;
    current.textNo = textNo;
    // Booking: the existing text-booking switch, never while paused, and never once this reply was given up (timeout).
    const allowed = async (phone: string) => {
      if (signal?.aborted) return false;
      if (deps.bookingAllowed) return deps.bookingAllowed(phone);
      const { INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING } = await import("../smsQuoteBooking");
      if ((await (await import("../../settingsRouter")).getSetting(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING, "true")).trim() === "false") return false;
      return !await (await import("../conversationPause")).isInstinctPausedSafely(db, phone);
    };
    const booker = (deps.booker ?? ((phone, ok) => createSalesAgentBooker(db, phone, { allowed: ok })))(binding.fromPhone, allowed);
    const made: Array<SalesAgentBooking & { key: string }> = [];
    const book: SalesAgentBooker = async (raw, earlier) => {
      const outcome = await booker(raw, earlier);
      if (outcome.booked) made.push({ ...outcome.booking, key: bookingKey(raw) });
      return outcome;
    };
    const save = async (next: SalesAgentMemory, replyRecorded: boolean) => {
      current.revision = await saveMemory(current.identity, current.revision, history.length, next);
      current.replyRecorded = replyRecorded;
    };
    let reply: SalesAgentReply;
    try {
      reply = await (deps.runTurn ?? runSalesAgentTurn)({ client, history, memory, customerName: binding.customerName, effort: "medium",
        context: { nowMs: (deps.nowMs ?? Date.now)(), readers: (deps.readers ?? ((phone, sessionId) => databaseSalesAgentReaders(db, phone, sessionId)))(binding.fromPhone, binding.sessionId), book } });
    } catch (error) {
      // The text stays in its memory (unanswered) with any booking made, so nothing is booked twice. The existing holding
      // text and staff task follow.
      const failed = structuredClone(memory);
      failed.turns.push({ text: textNo, customer: binding.inboundText, reply: null, intent: null, exchange: [] });
      for (const booking of made) failed.actions.push({ kind: "booking_request", key: booking.key, text: textNo, status: "recorded",
        summary: `booking ${booking.publicBookingNumber}`, replacesText: null, booking: { bookingId: booking.bookingId, publicBookingNumber: booking.publicBookingNumber, token: booking.token } });
      try { await save(failed, false); } catch (saveError) { console.error("[SalesAgent] memory not saved:", saveError instanceof Error ? saveError.message.slice(0, 200) : "unknown"); }
      if (signal?.aborted) throw error;
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 50) : "error";
      throw new Error(made.length ? `SALES_AGENT_FAILED_AFTER_BOOKING ${made.map(booking => booking.publicBookingNumber).join(", ")}` : `SALES_AGENT_ERROR ${detail}`);
    }
    const sendable = reply.outcome === "reply" && !signal?.aborted;
    const next = structuredClone(reply.memory);
    if (!sendable) { const last = next.turns.find(t => t.text === textNo); if (last) last.reply = null; }
    await save(next, sendable);
    if (signal?.aborted) throw new Error("CANCELLED");
    if (reply.outcome === "held") {
      console.warn(`[SalesAgent] reply held for session ${binding.sessionId}: ${reply.problems.join("; ").slice(0, 200)}`);
      throw new Error(made.length ? `SALES_AGENT_FAILED_AFTER_BOOKING ${made.map(booking => booking.publicBookingNumber).join(", ")}` : "SALES_AGENT_HELD");
    }
    // A request it could not book (switch off, a detail the booking steps refused, an error): staff book it.
    const notBooked = next.actions.filter(action => action.text === textNo && action.kind === "booking_request" && action.status === "recorded" && !action.booking);
    const reasons = reply.steps.flatMap(step => step.kind === "tool_call" && step.detail.tool === "prepare_booking"
      && typeof (step.detail.output as Record<string, unknown> | undefined)?.notBooked === "string" ? [String((step.detail.output as Record<string, unknown>).notBooked)] : []);
    const task: CustomerReplyPlan["task"] = notBooked.length ? {
      title: "Book the customer's cleaning (the AI salesperson couldn't book it)",
      items: notBooked.map(action => ({
        title: `Book this request and text the customer the booking confirmation with the card link: ${action.summary}.${reasons.length ? ` Not booked automatically: ${reasons[reasons.length - 1].slice(0, 200)}` : ""}`,
        evidenceQuote: binding.inboundText })),
    } : null;
    console.log(`[SalesAgent] session ${binding.sessionId}: reply ready${reply.booking ? `, booked ${reply.booking.publicBookingNumber}` : ""}${task ? ", staff task for a request it couldn't book" : ""}`);
    return { replyText: reply.text, task };
  }

  return { choose, finish };
}

/** For tests: clears the locks. */
export const resetSalesAgentLocksForTests = () => locks.clear();
