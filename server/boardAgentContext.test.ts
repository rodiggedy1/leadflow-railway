// Instinct's context for the board agents (owner, 2026-12-19: "give her instinct's everything", "Build all 12").
// Offline: pretend readers, a pretend database and a pretend AI. Invented data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import {
  AGENT_CONTEXT_INSTRUCTIONS, DEFAULT_CONTEXT_READERS, agentSystemPrompt, contextFacts, instinctKnowledge, instinctReadingRules,
  readAgentContext, salesMemoryForAgent, type AgentContextReaders,
} from "./boardAgentContext";
import { agentInstructions, LINE_INSTRUCTIONS, boardNoteLine, resetBoardAgentLinesForTests, settleBoardAgentLinesForTests } from "./boardAgentLines";
import { nameFromMetadata } from "../client/src/baseboard/boardFeed";
import {
  SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS, SMS_BOOK_AGAIN_INSTRUCTIONS, SMS_CLEANER_TEXT_INSTRUCTIONS, SMS_CUSTOMER_CARD_INSTRUCTIONS,
  SMS_HISTORY_AND_RECORDS_INSTRUCTIONS, SMS_ACCESS_INFO_INSTRUCTION, SMS_TODAY_ARRIVAL_INSTRUCTIONS,
} from "./instinct/smsBookingQuoteGeneration";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "./knowledgeBase";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
/** Fri Dec 18 2026, 1:15 PM in New York. */
const NOW = Date.UTC(2026, 11, 18, 18, 15);
const MIN = 60_000;
const PHONE = "+12025550177";

/** Dana's conversation: Rizalina (our support staff) texted her last, by name. */
const DANA_HISTORY = [
  { role: "user", content: "Hi, the team missed the oven again", ts: NOW - 50 * MIN },
  { role: "assistant", content: "So sorry Dana! Let me check with the team.", ts: NOW - 48 * MIN, senderName: "Instinct" },
  { role: "assistant", content: "Hi Dana, this is Rizalina from the office. A manager will call you today.", ts: NOW - 10 * MIN, senderName: "Rizalina Dunay" },
];

const RECORDS = {
  openStaffTasks: [{ title: "Call Dana about the oven", status: "unclaimed" as const, items: [{ title: "Call Dana", done: false }] }],
  bookingContext: {
    customerFound: true, currentLocalDate: "2026-12-18",
    upcomingBooking: { status: "confirmed", timing: "upcoming", date: "2026-12-24", time: "10:00" },
    mostRecentPastBooking: { status: "completed", date: "2026-12-18", service: "Standard Cleaning" },
    scheduledVisits: [{ date: "2026-12-24", time: "10:00", frequency: "biweekly", team: "Team Example" }],
    customerCard: { name: "Dana Example", bookings: [] },
    todayArrival: { status: "finished", currentTime: "1:15 PM" },
    appointmentConfirmation: { date: "2026-12-24", day: "Thursday", alreadyConfirmed: false },
  },
  unavailableRecords: [] as Array<"openStaffTasks" | "bookings">,
  returningCustomer: true,
};

function readers(over: Partial<AgentContextReaders> = {}): Partial<AgentContextReaders> {
  return {
    sessionIdForPhone: async () => 12,
    session: async (_db, sessionId) => ({ contact: { sessionId: String(sessionId), rawPhone: PHONE, phone: PHONE, displayName: "Dana Example", contactGap: null },
      messageHistory: JSON.stringify(DANA_HISTORY), lastInboundPhoneNumberId: "PN1" }),
    sessionFlags: async () => ({ leadSource: "website", smsOptOut: 0, csQueue: "cs" }),
    paused: async () => true,
    records: async () => RECORDS,
    quote: async () => ({ revision: 2, sessionId: 12, link: null }),
    salesMemory: async () => salesMemoryForAgent({ turns: [{ text: 1, customer: "x", reply: "y", exchange: [] }], quotes: [{ text: 1, label: "Standard, 2 bed", option: {}, firstCleaningCents: 18000, amountsCents: [18000], outdated: null }],
      actions: [{ kind: "booking_request", key: "k", text: 2, status: "recorded", summary: "Booked Dec 24", replacesText: null, booking: { bookingId: 5, publicBookingNumber: "MIB-1005", token: "secret-token-invented" } }],
      lookups: [], details: [{ text: 1, field: "bedrooms", value: "2" }], otherVerifiedCents: [], customerFile: { text: "Original request: 2 bed", amountsCents: [] } }),
    ...over,
  };
}

