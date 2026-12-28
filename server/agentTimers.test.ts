/**
 * Timers the AI teammates set for themselves, and closing out a task for someone (owner-approved 2026-12-20: "need for
 * agents to be able to set a timer for themselves so i can say 'if you don't hear a response in 5 minutes call the person'
 * also need to be able to tell agents to close out a task for me and the agent assigns me to the task and marks it done").
 * Offline, invented people and numbers, fakes only: nothing is ever sent or called.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const fakes = vi.hoisted(() => ({
  store: { get: vi.fn(), claimTask: vi.fn(), completeTask: vi.fn() },
  waiting: vi.fn(), cancel: vi.fn(),
}));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./instinct/claudeCustomerTasksStore", () => ({ createClaudeCustomerTasksStore: () => fakes.store }));

import { agents, users } from "../drizzle/schema";
import { armTimer, fireTimer, newTimer, timersFromMetadata, timerWakeNote, withTimerChange, type AgentTimer } from "./maya/timers";
import * as timers from "./maya/timers";
import { createMayaTools, TIMER_TOOLS } from "./maya/tools";
import type { ChatRow } from "./maya/chat";
import { timerTeammate } from "./maya/live";
import { agentTimersFromMetadata, timerClock, timerGist, timerHeadline, timerLine } from "../client/src/baseboard/AgentTimers";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
// Sunday 2026-12-20, 3:00 PM in New York (EST, UTC-5).
const NOW = Date.parse("2026-12-20T20:00:00Z");
const message: ChatRow = { id: 300, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
  body: "@Maya text Lisa Park about today's cleaning and if she doesn't answer in 5 minutes call her", quickAction: null, replyToId: null,
  threadParentId: null, createdAt: new Date(NOW) };

/** The staff list (agents) and the owner's sign-in (users), enough for who a task is closed out for. */
function fakeDb(owner: { openId: string; name: string } | null = { openId: "owner-open-id-invented", name: "Robin Vale" }) {
  const rowsFor = (table: unknown) => table === agents ? [{ id: 7, name: "Jo Park" }, { id: 8, name: "Sam Lee" }, { id: 9, name: "Robin Vale" }]
    : table === users ? (owner ? [owner] : []) : [];
  return {
    select: () => ({ from: (table: unknown) => ({ where: () => { const rows = rowsFor(table); return Object.assign(Promise.resolve(rows), { limit: async () => rows.slice(0, 1) }); } }) }),
  };
}
const wakeable = (db = fakeDb()) => createMayaTools(db, message, { nowMs: () => NOW, continueAfterCall: async () => undefined });

