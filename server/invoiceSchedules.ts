/**
 * Invoices on a schedule (owner-approved 2026-12-25, "Approve with defaults"): "create an invoice every week for <customer>
 * and automatically email it to her and set up an email reminder until the invoice is paid".
 *
 * - A board teammate drafts a set-up (weekly, or one invoice now); a card shows exactly what will happen, and nothing is
 *   created or emailed until someone presses Confirm (an admin, the same people who can issue invoices today).
 * - Weekly: every Monday morning (New York time) the set-up bills the Monday-to-Sunday before, due 7 days later, through
 *   the existing invoice service (the customer's actual unpaid cleanings, the same Stripe pay page) and emails it through
 *   the existing Gmail send with its own double-send record. A week is billed at most once (invoice_schedule_runs' key).
 * - Reminders: once an invoice is past due, an email every 3 days until it is paid or voided (approved wording below).
 * - Every new invoice is posted on the board with its PDF (the same file card as the teammates' write-ups) and its link
 *   (owner, 2026-12-25: "a pdf created of the invoice ... and a link to it posted in chat with the pdf").
 * Tables: invoice_schedules, invoice_schedule_runs, invoice_reminders (migrations 0097-0099). Nothing else writes them.
 */
import { createHash } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { InvoiceError, type InvoiceClient, type InvoiceExistingSummary, type InvoiceService, type PayableInvoice } from "../shared/payableInvoice";
import { InvoiceMailOutbox } from "./payableInvoiceMailOutbox";

export const INVOICE_DEFAULTS = { weekday: 1, dueDays: 7, remindEveryDays: 3 } as const;
export type ScheduleKind = "weekly" | "once";
export type ScheduleStatus = "draft" | "active" | "paused" | "stopped" | "done" | "cancelled";
export type Place = { channel: string; threadParentId: number | null; teammate: string };

export type InvoiceSchedule = {
  id: number; kind: ScheduleKind; status: ScheduleStatus; clientName: string; clientPhone: string; clientEmail: string;
  weekday: number; dueDays: number; remind: boolean; remindEveryDays: number; periodFrom: string | null; periodTo: string | null;
  firstRunDate: string | null; channel: string; threadParentId: number | null; teammate: string; requestedBy: string | null;
  confirmedBy: string | null; createdAtMs: number; updatedAtMs: number; confirmedAtMs: number | null;
};

export type InvoiceAutomationDeps = {
  pool: () => Promise<Pool>;
  service: {
    lookup(phone: string, email: string, from: string, to: string): Promise<{ client: InvoiceClient | null; services: InvoiceService[]; reviewHash: string }>;
    issue(input: { requestId: string; clientId: number; phone?: string; email?: string; from: string; to: string; serviceIds: string[]; confirmedUnpaid: true; dueDate: string; reviewHash: string }): Promise<{ invoice: PayableInvoice; url: string }>;
    adminInvoice(invoiceId: number): Promise<{ invoice: PayableInvoice; client: InvoiceClient; url: string }>;
  };
  /** Stripe and the invoice link secret are set up (the same check as the Invoices page's Issue button). */
  paymentsReady: () => boolean;
  /** The existing invoice email (PDF attached), unchanged. */
  sendInvoice: (invoice: PayableInvoice, url: string, to: string) => Promise<{ messageId: string }>;
  /** A plain email (the reminder). */
  sendEmail: (message: { to: string; subject: string; bodyHtml: string }) => Promise<{ messageId: string }>;
  /** The invoice PDF stored like a chat file; null when it can't be stored (the post then goes without it). */
  storePdf: (invoice: PayableInvoice, url: string) => Promise<{ url: string; name: string } | null>;
  /** A teammate's message on a board; dedupKey makes it once only. */
  post: (place: Place, body: string, extras?: { mediaUrl?: string | null; metadata?: Record<string, unknown> | null; dedupKey?: string }) => Promise<number | null>;
  now: () => number;
};

