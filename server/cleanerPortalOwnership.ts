import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { bookingAssignments, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import type { SQL } from "drizzle-orm";

export type CleanerPortalTeam = {
  cleanerProfileId: number;
  launch27TeamId: number;
  schedulingTeamId: number | null;
  payPercent: string | null;
};

/**
 * Cleaner login identity remains the stable Launch27 team ID. Native jobs are
 * additionally owned through their active booking assignment, whose team ID
 * is the scheduling_teams primary key.
 */
export async function findCleanerPortalTeam(
  db: any,
  cleanerId: number,
): Promise<CleanerPortalTeam | null> {
  const rows = await db
    .select({
      cleanerProfileId: cleanerProfiles.id,
      launch27TeamId: cleanerProfiles.launch27TeamId,
      schedulingTeamId: schedulingTeams.id,
      payPercent: cleanerProfiles.payPercent,
    })
    .from(cleanerProfiles)
    .leftJoin(schedulingTeams, eq(schedulingTeams.launch27TeamId, cleanerProfiles.launch27TeamId))
    .where(eq(cleanerProfiles.id, cleanerId))
    .limit(1);
  const row = rows[0];
  if (!row || row.launch27TeamId === null || row.launch27TeamId === undefined) return null;
  return {
    cleanerProfileId: row.cleanerProfileId,
    launch27TeamId: row.launch27TeamId,
    schedulingTeamId: row.schedulingTeamId ?? null,
    payPercent: row.payPercent,
  };
}

/**
 * Ownership is deliberately additive:
 * - existing Launch27-imported jobs retain the exact Launch27-team predicate;
 * - native visits belong to the team on the visit itself (its scheduling team ID), as on the Day Board and in
 *   operations, so a visit kept on a different team than the booking's is that team's (owner, 2026-11-30);
 * - only a native visit without a known team falls back to the booking's active assignment (the default team);
 * - a native visit marked unassigned without a team of its own is shown to no team, not even the booking's default team;
 *   one with a team on it is that team's (owner, 2026-12-03).
 * No job row, assignment row, or payroll value is changed by this resolver.
 */
export function cleanerPortalJobOwnership(team: CleanerPortalTeam): SQL<unknown> {
  const importedOwnership = and(
    isNull(leadflowJobs.bookingId),
    eq(leadflowJobs.teamId, team.launch27TeamId),
  );
  if (team.schedulingTeamId === null) return importedOwnership!;

  // A visit with this team on it is this team's even if an older save left it marked Unassigned (owner, 2026-12-03:
  // assignment is per visit). "Unassigned" still keeps a visit WITHOUT a team from falling back to the booking's team.
  const nativeOwnership = and(
    isNotNull(leadflowJobs.bookingId),
    or(
      eq(leadflowJobs.teamId, team.schedulingTeamId),
      sql`(LOWER(TRIM(${leadflowJobs.bookingStatus})) <> 'unassigned' AND NOT EXISTS (
        SELECT 1
        FROM ${schedulingTeams} AS visit_team
        WHERE visit_team.id = ${leadflowJobs.teamId}
      ) AND EXISTS (
        SELECT 1
        FROM ${bookingAssignments} AS active_assignment
        WHERE active_assignment.bookingId = ${leadflowJobs.bookingId}
          AND active_assignment.teamId = ${team.schedulingTeamId}
          AND active_assignment.status = 'assigned'
      ))`,
    ),
  );
  return or(importedOwnership, nativeOwnership)!;
}
