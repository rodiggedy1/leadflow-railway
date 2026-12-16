/**
 * Launch27 changes by migrated customers (owner-approved 2026-12-15).
 *
 * Launch27 is still on for billing, so a migrated customer can still move or cancel a cleaning there (their Launch27
 * account, Launch27's emails). LeadFlow's visit is the real one and the syncs deliberately ignore Launch27's copy, so the
 * change never reached LeadFlow (e.g. a customer moved Dec 16 to Dec 15 in Launch27; LeadFlow kept Dec 16).
 *
 * What this does, only while switched on (app setting "launch27ChangeWatch", off by default):
 * - Keeps a note of what Launch27 shows for migrated customers' visits over the next 90 days (the "picture": each visit's
 *   date, arrival time and whether it is cancelled) in app_settings. The first picture covers all 90 days (owner, 2026-12-15:
 *   a day that only came into view later would otherwise start with no picture, and changes before then would be missed).
 * - Every 30 minutes 6 AM–9:30 PM ET it reads the next 14 days (read only). If anything there changed, it reads all 90 days
 *   at once before deciding, so a cleaning moved further out (or in from further out) is seen as one move.
 * - Every night, and on "Check now", it reads all 90 days, so a change to a cleaning more than two weeks away is seen within
 *   a day. Each night the day 90 days out comes into view and is added to the picture.
 * - Compares Launch27 with ITS OWN previous picture, so only a change made IN LAUNCH27 counts. A change made only in
 *   LeadFlow never raises anything (Launch27 did not change).
 * - A Launch27 change raises one Command Chat card ("launch27_change") only when LeadFlow does not already show it.
 * - The first run after switching on only takes the picture (no cards). Switching off forgets the picture.
 * - New bookings by customers NOT in LeadFlow (owner, 2026-12-16): the same reads also keep a picture of everyone else's
 *   Launch27 visits; a new Launch27 booking on a watched day raises one "New booking in Launch27" card per customer (kind
 *   "new_booking", marked New customer when LeadFlow never saw the phone number). See newLaunch27Bookings.
 * - Any Launch27 date that can't be read fails the whole check: the previous picture is kept and nothing is raised.
 *
 * It never changes a visit, never writes to Launch27 and never sends anything. The card's buttons use the existing
 * Booking CRM actions (move this visit, cancel this visit), clicked by staff.
 */
import { and, eq, gte, inArray, like, sql } from "drizzle-orm";
import { appSettings, bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import type { getDb } from "./db";
import type { Launch27Booking } from "./launch27";
import { launch27AddressKey, launch27PhoneKey, launch27ServiceKey, loadMigratedLaunch27Registry, migratedScheduleOf, type MigratedLaunch27Registry } from "./launch27MigrationRegistry";
import { launch27MigrationReader, readLaunch27MigrationWindow, type Launch27MigrationEntry, type Launch27MigrationReader } from "./launch27MigrationService";
import { getConsecutiveBusinessDates, getEasternBusinessDate } from "./leadflowJobsService";
import { normalizePhone } from "./utils/phone";
import { LAUNCH27_CHANGE_TASK_SOURCE_PREFIX } from "../shared/claudeCustomerTasks";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const LAUNCH27_CHANGE_WATCH_SETTING = "launch27ChangeWatch";
export const LAUNCH27_CHANGE_WATCH_LAST_RUN_SETTING = "launch27ChangeWatchLastRun";
/** The picture is stored in parts ("launch27ChangeWatchPicture.0", ".1", …): one app_settings value holds at most 64 KB. */
export const LAUNCH27_CHANGE_WATCH_PICTURE_SETTING = "launch27ChangeWatchPicture";
/** The near days read every 30 minutes, and the whole period kept in the picture (as far ahead as LeadFlow keeps visits). */
export const LAUNCH27_CHANGE_WATCH_NEAR_DAYS = 14;
export const LAUNCH27_CHANGE_WATCH_FULL_DAYS = 90;
export type Launch27ChangeWatchScope = "near" | "full";
export const LAUNCH27_CHANGE_CARD_ACTION = "launch27_change";
const PICTURE_PART_CHARS = 50_000;
const TIME_ZONE = "America/New_York";
const ACTIVE_VISIT = ["assigned", "unassigned"];
const ENDED_BOOKING = ["cancelled", "canceled", "expired"];
const CANCELLED_IN_LAUNCH27 = ["cancelled", "canceled", "rescheduled"];

// ── The picture ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** One Launch27 visit of a migrated customer: date, local arrival time, state, and the LeadFlow booking it belongs to. */
export type PictureVisit = { date: string; time: string | null; state: "active" | "cancelled" | "done"; bookingId: number };
/**
 * What Launch27 showed for the watched days. Keys: "<Launch27 booking ID>" for real bookings, "f:<LeadFlow booking>:<date>"
 * for Launch27's forecasts of recurring visits it hasn't created yet (no ID), so a forecast turning into a real booking on
 * the same day is never mistaken for a new visit.
 */
export type Launch27Picture = { v: 1; start: string; end: string; takenAt: number; visits: Record<string, PictureVisit> };

const isRealId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const stateOf = (booking: Launch27Booking): PictureVisit["state"] => {
  const status = String(booking.bookingStatus ?? "").trim().toLowerCase();
  if (CANCELLED_IN_LAUNCH27.includes(status)) return "cancelled";
  if (booking.completed === true || status === "completed" || status === "complete") return "done";
  return "active";
};
const timeOf = (booking: Launch27Booking) => /T\d{2}:\d{2}/.test(booking.serviceDate ?? "") ? operationalBookingLocalTime(booking.serviceDate, TIME_ZONE) : null;

/**
 * The LeadFlow booking a Launch27 visit belongs to, or null when it isn't a migrated customer's: the visit itself was
 * migrated (its LeadFlow visit kept the Launch27 ID), or the same phone and address as a migrated schedule.
 */
export function watchedBookingOf(booking: Launch27Booking, date: string, registry: MigratedLaunch27Registry, boundBookingId: number | null): number | null {
  if (boundBookingId !== null && registry.bookingIds.has(boundBookingId)) return boundBookingId;
  const phone = launch27PhoneKey(booking.phone), address = launch27AddressKey(booking.address);
  if (!phone || !address) return null;
  const candidates = registry.entries.filter(entry => entry.phoneKey === phone && entry.addressKey === address);
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0].bookingId;
  const service = launch27ServiceKey(booking.serviceNames.join(", "));
  const onRhythm = migratedScheduleOf(registry, { phone: booking.phone, address: booking.address, frequency: booking.frequency, service: booking.serviceNames.join(", "), date });
  if (onRhythm !== null) return onRhythm;
  return (candidates.find(entry => entry.serviceKey === service) ?? candidates[0]).bookingId;
}

