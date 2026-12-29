/**
 * Instinct's context for the board agents (owner, 2026-12-19: "give her instinct's everything ... do a full audit of what
 * she is missing", then "Build all 12").
 *
 * Maya called Rizalina, one of our support staff, the customer: she was given a name guessed from the card and a short,
 * hand-built picture. Every agent line now gets what Instinct reads before it answers a customer text, read by Instinct's
 * own code:
 *   1. the saved contact (the name on the conversation) and the customer card's name,
 *   2. who sent each message (customer, our staff by name, or Instinct),
 *   3. the conversation itself, in Instinct's own window and shape (turnIndex, time, sender, attachments),
 *   4. the booking records with their exact status, 5. the scheduled visits with how often,
 *   6. open staff tasks, 7. returning customer and the Thumbtack request,
 *   8. a cleaner's jobs today and a pending YES confirmation,
 *   9. the quote in progress and the salesperson's memory,
 *  10. lead source, opted out, queue and whether Instinct is paused,
 *  11. company knowledge and Instinct's writing prompt, 12. Instinct's rules for reading all of it.
 *
 * READ ONLY. Instinct's readers are used as they are, with two read-only choices: today's arrival status is read with
 * readOnly (no field-jobs top-up), and a cleaner's jobs are read without the cleaner-notice step (that step is a second AI
 * call that plans work for after Instinct's reply). Nothing here writes, sends or changes anything. Each read is
 * independent: one that fails is left out (and named in unavailableRecords where Instinct names it) and never blocks a line.
 */
import { sql } from "drizzle-orm";
import { easternWhen } from "./boardCustomerPicture";
import type { SmsCustomerRecords } from "./instinct/smsCustomerRecords";
import type { AlternativeSessionRow } from "./instinct/claudeSmsAlternativeSessionRead";

type Db = any;
type Binding = { sessionId: number; fromPhone: string; receivingPhoneNumberId: string | null };
const ZONE = "America/New_York";
const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);

export type AgentContextReaders = {
  /** The newest conversation for this phone (last 10 digits), for cards that only know a phone. */
  sessionIdForPhone: (db: Db, phone: string) => Promise<number | null>;
  /** Instinct's session reader: the saved contact and the stored conversation. */
  session: (db: Db, sessionId: number) => Promise<AlternativeSessionRow | null>;
  /** The same three fields Instinct's text path reads with the session. */
  sessionFlags: (db: Db, sessionId: number) => Promise<{ leadSource: unknown; smsOptOut: unknown; csQueue: unknown } | null>;
  /** Instinct's pause (staff handling the conversation). */
  paused: (db: Db, phone: string) => Promise<boolean>;
  /** Instinct's customer records reader (bookings, visits, card, arrival, cleaner, confirmation, tasks, Thumbtack). */
  records: (db: Db, binding: Binding) => Promise<SmsCustomerRecords>;
  /** The quote in progress (Instinct's quote store). */
  quote: (db: Db, binding: Binding) => Promise<unknown | null>;
  /** The salesperson's memory for this conversation. */
  salesMemory: (db: Db, binding: Binding) => Promise<unknown | null>;
};

