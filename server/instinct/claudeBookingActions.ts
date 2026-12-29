/**
 * Phase 1 booking changes on Claude customer SMS tasks: reschedule one native visit, or cancel a one-time native
 * booking. Staff approve; LeadFlow executes with the EXISTING booking functions inside one transaction together with
 * the action's own record; LeadFlow then verifies the stored state (Instinct verifier first, exact re-read fallback);
 * staff send or skip the confirmation; staff close the task with Mark done. Nothing here charges, refunds, releases a
 * hold, sends a message or contacts anyone (the team notice for instructions is only prepared and tracked here; the
 * router hands it to the existing text-sending function). Launch27 visits are never touched.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  bookingCashAppPayments, bookingPaymentProfiles, bookings, bookingSeries, cleanerProfiles, leadflowJobs,
  opsChatMessages, paymentAuthorizations, schedulingTeams,
} from "../../drizzle/schema";
import {
  BOOKING_ACTION_CHANNEL, BOOKING_ACTION_QUICK_ACTION, CLAUDE_BOOKING_ACTIONS_ENABLED, bookingActionKey, dismissedBookingActionKey,
  bookingActionRecordSchema, bookingActionRequestSchema, bookingConfirmationText, formatArrivalWindow, formatBookingDate,
  bookingActionTypeSchema, formatBookingTime, isVisitChangeType, modelBookingActionSchema, modelTeamTranslationsSchema, teamLanguageOf, teamNoticeDraft,
  TEAM_TEXT_NOT_TODAY_NOTE, type BookingActionAssessment, type BookingActionRecord, type BookingActionRequest, type BookingActionView,
  type Autopilot, type BookingActionVisit, type TeamLanguage, type TeamNotice, type TeamRecipient,
} from "../../shared/claudeBookingActions";
import { getPublicBookingArrivalPreference } from "../../shared/publicBookingPricing";
import { isCustomerPortalRescheduleWithin24Hours } from "../../shared/customerPortalScheduleRequest";
import { CLAUDE_CUSTOMER_TASK_ACTION, type CustomerTask, type TaskActor } from "../../shared/claudeCustomerTasks";
import { looksLikeBookingChange } from "../../shared/bookingChangeClaims";
import { authorizedScopeSchema, type ExtractionAction, type VerifiedIdentity } from "../../shared/instinct";
import { cancelCanonicalBookingInTransaction } from "../bookingCancellationService";
import { NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { operationalBookingLocalTime, rescheduleOperationalBooking } from "../bookingRescheduleService";
import { bookingDateShiftDays, isRecurringBookingFrequency, shiftBookingDate } from "../../shared/bookingReschedule";
import { SHORT_GAP_DAYS, extrasDeltaCents, extrasWords, rescheduleScopeOf, resolveExtraChanges, type ExtraChange } from "../../shared/claudeBookingActions";
import { effectiveNativeVisitAmount, parseNativeBookingManualAmounts } from "../../shared/nativeBookingManualAmounts";
import { COMPLETED_VISIT_MESSAGE, portalCompletedJobIds } from "../completedVisitLock";
import { applyVisitChange, notesSha, planVisitChange, protectedFingerprint, readBackVisitChange, type VisitChangeKind, type VisitChangePlan } from "../bookingVisitChangeService";
import type { getDb } from "../db";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { normalizePhone } from "../utils/phone";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import { createNativeRecordReader } from "./nativeRecords";
import { createLazyReadDb, type ReadDb } from "./readDb";
import { resolveInstinctInstallation } from "./service";
import { createRequestVerifier } from "./verify";
import { assessBookAgain, bookAgainKey, makeBookAgain } from "./bookAgainAction";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type BookingActionDb = Db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Q = Db | Tx;
type BookingRow = typeof bookings.$inferSelect;
type JobRow = typeof leadflowJobs.$inferSelect;

export type BookingActionErrorCode = "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "PRECONDITION_FAILED";
export class BookingActionError extends Error {
  constructor(readonly code: BookingActionErrorCode, message: string) { super(message); this.name = "BookingActionError"; }
}
const fail = (code: BookingActionErrorCode, message: string): never => { throw new BookingActionError(code, message); };

const TIME_ZONE = "America/New_York";
const INACTIVE_JOB = new Set(["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"]);
const CLOSED_BOOKING = new Set(["cancelled", "canceled", "completed", "expired"]);
/** Closed for good: cancelled or expired, or a ONE-TIME booking that is completed. A recurring booking reads "completed"
 * between cleanings (the team portal marks the whole booking completed after each signed-off visit), so its later
 * appointments are still real (owner, 2026-12-01): each appointment's own status decides. */
const bookingClosed = (row: { status: string; recurrence: string }) => {
  const status = row.status.toLowerCase();
  return CLOSED_BOOKING.has(status) && !(status === "completed" && row.recurrence !== "one-time");
};
/** Cancellation only when no money has moved and no hold exists; everything else is a staff payment decision. */
const PAYMENT_SAFE_FOR_CANCEL = new Set(["not_started", "card_on_file"]);
const ACTIVE_HOLD = ["authorized", "pending_card"];
const INACTIVE_CASH_APP = new Set(["failed", "cancelled", "canceled"]);
/** Skip: a Cash App payment still in progress is a staff decision (a paid one is history and does not block). */
const PENDING_CASH_APP = new Set(["pending", "pending_payment", "needs_attention"]);
const SENDING_STALE_MS = 2 * 60_000;
// Created on first use: the task store also imports this module (it attaches proposals at task creation).
let persistenceInstance: ReturnType<typeof createClaudeCustomerTaskPersistence> | undefined;
const persistence = () => (persistenceInstance ??= createClaudeCustomerTaskPersistence());

const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const affected = (result: unknown): number => {
  const header = (Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined;
  return Number(header?.affectedRows ?? 0);
};
const decode = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
};
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// ───────────────────────── action record (private row, one per task) ─────────────────────────
async function lockRecord(tx: Tx, taskId: number): Promise<{ rowId: number; record: BookingActionRecord } | null> {
  const [row] = rowsOf(await tx.execute(sqlSelectRecord(taskId, true)));
  return row ? parseRow(row, taskId) : null;
}
async function readRecord(q: Q, taskId: number): Promise<{ rowId: number; record: BookingActionRecord } | null> {
  const [row] = rowsOf(await q.execute(sqlSelectRecord(taskId, false)));
  return row ? parseRow(row, taskId) : null;
}
function sqlSelectRecord(taskId: number, forUpdate: boolean) {
  // Unique activeDedupKey index: this locks exactly one row.
  return forUpdate
    ? sql`SELECT * FROM ops_chat_messages WHERE activeDedupKey = ${bookingActionKey(taskId)} FOR UPDATE`
    : sql`SELECT * FROM ops_chat_messages WHERE activeDedupKey = ${bookingActionKey(taskId)}`;
}
function parseRow(row: Record<string, any>, taskId: number): { rowId: number; record: BookingActionRecord } {
  if (row.channel !== BOOKING_ACTION_CHANNEL || row.quickAction !== BOOKING_ACTION_QUICK_ACTION)
    return fail("CONFLICT", "The booking change record is invalid.");
  const parsed = bookingActionRecordSchema.safeParse(decode(row.metadata));
  if (!parsed.success || parsed.data.taskId !== taskId) return fail("CONFLICT", "The booking change record is invalid.");
  return { rowId: Number(row.id), record: parsed.data };
}
async function saveRecord(tx: Tx, rowId: number, record: BookingActionRecord): Promise<void> {
  const value = bookingActionRecordSchema.parse(record);
  const changed = affected(await tx.execute(sql`UPDATE ops_chat_messages SET metadata = ${JSON.stringify(value)}, lastActivityAt = ${Date.now()}
    WHERE id = ${rowId} AND activeDedupKey = ${bookingActionKey(record.taskId)} AND channel = ${BOOKING_ACTION_CHANNEL}`));
  if (changed !== 1) fail("CONFLICT", "The booking change record could not be saved.");
}
async function insertRecord(tx: Tx, record: BookingActionRecord): Promise<void> {
  const value = bookingActionRecordSchema.parse(record);
  await tx.insert(opsChatMessages).values({
    channel: BOOKING_ACTION_CHANNEL, quickAction: BOOKING_ACTION_QUICK_ACTION, authorName: "Instinct", authorRole: "system",
    body: "Booking change proposal", activeDedupKey: bookingActionKey(record.taskId), cardStatus: "active",
    metadata: JSON.stringify(value), lastActivityAt: Date.now(),
  });
}

// ───────────────────────── tasks (existing persistence; only existing task semantics are used) ─────────────────────────
function isSmsTask(task: CustomerTask): boolean {
  return !("email" in task) && !("call" in task) && typeof task.sessionId === "number" && typeof task.customerPhone === "string";
}
/** AI phone calls (owner-approved 2026-12-03): a task from Madison's call with the caller's own (verified) number. Staff
 * calls (Quo) stay out. */
export function isCustomerCallTask(task: CustomerTask): boolean {
  return "call" in task && task.call.provider === "vapi" && typeof task.customerPhone === "string" && normalizePhone(task.customerPhone) !== null;
}
/** Tasks whose booking changes LeadFlow can make: texts, and (owner, 2026-12-03) Madison's calls. */
function canChangeBookings(task: CustomerTask): task is CustomerTask & { customerPhone: string } {
  return isSmsTask(task) || isCustomerCallTask(task);
}
/** The text conversation for the confirmation: the task's own, or (a call with none) the newest one with the caller's number. */
export async function conversationSessionFor(q: Q, task: CustomerTask): Promise<number | null> {
  if (typeof task.sessionId === "number" && task.sessionId > 0) return task.sessionId;
  if (!isCustomerCallTask(task)) return null;
  const phone = normalizePhone(task.customerPhone);
  if (!phone) return null;
  const [row] = rowsOf(await q.execute(sql`SELECT id FROM conversation_sessions WHERE leadPhone = ${phone} ORDER BY id DESC LIMIT 1`));
  return row && Number.isSafeInteger(Number(row.id)) && Number(row.id) > 0 ? Number(row.id) : null;
}
async function lockTask(tx: Tx, taskId: number): Promise<CustomerTask> {
  return persistence().parseTask(await persistence().taskRow(tx, taskId));
}
async function readTask(q: Q, taskId: number): Promise<CustomerTask> {
  const [row] = rowsOf(await q.execute(sql`SELECT * FROM ops_chat_messages WHERE id = ${taskId} AND quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION}`));
  if (!row) return fail("NOT_FOUND", "Customer task not found.");
  return persistence().parseTask(row);
}

// ── A booking change Instinct proposes is repaired, never silently dropped (owner, 2026-12-02) ──
const TYPE_NAMES: Record<string, string> = { reschedule: "reschedule_visit", move: "reschedule_visit", cancel: "cancel_visit", skip: "skip_visit",
  instructions: "update_instructions", note: "update_instructions", notes: "update_instructions", add_note: "update_instructions",
  extras: "update_instructions", extra: "update_instructions", add_extra: "update_instructions", add_extras: "update_instructions",
  update_extras: "update_instructions", remove_extra: "update_instructions", remove_extras: "update_instructions",
  team: "reassign_team", change_team: "reassign_team", rebook: "book_again" };
const dateOrNull = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : null;
const timeOrNull = (value: unknown) => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim()) ? value.trim() : null;
const textOr = (value: unknown, limit: number) => typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null;
/** Repairs the near-misses: other names for the type, missing date/time fields, unknown fields, extras given as plain words
 * or with other field names, no visit date (= the customer's next cleaning). */
