// AI Handling Audit (owner-approved 2026-12-05): a READ-ONLY report of the customer tasks Instinct created and whether
// LeadFlow AI finished them on its own. Only SELECTs: nothing is written, sent, or asked of the AI.
// A request = one Claude customer task (texts, emails, Madison's calls, staff calls). Questions Instinct answered fully in
// its reply never become tasks, so they are not counted. "Handled by AI" = the card's existing Done state (autopilot
// outcome "resolved"). Everything else needed staff; the reason is the one LeadFlow AI recorded, or why it did not try.
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { easternDateIso } from "../shared/easternTime";
import { autopilotSettingFor, bookingActionKey, bookingActionRecordSchema, type BookingActionRecord } from "../shared/claudeBookingActions";
import { CLAUDE_CUSTOMER_TASK_ACTION, isLaunch27ChangeTask, isPaymentRecoveryTask } from "../shared/claudeCustomerTasks";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export const AUDIT_MAX_DAYS = 92;
export const AUDIT_MAX_TASKS = 5000;
const DAY_MS = 86_400_000;

export type AuditChannel = "Text" | "Email" | "Madison call" | "Staff call";
export interface AuditRow {
  taskId: number; date: string; receivedAt: number; channel: AuditChannel; customerName: string | null; customerPhone: string | null;
  taskTitle: string; items: string[]; customerRequest: string; aiResponse: string;
  actionAttempted: string | null; actionStatus: string | null; handledByAi: boolean; reasons: string[];
  complaint: boolean; payment: boolean;
}
export interface AuditFilters { excludeComplaints: boolean; excludePayment: boolean }
export interface AuditCount { label: string; count: number }
export interface AuditReport {
  from: string; to: string; total: number; handledByAi: number; neededStaff: number; resolutionRate: number | null;
  excludedComplaints: number; excludedPayment: number; reasons: AuditCount[]; missingCapabilities: AuditCount[];
  rows: AuditRow[]; truncated: boolean; complaintLabelsRead: boolean;
}

export const ACTION_LABELS: Record<BookingActionRecord["request"]["type"], string> = {
  reschedule_visit: "Reschedule", cancel_visit: "Cancel", skip_visit: "Skip a cleaning", update_instructions: "Add instructions or notes",
  reassign_team: "Change the team", book_again: "Book again",
};
export const NO_ACTION_REASON = "No automatic action exists for this kind of request";
export const CHANNEL_NOT_AUTOMATIC = "AI doesn't make booking changes from emails or staff calls";
export const NOT_ALLOWED_ON_ITS_OWN = "AI is not allowed to make this kind of change on its own";
export const DID_NOT_RUN = "AI did not try on its own (its switch is off in Settings, or staff acted first)";

/** Reasons LeadFlow AI saves with extra detail (team names, errors, item titles) are counted under one heading. */
export function reasonGroup(reason: string): string {
  if (/^Still to do:/.test(reason)) return "Other parts of the request were left for staff";
  if (/^Not verified/.test(reason)) return "The change could not be verified";
  if (/^The change could not be made/.test(reason)) return "The change could not be made (error)";
  if (/ was not texted: |^The text to .* may have been sent/.test(reason)) return "The team text was not sent, or may not have been";
  if (/^The customer confirmation (was not sent|may have been sent)/.test(reason)) return "The customer confirmation was not sent, or may not have been";
  return reason;
}

const COMPLAINT_WORDS = /\bcomplain/i;
const PAYMENT_WORDS = /\b(cards?|payments?|pay|paid|charges?|charged|charging|refunds?|refunded|invoices?|invoiced|billing|billed|bills?|receipts?)\b/i;
export const isPaymentRelated = (text: string) => PAYMENT_WORDS.test(text);

const decode = (value: unknown): any => {
  if (typeof value !== "string") return value ?? null;
  try { return JSON.parse(value); } catch { return null; }
};
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
const str = (value: unknown): string => typeof value === "string" ? value : "";

function channelOf(task: any): AuditChannel {
  if (task?.email) return "Email";
  if (task?.call) return task.call.provider === "openphone" ? "Staff call" : "Madison call";
  return "Text";
}
/** The sourceKey the existing complaint label (team_quality_incidents) uses for this task's message or call. */
export function complaintKeyOf(task: any): string | null {
  const id = str(task?.sourceMessageId);
  if (!id) return null;
  if (task.email) return `email:msg:${id}`;
  if (task.call) return task.call.provider === "openphone" ? `call:openphone:${id}` : `call:vapi:${id}`;
  return `sms:${id}`;
}

