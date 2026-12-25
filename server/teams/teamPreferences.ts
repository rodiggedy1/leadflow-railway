/**
 * A customer's preferred team (owner-approved 2026-12-25, "Approve team plan"), per booking (the recurring schedule),
 * stored in booking_team_preferences (migration 0094). One row each time it is set or cleared; the newest row for a booking
 * is the current preference and the rest is its history.
 *
 * Saving a preference never moves a visit: the assigned team stays as it is until a person or an agent changes it
 * (bookings.assignTeam, or a reassign_team booking change). The morning check and the drawer compare the two.
 *
 * Don't-send teams (owner, 2026-12-25: "team no requests ... don't send that team again"): the same table, kind avoid (don't
 * send this team) or allow (takes it off). A booking can have several; the newest avoid/allow row for a team decides.
 * Avoiding the preferred team clears the preference; preferring an avoided team takes it off the don't-send list.
 *
 * Only this file reads or writes booking_team_preferences.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { bookings, leadflowJobs, schedulingTeams } from "../../drizzle/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type TeamPreferenceSource = "customer_text" | "staff" | "agent";
/** prefer: the preferred team (teamId null = cleared); avoid: don't send this team; allow: takes a don't-send off. */
export type TeamPreferenceKind = "prefer" | "avoid" | "allow";
export const TEAM_PREFERENCE_SOURCES: readonly TeamPreferenceSource[] = ["customer_text", "staff", "agent"];

export type TeamPreference = {
  bookingId: number;
  kind: TeamPreferenceKind;
  /** null: cleared (no preference). */
  teamId: number | null;
  teamName: string | null;
  source: TeamPreferenceSource;
  setBy: string;
  quote: string | null;
  createdAtMs: number;
};

export type ActiveTeam = { id: number; name: string };

const INACTIVE_VISIT = ["cancelled", "canceled", "rescheduled", "missing_from_launch27"];
const CLOSED_BOOKING = new Set(["cancelled", "canceled", "expired"]);

const rowsOf = (result: unknown): Array<Record<string, unknown>> => {
  const rows = Array.isArray(result) ? (Array.isArray(result[0]) ? result[0] : result) : (result as { rows?: unknown[] })?.rows ?? [];
  return rows as Array<Record<string, unknown>>;
};

function preferenceOf(row: Record<string, unknown>): TeamPreference {
  const source = String(row.source) as TeamPreferenceSource;
  const kind = String(row.kind ?? "prefer");
  return {
    bookingId: Number(row.bookingId),
    kind: kind === "avoid" || kind === "allow" ? kind : "prefer",
    teamId: row.teamId == null ? null : Number(row.teamId),
    teamName: row.teamName == null ? null : String(row.teamName),
    source: TEAM_PREFERENCE_SOURCES.includes(source) ? source : "staff",
    setBy: String(row.setBy ?? ""),
    quote: row.quote == null ? null : String(row.quote),
    createdAtMs: Number(row.createdAtMs),
  };
}

/** "Team GoGreen", "gogreen", "Go Green" all read "gogreen". */
export function teamKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/^team/, "");
}

/** The active team this name means: an exact match first, then the one team whose name contains it. */
export function pickTeam(teams: ActiveTeam[], name: string): { team: ActiveTeam } | { error: string } {
  const key = teamKey(name);
  if (!key) return { error: "Which team? No team name was given." };
  const exact = teams.filter((team) => teamKey(team.name) === key);
  if (exact.length === 1) return { team: exact[0] };
  const partial = exact.length ? exact : teams.filter((team) => teamKey(team.name).includes(key) || key.includes(teamKey(team.name)));
  if (partial.length === 1) return { team: partial[0] };
  if (!partial.length) return { error: `No active team is called "${name}".` };
  return { error: `"${name}" could be ${partial.map((team) => team.name).join(", ")}. Which one?` };
}

export async function activeTeams(db: Db): Promise<ActiveTeam[]> {
  const rows = await db.select({ id: schedulingTeams.id, name: schedulingTeams.name }).from(schedulingTeams)
    .where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));
  return (rows as ActiveTeam[]).map((row) => ({ id: Number(row.id), name: String(row.name) }));
}