async function repairProposal(tx: Tx, taskId: number, raw: Record<string, unknown>, inboundText: string): Promise<Record<string, unknown>> {
  const rawType = String(raw.type ?? raw.action ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const type = bookingActionTypeSchema.safeParse(rawType).success ? rawType : TYPE_NAMES[rawType] ?? rawType;
  const rawExtras = Array.isArray(raw.extras) ? raw.extras : Array.isArray(raw.addExtras) ? raw.addExtras : null;
  const extras = rawExtras?.map(value => {
    const item: Record<string, unknown> = value !== null && typeof value === "object" ? value as Record<string, unknown> : { name: value };
    const name = textOr(item.name ?? item.label ?? item.extra ?? item.id, 80);
    const action = String(item.action ?? (/remove/.test(rawType) ? "remove" : "add")).toLowerCase().startsWith("rem") ? "remove" : "add";
    const quantity = Math.max(1, Math.min(20, Math.round(Number(item.quantity ?? 1)) || 1));
    return name ? { name, action, quantity } : null;
  }).filter(Boolean) ?? [];
  let visitDate = dateOrNull(raw.visitDate ?? raw.date);
  if (!visitDate && type !== "book_again") visitDate = (await taskUpcomingVisits(tx as never, taskId).catch(() => []))[0]?.date ?? null;
  const scope = raw.scope === "future" || raw.scope === "visit" ? raw.scope : undefined;
  return { type, visitDate, newDate: dateOrNull(raw.newDate), newTime: timeOrNull(raw.newTime),
    evidenceQuote: textOr(raw.evidenceQuote, 2000) ?? inboundText.trim(),
    ...(scope ? { scope } : {}),
    ...(textOr(raw.instructions, 1000) ? { instructions: textOr(raw.instructions, 1000) } : {}),
    ...(textOr(raw.teamName, 120) ? { teamName: textOr(raw.teamName, 120) } : {}),
    ...(raw.shortGapConfirmed === true ? { shortGapConfirmed: true } : {}),
    ...(extras.length ? { extras: extras.slice(0, 10) } : {}) };
}
/** Staff see on the task why Instinct's booking change wasn't used (never a silent drop). */
async function noteUnusedProposal(tx: Tx, taskId: number, reason: string, inboundText: string): Promise<void> {
  try {
    const current = persistence().parseTask(await persistence().taskRow(tx, taskId));
    if (current.items.some(item => item.id === "booking-change-unused")) return;
    await persistence().saveTask(tx, { ...current, items: [...current.items, { id: "booking-change-unused",
      title: `Instinct's booking change couldn't be used (${reason}). Make the change by hand.`.slice(0, 300), evidenceQuote: inboundText, completedBy: null, completedAt: null }] } as CustomerTask);
  } catch (error) { console.warn("[ClaudeBookingAction] note not saved:", error instanceof Error ? error.message.slice(0, 120) : "unknown"); }
}

/** Words that can mean the customer wants to stop their service altogether, not just one cleaning (owner, 2026-12-06). */
const STOPPING_SERVICE = /\b(not interested|no longer|stop(?:ping)?|discontinue|everything|any ?more|for good|permanent(?:ly)?|altogether|completely|whole thing|(?:do not|don'?t|dont|won'?t|wont) (?:need|want) (?:you|your|y'?all|the service|cleaning service|service)|all (?:of )?(?:my|our|the|future|upcoming|remaining|regular) (?:cleanings?|appointments?|visits?|service)|cancel (?:all|my service|the service|our service|service|my subscription|the subscription|my plan|my account|future|recurring|my recurring))\b/i;
export const mayMeanStoppingService = (text: string): boolean => STOPPING_SERVICE.test(text.replace(/[’‘]/g, "'"));
/** Staff see why nothing was cancelled or skipped (never a silent drop). */
async function noteStopServiceCheck(tx: Tx, taskId: number, inboundText: string): Promise<void> {
  try {
    const current = persistence().parseTask(await persistence().taskRow(tx, taskId));
    if (current.items.some(item => item.id === "stop-service-check")) return;
    await persistence().saveTask(tx, { ...current, items: [...current.items, { id: "stop-service-check",
      title: "The customer may want to stop all their cleanings, so nothing was cancelled or skipped. Check with them; if so, cancel the booking in Booking CRM.",
      evidenceQuote: inboundText, completedBy: null, completedAt: null }] } as CustomerTask);
  } catch (error) { console.warn("[ClaudeBookingAction] note not saved:", error instanceof Error ? error.message.slice(0, 120) : "unknown"); }
}

/** Called inside the task-creation transaction. Never throws. An unusable proposal leaves a manual task that says why. */
/** options (owner-approved 2026-12-25, "Approve team plan"): a board teammate asked by a person to switch the team passes
 * the team it already found (teamId), and who saves a preferred team (preferenceBy; Instinct: the customer's text). */
export async function attachProposedBookingAction(tx: Tx, task: { id: number; items: Array<{ id: string; evidenceQuote: string }> },
  raw: unknown, inboundText: string,
  options: { team?: { id: number; name: string }; preferenceBy?: { source: "customer_text" | "staff" | "agent"; setBy: string } } = {}): Promise<boolean> {
  if (raw === undefined || raw === null) return false;
  try {
    // Team notice: Claude's translations are optional; unusable ones are dropped without losing the proposal.
    const plain = typeof raw === "object" && !Array.isArray(raw);
    const { teamTranslations: rawTranslations, ...rest } = plain ? raw as Record<string, unknown> : { teamTranslations: undefined };
    let proposal = modelBookingActionSchema.safeParse(plain ? rest : raw);
    if (!proposal.success && plain) proposal = modelBookingActionSchema.safeParse(await repairProposal(tx, task.id, rest, inboundText));
    const translations = modelTeamTranslationsSchema.safeParse(rawTranslations);
    // The quote no longer has to match the text word for word (owner, 2026-12-01).
    if (!proposal.success) {
      await noteUnusedProposal(tx, task.id, proposal.error.issues.slice(0, 2).map(issue => `${issue.path.join(".") || "change"}: ${issue.message}`).join("; "), inboundText);
      return false;
    }
    const p = proposal.data;
    // A reschedule needs the customer's new date (Instinct asks for it); staff can still set one up by hand.
    if (p.type === "reschedule_visit" && !p.newDate) { await noteUnusedProposal(tx, task.id, "no new date", inboundText); return false; }
    // Instructions are proposed only with the customer's instructions (or, owner 2026-12-01, extras to add or remove).
    const extras = p.type === "update_instructions" && p.extras?.length ? resolveExtraChanges(p.extras) : null;
    if (p.type === "update_instructions" && !p.instructions?.trim() && !extras) { await noteUnusedProposal(tx, task.id, "no instructions or extras", inboundText); return false; }
    // Book again by text (owner, 2026-12-01): visitDate is the new cleaning's date; newTime the customer's time, if given.
    if (p.type === "book_again") {
      await insertRecord(tx, { version: 1, taskId: task.id, source: "claude",
        itemId: task.items.find(item => item.evidenceQuote === p.evidenceQuote)?.id ?? (task.items.length === 1 ? task.items[0].id : null),
        request: { type: "book_again", visitDate: p.visitDate, jobId: null, newDate: null, newTime: p.newTime, evidenceQuote: p.evidenceQuote },
        revision: 1, status: "proposed", execution: null, verification: null, confirmation: null,
        history: [{ action: "proposed", actor: null, at: Date.now(), note: "Proposed by Claude (book again)" }] });
      return true;
    }
    // Words that can mean stopping their service (owner, 2026-12-06): one cleaning of a recurring booking is never
    // cancelled or skipped on them. Nothing is changed; the task stays with staff and says why.
    if ((p.type === "cancel_visit" || p.type === "skip_visit") && mayMeanStoppingService(`${p.evidenceQuote}\n${inboundText}`)
      && await recurringVisitOn(tx, task.id, p.visitDate)) {
      await noteStopServiceCheck(tx, task.id, inboundText);
      return false;
    }
    const matching = task.items.find(item => item.evidenceQuote === p.evidenceQuote);
    // Cancelling one appointment of a recurring LeadFlow booking is a skip (owner, 2026-12-01): that visit is cancelled and
    // the schedule continues. A one-time booking's cancellation stays a cancellation.
    const asSkip = p.type === "cancel_visit" && await recurringVisitOn(tx, task.id, p.visitDate);
    const type = asSkip ? "skip_visit" as const : p.type;
    const now = Date.now();
    // Preferred team (owner-approved 2026-12-25, "Approve team plan"): "make GoGreen / my last team my preferred team" or
    // "this team from now on" saves the booking's preferred team right away. The switch itself stays on the card for staff.
    // Don't-send team (owner, 2026-12-25: "don't send that team again"): saved right away too, never the team to switch to.
    const avoided = p.type === "reassign_team" && p.avoidTeam
      ? await savePreferredTeamFromText(tx, task.id, p.avoidTeam, p.evidenceQuote, now, options.preferenceBy, "avoid") : null;
    const asked = p.teamName && p.avoidTeam && (sameTeam(p.teamName, p.avoidTeam) || (avoided?.team && sameTeam(p.teamName, avoided.team))) ? null : p.teamName;
    const preferred = p.type === "reassign_team" && (p.preferredTeam === true || p.scope === "future")
      ? await savePreferredTeamFromText(tx, task.id, options.team?.name ?? asked ?? null, p.evidenceQuote, now, options.preferenceBy) : null;
    const teamNameForCard = options.team?.name ?? preferred?.team ?? asked ?? null;
    await insertRecord(tx, {
      version: 1, taskId: task.id, source: "claude", itemId: matching?.id ?? (task.items.length === 1 ? task.items[0].id : null),
      request: { type, visitDate: p.visitDate, jobId: null, newDate: p.type === "reschedule_visit" ? p.newDate : null,
        newTime: p.type === "reschedule_visit" ? p.newTime : null, evidenceQuote: p.evidenceQuote,
        // Reschedule (owner, 2026-11-30): "future" only when the customer asked for a permanent change; one appointment otherwise.
        ...(p.type === "reschedule_visit" && p.scope === "future" ? { scope: "future" as const } : {}),
        ...(p.type === "reschedule_visit" && p.shortGapConfirmed === true ? { shortGapConfirmed: true } : {}),
        ...(isVisitChangeType(type) ? normalizeRequest({ type, visitDate: p.visitDate, jobId: null, newDate: null, newTime: null, evidenceQuote: p.evidenceQuote,
          scope: p.scope ?? "visit", instructions: p.instructions?.trim() || (extras ? `Extras: ${extrasWords(extras)}` : null), teamId: p.type === "reassign_team" ? options.team?.id ?? null : null, teamName: teamNameForCard,
          ...(extras ? { extras } : {}),
          ...(p.type === "update_instructions" && translations.success && (translations.data.es || translations.data.pt)
            ? { teamTranslations: { source: p.instructions!.trim(), es: translations.data.es ?? null, pt: translations.data.pt ?? null } } : {}) }) : {}) },
      revision: 1, status: "proposed", execution: null, verification: null, confirmation: null,
      history: [{ action: "proposed", actor: null, at: now, note: asSkip ? "Proposed by Claude (cancel one appointment of a recurring booking = skip it)" : "Proposed by Claude" },
        ...(avoided ? [{ action: "proposed" as const, actor: null, at: now, note: avoided.note }] : []),
        ...(preferred ? [{ action: "proposed" as const, actor: null, at: now, note: preferred.note }] : [])],
    });
    return true;
  } catch (error) {
    console.warn("[ClaudeBookingAction] proposal not attached:", error instanceof Error ? error.message : "unknown");
    return false;
  }
}

const sameTeam = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/^team/, "") === b.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/^team/, "");

/** Saves the preferred team the customer asked for (team name, or "last"), or with kind "avoid" a team they never want
 * again. Never throws and never moves a visit; returns the team's real name and a history note, or null when it couldn't
 * be saved (the card still asks staff). */
async function savePreferredTeamFromText(tx: Tx, taskId: number, teamName: string | null, quote: string, nowMs: number,
  by: { source: "customer_text" | "staff" | "agent"; setBy: string } = { source: "customer_text", setBy: "Instinct (customer's text)" },
  kind: "prefer" | "avoid" = "prefer"): Promise<{ team: string | null; note: string } | null> {
  try {
    if (!teamName?.trim()) return null;
    const task = await readTask(tx, taskId);
    const phone = task.customerPhone ? normalizePhone(task.customerPhone) : null;
    if (!phone) return null;
    const { setPreferredTeamForPhone, setAvoidTeamForPhone } = await import("../teams/teamPreferences");
    const input = { phone, team: teamName, source: by.source, setBy: by.setBy, quote, nowMs, today: getEasternBusinessDate() };
    const result = kind === "avoid" ? await setAvoidTeamForPhone(tx, { ...input, avoid: true }) : await setPreferredTeamForPhone(tx, input);
    const what = kind === "avoid" ? "Don't-send team" : "Preferred team";
    if (!result.saved) return { team: /^(last|previous|same|that)( team)?$/i.test(teamName.trim()) ? null : teamName, note: `${what} not saved: ${result.error}` };
    return { team: result.team.name, note: `${what} saved: ${result.team.name}` };
  } catch (error) {
    console.warn("[ClaudeBookingAction] preferred team not saved:", error instanceof Error ? error.message : "unknown");
    return null;
  }
}

/** The customer's LeadFlow appointment(s) on this date belong to a recurring booking. Any failure: false (cancel kept). */
async function recurringVisitOn(q: Q, taskId: number, date: string): Promise<boolean> {
  try {
    const task = await readTask(q, taskId);
    const phone = task.customerPhone ? normalizePhone(task.customerPhone) : null;
    if (!phone) return false;
    const visits = (await upcomingVisits(q, phone, getEasternBusinessDate(), { includeContinuations: true })).filter(visit => visit.date === date);
    return visits.length > 0 && visits.every(visit => visit.recurrence !== "one-time" || visit.continuation === true);
  } catch { return false; }
}

// ───────────────────────── visits and the fresh assessment ─────────────────────────
interface Resolved {
  booking: BookingRow; job: JobRow; canonicalVisit: boolean; previousTime: string;
  arrivalWindow: { start: string; end: string; label: string } | null;
}
function windowOf(booking: BookingRow): Resolved["arrivalWindow"] {
  const preference = getPublicBookingArrivalPreference(booking.priceSnapshot);
  if (!preference) return null;
  const label = preference.mode === "flexible" ? "flexible" : preference.mode === "preferred" ? (preference.period ?? "preferred") : "exact window";
  return { start: preference.startLocalTime, end: preference.endLocalTime, label };
}
function visitOf(booking: BookingRow, job: JobRow): BookingActionVisit {
  const window = windowOf(booking), time = operationalBookingLocalTime(job.serviceDateTime, booking.requestedTimeZone || TIME_ZONE);
  return { jobId: job.id, bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, date: job.jobDate, time,
    // The booking's arrival window applies only while the appointment is at its start; an appointment moved to a customer's
    // own time (owner, 2026-12-01) shows that exact time instead.
    arrivalWindow: window && (!time || time === window.start) ? window : null, serviceName: job.serviceName ?? booking.serviceName, address: job.jobAddress ?? booking.address,
    teamName: job.teamName, recurrence: booking.recurrence, canonicalVisit: job.jobDate === booking.requestedLocalDate,
    ...(job.origin === LEADFLOW_JOB_ORIGIN_RECURRENCE ? { continuation: true } : {}) };
}
const jobActive = (job: JobRow) => !INACTIVE_JOB.has(job.bookingStatus.trim().toLowerCase());
const dayGap = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** This customer's native bookings and their operational visits (Launch27 visits are excluded by bookingId/origin).
 * Phase A changes also see the later visits LeadFlow's recurrence created for these same native bookings (bookingId set);
 * reschedule and cancel keep looking at the booking's own visits only, exactly as before. */
async function customerRecords(q: Q, phone: string, forUpdate: boolean, includeContinuations = false): Promise<{ bookings: BookingRow[]; jobs: JobRow[] }> {
  const bookingQuery = q.select().from(bookings).where(eq(bookings.customerPhone, phone));
  const bookingRows = forUpdate ? await bookingQuery.for("update") : await bookingQuery;
  if (!bookingRows.length) return { bookings: [], jobs: [] };
  const jobQuery = q.select().from(leadflowJobs).where(and(inArray(leadflowJobs.bookingId, bookingRows.map(row => row.id)),
    includeContinuations ? inArray(leadflowJobs.origin, [NATIVE_BOOKING_OPERATIONAL_ORIGIN, LEADFLOW_JOB_ORIGIN_RECURRENCE]) : eq(leadflowJobs.origin, NATIVE_BOOKING_OPERATIONAL_ORIGIN)));
  const jobRows = forUpdate ? await jobQuery.for("update") : await jobQuery;
  return { bookings: bookingRows, jobs: jobRows };
}
/** `all`: every upcoming visit, for the AI teammates' upcoming_visits lookup (owner, 2026-12-27: "Remove the caps that hide
 * data"); everyone else keeps the 20 soonest. */
export async function upcomingVisits(q: Q, phone: string, today = getEasternBusinessDate(), options: { includeContinuations?: boolean; all?: boolean } = {}): Promise<BookingActionVisit[]> {
  const { bookings: bookingRows, jobs } = await customerRecords(q, phone, false, options.includeContinuations === true);
  const byId = new Map(bookingRows.map(row => [row.id, row]));
  const sorted = jobs.filter(job => jobActive(job) && job.jobDate >= today && byId.has(job.bookingId!) && !bookingClosed(byId.get(job.bookingId!)!))
    .sort((a, b) => a.jobDate.localeCompare(b.jobDate) || (a.serviceDateTime ?? "").localeCompare(b.serviceDateTime ?? "") || a.id - b.id);
  return (options.all ? sorted : sorted.slice(0, 20)).map(job => visitOf(byId.get(job.bookingId!)!, job));
}

/** Which booking system this customer's visits are in. LeadFlow changes only native bookings; a change to a Launch27
 * booking is always manual. "unknown" (no visits or no phone) is treated as manual too. */
export type TaskBookingSource = { source: "native" | "launch27" | "both" | "unknown"; launch27BookingIds: number[] };
export async function taskBookingSource(db: Db, taskId: number, today = getEasternBusinessDate()): Promise<TaskBookingSource> {
  const task = await readTask(db, taskId);
  const phone = task.customerPhone ? normalizePhone(task.customerPhone) : null;
  if (!phone) return { source: "unknown", launch27BookingIds: [] };
  return phoneBookingSource(db, phone, (await importedVisitsByPhone(db, today)).get(phone.replace(/\D/g, "").slice(-10)) ?? [], today,
    (await requestedVisitDates(db, [taskId])).get(taskId) ?? null);
}
/** The appointment date each task's booking change asks about (its active record), for the appointment-level decision. */
async function requestedVisitDates(db: Db, taskIds: number[]): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (!taskIds.length) return result;
  const rows = rowsOf(await db.execute(sql`SELECT activeDedupKey, JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.request.visitDate')) AS visitDate FROM ops_chat_messages
    WHERE activeDedupKey IN (${sql.join(taskIds.map(id => sql`${bookingActionKey(id)}`), sql`, `)})`));
  for (const row of rows) {
    const id = Number(String(row.activeDedupKey ?? "").split(":").pop()), date = String(row.visitDate ?? "");
    if (Number.isSafeInteger(id) && /^\d{4}-\d{2}-\d{2}$/.test(date)) result.set(id, date);
  }
  return result;
}
/** The week-window of imported (Launch27) visits, grouped by the last 10 digits of the phone. One query for all
 * customers, so a screen full of task cards never runs one phone scan per card. */
