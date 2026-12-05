/**
 * Team phone numbers (owner, 2026-12-05): Settings → Team phones lists every active team with the phone the ETA ask,
 * team notices and the cleaner portal use, and lets staff add a missing one.
 * A team's phone lives on its cleaner portal profile, found by the team's Launch27 team ID (the same link the
 * operations feed and the team notice use). Saving reuses the operations feed's own profile lookup (resolveCleanerProfile),
 * so no second, competing profile is ever created.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { cleanerProfiles, schedulingTeams } from "../drizzle/schema";
import { adminAgentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { normalizePhone } from "./utils/phone";

export interface TeamPhoneRow { teamId: number; teamName: string; linked: boolean; phone: string | null }

export async function listTeamPhones(db: any): Promise<TeamPhoneRow[]> {
  const teams = await db.select({ id: schedulingTeams.id, name: schedulingTeams.name, launch27TeamId: schedulingTeams.launch27TeamId })
    .from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0))).orderBy(asc(schedulingTeams.name));
  const ids = teams.map((team: any) => team.launch27TeamId).filter((id: number | null): id is number => id != null && id > 0);
  const profiles = ids.length ? await db.select({ launch27TeamId: cleanerProfiles.launch27TeamId, phone: cleanerProfiles.phone })
    .from(cleanerProfiles).where(and(inArray(cleanerProfiles.launch27TeamId, ids), eq(cleanerProfiles.isActive, 1))) : [];
  const phoneByTeam = new Map<number, string | null>(profiles.map((profile: any) => [profile.launch27TeamId, profile.phone]));
  return teams.map((team: any) => {
    const linked = team.launch27TeamId != null && team.launch27TeamId > 0;
    const phone = linked ? (phoneByTeam.get(team.launch27TeamId) ?? null) : null;
    return { teamId: team.id, teamName: team.name, linked, phone: normalizePhone(phone) ? phone : null };
  });
}

export async function saveTeamPhone(db: any, teamId: number, rawPhone: string): Promise<{ phone: string }> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a 10-digit US phone number." });
  const [team] = await db.select({ name: schedulingTeams.name, launch27TeamId: schedulingTeams.launch27TeamId }).from(schedulingTeams).where(eq(schedulingTeams.id, teamId)).limit(1);
  if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found." });
  if (!team.launch27TeamId || team.launch27TeamId <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: `${team.name} is not linked to a Launch27 team, so its jobs can't reach a phone.` });
  const { resolveCleanerProfile } = await import("./qualityRouter");
  const profile = await resolveCleanerProfile(db, { id: team.launch27TeamId, title: team.name, share: 0 });
  await db.update(cleanerProfiles).set({ phone }).where(eq(cleanerProfiles.id, profile.id));
  console.log(`[TeamPhones] phone saved for team ${teamId} (${team.name}) on profile ${profile.id}`);
  return { phone };
}

export const teamPhonesRouter = router({
  list: adminAgentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    return listTeamPhones(db);
  }),
  save: adminAgentProcedure.input(z.object({ teamId: z.number().int().positive(), phone: z.string().max(40) })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    return saveTeamPhone(db, input.teamId, input.phone);
  }),
});
