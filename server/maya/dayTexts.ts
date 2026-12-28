/**
 * day_texts (owner-approved 2026-12-21): "read customer text messages to check on complaints and past issues or lack of
 * flexibility or anything that might cause a problem tomorrow", answered in ONE read-only call instead of reading each
 * customer one by one (which made the request too big and the AI call fail).
 *
 * For every customer on one day's schedule (the Day Board's own list, the same filter as schedule_for_day): their text
 * messages from the last 60 days (the owner's choice) and the complaints LeadFlow recorded for them (the same records and
 * rules quality_check reads). Texts come from the stored conversations, the same ones the Inbox and Instinct read.
 * Never writes, sends or changes anything.
 */
import { sql } from "drizzle-orm";
import { easternTime } from "./timers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
const DAY_MS = 86_400_000;
/** How far back texts and complaints go by default (owner, 2026-12-21: "60 days is fine"). */
export const DAY_TEXTS_DEFAULT_DAYS = 60;
export const DAY_TEXTS_MAX_DAYS = 90;
/** One text is cut after this many characters. */
export const DAY_TEXT_CHARS = 400;
/** The newest texts shown per customer: every one (owner, 2026-12-27: "Remove the caps that hide data"), lowered step by
 * step only if the whole answer would be too long to read (the answer then says how many it shows). */