export const DEFAULT_CONTEXT_READERS: AgentContextReaders = {
  sessionIdForPhone: async (db, phone) => {
    const ten = phone.replace(/\D/g, "").slice(-10);
    if (ten.length !== 10) return null;
    const [row] = rowsOf(await db.execute(sql`SELECT id FROM conversation_sessions
      WHERE leadPhone10 = ${ten} ORDER BY id DESC LIMIT 1`));
    const id = Number(row?.id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  },
  session: async (db, sessionId) => (await import("./instinct/claudeSmsAlternativeSessionRead")).createAlternativeSessionReader({ getDatabase: async () => db })(sessionId),
  sessionFlags: async (db, sessionId) => {
    const [row] = rowsOf(await db.execute(sql`SELECT leadSource, smsOptOut, csQueue FROM conversation_sessions WHERE id = ${sessionId}`));
    return row ? { leadSource: row.leadSource ?? null, smsOptOut: row.smsOptOut ?? null, csQueue: row.csQueue ?? null } : null;
  },
  paused: async (db, phone) => (await import("./instinct/conversationPause")).isInstinctPausedSafely(db, phone),
  records: async (db, binding) => {
    const records = await import("./instinct/smsCustomerRecords");
    const { readVoiceCustomerBookingContext } = await import("./instinct/voiceCustomerBookingLookup");
    const handled = await import("./instinct/instinctHandledWork");
    const { readTodayArrivalStatus } = await import("./instinct/todayArrivalStatus");
    return records.createSmsCustomerRecordsReader(db, readVoiceCustomerBookingContext, undefined, undefined, undefined,
      async (database, phone) => (await readTodayArrivalStatus(database, phone, Date.now(), { readOnly: true })).arrival as Record<string, unknown> | null,
      { readCleanerToday: (database, phone) => handled.readCleanerTodayForInstinct(database, phone), readConfirmation: handled.readPendingConfirmationForInstinct },
      records.readThumbtackRequest)(binding as never);
  },
  quote: async (db, binding) => {
    if (!binding.receivingPhoneNumberId) return null;
    const { createSmsBookingQuoteStore } = await import("./instinct/smsBookingQuoteStore");
    return createSmsBookingQuoteStore(db).read({ sessionId: binding.sessionId, fromPhone: binding.fromPhone, receivingPhoneNumberId: binding.receivingPhoneNumberId } as never);
  },
  salesMemory: async (db, binding) => {
    if (!binding.receivingPhoneNumberId) return null;
    const { readSalesAgentMemory } = await import("./instinct/salesAgent/live");
    const stored = await readSalesAgentMemory(db, { sessionId: binding.sessionId, customerPhone: binding.fromPhone, receivingPhoneNumberId: binding.receivingPhoneNumberId });
    return stored.id === null ? null : salesMemoryForAgent(stored.memory);
  },
};

/** What the salesperson remembers, for the agents: its verified prices, the bookings it made, the details it used and the
 * customer's file. Its turns are the conversation itself (already shown). Bookings are given in full, link token included. */
export function salesMemoryForAgent(memory: any): Record<string, unknown> {
  return {
    quotes: Array.isArray(memory?.quotes) ? memory.quotes.map((quote: any) => ({ label: quote.label, option: quote.option,
      firstCleaningCents: quote.firstCleaningCents, ...(quote.outdated ? { outdated: quote.outdated } : {}) })) : [],
    actions: Array.isArray(memory?.actions) ? memory.actions.map((action: any) => ({ kind: action.kind, status: action.status, summary: action.summary,
      ...(action.booking ? { booking: action.booking } : {}) })) : [],
    details: Array.isArray(memory?.details) ? memory.details : [],
    ...(memory?.customerFile?.text ? { customerFile: memory.customerFile.text } : {}),
  };
}

const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const easternTime = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));

function storedTurns(history: unknown): any[] {
  let value = history;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { return []; } }
  return Array.isArray(value) ? value.filter((turn) => turn && typeof turn === "object" && typeof turn.content === "string") : [];
}

export type AgentContext = {
  /** Instinct's context, as JSON for the agent (the same field names Instinct gets). */
  payload: Record<string, unknown>;
  /** The records, to choose which of Instinct's reading rules apply. */
  records: SmsCustomerRecords | null;
  /** The name on the conversation (the saved contact), or the customer card's name; never a staff sender. */
  customerName: string | null;
};

/** Everything Instinct would read for this conversation. sessionId when the card has one, otherwise the phone's newest
 * conversation; a card with neither (an email without a phone) gets only the clock. */