/** The picture of the watched days, from one complete read of Launch27. */
export function buildPicture(entries: Launch27MigrationEntry[], window: { start: string; end: string }, registry: MigratedLaunch27Registry,
  boundBookingIds: ReadonlyMap<number, number | null>, takenAt: number): Launch27Picture {
  const visits: Record<string, PictureVisit> = {};
  for (const { date, booking } of entries) {
    if (!booking || date < window.start || date > window.end) continue;
    const real = isRealId(booking.id);
    const bookingId = watchedBookingOf(booking, date, registry, real ? boundBookingIds.get(booking.id) ?? null : null);
    if (bookingId === null) continue;
    const key = real ? String(booking.id) : `f:${bookingId}:${date}`;
    if (visits[key]) continue;
    visits[key] = { date, time: timeOf(booking), state: stateOf(booking), bookingId };
  }
  return { v: 1, start: window.start, end: window.end, takenAt, visits };
}

// ── What changed in Launch27 ──────────────────────────────────────────────────────────────────────────────────────────
export type VisitAt = { date: string; time: string | null };
export type Launch27Change =
  | { kind: "moved"; bookingId: number; launch27Key: string; from: VisitAt; to: VisitAt }
  | { kind: "cancelled"; bookingId: number; launch27Key: string; at: VisitAt }
  | { kind: "added"; bookingId: number; launch27Key: string; at: VisitAt };

/**
 * Launch27's own changes between two pictures. Days that only entered the window now, visits whose day has passed, and
 * visits Launch27 marks done are never changes. A visit that disappeared (or was cancelled) and a new one of the same
 * customer in the same check are one move (Launch27 may give a moved visit a new ID).
 */
export function launch27Changes(previous: Launch27Picture, current: Launch27Picture, today: string): Launch27Change[] {
  const changes: Launch27Change[] = [];
  const gone = new Map<number, Array<{ key: string; at: VisitAt }>>();
  const added = new Map<number, Array<{ key: string; at: VisitAt }>>();
  const push = (map: typeof gone, bookingId: number, item: { key: string; at: VisitAt }) => map.set(bookingId, [...(map.get(bookingId) ?? []), item]);
  const realOnDay = new Set(Object.entries(current.visits).filter(([key]) => !key.startsWith("f:")).map(([, visit]) => `${visit.bookingId}|${visit.date}`));
  const forecastBefore = new Set(Object.entries(previous.visits).filter(([key]) => key.startsWith("f:")).map(([, visit]) => `${visit.bookingId}|${visit.date}`));

  for (const [key, now] of Object.entries(current.visits)) {
    const before = previous.visits[key];
    const at = { date: now.date, time: now.time };
    if (before) {
      if (before.state === "done" || now.state === "done") continue;
      if (before.state === "active" && now.state === "cancelled") { push(gone, before.bookingId, { key, at: { date: before.date, time: before.time } }); continue; }
      if (before.state === "cancelled" && now.state === "active") { push(added, now.bookingId, { key, at }); continue; }
      if (now.state !== "active") continue;
      const dayMoved = before.date !== now.date;
      const timeMoved = before.time !== null && now.time !== null && before.time !== now.time;
      if (dayMoved || timeMoved) changes.push({ kind: "moved", bookingId: now.bookingId, launch27Key: key, from: { date: before.date, time: before.time }, to: at });
      continue;
    }
    if (now.state !== "active" || key.startsWith("f:")) continue;
    // A new Launch27 booking only counts on a day the previous check already watched (not a day that just came into view),
    // and not where Launch27 had already forecast that visit (the forecast just became a real booking).
    if (now.date < previous.start || now.date > previous.end || now.date < today) continue;
    if (forecastBefore.has(`${now.bookingId}|${now.date}`)) continue;
    push(added, now.bookingId, { key, at });
  }
  for (const [key, before] of Object.entries(previous.visits)) {
    if (current.visits[key] || before.state !== "active" || before.date < today || before.date > current.end) continue;
    // A forecast that became a real booking on the same day is not gone.
    if (key.startsWith("f:") && realOnDay.has(`${before.bookingId}|${before.date}`)) continue;
    push(gone, before.bookingId, { key, at: { date: before.date, time: before.time } });
  }
  for (const bookingId of Array.from(new Set([...Array.from(gone.keys()), ...Array.from(added.keys())]))) {
    const from = (gone.get(bookingId) ?? []).sort((a, b) => a.at.date.localeCompare(b.at.date));
    const to = (added.get(bookingId) ?? []).sort((a, b) => a.at.date.localeCompare(b.at.date));
    while (from.length && to.length) {
      const a = from.shift()!, b = to.shift()!;
      changes.push({ kind: "moved", bookingId, launch27Key: b.key, from: a.at, to: b.at });
    }
    for (const item of from) changes.push({ kind: "cancelled", bookingId, launch27Key: item.key, at: item.at });
    for (const item of to) changes.push({ kind: "added", bookingId, launch27Key: item.key, at: item.at });
  }
  return changes;
}

// ── New Launch27 bookings by customers not in LeadFlow (owner, 2026-12-16) ───────────────────────────────────────────────
/**
 * A second, smaller picture of the same days: every Launch27 visit of a customer who is NOT migrated to LeadFlow, as
 * "date|phone|state" (phone = last 10 digits). A real booking ID that wasn't there before, on a day already watched, is a
 * new booking made in Launch27. Not a new booking: Launch27's forecast of a recurring visit becoming a real booking, a day
 * that only came into view now, and a visit of a customer who in the same check lost one (a reschedule in Launch27 may give
 * the visit a new ID).
 */
