/**
 * AI Improvement Review (owner-approved 2026-12-15): a READ-ONLY, admin-only JSON download of the latest Instinct tasks that
 * needed a person, with everything recorded around each one, so the reasons Instinct needs human help can be found and fixed
 * one root cause at a time.
 *
 * READS ONLY: SELECT queries, nothing is saved, changed, sent, called or charged. No new table, no background job, no change
 * to Instinct. The existing AI Handling Audit (aiHandlingAudit.ts) is untouched; its redaction is reused.
 *
 * Included: Instinct tasks for customer texts, emails and Madison calls (and their extra-change / leftover tasks), reply
 * failure reviews, unknown-line messages, "Customer is waiting for an ETA", and "Handled by Instinct" cards that still
 * needed staff. Left out: Launch27 change alerts, tasks from staff phone calls, and tasks LeadFlow AI finished by itself.
 * Manually created staff tasks live in another table (ops_tasks) and are never read.
 *
 * Customer details are anonymised: each customer becomes "C-01" (plus the last 4 phone digits), and names, phone numbers,
 * emails, addresses, unit numbers, access codes, links, payment IDs, tokens and credentials are removed everywhere,
 * including inside nested booking-change records and error details. Staff names are kept (owner decision).
 */
import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { redactText } from "./aiHandlingAudit";
import { isLaunch27ChangeTask, isPaymentRecoveryTask } from "../shared/claudeCustomerTasks";
import { LEADFLOW_AI_ACTOR } from "../shared/claudeBookingActions";
import { samePhone10 } from "./leads/phone10";

interface Executor { execute(query: any): Promise<any> }

export const REVIEW_LIMITS = [25, 50, 100, 200] as const;
export type ReviewLimit = typeof REVIEW_LIMITS[number];
export const REVIEW_DEFAULT_LIMIT: ReviewLimit = 100;
export const REVIEW_SCHEMA_VERSION = 1;

const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
/** Task rows read per step, and the most read in total, while looking for the latest N that needed a person. */
const SCAN_BATCH = 300, SCAN_MAX = 3000;
/** Conversation messages kept on each side of the task's customer message. */
export const MESSAGES_EACH_SIDE = 30;
const TEXT_MAX = 1500, TRANSCRIPT_MAX = 6000;
/** Other messages / processing this close to the task's message are listed (consecutive messages, overlapping runs). */
export const NEARBY_MS = 10 * MINUTE;
/** Staff booking changes and notes this long after the task are listed as "what staff did". */
export const STAFF_WINDOW_MS = 7 * DAY;
/** Another task for the same customer this close is listed as a possible duplicate of the same request. */
export const POSSIBLE_DUPLICATE_MS = 3 * DAY;
const AI_ID = LEADFLOW_AI_ACTOR.id;

const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const decode = (value: unknown): any => {
  if (typeof value !== "string") return value ?? null;
  try { return JSON.parse(value); } catch { return null; }
};
const str = (value: unknown): string => typeof value === "string" ? value : "";
const num = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value
  : typeof value === "string" && value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
const msOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value);
  // MySQL DATETIME text without a zone is UTC on this server.
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? `${text.replace(" ", "T")}Z` : text);
  return Number.isNaN(parsed) ? null : parsed;
};
export const iso = (ms: number | null | undefined): string | null => typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
export const phoneKey = (phone: unknown): string | null => {
  if (typeof phone !== "string") return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
};
const phoneVariants = (keys: string[]) => Array.from(new Set(keys.flatMap(key => [`+1${key}`, key, `1${key}`])));
/** A short stable reference for an outside ID (Quo / Gmail / Vapi), so related records can be matched without the raw ID. */
export const ref = (id: unknown): string | null => typeof id === "string" && id.trim() ? `ref-${createHash("sha256").update(id.trim()).digest("hex").slice(0, 10)}` : null;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const chunks = <T>(list: T[], size: number): T[][] => { const out: T[][] = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
const cut = (text: string, max: number): { text: string; truncated: boolean } => text.length > max ? { text: `${text.slice(0, max)}…`, truncated: true } : { text, truncated: false };

// ─── Redaction ─────────────────────────────────────────────────────────────────────────────────────────────────────

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Path parts of a link that look like tokens or IDs are hidden; the host and plain words stay so the link kind is visible. */
function safeLink(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.split("/").filter(Boolean).map(part => /^[a-z-]{1,24}$/i.test(part) ? part : "[token]").join("/");
    return `[link:${parsed.hostname}${path ? `/${path}` : ""}]`;
  } catch { return "[link]"; }
}
/**
 * Removes customer details, links, payment IDs, tokens and credentials from free text. Literals are this customer's known
 * name(s), street address and email (removed wherever they appear). Then the existing audit rules run (emails, names,
 * phone numbers, addresses, unit numbers, access codes, 4-8 digit numbers).
 */
