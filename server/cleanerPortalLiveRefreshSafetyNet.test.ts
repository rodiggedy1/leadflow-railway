// Owner-approved 2026-12-02: the team portal stays current without a manual refresh. Offline: no database, no network.
// The real hook runs in a sandbox with a fake live connection, a fake clock, fake timers and a fake screen.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

const portalHint = vi.hoisted(() => ({ broadcast: vi.fn() }));
vi.mock("./cleanerPortalUpdates", () => ({ broadcastCleanerPortalJobsChanged: portalHint.broadcast }));
vi.mock("./liveTextMonitorData", () => ({ readLiveTextContext: vi.fn(), readLiveTextFeed: vi.fn() }));
vi.mock("./dailyActionAuditData", () => ({ readLeadFlowAuditRecords: vi.fn() }));
vi.mock("./_core/llm", () => ({ invokeLLM: vi.fn() }));
vi.mock("./liveTextMonitorSyncSource", () => ({ readLiveTextSyncSource: vi.fn() }));
vi.mock("./liveTextMonitorSyncRepository", () => ({ persistLiveTextSyncDate: vi.fn() }));
import { syncAndCheckLiveText } from "./liveTextMonitorSync";

const root = resolve(import.meta.dirname, "..");
afterEach(() => { portalHint.broadcast.mockClear(); });

