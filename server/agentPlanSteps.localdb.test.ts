// One step per turn for AI teammates' plans (owner-approved 2026-12-23, server/maya/plans.ts Phase 3) on a REAL local
// TiDB: each step runs in its own turn and starts by itself, progress is saved after each action, a step is only done when
// what it needed worked, Retry step / Skip step on a failed or interrupted step (Retry warns when the step already did
// something; two presses count once), Stop plan, and a restart never redoes a step on its own.
// Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>). The AI, the
// texts and the team list are test doubles: nothing leaves this machine. Invented people, teams and numbers.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })), append: vi.fn(async () => undefined) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./teamPhones", () => ({ listTeamPhones: async () => [{ teamId: 1, teamName: "Team Alba", linked: true, phone: "(202) 555-0111" }, { teamId: 2, teamName: "Team Ana", linked: true, phone: "(202) 555-0122" }] }));

import { answerAsMaya, continueAfterCall, runPlanStep, type MayaClient, type MayaDeps } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { INTERRUPTED_NOTE, markInterruptedSteps, NOT_STARTED_NOTE, PLAN_STEP_STALE_MS, planFromMetadata, retryStepChange, skipStepChange, stopPlanChange, updatePlan, type AgentPlan } from "./maya/plans";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
// Friday 2026-12-19, 10:00 AM in New York.
const NOW = Date.parse("2026-12-19T15:00:00Z");

type Scripted = Record<string, unknown> | (() => Promise<void>);
const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Scripted[] = [];
const aiCalls: any[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  aiCalls.push(JSON.parse(JSON.stringify(params)));
  // A scripted side effect (a person pressing a button while the AI works) runs first, then the next answer.
  while (typeof script[0] === "function") await (script.shift() as () => Promise<void>)();
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const broadcast = vi.fn();
const deps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async () => "You are Maya.",
  tools: (message, teammate, planRun) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push },
    continueAfterCall: async (note) => { await continueAfterCall(db, message, teammate, deps, note); }, planRun }),
  broadcast, push: vi.fn(async () => undefined),
};
// A deps whose next steps don't start by themselves (they're collected, to start by hand).
const queued: Array<() => Promise<void>> = [];
const manual: MayaDeps = { ...deps, schedulePlanStep: (job) => { queued.push(job); } };

async function say(author: string, body: string): Promise<number> {
  const [result]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', ?, 'office', ?)", [author, body]);
  return Number(result.insertId);
}
async function messages(): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, authorName, authorRole, body, metadata, quickAction FROM ops_chat_messages ORDER BY id");
  return rows;
}
const planOf = async (): Promise<{ id: number; plan: AgentPlan }> => {
  const row = (await messages()).filter((m) => planFromMetadata(m.metadata)).at(-1);
  return { id: Number(row.id), plan: planFromMetadata(row.metadata)! };
};
const statuses = async () => (await planOf()).plan.steps.map((step) => step.status);
const lastNote = () => JSON.stringify(aiCalls.at(-1).messages.at(-1));
const FIVE = ["Text Team Alba the gate code", "Text Team Ana the gate code", "Remind Rohan at 4 to check", "Text Team Alba thanks", "Remind Jo at 5"];

/** The request and the plan, then the OK with step 1 done in that turn (as before). `stepOne` is the OK turn's answers. */
async function startPlan(steps: string[], stepOne: Scripted[], using: MayaDeps = deps): Promise<void> {
  script.push(toolUse("plan_steps", { steps }), said("Here's my plan, @Rohan. OK?"));
  expect(await answerAsMaya(db, await say("Rohan Gilkes", "@Maya a few things for the gate code"), using)).toBe("answered");
  script.push(...stepOne);
  expect(await answerAsMaya(db, await say("Rohan Gilkes", "Yes go ahead"), using)).toBe("answered");
}

