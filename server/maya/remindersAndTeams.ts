/**
 * Reminders and team texts for the AI teammates (owner-approved 2026-12-19: "let's do reminders ... also text a team as
 * well, they will need some intelligence so they understand alba is team alba etc or they can see the customer's team
 * assigned"). Pure helpers, tested on their own; the tools in ./tools use them with the existing tables:
 * - a reminder is an ordinary ops_reminders row (no table change). The every-minute job posts it in the board as today;
 *   the board popup finds it for the person it is for by their name (`reminderOwnerKey`), whichever way they sign in;
 * - a team is found among the active scheduling teams by its name, without the word "team" ("Alba" = "Team Alba").
 */
import { easternToMs, easternWallTime } from "../leads/leadFollowUpRules";

/** The ops_reminders.callerId of a reminder set for a person by name (lowercase, single spaces). */
export function reminderOwnerKey(name: string): string {
  return `name:${name.trim().replace(/\s+/g, " ").toLowerCase()}`.slice(0, 128);
}

/** When a reminder goes off: `inMinutes` from now, or `at` as "YYYY-MM-DD HH:MM" (or "HH:MM" today) in New York time. */
export function reminderTime(input: { at?: unknown; inMinutes?: unknown }, nowMs: number): { ok: true; ms: number } | { ok: false; error: string } {
  const minutes = Number(input.inMinutes);
  if (input.inMinutes !== undefined && input.inMinutes !== null && input.inMinutes !== "") {
    if (!Number.isFinite(minutes) || minutes < 1) return { ok: false, error: "inMinutes must be 1 or more." };
    return { ok: true, ms: nowMs + Math.round(minutes) * 60_000 };
  }
  const at = typeof input.at === "string" ? input.at.trim() : "";
  const full = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(at);
  const timeOnly = /^(\d{1,2}):(\d{2})$/.exec(at);
  if (!full && !timeOnly) return { ok: false, error: "Give the time as \"YYYY-MM-DD HH:MM\" in New York time (24-hour), or inMinutes." };
  const today = easternWallTime(nowMs);
  const [year, month, day] = full ? [Number(full[1]), Number(full[2]), Number(full[3])] : [today.year, today.month, today.day];
  const [hour, minute] = full ? [Number(full[4]), Number(full[5])] : [Number(timeOnly![1]), Number(timeOnly![2])];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return { ok: false, error: "That isn't a real date and time." };
  const ms = easternToMs(year, month, day, hour, minute);
  if (ms <= nowMs - 60_000) return { ok: false, error: "That time has already passed (New York time)." };
  return { ok: true, ms };
}

/** "Fri, Dec 19, 3:00 PM" in New York time. */
export function reminderWhen(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The person a reminder is for, from the team list: their full name, or null when it isn't one person.
 * An exact full name wins; otherwise a first name only one person has. A staff login can hold a shorter name than people use
 * ("Diane" for Diane Ruiz, "Rohan G" for Rohan Gupta): the full name then means that person when only one login fits
 * (owner-approved 2026-12-29). A different last name never fits. */
export function personNamed(wanted: string, people: readonly string[]): string | null {
  const want = wanted.trim().replace(/^@/, "").replace(/\s+/g, " ").toLowerCase();
  if (!want) return null;
  const names = Array.from(new Set(people.map((name) => name.trim().replace(/\s+/g, " ")).filter(Boolean)));
  const exact = names.filter((name) => name.toLowerCase() === want);
  if (exact.length === 1) return exact[0]!;
  const byFirst = names.filter((name) => name.toLowerCase().split(" ")[0] === want.split(" ")[0] && (want.includes(" ") ? name.toLowerCase().startsWith(want) : true));
  if (byFirst.length) return byFirst.length === 1 ? byFirst[0]! : null;
  const shorter = names.filter((name) => isShorterName(name.toLowerCase(), want));
  return shorter.length === 1 ? shorter[0]! : null;
}

/** "diane" and "rohan g" are shorter ways to write "diane ruiz" and "rohan gupta"; "diane smith" is not. */
function isShorterName(short: string, full: string): boolean {
  const have = short.replace(/\./g, "").split(" "), want = full.split(" ");
  return want.length > 1 && have.length <= want.length && have.every((word, index) => word === want[index] || (index > 0 && word.length === 1 && want[index]!.startsWith(word)));
}

/** A team's name for matching: lowercase, without the word "team" and punctuation ("Team Alba" and "alba" → "alba"). */
export function teamKey(name: string): string {
  return name.toLowerCase().replace(/\bteams?\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
}

/** The teams a name could mean: the exact name (without "team") if one team has it, else every team whose name contains
 * it, or whose whole name appears as words in it ("Alba's team"). An empty name means every team. */
export function matchTeams<T extends { teamName: string }>(teams: readonly T[], wanted: string): T[] {
  const want = teamKey(wanted);
  if (!want) return [...teams];
  const exact = teams.filter((team) => teamKey(team.teamName) === want);
  if (exact.length) return exact;
  return teams.filter((team) => { const key = teamKey(team.teamName); return key.length > 0 && (key.includes(want) || ` ${want} `.includes(` ${key} `)); });
}
