/**
 * Plans for multi-step requests (owner-approved 2026-12-19): "the agent should create a task list as well, and check each
 * one off", "it will create this first and show me and then confirm with me before proceeding", shown as a plain list.
 * Offline, invented people and teams, fakes only: nothing is ever sent or called. The whole flow on a real local database
 * is in agentPlans.localdb.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { afterCallNote, cleanSteps, newPlan, planBody, planFromMetadata, planIsActive, planLines, tickPlan, PLAN_MAX_STEPS } from "./maya/plans";
import { watchAgentCall, type AgentCallCheck } from "./maya/calls";
import { createMayaTools } from "./maya/tools";
import type { ChatRow } from "./maya/chat";
import { agentPlanDoneFromMetadata, agentPlanFromMetadata } from "../client/src/baseboard/AgentPlanSteps";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
const STEPS = ["Call Casey Lark: Team Alba is outside", "Text Team Alba what Casey says", "Remind Rohan at 4 to check it's done"];

describe("the plan itself", () => {
  it("takes 2 to 10 short steps and drops list marks the AI may add", () => {
    expect(cleanSteps(["1. Call Casey", "- Text Team Alba", "☐ Remind Rohan"])).toEqual({ ok: true, steps: ["Call Casey", "Text Team Alba", "Remind Rohan"] });
    expect(cleanSteps(["Call Casey"])).toMatchObject({ ok: false, error: expect.stringMatching(/one-step request, just do it/) });
    expect(cleanSteps(Array.from({ length: PLAN_MAX_STEPS + 1 }, (_, i) => `Step ${i}`))).toMatchObject({ ok: false });
    expect(cleanSteps("not a list")).toMatchObject({ ok: false });
  });
  it("reads as the owner's plain list: the teammate's words, then ☐ lines", () => {
    const plan = newPlan("Here's my plan, @Rohan Gilkes. OK to go ahead?", STEPS, "Rohan Gilkes", 41);
    expect(plan).toMatchObject({ state: "awaiting_ok", requester: "Rohan Gilkes", requestId: 41 });
    expect(planBody(plan)).toBe("Here's my plan, @Rohan Gilkes. OK to go ahead?\n\n☐ Call Casey Lark: Team Alba is outside\n☐ Text Team Alba what Casey says\n☐ Remind Rohan at 4 to check it's done");
  });
  it("ticks steps: running while anything is left, finished when nothing is", () => {
    let plan = newPlan("Plan", STEPS, "Rohan Gilkes");
    const waiting = tickPlan(plan, 1, "waiting", "calling now");
    expect(waiting).toMatchObject({ ok: true, plan: { state: "running" } });
    plan = (waiting as { plan: typeof plan }).plan;
    expect(planLines(plan).split("\n")[0]).toBe("⏳ Call Casey Lark: Team Alba is outside (calling now)");
    for (const step of [1, 2]) plan = (tickPlan(plan, step, "done") as { plan: typeof plan }).plan;
    expect(plan.state).toBe("running");
    plan = (tickPlan(plan, 3, "failed", "no phone saved") as { plan: typeof plan }).plan;
    // Phase 3 (owner-approved 2026-12-23): a failed step keeps the plan open for Retry step or Skip step.
    expect(plan.state).toBe("running");
    expect(planLines(plan)).toBe("✅ Call Casey Lark: Team Alba is outside\n✅ Text Team Alba what Casey says\n⚠️ Remind Rohan at 4 to check it's done (no phone saved)");
    expect((tickPlan(plan, 3, "skipped") as { plan: typeof plan }).plan.state).toBe("finished");
    expect(tickPlan(plan, 4, "done")).toMatchObject({ ok: false, error: "There is no step 4; the plan has 3." });
    expect(tickPlan(plan, 1, "maybe" as never)).toMatchObject({ ok: false });
  });
  it("is read back from the message's metadata; only waiting-for-OK and running plans are active", () => {
    const plan = newPlan("Plan", STEPS, "Rohan Gilkes");
    expect(planFromMetadata(JSON.stringify({ mayaActions: [], agentPlan: plan }))).toEqual(plan);
    expect(planFromMetadata(JSON.stringify({ agentCall: {} }))).toBeNull();
    expect(planFromMetadata("not json")).toBeNull();
    expect(planIsActive(plan)).toBe(true);
    expect(planIsActive({ ...plan, state: "running" })).toBe(true);
    expect(planIsActive({ ...plan, state: "finished" })).toBe(false);
    expect(planIsActive({ ...plan, state: "replaced" })).toBe(false);
  });
  it("after a call, the teammate is told the outcome, the transcript and the plan as it stands", () => {
    const plan = (tickPlan(newPlan("Plan", STEPS, "Rohan Gilkes"), 1, "waiting") as { plan: ReturnType<typeof newPlan> }).plan;
    const note = afterCallNote({ personName: "Casey Lark", outcomeText: "Outcome: completed. She's coming down.", transcript: "AI: Hi\nUser: Coming down", plan, requester: "Rohan Gilkes" });
    expect(note).toContain("[The call to Casey Lark has ended. Outcome: completed. She's coming down.]");
    expect(note).toContain("User: Coming down");
    expect(note).toContain("⏳ Call Casey Lark: Team Alba is outside");
    expect(note).toContain("tell @Rohan Gilkes in one short line how it went. Don't start the next step: it starts by itself.");
  });
});

describe("the page shows the list", () => {
  it("reads the plan from the message (bad data shows the plain message instead)", () => {
    const plan = newPlan("Here's my plan.", STEPS, "Rohan Gilkes");
    expect(agentPlanFromMetadata(JSON.stringify({ agentPlan: plan }))).toEqual({ intro: "Here's my plan.", state: "awaiting_ok",
      steps: STEPS.map((text) => ({ text, status: "todo", note: null })) });
    expect(agentPlanFromMetadata(JSON.stringify({ agentPlan: { steps: [] } }))).toBeNull();
    expect(agentPlanFromMetadata(null)).toBeNull();
    expect(agentPlanFromMetadata("{")).toBeNull();
  });
  it("the \"all done\" message shows the same list, every box ticked; any other message shows none", () => {
    const steps = STEPS.map((text) => ({ text, status: "done" }));
    expect(agentPlanDoneFromMetadata(JSON.stringify({ mayaActions: [], agentPlanDone: { steps } }))).toEqual({ intro: "", state: "finished",
      steps: STEPS.map((text) => ({ text, status: "done", note: null })) });
    expect(agentPlanDoneFromMetadata(JSON.stringify({ mayaActions: [] }))).toBeNull();
    expect(agentPlanDoneFromMetadata(JSON.stringify({ agentPlanDone: { steps: [] } }))).toBeNull();
    expect(agentPlanDoneFromMetadata(null)).toBeNull();
    expect(agentPlanDoneFromMetadata("{")).toBeNull();
  });
  it("under the teammate's words in the board's chat (no card)", () => {
    const page = read("../client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const agentPlan = agentPlanFromMetadata(message.metadata) ?? agentMorningFromMetadata(message.metadata);");
    expect(page).toContain("<AgentPlanSteps plan={agentPlan} planId={agentPlanFromMetadata(message.metadata) ? message.id : undefined} />");
    // The "all done" message: the teammate's words, then the same list with every box ticked (owner, 2026-12-19).
    expect(page).toContain("const planDone = agentPlan ? null : agentPlanDoneFromMetadata(message.metadata);");
    expect(page).toContain("<p>{renderMessageBody(message.body, mentionPattern)}</p><AgentPlanSteps plan={planDone} />");
    const css = read("../client/src/baseboard/agent-plan.css");
    for (const rule of css.split("}").map((r) => r.trim()).filter((r) => r && !r.startsWith("/*"))) expect(rule.startsWith(".bb-agent-plan")).toBe(true);
  });
});

describe("the tools: plan first, OK, then the steps", () => {
  const message: ChatRow = { id: 41, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Rohan Gilkes", authorRole: "office",
    body: "@Maya call Casey Lark, then text Team Alba what she says", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date() };
  const noDb = { select: () => { throw new Error("no database in this test"); }, insert: () => { throw new Error("no database in this test"); } };

  it("plan_steps saves the steps for the reply; in that turn nothing else that acts is done", async () => {
    const tools = await createMayaTools(noDb, message, {});
    expect(tools.planProposal()).toBeNull();
    const planned = await tools.run("plan_steps", { steps: STEPS });
    expect(planned.output).toMatchObject({ planned: true, steps: 3, next: expect.stringContaining("ask them to OK it") });
    expect(tools.planProposal()).toEqual(STEPS);
    for (const name of ["call_person", "text_team", "text_customer", "set_reminder", "change_booking", "create_task"]) {
      const refused = await tools.run(name, { phone: "2025550199", text: "x", personName: "Casey Lark", team: "Alba" });
      expect(refused.output).toEqual({ error: "Wait for their OK first: your plan is shown to them with your reply, and nothing is done until they OK it." });
    }
    expect((await tools.run("plan_steps", { steps: ["only one"] })).output).toMatchObject({ error: expect.any(String) });
  });
  it("the AI is told how: plan first for two or more things, wait for the OK, one step per turn, tick each step", async () => {
    const { definitions } = await createMayaTools(noDb, message, {});
    const plan = definitions.find((tool) => tool.name === "plan_steps")!.description!;
    expect(plan).toContain("two or more things to do");
    expect(plan).toContain("FIRST write the steps");
    expect(plan).toContain("asks them to OK it");
    expect(plan).toContain("A one-step request needs no plan.");
    const tick = definitions.find((tool) => tool.name === "tick_step")!.description!;
    expect(tick).toContain("when the call ends you're told how it went");
    expect(tick).toContain("done only once what it needed has worked");
    expect(tick).toContain("Then stop: write one short line, and the next step starts by itself.");
    expect(plan).toContain("do step 1 only and tick it with tick_step: each next step starts by itself in its own turn, one step per turn.");
  });
});

describe("a call in a running plan wakes the teammate when it ends", () => {
  const done: AgentCallCheck = { status: "completed", endedReason: null, summary: "She's coming down.", transcript: "AI: Hi", durationSeconds: 30, recordingUrl: null };
  const call = { vapiCallId: "call-invented", personName: "Casey Lark", phone: "+12025550199", requester: "Rohan Gilkes" };
  const quick = { sleep: async () => undefined, now: (() => { let t = 0; return () => (t += 1000); })(), forMs: 60_000 };

  it("after the call's message is posted (the recording and transcript first, then the next steps)", async () => {
    const order: string[] = [];
    const then = vi.fn(async (result: AgentCallCheck | null) => { order.push(`then:${result?.status}`); });
    expect(await watchAgentCall(call, { ...quick, check: async () => done, post: async () => { order.push("post"); }, then })).toBe("posted");
    expect(order).toEqual(["post", "then:completed"]);
  });
  it("also when nobody answers; not when the message back couldn't be saved; a failure in the next steps is only logged", async () => {
    const then = vi.fn(async () => undefined);
    await watchAgentCall(call, { ...quick, check: async () => ({ ...done, status: "no_answer" }), post: async () => undefined, then });
    expect(then).toHaveBeenCalledWith(expect.objectContaining({ status: "no_answer" }));
    then.mockClear();
    expect(await watchAgentCall(call, { ...quick, check: async () => done, post: async () => { throw new Error("db down"); }, then })).toBe("post_failed");
    expect(then).not.toHaveBeenCalled();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await watchAgentCall(call, { ...quick, check: async () => done, post: async () => undefined, then: async () => { throw new Error("AI down"); } })).toBe("posted");
    error.mockRestore();
  });
  it("wired live: only a call made while a plan is in progress wakes the teammate (a plain call works as before)", () => {
    const tools = read("maya/tools.ts");
    expect(tools).toContain("const inPlan = deps.continueAfterCall ? await activePlanFor(db, planPlace, teammateName).catch(() => null) : null;");
    expect(tools).toContain("...(then ? { then } : {})");
    expect(read("maya/live.ts")).toContain("continueAfterCall: async (note) => { await continueAfterCall(db, message, teammate, deps, note); }");
    const calls = read("maya/calls.ts");
    expect(calls).toContain("await runThen(deps.then, result);");
  });
});
