import { createHash } from "node:crypto";
import { customerSmsContextHash, customerSmsTurnAfter } from "./customerSmsFreshness";
import type { CustomerReplyPlan } from "../../shared/claudeCustomerTasks";
import { normalizePhone } from "../utils/phone";
import type { AlternativeSessionRow } from "./claudeSmsAlternativeSessionRead";
import type { CustomerSmsBinding, CustomerSmsClaim } from "./claudeCustomerTasksStore";
import { describeCustomerSmsFailure, type CustomerSmsFailureDetails, type CustomerSmsFailure } from "./claudeCustomerSmsFailure";

export interface CustomerSmsInput {
  sessionId: number; providerMessageId: string; fromPhone: string; receivingPhoneNumberId: string;
  inboundText: string; createdAt: unknown; receivedAt: number; isCleaner: boolean; direction?: string;
}
export interface CustomerSmsConfig { startAt: number; allowedPhone: string; testCustomerOverride: boolean; scope?: "pilot" | "all_customers" }
export function customerSmsInstant(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const date = Date.parse(value);
  const calendar = Date.parse(value.slice(0, 10) + "T00:00:00Z");
  return Number.isFinite(date) && Number.isFinite(calendar) && new Date(calendar).toISOString().slice(0, 10) === value.slice(0, 10) ? date : null;
}
export function claudeCustomerSmsConfig(env: NodeJS.ProcessEnv = process.env): CustomerSmsConfig | null {
  if (env.CLAUDE_CUSTOMER_SMS_ENABLED !== "true") return null;
  const startAt = customerSmsInstant(env.CLAUDE_CUSTOMER_SMS_START_AT);
  if (startAt === null) return null;
  // Legacy pilot metadata is used only by the existing operational-test bypass.
  // It must never restrict the automatic SMS responder's recipient or role.
  const candidate = env.CLAUDE_CUSTOMER_SMS_ALLOWED_PHONE;
  const allowedPhone = typeof candidate === "string" && /^\+[1-9]\d{1,14}$/.test(candidate)
    && normalizePhone(candidate) === candidate ? candidate : "";
  return { startAt, allowedPhone, testCustomerOverride: env.CLAUDE_CUSTOMER_SMS_TEST_CUSTOMER_OVERRIDE === "true",
    ...(env.CLAUDE_CUSTOMER_SMS_SCOPE === "all_customers" ? { scope: "all_customers" } : {}) };
}
export function isClaudeCustomerSmsPilotPhone(phone: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const config = claudeCustomerSmsConfig(env);
  return config !== null && ["pilot", "all_customers"].includes(env.CLAUDE_CUSTOMER_SMS_SCOPE ?? "pilot")
    && typeof phone === "string" && /^\+?[\d().\s-]+$/.test(phone)
    && normalizePhone(phone) === config.allowedPhone;
}
export function isClaudeCustomerSmsPilotCustomerOverride(phone: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const config = claudeCustomerSmsConfig(env);
  return !!config && config.testCustomerOverride && isClaudeCustomerSmsPilotPhone(phone, env)
    && (config.scope !== "all_customers" || config.allowedPhone === "+13029816191");
}
function phoneEligible(phone: unknown): boolean {
  if (typeof phone !== "string" || !/^\+?[\d().\s-]+$/.test(phone)) return false;
  return !!normalizePhone(phone);
}
/** Every valid recipient is eligible, independent of pilot or sender classification. */
export function isClaudeCustomerSmsPhoneEligible(phone: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const config = claudeCustomerSmsConfig(env);
  return !!config && phoneEligible(phone);
}
export const customerHistoryHash = (history: unknown): string => createHash("sha256").update(typeof history === "string" ? history : JSON.stringify(history)).digest("hex");
export interface CustomerSmsSession extends AlternativeSessionRow { leadSource?: unknown; smsOptOut?: unknown; csQueue?: unknown }
export interface CustomerSmsStore {
  claim(binding: CustomerSmsBinding): Promise<CustomerSmsClaim | null>;
  prepare(claim: CustomerSmsClaim, plan: CustomerReplyPlan, failure?: CustomerSmsFailureDetails): Promise<boolean | CustomerReplyPlan>;
  recordAcceptance(claim: CustomerSmsClaim, providerMessageId: string): Promise<boolean>;
  markUncertain(claim: CustomerSmsClaim): Promise<void>;
  suppress(claim: CustomerSmsClaim, code: string): Promise<void>;
  verifyBeforeSubmission?(claim: CustomerSmsClaim): Promise<boolean>;
  reportFailure?(claim: CustomerSmsClaim, code: string, uncertain?: boolean): Promise<{ taskId: number; notify: boolean } | { skipped: string } | null>;
  suppressBeforeSubmission(claim: CustomerSmsClaim, code: string, failure?: CustomerSmsFailureDetails): Promise<void>;
  /** Receiving line could not be verified (before any claim): the existing staff review task, or why it was skipped. */
  reportUnverifiedLineFailure?(identity: UnverifiedLineIdentity, code: string): Promise<{ taskId: number; notify: boolean } | { skipped: string }>;
}
export interface UnverifiedLineIdentity {
  sessionId: number; customerName: string | null; customerPhone: string; sourceMessageId: string; sourceText: string;
  receivedAt: number; receivingPhoneNumberId: string;
  /** The verified receiving number when the failure happened after the line lookup; absent = "unverified". */
  receivingPhoneNumber?: string;
}
export interface CustomerSmsOptions {
  config: () => CustomerSmsConfig | null;
  readSession(id: number): Promise<CustomerSmsSession | null>;
  readReceivingLine(id: string): Promise<string>;
  generate(binding: CustomerSmsBinding, session: CustomerSmsSession, signal?: AbortSignal): Promise<CustomerReplyPlan>;
  store: CustomerSmsStore;
  send(input: { to: string; content: string; fromNumberId: string }): Promise<{ success: boolean; messageId?: string; error?: string }>;
  onFailure?: (detail: { taskId: number | null; code: string; sessionId: number }) => void | Promise<void>;
  generationTimeoutMs?: number;
  submissionTimeoutMs?: number;
  onTaskChange?: () => void | Promise<void>;
  /** Staff take over a customer's texts (owner, 2026-12-02): checked right before Instinct's reply is saved and sent. */
  staffHandling?: {
    waitWhileTyping(phone: string): Promise<{ stillTyping: boolean }>;
    isPaused(phone: string): Promise<boolean>;
  };
}
const excludedSenders = new Set(["+16505164957", "+16506469270", "+17259009272"]);
const stopped = (text: string) => /^\s*(stop|unsubscribe|quit|end|remove me|opt.?out)\s*$/i.test(text);
type DiagnosticStage = "dispatch" | "database_acquisition" | "session_read" | "receiving_line_read"
  | "receipt_claim" | "generation" | "preparation" | "pre_send";
