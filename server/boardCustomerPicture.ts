/**
 * The board agents' customer picture (owner-approved 2026-12-18: "i don't want to just patch this, is there something else
 * that is missing that we can implement to solve more issues in her reasoning?").
 *
 * Maya flagged Jen's complaint about this morning's cleaning as needing a reply "before today's 2:30 cleaning": she was only
 * given "Next cleaning: Today 2:30 PM" and our last text. Every agent line now also gets what Instinct already reads:
 *  - the clock: right now and when the card was posted (New York time),
 *  - the customer's cleanings: earlier ones, today's with its cleaner-app status, and what's coming up,
 *  - today's live arrival status (Instinct's "where are the cleaners" reader, the one behind Get ETA),
 *  - Instinct's customer card (bookings, how often, prices, payment, last cleaning),
 *  - for cards with no message of their own (escalations, "which board", lead moments): the conversation around the card.
 *
 * Since 2026-12-19 (owner: "give her instinct's everything") the agent lines read Instinct's own context instead
 * (server/boardAgentContext.ts); from this file they still use the clock wording (easternWhen) and phoneInDetails.
 *
 * READ ONLY. Every read is a SELECT; today's arrival status is read with readOnly (no field-jobs top-up). A read that fails
 * is left out and never blocks the line. Nothing is written, sent or changed.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { cleanerPortalJobProgress, conversationSessions, leadflowJobs } from "../drizzle/schema";

type Db = any;
const ZONE = "America/New_York";
const plain = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** "Fri, Dec 18, 1:15 PM" in New York time. */
export function easternWhen(ms: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true })
    .format(new Date(ms));
}

/** "2026-12-18" in New York. */
export function easternDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** A visit's start time as the boards show it ("2:30 PM"): UTC instants in New York time, plain local times as written. */
export function serviceClock(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const instant = new Date(text);
    if (!Number.isNaN(instant.getTime())) return instant.toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit", hour12: true });
  }
  const match = text.match(/(?:T|\s)(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]} ${hour >= 12 ? "PM" : "AM"}`;
}

/** The cleaner app's words for a visit's progress. */
const PORTAL_WORDS: Record<string, string> = {
  assigned: "not started yet", on_the_way: "team on the way", running_late: "team running late", arrived: "team arrived",
  in_progress: "cleaning in progress", finishing_up: "finishing up", wrapping_up: "finishing up", completed: "finished",
  issue_at_property: "team reported an issue at the home",
};

export type PictureVisit = { date: string; serviceDateTime: string | null; serviceName: string | null; teamName: string | null;
  bookingStatus: string | null; portalStatus: string | null };

function visitWords(visit: PictureVisit): string {
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${visit.date}T12:00:00Z`));
  const portal = visit.portalStatus ? PORTAL_WORDS[visit.portalStatus] ?? visit.portalStatus.replace(/_/g, " ") : null;
  return [label, serviceClock(visit.serviceDateTime), plain(visit.serviceName) || null, plain(visit.teamName) || null,
    visit.bookingStatus ? `booking: ${plain(visit.bookingStatus).replace(/_/g, " ")}` : null,
    portal ? `cleaner app: ${portal}` : null].filter(Boolean).join(" · ");
}

const NOT_HAPPENING = /cancel|skipped|rescheduled|missing/i;

/** The facts the agent gets about the clock and the customer (plain lines; no ids, phone numbers or links). */
export function pictureFacts(input: { nowMs: number; postedAt: number | null; visits: PictureVisit[] | null;
  arrival: unknown | null; card: unknown | null }): string[] {
  const today = easternDay(input.nowMs);
  const facts = [`Right now: ${easternWhen(input.nowMs)} (New York time).`];
  if (input.postedAt) facts.push(`This card was posted: ${easternWhen(input.postedAt)}.`);
  if (input.visits) {
    const sorted = [...input.visits].sort((a, b) => a.date.localeCompare(b.date) || String(a.serviceDateTime ?? "").localeCompare(String(b.serviceDateTime ?? "")));
    const earlier = sorted.filter((visit) => visit.date < today).reverse().slice(0, 3);
    const todays = sorted.filter((visit) => visit.date === today);
    const ahead = sorted.filter((visit) => visit.date > today && !NOT_HAPPENING.test(visit.bookingStatus ?? "")).slice(0, 2);
    if (!sorted.length) facts.push("Their cleanings: none on file for this phone number.");
    else facts.push("Their cleanings:",
      `- Today: ${todays.length ? todays.map(visitWords).join("; ") : "no cleaning today"}`,
      `- Earlier (most recent first): ${earlier.length ? earlier.map(visitWords).join("; ") : "none"}`,
      `- Coming up: ${ahead.length ? ahead.map(visitWords).join("; ") : "nothing booked"}`);
  }
  if (input.arrival) facts.push(`Today's cleaning, live (cleaner app, ETA calls and cleaner texts): ${JSON.stringify(input.arrival)}`);
  if (input.card) facts.push(`Their bookings (the customer card Instinct uses): ${JSON.stringify(input.card)}`);
  return facts;
}

