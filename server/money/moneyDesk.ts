/**
 * Money Desk (owner-approved 2026-12-25, "Build it overnight"; a board since "money desk should be a board not a page"):
 * four lists of money we can win back, built every morning at 7 AM and posted into the Money Desk board
 * (moneyDeskBoard.ts), and one Maya line on the MIB Command board at 9 AM.
 *
 * 1. Quoted, not booked: leads we sent a price to in the last 14 days who haven't booked (biggest amount first).
 * 2. Regulars who stopped: regulars overdue for their next cleaning (most overdue first).
 * 3. One-time → regular: one-time cleanings of the last 30 days with nothing booked after (most recent cleaning first).
 * 4. Money at risk: cleanings of the next 7 days with no usable card or a declined card, and cleanings finished in the
 *    last 2 days that weren't charged (soonest first).
 *
 * Read-only: it reads LeadFlow's own records and never texts anyone. Staff text a customer from the board's cards with the Inbox's
 * existing send (nothing is sent until they press Send). Stored state is two app_settings rows (no schema change): today's
 * lists and the "Texted by" marks.
 */
import { eq, sql } from "drizzle-orm";
import { appSettings, opsChatMessages } from "../../drizzle/schema";
import { reviewLead, readLeadReviewInput, OUTCOME_LABEL, type LeadReviewOutcome } from "../leads/leadReview";
import { sourceLabel } from "../maya/salesCheck";
import { readOverdueRegulars } from "../scheduleRiskToday";
import { isRecurringFrequency } from "../leads/bookedSince";
import { addDays, cardBilled, cardExpiresBefore, easternDate, isCharged, loadVisitFacts, paidOtherwise, type VisitFacts } from "../maya/paymentsCheck";
import { calculatePublicBookingPrice } from "../../shared/publicBookingPricing";
import { pricingInput } from "../instinct/salesAgent/tools";

type Db = any;

const DAY = 24 * 60 * 60 * 1000;
export const QUOTED_DAYS = 14;
export const ONE_TIME_DAYS = 30;
export const AT_RISK_AHEAD_DAYS = 7;
export const FINISHED_UNPAID_DAYS = 2;
/** Rows kept per list in the stored copy (the totals and counts cover everyone). */
export const ROWS_KEPT = 40;
export const SNAPSHOT_SETTING = "moneyDeskSnapshot";
export const TEXTED_SETTING = "moneyDeskTexted";
/** The stored copy must fit the settings table's text column (64 KB). */
const MAX_STORED_CHARS = 60_000;
const INTERNAL_NUMBERS = new Set(["2028519290"]);

export const MONEY_CARD_KEYS = ["quoted", "regulars", "one_time", "at_risk"] as const;
export type MoneyCardKey = typeof MONEY_CARD_KEYS[number];

export type MoneyRow = {
  /** Last 10 digits. */
  phone: string;
  name: string;
  tag: string | null;
  detail: string;
  amountCents: number | null;
  /** What the amount is: "quote", "a year", "due". */
  amountLabel: string | null;
  /** Money at risk: the booking, for Text card link. */
  bookingId?: number | null;
  /** One-time → regular: the every-2-weeks price per visit, for the draft. */
  offerCents?: number | null;
  /** Regulars who stopped: how many usual visits they've missed. */
  lateVisits?: number;
};
export type MoneyCard = {
  key: MoneyCardKey; title: string; order: string; teammate: "Rafael" | "Sofia";
  count: number; totalCents: number; totalLabel: string; rows: MoneyRow[];
};
export type MoneySnapshot = { version: 1; day: string; builtAtMs: number; cards: MoneyCard[] };
export type TextedMarks = Record<string, { atMs: number; by: string }>;

// ─── Small helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

