/**
 * Lockout card buttons and Settings (owner-approved 2026-12-18; see server/lockoutCase.ts). Anyone logged in can press the
 * card's buttons ("Yes, text Emily", "Yes, call Emily", "No thanks", "Team got in", "Close"); the Settings switch and its
 * test numbers are admin-only, like the other AI switches. The staging test tools work only on the staging environment.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminAgentProcedure, agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import * as lockout from "./lockoutCase";

const card = z.object({ messageId: z.number().int().positive() }).strict();
const staffName = (ctx: unknown) => {
  const agent = (ctx as { agent?: { agentName?: string | null; name?: string | null } }).agent;
  return agent?.agentName?.trim() || agent?.name?.trim() || "Staff";
};
async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

export const lockoutCaseRouter = router({
  get: agentProcedure.input(card).query(async ({ input }) => {
    const found = await lockout.readLockoutCard(await database(), input.messageId);
    if (!found) throw new TRPCError({ code: "NOT_FOUND", message: "Lockout not found" });
    return { ...found, stagingTools: Boolean(found.meta.test) && lockout.lockoutStagingToolsAllowed() };
  }),
  textCustomer: agentProcedure.input(card).mutation(async ({ input, ctx }) => lockout.textCustomerFromButton(await database(), input.messageId, staffName(ctx))),
  callCustomer: agentProcedure.input(card).mutation(async ({ input, ctx }) => lockout.callCustomerFromButton(await database(), input.messageId, staffName(ctx))),
  decline: agentProcedure.input(card).mutation(async ({ input, ctx }) => ({ ok: await lockout.declineFromButton(await database(), input.messageId, staffName(ctx)) })),
  close: agentProcedure.input(card.extend({ gotIn: z.boolean() }).strict()).mutation(async ({ input, ctx }) => {
    const by = staffName(ctx);
    return { ok: await lockout.closeLockout(await database(), input.messageId, input.gotIn ? "got_in" : "closed", by, input.gotIn ? `${by} marked that the team got in.` : null) };
  }),

  /** Settings → "AI texts on its own for urgent same-day problems" (off until turned on) and its test numbers. */
  settings: adminAgentProcedure.query(async () => {
    const { getSetting } = await import("./settingsRouter");
    return { enabled: (await getSetting(lockout.URGENT_TEXTS_SETTING, "false")).trim() === "true",
      testPhones: lockout.formatTestPhones(lockout.parseTestPhones(await getSetting(lockout.URGENT_TEXTS_TEST_PHONES_SETTING, ""))),
      stagingTools: lockout.lockoutStagingToolsAllowed() };
  }),
  setEnabled: adminAgentProcedure.input(z.object({ enabled: z.boolean() }).strict()).mutation(async ({ input }) => {
    const { appSettings } = await import("../drizzle/schema");
    const value = input.enabled ? "true" : "false";
    await (await database()).insert(appSettings).values({ key: lockout.URGENT_TEXTS_SETTING, value, label: "AI: texts on its own for urgent same-day problems",
      description: "On: when a team can't get in, LeadFlow texts the customer right away and checks back with the team (Settings → Urgent same-day texts). Off: the card asks staff first.", fieldType: "toggle" })
      .onDuplicateKeyUpdate({ set: { value } });
    return { enabled: input.enabled };
  }),
  setTestPhones: adminAgentProcedure.input(z.object({ testPhones: z.string().max(400) }).strict()).mutation(async ({ input }) => {
    const { appSettings } = await import("../drizzle/schema");
    const value = lockout.formatTestPhones(lockout.parseTestPhones(input.testPhones));
    await (await database()).insert(appSettings).values({ key: lockout.URGENT_TEXTS_TEST_PHONES_SETTING, value, label: "Urgent same-day texts: test numbers",
      description: "While any numbers are listed, LeadFlow texts on its own only these numbers (Settings → Urgent same-day texts).", fieldType: "text" })
      .onDuplicateKeyUpdate({ set: { value } });
    return { testPhones: value };
  }),

  /** Staging only: an invented lockout to try the card (nothing is really sent or called), and its test buttons. */
  stagingStart: agentProcedure.mutation(async () => {
    if (!lockout.lockoutStagingToolsAllowed()) throw new TRPCError({ code: "FORBIDDEN", message: "Only on the staging site" });
    return { messageId: await lockout.startStagingTestLockout(await database()) };
  }),
  stagingStep: agentProcedure.input(card.extend({ action: z.enum(["skip", "team_yes", "team_no"]) }).strict()).mutation(async ({ input }) => {
    if (!lockout.lockoutStagingToolsAllowed()) throw new TRPCError({ code: "FORBIDDEN", message: "Only on the staging site" });
    return { ok: await lockout.stagingTestStep(await database(), input.messageId, input.action) };
  }),
});
