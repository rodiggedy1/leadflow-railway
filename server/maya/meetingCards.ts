/**
 * Live cards in the morning meeting (owner-approved 2026-12-20: "what if we can use that right space instead to have in
 * context things that can be done in real time ... a card with her booking that i could click to solve the issue").
 *
 * The AI teammate picks which customers, cleanings and leads it is talking about (in its morning update, and with
 * show_records when it answers in the meeting); LeadFlow looks each one up here, read-only, when the card is shown, so
 * names, dates, times, teams and prices always come from the records, never from the AI. A record that can't be found is
 * left out. Nothing here writes, texts, charges or calls.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, asc, desc, eq, gte, notInArray, sql } from "drizzle-orm";
import { conversationSessions, leadflowJobs } from "../../drizzle/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const CARD_TAGS = ["complaint", "payment", "no_team", "waiting", "lead", "info"] as const;
export type CardTag = typeof CARD_TAGS[number];
export type CardRecord = { kind: "cleaning"; jobId?: number; bookingId?: number; note?: string } | { kind: "customer" | "lead"; phone: string; note?: string };
/** What the teammate picked for one card. */
export type CardPick = { title?: string; why?: string; tag?: CardTag; records: CardRecord[] };

export const MAX_CARDS = 4;
export const MAX_CARD_RECORDS = 8;

const clip = (value: unknown, max: number) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
const positive = (value: unknown) => { const n = typeof value === "string" ? Number(value) : value; return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined; };
const phoneDigits = (value: unknown) => { const digits = typeof value === "string" ? value.replace(/\D/g, "") : ""; const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits; return ten.length === 10 ? ten : ""; };

/** The teammate's picks, checked: known kinds with an id or phone, short text, at most MAX_CARDS cards of MAX_CARD_RECORDS. */
export function cleanCardPicks(input: unknown): CardPick[] {
  const list = Array.isArray(input) ? input : input && typeof input === "object" ? [input] : [];
  const picks: CardPick[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const records: CardRecord[] = [];
    for (const item of Array.isArray(entry.records) ? entry.records : []) {
      if (!item || typeof item !== "object" || records.length >= MAX_CARD_RECORDS) continue;
      const record = item as Record<string, unknown>;
      const note = clip(record.note, 200) || undefined;
      if (record.kind === "cleaning") {
        const jobId = positive(record.jobId);
        const bookingId = positive(record.bookingId);
        if (jobId || bookingId) records.push({ kind: "cleaning", ...(jobId ? { jobId } : {}), ...(bookingId ? { bookingId } : {}), ...(note ? { note } : {}) });
      } else if (record.kind === "customer" || record.kind === "lead") {
        const phone = phoneDigits(record.phone);
        if (phone) records.push({ kind: record.kind, phone, ...(note ? { note } : {}) });
      }
    }
    if (!records.length) continue;
    const tag = (CARD_TAGS as readonly unknown[]).includes(entry.tag) ? entry.tag as CardTag : undefined;
    const title = clip(entry.title, 80);
    const why = clip(entry.why, 300);
    picks.push({ ...(title ? { title } : {}), ...(why ? { why } : {}), ...(tag ? { tag } : {}), records });
    if (picks.length >= MAX_CARDS) break;
  }
  return picks;
}

/** One card's fields, for the morning_report tool and show_records. */
export const CARD_PICK_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "A short headline when the card holds several records, for example \"3 cleanings without a team\". Leave out for one customer." },
    why: { type: "string", description: "One line on why it matters, in plain words, for example what the customer said or what's missing." },
    tag: { type: "string", enum: [...CARD_TAGS], description: "What kind of issue: complaint, payment, no_team, waiting (someone is waiting on us), lead, or info." },
    records: {
      type: "array",
      description: `The records, from your lookups (at most ${MAX_CARD_RECORDS}): a cleaning by its jobId (and bookingId), a customer or a lead by phone.`,
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["cleaning", "customer", "lead"] },
          jobId: { type: "integer", description: "A cleaning's jobId, from your lookups." },
          bookingId: { type: "integer", description: "A cleaning's LeadFlow bookingId, from your lookups." },
          phone: { type: "string", description: "A customer's or lead's phone." },
          note: { type: "string", description: "Optional: one short line about this one." },
        },
        required: ["kind"],
      },
    },
  },
  required: ["records"],
} as const;