export const DAY_TEXTS_PER_CUSTOMER = [Infinity, 40, 25, 15, 8, 4] as const;
/** The whole answer stays under this many characters, well inside the agents' request size limit. */
export const DAY_TEXTS_MAX_CHARS = 150_000;
/** Cleanings that are not happening (quality_check's own list, compared case-insensitively). */
const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const addDays = (day: string, count: number) => new Date(Date.parse(`${day}T12:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
const phone10 = (value: unknown) => String(value ?? "").replace(/[^\d]/g, "").slice(-10);
const clip = (value: unknown, max: number) => { const s = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""; return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const rowsOf = async (db: Db, query: unknown): Promise<any[]> => { const result = await db.execute(query); return (Array.isArray(result?.[0]) ? result[0] : result?.rows ?? result ?? []) as any[]; };
const turnsOf = (history: unknown): any[] => {
  let value = history;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { return []; } }
  return Array.isArray(value) ? value.filter((turn) => turn && typeof turn === "object" && typeof turn.content === "string") : [];
};

type Text = { at: string; atMs: number; seq: number; from: string; text: string };
type Customer = {
  customer: string | null; phone: string;
  cleanings: Array<{ time: string | null; service: string | null; team: string | null; status: string | null; bookingId: unknown }>;
  textsInPeriod: number; texts: Text[]; olderTextsNotShown?: number;
  complaints: Array<{ reported: string; channel: string; category: string; severity: string; said: string; team: string | null; status: string; reclean: string; refund: string }>;
};

export const DAY_TEXTS_TOOL = {
  name: "day_texts",
  description: "For every customer on one day's schedule (default tomorrow, New York time): their own text messages from the last 60 days "
    + "and the complaints LeadFlow recorded for them, in ONE call. Use this whenever you are asked to look through a day's customers "
    + "for complaints, past problems, special requests, scheduling inflexibility or anything that could cause trouble, instead of "
    + "reading each customer one by one. Texts are newest first, each cut to 400 characters; every text is given unless the answer "
    + "would be too long to read, then the newest ones (it says how many). "
    + "Read-only: it never texts, books or changes anything.",
  input_schema: {
    type: "object" as const,
    properties: {
      date: { type: "string", description: "The schedule date, YYYY-MM-DD (New York). Default: tomorrow." },
      days: { type: "integer", minimum: 1, maximum: DAY_TEXTS_MAX_DAYS, description: "How many days of texts and complaints to look back. Default 60." },
    },
  },
};

export async function dayTexts(db: Db, input: Record<string, unknown>, today: string, nowMs: number) {
  const date = text(input.date) || addDays(today, 1);
  if (!isDay(date)) return { error: "Give the date as YYYY-MM-DD." };
  const asked = Math.floor(Number(input.days));
  const days = asked >= 1 ? Math.min(asked, DAY_TEXTS_MAX_DAYS) : DAY_TEXTS_DEFAULT_DAYS;
  const since = nowMs - days * DAY_MS;

  const jobs = await rowsOf(db, sql`SELECT id, bookingId, customerName, customerPhone, serviceDateTime, serviceName, teamName, bookingStatus
    FROM leadflow_jobs WHERE jobDate = ${date} ORDER BY serviceDateTime, id`)
    .then((rows) => rows.filter((row) => !INACTIVE.has(String(row.bookingStatus ?? "").trim().toLowerCase())));
  const byPhone = new Map<string, Customer>();
  const noPhone: string[] = [];
  for (const job of jobs) {
    const phone = phone10(job.customerPhone);
    const cleaning = { time: job.serviceDateTime == null ? null : String(job.serviceDateTime), service: job.serviceName ?? null, team: job.teamName ?? null, status: job.bookingStatus ?? null, bookingId: job.bookingId ?? null };
    if (phone.length !== 10) { noPhone.push(text(job.customerName) || `job ${job.id}`); continue; }
    const customer = byPhone.get(phone) ?? { customer: text(job.customerName) || null, phone, cleanings: [], textsInPeriod: 0, texts: [], complaints: [] };
    customer.cleanings.push(cleaning);
    byPhone.set(phone, customer);
  }
  if (!byPhone.size) return { date, lookBackDays: days, customers: [], count: 0, ...(noPhone.length ? { customersWithoutPhone: noPhone } : {}) };
  const phones = Array.from(byPhone.keys());

  // Every stored conversation for these phones (a customer can have more than one), the same rows Instinct reads.
  const sessions = await rowsOf(db, sql`SELECT id, leadPhone, messageHistory FROM conversation_sessions
    WHERE RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) IN (${sql.join(phones.map((p) => sql`${p}`), sql`, `)})`);
  const allTexts = new Map<string, Text[]>();
  for (const session of sessions) {
    const phone = phone10(session.leadPhone);
    if (!byPhone.has(phone)) continue;
    const list = allTexts.get(phone) ?? [];
    for (const turn of turnsOf(session.messageHistory)) {
      const atMs = Number(turn.ts);
      if (!Number.isFinite(atMs) || atMs < since || atMs > nowMs + DAY_MS) continue;
      const role = String(turn.role ?? "");
      const from = role === "user" || role === "customer" ? "customer" : role === "assistant" ? (text(turn.senderName) || "us") : null;
      if (!from) continue;
      const body = clip(turn.content, DAY_TEXT_CHARS);
      if (!body) continue;
      list.push({ at: easternTime(atMs), atMs, seq: list.length, from, text: body });
    }
    allTexts.set(phone, list);
  }

  // Recorded complaints (quality_check's records and rules: one row per complaint, never dismissed or unclassified ones).
  // Owner, 2026-12-27: "Remove the caps that hide data" — every row: only this day's customers' complaints are read, all of them.
  const complaintRows = await rowsOf(db, sql`SELECT t.reportedAtMs, t.channel, t.category, t.severity, t.evidenceQuote, t.evidenceText, t.status, t.recleanStatus, t.refundStatus,
      COALESCE(t.customerPhone, j.customerPhone) AS phone, st.name AS teamName
    FROM team_quality_incidents t LEFT JOIN leadflow_jobs j ON j.id = t.leadflowJobId LEFT JOIN scheduling_teams st ON st.id = t.teamId
    WHERE t.primaryId IS NULL AND t.status <> 'dismissed' AND t.category <> 'unclassified' AND (t.reportedAtMs >= ${since} OR t.status = 'open')
      AND RIGHT(REGEXP_REPLACE(COALESCE(t.customerPhone, j.customerPhone, ''), '[^0-9]', ''), 10) IN (${sql.join(phones.map((p) => sql`${p}`), sql`, `)})
    ORDER BY t.reportedAtMs DESC`);
  for (const row of complaintRows) {
    const customer = byPhone.get(phone10(row.phone));
    if (!customer) continue;
    customer.complaints.push({ reported: easternTime(Number(row.reportedAtMs)), channel: String(row.channel ?? ""), category: String(row.category ?? ""),
      severity: String(row.severity ?? ""), said: clip(row.evidenceQuote ?? row.evidenceText, DAY_TEXT_CHARS), team: row.teamName ?? null,
      status: String(row.status ?? ""), reclean: String(row.recleanStatus ?? ""), refund: String(row.refundStatus ?? "") });
  }

  // Newest texts first; the per-customer count steps down until the whole answer fits.
  const build = (perCustomer: number) => Array.from(byPhone.values()).map((customer) => {
    // Same time: the later one in the conversation is the newer one.
    const list = (allTexts.get(customer.phone) ?? []).slice().sort((a, b) => b.atMs - a.atMs || b.seq - a.seq);
    const shown = list.slice(0, perCustomer).map(({ atMs: _atMs, seq: _seq, ...rest }) => rest);
    return { ...customer, textsInPeriod: list.length, texts: shown, ...(list.length > shown.length ? { olderTextsNotShown: list.length - shown.length } : {}) };
  });
  let customers = build(DAY_TEXTS_PER_CUSTOMER[0]);
  let perCustomer: number = DAY_TEXTS_PER_CUSTOMER[0];
  for (const next of DAY_TEXTS_PER_CUSTOMER.slice(1)) {
    if (JSON.stringify(customers).length <= DAY_TEXTS_MAX_CHARS) break;
    customers = build(next);
    perCustomer = next;
  }
  return {
    date, lookBackDays: days, count: customers.length,
    customersWithTexts: customers.filter((c) => c.textsInPeriod > 0).length,
    customersWithComplaints: customers.filter((c) => c.complaints.length > 0).length,
    newestTextsShownPerCustomer: perCustomer === Infinity ? "all" : perCustomer,
    customers,
    ...(noPhone.length ? { customersWithoutPhone: noPhone } : {}),
  };
}