beforeEach(() => {
  vi.clearAllMocks();
  fakes.store.claimTask.mockResolvedValue({});
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("a timer on the teammate's reply", () => {
  it("is kept in the reply's metadata next to what is already there, and changed one timer at a time", () => {
    const timer = newTimer({ dueAt: NOW + 300_000, check: "If Lisa hasn't texted back, call her", requester: "Robin Vale", requestId: 300, setAt: NOW, sequence: 1 });
    expect(timer).toMatchObject({ status: "waiting", requester: "Robin Vale", requestId: 300, dueAt: NOW + 300_000 });
    const metadata = JSON.stringify({ mayaActions: [{ tool: "text_customer", ok: true }], agentTimers: [timer] });
    expect(timersFromMetadata(metadata)).toEqual([timer]);
    expect(timersFromMetadata(null)).toEqual([]);
    expect(timersFromMetadata("not json")).toEqual([]);
    const changed = withTimerChange(metadata, timer.id, { status: "cancelled", by: "Jo Park" });
    expect(JSON.parse(changed!).mayaActions).toEqual([{ tool: "text_customer", ok: true }]);
    expect(timersFromMetadata(changed)[0]).toMatchObject({ id: timer.id, status: "cancelled", by: "Jo Park" });
    expect(withTimerChange(metadata, "no-such-timer", { status: "done" })).toBeNull();
  });

  it("wakes the teammate with what they were asked, what they said then, and to check for themselves before acting", () => {
    const timer = newTimer({ dueAt: NOW + 300_000, check: "If Lisa Park (+1 302 555 0111) hasn't texted back, call her", requester: "Robin Vale", requestId: 300, setAt: NOW, sequence: 1 });
    const note = timerWakeNote(timer, "Texted Lisa. I'll check at 3:05 PM and call her if she hasn't answered.");
    expect(note).toContain("Your timer is up");
    expect(note).toContain("If Lisa Park (+1 302 555 0111) hasn't texted back, call her");
    expect(note).toContain("Texted Lisa. I'll check at 3:05 PM");
    expect(note).toMatch(/Check now for yourself/);
    expect(note).toMatch(/If it's no longer needed .* don't do it/);
    expect(note).toContain("@Robin Vale");
  });

  it("fires once: claimed first, the teammate woken, then marked done (or failed with why)", async () => {
    let metadata = JSON.stringify({ agentTimers: [newTimer({ dueAt: NOW, check: "Call Lisa if no answer", requester: "Robin Vale", requestId: 300, setAt: NOW - 300_000, sequence: 1 })] });
    const id = timersFromMetadata(metadata)[0]!.id;
    const row = () => ({ id: 401, channel: "command", threadParentId: null, authorName: "Maya", body: "I'll check at 3:00 PM.", metadata });
    // A database that holds one reply and applies each update (compare-and-set is proven against the local database).
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [row()] }) }) }),
      update: () => ({ set: (values: { metadata: string }) => ({ where: async () => { metadata = values.metadata; return [{ affectedRows: 1 }]; } }) }),
    };
    const wake = vi.fn(async () => "answered" as const);
    const changed = vi.fn();
    expect(await fireTimer(db, 401, id, NOW, wake, changed)).toBe("fired");
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake.mock.calls[0][1]).toMatchObject({ id, status: "checking", firedAt: NOW });
    expect(timersFromMetadata(metadata)[0]).toMatchObject({ status: "done", firedAt: NOW });
    expect(changed).toHaveBeenCalledTimes(2); // "Checking now…", then done
    // Already done: it never runs again.
    expect(await fireTimer(db, 401, id, NOW + 60_000, wake)).toBe("not_due");
    expect(wake).toHaveBeenCalledTimes(1);

    metadata = JSON.stringify({ agentTimers: [newTimer({ dueAt: NOW + 60_000, check: "Call Lisa", requester: "Robin Vale", requestId: 300, setAt: NOW, sequence: 2 })] });
    const later = timersFromMetadata(metadata)[0]!.id;
    expect(await fireTimer(db, 401, later, NOW, wake)).toBe("not_due"); // not due yet
    expect(await fireTimer(db, 401, later, NOW + 60_000, async () => "skipped")).toBe("failed");
    expect(timersFromMetadata(metadata)[0]).toMatchObject({ status: "failed", note: "The AI teammates are switched off" });
  });

  it("never throws when the teammate's check stops", async () => {
    let metadata = JSON.stringify({ agentTimers: [newTimer({ dueAt: NOW, check: "Call Lisa", requester: "Robin Vale", requestId: 300, setAt: NOW, sequence: 1 })] });
    const id = timersFromMetadata(metadata)[0]!.id;
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: 401, channel: "command", threadParentId: null, authorName: "Maya", body: "", metadata }] }) }) }),
      update: () => ({ set: (values: { metadata: string }) => ({ where: async () => { metadata = values.metadata; return [{ affectedRows: 1 }]; } }) }),
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await fireTimer(db, 401, id, NOW, async () => { throw new Error("AI call failed"); })).toBe("failed");
    expect(timersFromMetadata(metadata)[0]).toMatchObject({ status: "failed", note: "The check could not run" });
  });

  it("starts in the app on the server that set it (beyond setTimeout's limit the minute check takes it)", () => {
    vi.useFakeTimers();
    const fire = vi.fn();
    expect(armTimer(NOW + 300_000, NOW, fire)).toBe(true);
    vi.advanceTimersByTime(300_000);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(fire).toHaveBeenCalledTimes(1);
    expect(armTimer(NOW + 26 * 24 * 60 * 60 * 1000, NOW, fire)).toBe(false);
  });
});