interface SmsDiagnostic {
  stage: DiagnosticStage; outcome?: "disabled" | "excluded" | "duplicate" | "suppressed" | "accepted" | "uncertain" | "failed" | "paused";
  reason?: string; exclusion?: string; receiptClaimAttempted?: boolean; generationReached?: boolean; replyOwned?: boolean; error?: unknown;
}
const preClaimDiagnosticCodes = new Set(["INVALID_SESSION", "DATABASE_UNAVAILABLE", "INVALID_SESSION_ROWS",
  "SESSION_CONTACT_CONFLICT", "EXACT_SESSION_CONFLICT", "RECEIVING_LINE_UNAVAILABLE"]);
/** Observation only; never emit private content or let logging change reply handling. */
export function logClaudeCustomerSmsDiagnostic(input: { sessionId: number; providerMessageId: unknown }, detail: SmsDiagnostic): void {
  try {
    const error = detail.error && typeof detail.error === "object" ? detail.error : {};
    const failure = detail.error === undefined ? null : describeCustomerSmsFailure(detail.error, "pre_send");
    const originalCode = [Reflect.get(error, "code"), Reflect.get(error, "message")].find(value => typeof value === "string" && preClaimDiagnosticCodes.has(value));
    console.log(JSON.stringify({ message: "[ClaudeCustomerSMS][Diagnostic]",
      sessionId: Number.isSafeInteger(input.sessionId) && input.sessionId > 0 ? input.sessionId : null,
      inboundMessageId: typeof input.providerMessageId === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(input.providerMessageId) ? input.providerMessageId : null,
      stage: detail.stage, outcome: detail.outcome,
      reason: typeof detail.reason === "string" && /^[A-Z][A-Z0-9_]{1,79}$/.test(detail.reason) ? detail.reason : undefined,
      exclusion: typeof detail.exclusion === "string" && /^[A-Z][A-Z0-9_]{1,79}$/.test(detail.exclusion) ? detail.exclusion : undefined,
      receiptClaimAttempted: detail.receiptClaimAttempted, generationReached: detail.generationReached, replyOwned: detail.replyOwned,
      ...(failure ? { errorCode: originalCode ?? failure.code, errorName: failure.name } : {}),
    }));
  } catch { /* Logging failure must never escape into the existing reply decision. */ }
}
function currentTurn(row: CustomerSmsSession, input: CustomerSmsInput): boolean {
  let history: unknown;
  try { history = typeof row.messageHistory === "string" ? JSON.parse(row.messageHistory) : row.messageHistory; } catch { return false; }
  if (!Array.isArray(history)) return false;
  if (history.some(turn => !turn || typeof turn !== "object" || typeof turn.role !== "string" || typeof turn.content !== "string")) return false;
  const envelopes = (turn: any): any[] => {
    let meta = turn.metadata;
    if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { return []; } }
    if (meta != null && (typeof meta !== "object" || Array.isArray(meta))) return [];
    return meta ? [turn, meta] : [turn];
  };
  const ids = (turn: any): string[] => Array.from(new Set(envelopes(turn).flatMap(value =>
    [value.opMsgId, value.openPhoneId, value.openPhoneMessageId, value.providerMessageId].filter(id => typeof id === "string" && id))));
  const inbound = history.filter(turn => turn && ["user", "customer"].includes(turn.role));
  const matching = inbound.filter(turn => ids(turn).includes(input.providerMessageId));
  if (matching.length !== 1 || inbound.some(turn => turn !== matching[0] && customerSmsTurnAfter(history as any[], turn, matching[0])) || matching[0].content !== input.inboundText
    || ids(matching[0]).length !== 1) return false;
  if (history.some(turn => turn !== matching[0] && customerSmsTurnAfter(history as any[], turn, matching[0]) && ["assistant", "agent", "office"].includes(turn.role))) return false;
  return envelopes(matching[0]).every(value => {
    if (value.sessionId != null && String(value.sessionId) !== String(input.sessionId)) return false;
    for (const key of ["phoneNumberId", "receivingPhoneNumberId"]) if (value[key] != null && value[key] !== input.receivingPhoneNumberId) return false;
    for (const key of ["from", "fromPhone", "customerPhone"]) if (value[key] != null && normalizePhone(typeof value[key] === "string" ? value[key] : null) !== input.fromPhone) return false;
    return true;
  });
}
// ── Exclusion reasons (diagnostics only) ─────────────────────────────────────
// Called only after the unchanged checks above/below have already excluded a text: they re-read
// the same inputs to name the first rule that applies. They never change a reply decision.
function turnEnvelopes(turn: any): any[] {
  let meta = turn.metadata;
  if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { return []; } }
  if (meta != null && (typeof meta !== "object" || Array.isArray(meta))) return [];
  return meta ? [turn, meta] : [turn];
}
const turnIds = (turn: any): string[] => Array.from(new Set(turnEnvelopes(turn).flatMap(value =>
  [value.opMsgId, value.openPhoneId, value.openPhoneMessageId, value.providerMessageId].filter(id => typeof id === "string" && id))));
