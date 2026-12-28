/**
 * Money Desk board (owner-approved 2026-12-25; a board since "money desk should be a board not a page"). The lists are
 * posted into the board every morning (server/money/moneyDeskBoard.ts); this router gives the board's cards their
 * "Texted by" marks, a draft for a row, and marks a row as texted. Texts are sent by the card through the Inbox's
 * existing send (leads.sendWorkspaceMessage) or the Booking CRM's existing card link send (bookingPaymentLink.send),
 * only when staff press Send. Cohorts (owner-approved 2026-12-28, ./money/moneyCohorts): the studio reads and fine-tunes
 * the cohorts; sendCohort sends one cohort as a group text, only when a person presses Send.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { easternDate } from "./maya/paymentsCheck";
import { MONEY_CARD_KEYS, draftMoneyText, markTexted, readTextedMarks, DRAFT_OUTPUT_SCHEMA, type DraftRunner } from "./money/moneyDesk";
import { COHORT_KEYS, changeCohort, cohortSummaries, cohortView, loadCohorts, sendCohortFromBoard } from "./money/moneyCohorts";
import { todaysMoneyDesk } from "./money/moneyDesk";
import { moneyDeskReplyCard } from "./money/moneyDeskBoard";

const rowInput = z.object({ card: z.enum(MONEY_CARD_KEYS), phone: z.string().min(10).max(30) });
const cohortKey = z.enum(COHORT_KEYS);
// Cohorts (owner-approved 2026-12-28): a change from the board's buttons. Names or phones for people.
const cohortChange = z.object({
  state: z.string().max(4).nullable().optional(), skipTexted: z.boolean().optional(), minDollars: z.number().min(0).max(5000).nullable().optional(),
  onlyNew: z.boolean().optional(), remove: z.array(z.string().max(40)).max(50).optional(), putBack: z.array(z.string().max(40)).max(50).optional(),
  text: z.string().max(600).nullable().optional(), reset: z.boolean().optional(),
});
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
  /** The studio (owner-approved 2026-12-28): every cohort's summary and the picked cohort in full. Reads only. */
  cohorts: agentProcedure.input(z.object({ key: cohortKey.optional() })).query(async ({ input }) => {
    const db = await requireDb();
    const nowMs = Date.now();
    const { people, store, texted } = await loadCohorts(db, nowMs);
    const summaries = cohortSummaries(people, store, texted, nowMs);
    const key = input.key ?? summaries.find(summary => summary.count > 0)?.key ?? "hot";
    return { day: store.day, hadYesterday: store.hadYesterday, summaries, cohort: cohortView(key, people, store, texted, nowMs) };
  }),
  /** Fine-tune buttons, ×, put back, and text edits on the board. Sends nothing. */
  changeCohort: agentProcedure.input(z.object({ key: cohortKey, change: cohortChange })).mutation(async ({ input, ctx }) => {
    const db = await requireDb();
    const changed = await changeCohort(db, input.key, input.change, ctx.agent.agentName ?? "Staff", Date.now());
    if (!changed.ok) throw new TRPCError({ code: "BAD_REQUEST", message: changed.error });
    return { cohort: changed.view };
  }),
  /** Send on the board: the cohort goes out as a group text (one text a second, each person once), only when pressed. */
  sendCohort: agentProcedure.input(z.object({ key: cohortKey })).mutation(async ({ input, ctx }) => {
    const db = await requireDb();
    const [{ liveGroupTextDeps }, { broadcastOpsUpdate }] = await Promise.all([import("./groupTextLive"), import("./sseBroadcast")]);
    const sent = await sendCohortFromBoard(db, input.key, ctx.agent.agentName ?? "Staff", { nowMs: Date.now(), groupTexts: liveGroupTextDeps(db),
      broadcast: (event, data) => broadcastOpsUpdate(event as never, data as never) });
    if (!sent.ok) throw new TRPCError({ code: "BAD_REQUEST", message: sent.reason });
    return { groupTextId: sent.draft.id, people: sent.draft.people };
  }),
  /** The Reports tab: today's four lists, as the morning posts and show_money_desk show them. Reads only. */
  reports: agentProcedure.query(async () => {
    const db = await requireDb();
    return { card: moneyDeskReplyCard(await todaysMoneyDesk(db, Date.now())) };
  }),
  markTexted: agentProcedure.input(rowInput).mutation(async ({ input, ctx }) => {
    const db = await requireDb();
    const marks = await markTexted(db, input.card, input.phone, ctx.agent.agentName ?? "Staff", Date.now());
    return { texted: marks };
  }),
});
