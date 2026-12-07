/**
 * Team phone numbers (owner, 2026-12-05): Settings → Team phones lists every active team with the phone the ETA ask,
 * team notices and the cleaner portal use, and lets staff add a missing one.
 * A team's phone lives on its cleaner portal profile, found the way the operations feed finds it: by the team's Launch27
 * team ID, or by the team's name when it has no Launch27 link (owner, 2026-12-05: a Launch27 link is not required).
 * Saving reuses the operations feed's own profile lookup (resolveCleanerProfile), so no second, competing profile is made.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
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
  // Teams without a Launch27 link: the one active profile with the team's name (as the operations feed finds it).
  const names = teams.filter((team: any) => !(team.launch27TeamId > 0)).map((team: any) => String(team.name).trim().toLowerCase());
  const byName = names.length ? await db.select({ name: cleanerProfiles.name, phone: cleanerProfiles.phone }).from(cleanerProfiles)
    .where(and(inArray(sql`LOWER(TRIM(${cleanerProfiles.name}))`, names), eq(cleanerProfiles.isActive, 1))) : [];
  const phoneByName = (name: string) => { const found = byName.filter((profile: any) => String(profile.name).trim().toLowerCase() === name.trim().toLowerCase()); return found.length === 1 ? found[0].phone : null; };
  return teams.map((team: any) => {
    const linked = team.launch27TeamId != null && team.launch27TeamId > 0;
    const phone = linked ? (phoneByTeam.get(team.launch27TeamId) ?? null) : phoneByName(team.name);
    return { teamId: team.id, teamName: team.name, linked, phone: normalizePhone(phone) ? phone : null };
  });
}

export async function saveTeamPhone(db: any, teamId: number, rawPhone: string): Promise<{ phone: string }> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a 10-digit US phone number." });
  const [team] = await db.select({ name: schedulingTeams.name, launch27TeamId: schedulingTeams.launch27TeamId }).from(schedulingTeams).where(eq(schedulingTeams.id, teamId)).limit(1);
  if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found." });
  const { resolveCleanerProfile } = await import("./qualityRouter");
  const profile = await resolveCleanerProfile(db, { id: team.launch27TeamId && team.launch27TeamId > 0 ? team.launch27TeamId : 0, title: team.name, share: 0 });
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