export function customerSmsEventExclusion(input: CustomerSmsInput, config: CustomerSmsConfig, phone: string | null, createdAt: number | null): string {
  if (input.direction !== "incoming") return "NOT_INCOMING";
  if (!Number.isSafeInteger(input.sessionId) || input.sessionId <= 0) return "INVALID_SESSION_ID";
  if (typeof input.providerMessageId !== "string" || !input.providerMessageId.trim() || input.providerMessageId.startsWith("cs-fallback-")) return "INVALID_MESSAGE_ID";
  if (typeof input.receivingPhoneNumberId !== "string" || !input.receivingPhoneNumberId.trim()) return "MISSING_RECEIVING_LINE";
  if (typeof input.inboundText !== "string" || !input.inboundText.trim()) return "EMPTY_TEXT";
  if (!phone || phone !== input.fromPhone || !phoneEligible(phone)) return "INVALID_SENDER_PHONE";
  if (excludedSenders.has(phone)) return "EXCLUDED_SENDER";
  if (stopped(input.inboundText)) return "STOP_REQUEST";
  if (createdAt === null || !Number.isFinite(input.receivedAt)) return "INVALID_TIMESTAMP";
  if (createdAt < config.startAt || input.receivedAt < config.startAt) return "BEFORE_START";
  if (createdAt > input.receivedAt) return "CREATED_AFTER_RECEIPT";
  return "UNKNOWN";
}
export function customerSmsSessionExclusion(session: CustomerSmsSession | null, input: CustomerSmsInput, phone: string): string {
  if (!session) return "SESSION_NOT_FOUND";
  if (session.contact.sessionId !== String(input.sessionId) || session.contact.phone !== phone
    || normalizePhone(session.contact.rawPhone) !== phone) return "SESSION_CONTACT_MISMATCH";
  if (session.lastInboundPhoneNumberId !== input.receivingPhoneNumberId) return "RECEIVING_LINE_CHANGED";
  if (Number(session.smsOptOut) === 1) return "OPTED_OUT";
  let history: unknown;
  try { history = typeof session.messageHistory === "string" ? JSON.parse(session.messageHistory) : session.messageHistory; } catch { return "HISTORY_UNREADABLE"; }
  if (!Array.isArray(history) || history.some(turn => !turn || typeof turn !== "object" || typeof turn.role !== "string" || typeof turn.content !== "string")) return "HISTORY_UNREADABLE";
  const inbound = history.filter(turn => ["user", "customer"].includes(turn.role));
  const matching = inbound.filter(turn => turnIds(turn).includes(input.providerMessageId));
  if (matching.length === 0) return "MESSAGE_NOT_IN_HISTORY";
  if (matching.length > 1) return "MESSAGE_ID_REPEATED";
  if (inbound.some(turn => turn !== matching[0] && customerSmsTurnAfter(history as any[], turn, matching[0]))) return "LATER_CUSTOMER_MESSAGE";
  if (matching[0].content !== input.inboundText) return "TEXT_CHANGED";
  if (turnIds(matching[0]).length !== 1) return "MESSAGE_HAS_MULTIPLE_IDS";
  if (history.some(turn => turn !== matching[0] && customerSmsTurnAfter(history as any[], turn, matching[0])
    && ["assistant", "agent", "office"].includes(turn.role))) return "LATER_REPLY_EXISTS";
  return "MESSAGE_ENVELOPE_MISMATCH";
}