describe("the teammate's timer tools", () => {
  it("are given only where the teammate can be woken (their chats), not in the morning update", async () => {
    expect((await wakeable()).definitions.map((tool) => tool.name)).toEqual(expect.arrayContaining(["set_timer", "my_timers"]));
    const morning = await createMayaTools(fakeDb(), message, { nowMs: () => NOW });
    expect(morning.definitions.map((tool) => tool.name)).not.toContain("set_timer");
    expect(TIMER_TOOLS.map((tool) => tool.name)).toEqual(["set_timer", "my_timers"]);
  });

  it("set_timer keeps the timer for the reply and says when they'll check (New York time)", async () => {
    const tools = await wakeable();
    const result = await tools.run("set_timer", { check: "If Lisa Park hasn't texted back, call her about today's cleaning", inMinutes: 5 });
    expect(result.output).toMatchObject({ set: true, checksAt: "Sun, Dec 20, 3:05 PM" });
    expect(result.action).toMatchObject({ ok: true });
    expect(tools.timers()).toEqual([expect.objectContaining({ dueAt: NOW + 300_000, requester: "Robin Vale", requestId: 300, status: "waiting",
      check: "If Lisa Park hasn't texted back, call her about today's cleaning" })]);
    await tools.run("set_timer", { check: "Check Team Alba replied", at: "2026-12-20 16:00" });
    expect(tools.timers()).toHaveLength(2);
    expect(new Set(tools.timers().map((timer) => timer.id)).size).toBe(2);
  });

  it("set_timer refuses no check, a past time, or more than 30 days ahead", async () => {
    const tools = await wakeable();
    expect((await tools.run("set_timer", { check: "", inMinutes: 5 })).action).toMatchObject({ ok: false });
    expect((await tools.run("set_timer", { check: "Call Lisa", at: "2026-12-20 09:00" })).output).toMatchObject({ error: expect.stringMatching(/already passed/) });
    expect((await tools.run("set_timer", { check: "Call Lisa", inMinutes: 31 * 24 * 60 })).output).toMatchObject({ error: expect.stringMatching(/30 days/) });
    expect(tools.timers()).toEqual([]);
  });

  it("my_timers lists this teammate's waiting timers and cancels one when asked", async () => {
    const waitingTimer: AgentTimer = newTimer({ dueAt: NOW + 300_000, check: "Call Lisa", requester: "Robin Vale", requestId: 299, setAt: NOW - 60_000, sequence: 1 });
    const spyList = vi.spyOn(timers, "messagesWithWaitingTimers").mockResolvedValue([
      { id: 401, channel: "command", threadParentId: null, authorName: "Maya", body: "", metadata: JSON.stringify({ agentTimers: [waitingTimer] }) }]);
    const spyCancel = vi.spyOn(timers, "cancelTimer").mockResolvedValue({ row: {} as never, timer: waitingTimer });
    const tools = await wakeable();
    const listed = await tools.run("my_timers", { action: "list" });
    expect(listed.output).toEqual({ timers: [{ timerId: waitingTimer.id, checksAt: "Sun, Dec 20, 3:05 PM", check: "Call Lisa", setBy: "Robin Vale" }], total: 1 });
    expect(spyList.mock.calls[0][2]).toBe("Maya");
    const cancelled = await tools.run("my_timers", { action: "cancel", timerId: waitingTimer.id });
    expect(cancelled.action).toMatchObject({ ok: true });
    expect(spyCancel).toHaveBeenCalledWith(expect.anything(), 401, waitingTimer.id, "Robin Vale");
    expect((await tools.run("my_timers", { action: "cancel", timerId: "nope" })).action).toMatchObject({ ok: false });
  });

  it("the timer is woken as the teammate who set it, in their own chat", () => {
    expect(timerTeammate({ channel: "command", authorName: "Maya" })?.name).toBe("Maya");
    expect(timerTeammate({ channel: "command", authorName: "Sofia" })).toBeNull();
  });
});

