/**
 * Admin-only Launch27 → LeadFlow booking migration (Release 2). Preview reads only; migrate and undo act on the
 * schedules / bookings an admin picks. Nothing here sends a message, contacts a customer or team, or touches payments.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminAgentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import {
  launch27MigrationReader, Launch27MigrationConflict, LAUNCH27_MIGRATION_DEFAULT_DAYS, LAUNCH27_MIGRATION_MAX_DAYS, migrateLaunch27Schedules,
  migrationBatches, migrationWindow, previewLaunch27Migration, readLaunch27MigrationWindow, undoLaunch27Migration,
} from "./launch27MigrationService";
import { nativeRecurrenceEnabled } from "./nativeRecurrenceHorizon";
import { broadcastCleanerPortalJobsChanged } from "./cleanerPortalUpdates";
import { refreshNativeOperations } from "./nativeOperationsRefresh";
import { getStripeClient } from "./stripeClient";
import {
  bringOverLaunch27Cards, checkLaunch27Cards, launch27BillingSwitch, setLaunch27BillingSwitch, undoLaunch27CardLinks, type CardStripe,
} from "./launch27CardMigration";

const windowInput = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days: z.number().int().min(7).max(LAUNCH27_MIGRATION_MAX_DAYS).default(LAUNCH27_MIGRATION_DEFAULT_DAYS),
}).strict();

async function dbRequired() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
  return db;
}
const actorOf = (ctx: { agent?: { agentId: number; agentName: string } | null }) => {
  if (!ctx.agent) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in again." });
  return { agentId: ctx.agent.agentId, agentName: ctx.agent.agentName };
};
async function readWindow(db: Awaited<ReturnType<typeof dbRequired>>, input: z.infer<typeof windowInput>) {
  let window: ReturnType<typeof migrationWindow>;
  try { window = migrationWindow(input); } catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: (error as Error).message }); }
  const reader = await launch27MigrationReader(db);
  if (!reader) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Launch27 isn't connected here, and there are no simulated Launch27 records." });
  try { return { window, reader, entries: await readLaunch27MigrationWindow(reader, window.dates) }; }
  catch (error) { throw new TRPCError({ code: "BAD_GATEWAY" as never, message: (error as Error).message }); }
}

export const launch27MigrationRouter = router({
  status: adminAgentProcedure.query(async () => {
    const db = await dbRequired();
    const reader = await launch27MigrationReader(db).catch(() => null);
    return { source: reader?.kind ?? null, recurringVisitsOn: await nativeRecurrenceEnabled(db), batches: await migrationBatches(db) };
  }),
  /** Reads Launch27 for the window and shows what would be migrated. Writes nothing. */
  preview: adminAgentProcedure.input(windowInput).mutation(async ({ input }) => {
    const db = await dbRequired();
    const { window, reader, entries } = await readWindow(db, input);
    return previewLaunch27Migration(db, entries, window, reader.kind);
  }),
  migrate: adminAgentProcedure.input(windowInput.extend({
    scheduleKeys: z.array(z.string().regex(/^[a-f0-9]{16}$/)).min(1).max(50),
    confirmDuplicates: z.array(z.string().regex(/^[a-f0-9]{16}$/)).max(50).default([]),
  }).strict()).mutation(async ({ input, ctx }) => {
    const db = await dbRequired();
    const actor = actorOf(ctx as never);
    const { window, reader, entries } = await readWindow(db, input);
    try {
      const result = await migrateLaunch27Schedules(db, { entries, window, source: reader.kind, scheduleKeys: input.scheduleKeys, confirmDuplicates: input.confirmDuplicates, actor });
      if (result.outcomes.some(outcome => outcome.result === "migrated")) {
        broadcastCleanerPortalJobsChanged();
        // Dates already synced: the migrated visits replace their Launch27 copies in operations straight away.
        await refreshNativeOperations({ bookingIds: result.outcomes.flatMap(outcome => outcome.bookingId ? [outcome.bookingId] : []) }, "Launch27 migration");
      }
      return result;
    } catch (error) {
      if (error instanceof Launch27MigrationConflict) throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
      throw error;
    }
  }),
  undo: adminAgentProcedure.input(z.union([
    z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(200) }).strict(),
    z.object({ batchId: z.string().uuid() }).strict(),
  ])).mutation(async ({ input, ctx }) => {
    const db = await dbRequired();
    const outcomes = await undoLaunch27Migration(db, input, actorOf(ctx as never));
    if (outcomes.some(outcome => outcome.result === "undone")) {
      broadcastCleanerPortalJobsChanged();
      // The undone visits leave operations; their Launch27 visits come back with the next "Sync from Launch27".
      await refreshNativeOperations({ visitIds: outcomes.flatMap(outcome => outcome.visitIds ?? []) }, "Launch27 migration undo");
    }
    return outcomes;
  }),

  // ── Cards (owner-approved 2026-12-02). Check reads Stripe only; nothing here charges or messages anyone. ──
  /** Step 1: the card LeadFlow could use for each migrated customer. Reads LeadFlow and Stripe; writes nothing. */
  checkCards: adminAgentProcedure.mutation(async () => checkLaunch27Cards(await dbRequired(), getStripeClient() as unknown as CardStripe)),
  /** Step 2: the chosen customers' ready cards become their booking's card on file (re-checked in Stripe first). */
  bringOverCards: adminAgentProcedure.input(z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(500), confirmed: z.literal(true) }).strict())
    .mutation(async ({ input, ctx }) => bringOverLaunch27Cards(await dbRequired(), getStripeClient() as unknown as CardStripe, input.bookingIds, actorOf(ctx as never))),
  /** Step 5: undo a brought-over card while it hasn't been used. Nothing in Stripe changes. */
  undoCards: adminAgentProcedure.input(z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(500), confirmed: z.literal(true) }).strict())
    .mutation(async ({ input, ctx }) => undoLaunch27CardLinks(await dbRequired(), input.bookingIds, actorOf(ctx as never))),
  /** Step 3: who bills migrated customers. Off until an admin switches it. */
  billing: adminAgentProcedure.query(async () => launch27BillingSwitch(await dbRequired())),
  setBilling: adminAgentProcedure.input(z.object({ inLeadflow: z.boolean(), confirmed: z.literal(true) }).strict())
    .mutation(async ({ input, ctx }) => setLaunch27BillingSwitch(await dbRequired(), input.inLeadflow, actorOf(ctx as never))),
});