// ─── Dates (New York) ─────────────────────────────────────────────────────────────────────────────────────────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isDate = (value: unknown): value is string => typeof value === "string" && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
export function easternDate(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
/** 0 = Sunday … 6 = Saturday. */
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** The first given weekday strictly after date. */
export function nextWeekdayAfter(date: string, weekday: number): string {
  return addDays(date, ((weekday - weekdayOf(date) + 6) % 7) + 1);
}
/** The latest given weekday on or before date. */
export function latestWeekdayOnOrBefore(date: string, weekday: number): string {
  return addDays(date, -((weekdayOf(date) - weekday + 7) % 7));
}
/** A weekly invoice sent on sendDate bills the 7 days before it (sent Monday: the Monday to Sunday before). */
export const weeklyPeriod = (sendDate: string) => ({ from: addDays(sendDate, -7), to: addDays(sendDate, -1) });
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
export const shortDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
export const periodLabel = (from: string, to: string) => from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`;
export const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320;

/** A UUID made from the parts, so a retry of the same step reuses the same invoice / email record. */
export function requestIdFor(...parts: Array<string | number>): string {
  const hex = createHash("sha256").update(parts.join(":")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** What the invoice still owes (the same sum the Invoices page shows). */
export function invoiceBalance(invoice: Pick<PayableInvoice, "lines">) {
  const total = invoice.lines.reduce((sum, line) => sum + line.amountCents, 0);
  const paid = invoice.lines.reduce((sum, line) => sum + line.paidCents, 0);
  return { total, paid, balance: Math.max(0, total - paid) };
}

// ─── Reminder email (owner-approved wording, 2026-12-25) ──────────────────────────────────────────────────────────────

const escape = (value: string) => value.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : "there";
}
export function reminderEmail(invoice: PayableInvoice, url: string, to: string): { to: string; subject: string; bodyHtml: string } {
  const amount = money(invoiceBalance(invoice).balance);
  const subject = `Reminder: invoice ${invoice.number} from Maids in Black`;
  const bodyHtml = [
    `<p>Hi ${escape(firstName(invoice.clientName))}, a friendly reminder that invoice ${escape(invoice.number)} for ${escape(periodLabel(invoice.from, invoice.to))} (${amount}) is still open. You can view and pay it here: <a href="${escape(url)}">${escape(url)}</a>. If you've already paid, thank you, and please ignore this note.</p>`,
    "<p>Maids in Black</p>",
  ].join("\n");
  return { to, subject, bodyHtml };
}

// ─── Rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const num = (value: unknown) => Number(value ?? 0);
const numOrNull = (value: unknown) => value == null ? null : Number(value);
function scheduleFrom(row: RowDataPacket): InvoiceSchedule {
  return {
    id: num(row.id), kind: row.kind === "once" ? "once" : "weekly", status: String(row.status) as ScheduleStatus,
    clientName: String(row.clientName ?? ""), clientPhone: String(row.clientPhone ?? ""), clientEmail: String(row.clientEmail ?? ""),
    weekday: num(row.weekday), dueDays: num(row.dueDays), remind: num(row.remind) === 1, remindEveryDays: num(row.remindEveryDays),
    periodFrom: row.periodFrom ?? null, periodTo: row.periodTo ?? null, firstRunDate: row.firstRunDate ?? null,
    channel: String(row.channel ?? "command"), threadParentId: numOrNull(row.threadParentId), teammate: String(row.teammate ?? "Maya"),
    requestedBy: row.requestedBy ?? null, confirmedBy: row.confirmedBy ?? null, createdAtMs: num(row.createdAtMs), updatedAtMs: num(row.updatedAtMs),
    confirmedAtMs: numOrNull(row.confirmedAtMs),
  };
}
export async function readSchedule(pool: Pool, id: number): Promise<InvoiceSchedule | null> {
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT * FROM invoice_schedules WHERE id = ? LIMIT 1", [id]);
  return rows[0] ? scheduleFrom(rows[0]) : null;
}

// ─── Drafting (the teammate's tool) ───────────────────────────────────────────────────────────────────────────────────

export type SetupInput = {
  kind: ScheduleKind; name: string; phone: string; email: string; weekday?: number; remind?: boolean; from?: string; to?: string;
  place: Place; requestedBy: string | null;
};
export type Preview = { from: string; to: string; cleanings: Array<{ date: string; description: string; amountCents: number }>; totalCents: number;
  skipped: Array<{ date: string; reason: string }> };

function billable(services: InvoiceService[]) {
  const rows = services.filter(service => service.eligible && service.amountCents > 0);
  return { rows, total: rows.reduce((sum, row) => sum + row.amountCents, 0),
    skipped: services.filter(service => !rows.includes(service)).map(service => ({ date: service.date, reason: service.reason || "Not billable" })) };
}
async function preview(deps: InvoiceAutomationDeps, phone: string, email: string, from: string, to: string): Promise<Preview> {
  const { services } = await deps.service.lookup(phone, email, from, to);
  const { rows, total, skipped } = billable(services);
  return { from, to, cleanings: rows.map(row => ({ date: row.date, description: row.description, amountCents: row.amountCents })), totalCents: total, skipped: skipped.slice(0, 10) };
}