run("one step per turn on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM agents");
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Rohan Gilkes', 'rohan@example.invalid', 'x', 1), ('Jo Park', 'jo@example.invalid', 'x', 1)");
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM ops_reminders");
    script.length = 0; aiCalls.length = 0; queued.length = 0;
    fakes.sendSms.mockClear();
  });
  afterAll(async () => { await pool?.end(); });

  it("1. a 5-step plan: each step in its own turn, started by itself, told to do only that step, progress saved after each action", async () => {
    await startPlan(FIVE, [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba."),
      toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }), toolUse("tick_step", { step: 2, result: "done" }), said("Texted Team Ana."),
      toolUse("set_reminder", { text: "check the gate code went out", at: "2026-12-19 16:00" }), toolUse("tick_step", { step: 3, result: "done" }), said("Reminder set."),
      toolUse("text_team", { team: "Alba", text: "Thanks!" }), toolUse("tick_step", { step: 4, result: "done" }), said("Thanked Team Alba."),
      toolUse("set_reminder", { text: "@Jo Park check the gate", at: "2026-12-19 17:00" }), toolUse("tick_step", { step: 5, result: "done" }), said("All done @Rohan 🙌")]);
    expect(script).toHaveLength(0);
    expect(await statuses()).toEqual(["done", "done", "done", "done", "done"]);
    const { plan } = await planOf();
    expect(plan.state).toBe("finished");
    expect(plan.current ?? null).toBeNull();
    expect(plan.steps.map((step) => step.actions?.map((action) => `${action.tool}:${action.ok}`))).toEqual([["text_team:true"], ["text_team:true"], ["set_reminder:true"], ["text_team:true"], ["set_reminder:true"]]);
    // Steps 2 to 5 each began with "do only this step".
    const starts = aiCalls.map((call) => JSON.stringify(call.messages.at(-1))).filter((text) => text.includes("[Your plan: step"));
    expect(starts.map((text) => text.match(/Do only step (\d)/)?.[1])).toEqual(["2", "3", "4", "5"]);
    expect(fakes.sendSms).toHaveBeenCalledTimes(3);
    // A short line per step, then "all done" with the ticked list.
    const all = await messages();
    expect(all.slice(-5).map((m) => m.body)).toEqual(["Texted Team Alba.", "Texted Team Ana.", "Reminder set.", "Thanked Team Alba.", "All done @Rohan Gilkes 🙌"]);
    expect(JSON.parse(all.at(-1).metadata).agentPlanDone.steps).toHaveLength(5);
  }, 60_000);

  it("2. once a step is ticked nothing more is done in that turn; a step whose action failed can't be ticked done", async () => {
    await startPlan(FIVE.slice(0, 3), [
      toolUse("text_team", { team: "Zed", text: "Gate code is 4321." }),
      toolUse("tick_step", { step: 1, result: "done" }),
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }),
      toolUse("tick_step", { step: 1, result: "done" }),
      toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }),
      said("Texted Team Alba."),
      toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }), toolUse("tick_step", { step: 2, result: "failed", note: "Ana's phone is off" }), said("Couldn't text Ana.")]);
    const refusals = aiCalls.flatMap((call) => call.messages.at(-1).content ?? []).filter((block: any) => block.type === "tool_result").map((block: any) => String(block.content));
    expect(refusals.some((text) => text.includes("Not ticked: text_team failed (No active team is called") && text.includes("Zed"))).toBe(true);
    expect(refusals.some((text) => text.includes("step 1 is ticked. Stop here"))).toBe(true);
    // Team Alba once (step 1), Team Ana once (step 2's own turn).
    expect(fakes.sendSms).toHaveBeenCalledTimes(2);
    // Step 2 failed: the chain stops there, waiting for Retry step or Skip step; step 3 never started.
    expect(await statuses()).toEqual(["done", "failed", "todo"]);
    const { plan } = await planOf();
    expect(plan.state).toBe("running");
    expect(plan.queuedAtMs ?? null).toBeNull();
    expect(script).toHaveLength(0);
  }, 60_000);

  it("3. a failed step: Retry step reruns only it (told what's left), then the plan carries on and finishes", async () => {
    await startPlan(FIVE.slice(0, 3), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba."),
      toolUse("text_team", { team: "Zed", text: "Gate code is 4321." }), said("Hmm, no team Zed.")]);
    // Step 2's action failed and it wasn't ticked: it is marked failed with why, and the chain stops.
    expect(await statuses()).toEqual(["done", "failed", "todo"]);
    const { id, plan } = await planOf();
    expect(plan.steps[1].note).toContain("text_team failed");
    // Retry: nothing of step 2 worked, so no warning is needed.
    expect(await updatePlan(db, id, (current) => retryStepChange(current, 2, false, Date.now()), broadcast)).toMatchObject({ ok: true });
    script.push(
      toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }), toolUse("tick_step", { step: 2, result: "done" }), said("Texted Team Ana."),
      toolUse("set_reminder", { text: "check the gate", at: "2026-12-19 16:00" }), toolUse("tick_step", { step: 3, result: "done" }), said("All done."));
    expect(await runPlanStep(db, id, deps)).toBe("answered");
    const retryNote = JSON.stringify(aiCalls.at(-6).messages.at(-1));
    expect(retryNote).toContain("Do only step 2");
    expect(retryNote).toContain("This is a retry. Earlier tries of this step did nothing that worked.");
    expect(await statuses()).toEqual(["done", "done", "done"]);
    const after = (await planOf()).plan;
    expect(after.state).toBe("finished");
    expect(after.steps[1].attempt).toBe(2);
    expect(after.steps[1].actions?.map((action) => `${action.tool}:${action.ok}:${action.attempt}`)).toEqual(["text_team:false:1", "text_team:true:2"]);
  }, 60_000);

  it("4. Retry on a step that already did something warns first; confirmed, the teammate is told not to repeat it", async () => {
    await startPlan(FIVE.slice(0, 2), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }),
      toolUse("text_team", { team: "Zed", text: "Gate code is 4321." }),
      toolUse("tick_step", { step: 1, result: "failed", note: "no team Zed" }), said("Texted Alba, but there's no team Zed.")]);
    const { id } = await planOf();
    const unconfirmed = await updatePlan(db, id, (current) => retryStepChange(current, 1, false, Date.now()), broadcast);
    expect(unconfirmed).toMatchObject({ ok: false, error: expect.stringMatching(/^This step already did: Texted Team Alba.*Retrying could do it twice\. Confirm to retry\.$/) });
    expect(await statuses()).toEqual(["failed", "todo"]);
    expect(await updatePlan(db, id, (current) => retryStepChange(current, 1, true, Date.now()), broadcast)).toMatchObject({ ok: true });
    script.push(toolUse("tick_step", { step: 1, result: "skipped", note: "Alba already has it" }), said("Alba already had it."),
      toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }), toolUse("tick_step", { step: 2, result: "done" }), said("All done."));
    await runPlanStep(db, id, deps);
    const note = JSON.stringify(aiCalls.at(-5).messages.at(-1));
    expect(note).toContain("Earlier tries of this step already did:");
    expect(note).toContain("Texted Team Alba");
    expect(note).toContain("Don't do those again: do only what is still missing.");
    expect(fakes.sendSms).toHaveBeenCalledTimes(2);
    expect(await statuses()).toEqual(["skipped", "done"]);
  }, 60_000);

  it("5. two people pressing Retry at once count once, and two starts of the same step run it once", async () => {
    await startPlan(FIVE.slice(0, 2), [toolUse("text_team", { team: "Zed", text: "x" }), said("No team Zed.")]);
    const { id } = await planOf();
    const presses = await Promise.all([1, 2, 3].map(() => updatePlan(db, id, (current) => retryStepChange(current, 1, false, Date.now()), broadcast)));
    expect(presses.filter((press) => press.ok)).toHaveLength(1);
    expect((await planOf()).plan.steps[0].attempt).toBe(2);
    script.push(toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba."));
    const starts = await Promise.all([runPlanStep(db, id, manual), runPlanStep(db, id, manual)]);
    expect(starts.filter((outcome) => outcome === "skipped")).toHaveLength(1);
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    expect(await statuses()).toEqual(["done", "todo"]);
    expect(queued).toHaveLength(1);
  }, 60_000);

  it("6. Skip step marks ➖ and the plan carries on with the next step", async () => {
    await startPlan(FIVE.slice(0, 2), [toolUse("text_team", { team: "Zed", text: "x" }), said("No team Zed.")]);
    const { id } = await planOf();
    const skipped = await updatePlan(db, id, (current) => skipStepChange(current, 1, "Jo Park", Date.now()), broadcast);
    expect(skipped).toMatchObject({ ok: true });
    expect((skipped as { plan: AgentPlan }).plan.queuedAtMs).toBeTruthy();
    script.push(toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }), toolUse("tick_step", { step: 2, result: "done" }), said("All done."));
    await runPlanStep(db, id, deps);
    const { plan } = await planOf();
    expect(plan.steps.map((step) => step.status)).toEqual(["skipped", "done"]);
    expect(plan.steps[0].note).toBe("Skipped by Jo Park");
    expect(plan.state).toBe("finished");
    // Skip and Retry only work on the failed next step: nothing to press now.
    expect(await updatePlan(db, id, (current) => skipStepChange(current, 2, "Jo Park", Date.now()), broadcast)).toMatchObject({ ok: false });
  }, 60_000);

  it("7. Stop plan: no further step starts, and the turn already under way can't do anything more", async () => {
    let planId = 0;
    await startPlan(FIVE.slice(0, 3), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba."),
      // Step 2's turn: Jo presses Stop plan while the AI is thinking, before its text goes.
      async () => { planId = (await planOf()).id; expect(await updatePlan(db, planId, (current) => stopPlanChange(current, "Jo Park"), broadcast)).toMatchObject({ ok: true }); },
      toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }), said("Stopped.")]);
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    expect(lastNote()).toContain("Jo Park stopped the plan");
    const { id, plan } = await planOf();
    expect(plan.state).toBe("stopped");
    expect(plan.stoppedBy).toBe("Jo Park");
    expect(plan.steps.map((step) => step.status)).toEqual(["done", "todo", "todo"]);
    expect((await messages()).find((m) => m.id === id).body).toContain("☐ Text Team Ana the gate code");
    // Nothing starts it again.
    expect(await runPlanStep(db, id, deps)).toBe("skipped");
    expect(await updatePlan(db, id, (current) => retryStepChange(current, 2, true, Date.now()), broadcast)).toMatchObject({ ok: false, error: "This plan was stopped." });
    // A later plain message from the requester doesn't pick it up (it's no longer active).
    expect(await answerAsMaya(db, await say("Rohan Gilkes", "thanks"), deps)).toBe("skipped");
  }, 60_000);

  it("8. a restart in the middle of a step: marked interrupted, never redone on its own; Retry then finishes it", async () => {
    await startPlan(FIVE.slice(0, 2), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba.")], manual);
    expect(queued).toHaveLength(1);
    const { id } = await planOf();
    // Step 2 starts, sends its text, then the server restarts before the turn ends (the AI never answers again).
    script.push(toolUse("text_team", { team: "Ana", text: "Gate code is 4321." }));
    expect(await runPlanStep(db, id, manual)).toBe("failed");
    // That failure is a crashed turn in this test; on a real restart nothing runs at all. Put the plan back as a restart leaves it.
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ agentPlan: { ...(await planOf()).plan,
      steps: (await planOf()).plan.steps.map((step, index) => index === 1 ? { ...step, status: "todo", note: undefined } : step),
      current: { step: 2, runId: "run-before-restart", startedAtMs: Date.now() } } }), id]);
    const sentBefore = fakes.sendSms.mock.calls.length;
    const callsBefore = aiCalls.length;
    // The minute check: too soon, nothing changes; after 15 minutes, interrupted (no AI call, nothing sent).
    expect(await markInterruptedSteps(db, Date.now(), broadcast)).toBe(0);
    expect(await markInterruptedSteps(db, Date.now() + PLAN_STEP_STALE_MS + 1000, broadcast)).toBe(1);
    expect(await markInterruptedSteps(db, Date.now() + PLAN_STEP_STALE_MS + 1000, broadcast)).toBe(0);
    const { plan } = await planOf();
    expect(plan.steps[1]).toMatchObject({ status: "failed", note: INTERRUPTED_NOTE });
    expect(plan.current ?? null).toBeNull();
    expect(aiCalls.length).toBe(callsBefore);
    expect(fakes.sendSms.mock.calls.length).toBe(sentBefore);
    // Its text already went, so Retry warns first.
    expect(await updatePlan(db, id, (current) => retryStepChange(current, 2, false, Date.now()), broadcast)).toMatchObject({ ok: false, error: expect.stringContaining("Texted Team Ana") });
    expect(await updatePlan(db, id, (current) => retryStepChange(current, 2, true, Date.now()), broadcast)).toMatchObject({ ok: true });
    script.push(toolUse("tick_step", { step: 2, result: "done", note: "already sent before the restart" }), said("All done."));
    await runPlanStep(db, id, deps);
    expect(await statuses()).toEqual(["done", "done"]);
  }, 60_000);

  it("9. a next step due to start when the server restarted waits for a person, never started by the minute check", async () => {
    await startPlan(FIVE.slice(0, 2), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba.")], manual);
    // The restart: the queued start is lost.
    queued.length = 0;
    const callsBefore = aiCalls.length;
    const queuedAt = (await planOf()).plan.queuedAtMs!;
    expect(queuedAt).toBe(NOW);
    expect(await markInterruptedSteps(db, queuedAt + 30_000, broadcast)).toBe(0);
    expect(await markInterruptedSteps(db, queuedAt + 3 * 60_000, broadcast)).toBe(1);
    const { plan } = await planOf();
    expect(plan.steps[1]).toMatchObject({ status: "failed", note: NOT_STARTED_NOTE });
    expect(plan.queuedAtMs ?? null).toBeNull();
    expect(aiCalls.length).toBe(callsBefore);
  }, 60_000);

  it("10. a step that needs the requester's answer asks and waits; their answer resumes it, then the next step starts", async () => {
    await startPlan(FIVE.slice(0, 2), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba."),
      said("@Rohan which code for Team Ana, 4321 or 9876?")]);
    // Nothing ticked: the plan waits for the answer (no next step queued, step 2 still to do, nobody on it).
    const waiting = (await planOf()).plan;
    expect(waiting.steps.map((step) => step.status)).toEqual(["done", "todo"]);
    expect(waiting.current ?? null).toBeNull();
    expect(waiting.queuedAtMs ?? null).toBeNull();
    script.push(toolUse("text_team", { team: "Ana", text: "Gate code is 9876." }), toolUse("tick_step", { step: 2, result: "done" }), said("All done @Rohan."));
    expect(await answerAsMaya(db, await say("Rohan Gilkes", "9876"), deps)).toBe("answered");
    expect(await statuses()).toEqual(["done", "done"]);
    expect(fakes.sendSms).toHaveBeenLastCalledWith(expect.objectContaining({ content: "Gate code is 9876." }));
  }, 60_000);

  it("12. while a step waits for Retry or Skip, other things the requester asks are still done (outside the plan)", async () => {
    await startPlan(FIVE.slice(0, 2), [toolUse("text_team", { team: "Zed", text: "x" }), said("No team Zed.")]);
    const before = (await planOf()).plan;
    expect(before.steps.map((step) => step.status)).toEqual(["failed", "todo"]);
    script.push(toolUse("text_team", { team: "Ana", text: "Running 10 minutes late is fine." }), toolUse("tick_step", { step: 1, result: "done" }), said("Done."));
    expect(await answerAsMaya(db, await say("Rohan Gilkes", "@Maya also tell Ana running late is fine"), deps)).toBe("answered");
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    // The tick was refused (the step waits for its buttons) and the plan is unchanged.
    expect(lastNote()).toContain("Not ticked: Step 1 failed and waits for someone to press Retry step or Skip step on the checklist.");
    const after = (await planOf()).plan;
    expect(after.steps.map((step) => step.status)).toEqual(["failed", "todo"]);
    expect(after.steps[0].actions).toEqual(before.steps[0].actions);
  }, 60_000);

  it("11. an AI failure in the middle of a step marks it failed with why and stops the chain", async () => {
    await startPlan(FIVE.slice(0, 3), [
      toolUse("text_team", { team: "Alba", text: "Gate code is 4321." }), toolUse("tick_step", { step: 1, result: "done" }), said("Texted Team Alba.")], manual);
    const { id } = await planOf();
    // Step 2's turn: the AI has no answer (an error).
    expect(await runPlanStep(db, id, manual)).toBe("failed");
    const { plan } = await planOf();
    expect(plan.steps.map((step) => step.status)).toEqual(["done", "failed", "todo"]);
    expect(plan.steps[1].note).toMatch(/^Couldn't finish: /);
    expect(plan.current ?? null).toBeNull();
    // The failure note is posted, as for any failed turn.
    expect((await messages()).some((m) => m.quickAction === "maya_failed")).toBe(true);
  }, 60_000);
});