export async function readAgentContext(db: Db | null, input: { sessionId?: number | null; phone?: string | null; nowMs?: number;
  readers?: Partial<AgentContextReaders>;
  /** Every message of the conversation, not Instinct's window (the AI teammates' read_customer; owner, 2026-12-27: "Remove the caps that hide data"). */
  wholeConversation?: boolean }): Promise<AgentContext> {
  const nowMs = input.nowMs ?? Date.now();
  const readers: AgentContextReaders = { ...DEFAULT_CONTEXT_READERS, ...input.readers };
  const clock = { currentLocalDate: easternDate(nowMs), currentLocalTime: easternTime(nowMs) };
  const empty: AgentContext = { payload: { ...clock }, records: null, customerName: null };
  if (!db) return empty;
  const { normalizePhone } = await import("./utils/phone");
  let sessionId = input.sessionId && Number.isSafeInteger(input.sessionId) && input.sessionId > 0 ? input.sessionId : null;
  if (!sessionId && input.phone) sessionId = await readers.sessionIdForPhone(db, input.phone).catch(() => null);
  const session = sessionId ? await readers.session(db, sessionId).catch(() => null) : null;
  const fromPhone = session?.contact.phone ?? normalizePhone(input.phone ?? null);
  if (!sessionId && !fromPhone) return empty;
  const receivingPhoneNumberId = typeof session?.lastInboundPhoneNumberId === "string" && session.lastInboundPhoneNumberId.trim() ? session.lastInboundPhoneNumberId : null;
  const binding: Binding = { sessionId: sessionId ?? 0, fromPhone: fromPhone ?? "", receivingPhoneNumberId };

  const [flags, paused, records, quote, salesMemory] = await Promise.allSettled([
    sessionId ? readers.sessionFlags(db, sessionId) : Promise.resolve(null),
    fromPhone ? readers.paused(db, fromPhone) : Promise.resolve(false),
    fromPhone ? readers.records(db, binding) : Promise.resolve(null),
    sessionId && fromPhone ? readers.quote(db, binding) : Promise.resolve(null),
    sessionId && fromPhone ? readers.salesMemory(db, binding) : Promise.resolve(null),
  ]);
  const saved: SmsCustomerRecords | null = records.status === "fulfilled" ? records.value
    : { openStaffTasks: null, bookingContext: null, unavailableRecords: ["openStaffTasks", "bookings"] };

  // The conversation exactly as Instinct is shown it: its window (always including the latest customer message), each turn
  // with its original turnIndex, and the Thumbtack request pinned first.
  const { modelSmsTurn } = await import("./instinct/smsBookingQuoteGeneration");
  const { historyWindowStart } = await import("./instinct/claudeHistoryWindow");
  const original = storedTurns(session?.messageHistory);
  const conversation: any[] = saved?.leadRequest ? [{ role: "customer", content: saved.leadRequest, thumbtackRequest: true }, ...original] : original;
  const shift = conversation.length - original.length;
  const currentInbound = conversation.findLastIndex((turn) => ["user", "customer"].includes(String(turn?.role)));
  const windowStart = input.wholeConversation ? 0 : historyWindowStart(conversation.length, currentInbound);
  const pinned = shift > 0 && windowStart > 0 ? [modelSmsTurn(conversation[0], 0)] : [];

  const card = (saved?.bookingContext as any)?.customerCard;
  const customerName = session?.contact.displayName?.trim() || (typeof card?.name === "string" && card.name.trim() ? card.name.trim() : null);
  const sessionFlags = flags.status === "fulfilled" ? flags.value : null;
  const payload: Record<string, unknown> = {
    ...clock,
    contact: { displayName: session?.contact.displayName ?? null, phone: fromPhone },
    ...(sessionFlags || paused.status === "fulfilled" ? { conversationStatus: {
      ...(sessionFlags ? { leadSource: sessionFlags.leadSource, smsOptOut: sessionFlags.smsOptOut, csQueue: sessionFlags.csQueue } : {}),
      ...(paused.status === "fulfilled" ? { instinctPaused: paused.value } : {}) } } : {}),
    ...(windowStart - pinned.length > 0 ? { earlierMessagesOmitted: windowStart - pinned.length } : {}),
    originalConversation: [...pinned, ...conversation.slice(windowStart).map((turn, offset) => modelSmsTurn(turn, windowStart + offset))],
    ...(saved ? { bookingContext: saved.bookingContext, openStaffTasks: saved.openStaffTasks, unavailableRecords: saved.unavailableRecords } : {}),
    ...(saved?.returningCustomer ? { returningCustomer: true } : {}),
    ...(quote.status === "fulfilled" && quote.value ? { smsBookingQuote: { state: quote.value, ...clock } } : {}),
    ...(salesMemory.status === "fulfilled" && salesMemory.value ? { salesAgentMemory: salesMemory.value } : {}),
  };
  return { payload, records: saved, customerName };
}

/** The facts block: the clock in words, who the conversation is with, then Instinct's context as JSON. */
export function contextFacts(context: AgentContext, input: { nowMs: number; postedAt: number | null }): string[] {
  return [
    `Right now: ${easternWhen(input.nowMs)} (New York time).`,
    ...(input.postedAt ? [`This card was posted: ${easternWhen(input.postedAt)}.`] : []),
    `The conversation is with: ${context.customerName ?? "unknown (no saved name)"}.`,
    "",
    "Instinct's context for this conversation (exactly what Instinct reads before it answers this customer):",
    JSON.stringify(context.payload),
  ];
}