const phone10 = (value: unknown): string | null => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  return digits.length >= 10 ? digits.slice(-10) : null;
};
const firstText = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
export const money = (cents: number) => {
  const dollars = cents / 100;
  if (dollars >= 10_000) return `$${(dollars / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `$${Math.round(dollars).toLocaleString("en-US")}`;
};
const shortDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const shortDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const msDate = (ms: number) => shortDate(easternDate(ms));
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T12:00:00Z`) / DAY);
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const value = result as { rows?: unknown } | unknown[];
  if (Array.isArray(value) && Array.isArray(value[0])) return value[0] as Array<Record<string, any>>;
  if (Array.isArray(value)) return value as Array<Record<string, any>>;
  return Array.isArray((value as { rows?: unknown })?.rows) ? (value as { rows: Array<Record<string, any>> }).rows : [];
};
/** "$180", "$1,250.00", "180" → cents. The first amount in the text. */
export function firstAmountCents(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const match = text.replace(/,/g, "").match(/\$\s?(\d{2,5}(?:\.\d{1,2})?)/) ?? text.replace(/,/g, "").match(/^\s*(\d{2,5}(?:\.\d{1,2})?)\s*$/);
  if (!match) return null;
  const cents = Math.round(Number(match[1]) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

// ─── 1. Quoted, not booked ──────────────────────────────────────────────────────────────────────────────────────────

export type QuotedFact = { phone: string; name: string | null; source: string | null; quotedAtMs: number; amountCents: number | null;
  outcome: LeadReviewOutcome; service: string | null };

const STILL_OPEN = (outcome: LeadReviewOutcome) => outcome !== "booked" && outcome !== "lost" && outcome !== "opted_out";

export function quotedCard(facts: QuotedFact[], nowMs: number): MoneyCard {
  const since = nowMs - QUOTED_DAYS * DAY;
  const kept = facts.filter(fact => fact.quotedAtMs >= since && STILL_OPEN(fact.outcome) && !INTERNAL_NUMBERS.has(fact.phone));
  // Biggest amount first (owner-approved order); amounts we couldn't read go last, newest quote first among equals.
  kept.sort((a, b) => (b.amountCents ?? -1) - (a.amountCents ?? -1) || b.quotedAtMs - a.quotedAtMs);
  const totalCents = kept.reduce((sum, fact) => sum + (fact.amountCents ?? 0), 0);
  return {
    key: "quoted", title: "Quoted, not booked", order: "Biggest amount first", teammate: "Rafael",
    count: kept.length, totalCents, totalLabel: "quoted",
    rows: kept.map(fact => ({
      phone: fact.phone, name: fact.name ?? "(no name)", tag: fact.source ? sourceLabel(fact.source) : null,
      detail: [`Quoted ${msDate(fact.quotedAtMs)}`, fact.service, OUTCOME_LABEL[fact.outcome]].filter(Boolean).join(" · "),
      amountCents: fact.amountCents, amountLabel: fact.amountCents ? "quote" : null,
    })),
  };
}

/** Leads with a price from us (in our texts, or the lead's quoted price) and their outcome. Reads only. */
export async function readQuotedFacts(db: Db, nowMs: number): Promise<QuotedFact[]> {
  const leads = await readLeadReviewInput(db, 300, nowMs);
  const facts: QuotedFact[] = [];
  for (const lead of leads) {
    const phone = phone10(lead.phoneKey);
    if (!phone) continue;
    const review = reviewLead(lead, nowMs);
    const priceTexts = lead.messages.filter(message => message.from === "us" && /\$\s?\d{2,4}/.test(message.text));
    const quotedPriceCents = firstAmountCents(lead.quotedPrice);
    if (!priceTexts.length && !quotedPriceCents) continue;
    const latestPriceText = priceTexts.at(-1);
    facts.push({
      phone, name: firstText(lead.name), source: lead.source, outcome: review.outcome, service: firstText(lead.serviceType),
      quotedAtMs: latestPriceText?.atMs ?? review.priceSentAtMs ?? lead.createdAtMs,
      amountCents: quotedPriceCents ?? firstAmountCents(latestPriceText?.text),
    });
  }
  return facts;
}

// ─── 2. Regulars who stopped ────────────────────────────────────────────────────────────────────────────────────────

export type RegularFact = { phone: string; name: string | null; lastCleaning: string; usualGapDays: number; daysSinceLast: number;
  nextAppointment: string | null; priceCents: number | null; frequency: string | null };

export function visitsLate(fact: Pick<RegularFact, "daysSinceLast" | "usualGapDays">): number {
  return Math.max(1, Math.floor(fact.daysSinceLast / Math.max(1, fact.usualGapDays)));
}
export function yearlyCents(priceCents: number | null, gapDays: number): number | null {
  if (!priceCents || gapDays <= 0) return null;
  return Math.round(priceCents * (365 / gapDays));
}

export function regularsCard(facts: RegularFact[]): MoneyCard {
  const kept = facts.filter(fact => !INTERNAL_NUMBERS.has(fact.phone));
  // Most overdue first (owner-approved order).
  kept.sort((a, b) => (b.daysSinceLast - b.usualGapDays) - (a.daysSinceLast - a.usualGapDays) || a.phone.localeCompare(b.phone));
  const rows = kept.map(fact => {
    const late = visitsLate(fact);
    const yearly = yearlyCents(fact.priceCents, fact.usualGapDays);
    const weeks = Math.max(1, Math.round(fact.usualGapDays / 7));
    return {
      phone: fact.phone, name: fact.name ?? "(no name)",
      tag: firstText(fact.frequency) ?? (weeks === 1 ? "Weekly" : `Every ${weeks} weeks`),
      detail: [`${late} visit${late === 1 ? "" : "s"} late`, `last cleaning ${shortDate(fact.lastCleaning)}`,
        fact.priceCents ? `${money(fact.priceCents)} a visit` : null,
        fact.nextAppointment ? `next visit booked ${shortDate(fact.nextAppointment)}` : null].filter(Boolean).join(" · "),
      amountCents: yearly, amountLabel: yearly ? "a year" : null, lateVisits: late,
    } satisfies MoneyRow;
  });
  return {
    key: "regulars", title: "Regulars who stopped", order: "Most overdue first", teammate: "Rafael",
    count: rows.length, totalCents: rows.reduce((sum, row) => sum + (row.amountCents ?? 0), 0), totalLabel: "a year", rows,
  };
}

const JOB_PHONE10 = sql`RIGHT(REGEXP_REPLACE(COALESCE(NULLIF(j.customerPhone, ''), b.customerPhone, ''), '[^0-9]', ''), 10)`;
const NOT_ON_SCHEDULE = sql`('cancelled', 'canceled', 'skipped', 'rescheduled', 'missing_from_launch27')`;

/** Overdue regulars (the Schedule's existing rule) with their latest price and frequency. Reads only. */
export async function readRegularFacts(db: Db, nowMs: number): Promise<RegularFact[]> {
  const overdue = await readOverdueRegulars(db, nowMs);
  const phones = overdue.customers.map(customer => customer.phone);
  const latest = new Map<string, { priceCents: number | null; frequency: string | null }>();
  if (phones.length) {
    const inPhones = sql`${JOB_PHONE10} IN (${sql.join(phones.map(phone => sql`${phone}`), sql`, `)})`;
    const jobs = rowsOf(await db.execute(sql`SELECT ${JOB_PHONE10} AS phone10, j.frequency AS frequency, j.jobTotalCents AS cents
      FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
      WHERE j.jobDate <= ${overdue.today} AND LOWER(j.bookingStatus) NOT IN ${NOT_ON_SCHEDULE} AND ${inPhones}
      ORDER BY j.jobDate, j.id`));
    // The latest cleaning wins.
    for (const job of jobs) {
      const phone = phone10(job.phone10);
      if (!phone) continue;
      const cents = Number(job.cents);
      const before = latest.get(phone);
      latest.set(phone, { priceCents: cents > 0 ? cents : before?.priceCents ?? null, frequency: firstText(job.frequency) ?? before?.frequency ?? null });
    }
    const missing = phones.filter(phone => !latest.get(phone)?.priceCents);
    if (missing.length) {
      const completed = rowsOf(await db.execute(sql`SELECT RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', ''), 10) AS phone10,
          lastBookingPrice AS price, frequency FROM completed_jobs
        WHERE RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', ''), 10) IN (${sql.join(missing.map(phone => sql`${phone}`), sql`, `)})
        ORDER BY jobDate, id`));
      for (const job of completed) {
        const phone = phone10(job.phone10);
        const cents = firstAmountCents(String(job.price ?? ""));
        if (!phone || !cents) continue;
        latest.set(phone, { priceCents: cents, frequency: latest.get(phone)?.frequency ?? firstText(job.frequency) });
      }
    }
  }
  return overdue.customers.map(customer => ({
    phone: customer.phone, name: customer.name, lastCleaning: customer.lastCleaning, usualGapDays: customer.usualGapDays,
    daysSinceLast: customer.daysSinceLast, nextAppointment: customer.nextAppointment,
    priceCents: latest.get(customer.phone)?.priceCents ?? null, frequency: latest.get(customer.phone)?.frequency ?? null,
  }));
}

// ─── 3. One-time → regular ──────────────────────────────────────────────────────────────────────────────────────────

export type OneTimeFact = { phone: string; name: string | null; service: string | null; jobDate: string; offerCents: number | null };
/** The regular price shown is for a cleaning every 2 weeks. */
export const OFFER_VISITS_A_YEAR = 26;

export function oneTimeCard(facts: OneTimeFact[]): MoneyCard {
  const kept = facts.filter(fact => !INTERNAL_NUMBERS.has(fact.phone));
  // Most recent cleaning first (owner-approved order).
  kept.sort((a, b) => b.jobDate.localeCompare(a.jobDate) || a.phone.localeCompare(b.phone));
  const rows = kept.map(fact => {
    const yearly = fact.offerCents ? fact.offerCents * OFFER_VISITS_A_YEAR : null;
    return {
      phone: fact.phone, name: fact.name ?? "(no name)", tag: firstText(fact.service) ?? "One-time",
      detail: [`Cleaned ${shortDate(fact.jobDate)}`, "nothing booked since",
        fact.offerCents ? `every 2 weeks: ${money(fact.offerCents)} a visit` : null].filter(Boolean).join(" · "),
      amountCents: yearly, amountLabel: yearly ? "a year if regular" : null, offerCents: fact.offerCents,
    } satisfies MoneyRow;
  });
  return {
    key: "one_time", title: "One-time → regular", order: "Most recent cleaning first", teammate: "Rafael",
    count: rows.length, totalCents: rows.reduce((sum, row) => sum + (row.amountCents ?? 0), 0), totalLabel: "a year", rows,
  };
}

/** The every-2-weeks price for this home (standard cleaning, normal condition), or null when the size isn't known. */
export function regularOfferCents(bedrooms: unknown, bathrooms: unknown, homeType: unknown): number | null {
  if (bedrooms === null || bedrooms === undefined || bedrooms === "" || bathrooms === null || bathrooms === undefined || bathrooms === "") return null;
  const beds = Number(bedrooms), baths = Number(bathrooms);
  if (!Number.isInteger(beds) || beds < 0 || beds > 7 || !Number.isInteger(baths) || baths < 1 || baths > 7) return null;
  try {
    const input = pricingInput({ service: "standard", bedrooms: beds, bathrooms: baths,
      ...(["House", "Apartment", "Townhome", "Condo"].includes(String(homeType)) ? { home_type: homeType } : {}) }, "biweekly");
    const price = calculatePublicBookingPrice(input as unknown as Parameters<typeof calculatePublicBookingPrice>[0]);
    return price.futureVisitTotalCents && price.futureVisitTotalCents > 0 ? price.futureVisitTotalCents : null;
  } catch {
    return null;
  }
}

/** One-time cleanings of the last 30 days whose customer has nothing on the schedule after it and no regular schedule. */
export async function readOneTimeFacts(db: Db, nowMs: number): Promise<OneTimeFact[]> {
  const today = easternDate(nowMs), from = addDays(today, -ONE_TIME_DAYS), lookBack = addDays(today, -150);
  const jobs = rowsOf(await db.execute(sql`SELECT ${JOB_PHONE10} AS phone10, j.customerName AS name, j.serviceName AS service,
      j.frequency AS frequency, j.jobDate AS jobDate, b.recurrence AS recurrence, b.status AS bookingRowStatus,
      b.bedrooms AS bedrooms, b.bathrooms AS bathrooms, b.homeType AS homeType
    FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
    WHERE j.jobDate >= ${from} AND j.jobDate < ${today} AND LOWER(j.bookingStatus) NOT IN ${NOT_ON_SCHEDULE}
    ORDER BY j.jobDate, j.id`));
  const candidates = new Map<string, Record<string, any>>();
  for (const job of jobs) {
    const phone = phone10(job.phone10);
    if (!phone || String(job.bookingRowStatus ?? "").toLowerCase() === "cancelled") continue;
    if (isRecurringFrequency(job.frequency) || (job.recurrence && String(job.recurrence) !== "one-time")) continue;
    candidates.set(phone, job); // the latest one-time cleaning of each customer
  }
  if (!candidates.size) return [];
  const phones = Array.from(candidates.keys());
  const others = rowsOf(await db.execute(sql`SELECT ${JOB_PHONE10} AS phone10, j.jobDate AS jobDate, j.frequency AS frequency
    FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
    WHERE j.jobDate >= ${lookBack} AND LOWER(j.bookingStatus) NOT IN ${NOT_ON_SCHEDULE}
      AND ${JOB_PHONE10} IN (${sql.join(phones.map(phone => sql`${phone}`), sql`, `)})`));
  const skip = new Set<string>();
  for (const job of others) {
    const phone = phone10(job.phone10);
    const candidate = phone ? candidates.get(phone) : null;
    if (!phone || !candidate) continue;
    // Booked again after it, or a regular customer anyway.
    if (String(job.jobDate) > String(candidate.jobDate) || isRecurringFrequency(job.frequency)) skip.add(phone);
  }
  return phones.filter(phone => !skip.has(phone)).map(phone => {
    const job = candidates.get(phone)!;
    return { phone, name: firstText(job.name), service: firstText(job.service), jobDate: String(job.jobDate).slice(0, 10),
      offerCents: regularOfferCents(job.bedrooms, job.bathrooms, job.homeType) };
  });
}

// ─── 4. Money at risk ───────────────────────────────────────────────────────────────────────────────────────────────

const cardText = (visit: VisitFacts) => visit.card
  ? `${visit.card.brand ?? "Card"} •${visit.card.last4}${visit.card.expMonth && visit.card.expYear ? ` exp ${String(visit.card.expMonth).padStart(2, "0")}/${String(visit.card.expYear).slice(-2)}` : ""}`
  : null;

/** Why this visit's money is at risk, or null. */
export function riskReason(visit: VisitFacts, today: string): string | null {
  if (!visit.active || visit.launch27Billed || paidOtherwise(visit) || isCharged(visit)) return null;
  if (visit.date < today) {
    const counted = visit.completed && visit.paymentMethod === "card" && visit.coveredBy !== "invoice_paid" && visit.coveredBy !== "invoice_open";
    return counted ? "Unpaid" : null;
  }
  const last = visit.payments[0] ?? null;
  if (last?.status === "failed" || (!last && visit.bookingDecline)) return "Charge failed";
  if (!cardBilled(visit)) return null;
  if (!visit.card) return "No card";
  if (cardExpiresBefore(visit.card, visit.date)) return "Card expiring";
  return null;
}

export function atRiskCard(visits: VisitFacts[], today: string): MoneyCard {
  const found = visits.flatMap(visit => {
    const reason = riskReason(visit, today);
    const phone = phone10(visit.phone);
    return reason && phone && !INTERNAL_NUMBERS.has(phone) ? [{ visit, reason, phone }] : [];
  });
  // Soonest first (owner-approved order): by cleaning date, then time.
  found.sort((a, b) => a.visit.date.localeCompare(b.visit.date) || String(a.visit.time ?? "").localeCompare(String(b.visit.time ?? "")) || a.visit.jobId - b.visit.jobId);
  const rows = found.map(({ visit, reason, phone }) => ({
    phone, name: visit.customer || "(no name)", tag: reason,
    detail: reason === "Unpaid" ? `Finished ${shortDay(visit.date)} · not charged yet`
      : [`Cleaning ${shortDay(visit.date)}${visit.time ? `, ${visit.time}` : ""}`, reason === "No card" ? "no card on file" : cardText(visit),
        reason === "Charge failed" && visit.payments[0]?.error ? visit.payments[0].error : null].filter(Boolean).join(" · "),
    amountCents: visit.priceCents > 0 ? visit.priceCents : null, amountLabel: visit.priceCents > 0 ? "due" : null, bookingId: visit.bookingId ?? null,
  } satisfies MoneyRow));
  return {
    key: "at_risk", title: "Money at risk", order: "Soonest first", teammate: "Sofia",
    count: rows.length, totalCents: rows.reduce((sum, row) => sum + (row.amountCents ?? 0), 0), totalLabel: "due", rows,
  };
}

export async function readAtRiskVisits(db: Db, nowMs: number): Promise<{ today: string; visits: VisitFacts[] }> {
  const today = easternDate(nowMs);
  const dates: string[] = [];
  for (let offset = -FINISHED_UNPAID_DAYS; offset <= AT_RISK_AHEAD_DAYS; offset++) dates.push(addDays(today, offset));
  return { today, visits: await loadVisitFacts(db, dates) };
}

// ─── The whole desk ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Keeps the stored copy small enough for the settings table: at most ROWS_KEPT rows a list, fewer if still too long. */
export function trimForStorage(snapshot: MoneySnapshot): MoneySnapshot {
  let keep = ROWS_KEPT;
  let trimmed: MoneySnapshot = { ...snapshot, cards: snapshot.cards.map(card => ({ ...card, rows: card.rows.slice(0, keep) })) };
  while (JSON.stringify(trimmed).length > MAX_STORED_CHARS && keep > 5) {
    keep = Math.floor(keep * 0.75);
    trimmed = { ...snapshot, cards: snapshot.cards.map(card => ({ ...card, rows: card.rows.slice(0, keep) })) };
  }
  return trimmed;
}

/** Builds all four lists, everyone on them (owner, 2026-12-27: "Remove the caps that hide data"; only the stored copy is
 * trimmed, to fit its settings column). A list that fails to read is left empty (the others still show). Reads only. */
export async function buildMoneyDesk(db: Db, nowMs: number): Promise<MoneySnapshot> {
  const safe = async <T>(label: string, read: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await read(); } catch (error) {
      console.error(`[MoneyDesk] ${label} failed:`, error instanceof Error ? error.message : error);
      return fallback;
    }
  };
  const [quoted, regulars, oneTime, atRisk] = await Promise.all([
    safe("quoted", () => readQuotedFacts(db, nowMs), [] as QuotedFact[]),
    safe("regulars", () => readRegularFacts(db, nowMs), [] as RegularFact[]),
    safe("one-time", () => readOneTimeFacts(db, nowMs), [] as OneTimeFact[]),
    safe("at risk", () => readAtRiskVisits(db, nowMs), { today: easternDate(nowMs), visits: [] as VisitFacts[] }),
  ]);
  return ({
    version: 1, day: easternDate(nowMs), builtAtMs: nowMs,
    cards: [quotedCard(quoted, nowMs), regularsCard(regulars), oneTimeCard(oneTime), atRiskCard(atRisk.visits, atRisk.today)],
  });
}

async function readSetting(db: Db, key: string): Promise<string | null> {
  const rows = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return rows[0]?.value ?? null;
}
async function writeSetting(db: Db, key: string, value: string, label: string, description: string): Promise<void> {
  const existing = await db.select({ id: appSettings.id }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  if (existing.length) await db.update(appSettings).set({ value }).where(eq(appSettings.key, key));
  else await db.insert(appSettings).values({ key, value, label, description, fieldType: "text" } as any);
}

export function parseSnapshot(value: unknown): MoneySnapshot | null {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : null;
    return parsed && parsed.version === 1 && typeof parsed.day === "string" && Array.isArray(parsed.cards) ? parsed as MoneySnapshot : null;
  } catch {
    return null;
  }
}
export function parseTexted(value: unknown): TextedMarks {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as TextedMarks : {};
  } catch {
    return {};
  }
}

