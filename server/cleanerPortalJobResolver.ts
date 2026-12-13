import { TRPCError } from "@trpc/server";
import { loadPayPercentHistory, payPercentOn } from "./payPercentHistory";
import { and, asc, eq, gte, inArray, lte, ne, or } from "drizzle-orm";
import { z } from "zod";
import { cleanerPortalJobProgress, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";
import { getDb } from "./db";
import { cleanerPortalJobOwnership, findCleanerPortalTeam } from "./cleanerPortalOwnership";

export const portalJobKeySchema = z.string().regex(/^leadflow:\d+$/, "Invalid portal job reference.");

function parseLeadflowJobId(portalJobKey: string) {
  const value = Number.parseInt(portalJobKey.slice("leadflow:".length), 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid portal job reference." });
  }
  return value;
}

export async function resolveOwnedLeadflowJob(cleanerId: number, portalJobKey: string, unavailableMessage: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: unavailableMessage });
  const team = await findCleanerPortalTeam(db, cleanerId);
  if (!team) throw new TRPCError({ code: "FORBIDDEN", message: "Your cleaner account has no assigned team." });
  const leadflowJobId = parseLeadflowJobId(portalJobKey);
  const rows = await db
    .select()
    .from(leadflowJobs)
    .where(and(
      eq(leadflowJobs.id, leadflowJobId),
      cleanerPortalJobOwnership(team),
      ne(leadflowJobs.bookingStatus, "cancelled"),
      ne(leadflowJobs.bookingStatus, "rescheduled"),
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
    ))
    .limit(1);
  const job = rows[0];
  if (!job) throw new TRPCError({ code: "FORBIDDEN", message: "This job is not assigned to your team." });
  return {
    db,
    team,
    cleaner: { id: team.cleanerProfileId, teamId: team.launch27TeamId },
    job,
  };
}

export async function listOwnedLeadflowJobs(cleanerId: number, startDate: string, endDate: string, unavailableMessage: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: unavailableMessage });
  const team = await findCleanerPortalTeam(db, cleanerId);
  if (!team) throw new TRPCError({ code: "FORBIDDEN", message: "Your cleaner account has no assigned team." });
  const jobs = await db
    .select({ job: leadflowJobs, progress: cleanerPortalJobProgress })
    .from(leadflowJobs)
    .leftJoin(cleanerPortalJobProgress, eq(cleanerPortalJobProgress.leadflowJobId, leadflowJobs.id))
    .where(and(
      cleanerPortalJobOwnership(team),
      gte(leadflowJobs.jobDate, startDate),
      lte(leadflowJobs.jobDate, endDate),
      ne(leadflowJobs.bookingStatus, "cancelled"),
      ne(leadflowJobs.bookingStatus, "rescheduled"),
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
    ))
    .orderBy(asc(leadflowJobs.jobDate), asc(leadflowJobs.serviceDateTime), asc(leadflowJobs.id));
  const teamIds = Array.from(new Set(jobs.map(({ job }) => job.teamId).filter((id): id is number => id !== null)));
  const teamRows = teamIds.length
    ? await db.select({ id: schedulingTeams.id, launch27TeamId: schedulingTeams.launch27TeamId })
      .from(schedulingTeams)
      .where(or(inArray(schedulingTeams.id, teamIds), inArray(schedulingTeams.launch27TeamId, teamIds)))
    : [];
  const launch27Ids = Array.from(new Set(teamRows.map(row => row.launch27TeamId).filter((id): id is number => id !== null)));
  const profileRows = launch27Ids.length
    ? await db.select({ id: cleanerProfiles.id, launch27TeamId: cleanerProfiles.launch27TeamId, payPercent: cleanerProfiles.payPercent })
      .from(cleanerProfiles)
      .where(inArray(cleanerProfiles.launch27TeamId, launch27Ids))
    : [];
  const profileByLaunch27Id = new Map(profileRows.map(row => [row.launch27TeamId, row]));
  const payHistory = await loadPayPercentHistory(db);
  const launch27BySchedulingId = new Map(teamRows.filter(row => row.launch27TeamId !== null).map(row => [row.id, row.launch27TeamId!]));
  // The % that applied on each job's date: a later pay % change never reaches back (owner, 2026-12-13).
  const jobsWithPay = jobs.map(row => {
    const profile = row.job.teamId === null ? undefined : profileByLaunch27Id.get(launch27BySchedulingId.get(row.job.teamId) ?? row.job.teamId);
    return {
      ...row,
      // Same fallback as before: no % for the job's team means the signed-in team's own %.
      payPercent: (profile ? payPercentOn(payHistory, profile.id, profile.payPercent, row.job.jobDate) : null)
        ?? payPercentOn(payHistory, team.cleanerProfileId, team.payPercent, row.job.jobDate),
    };
  });
  return { db, team, jobs: jobsWithPay };
}
