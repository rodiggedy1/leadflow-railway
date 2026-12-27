/**
 * Launch27 → LeadFlow booking migration (Release 2, owner-approved 2026-11-30).
 *
 * Preview (reads only) → migrate selected schedules (one transaction each) → undo (only while nothing has happened since).
 * - Source: the existing Launch27 reader (getCompletedBookingsForDate, read-only). Without a Launch27 connection there is
 *   no source and nothing can be previewed or migrated.
 * - Each upcoming Launch27 visit of a schedule becomes a visit of ONE native booking: an imported Day Board visit is
 *   converted in place (same ID, portal activity, photos and history kept); a visit not imported yet is created with the
 *   existing import mapper. Every visit keeps its Launch27 ID, which blocks any re-import.
 * - Exact Launch27 prices are kept as fixed amounts (per visit, plus a fixed price for later visits).
 * - The booking's team, schedule and price use the existing native booking code; later visits come from the Release 1
 *   recurring-visit job (which must be switched on). Nothing is sent to customers or teams; no payment record is touched.
 * - Each migrated booking has a migration record (ops_chat_messages, channel "launch27_migration") with the Launch27 IDs,
 *   the Stripe customer ID and the exact "before" state of every visit, for undo.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import {
  bookingAssignments, bookingCashAppPayments, bookingFunnelRecords, bookingNotificationDeliveries, bookingPaymentProfiles,
  bookingSeries, bookings, cleanerJobs, cleanerPortalJobPhotos, cleanerPortalJobProgress, cleanerPortalJobSignoffs, confirmationCalls, leadflowBookingMessages,
  leadflowJobPayrollAdjustments, leadflowJobs, opsChatMessages, schedulingTeams, type Booking, type LeadflowJob,
} from "../drizzle/schema";
import { effectiveNativeVisitAmount, nativeBookingManualAmountsSchema, type NativeBookingManualAmounts } from "../shared/nativeBookingManualAmounts";
import { ENV } from "./_core/env";
import { nativeBookingCustomerNotes, nativeBookingExtras, nativeBookingFrequency } from "./bookingLifecycleService";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import type { PreparedNativeBooking } from "./bookingsService";
import { persistCanonicalBooking } from "./canonicalBookingPersistence";
import type { getDb } from "./db";
import type { Launch27Booking, Launch27SyncResult } from "./launch27";
import { saveLaunch27StaffNotes } from "./leadflowLaunch27VisitNotes";
import {
  buildRecurringLeadflowJobValues, getConsecutiveBusinessDates, getEasternBusinessDate, isActiveLaunch27Booking, isSameLeadflowJobIdentity, launch27BookingToLeadflowJob,
  launch27BookingTotalCents, LEADFLOW_JOB_ORIGIN_LAUNCH27, LEADFLOW_JOB_ORIGIN_RECURRENCE,
} from "./leadflowJobsService";
import {
  getLaunch27MigrationMarker, launch27AddressKey, launch27MigrationRecurrence, launch27PhoneKey, LAUNCH27_MIGRATION_PRICING_VERSION,
  LAUNCH27_MIGRATION_SOURCE, launch27HourlyLabel, loadMigratedLaunch27Registry, migratedScheduleOf, onLaunch27Cadence, type Launch27MigrationMarker, type MigratedHourlyFields, type MigratedLaunch27Registry, type MigrationRecurrence,
} from "./launch27MigrationRegistry";
import { addBusinessDays, extendBookingHorizon, nativeRecurrenceEnabled, NATIVE_RECURRENCE_HORIZON_DAYS } from "./nativeRecurrenceHorizon";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";
import { normalizePhone } from "./utils/phone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const LAUNCH27_MIGRATION_CHANNEL = "launch27_migration";
export const LAUNCH27_MIGRATION_RECORD_ACTION = "launch27_migration_booking";
export const LAUNCH27_MIGRATION_DEFAULT_DAYS = 45;
export const LAUNCH27_MIGRATION_MAX_DAYS = NATIVE_RECURRENCE_HORIZON_DAYS;
const TIME_ZONE = "America/New_York";
const NATIVE_FIRST_ORIGIN = "native_booking";
export const ACTIVE_VISIT = ["assigned", "unassigned"];

// ── Source ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Launch27MigrationEntry = { date: string; booking: Launch27Booking };
export type Launch27MigrationReader = { kind: "launch27"; read: (date: string) => Promise<Launch27SyncResult> };

const easternDateOf = (value: string) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? getEasternBusinessDate(time) : null;
};

/** The live Launch27 reader (read only), or null when Launch27 is not connected. */
export async function launch27MigrationReader(_db: Db): Promise<Launch27MigrationReader | null> {
  if (!ENV.launch27BearerToken) return null;
  const { getCompletedBookingsForDate } = await import("./launch27");
  return { kind: "launch27", read: date => getCompletedBookingsForDate(date, { includeAll: true, pricingParameters: true }) };
}

/** Reads each date of the window (a few at a time). Any failed date fails the whole read: a partial picture is never used. */
export async function readLaunch27MigrationWindow(reader: Launch27MigrationReader, dates: string[], concurrency = 3): Promise<Launch27MigrationEntry[]> {
  const entries: Launch27MigrationEntry[] = [];
  const failures: string[] = [];
  for (let index = 0; index < dates.length; index += concurrency) {
    const results = await Promise.all(dates.slice(index, index + concurrency).map(async date => ({ date, result: await reader.read(date) })));
    for (const { date, result } of results) {
      if (result.error) { failures.push(`${date}: ${result.error.slice(0, 120)}`); continue; }
      for (const booking of result.bookings) entries.push({ date, booking });
    }
  }
  if (failures.length) throw new Error(`Launch27 could not be read for ${failures.length} date(s): ${failures.slice(0, 3).join("; ")}`);
  return entries;
}

/**
 * The window of upcoming Launch27 visits. It starts today (owner, 2026-12-09): today's visits migrate too, unless the team
 * has already started or finished them (see withoutStartedVisits). Past visits are never migrated.
 */
export function migrationWindow(input: { startDate?: string; days?: number }, today = getEasternBusinessDate()) {
  const startDate = input.startDate ?? today;
  if (startDate < today) throw new Error("The migration window can't start in the past: past visits stay as they are.");
  const days = Math.min(Math.max(Math.trunc(input.days ?? LAUNCH27_MIGRATION_DEFAULT_DAYS), 7), LAUNCH27_MIGRATION_MAX_DAYS);
  const dates = getConsecutiveBusinessDates(startDate, days);
  return { today, startDate, endDate: dates[dates.length - 1], days, dates };
}

const STARTED_STATUSES = ["completed", "complete", "on_the_way", "arrived", "in_progress", "started", "finishing_up", "wrapping_up", "issue_at_property"];

/**
 * Why a visit can't be moved or removed any more: the team is on the way, has arrived, started or finished it (team app,
 * Day Board or field jobs list). Null when nobody has started it. Never moves, removes or migrates a finished cleaning.
 */
export async function visitStartedReason(db: Db | Tx, visit: { id: number | null; launch27BookingId: number | null; jobDate: string; bookingStatus?: string | null }): Promise<string | null> {
  const status = String(visit.bookingStatus ?? "").trim().toLowerCase();
  if (status === "completed" || status === "complete") return "This cleaning is finished.";
  if (STARTED_STATUSES.includes(status)) return "The team has already started this cleaning.";
  if (visit.id !== null) {
    if ((await db.select({ id: cleanerPortalJobSignoffs.id }).from(cleanerPortalJobSignoffs).where(eq(cleanerPortalJobSignoffs.leadflowJobId, visit.id)).limit(1)).length)
      return "This cleaning is finished (the team signed it off).";
    const [progress] = await db.select({ jobStatus: cleanerPortalJobProgress.jobStatus, arrivedAt: cleanerPortalJobProgress.arrivedAt, startedAt: cleanerPortalJobProgress.startedAt })
      .from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, visit.id)).limit(1);
    if (progress && (progress.arrivedAt || progress.startedAt || STARTED_STATUSES.includes(String(progress.jobStatus ?? "").trim().toLowerCase())))
      return String(progress.jobStatus).trim().toLowerCase() === "completed" ? "This cleaning is finished." : "The team has already started this cleaning.";
  }
  if (visit.launch27BookingId !== null) {
    const fieldRows = await db.select({ jobStatus: cleanerJobs.jobStatus, bookingStatus: cleanerJobs.bookingStatus }).from(cleanerJobs)
      .where(and(eq(cleanerJobs.bookingId, visit.launch27BookingId), eq(cleanerJobs.jobDate, visit.jobDate)));
    for (const row of fieldRows) {
      const job = String(row.jobStatus ?? "").trim().toLowerCase(), booking = String(row.bookingStatus ?? "").trim().toLowerCase();
      if (job === "completed" || booking === "completed") return "This cleaning is finished.";
      if (STARTED_STATUSES.includes(job)) return "The team has already started this cleaning.";
    }
  }
  return null;
}

/** Today's Launch27 visits the team has started or finished stay in Launch27 (they finish there); every other visit is kept. */
export async function withoutStartedVisits(db: Db | Tx, entries: Launch27MigrationEntry[], today: string): Promise<Launch27MigrationEntry[]> {
  const todays = entries.filter(entry => entry.date <= today && isLaunch27BookingId(entry.booking?.id));
  if (!todays.length) return entries;
  const rows = await db.select({ id: leadflowJobs.id, launch27BookingId: leadflowJobs.launch27BookingId, bookingStatus: leadflowJobs.bookingStatus }).from(leadflowJobs)
    .where(inArray(leadflowJobs.launch27BookingId, todays.map(entry => entry.booking.id)));
  const started = new Set<number>();
  for (const entry of todays) {
    const row = rows.find(candidate => candidate.launch27BookingId === entry.booking.id);
    if (await visitStartedReason(db, { id: row?.id ?? null, launch27BookingId: entry.booking.id, jobDate: entry.date, bookingStatus: row?.bookingStatus ?? entry.booking.bookingStatus }))
      started.add(entry.booking.id);
  }
  return started.size ? entries.filter(entry => !started.has(entry.booking?.id)) : entries;
}

// ── Grouping into schedules ───────────────────────────────────────────────────────────────────────────────────────────
export type MigrationFlag = { code: string; message: string; severity: "blocking" | "confirm" | "info" };
export type MigrationOccurrence = {
  launch27BookingId: number; date: string; localTime: string | null; serviceDateTime: string; amountCents: number;
  teams: Array<{ id: number; title: string }>; booking: Launch27Booking;
};
export type MigrationSchedule = {
  key: string; groupKey: string; recurrence: MigrationRecurrence | null; launch27Frequency: string; discountLabel: string | null;
  occurrences: MigrationOccurrence[];
};

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const serviceText = (booking: Launch27Booking) => booking.serviceNames.join(", ");

/**
 * Launch27 hourly services (owner, 2026-11-30): any service sold by time and team size rather than home size, e.g.
 * "Hourly Service - $35 per hour per maid" or "2 Maids for 1 Hour - (Minimum Call out)". They have no bedroom or
 * bathroom sizing, so missing home details never block them. Hours and cleaners come from the booking's Launch27 pricing
 * parameters (its dropdowns, e.g. "2 Maids" and "1 Hour", or "Hours" × 3), otherwise from the service name; anything
 * not stated stays empty (never guessed). Display only: the exact Launch27 price is kept and nothing is recalculated.
 */