export const LAUNCH27_CHANGE_WATCH_OTHERS_SETTING = "launch27ChangeWatchOthers";
export type OtherVisit = { date: string; phone: string; state: PictureVisit["state"] };
export type OthersPicture = { v: 1; start: string; end: string; visits: Record<string, string> };
const otherOf = (value: string): OtherVisit => { const [date, phone, state] = value.split("|"); return { date, phone, state: state as OtherVisit["state"] }; };

export function buildOthersPicture(entries: Launch27MigrationEntry[], window: { start: string; end: string }, isMigrated: (booking: Launch27Booking, date: string) => boolean): OthersPicture {
  const visits: Record<string, string> = {};
  for (const { date, booking } of entries) {
    if (!booking || date < window.start || date > window.end || isMigrated(booking, date)) continue;
    const phone = launch27PhoneKey(booking.phone);
    if (!phone) continue;
    const key = isRealId(booking.id) ? String(booking.id) : `f:${phone}:${date}`;
    if (!visits[key]) visits[key] = `${date}|${phone}|${stateOf(booking)}`;
  }
  return { v: 1, start: window.start, end: window.end, visits };
}

/** The Launch27 booking IDs that are new bookings since the previous picture, grouped by customer (phone), earliest first. */
export function newLaunch27Bookings(previous: OthersPicture, current: OthersPicture, today: string): Array<{ phone: string; ids: number[] }> {
  const forecastBefore = new Set(Object.keys(previous.visits).filter(key => key.startsWith("f:")).map(key => key.slice(2)));
  const realNow = new Set(Object.entries(current.visits).filter(([key]) => !key.startsWith("f:")).map(([, value]) => { const v = otherOf(value); return `${v.phone}:${v.date}`; }));
  // Visits a customer lost in this check (cancelled, rescheduled or gone): a new ID for them is that visit moved.
  const lost = new Map<string, number>();
  for (const [key, value] of Object.entries(previous.visits)) {
    const before = otherOf(value);
    if (before.state !== "active" || before.date < today || before.date > current.end) continue;
    const now = current.visits[key] ? otherOf(current.visits[key]) : null;
    if (now?.state === "active" || now?.state === "done") continue;
    if (!now && key.startsWith("f:") && realNow.has(key.slice(2))) continue;
    lost.set(before.phone, (lost.get(before.phone) ?? 0) + 1);
  }
  const fresh = new Map<string, Array<{ id: number; date: string }>>();
  for (const [key, value] of Object.entries(current.visits)) {
    if (key.startsWith("f:") || previous.visits[key]) continue;
    const now = otherOf(value);
    if (now.state !== "active" || now.date < today || now.date < previous.start || now.date > previous.end) continue;
    if (forecastBefore.has(`${now.phone}:${now.date}`)) continue;
    fresh.set(now.phone, [...(fresh.get(now.phone) ?? []), { id: Number(key), date: now.date }]);
  }
  const out: Array<{ phone: string; ids: number[] }> = [];
  for (const [phone, items] of Array.from(fresh.entries())) {
    const sorted = items.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).slice(lost.get(phone) ?? 0);
    if (sorted.length) out.push({ phone, ids: sorted.map(item => item.id) });
  }
  return out;
}

const money = (value: number) => Number.isFinite(value) && value > 0 ? `$${value.toFixed(2)}` : "";
export const launch27CustomerName = (booking: Launch27Booking) => booking.fullName?.trim() || `${booking.firstName ?? ""} ${booking.lastName ?? ""}`.trim();

export function newBookingCardText(booking: Launch27Booking, at: VisitAt, more: number, newCustomer: boolean): string {
  const name = launch27CustomerName(booking) || "A customer";
  const details = [booking.serviceNames.join(", "), booking.frequency, booking.address, money(booking.totalRevenue)].map(part => String(part ?? "").trim()).filter(Boolean).join(" · ");
  return `${newCustomer ? "New customer: " : ""}${name} booked a cleaning in Launch27 for ${when(at)}${details ? ` · ${details}` : ""}.`
    + `${more > 0 ? ` Plus ${more} more new visit${more === 1 ? "" : "s"}.` : ""} Launch27 booking #${booking.id}.`;
}

// ── Does LeadFlow already show it? ────────────────────────────────────────────────────────────────────────────────────
export type LeadflowVisit = { id: number; date: string; time: string | null; launch27BookingId: number | null };

/** True when the booking's upcoming LeadFlow visits already match Launch27's change (then nothing is raised). */
export function alreadyInLeadFlow(change: Launch27Change, visits: LeadflowVisit[]): boolean {
  const onDay = (at: VisitAt) => visits.filter(visit => visit.date === at.date);
  const sameTime = (visit: LeadflowVisit, at: VisitAt) => at.time === null || visit.time === null || visit.time === at.time;
  if (change.kind === "cancelled") return onDay(change.at).length === 0;
  if (change.kind === "added") return onDay(change.at).length > 0;
  return onDay(change.to).some(visit => sameTime(visit, change.to))
    && (change.from.date !== change.to.date ? onDay(change.from).length === 0 : true);
}

/** The LeadFlow visit staff would move or cancel: the one still on the old day (the migrated one with that Launch27 ID first). */
export function leadflowVisitFor(change: Launch27Change, visits: LeadflowVisit[]): LeadflowVisit | null {
  const at = change.kind === "moved" ? change.from : change.kind === "cancelled" ? change.at : null;
  if (!at) return null;
  const onDay = visits.filter(visit => visit.date === at.date);
  return onDay.find(visit => String(visit.launch27BookingId) === change.launch27Key) ?? onDay.find(visit => at.time !== null && visit.time === at.time) ?? onDay[0] ?? null;
}

// ── Card wording ──────────────────────────────────────────────────────────────────────────────────────────────────────
export function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
export function timeLabel(time: string | null): string {
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return "";
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}
const when = (at: VisitAt) => `${dayLabel(at.date)}${at.time ? ` at ${timeLabel(at.time)}` : ""}`;

