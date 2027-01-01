/**
 * Money Desk cohorts (owner-approved 2026-12-28, "Approved", after the "Cohort studio" demo): the Money Desk board is a
 * studio of cohorts you can text the same day. A cohort is a rule, not a list: each morning everyone who fits the rule is
 * on it, and anyone who wasn't yesterday is tagged "new today".
 *
 *   Hot quotes          a price 1–3 days ago, not booked        (from the "Quoted, not booked" list)
 *   Cooling quotes      a price 4–14 days ago, not booked
 *   Regulars, 1 late    regulars one usual visit overdue        (from "Regulars who stopped")
 *   Regulars gone quiet regulars two or more visits overdue
 *   One-time → regular  one-time or deep clean in the last 30 days, nothing booked since
 *
 * Each cohort has one text ({name} and {price} filled in per person) and fine-tune choices (area, skip anyone texted this
 * week, a minimum price, only new today, people taken off or put back). Staff change them on the board, or by telling
 * Rafael in the board chat. A cohort is sent only when a person presses Send, or tells Rafael to send it: it goes out as a
 * group text (../groupTexts: one text a second, each person once, replies on the card). Opted-out people are never on a
 * cohort, and nobody gets two cohort texts on the same day.
 *
 * Stored state is one app_settings row ("moneyDeskCohorts": today's choices, who was on each cohort yesterday and today,
 * and who was texted in the last 8 days). No schema change. The people themselves are read from LeadFlow's records with
 * the Money Desk's own readers and kept in memory for an hour.
 */
import { eq, sql } from "drizzle-orm";
import { appSettings, opsChatMessages } from "../../drizzle/schema";
import { easternDate } from "../maya/paymentsCheck";
import {
  money, oneTimeCard, quotedCard, readOneTimeFacts, readQuotedFacts, readRegularFacts, readTextedMarks, regularsCard, visitsLate, yearlyCents,
  OFFER_VISITS_A_YEAR, type OneTimeFact, type QuotedFact, type RegularFact, type TextedMarks,
} from "./moneyDesk";
import { samePhone10 } from "../leads/phone10";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same as moneyDesk.ts
type Db = any;

export const COHORT_SETTING = "moneyDeskCohorts";
export const COHORT_BOARD = "money-desk";
export const COHORT_KEYS = ["hot", "cooling", "late", "quiet", "one_time"] as const;
export type CohortKey = typeof COHORT_KEYS[number];
/** People kept on one cohort (a group text goes to 300 at most). */
export const COHORT_MAX_PEOPLE = 300;
/** "Skip anyone texted this week". */
export const TEXTED_RECENTLY_DAYS = 7;
export const COHORT_TEXT_MAX = 480;
const PEOPLE_CACHE_MS = 60 * 60 * 1000;
const MAX_STORED_CHARS = 60_000;
const DAY = 24 * 60 * 60 * 1000;

export const COHORT_INFO: Record<CohortKey, { name: string; rule: string; text: string }> = {
  hot: { name: "Hot quotes", rule: "Got a price 1–3 days ago, didn't book",
    text: "Hi {name}! It's Rafael from Maids in Black. Still want that cleaning? I can hold a spot this week at your {price} price. Reply YES and I'll book it." },
  cooling: { name: "Cooling quotes", rule: "Got a price 4–14 days ago, didn't book",
    text: "Hi {name}, Rafael from Maids in Black. Your {price} quote is still good. Want me to find you a time? Just reply YES." },
  late: { name: "Regulars, 1 visit late", rule: "Book regularly, now one usual visit overdue",
    text: "Hi {name}! It's Rafael at Maids in Black. We miss your place! Want your usual cleaning this week? Reply YES and I'll set it up." },
  quiet: { name: "Regulars gone quiet", rule: "Two or more usual visits overdue",
    text: "Hi {name}, it's Rafael from Maids in Black. It's been a while! Want us back for a cleaning soon? Reply YES and I'll find you a time." },
  one_time: { name: "One-time → regular", rule: "One-time or deep clean in the last 30 days, nothing booked since",
    text: "Hi {name}! Rafael from Maids in Black. Want to keep your place this clean? Every 2 weeks is {price} a visit. Reply YES and I'll set it up." },
};

export type CohortPerson = {
  /** Last 10 digits. */
  phone: string; name: string; detail: string;
  /** What {price} becomes: the quote, the usual visit price, or the every-2-weeks price. */
  priceCents: number | null;
  /** What the person is worth: the quote, or a year of visits. */
  worthCents: number | null; worthLabel: string | null;
  city: string | null; state: string | null;
};
export type CohortPeople = Record<CohortKey, CohortPerson[]>;

