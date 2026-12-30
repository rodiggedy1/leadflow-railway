import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { madisonSmsDrafts, opsChatMessages } from "../../drizzle/schema";
import {
  CLAUDE_CUSTOMER_REPLY_CAPABILITY as capability,
  CLAUDE_CUSTOMER_TASK_ACTION as action, CHANGE_PART_CHANNEL,
  customerReplyPlanSchema, customerTaskSchema, taskActorSchema,
  type ChangeFlagDecision, type CustomerReplyPlan, type CustomerTask, type TaskActor,
} from "../../shared/claudeCustomerTasks";
import type { getDb } from "../db";
import { normalizePhone } from "../utils/phone";
import { customerSmsFailureDetailsSchema, type CustomerSmsFailureDetails } from "./claudeCustomerSmsFailure";
import { customerSmsContextHash, customerSmsEnvelopes, customerSmsHistory, customerSmsIds, customerSmsTurnAfter } from "./customerSmsFreshness";
import { attachProposedBookingAction } from "./claudeBookingActions";
import type { UnverifiedLineIdentity } from "./claudeCustomerSms";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export interface CustomerSmsBinding {
  /** Trusted application account namespace; never customer-provided. */
  account?: string;
  sessionId: number;
  providerMessageId: string;
  fromPhone: string;
  receivingPhoneNumberId: string;
  receivingPhoneNumber: string;
  inboundText: string;
  createdAt: number;
  receivedAt: number;
  customerName: string | null;
  /** Original model snapshot checksum; freshness uses historyContextHash. */
  historyHash: string;
  historyContextHash?: string;
}
export interface CustomerSmsClaim { draftId: number; key: string; binding: CustomerSmsBinding }
export type CustomerTaskErrorCode = "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "PRECONDITION_FAILED";
export class CustomerTaskStoreError extends Error {
  constructor(readonly code: CustomerTaskErrorCode, message: string) { super(message); this.name = "CustomerTaskStoreError"; }
}
const fail = (code: CustomerTaskErrorCode, message: string): never => { throw new CustomerTaskStoreError(code, message); };
const bindingSchema = z.object({
  account: z.string().min(1).default("openphone"), sessionId: z.number().int().positive(),
  providerMessageId: z.string().min(1), fromPhone: z.string().regex(/^\+[1-9]\d{7,14}$/),
  receivingPhoneNumberId: z.string().min(1), receivingPhoneNumber: z.string().regex(/^\+[1-9]\d{7,14}$/),
  inboundText: z.string().min(1), createdAt: z.number().finite(), receivedAt: z.number().finite(),
  customerName: z.string().nullable(), historyHash: z.string().regex(/^[a-f0-9]{64}$/),
  historyContextHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const envelopeSchema = z.object({ taskId: z.number().int().positive(), task: customerTaskSchema }).strict();
const rows = (result: unknown): Record<string, any>[] => (result as any)[0];
const header = (result: unknown): { insertId: number; affectedRows: number } => (result as any)[0];
const decode = (value: unknown): any => typeof value === "string" ? JSON.parse(value) : value;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
// Share the ORIGINAL inbound provider ID unique index with the existing draft path.
// The capability marks ownership; another capability's receipt is never taken over.
const keyFor = (binding: CustomerSmsBinding) => binding.providerMessageId;
const taskKeyFor = (binding: CustomerSmsBinding) => `cs-task:v1:${hash(JSON.stringify([binding.account ?? "openphone", binding.providerMessageId, binding.receivingPhoneNumberId]))}`;
const isInbound = (turn: any) => turn && ["user", "customer"].includes(turn.role);
const ids = customerSmsIds;
const stop = (text: string) => /^\s*(stop|unsubscribe|quit|end|remove me|opt.?out)\s*$/i.test(text);
/** Receiving-number marker on a review task whose line could not be verified. Never a phone number and
 * never used to send: replies are sent from the conversation's own receiving-line ID, not this field. */
export const UNVERIFIED_RECEIVING_LINE = "unverified";

export interface ClaudeCustomerTasksStore {
  claim(binding: CustomerSmsBinding): Promise<CustomerSmsClaim | null>;
  prepare(claim: CustomerSmsClaim, plan: CustomerReplyPlan, failure?: CustomerSmsFailureDetails): Promise<boolean | CustomerReplyPlan>;
  recordAcceptance(claim: CustomerSmsClaim, providerMessageId: string): Promise<boolean>;
  markUncertain(claim: CustomerSmsClaim): Promise<void>;
  suppress(claim: CustomerSmsClaim, code: string): Promise<void>;
  suppressBeforeSubmission(claim: CustomerSmsClaim, code: string, failure?: CustomerSmsFailureDetails): Promise<void>;
  verifyBeforeSubmission(claim: CustomerSmsClaim): Promise<boolean>;
  reportFailure(claim: CustomerSmsClaim, code: string, uncertain?: boolean): Promise<{ taskId: number; notify: boolean } | { skipped: string }>;
  reportUnverifiedLineFailure(identity: UnverifiedLineIdentity, code: string): Promise<{ taskId: number; notify: boolean } | { skipped: string }>;
  list(): Promise<CustomerTask[]>;
  get(id: number): Promise<CustomerTask | null>;
  claimTask(id: number, actor: TaskActor, expectedOwnerId?: string): Promise<CustomerTask>;
  completeItem(id: number, itemId: string, actor: TaskActor): Promise<CustomerTask>;
  /** An AI teammate ticks a step it can see is done on a card someone else has (owner-approved 2026-12-30). Never claims, never closes. */
  tickItem(id: number, itemId: string, actor: TaskActor): Promise<CustomerTask>;
  completeTask(id: number, note: string | undefined, actor: TaskActor): Promise<CustomerTask>;
  reopenTask(id: number, doneAt: number, note: string): Promise<boolean>;
  /** A person's one-tap answer to a fee, money or schedule-conflict step (./changeFlags). */
  answerFlag(id: number, itemId: string, decision: ChangeFlagDecision, actor: TaskActor): Promise<CustomerTask>;
}

type TaskCreator = ReturnType<typeof createClaudeCustomerTaskPersistence>["createTask"];
/** Saves the customer's task with its booking changes. Shared by texts and AI phone calls (owner, 2026-12-03: one piece of
 * code, so every improvement reaches both). Several booking changes in one message (owner, 2026-12-02): every change is made
 * and confirmed on its own. One request, one card (owner-approved 2026-12-29): they all stay on this one card, the first on
 * the card itself and each other one as a hidden part of it (./changeParts). One change: as before. */
export async function createTaskWithBookingChanges(tx: Tx, createTask: TaskCreator, identity: Parameters<TaskCreator>[1], plan: CustomerReplyPlan,
  taskKey: string, sourceText: string): Promise<number | null> {
  const several = Array.isArray(plan.task?.bookingAction) ? plan.task!.bookingAction as Array<{ itemIndex: number; action: unknown }> : null;
  const mainPlan = plan.task && several ? { ...plan, task: { title: plan.task.title, items: plan.task.items } } : plan;
  const id = await createTask(tx, identity, mainPlan, taskKey);
  // Optional booking-change proposal in its own private record; an unusable one is ignored (task stays manual).
  if (id !== null && plan.task && !several) await attachProposedBookingAction(tx, { id, items: plan.task.items.map((item, index) => ({ id: `item-${index + 1}`,
    evidenceQuote: item.evidenceQuote })) }, plan.task.bookingAction, sourceText);
  if (id !== null && plan.task && several) {
    for (let n = 0; n < several.length; n++) {
      const entry = several[n];
      const item = plan.task.items[entry.itemIndex];
      if (!item) continue;
      if (n === 0) {
        await attachProposedBookingAction(tx, { id, items: [{ id: `item-${entry.itemIndex + 1}`, evidenceQuote: item.evidenceQuote }] }, entry.action, sourceText);
        continue;
      }
      await (await import("./changeParts")).addChangePart(tx, id, { identity, replyText: plan.replyText, item, change: entry.action, sourceText,
        key: `${taskKey}:change-${n + 1}`, stepId: `item-${entry.itemIndex + 1}` });
    }
  }
  return id;
}

/** Internal shared persistence only; task ownership/completion remain in the canonical store. */
export function createClaudeCustomerTaskPersistence() {
  function parseTask(row: Record<string, any>): CustomerTask {
    try {
      const envelope = envelopeSchema.parse(decode(row.metadata));
      const task = envelope.task;
      if (row.quickAction !== action || (row.channel !== "command" && row.channel !== CHANGE_PART_CHANNEL) || envelope.taskId !== Number(row.id)
        || task.id !== Number(row.id) || (task.sessionId === null ? row.sessionId !== null : task.sessionId !== Number(row.sessionId))
        || (task.status === "unclaimed" && (task.owner !== null || task.claimedAt !== null))
        || (task.status !== "unclaimed" && (!task.owner || task.claimedAt === null))
        || (task.status === "done" && (!task.completedBy || task.completedAt === null
          || task.completedBy.id !== task.owner?.id || task.items.some(item => !item.completedBy || item.completedAt === null)))
        || new Set(task.items.map(item => item.id)).size !== task.items.length) throw new Error("Invalid task state");
      return task;
    } catch { return fail("PRECONDITION_FAILED", "The stored customer task is invalid. No task action was performed."); }
  }
  async function taskRow(tx: Tx, id: number): Promise<Record<string, any>> {
    const [row] = rows(await tx.execute(sql`SELECT * FROM ops_chat_messages WHERE id = ${id} AND quickAction = ${action} FOR UPDATE`));
    if (!row) return fail("NOT_FOUND", "Customer task not found.");
    return row;
  }
  async function saveTask(tx: Tx, task: CustomerTask): Promise<void> {
    customerTaskSchema.parse(task);
    const changed = header(await tx.execute(sql`UPDATE ops_chat_messages SET metadata = ${JSON.stringify({ taskId: task.id, task })},
      lastActivityAt = ${Date.now()} WHERE id = ${task.id} AND quickAction = ${action}`));
    if (changed.affectedRows !== 1) fail("CONFLICT", "Customer task could not be saved.");
  }
  async function createTask(tx: Tx, identity: Pick<CustomerTask, "sessionId" | "customerName" | "customerPhone" | "sourceMessageId" | "sourceText" | "receivedAt" | "receivingPhoneNumberId" | "receivingPhoneNumber"> & { email?: Extract<CustomerTask, { email: unknown }>['email']; call?: Extract<CustomerTask, { call: unknown }>['call'] }, plan: CustomerReplyPlan, activeDedupKey: string,
    /** A booking change of another card (./changeParts): never shown as a card of its own. */
    partOf?: number): Promise<number | null> {
    if (!plan.task) return null;
    const id = Number(header(await tx.insert(opsChatMessages).values({
      ...(partOf ? { channel: CHANGE_PART_CHANNEL, replyToId: partOf } : { channel: "command" }), authorName: "Instinct", authorRole: "system", body: plan.task.title,
      quickAction: action, sessionId: identity.sessionId, cardStatus: "active",
      activeDedupKey, lastActivityAt: Date.now(),
    })).insertId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("CUSTOMER_TASK_INSERT_ID_MISSING");
    const now = Date.now();
    const task = customerTaskSchema.parse({ id, version: 1, kind: action, ...identity, title: plan.task.title,
      items: plan.task.items.map((item, index) => ({ ...item, id: `item-${index + 1}`, completedBy: null, completedAt: null })),
      status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
      reply: identity.call ? { text: "", status: "not_applicable", providerMessageId: null }
        : { text: plan.replyText, status: "prepared", providerMessageId: null },
      activity: [{ action: "created", actor: null, at: now, note: null }],
    });
    await saveTask(tx, task);
    return id;
  }
  return { parseTask, taskRow, saveTask, createTask };
}

/**
 * One task per person (owner, 2026-12-19: "it was the same issue and it created 3 separate posts from maya and 3 separate
 * tasks"; "no time limit needed"). While someone's text conversation has an open task (unclaimed, or claimed and not done),
 * the work from their later texts is added to it instead of a new card: Instinct's staff steps, "Handled by Instinct" work
 * and team availability (ticked when LeadFlow already did it). The card moves to the bottom of the board and shows their
 * newest text, and keeps its one AI line. These stay their own card and never receive other work: "Changed in Launch27" and
 * "Payment declined" tasks, phone-call and email tasks. A later booking change (`change`) goes on the open card,
 * first on the one that already has that very change (owner-approved 2026-12-29: one request, one card, one agent). Work
 * without a change joins a card with a booking change only while a teammate can still pick it up there (./changeParts
 * roomOnCard); otherwise it gets its own card, so an AI teammate always starts on it.
 * Never into a card made on an earlier day, and a cleaner's text only into the card from that same text (owner, 2026-12-27);
 * except the very same booking change asked again (`change`): it joins the open card that already has it.
 */
export async function openTaskForConversation(tx: Tx, sessionId: number | null | undefined, now: number = Date.now(),
  sourceMessageId?: string, change?: unknown): Promise<CustomerTask | null> {
  if (!sessionId) return null;
  // Owner, 2026-12-27: a team's text about today's customer was added to yesterday's card about another customer, and Maya
  // mixed the two up. A cleaner or team phone texts about a different customer each job, so a cleaner's text only joins the
  // card made from that same text (one text, one card: Andrea's case, 2026-12-19); a different text gets its own card.
  const [session] = rows(await tx.execute(sql`SELECT leadPhone FROM conversation_sessions WHERE id = ${sessionId} LIMIT 1`));
  const digits = String(session?.leadPhone ?? "").replace(/\D/g, "").slice(-10);
  const cleanerPhone = digits.length === 10 && rows(await tx.execute(sql`SELECT id FROM cleaner_profiles
    WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) = ${digits} LIMIT 1`)).length > 0;
  const { isLaunch27ChangeTask, isPaymentRecoveryTask } = await import("../../shared/claudeCustomerTasks");
  const { parseTask } = createClaudeCustomerTaskPersistence();
  const found = rows(await tx.execute(sql`SELECT * FROM ops_chat_messages WHERE channel = 'command' AND quickAction = ${action}
    AND sessionId = ${sessionId} ORDER BY id DESC LIMIT 50 FOR UPDATE`));
  const withChange = change !== undefined && change !== null, parts = await import("./changeParts");
  const same = withChange && !cleanerPhone ? await parts.openCardWithChange(tx, found.flatMap(row => {
    try { return [parseTask(row)]; } catch { return []; }
  }).filter(task => task.status !== "done" && !("email" in task) && !isLaunch27ChangeTask(task) && !isPaymentRecoveryTask(task)), change) : null;
  if (same) return same;
  for (const row of found) {
    let task: CustomerTask;
    try { task = parseTask(row); } catch { continue; }
    if (task.status === "done" || "email" in task || "call" in task || isLaunch27ChangeTask(task) || isPaymentRecoveryTask(task)) continue;
    // New day, new card (owner, 2026-12-27): a card made on an earlier day (Eastern time) never takes today's texts.
    if (easternDay(taskCreatedAt(task, row)) !== easternDay(now)) continue;
    if (cleanerPhone && (!sourceMessageId || task.sourceMessageId !== sourceMessageId)) continue;
    if (!withChange) {
      const room = await parts.roomOnCard(tx, task);
      if (room.hasChange && !room.free) continue;
    }
    return task;
  }
  return null;
}

const EASTERN_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** The calendar day in Eastern time, e.g. "2026-12-27". */
export const easternDay = (at: number): string => EASTERN_DAY.format(new Date(at));
/** When the card was made: its "created" activity (the row's createdAt moves each time a text is added). */
function taskCreatedAt(task: CustomerTask, row: Record<string, any>): number {
  const created = task.activity.find(entry => entry.action === "created")?.at;
  if (typeof created === "number" && Number.isFinite(created)) return created;
  const fallback = new Date(row.createdAt).getTime();
  return Number.isFinite(fallback) ? fallback : 0;
}

/** The task (open or done) of this conversation that already took this piece of work (addToOpenTask's `key` and kind), so
 * a job that runs again never adds it twice, nor makes a new card for it once that task is closed. */
export async function taskWithAddedWork(tx: Tx, sessionId: number | null | undefined, key: string, itemPrefix?: string): Promise<number | null> {
  if (!sessionId) return null;
  const marker = `"id":"${itemPrefix ?? "added"}-${hash(key).slice(0, 10)}-%`;
  const [row] = rows(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE channel = 'command' AND quickAction = ${action}
    AND sessionId = ${sessionId} AND metadata LIKE ${`%${marker}`} ORDER BY id DESC LIMIT 1`));
  return row ? Number(row.id) : null;
}

/** Adds a later text's work to the person's open task (see openTaskForConversation). `key` names this piece of work: the
 * same key twice adds nothing the second time. Items marked done are ticked by LeadFlow AI. Returns the task's id. */
export async function addToOpenTask(tx: Tx, task: CustomerTask, work: { key: string; sourceMessageId: string; text: string;
  items: Array<{ title: string; done?: boolean }>; itemPrefix?: string }, now: number = Date.now()): Promise<number> {
  const { LEADFLOW_AI_ACTOR } = await import("../../shared/claudeBookingActions");
  const { addedStepId } = await import("../../shared/claudeCustomerTasks");
  const { saveTask } = createClaudeCustomerTaskPersistence();
  const kind = work.itemPrefix ?? "added", keyHash = hash(work.key).slice(0, 10), prefix = `${kind}-${keyHash}-`;
  if (task.items.some(item => item.id.startsWith(prefix))) return task.id;
  const text = work.text.trim() || task.sourceText;
  work.items.forEach((item, index) => {
    const done = Boolean(item.done);
    const id = addedStepId(kind, keyHash, now, index + 1);
    // The step quotes the later text; that is how the card keeps it (see taskLaterMessages). No new stored fields.
    task.items.push({ id, title: item.title, evidenceQuote: text, completedBy: done ? { ...LEADFLOW_AI_ACTOR } : null, completedAt: done ? now : null });
    if (done) task.activity.push({ action: "item_completed", actor: { ...LEADFLOW_AI_ACTOR }, at: now, note: id });
  });
  await saveTask(tx, task);
  // Back to the bottom of the board, where new things appear.
  await tx.execute(sql`UPDATE ops_chat_messages SET createdAt = ${new Date(now)} WHERE id = ${task.id} AND quickAction = ${action}`);
  // And a new message on the board about it, so it isn't buried in the card (owner, 2026-12-30).
  await (await import("./cardUpdates")).announceCardNews(tx, task, { key: work.key, text }, now);
  console.log(`[OneTaskPerPerson] session ${task.sessionId}: added ${work.items.length} step(s) to open task #${task.id} instead of a new card (${work.key.slice(0, 80)})`);
  return task.id;
}

/** Passive factory: no application DB fetch, network, model, sender, or booking action. */
export function createClaudeCustomerTasksStore(db: Db, options: {
  /** SMS-only opt-in. Runs after freshness, in the task/reply transaction. */
  preparePlan?: (tx: Tx, claim: CustomerSmsClaim, plan: CustomerReplyPlan) => Promise<CustomerReplyPlan | null>;
} = {}): ClaudeCustomerTasksStore {
  const { parseTask, taskRow, saveTask, createTask } = createClaudeCustomerTaskPersistence();
  function validateReceipt(draft: Record<string, any> | undefined, claim: CustomerSmsClaim): Record<string, any> {
    const binding = bindingSchema.parse(claim.binding);
    if (!draft || !Number.isSafeInteger(claim.draftId) || claim.draftId <= 0 || claim.key !== keyFor(binding)
      || draft.capability !== capability || draft.inboundOpenPhoneId !== claim.key
      || Number(draft.sessionId) !== binding.sessionId || draft.fromPhone !== binding.fromPhone
      || draft.originalMessage !== binding.inboundText) return fail("CONFLICT", "Customer reply receipt binding changed.");
    try {
      if (JSON.stringify(bindingSchema.parse(decode(draft.resolvedContext))) !== JSON.stringify(binding)) throw new Error("binding");
    } catch { return fail("CONFLICT", "Customer reply receipt binding changed."); }
    return draft;
  }
  async function receipt(tx: Tx, claim: CustomerSmsClaim): Promise<Record<string, any>> {
    const [draft] = rows(await tx.execute(sql`SELECT * FROM madison_sms_drafts WHERE id = ${claim.draftId} FOR UPDATE`));
    return validateReceipt(draft, claim);
  }
  async function saveFailure(tx: Tx, claim: CustomerSmsClaim, failure?: CustomerSmsFailureDetails): Promise<void> {
    if (!failure) return;
    const detail = JSON.stringify(customerSmsFailureDetailsSchema.parse(failure));
    const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET errorMessage = ${detail}
      WHERE id = ${claim.draftId} AND capability = ${capability} AND status IN ('TOOLS_RUNNING', 'SENDING')
      AND outboundOpenPhoneId IS NULL AND sentAt IS NULL AND (errorCode IS NULL OR errorCode <> 'SUBMISSION_UNCERTAIN')`));
    if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_FAILURE_DETAIL_SAVE_FAILED");
  }
  async function fresh(tx: Tx, binding: CustomerSmsBinding, compareContext = true): Promise<boolean> {
    const [session] = rows(await tx.execute(sql`SELECT * FROM conversation_sessions WHERE id = ${binding.sessionId} FOR UPDATE`));
    if (!session || normalizePhone(session.leadPhone) !== binding.fromPhone
      || session.lastInboundPhoneNumberId !== binding.receivingPhoneNumberId || Number(session.smsOptOut) !== 0
      || binding.fromPhone === binding.receivingPhoneNumber || stop(binding.inboundText)
      || typeof session.messageHistory !== "string") return false;
    let history: any;
    try { history = JSON.parse(session.messageHistory); } catch { return false; }
    if (!Array.isArray(history) || history.some(turn => !turn || typeof turn !== "object" || typeof turn.role !== "string" || typeof turn.content !== "string")) return false;
    const contextHash = customerSmsContextHash(history);
    if (compareContext && binding.historyContextHash && binding.historyContextHash !== contextHash) return false;
    if (!binding.historyContextHash && contextHash) binding.historyContextHash = contextHash;
    const matches = history.map((turn, index) => ({ turn, index })).filter(({ turn }) => ids(turn).includes(binding.providerMessageId));
    if (matches.length !== 1 || !isInbound(matches[0].turn) || ids(matches[0].turn).length !== 1
      || matches[0].turn.content !== binding.inboundText) return false;
    const anchor = matches[0];
    if (history.some(turn => turn !== anchor.turn && customerSmsTurnAfter(history, turn, anchor.turn)
      && (isInbound(turn) || ["assistant", "agent", "office"].includes(turn.role)))) return false;
    const envelopes = customerSmsEnvelopes(anchor.turn);
    if (!envelopes.length) return false;
    for (const part of envelopes) {
      if (part.sessionId != null && String(part.sessionId) !== String(binding.sessionId)) return false;
      if (part.direction != null && part.direction !== "incoming") return false;
      for (const field of ["phoneNumberId", "receivingPhoneNumberId"]) {
        if (part[field] != null && part[field] !== binding.receivingPhoneNumberId) return false;
      }
      for (const field of ["to", "toPhone", "businessLine", "businessPhone", "receivingPhoneNumber"]) {
        if (part[field] == null) continue;
        const value = Array.isArray(part[field]) && part[field].length === 1 ? part[field][0] : part[field];
        if (typeof value !== "string" || normalizePhone(value) !== binding.receivingPhoneNumber) return false;
      }
      for (const field of ["from", "fromPhone", "customerPhone"]) {
        if (part[field] != null && normalizePhone(part[field]) !== binding.fromPhone) return false;
      }
    }
    return rows(await tx.execute(sql`SELECT id FROM sms_opt_outs WHERE phone = ${binding.fromPhone}`)).length === 0;
  }
  /** The provider id of a text this same customer sent after this one, on this same line, or null. Locks the
   * conversation row like fresh(). Staff, Instinct and system texts never count: only the customer's own newer text. */
  async function newerCustomerText(tx: Tx, binding: CustomerSmsBinding): Promise<string | null> {
    const [session] = rows(await tx.execute(sql`SELECT * FROM conversation_sessions WHERE id = ${binding.sessionId} FOR UPDATE`));
    if (!session || normalizePhone(session.leadPhone) !== binding.fromPhone) return null;
    const history = customerSmsHistory(session.messageHistory);
    if (!history) return null;
    const anchor = history.find(turn => isInbound(turn) && ids(turn).includes(binding.providerMessageId));
    if (!anchor) return null;
    for (const turn of history) {
      if (turn === anchor || !isInbound(turn) || !customerSmsTurnAfter(history, turn, anchor)) continue;
      const turnIds = ids(turn);
      if (!turnIds.length || turnIds.includes(binding.providerMessageId)) continue;
      const parts = customerSmsEnvelopes(turn);
      if (parts.some(part => ["phoneNumberId", "receivingPhoneNumberId"].some(field => part[field] != null && part[field] !== binding.receivingPhoneNumberId))) continue;
      if (parts.some(part => ["from", "fromPhone", "customerPhone"].some(field => part[field] != null && normalizePhone(part[field]) !== binding.fromPhone))) continue;
      return turnIds[0];
    }
    return null;
  }
  /** Why a failure review must still be skipped: the conversation no longer belongs to this customer, or the customer
   * opted out (conversation flag, opt-out list or a STOP text). Locks the conversation row like fresh(). */
  async function reviewBlock(tx: Tx, binding: CustomerSmsBinding): Promise<string | null> {
    const [session] = rows(await tx.execute(sql`SELECT * FROM conversation_sessions WHERE id = ${binding.sessionId} FOR UPDATE`));
    if (!session || normalizePhone(session.leadPhone) !== binding.fromPhone) return "SESSION_CHANGED";
    if (Number(session.smsOptOut) !== 0 || stop(binding.inboundText)
      || rows(await tx.execute(sql`SELECT id FROM sms_opt_outs WHERE phone = ${binding.fromPhone}`)).length > 0) return "OPTED_OUT";
    return null;
  }
  function taskId(draft: Record<string, any>): number | null {
    const state = decode(draft.capabilityResult);
    if (state?.taskId == null) return null;
    if (!Number.isSafeInteger(state.taskId) || state.taskId <= 0) return fail("CONFLICT", "Customer task receipt is invalid.");
    return state.taskId;
  }
  async function replyTask(tx: Tx, draft: Record<string, any>, claim: CustomerSmsClaim): Promise<CustomerTask | null> {
    const id = taskId(draft);
    if (id === null) return null;
    const task = parseTask(await taskRow(tx, id));
    const state = decode(draft.capabilityResult);
    const internalFailureText = draft.generatedDraft == null && state?.failureReviewRecorded === true
      && typeof state.failureReviewText === "string" && task.reply.status === "suppressed"
      && task.reply.text === state.failureReviewText;
    if (task.sessionId !== claim.binding.sessionId || task.sourceMessageId !== claim.binding.providerMessageId
      || task.customerPhone !== claim.binding.fromPhone || task.receivingPhoneNumberId !== claim.binding.receivingPhoneNumberId
      || (task.reply.text !== draft.generatedDraft && !internalFailureText)) return fail("CONFLICT", "Customer task reply binding changed.");
    return task;
  }
  function requireOwner(task: CustomerTask, actor: TaskActor): void {
    if (!task.owner || task.owner.id !== actor.id) fail("FORBIDDEN", "Only the staff member who claimed this task may confirm it done.");
  }
  async function mutateTask(id: number, rawActor: TaskActor, change: (task: CustomerTask, actor: TaskActor) => boolean): Promise<CustomerTask> {
    const actor = taskActorSchema.parse(rawActor);
    return db.transaction(async tx => {
      const task = parseTask(await taskRow(tx, id));
      if (change(task, actor)) {
        await saveTask(tx, task);
        // The card's other booking changes end with it.
        if (task.status === "done") await (await import("./changeParts")).finishParts(tx, task, actor);
      }
      return task;
    });
  }
  return {
    async claim(rawBinding) {
      const binding = bindingSchema.parse(rawBinding), key = keyFor(binding);
      try {
        return await db.transaction(async tx => {
          if (rows(await tx.execute(sql`SELECT id FROM madison_sms_drafts WHERE inboundOpenPhoneId = ${key}`)).length) return null;
          if (!await fresh(tx, binding)) return fail("PRECONDITION_FAILED", "The incoming customer message is no longer eligible for a reply.");
          const now = new Date();
          const draftId = Number(header(await tx.insert(madisonSmsDrafts).values({
            inboundOpenPhoneId: key, sessionId: binding.sessionId, fromPhone: binding.fromPhone,
            senderName: binding.customerName, senderType: "customer", status: "TOOLS_RUNNING", capability, capabilityVersion: 1,
            originalMessage: binding.inboundText, resolvedContext: binding, capabilityResult: { phase: "claimed", taskId: null },
            observations: [], suggestedActions: [], followUps: [], sendPolicyMode: "automatic",
            sendPolicyEnabled: 1, sendPolicyEvaluatedAt: now, createdAt: now, updatedAt: now,
          })).insertId);
          if (!Number.isSafeInteger(draftId) || draftId <= 0) throw new Error("CUSTOMER_REPLY_INSERT_ID_MISSING");
          return { draftId, key, binding };
        });
      } catch (error) {
        if ((error as { code?: string })?.code === "ER_DUP_ENTRY") return null;
        throw error;
      }
    },
    prepare: (claim, rawPlan, failure) => db.transaction(async tx => {
      const originalPlan = options.preparePlan ? null : customerReplyPlanSchema.parse(rawPlan), draft = await receipt(tx, claim);
      if (draft.status !== "TOOLS_RUNNING") return false;
      if (draft.dismissedAt || draft.dismissedBy || !await fresh(tx, claim.binding)) {
        const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET status = 'DISMISSED', errorStage = 'GATE',
          errorCode = ${"STALE_CUSTOMER_MESSAGE"}, updatedAt = NOW(3)
          WHERE id = ${claim.draftId} AND capability = ${capability} AND status = 'TOOLS_RUNNING'`));
        if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_SUPPRESSION_SAVE_FAILED");
        return false;
      }
      await saveFailure(tx, claim, failure);
      const preparedPlan = await options.preparePlan?.(tx, claim, rawPlan) ?? null;
      const plan = originalPlan ?? customerReplyPlanSchema.parse(preparedPlan ?? rawPlan);
      // Owner, 2026-12-01: task item quotes no longer have to be word for word from the customer's text.
      const identity = {
        sessionId: claim.binding.sessionId, customerName: claim.binding.customerName, customerPhone: claim.binding.fromPhone,
        sourceMessageId: claim.binding.providerMessageId, sourceText: claim.binding.inboundText,
        receivedAt: claim.binding.receivedAt, receivingPhoneNumberId: claim.binding.receivingPhoneNumberId,
        receivingPhoneNumber: claim.binding.receivingPhoneNumber,
      };
      // One task per person (owner, 2026-12-19; booking changes too, owner-approved 2026-12-29): the work goes into the person's open task.
      // The reply receipt then has no task of its own (taskId null), so the open task's own reply record is never touched.
      const open = plan.task ? await openTaskForConversation(tx, identity.sessionId, Date.now(), identity.sourceMessageId, plan.task.bookingAction) : null;
      // Work nobody would start on there (a teammate already took that card) is on its own card, which then holds this reply.
      let ownCard: number | null = null;
      if (open && plan.task?.bookingAction != null) ownCard = await (await import("./changeParts")).addRequestToOpenCard(tx, open, { identity, plan, key: taskKeyFor(claim.binding) });
      else if (open && plan.task) await addToOpenTask(tx, open, { key: taskKeyFor(claim.binding), sourceMessageId: identity.sourceMessageId,
        text: identity.sourceText, items: plan.task.items.map(item => ({ title: item.title })) });
      // Otherwise the task and its booking changes (one or several), shared with AI phone calls.
      const id = open ? ownCard : await createTaskWithBookingChanges(tx, createTask, identity, plan, taskKeyFor(claim.binding), claim.binding.inboundText);
      const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET status = 'SENDING', generatedDraft = ${plan.replyText},
        approvedText = ${plan.replyText}, capabilityResult = ${JSON.stringify({ phase: "submission_started", taskId: id })},
        updatedAt = NOW(3) WHERE id = ${claim.draftId} AND capability = ${capability} AND status = 'TOOLS_RUNNING'`));
      if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_PREPARE_FAILED");
      return preparedPlan ? plan : true;
    }),
    recordAcceptance: (claim, providerMessageId) => db.transaction(async tx => {
      if (!providerMessageId?.trim()) return fail("PRECONDITION_FAILED", "A provider acceptance ID is required.");
      const draft = await receipt(tx, claim);
      if (draft.status === "SENT") {
        if (draft.outboundOpenPhoneId !== providerMessageId) return fail("CONFLICT", "A different reply acceptance is already recorded.");
        return true;
      }
      if (draft.status !== "SENDING") return false;
      if (typeof draft.generatedDraft !== "string" || !draft.generatedDraft || draft.approvedText !== draft.generatedDraft
        || decode(draft.capabilityResult)?.phase !== "submission_started") return fail("CONFLICT", "Prepared reply receipt changed.");
      const [session] = rows(await tx.execute(sql`SELECT * FROM conversation_sessions WHERE id = ${claim.binding.sessionId} FOR UPDATE`));
      if (!session || normalizePhone(session.leadPhone) !== claim.binding.fromPhone) return fail("CONFLICT", "Customer reply session binding changed.");
      let history: any;
      try { history = JSON.parse(session.messageHistory); } catch { return fail("CONFLICT", "Customer reply history is invalid."); }
      if (!Array.isArray(history)) return fail("CONFLICT", "Customer reply history is invalid.");
      const task = await replyTask(tx, draft, claim), now = Date.now();
      const existing = history.filter(turn => ids(turn).includes(providerMessageId));
      if (existing.length && (existing.length !== 1 || existing[0]?.role !== "assistant" || existing[0]?.content !== draft.generatedDraft)) {
        return fail("CONFLICT", "The acceptance ID is already bound to a different message.");
      }
      if (!existing.length) {
        const entry = { role: "assistant", content: draft.generatedDraft, ts: now, senderName: "Instinct", opMsgId: providerMessageId,
          fromNumberId: claim.binding.receivingPhoneNumberId, receivingPhoneNumberId: claim.binding.receivingPhoneNumberId,
          from: claim.binding.receivingPhoneNumber, to: [claim.binding.fromPhone] };
        const changed = header(await tx.execute(sql`UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(${JSON.stringify(entry)} AS JSON)),
          lastMessageText = ${draft.generatedDraft.slice(0, 255)}, lastMessageTs = ${now}, lastMessageRole = 'assistant',
          messageCount = messageCount + 1 WHERE id = ${claim.binding.sessionId} AND leadPhone = ${session.leadPhone}`));
        if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_HISTORY_SAVE_FAILED");
      }
      const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET status = 'SENT', outboundOpenPhoneId = ${providerMessageId},
        sentAt = NOW(3), errorStage = NULL, errorCode = NULL, updatedAt = NOW(3)
        WHERE id = ${claim.draftId} AND capability = ${capability} AND status = 'SENDING'`));
      if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_ACCEPTANCE_SAVE_FAILED");
      if (task) { task.reply = { text: draft.generatedDraft, status: "sent", providerMessageId }; await saveTask(tx, task); }
      return true; // Provider acceptance only; deliberately never sets deliveredAt.
    }),
    markUncertain: claim => db.transaction(async tx => {
      const draft = await receipt(tx, claim);
      if (draft.status !== "SENDING") return;
      const task = await replyTask(tx, draft, claim);
      await tx.execute(sql`UPDATE madison_sms_drafts SET errorStage = 'SEND', errorCode = 'SUBMISSION_UNCERTAIN', updatedAt = NOW(3)
        WHERE id = ${claim.draftId} AND capability = ${capability} AND status = 'SENDING'`);
      if (task) { task.reply.status = "uncertain"; await saveTask(tx, task); }
    }),
    suppress: (claim, code) => db.transaction(async tx => {
      const draft = await receipt(tx, claim);
      if (draft.status !== "TOOLS_RUNNING") return;
      const task = await replyTask(tx, draft, claim);
      await tx.execute(sql`UPDATE madison_sms_drafts SET status = 'DISMISSED', errorStage = 'GATE', errorCode = ${code}, updatedAt = NOW(3)
        WHERE id = ${claim.draftId} AND capability = ${capability} AND status = 'TOOLS_RUNNING'`);
      if (task) { task.reply.status = "suppressed"; await saveTask(tx, task); }
    }),
    // Only the coordinator's branch BEFORE calling send may invoke this. An
    // uncertain submission/acceptance must never be converted to a retryable state.
    suppressBeforeSubmission: (claim, code, failure) => db.transaction(async tx => {
      const draft = await receipt(tx, claim);
      if (!["TOOLS_RUNNING", "SENDING"].includes(draft.status)) return;
      if (draft.outboundOpenPhoneId || draft.sentAt || draft.errorCode === "SUBMISSION_UNCERTAIN")
        return fail("CONFLICT", "A submitted or uncertain reply cannot be released.");
      const task = await replyTask(tx, draft, claim);
      if (task?.reply.status === "uncertain" || task?.reply.providerMessageId)
        return fail("CONFLICT", "A submitted or uncertain reply cannot be released.");
      await saveFailure(tx, claim, failure);
      const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET status = 'DISMISSED', errorStage = 'GATE',
        errorCode = ${code}, updatedAt = NOW(3) WHERE id = ${claim.draftId} AND capability = ${capability}
        AND status IN ('TOOLS_RUNNING', 'SENDING') AND outboundOpenPhoneId IS NULL AND sentAt IS NULL
        AND (errorCode IS NULL OR errorCode <> 'SUBMISSION_UNCERTAIN')`));
      if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_NO_SUBMISSION_SAVE_FAILED");
      if (task) { task.reply.status = "suppressed"; await saveTask(tx, task); }
    }),
    verifyBeforeSubmission: claim => db.transaction(async tx => {
      const draft = await receipt(tx, claim);
      return draft.status === "SENDING" && !draft.outboundOpenPhoneId && !draft.sentAt
        && draft.errorCode !== "SUBMISSION_UNCERTAIN" && !draft.dismissedAt && !draft.dismissedBy
        && await fresh(tx, claim.binding);
    }),
    reportFailure: (claim, code, uncertain = false) => db.transaction(async tx => {
      const draft = await receipt(tx, claim);
      if (draft.outboundOpenPhoneId || draft.sentAt || ["SENT", "DELIVERED"].includes(draft.status)) return { skipped: "REPLY_SENT" };
      if (draft.dismissedAt || draft.dismissedBy) return { skipped: "ATTEMPT_DISMISSED_BY_STAFF" };
      // A later reply no longer hides a failed attempt: staff must know. Only an opt-out (or a conversation that no
      // longer belongs to this customer) skips it, plus the F2 case below (a stale drop superseded by a newer text).
      const blocked = uncertain ? null : await reviewBlock(tx, claim.binding);
      if (blocked) return { skipped: blocked };
      const state = decode(draft.capabilityResult) ?? {};
      if (state.failureReviewRecorded === true && (!uncertain || state.failureReviewCode === "SUBMISSION_UNCERTAIN")) return { skipped: "REVIEW_ALREADY_RECORDED" };
      // Owner-approved 2026-12-16 (AI Improvement Review, fix F2): a reply dropped only because the same person's newer
      // text arrived is not a failure. That newer text is answered on its own, and gets its own review task if its reply
      // fails. Every other stop (staff reply, changed line, changed history with no newer text, config) still reaches staff.
      if (!uncertain && draft.status === "DISMISSED" && draft.errorCode === "STALE_CUSTOMER_MESSAGE") {
        const newer = await newerCustomerText(tx, claim.binding);
        if (newer) {
          const skippedState = { ...state, failureReviewSkipped: "SUPERSEDED_BY_NEWER_TEXT", supersededByMessageId: newer };
          const saved = header(await tx.execute(sql`UPDATE madison_sms_drafts SET capabilityResult = ${JSON.stringify(skippedState)},
            updatedAt = NOW(3) WHERE id = ${claim.draftId} AND capability = ${capability}`));
          if (saved.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_FAILURE_REVIEW_SAVE_FAILED");
          return { skipped: "SUPERSEDED_BY_NEWER_TEXT" };
        }
      }
      let task = await replyTask(tx, draft, claim);
      let id = task?.id ?? null;
      // No task of its own: the review joins the person's open card from today (owner, 2026-12-27: one card per person).
      // Conversation lock as in reviewBlock above (receipt first, then the conversation). That card's reply is left as it is.
      if (!task) {
        await tx.execute(sql`SELECT id FROM conversation_sessions WHERE id = ${claim.binding.sessionId} FOR UPDATE`);
        const open = await openTaskForConversation(tx, claim.binding.sessionId, Date.now(), claim.binding.providerMessageId);
        if (open) {
          id = await addToOpenTask(tx, open, { key: taskKeyFor(claim.binding), sourceMessageId: claim.binding.providerMessageId,
            text: claim.binding.inboundText, itemPrefix: "review",
            items: [{ title: uncertain ? "Verify whether the SMS was accepted before any manual follow-up" : "Review the unanswered customer message and follow up" }] });
          // Not `taskId`: that names the reply's own task, whose reply this text's sending may still update.
          const reviewState = { ...state, reviewTaskId: id, failureReviewRecorded: true, failureReviewCode: code };
          const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET capabilityResult = ${JSON.stringify(reviewState)},
            updatedAt = NOW(3) WHERE id = ${claim.draftId} AND capability = ${capability}`));
          if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_FAILURE_REVIEW_SAVE_FAILED");
          return { taskId: id, notify: true };
        }
      }
      if (!task) {
        id = await createTask(tx, {
          sessionId: claim.binding.sessionId, customerName: claim.binding.customerName, customerPhone: claim.binding.fromPhone,
          sourceMessageId: claim.binding.providerMessageId, sourceText: claim.binding.inboundText,
          receivedAt: claim.binding.receivedAt, receivingPhoneNumberId: claim.binding.receivingPhoneNumberId,
          receivingPhoneNumber: claim.binding.receivingPhoneNumber,
        }, { replyText: draft.generatedDraft || "No customer reply was submitted.", task: {
          title: uncertain ? "Review uncertain customer SMS submission" : "Review customer message after reply failure",
          items: [{ title: uncertain ? "Verify whether the SMS was accepted before any manual follow-up" : "Review the unanswered customer message and follow up",
            evidenceQuote: claim.binding.inboundText }],
        } }, taskKeyFor(claim.binding));
        task = parseTask(await taskRow(tx, id!));
      } else if (!task.items.some(item => item.id === "reply-failure-review")) {
        task.items.push({ id: "reply-failure-review", title: uncertain ? "Verify SMS acceptance before any manual follow-up" : "Review the customer reply failure and follow up",
          evidenceQuote: claim.binding.inboundText, completedBy: null, completedAt: null });
      }
      if (uncertain) {
        const reviewItem = task.items.find(item => item.id === "reply-failure-review");
        if (reviewItem) reviewItem.title = "Verify SMS acceptance before any manual follow-up";
      }
      task.reply.status = uncertain ? "uncertain" : draft.status === "SENDING" ? "prepared" : "suppressed";
      await saveTask(tx, task);
      const reviewState = { ...state, taskId: id, failureReviewRecorded: true, failureReviewCode: code,
        ...(draft.generatedDraft == null ? { failureReviewText: task.reply.text } : {}) };
      const changed = header(await tx.execute(sql`UPDATE madison_sms_drafts SET capabilityResult = ${JSON.stringify(reviewState)},
        updatedAt = NOW(3) WHERE id = ${claim.draftId} AND capability = ${capability}`));
      if (changed.affectedRows !== 1) throw new Error("CUSTOMER_REPLY_FAILURE_REVIEW_SAVE_FAILED");
      return { taskId: id!, notify: true };
    }),
    // A failure before any reply attempt was recorded (receiving line not verified, or the claim itself failed):
    // create the existing failure-review task unless the customer opted out or this text already has an attempt
    // or a task. Nothing is generated or sent here.
    async reportUnverifiedLineFailure(identity, code) {
      try {
        return await db.transaction(async tx => {
          const [session] = rows(await tx.execute(sql`SELECT * FROM conversation_sessions WHERE id = ${identity.sessionId} FOR UPDATE`));
          if (!session || normalizePhone(session.leadPhone) !== identity.customerPhone) return { skipped: "SESSION_CHANGED" };
          if (Number(session.smsOptOut) !== 0 || stop(identity.sourceText)
            || rows(await tx.execute(sql`SELECT id FROM sms_opt_outs WHERE phone = ${identity.customerPhone}`)).length) return { skipped: "OPTED_OUT" };
          let history: any;
          try { history = JSON.parse(session.messageHistory); } catch { return { skipped: "HISTORY_UNREADABLE" }; }
          if (!Array.isArray(history) || history.some(turn => !turn || typeof turn !== "object" || typeof turn.role !== "string")) return { skipped: "HISTORY_UNREADABLE" };
          const anchor = history.find(turn => isInbound(turn) && ids(turn).includes(identity.sourceMessageId));
          if (!anchor) return { skipped: "MESSAGE_NOT_IN_HISTORY" };
          // A newer customer text or a later reply no longer hides this failure: staff must know.
          // An existing reply attempt (Claude or Madison) for this text: never a second path.
          // Locking reads: they see rows committed by a simultaneous call that held the conversation lock first.
          if (rows(await tx.execute(sql`SELECT id FROM madison_sms_drafts WHERE inboundOpenPhoneId = ${identity.sourceMessageId} FOR UPDATE`)).length) return { skipped: "REPLY_ATTEMPT_EXISTS" };
          const key = taskKeyFor({ account: "openphone", providerMessageId: identity.sourceMessageId, receivingPhoneNumberId: identity.receivingPhoneNumberId } as CustomerSmsBinding);
          if (rows(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${key} FOR UPDATE`)).length) return { skipped: "TASK_EXISTS" };
          if (await taskWithAddedWork(tx, identity.sessionId, key, "review")) return { skipped: "TASK_EXISTS" };
          // The person's open card from today takes the review (owner, 2026-12-27: one card per person).
          const open = await openTaskForConversation(tx, identity.sessionId, Date.now(), identity.sourceMessageId);
          if (open) {
            const openId = await addToOpenTask(tx, open, { key, sourceMessageId: identity.sourceMessageId, text: identity.sourceText,
              itemPrefix: "review", items: [{ title: "Review the unanswered customer message and follow up" }] });
            return { taskId: openId, notify: true };
          }
          const id = await createTask(tx, { sessionId: identity.sessionId, customerName: identity.customerName, customerPhone: identity.customerPhone,
            sourceMessageId: identity.sourceMessageId, sourceText: identity.sourceText, receivedAt: identity.receivedAt,
            receivingPhoneNumberId: identity.receivingPhoneNumberId,
            receivingPhoneNumber: identity.receivingPhoneNumber && /^\+[1-9]\d{7,14}$/.test(identity.receivingPhoneNumber) ? identity.receivingPhoneNumber : UNVERIFIED_RECEIVING_LINE,
          }, { replyText: "No customer reply was submitted.", task: { title: "Review customer message after reply failure",
            items: [{ title: "Review the unanswered customer message and follow up", evidenceQuote: identity.sourceText }] } }, key);
          if (id === null) throw new Error("CUSTOMER_REPLY_FAILURE_REVIEW_SAVE_FAILED");
          const task = parseTask(await taskRow(tx, id));
          task.reply.status = "suppressed";
          await saveTask(tx, task);
          return { taskId: id, notify: true };
        });
      } catch (error) {
        // The unique task key is the backstop against a simultaneous second review for the same text.
        const value = error as { code?: string; cause?: { code?: string } };
        if ((value?.code ?? value?.cause?.code) === "ER_DUP_ENTRY") return { skipped: "TASK_EXISTS" };
        throw error;
      }
    },
    async list() {
      const tasks = rows(await db.execute(sql`SELECT * FROM ops_chat_messages WHERE quickAction = ${action} AND channel = 'command' ORDER BY id DESC`)).map(parseTask);
      // No saved name on the conversation: the name on the customer's LeadFlow booking (owner, 2026-12-01). Display only.
      return (await import("./customerNameFromBooking")).withBookingNames(db, tasks);
    },
    async get(id) {
      const [row] = rows(await db.execute(sql`SELECT * FROM ops_chat_messages WHERE id = ${id} AND quickAction = ${action}`));
      return row ? (await import("./customerNameFromBooking")).withBookingName(db, parseTask(row)) : null;
    },
    claimTask: (id, actor, expectedOwnerId) => mutateTask(id, actor, (task, staff) => {
      // Only an explicit takeover may replace an owner; compare the rendered owner
      // while holding the existing task row lock so stale clicks cannot steal it.
      if (expectedOwnerId !== undefined) {
        if (task.status !== "claimed" || !task.owner || task.owner.id !== expectedOwnerId)
          return fail("CONFLICT", "This task's owner or status changed. Refresh it before taking over.");
        if (task.owner.id === staff.id) return false;
        const previous = task.owner, now = Date.now();
        task.owner = staff; task.claimedAt = now;
        task.activity.push({ action: "claimed", actor: staff, at: now, note: `Took over from ${previous.name} (${previous.id}).` });
        return true;
      }
      if (task.owner) {
        if (task.owner.id !== staff.id) return fail("CONFLICT", `This task is already claimed by ${task.owner.name}.`);
        return false;
      }
      if (task.status !== "unclaimed") return fail("CONFLICT", "This task cannot be claimed.");
      const now = Date.now(); task.owner = staff; task.status = "claimed"; task.claimedAt = now;
      task.activity.push({ action: "claimed", actor: staff, at: now, note: null }); return true;
    }),
    tickItem: (id, itemId, actor) => mutateTask(id, actor, (task, staff) => {
      const item = task.items.find(item => item.id === itemId);
      if (!item) return fail("NOT_FOUND", "Checklist item not found.");
      if (item.completedBy) return false;
      if (task.status === "done") return fail("CONFLICT", "This task is already done.");
      const now = Date.now(); item.completedBy = staff; item.completedAt = now;
      task.activity.push({ action: "item_completed", actor: staff, at: now, note: item.id }); return true;
    }),
    completeItem: (id, itemId, actor) => mutateTask(id, actor, (task, staff) => {
      requireOwner(task, staff);
      const item = task.items.find(item => item.id === itemId);
      if (!item) return fail("NOT_FOUND", "Checklist item not found.");
      if (item.completedBy) return false;
      if (task.status !== "claimed") return fail("CONFLICT", "This task is not available for confirmation.");
      const now = Date.now(); item.completedBy = staff; item.completedAt = now;
      task.activity.push({ action: "item_completed", actor: staff, at: now, note: item.id }); return true;
    }),
    // A message that closed the card asked the customer something and they never answered (../maya/followThrough
    // reopenUnanswered): the same owner has it again, with the steps that closing ticked. False when it changed since.
    async reopenTask(id, doneAt, note) {
      return db.transaction(async tx => {
        const task = parseTask(await taskRow(tx, id));
        if (task.status !== "done" || task.completedAt !== doneAt || !task.owner) return false;
        for (const item of task.items) if (item.completedAt === doneAt) { item.completedBy = null; item.completedAt = null; }
        task.status = "claimed"; task.completedAt = null; task.completedBy = null; task.completionNote = null;
        task.activity.push({ action: "claimed", actor: task.owner, at: Date.now(), note });
        await saveTask(tx, task);
        return true;
      });
    },
    answerFlag: async (id, itemId, decision, actor) => (await import("./changeFlags")).answerFlag(db, id, itemId, decision, taskActorSchema.parse(actor)),
    completeTask: (id, note, actor) => mutateTask(id, actor, (task, staff) => {
      requireOwner(task, staff);
      // The note is optional (owner, 2026-11-28); an empty one is saved as no note.
      const completionNote = typeof note === "string" && note.trim() ? note.trim() : null;
      if (task.status === "done") return false;
      if (task.status !== "claimed") return fail("PRECONDITION_FAILED", "Claim the task before confirming it done.");
      const now = Date.now();
      // This records the owner's human confirmation, never execution or system verification.
      for (const item of task.items) {
        if (item.completedBy) continue;
        item.completedBy = staff; item.completedAt = now;
        task.activity.push({ action: "item_completed", actor: staff, at: now, note: item.id });
      }
      task.status = "done"; task.completedAt = now; task.completedBy = staff;
      task.completionNote = completionNote;
      task.activity.push({ action: "completed", actor: staff, at: now, note: task.completionNote }); return true;
    }),
  };
}