export function changeCardText(change: Launch27Change, customerName: string, leadflowVisit: LeadflowVisit | null): string {
  const name = customerName.trim() || "A migrated customer";
  if (change.kind === "moved") {
    return `${name} moved a cleaning in Launch27: ${when(change.from)} → ${when(change.to)}. `
      + (leadflowVisit ? `LeadFlow still has ${when({ date: leadflowVisit.date, time: leadflowVisit.time })}.` : `LeadFlow has no cleaning for them on ${dayLabel(change.to.date)}.`);
  }
  if (change.kind === "cancelled") return `${name}'s cleaning on ${when(change.at)} was cancelled or removed in Launch27. LeadFlow still has it.`;
  return `Launch27 has a new cleaning for ${name} on ${when(change.at)}. LeadFlow has no cleaning for them that day.`;
}

export type Launch27ChangeCardMeta = {
  /** "new_booking" (owner, 2026-12-16): a new Launch27 booking by a customer not in LeadFlow; bookingId is then 0. */
  version: 1; kind: Launch27Change["kind"] | "new_booking"; bookingId: number; publicBookingNumber: string; customerName: string; launch27Key: string;
  from: VisitAt | null; to: VisitAt | null; leadflowJobId: number | null; detectedAt: number;
  /** New bookings only: every new Launch27 booking ID in the card, and whether LeadFlow had never seen this phone number. */
  launch27BookingIds?: number[]; newCustomer?: boolean;
  resolution?: { outcome: Launch27ChangeOutcome; by: string; at: number };
  /** The staff task made with this card (owner, 2026-12-15), when the customer has a LeadFlow text conversation. */
  taskId?: number | null;
};

// ── Settings and the stored picture ───────────────────────────────────────────────────────────────────────────────────
async function setting(db: Db, key: string): Promise<string | null> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return row?.value ?? null;
}
async function saveSetting(db: Db, key: string, value: string, label: string): Promise<void> {
  const [row] = await db.select({ id: appSettings.id }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  if (row) await db.update(appSettings).set({ value }).where(eq(appSettings.key, key));
  else await db.insert(appSettings).values({ key, value, label, description: "Written by LeadFlow (Launch27 changes by migrated customers).", fieldType: "text" });
}

export async function launch27ChangeWatchEnabled(db: Db): Promise<boolean> {
  return (await setting(db, LAUNCH27_CHANGE_WATCH_SETTING)) === "true";
}

/** A JSON value stored in parts ("<prefix>.0", ".1", …). */
async function loadParts<T>(db: Db, prefix: string): Promise<T | null> {
  const rows = await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings).where(like(appSettings.key, `${prefix}.%`));
  if (!rows.length) return null;
  const parts = rows.map(row => ({ index: Number(row.key.slice(prefix.length + 1)), value: row.value }))
    .filter(part => Number.isInteger(part.index) && part.index >= 0).sort((a, b) => a.index - b.index);
  if (!parts.length || parts.some((part, index) => part.index !== index)) return null;
  try { return JSON.parse(parts.map(part => part.value).join("")) as T; } catch { return null; }
}

async function saveParts(db: Db, prefix: string, value: unknown, label: string): Promise<void> {
  const json = JSON.stringify(value);
  const parts: string[] = [];
  for (let index = 0; index < json.length; index += PICTURE_PART_CHARS) parts.push(json.slice(index, index + PICTURE_PART_CHARS));
  if (!parts.length) parts.push("");
  await db.transaction(async tx => {
    await tx.delete(appSettings).where(like(appSettings.key, `${prefix}.%`));
    for (let index = 0; index < parts.length; index++) {
      await tx.insert(appSettings).values({ key: `${prefix}.${index}`, value: parts[index], label: `${label} (part ${index + 1})`,
        description: "Written by LeadFlow: what Launch27 showed at the last check.", fieldType: "text" });
    }
  });
}

export async function loadPicture(db: Db): Promise<Launch27Picture | null> {
  const picture = await loadParts<Launch27Picture>(db, LAUNCH27_CHANGE_WATCH_PICTURE_SETTING);
  return picture?.v === 1 && picture.visits && typeof picture.start === "string" ? picture : null;
}

export async function savePicture(db: Db, picture: Launch27Picture): Promise<void> {
  await saveParts(db, LAUNCH27_CHANGE_WATCH_PICTURE_SETTING, picture, "Launch27 changes: saved picture");
}

export async function loadOthersPicture(db: Db): Promise<OthersPicture | null> {
  const picture = await loadParts<OthersPicture>(db, LAUNCH27_CHANGE_WATCH_OTHERS_SETTING);
  return picture?.v === 1 && picture.visits && typeof picture.start === "string" ? picture : null;
}

export async function saveOthersPicture(db: Db, picture: OthersPicture): Promise<void> {
  await saveParts(db, LAUNCH27_CHANGE_WATCH_OTHERS_SETTING, picture, "Launch27 new bookings: saved picture");
}

export async function forgetPicture(db: Db): Promise<void> {
  await db.delete(appSettings).where(like(appSettings.key, `${LAUNCH27_CHANGE_WATCH_PICTURE_SETTING}.%`));
  await db.delete(appSettings).where(like(appSettings.key, `${LAUNCH27_CHANGE_WATCH_OTHERS_SETTING}.%`));
}

/** Switch (off by default). Switching off forgets the picture, so switching on again starts from a fresh one. */
export async function setLaunch27ChangeWatch(db: Db, enabled: boolean): Promise<void> {
  await saveSetting(db, LAUNCH27_CHANGE_WATCH_SETTING, enabled ? "true" : "false", "Launch27 changes by migrated customers");
  if (!enabled) await forgetPicture(db);
}

export type Launch27ChangeWatchRun = {
  at: number; by: string; scope: Launch27ChangeWatchScope; start: string; end: string; firstPicture: boolean; visitsWatched: number; customersWatched: number;
  changesSeen: number; alreadyInLeadFlow: number; cardsCreated: number; error: string | null;
  /** New bookings by customers not in LeadFlow (owner, 2026-12-16): visits watched, new bookings found (customers), cards
   * raised, and whether this check only took their first picture. Absent in checks saved before this. */
  othersWatched?: number; newBookingsSeen?: number; newBookingCards?: number; othersFirstPicture?: boolean;
};