/** No import-time work, queues, schedulers or retry authority. One actual saved
 * inbound event can claim one existing-table receipt. An uncertain send stays
 * blocked; human task completion is a separate service and never reaches send. */
export function createClaudeCustomerSmsService(options: CustomerSmsOptions) {
  return async (input: CustomerSmsInput): Promise<{ outcome: "disabled" | "excluded" | "duplicate" | "suppressed" | "accepted" | "uncertain" | "failed" | "paused" }> => {
    const initialConfig = options.config();
    if (!initialConfig) return { outcome: "disabled" };
    const config = { ...initialConfig };
    const createdAt = customerSmsInstant(input.createdAt), phone = normalizePhone(input.fromPhone);
    if (input.direction !== "incoming" || !Number.isSafeInteger(input.sessionId) || input.sessionId <= 0
      || typeof input.providerMessageId !== "string" || !input.providerMessageId.trim() || input.providerMessageId.startsWith("cs-fallback-")
      || typeof input.receivingPhoneNumberId !== "string" || !input.receivingPhoneNumberId.trim()
      || typeof input.inboundText !== "string" || !input.inboundText.trim() || !phone || phone !== input.fromPhone
      || !phoneEligible(phone)
      || excludedSenders.has(phone) || stopped(input.inboundText) || createdAt === null || !Number.isFinite(input.receivedAt)
      || createdAt < config.startAt || input.receivedAt < config.startAt || createdAt > input.receivedAt) {
      logClaudeCustomerSmsDiagnostic(input, { stage: "dispatch", outcome: "excluded", reason: "EXCLUDED", exclusion: customerSmsEventExclusion(input, config, phone, createdAt) });
      return { outcome: "excluded" };
    }
    let diagnosticStage: DiagnosticStage = "session_read";
    let receiptClaimAttempted = false, generationReached = false;
    let claim: CustomerSmsClaim | null = null;
    let submissionStarted = false;
    let hasTask = false;
    let failurePhase: CustomerSmsFailure["phase"] = "pre_send";
    const refreshTask = async () => {
      if (!hasTask) return;
      try { await options.onTaskChange?.(); } catch { /* A refresh is not the committed task/send outcome. */ }
    };
    // Staff must know when a customer text was not handled: every failure-review outcome is logged
    // (created, skipped with its reason, or creation failed), and a failed creation keeps the owner alert.
    const alertWithoutTask = async (code: string) => {
      try { await options.onFailure?.({ taskId: null, code, sessionId: input.sessionId }); }
      catch { console.warn("[ClaudeCustomerSMS] Independent owner alert unavailable", { sessionId: input.sessionId, code }); }
    };
    const reviewCreated = async (review: { taskId: number; notify: boolean }, code: string) => {
      logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, outcome: "failed", reason: "REVIEW_TASK_CREATED", receiptClaimAttempted, generationReached });
      hasTask = true;
      await refreshTask();
      try { if (review.notify) await options.onFailure?.({ taskId: review.taskId, code, sessionId: input.sessionId }); }
      catch { console.warn("[ClaudeCustomerSMS] Independent owner alert unavailable", { sessionId: input.sessionId, code }); }
    };
    const reviewSkipped = (reason: string) => logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, outcome: "failed",
      reason: "REVIEW_TASK_SKIPPED", exclusion: reason, receiptClaimAttempted, generationReached });
    const reviewFailed = (error: unknown) => logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, reason: "REVIEW_TASK_FAILED",
      receiptClaimAttempted, generationReached, error });
    // A failure before any reply attempt was recorded: the existing review task, or the existing owner alert alone.
    let unclaimedIdentity: UnverifiedLineIdentity | null = null;
    const reviewUnclaimed = async (code: string, identity: UnverifiedLineIdentity) => {
      let review: { taskId: number; notify: boolean } | { skipped: string } | null = null;
      try { review = await options.store.reportUnverifiedLineFailure?.(identity, code) ?? null; }
      catch (taskError) { reviewFailed(taskError); }
      if (review && "taskId" in review) { await reviewCreated(review, code); return; }
      if (review) reviewSkipped(review.skipped);
      await alertWithoutTask(code);
    };
    const reportFailure = async (code: string, uncertain = false) => {
      if (!claim) {
        if (unclaimedIdentity) await reviewUnclaimed(code, unclaimedIdentity);
        else await alertWithoutTask(code);
        return;
      }
      try {
        const review = await options.store.reportFailure?.(claim, code, uncertain);
        if (review && "taskId" in review) { await reviewCreated(review, code); return; }
        reviewSkipped(review ? review.skipped : "NO_REVIEW_METHOD");
      } catch (taskError) {
        reviewFailed(taskError);
        console.warn("[ClaudeCustomerSMS] Failure review persistence or notification unavailable", { sessionId: input.sessionId, code });
        await alertWithoutTask(code);
      }
    };
    try {
      logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, reason: "SESSION_READ_REACHED", receiptClaimAttempted, generationReached });
      const session = await options.readSession(input.sessionId);
      if (!session || session.contact.sessionId !== String(input.sessionId) || session.contact.phone !== phone
        || normalizePhone(session.contact.rawPhone) !== phone || session.lastInboundPhoneNumberId !== input.receivingPhoneNumberId
        || Number(session.smsOptOut) === 1
        || !currentTurn(session, input)) {
        logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, outcome: "excluded", reason: "EXCLUDED", exclusion: customerSmsSessionExclusion(session, input, phone) });
        return { outcome: "excluded" };
      }
      diagnosticStage = "receiving_line_read";
      logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, reason: "RECEIVING_LINE_READ_REACHED", receiptClaimAttempted, generationReached });
      let receivingPhoneNumber: string;
      try { receivingPhoneNumber = await options.readReceivingLine(input.receivingPhoneNumberId); }
      catch (error) {
        // The receiving line could not be verified: nothing is generated or sent. Staff get the existing
        // review task (or, if it is not created, the existing owner alert alone).
        logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, reason: "EXCEPTION", receiptClaimAttempted, generationReached, error });
        await reviewUnclaimed("RECEIVING_LINE_UNAVAILABLE", { sessionId: input.sessionId, customerName: session.contact.displayName,
          customerPhone: phone, sourceMessageId: input.providerMessageId, sourceText: input.inboundText, receivedAt: input.receivedAt,
          receivingPhoneNumberId: input.receivingPhoneNumberId });
        return { outcome: "failed" };
      }
      if (normalizePhone(receivingPhoneNumber) !== receivingPhoneNumber || !receivingPhoneNumber || receivingPhoneNumber === phone) {
        logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, outcome: "excluded", reason: "EXCLUDED",
          exclusion: receivingPhoneNumber && receivingPhoneNumber === phone ? "RECEIVING_LINE_IS_SENDER" : "RECEIVING_LINE_INVALID" });
        return { outcome: "excluded" };
      }
      const binding: CustomerSmsBinding = { sessionId: input.sessionId, providerMessageId: input.providerMessageId, fromPhone: phone,
        receivingPhoneNumberId: input.receivingPhoneNumberId, receivingPhoneNumber, inboundText: input.inboundText,
        createdAt, receivedAt: input.receivedAt, customerName: session.contact.displayName, historyHash: customerHistoryHash(session.messageHistory), historyContextHash: customerSmsContextHash(session.messageHistory) ?? undefined };
      // If the claim itself fails, the existing review task is created with this verified line (reportFailure below).
      unclaimedIdentity = { sessionId: input.sessionId, customerName: session.contact.displayName, customerPhone: phone,
        sourceMessageId: input.providerMessageId, sourceText: input.inboundText, receivedAt: input.receivedAt,
        receivingPhoneNumberId: input.receivingPhoneNumberId, receivingPhoneNumber };
      diagnosticStage = "receipt_claim"; receiptClaimAttempted = true;
      logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, reason: "RECEIPT_CLAIM_REACHED", receiptClaimAttempted, generationReached });
      claim = await options.store.claim(binding);
      if (!claim) {
        logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, outcome: "duplicate", reason: "ALREADY_CLAIMED", receiptClaimAttempted, generationReached });
        return { outcome: "duplicate" };
      }
      let plan: CustomerReplyPlan;
      failurePhase = "generation";
      {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const controller = new AbortController();
        try {
          diagnosticStage = "generation"; generationReached = true;
          logClaudeCustomerSmsDiagnostic(input, { stage: diagnosticStage, reason: "GENERATION_REACHED", receiptClaimAttempted, generationReached });
          plan = await Promise.race([options.generate(binding, session, controller.signal), new Promise<never>((_, reject) => {
            timer = setTimeout(() => { reject(new Error("CUSTOMER_REPLY_GENERATION_TIMEOUT")); controller.abort(); }, options.generationTimeoutMs ?? 120_000);
          })]);
        } finally { if (timer) clearTimeout(timer); }
      }
      const currentConfig = options.config();
      if (!currentConfig || currentConfig.startAt !== config.startAt) {
        await options.store.suppress(claim, "CONFIG_CHANGED"); await reportFailure("CONFIG_CHANGED"); return { outcome: "suppressed" };
      }
      if (options.staffHandling) {
        // Staff typing to this customer: the ready reply waits. Staff still typing after the wait, or a staff text / "Pause AI"
        // meanwhile: Instinct stands down. Nothing is sent and no task is made; the customer's text stays unread for staff.
        const typingWait = await options.staffHandling.waitWhileTyping(phone);
        if (typingWait.stillTyping || await options.staffHandling.isPaused(phone)) {
          await options.store.suppress(claim, "STAFF_HANDLING");
          logClaudeCustomerSmsDiagnostic(input, { stage: "preparation", outcome: "suppressed", reason: "STAFF_HANDLING", receiptClaimAttempted, generationReached });
          return { outcome: "paused" };
        }
      }
      failurePhase = "preparation";
      // Internal failures are staff-only. Never generate or submit a canned error SMS.
      const prepared = await options.store.prepare(claim, plan);
      if (!prepared) { await reportFailure("CUSTOMER_REPLY_PREPARATION_STOPPED"); return { outcome: "suppressed" }; }
      failurePhase = "pre_send";
      // Quote links and their canonical price text commit with the existing
      // task/receipt. Submit that exact durable text, never the pre-link draft.
      const replyPlan = typeof prepared === "object" ? prepared : plan;
      hasTask = replyPlan.task !== null;
      await refreshTask();
      const submissionConfig = options.config();
      if (!submissionConfig || submissionConfig.startAt !== config.startAt) {
        await options.store.suppressBeforeSubmission(claim, "CONFIG_CHANGED"); await reportFailure("CONFIG_CHANGED"); await refreshTask(); return { outcome: "suppressed" };
      }
      if (options.store.verifyBeforeSubmission && !await options.store.verifyBeforeSubmission(claim)) {
        await options.store.suppressBeforeSubmission(claim, "STALE_CUSTOMER_MESSAGE");
        await reportFailure("CUSTOMER_REPLY_PREPARATION_STOPPED");
        return { outcome: "suppressed" };
      }
      // Durable exact reply and actionable task already exist before submission.
      submissionStarted = true;
      let sendTimer: ReturnType<typeof setTimeout> | undefined;
      let response: Awaited<ReturnType<CustomerSmsOptions["send"]>>;
      try {
        response = await Promise.race([options.send({ to: phone, content: replyPlan.replyText, fromNumberId: input.receivingPhoneNumberId }),
          new Promise<never>((_, reject) => {
            sendTimer = setTimeout(() => reject(new Error("CUSTOMER_REPLY_SUBMISSION_TIMEOUT")), options.submissionTimeoutMs ?? 30_000);
          })]);
      } finally { if (sendTimer) clearTimeout(sendTimer); }
      if (!response.success || typeof response.messageId !== "string" || !response.messageId.trim()) {
        await options.store.markUncertain(claim); await reportFailure("SUBMISSION_UNCERTAIN", true); await refreshTask(); return { outcome: "uncertain" };
      }
      if (!await options.store.recordAcceptance(claim, response.messageId)) {
        await options.store.markUncertain(claim); await reportFailure("SUBMISSION_UNCERTAIN", true); await refreshTask(); return { outcome: "uncertain" };
      }
      await refreshTask();
      return { outcome: "accepted" };
    } catch (error) {
      logClaudeCustomerSmsDiagnostic(input, { stage: claim ? failurePhase : diagnosticStage, reason: "EXCEPTION", receiptClaimAttempted, generationReached, error });
      if (claim) {
        try {
          if (submissionStarted) await options.store.markUncertain(claim);
          else await options.store.suppressBeforeSubmission(claim, "GENERATION_OR_PERSISTENCE_FAILED", {
            failures: [describeCustomerSmsFailure(error, failurePhase)],
          });
        } catch { /* Existing durable claim remains blocked, never retried. */ }
      }
      await reportFailure(submissionStarted ? "SUBMISSION_UNCERTAIN" : "GENERATION_OR_PERSISTENCE_FAILED", submissionStarted);
      await refreshTask();
      return { outcome: submissionStarted ? "uncertain" : "failed" };
    }
  };
}