describe("the agents get Instinct's context (all 12)", () => {
  it("reads everything Instinct reads, in Instinct's own field names", async () => {
    const context = await readAgentContext({}, { phone: PHONE, nowMs: NOW, readers: readers() });
    const payload = context.payload as any;
    // 1. the saved contact
    expect(payload.contact).toEqual({ displayName: "Dana Example", phone: PHONE });
    expect(context.customerName).toBe("Dana Example");
    // 2 + 3. the conversation in Instinct's shape: turnIndex, role, who sent it, time
    expect(payload.originalConversation).toEqual([
      { turnIndex: 0, role: "user", content: "Hi, the team missed the oven again", ts: NOW - 50 * MIN },
      { turnIndex: 1, role: "assistant", content: "So sorry Dana! Let me check with the team.", ts: NOW - 48 * MIN, senderName: "Instinct" },
      { turnIndex: 2, role: "assistant", content: "Hi Dana, this is Rizalina from the office. A manager will call you today.", ts: NOW - 10 * MIN, senderName: "Rizalina Dunay" },
    ]);
    // 4, 5, 8. bookings with status, scheduled visits, today's live status, confirmation (and the card)
    expect(payload.bookingContext).toEqual(RECORDS.bookingContext);
    // 6. open staff tasks
    expect(payload.openStaffTasks).toEqual(RECORDS.openStaffTasks);
    expect(payload.unavailableRecords).toEqual([]);
    // 7. returning customer
    expect(payload.returningCustomer).toBe(true);
    // 9. quote in progress and the salesperson's memory (bookings in full, link token included; never its raw turns)
    expect(payload.smsBookingQuote).toEqual({ state: { revision: 2, sessionId: 12, link: null }, currentLocalDate: "2026-12-18", currentLocalTime: "13:15" });
    expect(payload.salesAgentMemory).toEqual({
      quotes: [{ label: "Standard, 2 bed", option: {}, firstCleaningCents: 18000 }],
      actions: [{ kind: "booking_request", status: "recorded", summary: "Booked Dec 24", booking: { bookingId: 5, publicBookingNumber: "MIB-1005", token: "secret-token-invented" } }],
      details: [{ text: 1, field: "bedrooms", value: "2" }], customerFile: "Original request: 2 bed" });
    expect(JSON.stringify(payload)).toContain("secret-token-invented");
    // 10. lead source, opted out, queue, paused
    expect(payload.conversationStatus).toEqual({ leadSource: "website", smsOptOut: 0, csQueue: "cs", instinctPaused: true });
    // the clock, as Instinct gets it
    expect(payload.currentLocalDate).toBe("2026-12-18");
  });

  it("the Rizalina case: our staff member is never the customer, whoever texted last", async () => {
    const context = await readAgentContext({}, { phone: PHONE, nowMs: NOW, readers: readers() });
    const facts = contextFacts(context, { nowMs: NOW, postedAt: NOW - 5 * MIN }).join("\n");
    expect(facts).toContain("The conversation is with: Dana Example.");
    expect(facts).not.toContain("The conversation is with: Rizalina");
    expect(AGENT_CONTEXT_INSTRUCTIONS).toContain("the customer is contact.displayName (or bookingContext.customerCard.name)");
    expect(AGENT_CONTEXT_INSTRUCTIONS).toContain("A senderName on our side is one of our staff, or Instinct; staff are never the customer.");
    // On the card: a staff sender's name is never read as the customer's.
    expect(nameFromMetadata(JSON.stringify({ senderName: "Rizalina Dunay", customerPhone: PHONE }))).toBeNull();
    expect(nameFromMetadata(JSON.stringify({ fromName: "Rizalina Dunay" }))).toBeNull();
    expect(nameFromMetadata(JSON.stringify({ cleanerName: "Ana Example" }))).toBeNull();
    expect(nameFromMetadata(JSON.stringify({ name: "Rizalina Dunay" }))).toBeNull();
    expect(nameFromMetadata(JSON.stringify({ senderName: "Rizalina Dunay", customerName: "Dana Example" }))).toBe("Dana Example");
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const name = inbox?.leadName?.trim() || (entry.kind === \"team-sms\" ? entry.event.name : nameFromMetadata(entry.message.metadata));");
  });

  it("the Rizalina case end to end: Maya's escalation line is asked with Dana's saved name and Instinct's rules", async () => {
    create.mockReset();
    resetBoardAgentLinesForTests();
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented");
    create.mockResolvedValue({ id: "msg_invented", model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: "text", text: JSON.stringify({ line: "Oof, Dana says the oven was missed again. Rizalina told her a manager will call today." }) }] });
    const flat = (q: any): string => Array.isArray(q?.queryChunks) ? q.queryChunks.map(flat).join("") : Array.isArray(q?.value) ? q.value.join("") : "?";
    const db = { execute: async (query: any) => {
      const text = flat(query);
      if (text.includes("SELECT id FROM conversation_sessions")) return [[{ id: 12 }]];
      if (text.includes("`leadName` FROM `conversation_sessions`")) return [[{ id: "12", leadPhone: PHONE, leadName: "Dana Example" }]];
      if (text.includes("`messageHistory`, `lastInboundPhoneNumberId`")) return [[{ id: "12", leadPhone: PHONE, messageHistory: JSON.stringify(DANA_HISTORY), lastInboundPhoneNumberId: "PN1" }]];
      return [[]];
    } };
    try {
      await boardNoteLine({ subject: "Needs a manager", agent: "Maya", status: "Flagged for a manager.", phone: PHONE, since: Date.now() - 5 * MIN, cardId: "escalation:phone:2025550177:1" }, db);
      await settleBoardAgentLinesForTests();
      const request = create.mock.calls[0][0];
      const facts = request.messages[0].content as string;
      expect(facts).toContain("The conversation is with: Dana Example.");
      expect(facts).toContain("\"senderName\":\"Rizalina Dunay\"");
      // Nothing is hidden (owner, 2026-12-19): the customer's phone number is given to the agent.
      expect(facts).toContain("2025550177");
      const system = request.system[0].text as string;
      // AI cost (owner-approved 2026-12-29): what every line shares first, stored once; who the agent is comes last.
      expect(system.startsWith(`${LINE_INSTRUCTIONS}\n`)).toBe(true);
      expect(request.system[1].text.endsWith(agentInstructions("Maya").slice(LINE_INSTRUCTIONS.length).trim())).toBe(true);
      expect(system).toContain(AGENT_CONTEXT_INSTRUCTIONS);
      expect(system).toContain(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS);
      expect(request.system[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    } finally { vi.unstubAllEnvs(); }
  });

  it("cards that only know a phone use its newest conversation; no phone and no conversation means only the clock", async () => {
    const byPhone = vi.fn(async () => 12);
    await readAgentContext({}, { phone: PHONE, nowMs: NOW, readers: readers({ sessionIdForPhone: byPhone }) });
    expect(byPhone).toHaveBeenCalledWith({}, PHONE);
    const withSession = vi.fn(async () => 99);
    await readAgentContext({}, { sessionId: 7, phone: PHONE, nowMs: NOW, readers: readers({ sessionIdForPhone: withSession }) });
    expect(withSession).not.toHaveBeenCalled();
    expect((await readAgentContext({}, { nowMs: NOW, readers: readers() })).payload).toEqual({ currentLocalDate: "2026-12-18", currentLocalTime: "13:15" });
    expect((await readAgentContext(null, { phone: PHONE, nowMs: NOW })).payload).toEqual({ currentLocalDate: "2026-12-18", currentLocalTime: "13:15" });
  });

  it("Instinct's history window: the last 30 messages with their original turnIndex, older ones counted; the Thumbtack request pinned", async () => {
    const long = Array.from({ length: 35 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `Message ${i}`, ts: NOW - (40 - i) * MIN }));
    const context = await readAgentContext({}, { phone: PHONE, nowMs: NOW, readers: readers({
      session: async () => ({ contact: { sessionId: "12", rawPhone: PHONE, phone: PHONE, displayName: "Dana Example", contactGap: null }, messageHistory: long, lastInboundPhoneNumberId: "PN1" }),
      records: async () => ({ ...RECORDS, leadRequest: "My Thumbtack request:\n2 bed deep clean" }),
    }) });
    const payload = context.payload as any;
    expect(payload.originalConversation[0]).toEqual({ turnIndex: 0, role: "customer", content: "My Thumbtack request:\n2 bed deep clean" });
    expect(payload.originalConversation[1].turnIndex).toBe(6);
    expect(payload.originalConversation.at(-1)).toMatchObject({ turnIndex: 35, content: "Message 34" });
    expect(payload.earlierMessagesOmitted).toBe(5);
  });

  it("the whole conversation when asked (read_customer; owner, 2026-12-27: \"Remove the caps that hide data\"): 60 messages in, 60 out", async () => {
    const long = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `Message ${i}`, ts: NOW - (70 - i) * MIN }));
    const context = await readAgentContext({}, { phone: PHONE, nowMs: NOW, wholeConversation: true, readers: readers({
      session: async () => ({ contact: { sessionId: "12", rawPhone: PHONE, phone: PHONE, displayName: "Dana Example", contactGap: null }, messageHistory: long, lastInboundPhoneNumberId: "PN1" }),
    }) });
    const payload = context.payload as any;
    expect(payload.originalConversation).toHaveLength(60);
    expect(payload.originalConversation[0]).toMatchObject({ turnIndex: 0, content: "Message 0" });
    expect(payload.earlierMessagesOmitted).toBeUndefined();
  });

  it("a read that fails is left out (and named, as Instinct names it); the rest still arrives", async () => {
    const boom = async () => { throw new Error("unavailable"); };
    const context = await readAgentContext({}, { phone: PHONE, nowMs: NOW, readers: readers({ records: boom, quote: boom, salesMemory: boom, paused: boom, sessionFlags: boom }) });
    const payload = context.payload as any;
    expect(payload.unavailableRecords).toEqual(["openStaffTasks", "bookings"]);
    expect(payload.bookingContext).toBeNull();
    expect(payload).not.toHaveProperty("smsBookingQuote");
    expect(payload).not.toHaveProperty("salesAgentMemory");
    expect(payload).not.toHaveProperty("conversationStatus");
    expect(payload.originalConversation).toHaveLength(3);
    const noSession = await readAgentContext({}, { phone: PHONE, nowMs: NOW, readers: readers({ session: boom }) });
    expect((noSession.payload as any).contact).toEqual({ displayName: null, phone: PHONE });
    expect(noSession.customerName).toBe("Dana Example"); // the customer card's name
  });
});