/** The current preference of each booking (bookings without one, or cleared, are left out). */
export async function readTeamPreferences(db: Db, bookingIds: number[]): Promise<Map<number, TeamPreference>> {
  const ids = Array.from(new Set(bookingIds.filter((id) => Number.isInteger(id) && id > 0)));
  const out = new Map<number, TeamPreference>();
  if (!ids.length) return out;
  const rows = rowsOf(await db.execute(sql`SELECT p.* FROM booking_team_preferences p
    JOIN (SELECT bookingId, MAX(id) AS id FROM booking_team_preferences WHERE bookingId IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) AND kind = 'prefer' GROUP BY bookingId) latest
      ON latest.id = p.id`));
  for (const row of rows) {
    const preference = preferenceOf(row);
    if (preference.teamId != null) out.set(preference.bookingId, preference);
  }
  return out;
}

/** Each booking's don't-send teams (newest first); bookings with none are left out. */
export async function readAvoidedTeams(db: Db, bookingIds: number[]): Promise<Map<number, TeamPreference[]>> {
  const ids = Array.from(new Set(bookingIds.filter((id) => Number.isInteger(id) && id > 0)));
  const out = new Map<number, TeamPreference[]>();
  if (!ids.length) return out;
  const rows = rowsOf(await db.execute(sql`SELECT p.* FROM booking_team_preferences p
    JOIN (SELECT bookingId, teamId, MAX(id) AS id FROM booking_team_preferences
      WHERE bookingId IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) AND kind IN ('avoid', 'allow') AND teamId IS NOT NULL GROUP BY bookingId, teamId) latest
      ON latest.id = p.id
    WHERE p.kind = 'avoid' ORDER BY p.id DESC`));
  for (const row of rows) {
    const avoided = preferenceOf(row);
    out.set(avoided.bookingId, [...(out.get(avoided.bookingId) ?? []), avoided]);
  }
  return out;
}

/** A booking's preference and don't-send history, newest first (clears included). */
export async function readTeamPreferenceHistory(db: Db, bookingId: number, limit = 10): Promise<TeamPreference[]> {
  const rows = rowsOf(await db.execute(sql`SELECT * FROM booking_team_preferences WHERE bookingId = ${bookingId} ORDER BY id DESC LIMIT ${Math.max(1, Math.min(50, limit))}`));
  return rows.map(preferenceOf);
}

/**
 * Saves (or, with team null, clears) the preferred team on these bookings. A booking whose current preference is already
 * the same is left alone (no duplicate history row). Returns the bookings that changed.
 */