async function importedVisitsByPhone(db: Db, today: string): Promise<Map<string, Array<Record<string, unknown>>>> {
  const since = new Date(Date.parse(`${today}T12:00:00Z`) - 14 * 86_400_000).toISOString().slice(0, 10);
  // Imported visits keep their Launch27 booking ID (the same rule the rest of LeadFlow uses for imported jobs). A visit of a
  // booking migrated from Launch27 keeps its Launch27 ID too, but it belongs to a LeadFlow booking: native, not Launch27 (Release 2).
  const rows = rowsOf(await db.execute(sql`SELECT launch27BookingId, bookingStatus, customerPhone, jobDate FROM leadflow_jobs
    WHERE jobDate >= ${since}
      AND (launch27BookingId IS NOT NULL OR origin = 'launch27_import' OR (bookingId IS NULL AND origin = 'leadflow_recurrence'))
      AND (bookingId IS NULL OR bookingId NOT IN (SELECT id FROM bookings WHERE source = 'launch27_migration'))
    ORDER BY jobDate ASC, id ASC LIMIT 50000`));
  const byPhone = new Map<string, Array<Record<string, unknown>>>();
  for (const row of rows) {
    const status = String(row.bookingStatus ?? "").trim().toLowerCase();
    if (INACTIVE_JOB.has(status) && status !== "completed") continue;
    const digits = String(row.customerPhone ?? "").replace(/\D/g, "").slice(-10);
    if (digits.length !== 10) continue;
    const list = byPhone.get(digits) ?? [];
    if (list.length < 20) list.push(row);
    byPhone.set(digits, list);
  }
  return byPhone;
}
async function phoneBookingSource(db: Db, phone: string, imported: Array<Record<string, unknown>>, today: string, visitDate: string | null = null): Promise<TaskBookingSource> {
  // Later visits of a native recurring booking are native LeadFlow visits too (never Launch27).
  const native = await upcomingVisits(db, phone, today, { includeContinuations: true });
  const ids = Array.from(new Set(imported.map(row => Number(row.launch27BookingId)).filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 3);
  // LeadFlow first, at the appointment level (owner, 2026-12-01, migration finished): the requested appointment decides, for
  // every kind of change. In LeadFlow: handled in LeadFlow, whether or not Launch27 holds a copy. Only in Launch27: manual.
  if (visitDate) {
    if (native.some(visit => visit.date === visitDate)) return { source: "native", launch27BookingIds: [] };
    const there = imported.filter(row => String(row.jobDate ?? "") === visitDate);
    if (there.length) return { source: "launch27", launch27BookingIds: Array.from(new Set(there.map(row => Number(row.launch27BookingId))
      .filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 3) };
  }
  // No appointment identified yet: by customer, as before.
  if (imported.length && !native.length) return { source: "launch27", launch27BookingIds: ids };
  if (native.length && !imported.length) return { source: "native", launch27BookingIds: [] };
  // Both systems: a native appointment chosen explicitly (or matched by Claude's proposal) still uses the native workflow.
  if (native.length && imported.length) return { source: "both", launch27BookingIds: ids };
  // The customer has an open LeadFlow booking (owner, 2026-12-01): the change belongs to LeadFlow, never "check Launch27".
  if (!imported.length && (await customerRecords(db, phone, false)).bookings.some(row => !bookingClosed(row)))
    return { source: "native", launch27BookingIds: [] };
  return { source: "unknown", launch27BookingIds: ids };
}
/** Most open booking-change tasks looked up in one shared request. */
export const BOOKING_SOURCES_LIMIT = 300;
/** One shared answer for every task card on screen: the booking system of each OPEN booking-change task (completed
 * tasks are never looked up). Runs one step at a time on a single connection: one read of the task rows, one read of
 * the imported visits, and two indexed reads per distinct customer phone, never one burst per card. Read-only. */
export async function taskBookingSources(db: Db, today = getEasternBusinessDate()): Promise<Record<string, TaskBookingSource>> {
  const withRecord = new Set(Object.keys(await bookingActionVersions(db)));
  const rows = rowsOf(await db.execute(sql`SELECT * FROM ops_chat_messages WHERE quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} AND channel = 'command' ORDER BY id DESC`));
  const open: CustomerTask[] = [];
  for (const row of rows) {
    let task: CustomerTask;
    try { task = persistence().parseTask(row); } catch { continue; }
    if (task.status === "done") continue;
    if (!withRecord.has(String(task.id)) && !looksLikeBookingChange(task.title, task.sourceText, ...task.items.map(item => item.title))) continue;
    open.push(task);
    if (open.length >= BOOKING_SOURCES_LIMIT) break;
  }
  const result: Record<string, TaskBookingSource> = {};
  if (!open.length) return result;
  const imported = await importedVisitsByPhone(db, today);
  const dates = await requestedVisitDates(db, open.filter(task => withRecord.has(String(task.id))).map(task => task.id));
  const byPhone = new Map<string, TaskBookingSource>();
  for (const task of open) {
    const phone = task.customerPhone ? normalizePhone(task.customerPhone) : null;
    if (!phone) { result[String(task.id)] = { source: "unknown", launch27BookingIds: [] }; continue; }
    // Keyed by phone and requested appointment: the same customer can ask about a LeadFlow and a Launch27 appointment.
    const date = dates.get(task.id) ?? null, key = `${phone}|${date ?? ""}`;
    let source = byPhone.get(key);
    if (!source) {
      source = await phoneBookingSource(db, phone, imported.get(phone.replace(/\D/g, "").slice(-10)) ?? [], today, date);
      byPhone.set(key, source);
    }
    result[String(task.id)] = source;
  }
  return result;
}

/** Upcoming native visits for a task's customer (staff "Set up booking change" choices). */
export async function taskUpcomingVisits(db: Db, taskId: number): Promise<BookingActionVisit[]> {
  const task = await readTask(db, taskId);
  const phone = canChangeBookings(task) ? normalizePhone(task.customerPhone) : null;
  return phone ? upcomingVisits(db, phone, undefined, { includeContinuations: true }) : [];
}

interface AssessmentResult { assessment: BookingActionAssessment; resolved: Resolved | null; newTime: string | null;
  visitChange?: { plan: VisitChangePlan | null; team: { id: number; name: string } | null } }
export async function assessBookingAction(q: Q, task: CustomerTask, request: BookingActionRequest,
  options: { forUpdate?: boolean; now?: Date } = {}): Promise<AssessmentResult> {
  const now = options.now ?? new Date(), today = getEasternBusinessDate(now);
  const manual: string[] = [], warnings: string[] = [];
  const phaseA = isVisitChangeType(request.type);
  let visitChange: AssessmentResult["visitChange"], change: BookingActionAssessment["change"], teamRecipient: TeamRecipient | undefined;
  let shortGap: BookingActionAssessment["shortGap"];
  let bookAgain: BookingActionAssessment["bookAgain"];
  const done = (resolved: Resolved | null, newTime: string | null = null, paymentStatus: string | null = null): AssessmentResult => ({
    assessment: { executable: manual.length === 0, manualReasons: manual, warnings,
      visit: resolved ? visitOf(resolved.booking, resolved.job) : null, paymentStatus,
      effectiveNewTime: newTime, requiresAvailabilityConfirmation: request.type === "reschedule_visit" || request.type === "reassign_team",
      ...(change ? { change } : {}), ...(teamRecipient ? { teamRecipient } : {}), ...(shortGap !== undefined ? { shortGap } : {}), ...(bookAgain ? { bookAgain } : {}) },
    resolved, newTime, ...(visitChange ? { visitChange } : {}) });
  if (!CLAUDE_BOOKING_ACTIONS_ENABLED) manual.push("Booking changes are switched off. Handle this task manually.");
  if (!canChangeBookings(task)) { manual.push("Booking changes are available on SMS tasks only."); return done(null); }
  if (task.status === "done") manual.push("This task is already done.");
  const phone = normalizePhone(task.customerPhone);
  if (!phone) { manual.push("This task has no usable customer phone number."); return done(null); }
  // Book again by text (owner, 2026-12-01): a new booking copied from the customer's latest one (its own checks).
  if (request.type === "book_again") {
    const checked = await assessBookAgain(q as Db, phone, request, now);
    manual.push(...checked.manual); warnings.push(...checked.warnings); bookAgain = checked.plan?.preview;
    if (!checked.plan && !manual.length) manual.push("The booking to copy could not be prepared.");
    return done(null);
  }
  // Reschedule (owner, 2026-11-30) works on any upcoming appointment, like the Phase A changes.
  const { bookings: bookingRows, jobs } = await customerRecords(q, phone, options.forUpdate === true, phaseA || request.type === "reschedule_visit");
  if (!bookingRows.length) { manual.push("No LeadFlow booking was found for this customer's phone number."); return done(null); }
  const byId = new Map(bookingRows.map(row => [row.id, row]));
  const candidates = request.jobId !== null ? jobs.filter(job => job.id === request.jobId)
    : jobs.filter(job => job.jobDate === request.visitDate && jobActive(job));
  if (candidates.length === 0) {
    const unscheduled = bookingRows.find(row => row.requestedLocalDate === request.visitDate && !bookingClosed(row)
      && !jobs.some(job => job.bookingId === row.id));
    manual.push(unscheduled
      ? unscheduled.status === "pending_payment" ? "This booking isn't on the schedule yet: the customer hasn't finished the payment step. Handle it manually."
        : "This booking isn't on the schedule yet. Handle it manually."
      : `No native booking visit was found on ${formatBookingDate(request.visitDate)} for this customer. Choose the visit, or handle it manually.`);
    return done(null);
  }
  if (candidates.length > 1) { manual.push("More than one visit matches that date. Choose the exact visit."); return done(null); }
  const job = candidates[0], booking = byId.get(job.bookingId!)!;
  const previousTime = operationalBookingLocalTime(job.serviceDateTime, booking.requestedTimeZone || TIME_ZONE);
  const arrivalWindow = windowOf(booking);
  const resolved: Resolved | null = previousTime ? { booking, job, canonicalVisit: job.jobDate === booking.requestedLocalDate, previousTime, arrivalWindow } : null;
  if (!jobActive(job)) manual.push(`That visit is already ${job.bookingStatus}.`);
  if (bookingClosed(booking)) manual.push(`The booking is ${booking.status}.`);
  if (job.jobDate < today) manual.push("That visit is in the past.");
  if (!previousTime) manual.push("The visit's current time is unavailable.");
  // The team being on the way or already working no longer stops a change (owner, 2026-12-05: "I never asked for this
  // requirement"; customer instructions sent while the team is on the way must reach the team).
  // A visit time that differs from the booking's arrival window no longer stops a change (owner, 2026-12-01).
  const late = isCustomerPortalRescheduleWithin24Hours({ scheduledAt: job.serviceDateTime, scheduledDate: job.jobDate, now });
  if (phaseA) {
    visitChange = await assessVisitChange(q, request, booking, job, jobs, previousTime, today, late, options.forUpdate === true, manual, warnings);
    const plan = visitChange.plan;
    change = { scope: plan?.scope ?? request.scope ?? "visit", recurring: plan?.recurring ?? false, laterVisitCount: plan ? plan.changed.length - 1 : 0,
      nextVisit: plan?.continuation ? { date: plan.continuation.date, time: plan.continuation.time } : null, team: visitChange.team, currentTeamName: job.teamName };
    // Team text only for a cleaning today (owner, 2026-12-02); otherwise the instructions are saved for the portal.
    if (request.type === "update_instructions") {
      if (job.teamId && job.jobDate !== today) warnings.push(TEAM_TEXT_NOT_TODAY_NOTE);
      else teamRecipient = publicRecipient(await teamRecipientFor(q, job));
    }
    return done(resolved, null, booking.paymentStatus);
  }
  if (request.type === "reschedule_visit") {
    let newTime: string | null = null;
    if (!request.newDate) manual.push("Choose the new date.");
    else if (request.newDate < today) manual.push("The new date is in the past.");
    // A different time than the arrival window is done (owner, 2026-12-01): the cleaning moves to exactly that time. The
    // window is kept when the customer gives no time or the window's own start time.
    const windowInEffect = arrivalWindow !== null && previousTime === arrivalWindow.start;
    if (arrivalWindow && windowInEffect && (!request.newTime || request.newTime === arrivalWindow.start)) {
      newTime = arrivalWindow.start;
      warnings.push(`Keeps the booking's ${arrivalWindow.label} arrival window (${formatArrivalWindow(arrivalWindow)}).`);
    } else {
      newTime = request.newTime ?? previousTime;
      if (!request.newTime && previousTime) warnings.push(`The customer didn't state a time. Keeping ${formatBookingTime(previousTime)}.`);
      if (arrivalWindow && windowInEffect && request.newTime)
        warnings.push(`The customer asked for ${formatBookingTime(request.newTime)}: the cleaning moves to exactly that time instead of the ${arrivalWindow.label} arrival window (${formatArrivalWindow(arrivalWindow)}).`);
    }
    if (!newTime) manual.push("Choose the new time.");
    if (request.newDate && newTime && request.newDate === job.jobDate && newTime === previousTime) manual.push("The visit is already on that date and time.");
    if (request.newDate && newTime) {
      try { businessLocalDateTimeToUtcMs(request.newDate, newTime, booking.requestedTimeZone || TIME_ZONE); }
      catch { manual.push("The new date and time are not a valid local time."); }
    }
    // This appointment only, or the recurring schedule from this appointment on (owner, 2026-11-30). Never the whole series
    // unless the request says so.
    const scope = rescheduleScopeOf(request);
    const recurringBooking = booking.recurrence !== "one-time" && isRecurringBookingFrequency(job.frequency);
    if (scope === "future" && !recurringBooking) manual.push("This is a one-time booking: there is no recurring schedule to change.");
    const own = jobs.filter(row => row.bookingId === booking.id);
    const moving = scope === "future" ? own.filter(row => jobActive(row) && row.jobDate >= job.jobDate) : [job];
    const movingIds = new Set(moving.map(row => row.id));
    change = { scope, recurring: recurringBooking, laterVisitCount: Math.max(0, moving.length - 1), nextVisit: null, team: null, currentTeamName: job.teamName };
    // Short gap: a clarification threshold, not a restriction. The customer is asked first; once they confirm, it goes ahead.
    const limit = recurringBooking ? SHORT_GAP_DAYS[booking.recurrence] : undefined;
    if (limit && request.newDate) {
      shortGap = null;
      for (const row of own) {
        const status = row.bookingStatus.trim().toLowerCase();
        if (movingIds.has(row.id) || ["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(status)) continue;
        const days = Math.abs(dayGap(row.jobDate, request.newDate));
        if (days < limit && (!shortGap || days < shortGap.days)) shortGap = { date: row.jobDate, days, limitDays: limit };
      }
      if (shortGap && !request.shortGapConfirmed) warnings.push(`Short gap: the new date is ${shortGap.days} day${shortGap.days === 1 ? "" : "s"} from the cleaning on ${formatBookingDate(shortGap.date)}. Ask the customer whether to keep it or adjust the schedule.`);
    }
    if (late) warnings.push("Within 24 hours of the visit: the $70 late-reschedule fee may apply. Staff decide; nothing is charged.");
    warnings.push("LeadFlow can't check team availability. Confirm it before executing.");
    return done(resolved, newTime, booking.paymentStatus);
  }
  // Cancel: one-time bookings (the visit is the whole booking). Money on the booking no longer stops it (owner,
  // 2026-12-01): the booking is cancelled and the money is left exactly as it is, noted for staff.
  if (booking.recurrence !== "one-time") manual.push("Cancelling one visit of a recurring booking isn't supported yet. Handle it manually.");
  if (jobs.some(other => other.bookingId === booking.id && other.id !== job.id && jobActive(other))) manual.push("This booking has more than one active visit. Handle it manually.");
  if (!PAYMENT_SAFE_FOR_CANCEL.has(booking.paymentStatus)) warnings.push(`Money on this booking: payment status is "${booking.paymentStatus}". Nothing is refunded, released or charged: staff decide what to do with it.`);
  const [profile] = await q.select({ id: bookingPaymentProfiles.id }).from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1);
  if (profile) {
    const holds = await q.select({ id: paymentAuthorizations.id }).from(paymentAuthorizations)
      .where(and(eq(paymentAuthorizations.bookingPaymentProfileId, profile.id), inArray(paymentAuthorizations.status, ACTIVE_HOLD))).limit(1);
    if (holds.length) warnings.push("Money on this booking: the card is pre-authorized (a card hold exists). Nothing is refunded, released or charged: staff decide what to do with it.");
  }
  const cashApp = await q.select({ status: bookingCashAppPayments.status }).from(bookingCashAppPayments).where(eq(bookingCashAppPayments.bookingId, booking.id));
  if (cashApp.some(row => !INACTIVE_CASH_APP.has(row.status.toLowerCase()))) warnings.push("Money on this booking: a Cash App payment exists. Nothing is refunded, released or charged: staff decide what to do with it.");
  if (late) warnings.push("Within 24 hours of the visit: any late-cancellation fee is a staff decision. Nothing is charged.");
  return done(resolved, null, booking.paymentStatus);
}

/** Phase A checks for skip / instructions / team (the visit itself was already checked above). Read-only. */
async function assessVisitChange(q: Q, request: BookingActionRequest, booking: BookingRow, job: JobRow, jobs: JobRow[], previousTime: string | null,
  today: string, late: boolean, forUpdate: boolean, manual: string[], warnings: string[]): Promise<NonNullable<AssessmentResult["visitChange"]>> {
  const kind = request.type as VisitChangeKind;
  let team: { id: number; name: string } | null = null;
  if (kind === "reassign_team") {
    if (!request.teamId) manual.push(request.teamName ? `The customer asked for "${request.teamName}". Choose the new team.` : "Choose the new team.");
    else {
      const [row] = await q.select({ id: schedulingTeams.id, name: schedulingTeams.name }).from(schedulingTeams)
        .where(and(eq(schedulingTeams.id, request.teamId), eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0))).limit(1);
      if (!row) manual.push("That team is not active. Choose another team.");
      else { team = row; if (job.teamId === row.id) manual.push(`That visit is already assigned to ${row.name}.`); }
    }
    warnings.push("LeadFlow can't check the new team's schedule. Make sure the team is available before approving.");
  }
  if (kind === "update_instructions") {
    const text = request.instructions?.trim();
    if (!text) manual.push("Enter the new cleaning instructions.");
    else if (!request.extras?.length && (job.customerNotes ?? "").includes(text)) manual.push("The visit's instructions already include this text.");
    if (request.extras?.length) await assessExtras(q, request.extras, request.scope ?? "visit", booking, job, manual, warnings);
  }
  if (kind === "skip_visit") {
    if (booking.recurrence === "one-time" || !isRecurringBookingFrequency(job.frequency)) manual.push("Skipping is for recurring bookings. Use Cancel for a one-time booking, or handle it manually.");
    // The first appointment too (owner, 2026-12-01): the same step as staff's "Cancel this appointment only", so the rest of
    // the schedule, its dates, prices and teams stay as they are.
    // Money on the booking no longer stops it (owner, 2026-12-01), as for Cancel: left as it is and noted for staff.
    if (booking.paymentStatus === "authorized" || booking.paymentStatus === "pending_card") warnings.push(`Money on this booking: payment status is "${booking.paymentStatus}". Nothing is refunded, released or charged: staff decide what to do with it.`);
    const [profile] = await q.select({ id: bookingPaymentProfiles.id }).from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1);
    if (profile) {
      const holds = await q.select({ id: paymentAuthorizations.id }).from(paymentAuthorizations)
        .where(and(eq(paymentAuthorizations.bookingPaymentProfileId, profile.id), inArray(paymentAuthorizations.status, ACTIVE_HOLD))).limit(1);
      if (holds.length) warnings.push("Money on this booking: the card is pre-authorized (a card hold exists). Nothing is refunded, released or charged: staff decide what to do with it.");
    }
    const cashApp = await q.select({ status: bookingCashAppPayments.status }).from(bookingCashAppPayments).where(eq(bookingCashAppPayments.bookingId, booking.id));
    if (cashApp.some(row => PENDING_CASH_APP.has(row.status.toLowerCase()))) warnings.push("Money on this booking: a Cash App payment is in progress. Nothing is refunded, released or charged: staff decide what to do with it.");
    warnings.push("Nothing is charged or refunded. The skipped visit is simply not done.");
    if (late) warnings.push("Within 24 hours of the visit: any late-cancellation fee is a staff decision. Nothing is charged.");
  }
  const plan = previousTime ? await planVisitChange(q, { kind, scope: request.scope ?? "visit", booking, job, bookingJobs: jobs.filter(row => row.bookingId === booking.id),
    today, previousTime, timeZone: booking.requestedTimeZone || TIME_ZONE, instructions: request.instructions?.trim() ?? null, team, forUpdate }) : null;
  if (plan) { manual.push(...plan.manual); warnings.push(...plan.warnings); if (plan.scheduleNotice) warnings.push(plan.scheduleNotice); }
  return { plan, team };
}

// ───────────────────────── staff: set up / edit / view ─────────────────────────
export async function setupBookingAction(db: Db, taskId: number, input: { request: BookingActionRequest; itemId: string | null }, actor: TaskActor): Promise<BookingActionRecord> {
  const request = bookingActionRequestSchema.parse(normalizeRequest(input.request));
  return db.transaction(async tx => {
    const task = await lockTask(tx, taskId);
    if (!canChangeBookings(task)) fail("PRECONDITION_FAILED", "Booking changes are available on SMS tasks only.");
    if (task.status === "done") fail("PRECONDITION_FAILED", "This task is already done.");
    if (input.itemId !== null && !task.items.some(item => item.id === input.itemId)) fail("NOT_FOUND", "Checklist item not found.");
    if (await lockRecord(tx, taskId)) fail("CONFLICT", "This task already has a booking change. Refresh it.");
    const record: BookingActionRecord = { version: 1, taskId, source: "staff", itemId: input.itemId ?? (task.items.length === 1 ? task.items[0].id : null),
      request, revision: 1, status: "proposed", execution: null, verification: null, confirmation: null,
      history: [{ action: "set_up", actor, at: Date.now(), note: summary(request) }] };
    await insertRecord(tx, record);
    return record;
  });
}
/** Dismiss a booking change that has not been executed. The task stays open for manual handling; nothing else changes.
 * The record and its history are kept (archive key), so the dismissal stays on record. */
export async function dismissBookingAction(db: Db, taskId: number, input: { revision: number }, actor: TaskActor): Promise<{ dismissed: true }> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found. Refresh the task.");
    const { rowId, record } = current;
    if (record.status !== "proposed") fail("CONFLICT", "This booking change was already executed. It can't be dismissed.");
    if (record.revision !== input.revision) fail("CONFLICT", "This booking change was edited by someone else. Refresh it.");
    const at = Date.now();
    const next = bookingActionRecordSchema.parse({ ...record, history: [...record.history, { action: "dismissed", actor, at, note: null }] });
    const changed = affected(await tx.execute(sql`UPDATE ops_chat_messages SET metadata = ${JSON.stringify(next)}, activeDedupKey = ${dismissedBookingActionKey(taskId, at)},
      cardStatus = 'dismissed', lastActivityAt = ${at} WHERE id = ${rowId} AND activeDedupKey = ${bookingActionKey(taskId)} AND channel = ${BOOKING_ACTION_CHANNEL}`));
    if (changed !== 1) fail("CONFLICT", "The booking change could not be dismissed. Refresh the task.");
    return { dismissed: true as const };
  });
}
export async function editBookingAction(db: Db, taskId: number, input: { revision: number; request: BookingActionRequest }, actor: TaskActor): Promise<BookingActionRecord> {
  const request = bookingActionRequestSchema.parse(normalizeRequest(input.request));
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    if (record.status !== "proposed") fail("CONFLICT", "This booking change was already executed. It can't be edited.");
    if (record.revision !== input.revision) fail("CONFLICT", "This booking change was edited by someone else. Refresh it.");
    const next: BookingActionRecord = { ...record, request, revision: record.revision + 1,
      history: [...record.history, { action: "edited", actor, at: Date.now(), note: summary(request) }] };
    await saveRecord(tx, rowId, next);
    return next;
  });
}
function normalizeRequest(request: BookingActionRequest): BookingActionRequest {
  const base = { type: request.type, visitDate: request.visitDate, jobId: request.jobId, newDate: request.newDate, newTime: request.newTime, evidenceQuote: request.evidenceQuote };
  if (request.type === "book_again") return { ...base, jobId: null, newDate: null };
  if (request.type === "reschedule_visit") return { ...base, ...(request.scope === "future" ? { scope: "future" as const } : {}),
    ...(request.shortGapConfirmed === true ? { shortGapConfirmed: true } : {}) };
  if (!isVisitChangeType(request.type)) return request.type === "cancel_visit" ? { ...base, newDate: null, newTime: null } : base;
  return { ...base, newDate: null, newTime: null, scope: request.type === "skip_visit" ? "visit" : request.scope ?? "visit",
    instructions: request.type === "update_instructions" ? request.instructions?.trim() || null : null,
    teamId: request.type === "reassign_team" ? request.teamId ?? null : null,
    teamName: request.type === "reassign_team" ? request.teamName?.trim() || null : null,
    ...(request.type === "update_instructions" && request.teamTranslations ? { teamTranslations: request.teamTranslations } : {}),
    ...(request.type === "update_instructions" && request.teamMessage ? { teamMessage: request.teamMessage } : {}),
    ...(request.type === "update_instructions" && request.extras?.length ? { extras: request.extras } : {}) };
}
function summary(request: BookingActionRequest): string {
  const visit = `visit ${request.visitDate}${request.jobId ? ` (visit #${request.jobId})` : ""}`;
  const scope = request.scope === "future" ? "this and later visits" : "this visit only";
  if (request.type === "book_again") return `Book again (one-time) on ${request.visitDate}${request.newTime ? ` at ${request.newTime}` : " (same time as before)"}`;
  if (request.type === "skip_visit") return `Skip ${visit}`;
  if (request.type === "update_instructions") return `Add cleaning instructions to ${visit} (${scope})`;
  if (request.type === "reassign_team") return `Reassign the team for ${visit} to ${request.teamName ?? (request.teamId ? `team #${request.teamId}` : "?")} (${scope})`;
  return request.type === "cancel_visit" ? `Cancel ${visit}` : `Reschedule ${visit} to ${request.newDate ?? "?"} ${request.newTime ?? "(current time)"}${rescheduleScopeOf(request) === "future" ? " (this and later visits: the recurring schedule)" : ""}`;
}

/** Which tasks have a booking-change record, with a short fingerprint of each record (it changes on every write): ONE
 * indexed query for the whole task list. Task cards without a booking change make no request of their own, and a card
 * reloads its details only when its own record changed. Newest first; bounded so it stays small as records accumulate. */
export const BOOKING_ACTION_VERSIONS_LIMIT = 1000;
/** Read-only: this task's dismissed booking changes (archived records), so Activity history keeps the dismissal. */
export async function dismissedBookingActions(q: Q, taskId: number): Promise<BookingActionRecord[]> {
  const rows = rowsOf(await q.execute(sql`SELECT metadata FROM ops_chat_messages WHERE activeDedupKey LIKE ${`${bookingActionKey(taskId)}:dismissed:%`}
    AND channel = ${BOOKING_ACTION_CHANNEL} AND quickAction = ${BOOKING_ACTION_QUICK_ACTION} ORDER BY id LIMIT 20`));
  return rows.map(row => bookingActionRecordSchema.safeParse(decode(row.metadata)))
    .flatMap(parsed => parsed.success && parsed.data.taskId === taskId ? [parsed.data] : []);
}
export async function bookingActionVersions(db: Db): Promise<Record<string, string>> {
  const rows = rowsOf(await db.execute(sql`SELECT activeDedupKey, LEFT(SHA1(metadata), 16) AS version FROM ops_chat_messages
    WHERE channel = ${BOOKING_ACTION_CHANNEL} AND quickAction = ${BOOKING_ACTION_QUICK_ACTION} ORDER BY id DESC LIMIT ${BOOKING_ACTION_VERSIONS_LIMIT}`));
  const prefix = bookingActionKey(0).slice(0, -1);
  const versions: Record<string, string> = {};
  for (const row of rows) {
    const key = String(row.activeDedupKey ?? "");
    const id = key.startsWith(prefix) ? Number(key.slice(prefix.length)) : NaN;
    if (Number.isSafeInteger(id) && id > 0 && !(String(id) in versions)) versions[String(id)] = String(row.version ?? "");
  }
  return versions;
}
export async function getBookingActionView(db: Db, taskId: number): Promise<BookingActionView | null> {
  const found = await readRecord(db, taskId);
  if (!found) return null;
  const task = await readTask(db, taskId);
  const phone = normalizePhone(task.customerPhone);
  const assessment = found.record.status === "proposed" ? (await assessBookingAction(db, task, found.record.request)).assessment : null;
  return { enabled: CLAUDE_BOOKING_ACTIONS_ENABLED, record: withStaleSending(found.record), assessment,
    // The card's appointment choices (read-only; the same list as a staff set-up, so no extra request per card).
    visits: phone && found.record.status === "proposed" ? await upcomingVisits(db, phone, undefined, { includeContinuations: true }) : [] };
}
/** A confirmation left "sending" (browser closed mid-send) is shown as uncertain: never offered for a blind resend. */
function withStaleSending(record: BookingActionRecord, now = Date.now()): BookingActionRecord {
  const notice = record.teamNotice;
  if (notice?.status === "sending" && (notice.at ?? 0) <= now - SENDING_STALE_MS) record = { ...record, teamNotice: { ...notice, status: "uncertain" } };
  if (record.confirmation?.status !== "sending" || (record.confirmation.at ?? 0) > now - SENDING_STALE_MS) return record;
  return { ...record, confirmation: { ...record.confirmation, status: "uncertain" } };
}

// ───────────────────────── execute (exactly once) ─────────────────────────
/** One transaction: lock the action record, lock the task, re-assess with booking/visit rows locked, run the
 * existing booking function with the same transaction, and save "executed". A failure anywhere rolls back all of it.
 * A repeated click, retry or call after a restart finds "executed" (committed) and changes nothing. */
export async function executeBookingAction(db: Db, taskId: number,
  input: { revision: number; jobId: number; availabilityConfirmed: boolean; teamNotice?: { cleanerProfileId: number | null; text: string | null } }, actor: TaskActor,
  options: { now?: Date; updateCanonicalBookingDetails?: UpdateCanonical; claimTask?: boolean } = {}): Promise<{ record: BookingActionRecord; executedNow: boolean }> {
  const now = options.now ?? new Date();
  if ((await readRecord(db, taskId))?.record.request.type === "book_again") return executeBookAgain(db, taskId, input, actor, { now, claimTask: options.claimTask });
  let result: { record: BookingActionRecord; executedNow: boolean };
  try {
    result = await db.transaction(async tx => {
      const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
      const { rowId, record } = current;
      if (record.status !== "proposed") return { record, executedNow: false };
      if (record.revision !== input.revision) fail("CONFLICT", "This booking change was edited. Refresh and review it before executing.");
      const task = await lockTask(tx, taskId);
      const { assessment, resolved, newTime, visitChange } = await assessBookingAction(tx, task, record.request, { forUpdate: true, now });
      if (!assessment.executable || !resolved) fail("PRECONDITION_FAILED", assessment.manualReasons.join(" ") || "This booking change can't be executed.");
      const { booking, job, canonicalVisit, previousTime, arrivalWindow } = resolved!;
      if (job.id !== input.jobId) fail("CONFLICT", "The visit for this booking change has changed. Refresh and review it.");
      const reschedule = record.request.type === "reschedule_visit";
      if ((reschedule || record.request.type === "reassign_team") && !input.availabilityConfirmed) fail("PRECONDITION_FAILED", "Confirm team availability before executing.");
      // Team notice: the team and the exact message staff saw are resolved and compared again, before anything changes.
      const teamNotice = record.request.type === "update_instructions" ? await approvedTeamNotice(tx, record.request, task, job, previousTime, input.teamNotice, actor, now) : null;
      const phaseA = isVisitChangeType(record.request.type);
      let change: NonNullable<BookingActionRecord["execution"]>["change"];
      let series: NonNullable<BookingActionRecord["execution"]>["series"];
      if (reschedule) {
        const newDate = record.request.newDate!, time = newTime!;
        // The CRM's own two choices (owner, 2026-11-30): "Move only this visit", or "Shift subsequent visits" for a permanent
        // change to the recurring schedule (this appointment and every later upcoming one; history is never touched).
        const mode = rescheduleScopeOf(record.request) === "future" ? "subsequent" as const : "visit" as const;
        if (mode === "subsequent") {
          const days = bookingDateShiftDays(job.jobDate, newDate);
          const own = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id));
          const moved = own.filter(row => jobActive(row) && row.jobDate >= job.jobDate).sort((a, b) => a.jobDate.localeCompare(b.jobDate))
            .map(row => ({ jobId: row.id, date: row.id === job.id ? newDate : shiftBookingDate(row.jobDate, days), time }));
          const [current] = await tx.select().from(bookingSeries).where(eq(bookingSeries.bookingId, booking.id)).limit(1).for("update");
          series = { recurrence: booking.recurrence, moved, anchorDate: shiftBookingDate(current?.anchorLocalDate ?? booking.requestedLocalDate, days), anchorTime: time };
        }
        if (canonicalVisit) {
          const update = options.updateCanonicalBookingDetails ?? (await import("../bookingsRouter")).updateCanonicalBookingDetails;
          await update(tx, { bookingId: booking.id, requestedLocalDate: newDate, requestedLocalTime: time, rescheduleMode: mode });
        } else {
          await rescheduleOperationalBooking(tx, { jobId: job.id, previousLocalDate: job.jobDate, previousLocalTime: previousTime,
            requestedLocalDate: newDate, requestedLocalTime: time, requestedTimeZone: booking.requestedTimeZone || TIME_ZONE, mode });
          // The recurring schedule itself follows, exactly as the CRM's "Shift subsequent visits" from the booking's own
          // date does: its anchor moves by the same number of days and takes the new time (frequency and prices unchanged).
          if (series) await tx.update(bookingSeries).set({ anchorLocalDate: series.anchorDate, anchorLocalTime: series.anchorTime, updatedAt: now })
            .where(eq(bookingSeries.bookingId, booking.id));
        }
      } else if (phaseA) {
        const plan = visitChange?.plan ?? fail("PRECONDITION_FAILED", "This booking change can't be executed.");
        // Fingerprint of everything that must stay unchanged, taken with the rows locked, before any write.
        let fingerprint = await protectedFingerprint(tx, booking.id, plan.protectedIds);
        const instructions = record.request.type === "update_instructions" ? record.request.instructions!.trim() : null;
        const extrasRequest = record.request.type === "update_instructions" && record.request.extras?.length ? record.request.extras : null;
        const protectedBefore = extrasRequest ? await protectedRows(tx, plan.protectedIds) : null;
        const applied = await applyVisitChange(tx, plan, { booking, instructions, team: visitChange!.team,
          actorAgentId: /^[1-9]\d*$/.test(actor.id) ? Number(actor.id) : null, now });
        // Extras (owner, 2026-12-01): the cleaning's price changes with the same staff functions (Booking CRM extras edit for
        // a one-time booking, Edit price otherwise). Everything that must not change is checked, then fingerprinted again.
        const extrasChange = extrasRequest ? await applyExtrasChange(tx, { booking, job, items: extrasRequest, scope: plan.scope, actor,
          updateDetails: options.updateCanonicalBookingDetails }) : undefined;
        if (extrasRequest) {
          if (JSON.stringify(await protectedRows(tx, plan.protectedIds)) !== JSON.stringify(protectedBefore)) fail("CONFLICT", "Another cleaning changed while the extras were being saved. Review the booking.");
          fingerprint = await protectedFingerprint(tx, booking.id, plan.protectedIds);
        }
        change = { kind: plan.kind, scope: plan.scope, wholeBooking: plan.wholeBooking, changedJobIds: plan.changed.map(row => row.id),
          instructions, team: visitChange!.team, original: { teamId: job.teamId, teamName: job.teamName, notesSha: notesSha(job.customerNotes) },
          continuation: plan.continuation && applied.continuationJobId ? { jobId: applied.continuationJobId, date: plan.continuation.date,
            time: plan.continuation.time, created: applied.continuationCreated } : null,
          protectedJobIds: plan.protectedIds, protectedFingerprint: fingerprint, ...(extrasChange ? { extras: extrasChange } : {}) };
      } else {
        const cancelled = await cancelCanonicalBookingInTransaction(tx, booking.id, now);
        if (!cancelled) fail("NOT_FOUND", "Booking not found.");
      }
      const at = now.getTime();
      const next: BookingActionRecord = { ...record, status: "executed",
        execution: { by: actor, at, bookingId: booking.id, jobId: job.id, publicBookingNumber: booking.publicBookingNumber, canonicalVisit,
          previous: { date: job.jobDate, time: previousTime },
          expected: reschedule ? { date: record.request.newDate!, time: newTime!, arrivalWindow: arrivalWindow && newTime === arrivalWindow.start ? { start: arrivalWindow.start, end: arrivalWindow.end, label: arrivalWindow.label } : null, cancelled: false }
            : phaseA ? { date: job.jobDate, time: previousTime, cancelled: false,
              arrivalWindow: arrivalWindow && previousTime === arrivalWindow.start ? { start: arrivalWindow.start, end: arrivalWindow.end, label: arrivalWindow.label } : null }
            : { date: null, time: null, arrivalWindow: null, cancelled: true },
          availabilityConfirmed: reschedule || record.request.type === "reassign_team" ? input.availabilityConfirmed : false,
          lateRescheduleWarning: assessment.warnings.some(warning => warning.startsWith("Within 24 hours")),
          ...(change ? { change } : {}), ...(series ? { series } : {}) },
        ...(teamNotice ? { teamNotice } : {}),
        history: [...record.history, { action: "executed", actor, at, note: reschedule
          ? `Moved booking ${booking.publicBookingNumber} visit ${job.jobDate} ${previousTime} → ${record.request.newDate} ${newTime}${series ? ` and the recurring schedule (${series.moved.length} appointment(s) moved; later visits follow the new schedule)` : " (this visit only)"}`
          : change ? visitChangeNote(booking.publicBookingNumber, job, change)
          : `Cancelled one-time booking ${booking.publicBookingNumber} (visit ${job.jobDate})` },
          ...(teamNotice?.status === "not_sent" ? [{ action: "team_notice_not_sent" as const, actor, at, note: teamNotice.error }] : [])] };
      // LeadFlow AI never claims a task: anything it leaves open stays unclaimed in the staff queue.
      if (task.status === "unclaimed" && options.claimTask !== false) {
        task.owner = actor; task.status = "claimed"; task.claimedAt = at;
        task.activity.push({ action: "claimed", actor, at, note: "Claimed to execute the booking change." });
        await persistence().saveTask(tx, task);
      }
      await saveRecord(tx, rowId, next);
      return { record: next, executedNow: true };
    });
  } catch (error) {
    await recordFailure(db, taskId, actor, error);
    throw error;
  }
  if (result.executedNow) {
    try { (await import("../cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    // Release 2: the visit's operations rows (reminders, ETA calls, tracker texts) follow the change straight away.
    await (await import("../nativeOperationsRefresh")).refreshNativeOperations({ visitIds: result.record.execution?.series?.moved.map(move => move.jobId) ?? [input.jobId] }, "AI booking action");
  }
  return result;
}
/** Book again: the confirmation the customer gets (the usual booking confirmation text, sent when the booking is made). */
export const BOOK_AGAIN_CONFIRMATION_NOTE = "The customer gets the usual booking confirmation text (sent when the booking was made).";
/** Book again by text (owner, 2026-12-01): checks again, makes the booking with the existing Book again step (exactly once:
 * a fixed key per task and revision), puts it on the schedule with the same team when that team is free that day, then
 * records it as executed. jobId is the booking being copied, checked against the fresh assessment. After it is recorded,
 * the usual booking confirmation goes out and the schedule views refresh. Nothing is charged or pre-authorized. */
async function executeBookAgain(db: Db, taskId: number, input: { revision: number; jobId: number }, actor: TaskActor,
  options: { now: Date; claimTask?: boolean }): Promise<{ record: BookingActionRecord; executedNow: boolean }> {
  let result: { record: BookingActionRecord; executedNow: boolean };
  let madeId: number | null = null;
  try {
    const found = await readRecord(db, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    if (found.record.status !== "proposed") return { record: found.record, executedNow: false };
    if (found.record.revision !== input.revision) fail("CONFLICT", "This booking change was edited. Refresh and review it before executing.");
    const task = await readTask(db, taskId);
    if (task.status === "done") fail("PRECONDITION_FAILED", "This task is already done.");
    const { manual, plan } = await assessBookAgain(db, task.customerPhone, found.record.request, options.now);
    if (manual.length || !plan) fail("PRECONDITION_FAILED", manual.join(" ") || "This booking can't be made.");
    if (plan!.source.bookingId !== input.jobId) fail("CONFLICT", "The booking to copy has changed. Refresh and review it.");
    const made = await makeBookAgain(db, plan!, bookAgainKey(taskId, found.record.revision), actor);
    madeId = made.bookingId;
    if (!made.visit) fail("CONFLICT", `Booked as ${made.publicBookingNumber}, but it could not be put on the schedule. Check it in the Booking CRM.`);
    result = await db.transaction(async tx => {
      const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
      const { rowId, record } = current;
      if (record.status !== "proposed") return { record, executedNow: false };
      const lockedTask = await lockTask(tx, taskId);
      const at = options.now.getTime(), preview = plan!.preview;
      const next: BookingActionRecord = { ...record, status: "executed",
        execution: { by: actor, at, bookingId: made.bookingId, jobId: made.visit!.id, publicBookingNumber: made.publicBookingNumber, canonicalVisit: true,
          previous: { date: plan!.source.date, time: plan!.source.time },
          expected: { date: preview.date, time: preview.time, arrivalWindow: preview.arrivalWindow, cancelled: false },
          availabilityConfirmed: false, lateRescheduleWarning: false,
          bookAgain: { sourceBookingId: plan!.source.bookingId, sourcePublicBookingNumber: plan!.source.publicBookingNumber, priceCents: preview.priceCents,
            card: preview.card, teamName: made.teamName, teamNote: made.teamNote } },
        history: [...record.history, { action: "executed", actor, at,
          note: `Booked again: ${made.publicBookingNumber} (one-time) on ${preview.date} ${preview.time}, copied from ${plan!.source.publicBookingNumber}` }] };
      if (lockedTask.status === "unclaimed" && options.claimTask !== false) {
        lockedTask.owner = actor; lockedTask.status = "claimed"; lockedTask.claimedAt = at;
        lockedTask.activity.push({ action: "claimed", actor, at, note: "Claimed to execute the booking change." });
        await persistence().saveTask(tx, lockedTask);
      }
      await saveRecord(tx, rowId, next);
      return { record: next, executedNow: true };
    });
  } catch (error) {
    await recordFailure(db, taskId, actor, error);
    throw error;
  }
  if (result.executedNow && madeId !== null) {
    const bookingId = madeId;
    void (await import("../bookingCompletionNotifications")).sendBookingCompletionNotifications(bookingId)
      .catch(error => console.error("[ClaudeBookingAction] book again: booking confirmation failed:", error instanceof Error ? error.message : "unknown"));
    try { (await import("../cleanerPortalUpdates")).broadcastCleanerPortalJobsChanged(); } catch { /* refresh only */ }
    try { (await import("../sseBroadcast")).broadcastOpsUpdate("booking_funnel_update"); } catch { /* refresh only */ }
    await (await import("../nativeOperationsRefresh")).refreshNativeOperations({ bookingIds: [bookingId] }, "AI book again");
  }
  return result;
}
function visitChangeNote(number: string, job: JobRow, change: NonNullable<NonNullable<BookingActionRecord["execution"]>["change"]>): string {
  const scope = change.scope === "future" ? ` and ${change.changedJobIds.length - 1} later visit(s); later new visits follow automatically` : " (this visit only)";
  const next = change.continuation ? `; next visit ${change.continuation.date} ${change.continuation.created ? "created" : "kept"} (original cadence)` : "";
  if (change.kind === "skip_visit") return `Skipped booking ${number} visit ${job.jobDate}${next}`;
  if (change.kind === "update_instructions") return `Added cleaning instructions to booking ${number} visit ${job.jobDate}${scope}${next}`;
  return `Reassigned booking ${number} visit ${job.jobDate} from ${job.teamName ?? "no team"} to ${change.team!.name}${scope}${next}`;
}
type UpdateCanonical = (tx: Tx, input: { bookingId: number; requestedLocalDate: string; requestedLocalTime: string; rescheduleMode: "visit" | "subsequent" }) => Promise<unknown>;
async function recordFailure(db: Db, taskId: number, actor: TaskActor, error: unknown): Promise<void> {
  try {
    await db.transaction(async tx => {
      const current = await lockRecord(tx, taskId);
      if (!current || current.record.status !== "proposed") return;
      const message = error instanceof Error ? error.message.slice(0, 300) : "Execution failed.";
      await saveRecord(tx, current.rowId, { ...current.record,
        history: [...current.record.history, { action: "execution_failed" as const, actor, at: Date.now(), note: message }].slice(-50) });
    });
  } catch { /* the failure itself was already returned to staff; history is best effort */ }
}

// ───────────────────────── verify (repeatable; never re-executes) ─────────────────────────
interface Check { outcome: "verified" | "not_verified"; method: "instinct" | "direct_readback" | null; explanation: string }
let sharedReadDb: ReadDb | undefined;
export interface VerifyOptions { readDb?: ReadDb; now?: Date; env?: Record<string, string | undefined> }

export async function verifyBookingAction(db: Db, taskId: number, actor: TaskActor, options: VerifyOptions = {}): Promise<BookingActionRecord> {
  const found = await readRecord(db, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
  if (found.record.status === "proposed") fail("PRECONDITION_FAILED", "This booking change has not been executed.");
  if (found.record.status === "verified" || found.record.status === "closed") return found.record;
  const task = await readTask(db, taskId);
  const check = await checkStoredState(db, task, found.record, options);
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    if (record.status !== "executed" && record.status !== "verification_failed") return record;
    const at = (options.now ?? new Date()).getTime(), execution = record.execution!;
    const verification = { ...check, checkedAt: at, attempts: (record.verification?.attempts ?? 0) + 1 };
    if (check.outcome === "not_verified") {
      const next: BookingActionRecord = { ...record, status: "verification_failed", verification,
        history: [...record.history, { action: "verification_failed", actor, at, note: check.explanation.slice(0, 300) }] };
      await saveRecord(tx, rowId, next);
      return next;
    }
    const lockedTask = await lockTask(tx, taskId);
    const change = execution.change;
    // No saved name on the conversation: the name on the customer's LeadFlow booking (owner, 2026-12-01).
    const { customerName } = await (await import("./customerNameFromBooking")).withBookingName(tx, lockedTask);
    const confirmation = bookingConfirmationText({ customerName, type: record.request.type,
      ...(change?.extras ? { extras: { items: change.extras.items, afterCents: change.extras.afterCents } } : {}),
      date: execution.expected.date ?? execution.previous.date, time: execution.expected.time, arrivalWindow: execution.expected.arrivalWindow,
      ...(execution.series ? { scope: "future" as const, recurrence: execution.series.recurrence } : {}),
      ...(change ? { scope: change.scope, next: change.kind === "skip_visit" && change.continuation
        ? { date: change.continuation.date, time: change.continuation.time, arrivalWindow: execution.expected.arrivalWindow } : null } : {}) });
    const item = record.itemId ? lockedTask.items.find(candidate => candidate.id === record.itemId) : undefined;
    if (item && !item.completedBy && lockedTask.status !== "done") {
      // Existing checklist semantics: the approving staff member, noted as executed and verified by LeadFlow.
      item.completedBy = execution.by; item.completedAt = at;
      lockedTask.activity.push({ action: "item_completed", actor: execution.by, at, note: item.id });
      await persistence().saveTask(tx, lockedTask);
    }
    const verifiedEntry = { action: "verified" as const, actor, at, note: `${check.method === "instinct" ? "Instinct verifier" : "Exact re-read"}: ${check.explanation}`.slice(0, 300) };
    // Book again: the customer gets the usual booking confirmation when the booking is made, so there is no second text.
    const next: BookingActionRecord = record.request.type === "book_again"
      ? { ...record, status: "closed", verification, confirmation: { text: BOOK_AGAIN_CONFIRMATION_NOTE, status: "skipped", by: actor, at },
        history: [...record.history, verifiedEntry, { action: "confirmation_skipped", actor, at, note: BOOK_AGAIN_CONFIRMATION_NOTE },
          ...(lockedTask.status !== "done" ? [{ action: "closed" as const, actor, at, note: "Task left open for staff to mark done." }] : [])] }
      : { ...record, status: "verified", verification,
        confirmation: { text: confirmation, status: "ready", by: null, at: null },
        history: [...record.history, verifiedEntry] };
    await saveRecord(tx, rowId, next);
    return next;
  });
}

/** Several changes from one customer text (owner, 2026-12-02): this change's texts wait until the others are made, then the
 * customer confirmation and the team message name each cleaning's FINAL date and time (a later change in the same text may
 * have moved it, e.g. "move it to the 9th and add the fridge", or "skip the 6th and move the 13th"). Only texts still waiting
 * to go out, in the automatic wording, are updated (an edited text is left as it is); nothing else changes. */
export async function refreshTextsToFinalState(db: Db, taskId: number): Promise<BookingActionRecord | null> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId);
    if (!current) return null;
    const { rowId, record } = current;
    const execution = record.execution, change = execution?.change;
    if (!execution || record.status !== "verified") return record;
    const visitNow = async (jobId: number) => {
      const [job] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
      if (!job || !jobActive(job) || !job.bookingId) return null;
      const [booking] = await tx.select().from(bookings).where(eq(bookings.id, job.bookingId)).limit(1);
      return booking ? visitOf(booking, job) : null;
    };
    const lockedTask = await lockTask(tx, taskId);
    const { customerName } = await (await import("./customerNameFromBooking")).withBookingName(tx, lockedTask);
    let next = record;
    // The customer confirmation: the same wording as at verification, with the cleaning's final date and time.
    if (record.confirmation?.status === "ready" && !execution.series && record.request.type !== "cancel_visit") {
      const confirmationFor = (visit: { date: string; time: string | null; arrivalWindow: BookingActionVisit["arrivalWindow"] } | null,
        following: { date: string; time: string | null; arrivalWindow: BookingActionVisit["arrivalWindow"] } | null) => bookingConfirmationText({ customerName, type: record.request.type,
        ...(change?.extras ? { extras: { items: change.extras.items, afterCents: change.extras.afterCents } } : {}),
        date: visit?.date ?? execution.expected.date ?? execution.previous.date, time: visit ? visit.time : execution.expected.time,
        arrivalWindow: visit ? visit.arrivalWindow : execution.expected.arrivalWindow,
        ...(change ? { scope: change.scope, next: change.kind === "skip_visit" && change.continuation
          ? following ?? { date: change.continuation.date, time: change.continuation.time, arrivalWindow: execution.expected.arrivalWindow } : null } : {}) });
      const target = record.request.type === "skip_visit" ? null : await visitNow(change?.extras?.jobId ?? execution.jobId);
      const following = change?.kind === "skip_visit" && change.continuation ? await visitNow(change.continuation.jobId) : null;
      const text = confirmationFor(target, following);
      if (record.confirmation.text === confirmationFor(null, null) && text !== record.confirmation.text) next = { ...next, confirmation: { ...record.confirmation, text } };
    }
    // The team message (instructions and extras), drafted before the change: the same template with the final date and time.
    const notice = record.teamNotice;
    if (notice?.status === "pending" && notice.text) {
      const visit = await visitNow(notice.jobId);
      const draft = (date: string, time: string | null) => teamNoticeDraft({ request: record.request, language: notice.language, customerName, date, time }).text;
      if (visit && notice.text === draft(execution.previous.date, execution.previous.time) && draft(visit.date, visit.time) !== notice.text)
        next = { ...next, teamNotice: { ...notice, text: draft(visit.date, visit.time) } };
    }
    if (next !== record) await saveRecord(tx, rowId, next);
    return next;
  });
}

