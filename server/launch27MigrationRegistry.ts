/**
 * Launch27 → LeadFlow booking migration (Release 2, owner-approved 2026-11-30): what marks a migrated booking, and the
 * read-only lookup the Launch27 syncs use so they never import a second copy of a migrated customer's schedule.
 *
 * No database structure change: a migrated booking is a normal native booking whose `source` is "launch27_migration",
 * and whose price snapshot carries a `launch27Migration` record (Launch27 IDs, Stripe customer ID, billing note).
 * Payments stay in Launch27; nothing here reads or writes payments.
 */
import { and, eq, inArray } from "drizzle-orm";
import { bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";

export const LAUNCH27_MIGRATION_SOURCE = "launch27_migration";
export const LAUNCH27_MIGRATION_PRICING_VERSION = "launch27-migration-v1";

export type Launch27MigrationMarker = {
  version: 1;
  /** Payments for this booking are still taken in Launch27 (until the payment migration). */
  billedThrough: "launch27";
  batchId: string;
  migratedAt: string;
  migratedBy: { agentId: number; agentName: string };
  /** Every Launch27 booking (occurrence) ID that became a visit of this booking. */
  launch27BookingIds: number[];
  launch27TeamId: number | null;
  launch27TeamTitle: string | null;
  /** Kept for the later payment migration only; never used to charge. */
  stripeCustomerId: string | null;
  launch27Frequency: string;
  discountLabel: string | null;
  /** The Launch27 customer identity the syncs match (digits of the phone, letters/digits of the address). */
  phoneKey: string;
  addressKey: string;
  /** Launch27's staff notes for this customer (shown to staff and the team like before, never to the customer). */
  staffNotes: string | null;
  /** The Launch27 service text and the date of the first migrated Launch27 visit: the schedule's rhythm, for matching. */
  launch27Service?: string;
  launch27AnchorDate?: string;
  /** Labelled "Monthly" in Launch27 but repeating every 28 days: migrated as every 4 weeks (owner, 2026-11-30). */
  launch27Rhythm?: "fourweekly";
  /** One Launch27 job moved as it is (owner, 2026-12-27): no schedule of Launch27 visits belongs to this booking. */
  movedJobOnly?: true;
};

export const launch27PhoneKey = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "").slice(-10);
export const launch27AddressKey = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function getLaunch27MigrationMarker(snapshot: unknown): Launch27MigrationMarker | null {
  const value = typeof snapshot === "string" ? (() => { try { return JSON.parse(snapshot) as unknown; } catch { return null; } })() : snapshot;
  const marker = value && typeof value === "object" ? (value as { launch27Migration?: unknown }).launch27Migration : null;
  if (!marker || typeof marker !== "object") return null;
  const candidate = marker as Launch27MigrationMarker;
  if (candidate.version !== 1 || candidate.billedThrough !== "launch27" || !Array.isArray(candidate.launch27BookingIds)
    || typeof candidate.phoneKey !== "string" || typeof candidate.addressKey !== "string") return null;
  return candidate;
}

/**
 * Hourly migrated bookings (owner, 2026-11-30): the price snapshot carries the native hourly fields
 * (pricingMode "hourly", maidCount = cleaners, hourCount = hours; null when Launch27 didn't list them). They are display
 * facts only: the migrated snapshot is not a public pricing snapshot, so nothing ever recalculates its price.
 */