/** One task and its booking-change record (if any) → one audit row. Pure. */
export function toAuditRow(taskId: number, createdAtMs: number, taskValue: unknown, actionValue: unknown, labelled: Set<string>): AuditRow | null {
  const task = (decode(taskValue) as any)?.task;
  if (!task || typeof task !== "object") return null;
  const parsed = actionValue == null ? null : bookingActionRecordSchema.safeParse(decode(actionValue));
  const record = parsed?.success ? parsed.data : null;
  const channel = channelOf(task);
  const receivedAt = Number.isFinite(task.receivedAt) ? Number(task.receivedAt) : createdAtMs;
  const items = Array.isArray(task.items) ? task.items.map((item: any) => str(item?.title)).filter(Boolean) : [];
  const customerRequest = str(task.sourceText), title = str(task.title);
  const handledByAi = record?.autopilot?.outcome === "resolved";
  let reasons: string[] = [];
  if (!handledByAi) {
    if (!record) reasons = [NO_ACTION_REASON];
    else if (record.autopilot) reasons = record.autopilot.remaining.length ? [...record.autopilot.remaining] : [DID_NOT_RUN];
    else if (channel === "Email" || channel === "Staff call") reasons = [CHANNEL_NOT_AUTOMATIC];
    else if (!autopilotSettingFor(record.request)) reasons = [NOT_ALLOWED_ON_ITS_OWN];
    else reasons = [DID_NOT_RUN];
  }
  const key = complaintKeyOf(task);
  const words = [customerRequest, title, ...items].join("\n");
  return {
    taskId, date: easternDateIso(new Date(receivedAt)), receivedAt, channel,
    customerName: typeof task.customerName === "string" ? task.customerName : null,
    customerPhone: typeof task.customerPhone === "string" ? task.customerPhone : null,
    taskTitle: title, items, customerRequest, aiResponse: str(task.reply?.text),
    actionAttempted: record ? ACTION_LABELS[record.request.type] ?? record.request.type : null,
    actionStatus: record ? (record.autopilot ? `${record.status} (AI: ${record.autopilot.outcome})` : record.status) : null,
    handledByAi, reasons,
    complaint: (key !== null && labelled.has(key)) || COMPLAINT_WORDS.test(words),
    payment: isPaymentRelated(words),
  };
}