export async function lastLaunch27ChangeWatchRun(db: Db): Promise<Launch27ChangeWatchRun | null> {
  const raw = await setting(db, LAUNCH27_CHANGE_WATCH_LAST_RUN_SETTING);
  try { return raw ? JSON.parse(raw) as Launch27ChangeWatchRun : null; } catch { return null; }
}

// ── The check ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Launch27ChangeWatchDeps = {
  reader: (db: Db) => Promise<Launch27MigrationReader | null>;
  today: () => string;
  now: () => number;
  broadcast: () => void;
};
const defaults: Launch27ChangeWatchDeps = {
  reader: launch27MigrationReader,
  today: () => getEasternBusinessDate(),
  now: () => Date.now(),
  broadcast: () => { void import("./sseBroadcast").then(({ broadcastOpsUpdate }) => broadcastOpsUpdate("new_message")).catch(() => undefined); },
};

let running: Promise<Launch27ChangeWatchRun | null> | null = null;

/**
 * Runs only while switched on; one check at a time (a second call waits for the one in progress and returns its result).
 * "near" = the 30-minute check (next 14 days, all 90 when something changed); "full" = all 90 days (nightly, Check now).
 */
export async function runLaunch27ChangeWatchIfEnabled(db: Db, by: string, deps: Partial<Launch27ChangeWatchDeps> = {}, scope: Launch27ChangeWatchScope = "near"): Promise<Launch27ChangeWatchRun | null> {
  if (running) return running;
  running = (async () => {
    if (!await launch27ChangeWatchEnabled(db)) return null;
    return checkLaunch27Changes(db, by, { ...defaults, ...deps }, scope);
  })();
  try { return await running; } finally { running = null; }
}

