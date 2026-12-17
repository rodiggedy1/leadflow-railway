/**
 * Instinct Memory (owner-approved Step 2, 2026-12-17): the read-only memory panel in the Command Chat and Booking CRM
 * drawers (with Done / Wrong buttons), and the Settings box (switch, daily limit, model, Run now, one-time catch-up, and
 * the staging-only quality check). Nothing here sends a text, places a call, books or charges anything.
 */
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { adminAgentProcedure, bookingsAgentProcedure, opsChatProcedure, router } from "../../_core/trpc";
import { isOverdue, MEMORY_MODELS, MODEL_PRICES, subjectPhone } from "./memoryRules";
import {
  easternDate, listRecordsForSubject, MAX_DAILY_LIMIT, readMemorySettings, rowsOf, saveMemorySettings, staffSetRecordStatus, startCatchUp, type Executor,
} from "./memoryStore";
import { isMemoryReaderRunning, memoryReaderStartedAtMs, runMemoryReader } from "./memoryReader";
import { currentEvalRun, isStagingServer, JUDGE_MODEL, startEvalRun, summarize, type EvalSet, type MemoryEvalCase } from "./memoryEval";

/** The two invented case sets (loaded only on staging, only when needed). */
async function evalCases(set: EvalSet): Promise<MemoryEvalCase[]> {
  if (set === "heldout") return (await import("./memoryEvalHeldout")).MEMORY_EVAL_HELDOUT_CASES;
  return (await import("./memoryEvalCases")).MEMORY_EVAL_CASES;
}