/** Fresh read after commit. The Instinct verifier decides first; an exact re-read is used only when it cannot
 * decide (for example a customer with several emails). A discrepancy reported by Instinct is never overridden. */
async function checkStoredState(db: Db, task: CustomerTask, record: BookingActionRecord, options: VerifyOptions): Promise<Check> {
  // Phase A: an exact re-read of every changed visit, the next visit and everything that must not change.
  const change = record.execution?.change;
  if (change) {
    const result = await readBackVisitChange(db, record.execution!.bookingId, change);
    if (result.ok && change.extras) { // extras (owner, 2026-12-01): that cleaning's price is the new price
      const [stored] = await db.select().from(bookings).where(eq(bookings.id, record.execution!.bookingId)).limit(1);
      let price: number | null = null;
      try { price = stored ? effectiveNativeVisitAmount(stored, change.extras.date, { jobId: change.extras.jobId, firstVisit: change.extras.date === stored.requestedLocalDate }) : null; } catch { price = null; }
      if (price !== change.extras.afterCents) return { outcome: "not_verified", method: "direct_readback", explanation: `The cleaning's price is ${price === null ? "unreadable" : money(price)}, expected ${money(change.extras.afterCents)}.` };
      return { outcome: "verified", method: "direct_readback", explanation: `${result.explanation} Extras: ${extrasWords(change.extras.items)}; price ${money(change.extras.beforeCents)} → ${money(change.extras.afterCents)}.` };
    }
    return { outcome: result.ok ? "verified" : "not_verified", method: "direct_readback", explanation: result.explanation };
  }
  // A change to the recurring schedule: every moved appointment and the schedule itself are read back exactly.
  if (record.execution?.series) return seriesReadback(db, record);
  // Book again: the new booking and its appointment are read back exactly (one-time, on the date and time made).
  if (record.request.type === "book_again") {
    const direct = await directReadback(db, record);
    const [made] = await db.select({ recurrence: bookings.recurrence, status: bookings.status }).from(bookings).where(eq(bookings.id, record.execution!.bookingId)).limit(1);
    if (direct.outcome === "verified" && (made?.recurrence !== "one-time" || made.status === "cancelled"))
      return { outcome: "not_verified", method: "direct_readback", explanation: `The new booking is ${made?.status ?? "missing"} (${made?.recurrence ?? "?"}), expected an active one-time booking.` };
    return direct.outcome === "verified" ? { ...direct, explanation: `${record.execution!.publicBookingNumber} is booked for ${record.execution!.expected.date} at ${record.execution!.expected.time} (one-time).` } : direct;
  }
  let instinctNote = "";
  try {
    const result = await verifyWithInstinct(task, record, options);
    if (result.outcome === "matches_current") return { outcome: "verified", method: "instinct", explanation: "The stored booking matches the change." };
    if (result.outcome === "discrepancy") return { outcome: "not_verified", method: "instinct", explanation: result.explanation };
    instinctNote = ` (Instinct verifier could not decide: ${result.limitations.slice(0, 3).join(", ") || result.outcome})`;
  } catch (error) {
    instinctNote = ` (Instinct verifier unavailable: ${error instanceof Error ? error.message.slice(0, 80) : "error"})`;
  }
  const direct = await directReadback(db, record);
  return { ...direct, explanation: `${direct.explanation}${instinctNote}` };
}
async function verifyWithInstinct(task: CustomerTask, record: BookingActionRecord, options: VerifyOptions) {
  const execution = record.execution!;
  const installation = resolveInstinctInstallation(options.env ?? process.env);
  const scope = authorizedScopeSchema.parse({ ...installation, actor: { staffId: /^[1-9]\d*$/.test(execution.by.id) ? execution.by.id : "1", role: "admin" } });
  const nowIso = (options.now ?? new Date()).toISOString();
  const quote = record.request.evidenceQuote?.trim() || summary(record.request);
  const fingerprint = sha(["booking-action", record.taskId, record.revision]);
  const ref = { store: "conversation_sessions" as const, sourceKind: "sms" as const, sourceId: `task:${record.taskId}`, providerId: null,
    sourceRevision: `r${record.revision}`, contextFingerprint: fingerprint, sourceAccountKey: scope.sourceAccountKey,
    sessionId: task.sessionId ? String(task.sessionId) : null, threadId: null, occurredAtUtc: null, observedAtUtc: nowIso,
    timeBasis: "stored_record" as const, handlingEvidence: null };
  const identity: VerifiedIdentity = { installationScope: scope.installationScope, sourceAccountKey: scope.sourceAccountKey,
    phone: normalizePhone(task.customerPhone), email: null, sessionIds: task.sessionId ? [String(task.sessionId)] : [],
    customerPortalAccountId: null, decision: "verified", reasons: [], evidenceRefs: [ref], fingerprint: sha(["identity", task.customerPhone]), displayName: null };
  const expected = execution.expected;
  const window = expected.arrivalWindow && execution.canonicalVisit ? expected.arrivalWindow : null;
  const action: ExtractionAction = {
    id: `booking-action:${record.taskId}`, revision: `r${record.revision}`, contextId: `task:${record.taskId}`,
    action: expected.cancelled ? "cancel" : "reschedule", agreement: "requested", anchorRef: ref,
    citations: [{ ref, start: 0, end: quote.length, exactQuote: quote }],
    expected: { bookingReference: `leadflow:job:${execution.jobId}`, date: expected.cancelled ? null : expected.date, originalDate: null,
      time: expected.cancelled ? null : (window ? window.start : expected.time), timeKind: expected.cancelled ? "unspecified" : window ? "window" : "exact",
      windowEnd: window ? window.end : null, timeZone: TIME_ZONE, scope: "visit", address: null, serviceName: null, extras: null,
      extrasMode: "unspecified", teamName: null, amountCents: null, notes: null, notesDestination: "unspecified" },
    explanation: summary(record.request), confidence: 1, ambiguous: false, missingParameters: [], supersededByRef: null,
  };
  const readDb = options.readDb ?? (sharedReadDb ??= createLazyReadDb());
  const verifier = createRequestVerifier({ nativeRecords: createNativeRecordReader({ db: readDb,
    authorizeScope: candidate => candidate.installationScope === scope.installationScope && candidate.sourceAccountKey === scope.sourceAccountKey }) });
  return verifier.verify(scope, identity, action);
}
/** Recurring schedule change: each moved appointment is on its new date and time and still active; no two active
 * appointments of the booking share a day; nothing upcoming was left on the old schedule; the schedule itself (its anchor
 * date and time, and the booking's own date when that visit moved) is updated, so later visits continue on the new dates. */