describe("closing out a task for someone", () => {
  const open = { id: 5, title: "Call Dana back", status: "unclaimed", owner: null, items: [] };
  beforeEach(() => fakes.store.completeTask.mockImplementation(async (id: number, note: string, actor: unknown) => ({ ...open, id, status: "done", owner: actor, note })));

  it("\"for me\": puts it in the asker's name (the owner's sign-in), marks it done with a note", async () => {
    fakes.store.get.mockResolvedValue(open);
    const tools = await wakeable();
    const result = await tools.run("complete_task", { taskId: 5, forPerson: "me", note: "Customer confirmed." });
    const robin = { id: "owner-open-id-invented", name: "Robin Vale" };
    expect(fakes.store.claimTask).toHaveBeenCalledWith(5, robin);
    expect(fakes.store.completeTask).toHaveBeenCalledWith(5, "Closed by Maya for Robin Vale. Customer confirmed.", robin);
    expect(result.output).toMatchObject({ closedFor: "Robin Vale" });
    expect(result.output).not.toHaveProperty("tookOverFrom");
  });

  it("for a named teammate: their staff login; taken over from whoever had claimed it, and says who", async () => {
    fakes.store.get.mockResolvedValue({ ...open, status: "claimed", owner: { id: "8", name: "Sam Lee" } });
    const tools = await wakeable();
    const result = await tools.run("complete_task", { taskId: 5, forPerson: "Jo" });
    const jo = { id: "7", name: "Jo Park" };
    expect(fakes.store.claimTask).toHaveBeenCalledWith(5, jo, "8");
    expect(fakes.store.completeTask).toHaveBeenCalledWith(5, "Closed by Maya for Jo Park.", jo);
    expect(result.output).toMatchObject({ closedFor: "Jo Park", tookOverFrom: "Sam Lee" });
  });

  it("already theirs: no takeover; someone unknown or not one person: nothing changes", async () => {
    fakes.store.get.mockResolvedValue({ ...open, status: "claimed", owner: { id: "7", name: "Jo Park" } });
    const tools = await wakeable();
    await tools.run("complete_task", { taskId: 5, forPerson: "Jo Park" });
    expect(fakes.store.claimTask).not.toHaveBeenCalled();
    expect(fakes.store.completeTask).toHaveBeenCalledWith(5, "Closed by Maya for Jo Park.", { id: "7", name: "Jo Park" });
    vi.clearAllMocks();
    fakes.store.get.mockResolvedValue(open);
    const unknown = await tools.run("complete_task", { taskId: 5, forPerson: "Casey" });
    expect(unknown.output).toMatchObject({ error: expect.stringContaining("Casey") });
    expect(fakes.store.completeTask).not.toHaveBeenCalled();
  });

  it("the owner's name with no owner sign-in on file uses their staff login", async () => {
    fakes.store.get.mockResolvedValue(open);
    const tools = await wakeable(fakeDb(null));
    await tools.run("complete_task", { taskId: 5, forPerson: "me" });
    expect(fakes.store.completeTask).toHaveBeenCalledWith(5, "Closed by Maya for Robin Vale.", { id: "9", name: "Robin Vale" });
  });

  it("without forPerson it works as before (as the teammate; never someone else's)", async () => {
    fakes.store.get.mockResolvedValue({ ...open, status: "claimed", owner: { id: "8", name: "Sam Lee" } });
    const tools = await wakeable();
    const result = await tools.run("complete_task", { taskId: 5 });
    expect(result.output).toMatchObject({ error: expect.stringContaining("Sam Lee") });
    expect(fakes.store.completeTask).not.toHaveBeenCalled();
  });
});