export const AGENT_CONTEXT_INSTRUCTIONS = [
  "YOUR CONTEXT: you get everything Instinct, our customer AI, reads before it answers this customer: the saved contact, the conversation, their bookings, visits, customer card, today's live status, open staff tasks, the quote in progress, the salesperson's memory, and the company knowledge.",
  "Who is who: the customer is contact.displayName (or bookingContext.customerCard.name). In originalConversation, role user or customer is the customer (or, when bookingContext.cleanerToday is shown, our cleaner cleanerName); role assistant is us. A senderName on our side is one of our staff, or Instinct; staff are never the customer.",
  "When the card itself names someone, check it against these records before you call them the customer.",
].join("\n");

/** Instinct's rules for reading the records, the same ones it is given, chosen the same way. */
export async function instinctReadingRules(records: SmsCustomerRecords | null): Promise<string> {
  const rules = await import("./instinct/smsBookingQuoteGeneration");
  const context = records?.bookingContext as Record<string, unknown> | null | undefined;
  return [rules.SMS_HISTORY_AND_RECORDS_INSTRUCTIONS, rules.SMS_ACCESS_INFO_INSTRUCTION,
    ...(records?.returningCustomer ? [rules.SMS_BOOK_AGAIN_INSTRUCTIONS] : []),
    ...(context?.customerCard ? [rules.SMS_CUSTOMER_CARD_INSTRUCTIONS] : []),
    ...(context?.todayArrival ? [rules.SMS_TODAY_ARRIVAL_INSTRUCTIONS] : []),
    ...(context?.cleanerToday ? [rules.SMS_CLEANER_TEXT_INSTRUCTIONS] : []),
    ...(context?.appointmentConfirmation ? [rules.SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS] : []),
  ].join("\n\n");
}

/** The company knowledge and Instinct's writing prompt, assembled as Instinct assembles them. */
export async function instinctKnowledge(): Promise<string> {
  const { retrieveKnowledge } = await import("./madisonKnowledgeRetrieval");
  const { buildSystemPrompt } = await import("./csReplyStream");
  const { CLAUDE_KNOWLEDGE_BASE_HEADING } = await import("./instinct/claudeCustomerSmsGeneration");
  const knowledge = await retrieveKnowledge("");
  const writingPrompt = buildSystemPrompt();
  return typeof knowledge === "string" && knowledge.trim() && !writingPrompt.includes(knowledge) ? `${writingPrompt}${CLAUDE_KNOWLEDGE_BASE_HEADING}${knowledge}` : writingPrompt;
}

/**
 * The agent's whole instructions. First the part every line shares, whichever agent writes it: the rules for a line (highest
 * priority), how to read Instinct's context, Instinct's reading rules, the company knowledge and writing prompt as reference.
 * Then this card's own part: the reading rules only its records call for, and who the agent is.
 * sharedSystemChars is where the shared part ends: it is stored once and reused (AI cost, owner-approved 2026-12-29).
 */
export function agentSystemPrompt(input: { lineRules: string; whoYouAre: string; sharedReadingRules: string; cardReadingRules: string; knowledge: string | null }): { systemPrompt: string; sharedSystemChars: number } {
  const shared = [
    input.lineRules, "",
    AGENT_CONTEXT_INSTRUCTIONS, "",
    "=== HOW INSTINCT READS THESE RECORDS ===",
    "Read the records the same way Instinct does. Where these rules talk about replyText, task, bookingAction, askTeamForEta, confirmAppointment, cleanerArrivedJob or other answer fields, that is Instinct's reply to the customer, not yours: you write only your one line to the team.",
    input.sharedReadingRules,
    ...(input.knowledge ? ["", "=== COMPANY KNOWLEDGE AND HOW INSTINCT WRITES TO CUSTOMERS (reference only) ===",
      "This is the prompt Instinct uses to text customers. Use it for what you know about the company. You are not texting a customer: your own instructions (at the top, and who you are at the end) decide what you write.",
      input.knowledge] : []),
  ].join("\n");
  const own = [
    ...(input.cardReadingRules ? ["=== HOW INSTINCT READS THIS CUSTOMER'S RECORDS ===", input.cardReadingRules, ""] : []),
    "=== WHO YOU ARE (highest priority, with the rules at the top) ===", input.whoYouAre,
  ].join("\n");
  return { systemPrompt: `${shared}\n\n${own}`, sharedSystemChars: shared.length };
}
