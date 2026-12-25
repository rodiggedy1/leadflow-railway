/**
 * Emergency mode screens (owner-approved 2026-12-25; see server/emergencyCase.ts): the Schedule's "Emergency: team can't work"
 * popup and the Command Chat card's buttons. Anyone logged in can use them, like the lockout card's buttons. Texts follow the
 * same Settings switch and test numbers as lockouts (Settings → Urgent same-day texts).
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import * as emergency from "./emergencyCase";

const card = z.object({ messageId: z.number().int().positive() }).strict();
const job = card.extend({ jobId: z.number().int().positive() }).strict();
const staffName = (ctx: unknown) => {
  const agent = (ctx as { agent?: { agentName?: string | null; name?: string | null } }).agent;
  return agent?.agentName?.trim() || agent?.name?.trim() || "Staff";
};
async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

export const emergencyCaseRouter = router({
  /** The Schedule popup: today's teams with jobs left. */
  todaysTeams: agentProcedure.query(async () => emergency.todaysTeamsWithJobs(await database())),
  start: agentProcedure.input(z.object({
    teamId: z.number().int().positive(), reason: z.string().trim().max(120).optional(),
    jobIds: z.array(z.number().int().positive()).max(30).optional(),
  }).strict()).mutation(async ({ input, ctx }) => {
    const result = await emergency.startEmergency(await database(), { teamId: input.teamId, reason: input.reason ?? null, startedBy: staffName(ctx), jobIds: input.jobIds ?? null });
    if (result.error) throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
    return result;
  }),
  get: agentProcedure.input(card).query(async ({ input }) => {
    const found = await emergency.emergencyCardView(await database(), input.messageId);
    if (!found) throw new TRPCError({ code: "NOT_FOUND", message: "Emergency not found" });
    return found;
  }),
  confirmJobs: agentProcedure.input(card.extend({ jobIds: z.array(z.number().int().positive()).min(1).max(30) }).strict())
    .mutation(async ({ input, ctx }) => emergency.confirmJobsFromButton(await database(), input.messageId, input.jobIds, staffName(ctx))),
  sendHeld: agentProcedure.input(card).mutation(async ({ input, ctx }) => emergency.sendHeldTexts(await database(), input.messageId, staffName(ctx))),
  offerAgain: agentProcedure.input(job).mutation(async ({ input, ctx }) => emergency.offerAgain(await database(), input.messageId, input.jobId, staffName(ctx))),
  assignTeam: agentProcedure.input(job.extend({ teamId: z.number().int().positive() }).strict()).mutation(async ({ input, ctx }) =>
    ({ result: await emergency.assignTeamFromButton(await database(), input.messageId, input.jobId, input.teamId, staffName(ctx)) })),
  reschedule: agentProcedure.input(job).mutation(async ({ input, ctx }) =>
    ({ result: await emergency.textToReschedule(await database(), input.messageId, input.jobId, staffName(ctx)) })),
  close: agentProcedure.input(card).mutation(async ({ input, ctx }) => ({ ok: await emergency.closeEmergency(await database(), input.messageId, staffName(ctx)) })),
});
