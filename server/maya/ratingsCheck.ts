/**
 * Ratings lookup for the AI teammates (owner-approved 2026-12-20: "should be able to see all ratings"). Read-only: it
 * never texts, assigns or changes anything. Every star rating (1-5) customers gave on cleanings in the chosen dates
 * (default yesterday), from the visit records themselves:
 * - leadflow_jobs: the customer portal review (stars, the tags they picked, what they wrote);
 * - cleaner_jobs: the rating texted back or given on the tracker page (the same records Metrics counts), with the
 *   tags and any complaint written with it.
 * A visit rated in both counts once (the portal review, which has the written words). The 1-3 star low_ratings check
 * of quality_check is unchanged.
 */
import { sql } from "drizzle-orm";
import { addDays, easternDate } from "./paymentsCheck";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** The newest ratings listed; the count and the averages always count every rating in the dates. */
export const RATINGS_LIST_LIMIT = 100;

export type Rating = { source: "portal" | "text_or_tracker"; jobId: number; cleaningDate: string; phone10: string | null; customer: string | null;
  stars: number; team: string | null; tags: string | null; comment: string | null };

const digits10 = (phone: unknown) => { const d = String(phone ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : null; };
const phoneLabel = (phone10: string | null) => phone10 ? `(${phone10.slice(0, 3)}) ${phone10.slice(3, 6)}-${phone10.slice(6)}` : null;
const clip = (text: unknown, max = 300) => { const value = String(text ?? "").trim(); return !value ? null : value.length > max ? `${value.slice(0, max - 1)}…` : value; };
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
const average = (stars: number[]) => stars.length ? Math.round((stars.reduce((sum, star) => sum + star, 0) / stars.length) * 100) / 100 : null;
const sameTeam = (a: string | null, b: string) => (a ?? "").trim().toLowerCase().replace(/^team\s+/, "") === b.trim().toLowerCase().replace(/^team\s+/, "");

/** The dates asked for (cleaning dates), defaulting to yesterday; a reversed range is put the right way round. */
export function ratingDates(nowMs: number, input: { from?: unknown; to?: unknown }) {
  const yesterday = addDays(easternDate(nowMs), -1);
  const from = isDate(input.from) ? input.from : isDate(input.to) ? input.to : yesterday;
  const to = isDate(input.to) ? input.to : from;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** Builds the answer: count, average and stars split overall and per team, and the newest ratings. */
export function buildRatingsReport(input: { from: string; to: string; ratings: Rating[]; team?: string | null }) {
  const team = input.team?.trim() || null;
  const seen = new Set<string>();
  // The portal review first, so a visit rated both ways keeps the one with the written words.
  const ratings = [...input.ratings].sort((a, b) => (a.source === b.source ? 0 : a.source === "portal" ? -1 : 1))
    .filter((rating) => rating.stars >= 1 && rating.stars <= 5)
    .filter((rating) => {
      const key = rating.phone10 ? `${rating.phone10}|${rating.cleaningDate}` : `${rating.source}|${rating.jobId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .filter((rating) => !team || sameTeam(rating.team, team))
    .sort((a, b) => b.cleaningDate.localeCompare(a.cleaningDate) || b.jobId - a.jobId);
  const split = (list: Rating[]) => ({ count: list.length, average: average(list.map((rating) => rating.stars)),
    stars: { 5: list.filter((r) => r.stars === 5).length, 4: list.filter((r) => r.stars === 4).length, 3: list.filter((r) => r.stars === 3).length,
      2: list.filter((r) => r.stars === 2).length, 1: list.filter((r) => r.stars === 1).length } });
  const byTeam = new Map<string, Rating[]>();
  for (const rating of ratings) {
    const name = rating.team?.trim() || "No team recorded";
    byTeam.set(name, [...(byTeam.get(name) ?? []), rating]);
  }
  const items = ratings.slice(0, RATINGS_LIST_LIMIT).map((rating) => ({ customer: rating.customer, phone: phoneLabel(rating.phone10), stars: rating.stars,
    cleaningDate: rating.cleaningDate, team: rating.team, ...(rating.tags ? { tags: rating.tags } : {}), ...(rating.comment ? { comment: rating.comment } : {}) }));
  return {
    covers: input.from === input.to ? `cleanings on ${input.from}` : `cleanings from ${input.from} to ${input.to}`,
    ...(team ? { team } : {}),
    overall: split(ratings),
    perTeam: Array.from(byTeam, ([name, list]) => ({ team: name, ...split(list) })).sort((a, b) => b.count - a.count || a.team.localeCompare(b.team)),
    ratings: items,
    ...(ratings.length > items.length ? { listed: `the newest ${items.length} of ${ratings.length}; the count and averages include all ${ratings.length}` } : {}),
    note: "Every rating customers gave, 1 to 5 stars, by cleaning date. A visit rated both on the portal and by text counts once.",
  };
}

async function rowsOf(db: Db, query: ReturnType<typeof sql>): Promise<Array<Record<string, any>>> {
  const result = await db.execute(query);
  const first = Array.isArray(result) ? result[0] : (result as { rows?: unknown[] }).rows;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
}

/** Reads every rating on cleanings in the dates. Read-only. */
export async function loadRatings(db: Db, from: string, to: string): Promise<Rating[]> {
  const teams = await rowsOf(db, sql`SELECT id, name, launch27TeamId FROM scheduling_teams`);
  const teamName = new Map(teams.map((team) => [Number(team.id), String(team.name)]));
  const byLaunch27 = new Map<number, number[]>();
  for (const team of teams) {
    if (team.launch27TeamId == null) continue;
    const id = Number(team.launch27TeamId);
    byLaunch27.set(id, [...(byLaunch27.get(id) ?? []), Number(team.id)]);
  }
  const portal = await rowsOf(db, sql`SELECT id, bookingId, jobDate, customerName, customerPhone, teamId, teamName, customerRating, reviewChipsSelected, reviewFreeText
    FROM leadflow_jobs WHERE jobDate >= ${from} AND jobDate <= ${to} AND customerRating IS NOT NULL`);
  const legacy = await rowsOf(db, sql`SELECT id, LEFT(jobDate, 10) AS jobDate, customerName, customerPhone, teamName, customerRating, reviewChipsSelected, customerComplaint
    FROM cleaner_jobs WHERE jobDate >= ${from} AND jobDate <= ${`${to}~`} AND customerRating IS NOT NULL`);
  return [
    ...portal.map((row): Rating => {
      // The team that went: a LeadFlow visit's own team, a Launch27 import's team by its Launch27 team ID (as quality_check).
      const raw = row.teamId == null ? null : Number(row.teamId);
      const matches = raw === null ? [] : row.bookingId == null ? byLaunch27.get(raw) ?? [] : teamName.has(raw) ? [raw] : [];
      const team = matches.length === 1 ? teamName.get(matches[0]) ?? null : row.teamName ?? null;
      return { source: "portal", jobId: Number(row.id), cleaningDate: String(row.jobDate).slice(0, 10), phone10: digits10(row.customerPhone), customer: row.customerName ?? null,
        stars: Number(row.customerRating), team, tags: clip(row.reviewChipsSelected), comment: clip(row.reviewFreeText) };
    }),
    ...legacy.map((row): Rating => ({ source: "text_or_tracker", jobId: Number(row.id), cleaningDate: String(row.jobDate).slice(0, 10), phone10: digits10(row.customerPhone),
      customer: row.customerName ?? null, stars: Number(row.customerRating), team: row.teamName ?? null, tags: clip(row.reviewChipsSelected), comment: clip(row.customerComplaint) })),
  ].filter((rating) => rating.cleaningDate >= from && rating.cleaningDate <= to);
}

/** The ratings lookup: reads the records and builds the answer. Never texts, assigns or changes anything. */
export async function ratingsCheck(db: Db, nowMs: number, input: { from?: unknown; to?: unknown; team?: unknown } = {}) {
  const { from, to } = ratingDates(nowMs, input);
  return buildRatingsReport({ from, to, ratings: await loadRatings(db, from, to), team: typeof input.team === "string" ? input.team : null });
}