/** Saves a draft set-up (nothing is created or emailed) and says what the card will show. */
export async function draftInvoiceSetup(deps: InvoiceAutomationDeps, input: SetupInput): Promise<{ ok: true; id: number; preview: Preview; invoice?: { invoice: PayableInvoice; url: string } } | { ok: false; reason: string }> {
  const email = input.email.trim().toLowerCase();
  const phone = input.phone.replace(/\D/g, "").replace(/^1(\d{10})$/, "$1").slice(0, 20);
  const name = input.name.trim().slice(0, 255);
  if (!validEmail(email)) return { ok: false, reason: "I need the customer's email address to send invoices. Look it up first (find_customer / read_customer)." };
  if (!name) return { ok: false, reason: "Give the customer's name." };
  const today = easternDate(deps.now());
  const weekday = input.weekday ?? INVOICE_DEFAULTS.weekday;
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return { ok: false, reason: "The weekday is 0 (Sunday) to 6 (Saturday)." };
  let from: string, to: string;
  if (input.kind === "once") {
    if (!isDate(input.from) || !isDate(input.to) || input.from > input.to) return { ok: false, reason: "Give the dates to bill: from and to (YYYY-MM-DD)." };
    if (daysBetween(input.from, input.to) > 366) return { ok: false, reason: "One invoice covers a year at most." };
    from = input.from; to = input.to;
  } else {
    // What last week would have been: shown on the card as an example of what a weekly invoice holds.
    ({ from, to } = weeklyPeriod(latestWeekdayOnOrBefore(today, weekday)));
  }
  let shown: Preview;
  try { shown = await preview(deps, phone, email, from, to); }
  catch (error) { return { ok: false, reason: error instanceof InvoiceError ? error.message : "I couldn't read that customer's cleanings." }; }
  if (input.kind === "once" && !shown.cleanings.length) {
    return { ok: false, reason: `There's nothing to invoice for ${name} from ${periodLabel(from, to)}: no unpaid cleanings found${shown.skipped.length ? ` (${shown.skipped.map(s => `${s.date}: ${s.reason}`).join("; ")})` : ""}.` };
  }
  const now = deps.now();
  const pool = await deps.pool();
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO invoice_schedules (kind, status, clientName, clientPhone, clientEmail, weekday, dueDays, remind, remindEveryDays, periodFrom, periodTo,
      channel, threadParentId, teammate, requestedBy, createdAtMs, updatedAtMs) VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.kind, name, phone, email, weekday, INVOICE_DEFAULTS.dueDays, input.remind === false ? 0 : 1, INVOICE_DEFAULTS.remindEveryDays,
      input.kind === "once" ? from : null, input.kind === "once" ? to : null, input.place.channel.slice(0, 64), input.place.threadParentId,
      input.place.teammate.slice(0, 64), input.requestedBy?.slice(0, 255) ?? null, now, now]);
  if (input.kind === "once") {
    // The owner checks the real PDF and link before Confirm (owner, 2026-12-25: "i can't confirm if i can't see it"): a one-off
    // draft makes the invoice now, not emailed. Confirm and send emails this same invoice; Cancel leaves it unsent.
    const made = await makeDraftInvoice(deps, result.insertId, { phone, email, from, to, dueDate: addDays(today, INVOICE_DEFAULTS.dueDays) });
    if ("reason" in made) {
      await moveStatus(deps, result.insertId, ["draft"], "cancelled");
      return { ok: false, reason: `I couldn't make the invoice: ${made.reason} Nothing was sent.` };
    }
    return { ok: true, id: result.insertId, preview: shown, invoice: made };
  }
  return { ok: true, id: result.insertId, preview: shown };
}

/** A one-off draft's invoice: made (same request id Confirm would use), recorded as a 'draft' run, never emailed here. */
async function makeDraftInvoice(deps: InvoiceAutomationDeps, scheduleId: number, d: { phone: string; email: string; from: string; to: string; dueDate: string }):
  Promise<{ invoice: PayableInvoice; url: string } | { reason: string }> {
  if (!deps.paymentsReady()) return { reason: "invoice payments aren't set up on this server." };
  try {
    const lookup = await deps.service.lookup(d.phone, d.email, d.from, d.to);
    const { rows } = billable(lookup.services);
    const issued = await deps.service.issue({ requestId: requestIdFor("invoice-schedule", scheduleId, d.from), clientId: lookup.client?.id ?? 0,
      phone: d.phone || undefined, email: d.email, from: d.from, to: d.to, serviceIds: rows.map(row => row.id), confirmedUnpaid: true, dueDate: d.dueDate,
      reviewHash: lookup.reviewHash });
    const pool = await deps.pool();
    const now = deps.now();
    await pool.execute("INSERT INTO invoice_schedule_runs (scheduleId, periodFrom, periodTo, state, invoiceId, createdAtMs, updatedAtMs) VALUES (?, ?, ?, 'draft', ?, ?, ?)",
      [scheduleId, d.from, d.to, issued.invoice.id, now, now]);
    return issued;
  } catch (error) {
    return { reason: error instanceof InvoiceError ? error.message : "the invoice couldn't be created." };
  }
}

// ─── The card (view, Confirm, Cancel, Pause, Resume, Stop) ─────────────────────────────────────────────────────────────

export type RunView = { periodFrom: string; periodTo: string; state: string; invoiceId: number | null; invoiceNumber: string | null; note: string | null; atMs: number };
export type SetupView = InvoiceSchedule & { weekdayName: string; nextRun: { sendDate: string; from: string; to: string } | null; runs: RunView[]; preview: Preview | null;
  /** A one-off draft's invoice (made, not emailed): shown on the card with its PDF and link before Confirm. */
  draftInvoice: { id: number; number: string; url: string } | null };

