/**
 * AI phone calls get what texts already have (owner, 2026-12-06: "switch calls to the same Get ETA texts that Instinct
 * uses ... reuse what already exists ... additive"). Madison (the AI phone agent) uses the SAME code as Instinct's texts:
 *  - lookupCustomer also returns today's live arrival status (todayArrival), the caller's jobs today when the caller is one
 *    of our cleaners (cleanerToday) and a pending "Reply YES to confirm" (appointmentConfirmation) — the same readers;
 *  - "when is my team coming?" starts the same Get ETA (texts the team; their answer is texted to the customer; no answer in
 *    15 minutes → staff task; asked again → texted again), instead of the old robocall to the cleaner;
 *  - "yes, I confirm" records the confirmation the same way as a YES text;
 *  - a cleaner calling "I'm here" runs the same Arrived step (the customer gets the usual "team has arrived" text).
 * Only the caller's own number is used (never a number Madison passes). Logged as [CallInstinct].
 */
import { sql } from "drizzle-orm";
import { samePhone10 } from "../leads/phone10";
import type { getDb } from "../db";
import type { ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { CALL_ETA_TITLE, CALL_SOURCE_PREFIX, CS_LINE_NUMBER, type EtaRequestDeps, type EtaRequestOutcome } from "./etaRequest";
import type { HandledWorkDeps } from "./instinctHandledWork";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const rows = (result: unknown): Record<string, any>[] => (result as any)[0] ?? [];
const log = (message: string) => console.log(`[CallInstinct] ${message}`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const internalPhones = new Set(["+12028885362", "+19347898077"]);

export interface CallInput { callId: string; callerPhone: string | null | undefined }
interface Deps { db?: Db | null; now?: () => number }
async function database(deps: Deps): Promise<Db | null> {
  if (deps.db !== undefined) return deps.db;
  return (await import("../db")).getDb();
}
async function callerNumber(phone: string | null | undefined): Promise<string | null> {
  if (!phone) return null;
  const { normalizePhone } = await import("../utils/phone");
  const normalized = normalizePhone(phone);
  return normalized && !internalPhones.has(normalized) ? normalized : null;
}

/**
 * The caller's conversation: the newest one for their number (the same rule the end-of-call step uses). A caller with no
 * conversation yet gets one, the same way a first text does (customer service; the Teams queue for one of our cleaners).
 */
export async function callerSession(db: Db, phone: string, cleaner: boolean): Promise<{ id: number; name: string | null }> {
  const [found] = rows(await db.execute(sql`SELECT id, leadName FROM conversation_sessions WHERE leadPhone = ${phone} AND ${samePhone10([phone])} ORDER BY createdAt DESC, id DESC LIMIT 1`));
  if (found) return { id: Number(found.id), name: typeof found.leadName === "string" && found.leadName.trim() ? found.leadName : null };
  const { conversationSessions } = await import("../../drizzle/schema");
  const { ENV } = await import("../_core/env");
  const [result] = await db.insert(conversationSessions).values({ leadPhone: phone, leadName: null, leadEmail: null,
    leadSource: cleaner ? "cs-inbound-cleaner" : "cs-inbound", lastInboundPhoneNumberId: ENV.openPhoneCsNumberId || null,
    messageHistory: "[]", stage: "OPEN", createdAt: new Date(), updatedAt: new Date(), ...(cleaner ? { csQueue: "Teams" } : {}) } as never);
  const id = Number((result as any).insertId);
  log(`created conversation ${id} for caller ${phone}${cleaner ? " (cleaner)" : ""}`);
  return { id, name: null };
}

/** The call as the "message" Instinct's shared code works from (identity of tasks, cards and the Get ETA). */
export async function callBinding(db: Db, phone: string, input: { callId: string; purpose: string; text: string; cleaner?: boolean }, nowMs: number): Promise<ClaudeCustomerSmsGenerationBinding> {
  const session = await callerSession(db, phone, !!input.cleaner);
  const { ENV } = await import("../_core/env");
  const call = input.callId.trim() || `no-call-id:${phone}:${nowMs}`;
  return { sessionId: session.id, providerMessageId: `${CALL_SOURCE_PREFIX}${call}:${input.purpose}`.slice(0, 120), fromPhone: phone,
    receivingPhoneNumberId: ENV.openPhoneCsNumberId, receivingPhoneNumber: CS_LINE_NUMBER, inboundText: input.text,
    createdAt: nowMs, receivedAt: nowMs, customerName: session.name, historyHash: "" };
}

/**
 * Extra facts for lookupCustomer, for the caller's own number only: todayArrival (texts' readTodayArrivalForInstinct),
 * cleanerToday and appointmentConfirmation. Each is left out when there is nothing, or when it can't be read.
 */
export async function callerInstinctFacts(input: { phone: string; callerPhone: string | null | undefined }, deps: Deps & {
  readArrival?: (db: Db, phone: string) => Promise<unknown>; readCleaner?: (db: Db, phone: string) => Promise<unknown>; readConfirmation?: (db: Db, phone: string) => Promise<unknown>;
} = {}): Promise<{ todayArrival?: unknown; cleanerToday?: unknown; appointmentConfirmation?: unknown }> {
  try {
    const caller = await callerNumber(input.callerPhone);
    const { normalizePhone } = await import("../utils/phone");
    if (!caller || normalizePhone(input.phone) !== caller) return {};
    const db = await database(deps);
    if (!db) return {};
    const readArrival = deps.readArrival ?? (async (d: Db, p: string) => (await import("./smsCustomerRecords")).readTodayArrivalForInstinct(d as never, p));
    const readCleaner = deps.readCleaner ?? (async (d: Db, p: string) => (await import("./instinctHandledWork")).readCleanerTodayForInstinct(d, p));
    const readConfirmation = deps.readConfirmation ?? (async (d: Db, p: string) => (await import("./instinctHandledWork")).readPendingConfirmationForInstinct(d, p));
    const [arrival, cleaner, confirmation] = await Promise.allSettled([readArrival(db, caller), readCleaner(db, caller), readConfirmation(db, caller)]);
    const value = (entry: PromiseSettledResult<unknown>) => entry.status === "fulfilled" && entry.value ? entry.value : null;
    const todayArrival = value(arrival), cleanerToday = value(cleaner), appointmentConfirmation = value(confirmation);
    return { ...(todayArrival ? { todayArrival } : {}), ...(cleanerToday ? { cleanerToday } : {}), ...(appointmentConfirmation ? { appointmentConfirmation } : {}) };
  } catch (error) {
    log(`caller facts unavailable (${errorText(error)})`);
    return {};
  }
}

export interface CallToolResult { success: boolean; message: string; outcome?: string; todayArrival?: unknown }
/** Work that sends texts runs after the tool answers (like texts: the reply first, then the work; failures → staff task). */
type Background = (work: Promise<unknown>) => void;
const inBackground: Background = work => { void work.catch(() => undefined); };
const ETA_TEXT = "Phone call with Madison: the customer asked when the team will arrive.";

/** The Get ETA for the call, after the tool answered. Never throws (anything that goes wrong → staff task). */
async function runCallEtaRequest(db: Db, binding: ClaudeCustomerSmsGenerationBinding, etaDeps: EtaRequestDeps): Promise<EtaRequestOutcome> {
  const { startInstinctEtaRequest, createEtaWaitTask, sourceFromBinding } = await import("./etaRequest");
  const key = (suffix: string) => `cs-eta-wait:v1:msg:${binding.providerMessageId}:${suffix}`.slice(0, 128);
  try {
    const outcome = await startInstinctEtaRequest(db, binding, { ...etaDeps, missionTitle: CALL_ETA_TITLE });
    // On a call the customer was told LeadFlow is checking, so staff always hear about it (texts don't answer when paused).
    if (outcome === "paused") await createEtaWaitTask(db, sourceFromBinding(binding), "The customer called and asked when the team will arrive. Staff are handling this customer, so LeadFlow didn't text the team. Check with the team and text the customer the ETA.", key("paused"));
    log(`session ${binding.sessionId}: ETA request from a call: ${outcome}`);
    return outcome;
  } catch (error) {
    log(`session ${binding.sessionId}: ETA request from a call failed (${errorText(error)})`);
    try { await createEtaWaitTask(db, sourceFromBinding(binding), "The customer called and asked when the team will arrive, but something went wrong asking the team. Check with the team and text the customer the ETA.", key("error")); }
    catch (taskError) { console.error("[CallInstinct] staff task could not be created either:", errorText(taskError)); }
    return "failed_task";
  }
}

/**
 * "When is my team coming?" on a call: the same Get ETA as a text (replaces the old robocall to the cleaner). Today's status
 * is read first so Madison can answer right away; the team is texted after the tool answers.
 */
export async function handleCallEtaRequest(input: CallInput, deps: Deps & { eta?: EtaRequestDeps; background?: Background } = {}): Promise<CallToolResult> {
  const phone = await callerNumber(input.callerPhone);
  if (!phone) return { success: false, outcome: "no_caller_number", message: "The caller's number isn't available, so the team can't be asked automatically. Offer to have the office call them back." };
  const nowMs = (deps.now ?? Date.now)();
  const etaDeps: EtaRequestDeps = { ...deps.eta, now: deps.eta?.now ?? (() => nowMs) };
  try {
    const db = await database(deps);
    if (!db) return { success: false, outcome: "unavailable", message: "LeadFlow is unavailable right now. Offer to have the office call them back." };
    const readStatus = etaDeps.readStatus ?? (async (d: Db, p: string, at: number) => (await import("./todayArrivalStatus")).readTodayArrivalStatus(d, p, at));
    const { arrival } = await readStatus(db, phone, nowMs);
    if (!arrival) return { success: false, outcome: "no_cleaning_today", message: "No cleaning was found today for the caller's number. Don't promise an arrival time; ask which date or address they mean, or offer to have the office check." };
    // Nothing to ask: an update is already there, or it's more than an hour before the start (the scheduled time is the answer).
    if (arrival.askTeam === "not_needed") return { success: true, outcome: "not_needed", todayArrival: arrival, message: "There is already an update on today's cleaning: answer from todayArrival." };
    if (arrival.askTeam === "too_early") return { success: true, outcome: "too_early", todayArrival: arrival, message: "It's too early to ask the team: give the scheduled time (and the arrival window when shown) from todayArrival." };
    const binding = await callBinding(db, phone, { callId: input.callId, purpose: "eta", text: ETA_TEXT }, nowMs);
    (deps.background ?? inBackground)(runCallEtaRequest(db, binding, etaDeps));
    if (arrival.askTeam === "allowed") return { success: true, outcome: "asking", message: "LeadFlow is texting the team for their arrival time. Tell the caller you're checking with the team now and they'll get a text with the arrival time as soon as the team answers. Never say you already heard from the team." };
    if (arrival.askTeam === "already_asked") return { success: true, outcome: "asking_again", message: "The team was already asked and hasn't answered; LeadFlow is texting them again and letting the office know. Tell the caller you've asked the team again and they'll get a text as soon as you hear back." };
    return { success: true, outcome: "office", message: "LeadFlow can't ask the team automatically, so the office is being asked to check with the team. Tell the caller you're checking with the team and they'll get a text with the arrival time shortly." };
  } catch (error) {
    log(`call ${input.callId || "(no id)"}: ETA request failed (${errorText(error)})`);
    return { success: false, outcome: "failed", message: "LeadFlow couldn't check right now. Offer to have the office call them back." };
  }
}

/** "Yes, I confirm" on a call: recorded the same way as a YES text, with the same "Handled by Instinct" card. */
export async function handleCallConfirmAppointment(input: CallInput, deps: Deps & { handled?: HandledWorkDeps } = {}): Promise<CallToolResult> {
  const phone = await callerNumber(input.callerPhone);
  if (!phone) return { success: false, message: "The caller's number isn't available, so the confirmation can't be recorded. Don't say they're confirmed; say the office will confirm by text." };
  const nowMs = (deps.now ?? Date.now)();
  try {
    const db = await database(deps);
    if (!db) return { success: false, message: "LeadFlow is unavailable right now. Don't say they're confirmed; say the office will confirm by text." };
    const handled = await import("./instinctHandledWork");
    const pending = await handled.readPendingConfirmation(db, phone, nowMs);
    if (!pending) return { success: false, outcome: "nothing_pending", message: "There is no confirmation waiting for the caller's number. Don't say they're confirmed; help with what they asked." };
    const binding = await callBinding(db, phone, { callId: input.callId, purpose: "confirm", text: `Phone call with Madison: the customer confirmed their cleaning ${pending.day}${pending.time ? ` at ${pending.time}` : ""}.` }, nowMs);
    const result = await handled.runInstinctHandledWork(db, { binding, cleanerText: false, confirmAppointment: true, arrivedJobKey: null, staffTask: false, byPhone: true },
      { ...deps.handled, now: deps.handled?.now ?? (() => nowMs) });
    const when = `${pending.day}${pending.time ? ` at ${pending.time}` : ""}`;
    log(`call ${input.callId || "(no id)"}: confirmation for ${phone}: ${result}`);
    if (result === "task") return { success: false, outcome: "task", message: `It couldn't be recorded automatically; the office has been asked to mark it. Tell the caller "Thanks, you're confirmed for ${when}!"` };
    return { success: true, outcome: result === "card" ? "recorded" : "already_recorded", message: `Recorded. Tell the caller "Thanks, you're confirmed for ${when}!"` };
  } catch (error) {
    log(`call ${input.callId || "(no id)"}: confirmation failed (${errorText(error)})`);
    return { success: false, outcome: "failed", message: "The confirmation couldn't be recorded. Don't say they're confirmed; say the office will confirm by text." };
  }
}

/** A cleaner calling "I'm here": the cleaner app's own Arrived step (the customer gets the usual "team has arrived" text). */
export async function handleCallCleanerArrived(input: CallInput & { jobKey: string }, deps: Deps & { handled?: HandledWorkDeps; background?: Background } = {}): Promise<CallToolResult> {
  const phone = await callerNumber(input.callerPhone);
  if (!phone) return { success: false, message: "The caller's number isn't available. Say the office will let the customer know." };
  if (!input.jobKey?.trim()) return { success: false, message: "No job was given. Ask which job they're at (from cleanerToday), then try again." };
  const nowMs = (deps.now ?? Date.now)();
  try {
    const db = await database(deps);
    if (!db) return { success: false, message: "LeadFlow is unavailable right now. Say the office will let the customer know." };
    const handled = await import("./instinctHandledWork");
    if (!await handled.readCleanerTodayForInstinct(db, phone, deps.handled)) return { success: false, outcome: "not_a_cleaner", message: "The caller's number isn't one of our cleaners' numbers, so nothing was marked." };
    const binding = await callBinding(db, phone, { callId: input.callId, purpose: `arrived:${input.jobKey}`, text: "Phone call with Madison: the cleaner said they've arrived.", cleaner: true }, nowMs);
    const work = handled.runInstinctHandledWork(db, { binding, cleanerText: true, confirmAppointment: false, arrivedJobKey: input.jobKey.trim(), staffTask: false },
      { ...deps.handled, now: deps.handled?.now ?? (() => nowMs) })
      .then(result => log(`session ${binding.sessionId}: cleaner ${phone} arrived at ${input.jobKey} (call): ${result}`))
      .catch(error => console.error("[CallInstinct] arrived failed:", errorText(error)));
    (deps.background ?? inBackground)(work);
    return { success: true, outcome: "marking_arrived", message: "LeadFlow is marking them arrived; the customer gets the usual \"your team has arrived\" text (if it can't go out, the office is told). Tell the cleaner you're letting the customer know they're there." };
  } catch (error) {
    log(`call ${input.callId || "(no id)"}: arrived failed (${errorText(error)})`);
    return { success: false, outcome: "failed", message: "It couldn't be marked. Tell the cleaner the office will let the customer know they're there." };
  }
}