/** Builds today's lists and stores them (the 7 AM job, and the first opening of the day if the job hasn't run). Returns
 * everyone; the stored copy is trimmed to fit the settings column. */
export async function refreshMoneyDesk(db: Db, nowMs: number): Promise<MoneySnapshot> {
  const snapshot = await buildMoneyDesk(db, nowMs);
  await writeSetting(db, SNAPSHOT_SETTING, JSON.stringify(trimForStorage(snapshot)), "Money Desk: today's lists (internal)",
    "Built every morning at 7 AM for the Money Desk board. Not edited by hand.");
  return snapshot;
}

/** Today's lists: the stored copy when it is from today, otherwise built now. */
export async function todaysMoneyDesk(db: Db, nowMs: number): Promise<MoneySnapshot> {
  const stored = parseSnapshot(await readSetting(db, SNAPSHOT_SETTING));
  if (stored && stored.day === easternDate(nowMs)) return stored;
  return refreshMoneyDesk(db, nowMs);
}

export const textedKey = (card: MoneyCardKey, phone: string) => `${card}:${phone10(phone) ?? phone}`;

export async function readTextedMarks(db: Db): Promise<TextedMarks> {
  return parseTexted(await readSetting(db, TEXTED_SETTING));
}

/** "✓ Texted … by …" on a row, after staff sent a text from the page. Marks older than 30 days are dropped. */
export async function markTexted(db: Db, card: MoneyCardKey, phone: string, by: string, nowMs: number): Promise<TextedMarks> {
  if (!phone10(phone)) throw new Error("Unknown phone number.");
  const marks = await readTextedMarks(db);
  marks[textedKey(card, phone)] = { atMs: nowMs, by: by.slice(0, 80) };
  for (const [key, mark] of Object.entries(marks)) if (!mark || mark.atMs < nowMs - 30 * DAY) delete marks[key];
  await writeSetting(db, TEXTED_SETTING, JSON.stringify(marks), "Money Desk: texted marks (internal)",
    "Which Money Desk rows staff texted, and who. Not edited by hand.");
  return marks;
}