async function seriesReadback(db: Db, record: BookingActionRecord): Promise<Check> {
  const execution = record.execution!, series = execution.series!;
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, execution.bookingId)).limit(1);
  const [schedule] = await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, execution.bookingId)).limit(1);
  const jobs = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, execution.bookingId));
  if (!booking) return { outcome: "not_verified", method: "direct_readback", explanation: "The booking could not be read." };
  const zone = booking.requestedTimeZone || TIME_ZONE, problems: string[] = [];
  for (const move of series.moved) {
    const row = jobs.find(job => job.id === move.jobId);
    const time = row ? operationalBookingLocalTime(row.serviceDateTime, zone) : null;
    if (!row || !jobActive(row) || row.jobDate !== move.date || time !== move.time) problems.push(`appointment #${move.jobId} is ${row ? `${row.jobDate} ${time ?? "?"} (${row.bookingStatus})` : "missing"}, expected ${move.date} ${move.time}`);
  }
  const active = jobs.filter(jobActive), first = series.moved[0].date, movedIds = new Set(series.moved.map(move => move.jobId));
  const days = active.map(job => job.jobDate);
  if (new Set(days).size !== days.length) problems.push("two active appointments are on the same day");
  const left = active.filter(job => job.jobDate >= first && !movedIds.has(job.id) && operationalBookingLocalTime(job.serviceDateTime, zone) !== series.anchorTime);
  if (left.length) problems.push(`${left.length} upcoming appointment(s) are still on the old schedule`);
  if (!schedule || schedule.frequency !== series.recurrence || schedule.anchorLocalDate !== series.anchorDate || schedule.anchorLocalTime !== series.anchorTime)
    problems.push(`the recurring schedule is ${schedule ? `${schedule.frequency} from ${schedule.anchorLocalDate} ${schedule.anchorLocalTime}` : "missing"}`);
  if (execution.canonicalVisit && (booking.requestedLocalDate !== first || booking.requestedLocalTime !== series.anchorTime))
    problems.push(`booking date/time ${booking.requestedLocalDate} ${booking.requestedLocalTime}`);
  if (booking.recurrence !== series.recurrence) problems.push(`frequency ${booking.recurrence}`);
  return problems.length
    ? { outcome: "not_verified", method: "direct_readback", explanation: `Not as expected: ${problems.slice(0, 4).join("; ")}.` }
    : { outcome: "verified", method: "direct_readback", explanation: `${series.moved.length} appointment(s) moved; the ${series.recurrence} schedule now runs from ${first} at ${series.anchorTime}.` };
}
async function directReadback(db: Db, record: BookingActionRecord): Promise<Check> {
  const execution = record.execution!, expected = execution.expected;
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, execution.bookingId)).limit(1);
  const jobs = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, execution.bookingId));
  const job = jobs.find(row => row.id === execution.jobId);
  if (!booking || !job) return { outcome: "not_verified", method: "direct_readback", explanation: "The booking or its visit could not be read." };
  if (expected.cancelled) {
    const open = jobs.filter(row => row.bookingStatus.toLowerCase() !== "cancelled");
    return booking.status === "cancelled" && open.length === 0
      ? { outcome: "verified", method: "direct_readback", explanation: "The booking and its visit are cancelled." }
      : { outcome: "not_verified", method: "direct_readback", explanation: `Booking status ${booking.status}; ${open.length} visit(s) not cancelled.` };
  }
  const time = operationalBookingLocalTime(job.serviceDateTime, booking.requestedTimeZone || TIME_ZONE);
  const problems: string[] = [];
  if (!jobActive(job)) problems.push(`visit status ${job.bookingStatus}`);
  if (job.jobDate !== expected.date) problems.push(`visit date ${job.jobDate}`);
  if (time !== expected.time) problems.push(`visit time ${time ?? "unavailable"}`);
  if (execution.canonicalVisit && (booking.requestedLocalDate !== expected.date || booking.requestedLocalTime !== expected.time))
    problems.push(`booking date/time ${booking.requestedLocalDate} ${booking.requestedLocalTime}`);
  return problems.length
    ? { outcome: "not_verified", method: "direct_readback", explanation: `Expected ${expected.date} ${expected.time}; found ${problems.join(", ")}.` }
    : { outcome: "verified", method: "direct_readback", explanation: `The visit is stored on ${expected.date} at ${expected.time}.` };
}

