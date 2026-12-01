import { and, desc, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { bookings, leadflowJobs } from "../drizzle/schema";

/** Booking CRM search (owner-approved 2026-12-01): every booking on every date, READ-ONLY. Native LeadFlow bookings and
 * Launch27-imported visits, matched on customer name, phone (any format), email, address and booking number. Each
 * result carries the appointment to open (the next upcoming one, else the latest) so the CRM lands on the right day.
 * Bounded: at most a few small selects per search and at most SEARCH_LIMIT results. */
export const SEARCH_LIMIT = 20;
type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;

export type BookingSearchResult = {
  kind: "booking" | "launch27";
  /** The CRM row key to open (booking:ID or leadflow:job:ID). */
  key: string;
  customerName: string; customerPhone: string | null; customerEmail: string | null; address: string | null;
  number: string; status: string; frequency: string | null;
  /** The appointment to open: its date and whether it is still to come. */
  date: string; upcoming: boolean;
  /** The appointment is cancelled / skipped / moved (shown only with the "show inactive" option). */
  inactive: boolean;
};

const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const escapeLike = (value: string) => value.replace(/[\\%_]/g, match => `\\${match}`);
const contains = (column: AnyColumn, value: string) => sql`LOWER(${column}) LIKE ${`%${escapeLike(value.toLowerCase())}%`}`;
const digitsOnly = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");

/** Phone mode when the query is only a phone number in any format (at least 4 digits); a leading US 1 is ignored. */
export function parseSearch(raw: string): { phone: string | null; tokens: string[]; l27Id: number | null } {
  const query = raw.trim().slice(0, 100);
  const digits = digitsOnly(query);
  if (/^[\d\s()+.\-]+$/.test(query) && digits.length >= 4) return { phone: digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits, tokens: [], l27Id: null };
  const l27 = query.match(/^l27[-\s#]*(\d{3,})$/i);
  return { phone: null, tokens: query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5), l27Id: l27 ? Number(l27[1]) : null };
}

export async function searchBookings(db: Db, raw: string, today: string): Promise<BookingSearchResult[]> {
  const { phone, tokens, l27Id } = parseSearch(raw);
  if (!phone && !tokens.length) return [];
  // Stored phones may be formatted ("(410) 555-0122", "+14105550122"): compare digits only.
  const phoneMatch = (column: AnyColumn) => sql`REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${column}, '(', ''), ')', ''), '-', ''), ' ', ''), '.', ''), '+', '') LIKE ${`%${phone}%`}`;
  // Every word must match somewhere (name, email, address or number): "lisa colum" finds Lisa in Columbia.
  const nativeWhere = phone ? phoneMatch(bookings.customerPhone)
    : and(...tokens.map(token => or(contains(bookings.customerName, token), contains(bookings.customerEmail, token), contains(bookings.address, token), contains(bookings.publicBookingNumber, token))!));
  const native = await db.select({ id: bookings.id, number: bookings.publicBookingNumber, customerName: bookings.customerName, customerPhone: bookings.customerPhone,
    customerEmail: bookings.customerEmail, address: bookings.address, status: bookings.status, recurrence: bookings.recurrence, date: bookings.requestedLocalDate })
    .from(bookings).where(nativeWhere).orderBy(desc(bookings.updatedAt)).limit(40);

  // The appointment to open for each native booking: next upcoming active one, else the latest; else the booking date.
  const visits = native.length ? await db.select({ bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus })
    .from(leadflowJobs).where(inArray(leadflowJobs.bookingId, native.map(row => row.id))).limit(4000) : [];
  const results: Array<BookingSearchResult & { score: number }> = native.map(row => {
    const own = visits.filter(visit => visit.bookingId === row.id);
    const next = own.filter(visit => visit.jobDate >= today && !INACTIVE.has(visit.bookingStatus.toLowerCase())).sort((a, b) => a.jobDate.localeCompare(b.jobDate))[0];
    const latest = own.slice().sort((a, b) => b.jobDate.localeCompare(a.jobDate))[0];
    const chosen = next ?? latest ?? null;
    const date = chosen?.jobDate ?? row.date;
    const cancelled = INACTIVE.has(row.status.toLowerCase());
    return { kind: "booking", key: `booking:${row.id}`, customerName: row.customerName, customerPhone: row.customerPhone, customerEmail: row.customerEmail,
      address: row.address, number: row.number, status: row.status, frequency: row.recurrence, date, upcoming: date >= today,
      inactive: cancelled || Boolean(chosen && INACTIVE.has(chosen.bookingStatus.toLowerCase())), score: score(row.customerName, row.number, raw, date >= today) };
  });

  // Launch27-imported visits (no LeadFlow booking): one result per customer and address, opening their next visit.
  const l27Where = phone ? phoneMatch(leadflowJobs.customerPhone)
    : l27Id ? sql`${leadflowJobs.launch27BookingId} = ${l27Id}`
    : and(...tokens.map(token => or(contains(leadflowJobs.customerName, token), contains(leadflowJobs.customerEmail, token), contains(leadflowJobs.jobAddress, token))!));
  const l27 = await db.select({ id: leadflowJobs.id, launch27BookingId: leadflowJobs.launch27BookingId, customerName: leadflowJobs.customerName, customerPhone: leadflowJobs.customerPhone,
    customerEmail: leadflowJobs.customerEmail, address: leadflowJobs.jobAddress, status: leadflowJobs.bookingStatus, frequency: leadflowJobs.frequency, date: leadflowJobs.jobDate })
    .from(leadflowJobs).where(and(isNull(leadflowJobs.bookingId), l27Where)).orderBy(desc(leadflowJobs.jobDate)).limit(300);
  const groups = new Map<string, typeof l27>();
  for (const row of l27) {
    const id = `${digitsOnly(row.customerPhone) || row.customerName.toLowerCase()}|${(row.address ?? "").toLowerCase()}`;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  for (const rows of Array.from(groups.values())) {
    const next = rows.filter(row => row.date >= today && !INACTIVE.has(row.status.toLowerCase())).sort((a, b) => a.date.localeCompare(b.date))[0];
    const chosen = next ?? rows[0]; // rows are newest first
    const number = chosen.launch27BookingId ? `L27-${chosen.launch27BookingId}` : `LF-${chosen.id}`;
    results.push({ kind: "launch27", key: `leadflow:job:${chosen.id}`, customerName: chosen.customerName, customerPhone: chosen.customerPhone, customerEmail: chosen.customerEmail,
      address: chosen.address, number, status: chosen.status, frequency: chosen.frequency, date: chosen.date, upcoming: chosen.date >= today,
      inactive: INACTIVE.has(chosen.status.toLowerCase()), score: score(chosen.customerName, number, raw, chosen.date >= today) });
  }
  // Best match first: exact number, then names starting with the search, then upcoming appointments soonest.
  return results.sort((a, b) => b.score - a.score || Number(b.upcoming) - Number(a.upcoming)
    || (a.upcoming ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)))
    .slice(0, SEARCH_LIMIT).map(({ score: _score, ...result }) => result);
}

function score(name: string, number: string, raw: string, upcoming: boolean): number {
  const query = raw.trim().toLowerCase(), lowerName = name.toLowerCase();
  return (number.toLowerCase() === query ? 100 : 0) + (lowerName === query ? 60 : lowerName.startsWith(query) ? 40 : lowerName.split(/\s+/).some(word => word.startsWith(query)) ? 25 : 0) + (upcoming ? 5 : 0);
}