export type Launch27HourlyDetails = { hours: number | null; cleaners: number | null };
const HOUR_WORD = /\b(hours?|hrs?|hourly)\b/i;
const CLEANER_WORD = /\b(maids?|cleaners?|housekeepers?|people|persons?|staff|team members?)\b/i;
const HOME_SIZE_WORD = /\b(bedrooms?|bed|studio|bathrooms?|sq\.?\s*ft|square feet)\b/i;
/** The number stated next to a word in a name ("2 Maids", "1.5 hours", "Maids: 2"); null when none is stated. */
function statedCount(name: string, word: RegExp): number | null {
  const unit = word.source.replace(/^\\b|\\b$/g, "").replace(/^\(/, "(?:");
  const match = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:x\\s*)?${unit}\\b`, "i").exec(name) ?? new RegExp(`\\b${unit}\\s*[:=]\\s*(\\d+(?:\\.\\d+)?)\\b`, "i").exec(name);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}
const EXTRA_WORD = /\b(extra|additional|add)\b/i;
export function isLaunch27HourlyService(booking: Pick<Launch27Booking, "serviceNames" | "bedrooms">): boolean {
  const name = booking.serviceNames.join(", ");
  if (/\bhourly\b/i.test(name)) return true;
  if (HOME_SIZE_WORD.test(name) || booking.bedrooms !== null) return false;                // home-size services keep needing their counts
  // Recognised from the service's own name only ("2 Maids for 1 Hour", "Minimum Call out", "3 Maids"): an hours field on a
  // home clean (e.g. "Extra hour") never turns it into an hourly booking.
  return HOUR_WORD.test(name) || /\bcall[\s-]?out\b/i.test(name) || statedCount(name, CLEANER_WORD) !== null;
}
export function launch27HourlyDetails(booking: Launch27Booking): Launch27HourlyDetails | null {
  if (!isLaunch27HourlyService(booking)) return null;
  const name = serviceText(booking);
  // A parameter's value: the number in its name × its quantity ("2 Maids" × 1 = 2, "Hours" × 3 = 3, "1 Hour" × 2 = 2).
  // "Extra / additional" parameters add to the service's stated base; the others state the total themselves.
  const fromParameters = (word: RegExp, exclude: RegExp | null) => {
    let total: number | null = null, extra = 0;
    for (const item of booking.pricingParameters ?? []) {
      if (!word.test(item.name) || (exclude && exclude.test(item.name)) || !(item.quantity > 0)) continue;
      const value = (statedCount(item.name, word) ?? 1) * item.quantity;
      if (EXTRA_WORD.test(item.name)) extra += value; else total = (total ?? 0) + value;
    }
    return { total, extra };
  };
  const resolve = (word: RegExp, exclude: RegExp | null) => {
    const { total, extra } = fromParameters(word, exclude);
    const base = total ?? statedCount(name, word);
    return base === null ? null : base + extra;                                             // extras without a stated base: unknown
  };
  return { hours: resolve(HOUR_WORD, null), cleaners: resolve(CLEANER_WORD, HOUR_WORD) };
}

/**
 * Home-size services (owner, 2026-11-30), including legacy flat-rate ones such as "Four Bedroom Home: $189 Flat rate":
 * - bedrooms: Launch27's own count, otherwise the number stated in the service name ("4 bedrooms", "Four Bedroom",
 *   "Two-bedroom", "3BR"; "Studio" = 0, as LeadFlow shows it). Never guessed.
 * - bathrooms: Launch27's own count. When the booking has no bathroom field at all, Launch27 never asked for one (a
 *   flat-rate service): the booking migrates with "bathrooms not recorded" instead of an invented count. A booking that
 *   has a bathroom field but no count still needs review.
 */
const NUMBER_WORDS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
export function launch27BedroomsFromName(name: string): number | null {
  const match = /\b(\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*-?\s*(?:bed(?:room)?s?|br|bdr?m?s?)\b/i.exec(name);
  if (match) return /^\d+$/.test(match[1]) ? Number(match[1]) : NUMBER_WORDS[match[1].toLowerCase()];
  return /\bstudio\b/i.test(name) ? 0 : null;
}
export type Launch27HomeSize = { bedrooms: number | null; bathrooms: number | null; bathroomsRecorded: boolean };
export function launch27HomeSize(booking: Launch27Booking): Launch27HomeSize {
  const bedrooms = booking.bedrooms ?? launch27BedroomsFromName(serviceText(booking));
  const neverAsked = booking.bathrooms === null && Array.isArray(booking.pricingParameters) && !booking.pricingParameters.some(item => /bath/i.test(item.name));
  return { bedrooms, bathrooms: booking.bathrooms, bathroomsRecorded: !neverAsked };
}
const homeLabelOf = (size: { bedrooms: number | null; bathrooms: number | null; bathroomsRecorded: boolean }) =>
  size.bedrooms === null || (size.bathrooms === null && size.bathroomsRecorded) ? null
    : `${size.bedrooms === 0 ? "Studio" : `${size.bedrooms} bed`} · ${size.bathroomsRecorded ? `${size.bathrooms} bath` : "bathrooms not recorded"}`;

export function launch27DiscountLabel(frequency: string): string | null {
  const match = /(\d+(?:\.\d+)?)\s*%\s*off/i.exec(frequency);
  return match ? `${match[1]}% off` : null;
}

/** A real Launch27 booking ID. Launch27 also lists forecasts of later recurring visits it hasn't created yet, without an ID:
 * those are ignored (LeadFlow adds those visits itself), never migrated (owner, 2026-11-30). */
export const isLaunch27BookingId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function groupLaunch27Schedules(entries: Launch27MigrationEntry[], window: { startDate: string; endDate: string }): MigrationSchedule[] {
  const seen = new Set<number>();
  const groups = new Map<string, MigrationSchedule>();
  for (const { date, booking } of entries) {
    if (!booking || !isLaunch27BookingId(booking.id) || seen.has(booking.id) || date < window.startDate || date > window.endDate || !isActiveLaunch27Booking(booking)) continue;
    seen.add(booking.id);
    const recurrence = launch27MigrationRecurrence(booking.frequency);
    const identity = `${launch27PhoneKey(booking.phone)}|${launch27AddressKey(booking.address)}|${serviceText(booking).toLowerCase()}`;
    const groupKey = recurrence === "one-time" ? `one|${booking.id}` : `${identity}|${recurrence ?? `?${booking.frequency.toLowerCase()}`}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { key: sha(groupKey).slice(0, 16), groupKey, recurrence, launch27Frequency: booking.frequency, discountLabel: launch27DiscountLabel(booking.frequency), occurrences: [] };
      groups.set(groupKey, group);
    }
    group.occurrences.push({
      launch27BookingId: booking.id, date, localTime: /T\d{2}:\d{2}/.test(booking.serviceDate) ? operationalBookingLocalTime(booking.serviceDate, TIME_ZONE) : null,
      serviceDateTime: booking.serviceDate, amountCents: launch27BookingTotalCents(booking), teams: booking.teams.map(team => ({ id: team.id, title: team.title })), booking,
    });
  }
  const schedules = Array.from(groups.values());
  for (const schedule of schedules) schedule.occurrences.sort((a, b) => a.date.localeCompare(b.date) || a.launch27BookingId - b.launch27BookingId);
  // Labelled "Monthly" in Launch27 but every visit exactly 28 days apart: it repeats every 4 weeks (owner, 2026-11-30).
  for (const schedule of schedules) {
    const dates = schedule.occurrences.map(occurrence => occurrence.date);
    if (schedule.recurrence === "monthly" && dates.length > 1 && dates.slice(1).every((date, index) => dayGap(dates[index], date) === 28)) schedule.recurrence = "fourweekly";
  }
  return schedules.sort((a, b) => a.occurrences[0].date.localeCompare(b.occurrences[0].date) || a.key.localeCompare(b.key));
}

// ── Preview ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export type MigrationPreviewVisit = {
  launch27BookingId: number; date: string; localTime: string | null; amountCents: number; teamTitle: string | null;
  existingJobId: number | null; state: "imported" | "not_imported" | "already_native";
};
export type MigrationPreviewSchedule = {
  key: string; status: "ready" | "needs_confirmation" | "blocked" | "migrated";
  customerName: string; customerPhone: string; customerEmail: string; address: string; serviceName: string; bedrooms: number | null; bathrooms: number | null;
  /** Launch27 hourly service: hours and cleaners (null when Launch27 didn't list them) and the label staff will see. */
  hourly: (Launch27HourlyDetails & { label: string }) | null;
  /** Home-size services: "4 bed · 2 bath", or "4 bed · bathrooms not recorded" (flat rate); null when details are missing. */
  homeLabel: string | null; bathroomsRecorded: boolean;
  recurrence: MigrationRecurrence | null; launch27Frequency: string; discountLabel: string | null;
  firstVisit: { date: string; localTime: string | null; amountCents: number };
  laterVisitAmountCents: number | null; visits: MigrationPreviewVisit[];
  extras: string[]; instructions: string | null; staffNotes: string | null;
  launch27Team: { id: number; title: string } | null; leadflowTeam: { id: number; name: string } | null;
  stripeCustomerId: string | null; existingBookings: Array<{ id: number; publicBookingNumber: string; recurrence: string; status: string }>;
  migratedBookingId: number | null; flags: MigrationFlag[];
};
/** Every Launch27 service in the window and how the migration treats it (read only), so staff can check each service type. */
export type MigrationServiceTreatment = "hourly" | "home size" | "bedrooms only (no bathroom count)" | "needs home details";
export type MigrationServiceType = { name: string; schedules: number; visits: number; treatedAs: MigrationServiceTreatment[];
  details: string[]; launch27Parameters: string[] };
export type MigrationPreview = { source: Launch27MigrationReader["kind"]; window: { startDate: string; endDate: string; days: number }; recurringVisitsOn: boolean;
  schedules: MigrationPreviewSchedule[]; totals: Record<MigrationPreviewSchedule["status"], number>; services: MigrationServiceType[] };

type Context = {
  bound: Map<number, Pick<LeadflowJob, "id" | "bookingId" | "origin" | "bookingStatus" | "jobDate">>;
  teamsByLaunch27Id: Map<number, Array<{ id: number; name: string }>>;
  migrated: MigratedLaunch27Registry;
  nativeByPhone: Map<string, Array<{ id: number; publicBookingNumber: string; recurrence: string; status: string; address: string }>>;
  importedBeyond: Set<string>;
};

