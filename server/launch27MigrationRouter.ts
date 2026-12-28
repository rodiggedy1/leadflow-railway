/**
 * Admin-only Launch27 → LeadFlow booking migration (Release 2). Preview reads only; migrate and undo act on the
 * schedules / bookings an admin picks. Nothing here sends a message, contacts a customer or team, or touches payments.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminAgentProcedure, bookingsAgentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import {
  launch27MigrationReader, Launch27MigrationConflict, LAUNCH27_MIGRATION_DEFAULT_DAYS, LAUNCH27_MIGRATION_MAX_DAYS, migrateLaunch27JobAsIs, migrateLaunch27Schedules,
  migrationBatches, migrationWindow, previewLaunch27Migration, readLaunch27MigrationWindow, undoLaunch27Migration, withoutStartedVisits,
} from "./launch27MigrationService";
import { addLaunch27VisitToBooking, ALREADY_IN_LEADFLOW, launch27MoveState, listLaunch27MoveRecords, NOT_A_LAUNCH27_JOB, removeLaunch27Copy, undoLaunch27Move } from "./launch27MoveToLeadflow";
import { launch27AddressKey, launch27PhoneKey } from "./launch27MigrationRegistry";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { nativeRecurrenceEnabled } from "./nativeRecurrenceHorizon";
import { broadcastCleanerPortalJobsChanged } from "./cleanerPortalUpdates";
import { reconcileNativeFieldJobs, refreshNativeOperations } from "./nativeOperationsRefresh";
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
  if (!reader) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Launch27 isn't connected here." });
  let entries: Awaited<ReturnType<typeof readLaunch27MigrationWindow>>;
  try { entries = await readLaunch27MigrationWindow(reader, window.dates); }
  catch (error) { throw new TRPCError({ code: "BAD_GATEWAY" as never, message: (error as Error).message }); }
  // Today's visits the team has started or finished stay in Launch27 (owner, 2026-12-09); every other visit migrates.
  return { window, reader, entries: await withoutStartedVisits(db, entries, window.today) };
}
const conflictToTrpc = (error: unknown): never => {
  if (error instanceof Launch27MigrationConflict) throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
  throw error;
};
/** The days to read for one Launch27 job: from today, at least the usual window, and far enough to include the job's date. */
async function jobWindow(db: Awaited<ReturnType<typeof dbRequired>>, jobId: number) {
  const today = getEasternBusinessDate();
  const state = await launch27MoveState(db, jobId, today).catch(conflictToTrpc);
  // Only a job that isn't a Launch27 job stops here. A started, finished or past job doesn't: the customer's upcoming
  // visits move, and that job stays as it is (owner, 2026-12-09: "don't add any blockers, just move it").
  if (state.blocked === ALREADY_IN_LEADFLOW || state.blocked === NOT_A_LAUNCH27_JOB) throw new TRPCError({ code: "PRECONDITION_FAILED", message: state.blocked });
  const needed = Math.round((Date.parse(`${state.job.date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000) + 1;
  return { state, input: { startDate: today, days: Math.min(LAUNCH27_MIGRATION_MAX_DAYS, Math.max(LAUNCH27_MIGRATION_DEFAULT_DAYS, needed)) } };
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
        // Nothing is sent to teams (owner, 2026-12-09): they already have these visits from Launch27, today's included.
        await refreshNativeOperations({ bookingIds: result.outcomes.flatMap(outcome => outcome.bookingId ? [outcome.bookingId] : []) }, "Launch27 migration", { assignmentText: false });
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

  // ── Move to LeadFlow on a Launch27 job in the Booking CRM (owner-approved 2026-12-09). Nothing is sent; Launch27 isn't changed. ──
  /** What the job's drawer can offer: the job, why it can't move (started, finished, past), and the customer's LeadFlow bookings. */
  moveState: adminAgentProcedure.input(z.object({ jobId: z.number().int().positive() }).strict())
    .query(async ({ input }) => launch27MoveState(await dbRequired(), input.jobId, getEasternBusinessDate()).catch(conflictToTrpc)),
  /** A. Reads Launch27 and shows the job's whole schedule as the migration would create it. Writes nothing. */
  movePreview: adminAgentProcedure.input(z.object({ jobId: z.number().int().positive() }).strict()).mutation(async ({ input }) => {
    const db = await dbRequired();
    const { state, input: windowArgs } = await jobWindow(db, input.jobId);
    const { window, reader, entries } = await readWindow(db, windowArgs);
    const preview = await previewLaunch27Migration(db, entries, window, reader.kind);
    // The job's own schedule; a started, finished or past job isn't in it (it stays as it is), so then the customer's
    // upcoming schedule: same phone, preferring the same address (owner, 2026-12-09: "just move it").
    const phone = launch27PhoneKey(state.job.customerPhone ?? "");
    const customers = phone ? preview.schedules.filter(candidate => candidate.status !== "migrated" && launch27PhoneKey(candidate.customerPhone) === phone) : [];
    const schedule = preview.schedules.find(candidate => candidate.visits.some(visit => visit.launch27BookingId === state.job.launch27BookingId))
      ?? customers.find(candidate => launch27AddressKey(candidate.address) === launch27AddressKey(state.job.address ?? "")) ?? customers[0] ?? null;
    return { recurringVisitsOn: preview.recurringVisitsOn, window: preview.window, schedule };
  }),
  /** A. Migrates this customer's schedule (the job's own), with the same migration as the migration page. */
  moveMigrate: adminAgentProcedure.input(z.object({ jobId: z.number().int().positive(), scheduleKey: z.string().regex(/^[a-f0-9]{16}$/) }).strict())
    .mutation(async ({ input, ctx }) => {
      const db = await dbRequired();
      const actor = actorOf(ctx as never);
      const { input: windowArgs } = await jobWindow(db, input.jobId);
      const { window, reader, entries } = await readWindow(db, windowArgs);
      // Pressing the button for this customer is the confirmation the migration page asks for.
      const result = await migrateLaunch27Schedules(db, { entries, window, source: reader.kind, scheduleKeys: [input.scheduleKey], confirmDuplicates: [input.scheduleKey], actor })
        .catch(conflictToTrpc);
      if (result.outcomes.some(outcome => outcome.result === "migrated")) {
        broadcastCleanerPortalJobsChanged();
        await refreshNativeOperations({ bookingIds: result.outcomes.flatMap(outcome => outcome.bookingId ? [outcome.bookingId] : []) }, "Launch27 move to LeadFlow", { assignmentText: false });
      }
      return result.outcomes[0];
    }),
  /** Any Launch27 job, as it is: its own LeadFlow booking (owner, 2026-12-27). A past job's operations stay as they are. */
  moveJob: adminAgentProcedure.input(z.object({ jobId: z.number().int().positive() }).strict())
    .mutation(async ({ input, ctx }) => {
      const db = await dbRequired();
      const result = await migrateLaunch27JobAsIs(db, { jobId: input.jobId, actor: actorOf(ctx as never) }).catch(conflictToTrpc);
      broadcastCleanerPortalJobsChanged();
      if (result.date >= getEasternBusinessDate()) await reconcileNativeFieldJobs([result.date], "Launch27 job moved to LeadFlow");
      return result;
    }),
  /** B1. The job becomes an appointment of the customer's LeadFlow booking. */
  moveVisit: adminAgentProcedure.input(z.object({ jobId: z.number().int().positive(), bookingId: z.number().int().positive() }).strict())
    .mutation(async ({ input, ctx }) => {
      const db = await dbRequired();
      const result = await addLaunch27VisitToBooking(db, { ...input, actor: actorOf(ctx as never), today: getEasternBusinessDate() }).catch(conflictToTrpc);
      broadcastCleanerPortalJobsChanged();
      await reconcileNativeFieldJobs([result.date], "Launch27 job added to a booking");
      return result;
    }),
  /** B2. The duplicate Launch27 job leaves LeadFlow (a full copy is kept for Put back). */
  removeCopy: adminAgentProcedure.input(z.object({ jobId: z.number().int().positive(), confirmed: z.literal(true) }).strict())
    .mutation(async ({ input, ctx }) => {
      const db = await dbRequired();
      const result = await removeLaunch27Copy(db, { jobId: input.jobId, actor: actorOf(ctx as never), today: getEasternBusinessDate() }).catch(conflictToTrpc);
      broadcastCleanerPortalJobsChanged();
      await reconcileNativeFieldJobs([result.date], "Launch27 copy removed");
      return result;
    }),
  /** The jobs moved or removed this way, newest first, for the migration page's list (with Undo / Put back). */
  moveRecords: adminAgentProcedure.query(async () => (await listLaunch27MoveRecords(await dbRequired())).slice(0, 200).map(({ id, record }) => ({
    id, kind: record.kind, customerName: record.customerName, date: record.date, publicBookingNumber: record.publicBookingNumber ?? null,
    at: record.at, by: record.by.agentName, undoneAt: record.undoneAt ?? null,
  }))),
  undoMove: adminAgentProcedure.input(z.object({ recordId: z.number().int().positive() }).strict()).mutation(async ({ input, ctx }) => {
    const result = await undoLaunch27Move(await dbRequired(), input.recordId, actorOf(ctx as never)).catch(conflictToTrpc);
    broadcastCleanerPortalJobsChanged();
    await reconcileNativeFieldJobs([result.date], "Launch27 move undone");
    return result;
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

  /** Launch27 changes by migrated customers (owner-approved 2026-12-15): the switch (off by default), the last check, and
   * "Check now" (same as the 30-minute check; refused while off). Read only on Launch27; it only raises Command Chat cards. */
  changeWatch: adminAgentProcedure.query(async () => {
    const db = await dbRequired();
    const { lastLaunch27ChangeWatchRun, launch27ChangeWatchEnabled } = await import("./launch27ChangeWatch");
    return { enabled: await launch27ChangeWatchEnabled(db), lastRun: await lastLaunch27ChangeWatchRun(db) };
  }),
  setChangeWatch: adminAgentProcedure.input(z.object({ enabled: z.boolean() }).strict()).mutation(async ({ input }) => {
    const { setLaunch27ChangeWatch } = await import("./launch27ChangeWatch");
    await setLaunch27ChangeWatch(await dbRequired(), input.enabled);
    return { enabled: input.enabled };
  }),
  runChangeWatchNow: adminAgentProcedure.mutation(async ({ ctx }) => {
    const { runLaunch27ChangeWatchIfEnabled } = await import("./launch27ChangeWatch");
    const run = await runLaunch27ChangeWatchIfEnabled(await dbRequired(), `Check now by ${actorOf(ctx as never).agentName}`, {}, "full");
    if (!run) throw new TRPCError({ code: "BAD_REQUEST", message: "Launch27 change alerts are switched off. Turn them on first." });
    return run;
  }),
  /** Who a Launch27 change card is about (owner, 2026-12-16): name and booking number from LeadFlow's booking, for cards
   * saved without them. Read only. */
  changeCardBookings: bookingsAgentProcedure.input(z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(100) }).strict())
    .query(async ({ input }) => {
      const { launch27ChangeCardBookings } = await import("./launch27ChangeWatch");
      return launch27ChangeCardBookings(await dbRequired(), input.bookingIds);
    }),
  /** A Launch27 change card is done: staff moved or cancelled the LeadFlow visit (with the Booking CRM action) or kept it;
   * "seen" = Got it on a New booking in Launch27 card (owner, 2026-12-16). */
  resolveChangeCard: bookingsAgentProcedure.input(z.object({ messageId: z.number().int().positive(), outcome: z.enum(["moved", "cancelled", "kept", "seen"]) }).strict())
    .mutation(async ({ input, ctx }) => {
      const { resolveLaunch27ChangeCard } = await import("./launch27ChangeWatch");
      const actor = ctx.agent ? { id: String(ctx.agent.agentId), name: ctx.agent.agentName } : null;
      try { return await resolveLaunch27ChangeCard(await dbRequired(), input.messageId, input.outcome, ctx.agent?.agentName ?? "staff", Date.now(), actor); }
      catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: (error as Error).message }); }
    }),
});