async function checkLaunch27Changes(db: Db, by: string, deps: Launch27ChangeWatchDeps, requested: Launch27ChangeWatchScope): Promise<Launch27ChangeWatchRun> {
  const today = deps.today();
  const allDates = getConsecutiveBusinessDates(today, LAUNCH27_CHANGE_WATCH_FULL_DAYS);
  const nearDates = allDates.slice(0, LAUNCH27_CHANGE_WATCH_NEAR_DAYS);
  const previous = await loadPicture(db);
  // The first picture always covers all 90 days.
  let scope: Launch27ChangeWatchScope = previous ? requested : "full";
  const summary: Launch27ChangeWatchRun = { at: deps.now(), by, scope, start: allDates[0], end: allDates[allDates.length - 1], firstPicture: false, visitsWatched: 0,
    customersWatched: 0, changesSeen: 0, alreadyInLeadFlow: 0, cardsCreated: 0, error: null };
  const finish = async () => {
    summary.scope = scope;
    await saveSetting(db, LAUNCH27_CHANGE_WATCH_LAST_RUN_SETTING, JSON.stringify(summary), "Launch27 changes: last check");
    console.log(`[Launch27ChangeWatch] ${by} (${scope}): ${summary.error ?? `${summary.visitsWatched} visits watched, ${summary.changesSeen} Launch27 changes, ${summary.cardsCreated} cards${summary.firstPicture ? " (first picture)" : ""}`}`);
    return summary;
  };

  const reader = await deps.reader(db);
  if (!reader) { summary.error = "Launch27 isn't connected here, so nothing was checked."; return finish(); }
  const registry = await loadMigratedLaunch27Registry(db);
  /** Reads the given days and builds their picture (migrated customers only, bookings still live in LeadFlow). */
  const take = async (dates: string[]) => {
    const entries = await readLaunch27MigrationWindow(reader, dates);
    const ids = Array.from(new Set(entries.map(entry => entry.booking?.id).filter(isRealId)));
    const bound = new Map<number, number | null>();
    for (let index = 0; index < ids.length; index += 500) {
      const rows = await db.select({ launch27BookingId: leadflowJobs.launch27BookingId, bookingId: leadflowJobs.bookingId }).from(leadflowJobs)
        .where(inArray(leadflowJobs.launch27BookingId, ids.slice(index, index + 500)));
      for (const row of rows) if (row.launch27BookingId !== null) bound.set(row.launch27BookingId, row.bookingId);
    }
    const picture = buildPicture(entries, { start: dates[0], end: dates[dates.length - 1] }, registry, bound, deps.now());
    // Bookings that were cancelled or ended in LeadFlow aren't watched.
    const bookingIds = Array.from(new Set(Object.values(picture.visits).map(visit => visit.bookingId)));
    const rows = bookingIds.length ? await db.select({ id: bookings.id, status: bookings.status, customerName: bookings.customerName, publicBookingNumber: bookings.publicBookingNumber,
      customerPhone: bookings.customerPhone })
      .from(bookings).where(inArray(bookings.id, bookingIds)) : [];
    const live = new Map(rows.filter(row => !ENDED_BOOKING.includes(String(row.status ?? "").trim().toLowerCase())).map(row => [Number(row.id), row]));
    // Every other Launch27 visit belongs to a customer who is not in LeadFlow (owner, 2026-12-16: new bookings by them).
    const others = buildOthersPicture(entries, { start: dates[0], end: dates[dates.length - 1] },
      (booking, date) => watchedBookingOf(booking, date, registry, isRealId(booking.id) ? bound.get(booking.id) ?? null : null) !== null);
    return { picture: { ...picture, visits: Object.fromEntries(Object.entries(picture.visits).filter(([, visit]) => live.has(visit.bookingId))) }, live, entries, others };
  };
  const previousOthers = await loadOthersPicture(db);

  let current: Launch27Picture, live: Awaited<ReturnType<typeof take>>["live"];
  let entries: Launch27MigrationEntry[] = [], othersCurrent: OthersPicture;
  let changes: Launch27Change[] = [];
  try {
    if (scope === "near") {
      // The next 14 days fresh from Launch27; later days as last seen.
      const near = await take(nearDates);
      const nearEnd = nearDates[nearDates.length - 1];
      const later = Object.fromEntries(Object.entries(previous!.visits).filter(([, visit]) => visit.date > nearEnd));
      current = { ...near.picture, start: today, end: previous!.end > nearEnd ? previous!.end : nearEnd, visits: { ...later, ...near.picture.visits } };
      live = near.live;
      entries = near.entries;
      // Customers not in LeadFlow: the same way (next 14 days fresh, later days as last seen).
      const othersLater = previousOthers ? Object.fromEntries(Object.entries(previousOthers.visits).filter(([, value]) => otherOf(value).date > nearEnd)) : {};
      const othersEnd = previousOthers && previousOthers.end > nearEnd ? previousOthers.end : nearEnd;
      othersCurrent = { ...near.others, start: today, end: othersEnd, visits: { ...othersLater, ...near.others.visits } };
      changes = launch27Changes(previous!, current, today);
      // Something changed: read all 90 days before deciding, so a cleaning moved to or from a later day is one move.
      if (changes.length) scope = "full";
    }
    if (scope === "full") {
      const full = await take(allDates);
      current = full.picture;
      live = full.live;
      entries = full.entries;
      othersCurrent = full.others;
      changes = previous ? launch27Changes(previous, current, today) : [];
    }
  } catch (error) {
    summary.error = `Launch27 could not be read, so nothing was checked: ${(error as Error).message}`.slice(0, 400);
    return finish();
  }
  summary.start = current!.start;
  summary.end = current!.end;
  summary.visitsWatched = Object.keys(current!.visits).length;
  summary.customersWatched = new Set(Object.values(current!.visits).map(visit => visit.bookingId)).size;
  summary.othersWatched = Object.keys(othersCurrent!.visits).length;
  summary.newBookingsSeen = 0;
  summary.newBookingCards = 0;
  // The first picture of customers not in LeadFlow only records what Launch27 shows (no cards for bookings made before).
  if (!previousOthers) summary.othersFirstPicture = true;

  if (!previous) {
    summary.firstPicture = true;
    await savePicture(db, current!);
    await saveOthersPicture(db, othersCurrent!);
    return finish();
  }

  summary.changesSeen = changes.length;
  if (changes.length) {
    const changedBookings = Array.from(new Set(changes.map(change => change.bookingId)));
    const visitRows = await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime,
      bookingStatus: leadflowJobs.bookingStatus, launch27BookingId: leadflowJobs.launch27BookingId })
      .from(leadflowJobs).where(and(inArray(leadflowJobs.bookingId, changedBookings), gte(leadflowJobs.jobDate, today)));
    const visitsOf = (bookingId: number): LeadflowVisit[] => visitRows
      .filter(row => row.bookingId === bookingId && ACTIVE_VISIT.includes(String(row.bookingStatus ?? "").trim().toLowerCase()))
      .map(row => ({ id: row.id, date: row.jobDate, time: operationalBookingLocalTime(row.serviceDateTime ?? null, TIME_ZONE), launch27BookingId: row.launch27BookingId }));
    // Who the customer is comes from LeadFlow's own booking, also when the whole schedule is gone from Launch27 (owner,
    // 2026-12-16: such cards said "A migrated customer" and had no task, because only bookings still in Launch27 were looked up).
    const named = new Map((await db.select({ id: bookings.id, customerName: bookings.customerName, publicBookingNumber: bookings.publicBookingNumber,
      customerPhone: bookings.customerPhone }).from(bookings).where(inArray(bookings.id, changedBookings))).map(row => [Number(row.id), row]));
    for (const change of changes) {
      const visits = visitsOf(change.bookingId);
      if (alreadyInLeadFlow(change, visits)) { summary.alreadyInLeadFlow++; continue; }
      const booking = live!.get(change.bookingId) ?? named.get(change.bookingId);
      if (await createChangeCard(db, change, booking ? { customerName: booking.customerName, publicBookingNumber: booking.publicBookingNumber, customerPhone: booking.customerPhone ?? null } : null,
        leadflowVisitFor(change, visits), deps.now())) summary.cardsCreated++;
    }
  }
  // New Launch27 bookings by customers not in LeadFlow (owner, 2026-12-16): one card per customer.
  if (previousOthers) {
    const fresh = newLaunch27Bookings(previousOthers, othersCurrent!, today);
    summary.newBookingsSeen = fresh.length;
    const byId = new Map<number, { date: string; booking: Launch27Booking }>();
    for (const entry of entries) if (isRealId(entry.booking?.id) && !byId.has(entry.booking.id)) byId.set(entry.booking.id, entry);
    for (const group of fresh) {
      const first = byId.get(group.ids[0]);
      if (!first) continue;
      const knownBefore = Object.values(previousOthers.visits).some(value => otherOf(value).phone === group.phone);
      const newCustomer = !knownBefore && !await phoneKnownToLeadFlow(db, first.booking.phone, group.ids);
      if (await createNewBookingCard(db, first.booking, { date: first.date, time: timeOf(first.booking) }, group.ids, newCustomer, deps.now())) {
        summary.cardsCreated++;
        summary.newBookingCards++;
      }
    }
  }
  await savePicture(db, current!);
  await saveOthersPicture(db, othersCurrent!);
  if (summary.cardsCreated) deps.broadcast();
  return finish();
}

/** Has LeadFlow seen this phone number before: a LeadFlow booking, or a Launch27 visit other than these new ones? Read only. */
async function phoneKnownToLeadFlow(db: Db, rawPhone: string, newIds: number[]): Promise<boolean> {
  const key = launch27PhoneKey(rawPhone);
  if (!key) return false;
  const forms = Array.from(new Set([rawPhone, normalizePhone(rawPhone), `+1${key}`, key].filter((form): form is string => Boolean(form))));
  const [booking] = await db.select({ id: bookings.id }).from(bookings).where(inArray(bookings.customerPhone, forms)).limit(1);
  if (booking) return true;
  const visits = await db.select({ launch27BookingId: leadflowJobs.launch27BookingId }).from(leadflowJobs).where(inArray(leadflowJobs.customerPhone, forms)).limit(50);
  return visits.some(visit => visit.launch27BookingId === null || !newIds.includes(visit.launch27BookingId));
}