export async function saveTeamPreference(db: Db, input: {
  bookingIds: number[]; team: ActiveTeam | null; source: TeamPreferenceSource; setBy: string; quote?: string | null; nowMs: number;
}): Promise<{ changed: number[] }> {
  const ids = Array.from(new Set(input.bookingIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (!ids.length) return { changed: [] };
  const [current, avoided] = await Promise.all([readTeamPreferences(db, ids), input.team ? readAvoidedTeams(db, ids) : new Map<number, TeamPreference[]>()]);
  const changed: number[] = [];
  const quote = input.quote ? input.quote.trim().slice(0, 500) || null : null;
  const setBy = (input.setBy || "Staff").slice(0, 255);
  for (const bookingId of ids) {
    const now = current.get(bookingId);
    if ((now?.teamId ?? null) === (input.team?.id ?? null)) continue;
    if (input.team && (avoided.get(bookingId) ?? []).some((one) => one.teamId === input.team!.id)) {
      await insertRow(db, bookingId, "allow", input.team, input.source, setBy, quote, input.nowMs);
    }
    await insertRow(db, bookingId, "prefer", input.team, input.source, setBy, quote, input.nowMs);
    changed.push(bookingId);
  }
  return { changed };
}

async function insertRow(db: Db, bookingId: number, kind: TeamPreferenceKind, team: ActiveTeam | null, source: TeamPreferenceSource, setBy: string, quote: string | null, nowMs: number) {
  await db.execute(sql`INSERT INTO booking_team_preferences (bookingId, kind, teamId, teamName, source, setBy, quote, createdAtMs)
    VALUES (${bookingId}, ${kind}, ${team?.id ?? null}, ${team?.name ?? null}, ${source}, ${setBy}, ${quote}, ${nowMs})`);
}

/**
 * Adds (avoid true) or takes off (avoid false) a don't-send team on these bookings. Bookings already that way are left
 * alone. Adding the booking's preferred team clears the preference. Never moves a visit. Returns the bookings that changed.
 */
export async function saveTeamAvoid(db: Db, input: {
  bookingIds: number[]; team: ActiveTeam; avoid: boolean; source: TeamPreferenceSource; setBy: string; quote?: string | null; nowMs: number;
}): Promise<{ changed: number[] }> {
  const ids = Array.from(new Set(input.bookingIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (!ids.length) return { changed: [] };
  const [current, avoided] = await Promise.all([readTeamPreferences(db, ids), readAvoidedTeams(db, ids)]);
  const changed: number[] = [];
  const quote = input.quote ? input.quote.trim().slice(0, 500) || null : null;
  const setBy = (input.setBy || "Staff").slice(0, 255);
  for (const bookingId of ids) {
    const isAvoided = (avoided.get(bookingId) ?? []).some((one) => one.teamId === input.team.id);
    if (isAvoided === input.avoid) continue;
    await insertRow(db, bookingId, input.avoid ? "avoid" : "allow", input.team, input.source, setBy, quote, input.nowMs);
    if (input.avoid && current.get(bookingId)?.teamId === input.team.id) await insertRow(db, bookingId, "prefer", null, input.source, setBy, quote, input.nowMs);
    changed.push(bookingId);
  }
  return { changed };
}

/**
 * The customer's bookings a preference applies to: the ones with an upcoming visit that isn't cancelled, or, when there is
 * none, their newest open booking. Launch27 bookings aren't LeadFlow bookings and aren't included.
 */
export async function preferenceBookingsForPhone(db: Db, phone: string, today: string): Promise<number[]> {
  const rows = await db.select({ id: bookings.id, status: bookings.status }).from(bookings).where(eq(bookings.customerPhone, phone)).orderBy(desc(bookings.id));
  const open = (rows as Array<{ id: number; status: string }>).filter((row) => !CLOSED_BOOKING.has(String(row.status).toLowerCase())).map((row) => Number(row.id));
  if (!open.length) return [];
  const upcoming = await db.select({ bookingId: leadflowJobs.bookingId, status: leadflowJobs.bookingStatus, date: leadflowJobs.jobDate }).from(leadflowJobs)
    .where(and(inArray(leadflowJobs.bookingId, open), sql`${leadflowJobs.jobDate} >= ${today}`));
  const withVisit = new Set((upcoming as Array<{ bookingId: number; status: string }>)
    .filter((row) => !INACTIVE_VISIT.includes(String(row.status).toLowerCase()) && String(row.status).toLowerCase() !== "completed")
    .map((row) => Number(row.bookingId)));
  const chosen = open.filter((id) => withVisit.has(id));
  return chosen.length ? chosen : [open[0]];
}

/** The team on the customer's last cleaning: before today, or today's once it is done (any of these bookings, not cancelled), or null. */
export async function lastCleaningTeam(db: Db, bookingIds: number[], today: string): Promise<(ActiveTeam & { date: string }) | null> {
  if (!bookingIds.length) return null;
  const rows = await db.select({ teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName, date: leadflowJobs.jobDate, status: leadflowJobs.bookingStatus })
    .from(leadflowJobs)
    .where(and(inArray(leadflowJobs.bookingId, bookingIds), sql`(${leadflowJobs.jobDate} < ${today} OR (${leadflowJobs.jobDate} = ${today} AND LOWER(${leadflowJobs.bookingStatus}) = 'completed'))`, sql`${leadflowJobs.teamId} IS NOT NULL`))
    .orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.id)).limit(20);
  const last = (rows as Array<{ teamId: number; teamName: string | null; date: string; status: string }>)
    .find((row) => !INACTIVE_VISIT.includes(String(row.status).toLowerCase()));
  return last ? { id: Number(last.teamId), name: last.teamName ?? `Team ${last.teamId}`, date: last.date } : null;
}

/**
 * "Make GoGreen my preferred team" / "make my last team my preferred team", for a customer by phone. team: a team name, or
 * "last" for the team on their last cleaning. Never moves a visit. Plain-language error when it can't be saved.
 */
export async function setPreferredTeamForPhone(db: Db, input: {
  phone: string; team: string; source: TeamPreferenceSource; setBy: string; quote?: string | null; nowMs: number; today: string;
}): Promise<{ saved: true; team: ActiveTeam; bookingIds: number[]; changed: number[] } | { saved: false; error: string }> {
  const bookingIds = await preferenceBookingsForPhone(db, input.phone, input.today);
  if (!bookingIds.length) return { saved: false, error: "This customer has no open LeadFlow booking to save a preferred team on." };
  const picked = await teamNamed(db, input.team, bookingIds, input.today);
  if ("error" in picked) return { saved: false, error: picked.error };
  const team = picked.team;
  const { changed } = await saveTeamPreference(db, { bookingIds, team, source: input.source, setBy: input.setBy, quote: input.quote, nowMs: input.nowMs });
  return { saved: true, team, bookingIds, changed };
}

const LAST = /^(last|previous|same|that)( team)?$/i;

/** The team a name means: "last" (or "that team") = the team on the last cleaning; otherwise an active team by name. */
export async function teamNamed(db: Db, name: string, bookingIds: number[], today: string): Promise<{ team: ActiveTeam } | { error: string }> {
  const teams = await activeTeams(db);
  if (!LAST.test(name.trim())) return pickTeam(teams, name);
  const last = await lastCleaningTeam(db, bookingIds, today);
  if (!last) return { error: "This customer's past cleanings have no team on them, so there's no last team." };
  const active = teams.find((one) => one.id === last.id);
  return active ? { team: active } : { error: `The team on their last cleaning (${last.name}) isn't an active team anymore.` };
}

/**
 * "Don't send that team again" / "no more Team Blue", for a customer by phone (avoid true), or taking it off (avoid false).
 * team: a team name, or "last" / "that team" for the team on their last cleaning. Never moves a visit.
 */
export async function setAvoidTeamForPhone(db: Db, input: {
  phone: string; team: string; avoid: boolean; source: TeamPreferenceSource; setBy: string; quote?: string | null; nowMs: number; today: string;
}): Promise<{ saved: true; team: ActiveTeam; bookingIds: number[]; changed: number[] } | { saved: false; error: string }> {
  const bookingIds = await preferenceBookingsForPhone(db, input.phone, input.today);
  if (!bookingIds.length) return { saved: false, error: "This customer has no open LeadFlow booking to save a don't-send team on." };
  let team: ActiveTeam;
  if (input.avoid) {
    const picked = await teamNamed(db, input.team, bookingIds, input.today);
    if ("error" in picked) return { saved: false, error: picked.error };
    team = picked.team;
  } else {
    // Taking one off: any team on their don't-send list, active or not.
    const listed = Array.from(new Map(Array.from((await readAvoidedTeams(db, bookingIds)).values()).flat()
      .map((one) => [one.teamId!, { id: one.teamId!, name: one.teamName ?? `Team ${one.teamId}` }])).values());
    const picked = pickTeam(listed, input.team);
    if ("error" in picked) return { saved: false, error: listed.length ? picked.error.replace("No active team is called", "Their don't-send list has no team called") : "This customer has no don't-send teams." };
    team = picked.team;
  }
  const { changed } = await saveTeamAvoid(db, { bookingIds, team, avoid: input.avoid, source: input.source, setBy: input.setBy, quote: input.quote, nowMs: input.nowMs });
  return { saved: true, team, bookingIds, changed };
}

/**
 * Whether this team is marked off that day on the schedule page (a day off, or a cleaner's text saying so): the same rows
 * the morning check reads. Returns the note, or "" when off with no note; null when not marked off.
 */
export async function teamMarkedOff(db: Db, teamId: number, date: string): Promise<string | null> {
  let off: string | null = null;
  for (const row of rowsOf(await db.execute(sql`SELECT teamId FROM team_day_unavailability WHERE date = ${date} AND teamId = ${teamId}`))) if (row) off = "";
  for (const row of rowsOf(await db.execute(sql`SELECT isAvailable, note FROM team_day_override WHERE date = ${date} AND teamId = ${teamId}`))) {
    if (Number(row.isAvailable) === 0) off = String(row.note ?? "");
    else if (Number(row.isAvailable) === 1 && off === "") off = null;
  }
  return off;
}
