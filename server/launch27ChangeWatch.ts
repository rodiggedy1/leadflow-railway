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
 * - Any Launch27 date that can't be read fails the whole check: the previous picture is kept and nothing is raised.
 *
 * It never changes a visit, never writes to Launch27 and never sends anything. The card's buttons use the existing
 * Booking CRM actions (move this visit, cancel this visit), clicked by staff.
 */
import { and, eq, gte, inArray, like } from "drizzle-orm";
import { appSettings, bookings, leadflowJobs, opsChatMessages } from "../drizzle/schema";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import type { getDb } from "./db";
import type { Launch27Booking } from "./launch27";
import { launch27AddressKey, launch27PhoneKey, launch27ServiceKey, loadMigratedLaunch27Registry, migratedScheduleOf, type MigratedLaunch27Registry } from "./launch27MigrationRegistry";
import { launch27MigrationReader, readLaunch27MigrationWindow, type Launch27MigrationEntry, type Launch27MigrationReader } from "./launch27MigrationService";
import { getConsecutiveBusinessDates, getEasternBusinessDate } from "./leadflowJobsService";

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
  version: 1; kind: Launch27Change["kind"]; bookingId: number; publicBookingNumber: string; customerName: string; launch27Key: string;
  from: VisitAt | null; to: VisitAt | null; leadflowJobId: number | null; detectedAt: number;
  resolution?: { outcome: "moved" | "cancelled" | "kept"; by: string; at: number };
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

export async function loadPicture(db: Db): Promise<Launch27Picture | null> {
  const rows = await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings).where(like(appSettings.key, `${LAUNCH27_CHANGE_WATCH_PICTURE_SETTING}.%`));
  if (!rows.length) return null;
  const parts = rows.map(row => ({ index: Number(row.key.slice(LAUNCH27_CHANGE_WATCH_PICTURE_SETTING.length + 1)), value: row.value }))
    .filter(part => Number.isInteger(part.index) && part.index >= 0).sort((a, b) => a.index - b.index);
  if (!parts.length || parts.some((part, index) => part.index !== index)) return null;
  try {
    const picture = JSON.parse(parts.map(part => part.value).join("")) as Launch27Picture;
    return picture?.v === 1 && picture.visits && typeof picture.start === "string" ? picture : null;
  } catch { return null; }
}

export async function savePicture(db: Db, picture: Launch27Picture): Promise<void> {
  const json = JSON.stringify(picture);
  const parts: string[] = [];
  for (let index = 0; index < json.length; index += PICTURE_PART_CHARS) parts.push(json.slice(index, index + PICTURE_PART_CHARS));
  if (!parts.length) parts.push("");
  await db.transaction(async tx => {
    await tx.delete(appSettings).where(like(appSettings.key, `${LAUNCH27_CHANGE_WATCH_PICTURE_SETTING}.%`));
    for (let index = 0; index < parts.length; index++) {
      const value = parts[index];
      await tx.insert(appSettings).values({ key: `${LAUNCH27_CHANGE_WATCH_PICTURE_SETTING}.${index}`, value, label: `Launch27 changes: saved picture (part ${index + 1})`,
        description: "Written by LeadFlow: what Launch27 showed at the last check.", fieldType: "text" });
    }
  });
}

export async function forgetPicture(db: Db): Promise<void> {
  await db.delete(appSettings).where(like(appSettings.key, `${LAUNCH27_CHANGE_WATCH_PICTURE_SETTING}.%`));
}

/** Switch (off by default). Switching off forgets the picture, so switching on again starts from a fresh one. */
export async function setLaunch27ChangeWatch(db: Db, enabled: boolean): Promise<void> {
  await saveSetting(db, LAUNCH27_CHANGE_WATCH_SETTING, enabled ? "true" : "false", "Launch27 changes by migrated customers");
  if (!enabled) await forgetPicture(db);
}

