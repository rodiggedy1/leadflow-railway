// Agent plans for multi-step requests on a REAL local TiDB (owner-approved 2026-12-19): the plan is shown and OK'd first,
// then done step by step and ticked off, and a call wakes the teammate when it ends. Runs only when AGENT_PLANS_TEST_DB
// points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) that has the LeadFlow tables. The AI, the
// call, the texts and the team list are test doubles: nothing leaves this machine. Invented people, teams and numbers.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })), append: vi.fn(async () => undefined) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./teamPhones", () => ({ listTeamPhones: async () => [{ teamId: 1, teamName: "Team Alba", linked: true, phone: "(202) 555-0111" }, { teamId: 2, teamName: "Team Ana", linked: true, phone: "(202) 555-0122" }] }));

import { answerAsMaya, continueAfterCall, MAYA_TEAMMATE, type MayaClient, type MayaDeps } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { planFromMetadata } from "./maya/plans";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
// Friday 2026-12-19, 10:00 AM in New York.
const NOW = Date.parse("2026-12-19T15:00:00Z");

type Scripted = Record<string, unknown>;
const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: Scripted[] = [];
const aiCalls: any[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  aiCalls.push(JSON.parse(JSON.stringify(params)));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };

const watched: Array<() => Promise<unknown>> = [];
const placed: any[] = [];
const calls = {
  pretend: false,
  place: async (_db: unknown, input: any) => { placed.push(input); return { vapiCallId: `call-invented-${placed.length}` }; },
  check: async () => ({ status: "completed" as const, endedReason: "customer-ended-call", durationSeconds: 38, recordingUrl: null,
    summary: "Casey is coming down now and said the team can park in the driveway.",
    transcript: "AI: Hi Casey, Team Alba is outside.\nUser: Great, I'm coming down. They can park in the driveway." }),
  watch: (job: () => Promise<unknown>) => { watched.push(job); },
};
const broadcast = vi.fn();
const deps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async () => "You are Maya.",
  tools: (message, teammate, planRun) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push }, calls,
    continueAfterCall: async (note) => { await continueAfterCall(db, message, teammate, deps, note); }, planRun }),
  broadcast, push: vi.fn(async () => undefined),
};

async function say(author: string, body: string): Promise<number> {
  const [result]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', ?, 'office', ?)", [author, body]);
  return Number(result.insertId);
}
async function messages(): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, authorName, authorRole, body, metadata, replyToId, quickAction FROM ops_chat_messages ORDER BY id");
  return rows;
}
const planOf = async () => {
  const row = (await messages()).find((m) => planFromMetadata(m.metadata));
  return { row, plan: planFromMetadata(row?.metadata) };
};

