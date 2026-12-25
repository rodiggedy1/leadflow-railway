/**
 * Money Desk page (owner-approved 2026-12-25). Read the day's lists, get a draft for a row, and mark a row as texted.
 * Texts are sent by the page through the Inbox's existing send (leads.sendWorkspaceMessage) or the Booking CRM's
 * existing card link send (bookingPaymentLink.send), only when staff press Send. Nothing here sends anything.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { MONEY_CARD_KEYS, draftMoneyText, markTexted, readTextedMarks, storedPeopleCount, todaysMoneyDesk, DRAFT_OUTPUT_SCHEMA, type DraftRunner } from "./money/moneyDesk";

const rowInput = z.object({ card: z.enum(MONEY_CARD_KEYS), phone: z.string().min(10).max(30) });
const DRAFT_TIMEOUT_MS = 25_000;

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

/** The same AI connection the text drafts already use; null when it isn't set up (the plain draft is used then). */
async function liveDraftRunner(): Promise<DraftRunner | null> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  const { runInitialLeadDraft } = await import("./instinct/claudeAgentClient");
  return async ({ systemPrompt, userPrompt, outputSchema }) =>
    (await runInitialLeadDraft({ systemPrompt, userPrompt, outputSchema: outputSchema ?? DRAFT_OUTPUT_SCHEMA, signal: AbortSignal.timeout(DRAFT_TIMEOUT_MS) })).finalSmsText;
}

export const moneyDeskRouter = router({
  board: agentProcedure.query(async () => {
    const db = await requireDb();
    const nowMs = Date.now();
    const [snapshot, texted] = await Promise.all([todaysMoneyDesk(db, nowMs), readTextedMarks(db)]);
    return { snapshot, texted };
  }),
  /** The sidebar number (reads the stored lists only). */
  count: agentProcedure.query(async () => ({ count: await storedPeopleCount(await requireDb(), Date.now()) })),
  draft: agentProcedure.input(rowInput).mutation(async ({ input }) => {
    const db = await requireDb();
    try {
      return await draftMoneyText(db, input.card, input.phone, Date.now(), await liveDraftRunner());
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Couldn't make a draft." });
    }
  }),
  markTexted: agentProcedure.input(rowInput).mutation(async ({ input, ctx }) => {
    const db = await requireDb();
    const marks = await markTexted(db, input.card, input.phone, ctx.agent.agentName ?? "Staff", Date.now());
    return { texted: marks };
  }),
});