export type MigratedHourlyFields = { pricingMode: "hourly"; maidCount: number | null; hourCount: number | null };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** "Hourly · 2 cleaners · 3 hours" (parts Launch27 didn't list are left out). */
export function launch27HourlyLabel(fields: { maidCount: number | null; hourCount: number | null }): string {
  return ["Hourly", fields.maidCount !== null ? plural(fields.maidCount, "cleaner") : null, fields.hourCount !== null ? plural(fields.hourCount, "hour") : null]
    .filter(Boolean).join(" · ");
}
/**
 * The home line of a MIGRATED booking whose Launch27 service has no full home size: hourly ("Hourly · 2 cleaners · 1 hour")
 * or flat rate without a bathroom count ("4 bed · bathrooms not recorded"). Null for anything else: native bookings
 * (hourly or not) and migrated bookings with both counts keep their usual home line.
 */
export function migratedHomeLabel(snapshot: unknown): string | null {
  if (!getLaunch27MigrationMarker(snapshot)) return null;
  const value = (typeof snapshot === "string" ? (() => { try { return JSON.parse(snapshot) as unknown; } catch { return null; } })() : snapshot) as
    (Partial<MigratedHourlyFields> & { bathroomsRecorded?: unknown; bedrooms?: unknown }) | null;
  const count = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  if (value?.pricingMode === "hourly") return launch27HourlyLabel({ maidCount: count(value.maidCount), hourCount: count(value.hourCount) });
  if (value?.bathroomsRecorded === false && typeof value.bedrooms === "number" && value.bedrooms >= 0)
    return `${value.bedrooms === 0 ? "Studio" : `${value.bedrooms} bed`} · bathrooms not recorded`;
  return null;
}

/** Launch27 frequency names → LeadFlow recurrence. Anything not clearly one of these is "unusual" (null) and needs a person. */
export type MigrationRecurrence = "one-time" | "weekly" | "biweekly" | "triweekly" | "fourweekly" | "monthly";
export function launch27MigrationRecurrence(name: string | null | undefined): MigrationRecurrence | null {
  const text = (name ?? "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[–—_]/g, "-").replace(/\s+/g, " ").trim();
  if (!text || /\b(one[- ]?time|once|single)\b/.test(text)) return text ? "one-time" : null;
  // LeadFlow's own "every 4 weeks" (owner, 2026-11-30): every 28 days on the same weekday; calendar monthly stays separate.
  if (/\b(every 4 weeks|every four weeks|4 weeks|four-?weekly|4-?weekly)\b/.test(text)) return "fourweekly";
  if (/\b(tri-?weekly|every 3 weeks|every three weeks)\b/.test(text)) return "triweekly";
  if (/\b(bi-?weekly|every 2 weeks|every two weeks|every other week)\b/.test(text)) return "biweekly";
  if (/\b(monthly|every month|once a month)\b/.test(text)) return "monthly";
  if (/\b(weekly|every week)\b/.test(text)) return "weekly";
  return null;
}

/**
 * Migrated recurring schedules, as Launch27 knows them. Launch27 keeps creating visits of a migrated schedule (for billing
 * only); LeadFlow has its own visit for each, so the Day Board import, the Live Text Monitor, the operations sync and the
 * completed-jobs syncs must never use those Launch27 visits. A Launch27 visit belongs to a migrated schedule only when ALL
 * of these match: phone, address, service, Launch27 frequency, and a date on that schedule's own rhythm, on or after its
 * first migrated Launch27 visit (earlier Launch27 visits, and so all history, are never touched). Another schedule of the same customer at the same address (another service, frequency,
 * weekday or day of the month), and every one-time Launch27 booking, is never matched.
 * A cancelled or ended migrated booking still matches for 90 days after its last change (Launch27 may still list visits it
 * keeps for billing); after that its Launch27 visits show up again instead of being hidden for ever.
 */
export type MigratedScheduleEntry = { bookingId: number; phoneKey: string; addressKey: string; serviceKey: string; recurrence: MigrationRecurrence; anchorDate: string;
  /** The recurrence Launch27's frequency label reads as, when it differs from the rhythm (a "Monthly" label repeating every 28 days). */
  launch27Recurrence?: MigrationRecurrence };
export type MigratedLaunch27Registry = { entries: MigratedScheduleEntry[]; bookingIds: ReadonlySet<number>;
  /** "Move to LeadFlow" (owner, 2026-12-09): Launch27 visits staff added to a LeadFlow booking or removed as a duplicate copy.
   * LeadFlow has that visit (or doesn't want it): the syncs never import, refresh or operate on it again. */
  handledLaunch27Ids?: ReadonlySet<number> };

/** Records of the "Move to LeadFlow" actions (ops_chat_messages, channel "launch27_migration"); an undone one no longer counts. */
export const LAUNCH27_MOVE_CHANNEL = "launch27_migration";
export const LAUNCH27_VISIT_MOVED_ACTION = "launch27_visit_moved";
export const LAUNCH27_COPY_REMOVED_ACTION = "launch27_copy_removed";
export async function loadHandledLaunch27Ids(db: { select: (...args: any[]) => any }): Promise<Set<number>> {
  const rows: Array<{ metadata: string | null }> = await db.select({ metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, LAUNCH27_MOVE_CHANNEL), inArray(opsChatMessages.quickAction, [LAUNCH27_VISIT_MOVED_ACTION, LAUNCH27_COPY_REMOVED_ACTION])));
  const ids = new Set<number>();
  for (const row of rows ?? []) {
    try {
      const record = JSON.parse(row?.metadata ?? "") as { launch27BookingId?: unknown; undoneAt?: unknown };
      if (Number.isSafeInteger(record?.launch27BookingId) && (record.launch27BookingId as number) > 0 && !record.undoneAt) ids.add(record.launch27BookingId as number);
    } catch { /* not a move record */ }
  }
  return ids;
}
/** A Launch27 visit staff moved into a LeadFlow booking or removed as a duplicate (see handledLaunch27Ids). */
export function isHandledLaunch27Copy(registry: MigratedLaunch27Registry, launch27BookingId: number | null | undefined): boolean {
  return launch27BookingId !== null && launch27BookingId !== undefined && !!registry.handledLaunch27Ids?.has(launch27BookingId);
}
const ENDED_GRACE_MS = 90 * 86_400_000;
export const launch27ServiceKey = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const dayGap = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const STEP: Record<string, number> = { weekly: 7, biweekly: 14, triweekly: 21, fourweekly: 28 };

/** Is `date` on the rhythm of a schedule that started on `anchorDate` (same weekday cycle, or same day of the month)? */
export function onLaunch27Cadence(recurrence: MigrationRecurrence, anchorDate: string, date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anchorDate) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  if (STEP[recurrence]) return dayGap(anchorDate, date) % STEP[recurrence] === 0;
  if (recurrence === "monthly") {
    const anchorDay = Number(anchorDate.slice(8, 10)), day = Number(date.slice(8, 10));
    const [y, m] = date.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return day === anchorDay || (anchorDay > lastDay && day === lastDay);
  }
  return false;
}