// ───────────────────────── confirmation (staff-approved send) and closing ─────────────────────────
/** Reserve the send: only one "sending" at a time, and never again after "sent". Returns the text to send. */
export async function beginBookingConfirmation(db: Db, taskId: number, text: string, actor: TaskActor): Promise<{ record: BookingActionRecord; text: string; sessionId: number }>;
/** LeadFlow AI after a call (owner, 2026-12-03): the caller may have no text conversation yet; the text still goes out. */
export async function beginBookingConfirmation(db: Db, taskId: number, text: string, actor: TaskActor, options: { allowNoConversation: true }): Promise<{ record: BookingActionRecord; text: string; sessionId: number | null }>;
export async function beginBookingConfirmation(db: Db, taskId: number, text: string, actor: TaskActor, options: { allowNoConversation?: boolean } = {}): Promise<{ record: BookingActionRecord; text: string; sessionId: number | null }> {
  const message = text.trim();
  if (!message || message.length > 1600) fail("PRECONDITION_FAILED", "The confirmation must be 1 to 1600 characters.");
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    if (record.status !== "verified" || record.confirmation?.status !== "ready") fail("CONFLICT", "This confirmation is not ready to send. Refresh the task.");
    const task = await lockTask(tx, taskId);
    // A text task: its own conversation. A call task: the caller's text conversation, if there is one.
    const sessionId = isCustomerCallTask(task) ? await conversationSessionFor(tx, task) : task.sessionId;
    if (!sessionId && !options.allowNoConversation) fail("PRECONDITION_FAILED", "This task has no SMS conversation.");
    const at = Date.now();
    const next: BookingActionRecord = { ...record, confirmation: { text: message, status: "sending", by: actor, at },
      history: [...record.history, { action: "confirmation_sending", actor, at, note: null }] };
    await saveRecord(tx, rowId, next);
    return { record: next, text: message, sessionId: sessionId || null };
  });
}
export type ConfirmationOutcome = "sent" | "failed" | "skipped" | "mark_sent" | "mark_not_sent";
export async function finishBookingConfirmation(db: Db, taskId: number, outcome: ConfirmationOutcome, actor: TaskActor): Promise<BookingActionRecord> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    const confirmation = record.confirmation;
    if (record.status !== "verified" || !confirmation) return record.status === "closed" ? record : fail("CONFLICT", "This confirmation is not active. Refresh the task.");
    const at = Date.now();
    if (outcome === "failed" || outcome === "mark_not_sent") {
      if (confirmation.status !== "sending") return record;
      const next: BookingActionRecord = { ...record, confirmation: { ...confirmation, status: "ready" },
        history: [...record.history, { action: "confirmation_failed", actor, at, note: outcome === "failed" ? "Send failed" : "Marked not sent" }] };
      await saveRecord(tx, rowId, next);
      return next;
    }
    if (outcome === "skipped" && confirmation.status !== "ready") fail("CONFLICT", "The confirmation is already being sent. Refresh the task.");
    if ((outcome === "sent" || outcome === "mark_sent") && confirmation.status !== "sending") fail("CONFLICT", "No confirmation send is in progress.");
    const sent = outcome !== "skipped";
    const task = await lockTask(tx, taskId);
    const history: BookingActionRecord["history"] = [...record.history, { action: sent ? "confirmation_sent" : "confirmation_skipped", actor, at,
      note: outcome === "mark_sent" ? "Marked sent after checking the conversation" : null }];
    // Owner (2026-11-29): finishing a booking change never closes the task. The task, its owner and its status are left
    // as they are; staff close it only with Mark done and its mandatory confirmation box.
    if (task.status !== "done") history.push({ action: "closed", actor, at, note: "Task left open for staff to mark done." });
    const next: BookingActionRecord = { ...record, status: "closed", confirmation: { ...confirmation, status: sent ? "sent" : "skipped", by: actor, at }, history };
    await saveRecord(tx, rowId, next);
    return next;
  });
}