describe("Instinct's rules and knowledge (items 11 and 12)", () => {
  it("the reading rules are Instinct's own, chosen the same way Instinct chooses them", async () => {
    const all = await instinctReadingRules({ ...RECORDS, bookingContext: { ...RECORDS.bookingContext, cleanerToday: { cleanerName: "Ana Example", jobs: [] } } });
    for (const rule of [SMS_HISTORY_AND_RECORDS_INSTRUCTIONS, SMS_ACCESS_INFO_INSTRUCTION, SMS_BOOK_AGAIN_INSTRUCTIONS, SMS_CUSTOMER_CARD_INSTRUCTIONS,
      SMS_TODAY_ARRIVAL_INSTRUCTIONS, SMS_CLEANER_TEXT_INSTRUCTIONS, SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS]) expect(all).toContain(rule);
    const none = await instinctReadingRules({ openStaffTasks: [], bookingContext: { customerFound: false }, unavailableRecords: [] });
    expect(none).toBe(`${SMS_HISTORY_AND_RECORDS_INSTRUCTIONS}\n\n${SMS_ACCESS_INFO_INSTRUCTION}`);
  });

  it("the company knowledge and Instinct's writing prompt, as Instinct assembles them", async () => {
    const knowledge = await instinctKnowledge();
    expect(knowledge).toContain(MAIDS_IN_BLACK_KNOWLEDGE_BASE);
    expect(knowledge).toContain("You are a customer service agent for Maids in Black");
  });

  it("the rules for a line stay first, who the agent is comes last; Instinct's answer fields are named as Instinct's, not the agent's", () => {
    const parts = { lineRules: "LINE", whoYouAre: "OWN", sharedReadingRules: "RULES", cardReadingRules: "CARD", knowledge: "KNOWLEDGE" };
    const { systemPrompt: prompt, sharedSystemChars } = agentSystemPrompt(parts);
    expect(prompt.startsWith("LINE\n")).toBe(true);
    expect(prompt.endsWith("=== WHO YOU ARE (highest priority, with the rules at the top) ===\nOWN")).toBe(true);
    expect(prompt.slice(0, sharedSystemChars).endsWith("KNOWLEDGE")).toBe(true);
    expect(prompt.indexOf("CARD")).toBeGreaterThan(sharedSystemChars);
    expect(prompt.indexOf("RULES")).toBeLessThan(prompt.indexOf("KNOWLEDGE"));
    expect(prompt).toContain("that is Instinct's reply to the customer, not yours: you write only your one line to the team.");
    expect(prompt).toContain("You are not texting a customer: your own instructions (at the top, and who you are at the end) decide what you write.");
    expect(agentSystemPrompt({ ...parts, knowledge: null }).systemPrompt).not.toContain("COMPANY KNOWLEDGE");
  });
});