export type CohortSend = { groupTextId: number; atMs: number; by: string; people: number };
export type CohortChoices = {
  state: string | null; skipTexted: boolean; minCents: number | null; onlyNew: boolean;
  removed: string[]; added: string[];
  /** null: the cohort's own text. */
  text: string | null; textBy: string | null;
  sends: CohortSend[];
};
export type CohortStore = {
  version: 1; day: string;
  /** False on the very first day (nobody is "new" then). */
  hadYesterday: boolean;
  previous: Partial<Record<CohortKey, string[]>>;
  members: Partial<Record<CohortKey, string[]>>;
  choices: Partial<Record<CohortKey, CohortChoices>>;
  /** Phone → when a cohort text went to them (last 8 days). */
  sent: Record<string, number>;
};

export const DEFAULT_CHOICES: CohortChoices = { state: null, skipTexted: true, minCents: null, onlyNew: false, removed: [], added: [], text: null, textBy: null, sends: [] };

// ─── Small helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

const phone10 = (value: unknown): string | null => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  return digits.length >= 10 ? digits.slice(-10) : null;
};
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const value = result as { rows?: unknown } | unknown[];
  if (Array.isArray(value) && Array.isArray(value[0])) return value[0] as Array<Record<string, any>>;
  if (Array.isArray(value)) return value as Array<Record<string, any>>;
  return Array.isArray((value as { rows?: unknown })?.rows) ? (value as { rows: Array<Record<string, any>> }).rows : [];
};
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T12:00:00Z`) / DAY);
const shortDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const peopleCount = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;
export const isCohortKey = (value: unknown): value is CohortKey => typeof value === "string" && (COHORT_KEYS as readonly string[]).includes(value);
export const usesPrice = (text: string) => /\{\s*price\s*\}/i.test(text);

// ─── Area ("Only DC") ───────────────────────────────────────────────────────────────────────────────────────────────

const STATE_WORDS: Array<[RegExp, string]> = [[/\b(?:D\.?C\.?|District of Columbia)\b/i, "DC"], [/\b(?:MD|Maryland)\b/i, "MD"], [/\b(?:VA|Virginia)\b/i, "VA"]];
export function stateFromZip(zip: string): string | null {
  const prefix = Number(zip.slice(0, 3));
  if (prefix >= 200 && prefix <= 205) return "DC";
  if (prefix >= 206 && prefix <= 219) return "MD";
  if (prefix >= 220 && prefix <= 246) return "VA";
  return null;
}
/** "1407 Jefferson Rd, Fort Washington, MD 20744" → { city: "Fort Washington", state: "MD" }. Unknown parts are null. */
export function areaOf(address: unknown): { city: string | null; state: string | null } {
  const text = typeof address === "string" ? address.replace(/\s+/g, " ").trim() : "";
  if (!text) return { city: null, state: null };
  const zip = Array.from(text.matchAll(/\b(\d{5})(?:-\d{4})?\b/g)).at(-1)?.[1] ?? null;
  const parts = text.split(",").map(part => part.trim()).filter(Boolean);
  let state: string | null = null, at = -1;
  for (let index = parts.length - 1; index >= 0 && at < 0; index -= 1) {
    for (const [pattern, code] of STATE_WORDS) if (pattern.test(parts[index]!) && (index > 0 || parts.length === 1)) { state = code; at = index; break; }
  }
  state = state ?? (zip ? stateFromZip(zip) : null);
  if (at < 0 && zip) at = parts.findIndex(part => part.includes(zip));
  let city: string | null = null;
  if (at >= 0) {
    const own = parts[at]!.replace(/\b\d{5}(?:-\d{4})?\b/g, "").replace(/\b(?:D\.?C\.?|District of Columbia|MD|Maryland|VA|Virginia|USA|US)\b\.?/gi, "").replace(/[.,]/g, " ").trim();
    const before = at > 0 ? parts[at - 1]! : "";
    const pick = own && !/\d/.test(own) ? own : before && !/\d/.test(before) ? before : "";
    city = pick && pick.length <= 30 ? pick.replace(/\s+/g, " ") : null;
  }
  if (state === "DC" && (!city || /^washington$/i.test(city))) city = "DC";
  return { city, state };
}

// ─── Building the cohorts (reads only) ──────────────────────────────────────────────────────────────────────────────

type Areas = Map<string, { city: string | null; state: string | null }>;

/** Splits the Money Desk facts into the five cohorts, in each list's own order (biggest quote first, most overdue
 * first, most recent cleaning first). Opted-out phones are left out. Pure. */
export function splitCohorts(input: { quoted: QuotedFact[]; regulars: RegularFact[]; oneTime: OneTimeFact[]; nowMs: number; areas?: Areas; optedOut?: Set<string> }): CohortPeople {
  const { nowMs, areas = new Map(), optedOut = new Set() } = input;
  const today = dayNumber(easternDate(nowMs));
  const area = (phone: string) => areas.get(phone) ?? { city: null, state: null };
  const out: CohortPeople = { hot: [], cooling: [], late: [], quiet: [], one_time: [] };
  const quotedBy = new Map(input.quoted.map(fact => [fact.phone, fact]));
  for (const row of quotedCard(input.quoted, nowMs).rows) {
    const fact = quotedBy.get(row.phone);
    if (!fact || optedOut.has(row.phone)) continue;
    const daysAgo = today - dayNumber(easternDate(fact.quotedAtMs));
    const key: CohortKey | null = daysAgo >= 1 && daysAgo <= 3 ? "hot" : daysAgo >= 4 && daysAgo <= 14 ? "cooling" : null;
    if (!key) continue;
    out[key].push({ phone: row.phone, name: row.name, priceCents: fact.amountCents, worthCents: fact.amountCents, worthLabel: fact.amountCents ? "quote" : null,
      detail: [fact.amountCents ? `Priced ${money(fact.amountCents)}` : "Priced", `${plural(daysAgo, "day")} ago`, fact.service].filter(Boolean).join(" · "), ...area(row.phone) });
  }
  const regularBy = new Map(input.regulars.map(fact => [fact.phone, fact]));
  for (const row of regularsCard(input.regulars).rows) {
    const fact = regularBy.get(row.phone);
    // Someone with their next visit already booked isn't texted.
    if (!fact || fact.nextAppointment || optedOut.has(row.phone)) continue;
    const late = visitsLate(fact);
    const weeks = Math.max(1, Math.round(fact.usualGapDays / 7));
    const yearly = yearlyCents(fact.priceCents, fact.usualGapDays);
    out[late >= 2 ? "quiet" : "late"].push({ phone: row.phone, name: row.name, priceCents: fact.priceCents, worthCents: yearly, worthLabel: yearly ? "a year" : null,
      detail: [weeks === 1 ? "Weekly" : `Every ${weeks} weeks`, `last ${shortDate(fact.lastCleaning)}`, late >= 2 ? `${late} visits late` : null,
        fact.priceCents ? `${money(fact.priceCents)} a visit` : null].filter(Boolean).join(" · "), ...area(row.phone) });
  }
  const oneTimeBy = new Map(input.oneTime.map(fact => [fact.phone, fact]));
  for (const row of oneTimeCard(input.oneTime).rows) {
    const fact = oneTimeBy.get(row.phone);
    if (!fact || optedOut.has(row.phone)) continue;
    out.one_time.push({ phone: row.phone, name: row.name, priceCents: fact.offerCents, worthCents: fact.offerCents ? fact.offerCents * OFFER_VISITS_A_YEAR : null,
      worthLabel: fact.offerCents ? "a year" : null,
      detail: [`${fact.service ?? "One-time"} ${shortDate(fact.jobDate)}`, fact.offerCents ? `every 2 weeks ${money(fact.offerCents)}` : null].filter(Boolean).join(" · "), ...area(row.phone) });
  }
  for (const key of COHORT_KEYS) out[key] = out[key].slice(0, COHORT_MAX_PEOPLE);
  return out;
}

const inList = (phones: string[]) => sql.join(phones.map(phone => sql`${phone}`), sql`, `);

/** Areas and opt-outs for the cohort phones: lead addresses, cleaning addresses, the STOP list. Reads only. */
async function readAreasAndOptOuts(db: Db, leadPhones: string[], customerPhones: string[]): Promise<{ areas: Areas; optedOut: Set<string> }> {
  const areas: Areas = new Map(), optedOut = new Set<string>();
  const stops = rowsOf(await db.execute(sql`SELECT phone FROM sms_opt_outs`));
  for (const row of stops) { const phone = phone10(row.phone); if (phone) optedOut.add(phone); }
  const all = Array.from(new Set([...leadPhones, ...customerPhones]));
  if (all.length) {
    const variants = all.flatMap(phone => [phone, `1${phone}`, `+1${phone}`]);
    const sessions = rowsOf(await db.execute(sql`SELECT leadPhone, address, smsOptOut FROM conversation_sessions WHERE leadPhone IN (${inList(variants)}) AND ${samePhone10(variants)} ORDER BY id`));
    for (const row of sessions) {
      const phone = phone10(row.leadPhone);
      if (!phone) continue;
      if (Number(row.smsOptOut) === 1) optedOut.add(phone);
      const found = areaOf(row.address);
      if (found.state || found.city) areas.set(phone, found);
    }
  }
  if (customerPhones.length) {
    const jobs = rowsOf(await db.execute(sql`SELECT RIGHT(REGEXP_REPLACE(COALESCE(NULLIF(j.customerPhone, ''), b.customerPhone, ''), '[^0-9]', ''), 10) AS phone10,
        j.jobAddress AS address
      FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
      WHERE RIGHT(REGEXP_REPLACE(COALESCE(NULLIF(j.customerPhone, ''), b.customerPhone, ''), '[^0-9]', ''), 10) IN (${inList(customerPhones)})
      ORDER BY j.jobDate, j.id`));
    for (const row of jobs) {
      const phone = phone10(row.phone10);
      const found = areaOf(row.address);
      if (phone && (found.state || found.city)) areas.set(phone, found); // the latest cleaning's address wins
    }
  }
  return { areas, optedOut };
}

/** Builds today's cohorts from LeadFlow's records. A reader that fails leaves its cohorts empty. Reads only. */
export async function buildCohortPeople(db: Db, nowMs: number): Promise<CohortPeople> {
  const safe = async <T>(label: string, read: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await read(); } catch (error) {
      console.error(`[MoneyDesk cohorts] ${label} failed:`, error instanceof Error ? error.message : error);
      return fallback;
    }
  };
  const [quoted, regulars, oneTime] = await Promise.all([
    safe("quoted", () => readQuotedFacts(db, nowMs), [] as QuotedFact[]),
    safe("regulars", () => readRegularFacts(db, nowMs), [] as RegularFact[]),
    safe("one-time", () => readOneTimeFacts(db, nowMs), [] as OneTimeFact[]),
  ]);
  const first = splitCohorts({ quoted, regulars, oneTime, nowMs });
  const extra = await safe("areas", () => readAreasAndOptOuts(db, [...first.hot, ...first.cooling].map(person => person.phone),
    [...first.late, ...first.quiet, ...first.one_time].map(person => person.phone)), { areas: new Map() as Areas, optedOut: new Set<string>() });
  return splitCohorts({ quoted, regulars, oneTime, nowMs, ...extra });
}

// ─── Stored state ───────────────────────────────────────────────────────────────────────────────────────────────────

async function readSetting(db: Db): Promise<string | null> {
  const rows = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, COHORT_SETTING)).limit(1);
  return rows[0]?.value ?? null;
}
async function writeStore(db: Db, store: CohortStore): Promise<void> {
  const value = JSON.stringify(fitStore(store));
  const existing = await db.select({ id: appSettings.id }).from(appSettings).where(eq(appSettings.key, COHORT_SETTING)).limit(1);
  if (existing.length) await db.update(appSettings).set({ value }).where(eq(appSettings.key, COHORT_SETTING));
  else await db.insert(appSettings).values({ key: COHORT_SETTING, value, label: "Money Desk: today's cohorts (internal)",
    description: "The Money Desk cohorts' fine-tuning, texts and who was texted. Not edited by hand.", fieldType: "text" } as any);
}

export function parseStore(value: unknown): CohortStore | null {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : null;
    if (!parsed || parsed.version !== 1 || typeof parsed.day !== "string") return null;
    return { version: 1, day: parsed.day, hadYesterday: Boolean(parsed.hadYesterday), previous: parsed.previous ?? {}, members: parsed.members ?? {},
      choices: parsed.choices ?? {}, sent: parsed.sent && typeof parsed.sent === "object" ? parsed.sent : {} };
  } catch {
    return null;
  }
}

/** Keeps the stored row inside its column: the oldest texted marks go first, then yesterday's lists are shortened. */
export function fitStore(store: CohortStore): CohortStore {
  let fitted: CohortStore = { ...store, sent: { ...store.sent } };
  const size = () => JSON.stringify(fitted).length;
  const sent = Object.entries(fitted.sent).sort((a, b) => a[1] - b[1]);
  while (size() > MAX_STORED_CHARS && sent.length) delete fitted.sent[sent.shift()![0]];
  let keep = COHORT_MAX_PEOPLE;
  while (size() > MAX_STORED_CHARS && keep > 10) {
    keep = Math.floor(keep * 0.75);
    fitted = { ...fitted, previous: Object.fromEntries(Object.entries(store.previous).map(([key, phones]) => [key, (phones ?? []).slice(0, keep)])) };
  }
  return fitted;
}

const membersOf = (people: CohortPeople) => Object.fromEntries(COHORT_KEYS.map(key => [key, people[key].map(person => person.phone)])) as Record<CohortKey, string[]>;

/** Today's stored state for these people: same day → the choices stay; a new day → yesterday's lists move to
 * "previous" (for "new today"), the choices reset, texted marks older than 8 days go. Pure. */
export function rollStore(stored: CohortStore | null, people: CohortPeople, nowMs: number): CohortStore {
  const day = easternDate(nowMs);
  const members = membersOf(people);
  if (stored && stored.day === day) return { ...stored, members };
  const sent = Object.fromEntries(Object.entries(stored?.sent ?? {}).filter(([, atMs]) => typeof atMs === "number" && atMs >= nowMs - 8 * DAY));
  if (!stored) return { version: 1, day, hadYesterday: false, previous: {}, members, choices: {}, sent };
  return { version: 1, day, hadYesterday: true, previous: stored.members, members, choices: {}, sent };
}

let cache: { day: string; builtAtMs: number; people: CohortPeople } | null = null;
/** For tests. */
export function clearCohortCache(): void { cache = null; }

/** Rebuilds today's cohorts and stores them (the 7 AM job, the first opening of the day, and right before a send). */
export async function refreshCohorts(db: Db, nowMs: number, build: (db: Db, nowMs: number) => Promise<CohortPeople> = buildCohortPeople): Promise<{ people: CohortPeople; store: CohortStore }> {
  const people = await build(db, nowMs);
  cache = { day: easternDate(nowMs), builtAtMs: nowMs, people };
  const store = rollStore(parseStore(await readSetting(db)), people, nowMs);
  await writeStore(db, store);
  return { people, store };
}

/** Today's cohorts: the people from memory when built in the last hour, else built now; the stored choices. */
export async function loadCohorts(db: Db, nowMs: number, options: { fresh?: boolean; build?: (db: Db, nowMs: number) => Promise<CohortPeople> } = {}):
  Promise<{ people: CohortPeople; store: CohortStore; texted: TextedMarks }> {
  const day = easternDate(nowMs);
  const stored = parseStore(await readSetting(db));
  const cached = cache && cache.day === day && nowMs - cache.builtAtMs < PEOPLE_CACHE_MS ? cache.people : null;
  const texted = await readTextedMarks(db);
  if (!options.fresh && cached && stored && stored.day === day) return { people: cached, store: stored, texted };
  if (!options.fresh && cached && !stored) { const store = rollStore(null, cached, nowMs); await writeStore(db, store); return { people: cached, store, texted }; }
  const refreshed = await refreshCohorts(db, nowMs, options.build);
  return { ...refreshed, texted };
}

// ─── What the board shows ───────────────────────────────────────────────────────────────────────────────────────────

export type CohortRow = CohortPerson & { isNew: boolean; gets: boolean; why: string | null; putBack: boolean };
export type CohortView = {
  key: CohortKey; name: string; rule: string; text: string; ownText: boolean; textBy: string | null; usesPrice: boolean;
  choices: CohortChoices; rows: CohortRow[]; gets: number; leftOut: number; newCount: number; worthCents: number;
  states: string[]; sends: CohortSend[]; sentPeople: number;
};

/** When each phone was last texted from the Money Desk (cohorts, and the old one-by-one Text buttons). */
export function lastTexted(store: CohortStore, texted: TextedMarks): Map<string, number> {
  const out = new Map<string, number>();
  for (const [phone, atMs] of Object.entries(store.sent)) if (typeof atMs === "number") out.set(phone, Math.max(atMs, out.get(phone) ?? 0));
  for (const [key, mark] of Object.entries(texted)) {
    const phone = key.split(":").at(-1) ?? "";
    if (mark && typeof mark.atMs === "number" && phone) out.set(phone, Math.max(mark.atMs, out.get(phone) ?? 0));
  }
  return out;
}

/** One cohort as the board shows it: everyone on it, who gets the text and why the others don't. Pure. */
export function cohortView(key: CohortKey, people: CohortPeople, store: CohortStore, texted: TextedMarks, nowMs: number): CohortView {
  const choices: CohortChoices = { ...DEFAULT_CHOICES, ...(store.choices[key] ?? {}) };
  const text = choices.text ?? COHORT_INFO[key].text;
  const needsPrice = usesPrice(text);
  const previous = new Set(store.previous[key] ?? []);
  const last = lastTexted(store, texted);
  const removed = new Set(choices.removed), added = new Set(choices.added);
  const rows: CohortRow[] = people[key].map(person => {
    const isNew = store.hadYesterday && !previous.has(person.phone);
    const sentAt = store.sent[person.phone];
    const lastAt = last.get(person.phone);
    let why: string | null = null;
    if (typeof sentAt === "number" && easternDate(sentAt) === store.day) why = "Texted today";
    else if (needsPrice && !person.priceCents) why = "No price for the text";
    else if (added.has(person.phone)) why = null;
    else if (removed.has(person.phone)) why = "Taken off";
    else if (choices.skipTexted && lastAt && lastAt >= nowMs - TEXTED_RECENTLY_DAYS * DAY) why = "Texted this week";
    else if (choices.state && person.state !== choices.state) why = `Not in ${choices.state}`;
    else if (choices.minCents && (person.priceCents ?? 0) < choices.minCents) why = `Under ${money(choices.minCents)}`;
    else if (choices.onlyNew && !isNew) why = "Not new today";
    return { ...person, isNew, gets: why === null, why, putBack: added.has(person.phone) };
  });
  const getting = rows.filter(row => row.gets);
  const states = Array.from(new Set(people[key].map(person => person.state).filter((state): state is string => Boolean(state)))).sort();
  return {
    key, name: COHORT_INFO[key].name, rule: COHORT_INFO[key].rule, text, ownText: choices.text === null, textBy: choices.textBy, usesPrice: needsPrice,
    choices, rows, gets: getting.length, leftOut: rows.length - getting.length, newCount: rows.filter(row => row.isNew).length,
    worthCents: getting.reduce((sum, row) => sum + (row.worthCents ?? 0), 0), states, sends: choices.sends,
    sentPeople: choices.sends.reduce((sum, send) => sum + send.people, 0),
  };
}

export type CohortSummary = Pick<CohortView, "key" | "name" | "rule" | "gets" | "newCount" | "worthCents" | "sentPeople"> & { count: number };
export function cohortSummaries(people: CohortPeople, store: CohortStore, texted: TextedMarks, nowMs: number): CohortSummary[] {
  return COHORT_KEYS.map(key => {
    const view = cohortView(key, people, store, texted, nowMs);
    return { key, name: view.name, rule: view.rule, count: view.rows.length, gets: view.gets, newCount: view.newCount, worthCents: view.worthCents, sentPeople: view.sentPeople };
  });
}

// ─── Changes (board buttons and Rafael) ─────────────────────────────────────────────────────────────────────────────

export type CohortChange = {
  /** "DC", "MD", "VA", or null for every area. */
  state?: string | null; skipTexted?: boolean;
  /** Dollars; null or 0 clears it. */
  minDollars?: number | null; onlyNew?: boolean;
  /** Phones or names. */
  remove?: string[]; putBack?: string[];
  /** null: back to the cohort's own text. */
  text?: string | null;
  /** Everything back to the morning's choices (the text included). */
  reset?: boolean;
};

/** Checks a text for a cohort: not empty, at most 480 characters, only {name} and {price} as fill-ins. */
export function checkCohortText(text: string): string | null {
  const clean = text.trim();
  if (!clean) return "The text is empty.";
  if (clean.length > COHORT_TEXT_MAX) return `The text is ${clean.length} characters; keep it under ${COHORT_TEXT_MAX}.`;
  const unknown = Array.from(clean.matchAll(/\{\s*([^}]*)\s*\}/g)).map(match => match[1]!.trim().toLowerCase()).filter(token => token !== "name" && token !== "price");
  if (unknown.length) return `Only {name} and {price} can be filled in (not {${unknown[0]}}).`;
  return null;
}

/** Finds people on a cohort by phone or name: each wanted entry matches one person, or it's reported back. */
export function matchPeople(people: CohortPerson[], wanted: string[]): { phones: string[]; notFound: string[]; unclear: string[] } {
  const phones: string[] = [], notFound: string[] = [], unclear: string[] = [];
  for (const raw of wanted) {
    const value = String(raw ?? "").trim();
    if (!value) continue;
    const phone = phone10(value);
    if (phone && people.some(person => person.phone === phone)) { phones.push(phone); continue; }
    const lower = value.toLowerCase();
    const exact = people.filter(person => person.name.toLowerCase() === lower);
    const partial = exact.length ? exact : people.filter(person => person.name.toLowerCase().split(/\s+/).includes(lower) || person.name.toLowerCase().includes(lower));
    if (partial.length === 1) phones.push(partial[0]!.phone);
    else if (partial.length > 1) unclear.push(`${value} (${partial.slice(0, 4).map(person => person.name).join(", ")})`);
    else notFound.push(value);
  }
  return { phones: Array.from(new Set(phones)), notFound, unclear };
}

/** Applies a change to a cohort's choices. Pure. */
export function applyCohortChange(current: CohortChoices | undefined, change: CohortChange, people: CohortPerson[], by: string):
  { ok: true; choices: CohortChoices; notFound: string[]; unclear: string[] } | { ok: false; error: string } {
  let choices: CohortChoices = { ...DEFAULT_CHOICES, ...(current ?? {}) };
  if (change.reset) choices = { ...DEFAULT_CHOICES, sends: choices.sends };
  if (change.state !== undefined) {
    const state = change.state === null || /^(any|all|every)/i.test(String(change.state)) ? null : String(change.state).toUpperCase().replace(/\./g, "");
    if (state !== null && !["DC", "MD", "VA"].includes(state)) return { ok: false, error: "The area can be DC, MD, VA, or every area." };
    choices.state = state;
  }
  if (typeof change.skipTexted === "boolean") choices.skipTexted = change.skipTexted;
  if (typeof change.onlyNew === "boolean") choices.onlyNew = change.onlyNew;
  if (change.minDollars !== undefined) {
    const dollars = change.minDollars === null ? 0 : Number(change.minDollars);
    if (!Number.isFinite(dollars) || dollars < 0 || dollars > 5000) return { ok: false, error: "The minimum price must be between $0 and $5,000." };
    choices.minCents = dollars > 0 ? Math.round(dollars * 100) : null;
  }
  if (change.text !== undefined) {
    if (change.text === null) { choices.text = null; choices.textBy = null; }
    else {
      const problem = checkCohortText(change.text);
      if (problem) return { ok: false, error: problem };
      choices.text = change.text.trim();
      choices.textBy = by.slice(0, 80);
    }
  }
  const removing = matchPeople(people, change.remove ?? []);
  const putting = matchPeople(people, change.putBack ?? []);
  const removed = new Set(choices.removed), added = new Set(choices.added);
  for (const phone of removing.phones) { removed.add(phone); added.delete(phone); }
  for (const phone of putting.phones) { added.add(phone); removed.delete(phone); }
  choices = { ...choices, removed: Array.from(removed), added: Array.from(added) };
  return { ok: true, choices, notFound: [...removing.notFound, ...putting.notFound], unclear: [...removing.unclear, ...putting.unclear] };
}

/** Saves a change to one cohort (board buttons and Rafael). Returns the cohort as it is now. */
export async function changeCohort(db: Db, key: CohortKey, change: CohortChange, by: string, nowMs: number):
  Promise<{ ok: true; view: CohortView; notFound: string[]; unclear: string[] } | { ok: false; error: string }> {
  const { people, store, texted } = await loadCohorts(db, nowMs);
  const applied = applyCohortChange(store.choices[key], change, people[key], by);
  if (!applied.ok) return applied;
  const next: CohortStore = { ...store, choices: { ...store.choices, [key]: applied.choices } };
  await writeStore(db, next);
  return { ok: true, view: cohortView(key, people, next, texted, nowMs), notFound: applied.notFound, unclear: applied.unclear };
}

// ─── Sending (only when a person presses Send or asks for it) ───────────────────────────────────────────────────────

/** What a person's group text row says: the amount {price} becomes. */
export function priceNote(key: CohortKey, person: Pick<CohortPerson, "priceCents">): string | null {
  if (!person.priceCents) return null;
  const amount = money(person.priceCents);
  return key === "hot" || key === "cooling" ? `Quoted ${amount}` : key === "one_time" ? `Every 2 weeks ${amount}` : `Usual ${amount}`;
}

export type CohortDraft = { id: number; people: number; title: string; text: string; name: string };

/**
 * The group text for a cohort: everyone who gets the text right now (the cohort is rebuilt first, so someone who booked
 * since the morning is left out). Saves who was texted, so nobody gets a second cohort text today. Sends nothing: the
 * caller starts the send (Send on the board, or Rafael's reply when a person asked).
 */
export async function createCohortGroupText(db: Db, key: CohortKey, input: { by: string; requestMessageId?: number | null; nowMs: number;
  build?: (db: Db, nowMs: number) => Promise<CohortPeople> }): Promise<CohortDraft> {
  const { people, store, texted } = await loadCohorts(db, input.nowMs, { fresh: true, build: input.build });
  const view = cohortView(key, people, store, texted, input.nowMs);
  const getting = view.rows.filter(row => row.gets);
  if (!getting.length) throw new Error(`Nobody on ${view.name} gets the text right now${view.rows.length ? " (everyone is left out by the fine-tuning or was already texted)" : ""}.`);
  const { createGroupTextDraft } = await import("../groupTexts");
  const title = `${view.name}: ${peopleCount(getting.length)}`;
  const draft = await createGroupTextDraft(db, { channel: COHORT_BOARD, agent: "Rafael", requestedBy: input.by, requestMessageId: input.requestMessageId ?? null,
    title, textEn: view.text, people: getting.map(row => ({ phone: row.phone, name: row.name, language: "en", note: priceNote(key, row) })) }, { nowMs: () => input.nowMs });
  const sent = { ...store.sent };
  for (const row of getting) sent[row.phone] = input.nowMs;
  const choices: CohortChoices = { ...DEFAULT_CHOICES, ...(store.choices[key] ?? {}) };
  choices.sends = [...choices.sends, { groupTextId: draft.id, atMs: input.nowMs, by: input.by.slice(0, 80), people: draft.people }];
  await writeStore(db, { ...store, sent, choices: { ...store.choices, [key]: choices } });
  return { id: draft.id, people: draft.people, title, text: view.text, name: view.name };
}

/** Send on the board: the cohort's group text, its card in the board chat (as Rafael), and the send started. */
export async function sendCohortFromBoard(db: Db, key: CohortKey, by: string, deps: { nowMs: number; groupTexts: import("../groupTexts").GroupTextDeps;
  broadcast: (event: string, data: Record<string, unknown>) => void; build?: (db: Db, nowMs: number) => Promise<CohortPeople> }):
  Promise<{ ok: true; draft: CohortDraft } | { ok: false; reason: string }> {
  let draft: CohortDraft;
  try { draft = await createCohortGroupText(db, key, { by, nowMs: deps.nowMs, build: deps.build }); }
  catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "The cohort couldn't be sent." }; }
  const { setCardMessage, sendGroupText } = await import("../groupTexts");
  const inserted = await db.insert(opsChatMessages).values({
    channel: COHORT_BOARD, authorName: "Rafael", authorRole: "agent",
    body: `Sending ${draft.name} for ${by}: ${peopleCount(draft.people)}, one text a second. Replies show on the card.`,
    metadata: JSON.stringify({ groupText: { id: draft.id } }),
  });
  const cardId = Number((inserted as any)?.insertId ?? (Array.isArray(inserted) ? (inserted as any)[0]?.insertId : 0));
  if (cardId) await setCardMessage(db, draft.id, cardId);
  const started = await sendGroupText(db, draft.id, by, deps.groupTexts);
  deps.broadcast("new_message", { channel: COHORT_BOARD });
  return started.ok ? { ok: true, draft } : { ok: false, reason: started.reason };
}

// ─── Maya's morning line on the board ───────────────────────────────────────────────────────────────────────────────

/** "Good morning! 8 new people since yesterday: 3 hot quotes, …. Each cohort has its text ready: pick one to check and send." */
export function cohortMorningLine(summaries: CohortSummary[]): string {
  const total = summaries.reduce((sum, item) => sum + item.count, 0);
  if (!total) return "Good morning! Nobody to text on the Money Desk today.";
  const fresh = summaries.filter(item => item.newCount > 0);
  const newTotal = fresh.reduce((sum, item) => sum + item.newCount, 0);
  const ready = `${plural(summaries.filter(item => item.count > 0).length, "cohort")} with ${peopleCount(total)}, each with its text ready`;
  if (!newTotal) return `Good morning! The cohorts are refreshed: ${ready}. Nobody new since yesterday.`;
  return `Good morning! ${newTotal} new ${newTotal === 1 ? "person" : "people"} since yesterday (${fresh.map(item => `${item.newCount} in ${item.name}`).join(", ")}). ${ready[0]!.toUpperCase()}${ready.slice(1)}: pick one to check and send.`;
}

/** Once a day (the day's unique key). Posts a board message only; sends no texts. */
export async function postCohortMorningLine(db: Db, summaries: CohortSummary[], day: string, broadcast: (event: string, data: Record<string, unknown>) => void): Promise<{ posted: boolean }> {
  try {
    await db.insert(opsChatMessages).values({ channel: COHORT_BOARD, authorName: "LeadFlow", authorRole: "agent", body: cohortMorningLine(summaries),
      activeDedupKey: `money-desk-board:${day}:cohorts` });
  } catch (error) {
    const value = error as { code?: string; cause?: { code?: string } };
    if ((value?.code ?? value?.cause?.code) !== "ER_DUP_ENTRY") throw error;
    return { posted: false };
  }
  broadcast("new_message", { channel: COHORT_BOARD });
  return { posted: true };
}
