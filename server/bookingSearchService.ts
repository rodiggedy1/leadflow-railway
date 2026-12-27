import { and, desc, inArray, isNotNull, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { bookings, leadflowJobs } from "../drizzle/schema";

/** Booking CRM search (owner-approved 2026-12-01): every booking on every date, READ-ONLY. Native LeadFlow bookings and
 * Launch27-imported visits, matched on customer name, phone (any format), email, address and booking number, on the
 * booking AND on its visits. Each result carries its last and next visit and every visit (past and upcoming), each one
 * openable on its own day (owner, 2026-12-01: past visits such as an October job must be findable).
 * Bounded: a few selects per search, at most SEARCH_LIMIT results and VISITS_PER_RESULT visits each. */
export const SEARCH_LIMIT = 20;
export const VISITS_PER_RESULT = 60;
/** The AI teammates' find_customer (owner, 2026-12-27: "Remove the caps that hide data"): every match, with these safety
 * bounds on what one search reads; `capped` says when one was reached. The Booking CRM search is unchanged. */
export const FULL_SEARCH_ROWS = 5000;
const FULL_SEARCH_VISITS = 100_000;
type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;

export type BookingSearchVisit = {
  /** The CRM row key to open this visit with (booking:ID or leadflow:job:ID), on `date`. */
  key: string; date: string; status: string; upcoming: boolean;
  /** Cancelled / skipped / moved: shown in the day list only with the "show inactive" option. */
  inactive: boolean;
};
export type BookingSearchResult = {
  kind: "booking" | "launch27";
  /** The CRM row key of the primary visit (next upcoming, else the latest). */
  key: string;
  customerName: string; customerPhone: string | null; customerEmail: string | null; address: string | null;
  number: string; status: string; frequency: string | null;
  /** The primary visit to open: the next upcoming one, else the latest. */
  date: string; upcoming: boolean; inactive: boolean;
  /** The latest visit before today that took place (or the latest past one), and the next upcoming active one. */
  last: BookingSearchVisit | null; next: BookingSearchVisit | null;
  /** Every visit, newest first (at most VISITS_PER_RESULT), and how many there are in all. */
  visits: BookingSearchVisit[]; visitCount: number;
};

const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const escapeLike = (value: string) => value.replace(/[\\%_]/g, match => `\\${match}`);
const contains = (column: AnyColumn, value: string) => sql`LOWER(${column}) LIKE ${`%${escapeLike(value.toLowerCase())}%`}`;
const digitsOnly = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");
const inactive = (status: string) => INACTIVE.has(status.trim().toLowerCase());

/** Phone mode when the query is only a phone number in any format (at least 4 digits); a leading US 1 is ignored. */
export function parseSearch(raw: string): { phone: string | null; tokens: string[]; l27Id: number | null } {
  const query = raw.trim().slice(0, 100);
  const digits = digitsOnly(query);
  if (/^[\d\s()+.\-]+$/.test(query) && digits.length >= 4) return { phone: digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits, tokens: [], l27Id: null };
  const l27 = query.match(/^l27[-\s#]*(\d{3,})$/i);
  return { phone: null, tokens: query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5), l27Id: l27 ? Number(l27[1]) : null };
}

/** Last, next, primary and the visit list of one result, from its visits. */
function summarize(visits: BookingSearchVisit[], today: string) {
  const newest = visits.slice().sort((a, b) => b.date.localeCompare(a.date));
  const next = visits.filter(visit => visit.date >= today && !visit.inactive).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
  const past = newest.filter(visit => visit.date < today);
  const last = past.find(visit => !visit.inactive) ?? past[0] ?? null;
  return { next, last, primary: next ?? newest[0] ?? null, visits: newest.slice(0, VISITS_PER_RESULT), visitCount: newest.length };
}

export async function searchBookings(db: Db, raw: string, today: string): Promise<BookingSearchResult[]> {
  return (await searchBookingsWith(db, raw, today, false)).results;
}

/** Every match (no SEARCH_LIMIT), for the AI teammates; `capped` when a safety bound was reached. Read-only. */
export async function searchAllBookings(db: Db, raw: string, today: string): Promise<{ results: BookingSearchResult[]; capped: boolean }> {
  return searchBookingsWith(db, raw, today, true);
}

async function searchBookingsWith(db: Db, raw: string, today: string, all: boolean): Promise<{ results: BookingSearchResult[]; capped: boolean }> {
  const { phone, tokens, l27Id } = parseSearch(raw);
  if (!phone && !tokens.length) return { results: [], capped: false };
  const candidates = all ? FULL_SEARCH_ROWS : 100, idLimit = all ? FULL_SEARCH_ROWS : 150, visitLimit = all ? FULL_SEARCH_VISITS : 20000, importedLimit = all ? FULL_SEARCH_ROWS : 2000;
  // Stored phones may be formatted ("(410) 555-0122", "+14105550122"): compare digits only.
  const phoneMatch = (column: AnyColumn) => sql`REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${column}, '(', ''), ')', ''), '-', ''), ' ', ''), '.', ''), '+', '') LIKE ${`%${phone}%`}`;
  // Every word must match somewhere (name, email, address or number): "lisa colum" finds Lisa in Columbia.
  const visitWhere = phone ? phoneMatch(leadflowJobs.customerPhone)
    : l27Id ? sql`${leadflowJobs.launch27BookingId} = ${l27Id}`
    : and(...tokens.map(token => or(contains(leadflowJobs.customerName, token), contains(leadflowJobs.customerEmail, token), contains(leadflowJobs.jobAddress, token))!));

  // LeadFlow bookings: matched on the booking itself, or on any of its visits (a visit can carry the name or phone too).
  const bookingWhere = phone ? phoneMatch(bookings.customerPhone)
    : and(...tokens.map(token => or(contains(bookings.customerName, token), contains(bookings.customerEmail, token), contains(bookings.address, token), contains(bookings.publicBookingNumber, token))!));
  const byBooking = await db.select({ id: bookings.id }).from(bookings).where(bookingWhere).orderBy(desc(bookings.updatedAt)).limit(candidates);
  const byVisit = await db.selectDistinct({ id: leadflowJobs.bookingId }).from(leadflowJobs).where(and(isNotNull(leadflowJobs.bookingId), visitWhere)).limit(candidates);
  const matched = Array.from(new Set([...byBooking.map(row => row.id), ...byVisit.map(row => row.id!).filter(Boolean)]));
  const ids = matched.slice(0, idLimit);
  const native = ids.length ? await db.select({ id: bookings.id, number: bookings.publicBookingNumber, customerName: bookings.customerName, customerPhone: bookings.customerPhone,
    customerEmail: bookings.customerEmail, address: bookings.address, status: bookings.status, recurrence: bookings.recurrence, date: bookings.requestedLocalDate })
    .from(bookings).where(inArray(bookings.id, ids)) : [];
  const nativeVisits = native.length ? await db.select({ bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus })
    .from(leadflowJobs).where(inArray(leadflowJobs.bookingId, native.map(row => row.id))).limit(visitLimit) : [];
  const results: Array<BookingSearchResult & { score: number }> = [];
  for (const row of native) {
    const key = `booking:${row.id}`;
    const visits: BookingSearchVisit[] = nativeVisits.filter(visit => visit.bookingId === row.id)
      .map(visit => ({ key, date: visit.jobDate, status: visit.bookingStatus, upcoming: visit.jobDate >= today, inactive: inactive(visit.bookingStatus) }));
    // A booking without visit records yet (e.g. waiting for a team): its own date.
    if (!visits.length) visits.push({ key, date: row.date, status: row.status, upcoming: row.date >= today, inactive: inactive(row.status) });
    const summary = summarize(visits, today), primary = summary.primary!;
    results.push({ kind: "booking", key, customerName: row.customerName, customerPhone: row.customerPhone, customerEmail: row.customerEmail,
      address: row.address, number: row.number, status: row.status, frequency: row.recurrence,
      date: primary.date, upcoming: primary.upcoming, inactive: inactive(row.status) || primary.inactive,
      last: summary.last, next: summary.next, visits: summary.visits, visitCount: summary.visitCount, score: score(row.customerName, row.number, raw, primary.upcoming) });
  }

  // Launch27-imported visits (no LeadFlow booking): one result per customer and address, with all their visits.
  const l27 = await db.select({ id: leadflowJobs.id, launch27BookingId: leadflowJobs.launch27BookingId, customerName: leadflowJobs.customerName, customerPhone: leadflowJobs.customerPhone,
    customerEmail: leadflowJobs.customerEmail, address: leadflowJobs.jobAddress, status: leadflowJobs.bookingStatus, frequency: leadflowJobs.frequency, date: leadflowJobs.jobDate })
    .from(leadflowJobs).where(and(isNull(leadflowJobs.bookingId), visitWhere)).orderBy(desc(leadflowJobs.jobDate)).limit(importedLimit);
  const groups = new Map<string, typeof l27>();
  for (const row of l27) {
    const id = `${digitsOnly(row.customerPhone).slice(-10) || row.customerName.toLowerCase()}|${(row.address ?? "").toLowerCase()}`;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  for (const rows of Array.from(groups.values())) {
    const visits: BookingSearchVisit[] = rows.map(row => ({ key: `leadflow:job:${row.id}`, date: row.date, status: row.status, upcoming: row.date >= today, inactive: inactive(row.status) }));
    const summary = summarize(visits, today), primary = summary.primary!;
    const shown = rows.find(row => `leadflow:job:${row.id}` === primary.key) ?? rows[0];
    const number = shown.launch27BookingId ? `L27-${shown.launch27BookingId}` : `LF-${shown.id}`;
    results.push({ kind: "launch27", key: primary.key, customerName: shown.customerName, customerPhone: shown.customerPhone, customerEmail: shown.customerEmail,
      address: shown.address, number, status: shown.status, frequency: shown.frequency, date: primary.date, upcoming: primary.upcoming, inactive: primary.inactive,
      last: summary.last, next: summary.next, visits: summary.visits, visitCount: summary.visitCount, score: score(shown.customerName, number, raw, primary.upcoming) });
  }
  // Best match first: exact number, then names starting with the search, then upcoming visits soonest, then the most recent.
  const sorted = results.sort((a, b) => b.score - a.score || Number(b.upcoming) - Number(a.upcoming)
    || (a.upcoming ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
  const capped = all && (byBooking.length >= candidates || byVisit.length >= candidates || matched.length > idLimit || nativeVisits.length >= visitLimit || l27.length >= importedLimit);
  return { results: (all ? sorted : sorted.slice(0, SEARCH_LIMIT)).map(({ score: _score, ...result }) => result), capped };
}

function score(name: string, number: string, raw: string, upcoming: boolean): number {
  const query = raw.trim().toLowerCase(), lowerName = name.toLowerCase();
  return (number.toLowerCase() === query ? 100 : 0) + (lowerName === query ? 60 : lowerName.startsWith(query) ? 40 : lowerName.split(/\s+/).some(word => word.startsWith(query)) ? 25 : 0) + (upcoming ? 5 : 0);
}