run("agent plans on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM ops_reminders");
    await pool.query("DELETE FROM agents");
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Rohan Gilkes', 'rohan@example.invalid', 'x', 1), ('Jo Park', 'jo@example.invalid', 'x', 1)");
  });
  afterAll(async () => { await pool?.end(); });

  it("1. a multi-step request: the plan is posted and nothing is done until the OK", async () => {
    script.push(
      toolUse("plan_steps", { steps: ["Call Casey Lark: Team Alba is outside", "Text Team Alba what Casey says", "Remind Rohan at 4 to check it's done"] }),
      toolUse("call_person", { phone: "2025550199", personName: "Casey Lark", about: "the team is outside", instructions: "Tell Casey that Team Alba is outside now.", who: "customer" }),
      said("Here's my plan, @Rohan. OK to go ahead?"));
    const id = await say("Rohan Gilkes", "@Maya call Casey Lark and let her know Team Alba is outside, then text the team what she says. Remind me at 4 to check it's done");
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    // The call tried in the same turn was refused (the OK comes first), and nothing was placed.
    const refused = aiCalls[2].messages.at(-1).content[0];
    expect(refused).toMatchObject({ is_error: true, content: expect.stringContaining("Wait for their OK first") });
    expect(placed).toHaveLength(0);
    expect(watched).toHaveLength(0);
    const { row, plan } = await planOf();
    expect(row.authorName).toBe("Maya");
    expect(row.authorRole).toBe("agent");
    expect(plan).toMatchObject({ state: "awaiting_ok", requester: "Rohan Gilkes", intro: "Here's my plan, @Rohan Gilkes. OK to go ahead?" });
    expect(row.body).toBe("Here's my plan, @Rohan Gilkes. OK to go ahead?\n\n☐ Call Casey Lark: Team Alba is outside\n☐ Text Team Alba what Casey says\n☐ Remind Rohan at 4 to check it's done");
  });

  it("2. someone else's plain message right after doesn't start her; the requester's plain OK does", async () => {
    const other = await say("Jo Park", "lunch?");
    expect(await answerAsMaya(db, other, deps)).toBe("skipped");
    await pool.query("DELETE FROM ops_chat_messages WHERE id = ?", [other]);

    script.push(
      toolUse("call_person", { phone: "2025550199", personName: "Casey Lark", about: "the team is outside", instructions: "Tell Casey that Team Alba is outside now.", who: "customer" }),
      toolUse("tick_step", { step: 1, result: "waiting", note: "calling now" }),
      said("On it, calling Casey now 📞"));
    const ok = await say("Rohan Gilkes", "Yes go ahead");
    expect(await answerAsMaya(db, ok, deps)).toBe("answered");
    // She read the plan's conversation: the request, her plan and the OK.
    const turns = JSON.stringify(aiCalls.at(-3).messages);
    expect(turns).toContain("call Casey Lark and let her know Team Alba is outside");
    expect(turns).toContain("Here's my plan");
    expect(turns).toContain("Yes go ahead");
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ personName: "Casey Lark", phone: "2025550199" });
    const { plan } = await planOf();
    expect(plan?.state).toBe("running");
    expect(plan?.steps.map((s) => s.status)).toEqual(["waiting", "todo", "todo"]);
    expect((await planOf()).row.body).toContain("⏳ Call Casey Lark: Team Alba is outside (calling now)");
    expect(watched).toHaveLength(1);
  });

  it("3. when the call ends she is woken with how it went, ticks it, then each next step runs in its own turn until she's done", async () => {
    script.push(
      toolUse("tick_step", { step: 1, result: "done", note: "she's coming down, driveway is free" }),
      // One step per turn (owner-approved 2026-12-23): anything more after the tick is refused in that turn.
      toolUse("text_team", { team: "Alba", text: "Casey is coming down now. You can park in the driveway." }),
      said("Casey's coming down 👍"),
      // Step 2 starts by itself, in its own turn.
      toolUse("text_team", { team: "Alba", text: "Casey is coming down now. You can park in the driveway." }),
      toolUse("tick_step", { step: 2, result: "done" }),
      said("Texted Team Alba."),
      // Then step 3.
      toolUse("set_reminder", { text: "check Casey Lark's cleaning is done", at: "2026-12-19 16:00" }),
      toolUse("tick_step", { step: 3, result: "done" }),
      said("All done @Rohan 🙌 Texted Team Alba and set your reminder for 4:00 PM."));
    await watched.shift()!();
    // The text tried after the tick in the woken turn was refused; it went once, in step 2's own turn.
    expect(JSON.stringify(aiCalls.at(-7).messages.at(-1))).toContain("step 1 is ticked. Stop here");
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    // Steps 2 and 3 were each started with "do only this step".
    expect(JSON.stringify(aiCalls.at(-6).messages.at(-1))).toContain("Do only step 2");
    expect(JSON.stringify(aiCalls.at(-3).messages.at(-1))).toContain("Do only step 3");
    // What she was told: the call's outcome and transcript, and her plan as it stood.
    const woke = JSON.stringify(aiCalls.at(-9).messages.at(-1));
    expect(woke).toContain("The call to Casey Lark has ended");
    expect(woke).toContain("park in the driveway");
    expect(woke).toContain("Your plan now reads");
    expect(woke).toContain("⏳ Call Casey Lark");
    // The team text went from the customer service line to Team Alba's phone; the reminder is for Rohan at 4 PM.
    expect(fakes.sendSms).toHaveBeenCalledWith({ to: "+12025550111", content: "Casey is coming down now. You can park in the driveway.", fromNumberId: "PN_CS_INVENTED" });
    const [reminders]: any = await pool.query("SELECT body, authorName, triggerAt, callerId FROM ops_reminders");
    expect(reminders).toEqual([{ body: "@Rohan Gilkes check Casey Lark's cleaning is done", authorName: "Maya", triggerAt: Date.parse("2026-12-19T21:00:00Z"), callerId: "name:rohan gilkes" }]);
    const { row, plan } = await planOf();
    expect(plan?.state).toBe("finished");
    expect(row.body).toBe("Here's my plan, @Rohan Gilkes. OK to go ahead?\n\n✅ Call Casey Lark: Team Alba is outside (she's coming down, driveway is free)\n✅ Text Team Alba what Casey says\n✅ Remind Rohan at 4 to check it's done");
    // In the chat, in order: the request, the plan, the OK, "on it", the call result (with its recording), a line for
    // step 1, a line for step 2, "all done".
    const all = await messages();
    expect(all.map((m) => m.authorName)).toEqual(["Rohan Gilkes", "Maya", "Rohan Gilkes", "Maya", "Maya", "Maya", "Maya", "Maya"]);
    expect(JSON.parse(all[4].metadata).agentCall).toMatchObject({ personName: "Casey Lark", outcome: "completed" });
    expect(all[4].body).toMatch(/^@Rohan Gilkes I called Casey Lark/);
    expect(all[5].body).toBe("Casey's coming down 👍");
    expect(all[6].body).toBe("Texted Team Alba.");
    expect(all[7].body).toBe("All done @Rohan Gilkes 🙌 Texted Team Alba and set your reminder for 4:00 PM.");
    expect(all[7].replyToId).toBeNull();
    // Owner, 2026-12-19: "the after ui should just be the before ui with the boxes with green checks": the "all done"
    // message carries the plan's list, every box ticked; she was told it's shown, so she doesn't list the steps again.
    expect(JSON.parse(all[7].metadata).agentPlanDone).toEqual({ steps: plan!.steps });
    // Saved progress: what each step did is on the plan.
    expect(plan!.steps[1].actions).toEqual([expect.objectContaining({ tool: "text_team", ok: true, attempt: 1 })]);
    expect(plan!.steps[2].actions).toEqual([expect.objectContaining({ tool: "set_reminder", ok: true, attempt: 1 })]);
    expect(plan!.current ?? null).toBeNull();
    expect(plan!.steps.map((s) => s.status)).toEqual(["done", "done", "done"]);
    expect(JSON.stringify(aiCalls.at(-1).messages)).toContain("so don't list the steps again");
    // The call result and "on it" messages carry no list.
    expect(JSON.parse(all[4].metadata).agentPlanDone).toBeUndefined();
    expect(script).toHaveLength(0);
  }, 30_000);

  it("4. once the plan is finished, a plain message after her doesn't start her again", async () => {
    const thanks = await say("Rohan Gilkes", "thanks!");
    expect(await answerAsMaya(db, thanks, deps)).toBe("skipped");
  });

  it("5. a new plan replaces an older one still waiting for the OK", async () => {
    await pool.query("DELETE FROM ops_chat_messages");
    script.push(toolUse("plan_steps", { steps: ["Text Team Ana the gate code", "Remind Jo at 2"] }), said("Plan below, @Rohan. OK?"));
    expect(await answerAsMaya(db, await say("Rohan Gilkes", "@Maya text Ana the gate code and remind Jo at 2"), deps)).toBe("answered");
    script.push(toolUse("plan_steps", { steps: ["Text Team Ana the gate code", "Remind Jo at 3"] }), said("Updated, @Rohan. OK?"));
    expect(await answerAsMaya(db, await say("Rohan Gilkes", "make it 3"), deps)).toBe("answered");
    const plans = (await messages()).map((m) => planFromMetadata(m.metadata)).filter(Boolean);
    expect(plans.map((p) => p!.state)).toEqual(["replaced", "awaiting_ok"]);
    expect(plans[1]!.steps[1].text).toBe("Remind Jo at 3");
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
  });
});

void MAYA_TEAMMATE;