// ───────────────────────── team notice (instructions only; owner-approved 2026-11-29) ─────────────────────────
// The appointment's assigned team is texted once the instructions are saved and verified. This module only resolves
// the team, checks the approved message and tracks the state; the router hands the text to the existing text-sending
// function. It is never written to the customer-visible booking messages.
type TeamContact = TeamRecipient & { phone: string | null };
/** The appointment's assigned team and its cleaner-portal contact (phone and language), read fresh. */
export async function teamRecipientFor(q: Q, job: { teamId: number | null; teamName: string | null; bookingId?: number | null }): Promise<TeamContact> {
  const base = { teamId: job.teamId ?? null, teamName: job.teamName ?? null, cleanerProfileId: null, phoneLast4: null, language: "en" as TeamLanguage, phone: null };
  if (!job.teamId) return { ...base, problem: "No team is assigned to this appointment, so no team can be texted." };
  // A LeadFlow booking's visit stores the scheduling team ID; the team's cleaner profile is keyed by that team's Launch27 team ID
  // (the same mapping the cleaner portal uses). An imported Launch27 visit already stores the Launch27 team ID.
  let profileTeamId: number | null = job.teamId;
  if (job.bookingId != null) {
    const [schedulingTeam] = await q.select({ launch27TeamId: schedulingTeams.launch27TeamId }).from(schedulingTeams).where(eq(schedulingTeams.id, job.teamId)).limit(1);
    profileTeamId = schedulingTeam?.launch27TeamId ?? null;
  }
  const [profile] = profileTeamId === null ? [] : await q.select({ id: cleanerProfiles.id, phone: cleanerProfiles.phone, language: cleanerProfiles.language }).from(cleanerProfiles)
    .where(and(eq(cleanerProfiles.launch27TeamId, profileTeamId), eq(cleanerProfiles.isActive, 1))).orderBy(asc(cleanerProfiles.id)).limit(1);
  const team = job.teamName ?? "The team";
  if (!profile) return { ...base, problem: `${team} has no cleaner portal profile, so they can't be texted.` };
  const language = teamLanguageOf(profile.language), digits = (profile.phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return { ...base, cleanerProfileId: profile.id, language, problem: `${team} has no phone number on file, so they can't be texted.` };
  return { ...base, cleanerProfileId: profile.id, language, phone: profile.phone, phoneLast4: digits.slice(-4), problem: null };
}
function publicRecipient(contact: TeamContact): TeamRecipient {
  const { phone: _phone, ...recipient } = contact;
  return recipient;
}
async function approvedTeamNotice(tx: Tx, request: BookingActionRequest, task: CustomerTask, job: JobRow, previousTime: string,
  approved: { cleanerProfileId: number | null; text: string | null } | undefined, actor: TaskActor, now: Date): Promise<TeamNotice | null> {
  // No team on the appointment yet (owner, 2026-12-01): there is nobody to text, which is not a failure. The instructions
  // are on the appointment, so the team sees them once assigned.
  if (!job.teamId) return null;
  // Not today (Eastern): no team text; the instructions are on the appointment for the team's portal (owner, 2026-12-02).
  if (job.jobDate !== getEasternBusinessDate(now)) return null;
  if (!approved) return fail("PRECONDITION_FAILED", "The team message is missing. Refresh the page and review the card.");
  const recipient = await teamRecipientFor(tx, job);
  const customerName = (await (await import("./customerNameFromBooking")).withBookingName(tx, task)).customerName ?? null; // owner, 2026-12-01
  const text = recipient.problem ? null : teamNoticeDraft({ request, language: recipient.language, customerName, date: job.jobDate, time: previousTime }).text;
  if (approved.cleanerProfileId !== (recipient.problem ? null : recipient.cleanerProfileId) || (approved.text ?? null) !== text)
    fail("CONFLICT", "The team or the team message changed. Review the card and approve again.");
  return { status: recipient.problem ? "not_sent" : "pending", jobId: job.id, teamId: recipient.teamId, teamName: recipient.teamName,
    cleanerProfileId: recipient.cleanerProfileId, phoneLast4: recipient.phoneLast4, language: recipient.language, text,
    linkIncluded: null, messageId: null, error: recipient.problem, attempts: 0, approvedBy: actor, approvedAt: now.getTime(), by: null, at: null };
}
export interface TeamNoticeSend { phone: string; text: string; language: TeamLanguage; cleanerProfileId: number; jobId: number; attempt: number }
/** Reserve exactly one send. "auto": right after the instructions are verified (a pending notice only). "retry": staff,
 * after a definite failure only. An uncertain send is never reserved again: staff check and record what they found. */
export async function beginTeamNotice(db: Db, taskId: number, mode: "auto" | "retry", actor: TaskActor): Promise<{ record: BookingActionRecord; send: TeamNoticeSend | null }> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    const notice = record.teamNotice;
    const saved = record.status === "verified" || record.status === "closed";
    if (mode === "auto" && (!notice || notice.status !== "pending" || !saved)) return { record, send: null };
    // A pending notice can be sent by staff too, if the automatic send never started (instructions verified, nothing reserved).
    if (mode === "retry" && (!notice || !saved || (notice.status !== "failed" && notice.status !== "pending")))
      fail("CONFLICT", notice?.status === "sent" ? "The team message was already sent." : "The team message can't be sent again now. Refresh the task.");
    const at = Date.now();
    const [job] = await tx.select({ teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName, bookingId: leadflowJobs.bookingId }).from(leadflowJobs).where(eq(leadflowJobs.id, notice!.jobId)).limit(1);
    const recipient = job ? await teamRecipientFor(tx, job) : null;
    const problem = !recipient ? "The appointment could not be read, so the team was not texted."
      : recipient.problem ?? (recipient.cleanerProfileId !== notice!.cleanerProfileId ? "The appointment's team changed after approval, so the message was not sent. Contact the assigned team directly." : null);
    if (problem || !notice!.text) {
      const error = problem ?? "There is no message to send.";
      const next: BookingActionRecord = { ...record, teamNotice: { ...notice!, status: "failed", error, by: actor, at },
        history: [...record.history, { action: "team_notice_failed", actor, at, note: error }] };
      await saveRecord(tx, rowId, next);
      return { record: next, send: null };
    }
    const attempt = notice!.attempts + 1;
    const next: BookingActionRecord = { ...record, teamNotice: { ...notice!, status: "sending", attempts: attempt, phoneLast4: recipient!.phoneLast4, error: null, by: actor, at },
      history: [...record.history, { action: "team_notice_sending", actor, at, note: `Texting ${notice!.teamName ?? "the team"} (phone ending ${recipient!.phoneLast4})` }] };
    await saveRecord(tx, rowId, next);
    return { record: next, send: { phone: recipient!.phone!, text: notice!.text!, language: notice!.language, cleanerProfileId: notice!.cleanerProfileId!, jobId: notice!.jobId, attempt } };
  });
}
export type TeamNoticeOutcome = { status: "sent"; messageId: string | null; linkIncluded: boolean }
  | { status: "failed" | "uncertain"; error: string; linkIncluded: boolean };
