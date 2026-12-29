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
 * Test phones only (owner-approved 2026-12-15): while any numbers are listed in Settings, the salesperson answers only
 * those numbers (same rules as above); everyone else stays with the existing AI. An empty list: every new customer.
 *
 * Several texts (owner-approved 2026-12-15): its reply may be up to 3 short texts (./texts). The first goes through the
 * text service as before; the others follow about 2 s apart once it was accepted (./moreTexts), each only while the
 * conversation is unchanged. A booking confirmation is always one text. One timing line per text ([SalesAgent][Timing])
 * shows where the time went, from the customer's text to the last text accepted by Quo.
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
import { recordAiUsage, salespersonSteps } from "../../aiUsage";
import { createSalesAgentClient, runSalesAgentTurn, SALES_AGENT_MODEL, type SalesAgentClient, type SalesAgentMessage, type SalesAgentReply } from "./agent";
import { createSalesAgentBooker, type SalesAgentBooker, type SalesAgentBooking } from "./booking";
import { bookingKey, emptyMemory, type SalesAgentMemory } from "./memory";
import { databaseSalesAgentReaders } from "./readers";
import { databaseMoreTextsDeps, sendMoreTexts, type MoreTextsDeps, type MoreTextsTarget } from "./moreTexts";
import { splitTexts } from "./texts";
import type { SalesAgentReaders } from "./tools";

type Db = NonNullable<Awaited<ReturnType<typeof import("../../db").getDb>>>;

/** Settings switch (app_settings): OFF unless staff turn it on. */
export const SALES_AGENT_SWITCH_SETTING = "instinctSalesAgentNewCustomers";
export const SALES_AGENT_MEMORY_ACTION = "sales_agent_memory";
export const SALES_AGENT_MEMORY_CHANNEL = "instinct_sms";
const MEMORY_BODY = "Private sales agent memory";
/** Test phones (owner-approved 2026-12-15): while any are listed, the salesperson answers only these numbers. */
export const SALES_AGENT_TEST_PHONES_SETTING = "instinctSalesAgentTestPhones";
/** "(215) 555-0101, +1 215 555 0102" → 10-digit keys (the same reading as the lead follow-up test numbers). */
export function parseSalesAgentTestPhones(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return Array.from(new Set(value.split(/[,;\n]/).map(part => part.replace(/\D/g, "").slice(-10)).filter(digits => digits.length === 10))).slice(0, 20);
}
/** The listed test numbers ([] = everyone), or null when the setting can't be read (then the existing AI answers). */
export async function salesAgentTestPhones(read?: (key: string, fallback: string) => Promise<string>): Promise<string[] | null> {
  try { return parseSalesAgentTestPhones(await (read ?? (await import("../../settingsRouter")).getSetting)(SALES_AGENT_TEST_PHONES_SETTING, "")); }
  catch { return null; }
}

/** Which model writes the salesperson's replies (owner-approved 2026-12-25, to try Opus for bookings): "opus" = Opus 5.6;
 * anything else, or a failed read, = the usual model (SALES_AGENT_MODEL, Sonnet 5.6). Only the salesperson reads it. */