/** The customer's LeadFlow visits (LeadFlow and Launch27), with the cleaner app's progress. Read only. */
export async function readPictureVisits(db: Db, phone: string): Promise<PictureVisit[]> {
  const ten = phone.replace(/\D/g, "").slice(-10);
  if (ten.length !== 10) return [];
  const rows = await db.select({
    date: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime, serviceName: leadflowJobs.serviceName,
    teamName: leadflowJobs.teamName, bookingStatus: leadflowJobs.bookingStatus, portalStatus: cleanerPortalJobProgress.jobStatus,
  }).from(leadflowJobs)
    .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    .where(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${ten}`)
    .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.id))
    .limit(40);
  return rows.map((row: any) => ({ date: String(row.date), serviceDateTime: row.serviceDateTime ?? null, serviceName: row.serviceName ?? null,
    teamName: row.teamName ?? null, bookingStatus: row.bookingStatus ?? null, portalStatus: row.portalStatus ?? null }));
}

export type PictureReaders = {
  visits: (db: Db, phone: string) => Promise<PictureVisit[]>;
  arrival: (db: Db, phone: string, nowMs: number) => Promise<unknown | null>;
  card: (db: Db, phone: string) => Promise<unknown | null>;
};

const DEFAULT_READERS: PictureReaders = {
  visits: readPictureVisits,
  // Instinct's own readers, unchanged; today's arrival is read with readOnly (no field-jobs top-up from the board).
  arrival: async (db, phone, nowMs) => (await (await import("./instinct/todayArrivalStatus")).readTodayArrivalStatus(db, phone, nowMs, { readOnly: true })).arrival,
  card: async (db, phone) => (await import("./instinct/customerCard")).readCustomerCard(db, phone),
};

/** Everything the agent should know about the clock and this customer. Each read is independent; a failed one is left out. */
export async function customerPicture(db: Db | null, phone: string | null, input: { postedAt: number | null; nowMs?: number; readers?: PictureReaders }): Promise<string[]> {
  const nowMs = input.nowMs ?? Date.now();
  if (!db || !phone || phone.replace(/\D/g, "").length < 10) return pictureFacts({ nowMs, postedAt: input.postedAt, visits: null, arrival: null, card: null });
  const readers = input.readers ?? DEFAULT_READERS;
  const [visits, arrival, card] = await Promise.allSettled([readers.visits(db, phone), readers.arrival(db, phone, nowMs), readers.card(db, phone)]);
  return pictureFacts({ nowMs, postedAt: input.postedAt,
    visits: visits.status === "fulfilled" ? visits.value : null,
    arrival: arrival.status === "fulfilled" ? arrival.value : null,
    card: card.status === "fulfilled" ? card.value : null });
}

type HistoryMessage = { role: "Them" | "Us"; ts: number | null; text: string };

/** One message for the agent: "Them (Fri, Dec 18, 1:12 PM): …" (no time when none was saved). */
export function messageLine(message: HistoryMessage): string {
  return `${message.role}${message.ts ? ` (${easternWhen(message.ts)})` : ""}: ${message.text}`;
}

export function historyMessages(history: unknown): HistoryMessage[] {
  if (!Array.isArray(history)) return [];
  const out: HistoryMessage[] = [];
  for (const message of history) {
    if (!message || typeof message !== "object") continue;
    const text = plain((message as any).content);
    if (!text) continue;
    const ts = Number((message as any).ts ?? 0);
    out.push({ role: (message as any).role === "user" || (message as any).role === "customer" ? "Them" : "Us", ts: Number.isFinite(ts) && ts > 0 ? ts : null, text });
  }
  return out;
}

/** The exchange that led to a card and everything after it: the customer's last messages up to the card (and our text
 * just before them, which they may be answering), then the rest of the conversation in full. */
export function messagesAround(messages: HistoryMessage[], since: number | null): HistoryMessage[] {
  if (!messages.length) return [];
  const cutoff = since ?? Number.POSITIVE_INFINITY;
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) if ((messages[i].ts ?? 0) <= cutoff) { start = i; break; }
  if (start < 0) return messages.filter((message) => (message.ts ?? 0) > cutoff);
  while (start > 0 && messages[start].role === "Them" && messages[start - 1].role === "Them") start -= 1;
  if (messages[start].role === "Them" && start > 0) start -= 1;
  return messages.slice(start);
}

/** The conversation around a card that has no message of its own (read only). */
export async function conversationAround(db: Db | null, phone: string | null, since: number | null): Promise<string[]> {
  const ten = (phone ?? "").replace(/\D/g, "").slice(-10);
  if (!db || ten.length !== 10) return [];
  try {
    const [session] = await db.select({ messageHistory: conversationSessions.messageHistory }).from(conversationSessions)
      .where(and(sql`RIGHT(REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', ''), 10) = ${ten}`))
      .orderBy(desc(conversationSessions.id)).limit(1);
    let history: unknown = session?.messageHistory;
    if (typeof history === "string") { try { history = JSON.parse(history); } catch { history = []; } }
    return messagesAround(historyMessages(history), since).map(messageLine);
  } catch {
    return [];
  }
}

/** The customer's phone in a card's details (customerPhone, leadPhone, clientPhone or phone; never a cleaner's or staff
 * phone), for the picture only; never shown to the AI. */
export function phoneInDetails(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (/^(customer|lead|client)?phone$/i.test(key) && typeof item === "string" && item.replace(/\D/g, "").length >= 10) return item;
  }
  for (const item of Object.values(value as Record<string, unknown>)) {
    const found = typeof item === "object" ? phoneInDetails(item, depth + 1) : null;
    if (found) return found;
  }
  return null;
}