export const SHOW_RECORDS_TOOL: Anthropic.Tool = {
  name: "show_records",
  description: `You're answering in the morning meeting. Show the customers, cleanings or leads your answer is about as a card on the meeting screen, so the person can open the booking, the texts or the charge screen while you talk. One call per card: one record, or a few that belong together (for example the 3 cleanings without a team). Use the ids and phones from your lookups. Only the records your answer is about; at most ${MAX_CARDS} cards. Then answer as usual.`,
  input_schema: CARD_PICK_SCHEMA as unknown as Anthropic.Tool["input_schema"],
};

// ── Looking the records up (read-only) ──────────────────────────────────────────────────────────────────────────────

export type CleaningView = { kind: "cleaning"; jobId: number; bookingId: number | null; customerName: string; phone: string | null; date: string;
  serviceDateTime: string | null; service: string | null; team: string | null; priceCents: number | null; frequency: string | null; status: string; note: string | null };
export type CustomerView = { kind: "customer"; phone: string; name: string; next: CleaningView | null; note: string | null };
export type LeadView = { kind: "lead"; phone: string; name: string; source: string | null; since: string | null; status: string | null;
  last: { fromCustomer: boolean; text: string; at: string | null } | null; note: string | null };
export type CardItem = CleaningView | CustomerView | LeadView;
export type MeetingCard = { id: string; teammate: string; teammateKey: string; at: number; source: "update" | "answer"; title: string | null; why: string | null; tag: CardTag | null; items: CardItem[] };

const JOB_FIELDS = {
  id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, customerName: leadflowJobs.customerName, customerPhone: leadflowJobs.customerPhone,
  jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime, serviceName: leadflowJobs.serviceName, teamName: leadflowJobs.teamName,
  jobTotalCents: leadflowJobs.jobTotalCents, frequency: leadflowJobs.frequency, bookingStatus: leadflowJobs.bookingStatus,
};
/** The Day Board's own hidden statuses (as schedule_for_day). */
const GONE = ["cancelled", "rescheduled", "missing_from_launch27"];

function cleaningFrom(row: Record<string, any>, note: string | null): CleaningView {
  const cents = Number(row.jobTotalCents);
  return { kind: "cleaning", jobId: Number(row.id), bookingId: positive(row.bookingId) ?? null, customerName: String(row.customerName ?? "Customer"),
    phone: phoneDigits(row.customerPhone) || null, date: String(row.jobDate), serviceDateTime: row.serviceDateTime ? String(row.serviceDateTime) : null,
    service: row.serviceName ? String(row.serviceName) : null, team: row.teamName ? String(row.teamName) : null, priceCents: Number.isFinite(cents) && cents > 0 ? cents : null,
    frequency: row.frequency ? String(row.frequency) : null, status: String(row.bookingStatus ?? ""), note };
}

const first = (rows: unknown) => (Array.isArray(rows) ? rows[0] : undefined) as Record<string, any> | undefined;

async function lookUpCleaning(db: Db, record: { jobId?: number; bookingId?: number; note?: string }, today: string): Promise<CleaningView | null> {
  if (record.jobId) {
    const row = first(await db.select(JOB_FIELDS).from(leadflowJobs).where(eq(leadflowJobs.id, record.jobId)).limit(1));
    return row ? cleaningFrom(row, record.note ?? null) : null;
  }
  if (!record.bookingId) return null;
  // A booking: its next cleaning still on the schedule, else its latest one.
  const next = first(await db.select(JOB_FIELDS).from(leadflowJobs)
    .where(and(eq(leadflowJobs.bookingId, record.bookingId), gte(leadflowJobs.jobDate, today), notInArray(leadflowJobs.bookingStatus, GONE)))
    .orderBy(asc(leadflowJobs.jobDate)).limit(1));
  const row = next ?? first(await db.select(JOB_FIELDS).from(leadflowJobs).where(eq(leadflowJobs.bookingId, record.bookingId)).orderBy(desc(leadflowJobs.jobDate)).limit(1));
  return row ? cleaningFrom(row, record.note ?? null) : null;
}

const samePhone = (column: unknown, phone: string) => sql`RIGHT(REGEXP_REPLACE(${column}, '[^0-9]', ''), 10) = ${phone}`;

