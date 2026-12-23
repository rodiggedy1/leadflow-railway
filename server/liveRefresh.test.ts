// Spread-out live refreshes (owner-approved 2026-12-23): a text coming in made 20+ open screens reload every list in the
// same second and filled the database's waiting line. These tests prove each screen now reloads only what a signal can
// change, once, at a random moment within 0–3 seconds, never two refreshes at a time, and that urgent alerts and
// anything a person does still reload at once. No database, no network.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LIVE_REFRESH_SPREAD_MS, createLiveRefresh, signalMayChangeThread } from "../client/src/baseboard/liveRefresh";

function fakeTimers() {
  const waiting: Array<{ run: () => void; ms: number; id: number }> = [];
  let nextId = 1;
  return {
    waiting,
    timers: {
      setTimeout: (run: () => void, ms: number) => { const id = nextId++; waiting.push({ run, ms, id }); return id; },
      clearTimeout: (id: unknown) => { const at = waiting.findIndex((t) => t.id === id); if (at >= 0) waiting.splice(at, 1); },
    },
    fire() { const next = waiting.shift(); next?.run(); return next; },
  };
}
const settle = () => new Promise((done) => setTimeout(done, 0));

describe("spread-out live refreshes", () => {
  it("waits a random 0–3 seconds instead of reloading at once", () => {
    const clock = fakeTimers();
    let calls = 0;
    const refresh = createLiveRefresh(clock.timers, () => 0.5);
    refresh.request("sms-inbox", () => { calls += 1; });
    expect(calls).toBe(0);
    expect(clock.waiting).toHaveLength(1);
    expect(clock.waiting[0].ms).toBe(LIVE_REFRESH_SPREAD_MS / 2);
    expect(LIVE_REFRESH_SPREAD_MS).toBe(3_000);
    for (const r of [0, 0.999999, 1, -1, 2]) {
      const c = fakeTimers();
      createLiveRefresh(c.timers, () => r).request("x", () => undefined);
      expect(c.waiting[0].ms).toBeGreaterThanOrEqual(0);
      expect(c.waiting[0].ms).toBeLessThanOrEqual(LIVE_REFRESH_SPREAD_MS);
    }
  });

  it("gathers a burst of signals into one refresh that loads each list once", async () => {
    const clock = fakeTimers();
    const loads: string[] = [];
    const refresh = createLiveRefresh(clock.timers, () => 0.3);
    for (let i = 0; i < 25; i += 1) {
      refresh.request("feed:command", () => loads.push("feed"));
      refresh.request("sms-inbox", () => loads.push("sms"));
    }
    expect(clock.waiting).toHaveLength(1);
    clock.fire();
    await settle();
    expect(loads.sort()).toEqual(["feed", "sms"]);
    expect(clock.waiting).toHaveLength(0);
  });

  it("never runs two refreshes at once: signals during a refresh become one refresh after it", async () => {
    const clock = fakeTimers();
    let finishFirst: () => void = () => undefined;
    const loads: string[] = [];
    const refresh = createLiveRefresh(clock.timers, () => 0);
    refresh.request("feed:command", () => { loads.push("first"); return new Promise<void>((done) => { finishFirst = done; }); });
    clock.fire();
    await settle();
    for (let i = 0; i < 10; i += 1) refresh.request("feed:command", () => loads.push("second"));
    await settle();
    expect(clock.waiting).toHaveLength(0); // nothing starts while the first refresh is still loading
    finishFirst();
    await settle();
    await settle();
    expect(clock.waiting).toHaveLength(1);
    clock.fire();
    await settle();
    expect(loads).toEqual(["first", "second"]);
  });

  it("a failed reload does not stop later refreshes", async () => {
    const clock = fakeTimers();
    const loads: string[] = [];
    const refresh = createLiveRefresh(clock.timers, () => 0);
    refresh.request("a", () => { throw new Error("offline"); });
    refresh.request("b", () => Promise.reject(new Error("offline")));
    clock.fire();
    await settle();
    await settle();
    refresh.request("c", () => loads.push("c"));
    clock.fire();
    await settle();
    expect(loads).toEqual(["c"]);
  });

  it("cancel drops anything waiting", () => {
    const clock = fakeTimers();
    let calls = 0;
    const refresh = createLiveRefresh(clock.timers, () => 0.5);
    refresh.request("x", () => { calls += 1; });
    refresh.cancel();
    expect(clock.waiting).toHaveLength(0);
    expect(calls).toBe(0);
  });

  it("an open thread reloads unless the signal names a different thread", () => {
    expect(signalMayChangeThread(null, undefined)).toBe(false);
    expect(signalMayChangeThread(42, undefined)).toBe(true);
    expect(signalMayChangeThread(42, 42)).toBe(true);
    expect(signalMayChangeThread(42, 7)).toBe(false);
  });
});

