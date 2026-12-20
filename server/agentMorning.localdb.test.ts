// Morning update on a REAL local TiDB (owner-approved 2026-12-19): duties set in chat, the check (lookups only), the update
// posted in each teammate's chat with its clip, a fix shown as a plan waiting for the OK, once a day, and what Home reads.
// Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>). The AI, the
// voice, the texts and the team list are test doubles: nothing leaves this machine. Invented people, teams and numbers.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./teamPhones", () => ({ listTeamPhones: async () => [{ teamId: 1, teamName: "Team Alba", linked: true, phone: "(202) 555-0111" }] }));

import { MAYA_TEAMMATE, type ChatRow, type MayaClient, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { planFromMetadata } from "./maya/plans";
import { morningSpeech } from "../shared/morningVoice";
import { claimRun, morningToday, reportFromMetadata, startMorningUpdates, type MorningDeps } from "./maya/morning";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
// Saturday 2026-12-19, 7:00 AM in New York.
const NOW = Date.parse("2026-12-19T12:00:00Z");
const FELIX: Teammate = { name: "Felix", role: "Operations", channel: "same-day-operations", place: "the Same day operations board" };

const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
// One script per teammate (they check at the same time), picked by the duty in the request.
const scripts: Record<string, any[]> = {};
const aiCalls: any[] = [];
// Holds the AI's answers while the test checks what happens during a run.
let gate: Promise<void> | null = null;
const client: MayaClient = { create: vi.fn(async (params: any) => {
  if (gate) await gate;
  aiCalls.push(JSON.parse(JSON.stringify(params)));
  const request = JSON.stringify(params.messages[0]);
  const who = Object.keys(scripts).find((word) => request.includes(word));
  const next = who ? scripts[who].shift() : undefined;
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };

const spoken: Array<{ text: string; name: string; date: string }> = [];
let switchedOn = true;
const deps: MorningDeps = {
  switchOn: async () => switchedOn, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push } }),
  speak: async (text, teammate, date) => {
    spoken.push({ text, name: teammate.name, date });
    if (teammate.name === "Felix") throw new Error("ElevenLabs answered 500");
    return { url: `https://pub-invented.r2.dev/morning-updates/${date}/${teammate.name.toLowerCase()}.mp3`, seconds: 9 };
  },
  broadcast: vi.fn(), push: vi.fn(async () => undefined), nowMs: () => NOW,
};

const row = (channel: string, authorName: string): ChatRow => ({ id: 1, channel, cleanerJobId: null, dmThread: null, authorName, authorRole: "office",
  body: "every morning", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });
async function messages(): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, channel, authorName, authorRole, body, metadata FROM ops_chat_messages ORDER BY id");
  return rows;
}
async function setting(key: string): Promise<string | null> {
  const [rows]: any = await pool.query("SELECT value FROM app_settings WHERE `key` = ?", [key]);
  return rows[0]?.value ?? null;
}