const humanExtra = (key: string) => { const text = key.replace(/_/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
const mostCommon = (values: number[]) => {
  const counts = new Map<number, number>();
  values.forEach(value => counts.set(value, (counts.get(value) ?? 0) + 1));
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
};
const dayGap = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const INTERVAL_DAYS: Record<string, number> = { weekly: 7, biweekly: 14, triweekly: 21, fourweekly: 28 };

/**
 * The regular rhythm of a recurring Launch27 schedule whose customer moved individual visits. Every Launch27 visit is kept on
 * its own date; the rhythm only decides where LeadFlow continues after the last one, and what the sync protection matches.
 * Rhythm = the most common weekday-in-cycle (or day of the month) among the last three visits (so a customer who moved to
 * a new day for good follows the new day); when those three all differ, the most common one across all visits; any
 * remaining tie goes to the latest visit. Each visit belongs to its nearest regular date ("slot"). More than one visit in
 * a slot (owner, 2026-11-30): genuine extra appointments, each kept with its own date, time and price.
 */
export type Launch27Rhythm = {
  anchorDate: string;          // the first visit on the rhythm (sync protection matches the regular dates from here)
  offRhythm: string[];         // visits moved off the rhythm, kept exactly
  extraVisits: string[];       // additional visits in a slot that already has one, kept exactly
  continuation: string | null; // when the last visit is off the rhythm: the next regular date LeadFlow continues from
  problem: string | null;      // set when the dates can't be read as one schedule with moved visits
};
const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const dateOfDayNumber = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const monthlyDate = (monthIndex: number, day: number) => {
  const year = Math.floor(monthIndex / 12), month = monthIndex % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
};
const monthIndexOf = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const CYCLE_WORD: Record<string, string> = { weekly: "week", biweekly: "two-week period", triweekly: "three-week period", fourweekly: "four-week period", monthly: "month" };

export function launch27Rhythm(recurrence: MigrationRecurrence, dates: string[]): Launch27Rhythm | null {
  if (!dates.length || recurrence === "one-time" || (recurrence !== "monthly" && !INTERVAL_DAYS[recurrence])) return null;
  const step = INTERVAL_DAYS[recurrence] ?? 0;
  const keyOf = (date: string) => step ? ((dayNumber(date) % step) + step) % step : Number(date.slice(8, 10));
  const mostCommonKeys = (sample: string[]) => {
    const counts = new Map<number, number>();
    for (const date of sample) counts.set(keyOf(date), (counts.get(keyOf(date)) ?? 0) + 1);
    const best = Math.max(...Array.from(counts.values()));
    return Array.from(counts.entries()).filter(([, count]) => count === best).map(([candidate]) => candidate);
  };
  const recent = mostCommonKeys(dates.slice(-3));
  const tied = recent.length === 1 ? recent : mostCommonKeys(dates);
  const key = dates.slice().reverse().map(keyOf).find(candidate => tied.includes(candidate))!;
  const anchorDate = dates.find(date => keyOf(date) === key)!;
  const onRhythm = (date: string) => onLaunch27Cadence(recurrence, anchorDate, date);
  // Slot = the nearest regular date (a tie counts as moved later). Weekly-type slots are day numbers, monthly slots month indexes.
  const slotOf = (date: string) => {
    if (step) {
      const day = dayNumber(date), floor = day - (((day - key) % step) + step) % step;
      return (day - floor) * 2 <= step ? floor : floor + step;
    }
    const month = monthIndexOf(date);
    return [month - 1, month, month + 1].map(candidate => ({ candidate, distance: Math.abs(dayNumber(monthlyDate(candidate, key)) - dayNumber(date)) }))
      .sort((a, b) => a.distance - b.distance || a.candidate - b.candidate)[0].candidate;
  };
  const slots = dates.map(slotOf);
  // In a slot with several visits, the one on the regular date (else the first) is the regular visit; the others are extras.
  const bySlot = new Map<number, number[]>();
  slots.forEach((slot, index) => bySlot.set(slot, [...(bySlot.get(slot) ?? []), index]));
  const extraIndexes = new Set<number>();
  for (const indexes of Array.from(bySlot.values())) {
    if (indexes.length < 2) continue;
    const regular = indexes.find(index => onRhythm(dates[index])) ?? indexes[0];
    for (const index of indexes) if (index !== regular) extraIndexes.add(index);
  }
  const extraVisits = dates.filter((_, index) => extraIndexes.has(index));
  const offRhythm = dates.filter((date, index) => !onRhythm(date) && !extraIndexes.has(index));
  let problem: string | null = null;
  if (!step && key > 28 && offRhythm.length) problem = "The Launch27 dates don't follow the frequency (a visit was moved, and the regular day is after the 28th).";
  const last = dates[dates.length - 1];
  const continuation = problem || onRhythm(last) ? null
    : step ? dateOfDayNumber(slots[slots.length - 1] + step) : monthlyDate(slots[slots.length - 1] + 1, key);
  return { anchorDate, offRhythm, extraVisits, continuation, problem };
}

async function loadContext(db: Db | Tx, schedules: MigrationSchedule[], windowEnd: string): Promise<Context> {
  const ids = schedules.flatMap(schedule => schedule.occurrences.map(occurrence => occurrence.launch27BookingId));
  const bound = new Map<number, Pick<LeadflowJob, "id" | "bookingId" | "origin" | "bookingStatus" | "jobDate">>();
  for (let index = 0; index < ids.length; index += 500) {
    const rows = await db.select({ id: leadflowJobs.id, launch27BookingId: leadflowJobs.launch27BookingId, bookingId: leadflowJobs.bookingId, origin: leadflowJobs.origin,
      bookingStatus: leadflowJobs.bookingStatus, jobDate: leadflowJobs.jobDate }).from(leadflowJobs).where(inArray(leadflowJobs.launch27BookingId, ids.slice(index, index + 500)));
    for (const row of rows) if (row.launch27BookingId !== null) bound.set(row.launch27BookingId, row);
  }
  const teamRows = await db.select({ id: schedulingTeams.id, name: schedulingTeams.name, launch27TeamId: schedulingTeams.launch27TeamId, isActive: schedulingTeams.isActive, isArchived: schedulingTeams.isArchived })
    .from(schedulingTeams);
  const teamsByLaunch27Id = new Map<number, Array<{ id: number; name: string }>>();
  for (const team of teamRows) {
    if (team.launch27TeamId === null || team.isActive !== 1 || team.isArchived === 1) continue;
    teamsByLaunch27Id.set(team.launch27TeamId, [...(teamsByLaunch27Id.get(team.launch27TeamId) ?? []), { id: team.id, name: team.name }]);
  }
  const migrated = await loadMigratedLaunch27Registry(db);
  const phones = Array.from(new Set(schedules.map(schedule => normalizePhone(schedule.occurrences[0].booking.phone)).filter((phone): phone is string => !!phone)));
  const nativeByPhone = new Map<string, Array<{ id: number; publicBookingNumber: string; recurrence: string; status: string; address: string }>>();
  for (let index = 0; index < phones.length; index += 500) {
    const rows = await db.select({ id: bookings.id, publicBookingNumber: bookings.publicBookingNumber, recurrence: bookings.recurrence, status: bookings.status, address: bookings.address,
      customerPhone: bookings.customerPhone, source: bookings.source }).from(bookings).where(inArray(bookings.customerPhone, phones.slice(index, index + 500)));
    for (const row of rows) {
      if (row.source === LAUNCH27_MIGRATION_SOURCE || ["cancelled", "canceled", "expired"].includes(row.status.toLowerCase())) continue;
      const key = launch27PhoneKey(row.customerPhone);
      nativeByPhone.set(key, [...(nativeByPhone.get(key) ?? []), row]);
    }
  }
  const beyond = await db.select({ customerPhone: leadflowJobs.customerPhone, jobAddress: leadflowJobs.jobAddress }).from(leadflowJobs)
    .where(and(eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27), isNull(leadflowJobs.bookingId), gt(leadflowJobs.jobDate, windowEnd), inArray(leadflowJobs.bookingStatus, ACTIVE_VISIT)));
  const importedBeyond = new Set(beyond.map(row => `${launch27PhoneKey(row.customerPhone)}|${launch27AddressKey(row.jobAddress)}`));
  return { bound, teamsByLaunch27Id, migrated, nativeByPhone, importedBeyond };
}

function describe(schedule: MigrationSchedule, context: Context): MigrationPreviewSchedule {
  const flags: MigrationFlag[] = [];
  const flag = (severity: MigrationFlag["severity"], code: string, message: string) => { if (!flags.some(item => item.code === code)) flags.push({ severity, code, message }); };
  const first = schedule.occurrences[0];
  const source = first.booking;
  const phone = normalizePhone(source.phone);
  const email = (source.email ?? "").trim().toLowerCase();
  const address = (source.address ?? "").trim().replace(/\s+/g, " ");
  const serviceName = serviceText(source);
  const identity = `${launch27PhoneKey(source.phone)}|${launch27AddressKey(source.address)}`;

  // Customer and home details the native booking needs. Nothing is invented: missing details stop the schedule.
  if (!phone) flag("blocking", "missing_phone", "No valid US phone number in Launch27.");
  if (!email.includes("@")) flag("blocking", "missing_email", "No email address in Launch27.");
  if (address.length < 5) flag("blocking", "missing_address", "No service address in Launch27.");
  if (!serviceName) flag("blocking", "missing_service", "No service in Launch27.");
  if (serviceName.length > 120) flag("blocking", "long_service", "The Launch27 service name is longer than LeadFlow allows (120 characters).");
  // Hourly services have no home sizing: they migrate as hourly bookings. Any other service needs its bedrooms (from
  // Launch27 or its service name) and its bathrooms, unless Launch27 never asked for bathrooms (flat rate).
  const hourly = launch27HourlyDetails(source);
  const home = launch27HomeSize(source);
  const homeLabel = hourly ? null : homeLabelOf(home);
  if (!hourly && !homeLabel) flag("blocking", "home_size_unknown", "Bedrooms or bathrooms are missing in Launch27, and LeadFlow needs both.");
  if (!hourly && homeLabel && source.bedrooms === null) flag("info", "bedrooms_from_name", `Bedrooms taken from the Launch27 service name ("${serviceName}").`);
  if (!hourly && homeLabel && !home.bathroomsRecorded)
    flag("info", "bathrooms_not_recorded", "Launch27 never asked for bathrooms for this service (flat rate). The booking keeps its service description and shows \"bathrooms not recorded\"; no count is invented.");
  if (hourly) {
    const label = launch27HourlyLabel({ maidCount: hourly.cleaners, hourCount: hourly.hours });
    flag("info", "hourly_service", hourly.hours !== null && hourly.cleaners !== null
      ? `Hourly service (${label.replace(/^Hourly · /, "")} in Launch27). Migrated as an hourly booking at the exact Launch27 price; nothing is recalculated.`
      : `Hourly service. Launch27 doesn't list ${hourly.hours === null && hourly.cleaners === null ? "the hours or cleaners" : hourly.hours === null ? "the hours" : "the cleaners"}; it's migrated as an hourly booking with its service, exact Launch27 price and notes.`);
    const differ = schedule.occurrences.some(occurrence => JSON.stringify(launch27HourlyDetails(occurrence.booking)) !== JSON.stringify(hourly));
    if (differ) flag("info", "hours_vary", "Hours or cleaners differ between visits in Launch27; each visit keeps its exact price, and the booking shows the first visit's hours and cleaners.");
  }
  if (schedule.occurrences.some(occurrence => !occurrence.localTime)) flag("blocking", "missing_time", "A visit has no appointment time in Launch27.");
  if (schedule.occurrences.some(occurrence => occurrence.date !== (easternDateOf(occurrence.serviceDateTime) ?? occurrence.date))) flag("blocking", "date_mismatch", "A visit's Launch27 time falls on a different day.");
  const differs = (pick: (booking: Launch27Booking) => unknown) => schedule.occurrences.some(occurrence => JSON.stringify(pick(occurrence.booking)) !== JSON.stringify(pick(source)));
  if (differs(booking => [booking.fullName, booking.email, booking.bedrooms, booking.bathrooms])) flag("blocking", "details_vary", "The customer or home details differ between visits in Launch27.");

  // Frequency and dates.
  if (schedule.recurrence === null) flag("blocking", "unusual_frequency", `Launch27 frequency "${schedule.launch27Frequency || "none"}" has no exact LeadFlow match.`);
  const gaps = schedule.occurrences.slice(1).map((occurrence, index) => dayGap(schedule.occurrences[index].date, occurrence.date));
  // Customers may have moved single visits: each Launch27 visit keeps its own date and LeadFlow continues on the regular rhythm.
  const rhythm = schedule.recurrence ? launch27Rhythm(schedule.recurrence, schedule.occurrences.map(occurrence => occurrence.date)) : null;
  if (schedule.recurrence === "monthly" && gaps.length && gaps.every(gap => gap === 28))
    flag("blocking", "every_four_weeks", "Launch27 repeats this every 4 weeks; LeadFlow monthly repeats on the same date each month.");
  else if (rhythm?.problem) flag("blocking", "irregular_dates", rhythm.problem);
  else if (rhythm?.offRhythm.length || rhythm?.extraVisits.length) {
    if (rhythm.extraVisits.length) flag("info", "extra_visits", `${rhythm.extraVisits.length === 1 ? "1 extra visit" : `${rhythm.extraVisits.length} extra visits`} in the same `
      + `${CYCLE_WORD[schedule.recurrence!]} as another (${rhythm.extraVisits.join(", ")}); each is kept as its own appointment with its own time and price.`);
  }
  if (rhythm && !rhythm.problem && rhythm.offRhythm.length) {
    const moved = rhythm.offRhythm.length;
    flag("info", "rescheduled_dates", `${moved === 1 ? "1 visit was" : `${moved} visits were`} moved off the regular schedule in Launch27 (${rhythm.offRhythm.join(", ")}); each is kept on its own date. `
      + (rhythm.continuation ? `Later visits continue on the regular schedule from ${rhythm.continuation}.` : "Later visits continue on the regular schedule."));
  } else if (rhythm && !rhythm.problem && !rhythm.extraVisits.length && schedule.recurrence && INTERVAL_DAYS[schedule.recurrence] && gaps.some(gap => gap > INTERVAL_DAYS[schedule.recurrence!]))
    flag("info", "skipped_dates", "Launch27 skips a date in this window; the dates are kept exactly.");
  if (schedule.recurrence === "one-time" && schedule.occurrences.length !== 1) flag("blocking", "irregular_dates", "A one-time booking has more than one visit.");
  // Duplicates: two Launch27 visits at the same date AND time are not two appointments; they need a look in Launch27.
  const slotsSeen = new Set<string>();
  for (const occurrence of schedule.occurrences) {
    const slot = `${occurrence.date} ${occurrence.localTime ?? ""}`;
    if (slotsSeen.has(slot)) flag("blocking", "duplicate_visit", `Two Launch27 visits on ${occurrence.date}${occurrence.localTime ? ` at ${occurrence.localTime}` : ""}: check Launch27 for a duplicate.`);
    slotsSeen.add(slot);
  }
  if (new Set(schedule.occurrences.map(occurrence => occurrence.localTime)).size > 1) flag("info", "time_varies", "Visit times differ; each visit keeps its own time.");

  // Teams (owner, 2026-11-30): each visit keeps its own Launch27 team (as its linked LeadFlow team, like a native visit
  // reassigned to another team); the booking's team, used for the visits LeadFlow adds later, is the next visit's team.
  // A Launch27 team with no active LeadFlow team: those visits are migrated without a team, after staff confirm.
  if (schedule.occurrences.some(occurrence => occurrence.teams.length > 1)) flag("blocking", "multiple_teams", "A visit has more than one team in Launch27.");
  const linkedTeams = (team: { id: number } | undefined) => team ? context.teamsByLaunch27Id.get(team.id) ?? [] : [];
  const ambiguous = Array.from(new Set(schedule.occurrences.filter(occurrence => linkedTeams(occurrence.teams[0]).length > 1).map(occurrence => occurrence.teams[0].title)));
  if (ambiguous.length) flag("blocking", "team_ambiguous", `More than one LeadFlow team is linked to Launch27 team ${ambiguous.map(title => `"${title}"`).join(", ")}.`);
  const unlinked = Array.from(new Set(schedule.occurrences.filter(occurrence => occurrence.teams[0] && linkedTeams(occurrence.teams[0]).length === 0).map(occurrence => occurrence.teams[0].title)));
  if (unlinked.length) flag("confirm", "team_not_linked", `No active LeadFlow team is linked to Launch27 team ${unlinked.map(title => `"${title}"`).join(", ")}. `
    + "Those visits are migrated without a team; assign the team in LeadFlow afterwards.");
  const launch27Team = first.teams[0] ?? null;
  const mapped = linkedTeams(launch27Team ?? undefined);
  if (new Set(schedule.occurrences.map(occurrence => occurrence.teams[0]?.id ?? 0)).size > 1)
    flag("info", "team_varies", `Visits have different teams in Launch27; each visit keeps its own team, and the visits LeadFlow adds later go to `
      + `${mapped.length === 1 ? mapped[0].name : "no team"} (the next visit's team).`);
  if (!launch27Team) flag("info", "unassigned", "No team in Launch27; the booking is migrated without a team.");

  // Prices: exact, as fixed amounts.
  const later = schedule.occurrences.slice(1).map(occurrence => occurrence.amountCents);
  const laterVisitAmountCents = schedule.recurrence === "one-time" ? null : mostCommon(later) ?? first.amountCents;
  if (new Set(schedule.occurrences.map(occurrence => occurrence.amountCents)).size > 1) flag("info", "price_varies", "Visit prices differ; each visit keeps its exact Launch27 price.");
  if (schedule.occurrences.some(occurrence => occurrence.amountCents <= 0)) flag("blocking", "zero_price", "A visit has no price in Launch27.");
  if ((source.customerNotes ?? "").length > 1000) flag("info", "long_instructions", "Instructions are longer than staff can edit in one note; they're kept exactly.");

  // Duplicates.
  const visits: MigrationPreviewVisit[] = schedule.occurrences.map(occurrence => {
    const existing = context.bound.get(occurrence.launch27BookingId);
    return { launch27BookingId: occurrence.launch27BookingId, date: occurrence.date, localTime: occurrence.localTime, amountCents: occurrence.amountCents,
      teamTitle: occurrence.teams[0]?.title ?? null, existingJobId: existing?.id ?? null,
      state: existing ? (existing.bookingId !== null ? "already_native" : "imported") : "not_imported" };
  });
  const migratedBookingIds = Array.from(new Set(schedule.occurrences.map(occurrence => context.bound.get(occurrence.launch27BookingId)?.bookingId).filter((id): id is number => typeof id === "number")));
  let migratedBookingId: number | null = migratedBookingIds[0] ?? null;
  if (migratedBookingIds.length) flag("blocking", "already_migrated", "Already a LeadFlow booking.");
  else if (schedule.recurrence !== "one-time" && migratedScheduleOf(context.migrated, { phone: source.phone, address: source.address, frequency: source.frequency, service: serviceName, date: first.date }) !== null) {
    migratedBookingId = migratedScheduleOf(context.migrated, { phone: source.phone, address: source.address, frequency: source.frequency, service: serviceName, date: first.date });
    flag("blocking", "already_migrated", "This customer's recurring schedule at this address is already a LeadFlow booking.");
  }
  if (schedule.occurrences.some(occurrence => { const existing = context.bound.get(occurrence.launch27BookingId); return existing && existing.bookingId === null && existing.origin !== LEADFLOW_JOB_ORIGIN_LAUNCH27; }))
    flag("blocking", "unexpected_visit", "A visit with this Launch27 ID isn't a normal imported visit; check it on the Day Board.");
  if (schedule.recurrence !== "one-time" && context.importedBeyond.has(identity))
    flag("blocking", "imported_beyond_window", "The Day Board has imported Launch27 visits for this customer after the preview window; widen the window.");
  const existingBookings = (context.nativeByPhone.get(launch27PhoneKey(source.phone)) ?? []).map(({ address: _address, ...row }) => row);
  if (existingBookings.length) flag("confirm", "possible_duplicate", `This customer already has ${existingBookings.length === 1 ? "a LeadFlow booking" : `${existingBookings.length} LeadFlow bookings`} (${existingBookings.map(row => row.publicBookingNumber).join(", ")}). Confirm it's a different schedule.`);

  const status: MigrationPreviewSchedule["status"] = migratedBookingId !== null && flags.some(item => item.code === "already_migrated") ? "migrated"
    : flags.some(item => item.severity === "blocking") ? "blocked" : flags.some(item => item.severity === "confirm") ? "needs_confirmation" : "ready";
  return {
    key: schedule.key, status, customerName: (source.fullName || "Customer").trim(), customerPhone: phone ?? source.phone, customerEmail: email, address, serviceName,
    bedrooms: hourly ? source.bedrooms : home.bedrooms, bathrooms: source.bathrooms, hourly: hourly ? { ...hourly, label: launch27HourlyLabel({ maidCount: hourly.cleaners, hourCount: hourly.hours }) } : null,
    homeLabel, bathroomsRecorded: hourly ? true : home.bathroomsRecorded,
    recurrence: schedule.recurrence, launch27Frequency: schedule.launch27Frequency, discountLabel: schedule.discountLabel,
    firstVisit: { date: first.date, localTime: first.localTime, amountCents: first.amountCents }, laterVisitAmountCents, visits,
    extras: source.extras.map(humanExtra), instructions: source.customerNotes?.trim() || null, staffNotes: source.staffNotes?.trim() || null,
    launch27Team, leadflowTeam: mapped.length === 1 ? mapped[0] : null, stripeCustomerId: source.stripeCustomerId ?? null, existingBookings, migratedBookingId, flags,
  };
}

export async function previewLaunch27Migration(db: Db, entries: Launch27MigrationEntry[], window: { startDate: string; endDate: string; days: number }, source: Launch27MigrationReader["kind"]): Promise<MigrationPreview> {
  const schedules = groupLaunch27Schedules(entries, window);
  const context = await loadContext(db, schedules, window.endDate);
  const described = schedules.map(schedule => describe(schedule, context));
  const totals = { ready: 0, needs_confirmation: 0, blocked: 0, migrated: 0 };
  described.forEach(schedule => totals[schedule.status]++);
  return { source, window, recurringVisitsOn: await nativeRecurrenceEnabled(db), schedules: described, totals, services: serviceTypes(schedules, described) };
}

/** Read only: each distinct Launch27 service name in the window, how it is treated, and the Launch27 dropdown names seen. */
function serviceTypes(schedules: MigrationSchedule[], described: MigrationPreviewSchedule[]): MigrationServiceType[] {
  const byName = new Map<string, MigrationServiceType>();
  schedules.forEach((schedule, index) => {
    const row = described[index];
    const entry = byName.get(row.serviceName) ?? { name: row.serviceName, schedules: 0, visits: 0, treatedAs: [], details: [], launch27Parameters: [] };
    entry.schedules++; entry.visits += schedule.occurrences.length;
    const treatedAs: MigrationServiceTreatment = row.hourly ? "hourly" : !row.homeLabel ? "needs home details" : row.bathroomsRecorded ? "home size" : "bedrooms only (no bathroom count)";
    if (!entry.treatedAs.includes(treatedAs)) entry.treatedAs.push(treatedAs);
    const detail = row.hourly ? row.hourly.label : row.homeLabel ?? "bedrooms or bathrooms missing";
    if (!entry.details.includes(detail) && entry.details.length < 6) entry.details.push(detail);
    for (const occurrence of schedule.occurrences) for (const item of occurrence.booking.pricingParameters ?? [])
      if (!entry.launch27Parameters.includes(item.name) && entry.launch27Parameters.length < 12) entry.launch27Parameters.push(item.name);
    byName.set(row.serviceName, entry);
  });
  return Array.from(byName.values()).sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name));
}