async function database(): Promise<Executor> {
  const { getDb } = await import("../../db");
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
  return db as unknown as Executor;
}
const fail = (error: unknown): never => { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Something went wrong." }); };

async function panelFor(db: Executor, phone: unknown) {
  const settings = await readMemorySettings(db);
  const subjectKey = subjectPhone(phone);
  if (!subjectKey) return { subjectKey: null, readerOn: settings.enabled, open: [], closed: [], overdueIds: [] as number[] };
  const { open, closed } = await listRecordsForSubject(db, subjectKey);
  const now = Date.now();
  return { subjectKey, readerOn: settings.enabled, open, closed, overdueIds: open.filter(r => isOverdue(r, now)).map(r => r.id) };
}
const phoneOfSession = async (db: Executor, sessionId: number) =>
  rowsOf(await db.execute(sql`SELECT leadPhone FROM conversation_sessions WHERE id = ${sessionId} LIMIT 1`))[0]?.leadPhone ?? null;
const phoneOfBooking = async (db: Executor, bookingId: number) =>
  rowsOf(await db.execute(sql`SELECT customerPhone FROM bookings WHERE id = ${bookingId} LIMIT 1`))[0]?.customerPhone ?? null;

/** The item must belong to the person whose drawer is open (no editing other people's items by id). */
async function markFor(db: Executor, phone: unknown, input: { id: number; action: "done" | "wrong" }, by: string) {
  const subjectKey = subjectPhone(phone);
  const owner = rowsOf(await db.execute(sql`SELECT subjectKey FROM instinct_memory_records WHERE id = ${input.id} LIMIT 1`))[0]?.subjectKey ?? null;
  if (!subjectKey || owner !== subjectKey) throw new TRPCError({ code: "NOT_FOUND", message: "This memory item is not for this customer." });
  try { return await staffSetRecordStatus(db, { id: input.id, action: input.action, by }); } catch (error) { return fail(error); }
}

const markInput = z.object({ id: z.number().int().positive(), action: z.enum(["done", "wrong"]) });

export const instinctMemoryRouter = router({
  forConversation: opsChatProcedure.input(z.object({ sessionId: z.number().int().positive() }).strict()).query(async ({ input }) => {
    const db = await database();
    return panelFor(db, await phoneOfSession(db, input.sessionId));
  }),
  forBooking: bookingsAgentProcedure.input(z.object({ bookingId: z.number().int().positive() }).strict()).query(async ({ input }) => {
    const db = await database();
    return panelFor(db, await phoneOfBooking(db, input.bookingId));
  }),
  markFromConversation: opsChatProcedure.input(markInput.extend({ sessionId: z.number().int().positive() }).strict()).mutation(async ({ input, ctx }) => {
    const db = await database();
    const by = String((ctx as any).opsCaller?.name ?? "staff");
    const result = await markFor(db, await phoneOfSession(db, input.sessionId), input, by);
    console.log(`[instinct-memory] item ${input.id} marked ${input.action} by ${by}`);
    return result;
  }),
  markFromBooking: bookingsAgentProcedure.input(markInput.extend({ bookingId: z.number().int().positive() }).strict()).mutation(async ({ input, ctx }) => {
    const db = await database();
    const by = String(ctx.agent.agentName ?? "staff");
    const result = await markFor(db, await phoneOfBooking(db, input.bookingId), input, by);
    console.log(`[instinct-memory] item ${input.id} marked ${input.action} by ${by}`);
    return result;
  }),

  /** Settings box (admin only). */
  settings: adminAgentProcedure.query(async () => {
    const db = await database();
    const settings = await readMemorySettings(db);
    const counts = rowsOf(await db.execute(sql`SELECT status, COUNT(*) AS n FROM instinct_memory_records GROUP BY status`));
    const people = rowsOf(await db.execute(sql`SELECT COUNT(*) AS n FROM instinct_memory_progress`))[0]?.n ?? 0;
    const run = currentEvalRun();
    const evalAvailable = isStagingServer();
    return {
      ...settings,
      today: settings.state.usage[easternDate(Date.now())] ?? null,
      counts: Object.fromEntries(counts.map(row => [String(row.status), Number(row.n)])),
      people: Number(people),
      running: isMemoryReaderRunning(),
      runStartedAtMs: memoryReaderStartedAtMs(),
      serverNowMs: Date.now(),
      models: MEMORY_MODELS.map(id => ({ id, prices: MODEL_PRICES[id] })),
      maxDailyLimit: MAX_DAILY_LIMIT,
      runBlocked: process.env.PREVIEW_MODE === "true" ? "Run now is off on Preview (it shares the live database)." : null,
      evalAvailable,
      evalSets: evalAvailable ? { original: (await evalCases("original")).length, heldout: (await evalCases("heldout")).length } : null,
      judgeModel: JUDGE_MODEL,
      evalRun: run ? { id: run.id, set: run.set, model: run.model, factCheck: run.factCheck, status: run.status, startedAtMs: run.startedAtMs, finishedAtMs: run.finishedAtMs,
        total: run.total, done: run.scores.length, usage: run.usage, judgeUsage: run.judgeUsage, summary: summarize(run.scores, run.total, run.factCheck) } : null,
    };
  }),
  saveSettings: adminAgentProcedure.input(z.object({
    enabled: z.boolean(), dailyLimit: z.number().int().min(0).max(MAX_DAILY_LIMIT), model: z.enum(MEMORY_MODELS as [string, ...string[]]),
  }).strict()).mutation(async ({ input, ctx }) => {
    const db = await database();
    const saved = await saveMemorySettings(db, input);
    console.log(`[instinct-memory] ${ctx.agent.agentName} set reader ${saved.enabled ? "ON" : "off"}, ${saved.dailyLimit} calls/day, ${saved.model}`);
    return saved;
  }),
  /** Same work as the 5-minute run, started in the background (scheduled jobs are off on staging). */
  runNow: adminAgentProcedure.mutation(async ({ ctx }) => {
    if (process.env.PREVIEW_MODE === "true") throw new TRPCError({ code: "FORBIDDEN", message: "Run now is off on Preview (it shares the live database)." });
    const db = await database();
    const settings = await readMemorySettings(db);
    if (!settings.enabled) throw new TRPCError({ code: "BAD_REQUEST", message: "The memory reader is off. Switch it on first." });
    if (isMemoryReaderRunning()) throw new TRPCError({ code: "BAD_REQUEST", message: "A run is already going." });
    console.log(`[instinct-memory] Run now by ${ctx.agent.agentName}`);
    void runMemoryReader(db).catch(error => console.error("[instinct-memory] run failed:", error instanceof Error ? error.message : String(error)));
    return { started: true };
  }),
  /** One-time catch-up: people not read yet are read from N days back. Best used once, right after switching on. */
  catchUp: adminAgentProcedure.input(z.object({ days: z.number().int().min(1).max(90) }).strict()).mutation(async ({ input, ctx }) => {
    const db = await database();
    try {
      const state = await startCatchUp(db, input.days, ctx.agent.agentName ?? "admin");
      console.log(`[instinct-memory] catch-up of ${input.days} days by ${ctx.agent.agentName}`);
      return state;
    } catch (error) { return fail(error); }
  }),

  /** Quality check on invented conversations — staging only. */
  startEval: adminAgentProcedure.input(z.object({
    model: z.enum(MEMORY_MODELS as [string, ...string[]]), set: z.enum(["original", "heldout"]).default("original"), factCheck: z.boolean().default(true),
    limit: z.number().int().min(1).max(1000).optional(),
  }).strict())
    .mutation(async ({ input, ctx }) => {
      if (!isStagingServer()) throw new TRPCError({ code: "FORBIDDEN", message: "The memory quality check runs on the staging site only." });
      const cases = await evalCases(input.set);
      try {
        const run = startEvalRun({ model: input.model, cases, set: input.set, factCheck: input.factCheck, limit: input.limit });
        console.log(`[instinct-memory] quality check started by ${ctx.agent.agentName}: ${run.total} ${run.set} cases on ${run.model}${run.factCheck ? ` + fact check (${JUDGE_MODEL})` : ""}`);
        return { id: run.id, total: run.total };
      } catch (error) { return fail(error); }
    }),
  /** The full result of the latest quality check (for download). */
  evalResult: adminAgentProcedure.query(() => {
    if (!isStagingServer()) throw new TRPCError({ code: "FORBIDDEN", message: "The memory quality check runs on the staging site only." });
    const run = currentEvalRun();
    return run ? { ...run, summary: summarize(run.scores, run.total, run.factCheck) } : null;
  }),
});
