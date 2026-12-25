/**
 * Booking CRM drawer: a booking's preferred team (owner-approved 2026-12-25, "Approve team plan"). Read it, set it or clear
 * it. Setting a preference never moves a visit; the team picker beside it still assigns the team.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { bookingsAgentProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { activeTeams, readTeamPreferenceHistory, readTeamPreferences, saveTeamPreference } from "./teamPreferences";

async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Booking service unavailable." });
  return db;
}

export const teamPreferencesRouter = router({
  forBooking: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await database();
      const [current, history] = await Promise.all([readTeamPreferences(db, [input.bookingId]), readTeamPreferenceHistory(db, input.bookingId, 5)]);
      return { preference: current.get(input.bookingId) ?? null, history };
    }),
  setForBooking: bookingsAgentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), teamId: z.number().int().positive().nullable() }))
    .mutation(async ({ input, ctx }) => {
      const db = await database();
      const team = input.teamId == null ? null : (await activeTeams(db)).find((one) => one.id === input.teamId) ?? null;
      if (input.teamId != null && !team) throw new TRPCError({ code: "NOT_FOUND", message: "Active team not found." });
      const agent = (ctx as { agent?: { agentName?: string | null } }).agent;
      const { changed } = await saveTeamPreference(db, { bookingIds: [input.bookingId], team, source: "staff", setBy: agent?.agentName || "Staff", nowMs: Date.now() });
      return { changed: changed.length > 0 };
    }),
});