export async function loadMigratedLaunch27Registry(db: { select: (...args: any[]) => any }, now = new Date()): Promise<MigratedLaunch27Registry> {
  const rows: Array<{ id: number; status: string | null; recurrence: string | null; serviceName: string | null; requestedLocalDate: string | null; updatedAt: unknown; priceSnapshot: unknown }> = await db
    .select({ id: bookings.id, status: bookings.status, recurrence: bookings.recurrence, serviceName: bookings.serviceName, requestedLocalDate: bookings.requestedLocalDate,
      updatedAt: bookings.updatedAt, priceSnapshot: bookings.priceSnapshot }).from(bookings)
    .where(eq(bookings.source, LAUNCH27_MIGRATION_SOURCE));
  const entries: MigratedScheduleEntry[] = [];
  for (const row of rows) {
    const marker = getLaunch27MigrationMarker(row.priceSnapshot);
    if (!marker?.phoneKey || !marker.addressKey || marker.movedJobOnly) continue;
    const recurrence = launch27MigrationRecurrence(marker.launch27Frequency);
    if (!recurrence || recurrence === "one-time") continue;
    const ended = ["cancelled", "canceled", "expired"].includes(String(row.status ?? "").trim().toLowerCase());
    const changedAt = new Date(row.updatedAt as string | Date).getTime();
    if (ended && !(Number.isFinite(changedAt) && now.getTime() - changedAt <= ENDED_GRACE_MS)) continue;
    const everyFourWeeks = recurrence === "monthly" && marker.launch27Rhythm === "fourweekly";
    entries.push({ bookingId: Number(row.id), phoneKey: marker.phoneKey, addressKey: marker.addressKey, serviceKey: launch27ServiceKey(marker.launch27Service ?? row.serviceName),
      recurrence: everyFourWeeks ? "fourweekly" : recurrence, anchorDate: marker.launch27AnchorDate ?? String(row.requestedLocalDate ?? ""),
      ...(everyFourWeeks ? { launch27Recurrence: recurrence } : {}) });
  }
  // Every migrated booking (any status): its visits keep their Launch27 IDs and belong to LeadFlow.
  return { entries, bookingIds: new Set(rows.map(row => Number(row.id))), handledLaunch27Ids: await loadHandledLaunch27Ids(db) };
}