describe("where it is used", () => {
  const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  const stream = page.slice(page.indexOf("  useOpsStream({"), page.indexOf('}, { enabled: isAuthenticated, label: "CommandChatExactLive" });'));
  const handler = (name: string, next: string) => stream.slice(stream.indexOf(`    ${name}:`), stream.indexOf(`    ${next}:`));

  it("Command Chat and every board (same page) send text and card signals through the shared line", () => {
    for (const [name, next] of [["onNewMessage", "onLeadUpdate"], ["onLeadUpdate", "onGmailNewMessages"], ["onGmailNewMessages", "onReactionUpdate"], ["onTaskUpdate", "onConnected"]] as const) {
      const body = handler(name, next);
      expect(body, name).not.toMatch(/void utils\.[\w.]+\.invalidate\(/);
    }
    expect(handler("onReminderUpdate", "onSuperAlert")).toContain("refreshFeed()");
    expect(read("client/src/pages/BaseboardBoard.tsx")).toContain('<CommandChatExactLive layout="board" />');
    expect(read("client/src/pages/BaseboardRoom.tsx")).toContain('<CommandChatExactLive key={room.key} layout="board" board={room.key} />');
  });

  it("reloads only what a signal can change", () => {
    const onNewMessage = handler("onNewMessage", "onLeadUpdate");
    // The AI task lists only, not every task query (who is signed in, recordings, booking sources).
    const signalHandlers = stream.slice(0, stream.indexOf("    onConnected:"));
    expect(signalHandlers).not.toContain("utils.claudeCustomerTasks.invalidate()");
    expect(page).toContain('liveRefresh.request("tasks:list", () => utils.claudeCustomerTasks.list.invalidate());');
    // This board's feed only for its own channel; an open thread only when the signal may be about it.
    expect(onNewMessage).toContain("if (!updatedChannel || updatedChannel === channel) refreshFeed();");
    expect(onNewMessage).toContain("signalMayChangeThread(openThread, threadParentId)");
    // Private-message lists only for private messages.
    expect(onNewMessage).toContain('if (updatedChannel === "dm") {');
    // A text reloads the text list and the open conversation only.
    const onLeadUpdate = handler("onLeadUpdate", "onGmailNewMessages");
    expect(onLeadUpdate).toContain('liveRefresh.request("sms-inbox"');
    expect(onLeadUpdate).toContain("sms-conversation:${openConversationId}");
    expect(onLeadUpdate).not.toContain("listChannelMessages");
  });

  it("urgent alerts and the first connection still load at once", () => {
    expect(handler("onSuperAlert", "onTaskUpdate")).toContain("void utils.opsChat.getPendingSuperAlerts.invalidate();");
    expect(stream.slice(stream.indexOf("    onConnected:"))).toContain("void utils.opsChat.listChannelMessages.invalidate({ channel });");
  });

  it("the Leads column and the sidebar numbers share the same line (same keys, so a list loads once)", () => {
    const leads = read("client/src/baseboard/useBaseboardLeads.ts");
    const leadsStream = leads.slice(leads.indexOf("  useOpsStream({"), leads.indexOf('label: "BaseboardLeads"'));
    expect(leadsStream).not.toMatch(/void utils\.[\w.]+\.invalidate\(/);
    expect(leadsStream).toContain("liveRefresh.request(`feed:${CHANNEL}`");
    expect(leadsStream).toContain('liveRefresh.request("sms-inbox"');
    expect(read("client/src/baseboard/BbShell.tsx")).toContain('createThrottledRefresh(() => liveRefresh.request("board-numbers", () => utils.opsChat.boardUnreadCounts.invalidate()));');
  });

  it("leaves the database settings, watchdog, AI and texting code alone", () => {
    expect(read("server/db.ts")).toContain("queueLimit");
    expect(read("server/dbWatchdog.ts")).toContain("const POOL_QUEUE_LIMIT           = 50;");
    const lr = read("client/src/baseboard/liveRefresh.ts");
    expect(lr).not.toMatch(/mutate|sendSms|fetch\(/);
  });
});