function portal(options: { withScreen?: boolean } = {}) {
  const withScreen = options.withScreen ?? true;
  let clock = Date.parse("2026-12-02T15:00:00Z");
  const streams: FakeStream[] = [];
  let interval: { fn: () => void; ms: number } | null = null;
  const timeouts: Array<() => void> = [];
  const listeners: Record<string, Array<() => void>> = {};
  const screen = { visibilityState: "visible" as "visible" | "hidden" };
  const on = (name: string, fn: () => void) => { (listeners[name] ??= []).push(fn); };
  const off = (name: string, fn: () => void) => { listeners[name] = (listeners[name] ?? []).filter(x => x !== fn); };
  class FakeStream {
    listeners: Record<string, Array<(event: any) => void>> = {};
    onerror: (() => void) | null = null;
    closed = false;
    constructor(public url: string) { streams.push(this); }
    addEventListener(name: string, fn: (event: any) => void) { (this.listeners[name] ??= []).push(fn); }
    emit(name: string, data = "{}") { this.listeners[name]?.forEach(fn => fn({ data })); }
    close() { this.closed = true; }
  }
  let cleanup: (() => void) | undefined;
  const react = { useRef: (value: unknown) => ({ current: value }), useEffect: (effect: () => (() => void) | void) => { cleanup = effect() ?? undefined; } };
  const globals: Record<string, unknown> = {
    EventSource: FakeStream, Math, JSON,
    Date: { now: () => clock },
    setTimeout: (fn: () => void) => { timeouts.push(fn); return timeouts.length; }, clearTimeout: () => undefined,
    require: (id: string) => { if (id === "react") return react; throw new Error(`unexpected import ${id}`); },
  };
  if (withScreen) Object.assign(globals, {
    setInterval: (fn: () => void, ms: number) => { interval = { fn, ms }; return 1; }, clearInterval: () => { interval = null; },
    document: { get visibilityState() { return screen.visibilityState; }, addEventListener: on, removeEventListener: off },
    window: { addEventListener: on, removeEventListener: off },
  });
  const module = { exports: {} as any };
  const code = ts.transpileModule(readFileSync(resolve(root, "client/src/hooks/useCleanerPortalUpdates.ts"), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, { module, exports: module.exports, ...globals });
  const onJobsChanged = vi.fn();
  module.exports.useCleanerPortalUpdates({ onJobsChanged }, { enabled: true });
  return {
    onJobsChanged, streams, screen, listeners, timeouts,
    get interval() { return interval; },
    stream: () => streams.at(-1)!,
    advance(ms: number) { clock += ms; },
    /** Passes time in 15-second steps, running the portal's check each step (as the browser would). */
    pass(ms: number, everyStep?: () => void) { for (let t = 0; t < ms; t += 15_000) { clock += 15_000; everyStep?.(); interval?.fn(); } },
    fire(name: string) { listeners[name]?.forEach(fn => fn()); },
    unmount() { cleanup?.(); },
  };
}

describe("the team portal stays up to date without a refresh", () => {
  it("re-reads the jobs when it connects and whenever the server says jobs changed", () => {
    const p = portal();
    p.stream().emit("connected");
    expect(p.onJobsChanged).toHaveBeenCalledTimes(1);
    p.advance(5_000); p.stream().emit("cleaner_portal_update", JSON.stringify({ type: "jobs_changed" }));
    expect(p.onJobsChanged).toHaveBeenCalledTimes(2);
    expect(p.interval?.ms).toBe(15_000);
  });

  it("a healthy connection (server check-ins every 25 s) is kept, and the jobs are also re-read once a minute", () => {
    const p = portal();
    p.stream().emit("connected");
    let sinceLastPing = 0;
    p.pass(180_000, () => { sinceLastPing += 15_000; if (sinceLastPing >= 25_000) { p.stream().emit("ping"); sinceLastPing = 0; } });
    expect(p.streams).toHaveLength(1); // never replaced
    expect(p.onJobsChanged).toHaveBeenCalledTimes(1 + 3); // connected + one backup reload per minute
  });

  it("a connection that went quiet (no check-in for over 70 s) is replaced, and the new one re-reads the jobs", () => {
    const p = portal();
    p.stream().emit("connected");
    const first = p.stream();
    p.pass(75_000); // silence: the phone's connection died without telling anyone
    expect(first.closed).toBe(true);
    expect(p.streams).toHaveLength(2);
    const before = p.onJobsChanged.mock.calls.length;
    p.stream().emit("connected");
    expect(p.onJobsChanged).toHaveBeenCalledTimes(before + 1);
  });

  it("while the portal is off screen nothing runs; coming back re-reads the jobs at once and replaces the dead connection", () => {
    const p = portal();
    p.stream().emit("connected");
    p.screen.visibilityState = "hidden";
    p.pass(600_000);
    expect(p.onJobsChanged).toHaveBeenCalledTimes(1); // no reloads in the background
    expect(p.streams).toHaveLength(1);
    p.screen.visibilityState = "visible";
    p.fire("visibilitychange");
    expect(p.onJobsChanged).toHaveBeenCalledTimes(2); // re-read straight away
    expect(p.streams).toHaveLength(2); // and a fresh connection
    expect(p.streams[0].closed).toBe(true);
  });

  it("focus, network back and reopening the page also re-read, but never twice within 2 seconds", () => {
    const p = portal();
    p.stream().emit("connected");
    p.advance(10_000); p.stream().emit("ping");
    p.fire("focus"); p.fire("online"); p.fire("pageshow");
    expect(p.onJobsChanged).toHaveBeenCalledTimes(2);
    expect(p.streams).toHaveLength(1); // the connection was healthy: kept
    p.advance(3_000); p.fire("online");
    expect(p.onJobsChanged).toHaveBeenCalledTimes(3);
  });

  it("a connection error still retries as before; the backup reload keeps the jobs fresh meanwhile", () => {
    const p = portal();
    p.stream().emit("connected");
    p.stream().onerror!();
    expect(p.timeouts).toHaveLength(1);
    p.pass(60_000);
    expect(p.onJobsChanged).toHaveBeenCalledTimes(2); // backup reload while the connection is down
    p.timeouts.shift()!();
    expect(p.streams).toHaveLength(2);
  });

  it("closing the portal stops everything", () => {
    const p = portal();
    p.unmount();
    expect(p.stream().closed).toBe(true);
    expect(p.interval).toBeNull();
    expect(Object.values(p.listeners).every(list => list.length === 0)).toBe(true);
  });

  it("works where there is no screen or timer (older browsers, tests): only the live connection, exactly as before", () => {
    const p = portal({ withScreen: false });
    p.stream().emit("connected");
    expect(p.onJobsChanged).toHaveBeenCalledTimes(1);
    expect(p.interval).toBeNull();
  });
});

describe("the Live Text Monitor's Launch27 date sync tells open team portals", () => {
  const DATE = "2026-12-10";
  const messageKey = `session-text:${"a".repeat(64)}`;
  const syncInput = { sessionId: 7, messageKey, revision: "rev-1", actionId: "action-1", serviceDate: DATE };
  const check = { rowKey: messageKey, revision: "rev-1", actions: [{ id: "action-1", syncServiceDate: DATE, records: [] }] } as any;
  const deps = (created: number, updated: number) => ({
    check: vi.fn(async () => check),
    context: vi.fn(async () => ({ row: { key: messageKey, sessionId: 7, revision: "rev-1", identityAmbiguous: false } }) as any),
    source: vi.fn(async () => ({ date: DATE, bookings: [], fetched: 0 }) as any),
    persist: vi.fn(async () => ({ complete: true, created, updated, protectedRecords: 0, refreshedJobIds: [] }) as any),
    now: () => new Date("2026-12-02T15:00:00Z"),
    locks: new Set<string>(),
  });
  it("jobs added or changed: one refresh hint", async () => {
    await syncAndCheckLiveText(syncInput, deps(1, 0));
    await syncAndCheckLiveText(syncInput, deps(0, 2));
    expect(portalHint.broadcast).toHaveBeenCalledTimes(2);
  });
  it("nothing changed, or the save failed: no hint", async () => {
    await syncAndCheckLiveText(syncInput, deps(0, 0));
    const failing = deps(1, 0); failing.persist.mockRejectedValueOnce(new Error("db down"));
    await syncAndCheckLiveText(syncInput, failing);
    expect(portalHint.broadcast).not.toHaveBeenCalled();
  });
});