// ─── Maya's 9 AM line ───────────────────────────────────────────────────────────────────────────────────────────────

const WIN_NAME: Record<MoneyCardKey, string> = { quoted: "the quotes", regulars: "the regulars", one_time: "one-time customers", at_risk: "the money at risk" };

/** "Money Desk: $8,420 quoted not booked, 6 regulars stopped ($31.2k a year), $1,250 at risk. Biggest win: the regulars." */
export function moneyDeskLine(snapshot: MoneySnapshot): string | null {
  const card = (key: MoneyCardKey) => snapshot.cards.find(item => item.key === key);
  const quoted = card("quoted"), regulars = card("regulars"), oneTime = card("one_time"), atRisk = card("at_risk");
  const parts = [
    quoted?.count ? `${money(quoted.totalCents)} quoted not booked` : null,
    regulars?.count ? `${regulars.count} regular${regulars.count === 1 ? "" : "s"} stopped${regulars.totalCents ? ` (${money(regulars.totalCents)} a year)` : ""}` : null,
    oneTime?.count ? `${oneTime.count} one-time customer${oneTime.count === 1 ? "" : "s"} to turn regular` : null,
    atRisk?.count ? `${money(atRisk.totalCents)} at risk` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  const biggest = snapshot.cards.filter(item => item.count > 0).sort((a, b) => b.totalCents - a.totalCents)[0];
  return `Money Desk: ${parts.join(", ")}.${biggest && biggest.totalCents > 0 ? ` Biggest win: ${WIN_NAME[biggest.key]}.` : ""}`;
}

/** Once a day (the message carries the day's unique key, so a restart or a second server can't post it twice). Sends no texts. */
export async function postMoneyDeskMorningLine(db: Db, nowMs: number, broadcast: (event: string, data: Record<string, unknown>) => void):
  Promise<{ posted: boolean; line: string | null }> {
  const snapshot = await todaysMoneyDesk(db, nowMs);
  const body = moneyDeskLine(snapshot);
  if (!body) return { posted: false, line: null };
  try {
    await db.insert(opsChatMessages).values({
      channel: "command", authorName: "Maya", authorRole: "agent", body,
      activeDedupKey: `money-desk:${snapshot.day}`,
      metadata: JSON.stringify({ moneyDesk: { day: snapshot.day, totals: snapshot.cards.map(card => ({ key: card.key, count: card.count, totalCents: card.totalCents })), href: "/admin/boards/money-desk" } }),
    });
  } catch {
    // Today's line is already there.
    return { posted: false, line: body };
  }
  broadcast("new_message", { channel: "command" });
  return { posted: true, line: body };
}

// ─── Drafts (staff edit them; nothing is sent from here) ────────────────────────────────────────────────────────────

const firstName = (name: string) => {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first && first !== "(no" ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : "there";
};

/** The plain draft, used when the AI draft isn't available. */
export function templateDraft(card: MoneyCardKey, row: Pick<MoneyRow, "name" | "offerCents"> & { tag?: string | null }): string {
  const hi = `Hi ${firstName(row.name)}, it's Maids in Black.`;
  if (card === "quoted") return `${hi} Just checking in on your cleaning quote. Would you like us to get you on the calendar? Happy to answer any questions.`;
  if (card === "regulars") return `${hi} We miss taking care of your home! Would you like us to get your next cleaning on the calendar?`;
  if (card === "one_time") return `${hi} Thanks again for having us! If you'd like to keep it this clean, a cleaning every 2 weeks would be ${row.offerCents ? `${money(row.offerCents)} a visit` : "at our regular-service price"}. Want us to set that up?`;
  if (row.tag === "Unpaid") return `${hi} Thank you for having us! We still need to collect payment for your recent cleaning. Could you reply here so we can get it sorted?`;
  return `${hi} We need a card on file for your upcoming cleaning.`;
}

export const DRAFT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["text"],
  properties: { text: { type: "string", description: "The text message, under 320 characters." } },
};

