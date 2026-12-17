/**
 * What LeadFlow remembers about a visit, for display only (owner-approved 2026-12-17, fixes 1 and 3):
 *  - the team the customer asked for in Launch27 (preferred cleaner), and whether the assigned team matches it;
 *  - the access/pet notes from the visit's confirmation call ("Dog home", "Lockbox").
 * Pure rules: nothing here reads the database, writes, sends or calls.
 */
import type { TeamRequest } from "./scheduleTeamRequest";

export type ConfirmationCallNotes = { at: number | null; notes: string[] };
export type VisitMemory = {
  /** Launch27's preferred cleaner/team for this visit (or this booking's Launch27 visits). */
  launch27RequestedTeam: string | null;
  /** A clear team request (or "don't send") found in the booking's notes, same reader as the schedule cards. */
  noteRequest: TeamRequest | null;
  /** Notes from this visit's confirmation call, newest call that had any. */
  confirmation: ConfirmationCallNotes | null;
};

/** Same rule as the old schedule (SchedulingTab): it matches when either name contains the other, ignoring case. */
export function requestedTeamStatus(requested: string | null | undefined, assigned: string | null | undefined): "match" | "mismatch" | "unassigned" | null {
  const want = (requested ?? "").trim().toLowerCase();
  if (!want) return null;
  const have = (assigned ?? "").trim().toLowerCase();
  if (!have) return "unassigned";
  return have.includes(want) || want.includes(have) ? "match" : "mismatch";
}

/** A note-based request against the assigned team: by team ID when known, else by name. */
export function noteRequestStatus(request: TeamRequest | null | undefined, assignedTeamId: number | null | undefined, assignedTeamName: string | null | undefined): "match" | "mismatch" | "unassigned" | null {
  if (!request) return null;
  const same = assignedTeamId != null ? assignedTeamId === request.teamId
    : assignedTeamName ? requestedTeamStatus(request.teamName, assignedTeamName) === "match" : null;
  if (same === null) return "unassigned";
  if (request.kind === "avoid") return same ? "mismatch" : "match";
  return same ? "match" : "mismatch";
}

/** The saved confirmation-call notes (a JSON list of short strings): cleaned, at most 6, never throws. */
export function parseConfirmationNotes(raw: unknown): string[] {
  let value: unknown = raw;
  if (typeof raw === "string") { try { value = JSON.parse(raw); } catch { return []; } }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const notes: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.replace(/\s+/g, " ").trim();
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    notes.push(text.length > 60 ? `${text.slice(0, 59)}…` : text);
    if (notes.length === 6) break;
  }
  return notes;
}

/** The newest call that has notes (calls given newest first). */
export function confirmationNotesFrom(calls: Array<{ aiNotes: unknown; completedAt?: number | null; firedAt?: number | null }>): ConfirmationCallNotes | null {
  for (const call of calls) {
    const notes = parseConfirmationNotes(call.aiNotes);
    if (notes.length) {
      const at = Number(call.completedAt ?? call.firedAt);
      return { at: Number.isFinite(at) && at > 0 ? at : null, notes };
    }
  }
  return null;
}

/** "From confirmation call, Dec 16: Dog home · Lockbox" (date in Eastern time). */
export function confirmationNotesLine(confirmation: ConfirmationCallNotes | null | undefined): string | null {
  if (!confirmation?.notes.length) return null;
  const day = confirmation.at ? new Date(confirmation.at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }) : null;
  return `From confirmation call${day ? `, ${day}` : ""}: ${confirmation.notes.join(" · ")}`;
}