// ── Migrate ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export type MigrationActor = { agentId: number; agentName: string };
export type MigrationVisitRecord = { jobId: number; launch27BookingId: number; date: string; created: boolean; before: Record<string, unknown> | null; after: string };
export type MigrationRecord = {
  version: 1; batchId: string; scheduleKey: string; bookingId: number; publicBookingNumber: string; migratedAt: string; migratedBy: MigrationActor;
  customerName: string; launch27BookingIds: number[]; stripeCustomerId: string | null; assignmentId: number | null;
  visits: MigrationVisitRecord[]; bookingAfter: string; horizonCreatedJobIds: number[];
  undoneAt?: string; undoneBy?: MigrationActor;
};
export type MigrationOutcome = { key: string; customerName: string; result: "migrated" | "skipped" | "failed"; reason?: string; bookingId?: number; publicBookingNumber?: string;
  visitsConverted?: number; visitsCreated?: number; laterVisitsAdded?: number };

export class Launch27MigrationConflict extends Error {}

const uuidFrom = (text: string) => { const hex = sha(text); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`; };
const VISIT_FINGERPRINT_FIELDS = ["jobDate", "serviceDateTime", "bookingStatus", "teamId", "jobTotalCents", "customerNotes", "extras", "customerName", "customerPhone", "jobAddress", "bookingId"] as const;
export const visitFingerprint = (row: Partial<LeadflowJob>) => sha(JSON.stringify(VISIT_FINGERPRINT_FIELDS.map(field => row[field] ?? null)));
const BOOKING_FINGERPRINT_FIELDS = ["status", "recurrence", "requestedLocalDate", "requestedLocalTime", "customerName", "customerPhone", "customerEmail", "address", "serviceName",
  "bedrooms", "bathrooms", "extras", "specialRequestNotes", "companyNotes", "firstCleaningTotalCents", "futureVisitTotalCents", "manualAmountOverrides", "assignmentStatus",
  "paymentStatus", "paymentMethod"] as const;
export const bookingFingerprint = (row: Partial<Booking>) => sha(JSON.stringify(BOOKING_FINGERPRINT_FIELDS.map(field => row[field] ?? null)));
/** Columns a conversion changes, restored exactly on undo (review, payroll and activity data are never touched). */
export const RESTORED_FIELDS = ["origin", "bookingId", "bookingSeriesId", "jobDate", "serviceDateTime", "customerName", "customerPhone", "customerEmail", "jobAddress", "serviceName",
  "bedrooms", "bathrooms", "extras", "frequency", "bookingStatus", "teamName", "teamId", "customerNotes", "jobTotalCents", "hasStripeCard", "paymentBrand", "paymentLast4",
  "missingFromLaunch27At", "nextOccurrenceCreatedAt"] as const;
export const DATE_FIELDS = new Set(["missingFromLaunch27At", "nextOccurrenceCreatedAt"]);

export function affected(result: unknown): number {
  const value = result as { affectedRows?: number } | [{ affectedRows?: number }];
  return Number((Array.isArray(value) ? value[0]?.affectedRows : value.affectedRows) ?? 0);
}

function preparedBooking(schedule: MigrationPreviewSchedule, occurrences: MigrationOccurrence[], marker: Launch27MigrationMarker): PreparedNativeBooking {
  const first = occurrences[0];
  const source = first.booking;
  const ids = occurrences.map(occurrence => occurrence.launch27BookingId).sort((a, b) => a - b);
  const idempotencyKey = uuidFrom(`launch27-migration:${ids.join(",")}`);
  const services = serviceText(source).toLowerCase();
  const serviceId = services.includes("move") ? "moveout" : services.includes("deep") ? "deep" : "standard";
  const extras = source.extras.map(key => ({ id: key, label: humanExtra(key), quantity: 1, unitPriceCents: 0, totalCents: 0 }));
  const recurrence = schedule.recurrence as MigrationRecurrence;
  const localTime = first.localTime!;
  const requestedStartAt = businessLocalDateTimeToUtcMs(first.date, localTime, TIME_ZONE);
  const specialRequestNotes = schedule.instructions ? [schedule.instructions] : [];
  // Hourly: the booking record needs a bedroom and bathroom number (required columns). Like a native hourly booking, which
  // keeps the booking form's unseen 1 / 1, a count Launch27 doesn't have is stored as 1; staff see "Hourly · …" instead,
  // and the visits keep Launch27's own (empty) counts. Any other service always has both counts here (checked in preview).
  // A flat-rate service whose bathrooms Launch27 never asked for works the same way: the required column holds the same
  // unseen 1, and the snapshot says "bathroomsRecorded: false", so staff see "bathrooms not recorded".
  const bedrooms = schedule.bedrooms ?? (schedule.hourly ? 1 : schedule.bedrooms!);
  const bathrooms = schedule.bathrooms ?? (schedule.hourly || !schedule.bathroomsRecorded ? 1 : schedule.bathrooms!);
  const hourlyFields: MigratedHourlyFields | null = schedule.hourly ? { pricingMode: "hourly", maidCount: schedule.hourly.cleaners, hourCount: schedule.hourly.hours } : null;
  const priceSnapshot = {
    version: LAUNCH27_MIGRATION_PRICING_VERSION, serviceId, serviceName: schedule.serviceName, bedrooms, bathrooms, extras, ...(hourlyFields ?? {}),
    ...(!schedule.hourly && !schedule.bathroomsRecorded ? { bathroomsRecorded: false } : {}),
    firstCleaningTotalCents: first.amountCents, recurringFrequency: recurrence, futureVisitTotalCents: schedule.laterVisitAmountCents, launch27Migration: marker,
  };
  const commandHash = sha(JSON.stringify({ ids, customer: [schedule.customerName, schedule.customerPhone, schedule.customerEmail], address: schedule.address, serviceName: schedule.serviceName,
    recurrence, first: [first.date, localTime, first.amountCents], later: schedule.laterVisitAmountCents, extras: source.extras, notes: specialRequestNotes }));
  return {
    publicBookingNumber: `MIB-${sha(idempotencyKey).slice(0, 12).toUpperCase()}`, idempotencyKey, commandHash, source: "popup", status: "needs_attention",
    availabilityStatus: "requested", assignmentStatus: "unassigned", paymentStatus: "not_started", customerName: schedule.customerName, customerPhone: schedule.customerPhone,
    customerEmail: schedule.customerEmail, serviceId, serviceName: schedule.serviceName, bedrooms, bathrooms, homeType: null, extras,
    specialRequestNotes, address: schedule.address, requestedLocalDate: first.date, requestedLocalTime: localTime, requestedTimeZone: TIME_ZONE, requestedStartAt,
    recurrence: recurrence as PreparedNativeBooking["recurrence"], recurringIntentStatus: recurrence === "one-time" ? null : "intent_pending",
    pricingVersion: LAUNCH27_MIGRATION_PRICING_VERSION as PreparedNativeBooking["pricingVersion"], firstCleaningTotalCents: first.amountCents,
    futureVisitTotalCents: schedule.laterVisitAmountCents, priceSnapshot: priceSnapshot as unknown as PreparedNativeBooking["priceSnapshot"], expiresAt: null,
    summary: { customerName: schedule.customerName, serviceName: schedule.serviceName, homeSummary: schedule.hourly ? schedule.hourly.label : schedule.homeLabel ?? `${bedrooms} bed · ${bathrooms} bath`, address: schedule.address,
      requestedLocalDate: first.date, requestedLocalTime: localTime, requestedTimeZone: TIME_ZONE, totalCents: first.amountCents, recurrence: (recurrence === "triweekly" || recurrence === "fourweekly" ? "monthly" : recurrence),
      futureVisitTotalCents: schedule.laterVisitAmountCents },
  };
}

async function migrateSchedule(tx: Tx, schedule: MigrationSchedule, described: MigrationPreviewSchedule, batchId: string, actor: MigrationActor, today: string): Promise<MigrationOutcome> {
  const now = new Date();
  const occurrences = schedule.occurrences;
  const ids = occurrences.map(occurrence => occurrence.launch27BookingId);
  // Lock and re-check every Launch27 visit of the schedule inside the transaction (a sync may have run since the preview).
  if (!ids.every(isLaunch27BookingId)) throw new Launch27MigrationConflict("A Launch27 visit has no booking ID; preview again.");
  const locked = await tx.select().from(leadflowJobs).where(inArray(leadflowJobs.launch27BookingId, ids)).for("update");
  const existingById = new Map(locked.map(row => [row.launch27BookingId!, row]));
  for (const row of locked) {
    if (row.bookingId !== null) throw new Launch27MigrationConflict("Already a LeadFlow booking.");
    if (row.origin !== LEADFLOW_JOB_ORIGIN_LAUNCH27) throw new Launch27MigrationConflict("A visit with this Launch27 ID isn't a normal imported visit.");
  }
  const recheck = await loadContext(tx, [schedule], addBusinessDays(occurrences[occurrences.length - 1].date, 0));
  const head = occurrences[0].booking;
  if (schedule.recurrence !== "one-time" && migratedScheduleOf(recheck.migrated, { phone: head.phone, address: head.address, frequency: head.frequency, service: serviceText(head), date: occurrences[0].date }) !== null) throw new Launch27MigrationConflict("This customer's recurring schedule is already a LeadFlow booking.");

  const team = described.leadflowTeam;
  const rhythm = described.recurrence ? launch27Rhythm(described.recurrence, occurrences.map(occurrence => occurrence.date)) : null;
  if (rhythm?.problem) throw new Launch27MigrationConflict(rhythm.problem);
  const marker: Launch27MigrationMarker = {
    version: 1, billedThrough: "launch27", batchId, migratedAt: now.toISOString(), migratedBy: actor, launch27BookingIds: ids,
    launch27TeamId: described.launch27Team?.id ?? null, launch27TeamTitle: described.launch27Team?.title ?? null, stripeCustomerId: described.stripeCustomerId,
    launch27Frequency: schedule.launch27Frequency, discountLabel: schedule.discountLabel, phoneKey: launch27PhoneKey(occurrences[0].booking.phone),
    addressKey: launch27AddressKey(occurrences[0].booking.address), staffNotes: described.staffNotes,
    launch27Service: serviceText(occurrences[0].booking), launch27AnchorDate: rhythm?.anchorDate ?? occurrences[0].date,
    ...(schedule.recurrence === "fourweekly" && launch27MigrationRecurrence(schedule.launch27Frequency) === "monthly" ? { launch27Rhythm: "fourweekly" as const } : {}),
  };
  const prepared = preparedBooking(described, occurrences, marker);
  // The existing native booking creation (booking, schedule, internal record, empty payment profile). It sends nothing.
  const persisted = await persistCanonicalBooking(tx as unknown as Db, prepared, {
    funnelSource: "internal", funnelStage: "booked", bookingSource: LAUNCH27_MIGRATION_SOURCE as PreparedNativeBooking["source"], paymentMethod: "card",
    bookedByAgentId: actor.agentId, bookedByAgentName: actor.agentName, companyNotes: null, initialBookingStatus: "needs_attention",
  });
  if (!persisted.created) throw new Launch27MigrationConflict(`Already a LeadFlow booking (${persisted.publicBookingNumber}).`);
  const bookingId = persisted.bookingId;
  let assignmentId: number | null = null;
  if (team) {
    const inserted = await tx.insert(bookingAssignments).values({ bookingId, teamId: team.id, teamName: team.name, status: "assigned", assignedByAgentId: actor.agentId,
      assignedAt: now, createdAt: now, updatedAt: now });
    assignmentId = Number((inserted as unknown as [{ insertId: number }])[0]?.insertId ?? (inserted as unknown as { insertId: number }).insertId);
    await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, bookingId));
  }
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!booking) throw new Error("The migrated booking could not be read back.");

  // Visits: converted in place (imported) or created with the existing import mapper (not imported yet).
  const shared = {
    bookingId, bookingSeriesId: null, customerName: booking.customerName, customerPhone: booking.customerPhone, customerEmail: booking.customerEmail, jobAddress: booking.address,
    serviceName: booking.serviceName,
    // Hourly: the visits keep Launch27's own counts (usually empty), never the booking record's stand-in 1 / 1.
    // Flat rate: bedrooms as stated in the service name, bathrooms as Launch27 has them (empty), never the stand-in.
    bedrooms: described.hourly ? head.bedrooms : booking.bedrooms,
    bathrooms: described.hourly || !described.bathroomsRecorded ? head.bathrooms : booking.bathrooms, extras: nativeBookingExtras(booking), frequency: nativeBookingFrequency(booking.recurrence),
    customerNotes: nativeBookingCustomerNotes(booking), missingFromLaunch27At: null,
  };
  // Each visit keeps its own Launch27 team (its single linked active LeadFlow team), or no team when none is linked.
  const visitTeam = (occurrence: MigrationOccurrence) => {
    const linked = occurrence.teams[0] ? recheck.teamsByLaunch27Id.get(occurrence.teams[0].id) ?? [] : [];
    const own = linked.length === 1 ? linked[0] : null;
    return { teamId: own?.id ?? null, teamName: own?.name ?? null, bookingStatus: own ? "assigned" : "unassigned" };
  };
  const visits: MigrationVisitRecord[] = [];
  for (let index = 0; index < occurrences.length; index++) {
    const occurrence = occurrences[index];
    const values = {
      ...shared, ...visitTeam(occurrence), origin: index === 0 ? NATIVE_FIRST_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, jobDate: occurrence.date, serviceDateTime: occurrence.serviceDateTime,
      jobTotalCents: occurrence.amountCents, nextOccurrenceCreatedAt: index < occurrences.length - 1 ? now : null,
    };
    const existing = existingById.get(occurrence.launch27BookingId);
    let jobId: number;
    if (existing) {
      const before = Object.fromEntries(RESTORED_FIELDS.map(field => [field, existing[field] ?? null]));
      const result = await tx.update(leadflowJobs).set({ ...values, updatedAt: now })
        .where(and(eq(leadflowJobs.id, existing.id), isNull(leadflowJobs.bookingId), eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27)));
      if (affected(result) !== 1) throw new Launch27MigrationConflict("A visit changed during migration; try again.");
      jobId = existing.id;
      visits.push({ jobId, launch27BookingId: occurrence.launch27BookingId, date: occurrence.date, created: false, before, after: "" });
    } else {
      const { staffNotes, ...mapped } = launch27BookingToLeadflowJob(occurrence.booking, occurrence.date);
      await tx.insert(leadflowJobs).values({ ...mapped, ...values });
      const [created] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, occurrence.launch27BookingId)).limit(1);
      if (!created) throw new Error("A migrated visit could not be created.");
      jobId = created.id;
      await saveLaunch27StaffNotes(tx, [{ launch27BookingId: occurrence.launch27BookingId, staffNotes: staffNotes ?? null }]);
      visits.push({ jobId, launch27BookingId: occurrence.launch27BookingId, date: occurrence.date, created: true, before: null, after: "" });
    }
  }

  // Exact Launch27 prices as fixed amounts: every migrated visit keeps its own price; later visits use the fixed later price.
  const overrides: NativeBookingManualAmounts = nativeBookingManualAmountsSchema.parse({
    version: 1, revision: 0, history: [],
    visits: visits.map((visit, index) => ({ jobId: visit.jobId, date: visit.date, firstVisit: index === 0, amountCents: occurrences[index].amountCents, protected: false })),
    seriesRules: described.recurrence === "one-time" || described.laterVisitAmountCents === null ? [] : [{ fromDate: occurrences[0].date, amountCents: described.laterVisitAmountCents }],
  });
  await tx.update(bookings).set({ manualAmountOverrides: overrides, updatedAt: now }).where(eq(bookings.id, bookingId));

  // Later visits beyond Launch27's dates: the Release 1 recurring-visit job, for this booking only (it is switched on: checked by the caller).
  let horizonCreatedJobIds: number[] = [];
  if (described.recurrence !== "one-time" && rhythm?.continuation) {
    // The last Launch27 visit was moved off the regular schedule: it stays exactly where it is, and the schedule continues
    // from the next regular date (not from the moved date), so later visits don't drift. Same values as the recurring job.
    const rows = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
    const tail = rows.find(row => row.id === visits[visits.length - 1].jobId)!;
    const regularDates = occurrences.map(occurrence => occurrence.date).filter(date => !rhythm.offRhythm.includes(date));
    const template = rows.find(row => row.id === visits[occurrences.findIndex(occurrence => occurrence.date === regularDates[regularDates.length - 1])].jobId)!;
    const next = rhythm.continuation;
    const clash = (await tx.select().from(leadflowJobs).where(eq(leadflowJobs.jobDate, next)))
      .filter(row => !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(row.bookingStatus.trim().toLowerCase()) && isSameLeadflowJobIdentity(template, row));
    if (clash.length) throw new Launch27MigrationConflict(`There is already a visit for this customer on ${next}, the next regular date; check it on the Day Board.`);
    const [current] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
    const time = operationalBookingLocalTime(template.serviceDateTime, TIME_ZONE) ?? current!.requestedLocalTime;
    const claimed = await tx.update(leadflowJobs).set({ nextOccurrenceCreatedAt: now }).where(and(eq(leadflowJobs.id, tail.id), isNull(leadflowJobs.nextOccurrenceCreatedAt)));
    if (affected(claimed) !== 1) throw new Launch27MigrationConflict("A visit changed during migration; try again.");
    await tx.insert(leadflowJobs).values({
      ...buildRecurringLeadflowJobValues(template, next, effectiveNativeVisitAmount(current!, next, { firstVisit: false })),
      bookingSeriesId: template.bookingSeriesId, frequency: nativeBookingFrequency(current!.recurrence),
      serviceDateTime: new Date(businessLocalDateTimeToUtcMs(next, time, TIME_ZONE)).toISOString(),
    });
    const [created] = await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(and(eq(leadflowJobs.bookingId, bookingId), eq(leadflowJobs.jobDate, next)));
    if (!created) throw new Error(`The visit on ${next} could not be created.`);
    horizonCreatedJobIds.push(created.id);
  }
  if (described.recurrence !== "one-time") {
    const extended = await extendBookingHorizon(tx, bookingId, today, addBusinessDays(today, NATIVE_RECURRENCE_HORIZON_DAYS), now);
    horizonCreatedJobIds.push(...extended.created.map(row => row.jobId));
  }
  // The visits LeadFlow added go to the booking's team (the next actual visit's team), whatever team the last Launch27 visit
  // had; the recurring-visit job then keeps copying that team from the latest of them.
  if (horizonCreatedJobIds.length) await tx.update(leadflowJobs)
    .set({ teamId: team?.id ?? null, teamName: team?.name ?? null, bookingStatus: team ? "assigned" : "unassigned" })
    .where(and(eq(leadflowJobs.bookingId, bookingId), inArray(leadflowJobs.id, horizonCreatedJobIds)));

  const finalVisits = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
  for (const visit of visits) {
    const row = finalVisits.find(candidate => candidate.id === visit.jobId);
    if (!row || row.jobTotalCents !== occurrences.find(occurrence => occurrence.launch27BookingId === visit.launch27BookingId)!.amountCents)
      throw new Error("A migrated visit did not keep its exact Launch27 price.");
    visit.after = visitFingerprint(row);
  }
  const [finalBooking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  const record: MigrationRecord = {
    version: 1, batchId, scheduleKey: schedule.key, bookingId, publicBookingNumber: persisted.publicBookingNumber, migratedAt: now.toISOString(), migratedBy: actor,
    customerName: booking.customerName, launch27BookingIds: ids, stripeCustomerId: described.stripeCustomerId, assignmentId, visits, bookingAfter: bookingFingerprint(finalBooking!),
    horizonCreatedJobIds,
  };
  await tx.insert(opsChatMessages).values({ channel: LAUNCH27_MIGRATION_CHANNEL, quickAction: LAUNCH27_MIGRATION_RECORD_ACTION, authorName: actor.agentName, authorRole: "system",
    body: `Launch27 schedule for ${booking.customerName} migrated as ${persisted.publicBookingNumber} (${visits.length} visits). Billed through Launch27.`,
    cardStatus: "resolved", metadata: JSON.stringify(record), lastActivityAt: Date.now() });
  return { key: schedule.key, customerName: booking.customerName, result: "migrated", bookingId, publicBookingNumber: persisted.publicBookingNumber,
    visitsConverted: visits.filter(visit => !visit.created).length, visitsCreated: visits.filter(visit => visit.created).length, laterVisitsAdded: horizonCreatedJobIds.length };
}

/**
 * Migrates the chosen schedules from a fresh read of the same window. Each schedule is its own transaction: one failure
 * never leaves a half-migrated customer and never stops the others. Blocked schedules are never migrated; a possible
 * duplicate only with an explicit confirmation for that schedule.
 */
export async function migrateLaunch27Schedules(db: Db, input: { entries: Launch27MigrationEntry[]; window: { startDate: string; endDate: string; days: number; today: string };
  source: Launch27MigrationReader["kind"]; scheduleKeys: string[]; confirmDuplicates: string[]; actor: MigrationActor }): Promise<{ batchId: string; outcomes: MigrationOutcome[] }> {
  if (!await nativeRecurrenceEnabled(db))
    throw new Launch27MigrationConflict("Turn on Recurring visits (Settings → General) first: migrated customers rely on it for their visits after the Launch27 dates.");
  const batchId = randomUUID();
  const schedules = groupLaunch27Schedules(input.entries, input.window);
  const preview = await previewLaunch27Migration(db, input.entries, input.window, input.source);
  const outcomes: MigrationOutcome[] = [];
  for (const key of Array.from(new Set(input.scheduleKeys))) {
    const schedule = schedules.find(candidate => candidate.key === key);
    const described = preview.schedules.find(candidate => candidate.key === key);
    if (!schedule || !described) { outcomes.push({ key, customerName: "", result: "skipped", reason: "No longer in Launch27's upcoming visits for this window." }); continue; }
    if (described.status === "migrated" || described.status === "blocked") {
      outcomes.push({ key, customerName: described.customerName, result: "skipped", reason: described.flags.filter(item => item.severity === "blocking").map(item => item.message).join(" ") });
      continue;
    }
    if (described.status === "needs_confirmation" && !input.confirmDuplicates.includes(key)) {
      const toConfirm = described.flags.filter(item => item.severity === "confirm");
      outcomes.push({ key, customerName: described.customerName, result: "skipped",
        reason: toConfirm.every(item => item.code === "possible_duplicate") ? "Possible duplicate: confirm it first." : `Confirm first: ${toConfirm.map(item => item.message).join(" ")}` });
      continue;
    }
    try {
      outcomes.push(await db.transaction(tx => migrateSchedule(tx, schedule, described, batchId, input.actor, input.window.today)));
    } catch (error) {
      const reason = error instanceof Launch27MigrationConflict ? error.message : `Not migrated: ${(error as Error).message}`;
      if (!(error instanceof Launch27MigrationConflict)) console.error(`[Launch27Migration] Schedule ${key} failed:`, error);
      outcomes.push({ key, customerName: described.customerName, result: "failed", reason });
    }
  }
  return { batchId, outcomes };
}

/**
 * "Move to LeadFlow" for any Launch27 job, as it is (owner, 2026-12-27: "honor the state of the booking but move it to
 * leadflow that way i can book again"). Used when the job's Launch27 schedule isn't moved whole (no upcoming visits, a
 * migration check, Recurring visits off). The job becomes the only visit of its own LeadFlow booking, in place (same row:
 * history, photos and payroll stay), keeping its date, time, status (Completed stays Completed), price and frequency.
 * No visit is added and the schedule doesn't continue by itself (Book again books the next one); the customer's other
 * Launch27 visits stay as they are. Billed through Launch27 like every migrated booking. Same migration record as the
 * migration page, so its Undo works. Nothing is sent; Launch27 isn't changed.
 */
export async function migrateLaunch27JobAsIs(db: Db, input: { jobId: number; actor: MigrationActor }): Promise<MigrationOutcome & { date: string }> {
  return db.transaction(async tx => {
    const now = new Date();
    const [row] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, input.jobId)).limit(1).for("update");
    if (!row) throw new Launch27MigrationConflict("This job no longer exists.");
    if (row.bookingId !== null) throw new Launch27MigrationConflict("This job is already an appointment of a LeadFlow booking.");
    const launch27BookingId = row.launch27BookingId;
    if (row.origin !== LEADFLOW_JOB_ORIGIN_LAUNCH27 || !isLaunch27BookingId(launch27BookingId)) throw new Launch27MigrationConflict("This isn't a Launch27 job.");

    const launch27Frequency = (row.frequency ?? "").trim();
    const recurrence = launch27MigrationRecurrence(launch27Frequency) ?? "one-time";
    const serviceName = (row.serviceName ?? "").trim().slice(0, 120) || "Cleaning";
    const lowered = serviceName.toLowerCase();
    const serviceId = lowered.includes("move") ? "moveout" : lowered.includes("deep") ? "deep" : "standard";
    const asLaunch27 = { serviceNames: [serviceName], bedrooms: row.bedrooms, bathrooms: row.bathrooms, pricingParameters: [] } as unknown as Launch27Booking;
    const hourly = launch27HourlyDetails(asLaunch27);
    // The booking record needs both counts (required columns): a count the job doesn't have is stored as 1, like the migration.
    const knownBedrooms = row.bedrooms ?? launch27BedroomsFromName(serviceName);
    const bedrooms = knownBedrooms ?? 1, bathrooms = row.bathrooms ?? 1;
    const extraKeys = (() => { try { const value = JSON.parse(row.extras ?? "[]"); return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : []; } catch { return []; } })();
    const extras = extraKeys.map(key => ({ id: key, label: humanExtra(key), quantity: 1, unitPriceCents: 0, totalCents: 0 }));
    const localTime = operationalBookingLocalTime(row.serviceDateTime, TIME_ZONE) ?? "09:00";
    const amountCents = row.jobTotalCents;
    const laterCents = recurrence === "one-time" ? null : amountCents;
    const address = row.jobAddress ?? "";
    const specialRequestNotes = row.customerNotes?.trim() ? [row.customerNotes.trim()] : [];

    // The job's Launch27 team, as its single linked active LeadFlow team (the migration's rule); otherwise none.
    const linked = row.teamId === null ? [] : await tx.select({ id: schedulingTeams.id, name: schedulingTeams.name, isActive: schedulingTeams.isActive, isArchived: schedulingTeams.isArchived })
      .from(schedulingTeams).where(eq(schedulingTeams.launch27TeamId, row.teamId));
    const active = linked.filter(team => team.isActive === 1 && team.isArchived !== 1);
    const team = active.length === 1 ? active[0] : null;

    const batchId = randomUUID();
    const marker: Launch27MigrationMarker = {
      version: 1, billedThrough: "launch27", batchId, migratedAt: now.toISOString(), migratedBy: input.actor, launch27BookingIds: [launch27BookingId],
      launch27TeamId: row.teamId, launch27TeamTitle: row.teamName, stripeCustomerId: null, launch27Frequency, discountLabel: launch27DiscountLabel(launch27Frequency),
      phoneKey: launch27PhoneKey(row.customerPhone), addressKey: launch27AddressKey(address), staffNotes: null, launch27Service: serviceName, launch27AnchorDate: row.jobDate,
      movedJobOnly: true,
    };
    const idempotencyKey = uuidFrom(`launch27-job-move:${launch27BookingId}`);
    const homeSummary = hourly ? launch27HourlyLabel({ maidCount: hourly.cleaners, hourCount: hourly.hours })
      : homeLabelOf({ bedrooms: knownBedrooms, bathrooms: row.bathrooms, bathroomsRecorded: row.bathrooms !== null }) ?? `${bedrooms} bed · ${bathrooms} bath`;
    const priceSnapshot = {
      version: LAUNCH27_MIGRATION_PRICING_VERSION, serviceId, serviceName, bedrooms, bathrooms, extras,
      ...(hourly ? { pricingMode: "hourly", maidCount: hourly.cleaners, hourCount: hourly.hours } : {}),
      ...(!hourly && row.bathrooms === null && knownBedrooms !== null ? { bathroomsRecorded: false } : {}),
      firstCleaningTotalCents: amountCents, recurringFrequency: recurrence, futureVisitTotalCents: laterCents, launch27Migration: marker,
    };
    const prepared: PreparedNativeBooking = {
      publicBookingNumber: `MIB-${sha(idempotencyKey).slice(0, 12).toUpperCase()}`, idempotencyKey,
      commandHash: sha(JSON.stringify({ job: launch27BookingId, customer: [row.customerName, row.customerPhone, row.customerEmail], address, serviceName, recurrence,
        first: [row.jobDate, localTime, amountCents], extras: extraKeys, notes: specialRequestNotes })),
      source: "popup", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "unassigned", paymentStatus: "not_started",
      customerName: row.customerName, customerPhone: normalizePhone(row.customerPhone) ?? (row.customerPhone ?? "").slice(0, 20), customerEmail: row.customerEmail ?? "",
      serviceId, serviceName, bedrooms, bathrooms, homeType: null, extras, specialRequestNotes, address,
      requestedLocalDate: row.jobDate, requestedLocalTime: localTime, requestedTimeZone: TIME_ZONE, requestedStartAt: businessLocalDateTimeToUtcMs(row.jobDate, localTime, TIME_ZONE),
      recurrence: recurrence as PreparedNativeBooking["recurrence"], recurringIntentStatus: recurrence === "one-time" ? null : "intent_pending",
      pricingVersion: LAUNCH27_MIGRATION_PRICING_VERSION as PreparedNativeBooking["pricingVersion"], firstCleaningTotalCents: amountCents, futureVisitTotalCents: laterCents,
      priceSnapshot: priceSnapshot as unknown as PreparedNativeBooking["priceSnapshot"], expiresAt: null,
      summary: { customerName: row.customerName, serviceName, homeSummary, address, requestedLocalDate: row.jobDate, requestedLocalTime: localTime, requestedTimeZone: TIME_ZONE,
        totalCents: amountCents, recurrence: (recurrence === "triweekly" || recurrence === "fourweekly" ? "monthly" : recurrence), futureVisitTotalCents: laterCents },
    };
    // The existing native booking creation (booking, schedule, internal record, empty payment profile). It sends nothing.
    const persisted = await persistCanonicalBooking(tx as unknown as Db, prepared, {
      funnelSource: "internal", funnelStage: "booked", bookingSource: LAUNCH27_MIGRATION_SOURCE as PreparedNativeBooking["source"], paymentMethod: "card",
      bookedByAgentId: input.actor.agentId, bookedByAgentName: input.actor.agentName, companyNotes: null, initialBookingStatus: "needs_attention",
    });
    if (!persisted.created) throw new Launch27MigrationConflict(`Already a LeadFlow booking (${persisted.publicBookingNumber}).`);
    const bookingId = persisted.bookingId;
    let assignmentId: number | null = null;
    if (team) {
      const inserted = await tx.insert(bookingAssignments).values({ bookingId, teamId: team.id, teamName: team.name, status: "assigned", assignedByAgentId: input.actor.agentId,
        assignedAt: now, createdAt: now, updatedAt: now });
      assignmentId = Number((inserted as unknown as [{ insertId: number }])[0]?.insertId ?? (inserted as unknown as { insertId: number }).insertId);
      await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: now }).where(eq(bookings.id, bookingId));
    }

    // The job itself becomes the booking's visit. Its status stays as it is; a scheduled job follows its team (the migration's
    // rule). It never creates a next visit by itself.
    const status = row.bookingStatus.trim().toLowerCase();
    const scheduled = ACTIVE_VISIT.includes(status);
    const before = Object.fromEntries(RESTORED_FIELDS.map(field => [field, row[field] ?? null]));
    const result = await tx.update(leadflowJobs).set({
      origin: NATIVE_FIRST_ORIGIN, bookingId, bookingSeriesId: null, frequency: nativeBookingFrequency(recurrence),
      teamId: team?.id ?? null, teamName: team?.name ?? (scheduled ? null : row.teamName),
      ...(scheduled ? { bookingStatus: team ? "assigned" : "unassigned" } : {}),
      missingFromLaunch27At: null, nextOccurrenceCreatedAt: now, updatedAt: now,
    }).where(and(eq(leadflowJobs.id, row.id), isNull(leadflowJobs.bookingId), eq(leadflowJobs.origin, LEADFLOW_JOB_ORIGIN_LAUNCH27)));
    if (affected(result) !== 1) throw new Launch27MigrationConflict("This job changed meanwhile; try again.");

    // Its exact Launch27 price stays as this visit's fixed amount; the booking reads as the job does (completed, cancelled).
    const overrides: NativeBookingManualAmounts = nativeBookingManualAmountsSchema.parse({ version: 1, revision: 0, history: [], seriesRules: [],
      visits: amountCents > 0 ? [{ jobId: row.id, date: row.jobDate, firstVisit: true, amountCents, protected: false }] : [] });
    const bookingStatus = status === "completed" ? "completed" : status === "cancelled" || status === "canceled" ? "cancelled" : null;
    await tx.update(bookings).set({ manualAmountOverrides: overrides, ...(bookingStatus ? { status: bookingStatus } : {}), updatedAt: now }).where(eq(bookings.id, bookingId));

    const [after] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, row.id)).limit(1);
    if (!after || after.jobTotalCents !== row.jobTotalCents || (!scheduled && after.bookingStatus !== row.bookingStatus))
      throw new Error("The job did not keep its exact price and status.");
    const [finalBooking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
    const record: MigrationRecord = {
      version: 1, batchId, scheduleKey: sha(`launch27-job:${launch27BookingId}`).slice(0, 16), bookingId, publicBookingNumber: persisted.publicBookingNumber,
      migratedAt: now.toISOString(), migratedBy: input.actor, customerName: finalBooking!.customerName, launch27BookingIds: [launch27BookingId], stripeCustomerId: null, assignmentId,
      visits: [{ jobId: row.id, launch27BookingId, date: row.jobDate, created: false, before, after: visitFingerprint(after) }],
      bookingAfter: bookingFingerprint(finalBooking!), horizonCreatedJobIds: [],
    };
    await tx.insert(opsChatMessages).values({ channel: LAUNCH27_MIGRATION_CHANNEL, quickAction: LAUNCH27_MIGRATION_RECORD_ACTION, authorName: input.actor.agentName, authorRole: "system",
      body: `Launch27 job of ${record.customerName} on ${row.jobDate} moved to LeadFlow as it is, as ${persisted.publicBookingNumber}. Billed through Launch27.`,
      cardStatus: "resolved", metadata: JSON.stringify(record), lastActivityAt: Date.now() });
    return { key: record.scheduleKey, customerName: record.customerName, result: "migrated" as const, bookingId, publicBookingNumber: persisted.publicBookingNumber,
      visitsConverted: 1, visitsCreated: 0, laterVisitsAdded: 0, date: row.jobDate };
  });
}

// ── Records and undo ──────────────────────────────────────────────────────────────────────────────────────────────────
export async function listMigrationRecords(db: Db | Tx, filter: { bookingIds?: number[]; batchId?: string } = {}): Promise<Array<{ id: number; record: MigrationRecord }>> {
  const rows = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, LAUNCH27_MIGRATION_CHANNEL), eq(opsChatMessages.quickAction, LAUNCH27_MIGRATION_RECORD_ACTION)));
  return rows.flatMap(row => {
    try {
      const record = JSON.parse(row.metadata ?? "") as MigrationRecord;
      if (record?.version !== 1 || !Number.isInteger(record.bookingId)) return [];
      if (filter.bookingIds && !filter.bookingIds.includes(record.bookingId)) return [];
      if (filter.batchId && record.batchId !== filter.batchId) return [];
      return [{ id: row.id, record }];
    } catch { return []; }
  });
}

export type UndoOutcome = { bookingId: number; publicBookingNumber: string; customerName: string; result: "undone" | "blocked" | "already_undone"; reasons: string[]; visitIds?: number[] };

/** Everything that happened since migration. Any item blocks the undo (the booking is then listed for a person). */
async function changesSinceMigration(tx: Tx, record: MigrationRecord): Promise<string[]> {
  const reasons: string[] = [];
  const since = new Date(record.migratedAt);
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, record.bookingId)).limit(1).for("update");
  if (!booking) return ["The booking no longer exists."];
  if (bookingFingerprint(booking) !== record.bookingAfter) reasons.push("The booking was changed after migration (details, price, schedule, status or team).");
  const assignments = await tx.select().from(bookingAssignments).where(eq(bookingAssignments.bookingId, record.bookingId));
  if (assignments.length !== (record.assignmentId ? 1 : 0) || assignments.some(row => row.id !== record.assignmentId || row.status !== "assigned")) reasons.push("The team assignment changed.");
  const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, record.bookingId)).limit(1);
  if (!profile || profile.paymentStatus !== "not_started" || profile.stripeCustomerId || profile.stripePaymentMethodId || profile.stripeSetupIntentId || profile.stripePaymentIntentId)
    reasons.push("A LeadFlow payment record was started for this booking.");
  if ((await tx.select({ id: bookingCashAppPayments.id }).from(bookingCashAppPayments).where(eq(bookingCashAppPayments.bookingId, record.bookingId)).limit(1)).length)
    reasons.push("A LeadFlow payment record was started for this booking.");
  if ((await tx.select({ id: bookingNotificationDeliveries.id }).from(bookingNotificationDeliveries).where(eq(bookingNotificationDeliveries.bookingId, record.bookingId)).limit(1)).length)
    reasons.push("A booking message was sent for this booking.");
  const visits = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, record.bookingId)).for("update");
  for (const migrated of record.visits) {
    const row = visits.find(visit => visit.id === migrated.jobId);
    if (!row) { reasons.push(`The visit of ${migrated.date} was removed.`); continue; }
    if (visitFingerprint(row) !== migrated.after) reasons.push(`The visit of ${migrated.date} was changed (moved, skipped, completed, re-priced, new instructions or team).`);
  }
  for (const extra of visits.filter(visit => !record.visits.some(migrated => migrated.jobId === visit.id))) {
    if (extra.origin !== LEADFLOW_JOB_ORIGIN_RECURRENCE || extra.launch27BookingId !== null || !ACTIVE_VISIT.includes(extra.bookingStatus.trim().toLowerCase()) || extra.jobDate <= getEasternBusinessDate())
      reasons.push(`The visit of ${extra.jobDate} was added or changed by staff after migration.`);
  }
  const ids = visits.map(visit => visit.id);
  if (ids.length) {
    const recent = <T extends { createdAt: unknown }>(rows: T[]) => rows.some(row => new Date(row.createdAt as string | Date).getTime() >= since.getTime());
    if (recent(await tx.select({ createdAt: cleanerPortalJobProgress.createdAt }).from(cleanerPortalJobProgress).where(inArray(cleanerPortalJobProgress.leadflowJobId, ids)))) reasons.push("The team started a visit in the portal.");
    if (recent(await tx.select({ createdAt: cleanerPortalJobSignoffs.createdAt }).from(cleanerPortalJobSignoffs).where(inArray(cleanerPortalJobSignoffs.leadflowJobId, ids)))) reasons.push("The team signed off a visit.");
    if (recent(await tx.select({ createdAt: cleanerPortalJobPhotos.createdAt }).from(cleanerPortalJobPhotos).where(inArray(cleanerPortalJobPhotos.leadflowJobId, ids)))) reasons.push("The team added photos.");
    if (recent(await tx.select({ createdAt: leadflowBookingMessages.createdAt }).from(leadflowBookingMessages).where(inArray(leadflowBookingMessages.leadflowJobId, ids)))) reasons.push("Messages were exchanged about a visit.");
    if (recent(await tx.select({ createdAt: leadflowJobPayrollAdjustments.createdAt }).from(leadflowJobPayrollAdjustments).where(inArray(leadflowJobPayrollAdjustments.leadflowJobId, ids)))) reasons.push("A payroll adjustment was made.");
    if (recent(await tx.select({ createdAt: confirmationCalls.createdAt }).from(confirmationCalls).where(inArray(confirmationCalls.leadflowJobId, ids)))) reasons.push("A confirmation call was made.");
  }
  return Array.from(new Set(reasons));
}

/**
 * Undo: only for bookings with no activity since migration. Imported visits go back to exactly what they were (same IDs,
 * so earlier portal activity, photos and history stay); visits the migration or the recurring job created are removed;
 * the native booking and its schedule, team assignment, internal record and empty payment profile are deleted. The
 * migration record is kept and marked undone. Launch27 is never contacted.
 */
export async function undoLaunch27Migration(db: Db, filter: { bookingIds?: number[]; batchId?: string }, actor: MigrationActor): Promise<UndoOutcome[]> {
  const records = await listMigrationRecords(db, filter);
  const outcomes: UndoOutcome[] = [];
  for (const { id, record } of records) {
    const base = { bookingId: record.bookingId, publicBookingNumber: record.publicBookingNumber, customerName: record.customerName };
    if (record.undoneAt) { outcomes.push({ ...base, result: "already_undone", reasons: [] }); continue; }
    try {
      const outcome = await db.transaction(async tx => {
        const reasons = await changesSinceMigration(tx, record);
        if (reasons.length) return { ...base, result: "blocked" as const, reasons };
        const visits = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, record.bookingId));
        for (const migrated of record.visits) {
          if (migrated.before) {
            const restored = Object.fromEntries(Object.entries(migrated.before).map(([field, value]) => [field, DATE_FIELDS.has(field) && value ? new Date(value as string) : value]));
            await tx.update(leadflowJobs).set({ ...restored, updatedAt: new Date() }).where(and(eq(leadflowJobs.id, migrated.jobId), eq(leadflowJobs.bookingId, record.bookingId)));
          } else {
            await tx.delete(leadflowJobs).where(and(eq(leadflowJobs.id, migrated.jobId), eq(leadflowJobs.bookingId, record.bookingId)));
          }
        }
        const generated = visits.filter(visit => !record.visits.some(migrated => migrated.jobId === visit.id)).map(visit => visit.id);
        if (generated.length) await tx.delete(leadflowJobs).where(and(inArray(leadflowJobs.id, generated), eq(leadflowJobs.bookingId, record.bookingId)));
        if ((await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, record.bookingId))).length) throw new Error("Some visits could not be restored.");
        await tx.delete(bookingAssignments).where(eq(bookingAssignments.bookingId, record.bookingId));
        await tx.delete(bookingSeries).where(eq(bookingSeries.bookingId, record.bookingId));
        await tx.delete(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, record.bookingId));
        await tx.delete(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, record.bookingId));
        const removed = await tx.delete(bookings).where(and(eq(bookings.id, record.bookingId), eq(bookings.source, LAUNCH27_MIGRATION_SOURCE)));
        if (affected(removed) !== 1) throw new Error("The migrated booking could not be removed.");
        const undone: MigrationRecord = { ...record, undoneAt: new Date().toISOString(), undoneBy: actor };
        await tx.update(opsChatMessages).set({ metadata: JSON.stringify(undone), body: `Launch27 migration of ${record.customerName} (${record.publicBookingNumber}) undone by ${actor.agentName}.` })
          .where(eq(opsChatMessages.id, id));
        return { ...base, result: "undone" as const, reasons: [], visitIds: visits.map(visit => visit.id) };
      });
      outcomes.push(outcome);
    } catch (error) {
      console.error(`[Launch27Migration] Undo of booking ${record.bookingId} failed:`, error);
      outcomes.push({ ...base, result: "blocked", reasons: [`Not undone: ${(error as Error).message}`] });
    }
  }
  return outcomes;
}

/** Bookings of each batch, with whether they can still be undone (read-only). */
export async function migrationBatches(db: Db) {
  const records = await listMigrationRecords(db);
  const batches = new Map<string, { batchId: string; migratedAt: string; migratedBy: string; bookings: Array<{ bookingId: number; publicBookingNumber: string; customerName: string; visits: number; undoneAt: string | null }> }>();
  for (const { record } of records.sort((a, b) => b.record.migratedAt.localeCompare(a.record.migratedAt))) {
    const batch = batches.get(record.batchId) ?? { batchId: record.batchId, migratedAt: record.migratedAt, migratedBy: record.migratedBy.agentName, bookings: [] };
    batch.bookings.push({ bookingId: record.bookingId, publicBookingNumber: record.publicBookingNumber, customerName: record.customerName, visits: record.visits.length, undoneAt: record.undoneAt ?? null });
    batches.set(record.batchId, batch);
  }
  return Array.from(batches.values());
}

export const _testing = { preparedBooking, uuidFrom };