const count = (values: string[]): AuditCount[] => {
  const map = new Map<string, number>();
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
  return Array.from(map, ([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};
const itemKey = (title: string) => title.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();

/** Totals, reasons and missing capabilities for the rows, after the chosen exclusions. Pure. */
export function summarize(all: AuditRow[], filters: AuditFilters, from: string, to: string, extra: { truncated: boolean; complaintLabelsRead: boolean }): AuditReport {
  const excludedComplaints = filters.excludeComplaints ? all.filter(row => row.complaint).length : 0;
  const excludedPayment = filters.excludePayment ? all.filter(row => row.payment && !(filters.excludeComplaints && row.complaint)).length : 0;
  const rows = all.filter(row => !(filters.excludeComplaints && row.complaint) && !(filters.excludePayment && row.payment));
  const staff = rows.filter(row => !row.handledByAi);
  const handled = rows.length - staff.length;
  return {
    from, to, total: rows.length, handledByAi: handled, neededStaff: staff.length,
    resolutionRate: rows.length ? Math.round((handled / rows.length) * 1000) / 10 : null,
    excludedComplaints, excludedPayment,
    reasons: count(staff.flatMap(row => Array.from(new Set(row.reasons.map(reasonGroup))))),
    // What staff had to do: the change type AI tried, or (no automatic action) the checklist items as the AI wrote them.
    missingCapabilities: count(staff.flatMap(row => row.actionAttempted ? [row.actionAttempted]
      : Array.from(new Set((row.items.length ? row.items : [row.taskTitle]).map(itemKey).filter(Boolean))))),
    rows, ...extra,
  };
}

export function validRange(from: string, to: string): boolean {
  const ok = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!ok(from) || !ok(to) || from > to) return false;
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS < AUDIT_MAX_DAYS;
}

/** Reads the tasks for the Eastern dates from..to (inclusive). SELECT only. */
export async function readAuditRows(db: Db, from: string, to: string): Promise<{ rows: AuditRow[]; truncated: boolean; complaintLabelsRead: boolean }> {
  // A wider window on the indexed createdAt (a day either side for time zones), then the exact Eastern dates below.
  const start = new Date(Date.parse(`${from}T00:00:00Z`) - DAY_MS), end = new Date(Date.parse(`${to}T00:00:00Z`) + 2 * DAY_MS);
  const tasks = rowsOf(await db.execute(sql`SELECT t.id, t.createdAt, t.metadata AS taskMeta, a.metadata AS actionMeta
    FROM ops_chat_messages t
    LEFT JOIN ops_chat_messages a ON a.activeDedupKey = CONCAT(${bookingActionKey(0).slice(0, -1)}, t.id)
    WHERE t.quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} AND t.createdAt >= ${start} AND t.createdAt < ${end}
    ORDER BY t.id DESC LIMIT ${AUDIT_MAX_TASKS + 1}`));
  const truncated = tasks.length > AUDIT_MAX_TASKS;
  const kept = tasks.slice(0, AUDIT_MAX_TASKS);
  const keys = Array.from(new Set(kept.map(row => complaintKeyOf((decode(row.taskMeta) as any)?.task)).filter((key): key is string => !!key)));
  const labelled = new Set<string>();
  let complaintLabelsRead = true;
  try {
    for (let i = 0; i < keys.length; i += 500) {
      const chunk = keys.slice(i, i + 500);
      for (const row of rowsOf(await db.execute(sql`SELECT sourceKey FROM team_quality_incidents
        WHERE sourceKey IN (${sql.join(chunk.map(key => sql`${key}`), sql`, `)})`))) labelled.add(String(row.sourceKey));
    }
  } catch (error) {
    complaintLabelsRead = false; // the word rule still applies; the page says the labels could not be read
    console.warn("[AiHandlingAudit] complaint labels not read:", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
  }
  const rows: AuditRow[] = [];
  for (const row of kept) {
    // "Changed in Launch27" tasks (owner, 2026-12-15) are not AI work.
    if (isLaunch27ChangeTask((decode(row.taskMeta) as any)?.task)) continue;
    // Nor are "Payment declined" tasks (owner, 2026-12-16).
    if (isPaymentRecoveryTask((decode(row.taskMeta) as any)?.task)) continue;
    const createdAtMs = row.createdAt instanceof Date ? row.createdAt.getTime() : Date.parse(String(row.createdAt));
    const audit = toAuditRow(Number(row.id), createdAtMs, row.taskMeta, row.actionMeta, labelled);
    if (audit && audit.date >= from && audit.date <= to) rows.push(audit);
  }
  return { rows, truncated, complaintLabelsRead };
}

export async function buildAuditReport(db: Db, from: string, to: string, filters: AuditFilters): Promise<AuditReport> {
  const { rows, ...extra } = await readAuditRows(db, from, to);
  return summarize(rows, filters, from, to, extra);
}

// ── CSV export: names, phone numbers, emails, addresses, apartment numbers and access codes removed. ──
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function redactText(text: string, names: Array<string | null | undefined> = []): string {
  // Emails first, so a name inside an email address can't leave the rest of the address behind.
  let out = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
  const parts = new Set<string>();
  for (const name of names) {
    const full = (name ?? "").trim();
    if (full.length >= 3) parts.add(full);
    for (const part of full.split(/\s+/)) if (part.replace(/[^A-Za-z]/g, "").length >= 3) parts.add(part);
  }
  for (const part of Array.from(parts).sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(`\\b${escapeRe(part)}\\b`, "gi"), "[name]");
  return out
    .replace(/(\+?1[ .-]?)?\(?\b[0-9]{3}\)?[ .-]*[0-9]{3}[ .-]*[0-9]{4}\b/g, "[phone]")
    .replace(/\b[0-9]{1,6}[a-z]?\s+(?:[a-z0-9.'-]+\s+){0,4}(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|ct|court|pl|place|way|ter|terrace|pkwy|parkway|cir|circle|hwy|highway|sq|square|row|trl|trail)\b[^,\n]*/gi, "[address]")
    .replace(/\b(?:apt|apartment|unit|suite|ste)\.?\s*#?\s*[a-z0-9-]+/gi, "[unit]")
    .replace(/\b(codes?|gate|lock ?box|alarm|garage|keypad|pin|password|passcode|combination|combo)\b([^0-9a-z]{0,12}(?:is|=|:)?[^0-9a-z]{0,6})[#*]?[0-9a-z]*[0-9][0-9a-z#*]*/gi, "$1 [code]")
    // Any other 4-8 digit number (codes, zip codes); years such as 2026 stay.
    .replace(/#?\b(?!(?:19|20)[0-9]{2}\b)[0-9]{4,8}\b/g, "[number]");
}
const cell = (value: string | number | null) => {
  let text = value === null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // never a spreadsheet formula
  return `"${text.replace(/"/g, '""')}"`;
};
export const CSV_HEADER = ["Task ID", "Date (ET)", "Channel", "Handled by AI", "Customer request", "AI response", "Action attempted",
  "Action status", "Reason AI could not complete", "Task", "Complaint", "Payment"];
export function auditCsv(rows: AuditRow[]): string {
  const lines = [CSV_HEADER.map(cell).join(",")];
  for (const row of rows) {
    const r = (text: string) => redactText(text, [row.customerName]);
    lines.push([row.taskId, row.date, row.channel, row.handledByAi ? "Yes" : "No", r(row.customerRequest), r(row.aiResponse),
      row.actionAttempted, row.actionStatus, r(row.reasons.join(" | ")), r([row.taskTitle, ...row.items].join(" | ")),
      row.complaint ? "Yes" : "No", row.payment ? "Yes" : "No"].map(cell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