export function nextRunFor(schedule: Pick<InvoiceSchedule, "kind" | "status" | "weekday" | "firstRunDate">, today: string): { sendDate: string; from: string; to: string } | null {
  if (schedule.kind !== "weekly" || (schedule.status !== "active" && schedule.status !== "draft")) return null;
  // A draft starts on the next send day after Confirm; a running one sends next on its first day or the next send day.
  const upcoming = nextWeekdayAfter(today, schedule.weekday);
  const sendDate = schedule.status === "active" && schedule.firstRunDate && schedule.firstRunDate > today ? schedule.firstRunDate : upcoming;
  return { sendDate, ...weeklyPeriod(sendDate) };
}

/** `allRuns`: every run, not the newest 12 (the AI teammates' invoice_status; owner, 2026-12-27: "Remove the caps that hide data"). */
export async function setupView(deps: InvoiceAutomationDeps, id: number, withPreview = false, allRuns = false): Promise<SetupView | null> {
  const pool = await deps.pool();
  const schedule = await readSchedule(pool, id);
  if (!schedule) return null;
  const [runs] = await pool.execute<RowDataPacket[]>(
    `SELECT r.periodFrom, r.periodTo, r.state, r.invoiceId, r.note, r.updatedAtMs, i.number FROM invoice_schedule_runs r
      LEFT JOIN payable_invoices i ON i.id = r.invoiceId WHERE r.scheduleId = ? ORDER BY r.periodFrom DESC${allRuns ? "" : " LIMIT 12"}`, [id]);
  let shown: Preview | null = null;
  if (withPreview && schedule.status === "draft") {
    const period = schedule.kind === "once" && schedule.periodFrom && schedule.periodTo ? { from: schedule.periodFrom, to: schedule.periodTo }
      : weeklyPeriod(latestWeekdayOnOrBefore(easternDate(deps.now()), schedule.weekday));
    shown = await preview(deps, schedule.clientPhone, schedule.clientEmail, period.from, period.to).catch(() => null);
  }
  let draftInvoice: SetupView["draftInvoice"] = null;
  const draftRun = schedule.status === "draft" ? runs.find(row => row.state === "draft" && row.invoiceId) : undefined;
  if (draftRun) {
    const found = await deps.service.adminInvoice(num(draftRun.invoiceId)).catch(() => null);
    if (found) draftInvoice = { id: found.invoice.id, number: found.invoice.number, url: found.url };
  }
  return {
    ...schedule, weekdayName: WEEKDAYS[schedule.weekday] ?? "Monday", nextRun: nextRunFor(schedule, easternDate(deps.now())), preview: shown, draftInvoice,
    runs: runs.map(row => ({ periodFrom: String(row.periodFrom), periodTo: String(row.periodTo), state: String(row.state), invoiceId: numOrNull(row.invoiceId),
      invoiceNumber: row.number ?? null, note: row.note ?? null, atMs: num(row.updatedAtMs) })),
  };
}