describe("read only (nothing written, sent or changed)", () => {
  it("only reads: no writes, Instinct's readers in read-only form, no extra AI call", () => {
    const source = read("server/boardAgentContext.ts");
    expect(source).not.toMatch(/\.(insert|update|delete)\(|\bINSERT\b|\bUPDATE\b|\bDELETE\b|sendSms|recordAppointmentConfirmation|markArrivedFromText|saveSalesAgentMemory/);
    expect(source).toContain("readTodayArrivalStatus(database, phone, Date.now(), { readOnly: true })");
    expect(source).toContain("handled.readCleanerTodayForInstinct(database, phone)");
    expect(source).not.toContain("readCleanerTodayWithNotice");
    expect(source).not.toContain("readTodayArrivalForInstinct");
    expect(source).toContain("createSmsBookingQuoteStore(db).read(");
    expect(source).not.toMatch(/\.prepare\(|recordAcceptance/);
  });

  it("the default phone and session readers are plain SELECTs", async () => {
    const statements: string[] = [];
    const flat = (q: any): string => Array.isArray(q?.queryChunks) ? q.queryChunks.map(flat).join("") : Array.isArray(q?.value) ? q.value.join("") : "?";
    const db = { execute: async (query: any) => { statements.push(flat(query)); return [[{ id: 12, leadSource: "thumbtack", smsOptOut: 0, csQueue: null }]]; } };
    expect(await DEFAULT_CONTEXT_READERS.sessionIdForPhone(db, PHONE)).toBe(12);
    expect(await DEFAULT_CONTEXT_READERS.sessionIdForPhone(db, "12")).toBeNull();
    expect(await DEFAULT_CONTEXT_READERS.sessionFlags(db, 12)).toEqual({ leadSource: "thumbtack", smsOptOut: 0, csQueue: null });
    expect(statements).toHaveLength(2);
    for (const statement of statements) expect(statement.trim()).toMatch(/^SELECT /);
  });
});

beforeEach(async () => { await settleBoardAgentLinesForTests(); resetBoardAgentLinesForTests(); });
afterEach(() => { vi.unstubAllEnvs(); });