export type Launch27ChangeWatchRun = {
  at: number; by: string; scope: Launch27ChangeWatchScope; start: string; end: string; firstPicture: boolean; visitsWatched: number; customersWatched: number;
  changesSeen: number; alreadyInLeadFlow: number; cardsCreated: number; error: string | null;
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
    const rows = bookingIds.length ? await db.select({ id: bookings.id, status: bookings.status, customerName: bookings.customerName, publicBookingNumber: bookings.publicBookingNumber })
      .from(bookings).where(inArray(bookings.id, bookingIds)) : [];
    const live = new Map(rows.filter(row => !ENDED_BOOKING.includes(String(row.status ?? "").trim().toLowerCase())).map(row => [Number(row.id), row]));
    return { picture: { ...picture, visits: Object.fromEntries(Object.entries(picture.visits).filter(([, visit]) => live.has(visit.bookingId))) }, live };
  };

  let current: Launch27Picture, live: Awaited<ReturnType<typeof take>>["live"];
  let changes: Launch27Change[] = [];
  try {
    if (scope === "near") {
      // The next 14 days fresh from Launch27; later days as last seen.
      const near = await take(nearDates);
      const nearEnd = nearDates[nearDates.length - 1];
      const later = Object.fromEntries(Object.entries(previous!.visits).filter(([, visit]) => visit.date > nearEnd));
      current = { ...near.picture, start: today, end: previous!.end > nearEnd ? previous!.end : nearEnd, visits: { ...later, ...near.picture.visits } };
      live = near.live;
      changes = launch27Changes(previous!, current, today);
      // Something changed: read all 90 days before deciding, so a cleaning moved to or from a later day is one move.
      if (changes.length) scope = "full";
    }
    if (scope === "full") {
      const full = await take(allDates);
      current = full.picture;
      live = full.live;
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

  if (!previous) {
    summary.firstPicture = true;
    await savePicture(db, current!);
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
    for (const change of changes) {
      const visits = visitsOf(change.bookingId);
      if (alreadyInLeadFlow(change, visits)) { summary.alreadyInLeadFlow++; continue; }
      const booking = live!.get(change.bookingId);
      if (await createChangeCard(db, change, booking ? { customerName: booking.customerName, publicBookingNumber: booking.publicBookingNumber } : null,
        leadflowVisitFor(change, visits), deps.now())) summary.cardsCreated++;
    }
  }
  await savePicture(db, current!);
  if (summary.cardsCreated) deps.broadcast();
  return finish();
}

/** One Command Chat card per Launch27 change (the same change never twice). Returns false when it already exists. */
async function createChangeCard(db: Db, change: Launch27Change, booking: { customerName: string; publicBookingNumber: string } | null,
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
  try {
    await db.insert(opsChatMessages).values({
      channel: "command", authorName: "LeadFlow", authorRole: "system", quickAction: LAUNCH27_CHANGE_CARD_ACTION,
      body: changeCardText(change, customerName, leadflowVisit), metadata: JSON.stringify(meta), cardStatus: "active", activeDedupKey: dedupKey, lastActivityAt: now,
    });
    return true;
  } catch (error) {
    if (/duplicate/i.test(String((error as Error)?.message ?? ""))) return false;
    throw error;
  }
}

/** Marks a card done after staff used one of its buttons (the change itself is made by the existing Booking CRM action). */
export async function resolveLaunch27ChangeCard(db: Db, messageId: number, outcome: "moved" | "cancelled" | "kept", by: string, now = Date.now()): Promise<Launch27ChangeCardMeta> {
  const [row] = await db.select({ id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(eq(opsChatMessages.id, messageId)).limit(1);
  if (!row || row.quickAction !== LAUNCH27_CHANGE_CARD_ACTION) throw new Error("That Launch27 change card was not found.");
  let meta: Launch27ChangeCardMeta;
  try { meta = JSON.parse(row.metadata ?? "") as Launch27ChangeCardMeta; } catch { throw new Error("That Launch27 change card can't be read."); }
  const resolved: Launch27ChangeCardMeta = { ...meta, resolution: meta.resolution ?? { outcome, by, at: now } };
  await db.update(opsChatMessages).set({ metadata: JSON.stringify(resolved), cardStatus: "resolved", activeDedupKey: null, lastActivityAt: now }).where(eq(opsChatMessages.id, messageId));
  return resolved;
}
