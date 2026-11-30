/**
 * Launch27 → LeadFlow booking migration (Release 2, owner-approved 2026-11-30): what marks a migrated booking, and the
 * read-only lookup the Launch27 syncs use so they never import a second copy of a migrated customer's schedule.
 *
 * No database structure change: a migrated booking is a normal native booking whose `source` is "launch27_migration",
 * and whose price snapshot carries a `launch27Migration` record (Launch27 IDs, Stripe customer ID, billing note).
 * Payments stay in Launch27; nothing here reads or writes payments.
 */
import { eq } from "drizzle-orm";
import { bookings } from "../drizzle/schema";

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

/** Launch27 frequency names → LeadFlow recurrence. Anything not clearly one of these is "unusual" (null) and needs a person. */
export type MigrationRecurrence = "one-time" | "weekly" | "biweekly" | "triweekly" | "monthly";
export function launch27MigrationRecurrence(name: string | null | undefined): MigrationRecurrence | null {
  const text = (name ?? "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[–—_]/g, "-").replace(/\s+/g, " ").trim();
  if (!text || /\b(one[- ]?time|once|single)\b/.test(text)) return text ? "one-time" : null;
  if (/\b(every 4 weeks|every four weeks|4 weeks)\b/.test(text)) return null;
  if (/\b(tri-?weekly|every 3 weeks|every three weeks)\b/.test(text)) return "triweekly";
  if (/\b(bi-?weekly|every 2 weeks|every two weeks|every other week)\b/.test(text)) return "biweekly";
  if (/\b(monthly|every month|once a month)\b/.test(text)) return "monthly";
  if (/\b(weekly|every week)\b/.test(text)) return "weekly";
  return null;
}

/**
 * The identities (phone + address) of active migrated recurring bookings. A Launch27 recurring visit of one of these
 * customers at that address is managed in LeadFlow now (Launch27 keeps it only for billing), so the Day Board import and
 * the Live Text Monitor sync never add a second copy of it. Cancelled or ended migrated bookings are not included, so their
 * Launch27 visits show up again instead of silently disappearing.
 */
export type MigratedLaunch27Identities = ReadonlySet<string> & { bookingIds?: ReadonlySet<number> };
export async function loadMigratedLaunch27Identities(db: { select: (...args: any[]) => any }): Promise<MigratedLaunch27Identities> {
  const rows: Array<{ id: number; status: string | null; recurrence: string | null; priceSnapshot: unknown }> = await db
    .select({ id: bookings.id, status: bookings.status, recurrence: bookings.recurrence, priceSnapshot: bookings.priceSnapshot }).from(bookings)
    .where(eq(bookings.source, LAUNCH27_MIGRATION_SOURCE));
  const keys = new Set<string>() as Set<string> & { bookingIds: Set<number> };
  // Every migrated booking (any status): its visits keep their Launch27 IDs and belong to LeadFlow.
  keys.bookingIds = new Set(rows.map(row => Number(row.id)));
  for (const row of rows) {
    if (["cancelled", "canceled", "expired"].includes(String(row.status ?? "").trim().toLowerCase()) || row.recurrence === "one-time") continue;
    const marker = getLaunch27MigrationMarker(row.priceSnapshot);
    if (marker?.phoneKey && marker.addressKey) keys.add(`${marker.phoneKey}|${marker.addressKey}`);
  }
  return keys;
}

/** A Launch27 visit already converted into a visit of a migrated booking (it kept its Launch27 ID). */
export function isMigratedBookingVisit(identities: MigratedLaunch27Identities, bookingId: number | null | undefined): boolean {
  return bookingId !== null && bookingId !== undefined && identities.bookingIds?.has(bookingId) === true;
}

/** True for a Launch27 recurring visit of a customer schedule that was migrated to LeadFlow (see above). */
export function isMigratedLaunch27Occurrence(identities: ReadonlySet<string>, booking: { phone?: string | null; address?: string | null; frequency?: string | null }): boolean {
  if (!identities.size) return false;
  const recurrence = launch27MigrationRecurrence(booking.frequency);
  if (recurrence === "one-time") return false;
  const phone = launch27PhoneKey(booking.phone), address = launch27AddressKey(booking.address);
  return !!phone && !!address && identities.has(`${phone}|${address}`);
}