type Outcome = { ok: boolean; reason?: string };
async function moveStatus(deps: InvoiceAutomationDeps, id: number, from: ScheduleStatus[], to: ScheduleStatus): Promise<boolean> {
  const pool = await deps.pool();
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE invoice_schedules SET status = ?, updatedAtMs = ? WHERE id = ? AND status IN (${from.map(() => "?").join(", ")})`, [to, deps.now(), id, ...from]);
  return result.affectedRows === 1;
}

/** Confirm: weekly starts (first invoice on the next send day); once creates and emails the invoice now. */
export async function confirmSetup(deps: InvoiceAutomationDeps, id: number, by: string): Promise<Outcome> {
  const pool = await deps.pool();
  const schedule = await readSchedule(pool, id);
  if (!schedule) return { ok: false, reason: "That invoice set-up is gone." };
  if (schedule.status !== "draft") return { ok: false, reason: "This was already confirmed or cancelled." };
  if (!deps.paymentsReady()) return { ok: false, reason: "Invoice payments aren't set up on this server, so no invoice can be created. Nothing was sent." };
  const now = deps.now();
  const today = easternDate(now);
  const firstRunDate = schedule.kind === "weekly" ? nextWeekdayAfter(today, schedule.weekday) : null;
  const [result] = await pool.execute<ResultSetHeader>(
    "UPDATE invoice_schedules SET status = 'active', confirmedBy = ?, confirmedAtMs = ?, firstRunDate = ?, updatedAtMs = ? WHERE id = ? AND status = 'draft'",
    [by.slice(0, 255), now, firstRunDate, now, id]);
  if (result.affectedRows !== 1) return { ok: false, reason: "This was already confirmed or cancelled." };
  if (schedule.kind === "once" && schedule.periodFrom && schedule.periodTo) {
    try {
      const [drafts] = await pool.execute<RowDataPacket[]>("SELECT invoiceId FROM invoice_schedule_runs WHERE scheduleId = ? AND periodFrom = ? AND state = 'draft'", [id, schedule.periodFrom]);
      if (drafts[0]?.invoiceId) await sendDraftInvoice(deps, { ...schedule, status: "active" }, num(drafts[0].invoiceId), { threadParentId: schedule.threadParentId });
      else await billPeriod(deps, { ...schedule, status: "active" }, schedule.periodFrom, schedule.periodTo, today, { threadParentId: schedule.threadParentId });
    }
    finally { await moveStatus(deps, id, ["active"], "done"); }
  }
  return { ok: true };
}
export const cancelSetup = async (deps: InvoiceAutomationDeps, id: number): Promise<Outcome> =>
  (await moveStatus(deps, id, ["draft"], "cancelled")) ? { ok: true } : { ok: false, reason: "Only a set-up that hasn't been confirmed can be cancelled." };
export const pauseSetup = async (deps: InvoiceAutomationDeps, id: number): Promise<Outcome> =>
  (await moveStatus(deps, id, ["active"], "paused")) ? { ok: true } : { ok: false, reason: "Only a running weekly set-up can be paused." };
export const resumeSetup = async (deps: InvoiceAutomationDeps, id: number): Promise<Outcome> =>
  (await moveStatus(deps, id, ["paused"], "active")) ? { ok: true } : { ok: false, reason: "Only a paused set-up can be resumed." };
export const stopSetup = async (deps: InvoiceAutomationDeps, id: number): Promise<Outcome> =>
  (await moveStatus(deps, id, ["active", "paused"], "stopped")) ? { ok: true } : { ok: false, reason: "Only a running or paused set-up can be stopped." };

// ─── Billing one period (shared by Confirm and the morning job) ─────────────────────────────────────────────────────────

const STALE_WORKING_MS = 30 * 60_000;
type BillResult = { state: "sent" | "no_cleanings" | "failed" | "send_unsure" | "skipped"; invoiceId?: number };

async function claimRun(pool: Pool, scheduleId: number, from: string, to: string, now: number): Promise<boolean> {
  try {
    await pool.execute("INSERT INTO invoice_schedule_runs (scheduleId, periodFrom, periodTo, state, createdAtMs, updatedAtMs) VALUES (?, ?, ?, 'working', ?, ?)",
      [scheduleId, from, to, now, now]);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
    // A run that stopped half-way (restart) is picked up again after 30 minutes: the invoice and the email both replay
    // their own records, so nothing is made or sent twice.
    const [result] = await pool.execute<ResultSetHeader>(
      "UPDATE invoice_schedule_runs SET updatedAtMs = ? WHERE scheduleId = ? AND periodFrom = ? AND state = 'working' AND updatedAtMs < ?",
      [now, scheduleId, from, now - STALE_WORKING_MS]);
    return result.affectedRows === 1;
  }
}
async function finishRun(pool: Pool, scheduleId: number, from: string, state: string, note: string | null, invoiceId: number | null, now: number) {
  await pool.execute("UPDATE invoice_schedule_runs SET state = ?, note = ?, invoiceId = COALESCE(?, invoiceId), updatedAtMs = ? WHERE scheduleId = ? AND periodFrom = ?",
    [state, note?.slice(0, 500) ?? null, invoiceId, now, scheduleId, from]);
}

export async function billPeriod(deps: InvoiceAutomationDeps, schedule: InvoiceSchedule, from: string, to: string, sendDate: string,
  options: { threadParentId?: number | null } = {}): Promise<BillResult> {
  const pool = await deps.pool();
  const place: Place = { channel: schedule.channel, threadParentId: options.threadParentId ?? null, teammate: schedule.teammate };
  if (!(await claimRun(pool, schedule.id, from, to, deps.now()))) return { state: "skipped" };
  const fail = async (note: string): Promise<BillResult> => {
    await finishRun(pool, schedule.id, from, "failed", note, null, deps.now());
    await deps.post(place, `I couldn't make ${schedule.clientName}'s invoice for ${periodLabel(from, to)}: ${note} Nothing was sent.`, { dedupKey: `invoice-run:${schedule.id}:${from}` }).catch(() => null);
    return { state: "failed" };
  };
  if (!deps.paymentsReady()) return fail("invoice payments aren't set up on this server.");
  let lookup;
  try { lookup = await deps.service.lookup(schedule.clientPhone, schedule.clientEmail, from, to); }
  catch (error) { return fail(error instanceof InvoiceError ? error.message : "I couldn't read the customer's cleanings."); }
  const { rows, total, skipped } = billable(lookup.services);
  if (!rows.length || total < 50) {
    const why = skipped.length ? ` (${skipped.slice(0, 5).map(s => `${shortDay(s.date)}: ${s.reason}`).join("; ")})` : "";
    await finishRun(pool, schedule.id, from, "no_cleanings", `No unpaid cleanings${why}`, null, deps.now());
    await deps.post(place, `No invoice for ${schedule.clientName} for ${periodLabel(from, to)}: there were no unpaid cleanings to bill${why}.`,
      { dedupKey: `invoice-run:${schedule.id}:${from}` }).catch(() => null);
    return { state: "no_cleanings" };
  }
  const dueDate = addDays(sendDate, schedule.dueDays);
  let issued: { invoice: PayableInvoice; url: string };
  try {
    issued = await deps.service.issue({ requestId: requestIdFor("invoice-schedule", schedule.id, from), clientId: lookup.client?.id ?? 0,
      phone: schedule.clientPhone || undefined, email: schedule.clientEmail, from, to, serviceIds: rows.map(row => row.id), confirmedUnpaid: true,
      dueDate, reviewHash: lookup.reviewHash });
  } catch (error) { return fail(error instanceof InvoiceError ? error.message : "the invoice couldn't be created."); }
  return deliverInvoice(deps, schedule, place, from, issued.invoice, issued.url);
}

/** Confirm on a one-off draft: emails the invoice the draft already made (claims its 'draft' run once). */
async function sendDraftInvoice(deps: InvoiceAutomationDeps, schedule: InvoiceSchedule, invoiceId: number, options: { threadParentId?: number | null }): Promise<BillResult> {
  const pool = await deps.pool();
  const from = schedule.periodFrom ?? "";
  const place: Place = { channel: schedule.channel, threadParentId: options.threadParentId ?? null, teammate: schedule.teammate };
  const [claimed] = await pool.execute<ResultSetHeader>("UPDATE invoice_schedule_runs SET state = 'working', updatedAtMs = ? WHERE scheduleId = ? AND periodFrom = ? AND state = 'draft'",
    [deps.now(), schedule.id, from]);
  if (claimed.affectedRows !== 1) return { state: "skipped" };
  let found: { invoice: PayableInvoice; url: string };
  try { found = await deps.service.adminInvoice(invoiceId); }
  catch {
    await finishRun(pool, schedule.id, from, "failed", "The invoice couldn't be read.", null, deps.now());
    await deps.post(place, `I couldn't send ${schedule.clientName}'s invoice: it couldn't be read. Nothing was sent.`, { dedupKey: `invoice-run:${schedule.id}:${from}` }).catch(() => null);
    return { state: "failed" };
  }
  return deliverInvoice(deps, schedule, place, from, found.invoice, found.url);
}