describe("the timer under the reply (screen)", () => {
  const base = { id: "t1", dueAt: Date.parse("2026-12-20T20:05:00Z"), check: "If Lisa hasn't texted back, call her", note: null, by: null, firedAt: null };
  it("reads the timers from the message, or none", () => {
    expect(agentTimersFromMetadata(JSON.stringify({ agentTimers: [{ ...base, status: "waiting", requester: "Robin Vale" }] }))).toEqual([{ ...base, status: "waiting" }]);
    expect(agentTimersFromMetadata(JSON.stringify({ agentPlan: {} }))).toEqual([]);
    expect(agentTimersFromMetadata("{bad")).toEqual([]);
  });
  it("says when, what, and how it went in each state", () => {
    expect(timerLine({ ...base, status: "waiting" }, "Maya", NOW)).toEqual({ mark: "⏱", text: "Maya checks at 3:05 PM: If Lisa hasn't texted back, call her" });
    expect(timerLine({ ...base, status: "checking", firedAt: NOW }, "Maya", NOW).text).toBe("Maya is checking now: If Lisa hasn't texted back, call her");
    expect(timerLine({ ...base, status: "checking", firedAt: NOW - 3_600_000 }, "Maya", NOW).text).toMatch(/didn't finish/);
    expect(timerLine({ ...base, status: "done", firedAt: base.dueAt }, "Maya", NOW).text).toBe("Checked at 3:05 PM: If Lisa hasn't texted back, call her");
    expect(timerLine({ ...base, status: "cancelled", by: "Jo Park" }, "Maya", NOW).text).toBe("Cancelled by Jo Park: If Lisa hasn't texted back, call her");
    expect(timerLine({ ...base, status: "failed", note: "The AI teammates are switched off" }, "Maya", NOW).text).toMatch(/^The AI teammates are switched off/);
  });
  // Owner, 2026-12-27: the raw check "loses all formatting… should be a card".
  it("the timer card: a plain title and state, the check in a few plain words, the full check under Details", () => {
    const raw = "Check whether Vinu Example (booking 48213, +15550100) updated the card. Look at upcoming_visits/read_customer and payments_check (card_holds, declined).";
    expect(timerGist(raw)).toBe("Check whether Vinu Example updated the card.");
    expect(timerGist("Call her")).toBe("Call her");
    expect(timerGist("x".repeat(200))).toHaveLength(140);
    expect(timerHeadline({ ...base, status: "waiting" }, "Maya", NOW)).toEqual({ title: "Maya checks back 3:05 PM", label: "Scheduled", tone: "wait" });
    expect(timerHeadline({ ...base, status: "failed", note: "The check could not run" }, "Maya", NOW)).toEqual({ title: "The 3:05 PM check couldn't run", label: "Didn't run", tone: "bad" });
    expect(timerHeadline({ ...base, status: "failed", note: "The AI teammates are switched off" }, "Maya", NOW).title).toBe("The AI teammates are switched off (3:05 PM)");
    expect(timerHeadline({ ...base, status: "done", firedAt: base.dueAt }, "Maya", NOW).label).toBe("Done");
    expect(timerHeadline({ ...base, status: "cancelled", by: "Jo Park" }, "Maya", NOW).title).toBe("Check-in cancelled by Jo Park");
    expect(timerClock(Date.parse("2026-12-21T14:00:00Z"), NOW)).toBe("Mon, Dec 21, 9:00 AM");
  });
});

describe("wiring", () => {
  it("the reply keeps the timers and starts them once posted; the every-minute job and the Cancel button exist", () => {
    const chat = read("maya/chat.ts");
    expect(chat).toContain("if (options.timers?.length) metadata.agentTimers = options.timers;");
    expect(chat.match(/armReplyTimers\(deps, replyId, timers\);/g)).toHaveLength(2);
    expect(read("maya/live.ts")).toContain("armTimer(timer.dueAt, Date.now(), () => { void fireTimer(db, replyId, timer.id, Date.now(), timerWake(db, deps), timerRefresh(deps)); });");
    const cron = read("internalCron.ts");
    expect(cron).toContain("const { fireDueAgentTimersLive } = await import(\"./maya/live\");");
    expect(read("routers.ts")).toContain("agentTimer: agentTimerRouter,");
    expect(read("agentTimerRouter.ts")).toContain("cancel: opsChatProcedure");
    const page = read("../client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("{agentCall && <AgentCallResult call={agentCall} />}{agentTimers.length > 0 && id !== undefined && <AgentTimers messageId={Number(id)} teammate={from} timers={agentTimers} />}");
  });
});