run("morning update on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM agents");
    await pool.query("DELETE FROM app_settings WHERE `key` IN ('agentMorningDuties', 'agentMorningLastRun')");
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Rohan Gilkes', 'rohan@example.invalid', 'x', 1), ('Jo Park', 'jo@example.invalid', 'x', 1)");
  });
  afterAll(async () => { await pool?.end(); });

  it("nothing runs until someone gives a teammate duties", async () => {
    expect(await startMorningUpdates(db, deps, "refresh")).toEqual({ started: false, reason: "No AI teammate has duties yet." });
    expect(await setting("agentMorningLastRun")).toBeNull();
  });

  it("duties are set in chat with my_duties (add, list, remove), per teammate and board", async () => {
    const maya = await createMayaTools(db, row("command", "Rohan Gilkes"), { teammate: MAYA_TEAMMATE, nowMs: () => NOW });
    expect((await maya.run("my_duties", { action: "add", duty: "Check every job tomorrow has a team" })).output).toMatchObject({ saved: true, duties: ["1. Check every job tomorrow has a team"], updatesFor: "Rohan Gilkes" });
    expect((await maya.run("my_duties", { action: "add", duty: "List open tasks older than a day" })).output).toMatchObject({ duties: ["1. Check every job tomorrow has a team", "2. List open tasks older than a day"] });
    expect((await maya.run("my_duties", { action: "add", duty: "Delete me" })).output).toMatchObject({ saved: true });
    expect((await maya.run("my_duties", { action: "remove", number: 3 })).output).toMatchObject({ duties: ["1. Check every job tomorrow has a team", "2. List open tasks older than a day"] });
    expect((await maya.run("my_duties", { action: "remove", number: 9 })).output).toMatchObject({ error: expect.stringContaining("Pick a number from 1 to 2.") });
    expect((await maya.run("my_duties", { action: "list" })).output).toEqual({ duties: ["1. Check every job tomorrow has a team", "2. List open tasks older than a day"], updatesFor: "Rohan Gilkes", checkedEveryMorningAt: "7:00 AM New York time" });
    const felix = await createMayaTools(db, row("same-day-operations", "Jo Park"), { teammate: FELIX, nowMs: () => NOW });
    expect((await felix.run("my_duties", { action: "add", duty: "Confirm today's teams checked in" })).output).toMatchObject({ saved: true, updatesFor: "Jo Park" });
    const stored = JSON.parse((await setting("agentMorningDuties"))!);
    expect(Object.keys(stored.agents)).toEqual(["command:Maya", "same-day-operations:Felix"]);
  });

  it("two duty changes at the same moment both land (no lost update)", async () => {
    const maya = await createMayaTools(db, row("command", "Rohan Gilkes"), { teammate: MAYA_TEAMMATE, nowMs: () => NOW });
    await Promise.all([maya.run("my_duties", { action: "add", duty: "Extra A" }), maya.run("my_duties", { action: "add", duty: "Extra B" })]);
    const list = (await maya.run("my_duties", { action: "list" })).output as { duties: string[] };
    expect(list.duties).toHaveLength(4);
    await maya.run("my_duties", { action: "remove", number: 4 });
    await maya.run("my_duties", { action: "remove", number: 3 });
  });

  it("Refresh: each teammate checks with lookups only, posts its update with the clip, and a fix waits as a plan for the OK", async () => {
    scripts["every job tomorrow"] = [
      toolUse("find_team", { name: "Alba" }),
      toolUse("text_customer", { phone: "(202) 555-0199", message: "hi" }),
      toolUse("morning_report", { status: "needs_attention", title: "2 jobs tomorrow have no team", intro: "Morning @Rohan ☀️ two things need you today.",
        spoken: "Morning Rohan. Two jobs tomorrow have no team yet, Casey Lark at ten and Dana Reyes at one.",
        checks: [{ text: "2 jobs tomorrow have no team", ok: false, note: "Casey Lark 10:00 AM · Dana Reyes 1:00 PM" }, { text: "No open tasks older than a day", ok: true }],
        fixSteps: ["Text Team Alba to take Casey Lark at 10 AM", "Remind @Rohan at 4 PM to check Dana Reyes"], fixQuestion: "Want me to handle these two, @Rohan?" }),
      said("OK"),
    ];
    scripts["checked in"] = [
      toolUse("morning_report", { status: "on_track", title: "All clear today", intro: "Morning @Jo, all good.", spoken: "Morning Jo. Every team checked in.", checks: [{ text: "Every team checked in", ok: true }] }),
      said("OK"),
    ];
    // Then Maya writes her opening for the meeting (owner-approved 2026-12-20).
    scripts["opening the morning meeting"] = [
      toolUse("meeting_opening", { spoken: "Morning, Rohan. Two updates today. Maya has two jobs without a team, so start there. Call on whoever you like, or say go." }),
      said("OK"),
    ];
    let release = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    const started = await startMorningUpdates(db, deps, "refresh");
    expect(started.started).toBe(true);
    // A second press while it runs doesn't start another; Home shows it as running.
    expect(await startMorningUpdates(db, deps, "refresh")).toEqual({ started: false, reason: "The team is already checking." });
    expect((await morningToday(db, NOW)).running).toBe(true);
    gate = null;
    release();
    expect(await (started as any).done).toEqual({ checked: 2, failed: 0 });

    // Only lookups and morning_report are offered; anything else is refused; nothing was texted.
    const offered = aiCalls[0].tools.map((tool: any) => tool.name);
    expect(offered).toEqual(["find_customer", "read_customer", "upcoming_visits", "schedule_for_day", "get_price", "open_tasks", "find_team_member", "team_availability", "payments_check", "quality_check", "sales_check", "hr_check", "ratings", "find_team", "morning_report"]);
    const refusal = aiCalls.flatMap((call) => call.messages).flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).find((part: any) => part.type === "tool_result" && String(part.content).includes("Only lookups"));
    expect(refusal).toBeTruthy();
    expect(fakes.sendSms).not.toHaveBeenCalled();

    const posted = await messages();
    const mayaReport = posted.find((m) => m.channel === "command" && reportFromMetadata(m.metadata));
    expect(mayaReport).toMatchObject({ authorName: "Maya", authorRole: "agent" });
    expect(mayaReport.body).toBe("Morning @Rohan Gilkes ☀️ two things need you today.\n\n⚠️ 2 jobs tomorrow have no team (Casey Lark 10:00 AM · Dana Reyes 1:00 PM)\n✅ No open tasks older than a day");
    expect(reportFromMetadata(mayaReport.metadata)).toMatchObject({ date: "2026-12-19", status: "needs_attention", audioUrl: "https://pub-invented.r2.dev/morning-updates/2026-12-19/maya.mp3", seconds: 9, forPerson: "Rohan Gilkes" });
    const planRow = posted.find((m) => planFromMetadata(m.metadata));
    expect(planRow.channel).toBe("command");
    expect(planFromMetadata(planRow.metadata)).toMatchObject({ state: "awaiting_ok", requester: "Rohan Gilkes", requestId: mayaReport.id, intro: "Want me to handle these two, @Rohan Gilkes?",
      steps: [{ text: "Text Team Alba to take Casey Lark at 10 AM", status: "todo" }, { text: "Remind @Rohan at 4 PM to check Dana Reyes", status: "todo" }] });
    // Felix's voice failed: the update is still posted, with no clip (Home reads it with the browser voice).
    // The offered fix is kept with the update, so the meeting voice knows it (owner-approved 2026-12-20).
    expect(reportFromMetadata(mayaReport.metadata).offer).toEqual({ question: "Want me to handle these two, @Rohan?",
      steps: ["Text Team Alba to take Casey Lark at 10 AM", "Remind @Rohan at 4 PM to check Dana Reyes"] });
    const felixReport = posted.find((m) => m.channel === "same-day-operations" && reportFromMetadata(m.metadata));
    expect(reportFromMetadata(felixReport.metadata)).toMatchObject({ name: "Felix", status: "on_track", audioUrl: null, seconds: null, forPerson: "Jo Park" });
    expect(reportFromMetadata(felixReport.metadata).offer).toBeUndefined();
    expect(spoken.map((item) => item.name).sort()).toEqual(["Felix", "Maya", "Maya"]);
    // Maya's opening: told every update in page order, only her one tool, then recorded in her voice and kept with the run.
    const openingCall = aiCalls.find((call) => JSON.stringify(call.messages[0]).includes("opening the morning meeting"));
    expect(openingCall.tools.map((tool: any) => tool.name)).toEqual(["meeting_opening"]);
    expect(openingCall.messages[0].content[0].text).toBe([
      "It's Saturday, December 19. Rohan Gilkes is opening the morning meeting now. The updates, in the order they show:",
      "- Maya (Customer care): needs attention, \"2 jobs tomorrow have no team\"",
      "- Felix (Operations): on track, \"All clear today\"",
    ].join("\n"));
    const openingText = "Morning, Rohan. Two updates today. Maya has two jobs without a team, so start there. Call on whoever you like, or say go.";
    expect(spoken.find((item) => item.text === openingText)).toEqual({ text: openingText, name: "Maya", date: "2026-12-19" });
    // Out loud (owner-approved 2026-12-20): name and job first, the update, then their sign-off; the written update is unchanged.
    const mayaSaid = spoken.find((item) => item.name === "Maya")!.text;
    expect(mayaSaid).toBe(morningSpeech("Maya", "Customer care", "Morning Rohan. Two jobs tomorrow have no team yet, Casey Lark at ten and Dana Reyes at one."));
    expect(mayaSaid).toMatch(/Maya.*customer care/);
    expect(reportFromMetadata(mayaReport.metadata)).toMatchObject({ introduced: true, spoken: "Morning Rohan. Two jobs tomorrow have no team yet, Casey Lark at ten and Dana Reyes at one." });

    const state = JSON.parse((await setting("agentMorningLastRun"))!);
    expect(state).toMatchObject({ date: "2026-12-19", trigger: "refresh", finishedAt: NOW });
    expect(state.results["command:Maya"]).toMatchObject({ ok: true, messageId: mayaReport.id });
    expect(state.opening).toEqual({ text: openingText, audioUrl: "https://pub-invented.r2.dev/morning-updates/2026-12-19/maya.mp3", seconds: 9, at: NOW });
    // Nothing else was posted for the opening: it lives with the run, not in a chat.
    expect(posted.filter((m) => m.body.includes(openingText))).toEqual([]);
  });

  it("Home reads today's updates, newest per teammate", async () => {
    const today = await morningToday(db, NOW + 60_000);
    expect(today).toMatchObject({ date: "2026-12-19", time: "7:00 AM", running: false, ranAt: NOW });
    expect(today.opening).toMatchObject({ text: expect.stringContaining("Morning, Rohan."), seconds: 9 });
    expect(today.agents.map((agent) => [agent.key, agent.role, agent.report?.title, agent.result?.ok])).toEqual([
      ["command:Maya", "Customer care", "2 jobs tomorrow have no team", true],
      ["same-day-operations:Felix", "Operations", "All clear today", true],
    ]);
    // Tomorrow, yesterday's updates no longer show.
    const tomorrow = await morningToday(db, NOW + 24 * 3_600_000);
    expect(tomorrow.agents.every((agent) => agent.report === null && agent.result === null)).toBe(true);
    expect(tomorrow.opening).toBeNull();
  });

  it("a Refresh doesn't stop the 7:00 AM run; that runs once a day; two servers at once start it only once", async () => {
    // Today's Refresh already ran; the 7:00 AM run still may.
    const seven = await claimRun(db, "schedule", NOW + 60 * 60_000);
    expect(seven.ok && seven.state).toMatchObject({ trigger: "schedule", scheduledOn: "2026-12-19" });
    const finished = JSON.parse((await setting("agentMorningLastRun"))!);
    await pool.query("UPDATE app_settings SET value = ? WHERE `key` = 'agentMorningLastRun'", [JSON.stringify({ ...finished, finishedAt: NOW + 61 * 60_000 })]);
    expect(await startMorningUpdates(db, deps, "schedule")).toEqual({ started: false, reason: "Today's check already ran." });
    // A later Refresh keeps the record that 7:00 AM ran today.
    const again = await claimRun(db, "refresh", NOW + 2 * 60 * 60_000);
    expect(again.ok && again.state).toMatchObject({ trigger: "refresh", scheduledOn: "2026-12-19" });
    const tomorrow = NOW + 24 * 3_600_000;
    const both = await Promise.all([claimRun(db, "schedule", tomorrow), claimRun(db, "schedule", tomorrow)]);
    expect(both.filter((claim) => claim.ok)).toHaveLength(1);
  });

  it("with the AI teammates switched off in Settings, nothing runs", async () => {
    switchedOn = false;
    expect(await startMorningUpdates(db, deps, "refresh")).toEqual({ started: false, reason: "The AI teammates are switched off in Settings." });
    switchedOn = true;
  });

  it("one list per teammate (owner, 2026-12-20): Maya asked on another board adds to her one list; Home shows one Maya", async () => {
    const mayaOnBoard: Teammate = { name: "Maya", role: "Customer success", channel: "same-day-operations", place: "the Same day operations board" };
    const tools = await createMayaTools(db, row("same-day-operations", "Rohan Gilkes"), { teammate: mayaOnBoard, nowMs: () => NOW });
    expect((await tools.run("my_duties", { action: "add", duty: "Tell me who called out today" })).output).toMatchObject({ saved: true,
      duties: ["1. Check every job tomorrow has a team", "2. List open tasks older than a day", "3. Tell me who called out today"] });
    expect((await tools.run("my_duties", { action: "list" })).output).toMatchObject({ duties: ["1. Check every job tomorrow has a team", "2. List open tasks older than a day", "3. Tell me who called out today"] });
    const stored = JSON.parse((await setting("agentMorningDuties"))!);
    expect(Object.keys(stored.agents)).toEqual(["command:Maya", "same-day-operations:Felix"]);
    expect(stored.agents["command:Maya"]).toMatchObject({ channel: "command", place: "Command Chat" });
    // Two lists saved before this fix are combined the next time they're read (and saved that way on the next change).
    stored.agents["same-day-operations:Maya"] = { name: "Maya", channel: "same-day-operations", role: "Customer success", place: "the Same day operations board",
      forPerson: "Rohan Gilkes", duties: [{ text: "Check payments failed overnight", by: "Rohan Gilkes", at: NOW + 5 }] };
    await pool.query("UPDATE app_settings SET value = ? WHERE `key` = 'agentMorningDuties'", [JSON.stringify(stored)]);
    const today = await morningToday(db, NOW + 60_000);
    expect(today.agents.map((agent) => [agent.key, agent.duties.length])).toEqual([["command:Maya", 4], ["same-day-operations:Felix", 1]]);
    expect((await tools.run("my_duties", { action: "remove", number: 4 })).output).toMatchObject({ saved: true });
    expect(Object.keys(JSON.parse((await setting("agentMorningDuties"))!).agents)).toEqual(["command:Maya", "same-day-operations:Felix"]);
  });

  it("every agent can read the team call-outs (the Command Chat availability alert's list), read-only", async () => {
    const task = { title: "Team availability", customerName: "Ana Lima", receivedAt: NOW - 3_600_000, status: "open", sourceText: "I can't work today, sorry",
      items: [{ id: "i1", title: "Move Casey Lark's 10 AM cleaning (Ana is off today)" }] };
    const { CLAUDE_CUSTOMER_TASK_ACTION } = await import("../shared/claudeCustomerTasks");
    const { TEAM_AVAILABILITY_TASK_TITLE } = await import("./instinct/cleanerNotices");
    task.title = TEAM_AVAILABILITY_TASK_TITLE;
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) VALUES ('command', 'LeadFlow AI', 'system', ?, ?, ?, ?)",
      [TEAM_AVAILABILITY_TASK_TITLE, CLAUDE_CUSTOMER_TASK_ACTION, JSON.stringify({ task }), new Date(NOW - 3_600_000)]);
    const before = (await messages()).length;
    for (const teammate of [MAYA_TEAMMATE, FELIX]) {
      const tools = await createMayaTools(db, row(teammate.channel, "Rohan Gilkes"), { teammate, nowMs: () => NOW });
      expect(tools.definitions.some((tool) => tool.name === "team_availability")).toBe(true);
      expect((await tools.run("team_availability", {})).output).toMatchObject({ total: 1, covers: "the last 14 days", notes: [{
        from: "Ana Lima", said: "I can't work today, sorry", staffStillNeedToAct: true,
        items: [{ title: "Move Casey Lark's 10 AM cleaning (Ana is off today)", done: false }] }] });
    }
    expect((await messages()).length).toBe(before);
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
});