async function deliverInvoice(deps: InvoiceAutomationDeps, schedule: InvoiceSchedule, place: Place, from: string, invoice: PayableInvoice, url: string): Promise<BillResult> {
  const pool = await deps.pool();
  await finishRun(pool, schedule.id, from, "working", null, invoice.id, deps.now());
  if (schedule.remind) await turnOnReminders(pool, invoice.id, { scheduleId: schedule.id, everyDays: schedule.remindEveryDays, by: schedule.confirmedBy, channel: schedule.channel, now: deps.now() });
  let emailed = true;
  try {
    await new InvoiceMailOutbox(deps.pool).send(requestIdFor("invoice-email", invoice.id), invoice.id, schedule.clientEmail, url,
      () => deps.sendInvoice(invoice, url, schedule.clientEmail));
  } catch { emailed = false; }
  await finishRun(pool, schedule.id, from, emailed ? "sent" : "send_unsure", emailed ? null : "The email wasn't confirmed. Check the sent mailbox before sending again.", invoice.id, deps.now());
  await postInvoice(deps, place, invoice, url, { emailedTo: emailed ? schedule.clientEmail : null, email: schedule.clientEmail, reminders: schedule.remind ? schedule.remindEveryDays : null });
  return { state: emailed ? "sent" : "send_unsure", invoiceId: invoice.id };
}

