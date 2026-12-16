import { sql } from "drizzle-orm";
import { createClaudeCustomerSmsService, claudeCustomerSmsConfig, isClaudeCustomerSmsPhoneEligible, logClaudeCustomerSmsDiagnostic, type CustomerSmsInput } from "./claudeCustomerSms";

/** Trusted, post-persistence event entrypoint. Never mounted as a public send
 * endpoint. Existing application and agents are imported only after explicit
 * configuration. Disabled means no DB/provider/model access by this feature. */
export async function dispatchClaudeCustomerSms(input: CustomerSmsInput) {
  if (!claudeCustomerSmsConfig()) return { outcome: "disabled" as const };
  if (!isClaudeCustomerSmsPhoneEligible(input.fromPhone)) {
    logClaudeCustomerSmsDiagnostic(input, { stage: "dispatch", outcome: "excluded", reason: "EXCLUDED", exclusion: "PHONE_INELIGIBLE" });
    return { outcome: "excluded" as const };
  }
  let db: Awaited<ReturnType<typeof import("../db")["getDb"]>>;
  try {
    const { getDb } = await import("../db");
    db = await getDb();
  } catch (error) {
    logClaudeCustomerSmsDiagnostic(input, { stage: "database_acquisition", reason: "DATABASE_ACQUISITION_THREW", receiptClaimAttempted: false, generationReached: false, error });
    db = null;
  }
  if (!db) {
    logClaudeCustomerSmsDiagnostic(input, { stage: "database_acquisition", outcome: "failed", reason: "CUSTOMER_REPLY_DATABASE_UNAVAILABLE", receiptClaimAttempted: false, generationReached: false });
    await notifyCustomerSmsFailure({ taskId: null, code: "CUSTOMER_REPLY_DATABASE_UNAVAILABLE", sessionId: input.sessionId });
    return { outcome: "failed" as const };
  }
  // Owner, 2026-12-02: staff are handling this customer (a staff text in the last 3 hours, or "Pause AI"). Instinct does not
  // answer and makes no booking change; the text stays unread in Command chat for staff. It still counts as handled here, so
  // no other automatic responder starts.
  const pauseModule = await import("./conversationPause");
  if (await pauseModule.isInstinctPausedSafely(db, input.fromPhone)) {
    logClaudeCustomerSmsDiagnostic(input, { stage: "dispatch", reason: "STAFF_HANDLING" });
    console.log(`[InstinctPause] Staff are handling ${pauseModule.maskPhone(input.fromPhone)} — Instinct did not answer this text (session ${input.sessionId})`);
    return { outcome: "paused" as const };
  }
  const { createAlternativeSessionReader } = await import("./claudeSmsAlternativeSessionRead");
  const { createReceivingLineReader } = await import("./claudeSmsAlternative");
  const { createClaudeCustomerTasksStore } = await import("./claudeCustomerTasksStore");
  const { createClaudeCustomerSmsGeneratorWithReply } = await import("./claudeCustomerSmsGeneration");
  const { runInitialLeadDraft } = await import("./claudeAgentClient");
  const { createSmsBookingQuoteReplyGenerator } = await import("./smsBookingQuoteGeneration");
  const { createSmsBookingQuoteStore } = await import("./smsBookingQuoteStore");
  const { createSmsBookingQuotePlanPreparer } = await import("./smsBookingQuoteApplication");
  const reader = createAlternativeSessionReader({ getDatabase: async () => db });
  const { createSmsCustomerRecordsReader, readTodayArrivalForInstinct, readThumbtackRequest } = await import("./smsCustomerRecords");
  const { readVoiceCustomerBookingContext } = await import("./voiceCustomerBookingLookup");
  // Texts also see today's live arrival status ("where are the cleaners?", owner 2026-12-05).
  // Cleaner texts see the cleaner's jobs today; a reply to our confirmation text sees the pending confirmation (owner, 2026-12-05).
  // Running late / days off / start time in a cleaner's text (owner-approved 2026-12-16): read with the cleaner's jobs today.
  const { readCleanerTodayWithNotice, readPendingConfirmationForInstinct } = await import("./instinctHandledWork");
  const readCustomerRecords = createSmsCustomerRecordsReader(db, readVoiceCustomerBookingContext, undefined, undefined, undefined, readTodayArrivalForInstinct,
    { readCleanerToday: (database, phone, binding) => readCleanerTodayWithNotice(database, phone, binding?.inboundText ?? ""), readConfirmation: readPendingConfirmationForInstinct },
    // Thumbtack leads: Instinct sees the customer's own Thumbtack request as their first message (owner, 2026-12-08).
    readThumbtackRequest);
  const { sendSms } = await import("../openphone");
  const { recordSmsQualityComplaintInBackground } = await import("../teamQualitySignals");
  // Owner-approved 2026-12-03: Instinct books new customers by text (Settings switch, ON unless staff turn it off).
  const { INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING } = await import("./smsQuoteBooking");
  const quoteStore = createSmsBookingQuoteStore(db, {
    bookNewCustomers: async () => (await (await import("../settingsRouter")).getSetting(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING, "true")).trim() !== "false",
  });
  let linkPrepared = false;
  let booked: import("./smsQuoteBooking").SmsQuoteBooking[] = [];
  // "Where are the cleaners?" (owner, 2026-12-05): Instinct said it's checking with the team; asked only once the reply is sent.
  let etaRequest: import("./claudeCustomerSmsGeneration").ClaudeCustomerSmsGenerationBinding | null = null;
  // Cleaner texts and YES confirmations (owner, 2026-12-05): done and checked only once the reply is sent.
  let handledWork: import("./instinctHandledWork").InstinctHandledWork | null = null;
  // Lead follow-ups (owner-approved 2026-12-13): "I have to check with my husband" → saved for the lead list once Instinct is done.
  let leadFollowUp: { note: import("../leads/leadFollowUpNote").LeadFollowUpNote; binding: import("./claudeCustomerSmsGeneration").ClaudeCustomerSmsGenerationBinding } | null = null;
  // The new salesperson (owner-approved 2026-12-15): answers new customers when its Settings switch is on (off by default).
  // Decided once per text inside generate, so only one AI writes, books and sends for it; everything else here is unchanged.
  const salesAgent = (await import("./salesAgent/live")).createLiveSalesAgent(db);
  const taskStore = createClaudeCustomerTasksStore(db, {
    preparePlan: createSmsBookingQuotePlanPreparer(quoteStore, Date.now, () => { linkPrepared = true; }, booking => { booked.push(booking); }),
  });
  const untracedService = createClaudeCustomerSmsService({
    config: claudeCustomerSmsConfig,
    readSession: async id => {
      const context = await reader(id);
      if (!context) return null;
      const [rows] = await db.execute(sql`SELECT leadSource, smsOptOut, csQueue FROM conversation_sessions WHERE id = ${id}`) as any;
      if (!Array.isArray(rows) || rows.length !== 1) return null;
      return { ...context, leadSource: rows[0].leadSource, smsOptOut: rows[0].smsOptOut, csQueue: rows[0].csQueue };
    },
    readReceivingLine: id => readReceivingLineWithRetry(input, id, createReceivingLineReader),
    // Owner, 2026-12-02: when nothing usable came back even after the retry (for example the AI service is down), the
    // customer gets the holding text and staff get the task, instead of silence. The checks that keep the reply with the
    // right customer and conversation, and a cancelled run, still stop it.
    generate: (binding, session, signal) => (etaRequest = null, handledWork = null, leadFollowUp = null, withHoldingReply(binding.inboundText, signal, async () => createClaudeCustomerSmsGeneratorWithReply<import("../../shared/claudeCustomerTasks").CustomerReplyPlan>(await salesAgent.choose(binding, signal) ?? createSmsBookingQuoteReplyGenerator({
      signal,
      smsBookingQuote: { readState: quoteStore.read },
      readCustomerRecords: readCustomerRecords,
      runner: options => runInitialLeadDraft({ ...options, cacheTtl: "1h", signal }),
      // Phase 2: save the optional complaint label in the background; never awaited by the reply.
      onQualityComplaint: (complaint, generated) => recordSmsQualityComplaintInBackground(complaint, generated),
      onEtaRequest: generated => { etaRequest = generated; },
      onHandledWork: (work, generated) => { handledWork = { ...work, binding: generated }; },
      onLeadFollowUp: (note, generated) => { leadFollowUp = { note, binding: generated }; },
    }))(binding, session))),
    store: { ...taskStore, prepare: async (claim, plan, failure) => {
      linkPrepared = false;
      booked = [];
      const prepared = await taskStore.prepare(claim, plan, failure);
      // The booking Instinct made is saved (committed): on the schedule, and the office is told. The customer's
      // confirmation with the payment link is Instinct's reply itself, sent next.
      if (prepared) for (const booking of booked) afterSmsQuoteBooking(booking);
      if (prepared && linkPrepared) {
        // The existing task/reply transaction has committed before any refresh.
        try {
          const { broadcastOpsUpdate } = await import("../sseBroadcast");
          broadcastOpsUpdate("booking_funnel_update");
        } catch { /* Refresh failure never changes the durable reply/send outcome. */ }
      }
      return prepared;
    }, recordAcceptance: (claim, providerMessageId) => taskStore.recordAcceptance(claim, providerMessageId) },
    // AI Inspector (staging only; a plain pass-through elsewhere): the exact customer message and the text service's answer.
    send: async (message: Parameters<typeof sendSms>[0]) => {
      const { aiTraceEvent } = await import("./aiTrace");
      aiTraceEvent("final_message", "customer message handed to the text service", { text: message.content });
      try { const sent = await sendSms(message); aiTraceEvent("final_message", "text service answered", { response: sent }); return sent; }
      catch (error) { aiTraceEvent("final_message", "text service failed", { error }); throw error; }
    },
    onFailure: notifyCustomerSmsFailure,
    onTaskChange: async () => {
      const { broadcastOpsUpdate } = await import("../sseBroadcast");
      broadcastOpsUpdate("task_update", { channel: "command" });
    },
    staffHandling: {
      isPaused: async phone => {
        const paused = await pauseModule.isInstinctPausedSafely(db, phone);
        if (paused) console.log(`[InstinctPause] Staff took over ${pauseModule.maskPhone(phone)} while Instinct was writing — its reply was not sent (session ${input.sessionId})`);
        return paused;
      },
    },
  });
  // AI Inspector (owner-approved 2026-12-13): on staging every step of this text is recorded; elsewhere this just runs it.
  const { runWithAiTrace, aiTraceEvent } = await import("./aiTrace");
  const service = (smsInput: CustomerSmsInput) => runWithAiTrace(
    { agent: "current_sms_ai", sessionId: smsInput.sessionId, phone: smsInput.fromPhone, inboundText: smsInput.inboundText },
    async () => { const outcome = await untracedService(smsInput); aiTraceEvent("outcome", `reply ${outcome.outcome}`, outcome); return outcome; },
    outcome => outcome.outcome);
  let result: Awaited<ReturnType<typeof service>> | undefined;
  try { result = await service(input); return result; }
  finally {
    // The new salesperson (owner-approved 2026-12-15): ends its turn for this text (forgets an unsent reply); never throws.
    await salesAgent.finish(result?.outcome);
    // Autonomous booking actions (owner-approved 2026-11-29), in the background once Instinct has finished with this text.
    // Owner, 2026-12-01: it runs whatever happened to the reply (sent, failed, unknown or held back for a newer text). It
    // runs once per booking change; a text without one does nothing. Owner, 2026-12-02: never while staff are handling it.
    if (result?.outcome !== "paused") {
      try { (await import("./bookingAutopilot")).runBookingAutopilotInBackground({ sessionId: input.sessionId, providerMessageId: input.providerMessageId }); }
      catch (error) { console.error("[BookingAutopilot] not started:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
    }
    // Text the team for the ETA (the existing Get ETA) only after the customer's reply was accepted by the text service.
    const askedForEta = etaRequest as import("./claudeCustomerSmsGeneration").ClaudeCustomerSmsGenerationBinding | null;
    if (askedForEta && result?.outcome === "accepted" && askedForEta.providerMessageId === input.providerMessageId) {
      try { (await import("./etaRequest")).startInstinctEtaRequestInBackground(askedForEta); }
      catch (error) { console.error("[InstinctETA] not started:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
    } else if (askedForEta) console.warn(`[InstinctETA] session ${input.sessionId}: reply not sent (${result?.outcome ?? "error"}); team not asked`);
    // Record the confirmation / text the customer the team has arrived, then show it (only after the reply was accepted).
    const work = handledWork as import("./instinctHandledWork").InstinctHandledWork | null;
    if (work && result?.outcome === "accepted" && work.binding.providerMessageId === input.providerMessageId) {
      try { (await import("./instinctHandledWork")).startInstinctHandledWorkInBackground(work); }
      catch (error) { console.error("[InstinctHandled] not started:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
    } else if (work) console.warn(`[InstinctHandled] session ${input.sessionId}: reply not sent (${result?.outcome ?? "error"}); nothing recorded or sent`);
    // The lead's follow-up for the Command chat lead list (what the customer said stands even if our reply wasn't sent).
    // Internal only: nothing is sent to the customer. A failure here never changes the reply.
    const followUp = leadFollowUp as { note: import("../leads/leadFollowUpNote").LeadFollowUpNote; binding: import("./claudeCustomerSmsGeneration").ClaudeCustomerSmsGenerationBinding } | null;
    if (followUp && result?.outcome !== "paused" && followUp.binding.providerMessageId === input.providerMessageId) {
      try {
        await (await import("../leads/leadFollowUpStore")).saveInstinctLeadFollowUp(db, {
          phone: followUp.binding.fromPhone, sessionId: followUp.binding.sessionId, receivedAtMs: followUp.binding.receivedAt, note: followUp.note,
        });
        console.log(`[LeadFollowUp] Instinct set a follow-up for session ${input.sessionId} (${followUp.note.reason ?? "no reason given"})`);
      } catch (error) { console.error("[LeadFollowUp] not saved:", error instanceof Error ? error.message.slice(0, 200) : "unknown"); }
    }
  }
}

// ── Receiving-line lookup: the same single OpenPhone request, bounded ───────
// Each request is limited to 10 s. A temporary failure (rate limit, server error, timeout, network)
// is retried once: after Retry-After when OpenPhone sends one that fits the 5 s window (no retry if
// it asks for longer), otherwise after 1.5 s. The real failure is logged; nothing else changes.
export const RECEIVING_LINE_TIMEOUT_MS = 10_000;
export const RECEIVING_LINE_RETRY_DELAY_MS = 1_500;
export const RECEIVING_LINE_MAX_RETRY_WAIT_MS = 5_000;
const TEMPORARY_LINE_FAILURE = /^(HTTP_(408|425|429|5\d\d)|TIMEOUT|NETWORK_ERROR)$/;
/** Retry-After as milliseconds (seconds or HTTP date); null when absent or unreadable. */
export function retryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value?.trim()) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}
type LineReaderFactory = (options: { request: typeof fetch }) => (phoneNumberId: string) => Promise<string>;
/** After the reply transaction committed (the same steps as "Book again"). Each step stands alone; none changes the reply or its send. */
export function afterSmsQuoteBooking(booking: import("./smsQuoteBooking").SmsQuoteBooking): void {
  const log = (step: string) => (error: unknown) => console.error(`[SmsQuoteBooking] ${step}:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
  void (async () => {
    // booked = on the schedule (Unassigned). Owner, 2026-12-03: the screens refresh only after it is placed, so the new
    // booking shows on the day view without a page refresh (the same failure message as placeOnScheduleWhenBooked).
    const placed = (await import("../bookingSchedulePlacement")).placeBookedBookingOnSchedule(booking.bookingId).catch(error =>
      console.error("[BookingSchedule] Could not put the booking on the schedule:", error instanceof Error ? error.message : "unknown"));
    if (booking.created) void (await import("../bookingCompletionNotifications")).sendBookingCompletionNotifications(booking.bookingId, { customerAlreadyTexted: true }).catch(log("office notifications"));
    await placed;
    try { (await import("../cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    try { (await import("../sseBroadcast")).broadcastOpsUpdate("booking_funnel_update"); } catch { /* refresh only */ }
    await (await import("../nativeOperationsRefresh")).refreshNativeOperations({ bookingIds: [booking.bookingId, ...booking.replacedBookingIds] }, "Instinct booked a new customer");
  })().catch(log("after booking"));
}

export async function readReceivingLineWithRetry(input: CustomerSmsInput, phoneNumberId: string, createReader: LineReaderFactory,
  deps: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; apiKeyPresent?: () => boolean } = {}): Promise<string> {
  // Default: through the shared Quo gate with text priority (this check comes right before a customer reply).
  const doFetch: typeof fetch = deps.fetch ?? (async (url, init) =>
    (await import("../quoGate")).quoFetch(String(url), init, { priority: "text", label: "line check before reply" }));
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt++) {
    let failure = "LOOKUP_REJECTED";   // OpenPhone answered, but not with exactly one valid number for this line
    let waitMs: number | null = null;
    const read = createReader({ request: (async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      try {
        const response = await doFetch(url, { ...init, signal: AbortSignal.timeout(RECEIVING_LINE_TIMEOUT_MS) });
        if (!response.ok) { failure = `HTTP_${response.status}`; waitMs = retryAfterMs(response.headers.get("retry-after")); }
        return response;
      } catch (error) {
        failure = (error as { name?: string })?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR";
        throw error;
      }
    }) as typeof fetch });
    try { return await read(phoneNumberId); }
    catch (error) {
      if (!(deps.apiKeyPresent ?? (() => !!process.env.OPENPHONE_API_KEY?.trim()))()) failure = "NO_API_KEY";
      const delay = waitMs === null ? RECEIVING_LINE_RETRY_DELAY_MS : waitMs;
      const retry = attempt === 1 && TEMPORARY_LINE_FAILURE.test(failure) && delay <= RECEIVING_LINE_MAX_RETRY_WAIT_MS;
      logClaudeCustomerSmsDiagnostic(input, { stage: "receiving_line_read", reason: `RECEIVING_LINE_${failure}${retry ? "_RETRYING" : ""}`,
        receiptClaimAttempted: false, generationReached: false });
      if (!retry) throw error;
      await sleep(delay);
    }
  }
}

const KEEP_FAILING = new Set(["CUSTOMER_PLAN_BINDING_MISMATCH", "CUSTOMER_PLAN_HISTORY_MISMATCH", "INVALID_STORED_HISTORY", "CUSTOMER_PLAN_INBOUND_MISMATCH",
  "SMS_QUOTE_GENERATION_CONTEXT", "SMS_QUOTE_BINDING_MISMATCH", "SMS_QUOTE_STATE_IDENTITY_MISMATCH", "CANCELLED"]);
export async function withHoldingReply<T>(inboundText: string, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    if (signal?.aborted || KEEP_FAILING.has(code)) throw error;
    console.warn("[ClaudeCustomerSMS] no usable reply after the retry; holding text sent", { code: code.slice(0, 80) });
    (await import("./aiTrace")).aiTraceEvent("fallback", "no usable reply after the retry: holding text sent and staff task created",
      { code, rawAnswer: (error as { rawAnswer?: unknown })?.rawAnswer ?? null });
    const { holdingPlan } = await import("./lenientReply");
    const rawAnswer = (error as { rawAnswer?: unknown })?.rawAnswer;
    return holdingPlan(inboundText, code, typeof rawAnswer === "string" ? rawAnswer : undefined) as T;
  }
}

async function notifyCustomerSmsFailure(detail: { taskId: number | null; code: string; sessionId: number }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delivered = false;
  try {
    const alert = async () => {
      const { notifyOwner } = await import("../_core/notification");
      return notifyOwner({ title: "Customer SMS needs staff review", content: `Session ${detail.sessionId}. ${detail.taskId === null ? "Staff task could not be saved; review the conversation manually." : `Task ${detail.taskId}. Review the existing customer task before following up.`} ${detail.code}.` });
    };
    delivered = await Promise.race([alert(), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 10_000); })]);
  } catch { /* Notification failure must not escape the original explicit failed outcome. */ }
  finally { if (timer) clearTimeout(timer); }
  if (!delivered) console.warn("[ClaudeCustomerSMS] Owner alert unavailable", detail);
}
