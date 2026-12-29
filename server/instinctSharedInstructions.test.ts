/**
 * AI cost change 7 (owner-approved 2026-12-29, "Build steps 6 and 7"): Instinct's shared instructions are stored once and
 * reused. Every paragraph is still sent, word for word; only the order changed. Offline, invented data.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", async (original) => {
  const actual = await original<typeof import("@anthropic-ai/sdk")>();
  class Fake { static APIError = actual.default.APIError; static APIUserAbortError = actual.default.APIUserAbortError; messages = { create }; }
  return { ...actual, default: Fake };
});
import { AGENT_PERSONAS, agentInstructions, LINE_INSTRUCTIONS } from "./boardAgentLines";
import { agentSystemPrompt, instinctReadingRules } from "./boardAgentContext";
import { runInitialLeadDraft } from "./instinct/claudeAgentClient";
import * as sms from "./instinct/smsBookingQuoteGeneration";
import { PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS } from "./instinct/smsProductionQuoteInstructions";
import { SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS } from "./instinct/smsStaffOfferInstructions";
import type { SmsCustomerRecords } from "./instinct/smsCustomerRecords";

const PHONE = "+12025550123", LINE = "synthetic-line";
const past = { serviceDate: "2026-11-01" };
const existing = (context: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ openStaffTasks: [], unavailableRecords: [], bookingContext: { mostRecentPastBooking: past, ...context }, ...extra }) as unknown as SmsCustomerRecords;

async function ask(records: SmsCustomerRecords) {
  const runner = vi.fn(async (_request: { systemPrompt: string; userPrompt: string; sharedSystemChars?: number }) => ({ finalSmsText: JSON.stringify({ replyText: "Hi!", task: null, bookingQuote: null }) }));
  const text = "Can the team bring a ladder?";
  await sms.createSmsBookingQuoteReplyGenerator({ runner, readKnowledge: async () => "Approved facts.", smsBookingQuote: { readState: async () => null }, readCustomerRecords: async () => records } as never)({
    incomingMessage: text, protectedIds: [],
    context: { binding: { sessionId: 7, providerMessageId: "msg-invented", fromPhone: PHONE, customerName: "Dana Example", inboundText: text, receivingPhoneNumberId: LINE, receivingPhoneNumber: "+12025550999", receivedAt: 1 },
      contact: { displayName: "Dana Example", phone: PHONE }, receivingPhoneNumberId: LINE, receivingPhoneNumber: "+12025550999", bookingContext: null,
      originalConversation: [{ role: "user", content: text, messageId: "msg-invented" }] } } as never);
  return runner.mock.calls[0][0];
}

const COMBINATIONS: Array<[string, SmsCustomerRecords, string[]]> = [
  ["nothing extra", existing(), []],
  ["a customer card", existing({ customerCard: { name: "Dana" } }), [sms.SMS_CUSTOMER_CARD_INSTRUCTIONS]],
  ["a cleaning today", existing({ customerCard: { name: "Dana" }, todayArrival: { status: "on_the_way" } }), [sms.SMS_CUSTOMER_CARD_INSTRUCTIONS, sms.SMS_TODAY_ARRIVAL_INSTRUCTIONS]],
  ["a returning customer", existing({}, { returningCustomer: true }), [sms.SMS_BOOK_AGAIN_INSTRUCTIONS]],
  ["a cleaner texting", existing({ cleanerToday: { cleanerName: "Ana Example", jobs: [] } }), [sms.SMS_CLEANER_TEXT_INSTRUCTIONS]],
  ["a confirmation waiting", existing({ appointmentConfirmation: { date: "2026-12-30" } }), [sms.SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS]],
];
const CONDITIONAL = [sms.SMS_BOOK_AGAIN_INSTRUCTIONS, sms.SMS_CUSTOMER_CARD_INSTRUCTIONS, sms.SMS_TODAY_ARRIVAL_INSTRUCTIONS, sms.SMS_CLEANER_TEXT_INSTRUCTIONS, sms.SMS_APPOINTMENT_CONFIRMATION_INSTRUCTIONS];

describe("replies to existing customers", () => {
  it("every combination shares the same first part; only this customer's paragraphs come after it", async () => {
    const requests = await Promise.all(COMBINATIONS.map(([, records]) => ask(records)));
    const shared = requests.map((request) => request.systemPrompt.slice(0, request.sharedSystemChars));
    expect(new Set(shared).size).toBe(1);
    for (const always of [PRODUCTION_SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS, sms.SMS_HISTORY_AND_RECORDS_INSTRUCTIONS, sms.SMS_ACCESS_INFO_INSTRUCTION,
      SMS_STAFF_OFFER_AND_PROPERTY_INSTRUCTIONS, sms.SMS_QUALITY_COMPLAINT_INSTRUCTIONS, "Approved facts."]) expect(shared[0].split(always)).toHaveLength(2);
    COMBINATIONS.forEach(([name, , expected], index) => {
      const own = requests[index].systemPrompt.slice(requests[index].sharedSystemChars);
      expect(own, name).toBe(expected.length ? `${sms.SMS_THIS_CUSTOMER_HEADING}${expected.join("\n\n")}` : "");
      for (const paragraph of CONDITIONAL) expect(requests[index].systemPrompt.split(paragraph).length - 1, name).toBe(expected.includes(paragraph) ? 1 : 0);
    });
  });
  it("the customer's own details are never in the instructions", async () => {
    const request = await ask(COMBINATIONS[1][1]);
    for (const detail of ["Dana", PHONE, "ladder"]) { expect(request.systemPrompt).not.toContain(detail); expect(request.userPrompt).toContain(detail); }
  });
  it("the sales instructions keep their old text and order, with no split (owner: leave the salesperson untouched)", async () => {
    const request = await ask({ openStaffTasks: [], unavailableRecords: [], bookingContext: null } as unknown as SmsCustomerRecords);
    expect(request.sharedSystemChars).toBeUndefined();
    expect(request.systemPrompt.startsWith(`=== SMS BOOKING QUOTE — HIGHEST PRIORITY ===\n${sms.SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS}\n\n${sms.SMS_HISTORY_AND_RECORDS_INSTRUCTIONS}\n\n`)).toBe(true);
  });
});

describe("lines above cards", () => {
  it("every agent and every kind of record shares the same first part; the voice and this card's rules come last", async () => {
    const base = await instinctReadingRules(null);
    const seen = new Set<string>();
    for (const agent of [...Object.keys(AGENT_PERSONAS), "Someone new"]) for (const [, records, expected] of COMBINATIONS) {
      const all = await instinctReadingRules(records);
      expect(all.startsWith(base)).toBe(true);
      const own = agentInstructions(agent);
      expect(own.startsWith(LINE_INSTRUCTIONS)).toBe(true);
      const { systemPrompt, sharedSystemChars } = agentSystemPrompt({ lineRules: LINE_INSTRUCTIONS, whoYouAre: own.slice(LINE_INSTRUCTIONS.length).trim(),
        sharedReadingRules: base, cardReadingRules: all.slice(base.length).trim(), knowledge: "KNOWLEDGE" });
      seen.add(systemPrompt.slice(0, sharedSystemChars));
      expect(systemPrompt.startsWith(LINE_INSTRUCTIONS)).toBe(true);
      expect(systemPrompt.endsWith(own.slice(LINE_INSTRUCTIONS.length).trim())).toBe(true);
      for (const paragraph of expected) expect(systemPrompt.split(paragraph)).toHaveLength(2);
    }
    expect(seen.size).toBe(1);
  });
});

describe("the request", () => {
  const reply = { id: "msg_invented", model: "claude-sonnet-5-6", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: "ok" }] };
  afterEach(() => { create.mockReset(); vi.unstubAllEnvs(); });
  const sent = async (options: Record<string, unknown>) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented"); create.mockResolvedValue(reply);
    await runInitialLeadDraft({ systemPrompt: "Shared part. Own part.", userPrompt: "Hello", cacheTtl: "1h", ...options } as never);
    return create.mock.calls.at(-1)![0].system as Array<{ text: string; cache_control?: unknown }>;
  };
  it("stores only the shared part, and the text sent is the same to the letter", async () => {
    const blocks = await sent({ sharedSystemChars: 12 });
    expect(blocks).toEqual([{ type: "text", text: "Shared part.", cache_control: { type: "ephemeral", ttl: "1h" } }, { type: "text", text: " Own part." }]);
    expect(blocks.map((block) => block.text).join("")).toBe("Shared part. Own part.");
  });
  it.each([undefined, 0, -3, 1.5, 22, 999, Number.NaN])("a missing or impossible split (%s) sends it whole, stored as before", async (sharedSystemChars) => {
    expect(await sent({ sharedSystemChars })).toEqual([{ type: "text", text: "Shared part. Own part.", cache_control: { type: "ephemeral", ttl: "1h" } }]);
  });
  it("the split is a number beside the request, never part of it", () => {
    expect(readFileSync("server/instinct/claudeAgentClient.ts", "utf8")).toContain("system: systemBlocks(options.systemPrompt, options.sharedSystemChars, cacheTtl)");
  });
});