export const SALES_AGENT_MODEL_SETTING = "instinctSalesAgentModel";
export const SALES_AGENT_OPUS_MODEL = "claude-opus-5-6";
export async function salesAgentModel(read?: (key: string, fallback: string) => Promise<string>): Promise<string> {
  try {
    const value = await (read ?? (await import("../../settingsRouter")).getSetting)(SALES_AGENT_MODEL_SETTING, "sonnet");
    return value.trim() === "opus" ? SALES_AGENT_OPUS_MODEL : SALES_AGENT_MODEL;
  } catch { return SALES_AGENT_MODEL; }
}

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
  // Its own reply, as sent (one text, or each of its texts in order).
  if (last?.reply) for (const part of splitTexts(last.reply)) { if (unseen[0]?.from === "agent" && same(unseen[0].text, part)) unseen.shift(); else break; }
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
  /** Test numbers ([] = everyone; null = unreadable). Default: the Settings list. */
  testPhones?: () => Promise<string[] | null>;
  /** The model for this reply. Default: the Settings choice (salesAgentModel). */
  model?: () => Promise<string>;
  /** Sending and saving the 2nd and 3rd texts. Default: LeadFlow's database and sendSms. */
  moreTexts?: MoreTextsDeps;
}
type ReplyGenerator = (input: ClaudeCustomerReplyInput) => Promise<CustomerReplyPlan>;
/** Times (ms since epoch) and durations (ms) for the timing line. */
interface Timing {
  customerTextAt: number; receivedAt: number; chooseAt: number; lockMs: number; memoryMs: number | null; customerCheckMs: number | null;
  aiMs: number | null; modelMs: number[]; tools: Array<{ tool: string; ms: number }>; rewrite: boolean; memorySaveMs: number | null;
  replyReadyAt: number | null; firstAcceptedAt: number | null;
}

