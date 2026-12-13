import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_CUSTOMER_REPLY_CAPABILITY as capability, CLAUDE_CUSTOMER_TASK_ACTION as taskAction } from "../../shared/claudeCustomerTasks";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { createCustomerBookingLink } from "../customerBookingLinkService";
import { previewCallBookingQuote, type CallBookingQuotePricing } from "./callBookingQuote";
import { renderSmsBookingPriceOnlyText, renderSmsBookingQuoteSummary } from "./bookingQuotePresentation";
import { createClaudeCustomerSmsService, type CustomerSmsInput } from "./claudeCustomerSms";
import { CLAUDE_KNOWLEDGE_BASE_HEADING, createClaudeCustomerSmsGeneratorWithReply } from "./claudeCustomerSmsGeneration";
import { createClaudeCustomerTasksStore, type CustomerSmsBinding } from "./claudeCustomerTasksStore";
import { createSmsBookingQuotePlanPreparer } from "./smsBookingQuoteApplication";
import { createSmsBookingQuoteReplyGenerator } from "./smsBookingQuoteGeneration";
import { createSmsBookingQuoteStore, SMS_BOOKING_QUOTE_ACTION, SMS_BOOKING_QUOTE_CHANNEL, SMS_QUOTE_BOOKING_ORIGIN } from "./smsBookingQuoteStore";
import type { SmsBookingQuoteFields, SmsBookingQuoteState, SmsBookingQuoteUpdate } from "./smsBookingQuote";

// Only infrastructure is mocked. Qualification, generation validation, canonical
// pricing/link creation, transactions, receipt/task/history and dispatch are real.
const forbidden = vi.hoisted(() => ({
  getDb: vi.fn(() => { throw Error("Forbidden application database acquisition"); }),
  sendSms: vi.fn(() => { throw Error("Forbidden alternate sender"); }),
  runInitialLeadDraft: vi.fn(() => { throw Error("Forbidden live model"); }),
  broadcast: vi.fn(() => { throw Error("Forbidden application broadcast"); }),
}));
vi.mock("../db", () => ({ getDb: forbidden.getDb }));
vi.mock("../openphone", () => ({ sendSms: forbidden.sendSms }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: forbidden.broadcast }));
vi.mock("./claudeAgentClient", async importOriginal => ({
  ...await importOriginal<typeof import("./claudeAgentClient")>(), runInitialLeadDraft: forbidden.runInitialLeadDraft,
}));

const NOW = Date.parse("2026-11-17T18:00:00.000Z");
const PHONE = "+13015550123", LINE = "PN-synthetic-cs", LINE_TWO = "PN-synthetic-other";
const BUSINESS = "+12028885362", BUSINESS_TWO = "+19347898077";
const NAME = "María García", ADDRESS = "123 Synthetic Street, Washington, DC 20001";
/** Token trim: the model sees who/what/when per turn plus turnIndex; saved metadata stays out. */
const modelTurn = (turn: any, turnIndex: number) => ({ turnIndex, role: turn.role, content: turn.content,
  ...(turn.ts != null ? { ts: turn.ts } : {}), ...(typeof turn.senderName === "string" && turn.senderName.trim() ? { senderName: turn.senderName } : {}),
  ...(Array.isArray(turn.media) && turn.media.length ? { attachments: turn.media.length } : {}) });
const KNOWLEDGE = "Complete approved synthetic company text for offline transport verification. Customer preferences are not verified availability.";
const OWNER = { id: "17", name: "Sam" }, OTHER = { id: "18", name: "Sam" };
const pricing: CallBookingQuotePricing = {
  pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5,
  maidCount: 1, hourCount: 1, extras: [], recurrence: "biweekly",
};
const fullFields: SmsBookingQuoteFields = {
  ...pricing, customerName: NAME, address: ADDRESS, requestedLocalDate: "2026-11-20", requestedLocalTime: "10:30", extrasConfirmed: true,
};
const FULL_TEXT = `Please send my new cleaning quote link. My name is ${NAME}, ${ADDRESS}, Friday November 20 at 10:30 am. Deep home cleaning, 3 bedrooms, 2 bathrooms, House, condition 5, biweekly, no extras confirmed.`;
const QUOTE_TEMPLATE = "Your first cleaning quote is {{firstCleaningPrice}}. Future visits: {{futureVisitPrice}}. Extras: {{extras}}.";
const LINK_TEMPLATE = `${QUOTE_TEMPLATE} Review and complete your booking here: {{bookingLink}}. This is a quote, not a reservation.`;
const FOLLOWUP_TITLE = "Follow up on cleaning booking link";
const FOLLOWUP_ITEM = "Review the customer's booking-link completion";
const MISSING_CONDITION_QUESTION = {
  en: "How much cleaning does it need (1 to 10)?\n1 = already clean, 5 = normal, 10 = heavy buildup.",
  es: "¿Cuánta limpieza necesita (del 1 al 10)?\n1 = limpio, 5 = normal, 10 = mucha suciedad.",
};
const STALE_PAGE_RECAP = "Thanks, María. Review the details and complete your booking on the page.";
const MISSING_HOME_CASES = (["standard", "deep", "moveout"] as const).flatMap(serviceId =>
  (["home", "hourly"] as const).flatMap(pricingMode =>
    (["en", "es"] as const).map(language => ({ serviceId, pricingMode, language }))));
const DEFAULT_HOME_CASES = (["standard", "deep", "moveout"] as const).flatMap(serviceId =>
  (["one-time", "weekly", "biweekly", "monthly"] as const).map(recurrence => ({ serviceId, recurrence })));
function missingHomeFixture(serviceId: CallBookingQuotePricing["serviceId"], pricingMode: CallBookingQuotePricing["pricingMode"]) {
  const completePricing: CallBookingQuotePricing = { ...pricing, serviceId, pricingMode, bedrooms: 4, bathrooms: 3, condition: 7,
    maidCount: pricingMode === "hourly" ? 2 : 1, hourCount: pricingMode === "hourly" ? 4 : 1,
    recurrence: "weekly", extras: [{ id: "inside-fridge", quantity: 2 }, { id: "inside-oven", quantity: 1 }] };
  const fields: SmsBookingQuoteFields = { ...fullFields, ...completePricing,
    requestedLocalDate: "2026-11-23", requestedLocalTime: "14:45" };
  delete fields.homeType;
  const text = `Please send my new ${serviceId} ${pricingMode} cleaning quote link. My name is ${NAME}, ${ADDRESS}, Monday November 23 at 2:45 pm. `
    + "4 bedrooms, 3 bathrooms, condition 7, weekly cleaning. Two Inside Fridge and one Inside Oven, extras confirmed."
    + (pricingMode === "hourly" ? " I want 2 maids for 4 hours." : "");
  return { completePricing, fields, text };
}
type Row = Record<string, any>;
type Fault = "none" | "funnel" | "state-insert" | "state-save" | "task-insert" | "task-save" | "receipt-insert" | "receipt-prepare" | "acceptance-save";

/** Explicit MySQL port, modeled on the canonical task/call application tests.
 * Transaction snapshot rollback, unique indexes, detached SELECTs, lock checks,
 * and narrow SQL branches prevent an unimplemented query from passing silently. */
