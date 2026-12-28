/**
 * Money Desk board (owner-approved 2026-12-25; a board since "money desk should be a board not a page"). The lists are
 * posted into the board every morning (server/money/moneyDeskBoard.ts); this router gives the board's cards their
 * "Texted by" marks, a draft for a row, and marks a row as texted. Texts are sent by the card through the Inbox's
 * existing send (leads.sendWorkspaceMessage) or the Booking CRM's existing card link send (bookingPaymentLink.send),
 * only when staff press Send. Nothing here sends anything.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { easternDate } from "./maya/paymentsCheck";
import { MONEY_CARD_KEYS, draftMoneyText, markTexted, readTextedMarks, DRAFT_OUTPUT_SCHEMA, type DraftRunner } from "./money/moneyDesk";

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
    (await runInitialLeadDraft({ systemPrompt, userPrompt, outputSchema: outputSchema ?? DRAFT_OUTPUT_SCHEMA, signal: AbortSignal.timeout(DRAFT_TIMEOUT_MS), usageKind: "money_desk" })).finalSmsText;
}

export const moneyDeskRouter = router({
  /** The "Texted by" marks, and today's date (Text buttons show on today's lists only). */
  texted: agentProcedure.query(async () => {
    const db = await requireDb();
    return { today: easternDate(Date.now()), texted: await readTextedMarks(db) };
  }),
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