/** Created once per incoming text by the text service. `choose` decides who answers; `finish` runs after the send. */
export function createLiveSalesAgent(db: Db, deps: LiveSalesAgentDeps = {}) {
  const readMemory = deps.readMemory ?? (identity => readSalesAgentMemory(db, identity));
  const saveMemory = deps.saveMemory ?? ((identity, expected, length, memory) => saveSalesAgentMemory(db, identity, expected, length, memory));
  const clock = deps.nowMs ?? Date.now;
  const switchOn = deps.switchOn ?? (() => salesAgentSwitchOn());
  let turn: { identity: SalesAgentIdentity; release: () => void; revision: number; textNo: number; replyRecorded: boolean; historyLength: number;
    target: MoreTextsTarget; moreTexts: string[]; timing: Timing } | null = null;

  /** Releases the conversation (always) and, when the reply was not sent, marks it unsent in the memory. Never throws.
   * Its 2nd and 3rd texts go out in the background (the text service, and Command Chat's refresh, don't wait for them);
   * the conversation stays held until they are done, so the customer's next text is answered after them. */
  let background: Promise<void> = Promise.resolve();
  async function finish(outcome: string | undefined): Promise<void> {
    const current = turn;
    turn = null;
    if (!current) return;
    current.timing.firstAcceptedAt = clock();
    if (outcome === "accepted" && current.moreTexts.length) {
      background = (async () => {
        let more: Awaited<ReturnType<typeof sendRest>> | null = null;
        try { more = await sendRest(current); }
        catch (error) { console.error("[SalesAgent] further texts not sent:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
        try {
          // Fewer texts went out than it wrote: its memory keeps only what the customer actually got.
          if (!more || more.sent.length < current.moreTexts.length) {
            const stored = await readMemory(current.identity);
            const recorded = stored.memory.turns.find(t => t.text === current.textNo);
            if (recorded?.reply) {
              recorded.reply = splitTexts(recorded.reply).slice(0, 1 + (more?.sent.length ?? 0)).join("\n---\n");
              await saveMemory(current.identity, stored.revision, stored.historyLength, stored.memory);
            }
          }
        } catch (error) { console.error("[SalesAgent] memory not updated after unsent texts:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
        try { logTiming(current, outcome, more); } catch { /* the timing line never changes anything */ }
        current.release();
      })();
      return;
    }
    try { logTiming(current, outcome, null); } catch { /* the timing line never changes anything */ }
    try {
      // Uncertain first text: the others were never sent, so its memory keeps only the first.
      if (current.replyRecorded && outcome === "uncertain" && current.moreTexts.length) {
        const stored = await readMemory(current.identity);
        const recorded = stored.memory.turns.find(t => t.text === current.textNo);
        if (recorded?.reply) {
          recorded.reply = splitTexts(recorded.reply)[0] ?? null;
          await saveMemory(current.identity, stored.revision, stored.historyLength, stored.memory);
        }
      }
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

  /** The 2nd and 3rd texts, once the first was accepted (./moreTexts). */
  async function sendRest(current: NonNullable<typeof turn>) {
    const moreDeps = deps.moreTexts ?? databaseMoreTextsDeps(db, switchOn);
    const firstId = await moreDeps.firstTextId(current.target);
    if (!firstId) return { sent: [], stopped: "FIRST_TEXT_NOT_RECORDED", firstId };
    const result = await sendMoreTexts(current.moreTexts, current.target, firstId, moreDeps);
    if (result.stopped) console.log(`[SalesAgent] session ${current.target.sessionId}: ${current.moreTexts.length - result.sent.length} further text(s) not sent (${result.stopped})`);
    return { ...result, firstId };
  }

  /** One line per text: where the time went, from the customer's text (Quo) to the last text Quo accepted. Ids only, no content. */
  function logTiming(current: NonNullable<typeof turn>, outcome: string | undefined, more: { sent: Array<{ messageId: string; sendMs: number }>; stopped: string | null; firstId: string | null } | null) {
    const t = current.timing;
    const since = (from: number | null, to: number | null) => from != null && to != null ? Math.max(0, Math.round(to - from)) : null;
    const end = clock();
    console.log(`[SalesAgent][Timing] ${JSON.stringify({
      session: current.target.sessionId, text: current.textNo, outcome: outcome ?? "error",
      quoToLeadFlowMs: since(t.customerTextAt, t.receivedAt),
      leadFlowToSalespersonMs: since(t.receivedAt, t.chooseAt),
      waitForPreviousTextMs: t.lockMs, memoryReadMs: t.memoryMs, customerCheckMs: t.customerCheckMs,
      aiMs: t.aiMs, aiCalls: t.modelMs, tools: t.tools, rewrite: t.rewrite, memorySaveMs: t.memorySaveMs,
      replyToFirstTextAcceptedMs: since(t.replyReadyAt, t.firstAcceptedAt),
      firstTextAcceptedAfterMs: since(t.receivedAt, t.firstAcceptedAt),
      texts: 1 + (more?.sent.length ?? 0), written: 1 + current.moreTexts.length,
      firstTextId: more?.firstId ?? null, moreTexts: more?.sent ?? [], stopped: more?.stopped ?? null,
      totalMs: since(t.receivedAt, end),
    })}`);
  }

  /** Decides once for this text. Returns the salesperson's reply generator, or null for the existing AI. */
  async function choose(binding: ClaudeCustomerSmsGenerationBinding, signal?: AbortSignal): Promise<ReplyGenerator | null> {
    if (turn) return null;
    const chooseAt = clock();
    try { if (!await switchOn()) return null; } catch { return null; }
    // Test phones only: while numbers are listed, everyone else stays with the existing AI (also when the list can't be read).
    const testPhones = await (deps.testPhones ?? (() => salesAgentTestPhones()))().catch(() => null);
    if (testPhones === null) { console.warn("[SalesAgent] test numbers unreadable; the existing AI answers"); return null; }
    if (testPhones.length && !testPhones.includes(extractUSDigits(binding.fromPhone) ?? "")) return null;
    const client = (deps.client ?? (() => process.env.ANTHROPIC_API_KEY?.trim() ? createSalesAgentClient(process.env.ANTHROPIC_API_KEY.trim()) : null))();
    if (!client) { console.warn("[SalesAgent] switch is on but no Claude key is set; the existing AI answers"); return null; }
    const identity: SalesAgentIdentity = { sessionId: binding.sessionId, customerPhone: binding.fromPhone, receivingPhoneNumberId: binding.receivingPhoneNumberId };
    const lockStart = clock();
    const release = await acquireSalesAgentLock(salesAgentMemoryKey(identity), signal, deps.lockWaitMs);
    const timing: Timing = { customerTextAt: binding.createdAt, receivedAt: binding.receivedAt, chooseAt, lockMs: clock() - lockStart, memoryMs: null,
      customerCheckMs: null, aiMs: null, modelMs: [], tools: [], rewrite: false, memorySaveMs: null, replyReadyAt: null, firstAcceptedAt: null };
    let stored: StoredSalesAgentMemory;
    try {
      const memoryStart = clock();
      try { stored = await readMemory(identity); }
      catch (error) {
        // A memory row it can't read: the existing AI answers (never a salesperson without its booking record).
        console.error(`[SalesAgent] memory unreadable for session ${binding.sessionId}; the existing AI answers:`, error instanceof Error ? error.message.slice(0, 120) : "unknown");
        release(); return null;
      }
      timing.memoryMs = clock() - memoryStart;
      const own = stored.memory.actions.flatMap(action => action.booking ? [action.booking.bookingId] : []);
      const kindStart = clock();
      const kind = await (deps.customerKind ?? ((phone, ids) => readCustomerKind(db, phone, ids)))(binding.fromPhone, own);
      timing.customerCheckMs = clock() - kindStart;
      if (!kind.isNew) { release(); return null; }
    } catch { release(); return null; }
    const target: MoreTextsTarget = { sessionId: binding.sessionId, customerPhone: binding.fromPhone, receivingPhoneNumberId: binding.receivingPhoneNumberId,
      receivingPhoneNumber: binding.receivingPhoneNumber, answeringMessageId: binding.providerMessageId };
    turn = { identity, release, revision: stored.revision, textNo: 0, replyRecorded: false, historyLength: stored.historyLength, target, moreTexts: [], timing };
    console.log(`[SalesAgent] the new salesperson answers session ${binding.sessionId} (new customer)`);
    return input => answer(input, binding, client, stored, signal);
  }

  async function answer(input: ClaudeCustomerReplyInput, binding: ClaudeCustomerSmsGenerationBinding, client: SalesAgentClient,
    stored: StoredSalesAgentMemory, signal?: AbortSignal): Promise<CustomerReplyPlan> {
    const current = turn!;
    current.moreTexts = [];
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
      const saveStart = clock();
      current.revision = await saveMemory(current.identity, current.revision, history.length, next);
      current.replyRecorded = replyRecorded;
      current.timing.memorySaveMs = clock() - saveStart;
    };
    let reply: SalesAgentReply;
    const model = await (deps.model ?? (() => salesAgentModel()))();
    try {
      reply = await (deps.runTurn ?? runSalesAgentTurn)({ client, history, memory, customerName: binding.customerName, effort: "medium", model,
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
    current.timing.aiMs = reply.ms;
    // AI cost recording (owner-approved 2026-12-28): counts only, in the background; never changes the reply.
    recordAiUsage({ source: "salesperson", kind: reply.outcome, model, ok: true, aiCalls: reply.modelCalls, ...reply.usage },
      salespersonSteps(reply.steps, model, Date.now()));
    current.timing.modelMs = reply.steps.filter(step => step.kind === "model_call").map(step => step.ms);
    current.timing.tools = reply.steps.filter(step => step.kind === "tool_call").map(step => ({ tool: String(step.detail.tool ?? "tool"), ms: step.ms }));
    current.timing.rewrite = reply.steps.some(step => step.kind === "check" && step.detail.attempt === 2);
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
    // Its texts: a booking confirmation is always one text; otherwise up to 3 (the first goes through the text service).
    const texts = reply.booking ? [reply.text] : splitTexts(reply.text);
    current.moreTexts = texts.slice(1);
    current.timing.replyReadyAt = clock();
    console.log(`[SalesAgent] session ${binding.sessionId}: reply ready${texts.length > 1 ? ` (${texts.length} texts)` : ""}${reply.booking ? `, booked ${reply.booking.publicBookingNumber}` : ""}${task ? ", staff task for a request it couldn't book" : ""}`);
    return { replyText: texts[0] ?? reply.text, task };
  }

  /** For tests: resolves once the 2nd and 3rd texts of the last reply are done. */
  const settled = () => background;
  return { choose, finish, settled };
}

/** For tests: clears the locks. */
export const resetSalesAgentLocksForTests = () => locks.clear();
