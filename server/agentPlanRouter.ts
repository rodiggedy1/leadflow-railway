/**
 * The buttons on an AI teammate's plan checklist (owner-approved 2026-12-23, ./maya/plans Phase 3): Retry step and Skip
 * step on a failed or interrupted step, and Stop plan. Each changes the plan only if nobody changed it meanwhile, so two
 * people pressing at once count once. Retry on a step that already did something needs the warning confirmed.
 */
import { z } from "zod";
import { getDb } from "./db";
import { opsChatProcedure, router } from "./_core/trpc";
import { retryStepChange, skipStepChange, stopPlanChange, updatePlan } from "./maya/plans";

async function db() {
  const database = await getDb();
  if (!database) throw new Error("DB unavailable");
  return database;
}
const caller = (ctx: unknown) => (ctx as { opsCaller?: { name?: string } }).opsCaller?.name || "Someone";
const broadcast = (event: string, data: Record<string, unknown>) => {
  void import("./sseBroadcast").then(({ broadcastOpsUpdate }) => broadcastOpsUpdate(event as never, data as never)).catch(() => undefined);
};
const step = z.object({ planId: z.number().int().positive(), step: z.number().int().min(1).max(10) });
/** The step the button made ready starts in the background (the button never waits for the AI). */
const startStep = (planId: number) => { void import("./maya/live").then(({ runPlanStepLive }) => runPlanStepLive(planId)).catch(() => undefined); };

export const agentPlanRouter = router({
  retryStep: opsChatProcedure.input(step.extend({ confirmRepeat: z.boolean().optional() })).mutation(async ({ input }) => {
    const done = await updatePlan(await db(), input.planId, (plan) => retryStepChange(plan, input.step, input.confirmRepeat === true, Date.now()), broadcast);
    if (!done.ok) return { ok: false as const, error: done.error };
    startStep(input.planId);
    return { ok: true as const };
  }),
  skipStep: opsChatProcedure.input(step).mutation(async ({ input, ctx }) => {
    const done = await updatePlan(await db(), input.planId, (plan) => skipStepChange(plan, input.step, caller(ctx), Date.now()), broadcast);
    if (!done.ok) return { ok: false as const, error: done.error };
    if (done.plan.queuedAtMs) startStep(input.planId);
    return { ok: true as const };
  }),
  stop: opsChatProcedure.input(z.object({ planId: z.number().int().positive() })).mutation(async ({ input, ctx }) => {
    const done = await updatePlan(await db(), input.planId, (plan) => stopPlanChange(plan, caller(ctx)), broadcast);
    return done.ok ? { ok: true as const } : { ok: false as const, error: done.error };
  }),
});