function transactionalDb() {
  let state: { sessions: Row[]; drafts: Row[]; cards: Row[]; funnels: Row[]; optouts: Row[]; nativeBookings: Row[]; next: number } = {
    sessions: [], drafts: [], cards: [], funnels: [], optouts: [], nativeBookings: [{ id: 81, status: "untouched" }], next: 100,
  };
  const dialect = new MySqlDialect(), queries: Array<{ sql: string; params: any[] }> = [], unhandled: string[] = [];
  const writes: Array<{ table: string; kind: string }> = [], events: string[] = [];
  let tail = Promise.resolve(), depth = 0, fault: Fault = "none";
  const fail = (target: Fault) => {
    if (fault === target) { events.push(`fault:${target}`); throw Error(`Injected ${target} persistence failure`); }
  };
  const unknown = (text: string): never => { unhandled.push(text); throw Error(`Unhandled synthetic SQL: ${text}`); };
  const read = (rows: Row[]) => [structuredClone(rows)];
  function insert(table: any, inTransaction: boolean) {
    const name = getTableName(table);
    if (!["madison_sms_drafts", "ops_chat_messages", "booking_funnel_records"].includes(name)) return unknown(`INSERT ${name}`);
    return { async values(values: Row) {
      expect(inTransaction).toBe(true);
      writes.push({ table: name, kind: values.quickAction ?? "insert" });
      if (name === "madison_sms_drafts") {
        fail("receipt-insert");
        if (state.drafts.some(row => row.inboundOpenPhoneId === values.inboundOpenPhoneId)) throw Object.assign(Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
      } else if (name === "booking_funnel_records") {
        fail("funnel");
        if (state.funnels.some(row => row.publicFunnelNumber === values.publicFunnelNumber || row.idempotencyKey === values.idempotencyKey)) throw Object.assign(Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
      } else {
        if (![taskAction, SMS_BOOKING_QUOTE_ACTION].includes(values.quickAction)) return unknown(`INSERT ops_chat_messages ${values.quickAction}`);
        fail(values.quickAction === taskAction ? "task-insert" : "state-insert");
        if (values.activeDedupKey && state.cards.some(row => row.activeDedupKey === values.activeDedupKey)) throw Object.assign(Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
      }
      const id = ++state.next, target = name === "madison_sms_drafts" ? state.drafts : name === "booking_funnel_records" ? state.funnels : state.cards;
      target.push({ id, ...structuredClone(values) }); events.push(`insert:${name}`);
      return [{ insertId: id, affectedRows: 1 }];
    } };
  }
  async function execute(query: any, inTransaction: boolean) {
    const q = dialect.sqlToQuery(query); queries.push(q);
    const s = q.sql.replace(/\s+/g, " ").trim(), p = q.params;
    if (s.endsWith("FOR UPDATE")) expect(inTransaction).toBe(true);
    if (s.startsWith("SELECT")) {
      if (/^SELECT (?:id|\*) FROM madison_sms_drafts WHERE inboundOpenPhoneId = \?(?: FOR UPDATE)?$/.test(s)) return read(state.drafts.filter(row => row.inboundOpenPhoneId === p[0]));
      if (s === "SELECT * FROM madison_sms_drafts WHERE id = ? FOR UPDATE") return read(state.drafts.filter(row => row.id === p[0]));
      if (s === "SELECT * FROM conversation_sessions WHERE id = ? FOR UPDATE") return read(state.sessions.filter(row => row.id === p[0]));
      if (s === "SELECT id FROM sms_opt_outs WHERE phone = ?") return read(state.optouts.filter(row => row.phone === p[0]));
      if (/^SELECT (?:id|\*) FROM ops_chat_messages WHERE activeDedupKey = \?(?: FOR UPDATE)?$/.test(s)) return read(state.cards.filter(row => row.activeDedupKey === p[0]));
      if (/^SELECT \* FROM ops_chat_messages WHERE id = \? AND quickAction = \?(?: FOR UPDATE)?$/.test(s)) return read(state.cards.filter(row => row.id === p[0] && row.quickAction === p[1]));
      if (s === "SELECT * FROM ops_chat_messages WHERE quickAction = ? AND channel = 'command' ORDER BY id DESC") return read(state.cards.filter(row => row.quickAction === p[0] && row.channel === "command").sort((a, b) => b.id - a.id));
      return unknown(s);
    }
    expect(inTransaction).toBe(true);
    if (s === "UPDATE ops_chat_messages SET metadata = ?, lastActivityAt = ? WHERE id = ? AND activeDedupKey = ? AND quickAction = ? AND channel = ? AND sessionId = ?") {
      fail("state-save"); writes.push({ table: "ops_chat_messages", kind: "state-update" });
      const row = state.cards.find(row => row.id === p[2] && row.activeDedupKey === p[3] && row.quickAction === p[4] && row.channel === p[5] && row.sessionId === p[6]);
      if (!row) return [{ affectedRows: 0 }];
      row.metadata = p[0]; row.lastActivityAt = p[1]; return [{ affectedRows: 1 }];
    }
    // Owner, 2026-12-01 (#18): an unreadable saved quote is set aside (dismissed, which frees its key).
    if (s === "UPDATE ops_chat_messages SET cardStatus = 'dismissed', activeDedupKey = NULL WHERE id = ? AND quickAction = ? AND channel = ?") {
      writes.push({ table: "ops_chat_messages", kind: "quote-set-aside" });
      const row = state.cards.find(row => row.id === p[0] && row.quickAction === p[1] && row.channel === p[2]);
      if (!row) return [{ affectedRows: 0 }];
      row.cardStatus = "dismissed"; row.activeDedupKey = null; return [{ affectedRows: 1 }];
    }
    if (s === "UPDATE ops_chat_messages SET metadata = ?, lastActivityAt = ? WHERE id = ? AND quickAction = ?") {
      fail("task-save"); writes.push({ table: "ops_chat_messages", kind: "task-update" });
      const row = state.cards.find(row => row.id === p[2] && row.quickAction === p[3]);
      if (!row) return [{ affectedRows: 0 }];
      row.metadata = p[0]; row.lastActivityAt = p[1]; return [{ affectedRows: 1 }];
    }
    if (s === "UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(? AS JSON)), lastMessageText = ?, lastMessageTs = ?, lastMessageRole = 'assistant', messageCount = messageCount + 1 WHERE id = ? AND leadPhone = ?") {
      writes.push({ table: "conversation_sessions", kind: "append-accepted-history" });
      const row = state.sessions.find(row => row.id === p[3] && row.leadPhone === p[4]);
      if (!row) return [{ affectedRows: 0 }];
      row.messageHistory = JSON.stringify([...JSON.parse(row.messageHistory), JSON.parse(p[0] as string)]);
      Object.assign(row, { lastMessageText: p[1], lastMessageTs: p[2], lastMessageRole: "assistant", messageCount: row.messageCount + 1 });
      return [{ affectedRows: 1 }];
    }
    if (s === "UPDATE madison_sms_drafts SET errorMessage = ? WHERE id = ? AND capability = ? AND status IN ('TOOLS_RUNNING', 'SENDING') AND outboundOpenPhoneId IS NULL AND sentAt IS NULL AND (errorCode IS NULL OR errorCode <> 'SUBMISSION_UNCERTAIN')") {
      writes.push({ table: "madison_sms_drafts", kind: "failure-detail" });
      const row = state.drafts.find(row => row.id === p[1] && row.capability === p[2]
        && ["TOOLS_RUNNING", "SENDING"].includes(row.status) && !row.outboundOpenPhoneId && !row.sentAt && row.errorCode !== "SUBMISSION_UNCERTAIN");
      if (!row) return [{ affectedRows: 0 }];
      row.errorMessage = p[0]; return [{ affectedRows: 1 }];
    }
    if (s === "UPDATE madison_sms_drafts SET capabilityResult = ?, updatedAt = NOW(3) WHERE id = ? AND capability = ?") {
      writes.push({ table: "madison_sms_drafts", kind: "failure-review" });
      const row = state.drafts.find(row => row.id === p[1] && row.capability === p[2]);
      if (!row) return [{ affectedRows: 0 }];
      row.capabilityResult = JSON.parse(p[0] as string); row.updatedAt = new Date(NOW);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE madison_sms_drafts SET status = 'SENDING', generatedDraft = ?") && s.endsWith("WHERE id = ? AND capability = ? AND status = 'TOOLS_RUNNING'")) {
      fail("receipt-prepare"); writes.push({ table: "madison_sms_drafts", kind: "prepare" });
      const row = state.drafts.find(row => row.id === p[3] && row.capability === p[4] && row.status === "TOOLS_RUNNING");
      if (!row) return [{ affectedRows: 0 }];
      Object.assign(row, { status: "SENDING", generatedDraft: p[0], approvedText: p[1], capabilityResult: JSON.parse(p[2] as string) });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE madison_sms_drafts SET status = 'SENT', outboundOpenPhoneId = ?") && s.endsWith("WHERE id = ? AND capability = ? AND status = 'SENDING'")) {
      fail("acceptance-save"); writes.push({ table: "madison_sms_drafts", kind: "accept" });
      const row = state.drafts.find(row => row.id === p[1] && row.capability === p[2] && row.status === "SENDING");
      if (!row) return [{ affectedRows: 0 }];
      Object.assign(row, { status: "SENT", outboundOpenPhoneId: p[0], sentAt: new Date(NOW), errorStage: null, errorCode: null });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("UPDATE madison_sms_drafts SET status = 'DISMISSED', errorStage = 'GATE', errorCode = ?") && s.includes("WHERE id = ? AND capability = ?")) {
      const beforeSubmission = s.endsWith("AND (errorCode IS NULL OR errorCode <> 'SUBMISSION_UNCERTAIN')");
      const freshOnly = s.endsWith("AND status = 'TOOLS_RUNNING'");
      if (!beforeSubmission && !freshOnly) return unknown(s);
      writes.push({ table: "madison_sms_drafts", kind: "suppress" });
      const row = state.drafts.find(row => row.id === p[1] && row.capability === p[2] && (beforeSubmission
        ? ["TOOLS_RUNNING", "SENDING"].includes(row.status) && !row.outboundOpenPhoneId && !row.sentAt && row.errorCode !== "SUBMISSION_UNCERTAIN"
        : row.status === "TOOLS_RUNNING"));
      if (!row) return [{ affectedRows: 0 }];
      Object.assign(row, { status: "DISMISSED", errorCode: p[0], errorStage: "GATE" }); return [{ affectedRows: 1 }];
    }
    if (s === "UPDATE madison_sms_drafts SET errorStage = 'SEND', errorCode = 'SUBMISSION_UNCERTAIN', updatedAt = NOW(3) WHERE id = ? AND capability = ? AND status = 'SENDING'") {
      writes.push({ table: "madison_sms_drafts", kind: "uncertain" });
      const row = state.drafts.find(row => row.id === p[0] && row.capability === p[1] && row.status === "SENDING");
      if (!row) return [{ affectedRows: 0 }];
      row.errorStage = "SEND"; row.errorCode = "SUBMISSION_UNCERTAIN"; return [{ affectedRows: 1 }];
    }
    return unknown(s);
  }
  const tx: any = { insert: (table: any) => insert(table, true), execute: (query: any) => execute(query, true) };
  const db: any = {
    insert: (table: any) => insert(table, false), execute: (query: any) => execute(query, false),
    async transaction(fn: any) {
      let release!: () => void;
      const prior = tail; tail = new Promise<void>(resolve => { release = resolve; }); await prior;
      const snapshot = structuredClone(state); depth++; events.push("begin");
      try { const result = await fn(tx); events.push("commit"); return result; }
      catch (error) { state = snapshot; events.push("rollback"); throw error; }
      finally { depth--; release(); }
    },
  };
  return { db, queries, writes, events, unhandled, state: () => state, transactions: () => depth, setFault: (value: Fault) => { fault = value; } };
}
const memories: ReturnType<typeof transactionalDb>[] = [];
const leftOut = (h: { tasks: () => Array<{ items: Array<{ title: string }> }> }) => h.tasks().some(task => task.items.some(item => item.title.includes("No quote was sent")));
function harness(reuseFactories = false) {
  const memory = transactionalDb(); memories.push(memory);
  let sequence = 0, queued: any = null, afterModel: (() => void) | undefined;
  let transport: (() => Promise<{ success: boolean; messageId?: string }>) | undefined;
  let config: any = { startAt: NOW - 60_000, allowedPhone: PHONE, testCustomerOverride: false, scope: "all_customers" };
  const addSession = (id: number, line = LINE, phone = PHONE, name: string | null = NAME) => {
    memory.state().sessions.push({ id, leadPhone: phone, lastInboundPhoneNumberId: line, smsOptOut: 0, messageCount: 0,
      leadSource: "cs-inbound", csQueue: "Clients", stage: "CS_INBOUND", messageHistory: "[]", customerName: name });
  };
  addSession(7);
  const row = (id = 7) => memory.state().sessions.find(value => value.id === id)!;
  const history = (id = 7): Row[] => JSON.parse(row(id).messageHistory);
  const quoteRows = () => memory.state().cards.filter(value => value.quickAction === SMS_BOOKING_QUOTE_ACTION);
  const quote = (id = 7, line = LINE): SmsBookingQuoteState | null => {
    const found = quoteRows().map(value => JSON.parse(value.metadata).state as SmsBookingQuoteState).find(value =>
      value.sessionId === id && value.receivingPhoneNumberId === line && value.customerPhone === row(id).leadPhone);
    return found ?? null;
  };
  const tasks = () => memory.state().cards.filter(value => value.quickAction === taskAction).map(value => JSON.parse(value.metadata).task);
  const readKnowledge = vi.fn(async () => KNOWLEDGE);
  const runner = vi.fn(async (_options: { systemPrompt: string; userPrompt: string }) => {
    if (queued === null) throw Error("No synthetic model output queued");
    const value = queued; queued = null; afterModel?.();
    return { finalSmsText: typeof value === "string" ? value : JSON.stringify(value) };
  });
  const send = vi.fn(async (input: { to: string; fromNumberId: string; content: string }): Promise<{ success: boolean; messageId?: string }> => {
    expect(memory.transactions()).toBe(0); expect(memory.events.at(-1)).toBe("commit");
    const draft = memory.state().drafts.find(value => value.status === "SENDING" && value.generatedDraft === input.content);
    expect(draft, "the finalized exact SMS must already be durable before provider submission").toBeDefined();
    expect(draft!.capability).toBe(capability); expect(draft!.approvedText).toBe(input.content);
    const binding = draft!.resolvedContext as CustomerSmsBinding;
    expect(input.to).toBe(binding.fromPhone); expect(input.fromNumberId).toBe(binding.receivingPhoneNumberId);
    if (draft!.capabilityResult.taskId !== null) {
      const task = tasks().find(value => value.id === draft!.capabilityResult.taskId);
      expect(task).toMatchObject({ status: "unclaimed", sourceMessageId: binding.providerMessageId, reply: { text: input.content, status: "prepared", providerMessageId: null } });
    }
    if (input.content.includes(`${SMS_QUOTE_BOOKING_ORIGIN}/book/`)) {
      const saved = quote(binding.sessionId, binding.receivingPhoneNumberId)!;
      expect(saved).toMatchObject({ version: 1, customerPhone: input.to, receivingPhoneNumberId: input.fromNumberId });
      expect(saved.link).not.toBeNull();
      const matching = memory.state().funnels.filter(value => value.publicFunnelNumber === saved.link!.token);
      expect(matching).toHaveLength(1);
      expect(matching[0]).toMatchObject({ stage: "lead", customerPhone: input.to, firstCleaningTotalCents: saved.link!.firstCleaningTotalCents });
      expect(input.content).toContain(`${SMS_QUOTE_BOOKING_ORIGIN}${saved.link!.urlPath}`);
    }
    memory.events.push("provider-preconditions-verified");
    if (transport) return transport();
    return { success: true, messageId: `synthetic-outbound-${send.mock.calls.length}` };
  });
  const stores = () => {
    const quoteStore = createSmsBookingQuoteStore(memory.db);
    return { quoteStore, taskStore: createClaudeCustomerTasksStore(memory.db, { preparePlan: createSmsBookingQuotePlanPreparer(quoteStore, () => NOW) }) };
  };
  const service = () => {
    const { quoteStore, taskStore } = stores();
    return createClaudeCustomerSmsService({
      config: () => config,
      readSession: async id => {
        const value = row(id); if (!value) return null;
        return { contact: { sessionId: String(id), rawPhone: value.leadPhone, phone: value.leadPhone, displayName: value.customerName, contactGap: null },
          messageHistory: value.messageHistory, lastInboundPhoneNumberId: value.lastInboundPhoneNumberId,
          leadSource: value.leadSource, smsOptOut: value.smsOptOut, csQueue: value.csQueue };
      },
      readReceivingLine: async id => { if (id === LINE) return BUSINESS; if (id === LINE_TWO) return BUSINESS_TWO; throw Error("Unknown synthetic receiving line"); },
      generate: createClaudeCustomerSmsGeneratorWithReply(createSmsBookingQuoteReplyGenerator({ runner, readKnowledge, smsBookingQuote: { readState: quoteStore.read } })),
      store: taskStore, send,
    });
  };
  // Default: fresh factories for each inbound; the bounded reuse control keeps the
  // same complete service alive without resetting any factory or synthetic state.
  const reusedService = reuseFactories ? service() : null;
  const run = (input: CustomerSmsInput) => (reusedService ?? service())(input);
  const append = (text: string, id = 7, line = row(id).lastInboundPhoneNumberId): CustomerSmsInput => {
    const providerMessageId = `synthetic-inbound-${++sequence}`, value = row(id);
    const turns = history(id);
    turns.push({ role: "user", content: text, ts: NOW + sequence, opMsgId: providerMessageId, sessionId: id,
      receivingPhoneNumberId: line, direction: "incoming", from: value.leadPhone, to: [line === LINE ? BUSINESS : BUSINESS_TWO] });
    value.messageHistory = JSON.stringify(turns); value.messageCount++; value.lastInboundPhoneNumberId = line;
    return { sessionId: id, providerMessageId, fromPhone: value.leadPhone, receivingPhoneNumberId: line, inboundText: text,
      createdAt: new Date(NOW).toISOString(), receivedAt: NOW + sequence, direction: "incoming", isCleaner: false };
  };
  function output(input: CustomerSmsInput, fields: SmsBookingQuoteFields = {}, action: SmsBookingQuoteUpdate["action"] = "link", extra: Row = {}) {
    const turns = history(input.sessionId), index = turns.findIndex(turn => turn.opMsgId === input.providerMessageId);
    return { replyText: "Thanks, María. Here are the details for your review.", task: null, bookingQuote: {
      action, intentEvidenceQuote: input.inboundText, fields: structuredClone(fields),
      bookingIntent: { kind: "asked_to_book", customerTurnIndex: index }, // Owner, 2026-12-08: a booking needs the customer's own request to book (here: the current text).
      evidence: Object.fromEntries(Object.keys(fields).map(key => [key, { turnIndex: index, quote: input.inboundText }])),
    }, ...extra };
  }
  async function turn(text = FULL_TEXT, fields: SmsBookingQuoteFields = fullFields, action: SmsBookingQuoteUpdate["action"] = "link", extra: Row = {}, id = 7, line?: string) {
    const input = append(text, id, line); queued = output(input, fields, action, extra);
    return { input, result: await run(input) };
  }
  return { ...memory, addSession, row, history, quoteRows, quote, tasks, send, runner, readKnowledge, stores, run, append, output, turn,
    queue: (value: any) => { queued = value; }, afterModel: (fn: (() => void) | undefined) => { afterModel = fn; },
    setTransport: (value: typeof transport) => { transport = value; },
    changeConfig: (value: any) => { config = value; }, config: () => config };
}
function expectAcceptedHistory(h: ReturnType<typeof harness>, input: CustomerSmsInput) {
  const draft = h.state().drafts.find(value => value.inboundOpenPhoneId === input.providerMessageId)!;
  const submitted = h.send.mock.calls.find(([value]) => value.content === draft.generatedDraft)![0];
  const accepted = h.history(input.sessionId).filter(value => value.opMsgId === draft.outboundOpenPhoneId);
  expect(accepted).toHaveLength(1);
  expect(accepted[0]).toMatchObject({ role: "assistant", content: submitted.content, fromNumberId: input.receivingPhoneNumberId, to: [input.fromPhone] });
  expect(draft).toMatchObject({ status: "SENT", generatedDraft: submitted.content, approvedText: submitted.content });
  expect(draft).not.toHaveProperty("deliveredAt");
}
function expectInternalFailure(h: ReturnType<typeof harness>, input: CustomerSmsInput) {
  expectUnsubmittedFailureReview(h, input, "GENERATION_OR_PERSISTENCE_FAILED");
  const receipt = h.state().drafts.find(value => value.inboundOpenPhoneId === input.providerMessageId)!;
  expect(JSON.parse(receipt.errorMessage).failures).not.toHaveLength(0);
  expect(h.history(input.sessionId).some(turn => turn.content.includes("couldn't finish that response"))).toBe(false);
}
function expectUnsubmittedFailureReview(h: ReturnType<typeof harness>, input: CustomerSmsInput, code: string) {
  const matches = h.tasks().filter(value => value.sourceMessageId === input.providerMessageId);
  expect(matches).toHaveLength(1);
  const task = matches[0], receipt = h.state().drafts.find(value => value.inboundOpenPhoneId === input.providerMessageId)!;
  expect(task).toMatchObject({ title: "Review customer message after reply failure", status: "unclaimed", owner: null,
    sourceText: input.inboundText, sessionId: input.sessionId, customerPhone: input.fromPhone, receivingPhoneNumberId: input.receivingPhoneNumberId,
    items: [{ id: "item-1", title: "Review the unanswered customer message and follow up", evidenceQuote: input.inboundText, completedBy: null, completedAt: null }],
    reply: { text: "No customer reply was submitted.", status: "suppressed", providerMessageId: null } });
  expect(receipt).toMatchObject({ status: "DISMISSED", errorCode: code, capabilityResult: {
    phase: "claimed", taskId: task.id, failureReviewRecorded: true, failureReviewCode: code, failureReviewText: task.reply.text,
  } });
  expect(receipt.generatedDraft ?? null).toBeNull(); expect(receipt.outboundOpenPhoneId ?? null).toBeNull(); expect(receipt.sentAt ?? null).toBeNull();
  expect(h.history(input.sessionId).some(turn => turn.role === "assistant" && turn.content === task.reply.text)).toBe(false);
}
function canonicalInput(fields = fullFields) {
  const { customerName, address, requestedLocalDate, requestedLocalTime } = fields;
  return { customerName: customerName!, customerPhone: PHONE, address: address!, requestedLocalDate: requestedLocalDate!, requestedLocalTime: requestedLocalTime!,
    pricing: { ...pricing, bedrooms: fields.bedrooms!, extras: fields.extras!, condition: fields.condition!, recurrence: fields.recurrence! }, notes: fields.notes ?? [] };
}

beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Forbidden network access"); }));
});
afterEach(() => {
  for (const memory of memories.splice(0)) {
    expect(memory.unhandled).toEqual([]); expect(memory.transactions()).toBe(0);
    expect(memory.state().nativeBookings).toEqual([{ id: 81, status: "untouched" }]);
    expect(memory.state().sessions.every(row => row.stage === "CS_INBOUND")).toBe(true);
    expect(memory.state().funnels.every(row => row.stage === "lead")).toBe(true);
  }
  expect(forbidden.getDb).not.toHaveBeenCalled(); expect(forbidden.sendSms).not.toHaveBeenCalled();
  expect(forbidden.runInitialLeadDraft).not.toHaveBeenCalled(); expect(forbidden.broadcast).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe("SMS new-booking quote application: real generator → qualification → canonical link → original task/receipt → one sender", () => {
  it("keeps the last valid pricing state after an invalid model price and asks the first missing booking fact on the next quote message", async () => {
    const h = harness(), collected = { ...pricing, extrasConfirmed: true };
    expect((await h.turn("Deep home cleaning, 3 bedrooms, 2 bathrooms, House, condition 5, biweekly; no extras confirmed.", collected, "collect")).result.outcome).toBe("accepted");
    const before = structuredClone(h.quote());
    // A reply that is still unusable (no reply text). Owner, 2026-12-02: a template or price in the reply no longer is.
    const bad = await h.turn("What is the price", {}, "quote", { replyText: " " });
    expect(bad.result.outcome).toBe("failed"); expectInternalFailure(h, bad.input);
    expect(h.quote()).toEqual(before); expect(h.state().funnels).toEqual([]);
    // Owner, 2026-12-08: a price request gets the price straight away (no link, no booking).
    const next = await h.turn("Please tell me the actual quote price.", {}, "quote", { replyText: "Here's your price." });
    expect(next.result.outcome).toBe("accepted");
    const preview = previewCallBookingQuote({ pricing, extrasConfirmed: true });
    if (!preview.success) throw Error("Expected canonical price");
    // Owner, 2026-12-08 (sales v5): the quote is laid out like the booking confirmation and ends by inviting them to book.
    // New customers (owner-approved 2026-12-13): a price before booking says it is preliminary.
    expect(h.send.mock.calls[1][0].content).toBe(renderSmsBookingPriceOnlyText("Here's your price.", null, createPublicBookingPriceSnapshot(pricing), false, false, {}, { preliminary: true }));
    expect(h.send.mock.calls[1][0].content).toContain(preview.priceFormatted);
    expect(h.send.mock.calls[1][0].content).not.toMatch(/https?:|\/book\//);
    expect(h.send.mock.calls[1][0].content).not.toContain("couldn't finish");
    expect(h.state().funnels).toEqual([]); expect(h.quote()?.link).toBeNull();
    expect(h.tasks()).toHaveLength(1); expect(h.runner).toHaveBeenCalledTimes(4); expectAcceptedHistory(h, next.input);
  });
  it("claims one receipt and records one internal failure without sending for concurrent duplicate deliveries of invalid model output", async () => {
    const h = harness(), input = h.append("What is the price"); h.queue("invalid JSON output");
    const results = await Promise.all([h.run(input), h.run(input), h.run(input)]);
    expect(results.filter(value => value.outcome === "failed")).toHaveLength(1);
    expect(results.filter(value => value.outcome === "duplicate")).toHaveLength(2);
    expectInternalFailure(h, input); expect(h.tasks()).toHaveLength(1);
    expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).not.toHaveBeenCalled();
    expect(h.quoteRows()).toEqual([]); expect(h.state().funnels).toEqual([]);
  });
  it.each(["new-inbound", "human-reply", "global-optout", "session-optout", "line-changed", "phone-changed", "config-changed"])
    ("does not send fallback when %s makes the invalid generation stale or ineligible", async change => {
      const h = harness(), input = h.append("What is the price"); h.queue("invalid JSON output");
      h.afterModel(() => {
        if (change === "new-inbound") h.append("Please wait for my next message.");
        if (change === "human-reply") h.row().messageHistory = JSON.stringify([...h.history(), { role: "assistant", content: "A human answered.", opMsgId: "human-outbound" }]);
        if (change === "global-optout") h.state().optouts.push({ id: 1, phone: PHONE });
        if (change === "session-optout") h.row().smsOptOut = 1;
        if (change === "line-changed") h.row().lastInboundPhoneNumberId = LINE_TWO;
        if (change === "phone-changed") h.row().leadPhone = "+17035559876";
        if (change === "config-changed") h.changeConfig({ ...h.config(), startAt: NOW - 2 });
      });
      expect(await h.run(input)).toEqual({ outcome: "failed" });
      expect(h.send).not.toHaveBeenCalled(); expect(h.quoteRows()).toEqual([]); expect(h.state().funnels).toEqual([]);
      // Staff must know: only an opt-out or a conversation now owned by another phone skips the failure-review task.
      if (["global-optout", "session-optout", "phone-changed"].includes(change)) expect(h.tasks()).toEqual([]);
      else expectInternalFailure(h, input);
    });
  // Owner, 2026-12-08: "What is the price" is answered with the price, never a booking; a booking request still collects
  // the booking details and then books with one complete summary.
  it("gives the price for 'What is the price' without a link or booking; a booking request collects address/date/time, then sends one complete summary", async () => {
    const h = harness();
    // Synthetic, explicit pricing inputs; this is not a reconstruction of Jody's unknown full quote state.
    const selections: CallBookingQuotePricing = { ...pricing, condition: 10, extras: [
      { id: "inside-oven", quantity: 1 }, { id: "interior-windows", quantity: 3 },
      { id: "organizing-hour", quantity: 1 }, { id: "laundry-load", quantity: 3 },
    ] };
    const collect = await h.turn("Deep home clean, 3 bedrooms, 2 bathrooms, House, condition 10, biweekly. Inside oven 1, interior windows 3, organizing 1 hour, laundry 3 loads; those extras are confirmed.",
      { ...selections, extrasConfirmed: true }, "collect");
    expect(collect.result.outcome).toBe("accepted");
    const quote = await h.turn("What is the price", {}, "quote", { replyText: "Here's your price." });
    expect(quote.result.outcome).toBe("accepted");
    const preview = previewCallBookingQuote({ pricing: selections, extrasConfirmed: true });
    if (!preview.success) throw Error("Expected synthetic canonical price");
    const response = h.send.mock.calls[1][0].content;
    // New customers (owner-approved 2026-12-13): a price before booking says it is preliminary.
    expect(response).toBe(renderSmsBookingPriceOnlyText("Here's your price.", null, createPublicBookingPriceSnapshot(selections), false, false, {}, { preliminary: true }));
    expect(response).not.toMatch(/https?:|\/book\//);
    expect(response).toContain(preview.priceFormatted); expect(response).toContain(preview.futureVisitPriceFormatted!);
    expect(response).not.toContain("couldn't finish"); expect(h.tasks()).toEqual([]); expect(h.state().funnels).toEqual([]);
    expect(h.quote()?.fields).not.toHaveProperty("requestedLocalDate"); expectAcceptedHistory(h, quote.input);
    const request = await h.turn("Can you send my booking link?", {}, "link");
    expect(request.result.outcome).toBe("accepted"); expect(h.state().funnels).toEqual([]);
    expect(h.send.mock.calls[2][0].content).toBe("What is the address for your cleaning?");
    expect(h.send.mock.calls[2][0].content).not.toMatch(/couldn't finish|https?:|\$/);
    const linked = await h.turn(`My name is ${NAME}, address ${ADDRESS}, November 20 at 10:30 am. Please show the complete new cleaning quote.`,
      { customerName: NAME, address: ADDRESS, requestedLocalDate: "2026-11-20", requestedLocalTime: "10:30" }, "link");
    expect(linked.result.outcome).toBe("accepted"); expect(h.state().funnels).toHaveLength(1);
    const url = `${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`, content = h.send.mock.calls[3][0].content;
    expect(content).toBe(renderSmsBookingQuoteSummary({ ...canonicalInput(), pricing: selections }, createPublicBookingPriceSnapshot(selections), url));
    expect(content).toContain(preview.priceFormatted); expect(content).toContain(preview.futureVisitPriceFormatted!);
    for (const extra of ["Inside Oven", "Interior Windows", "One Hour of Organizing", "Laundry"]) expect(content).toContain(extra);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([url]); expect(h.tasks()).toHaveLength(1);
    // Owner, 2026-12-08 (sales v3): the booking request with the address missing gets one feedback round; this harness has
    // no second answer (two more runner calls including the existing retry), so the last-resort question went out.
    expect(h.runner).toHaveBeenCalledTimes(6); expect(h.send).toHaveBeenCalledTimes(4); expectAcceptedHistory(h, linked.input);
  });
  it.each([
    { field: "customerName", question: "What name would you like to use for your cleaning quote?" },
    { field: "address", question: "What is the address for your cleaning?" },
    { field: "requestedLocalDate", question: "Which upcoming date would you prefer for your cleaning?" },
    { field: "requestedLocalTime", question: "What time would you prefer for your cleaning?" },
  ] as const)("keeps $field required to book (link) and not to price (quote) through the actual composed application", async ({ field, question }) => {
    for (const action of ["quote", "link"] as const) {
      const h = harness(), fields = { ...fullFields }; delete fields[field];
      if (field === "customerName") h.row().customerName = null;
      const replyText = `Got it, María. ${question}`;
      const value = await h.turn(FULL_TEXT, fields, action, { replyText: action === "quote" ? replyText : STALE_PAGE_RECAP });
      expect(value.result).toEqual({ outcome: "accepted" }); expect(h.send).toHaveBeenCalledTimes(1);
      const content = h.send.mock.calls[0][0].content;
      // Owner, 2026-12-08: a price request gets the price even without booking details; booking asks for the missing one.
      // Sales v5: the quote shows the day, time and address the customer already gave (a time only with its day).
      const known = { ...(fields.address ? { address: fields.address } : {}), ...(fields.requestedLocalDate ? { requestedLocalDate: fields.requestedLocalDate,
        ...(fields.requestedLocalTime ? { requestedLocalTime: fields.requestedLocalTime } : {}) } : {}) };
      expect(content).toBe(action === "quote" ? renderSmsBookingPriceOnlyText(replyText, null, createPublicBookingPriceSnapshot(pricing), false, false, known, { preliminary: true }) : question); // preliminary: new customers (2026-12-13)
      if (action === "link") { expect(content.match(/\?/g)).toHaveLength(1); expect(content).not.toMatch(/\$/); }
      expect(content).not.toMatch(/https?:|\/book\/|\{\{|complete your booking/i);
      expect(h.quote()?.fields).not.toHaveProperty(field); expect(h.quote()?.link).toBeNull();
      expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]);
      // Owner, 2026-12-08 (sales v3): booking with a detail missing gets one feedback round (no second answer here).
      expect(h.runner).toHaveBeenCalledTimes(action === "link" ? 3 : 1); expectAcceptedHistory(h, value.input);
    }
  });
  it("collects a multi-turn quote durably, never invents empty extras or re-asks known name/address/time, and matches call/shared canonical prices exactly", async () => {
    const h = harness();
    const first = await h.turn(`I want a new deep home cleaning quote. My name is ${NAME}. The address is ${ADDRESS}, Friday November 20 at 10:30 am.`, {
      customerName: NAME, address: ADDRESS, requestedLocalDate: "2026-11-20", requestedLocalTime: "10:30", pricingMode: "home", serviceId: "deep",
    }, "collect", { replyText: "How many bedrooms and bathrooms are there?" });
    expect(first.result).toEqual({ outcome: "accepted" }); expect(h.state().funnels).toEqual([]);
    expect(h.quote()?.fields).not.toHaveProperty("extras"); expect(h.quote()?.fields).not.toHaveProperty("recurrence");
    expect(h.quote()?.fields.homeType).toBe("House"); expect(h.quote()?.evidence).not.toHaveProperty("homeType");
    const quoteId = h.quote()!.quoteId;
    const second = await h.turn("It is a House with 3 bedrooms and 2 bathrooms. Condition 5, biweekly cleaning please.", {
      homeType: "House", bedrooms: 3, bathrooms: 2, condition: 5, recurrence: "biweekly",
    }, "collect", { replyText: "Would you like any add-ons, or no extras?" });
    expect(second.result).toEqual({ outcome: "accepted" }); expect(h.quote()?.fields).not.toHaveProperty("extras");
    expect(h.quote()?.evidence.homeType).toEqual({ turnIndex: 2, quote: second.input.inboundText });
    const prompt = JSON.parse(h.runner.mock.calls[1][0].userPrompt);
    expect(prompt.context.smsBookingQuote.state).toMatchObject({ quoteId, fields: { customerName: NAME, address: ADDRESS, requestedLocalTime: "10:30" } });
    expect(prompt.context.originalConversation).toHaveLength(3); expect(prompt.context.originalConversation[1].role).toBe("assistant");
    expect(prompt.context).not.toHaveProperty("knowledgeBase");
    expect(h.runner.mock.calls[1][0].systemPrompt.endsWith(`${CLAUDE_KNOWLEDGE_BASE_HEADING}${KNOWLEDGE}`)).toBe(true);
    expect(h.runner.mock.calls[1][0].systemPrompt).toContain("COMPLETE CURRENT CS WRITING PROMPT");
    expect(h.runner.mock.calls[1][0].systemPrompt).toContain("never repeat known usable fields");
    // Owner, 2026-12-08: booking (link) is the action that creates the booking link; "quote" alone is price only.
    const third = await h.turn("No extras. Please show my quote.", { extras: [], extrasConfirmed: true }, "link", { quoteTextTemplate: QUOTE_TEMPLATE });
    expect(third.result).toEqual({ outcome: "accepted" }); expect(h.state().funnels).toHaveLength(1);
    expect(h.quote()).toMatchObject({ quoteId, revision: 3, fields: fullFields });
    const thirdLink = structuredClone(h.quote()!.link!); expect(thirdLink).not.toBeNull();
    expect(h.quote()?.evidence.extras).toEqual({ turnIndex: 4, quote: third.input.inboundText });
    const preview = previewCallBookingQuote({ pricing, extrasConfirmed: true }); expect(preview.success).toBe(true);
    if (!preview.success) throw Error("Canonical fixture must preview successfully");
    const quoteReply = h.send.mock.calls[2][0].content;
    expect(quoteReply).toContain(preview.priceFormatted); expect(quoteReply).toContain(preview.futureVisitPriceFormatted!);
    expect(quoteReply).toContain("No add-ons selected"); expect(quoteReply).toContain(`${SMS_QUOTE_BOOKING_ORIGIN}${thirdLink.urlPath}`);
    expect(h.tasks()).toHaveLength(1); expect(h.tasks()[0].sourceMessageId).toBe(third.input.providerMessageId);
    const fourth = await h.turn("Yes, please send my new cleaning booking link.", {}, "link", { quoteTextTemplate: LINK_TEMPLATE });
    expect(fourth.result).toEqual({ outcome: "accepted" }); expect(h.state().funnels).toHaveLength(1); expect(h.tasks()).toHaveLength(2);
    expect(h.quote()?.link).toEqual(thirdLink); expect(h.send.mock.calls[3][0].content).toBe(quoteReply);
    expect(h.tasks()[1]).toMatchObject({ title: FOLLOWUP_TITLE, status: "unclaimed", sourceMessageId: fourth.input.providerMessageId,
      items: [{ title: FOLLOWUP_ITEM, evidenceQuote: fourth.input.inboundText, completedBy: null, completedAt: null }],
      reply: { text: h.send.mock.calls[3][0].content, status: "sent" } });
    const funnel = h.state().funnels[0], snapshot = createPublicBookingPriceSnapshot(pricing);
    expect(funnel).toMatchObject({ customerName: NAME, customerPhone: PHONE, address: ADDRESS, requestedLocalDate: "2026-11-20", requestedLocalTime: "10:30",
      stage: "lead", source: "customer-booking-link", bookedByAgentName: "Instinct · AI SMS", extras: [], priceSnapshot: snapshot,
      firstCleaningTotalCents: preview.firstCleaningTotalCents, futureVisitTotalCents: preview.futureVisitTotalCents });
    const sharedRows: Row[] = [];
    await createCustomerBookingLink({ insert: () => ({ values: async (value: Row) => { sharedRows.push(value); return [{ affectedRows: 1 }]; } }) } as any,
      canonicalInput(), { agentId: null, agentName: "Synthetic shared-service control" }, () => {});
    expect(funnel.priceSnapshot).toEqual(sharedRows[0].priceSnapshot);
    expect(h.quote()).toMatchObject({ quoteId, revision: 4, link: { token: funnel.publicFunnelNumber, firstCleaningTotalCents: preview.firstCleaningTotalCents } });
    for (const value of [first, second, third, fourth]) expectAcceptedHistory(h, value.input);
    expect(h.runner).toHaveBeenCalledTimes(4); expect(h.send).toHaveBeenCalledTimes(4); expect(h.readKnowledge).toHaveBeenCalledTimes(4);
    expect(h.send.mock.calls[3][0].content).toContain(`${SMS_QUOTE_BOOKING_ORIGIN}/book/${funnel.publicFunnelNumber}`);
    expect(h.send.mock.calls[3][0].content).not.toMatch(/\{\{|2026-11-17T|18:00:00|booking (?:code|number|confirmed)|payment complete/i);
    expect(h.quoteRows()).toHaveLength(1); expect(h.quoteRows()[0].channel).toBe(SMS_BOOKING_QUOTE_CHANNEL);
  });

  it.each(["Yes please", "Thats fine", "That's fine"])("fulfills Michael's %j link reply despite history serialization, metadata enrichment and chronological reorder", async text => {
    const h = harness(true), name = "Michael", fields = { ...fullFields, customerName: name };
    h.row().customerName = name;
    const collected = await h.turn(FULL_TEXT.replace(NAME, name), fields, "collect", { replyText: "Would you like the booking link?" });
    expect(collected.result).toEqual({ outcome: "accepted" });
    expect(h.quote()?.fields).toEqual(fields); expect(h.quote()?.link).toBeNull();
    expect(h.tasks()).toEqual([]); expect(h.state().funnels).toEqual([]);
    const input = h.append(text), snapshot = h.row().messageHistory;
    h.queue(h.output(input, {}, "link", { replyText: "Thanks, Michael. Here are the details for your review." }));
    h.afterModel(() => {
      h.row().messageHistory = JSON.stringify(h.history().reverse().map(turn => ({ ...turn,
        senderName: turn.role === "user" ? name : "Instinct", metadata: { delivery: "received", providerEnriched: true },
      })), null, 2);
    });
    expect(await h.run(input)).toEqual({ outcome: "accepted" });
    expect(h.row().messageHistory).not.toBe(snapshot);
    expect(h.quote()).toMatchObject({ quoteId: collected.input.providerMessageId, revision: 2, fields });
    const preview = previewCallBookingQuote({ pricing, extrasConfirmed: true });
    if (!preview.success) throw Error("Expected canonical Michael fixture price");
    expect(h.state().funnels).toHaveLength(1); expect(h.quoteRows()).toHaveLength(1); expect(h.tasks()).toHaveLength(1);
    expect(h.state().funnels[0]).toMatchObject({ customerName: name, customerPhone: PHONE, stage: "lead",
      priceSnapshot: createPublicBookingPriceSnapshot(pricing), firstCleaningTotalCents: preview.firstCleaningTotalCents,
      futureVisitTotalCents: preview.futureVisitTotalCents });
    const content = h.send.mock.calls[1][0].content;
    expect(content).toContain(preview.priceFormatted); expect(content).toContain(preview.futureVisitPriceFormatted!);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`]);
    expect(content).not.toMatch(/couldn't finish|reserved|booking (?:is )?confirmed/i);
    expect(h.tasks()[0]).toMatchObject({ title: FOLLOWUP_TITLE, customerName: name, sourceMessageId: input.providerMessageId,
      items: [{ title: FOLLOWUP_ITEM, evidenceQuote: text }], reply: { text: content, status: "sent" } });
    expect(h.writes.some(write => write.kind === "failure-review")).toBe(false);
    expectAcceptedHistory(h, input); expect(h.runner).toHaveBeenCalledTimes(2); expect(h.send).toHaveBeenCalledTimes(2);
    const before = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(input)).outcome);
    expect(h.state()).toEqual(before); expect(h.runner).toHaveBeenCalledTimes(2); expect(h.send).toHaveBeenCalledTimes(2);
  });

  it.each(MISSING_HOME_CASES)("defaults absent homeType to House and links $serviceId/$pricingMode on the first turn in $language without fabricated evidence", async ({ serviceId, pricingMode, language }) => {
    const h = harness(), fixture = missingHomeFixture(serviceId, pricingMode);
    const first = await h.turn(fixture.text, fixture.fields, "link", {
      replyText: STALE_PAGE_RECAP, quotePresentationLanguage: language,
    });
    expect(first.result).toEqual({ outcome: "accepted" });
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.quote()).toMatchObject({ quoteId: first.input.providerMessageId, revision: 1 });
    expect(h.quote()!.fields).toEqual({ ...fixture.fields, homeType: "House" });
    expect(h.quote()!.evidence).not.toHaveProperty("homeType");
    expect(h.quote()!.fields).toMatchObject({ requestedLocalDate: "2026-11-23", requestedLocalTime: "14:45",
      extras: fixture.completePricing.extras, extrasConfirmed: true, recurrence: "weekly",
      maidCount: pricingMode === "hourly" ? 2 : 1, hourCount: pricingMode === "hourly" ? 4 : 1 });
    if (pricingMode === "hourly") {
      expect(h.quote()!.evidence.maidCount).toEqual({ turnIndex: 0, quote: fixture.text });
      expect(h.quote()!.evidence.hourCount).toEqual({ turnIndex: 0, quote: fixture.text });
    } else {
      expect(h.quote()!.evidence).not.toHaveProperty("maidCount"); expect(h.quote()!.evidence).not.toHaveProperty("hourCount");
    }
    expect(h.quoteRows()).toHaveLength(1); expect(h.state().funnels).toHaveLength(1);
    const preview = previewCallBookingQuote({ pricing: fixture.completePricing, extrasConfirmed: true });
    if (!preview.success) throw Error("Defaulted home-type fixture must preview successfully");
    const funnel = h.state().funnels[0], link = h.quote()!.link!, content = h.send.mock.calls[0][0].content;
    expect(funnel).toMatchObject({ customerName: NAME, customerPhone: PHONE, address: ADDRESS,
      requestedLocalDate: "2026-11-23", requestedLocalTime: "14:45", extras: fixture.completePricing.extras,
      priceSnapshot: createPublicBookingPriceSnapshot(fixture.completePricing),
      firstCleaningTotalCents: preview.firstCleaningTotalCents, futureVisitTotalCents: preview.futureVisitTotalCents,
      stage: "lead", source: "customer-booking-link", bookedByAgentName: "Instinct · AI SMS" });
    expect(link).toMatchObject({ token: funnel.publicFunnelNumber, firstCleaningTotalCents: preview.firstCleaningTotalCents });
    expect(content).toContain(preview.priceFormatted);
    expect(content).toContain(language === "es" ? `Próximas visitas (semanales): ${preview.futureVisitPriceFormatted}.`
      : `Your weekly follow-up cleaning price is ${preview.futureVisitPriceFormatted}.`);
    expect(content).toContain(language === "es" ? "2 × Interior del refrigerador" : "2 × Inside Fridge");
    expect(content).toContain(language === "es" ? "Interior del horno" : "Inside Oven");
    expect(content).not.toContain(STALE_PAGE_RECAP);
    expect(content).not.toMatch(/No add-ons selected|No se seleccionaron|\{\{|house|apartment|townhome|condo|casa|apartamento|condominio|arrival window|ventana de llegada/i);
    expect(content).not.toContain("?");
    const url = `${SMS_QUOTE_BOOKING_ORIGIN}${link.urlPath}`;
    expect(content.split(url)).toHaveLength(2);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
    expect(h.tasks()).toHaveLength(1);
    const task = h.tasks()[0];
    expect(task).toMatchObject({ title: FOLLOWUP_TITLE, status: "unclaimed", owner: null, completionNote: null,
      sourceMessageId: first.input.providerMessageId, sourceText: fixture.text,
      items: [{ title: FOLLOWUP_ITEM, evidenceQuote: fixture.text, completedBy: null, completedAt: null }],
      reply: { text: content, status: "sent", providerMessageId: h.state().drafts[0].outboundOpenPhoneId } });
    expectAcceptedHistory(h, first.input);
    expect(h.runner).toHaveBeenCalledTimes(1); expect(h.readKnowledge).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
    const before = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(first.input)).outcome);
    expect(h.state()).toEqual(before); expect(h.send).toHaveBeenCalledTimes(1); expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it.each(DEFAULT_HOME_CASES)("defaults unknown mode/type for $serviceId/$recurrence without changing canonical prices or inventing customer evidence", async ({ serviceId, recurrence }) => {
    const h = harness(), fixture = missingHomeFixture(serviceId, "home");
    const fields = { ...fixture.fields, recurrence };
    delete fields.pricingMode; delete fields.maidCount; delete fields.hourCount;
    const text = fixture.text.replace(`${serviceId} home`, serviceId).replace("weekly cleaning", `${recurrence} cleaning`);
    const value = await h.turn(text, fields);
    expect(value.result).toEqual({ outcome: "accepted" });
    expect(h.quote()!.fields).toEqual({ ...fields, pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1 });
    expect(h.quote()!.evidence).toEqual(Object.fromEntries(Object.keys(fields).map(key => [key, { turnIndex: 0, quote: text }])));
    const expectedPricing = { ...fixture.completePricing, recurrence }, snapshot = createPublicBookingPriceSnapshot(expectedPricing);
    const preview = previewCallBookingQuote({ pricing: expectedPricing, extrasConfirmed: true });
    if (!preview.success) throw Error("Application-default fixture must preview successfully");
    expect(h.state().funnels).toHaveLength(1); expect(h.quoteRows()).toHaveLength(1); expect(h.tasks()).toHaveLength(1);
    expect(h.state().funnels[0]).toMatchObject({ priceSnapshot: snapshot, firstCleaningTotalCents: preview.firstCleaningTotalCents,
      futureVisitTotalCents: preview.futureVisitTotalCents, stage: "lead" });
    const content = h.send.mock.calls[0][0].content;
    expect(content).toContain(`🧹 Service: ${snapshot.serviceName}`); expect(content).toContain(`💵 Total: ${preview.priceFormatted}`);
    if (recurrence === "one-time") expect(content).not.toMatch(/follow-up cleaning|future-visit|Próximas visitas/);
    else expect(content).toContain(`Your ${recurrence} follow-up cleaning price is ${preview.futureVisitPriceFormatted}.`);
    expect(content).not.toMatch(/home-cleaning quote or|hourly-cleaning quote|house|apartment|townhome|condo|\?/i);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`]);
    expectAcceptedHistory(h, value.input); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
    const before = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(value.input)).outcome);
    expect(h.state()).toEqual(before); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it.each(["Apartment", "Townhome", "Condo"] as const)("preserves a customer-provided %s while defaulting only unknown pricing mode", async homeType => {
    const h = harness(), fields = { ...fullFields, homeType };
    delete fields.pricingMode; delete fields.maidCount; delete fields.hourCount;
    const value = await h.turn(FULL_TEXT.replace("Deep home cleaning", "Deep cleaning").replace("House", homeType), fields);
    expect(value.result).toEqual({ outcome: "accepted" });
    expect(h.quote()?.fields).toMatchObject({ pricingMode: "home", homeType, maidCount: 1, hourCount: 1 });
    expect(h.quote()?.evidence.homeType).toEqual({ turnIndex: 0, quote: value.input.inboundText });
    expect(h.quote()?.evidence).not.toHaveProperty("pricingMode");
    expect(h.state().funnels[0].priceSnapshot).toEqual(createPublicBookingPriceSnapshot({ ...pricing, homeType }));
    expect(h.send.mock.calls[0][0].content).not.toContain(homeType); expectAcceptedHistory(h, value.input);
  });

  it("requires actual counts for explicit hourly after a default home quote, then preserves prior hourly mode/counts on an omitted patch", async () => {
    const h = harness(), fields = { ...fullFields };
    delete fields.pricingMode; delete fields.homeType; delete fields.maidCount; delete fields.hourCount;
    expect((await h.turn(FULL_TEXT.replace("Deep home cleaning", "Deep cleaning").replace(", House", ""), fields)).result).toEqual({ outcome: "accepted" });
    const hourly = await h.turn("Change this new cleaning quote to hourly and send its link.", { pricingMode: "hourly" });
    expect(hourly.result).toEqual({ outcome: "accepted" });
    expect(h.quote()?.fields).toMatchObject({ pricingMode: "hourly", homeType: "House" });
    expect(h.quote()?.fields).not.toHaveProperty("maidCount"); expect(h.quote()?.fields).not.toHaveProperty("hourCount");
    expect(h.send.mock.calls[1][0].content).toBe("How many cleaners would you like for your hourly cleaning?");
    expect(h.send.mock.calls[1][0].content).not.toContain("/book/"); expect(h.state().funnels).toHaveLength(1); expect(h.tasks()).toHaveLength(1);
    const cleaners = await h.turn("For this new hourly cleaning quote I want 2 cleaners; please send the link.", { maidCount: 2 });
    expect(cleaners.result).toEqual({ outcome: "accepted" });
    expect(h.send.mock.calls[2][0].content).toBe("How many hours would you like for your hourly cleaning?");
    expect(h.state().funnels).toHaveLength(1); expect(h.tasks()).toHaveLength(1);
    const complete = await h.turn("I want 4 hours for this new hourly cleaning quote; send its link.", { hourCount: 4 });
    expect(complete.result).toEqual({ outcome: "accepted" });
    const current = structuredClone(h.quote()!);
    expect(current.fields).toMatchObject({ pricingMode: "hourly", maidCount: 2, hourCount: 4, homeType: "House" });
    expect(current.evidence).toMatchObject({ pricingMode: { turnIndex: 2, quote: hourly.input.inboundText },
      maidCount: { turnIndex: 4, quote: cleaners.input.inboundText }, hourCount: { turnIndex: 6, quote: complete.input.inboundText } });
    expect(current.evidence).not.toHaveProperty("homeType");
    expect(h.state().funnels[1].priceSnapshot).toEqual(createPublicBookingPriceSnapshot({ ...pricing, pricingMode: "hourly", maidCount: 2, hourCount: 4 }));
    const repeated = await h.turn("Please repeat that exact new hourly quote link.", {});
    expect(repeated.result).toEqual({ outcome: "accepted" }); expect(h.quote()?.link).toEqual(current.link);
    expect(h.quote()?.fields).toEqual(current.fields); expect(h.quote()?.evidence).toEqual(current.evidence);
    expect(h.state().funnels).toHaveLength(2); expect(h.tasks()).toHaveLength(3); expect(h.send).toHaveBeenCalledTimes(5);
    for (const value of [hourly, cleaners, complete, repeated]) expectAcceptedHistory(h, value.input);
  });

  it.each(["en", "es"] as const)("corrects stale incomplete-link page prose during direct claim/prepare without generation in %s", async language => {
    const h = harness(), fixture = missingHomeFixture("deep", "hourly");
    delete fixture.fields.condition;
    const input = h.append(fixture.text.replace("condition 7, ", ""));
    const store = h.stores().taskStore, binding: CustomerSmsBinding = {
      sessionId: input.sessionId, providerMessageId: input.providerMessageId, fromPhone: PHONE,
      receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS, inboundText: input.inboundText,
      createdAt: NOW, receivedAt: input.receivedAt, customerName: NAME,
      historyHash: createHash("sha256").update(h.row().messageHistory).digest("hex"),
    };
    const claim = await store.claim(binding);
    expect(claim).not.toBeNull();
    const output = h.output(input, fixture.fields, "link"), rawPlan = {
      replyText: STALE_PAGE_RECAP, task: null,
      smsBookingQuote: { previous: null, update: output.bookingQuote, originalConversation: h.history(), quoteTextTemplate: null,
        ...(language === "es" ? { missingQuestionLanguage: "es" as const } : {}) },
    };
    const prepared = await store.prepare(claim!, rawPlan);
    expect(prepared).toEqual({ replyText: MISSING_CONDITION_QUESTION[language], task: null });
    expect(prepared!.replyText).not.toMatch(/complete your booking|booking (?:on|page)|completa.*reserva|https?:|\/book\/|\{\{/i);
    expect(h.quote()!.fields).toEqual({ ...fixture.fields, homeType: "House" });
    expect(h.quote()!.evidence).not.toHaveProperty("homeType"); expect(h.quote()!.fields).not.toHaveProperty("condition");
    expect(h.quote()).toMatchObject({ quoteId: input.providerMessageId, revision: 1, link: null });
    expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]);
    expect(h.state().drafts[0]).toMatchObject({ status: "SENDING", generatedDraft: MISSING_CONDITION_QUESTION[language],
      approvedText: MISSING_CONDITION_QUESTION[language], capabilityResult: { phase: "submission_started", taskId: null } });
    expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled();
    const accepted = await h.send({ to: PHONE, fromNumberId: LINE, content: MISSING_CONDITION_QUESTION[language] });
    expect(accepted.success).toBe(true);
    expect(await store.recordAcceptance(claim!, accepted.messageId!)).toBe(true);
    expectAcceptedHistory(h, input);
    expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]); expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.runner).not.toHaveBeenCalled();
  });

  it.each(["generated", "direct"] as const)("preserves scheduling and task acknowledgment for price-ready incomplete legacy quotes through %s", async path => {
    for (const language of ["en", "es"] as const) for (const pricingMode of ["home", "hourly"] as const)
      for (const withTask of [false, true]) {
        const h = harness(), fields: SmsBookingQuoteFields = { ...pricing, pricingMode,
          maidCount: pricingMode === "hourly" ? 2 : 1, hourCount: pricingMode === "hourly" ? 3 : 1,
          customerName: NAME, requestedLocalDate: "2026-11-18", extrasConfirmed: true };
        const text = `Please prepare my new ${pricingMode} cleaning quote. My name is ${NAME}. Wednesday in the morning. `
          + "Deep cleaning, 3 bedrooms, 2 bathrooms, House, condition 5, biweekly, no extras confirmed."
          + (pricingMode === "hourly" ? " I want 2 cleaners for 3 hours." : "")
          + (withTask ? " Also use gate 1234 for my existing customer access note." : "");
        const input = h.append(text);
        const scheduling = language === "es"
          ? "Entendido: el miércoles por la mañana. ¿A qué hora de la mañana prefieres y cuál es la dirección?"
          : "Got it—Wednesday morning. What exact time that morning would you prefer, and what's the address?";
        const acknowledgment = language === "es"
          ? "Pasaré tu solicitud sobre el código de acceso al equipo."
          : "I'll pass your access-note request to the team.";
        const replyText = withTask ? `${scheduling}\n\n${acknowledgment}` : scheduling;
        const task = withTask ? { title: "Update customer access note", items: [{ title: "Use the requested gate code", evidenceQuote: "use gate 1234" }] } : null;
        // Owner, 2026-12-08: still collecting booking details (a "quote" now gets the price; tested separately).
        const output = h.output(input, fields, "collect", { replyText, task, quoteTextTemplate: QUOTE_TEMPLATE, quotePresentationLanguage: language });
        if (path === "generated") {
          h.queue(output);
          expect(await h.run(input)).toEqual({ outcome: "accepted" });
          expect(h.runner).toHaveBeenCalledTimes(1);
        } else {
          const store = h.stores().taskStore, binding: CustomerSmsBinding = {
            sessionId: input.sessionId, providerMessageId: input.providerMessageId, fromPhone: PHONE,
            receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS, inboundText: input.inboundText,
            createdAt: NOW, receivedAt: input.receivedAt, customerName: NAME,
            historyHash: createHash("sha256").update(h.row().messageHistory).digest("hex"),
          };
          const claim = await store.claim(binding); expect(claim).not.toBeNull();
          const prepared = await store.prepare(claim!, { replyText, task, smsBookingQuote: {
            previous: null, update: output.bookingQuote, originalConversation: h.history(), quoteTextTemplate: null,
          } } as any);
          expect(prepared).toEqual({ replyText, task });
          const accepted = await h.send({ to: PHONE, fromNumberId: LINE, content: prepared!.replyText });
          expect(await store.recordAcceptance(claim!, accepted.messageId!)).toBe(true);
          expect(h.runner).not.toHaveBeenCalled(); expect(h.readKnowledge).not.toHaveBeenCalled();
        }
        expect(h.send.mock.calls).toEqual([[{ to: PHONE, fromNumberId: LINE, content: replyText }]]);
        expect(h.state().drafts[0]).toMatchObject({ status: "SENT", generatedDraft: replyText, approvedText: replyText });
        expect(h.quote()).toMatchObject({ link: null, fields: { requestedLocalDate: "2026-11-18" } });
        expect(h.quote()!.fields).not.toHaveProperty("requestedLocalTime"); expect(h.quote()!.fields).not.toHaveProperty("address");
        expect(h.state().funnels).toEqual([]); expect(h.tasks()).toHaveLength(withTask ? 1 : 0);
        if (withTask) expect(h.tasks()[0]).toMatchObject({ title: task!.title, status: "unclaimed", items: task!.items, reply: { text: replyText, status: "sent" } });
        expect(replyText).not.toMatch(/\$|https?:|\/book\/|\{\{/);
        expectAcceptedHistory(h, input);
        const before = structuredClone(h.state());
        expect(["excluded", "duplicate"]).toContain((await h.run(input)).outcome);
        expect(h.state()).toEqual(before); expect(h.send).toHaveBeenCalledTimes(1);
      }
  });

  it.each(["en", "es"] as const)("keeps %s when a complete link preference becomes past before durable preparation", async language => {
    const crossings = [
      { receivedAt: Date.parse("2026-11-17T18:00:00Z"), preparedAt: Date.parse("2026-11-17T18:01:00Z"), time: "13:00",
        question: { en: "What time would you prefer for your cleaning?", es: "¿Qué horario prefieres para tu limpieza?" } },
      { receivedAt: Date.parse("2026-11-18T04:59:00Z"), preparedAt: Date.parse("2026-11-18T05:00:00Z"), time: "23:59",
        question: { en: "Which upcoming date would you prefer for your cleaning?", es: "¿Qué próxima fecha prefieres para tu limpieza?" } },
    ];
    for (const crossing of crossings) {
      const h = harness(), fields = { ...fullFields, requestedLocalDate: "2026-11-17", requestedLocalTime: crossing.time };
      const input = h.append(`${FULL_TEXT} For this new quote use November 17 at ${crossing.time}.`);
      const binding: CustomerSmsBinding = { sessionId: input.sessionId, providerMessageId: input.providerMessageId,
        fromPhone: PHONE, receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS, inboundText: input.inboundText,
        createdAt: crossing.receivedAt, receivedAt: crossing.receivedAt, customerName: NAME,
        historyHash: createHash("sha256").update(h.row().messageHistory).digest("hex") };
      h.queue(h.output(input, fields, "link", { quotePresentationLanguage: language }));
      const generate = createSmsBookingQuoteReplyGenerator({ runner: h.runner, readKnowledge: h.readKnowledge,
        smsBookingQuote: { readState: async () => null } });
      const plan = await generate({ incomingMessage: input.inboundText,
        context: { binding, originalConversation: h.history(), receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS },
        protectedIds: [input.providerMessageId, LINE] });
      expect(plan.smsBookingQuote!.quoteTextTemplate).not.toBeNull();
      expect(plan.smsBookingQuote).not.toHaveProperty("missingQuestionLanguage");
      const store = createClaudeCustomerTasksStore(h.db, { preparePlan: createSmsBookingQuotePlanPreparer(h.stores().quoteStore, () => crossing.preparedAt) });
      const claim = await store.claim(binding); expect(claim).not.toBeNull();
      const prepared = await store.prepare(claim!, plan);
      expect(prepared).toEqual({ replyText: crossing.question[language], task: null });
      expect(h.state().drafts[0]).toMatchObject({ status: "SENDING", generatedDraft: crossing.question[language], approvedText: crossing.question[language] });
      expect(h.quote()).toMatchObject({ link: null, fields: { requestedLocalDate: "2026-11-17", requestedLocalTime: crossing.time } });
      expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]);
      expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).not.toHaveBeenCalled();
    }
  });

  it("corrects pricing under the same quote id and includes the replacement personalized link with the revised legacy quote action", async () => {
    const h = harness(); expect((await h.turn()).result.outcome).toBe("accepted");
    const initial = structuredClone(h.quote()!), oldToken = initial.link!.token;
    const correction = await h.turn("Correction: it is 4 bedrooms. Please show the revised quote.", { bedrooms: 4 }, "link", { quoteTextTemplate: QUOTE_TEMPLATE });
    expect(correction.result.outcome).toBe("accepted"); expect(h.state().funnels).toHaveLength(2);
    expect(h.quote()).toMatchObject({ quoteId: initial.quoteId, fields: { bedrooms: 4 } });
    const revisedLink = structuredClone(h.quote()!.link!); expect(revisedLink.token).not.toBe(oldToken);
    expect(h.tasks()).toHaveLength(2);
    const changed = { ...pricing, bedrooms: 4 }, expected = previewCallBookingQuote({ pricing: changed, extrasConfirmed: true });
    if (!expected.success) throw Error("Corrected fixture must preview successfully");
    expect(expected.firstCleaningTotalCents).not.toBe(initial.link!.firstCleaningTotalCents);
    expect(h.send.mock.calls[1][0].content).toBe(renderSmsBookingQuoteSummary(canonicalInput({ ...fullFields, bedrooms: 4 }),
      createPublicBookingPriceSnapshot(changed), `${SMS_QUOTE_BOOKING_ORIGIN}${revisedLink.urlPath}`));
    expect((await h.turn("Please send the revised booking link now.", {}, "link")).result.outcome).toBe("accepted");
    expect(h.state().funnels).toHaveLength(2); expect(h.quote()?.quoteId).toBe(initial.quoteId);
    expect(h.quote()?.link).toEqual(revisedLink); expect(h.state().funnels[0].publicFunnelNumber).toBe(oldToken);
    expect(h.send.mock.calls[2][0].content).toBe(h.send.mock.calls[1][0].content); expect(h.tasks()).toHaveLength(3);
    expect(h.state().funnels[1].priceSnapshot).toEqual(createPublicBookingPriceSnapshot(changed));
  });

  it("keeps collect qualification-only; a later price request gets the price only (no link, no follow-up task)", async () => {
    const h = harness(); await h.turn(); const original = structuredClone(h.quote()!.link!);
    const collected = await h.turn("For that new quote, what remains to review?", {}, "collect", { replyText: "You can review the details on the booking page." });
    expect(collected.result.outcome).toBe("accepted"); expect(h.quote()?.link).toEqual(original);
    expect(h.tasks()).toHaveLength(1); expect(h.send.mock.calls[1][0].content).not.toContain("/book/");
    const quoted = await h.turn("Please show the price details for that same new quote.", {}, "quote");
    expect(quoted.result.outcome).toBe("accepted"); expect(h.quote()?.link).toEqual(original);
    expect(h.tasks()).toHaveLength(1); expect(h.state().funnels).toHaveLength(1);
    const price = previewCallBookingQuote({ pricing, extrasConfirmed: true });
    if (!price.success) throw Error("Expected canonical price");
    expect(h.send.mock.calls[2][0].content).toContain(price.priceFormatted); expect(h.send.mock.calls[2][0].content).not.toContain("/book/");
  });

  // Owner, 2026-12-08: only "link" books; a "quote" repeat is price only (tested in the price-only tests).
  it.each([
    { firstAction: "link", repeatAction: "link" },
  ] as const)("reuses one saved personalized link for $firstAction → $repeatAction and blocks repeated original provider delivery", async ({ firstAction, repeatAction }) => {
    const h = harness(), first = await h.turn(FULL_TEXT, fullFields, firstAction); expect(first.result.outcome).toBe("accepted");
    const originalLink = structuredClone(h.quote()!.link!), url = `${SMS_QUOTE_BOOKING_ORIGIN}${originalLink.urlPath}`;
    expect(h.send.mock.calls[0][0].content).toBe(renderSmsBookingQuoteSummary(canonicalInput(), createPublicBookingPriceSnapshot(pricing), url));
    const before = structuredClone(h.state()), count = h.runner.mock.calls.length;
    expect(["excluded", "duplicate"]).toContain((await h.run(first.input)).outcome);
    expect(h.state()).toEqual(before); expect(h.runner).toHaveBeenCalledTimes(count); expect(h.send).toHaveBeenCalledTimes(1);
    const repeated = await h.turn("Please send that exact same new cleaning quote link again.", {}, repeatAction);
    expect(repeated.result).toEqual({ outcome: "accepted" }); expect(h.state().funnels).toHaveLength(1);
    expect(h.quote()?.link).toEqual(originalLink);
    expect(h.send).toHaveBeenCalledTimes(2); expect(h.runner).toHaveBeenCalledTimes(2); expectAcceptedHistory(h, repeated.input);
    expect(h.send.mock.calls[1][0].content).toBe(h.send.mock.calls[0][0].content);
    expect(h.send.mock.calls[1][0].content.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
    expect(JSON.parse(h.quoteRows()[0].metadata).quotes).toHaveLength(1);
    expect(h.tasks()).toHaveLength(2);
    expect(h.tasks().map(task => task.sourceMessageId)).toEqual([first.input.providerMessageId, repeated.input.providerMessageId]);
    expect(h.tasks()[1]).toMatchObject({ title: FOLLOWUP_TITLE, items: [{ title: FOLLOWUP_ITEM, evidenceQuote: repeated.input.inboundText }] });
  });

  it.each([false, true])("reuses the exact original A link after A → B → A with reuseFactories=%s and only two canonical funnel rows", async reuseFactories => {
    const h = harness(reuseFactories), first = await h.turn();
    expect(first.result.outcome).toBe("accepted");
    const original = structuredClone(h.quote()!), originalLink = original.link!;
    const second = await h.turn("For this new cleaning quote use 4 bedrooms and send the revised link.", { bedrooms: 4 }, "link");
    expect(second.result.outcome).toBe("accepted"); expect(h.quote()?.link?.token).not.toBe(originalLink.token);
    const third = await h.turn("Actually use the original 3 bedrooms and send that new cleaning quote link.", { bedrooms: 3 }, "link");
    expect(third.result.outcome).toBe("accepted");
    expect(h.quote()).toMatchObject({ quoteId: original.quoteId, revision: 3, fields: { bedrooms: 3 }, link: originalLink });
    expect(h.state().funnels).toHaveLength(2); expect(h.quoteRows()).toHaveLength(1);
    expect(h.state().funnels.map(row => row.publicFunnelNumber)).toContain(originalLink.token);
    const envelope = JSON.parse(h.quoteRows()[0].metadata);
    expect(envelope.quotes).toHaveLength(2);
    expect(envelope.quotes.map((saved: Row) => saved.input.pricing.bedrooms)).toEqual([3, 4]);
    expect(envelope.quotes.every((saved: Row) => saved.quoteId === original.quoteId)).toBe(true);
    expect(h.send.mock.calls[2][0].content).toContain(`${SMS_QUOTE_BOOKING_ORIGIN}${originalLink.urlPath}`);
    expect(h.tasks()).toHaveLength(3); expect(h.state().drafts).toHaveLength(3);
    for (const turn of [first, second, third]) expectAcceptedHistory(h, turn.input);
    for (const [options] of h.runner.mock.calls) {
      const context = JSON.parse(options.userPrompt).context.smsBookingQuote;
      expect(context).not.toHaveProperty("quotes");
      if (context.state) { expect(context.state).not.toHaveProperty("quotes"); expect(context.state).not.toHaveProperty("input"); }
    }
    const before = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(third.input)).outcome);
    expect(h.state()).toEqual(before); expect(h.send).toHaveBeenCalledTimes(3); expect(h.runner).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])("reuses the exact default House link after an evidenced Apartment correction then House return with reuseFactories=%s", async reuseFactories => {
    const h = harness(reuseFactories), fixture = missingHomeFixture("deep", "home");
    delete fixture.fields.pricingMode; delete fixture.fields.maidCount; delete fixture.fields.hourCount;
    const first = await h.turn(fixture.text.replace("deep home", "deep"), fixture.fields);
    expect(first.result).toEqual({ outcome: "accepted" });
    const original = structuredClone(h.quote()!), originalContent = h.send.mock.calls[0][0].content;
    expect(original.fields).toMatchObject({ pricingMode: "home", homeType: "House" });
    expect(original.evidence).not.toHaveProperty("homeType"); expect(original.evidence).not.toHaveProperty("pricingMode");
    const correction = await h.turn("Correction: it is an Apartment. Send the revised new cleaning quote link.", { homeType: "Apartment" });
    expect(correction.result).toEqual({ outcome: "accepted" }); expect(h.quote()?.link?.token).not.toBe(original.link!.token);
    expect(h.quote()?.evidence.homeType).toEqual({ turnIndex: 2, quote: correction.input.inboundText });
    const returned = await h.turn("Actually it is a House. Please send that original new cleaning quote link.", { homeType: "House" });
    expect(returned.result).toEqual({ outcome: "accepted" });
    expect(h.quote()).toMatchObject({ quoteId: original.quoteId, revision: 3, fields: original.fields, link: original.link });
    expect(h.quote()?.evidence.homeType).toEqual({ turnIndex: 4, quote: returned.input.inboundText });
    expect(h.quote()?.evidence).not.toHaveProperty("pricingMode");
    expect(h.state().funnels).toHaveLength(2); expect(h.quoteRows()).toHaveLength(1);
    expect(h.state().funnels.map(row => row.priceSnapshot.input.homeType)).toEqual(["House", "Apartment"]);
    const saved = JSON.parse(h.quoteRows()[0].metadata).quotes;
    expect(saved).toHaveLength(2); expect(saved.map((row: Row) => row.input.pricing.homeType)).toEqual(["House", "Apartment"]);
    expect(saved.every((row: Row) => row.quoteId === original.quoteId)).toBe(true);
    expect(h.send.mock.calls[2][0].content).toBe(originalContent);
    expect(h.tasks()).toHaveLength(3); expect(h.state().drafts).toHaveLength(3);
    for (const value of [first, correction, returned]) expectAcceptedHistory(h, value.input);
    const before = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(returned.input)).outcome);
    expect(h.state()).toEqual(before); expect(h.send).toHaveBeenCalledTimes(3); expect(h.runner).toHaveBeenCalledTimes(3);
  });

  it("normalizes name spacing, email case, note whitespace and extras order when returning to an earlier exact input without factory resets", async () => {
    const h = harness(true), extras = [{ id: "inside-oven", quantity: 1 }, { id: "inside-fridge", quantity: 1 }];
    const fields = { ...fullFields, customerName: "María  García", customerEmail: "Maya@Example.com", notes: ["  use side entrance  "], extras };
    const text = FULL_TEXT.replace("no extras confirmed", "one Inside Oven and one Inside Fridge, extras confirmed")
      + " My email is Maya@Example.com; use side entrance.";
    expect((await h.turn(text, fields)).result.outcome).toBe("accepted");
    const original = structuredClone(h.quote()!);
    expect((await h.turn("Use 4 bedrooms for this new quote and send the link.", { bedrooms: 4 })).result.outcome).toBe("accepted");
    expect((await h.turn("Return to 3 bedrooms, María García, maya@example.com, use side entrance; one Inside Fridge and one Inside Oven confirmed. Please send the new quote link.", {
      bedrooms: 3, customerName: NAME, customerEmail: "maya@example.com", notes: ["use side entrance"], extras: [...extras].reverse(), extrasConfirmed: true,
    })).result.outcome).toBe("accepted");
    expect(h.quote()?.quoteId).toBe(original.quoteId); expect(h.quote()?.link).toEqual(original.link);
    expect(h.state().funnels).toHaveLength(2);
    const saved = JSON.parse(h.quoteRows()[0].metadata).quotes;
    expect(saved).toHaveLength(2);
    expect(saved[0].input).toMatchObject({ customerName: NAME, customerEmail: "maya@example.com", notes: ["use side entrance"],
      pricing: { bedrooms: 3, extras: [...extras].reverse() } });
    expect(h.send.mock.calls[2][0].content).toContain(original.link!.token);
  });

  it("seeds a legacy current state without receipt history before a correction so the original link remains reusable", async () => {
    const h = harness(); expect((await h.turn()).result.outcome).toBe("accepted");
    const original = structuredClone(h.quote()!), card = h.quoteRows()[0], envelope = JSON.parse(card.metadata);
    delete envelope.quotes; card.metadata = JSON.stringify(envelope);
    expect((await h.turn("Please use 4 bedrooms for this new quote and send its link.", { bedrooms: 4 })).result.outcome).toBe("accepted");
    expect((await h.turn("Return to 3 bedrooms for the new quote and send that link.", { bedrooms: 3 })).result.outcome).toBe("accepted");
    expect(h.quote()?.link).toEqual(original.link); expect(h.state().funnels).toHaveLength(2);
    const saved = JSON.parse(h.quoteRows()[0].metadata).quotes;
    expect(saved).toHaveLength(2); expect(saved[0]).toMatchObject({ quoteId: original.quoteId, link: original.link });
    expect(h.send.mock.calls[2][0].content).toContain(original.link!.token);
  });

  it.each(["fingerprint", "input", "quote-id", "customer-phone", "url-path", "price"])("sets aside a tampered historical %s quote, never sends it and carries on (owner, 2026-12-01)", async corruption => {
    const h = harness(); await h.turn();
    await h.turn("Use 4 bedrooms for this new quote and send the revised link.", { bedrooms: 4 });
    const card = h.quoteRows()[0], envelope = JSON.parse(card.metadata);
    expect(envelope.quotes).toHaveLength(2);
    const historical = envelope.quotes[0]; expect(historical.input.pricing.bedrooms).toBe(3);
    expect(envelope.state.fields.bedrooms).toBe(4);
    if (corruption === "fingerprint") historical.link.fingerprint = "0".repeat(64);
    if (corruption === "input") historical.input.pricing.bedrooms = 5;
    if (corruption === "quote-id") historical.quoteId = "a-different-quote-id";
    if (corruption === "customer-phone") historical.input.customerPhone = "+17035559876";
    if (corruption === "url-path") historical.link.urlPath = "https://attacker.example.test/book/untrusted";
    if (corruption === "price") historical.link.firstCleaningTotalCents += 1;
    card.metadata = JSON.stringify(envelope);
    // Owner, 2026-12-01 (#18): the unreadable saved quote no longer fails this and every later text. It is set aside
    // (dismissed), a fresh quote starts, and the tampered link is never sent.
    const input = h.append("Return to 3 bedrooms and send my new quote link.");
    h.queue(h.output(input, { bedrooms: 3 }));
    expect(await h.run(input)).toEqual({ outcome: "accepted" });
    const old = h.state().cards.find(row => row.id === card.id)!;
    expect(old.cardStatus).toBe("dismissed"); expect(old.activeDedupKey ?? null).toBeNull();
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(h.send.mock.calls[2][0])).not.toMatch(/attacker|untrusted/);
  });

  it("a simultaneous repeated provider delivery can generate, create a link and submit only once even across fresh factories", async () => {
    const h = harness(), input = h.append(FULL_TEXT); h.queue(h.output(input, fullFields));
    const results = await Promise.all([h.run(input), h.run(input), h.run(input)]);
    expect(results.filter(result => result.outcome === "accepted")).toHaveLength(1);
    expect(results.filter(result => result.outcome === "duplicate")).toHaveLength(2);
    expect(h.state().drafts).toHaveLength(1); expect(h.state().funnels).toHaveLength(1); expect(h.quoteRows()).toHaveLength(1);
    expect(h.tasks()).toHaveLength(1);
    expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("starts a distinct quote only when the current customer explicitly asks to restart a new booking", async () => {
    const h = harness(true); await h.turn(); const old = structuredClone(h.quote()!);
    const input = h.append(`Start a distinct new booking quote, not the previous one. ${FULL_TEXT}`), output = h.output(input, fullFields);
    Object.assign(output.bookingQuote, { restart: true }); h.queue(output);
    expect(await h.run(input)).toEqual({ outcome: "accepted" }); expect(h.state().funnels).toHaveLength(2);
    expect(h.quote()?.quoteId).toBe(input.providerMessageId); expect(h.quote()?.quoteId).not.toBe(old.quoteId);
    expect(h.quote()?.link?.token).not.toBe(old.link?.token);
    const restarted = structuredClone(h.quote()!);
    expect((await h.turn("Please repeat this distinct new quote link.", {})).result.outcome).toBe("accepted");
    expect(h.quote()?.quoteId).toBe(restarted.quoteId); expect(h.quote()?.link).toEqual(restarted.link);
    expect(h.state().funnels).toHaveLength(2);
    expect(JSON.parse(h.quoteRows()[0].metadata).quotes.map((saved: Row) => saved.quoteId)).toEqual([old.quoteId, restarted.quoteId]);
    expect(h.send.mock.calls[2][0].content).toContain(restarted.link!.token);
    expect(h.send.mock.calls[2][0].content).not.toContain(old.link!.token);
  });

  it("isolates same-customer quote state by receiving line and session without importing another quote's fields", async () => {
    const h = harness(); await h.turn(); const original = structuredClone(h.quote()!);
    h.addSession(8, LINE_TWO); h.addSession(9, LINE);
    expect((await h.turn("I would like a new cleaning quote.", { serviceId: "standard" }, "collect", { replyText: "How many bedrooms and bathrooms should this quote use?" }, 8)).result.outcome).toBe("accepted");
    expect(h.quote(8, LINE_TWO)).toMatchObject({ fields: { customerName: NAME, serviceId: "standard" }, link: null });
    expect(h.quote(8, LINE_TWO)?.fields).not.toHaveProperty("address"); expect(h.quote(8, LINE_TWO)?.fields).not.toHaveProperty("extras");
    expect((await h.turn("I need a separate new quote.", {}, "collect", { replyText: "What cleaning service would you like?" }, 9)).result.outcome).toBe("accepted");
    expect(h.quote(9)?.fields).not.toHaveProperty("bedrooms");
    // Same session, different line is also a distinct key; old-turn metadata is not borrowed.
    expect((await h.turn("A new quote on this line please.", {}, "collect", { replyText: "What cleaning service would you like?" }, 7, LINE_TWO)).result.outcome).toBe("accepted");
    expect(h.quote(7, LINE_TWO)?.fields).not.toHaveProperty("address"); expect(h.quote(7, LINE)).toEqual(original);
    expect(h.quoteRows()).toHaveLength(4); expect(h.state().funnels).toHaveLength(1);
    expect(h.send.mock.calls.at(-1)?.[0]).toMatchObject({ to: PHONE, fromNumberId: LINE_TWO });
  });

  it("does not reuse a saved receipt for identical quote inputs on another receiving line, session or customer phone", async () => {
    const h = harness(true); expect((await h.turn()).result.outcome).toBe("accepted");
    const original = structuredClone(h.quote()!);
    expect((await h.turn(FULL_TEXT, fullFields, "link", {}, 7, LINE_TWO)).result.outcome).toBe("accepted");
    h.addSession(8); expect((await h.turn(FULL_TEXT, fullFields, "link", {}, 8)).result.outcome).toBe("accepted");
    h.row(7).leadPhone = "+17035559876";
    expect((await h.turn(FULL_TEXT, fullFields, "link", {}, 7, LINE)).result.outcome).toBe("accepted");
    expect(h.state().funnels).toHaveLength(4); expect(h.quoteRows()).toHaveLength(4);
    expect(new Set(h.state().funnels.map(row => row.publicFunnelNumber)).size).toBe(4);
    expect(h.state().funnels.at(-1)).toMatchObject({ customerPhone: "+17035559876" });
    const savedOriginal = h.quoteRows().map(row => JSON.parse(row.metadata).state).find(state =>
      state.sessionId === 7 && state.customerPhone === PHONE && state.receivingPhoneNumberId === LINE);
    expect(savedOriginal).toEqual(original);
  });

  it.each([3, 0])("sends the exact server-owned requested-date/time summary for %s bedrooms with all canonical extras and a single actual link/CTA", async bedrooms => {
    const h = harness(), extras = [{ id: "inside-oven", quantity: 1 }, { id: "inside-fridge", quantity: 2 }];
    const fields = { ...fullFields, bedrooms, recurrence: "weekly" as const, extras };
    const text = FULL_TEXT.replace("3 bedrooms", bedrooms === 0 ? "a studio" : "3 bedrooms").replace("biweekly", "weekly")
      .replace("no extras confirmed", "one Inside Oven and two Inside Fridge, extras confirmed");
    const value = await h.turn(text, fields, "link", {
      replyText: "Thanks, María. This is for 3 bedrooms and 2 bathrooms. Your requested time is 10:30 am.",
      quoteTextTemplate: LINK_TEMPLATE,
    });
    expect(value.result).toEqual({ outcome: "accepted" });
    expect(h.state().funnels).toHaveLength(1);
    const snapshot = createPublicBookingPriceSnapshot({ ...pricing, bedrooms, recurrence: "weekly", extras: [...extras].sort((a, b) => a.id.localeCompare(b.id)) });
    const preview = previewCallBookingQuote({ pricing: { ...pricing, bedrooms, recurrence: "weekly", extras }, extrasConfirmed: true });
    if (!preview.success) throw Error("Expected canonical complete SMS summary fixture");
    const url = `${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`, content = h.send.mock.calls[0][0].content;
    expect(content).toBe("Your cleaning is ready to schedule. Here are the details:\n\n"
      + "📅 Requested date: Friday, November 20\n⏰ Requested time: 10:30 AM\n"
      + `📍 Address: ${ADDRESS}\n🧹 Service: ${snapshot.serviceName}\n`
      + `🛏️ Home size: ${bedrooms === 0 ? "Studio" : "3 bed"} / 2 bath\n💵 Total: ${preview.priceFormatted}`
      + `\nYour weekly follow-up cleaning price is ${preview.futureVisitPriceFormatted}.`
      // Owner, 2026-12-08: each paid extra shows its own price.
      + "\nExtras:\n2 × Inside Fridge at $45 each: $90\nInside Oven: $45\n\nBefore we arrive:\n"
      + "Please clear personal items off counters and floors\nLet us know about pets or any entry instructions 🧼\n\n"
      + "Last step to complete your booking: 👇\nWe’ve added your info to this quick link, so you can finish in about 60 seconds ⏱️\n"
      + `🔗 ${url}`);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
    expect(content.split("Last step to complete your booking:")).toHaveLength(2);
    expect(content).not.toMatch(/arrival window|November 17|2026-11-17|13:00|House|Apartment|townhome|condo|reserved|confirmed|guaranteed|available/i);
    expect(h.state().funnels[0]).toMatchObject({ requestedLocalDate: "2026-11-20", requestedLocalTime: "10:30", priceSnapshot: snapshot });
    expect(h.state().funnels[0].priceSnapshot.input).not.toHaveProperty("arrivalPreference");
    expect(h.send).toHaveBeenCalledTimes(1); expect(h.tasks()).toHaveLength(1);
    expectAcceptedHistory(h, value.input);
  });

  it.each([
    { label: "sparse recurring", recurrence: "biweekly" as const, extras: [], template: "First cleaning: {{firstCleaningPrice}}." },
    { label: "omitted selected extras", recurrence: "biweekly" as const, extras: [{ id: "inside-fridge", quantity: 1 }], template: "First cleaning: {{firstCleaningPrice}}." },
    { label: "misplaced future price", recurrence: "weekly" as const, extras: [], template: "First cleaning: {{firstCleaningPrice}}. Weekly future visits: {{firstCleaningPrice}}. {{extras}}." },
  ])("corrects a valid $label template into complete server-owned price/extras/future facts rather than rejecting or forwarding it", async ({ recurrence, extras, template }) => {
    for (const action of ["link"] as const) { // Owner, 2026-12-08: "quote" is price only (no summary)
      const h = harness(), fields = { ...fullFields, recurrence, extras };
      const text = FULL_TEXT.replace("biweekly", recurrence).replace("no extras confirmed", extras.length ? "one Inside Fridge, extras confirmed" : "no extras confirmed");
      const value = await h.turn(text, fields, action, { quoteTextTemplate: template + (action === "link" ? " Review: {{bookingLink}}." : "") });
      expect(value.result).toEqual({ outcome: "accepted" });
      const preview = previewCallBookingQuote({ pricing: { ...pricing, recurrence, extras }, extrasConfirmed: true });
      if (!preview.success) throw Error("Expected canonical parity fixture");
      const content = h.send.mock.calls[0][0].content;
      expect(preview.futureVisitPriceFormatted).not.toBe(preview.priceFormatted);
      expect(content).toContain(`💵 Total: ${preview.priceFormatted}`);
      expect(content).toMatch(new RegExp(`Your ${recurrence} (?:follow-up cleaning|future-visit) price is \\$${preview.futureVisitTotalCents! / 100}\\.`));
      expect(content.split(preview.priceFormatted)).toHaveLength(2);
      expect(content.split(preview.futureVisitPriceFormatted!)).toHaveLength(2);
      expect(content).toContain(extras.length ? "Inside Fridge" : "No add-ons selected");
      expect(content).not.toMatch(/\{\{|Weekly future visits:/);
      expect(h.state().funnels).toHaveLength(1); expect(h.tasks()).toHaveLength(1);
      expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`]);
      expect(content).toContain("📅 Requested date:"); expect(content).toContain(`📍 Address: ${ADDRESS}`);
      expectAcceptedHistory(h, value.input);
    }
  });

  it.each(["link"] as const)("accepts a legitimate Maya Pounds acknowledgement without mistaking the surname for a price for %s", async action => {
    const h = harness(), name = "Maya Pounds", replyText = "Thanks, Maya Pounds. Here are the details for your review.";
    h.row().customerName = name;
    const value = await h.turn(FULL_TEXT.replace(NAME, name), { ...fullFields, customerName: name }, action, { replyText });
    expect(value.result).toEqual({ outcome: "accepted" }); expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0][0].content).not.toContain(replyText);
    expect(h.quote()?.fields.customerName).toBe(name); expect(h.state().funnels).toHaveLength(1);
    expect(h.state().funnels[0].customerName).toBe(name); expect(h.tasks()).toHaveLength(1);
    expect(h.send.mock.calls[0][0].content.match(/https?:\/\/[^\s]+/g)).toEqual([`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`]);
    expectAcceptedHistory(h, value.input);
  });

  it.each(["complete", "sparse legacy"])("does not mistake volunteered email in conversational text for a fabricated URL with a %s template", async style => {
    const h = harness(), email = "maya@example.com";
    const patch = { replyText: `Thanks, María. Your email is ${email}.`, quoteTextTemplate: style === "complete" ? LINK_TEMPLATE
      : "First cleaning: {{firstCleaningPrice}}. Review and complete booking here: {{bookingLink}}." };
    const value = await h.turn(`${FULL_TEXT} My email is ${email}.`, { ...fullFields, customerEmail: email }, "link", patch);
    expect(value.result).toEqual({ outcome: "accepted" });
    expect(h.quote()?.fields.customerEmail).toBe(email);
    expect(h.send.mock.calls[0][0].content).not.toContain(patch.replyText);
    expect(h.state().funnels).toHaveLength(1);
    expect(h.state().funnels[0].customerEmail).toBe(email);
    expectAcceptedHistory(h, value.input);
  });

  // Owner, 2026-12-02: the old template is only a language hint; a duplicate link placeholder no longer fails the reply.
  // The text sent is the server's own summary, with the one canonical link.
  it("ignores a duplicate link placeholder in the old template: the server's summary carries the one canonical link", async () => {
    const h = harness();
    const value = await h.turn(FULL_TEXT, fullFields, "link", {
      quoteTextTemplate: "First cleaning: {{firstCleaningPrice}}. Review: {{bookingLink}}. Again: {{bookingLink}}.",
    });
    expect(value.result).toEqual({ outcome: "accepted" });
    const sent = h.send.mock.calls[0][0].content as string;
    expect(sent.match(/\/book\//g)).toHaveLength(1); expect(sent).not.toContain("{{");
  });

  it("uses a Spanish server-owned summary with complete canonical facts instead of the model acknowledgement without a legacy template", async () => {
    const h = harness(), fields = { ...fullFields, extras: [{ id: "inside-fridge", quantity: 2 }] };
    const text = `Quiero el enlace para una limpieza nueva. Soy ${NAME}, ${ADDRESS}, el veinte de noviembre a las diez y media, limpieza profunda, casa, tres dormitorios, dos baños, condición cinco, cada dos semanas, dos interiores de refrigerador confirmados.`;
    const value = await h.turn(text, fields, "link", { replyText: "Gracias, María. Revisa los detalles antes de completar la reserva.", quotePresentationLanguage: "es" });
    expect(value.result.outcome).toBe("accepted");
    const content = h.send.mock.calls[0][0].content, preview = previewCallBookingQuote({ pricing: { ...pricing, extras: fields.extras }, extrasConfirmed: true });
    if (!preview.success) throw Error("Expected canonical Spanish fixture");
    expect(content).toContain(`💵 Total: ${preview.priceFormatted}`);
    expect(content).toContain(`Próximas visitas (cada dos semanas): ${preview.futureVisitPriceFormatted}.`);
    expect(content).toContain("2 × Interior del refrigerador"); expect(content).not.toContain("No se seleccionaron");
    expect(content).toMatch(/^Tu limpieza está lista para agendar\. Estos son los detalles:\n\n/);
    expect(content).toContain(`📍 Dirección: ${ADDRESS}\n🧹 Servicio: Deep Cleaning\n🛏️ Tamaño: 3 habitaciones / 2 baños`);
    expect(content).toContain("📅 Fecha solicitada: viernes, 20 de noviembre");
    expect(content).toContain("⏰ Hora solicitada: 10:30 a.m.");
    expect(content).toContain("Antes de nuestra llegada:\nRetira los objetos personales de las superficies y los pisos\nAvísanos si hay mascotas o instrucciones de acceso 🧼");
    expect(content).toContain("Agregamos tus datos a este enlace rápido para que puedas terminar en unos 60 segundos ⏱️");
    expect(content).not.toMatch(/Gracias, María|Your first-cleaning|casa|apartamento|condominio|ventana de llegada|confirmada|reservada|disponibilidad garantizada/i);
    expect(content.split(`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`)).toHaveLength(2);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`]);
    expect(content.split("Último paso para completar tu reserva:")).toHaveLength(2);
    expectAcceptedHistory(h, value.input);
  });

  it("renders Spanish server placeholders with distinct recurring prices and the exact durable URL, never timestamps or a fake confirmation", async () => {
    const h = harness(), text = `Quiero el enlace para una limpieza nueva. Soy ${NAME}, ${ADDRESS}, el veinte de noviembre a las diez y media, limpieza profunda, casa, tres dormitorios, dos baños, condición cinco, cada dos semanas, sin extras.`;
    const value = await h.turn(text, fullFields, "link", { replyText: "Gracias, María. Revisa tu cotización y completa la reserva en la página.",
      quoteTextTemplate: "Primera limpieza: {{firstCleaningPrice}}. Próximas visitas: {{futureVisitPrice}}. Extras: {{extras}}. Revisa y completa tu reserva: {{bookingLink}}. Esta cotización no es una reserva confirmada." });
    expect(value.result.outcome).toBe("accepted"); const content = h.send.mock.calls[0][0].content;
    expect(content).toMatch(/^Tu limpieza está lista para agendar\. Estos son los detalles:/);
    expect(content).not.toContain("Gracias, María"); expect(content).toContain("Próximas visitas");
    const preview = previewCallBookingQuote({ pricing, extrasConfirmed: true }); if (!preview.success) throw Error("Expected canonical quote");
    expect(content).toContain(preview.priceFormatted); expect(content).toContain(preview.futureVisitPriceFormatted!);
    expect(content).toContain(`${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()?.link?.urlPath}`); expect(content).not.toMatch(/\{\{|2026-11-17T|18:00:00|PN-synthetic|synthetic-inbound|pago completado|tu reserva está confirmada/i);
    expectAcceptedHistory(h, value.input);
  });
});

describe("SMS booking quote original intake gates, atomic rollback and submission uncertainty", () => {
  it.each(["new-inbound", "human-reply", "global-optout", "session-optout", "line-changed", "phone-changed", "source-history", "config-changed"])("rejects %s changed during generation with no quote, link or provider submission and only an eligible failure-review task", async change => {
    const h = harness(), input = h.append(FULL_TEXT); h.queue(h.output(input, fullFields));
    h.afterModel(() => {
      if (change === "new-inbound") h.append("A newer inbound message, please wait.");
      if (change === "human-reply") h.row().messageHistory = JSON.stringify([...h.history(), { role: "assistant", content: "A human has replied.", opMsgId: "human-outbound" }]);
      if (change === "global-optout") h.state().optouts.push({ id: 1, phone: PHONE });
      if (change === "session-optout") h.row().smsOptOut = 1;
      if (change === "line-changed") h.row().lastInboundPhoneNumberId = LINE_TWO;
      if (change === "phone-changed") h.row().leadPhone = "+17035559876";
      if (change === "source-history") h.row().messageHistory = h.row().messageHistory.replace("3 bedrooms", "4 bedrooms");
      if (change === "config-changed") h.changeConfig({ ...h.config(), startAt: NOW - 2 });
    });
    expect(await h.run(input)).toEqual({ outcome: "suppressed" });
    expect(h.state().drafts[0].status).toBe("DISMISSED"); expect(h.state().funnels).toEqual([]); expect(h.quoteRows()).toEqual([]); expect(h.send).not.toHaveBeenCalled();
    if (change === "config-changed") expectUnsubmittedFailureReview(h, input, "CONFIG_CHANGED");
    else if (["global-optout", "session-optout", "phone-changed"].includes(change)) expect(h.state().cards).toEqual([]);
    else {
      // A newer text, a reply, a changed line or changed history no longer hides the stopped attempt.
      const tasks = h.tasks().filter(value => value.sourceMessageId === input.providerMessageId);
      expect(tasks).toHaveLength(1); expect(h.state().cards).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ title: "Review customer message after reply failure", status: "unclaimed",
        reply: { text: "No customer reply was submitted.", status: "suppressed", providerMessageId: null } });
      expect(h.state().drafts[0].capabilityResult).toMatchObject({ taskId: tasks[0].id, failureReviewRecorded: true, failureReviewCode: "CUSTOMER_REPLY_PREPARATION_STOPPED" });
    }
  });

  it.each(["STOP", " stop ", "unsubscribe"])("excludes exact opt-out %j before any generation, receipt or quote state writes", async text => {
    const h = harness(), input = h.append(text);
    expect(await h.run(input)).toEqual({ outcome: "excluded" }); expect(h.runner).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled();
    expect(h.state().drafts).toEqual([]); expect(h.state().cards).toEqual([]); expect(h.state().funnels).toEqual([]);
  });

  it("global exact-phone opt-out prevents claiming/generation even if the saved session still says opted in", async () => {
    const h = harness(), input = h.append(FULL_TEXT); h.state().optouts.push({ id: 1, phone: PHONE }); h.queue(h.output(input, fullFields));
    expect(await h.run(input)).toEqual({ outcome: "failed" }); expect(h.state().drafts).toEqual([]); expect(h.runner).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled(); expect(h.quoteRows()).toEqual([]);
  });

  // Owner, 2026-12-02: a quote update carrying a model-owned value is left out (never used, no link made); the reply still
  // goes out and staff see on a task that the quote was left out.
  it.each(["customerPhone", "fromNumberId", "url", "price", "customPriceCents"])("never uses model-owned %s: the quote is left out, the reply goes out", async key => {
    const h = harness(), input = h.append(FULL_TEXT), output = h.output(input, fullFields); (output.bookingQuote.fields as Row)[key] = "untrusted"; h.queue(output);
    expect(await h.run(input)).toEqual({ outcome: "accepted" });
    expect(h.quoteRows()).toEqual([]); expect(h.state().funnels).toEqual([]); expect(h.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.send.mock.calls[0][0])).not.toContain("untrusted"); expect(leftOut(h)).toBe(true);
  });

  it.each([
    "I'll send your link.", "We've updated your notes.", "Your booking is confirmed.",
    "Tomorrow is available.", "You're all set.", "We have reserved your appointment.",
    "Your reservation is reserved.", "We have processed your payment.", "Tu reserva está confirmada.",
    "We'll handle your request.",
  ])("accepts active reply/template phrase %j with task:null without changing the verified canonical link, prices or native business state", async text => {
    for (const location of ["replyText", "quoteTextTemplate"] as const) {
      const h = harness(), input = h.append(FULL_TEXT), nativeBefore = structuredClone(h.state().nativeBookings);
      h.queue(h.output(input, fullFields, "link", { [location]: location === "replyText" ? text : `${LINK_TEMPLATE} ${text}` }));
      expect(await h.run(input)).toEqual({ outcome: "accepted" });
      const snapshot = createPublicBookingPriceSnapshot(pricing), preview = previewCallBookingQuote({ pricing, extrasConfirmed: true });
      if (!preview.success) throw Error("Expected canonical phrase acceptance fixture price");
      expect(h.state().funnels).toHaveLength(1); expect(h.quoteRows()).toHaveLength(1);
      const funnel = h.state().funnels[0], link = h.quote()!.link!, url = `${SMS_QUOTE_BOOKING_ORIGIN}${link.urlPath}`;
      const content = renderSmsBookingQuoteSummary(canonicalInput(), snapshot, url);
      expect(h.send.mock.calls).toEqual([[{ to: input.fromPhone, fromNumberId: input.receivingPhoneNumberId, content }]]);
      expect(content).not.toContain(text); expect(content).not.toContain(LINK_TEMPLATE);
      expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
      expect(content).toContain(`💵 Total: ${preview.priceFormatted}`);
      expect(content).toContain(`Your biweekly follow-up cleaning price is ${preview.futureVisitPriceFormatted}.`);
      expect(funnel).toMatchObject({ customerPhone: PHONE, customerName: NAME, address: ADDRESS, stage: "lead",
        requestedLocalDate: fullFields.requestedLocalDate, requestedLocalTime: fullFields.requestedLocalTime,
        priceSnapshot: snapshot, firstCleaningTotalCents: preview.firstCleaningTotalCents,
        futureVisitTotalCents: preview.futureVisitTotalCents });
      expect(link).toMatchObject({ token: funnel.publicFunnelNumber, firstCleaningTotalCents: preview.firstCleaningTotalCents });
      expect(h.quote()?.fields).toEqual(fullFields);
      expect(h.tasks()).toHaveLength(1);
      expect(h.tasks()[0]).toMatchObject({ title: FOLLOWUP_TITLE, sourceMessageId: input.providerMessageId, status: "unclaimed",
        items: [{ title: FOLLOWUP_ITEM, evidenceQuote: input.inboundText }], reply: { text: content, status: "sent" } });
      expect(h.state().nativeBookings).toEqual(nativeBefore);
      expect(h.writes.every(write => ["madison_sms_drafts", "ops_chat_messages", "booking_funnel_records", "conversation_sessions"].includes(write.table))).toBe(true);
      expect(h.writes.some(write => ["failure-detail", "failure-review", "suppress", "uncertain"].includes(write.kind))).toBe(false);
      expectAcceptedHistory(h, input); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.readKnowledge).toHaveBeenCalledTimes(1);
      const accepted = structuredClone(h.state());
      expect(["excluded", "duplicate"]).toContain((await h.run(input)).outcome);
      expect(h.state()).toEqual(accepted); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
    }
  });

  it("accepts booking references and protected provider/line IDs in both active output locations but still sends only the canonical verified summary", async () => {
    const h = harness(), input = h.append(FULL_TEXT);
    const text = `We'll handle your request. Booking code MIB-123, confirmation number ABC-456, ${input.providerMessageId}, ${input.receivingPhoneNumberId}. Requested time: 10:30 EST.`;
    h.queue(h.output(input, fullFields, "link", { replyText: text, task: null, quoteTextTemplate: `${LINK_TEMPLATE} ${text}` }));
    expect(await h.run(input)).toEqual({ outcome: "accepted" });
    const snapshot = createPublicBookingPriceSnapshot(pricing), link = h.quote()!.link!, url = `${SMS_QUOTE_BOOKING_ORIGIN}${link.urlPath}`;
    const content = renderSmsBookingQuoteSummary(canonicalInput(), snapshot, url);
    expect(h.send.mock.calls).toEqual([[{ to: PHONE, fromNumberId: LINE, content }]]);
    for (const reference of [text, "MIB-123", "ABC-456", input.providerMessageId, LINE]) expect(content).not.toContain(reference);
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
    expect(h.state().funnels).toHaveLength(1);
    expect(h.state().funnels[0]).toMatchObject({ priceSnapshot: snapshot, stage: "lead",
      firstCleaningTotalCents: snapshot.breakdown.firstCleaningTotalCents, futureVisitTotalCents: snapshot.breakdown.futureVisitTotalCents });
    expect(h.state().nativeBookings).toEqual([{ id: 81, status: "untouched" }]);
    expect(h.writes.every(write => ["madison_sms_drafts", "ops_chat_messages", "booking_funnel_records", "conversation_sessions"].includes(write.table))).toBe(true);
    expectAcceptedHistory(h, input); expect(h.runner).toHaveBeenCalledTimes(1);
    const accepted = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(input)).outcome);
    expect(h.state()).toEqual(accepted); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
  });

  // Owner, 2026-12-01 (#12): prices, amounts and web addresses in Instinct's own words are no longer rejected. The real
  // quote price and the booking link are still always the server's own.
  it.each([
    ["generated price", { replyText: "Your quote is $1." }],
    ["numeric currency words", { replyText: "Your first cleaning costs 383 dollars." }],
    ["spelled currency words", { replyText: "Your first cleaning costs three hundred dollars." }],
    ["qualified numeric currency words", { replyText: "The first visit will be 250 US dollars." }],
    ["currency before numeric amount", { replyText: "The first visit will be dollars 250." }],
    ["currency code", { replyText: "Your first cleaning costs USD 383." }],
    ["generated URL", { replyText: "Review your quote at https://example.test/book/x" }],
  ])("accepts %s in Instinct's own words (owner, 2026-12-01)", async (_label, patch) => {
    const h = harness(), input = h.append(FULL_TEXT); h.queue(h.output(input, fullFields, "link", patch as Row));
    expect(await h.run(input)).toEqual({ outcome: "accepted" }); expect(h.send).toHaveBeenCalledTimes(1);
  });
  // Owner, 2026-12-02: an unknown placeholder in the old template no longer fails the reply; it is never rendered (the text
  // sent is the server's own summary).
  it.each([
    ["unknown template placeholder", { quoteTextTemplate: "{{firstCleaningPrice}} {{bookingLink}} {{customPrice}}" }],
  ])("never renders an active %s: the server's summary is sent", async (_label, patch) => {
    const h = harness(), input = h.append(FULL_TEXT); h.queue(h.output(input, fullFields, "link", patch as Row));
    expect(await h.run(input)).toEqual({ outcome: "accepted" });
    const sent = h.send.mock.calls[0][0].content as string;
    expect(sent).not.toContain("customPrice"); expect(sent).not.toContain("{{");
  });

  it("does not make an incomplete link request bookable or invent extras while their selection is still unknown", async () => {
    const h = harness(), fields = structuredClone(fullFields); delete fields.extras; delete fields.extrasConfirmed;
    const first = await h.turn(FULL_TEXT.replace(", no extras confirmed", ""), fields, "link", { replyText: "Would you like any add-ons, or no extras?" });
    expect(first.result.outcome).toBe("accepted"); expect(h.quote()?.fields).not.toHaveProperty("extras"); expect(h.quote()?.link).toBeNull();
    expect(h.tasks()).toEqual([]);
    expect(h.state().funnels).toEqual([]); expect(h.send.mock.calls[0][0].content).not.toMatch(/\$|\/book\//);
  });

  it.each(["assistant-evidence", "nonliteral-evidence", "wrong-turn-phone", "wrong-turn-session", "wrong-turn-line", "historical-intent"])("%s in the actual generator/qualification chain: the reply goes out; untrusted evidence is never used", async corruption => {
    const h = harness();
    h.row().messageHistory = JSON.stringify([{ role: "assistant", content: FULL_TEXT, opMsgId: "historical-assistant" }]);
    const input = h.append(FULL_TEXT), output = h.output(input, fullFields);
    if (corruption === "assistant-evidence") output.bookingQuote.evidence.bedrooms.turnIndex = 0;
    if (corruption === "nonliteral-evidence") output.bookingQuote.evidence.bedrooms.quote = "seven bedrooms";
    if (corruption === "historical-intent") output.bookingQuote.intentEvidenceQuote = "An old intent that is absent from this message";
    if (corruption.startsWith("wrong-turn")) {
      const turns = h.history(), wrong: Row = { role: "user", content: "3 bedrooms", opMsgId: "historical-user", from: PHONE, sessionId: 7, receivingPhoneNumberId: LINE };
      if (corruption === "wrong-turn-phone") wrong.from = "+17035559876";
      if (corruption === "wrong-turn-session") wrong.sessionId = 99;
      if (corruption === "wrong-turn-line") wrong.receivingPhoneNumberId = LINE_TWO;
      turns.unshift(wrong); h.row().messageHistory = JSON.stringify(turns);
      for (const evidence of Object.values(output.bookingQuote.evidence)) evidence.turnIndex = 2;
      output.bookingQuote.evidence.bedrooms = { turnIndex: 0, quote: "3 bedrooms" };
    }
    // Owner, 2026-12-02: the reply always goes out. A quote isn't word for word (#16) is accepted; evidence from
    // Instinct itself or from another customer, phone, conversation or line is still never used.
    // Owner, 2026-12-08: only that fact is left out; the rest of the quote is saved, no link is made and the customer is
    // asked for the missing fact (no staff task).
    h.queue(output); expect(await h.run(input)).toEqual({ outcome: "accepted" }); expect(h.send).toHaveBeenCalledTimes(1);
    if (corruption === "nonliteral-evidence" || corruption === "historical-intent") { expect(h.state().funnels).toHaveLength(1); return; }
    expect(h.state().funnels).toEqual([]); expect(h.quote()?.fields).not.toHaveProperty("bedrooms"); expect(h.quote()?.link).toBeNull();
    expect(h.quote()?.fields.address).toBe(fullFields.address);
    expect(h.send.mock.calls[0][0].content).toBe("How many bedrooms are there, or is it a studio?"); expect(leftOut(h)).toBe(false);
  });

  it.each(["funnel", "state-insert", "state-save", "task-insert", "task-save", "receipt-prepare", "receipt-insert"] as Fault[])("rolls back all quote/link/task effects when %s persistence fails before submission", async fault => {
    const h = harness(), input = h.append(`${FULL_TEXT} Also update my gate note to use gate 1234.`);
    h.queue(h.output(input, fullFields, "link", { task: { title: "Update the existing customer access note", items: [{ title: "Update the gate note", evidenceQuote: "use gate 1234" }] } }));
    const beforeHistory = h.row().messageHistory; h.setFault(fault);
    expect(await h.run(input)).toEqual({ outcome: "failed" });
    expect(h.quoteRows()).toEqual([]); expect(h.state().funnels).toEqual([]);
    if (["funnel", "state-insert", "state-save", "receipt-prepare"].includes(fault)) expectInternalFailure(h, input);
    else if (fault === "receipt-insert") {
      // The reply attempt could not be saved: the existing review task is created on the verified line; nothing is sent.
      const tasks = h.tasks(); expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ title: "Review customer message after reply failure", sourceMessageId: input.providerMessageId,
        receivingPhoneNumberId: input.receivingPhoneNumberId, receivingPhoneNumber: BUSINESS,
        reply: { text: "No customer reply was submitted.", status: "suppressed", providerMessageId: null } });
    } else expect(h.state().cards).toEqual([]);
    expect(h.row().messageHistory).toBe(beforeHistory); expect(h.send).not.toHaveBeenCalled();
    if (fault === "receipt-insert") expect(h.state().drafts).toEqual([]);
    else expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "GENERATION_OR_PERSISTENCE_FAILED" });
    expect(h.events).toContain("rollback");
    expect(h.events).toContain(`fault:${fault}`);
  });

  it("a failed correction transaction preserves the previously durable quote and link exactly", async () => {
    const h = harness(); await h.turn(); const before = structuredClone({ cards: h.state().cards, funnels: h.state().funnels });
    h.setFault("receipt-prepare");
    const failed = await h.turn("Please change my new quote to 4 bedrooms and send the revised link.", { bedrooms: 4 }, "link");
    expect(failed.result.outcome).toBe("failed");
    expect(h.state().cards.filter(row => before.cards.some(old => old.id === row.id))).toEqual(before.cards);
    expect(h.state().cards).toHaveLength(before.cards.length + 1);
    expectUnsubmittedFailureReview(h, failed.input, "GENERATION_OR_PERSISTENCE_FAILED");
    expect(h.state().funnels).toEqual(before.funnels); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("a failed preparation while reusing a historical receipt rolls back current state, full receipt history and follow-up task before any send", async () => {
    const h = harness(true); await h.turn(); const originalLink = structuredClone(h.quote()!.link!);
    await h.turn("Please use 4 bedrooms for this new quote and send the revised link.", { bedrooms: 4 });
    const before = structuredClone({ cards: h.state().cards, funnels: h.state().funnels });
    h.setFault("receipt-prepare");
    const failed = await h.turn("Return to 3 bedrooms and send the original new cleaning quote link.", { bedrooms: 3 });
    expect(failed.result.outcome).toBe("failed");
    expect(h.state().cards.filter(row => before.cards.some(old => old.id === row.id))).toEqual(before.cards);
    expect(h.state().cards).toHaveLength(before.cards.length + 1);
    expectUnsubmittedFailureReview(h, failed.input, "GENERATION_OR_PERSISTENCE_FAILED");
    expect(h.state().funnels).toEqual(before.funnels);
    expect(h.send).toHaveBeenCalledTimes(2); expect(h.tasks()).toHaveLength(3);
    expect(h.events).toContain("fault:receipt-prepare"); expect(h.events).toContain("rollback");
    expect(h.state().drafts.at(-1)).toMatchObject({ status: "DISMISSED", errorCode: "GENERATION_OR_PERSISTENCE_FAILED" });
    h.setFault("none");
    expect((await h.turn("Please use 3 bedrooms and send that original new quote link now.", { bedrooms: 3 })).result.outcome).toBe("accepted");
    expect(h.quote()?.link).toEqual(originalLink); expect(h.state().funnels).toHaveLength(2);
    expect(JSON.parse(h.quoteRows()[0].metadata).quotes).toHaveLength(2);
    expect(h.send).toHaveBeenCalledTimes(3); expect(h.tasks()).toHaveLength(4);
  });

  it("records timeout as uncertain in the original SENDING receipt and never automatically retries the same provider message after a restart", async () => {
    const h = harness(); h.setTransport(async () => { throw Error("Synthetic provider timeout after submission may have been accepted"); });
    const first = await h.turn(); expect(first.result).toEqual({ outcome: "uncertain" });
    expect(h.events.filter(event => event === "provider-preconditions-verified")).toHaveLength(1);
    expect(h.state().drafts[0]).toMatchObject({ status: "SENDING", errorCode: "SUBMISSION_UNCERTAIN" });
    expect(h.state().funnels).toHaveLength(1); expect(h.quote()?.link).not.toBeNull(); expect(h.history().filter(turn => turn.role === "assistant")).toEqual([]);
    const before = structuredClone(h.state()); expect(await h.run(first.input)).toEqual({ outcome: "duplicate" });
    expect(h.state()).toEqual(before); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("acceptance-save failure rolls back accepted history, retains the durable quote, and blocks a second provider attempt", async () => {
    const h = harness(); h.setFault("acceptance-save"); const first = await h.turn();
    expect(first.result).toEqual({ outcome: "uncertain" }); expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.events).toContain("provider-preconditions-verified"); expect(h.events).toContain("fault:acceptance-save");
    expect(h.history().filter(turn => turn.role === "assistant")).toEqual([]); expect(h.state().funnels).toHaveLength(1);
    expect(h.state().drafts[0]).toMatchObject({ status: "SENDING", errorCode: "SUBMISSION_UNCERTAIN" });
    h.setFault("none"); expect(await h.run(first.input)).toEqual({ outcome: "duplicate" }); expect(h.send).toHaveBeenCalledTimes(1); expect(h.runner).toHaveBeenCalledTimes(1);
  });
});

describe("ordinary customer service and original human-task authority remain intact", () => {
  it.each(["legacy two-field", "explicit bookingQuote:null"] as const)("sends exact ordinary phrase/reference/protected-ID text once with task:null for %s output and blocks duplicate original events", async mode => {
    const h = harness(), input = h.append("Please handle my existing cleaning request and send its reference."), beforeHistory = structuredClone(h.history());
    const replyText = `I'll send your reference. We've updated your notes. Your booking is confirmed. Tomorrow is available. You're all set. We have reserved your appointment. We'll handle your request. Booking code MIB-123, confirmation number ABC-456, ${input.providerMessageId}, ${input.receivingPhoneNumberId}. Requested time: 10:30 EST.`;
    const beforeNative = structuredClone(h.state().nativeBookings);
    h.queue({ replyText, task: null, ...(mode === "explicit bookingQuote:null" ? { bookingQuote: null } : {}) });
    const results = await Promise.all([h.run(input), h.run(input), h.run(input)]);
    expect(results.filter(value => value.outcome === "accepted")).toHaveLength(1);
    expect(results.filter(value => value.outcome === "duplicate")).toHaveLength(2);
    expect(h.send.mock.calls).toEqual([[{ to: input.fromPhone, fromNumberId: input.receivingPhoneNumberId, content: replyText }]]);
    expect(h.runner).toHaveBeenCalledTimes(1); expect(h.readKnowledge.mock.calls).toEqual([[input.inboundText]]);
    const prompt = JSON.parse(h.runner.mock.calls[0][0].userPrompt);
    expect(Object.keys(prompt.context.binding).sort()).toEqual(["customerName", "fromPhone"]);
    expect(prompt.context.binding.fromPhone).toBe(PHONE); expect(prompt.context.receivingPhoneNumber).toBe(BUSINESS);
    expect(prompt.incomingMessage).toBe(input.inboundText);
    expect(prompt.context.originalConversation).toEqual(beforeHistory.map(modelTurn));
    expect(h.state().drafts).toHaveLength(1);
    expect(h.state().drafts[0]).toMatchObject({ inboundOpenPhoneId: input.providerMessageId, generatedDraft: replyText, approvedText: replyText,
      status: "SENT", outboundOpenPhoneId: "synthetic-outbound-1", errorCode: null, errorStage: null,
      capabilityResult: { phase: "submission_started", taskId: null } });
    expect(h.state().drafts[0].errorMessage ?? null).toBeNull();
    expectAcceptedHistory(h, input); expect(h.history().slice(0, -1)).toEqual(beforeHistory);
    expect(h.tasks()).toEqual([]); expect(h.quoteRows()).toEqual([]); expect(h.state().cards).toEqual([]); expect(h.state().funnels).toEqual([]);
    expect(h.state().nativeBookings).toEqual(beforeNative);
    expect(h.writes.every(write => ["madison_sms_drafts", "conversation_sessions"].includes(write.table))).toBe(true);
    expect(h.writes.some(write => ["failure-detail", "failure-review", "suppress", "uncertain"].includes(write.kind))).toBe(false);
    const accepted = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(input)).outcome);
    expect(h.state()).toEqual(accepted); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it.each(["null", "valid saved"] as const)("accepts 'Yes that's fine' to a saved staff availability question exactly once with %s quote state", async stateCase => {
    const h = harness();
    if (stateCase === "valid saved") {
      // Seed through the real in-memory quote store, not another runner output.
      const seed = h.append(FULL_TEXT), binding: CustomerSmsBinding = {
        sessionId: seed.sessionId, providerMessageId: seed.providerMessageId, fromPhone: seed.fromPhone,
        receivingPhoneNumberId: seed.receivingPhoneNumberId, receivingPhoneNumber: BUSINESS,
        inboundText: seed.inboundText, createdAt: NOW, receivedAt: seed.receivedAt, customerName: NAME,
        historyHash: createHash("sha256").update(h.row().messageHistory).digest("hex"),
      };
      const quoteStore = h.stores().quoteStore;
      await h.db.transaction((tx: any) => quoteStore.prepare(tx, {
        binding, previous: null, update: h.output(seed, fullFields, "collect").bookingQuote,
        originalConversation: h.history(), nowMs: NOW, replyText: "Thanks for those details.",
      }));
      expect(await quoteStore.read(binding)).toEqual(h.quote());
      expect(h.quote()).toMatchObject({ version: 1, revision: 1, fields: fullFields, link: null });
    } else expect(h.quote()).toBeNull();
    const staffTurn = {
      role: "assistant", content: "The team would like to drop by tomorrow morning, if possible. Will you be available then?",
      ts: NOW + h.row().messageCount, opMsgId: "synthetic-staff-availability-question", sessionId: 7,
      senderName: OWNER.name, direction: "outgoing", receivingPhoneNumberId: LINE, fromNumberId: LINE,
      from: BUSINESS, to: [PHONE],
    };
    h.row().messageHistory = JSON.stringify([...h.history(), staffTurn]); h.row().messageCount++;
    const input = h.append("Yes that's fine"), originalConversation = structuredClone(h.history());
    const beforeHistory = h.row().messageHistory, beforeCount = h.row().messageCount;
    const before = structuredClone({ cards: h.state().cards, funnels: h.state().funnels, quote: h.quote(), tasks: h.tasks() });
    const writeStart = h.writes.length, eventStart = h.events.length;
    expect(input.providerMessageId).toMatch(/^synthetic-inbound-\d+$/);
    expect(originalConversation.at(-2)).toEqual(staffTurn);
    expect(originalConversation.at(-1)).toMatchObject({ role: "user", content: input.inboundText, opMsgId: input.providerMessageId,
      sessionId: input.sessionId, receivingPhoneNumberId: LINE, direction: "incoming", from: PHONE, to: [BUSINESS] });
    const replyText = "Great! Thank you!";
    h.queue({ replyText, task: null, bookingQuote: null });
    const results = await Promise.all([h.run(input), h.run(input), h.run(input)]);
    expect(results.filter(value => value.outcome === "accepted")).toHaveLength(1);
    expect(results.filter(value => value.outcome === "duplicate")).toHaveLength(2);
    expect(h.runner).toHaveBeenCalledTimes(1);
    const prompt = JSON.parse(h.runner.mock.calls[0][0].userPrompt);
    expect(prompt.incomingMessage).toBe("Yes that's fine");
    expect(prompt.context.originalConversation).toEqual(originalConversation.map(modelTurn));
    expect(Object.keys(prompt.context.binding).sort()).toEqual(["customerName", "fromPhone"]);
    expect(prompt.context.binding.fromPhone).toBe(PHONE); expect(prompt.context.receivingPhoneNumber).toBe(BUSINESS);
    expect(h.runner.mock.calls[0][0].userPrompt).not.toContain(createHash("sha256").update(beforeHistory).digest("hex"));
    expect(prompt.context.smsBookingQuote.state).toEqual(before.quote);
    expect(prompt.context).not.toHaveProperty("knowledgeBase");
    expect(h.runner.mock.calls[0][0].systemPrompt.endsWith(`${CLAUDE_KNOWLEDGE_BASE_HEADING}${KNOWLEDGE}`)).toBe(true);
    expect(h.readKnowledge.mock.calls).toEqual([[input.inboundText]]);
    expect(h.send.mock.calls).toEqual([[{ to: PHONE, fromNumberId: LINE, content: replyText }]]);
    expect(h.state().drafts).toHaveLength(1);
    const receipt = h.state().drafts[0];
    expect(receipt).toMatchObject({ capability, inboundOpenPhoneId: input.providerMessageId, originalMessage: input.inboundText,
      status: "SENT", generatedDraft: replyText, approvedText: replyText, outboundOpenPhoneId: "synthetic-outbound-1",
      sentAt: new Date(NOW), errorCode: null, errorStage: null, capabilityResult: { phase: "submission_started", taskId: null } });
    expect(receipt.errorMessage ?? null).toBeNull();
    expect(receipt.capabilityResult).not.toHaveProperty("failureReviewRecorded");
    expectAcceptedHistory(h, input);
    expect(h.history().slice(0, -1)).toEqual(originalConversation);
    expect(h.history().at(-1)).toMatchObject({ role: "assistant", content: replyText, opMsgId: receipt.outboundOpenPhoneId });
    expect(h.row()).toMatchObject({ messageCount: beforeCount + 1, lastMessageText: replyText, lastMessageRole: "assistant" });
    expect(h.tasks()).toEqual([]); expect(h.tasks()).toEqual(before.tasks);
    expect(h.state().cards).toEqual(before.cards); expect(h.quote()).toEqual(before.quote);
    expect(h.state().funnels).toEqual(before.funnels);
    expect(h.writes.slice(writeStart).some(write => write.table === "ops_chat_messages" || write.table === "booking_funnel_records"
      || ["failure-detail", "failure-review", "suppress", "uncertain"].includes(write.kind))).toBe(false);
    expect(h.events.slice(eventStart)).not.toContain("rollback");
    const acceptedState = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(input)).outcome);
    expect(h.state()).toEqual(acceptedState); expect(h.runner).toHaveBeenCalledTimes(1); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("preserves ordinary reply/checklist text, creates no quote state and still requires human claim plus a completion note without booking or resolving a session", async () => {
    const h = harness(), text = "Please move my existing visit to Friday and use gate 1234.", input = h.append(text);
    const replyText = "Thanks, María! We'll take care of your request and confirm once the changes are made.";
    h.queue({ replyText, task: { title: "Review requested cleaning changes", items: [
      { title: "Move the existing visit to Friday", evidenceQuote: "move my existing visit to Friday" }, { title: "Update the gate note", evidenceQuote: "use gate 1234" },
    ] }, bookingQuote: null });
    expect(await h.run(input)).toEqual({ outcome: "accepted" }); expect(h.send.mock.calls[0][0]).toEqual({ to: PHONE, fromNumberId: LINE, content: replyText });
    expect(h.quoteRows()).toEqual([]); expect(h.state().funnels).toEqual([]); expect(h.tasks()).toHaveLength(1); expectAcceptedHistory(h, input);
    const store = h.stores().taskStore, id = h.tasks()[0].id;
    expect(await store.list()).toHaveLength(1);
    await expect(store.completeTask(id, "Not claimed", OWNER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await store.claimTask(id, OWNER)).toMatchObject({ status: "claimed", owner: OWNER });
    await expect(store.completeTask(id, "Other staff cannot confirm", OTHER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await store.completeItem(id, "item-1", OWNER); expect((await store.get(id))?.status).toBe("claimed");
    const done = await store.completeTask(id, "I completed both changes manually in the existing booking interface.", OWNER);
    expect(done).toMatchObject({ status: "done", completedBy: OWNER, completionNote: "I completed both changes manually in the existing booking interface.", reply: { text: replyText, status: "sent" } });
    expect(await h.stores().taskStore.get(id)).toEqual(done); expect(done.items.every(item => item.completedBy?.id === OWNER.id)).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(1); expect(h.quoteRows()).toEqual([]); expect(h.row().stage).toBe("CS_INBOUND");
    expect(h.writes.filter(value => value.table === "ops_chat_messages").every(value => [taskAction, "task-update"].includes(value.kind))).toBe(true);
  });

  it("keeps the server-added booking-link follow-up pending until its human owner claims and confirms completion with a note", async () => {
    const h = harness(), value = await h.turn(); expect(value.result.outcome).toBe("accepted");
    expect(h.tasks()).toHaveLength(1);
    const task = h.tasks()[0], beforeQuote = structuredClone(h.quote()), beforeFunnels = structuredClone(h.state().funnels);
    expect(task).toMatchObject({ title: FOLLOWUP_TITLE, status: "unclaimed", owner: null, completionNote: null,
      sourceMessageId: value.input.providerMessageId, sourceText: value.input.inboundText,
      items: [{ title: FOLLOWUP_ITEM, evidenceQuote: value.input.inboundText, completedBy: null, completedAt: null }],
      reply: { status: "sent", text: h.send.mock.calls[0][0].content } });
    const store = h.stores().taskStore;
    await expect(store.completeTask(task.id, "Not claimed", OWNER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(store.completeItem(task.id, task.items[0].id, OWNER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await store.claimTask(task.id, OWNER)).toMatchObject({ status: "claimed", owner: OWNER });
    await expect(store.completeTask(task.id, "Not the owner", OTHER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await store.completeItem(task.id, task.items[0].id, OWNER);
    expect(await store.get(task.id)).toMatchObject({ status: "claimed", completionNote: null });
    const done = await store.completeTask(task.id, "I reviewed the customer's booking-link completion manually.", OWNER);
    expect(done).toMatchObject({ status: "done", owner: OWNER, completedBy: OWNER,
      completionNote: "I reviewed the customer's booking-link completion manually." });
    expect(await h.stores().taskStore.get(task.id)).toEqual(done);
    expect(h.quote()).toEqual(beforeQuote); expect(h.state().funnels).toEqual(beforeFunnels);
    expect(h.row().stage).toBe("CS_INBOUND"); expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("a mixed new quote and real access-note request retains the actual task and its finalized durable acknowledgment before provider submission", async () => {
    const acknowledgment = "Thanks, María. We'll take care of your request and confirm once the access note is updated.";
    const h = harness(), value = await h.turn(`${FULL_TEXT} Also use gate 1234 for my existing customer access note.`, fullFields, "link", {
      replyText: acknowledgment,
      task: { title: "Update customer access note", items: [{ title: "Use the requested gate code", evidenceQuote: "use gate 1234" }] },
    });
    expect(value.result).toEqual({ outcome: "accepted" }); expect(h.tasks()).toHaveLength(1); expect(h.state().funnels).toHaveLength(1);
    const content = h.send.mock.calls[0][0].content, url = `${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`;
    expect(content.startsWith(`${acknowledgment}\n\nYour cleaning is ready to schedule. Here are the details:\n\n`)).toBe(true);
    expect(content.split(acknowledgment)).toHaveLength(2);
    expect(content).toContain("📅 Requested date: Friday, November 20\n⏰ Requested time: 10:30 AM");
    expect(content).toContain("🛏️ Home size: 3 bed / 2 bath\n💵 Total:");
    expect(content.match(/https?:\/\/[^\s]+/g)).toEqual([url]);
    expect(content.split("Last step to complete your booking:")).toHaveLength(2);
    expect(content.endsWith(`🔗 ${url}`)).toBe(true);
    expect(content.slice(acknowledgment.length)).not.toMatch(/access note (?:is|was|has been) updated|booking (?:confirmed|reserved)|arrival window|House/i);
    expect(h.send).toHaveBeenCalledTimes(1); expect(h.runner).toHaveBeenCalledTimes(1);
    expect(h.tasks()[0]).toMatchObject({ title: "Update customer access note", status: "unclaimed",
      reply: { text: h.send.mock.calls[0][0].content, status: "sent" }, items: [
        { title: "Use the requested gate code", evidenceQuote: "use gate 1234" },
        { title: FOLLOWUP_ITEM, evidenceQuote: value.input.inboundText },
      ] });
    expect(h.tasks()[0].reply.text).toContain(h.quote()!.link!.token); expectAcceptedHistory(h, value.input);
    const before = structuredClone(h.state());
    expect(["excluded", "duplicate"]).toContain((await h.run(value.input)).outcome);
    expect(h.state()).toEqual(before); expect(h.send).toHaveBeenCalledTimes(1); expect(h.runner).toHaveBeenCalledTimes(1);
  });

  it("keeps a grounded ordinary question's exact legacy two-field reply with no task or quote-state write", async () => {
    const h = harness(), input = h.append("Is a requested cleaning time guaranteed?");
    const replyText = "A requested cleaning time is a preference, not verified availability.";
    h.queue({ replyText, task: null }); expect(await h.run(input)).toEqual({ outcome: "accepted" });
    expect(h.send.mock.calls[0][0].content).toBe(replyText); expect(h.state().cards).toEqual([]); expect(h.state().funnels).toEqual([]);
    expect(h.writes.some(value => value.table === "ops_chat_messages")).toBe(false);
  });
});

// Owner, 2026-12-08: Instinct prices like a salesperson. A price request gets the price by text and never books; a customer
// who is ready to book still goes through the existing booking flow unchanged.
describe("price only: a price request never books (owner, 2026-12-08)", () => {
  const priceFacts: SmsBookingQuoteFields = { serviceId: "deep", bedrooms: 1, bathrooms: 1, condition: 7 };
  const snapshot = createPublicBookingPriceSnapshot({ ...pricing, ...priceFacts, extras: [], recurrence: "one-time" } as CallBookingQuotePricing);
  it("prices an undecided customer at the first-cleaning price, shows the regular-cleaning prices, and books nothing", async () => {
    const h = harness();
    const value = await h.turn("How much for a deep clean of 1 bed 1 bath, it's pretty dirty, maybe a 7? I haven't decided how often.", priceFacts, "quote",
      { replyText: "Thanks! Here's your price for the deep cleaning." });
    expect(value.result).toEqual({ outcome: "accepted" });
    const content = h.send.mock.calls[0][0].content;
    // New customers (owner-approved 2026-12-13): a price before booking says it is preliminary.
    expect(content).toBe(renderSmsBookingPriceOnlyText("Thanks! Here's your price for the deep cleaning.", null, snapshot, true, false, {}, { preliminary: true }));
    expect(content).toContain(`💵 First cleaning: $${snapshot.breakdown.firstCleaningTotalCents / 100}`);
    for (const recurrence of ["weekly", "biweekly", "monthly"] as const) {
      const future = createPublicBookingPriceSnapshot({ ...snapshot.input, recurrence }).breakdown.futureVisitTotalCents!;
      expect(content).toContain(`$${future / 100}`);
    }
    // Owner, 2026-12-08 (sales v5): no empty extras section, and never a claim that they declined extras.
    expect(content).not.toMatch(/No add-ons|Extras:|declin/i);
    expect(content.endsWith("What day works best to book your first cleaning? 🗓️")).toBe(true);
    expect(content).not.toMatch(/https?:|\/book\/|booked|reserved/i);
    expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]); expect(h.quote()?.link).toBeNull();
    // Undecided frequency is not saved as the customer's choice.
    expect(h.quote()?.fields).not.toHaveProperty("recurrence"); expect(h.quote()?.fields).not.toHaveProperty("extras");
    expectAcceptedHistory(h, value.input);
  });
  it("then books normally once the customer is ready (no extra confirmation step)", async () => {
    const h = harness();
    expect((await h.turn("Price for a deep clean, 3 bed 2 bath, condition 5?", { serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 5 }, "quote",
      { replyText: "Here's your price!" })).result.outcome).toBe("accepted");
    expect(h.state().funnels).toEqual([]);
    const book = await h.turn(`Great, book it every two weeks. ${NAME}, ${ADDRESS}, Friday November 20 at 10:30 am, no extras.`,
      { customerName: NAME, address: ADDRESS, requestedLocalDate: "2026-11-20", requestedLocalTime: "10:30", recurrence: "biweekly", extras: [], extrasConfirmed: true }, "link");
    expect(book.result).toEqual({ outcome: "accepted" }); expect(h.state().funnels).toHaveLength(1);
    const url = `${SMS_QUOTE_BOOKING_ORIGIN}${h.quote()!.link!.urlPath}`;
    expect(h.send.mock.calls[1][0].content).toBe(renderSmsBookingQuoteSummary(canonicalInput(), createPublicBookingPriceSnapshot(pricing), url));
    expect(h.tasks()).toHaveLength(1); expect(h.tasks()[0].title).toBe(FOLLOWUP_TITLE);
  });
  it("includes a paid extra the customer clearly asked for in the price, without the rest of the extras questions (owner, 2026-12-08)", async () => {
    const h = harness();
    const facts: SmsBookingQuoteFields = { ...priceFacts, extras: [{ id: "inside-fridge", quantity: 1 }] };
    const value = await h.turn("How much for a deep clean of 1 bed 1 bath, about a 7, and please do inside the fridge too?", facts, "quote", { replyText: "Here's your price!" });
    expect(value.result).toEqual({ outcome: "accepted" });
    const withFridge = createPublicBookingPriceSnapshot({ ...snapshot.input, extras: [{ id: "inside-fridge", quantity: 1 }] });
    expect(withFridge.breakdown.firstCleaningTotalCents).toBeGreaterThan(snapshot.breakdown.firstCleaningTotalCents); // the extra is priced (existing price list)
    const content = h.send.mock.calls[0][0].content;
    // New customers (owner-approved 2026-12-13): a price before booking says it is preliminary.
    expect(content).toBe(renderSmsBookingPriceOnlyText("Here's your price!", null, withFridge, true, false, {}, { preliminary: true }));
    expect(content).toContain(`💵 First cleaning: $${withFridge.breakdown.firstCleaningTotalCents / 100}`);
    expect(content).toContain("Inside Fridge");
    expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]);
  });
  it("shows each paid extra's own price: 16 interior windows at $10 each: $160 (owner, 2026-12-08)", async () => {
    const h = harness();
    await h.turn("Deep clean 1 bed 1 bath, about a 7, and 16 windows please. How much?", { ...priceFacts, extras: [{ id: "interior-windows", quantity: 16 }] }, "quote", { replyText: "Here's your price!" });
    const content = h.send.mock.calls[0][0].content;
    expect(content).toContain("💵 First cleaning: $432");
    expect(content).toContain("✨ Extras:\n16 × Interior Windows at $10 each: $160");
    expect(h.state().funnels).toEqual([]);
  });
  it("condition not known yet: the price is for normal condition and says so; nothing is saved as the customer's condition (owner, 2026-12-08)", async () => {
    const h = harness();
    const { condition: _condition, ...noCondition } = priceFacts;
    await h.turn("How much for a deep clean of my 1 bed 1 bath?", noCondition, "quote", { replyText: "Happy to help! Here's your price:" });
    const content = h.send.mock.calls[0][0].content;
    expect(content).toMatch(/^Happy to help! Here's your price:\n\n🧹 Service: Deep Cleaning\n🛏️ Home size: 1 bed \/ 1 bath\n💵 First cleaning: \$227\n/);
    // New customers (owner-approved 2026-12-13): a price before booking says it is preliminary.
    expect(content).toContain("\n\n📝 This price is for a home in normal condition. If it needs more work, let me know and I'll update it. Prices are based on the details so far; your final price is confirmed when you book.\n\n");
    expect(h.quote()!.fields.condition).toBeUndefined();
    expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]);
  });
  it("asks only for a missing pricing fact, never booking details, to give a price", async () => {
    const h = harness();
    const value = await h.turn("How much for a deep cleaning of my 2 bedroom?", { serviceId: "deep", bedrooms: 2 }, "quote", { replyText: "What's your address?" });
    expect(value.result).toEqual({ outcome: "accepted" });
    expect(h.send.mock.calls[0][0].content).toBe("How many bathrooms are there?");
    expect(h.state().funnels).toEqual([]); expect(h.tasks()).toEqual([]);
  });
});
