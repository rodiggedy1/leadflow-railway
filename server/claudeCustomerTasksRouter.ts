import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { customerTaskSchema, taskActorSchema, type CustomerTask, type TaskActor } from "../shared/claudeCustomerTasks";
import { bookingsAgentProcedure, opsChatProcedure, router } from "./_core/trpc";
import { bookingActionRecordSchema, bookingActionRequestSchema, bookingActionViewSchema, bookingActionVisitSchema } from "../shared/claudeBookingActions";
import {
  createClaudeCustomerTasksStore, CustomerTaskStoreError, type ClaudeCustomerTasksStore,
} from "./instinct/claudeCustomerTasksStore";

const id = z.number().int().positive().refine(Number.isSafeInteger);
const idInput = z.object({ id }).strict();
export interface CustomerTasksRouterOptions {
  getStore(): Promise<ClaudeCustomerTasksStore>;
  broadcast(): void | Promise<void>;
  readCallRecordingUrl?: (providerCallId: string) => Promise<string | null>;
  readStaffCallRecordingUrl?: (providerCallId: string) => Promise<string | null>;
  /** Booking changes (Phase 1). Injectable for offline tests. */
  getDatabase?: () => Promise<import("./instinct/claudeBookingActions").BookingActionDb>;
  /** Team notice: the text-sending function and cleaner-portal link (offline tests inject fakes). */
  teamNoticeDeps?: Partial<import("./instinct/bookingTeamNotice").TeamNoticeDeps>;
  /** Autonomous booking actions: settings, text-sending and link (offline tests inject fakes). */
  autopilotDeps?: import("./instinct/bookingAutopilot").AutopilotDeps;
}
/** Injectable offline seam. Staff identity comes exclusively from opsChatProcedure. */
export function createClaudeCustomerTasksRouter(options: CustomerTasksRouterOptions) {
  async function run<T>(operation: (store: ClaudeCustomerTasksStore) => Promise<T>): Promise<T> {
    try { return await operation(await options.getStore()); }
    catch (error) {
      if (error instanceof TRPCError) throw error;
      if (error instanceof CustomerTaskStoreError) throw new TRPCError({ code: error.code, message: error.message });
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Customer task could not be saved or loaded.", cause: error });
    }
  }
  const actor = (caller: { id: string; name: string }): TaskActor => ({ id: caller.id, name: caller.name });
  async function write(operation: (store: ClaudeCustomerTasksStore) => Promise<CustomerTask>): Promise<CustomerTask> {
    const result = await run(operation);
    // An SSE refresh is not a staff notification or send. It must not turn a committed
    // human task action into an apparent failed mutation if a listener is unavailable.
    try { await options.broadcast(); } catch { /* the task write is already committed */ }
    return result;
  }
  async function bookingActions<T>(operation: (actions: typeof import("./instinct/claudeBookingActions"), db: import("./instinct/claudeBookingActions").BookingActionDb) => Promise<T>, broadcast = true): Promise<T> {
    const actions = await import("./instinct/claudeBookingActions");
    try {
      const db = options.getDatabase ? await options.getDatabase() : await (async () => {
        const { getDb } = await import("./db");
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
        return database;
      })();
      const result = await operation(actions, db);
      if (broadcast) { try { await options.broadcast(); } catch { /* the write is already committed */ } }
      return result;
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      if (error instanceof actions.BookingActionError || error instanceof CustomerTaskStoreError) throw new TRPCError({ code: error.code, message: error.message });
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The booking change could not be saved or loaded.", cause: error });
    }
  }
  // Executing staff: the existing "bookings" page permission, the same as rescheduling or cancelling by hand.
  const bookingsActor = (agent: { agentId: number; agentName: string }): TaskActor => ({ id: String(agent.agentId), name: agent.agentName });
  const bookingRequestInput = z.object({ id, request: bookingActionRequestSchema }).strict();
  // Team notice (instructions only): the team and the exact message staff approved; checked again on the server.
  const teamNoticeInput = z.object({ cleanerProfileId: z.number().int().positive().nullable(), text: z.string().max(1000).nullable() }).strict();
  /** Once the instructions are verified, text the appointment's team (a pending notice only; never throws). */
  async function notifyTeam(db: import("./instinct/claudeBookingActions").BookingActionDb, taskId: number, actor: TaskActor,
    record: import("../shared/claudeBookingActions").BookingActionRecord) {
    if (record.teamNotice?.status !== "pending" || record.status !== "verified") return record;
    try { return await (await import("./instinct/bookingTeamNotice")).sendTeamNotice(db, taskId, "auto", actor, options.teamNoticeDeps); }
    catch { return record; } // shown as uncertain once stale; never resent automatically
  }
  return router({
    bookingAction: opsChatProcedure.input(idInput).output(bookingActionViewSchema.nullable())
      .query(({ input }) => bookingActions((actions, db) => actions.getBookingActionView(db, input.id), false)),
    /** Dismissed booking changes of one task, for its Activity history (loaded only while the card is open). */
    dismissedBookingActions: opsChatProcedure.input(idInput).output(z.array(bookingActionRecordSchema))
      .query(({ input }) => bookingActions((actions, db) => actions.dismissedBookingActions(db, input.id), false)),
    /** Shared by every task card: one request and one indexed query, however many cards are on screen. */
    bookingActionVersions: opsChatProcedure.output(z.record(z.string().regex(/^[1-9]\d*$/), z.string()))
      .query(() => bookingActions((actions, db) => actions.bookingActionVersions(db), false)),
    /** Native LeadFlow or Launch27: a Launch27 (or unclear) booking change is always manual. Read-only. One shared request
     * for every task card (open booking-change tasks only), looked up one step at a time, never one request per card. */
    bookingSources: opsChatProcedure.output(z.record(z.string().regex(/^[1-9]\d*$/), z.object({ source: z.enum(["native", "launch27", "both", "unknown"]),
      launch27BookingIds: z.array(z.number().int().positive()) }).strict()))
      .query(() => bookingActions((actions, db) => actions.taskBookingSources(db), false)),
    bookingActionVisits: opsChatProcedure.input(idInput).output(z.array(bookingActionVisitSchema))
      .query(({ input }) => bookingActions((actions, db) => actions.taskUpcomingVisits(db, input.id), false)),
    setupBookingAction: bookingsAgentProcedure.input(bookingRequestInput.extend({ itemId: z.string().min(1).nullable() }).strict())
      .output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions((actions, db) => actions.setupBookingAction(db, input.id, { request: input.request, itemId: input.itemId }, bookingsActor(ctx.agent)))),
    editBookingAction: bookingsAgentProcedure.input(bookingRequestInput.extend({ revision: z.number().int().positive() }).strict())
      .output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions((actions, db) => actions.editBookingAction(db, input.id, { revision: input.revision, request: input.request }, bookingsActor(ctx.agent)))),
    /** Dismiss a booking change that has not been executed; the task stays open for manual handling. */
    dismissBookingAction: bookingsAgentProcedure.input(z.object({ id, revision: z.number().int().positive() }).strict())
      .output(z.object({ dismissed: z.literal(true) }).strict())
      .mutation(({ input, ctx }) => bookingActions((actions, db) => actions.dismissBookingAction(db, input.id, { revision: input.revision }, bookingsActor(ctx.agent)))),
    executeBookingAction: bookingsAgentProcedure.input(z.object({ id, revision: z.number().int().positive(), jobId: z.number().int().positive(),
      availabilityConfirmed: z.boolean(), teamNotice: teamNoticeInput.optional() }).strict()).output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions(async (actions, db) => {
        const actor = bookingsActor(ctx.agent);
        const { record } = await actions.executeBookingAction(db, input.id, { revision: input.revision, jobId: input.jobId, availabilityConfirmed: input.availabilityConfirmed, teamNotice: input.teamNotice }, actor);
        // Verification is a separate step: its failure never re-executes and can be retried on its own.
        if (record.status !== "executed") return record;
        let verified = record;
        try { verified = await actions.verifyBookingAction(db, input.id, actor); } catch { return record; }
        return notifyTeam(db, input.id, actor, verified);
      })),
    verifyBookingAction: bookingsAgentProcedure.input(idInput).output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions(async (actions, db) =>
        notifyTeam(db, input.id, bookingsActor(ctx.agent), await actions.verifyBookingAction(db, input.id, bookingsActor(ctx.agent))))),
    /** Team notice: staff send again after a definite failure. It never re-executes the booking change. */
    retryTeamNotice: bookingsAgentProcedure.input(idInput).output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions(async (_actions, db) =>
        (await import("./instinct/bookingTeamNotice")).sendTeamNotice(db, input.id, "retry", bookingsActor(ctx.agent), options.teamNoticeDeps))),
    /** Team notice: after checking an uncertain send, staff record whether it was sent. Never sends. */
    markTeamNotice: bookingsAgentProcedure.input(z.object({ id, outcome: z.enum(["mark_sent", "mark_not_sent"]) }).strict()).output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions((actions, db) => actions.markTeamNotice(db, input.id, input.outcome, bookingsActor(ctx.agent)))),
    /** Autonomous booking actions: staff hand Claude's unchanged proposal to LeadFlow AI (the same run as after a reply). */
    runBookingAutopilot: bookingsAgentProcedure.input(idInput).output(z.object({ outcome: z.enum(["off", "resolved", "open", "not_run"]) }).strict())
      .mutation(({ input, ctx }) => bookingActions(async (_actions, db) => ({
        outcome: await (await import("./instinct/bookingAutopilot")).runBookingAutopilot(db, input.id, options.autopilotDeps, bookingsActor(ctx.agent)) }))),
    beginBookingConfirmation: bookingsAgentProcedure.input(z.object({ id, text: z.string().min(1).max(1600) }).strict())
      .output(z.object({ text: z.string(), sessionId: z.number().int().positive() }).strict())
      .mutation(({ input, ctx }) => bookingActions(async (actions, db) => {
        const begun = await actions.beginBookingConfirmation(db, input.id, input.text, bookingsActor(ctx.agent));
        return { text: begun.text, sessionId: begun.sessionId };
      })), // other open screens must see "Sending" (and later "may have been sent") instead of a Send button
    finishBookingConfirmation: bookingsAgentProcedure.input(z.object({ id, outcome: z.enum(["sent", "failed", "skipped", "mark_sent", "mark_not_sent"]) }).strict())
      .output(bookingActionRecordSchema)
      .mutation(({ input, ctx }) => bookingActions((actions, db) => actions.finishBookingConfirmation(db, input.id, input.outcome, bookingsActor(ctx.agent)))),
    identity: opsChatProcedure.output(taskActorSchema).query(({ ctx }) => actor(ctx.opsCaller)),
    list: opsChatProcedure.input(z.object({}).strict()).output(z.array(customerTaskSchema))
      .query(() => run(store => store.list())),
    get: opsChatProcedure.input(idInput).output(customerTaskSchema.nullable())
      .query(({ input }) => run(store => store.get(input.id))),
    recording: opsChatProcedure.input(idInput).output(z.object({ url: z.string().url().nullable() }).strict())
      .query(({ input }) => run(async store => {
        const task = await store.get(input.id);
        if (!task || !("call" in task)) throw new TRPCError({ code: "NOT_FOUND", message: "Call task not found." });
        if (task.call.provider === "openphone") {
          const read = options.readStaffCallRecordingUrl ?? (await import("./instinct/claudeStaffCallRecording")).readStaffCallRecordingUrl;
          return { url: await read(task.call.providerCallId) };
        }
        const read = options.readCallRecordingUrl ?? (await import("./instinct/claudeCustomerCallRecording")).readCustomerCallRecordingUrl;
        return { url: await read(task.call.providerCallId) };
      })),
    claim: opsChatProcedure.input(idInput.extend({ expectedOwnerId: z.string().min(1).optional() })).output(customerTaskSchema)
      .mutation(({ input, ctx }) => write(store => input.expectedOwnerId === undefined
        ? store.claimTask(input.id, actor(ctx.opsCaller))
        : store.claimTask(input.id, actor(ctx.opsCaller), input.expectedOwnerId))),
    completeItem: opsChatProcedure.input(z.object({ id, itemId: z.string().min(1) }).strict()).output(customerTaskSchema)
      .mutation(({ input, ctx }) => write(store => store.completeItem(input.id, input.itemId, actor(ctx.opsCaller)))),
    // The completion note is optional (owner, 2026-11-28); the popup requires the confirmation box.
    complete: opsChatProcedure.input(z.object({ id, note: z.string().trim().max(2000).optional() }).strict()).output(customerTaskSchema)
      .mutation(({ input, ctx }) => write(store => store.completeTask(input.id, input.note, actor(ctx.opsCaller)))),
  });
}
/** Merely importing this router does not obtain a DB connection or activate traffic. */
export const claudeCustomerTasksRouter = createClaudeCustomerTasksRouter({
  async getStore() {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
    return createClaudeCustomerTasksStore(db);
  },
  async broadcast() {
    const { broadcastOpsUpdate } = await import("./sseBroadcast");
    broadcastOpsUpdate("task_update", { channel: "command" });
  },
});