async function lookUpCustomer(db: Db, phone: string, note: string | null, today: string): Promise<CustomerView | null> {
  const next = first(await db.select(JOB_FIELDS).from(leadflowJobs)
    .where(and(samePhone(leadflowJobs.customerPhone, phone), gte(leadflowJobs.jobDate, today), notInArray(leadflowJobs.bookingStatus, GONE)))
    .orderBy(asc(leadflowJobs.jobDate)).limit(1));
  const named = next ?? first(await db.select(JOB_FIELDS).from(leadflowJobs).where(samePhone(leadflowJobs.customerPhone, phone)).orderBy(desc(leadflowJobs.jobDate)).limit(1));
  const session = named ? null : first(await db.select({ leadName: conversationSessions.leadName }).from(conversationSessions)
    .where(samePhone(conversationSessions.leadPhone, phone)).orderBy(desc(conversationSessions.id)).limit(1));
  if (!named && !session) return null;
  return { kind: "customer", phone, name: String(named?.customerName ?? session?.leadName ?? "Customer"), next: next ? cleaningFrom(next, null) : null, note };
}

/** The last message of a conversation's history (the text conversation's own JSON list). */
export function lastMessage(history: unknown): LeadView["last"] {
  let list: unknown;
  try { list = typeof history === "string" ? JSON.parse(history) : history; } catch { return null; }
  if (!Array.isArray(list)) return null;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index] as Record<string, unknown> | null;
    const text = entry && typeof entry.content === "string" ? entry.content.trim() : "";
    if (!text) continue;
    const at = typeof entry!.timestamp === "string" ? entry!.timestamp : typeof entry!.createdAt === "string" ? entry!.createdAt : null;
    return { fromCustomer: entry!.role === "user", text: text.length > 160 ? `${text.slice(0, 157)}…` : text, at };
  }
  return null;
}

async function lookUpLead(db: Db, phone: string, note: string | null): Promise<LeadView | null> {
  const row = first(await db.select({ leadName: conversationSessions.leadName, leadSource: conversationSessions.leadSource, createdAt: conversationSessions.createdAt,
    isBooked: conversationSessions.isBooked, messageHistory: conversationSessions.messageHistory })
    .from(conversationSessions).where(samePhone(conversationSessions.leadPhone, phone)).orderBy(desc(conversationSessions.id)).limit(1));
  if (!row) return null;
  const since = row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt ? String(row.createdAt) : null;
  return { kind: "lead", phone, name: String(row.leadName || "Lead"), source: row.leadSource ? String(row.leadSource) : null, since,
    status: Number(row.isBooked) === 1 ? "Booked" : null, last: lastMessage(row.messageHistory), note };
}

/** The cards, looked up now. A record that can't be found is left out, and a card with none is left out. */
export async function buildCards(db: Db, picks: CardPick[], from: { teammate: string; teammateKey: string; at: number; source: MeetingCard["source"]; id: string }, today: string): Promise<MeetingCard[]> {
  const cards: MeetingCard[] = [];
  for (let index = 0; index < picks.length; index++) {
    const pick = picks[index];
    const items: CardItem[] = [];
    for (const record of pick.records) {
      try {
        const item = record.kind === "cleaning" ? await lookUpCleaning(db, record, today)
          : record.kind === "customer" ? await lookUpCustomer(db, record.phone, record.note ?? null, today)
          : await lookUpLead(db, record.phone, record.note ?? null);
        if (item && !items.some((seen) => sameItem(seen, item))) items.push(item);
      } catch (error) {
        console.warn("[Meeting] card record not looked up:", error instanceof Error ? error.message : error);
      }
    }
    if (!items.length) continue;
    cards.push({ id: `${from.id}:${index}`, teammate: from.teammate, teammateKey: from.teammateKey, at: from.at, source: from.source,
      title: pick.title ?? null, why: pick.why ?? null, tag: pick.tag ?? null, items });
  }
  return cards;
}

function sameItem(a: CardItem, b: CardItem): boolean {
  if (a.kind === "cleaning" && b.kind === "cleaning") return a.jobId === b.jobId;
  return a.kind === b.kind && "phone" in a && "phone" in b && a.phone === b.phone;
}