export const DRAFT_SYSTEM_PROMPT = `You write one short text message (SMS) from Maids in Black, a house cleaning company, to a customer. A staff member will read it, may edit it, and decides whether to send it.
Rules:
- Warm, plain and brief: two or three sentences, under 320 characters. No emojis, no links, no sign-off name.
- Only state prices given to you below; never invent a price, discount, date or promise.
- Don't mention fees, cancellation policies or that you are an AI.
- If the recent texts show the customer said no, asked us to stop, or is upset, still write a short, gentle message (the staff member will decide).
Answer with JSON: {"text": "..."}.`;

const GOAL: Record<Exclude<MoneyCardKey, "at_risk">, string> = {
  quoted: "We sent this person a price recently and they haven't booked. Write a friendly check-in that invites them to book.",
  regulars: "This is a regular customer who is overdue for their usual cleaning. Write a friendly note inviting them to get their next cleaning on the calendar.",
  one_time: "This customer had a one-time cleaning recently and hasn't booked again. Write a friendly note offering regular cleanings every 2 weeks.",
};

export function draftUserPrompt(card: Exclude<MoneyCardKey, "at_risk">, row: MoneyRow, recent: Array<{ from: "customer" | "us"; text: string }>): string {
  const lines = [GOAL[card], "", `Customer's first name: ${firstName(row.name)}`, `What we know: ${row.detail}`];
  if (card === "one_time" && row.offerCents) lines.push(`Price of a regular cleaning every 2 weeks: ${money(row.offerCents)} a visit.`);
  if (card === "quoted" && row.amountCents) lines.push(`The price we quoted: ${money(row.amountCents)}.`);
  if (recent.length) {
    lines.push("", "Recent texts (oldest first):");
    for (const message of recent) lines.push(`${message.from === "us" ? "Us" : "Customer"}: ${message.text.replace(/\s+/g, " ").slice(0, 400)}`);
  }
  return lines.join("\n");
}