export function redactReviewText(input: string, literals: Array<string | null | undefined> = []): string {
  let out = input.replace(/\bhttps?:\/\/[^\s<>"')\]]+/gi, match => safeLink(match.replace(/[.,;:!?]+$/, "")))
    .replace(/\bwww\.[^\s<>"')\]]+/gi, "[link]")
    .replace(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]+/g, "[secret]")
    .replace(/\bwhsec_[A-Za-z0-9]+/g, "[secret]")
    .replace(/\b(?:pi|seti|cus|pm|ch|in|re|src|card|tok|cs|sub|si|py|acct|evt|txn|po|prod|price)_[A-Za-z0-9]{8,}\b/g, "[payment-id]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, "[token]")
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [token]")
    .replace(/\b(password|passcode|pwd|api[_ -]?key|secret|token|otp)\b(\s*(?:is|=|:)\s*)\S+/gi, "$1$2[secret]")
    .replace(/\b[0-9a-f]{24,}\b/gi, "[token]")
    .replace(/\b(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, "[token]")
    // Phone numbers written without separators (+12025550123, 12025550123, 2025550123), which the audit's rule misses.
    .replace(/(?<![A-Za-z0-9])(?:\+\d{10,15}|1?\d{10})(?![0-9])/g, "[phone]");
  const exact = new Set<string>();
  for (const literal of literals) {
    const value = (literal ?? "").trim();
    if (value.length >= 6 && (value.includes("@") || /\d/.test(value))) exact.add(value); // addresses, emails
  }
  for (const value of Array.from(exact).sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(escapeRe(value), "gi"), value.includes("@") ? "[email]" : "[address]");
  const names = literals.filter(literal => literal && !literal.includes("@") && !/\d/.test(literal));
  return redactText(out, names);
}

/** Field names whose values are always removed in nested records (exact name, or a name ending with one of these). */
const SECRET_KEY_ENDINGS = ["token", "secret", "password", "passcode", "apikey", "authorization", "cookie", "signature", "credential",
  "credentials", "cvc", "cvv", "cardnumber", "last4", "iban", "routingnumber", "accountnumber", "clientsecret"];
const DETAIL_KEY_ENDINGS = ["email", "phone", "phonenumber", "address", "street", "zip", "zipcode", "postalcode", "url", "link",
  "accesscode", "gatecode", "lockbox", "alarmcode", "customerid", "paymentmethodid", "setupintentid", "paymentintentid",
  "chargeid", "fingerprint", "headers", "html", "lat", "lng", "latitude", "longitude", "transcript", "recording",
  "customername", "firstname", "lastname", "fullname", "leadname", "contactname", "recipientname", "sendername"];
export function sensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SECRET_KEY_ENDINGS.some(end => k === end || k.endsWith(end)) || DETAIL_KEY_ENDINGS.some(end => k === end || k.endsWith(end));
}
/** Deep copy of a nested record with sensitive fields removed and every text redacted. Bounded in depth and size. */
export function redactDeep(value: unknown, literals: Array<string | null | undefined>, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") return cut(redactReviewText(value, literals), 2000).text;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 8) return "[nested record not shown]";
  if (Array.isArray(value)) {
    const list = value.slice(0, 50).map(item => redactDeep(item, literals, depth + 1));
    return value.length > 50 ? [...list, `[${value.length - 50} more not shown]`] : list;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sensitiveKey(key) && item !== null && item !== undefined && item !== "" ? "[removed]" : redactDeep(item, literals, depth + 1);
    }
    return out;
  }
  return null;
}

// ─── Task kinds and the inclusion rule ────────────────────────────────────────────────────────────────────────────

export type ReviewKind = "sms" | "sms_extra_change" | "email" | "madison_call" | "leftover_split" | "eta_wait" | "handled_work"
  | "staff_call" | "launch27_change" | "payment_recovery" | "other";
const ETA_TITLE = "Customer is waiting for an ETA";
const HANDLED_TITLE = /^(Appointment confirmed by (phone|text)|Cleaner arrived: customer texted|Answered a cleaner's question)( — needs staff)?$/;

/** What created the task, from its saved key (never cleared for these tasks), or from its content when the key is missing. */
export function kindOf(key: string | null, task: any): ReviewKind {
  if (isLaunch27ChangeTask(task)) return "launch27_change";
  if (isPaymentRecoveryTask(task)) return "payment_recovery";
  const k = key ?? "";
  if (k.startsWith("sc-task:") || task?.call?.provider === "openphone") return "staff_call";
  if (k.startsWith("cs-task:")) return /:change-\d+$/.test(k) ? "sms_extra_change" : "sms";
  if (k.startsWith("ce-task:")) return "email";
  if (k.startsWith("cc-task:")) return "madison_call";
  if (k.startsWith("claude-task-secondary:")) return "leftover_split";
  if (k.startsWith("cs-eta-wait:")) return "eta_wait";
  if (k.startsWith("instinct-handled:")) return "handled_work";
  if (task?.email) return "email";
  if (task?.call?.provider === "vapi") return "madison_call";
  if (str(task?.title) === ETA_TITLE) return "eta_wait";
  if (Array.isArray(task?.activity) && task.activity.some((entry: any) => /other requests from task #\d+/.test(str(entry?.note)))) return "leftover_split";
  if (HANDLED_TITLE.test(str(task?.title))) return "handled_work";
  return k ? "other" : "sms";
}

export interface ActionRow { rowId: number; key: string | null; cardStatus: string | null; createdAtMs: number | null; record: any }

/** LeadFlow AI finished it with no person: every booking change resolved by the AI, or every checklist step ticked by it. */
export function handledByAi(task: any, actions: ActionRow[]): boolean {
  const live = actions.filter(action => action.record && action.cardStatus !== "dismissed");
  if (live.length && live.every(action => action.record?.autopilot?.outcome === "resolved")) return true;
  const items = Array.isArray(task?.items) ? task.items : [];
  return items.length > 0 && items.every((item: any) => item?.completedBy?.id === AI_ID);
}

/** Why a task is left out of the review, or null when it is included. */
export function exclusionReason(kind: ReviewKind, task: any, actions: ActionRow[]): string | null {
  if (kind === "launch27_change") return "Launch27 change alert";
  if (kind === "payment_recovery") return "Declined payment alert";
  if (kind === "staff_call") return "Task from a staff phone call";
  if (handledByAi(task, actions)) return "Finished by LeadFlow AI without staff";
  return null;
}

/** Marks for system-made Instinct tasks, read from their fixed titles and item IDs (server/instinct/*). */
export function systemFlags(task: any): string[] {
  const flags: string[] = [];
  const title = str(task?.title);
  const items: any[] = Array.isArray(task?.items) ? task.items : [];
  if (/^Review (uncertain customer SMS submission|customer message after reply failure)/.test(title) || items.some(item => item?.id === "reply-failure-review")) flags.push("reply_failure_review");
  // (No "unknown receiving line" flag: the stored receiving number is never read outside the reply pipeline — see the pin in
  // instinct/claudeCustomerSmsLineRetry.test.ts.)
  if (items.some(item => /^Reply to the customer \(Instinct couldn't write a reply\)/.test(str(item?.title)))) flags.push("holding_reply_sent");
  if (items.some(item => /^(Check Instinct's reply \(a part was left out\)|No quote was sent)/.test(str(item?.title)))) flags.push("part_of_reply_dropped");
  if (items.some(item => /the AI salesperson couldn't book it/.test(str(item?.title)))) flags.push("salesperson_booking_failed");
  if (title === ETA_TITLE) flags.push("eta_wait");
  return flags;
}

// ─── Conversation ─────────────────────────────────────────────────────────────────────────────────────────────────

export type AuthorType = "customer" | "instinct" | "leadflow_ai" | "other_ai" | "staff" | "internal_note" | "system" | "unknown";
const OTHER_AI = /^(madison\b|claude ai$|ai\b|sales ?agent|ai salesperson)/i;
/** Who wrote a saved conversation entry. Older automatic texts were saved without an author: those stay "unknown". */
export function authorOf(raw: any): { type: AuthorType; name: string | null } {
  const role = str(raw?.role).toLowerCase();
  const name = str(raw?.senderName).trim() || str(raw?.authorName).trim() || null;
  if (role === "user" || role === "customer") return { type: "customer", name: null };
  if (role === "note") return { type: "internal_note", name };
  if (role === "system" || role === "dialog") return { type: "system", name };
  if (!["assistant", "admin", "staff", "agent", "office"].includes(role)) return { type: "unknown", name };
  if (!name || /^unknown/i.test(name)) return { type: "unknown", name: null };
  if (name === "Instinct") return { type: "instinct", name };
  if (name === LEADFLOW_AI_ACTOR.name) return { type: "leadflow_ai", name };
  if (OTHER_AI.test(name)) return { type: "other_ai", name };
  if (name === "OpenPhone") return { type: "staff", name: "Quo app (person not recorded)" };
  return { type: "staff", name };
}

export interface ConversationEntry {
  atMs: number; author: AuthorType; authorName: string | null; text: string; providerRef: string | null; sessionId: number;
  role: string; isTaskMessage?: boolean;
}
/** Every saved entry of the customer's conversations, oldest first, each text counted once (same Quo ID, or same author and
 * words within 2 minutes: the inbox copy of one text, see server/leads/conversationThread.ts). */
export function conversationEntries(sessions: Array<{ id: number; messageHistory: unknown }>): ConversationEntry[] {
  const all: Array<ConversationEntry & { rawId: string | null }> = [];
  for (const session of sessions) {
    const history = decode(session.messageHistory);
    if (!Array.isArray(history)) continue;
    for (const raw of history) {
      const atMs = typeof raw?.ts === "number" ? raw.ts : msOf(raw?.timestamp ?? raw?.createdAt ?? raw?.at);
      if (atMs === null || !Number.isFinite(atMs)) continue;
      const author = authorOf(raw);
      const rawId = (str(raw?.opMsgId) || str(raw?.openPhoneId) || str(raw?.providerMessageId)).trim() || null;
      all.push({ atMs, author: author.type, authorName: author.name, text: str(raw?.content), providerRef: ref(rawId), sessionId: session.id, role: str(raw?.role), rawId });
    }
  }
  all.sort((a, b) => a.atMs - b.atMs);
  const kept: Array<ConversationEntry & { rawId: string | null }> = [];
  const ids = new Set<string>();
  for (const entry of all) {
    if (entry.rawId && ids.has(entry.rawId)) continue;
    const twin = kept.find(other => other.author === entry.author && Math.abs(other.atMs - entry.atMs) <= 2 * MINUTE
      && other.text.replace(/\s+/g, " ").trim() === entry.text.replace(/\s+/g, " ").trim() && (!other.rawId || !entry.rawId || other.rawId === entry.rawId));
    if (twin) continue;
    if (entry.rawId) ids.add(entry.rawId);
    kept.push(entry);
  }
  return kept.map(({ rawId: _rawId, ...entry }) => entry);
}

/** Up to `each` entries before and after the anchor (the task's customer message), with what was cut off. */
export function conversationWindow(entries: ConversationEntry[], anchorMs: number, sourceRef: string | null, each = MESSAGES_EACH_SIDE) {
  const anchorIndex = sourceRef ? entries.findIndex(entry => entry.providerRef === sourceRef) : -1;
  const splitAt = anchorIndex >= 0 ? anchorIndex + 1 : entries.findIndex(entry => entry.atMs > anchorMs);
  const before = splitAt < 0 ? entries : entries.slice(0, splitAt);
  const after = splitAt < 0 ? [] : entries.slice(splitAt);
  const keptBefore = before.slice(-each), keptAfter = after.slice(0, each);
  return {
    anchorFound: anchorIndex >= 0,
    messages: [...keptBefore.map(entry => anchorIndex >= 0 && entry === entries[anchorIndex] ? { ...entry, isTaskMessage: true } : entry), ...keptAfter],
    omittedBefore: before.length - keptBefore.length, omittedAfter: after.length - keptAfter.length,
  };
}

// ─── Outcomes ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Wording check only (never proof): the reply says a change was made or done. */
const CLAIMS_DONE = /\b(?:i(?:'|’)ve|i have|we(?:'|’)ve|we have)\s+(?:now\s+|just\s+|gone ahead and\s+)?(?:moved|rescheduled|cancel+ed|updated|added|removed|changed|skipped|booked|noted|confirmed|sent|scheduled|passed|let)\b|\b(?:is|has been|have been|are|was|were)\s+(?:now\s+|all\s+)?(?:moved|rescheduled|cancel+ed|updated|added|removed|changed|skipped|booked|confirmed|done|scheduled)\b|\ball set\b|\byou(?:'|’)re (?:booked|confirmed)\b/i;
/** Wording check only: the reply tells the customer a person will follow up. */
const PROMISES_FOLLOW_UP = /\b(?:team|someone|a team member|our office|we|i)(?:'ll| will| are going to)\s+(?:get back|follow up|reach out|be in touch|check|confirm|look into|let you know|text you|call you|update you)\b/i;
export const replyClaimsDone = (text: string) => CLAIMS_DONE.test(text);
export const replyPromisesFollowUp = (text: string) => PROMISES_FOLLOW_UP.test(text);

export type ActionOutcome = "verified_by_ai" | "verified_after_staff_change" | "failed" | "changed_not_verified" | "not_changed_dismissed"
  | "not_changed_closed" | "not_changed_waiting" | "unknown";
/** One booking change: what its own record proves (status, verification and history), never what a reply said. */
export function actionOutcome(action: ActionRow): ActionOutcome {
  const record = action.record;
  if (!record || typeof record !== "object") return "unknown";
  const history: any[] = Array.isArray(record.history) ? record.history : [];
  const verified = record.verification?.outcome === "verified" || record.status === "verified";
  const byAi = record.execution?.by?.id === AI_ID;
  if (verified && record.execution) return byAi ? "verified_by_ai" : "verified_after_staff_change";
  if (record.status === "verification_failed" || history.some(entry => entry?.action === "execution_failed" || entry?.action === "verification_failed")) return "failed";
  if (record.execution) return "changed_not_verified";
  if (action.cardStatus === "dismissed" || history.some(entry => entry?.action === "dismissed")) return "not_changed_dismissed";
  if (record.status === "closed") return "not_changed_closed";
  if (record.status === "proposed") return "not_changed_waiting";
  return "unknown";
}

export interface OutcomeSignal {
  kind: "instinct_claimed_completed" | "instinct_promised_follow_up" | "verified_successful_execution" | "failed_execution"
    | "staff_completed" | "unknown_outcome" | "still_open";
  evidence: string;
}
/** The separate facts about how the request ended (several can apply; none is inferred from a later reply). */
export function outcomeSignals(task: any, actions: Array<ActionRow & { outcome: ActionOutcome }>, failures: string[]): OutcomeSignal[] {
  const signals: OutcomeSignal[] = [];
  const reply = str(task?.reply?.text);
  if (reply && replyClaimsDone(reply)) signals.push({ kind: "instinct_claimed_completed", evidence: `Reply wording says it was done (wording check only; reply status: ${str(task?.reply?.status) || "unknown"}).` });
  if (reply && replyPromisesFollowUp(reply)) signals.push({ kind: "instinct_promised_follow_up", evidence: "Reply wording tells the customer someone will follow up (wording check only)." });
  for (const action of actions) {
    const type = str(action.record?.request?.type) || "booking change";
    if (action.outcome === "verified_by_ai") signals.push({ kind: "verified_successful_execution", evidence: `${type}: changed by LeadFlow AI and verified (record #${action.rowId}).` });
    if (action.outcome === "verified_after_staff_change") signals.push({ kind: "staff_completed", evidence: `${type}: changed by ${str(action.record?.execution?.by?.name) || "staff"} and verified (record #${action.rowId}).` });
    if (action.outcome === "failed") signals.push({ kind: "failed_execution", evidence: `${type}: the change failed or could not be verified (record #${action.rowId}).` });
    if (action.outcome === "changed_not_verified" || action.outcome === "unknown") signals.push({ kind: "unknown_outcome", evidence: `${type}: ${action.outcome === "unknown" ? "record unreadable" : "changed, but no verification was recorded"} (record #${action.rowId}).` });
  }
  for (const failure of failures) signals.push({ kind: "failed_execution", evidence: failure });
  const items: any[] = Array.isArray(task?.items) ? task.items : [];
  const staffItems = items.filter(item => item?.completedBy && item.completedBy.id !== AI_ID);
  if (task?.status === "done" && task?.completedBy?.id !== AI_ID) {
    signals.push({ kind: "staff_completed", evidence: `Task marked done by ${str(task?.completedBy?.name) || "staff"}${staffItems.length ? ` (${staffItems.length} of ${items.length} steps ticked by staff)` : ""}.` });
  } else if (staffItems.length) {
    signals.push({ kind: "staff_completed", evidence: `${staffItems.length} of ${items.length} steps ticked by staff; task not marked done.` });
  }
  if (task?.status !== "done") signals.push({ kind: "still_open", evidence: `Task is ${str(task?.status) || "open"}.` });
  if (!signals.some(signal => signal.kind !== "still_open" && signal.kind !== "instinct_promised_follow_up")) {
    signals.push({ kind: "unknown_outcome", evidence: "No record shows whether the request was carried out." });
  }
  return signals;
}

// ─── Source data (read from the database) ─────────────────────────────────────────────────────────────────────────

export interface TaskRow { id: number; createdAtMs: number | null; key: string | null; cardStatus: string | null; lastActivityAt: number | null; task: any }
export interface DraftRow {
  id: number; inboundRef: string | null; inboundId: string; sessionId: number | null; status: string | null; capability: string | null;
  capabilityVersion: number | null; sendPolicyMode: string | null; sendPolicyEnabled: number | null; sendPolicyEvaluatedAtMs: number | null;
  binding: any; capabilityResult: any; generatedDraft: string | null; approvedText: string | null; outboundRef: string | null;
  sentAtMs: number | null; deliveredAtMs: number | null; errorStage: string | null; errorCode: string | null; errorMessage: string | null;
  dismissedBy: string | null; dismissedAtMs: number | null; createdAtMs: number | null; updatedAtMs: number | null;
}
export interface SessionRow { id: number; leadPhone: string | null; leadName: string | null; address: string | null; messageHistory: unknown; createdAtMs: number | null }
export interface ReceiptRow { rowId: number; key: string | null; createdAtMs: number | null; lastActivityAt: number | null; meta: any }
export interface ReviewSource {
  generatedAtMs: number;
  limit: number;
  scanned: TaskRow[];
  scanStoppedAtMax: boolean;
  actionsByTask: Map<number, ActionRow[]>;
  sessions: SessionRow[];
  drafts: DraftRow[];
  emailReceipts: Map<string, ReceiptRow>;
  callReceipts: Map<string, ReceiptRow>;
  voiceCalls: Map<number, Record<string, any>>;
  emailSent: Array<{ threadId: string; agentName: string | null; sentAtMs: number | null }>;
  bookings: Array<{ id: number; phoneKey: string | null; customerName: string | null; address: string | null; email: string | null }>;
  bookingActivity: Array<{ rowId: number; channel: string; quickAction: string | null; authorName: string | null; createdAtMs: number | null; meta: any }>;
  bookingActivityTruncated: boolean;
  readErrors: string[];
}

const parseTaskRow = (row: Record<string, any>): TaskRow => ({
  id: Number(row.id), createdAtMs: msOf(row.createdAt), key: row.activeDedupKey ?? null, cardStatus: row.cardStatus ?? null,
  lastActivityAt: num(row.lastActivityAt), task: (decode(row.metadata) as any)?.task ?? null,
});

/** Booking-change records (including staff-dismissed ones, whose key changed) for the tasks, by their own taskId. */
async function readActions(db: Executor, fromMs: number, toMs: number | null): Promise<ActionRow[]> {
  const rows = rowsOf(await db.execute(toMs === null
    ? sql`SELECT id, activeDedupKey, cardStatus, createdAt, metadata FROM ops_chat_messages WHERE channel = 'instinct_booking_action' AND createdAt >= ${new Date(fromMs)} ORDER BY id DESC LIMIT 20000`
    : sql`SELECT id, activeDedupKey, cardStatus, createdAt, metadata FROM ops_chat_messages WHERE channel = 'instinct_booking_action' AND createdAt >= ${new Date(fromMs)} AND createdAt < ${new Date(toMs)} ORDER BY id DESC LIMIT 20000`));
  return rows.map(row => ({ rowId: Number(row.id), key: row.activeDedupKey ?? null, cardStatus: row.cardStatus ?? null, createdAtMs: msOf(row.createdAt), record: decode(row.metadata) }));
}

/** Everything the review needs, SELECT only. Each lookup is bounded; a lookup that fails is reported, not fatal. */
export async function readReviewSource(db: Executor, limit: number, now = Date.now()): Promise<ReviewSource> {
  const readErrors: string[] = [];
  const attempt = async <T>(label: string, fallback: T, run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (error) {
      readErrors.push(`${label}: ${error instanceof Error ? error.message.slice(0, 160) : "unknown error"}`);
      return fallback;
    }
  };

  // 1. Tasks, newest first, until `limit` of them needed a person (booking-change records are read alongside).
  const scanned: TaskRow[] = [];
  const actionsByTask = new Map<number, ActionRow[]>();
  let cursor: number | null = null, included = 0, actionsFloor: number | null = null, scanStoppedAtMax = false;
  while (included < limit) {
    if (scanned.length >= SCAN_MAX) { scanStoppedAtMax = true; break; }
    const batch: TaskRow[] = rowsOf(await db.execute(cursor === null
      ? sql`SELECT id, createdAt, activeDedupKey, cardStatus, lastActivityAt, metadata FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' ORDER BY id DESC LIMIT ${SCAN_BATCH}`
      : sql`SELECT id, createdAt, activeDedupKey, cardStatus, lastActivityAt, metadata FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND id < ${cursor} ORDER BY id DESC LIMIT ${SCAN_BATCH}`)).map(parseTaskRow);
    if (!batch.length) break;
    cursor = batch[batch.length - 1].id;
    const oldest = Math.min(...batch.map((row: TaskRow) => row.createdAtMs ?? now));
    const fromMs = oldest - DAY;
    if (actionsFloor === null || fromMs < actionsFloor) {
      const actions = await attempt("booking-change records", [] as ActionRow[], () => readActions(db, fromMs, actionsFloor));
      for (const action of actions) {
        const taskId = num(action.record?.taskId);
        if (!taskId) continue;
        actionsByTask.set(taskId, [...(actionsByTask.get(taskId) ?? []), action]);
      }
      actionsFloor = fromMs;
    }
    for (const row of batch) {
      scanned.push(row);
      if (row.task && !exclusionReason(kindOf(row.key, row.task), row.task, actionsByTask.get(row.id) ?? [])) included++;
      if (included >= limit) break;
    }
    if (batch.length < SCAN_BATCH) break;
  }

  // 2. The customers' conversations (all their saved conversations, by phone, plus the task's own conversation).
  const tasks = scanned.map(row => row.task).filter(Boolean);
  const phones = Array.from(new Set(tasks.map(task => phoneKey(task.customerPhone)).filter((key): key is string => !!key)));
  const sessionIds = Array.from(new Set(tasks.map(task => num(task.sessionId)).filter((id): id is number => !!id)));
  const sessionMap = new Map<number, SessionRow>();
  const addSessions = (rows: Array<Record<string, any>>) => rows.forEach(row => sessionMap.set(Number(row.id), {
    id: Number(row.id), leadPhone: row.leadPhone ?? null, leadName: row.leadName ?? null, address: row.address ?? null,
    messageHistory: row.messageHistory, createdAtMs: msOf(row.createdAt),
  }));
  for (const group of chunks(phones, 40)) {
    await attempt("conversations by phone", undefined, async () => addSessions(rowsOf(await db.execute(sql`SELECT id, leadPhone, leadName, address, messageHistory, createdAt
      FROM conversation_sessions WHERE leadPhone IN (${sql.join(phoneVariants(group).map(value => sql`${value}`), sql`, `)}) AND ${samePhone10(phoneVariants(group))} ORDER BY id DESC LIMIT 400`))));
  }
  const missingSessions = sessionIds.filter(id => !sessionMap.has(id));
  for (const group of chunks(missingSessions, 200)) {
    await attempt("conversations by id", undefined, async () => addSessions(rowsOf(await db.execute(sql`SELECT id, leadPhone, leadName, address, messageHistory, createdAt
      FROM conversation_sessions WHERE id IN (${sql.join(group.map(id => sql`${id}`), sql`, `)})`))));
  }
  const sessions = Array.from(sessionMap.values());

  // 3. Instinct's processing receipts for texts (one per incoming text) in those conversations around the tasks' times.
  const times = scanned.map(row => row.createdAtMs).filter((ms): ms is number => ms !== null);
  const minMs = times.length ? Math.min(...times) : now, maxMs = times.length ? Math.max(...times) : now;
  const draftRows = new Map<number, Record<string, any>>();
  const allSessionIds = sessions.map(session => session.id);
  for (const group of chunks(allSessionIds, 200)) {
    await attempt("text processing receipts", undefined, async () => rowsOf(await db.execute(sql`SELECT * FROM madison_sms_drafts
      WHERE sessionId IN (${sql.join(group.map(id => sql`${id}`), sql`, `)}) AND createdAt >= ${new Date(minMs - 2 * DAY)} AND createdAt <= ${new Date(maxMs + 2 * DAY)}
      ORDER BY id DESC LIMIT 5000`)).forEach(row => draftRows.set(Number(row.id), row)));
  }
  const sourceIds = Array.from(new Set(tasks.map(task => str(task.sourceMessageId)).filter(Boolean)));
  for (const group of chunks(sourceIds, 200)) {
    await attempt("text processing receipts by message", undefined, async () => rowsOf(await db.execute(sql`SELECT * FROM madison_sms_drafts
      WHERE inboundOpenPhoneId IN (${sql.join(group.map(id => sql`${id}`), sql`, `)})`)).forEach(row => draftRows.set(Number(row.id), row)));
  }
  const drafts: DraftRow[] = Array.from(draftRows.values()).map(row => ({
    id: Number(row.id), inboundRef: ref(row.inboundOpenPhoneId), inboundId: str(row.inboundOpenPhoneId), sessionId: num(row.sessionId),
    status: row.status ?? null, capability: row.capability ?? null, capabilityVersion: num(row.capabilityVersion),
    sendPolicyMode: row.sendPolicyMode ?? null, sendPolicyEnabled: num(row.sendPolicyEnabled), sendPolicyEvaluatedAtMs: msOf(row.sendPolicyEvaluatedAt),
    binding: decode(row.resolvedContext), capabilityResult: decode(row.capabilityResult), generatedDraft: row.generatedDraft ?? null,
    approvedText: row.approvedText ?? null, outboundRef: ref(row.outboundOpenPhoneId), sentAtMs: msOf(row.sentAt), deliveredAtMs: msOf(row.deliveredAt),
    errorStage: row.errorStage ?? null, errorCode: row.errorCode ?? null, errorMessage: row.errorMessage ?? null,
    dismissedBy: row.dismissedBy ?? null, dismissedAtMs: msOf(row.dismissedAt), createdAtMs: msOf(row.createdAt), updatedAtMs: msOf(row.updatedAt),
  }));

  // 4. Email and Madison call receipts (their keys are rebuilt exactly as the stores build them).
  const emailKeys = new Map<string, string>(), callKeys = new Map<string, string>();
  for (const task of tasks) {
    if (task.email) emailKeys.set(`ce-receipt:v1:${sha(JSON.stringify([task.email.mailboxEmail, task.email.threadId, task.sourceMessageId]))}`, String(task.id));
    if (task.call?.provider === "vapi" && task.call.providerCallId) callKeys.set(`cc-receipt:v1:${sha(String(task.call.providerCallId))}`, String(task.id));
  }
  const readReceipts = async (keys: string[], label: string) => {
    const out = new Map<string, ReceiptRow>();
    for (const group of chunks(keys, 200)) {
      await attempt(label, undefined, async () => rowsOf(await db.execute(sql`SELECT id, activeDedupKey, createdAt, lastActivityAt, metadata FROM ops_chat_messages
        WHERE activeDedupKey IN (${sql.join(group.map(key => sql`${key}`), sql`, `)})`)).forEach(row => out.set(String(row.activeDedupKey), {
        rowId: Number(row.id), key: row.activeDedupKey ?? null, createdAtMs: msOf(row.createdAt), lastActivityAt: num(row.lastActivityAt), meta: decode(row.metadata),
      })));
    }
    return out;
  };
  const emailReceipts = await readReceipts(Array.from(emailKeys.keys()), "email receipts");
  const callReceipts = await readReceipts(Array.from(callKeys.keys()), "call receipts");
  const voiceIds = Array.from(new Set(tasks.map(task => num(task.call?.voiceCallId)).filter((id): id is number => !!id)));
  const voiceCalls = new Map<number, Record<string, any>>();
  for (const group of chunks(voiceIds, 200)) {
    await attempt("call records", undefined, async () => rowsOf(await db.execute(sql`SELECT id, durationSeconds, outcome, endedReason, successEvaluation, summary, createdAt
      FROM voice_calls WHERE id IN (${sql.join(group.map(id => sql`${id}`), sql`, `)})`)).forEach(row => voiceCalls.set(Number(row.id), row)));
  }
  const threadIds = Array.from(new Set(tasks.map(task => str(task.email?.threadId)).filter(Boolean)));
  const emailSent: ReviewSource["emailSent"] = [];
  for (const group of chunks(threadIds, 200)) {
    await attempt("staff email replies", undefined, async () => rowsOf(await db.execute(sql`SELECT threadId, agentName, sentAt FROM gmail_sent_log
      WHERE threadId IN (${sql.join(group.map(id => sql`${id}`), sql`, `)}) ORDER BY id ASC LIMIT 2000`)).forEach(row => emailSent.push({
      threadId: String(row.threadId), agentName: row.agentName ?? null, sentAtMs: msOf(row.sentAt),
    })));
  }

  // 5. The customers' LeadFlow bookings and what was changed on them (staff changes, cancellations, notes).
  const bookings: ReviewSource["bookings"] = [];
  for (const group of chunks(phones, 60)) {
    await attempt("bookings", undefined, async () => rowsOf(await db.execute(sql`SELECT id, customerPhone, customerName, customerEmail, address FROM bookings
      WHERE customerPhone IN (${sql.join(phoneVariants(group).map(value => sql`${value}`), sql`, `)}) ORDER BY id DESC LIMIT 2000`)).forEach(row => bookings.push({
      id: Number(row.id), phoneKey: phoneKey(row.customerPhone), customerName: row.customerName ?? null, address: row.address ?? null, email: row.customerEmail ?? null,
    })));
  }
  const actionBookingIds = Array.from(actionsByTask.values()).flat().map(action => num(action.record?.execution?.bookingId)).filter((id): id is number => !!id);
  const bookingIds = Array.from(new Set([...bookings.map(booking => booking.id), ...actionBookingIds]));
  const bookingActivity: ReviewSource["bookingActivity"] = [];
  let bookingActivityTruncated = false;
  for (const group of chunks(bookingIds, 100)) {
    await attempt("booking activity", undefined, async () => {
      const found = rowsOf(await db.execute(sql`SELECT id, channel, quickAction, authorName, createdAt, metadata FROM ops_chat_messages
        WHERE channel IN ('booking_activity', 'booking_notes') AND createdAt >= ${new Date(minMs - HOUR)} AND createdAt <= ${new Date(maxMs + STAFF_WINDOW_MS)}
        AND (${sql.join(group.map(id => sql`metadata LIKE ${`%"bookingId":${id},%`}`), sql` OR `)}) ORDER BY id ASC LIMIT 3000`));
      if (found.length >= 3000) bookingActivityTruncated = true;
      found.forEach(row => bookingActivity.push({ rowId: Number(row.id), channel: String(row.channel), quickAction: row.quickAction ?? null,
        authorName: row.authorName ?? null, createdAtMs: msOf(row.createdAt), meta: decode(row.metadata) }));
    });
  }

  return { generatedAtMs: now, limit, scanned, scanStoppedAtMax, actionsByTask, sessions, drafts, emailReceipts, callReceipts, voiceCalls,
    emailSent, bookings, bookingActivity, bookingActivityTruncated, readErrors };
}

// ─── The review (pure: built from the source data) ────────────────────────────────────────────────────────────────

const timeline = (events: Array<{ atMs: number | null | undefined; event: string; source: string }>) => events
  .filter((event): event is { atMs: number; event: string; source: string } => typeof event.atMs === "number" && Number.isFinite(event.atMs))
  .sort((a, b) => a.atMs - b.atMs).map(event => ({ at: iso(event.atMs), atMs: event.atMs, event: event.event, source: event.source }));

/** The failures recorded for a text's processing receipt, in plain words with their codes. */
function draftFailures(draft: DraftRow | null): string[] {
  if (!draft) return [];
  const out: string[] = [];
  if (draft.errorCode) out.push(`Processing receipt: ${draft.errorStage ?? "stage not recorded"} / ${draft.errorCode} (status ${draft.status ?? "?"}).`);
  else if (draft.status === "FAILED") out.push(`Processing receipt status FAILED with no error code recorded.`);
  const result = draft.capabilityResult;
  if (result?.failureReviewCode) out.push(`Failure review recorded: ${result.failureReviewCode}.`);
  return out;
}

export function buildReview(source: ReviewSource) {
  const { generatedAtMs } = source;
  // Customers: C-01, C-02 … in the order they first appear (newest task first).
  const customerCodes = new Map<string, string>();
  const customerKeyOf = (task: any, row: TaskRow): string => phoneKey(task?.customerPhone) ? `p:${phoneKey(task.customerPhone)}`
    : task?.email?.fromEmail ? `e:${String(task.email.fromEmail).toLowerCase()}` : task?.sessionId ? `s:${task.sessionId}` : `t:${row.id}`;
  const codeFor = (key: string) => {
    if (!customerCodes.has(key)) customerCodes.set(key, `C-${String(customerCodes.size + 1).padStart(2, "0")}`);
    return customerCodes.get(key)!;
  };
  const sessionsByPhone = new Map<string, SessionRow[]>();
  for (const session of source.sessions) {
    const key = phoneKey(session.leadPhone);
    if (key) sessionsByPhone.set(key, [...(sessionsByPhone.get(key) ?? []), session]);
  }
  const sessionById = new Map(source.sessions.map(session => [session.id, session]));
  const draftsByInbound = new Map(source.drafts.map(draft => [draft.inboundId, draft]));
  const bookingsByPhone = new Map<string, ReviewSource["bookings"]>();
  for (const booking of source.bookings) if (booking.phoneKey) bookingsByPhone.set(booking.phoneKey, [...(bookingsByPhone.get(booking.phoneKey) ?? []), booking]);

  const all = source.scanned.map(row => {
    const kind = kindOf(row.key, row.task);
    const actions = source.actionsByTask.get(row.id) ?? [];
    return { row, task: row.task, kind, actions, excluded: row.task ? exclusionReason(kind, row.task, actions) : "Task record unreadable",
      customerKey: customerKeyOf(row.task, row), receivedAtMs: num(row.task?.receivedAt) ?? row.createdAtMs ?? 0 };
  });
  const included = all.filter(entry => !entry.excluded).slice(0, source.limit);
  const excludedCounts = new Map<string, number>();
  for (const entry of all) if (entry.excluded) excludedCounts.set(entry.excluded, (excludedCounts.get(entry.excluded) ?? 0) + 1);

  const tasksOut = included.map(entry => {
    const { row, task, kind } = entry;
    const code = codeFor(entry.customerKey);
    const pk = phoneKey(task?.customerPhone);
    const customerSessions = [...(pk ? sessionsByPhone.get(pk) ?? [] : [])];
    const ownSession = sessionById.get(num(task?.sessionId) ?? -1);
    if (ownSession && !customerSessions.includes(ownSession)) customerSessions.push(ownSession);
    const customerBookings = pk ? bookingsByPhone.get(pk) ?? [] : [];
    const literals = Array.from(new Set([task?.customerName, task?.email?.fromEmail, task?.email?.replyToEmail, task?.email?.senderName,
      ...customerSessions.flatMap(session => [session.leadName, session.address]),
      ...customerBookings.flatMap(booking => [booking.customerName, booking.address, booking.email])].filter((value): value is string => typeof value === "string" && !!value.trim())));
    const red = (text: unknown) => redactReviewText(str(text), literals);
    const deep = (value: unknown) => redactDeep(value, literals);
    const gaps: string[] = [];
    const receivedAtMs = entry.receivedAtMs;
    const draft = draftsByInbound.get(str(task?.sourceMessageId)) ?? null;
    if ((kind === "sms" || kind === "sms_extra_change") && !draft) gaps.push("processing_receipt_missing");

    // Conversation (texts) — every task with a phone, including calls and emails from a known number.
    const entries = conversationEntries(customerSessions);
    const sourceRef = ref(str(task?.sourceMessageId));
    const window = conversationWindow(entries, receivedAtMs, sourceRef);
    if (!entries.length) gaps.push("no_text_conversation_found");
    else {
      if (!window.anchorFound && (kind === "sms" || kind === "sms_extra_change")) gaps.push("task_message_not_found_in_conversation");
      if (window.omittedBefore) gaps.push(`conversation_truncated_before (${window.omittedBefore} earlier messages not included)`);
      if (window.omittedAfter) gaps.push(`conversation_truncated_after (${window.omittedAfter} later messages not included)`);
    }
    let textCut = false;
    const messages = window.messages.map(message => {
      const text = cut(red(message.text), TEXT_MAX);
      if (text.truncated) textCut = true;
      return { at: iso(message.atMs), atMs: message.atMs, author: message.author, authorName: message.author === "customer" ? code : message.authorName ? red(message.authorName) : null,
        text: text.text, providerRef: message.providerRef, conversationId: message.sessionId, ...(message.isTaskMessage ? { isTaskMessage: true } : {}) };
    });
    if (textCut) gaps.push("some_long_messages_shortened");
    if (entries.some(message => message.author === "unknown")) gaps.push("some_messages_have_no_recorded_author");

    // Email / call context.
    let email: Record<string, unknown> | null = null, call: Record<string, unknown> | null = null, receipt: ReceiptRow | null = null;
    if (task?.email) {
      const key = `ce-receipt:v1:${sha(JSON.stringify([task.email.mailboxEmail, task.email.threadId, task.sourceMessageId]))}`;
      receipt = source.emailReceipts.get(key) ?? null;
      const snapshot: any[] = Array.isArray(receipt?.meta?.binding?.snapshot?.messages) ? receipt!.meta.binding.snapshot.messages : [];
      const fromEmail = str(task.email.fromEmail).toLowerCase();
      email = {
        subject: red(task.email.subject),
        threadAsInstinctSawIt: snapshot.slice(-MESSAGES_EACH_SIDE).map(message => ({ at: iso(num(message?.createdAt)), atMs: num(message?.createdAt),
          author: str(message?.fromEmail).toLowerCase() === fromEmail ? "customer" : "our_mailbox", text: cut(red(message?.text), TEXT_MAX).text,
          providerRef: ref(message?.id), ...(message?.id === task.sourceMessageId ? { isTaskMessage: true } : {}) })),
        staffRepliesSent: source.emailSent.filter(sent => sent.threadId === task.email.threadId && (sent.sentAtMs ?? 0) >= receivedAtMs - HOUR)
          .map(sent => ({ at: iso(sent.sentAtMs), atMs: sent.sentAtMs, staff: sent.agentName })),
        receipt: receipt ? { phase: receipt.meta?.phase ?? null, code: receipt.meta?.code ?? null, replyRef: ref(receipt.meta?.providerMessageId) } : null,
      };
      gaps.push("email_thread_limited_to_what_instinct_saw_plus_staff_send_times");
      if (!receipt) gaps.push("email_receipt_missing");
      if (snapshot.length > MESSAGES_EACH_SIDE) gaps.push(`email_thread_truncated (${snapshot.length - MESSAGES_EACH_SIDE} earlier emails not included)`);
    }
    if (task?.call) {
      receipt = source.callReceipts.get(`cc-receipt:v1:${sha(String(task.call.providerCallId ?? ""))}`) ?? null;
      const voice = source.voiceCalls.get(num(task.call.voiceCallId) ?? -1) ?? null;
      const transcript = cut(red(task.call.transcript), TRANSCRIPT_MAX);
      call = {
        provider: "Madison (Vapi)", transcript: transcript.text, transcriptShortened: transcript.truncated,
        callRecord: voice ? { at: iso(msOf(voice.createdAt)), atMs: msOf(voice.createdAt), durationSeconds: num(voice.durationSeconds), outcome: voice.outcome ?? null,
          endedReason: voice.endedReason ?? null, successEvaluation: voice.successEvaluation === null || voice.successEvaluation === undefined ? null : red(voice.successEvaluation), summary: voice.summary ? cut(red(voice.summary), TEXT_MAX).text : null } : null,
        receipt: receipt ? { phase: receipt.meta?.phase ?? null, code: receipt.meta?.code ?? null } : null,
        callbackTaskCount: Array.isArray(task.call.callbackTaskIds) ? task.call.callbackTaskIds.length : 0,
      };
      if (transcript.truncated) gaps.push("call_transcript_shortened");
      if (!voice) gaps.push("call_record_missing");
      if (!receipt) gaps.push("call_receipt_missing");
    }

    // Booking changes (Instinct's proposals, AI runs, staff executions) and their outcomes.
    const actions = entry.actions.map(action => ({ ...action, outcome: actionOutcome(action) }));
    if (actions.some(action => action.outcome === "unknown")) gaps.push("booking_change_record_unreadable");
    const bookingChanges = actions.map(action => {
      const record = action.record ?? {};
      return {
        recordId: action.rowId, outcome: action.outcome, status: record.status ?? null, dismissed: action.cardStatus === "dismissed",
        proposedBy: record.source ?? null, request: deep(record.request), revision: record.revision ?? null,
        executedBy: record.execution?.by?.name ?? null, executedByAi: record.execution?.by?.id === AI_ID, executedAt: iso(num(record.execution?.at)),
        execution: deep(record.execution), verification: deep(record.verification), confirmation: deep(record.confirmation),
        teamNotice: deep(record.teamNotice ?? null), autopilot: deep(record.autopilot ?? null),
        history: (Array.isArray(record.history) ? record.history : []).map((item: any) => ({ action: item?.action ?? null, at: iso(num(item?.at)), atMs: num(item?.at),
          by: item?.actor?.name ?? null, byAi: item?.actor?.id === AI_ID, note: item?.note ? cut(red(item.note), 600).text : null })),
      };
    });

    // Errors and execution results (database records only; server-log diagnostics are never stored).
    const failures = draftFailures(draft);
    if (receipt?.meta?.phase === "failed" || receipt?.meta?.phase === "uncertain" || receipt?.meta?.phase === "suppressed") failures.push(`Receipt phase ${receipt.meta.phase}${receipt.meta.code ? ` / ${receipt.meta.code}` : ""}.`);
    let errorDetail: unknown = null;
    if (draft?.errorMessage) errorDetail = deep(decode(draft.errorMessage) ?? draft.errorMessage);
    else if (draft?.errorCode) gaps.push("error_details_not_stored (only the error code was saved)");
    gaps.push("server_log_diagnostics_not_included (some Instinct diagnostics are written only to the server log)");
    const errors = {
      recorded: failures, processingReceipt: draft ? {
        status: draft.status, errorStage: draft.errorStage, errorCode: draft.errorCode, errorDetail,
        result: deep(draft.capabilityResult), dismissedBy: draft.dismissedBy, dismissedAt: iso(draft.dismissedAtMs),
      } : null,
      replyStatus: task?.reply?.status ?? null,
    };

    // Precise timestamps, and other messages / processing close in time (consecutive texts, overlapping runs, repeats).
    const binding = draft?.binding ?? receipt?.meta?.binding ?? null;
    const taskCreatedMs = row.createdAtMs;
    // Self-check: database times are read as UTC; if the task row's time and the time recorded inside the task disagree,
    // times from the two sources must not be compared directly.
    const createdActivityMs = num((Array.isArray(task?.activity) ? task.activity : []).find((item: any) => item?.action === "created")?.at);
    if (taskCreatedMs !== null && createdActivityMs !== null && Math.abs(taskCreatedMs - createdActivityMs) > 30 * MINUTE) {
      gaps.push(`database_time_offset_suspected (task row time differs from the recorded creation time by ${Math.round((taskCreatedMs - createdActivityMs) / HOUR * 10) / 10} hours)`);
    }
    const processing = timeline([
      { atMs: num(binding?.createdAt), event: "message created at provider", source: "receipt binding" },
      { atMs: receivedAtMs, event: "customer message received", source: "task.receivedAt" },
      { atMs: draft?.createdAtMs, event: "Instinct started processing (receipt created)", source: "madison_sms_drafts.createdAt" },
      { atMs: draft?.sendPolicyEvaluatedAtMs, event: "send policy evaluated", source: "madison_sms_drafts.sendPolicyEvaluatedAt" },
      { atMs: receipt?.createdAtMs, event: "Instinct started processing (receipt created)", source: "receipt row createdAt" },
      { atMs: taskCreatedMs, event: "task created", source: "ops_chat_messages.createdAt" },
      { atMs: draft?.sentAtMs, event: "reply accepted by Quo", source: "madison_sms_drafts.sentAt" },
      { atMs: draft?.deliveredAtMs, event: "reply delivered", source: "madison_sms_drafts.deliveredAt" },
      { atMs: draft?.updatedAtMs, event: `receipt last updated (status ${draft?.status ?? "?"})`, source: "madison_sms_drafts.updatedAt" },
      { atMs: receipt?.lastActivityAt, event: `receipt last updated (phase ${receipt?.meta?.phase ?? "?"})`, source: "receipt lastActivityAt" },
      ...(Array.isArray(task?.activity) ? task.activity : []).map((item: any) => ({ atMs: num(item?.at), event: `task ${item?.action}${item?.actor?.name ? ` by ${item.actor.name}` : ""}`, source: "task.activity" })),
      ...bookingChanges.flatMap(change => change.history.map((item: any) => ({ atMs: item.atMs, event: `booking change #${change.recordId}: ${item.action}${item.by ? ` by ${item.by}` : ""}`, source: "booking change history" }))),
    ]);
    const nearbyCustomer = entries.filter(message => message.author === "customer" && message.providerRef !== sourceRef && Math.abs(message.atMs - receivedAtMs) <= NEARBY_MS)
      .map(message => ({ at: iso(message.atMs), atMs: message.atMs, secondsFromTaskMessage: Math.round((message.atMs - receivedAtMs) / 1000), providerRef: message.providerRef }));
    const sessionIdSet = new Set(customerSessions.map(session => session.id));
    const nearbyReceipts = source.drafts.filter(other => other !== draft && other.sessionId !== null && sessionIdSet.has(other.sessionId)
      && other.createdAtMs !== null && Math.abs(other.createdAtMs - (draft?.createdAtMs ?? receivedAtMs)) <= NEARBY_MS)
      .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0))
      .map(other => ({ receiptId: other.id, messageRef: other.inboundRef, capability: other.capability, status: other.status, errorCode: other.errorCode,
        taskId: num(other.capabilityResult?.taskId), createdAt: iso(other.createdAtMs), updatedAt: iso(other.updatedAtMs), sentAt: iso(other.sentAtMs) }));
    const nearbyTasks = all.filter(other => other !== entry && other.customerKey === entry.customerKey && Math.abs(other.receivedAtMs - receivedAtMs) <= NEARBY_MS)
      .map(other => ({ taskId: other.row.id, createdAt: iso(other.row.createdAtMs), kind: other.kind, excluded: other.excluded }));

    // What staff did.
    const items: any[] = Array.isArray(task?.items) ? task.items : [];
    const after = (ms: number | null | undefined) => typeof ms === "number" && ms >= receivedAtMs - HOUR && ms <= receivedAtMs + STAFF_WINDOW_MS;
    const bookingIdSet = new Set([...customerBookings.map(booking => booking.id), ...actions.map(action => num(action.record?.execution?.bookingId)).filter((id): id is number => !!id)]);
    const bookingActivity = source.bookingActivity.filter(activity => bookingIdSet.has(num(activity.meta?.bookingId) ?? -1) && after(activity.createdAtMs))
      .slice(0, 25).map(activity => ({ at: iso(activity.createdAtMs), atMs: activity.createdAtMs, kind: activity.channel === "booking_notes" ? "note" : activity.quickAction ?? "booking_activity",
        by: activity.authorName, bookingId: num(activity.meta?.bookingId), record: deep(activity.meta) }));
    if (!customerBookings.length && !bookingIdSet.size) gaps.push("no_leadflow_booking_found_for_customer (changes made in Launch27 are not visible here)");
    if (source.bookingActivityTruncated) gaps.push("booking_activity_lookup_hit_its_limit");
    const staff = {
      claimedBy: task?.owner?.name ?? null, claimedAt: iso(num(task?.claimedAt)),
      completedBy: task?.completedBy?.name ?? null, completedAt: iso(num(task?.completedAt)),
      completionNote: task?.completionNote ? cut(red(task.completionNote), TEXT_MAX).text : null,
      stepsTickedByStaff: items.filter(item => item?.completedBy && item.completedBy.id !== AI_ID).map(item => ({ step: red(item.title), by: item.completedBy.name, at: iso(num(item.completedAt)) })),
      bookingChangesByStaff: bookingChanges.filter(change => change.executedBy && !change.executedByAi).map(change => ({ recordId: change.recordId, by: change.executedBy, at: change.executedAt, outcome: change.outcome })),
      bookingActivityAfterTask: bookingActivity,
      textsSentByStaffAfterTask: messages.filter(message => message.author === "staff" && message.atMs >= receivedAtMs).map(message => ({ at: message.at, by: message.authorName, text: message.text })),
      internalNotesAfterTask: messages.filter(message => message.author === "internal_note" && message.atMs >= receivedAtMs).map(message => ({ at: message.at, by: message.authorName, text: message.text })),
    };

    // Did Instinct resolve it later? Never inferred from another reply; only a later AI-verified change of the same kind counts as "possible".
    const later = all.filter(other => other !== entry && other.customerKey === entry.customerKey && other.receivedAtMs > receivedAtMs && other.receivedAtMs - receivedAtMs <= POSSIBLE_DUPLICATE_MS);
    const requestTypes = new Set(actions.map(action => str(action.record?.request?.type)).filter(Boolean));
    const laterAiVerified = later.flatMap(other => other.actions.filter(action => actionOutcome(action) === "verified_by_ai")
      .map(action => ({ taskId: other.row.id, requestType: str(action.record?.request?.type) || null, sameKind: requestTypes.has(str(action.record?.request?.type)) })));
    const instinctAfter = entries.filter(message => (message.author === "instinct" || message.author === "leadflow_ai") && message.atMs > (taskCreatedMs ?? receivedAtMs));
    const laterResolution = {
      resolvedByInstinctLater: laterAiVerified.some(item => item.sameKind) ? "possible" : "not_established",
      explanation: laterAiVerified.some(item => item.sameKind)
        ? "A later task for this customer had a change of the same kind made and verified by LeadFlow AI. Check whether it was the same request."
        : "No record shows Instinct resolving this request later. Instinct sending more replies does not count as resolving it.",
      laterAiVerifiedChanges: laterAiVerified,
      instinctRepliesAfterTask: instinctAfter.length,
      laterTasksForCustomer: later.map(other => ({ taskId: other.row.id, createdAt: iso(other.row.createdAtMs), kind: other.kind, excluded: other.excluded })),
    };

    // Related tasks: the same message (certain) and the same customer within 3 days (possible duplicate).
    const sourceId = str(task?.sourceMessageId);
    const sameMessage = sourceId ? all.filter(other => other !== entry && str(other.task?.sourceMessageId) === sourceId).map(other => ({ taskId: other.row.id, kind: other.kind, excluded: other.excluded })) : [];
    const parentMatch = kind === "leftover_split" ? (Array.isArray(task?.activity) ? task.activity : []).map((item: any) => /from task #(\d+)/.exec(str(item?.note))).find(Boolean) : null;
    const possibleDuplicates = all.filter(other => other !== entry && other.customerKey === entry.customerKey && Math.abs(other.receivedAtMs - receivedAtMs) <= POSSIBLE_DUPLICATE_MS
      && (!sourceId || str(other.task?.sourceMessageId) !== sourceId) && other.kind !== "launch27_change" && other.kind !== "payment_recovery" && other.kind !== "staff_call")
      .map(other => ({ taskId: other.row.id, kind: other.kind, hoursApart: Math.round((other.receivedAtMs - receivedAtMs) / HOUR * 10) / 10, title: red(other.task?.title), excluded: other.excluded }));

    // Generation context: what was recorded at the time (never today's settings).
    const generation = {
      channel: task?.email ? "email" : task?.call ? "madison_call" : "text",
      capability: draft?.capability ?? null,
      capabilityVersion: draft?.capabilityVersion ?? null,
      sendPolicyMode: draft?.sendPolicyMode ?? null, sendPolicyEnabled: draft?.sendPolicyEnabled ?? null,
      autopilotAtTheTime: bookingChanges.map(change => ({ recordId: change.recordId, autopilot: change.autopilot })).filter(item => item.autopilot),
      aiModel: null, aiModelNote: "Not recorded by LeadFlow for Instinct tasks.",
      appVersion: null, appVersionNote: "Not recorded per task. Compare the task time with the code history; today's capabilities may not have existed then.",
    };
    gaps.push("ai_model_not_recorded", "app_version_not_recorded");

    return {
      taskId: row.id, kind, systemFlags: systemFlags(task), customer: { code, phoneLast4: pk ? pk.slice(-4) : null },
      createdAt: iso(taskCreatedMs), createdAtMs: taskCreatedMs, customerMessageAt: iso(receivedAtMs), customerMessageAtMs: receivedAtMs,
      status: task?.status ?? null,
      escalation: {
        instinctTitle: red(task?.title),
        instinctSteps: items.map(item => ({ step: red(item?.title), customerWords: red(item?.evidenceQuote), done: !!item?.completedBy,
          doneBy: item?.completedBy?.name ?? null, doneByAi: item?.completedBy?.id === AI_ID, doneAt: iso(num(item?.completedAt)) })),
        systemReason: bookingChanges.flatMap(change => Array.isArray((change.autopilot as any)?.remaining) ? (change.autopilot as any).remaining : []),
        createdNote: (() => { const note = (Array.isArray(task?.activity) ? task.activity : []).find((item: any) => item?.action === "created")?.note; return note ? cut(red(note), TEXT_MAX).text : null; })(),
      },
      customerRequest: cut(red(task?.sourceText), TEXT_MAX).text,
      instinctReply: { text: cut(red(task?.reply?.text), TEXT_MAX).text, status: task?.reply?.status ?? null, replyRef: ref(task?.reply?.providerMessageId),
        approvedTextDiffers: !!draft?.approvedText && draft.approvedText !== task?.reply?.text },
      outcome: { signals: outcomeSignals(task, actions, failures) },
      bookingChanges, errors, generation,
      timestamps: { processing, nearbyCustomerMessages: nearbyCustomer, nearbyProcessingReceipts: nearbyReceipts, nearbyTasksForCustomer: nearbyTasks,
        secondsFromMessageToTask: taskCreatedMs !== null ? Math.round((taskCreatedMs - receivedAtMs) / 1000) : null },
      conversation: { messages, omittedBefore: window.omittedBefore, omittedAfter: window.omittedAfter, taskMessageFound: window.anchorFound },
      email, call, staff, laterResolution,
      related: { sameMessage, leftoverOfTaskId: parentMatch ? Number(parentMatch[1]) : null,
        leftoverTaskIds: all.filter(other => other.kind === "leftover_split" && (Array.isArray(other.task?.activity) ? other.task.activity : []).some((item: any) => str(item?.note).includes(`from task #${row.id},`))).map(other => other.row.id),
        possibleDuplicates },
      gaps,
    };
  });

  // Groups of related tasks among the included ones (the same message = certain; same customer within 3 days = possible).
  const groups: Array<{ kind: "same_message" | "possible_same_request"; taskIds: number[] }> = [];
  const seen = new Set<string>();
  for (const task of tasksOut) {
    const sameIds = [task.taskId, ...task.related.sameMessage.filter(other => !other.excluded).map(other => other.taskId)].sort((a, b) => a - b);
    if (sameIds.length > 1 && !seen.has(`m:${sameIds.join(",")}`)) { seen.add(`m:${sameIds.join(",")}`); groups.push({ kind: "same_message", taskIds: sameIds }); }
    const possibleIds = [task.taskId, ...task.related.possibleDuplicates.filter(other => !other.excluded).map(other => other.taskId)].sort((a, b) => a - b);
    if (possibleIds.length > 1 && !seen.has(`p:${possibleIds.join(",")}`)) { seen.add(`p:${possibleIds.join(",")}`); groups.push({ kind: "possible_same_request", taskIds: possibleIds }); }
  }

  const covered = tasksOut.map(task => task.createdAtMs).filter((ms): ms is number => ms !== null);
  const kinds = new Map<string, number>();
  for (const task of tasksOut) kinds.set(task.kind, (kinds.get(task.kind) ?? 0) + 1);
  return {
    report: "AI Improvement Review", schemaVersion: REVIEW_SCHEMA_VERSION,
    generatedAt: iso(generatedAtMs), timeZoneNote: "All times are UTC (ISO 8601, millisecond precision). LeadFlow's business time zone is America/New_York. Database times are read as UTC; a task gets the gap database_time_offset_suspected if that does not match the times recorded inside it.",
    requested: source.limit, returned: tasksOut.length,
    coveredFrom: covered.length ? iso(Math.min(...covered)) : null, coveredTo: covered.length ? iso(Math.max(...covered)) : null,
    fewerThanRequested: tasksOut.length < source.limit
      ? (source.scanStoppedAtMax ? `Stopped after reading ${SCAN_MAX} tasks.` : "There are fewer matching tasks than requested.") : null,
    summary: {
      byKind: Object.fromEntries(kinds), open: tasksOut.filter(task => task.status !== "done").length, done: tasksOut.filter(task => task.status === "done").length,
      tasksRead: source.scanned.length, excluded: Object.fromEntries(excludedCounts),
      relatedGroups: { sameMessage: groups.filter(group => group.kind === "same_message").length, possibleSameRequest: groups.filter(group => group.kind === "possible_same_request").length },
    },
    rules: {
      included: "Instinct tasks for customer texts, emails and Madison calls (with their extra-change and leftover tasks), reply-failure reviews, unknown-line messages, ETA waits, and Handled-by-Instinct cards that still needed staff. Open and done, newest first.",
      excluded: "Launch27 change alerts; tasks from staff phone calls; tasks LeadFlow AI finished by itself (every booking change resolved by the AI, or every step ticked by it). Manually created staff tasks are stored elsewhere and never read.",
      anonymised: "Customers are C-01, C-02… (with the last 4 phone digits). Names, phone numbers, emails, street addresses, unit numbers, access codes, links (host kept), payment IDs, tokens and credentials are removed, including inside nested records and error details. Staff names are kept. Outside message IDs are replaced by short references (ref-…) that match across the file. Redaction is pattern-based: an unusual name or address may slip through.",
      readOnly: "Made with read-only database lookups. Nothing was changed, sent or charged.",
    },
    fieldGuide: {
      kind: "What created the task: sms, sms_extra_change (one text asked for several booking changes), email, madison_call, leftover_split (requests left after LeadFlow AI made a change), eta_wait, handled_work, other.",
      systemFlags: "System-made situations: reply_failure_review, holding_reply_sent (Instinct couldn't write a reply), part_of_reply_dropped, salesperson_booking_failed, eta_wait.",
      "escalation.instinctSteps": "The checklist Instinct wrote, with the customer's words it quoted.",
      "escalation.systemReason": "What LeadFlow AI recorded as left for staff when it tried a booking change.",
      "outcome.signals": "Separate facts: instinct_claimed_completed and instinct_promised_follow_up are wording checks on the reply only; verified_successful_execution and failed_execution come from the booking-change record; staff_completed comes from the task and booking-change records; unknown_outcome means no record shows the result.",
      "bookingChanges[].outcome": "verified_by_ai, verified_after_staff_change, failed, changed_not_verified, not_changed_dismissed, not_changed_closed, not_changed_waiting, unknown.",
      "timestamps.processing": "Every recorded time for the task's processing, in order (message, receipt, task, reply, booking-change steps, staff actions).",
      "timestamps.nearby*": `Other customer messages, Instinct processing receipts and tasks for the same customer within ${NEARBY_MS / MINUTE} minutes (consecutive messages, overlapping processing, duplicate runs).`,
      conversation: `Up to ${MESSAGES_EACH_SIDE} text messages before and after the task's message, from all the customer's saved conversations. author: customer, instinct, leadflow_ai (autopilot), other_ai (Madison etc.), staff (name kept), internal_note, system, unknown (older automatic texts saved without an author).`,
      staff: `What staff did: claim, completion note, steps ticked, booking changes, booking activity and notes on the customer's LeadFlow bookings within ${STAFF_WINDOW_MS / DAY} days, and texts staff sent.`,
      laterResolution: "resolvedByInstinctLater is 'possible' only when a later task for the customer had a change of the same kind made and verified by LeadFlow AI within 3 days; otherwise 'not_established'. More replies from Instinct never count.",
      "related.sameMessage": "Other tasks made from the very same customer message (certain).",
      "related.possibleDuplicates": "Other tasks for the same customer within 3 days from different messages (possible repeats of the same request).",
      gaps: "Records that are missing, shortened or never stored for this task. Treat anything listed here as unknown, not as fine.",
      generation: "What was recorded at the time (capability, send policy, autopilot run). The AI model and app version are not recorded per task.",
    },
    readErrors: source.readErrors,
    groups,
    tasks: tasksOut,
  };
}
export type ImprovementReview = ReturnType<typeof buildReview>;

export async function runImprovementReview(db: Executor, limit: number, now = Date.now()): Promise<ImprovementReview & { tookMs: number }> {
  const started = Date.now();
  const source = await readReviewSource(db, limit, now);
  return { ...buildReview(source), tookMs: Date.now() - started };
}