/** Record the text service's answer for the reserved attempt (a later or repeated answer changes nothing). */
export async function finishTeamNotice(db: Db, taskId: number, attempt: number, outcome: TeamNoticeOutcome, actor: TaskActor): Promise<BookingActionRecord> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    const notice = record.teamNotice;
    if (!notice || notice.status !== "sending" || notice.attempts !== attempt) return record;
    const at = Date.now();
    const error = outcome.status === "sent" ? null : outcome.error.slice(0, 300);
    const next: BookingActionRecord = { ...record,
      teamNotice: { ...notice, status: outcome.status, linkIncluded: outcome.linkIncluded, messageId: outcome.status === "sent" ? outcome.messageId : null, error, at },
      history: [...record.history, outcome.status === "sent"
        ? { action: "team_notice_sent", actor, at, note: `Text accepted by the text service${outcome.messageId ? ` (message ${outcome.messageId})` : ""}` }
        : { action: outcome.status === "failed" ? "team_notice_failed" : "team_notice_uncertain", actor, at, note: error }] };
    await saveRecord(tx, rowId, next);
    return next;
  });
}
/** After checking an uncertain send (with the team or in the text service), staff record what they found. Never sends. */
export async function markTeamNotice(db: Db, taskId: number, outcome: "mark_sent" | "mark_not_sent", actor: TaskActor): Promise<BookingActionRecord> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    const notice = withStaleSending(record).teamNotice;
    if (!notice || notice.status !== "uncertain") return fail("CONFLICT", "There is no uncertain team message to resolve. Refresh the task.");
    const at = Date.now();
    const next: BookingActionRecord = { ...record,
      teamNotice: outcome === "mark_sent" ? { ...notice, status: "sent", error: null, by: actor, at } : { ...notice, status: "failed", error: "Marked not sent by staff after checking.", by: actor, at },
      history: [...record.history, outcome === "mark_sent"
        ? { action: "team_notice_sent", actor, at, note: "Marked sent by staff after checking" }
        : { action: "team_notice_failed", actor, at, note: "Marked not sent by staff after checking" }] };
    await saveRecord(tx, rowId, next);
    return next;
  });
}

// ───────────────────────── autonomous run bookkeeping (owner-approved 2026-11-29) ─────────────────────────
/** The task, read fresh (the autonomous run needs its customer, line, conversation and checklist). */
export const readBookingTask = (q: Q, taskId: number) => readTask(q, taskId);

// ───────────────────────── extras (owner-approved 2026-12-01) ─────────────────────────
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** The cleaning's current price, as staff see it (any price edit included). */
function cleaningPrice(booking: BookingRow, job: JobRow): number {
  return effectiveNativeVisitAmount(booking, job.jobDate, { jobId: job.id, firstVisit: job.jobDate === booking.requestedLocalDate });
}
function hasExtra(booking: BookingRow, job: JobRow, extra: ExtraChange): boolean {
  if (booking.extras.some(row => row.id === extra.id)) return true;
  try { if ((JSON.parse(job.extras ?? "[]") as Array<{ id?: string }>).some(row => row?.id === extra.id)) return true; } catch { /* free text */ }
  return (job.customerNotes ?? "").toLowerCase().includes(extra.label.toLowerCase());
}
async function assessExtras(q: Q, items: ExtraChange[], scope: "visit" | "future", booking: BookingRow, job: JobRow, manual: string[], warnings: string[]) {
  // A visit the team completed in the portal is locked (owner, 2026-12-13).
  if ((await portalCompletedJobIds(q, [job.id])).size) { manual.push(COMPLETED_VISIT_MESSAGE); return; }
  const unpriced = items.filter(extra => extra.id === null || extra.unitPriceCents === null);
  if (unpriced.length) manual.push(`${unpriced.map(extra => extra.label).join(", ")} isn't on the price list, so staff set the price.`);
  for (const extra of items) if (extra.action === "remove" && extra.id && !hasExtra(booking, job, extra)) manual.push(`They don't have ${extra.label} on that cleaning.`);
  let before: number;
  try { before = cleaningPrice(booking, job); } catch { manual.push("The cleaning's current price can't be read. Handle it in the Booking CRM."); return; }
  const after = Math.max(0, before + extrasDeltaCents(items));
  warnings.push(`Extras: ${extrasWords(items)}. Price for ${formatBookingDate(job.jobDate)}${scope === "future" ? " and later cleanings" : ""}: ${money(before)} → ${money(after)}.`);
  const [profile] = await q.select({ id: bookingPaymentProfiles.id }).from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1);
  const held = profile ? (await q.select({ id: paymentAuthorizations.id }).from(paymentAuthorizations)
    .where(and(eq(paymentAuthorizations.bookingPaymentProfileId, profile.id), inArray(paymentAuthorizations.status, ACTIVE_HOLD))).limit(1)).length > 0 : false;
  if (held || booking.paymentStatus === "authorized")
    warnings.push(`Money on this booking: the card is pre-authorized for the old price. The new price is ${money(after)}: staff charge by hand as usual (nothing is charged now).`);
}
async function protectedRows(q: Q, ids: number[]) {
  if (!ids.length) return [];
  return (await q.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime, bookingStatus: leadflowJobs.bookingStatus,
    teamId: leadflowJobs.teamId, customerNotes: leadflowJobs.customerNotes, jobTotalCents: leadflowJobs.jobTotalCents, extras: leadflowJobs.extras })
    .from(leadflowJobs).where(inArray(leadflowJobs.id, ids))).sort((a, b) => a.id - b.id);
}
/** Changes the cleaning's price for the extras, with the same functions staff use: the Booking CRM extras edit for a one-time
 * booking (its extras list and price), otherwise Edit price for this cleaning (or this and later ones). Inside the caller's
 * transaction. Nothing is charged or refunded. */
async function applyExtrasChange(tx: Tx, input: { booking: BookingRow; job: JobRow; items: ExtraChange[]; scope: "visit" | "future"; actor: TaskActor;
  updateDetails?: UpdateCanonical }) {
  const { job, items, scope, actor } = input;
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.booking.id)).limit(1).for("update");
  if (!booking) return fail("NOT_FOUND", "Booking not found.");
  // A visit the team completed in the portal is locked (owner, 2026-12-13): refused when chosen, left as is otherwise.
  const portalCompleted = await portalCompletedJobIds(tx, (await tx.select({ id: leadflowJobs.id }).from(leadflowJobs)
    .where(eq(leadflowJobs.bookingId, booking.id))).map(row => row.id));
  if (portalCompleted.has(job.id)) return fail("CONFLICT", COMPLETED_VISIT_MESSAGE);
  const delta = extrasDeltaCents(items), before = cleaningPrice(booking, job), after = Math.max(0, before + delta);
  const firstVisit = job.jobDate === booking.requestedLocalDate;
  let method: "booking" | "appointment" = "appointment";
  if (booking.recurrence === "one-time" && firstVisit && scope === "visit") {
    method = "booking";
    const quantities = new Map(booking.extras.map(extra => [extra.id, extra.quantity]));
    for (const extra of items) {
      const next = (quantities.get(extra.id!) ?? 0) + (extra.action === "add" ? extra.quantity : -extra.quantity);
      if (next > 0) quantities.set(extra.id!, Math.min(50, next)); else quantities.delete(extra.id!);
    }
    const update = input.updateDetails ?? (await import("../bookingsRouter")).updateCanonicalBookingDetails;
    await update(tx, { bookingId: booking.id, extras: Array.from(quantities, ([id, quantity]) => ({ id, quantity })),
      firstCleaningTotalCents: Math.max(0, booking.firstCleaningTotalCents + delta) } as never);
  }
  const [current] = await tx.select().from(bookings).where(eq(bookings.id, booking.id)).limit(1);
  const [currentJob] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, job.id)).limit(1);
  const now = cleaningPrice(current, currentJob ?? job);
  if (now !== after) { // a price edit on this cleaning (or the appointment path): the staff Edit price function
    const revision = parseNativeBookingManualAmounts(current.manualAmountOverrides)?.revision ?? 0;
    const { updateNativeBookingManualAmount } = await import("../nativeBookingManualAmountService");
    await updateNativeBookingManualAmount(tx as never, { bookingId: booking.id, expectedDate: job.jobDate, expectedAmountCents: now, expectedRevision: revision,
      amountCents: after, scope: scope === "future" && booking.recurrence !== "one-time" ? "subsequent" : "visit", requestId: crypto.randomUUID() }, { id: actor.id, name: actor.name }, { portalCompletedJobIds: portalCompleted });
  }
  return { items, jobId: job.id, date: job.jobDate, beforeCents: before, afterCents: after, method };
}

/** Several requests in one text (owner, 2026-12-01): once Instinct has done its part, the customer's other requests move to
 * a separate staff task (same customer, conversation and reply), marked on this task as moved by LeadFlow AI, so this card
 * shows as handled. Once only per task (its own unique key); returns the new task's ID, or null when nothing is left. */
export async function moveLeftoverItemsToNewTask(db: Db, taskId: number, actor: TaskActor): Promise<{ id: number; titles: string[]; addedToOpenTask?: boolean } | null> {
  return db.transaction(async tx => {
    // The conversation is locked before the task (the order Instinct's reply uses), as the person's open card may take these.
    const [peek] = rowsOf(await tx.execute(sql`SELECT sessionId FROM ops_chat_messages WHERE id = ${taskId} AND quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} LIMIT 1`));
    const sessionId = Number(peek?.sessionId);
    if (Number.isSafeInteger(sessionId) && sessionId > 0) await tx.execute(sql`SELECT id FROM conversation_sessions WHERE id = ${sessionId} FOR UPDATE`);
    const task = persistence().parseTask(await persistence().taskRow(tx, taskId));
    if (!canChangeBookings(task) || task.status === "done") return null;
    const leftover = task.items.filter(item => !item.completedBy);
    if (!leftover.length) return null;
    const title = leftover.length === 1 ? leftover[0].title : `${leftover[0].title} (+${leftover.length - 1} more)`;
    // A call's other requests stay a call task (same call, transcript and recording) (owner, 2026-12-03).
    const call = "call" in task && task.call.provider === "vapi" ? task.call : undefined;
    // One card per person (owner, 2026-12-27): the person's open card from today takes the other requests, if there is one.
    if (!call && task.sessionId) {
      const { openTaskForConversation, addToOpenTask } = await import("./claudeCustomerTasksStore");
      const open = await openTaskForConversation(tx, task.sessionId, Date.now(), task.sourceMessageId);
      if (open && open.id !== task.id) {
        const now = Date.now();
        const id = await addToOpenTask(tx, open, { key: `claude-task-secondary:${taskId}`, sourceMessageId: task.sourceMessageId, text: task.sourceText,
          itemPrefix: "leftover", items: leftover.map(item => ({ title: item.title })) }, now);
        const moved = new Set(leftover.map(item => item.id));
        await persistence().saveTask(tx, { ...task,
          items: task.items.map(item => moved.has(item.id) ? { ...item, completedBy: actor, completedAt: now } : item),
          activity: [...task.activity, ...leftover.map(item => ({ action: "item_completed" as const, actor, at: now, note: `Moved to task #${id}: ${item.title}`.slice(0, 300) }))] } as CustomerTask);
        return { id, titles: leftover.map(item => item.title), addedToOpenTask: true };
      }
    }
    const id = await persistence().createTask(tx, { ...(call ? { call } : {}), sessionId: task.sessionId, customerName: task.customerName, customerPhone: task.customerPhone,
      sourceMessageId: task.sourceMessageId, sourceText: task.sourceText, receivedAt: task.receivedAt,
      receivingPhoneNumberId: task.receivingPhoneNumberId, receivingPhoneNumber: task.receivingPhoneNumber },
      { replyText: task.reply.text, task: { title, items: leftover.map(item => ({ title: item.title, evidenceQuote: item.evidenceQuote })) } },
      `claude-task-secondary:${taskId}`);
    if (!id) return null;
    const now = Date.now();
    const created = persistence().parseTask(await persistence().taskRow(tx, id));
    if (!canChangeBookings(created)) return fail("CONFLICT", "The separate task could not be created.");
    await persistence().saveTask(tx, { ...created, reply: task.reply,
      activity: [{ action: "created", actor: null, at: now, note: `The customer's other requests from task #${taskId}, where Instinct made the booking change.` }] } as CustomerTask);
    const moved = new Set(leftover.map(item => item.id));
    await persistence().saveTask(tx, { ...task,
      items: task.items.map(item => moved.has(item.id) ? { ...item, completedBy: actor, completedAt: now } : item),
      activity: [...task.activity, ...leftover.map(item => ({ action: "item_completed" as const, actor, at: now, note: `Moved to task #${id}: ${item.title}`.slice(0, 300) }))] } as CustomerTask);
    return { id, titles: leftover.map(item => item.title) };
  });
}
/** Record what LeadFlow AI did on its own and what staff still need to do (shown on the card and in the history). */
export async function saveAutopilot(db: Db, taskId: number, autopilot: Autopilot, actor: TaskActor): Promise<BookingActionRecord> {
  return db.transaction(async tx => {
    const current = await lockRecord(tx, taskId) ?? fail("NOT_FOUND", "Booking change not found.");
    const { rowId, record } = current;
    const action = autopilot.outcome === "resolved" ? "auto_resolved" as const : autopilot.outcome === "open" ? "auto_open" as const : "auto_not_run" as const;
    const note = autopilot.outcome === "resolved" ? "Completed by AI — awaiting staff review"
      : `${autopilot.outcome === "open" ? "Left open for staff" : "Not done automatically"}: ${autopilot.remaining.join(" ")}`.slice(0, 300);
    const next: BookingActionRecord = { ...record, autopilot, history: [...record.history, { action, actor, at: autopilot.at, note }] };
    await saveRecord(tx, rowId, next);
    return next;
  });
}