export type DraftRunner = (request: { systemPrompt: string; userPrompt: string; outputSchema: Record<string, unknown> }) => Promise<string>;

/** The last few texts with this phone, oldest first (the newest conversation). Reads only. */
export async function readRecentTexts(db: Db, phone: string): Promise<Array<{ from: "customer" | "us"; text: string }>> {
  const key = phone10(phone);
  if (!key) return [];
  const rows = rowsOf(await db.execute(sql`SELECT messageHistory FROM conversation_sessions
    WHERE RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) = ${key} ORDER BY updatedAt DESC LIMIT 1`));
  let history: Array<{ role?: string; content?: string }> = [];
  try { history = JSON.parse(String(rows[0]?.messageHistory ?? "[]")); } catch { history = []; }
  return (Array.isArray(history) ? history : [])
    .filter(message => typeof message?.content === "string" && message.content.trim() && (message.role === "user" || message.role === "assistant"))
    .slice(-6).map(message => ({ from: message.role === "user" ? "customer" as const : "us" as const, text: String(message.content) }));
}

/** A draft for one row: the AI's, or the plain one if the AI isn't available. Never sends anything. */
export async function draftMoneyText(db: Db, card: MoneyCardKey, phone: string, nowMs: number, runner: DraftRunner | null):
  Promise<{ text: string; fromAi: boolean }> {
  const findRow = (snapshot: MoneySnapshot) => snapshot.cards.find(item => item.key === card)?.rows.find(item => item.phone === phone10(phone));
  // The board shows everyone; the stored copy keeps the first rows of each list, so anyone past them is found in a fresh build.
  const row = findRow(await todaysMoneyDesk(db, nowMs)) ?? findRow(await buildMoneyDesk(db, nowMs));
  if (!row) throw new Error("That customer isn't on today's list.");
  const fallback = { text: templateDraft(card, row), fromAi: false };
  if (card === "at_risk" || !runner) return fallback;
  try {
    const recent = await readRecentTexts(db, phone).catch(() => []);
    const raw = await runner({ systemPrompt: DRAFT_SYSTEM_PROMPT, userPrompt: draftUserPrompt(card, row, recent), outputSchema: DRAFT_OUTPUT_SCHEMA });
    const text = (JSON.parse(raw) as { text?: unknown }).text;
    return typeof text === "string" && text.trim() ? { text: text.trim().slice(0, 600), fromAi: true } : fallback;
  } catch (error) {
    console.warn("[MoneyDesk] AI draft unavailable:", error instanceof Error ? error.message : error);
    return fallback;
  }
}

