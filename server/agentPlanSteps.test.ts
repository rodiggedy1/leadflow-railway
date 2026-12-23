/**
 * One step per turn for AI teammates' plans (owner-approved 2026-12-23, server/maya/plans.ts Phase 3): the rules on their
 * own, offline. The whole flow on a real local database is in agentPlanSteps.localdb.test.ts. Invented steps only.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  claimNextStep, endStepTurn, firstOpenStep, INTERRUPTED_NOTE, interruptedChange, newPlan, nextStepReady, NOT_STARTED_NOTE, PLAN_QUEUE_STALE_MS,
  PLAN_STEP_STALE_MS, planIsActive, planStepNote, recordStepAction, retryStepChange, skipStepChange, stepDoneBlocker, stopPlanChange, tickPlan, type AgentPlan,
} from "./maya/plans";
import { agentPlanFromMetadata, stepWaitingForPerson } from "../client/src/baseboard/AgentPlanSteps";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
const T = 1_000_000;
const running = (): AgentPlan => ({ ...newPlan("Plan", ["Text Team Alba", "Text Team Ana", "Remind Rohan at 4"], "Rohan Gilkes", 41), state: "running" });
const ok = <T,>(value: T | { error: string } | null): T => { if (!value || "error" in (value as object)) throw new Error(JSON.stringify(value)); return value as T; };

describe("a step is claimed by one turn", () => {
  it("claims the first open step; another turn can't while it's being done; the OK'd plan becomes running", () => {
    const claimed = ok(claimNextStep({ ...running(), state: "awaiting_ok" }, "run-a", T));
    expect(claimed).toMatchObject({ state: "running", current: { step: 1, runId: "run-a", startedAtMs: T }, queuedAtMs: null });
    expect(claimNextStep(claimed, "run-b", T)).toEqual({ error: "Step 1 is being done right now in another reply." });
    expect(ok(claimNextStep(claimed, "run-a", T)).current?.runId).toBe("run-a");
  });
  it("won't start a failed step (it waits for Retry or Skip), a stopped plan or a finished one", () => {
    const failed = ok(tickPlan(running(), 1, "failed", "no phone")).plan;
    expect(claimNextStep(failed, "run-a", T)).toMatchObject({ error: expect.stringContaining("Retry step or Skip step") });
    expect(claimNextStep({ ...running(), state: "stopped", stoppedBy: "Jo Park" }, "run-a", T)).toEqual({ error: "The plan was stopped by Jo Park." });
    expect(claimNextStep({ ...running(), state: "finished" }, "run-a", T)).toEqual({ error: "The plan isn't running." });
  });
});

describe("saved progress and \"done only when it worked\"", () => {
  it("records each action on the step being done, and keeps the step marked as worked on", () => {
    let plan = ok(claimNextStep(running(), "run-a", T));
    plan = recordStepAction(plan, "run-a", { tool: "text_team", ok: true, summary: "Texted Team Alba" }, T + 5)!;
    expect(plan.steps[0].actions).toEqual([{ tool: "text_team", ok: true, summary: "Texted Team Alba", attempt: 1 }]);
    expect(plan.current?.startedAtMs).toBe(T + 5);
    expect(recordStepAction(plan, "someone-else", { tool: "x", ok: true, summary: "x" }, T)).toBeNull();
  });
  it("a step whose action failed (and wasn't then done) can't be done; a later success clears it", () => {
    const step = { text: "Text Team Alba", status: "todo" as const, actions: [{ tool: "text_team", ok: false, summary: "No active team", attempt: 1 }] };
    expect(stepDoneBlocker(step)).toBe("text_team failed (No active team)");
    expect(stepDoneBlocker({ ...step, actions: [...step.actions, { tool: "text_team", ok: true, summary: "Texted", attempt: 1 }] })).toBeNull();
    // An earlier attempt's failure doesn't count after a Retry.
    expect(stepDoneBlocker({ ...step, attempt: 2 })).toBeNull();
  });
  it("a plan is finished only when every step is done or skipped", () => {
    let plan = running();
    for (const step of [1, 2]) plan = ok(tickPlan(plan, step, "done")).plan;
    plan = ok(tickPlan(plan, 3, "failed", "no phone")).plan;
    expect(plan.state).toBe("running");
    expect(planIsActive(plan)).toBe(true);
    expect(ok(tickPlan(plan, 3, "skipped")).plan.state).toBe("finished");
  });
});

describe("the end of a step's turn", () => {
  it("ticked: the next step is due to start now", () => {
    const plan = ok(tickPlan(ok(claimNextStep(running(), "run-a", T)), 1, "done")).plan;
    const ended = endStepTurn(plan, "run-a", null, T + 9, true)!;
    expect(ended).toMatchObject({ current: null, queuedAtMs: T + 9 });
    expect(nextStepReady(ended)).toBe(true);
  });
  it("not ticked, nothing failed: it waits (an answer from the requester); nothing starts by itself", () => {
    const ended = endStepTurn(ok(claimNextStep(running(), "run-a", T)), "run-a", null, T, false)!;
    expect(ended.steps[0].status).toBe("todo");
    expect(ended).toMatchObject({ current: null, queuedAtMs: null });
  });
  it("the turn failed, or an action failed and the step wasn't ticked: the step is failed with why", () => {
    const claimed = ok(claimNextStep(running(), "run-a", T));
    expect(endStepTurn(claimed, "run-a", "the AI service is busy", T, false)!.steps[0]).toMatchObject({ status: "failed", note: "Couldn't finish: the AI service is busy" });
    const tried = recordStepAction(claimed, "run-a", { tool: "text_team", ok: false, summary: "No active team" }, T)!;
    expect(endStepTurn(tried, "run-a", null, T, false)!.steps[0]).toMatchObject({ status: "failed", note: "text_team failed (No active team)" });
    expect(endStepTurn(claimed, "another-run", null, T, false)).toBeNull();
  });
  it("a waiting step (a call under way) doesn't start the next one", () => {
    const plan = ok(tickPlan(ok(claimNextStep(running(), "run-a", T)), 1, "waiting", "calling now")).plan;
    const ended = endStepTurn(plan, "run-a", null, T, true)!;
    expect(ended.queuedAtMs).toBeNull();
    expect(nextStepReady(ended)).toBe(false);
  });
});

describe("Retry step, Skip step, Stop plan", () => {
  const failedWithText = (): AgentPlan => {
    const plan = recordStepAction(ok(claimNextStep(running(), "run-a", T)), "run-a", { tool: "text_team", ok: true, summary: "Texted Team Alba: \"Gate code 4321\"" }, T)!;
    return ok(tickPlan(plan, 1, "failed", "no team Zed")).plan;
  };
  it("Retry: only the failed next step; a step that already did something needs the warning confirmed", () => {
    const plan = { ...failedWithText(), current: null };
    expect(retryStepChange(plan, 1, false, T)).toEqual({ error: "This step already did: Texted Team Alba: \"Gate code 4321\". Retrying could do it twice. Confirm to retry." });
    const retried = ok(retryStepChange(plan, 1, true, T));
    expect(retried.steps[0]).toMatchObject({ status: "todo", attempt: 2 });
    expect(retried.steps[0].note).toBeUndefined();
    expect(retried.queuedAtMs).toBe(T);
    // Pressed again: the step is no longer failed, so it counts once.
    expect(retryStepChange(retried, 1, true, T)).toEqual({ error: "That step isn't waiting for a retry." });
    expect(retryStepChange(plan, 2, true, T)).toEqual({ error: "Only the next step of the plan can be retried." });
  });
  it("the retry's note says what the step already did and not to repeat it", () => {
    const retried = ok(retryStepChange({ ...failedWithText(), current: null }, 1, true, T));
    const note = planStepNote(retried, 0);
    expect(note).toContain("[Your plan: step 1 now]");
    expect(note).toContain("Do only step 1: \"Text Team Alba\".");
    expect(note).toContain("Earlier tries of this step already did:\n- Texted Team Alba: \"Gate code 4321\"\nDon't do those again: do only what is still missing.");
    expect(note).toContain("Don't start the next step: it starts by itself.");
  });
  it("Skip: the failed next step is skipped and the next one is due to start; Stop: nothing more starts", () => {
    const skipped = ok(skipStepChange({ ...failedWithText(), current: null }, 1, "Jo Park", T));
    expect(skipped.steps[0]).toMatchObject({ status: "skipped", note: "Skipped by Jo Park" });
    expect(skipped.queuedAtMs).toBe(T);
    expect(skipStepChange(skipped, 1, "Jo Park", T)).toMatchObject({ error: expect.any(String) });
    const stopped = ok(stopPlanChange(skipped, "Jo Park"));
    expect(stopped).toMatchObject({ state: "stopped", stoppedBy: "Jo Park", current: null, queuedAtMs: null });
    expect(planIsActive(stopped)).toBe(false);
    expect(stopPlanChange(stopped, "Jo Park")).toEqual({ error: "This plan isn't running." });
    expect(retryStepChange(stopped, 2, true, T)).toEqual({ error: "This plan was stopped." });
  });
});

describe("a restart", () => {
  it("a step being done with no progress for 15 minutes: interrupted, may be partly done; never redone on its own", () => {
    const claimed = ok(claimNextStep(running(), "run-a", T));
    expect(interruptedChange(claimed, T + PLAN_STEP_STALE_MS - 1)).toBeNull();
    const marked = interruptedChange(claimed, T + PLAN_STEP_STALE_MS + 1)!;
    expect(marked.steps[0]).toMatchObject({ status: "failed", note: INTERRUPTED_NOTE });
    expect(marked.current).toBeNull();
    expect(nextStepReady(marked)).toBe(false);
  });
  it("a next step due to start that never did: waits for a person (nothing of it was done)", () => {
    const queued = endStepTurn(ok(tickPlan(ok(claimNextStep(running(), "run-a", T)), 1, "done")).plan, "run-a", null, T, true)!;
    expect(interruptedChange(queued, T + PLAN_QUEUE_STALE_MS - 1)).toBeNull();
    const marked = interruptedChange(queued, T + PLAN_QUEUE_STALE_MS + 1)!;
    expect(marked.steps[1]).toMatchObject({ status: "failed", note: NOT_STARTED_NOTE });
    expect(marked.queuedAtMs).toBeNull();
    expect(interruptedChange({ ...queued, state: "stopped" }, T + PLAN_STEP_STALE_MS * 9)).toBeNull();
  });
  it("first open step skips done and skipped ones", () => {
    const plan = ok(tickPlan(ok(tickPlan(running(), 1, "done")).plan, 2, "skipped")).plan;
    expect(firstOpenStep(plan)).toBe(2);
  });
});

describe("rollback safety: the older version reads these plans", () => {
  it("step statuses stay within the old set; new information is in new fields only", () => {
    const plan = endStepTurn(recordStepAction(ok(claimNextStep(running(), "run-a", T)), "run-a", { tool: "text_team", ok: true, summary: "Texted" }, T)!, "run-a", "x", T, false)!;
    for (const step of plan.steps) expect(["todo", "waiting", "done", "failed", "skipped"]).toContain(step.status);
    expect(Object.keys(plan).sort()).toEqual(["current", "intro", "queuedAtMs", "requestId", "requester", "state", "steps"]);
  });
});

describe("the checklist's buttons", () => {
  it("the page reads the step being done, what a step already did and who stopped it; old plans read as before", () => {
    const plan = recordStepAction(ok(claimNextStep(running(), "run-a", T)), "run-a", { tool: "text_team", ok: true, summary: "Texted Team Alba" }, T)!;
    const view = agentPlanFromMetadata(JSON.stringify({ agentPlan: plan }))!;
    expect(view.currentStep).toBe(1);
    expect(view.steps[0].done).toEqual(["Texted Team Alba"]);
    expect(agentPlanFromMetadata(JSON.stringify({ agentPlan: { ...plan, state: "stopped", stoppedBy: "Jo Park", current: null } }))).toMatchObject({ state: "stopped", stoppedBy: "Jo Park" });
    expect(agentPlanFromMetadata(JSON.stringify({ agentPlan: newPlan("Plan", ["a", "b"], "Rohan Gilkes") }))).toEqual({ intro: "Plan", state: "awaiting_ok",
      steps: [{ text: "a", status: "todo", note: null }, { text: "b", status: "todo", note: null }] });
  });
  it("Retry step / Skip step show only for the failed next step of a running plan nobody is working on", () => {
    const failed = agentPlanFromMetadata(JSON.stringify({ agentPlan: ok(tickPlan(running(), 1, "failed", "x")).plan }))!;
    expect(stepWaitingForPerson(failed)).toBe(1);
    expect(stepWaitingForPerson({ ...failed, currentStep: 1 })).toBeNull();
    expect(stepWaitingForPerson({ ...failed, state: "stopped" })).toBeNull();
    expect(stepWaitingForPerson(agentPlanFromMetadata(JSON.stringify({ agentPlan: running() }))!)).toBeNull();
  });
  it("the buttons: in-card warning before a Retry that could repeat something, confirm before Stop plan", () => {
    const page = read("../client/src/baseboard/AgentPlanSteps.tsx");
    expect(page).toContain("trpc.agentPlan.retryStep.useMutation");
    expect(page).toContain("trpc.agentPlan.skipStep.useMutation");
    expect(page).toContain("trpc.agentPlan.stop.useMutation");
    expect(page).toContain("Retrying could do it twice.");
    expect(page).toContain("retry.mutate({ planId, step: waiting, confirmRepeat: true })");
    expect(page).toContain("Stop this plan? No more steps will start.");
  });
  it("the buttons' server side and the minute check are wired in, the minute check in its own try", () => {
    expect(read("./routers.ts")).toContain("  agentPlan: agentPlanRouter,");
    const router = read("./agentPlanRouter.ts");
    for (const name of ["retryStep:", "skipStep:", "stop:"]) expect(router).toContain(name);
    expect(router).toContain("retryStepChange(plan, input.step, input.confirmRepeat === true, Date.now())");
    const cron = read("./internalCron.ts");
    expect(cron).toMatch(/try \{\n\s+const \{ markInterruptedPlanStepsLive \} = await import\("\.\/maya\/live"\);\n\s+const marked = await markInterruptedPlanStepsLive\(\);[\s\S]{0,200}\} catch \(err\) \{\n\s+console\.error\("\[InternalCron\] AI plan check failed:", err\);/);
  });
});