/** One Command Chat card (plus a staff task) per new Launch27 booking; the same booking never twice. Nothing is sent. */
async function createNewBookingCard(db: Db, booking: Launch27Booking, at: VisitAt, ids: number[], newCustomer: boolean, now: number): Promise<boolean> {
  const dedupKey = `l27new:${ids[0]}`;
  const [existing] = await db.select({ id: opsChatMessages.id }).from(opsChatMessages).where(eq(opsChatMessages.activeDedupKey, dedupKey)).limit(1);
  if (existing) return false;
  const customerName = launch27CustomerName(booking);
  const meta: Launch27ChangeCardMeta = {
    version: 1, kind: "new_booking", bookingId: 0, publicBookingNumber: "", customerName, launch27Key: String(ids[0]),
    from: null, to: at, leadflowJobId: null, detectedAt: now, launch27BookingIds: ids, newCustomer,
  };
  const text = newBookingCardText(booking, at, ids.length - 1, newCustomer);
  let cardId: number;
  try {
    const inserted = await db.insert(opsChatMessages).values({
      channel: "command", authorName: "LeadFlow", authorRole: "system", quickAction: LAUNCH27_CHANGE_CARD_ACTION,
      body: text, metadata: JSON.stringify(meta), cardStatus: "active", activeDedupKey: dedupKey, lastActivityAt: now,
    });
    cardId = Number((inserted as any)?.[0]?.insertId ?? (inserted as any)?.insertId);
  } catch (error) {
    if (/duplicate/i.test(String((error as Error)?.message ?? ""))) return false;
    throw error;
  }
  if (Number.isSafeInteger(cardId) && cardId > 0) {
    try {
      const taskId = await createChangeTask(db, cardId, `l27new-task:${ids[0]}`, customerName, booking.phone || null, text, now, "new_booking");
      if (taskId) await db.update(opsChatMessages).set({ metadata: JSON.stringify({ ...meta, taskId }) }).where(eq(opsChatMessages.id, cardId));
    } catch (error) {
      console.warn(`[Launch27ChangeWatch] new booking card #${cardId}: the task could not be made: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  return true;
}

/** One Command Chat card per Launch27 change (the same change never twice), plus a staff task. Returns false when the card already exists. */
async function createChangeCard(db: Db, change: Launch27Change, booking: { customerName: string; publicBookingNumber: string; customerPhone: string | null } | null,
  leadflowVisit: LeadflowVisit | null, now: number): Promise<boolean> {
  const customerName = booking?.customerName ?? "";
  const at = change.kind === "moved" ? `${change.from.date}${change.from.time ?? ""}>${change.to.date}${change.to.time ?? ""}` : `${change.at.date}${change.at.time ?? ""}`;
  const dedupKey = `l27chg:${change.kind}:${change.bookingId}:${at}`.slice(0, 128);
  const meta: Launch27ChangeCardMeta = {
    version: 1, kind: change.kind, bookingId: change.bookingId, publicBookingNumber: booking?.publicBookingNumber ?? "", customerName, launch27Key: change.launch27Key,
    from: change.kind === "moved" ? change.from : change.kind === "cancelled" ? change.at : null,
    to: change.kind === "moved" ? change.to : change.kind === "added" ? change.at : null,
    leadflowJobId: leadflowVisit?.id ?? null, detectedAt: now,
  };
  const [existing] = await db.select({ id: opsChatMessages.id }).from(opsChatMessages).where(eq(opsChatMessages.activeDedupKey, dedupKey)).limit(1);
  if (existing) return false;
  const text = changeCardText(change, customerName, leadflowVisit);
  let cardId: number;
  try {
    const inserted = await db.insert(opsChatMessages).values({
      channel: "command", authorName: "LeadFlow", authorRole: "system", quickAction: LAUNCH27_CHANGE_CARD_ACTION,
      body: text, metadata: JSON.stringify(meta), cardStatus: "active", activeDedupKey: dedupKey, lastActivityAt: now,
    });
    cardId = Number((inserted as any)?.[0]?.insertId ?? (inserted as any)?.insertId);
  } catch (error) {
    if (/duplicate/i.test(String((error as Error)?.message ?? ""))) return false;
    throw error;
  }
  // The task (owner, 2026-12-15) so the change isn't missed. A task that can't be made leaves the card as it is.
  if (Number.isSafeInteger(cardId) && cardId > 0) {
    try {
      const taskId = await createChangeTask(db, cardId, `l27chg-task:${change.kind}:${change.bookingId}:${at}`.slice(0, 128), customerName, booking?.customerPhone ?? null, text, now);
      if (taskId) await db.update(opsChatMessages).set({ metadata: JSON.stringify({ ...meta, taskId }) }).where(eq(opsChatMessages.id, cardId));
    } catch (error) {
      console.warn(`[Launch27ChangeWatch] card #${cardId}: the task could not be made: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  return true;
}

/** Name and booking number for Launch27 change cards (read only; owner, 2026-12-16). */
export async function launch27ChangeCardBookings(db: Db, bookingIds: number[]): Promise<Array<{ bookingId: number; customerName: string; publicBookingNumber: string }>> {
  const ids = Array.from(new Set(bookingIds.filter(id => Number.isSafeInteger(id) && id > 0))).slice(0, 100);
  if (!ids.length) return [];
  const rows = await db.select({ id: bookings.id, customerName: bookings.customerName, publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(inArray(bookings.id, ids));
  return rows.map(row => ({ bookingId: Number(row.id), customerName: String(row.customerName ?? ""), publicBookingNumber: String(row.publicBookingNumber ?? "") }));
}

export const LAUNCH27_CHANGE_TASK_REPLY = "Nothing was sent to the customer: this change was made in Launch27.";
export const launch27ChangeTaskTitle = (customerName: string) => `Changed in Launch27: ${customerName.trim() || "a migrated customer"}`;
export const launch27ChangeTaskItem = (cardText: string) => `${cardText} Use the Changed in Launch27 card in Command Chat to update LeadFlow.`;
export const launch27NewBookingTaskTitle = (customerName: string) => `New booking in Launch27: ${customerName.trim() || "a customer"}`;
export const launch27NewBookingTaskItem = (cardText: string) => `${cardText} See the New booking in Launch27 card in Command Chat.`;
const rowsOf = (result: unknown): Record<string, any>[] => ((result as any)?.[0] ?? []) as Record<string, any>[];

/**
 * A staff task (the same kind as Instinct's tasks) for a Launch27 change card. Only for a customer with a LeadFlow text
 * conversation (tasks belong to one); otherwise the card alone. The same change never makes a second task. Nothing is sent.
 */
async function createChangeTask(db: Db, cardId: number, dedupKey: string, customerName: string, customerPhone: string | null, cardText: string, now: number,
  kind: "change" | "new_booking" = "change"): Promise<number | null> {
  const phone = normalizePhone(customerPhone);
  if (!phone) return null;
  const [session] = rowsOf(await db.execute(sql`SELECT id, leadName FROM conversation_sessions WHERE leadPhone = ${phone} ORDER BY createdAt DESC, id DESC LIMIT 1`));
  const sessionId = Number(session?.id);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return null;
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const { CS_LINE_NUMBER } = await import("./instinct/etaRequest");
  const { ENV } = await import("./_core/env");
  const persistence = createClaudeCustomerTaskPersistence();
  const name = customerName.trim() || (typeof session.leadName === "string" && session.leadName.trim()) || null;
  try {
    const id = await db.transaction(async tx => {
      if (rowsOf(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${dedupKey} FOR UPDATE`)).length) return null;
      const taskId = await persistence.createTask(tx as never, {
        sessionId, customerName: name, customerPhone: phone, sourceMessageId: `${LAUNCH27_CHANGE_TASK_SOURCE_PREFIX}${cardId}`, sourceText: cardText,
        receivedAt: now, receivingPhoneNumberId: ENV.openPhoneCsNumberId || "launch27-change", receivingPhoneNumber: CS_LINE_NUMBER,
      }, { replyText: LAUNCH27_CHANGE_TASK_REPLY, task: kind === "new_booking"
        ? { title: launch27NewBookingTaskTitle(name ?? ""), items: [{ title: launch27NewBookingTaskItem(cardText), evidenceQuote: cardText }] }
        : { title: launch27ChangeTaskTitle(name ?? ""), items: [{ title: launch27ChangeTaskItem(cardText), evidenceQuote: cardText }] } }, dedupKey);
      if (taskId === null) throw new Error("LAUNCH27_CHANGE_TASK_NOT_CREATED");
      const task = persistence.parseTask(await persistence.taskRow(tx as never, taskId));
      await persistence.saveTask(tx as never, { ...task, reply: { text: LAUNCH27_CHANGE_TASK_REPLY, status: "suppressed", providerMessageId: null } } as never);
      return taskId;
    });
    if (id !== null) {
      console.log(`[Launch27ChangeWatch] task #${id} made with card #${cardId} (session ${sessionId}).`);
      try { (await import("./sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ }
    }
    return id;
  } catch (error) {
    const value = error as { code?: string; cause?: { code?: string } };
    if ((value?.code ?? value?.cause?.code) === "ER_DUP_ENTRY") return null;
    throw error;
  }
}

/** Closes a card's task after staff used one of the card's buttons: done by that staff member, with what they did. */
async function completeChangeTask(db: Db, taskId: number, actor: { id: string; name: string }, note: string, now: number): Promise<boolean> {
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const persistence = createClaudeCustomerTaskPersistence();
  const done = await db.transaction(async tx => {
    const task = persistence.parseTask(await persistence.taskRow(tx as never, taskId));
    if (task.status === "done" || !task.sourceMessageId.startsWith(LAUNCH27_CHANGE_TASK_SOURCE_PREFIX)) return false;
    // The staff member who used the card button closes the task (taking it over, as the task screen's Take over does).
    if (!task.owner || task.owner.id !== actor.id) {
      const previous = task.owner;
      task.owner = actor; task.status = "claimed"; task.claimedAt = now;
      task.activity.push({ action: "claimed", actor, at: now, note: previous ? `Took over from ${previous.name} (${previous.id}).` : null });
    }
    for (const item of task.items) {
      if (item.completedBy) continue;
      item.completedBy = actor; item.completedAt = now;
      task.activity.push({ action: "item_completed", actor, at: now, note: item.id });
    }
    task.status = "done"; task.completedAt = now; task.completedBy = actor; task.completionNote = note;
    task.activity.push({ action: "completed", actor, at: now, note });
    await persistence.saveTask(tx as never, task);
    return true;
  });
  if (done) { try { (await import("./sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ } }
  return done;
}

/** "seen" (owner, 2026-12-16): staff saw a new Launch27 booking card ("Got it"). */
export type Launch27ChangeOutcome = "moved" | "cancelled" | "kept" | "seen";
const RESOLUTION_NOTE: Record<Launch27ChangeOutcome, string> = { moved: "LeadFlow visit moved", cancelled: "LeadFlow visit cancelled", kept: "Kept LeadFlow as is", seen: "Seen" };

/** Marks a card done after staff used one of its buttons (the change itself is made by the existing Booking CRM action),
 * and closes its task. A task that can't be closed is left for staff (the card is still marked done). */
export async function resolveLaunch27ChangeCard(db: Db, messageId: number, outcome: Launch27ChangeOutcome, by: string, now = Date.now(),
  actor: { id: string; name: string } | null = null): Promise<Launch27ChangeCardMeta> {
  const [row] = await db.select({ id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(eq(opsChatMessages.id, messageId)).limit(1);
  if (!row || row.quickAction !== LAUNCH27_CHANGE_CARD_ACTION) throw new Error("That Launch27 change card was not found.");
  let meta: Launch27ChangeCardMeta;
  try { meta = JSON.parse(row.metadata ?? "") as Launch27ChangeCardMeta; } catch { throw new Error("That Launch27 change card can't be read."); }
  const resolved: Launch27ChangeCardMeta = { ...meta, resolution: meta.resolution ?? { outcome, by, at: now } };
  await db.update(opsChatMessages).set({ metadata: JSON.stringify(resolved), cardStatus: "resolved", activeDedupKey: null, lastActivityAt: now }).where(eq(opsChatMessages.id, messageId));
  if (meta.taskId && actor?.id && actor.name) {
    try { await completeChangeTask(db, meta.taskId, actor, `${RESOLUTION_NOTE[resolved.resolution!.outcome]} by ${actor.name} (${meta.kind === "new_booking" ? "New booking in Launch27" : "Changed in Launch27"} card).`, now); }
    catch (error) { console.warn(`[Launch27ChangeWatch] card #${messageId}: task #${meta.taskId} could not be closed: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
  }
  return resolved;
}