/** The board post for a new invoice: its PDF (the chat's file card) and its link. Never throws. */
export async function postInvoice(deps: InvoiceAutomationDeps, place: Place, invoice: PayableInvoice, url: string,
  info: { emailedTo: string | null; email: string; reminders: number | null }): Promise<number | null> {
  try {
    const pdf = await deps.storePdf(invoice, url).catch(() => null);
    const { total } = invoiceBalance(invoice);
    const count = invoice.lines.length;
    const lines = [
      `Invoice ${invoice.number} for ${invoice.clientName}: ${money(total)} for ${periodLabel(invoice.from, invoice.to)} (${count} cleaning${count === 1 ? "" : "s"}), due ${shortDay(invoice.dueDate)}.`,
      info.emailedTo ? `I emailed it to ${info.emailedTo}.` : `The email to ${info.email} wasn't confirmed, so check the sent mailbox before sending it again.`,
      info.reminders ? `Once it's past due I'll email a reminder every ${info.reminders} days until it's paid.` : "",
      `Invoice link: ${url}`,
    ].filter(Boolean);
    return await deps.post(place, lines.join("\n"), { mediaUrl: pdf ? JSON.stringify([pdf.url]) : null, metadata: { invoiceMade: { invoiceId: invoice.id } },
      dedupKey: `invoice-made:${invoice.id}` });
  } catch (error) {
    console.error("[Invoices] board post failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

// ─── Reminders ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function turnOnReminders(pool: Pool, invoiceId: number, options: { scheduleId?: number | null; everyDays?: number; by?: string | null; channel?: string | null; now: number }) {
  const everyDays = options.everyDays ?? INVOICE_DEFAULTS.remindEveryDays;
  await pool.execute(
    `INSERT INTO invoice_reminders (invoiceId, scheduleId, everyDays, active, createdBy, channel, createdAtMs, updatedAtMs) VALUES (?, ?, ?, 1, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE active = 1, stoppedReason = NULL, updatedAtMs = VALUES(updatedAtMs)`,
    [invoiceId, options.scheduleId ?? null, everyDays, options.by?.slice(0, 255) ?? null, options.channel?.slice(0, 64) ?? null, options.now, options.now]);
}
export async function turnOffReminders(pool: Pool, invoiceId: number, reason: string, now: number): Promise<boolean> {
  const [result] = await pool.execute<ResultSetHeader>("UPDATE invoice_reminders SET active = 0, stoppedReason = ?, updatedAtMs = ? WHERE invoiceId = ? AND active = 1",
    [reason.slice(0, 32), now, invoiceId]);
  return result.affectedRows === 1;
}

/** Reminders for one invoice from a teammate or the Invoices page (an invoice that exists and is still owed). */
export async function setReminders(deps: InvoiceAutomationDeps, invoiceId: number, on: boolean, by: string | null, channel: string | null): Promise<Outcome> {
  const pool = await deps.pool();
  if (!on) return (await turnOffReminders(pool, invoiceId, "stopped", deps.now())) ? { ok: true } : { ok: false, reason: "Reminders weren't on for that invoice." };
  let found;
  try { found = await deps.service.adminInvoice(invoiceId); } catch { return { ok: false, reason: "I can't find that invoice." }; }
  if (found.invoice.status === "paid" || found.invoice.status === "void") return { ok: false, reason: `That invoice is ${found.invoice.status}.` };
  if (!found.client.email) return { ok: false, reason: "That invoice has no email address to remind." };
  await turnOnReminders(pool, invoiceId, { by, channel, now: deps.now() });
  return { ok: true };
}

export type ReminderSummary = { sent: number; stopped: number; unsure: number };
export async function sendDueReminders(deps: InvoiceAutomationDeps): Promise<ReminderSummary> {
  const pool = await deps.pool();
  const now = deps.now();
  const today = easternDate(now);
  const summary: ReminderSummary = { sent: 0, stopped: 0, unsure: 0 };
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT r.invoiceId, r.scheduleId, r.everyDays, r.sentCount, r.lastSentAtMs, r.channel, i.status, i.dueDate FROM invoice_reminders r
      INNER JOIN payable_invoices i ON i.id = r.invoiceId WHERE r.active = 1 ORDER BY r.invoiceId LIMIT 500`);
  for (const row of rows) {
    const invoiceId = num(row.invoiceId);
    try {
      if (row.status === "paid" || row.status === "void") { if (await turnOffReminders(pool, invoiceId, String(row.status), now)) summary.stopped += 1; continue; }
      if (row.status === "payment_review") continue;
      if (!(today > String(row.dueDate))) continue;
      if (row.lastSentAtMs != null && daysBetween(easternDate(num(row.lastSentAtMs)), today) < Math.max(1, num(row.everyDays))) continue;
      const { invoice, client, url } = await deps.service.adminInvoice(invoiceId);
      if (invoice.status === "paid" || invoice.status === "void") { if (await turnOffReminders(pool, invoiceId, invoice.status, now)) summary.stopped += 1; continue; }
      if (invoiceBalance(invoice).balance <= 0) { if (await turnOffReminders(pool, invoiceId, "paid", now)) summary.stopped += 1; continue; }
      const to = client.email;
      if (!to) { await turnOffReminders(pool, invoiceId, "no_email", now); continue; }
      const seq = num(row.sentCount) + 1;
      try {
        await new InvoiceMailOutbox(deps.pool).send(requestIdFor("invoice-reminder", invoiceId, seq), invoiceId, to, url, () => deps.sendEmail(reminderEmail(invoice, url, to)));
      } catch {
        await turnOffReminders(pool, invoiceId, "send_unsure", now);
        summary.unsure += 1;
        const place = await placeFor(pool, row);
        await deps.post(place, `I couldn't confirm the reminder email for invoice ${invoice.number} (${invoice.clientName}) went out, so I stopped its reminders. Check the sent mailbox, then turn them back on if needed.`,
          { dedupKey: `invoice-reminder-unsure:${invoiceId}:${seq}` }).catch(() => null);
        continue;
      }
      await pool.execute("UPDATE invoice_reminders SET sentCount = ?, lastSentAtMs = ?, updatedAtMs = ? WHERE invoiceId = ? AND sentCount = ?", [seq, now, now, invoiceId, seq - 1]);
      summary.sent += 1;
    } catch (error) {
      console.error(`[Invoices] reminder for invoice ${invoiceId} failed:`, error instanceof Error ? error.message : error);
    }
  }
  return summary;
}
async function placeFor(pool: Pool, row: RowDataPacket): Promise<Place> {
  if (row.scheduleId != null) {
    const schedule = await readSchedule(pool, num(row.scheduleId));
    if (schedule) return { channel: schedule.channel, threadParentId: null, teammate: schedule.teammate };
  }
  return { channel: row.channel ? String(row.channel) : "command", threadParentId: null, teammate: "Maya" };
}