/** A Launch27 visit already converted into a visit of a migrated booking (it kept its Launch27 ID). */
export function isMigratedBookingVisit(registry: MigratedLaunch27Registry, bookingId: number | null | undefined): boolean {
  return bookingId !== null && bookingId !== undefined && registry.bookingIds.has(bookingId);
}

/** The migrated booking a NEW Launch27 visit belongs to (see above), or null when it is not one (then it is a normal Launch27 visit). */
export function migratedScheduleOf(registry: MigratedLaunch27Registry, visit: { phone?: string | null; address?: string | null; frequency?: string | null; service?: string | null; date: string }): number | null {
  if (!registry.entries.length) return null;
  const recurrence = launch27MigrationRecurrence(visit.frequency);
  if (!recurrence || recurrence === "one-time") return null;
  const phone = launch27PhoneKey(visit.phone), address = launch27AddressKey(visit.address), service = launch27ServiceKey(visit.service);
  if (!phone || !address) return null;
  const entry = registry.entries.find(candidate => candidate.phoneKey === phone && candidate.addressKey === address && candidate.serviceKey === service
    && (candidate.launch27Recurrence ?? candidate.recurrence) === recurrence && visit.date >= candidate.anchorDate && onLaunch27Cadence(candidate.recurrence, candidate.anchorDate, visit.date));
  return entry?.bookingId ?? null;
}

/**
 * Release 2 (owner, 2026-11-30): for a booking migrated from Launch27, the LeadFlow visit is THE operational appointment
 * (reminders, ETA calls, tracker texts, schedule confirmations) and its classic-payroll row; Launch27 keeps a copy of each
 * visit only for billing. These are that copy's Launch27 booking IDs among `bookings`: a Launch27 visit already converted
 * into a migrated visit (same Launch27 ID), or a later Launch27 visit of a migrated schedule (same phone, address, service,
 * frequency and rhythm; see migratedScheduleOf). Another schedule of the same customer is never matched.
 */
export async function migratedLaunch27CopyIds(db: any, bookings: Array<{ id: number; phone: string; address: string; frequency: string; serviceNames: string[] }>,
  dateStr: string, registry?: MigratedLaunch27Registry): Promise<Set<number>> {
  const managed = new Set<number>();
  if (!bookings.length) return managed;
  const migrated = registry ?? await loadMigratedLaunch27Registry(db);
  if (!migrated.bookingIds.size && !migrated.handledLaunch27Ids?.size) return managed;
  const bound = new Map<number, number | null>((await db.select({ id: leadflowJobs.launch27BookingId, bookingId: leadflowJobs.bookingId }).from(leadflowJobs)
    .where(inArray(leadflowJobs.launch27BookingId, bookings.map(booking => booking.id)))).map((row: { id: number; bookingId: number | null }) => [row.id, row.bookingId]));
  for (const booking of bookings) {
    const owner = bound.get(booking.id);
    if (isHandledLaunch27Copy(migrated, booking.id)) { managed.add(booking.id); continue; }
    if (owner !== undefined ? isMigratedBookingVisit(migrated, owner)
      : migratedScheduleOf(migrated, { phone: booking.phone, address: booking.address, frequency: booking.frequency, service: booking.serviceNames.join(", "), date: dateStr }) !== null)
      managed.add(booking.id);
  }
  return managed;
}