// ─── The morning job ──────────────────────────────────────────────────────────────────────────────────────────────────

export type MorningSummary = { invoices: number; noCleanings: number; failed: number; unsure: number; reminders: ReminderSummary };
export async function runInvoiceMorning(deps: InvoiceAutomationDeps): Promise<MorningSummary> {
  const pool = await deps.pool();
  const today = easternDate(deps.now());
  const summary: MorningSummary = { invoices: 0, noCleanings: 0, failed: 0, unsure: 0, reminders: { sent: 0, stopped: 0, unsure: 0 } };
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT * FROM invoice_schedules WHERE status = 'active' AND kind = 'weekly' ORDER BY id LIMIT 1000");
  for (const row of rows) {
    const schedule = scheduleFrom(row);
    // The latest send day on or before today (a missed Monday is caught up later that week); never before the first one.
    const sendDate = latestWeekdayOnOrBefore(today, schedule.weekday);
    if (!schedule.firstRunDate || sendDate < schedule.firstRunDate) continue;
    const { from, to } = weeklyPeriod(sendDate);
    try {
      const result = await billPeriod(deps, schedule, from, to, sendDate);
      if (result.state === "sent") summary.invoices += 1;
      else if (result.state === "send_unsure") { summary.invoices += 1; summary.unsure += 1; }
      else if (result.state === "no_cleanings") summary.noCleanings += 1;
      else if (result.state === "failed") summary.failed += 1;
    } catch (error) {
      summary.failed += 1;
      console.error(`[Invoices] set-up ${schedule.id} failed:`, error instanceof Error ? error.message : error);
    }
  }
  summary.reminders = await sendDueReminders(deps);
  return summary;
}

// ─── One person's invoices (the Invoices page and the board card) ───────────────────────────────────────────────────────

export type PersonInvoice = InvoiceExistingSummary & { emailedAtMs: number | null; reminders: { on: boolean; sentCount: number; lastSentAtMs: number | null; stoppedReason: string | null } | null };
export type PersonView = { search: string; invoices: PersonInvoice[]; setups: SetupView[] };
/** `all`: every invoice, set-up and run that matches, for the AI teammates' invoice_status (owner, 2026-12-27: "Remove the
 * caps that hide data"); the Invoices page and the board card keep their limits. */
export async function personView(deps: InvoiceAutomationDeps, search: string, list: (search: string) => Promise<{ invoices: InvoiceExistingSummary[] }>, all = false): Promise<PersonView> {
  const pool = await deps.pool();
  const text = search.trim().slice(0, 320);
  const found = text ? (await list(text)).invoices : [];
  const invoices = all ? found : found.slice(0, 50);
  const ids = invoices.map(row => row.id);
  const emailed = new Map<number, number>();
  const reminders = new Map<number, PersonInvoice["reminders"]>();
  if (ids.length) {
    const marks = ids.map(() => "?").join(", ");
    const [sent] = await pool.execute<RowDataPacket[]>(`SELECT invoiceId, MIN(sentAtMs) AS first FROM payable_invoice_deliveries WHERE state = 'sent' AND invoiceId IN (${marks}) GROUP BY invoiceId`, ids);
    for (const row of sent) emailed.set(num(row.invoiceId), num(row.first));
    const [plans] = await pool.execute<RowDataPacket[]>(`SELECT invoiceId, active, sentCount, lastSentAtMs, stoppedReason FROM invoice_reminders WHERE invoiceId IN (${marks})`, ids);
    for (const row of plans) reminders.set(num(row.invoiceId), { on: num(row.active) === 1, sentCount: num(row.sentCount), lastSentAtMs: numOrNull(row.lastSentAtMs), stoppedReason: row.stoppedReason ?? null });
  }
  const like = `%${text.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
  const digits = text.replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
  const [setupRows] = await pool.execute<RowDataPacket[]>(
    (text ? "SELECT id FROM invoice_schedules WHERE status IN ('active', 'paused', 'stopped', 'draft') AND (clientName LIKE ? OR clientEmail = ? OR clientPhone = ?) ORDER BY id DESC"
      : "SELECT id FROM invoice_schedules WHERE status IN ('active', 'paused') ORDER BY id DESC") + (all ? "" : text ? " LIMIT 20" : " LIMIT 50"),
    text ? [like, text.toLowerCase(), digits.length >= 10 ? digits : "-"] : []);
  const setups: SetupView[] = [];
  for (const row of setupRows) { const view = await setupView(deps, num(row.id), false, all); if (view) setups.push(view); }
  return { search: text, setups, invoices: invoices.map(row => ({ ...row, emailedAtMs: emailed.get(row.id) ?? null, reminders: reminders.get(row.id) ?? null })) };
}
