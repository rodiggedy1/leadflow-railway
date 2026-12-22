// Smooth pages (owner-approved 2026-12-21: "can you try that for the pages as well?" … "i want everything"):
// the sidebar pages switch inside the app like the boards, load ahead on hover, cross-fade, show grey outlines while
// loading, and show what they last showed (saved in this browser) the moment they open.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { inAppBoardPath, inAppPath, sidebarPageForPath } from "../client/src/baseboard/boardNav";
import {
  SAVED_PAGE_MAX_AGE_MS, SAVED_PAGE_MAX_RECORDS, SAVED_PAGE_PATHS, fitsToSave, forgetSavedPages, isSavedPagePath, queryProcedure,
  savedRecordKey, seedQueries, seedSavedPages, shouldSaveQuery, startSavedPages, usableRecords, type SavedPageRecord,
} from "../client/src/baseboard/savedPages";

const ORIGIN = "https://quote.example.com";
const plainClick = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const link = (href: string, extra: Partial<{ target: string; download: boolean }> = {}) => ({ href, target: "", download: false, ...extra });
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const PAGES = ["/admin/home", "/admin/metrics", "/admin/sms", "/admin/tasks", "/admin/leads-board", "/admin/customers", "/admin/calls-board",
  "/admin/emails-board", "/admin/schedule-board", "/admin/bookings-board", "/admin/invoices-board", "/admin/payroll-board"];

describe("inAppPath: which sidebar links switch inside the app", () => {
  it("all 12 sidebar pages switch inside the app, with their search and hash kept", () => {
    for (const page of PAGES) expect(inAppPath(plainClick, link(page), ORIGIN)).toBe(page);
    expect(inAppPath(plainClick, link(`${ORIGIN}/admin/calls-board?x=1#top`), ORIGIN)).toBe("/admin/calls-board?x=1#top");
    expect(SAVED_PAGE_PATHS).toEqual(PAGES);
  });
  it("boards still switch the same way", () => {
    expect(inAppPath(plainClick, link("/admin/boards/sales"), ORIGIN)).toBe("/admin/boards/sales");
    expect(inAppPath(plainClick, link("/admin/boards/mib-command"), ORIGIN)).toBe("/admin/boards/mib-command");
    // The boards-only check is unchanged: pages are not boards.
    expect(inAppBoardPath(plainClick, link("/admin/calls-board"), ORIGIN)).toBeNull();
  });
  it("Cmd/Ctrl/Shift/Alt-click, middle-click, new tab, downloads and other sites work as before", () => {
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) expect(inAppPath({ ...plainClick, [key]: true }, link("/admin/sms"), ORIGIN)).toBeNull();
    expect(inAppPath({ ...plainClick, button: 1 }, link("/admin/sms"), ORIGIN)).toBeNull();
    expect(inAppPath({ ...plainClick, defaultPrevented: true }, link("/admin/sms"), ORIGIN)).toBeNull();
    expect(inAppPath(plainClick, link("/admin/sms", { target: "_blank" }), ORIGIN)).toBeNull();
    expect(inAppPath(plainClick, link("/admin/sms", { download: true }), ORIGIN)).toBeNull();
    expect(inAppPath(plainClick, link("https://other.example.com/admin/sms"), ORIGIN)).toBeNull();
    expect(inAppPath(plainClick, link("http://[bad"), ORIGIN)).toBeNull();
  });
  it("Settings, the old Command Chat page and older pages keep a normal page load", () => {
    for (const path of ["/admin/settings", "/admin/command-chat", "/agent", "/admin/leads", "/admin/day-board", "/admin/sms-campaigns", "/admin/calls-board/extra"]) {
      expect(inAppPath(plainClick, link(path), ORIGIN)).toBeNull();
    }
    expect(sidebarPageForPath("/admin/payroll-board/")).toBe("payroll");
    expect(sidebarPageForPath("/admin/settings")).toBeNull();
  });
});

describe("saved page data: what is kept", () => {
  const key = (path: string[], input?: unknown) => [path, { input, type: "query" }] as const;
  it("only answers received on the 12 sidebar pages", () => {
    expect(isSavedPagePath("/admin/schedule-board")).toBe(true);
    expect(isSavedPagePath("/admin/schedule-board/")).toBe(true);
    expect(isSavedPagePath("/admin/boards/sales")).toBe(false);
    expect(isSavedPagePath("/admin/settings")).toBe(false);
    expect(shouldSaveQuery(key(["voice", "listCalls"]), "/admin/calls-board")).toBe(true);
    expect(shouldSaveQuery(key(["voice", "listCalls"]), "/admin/settings")).toBe(false);
  });
  it("never anything about signing in", () => {
    for (const path of [["agents", "me"], ["agents", "list"], ["auth", "me"], ["admin", "loginStatus"], ["x", "sessionInfo"], ["x", "getToken"], ["x", "resetPassword"], ["x", "secretValue"], ["x", "credentials"], ["x", "apiKeyStatus"]]) {
      expect(shouldSaveQuery(key(path), "/admin/home")).toBe(false);
    }
  });
  it("only tRPC answers (not other cached things)", () => {
    expect(queryProcedure(key(["leadflowSchedule", "getSchedule"], { date: "2026-12-21" }))).toBe("leadflowSchedule.getSchedule");
    expect(queryProcedure(["plain-key"])).toBeNull();
    expect(shouldSaveQuery(["plain-key"], "/admin/home")).toBe(false);
  });
  it("answers too big or not plain are skipped", () => {
    expect(fitsToSave({ rows: [1, 2, 3] })).toBe(true);
    expect(fitsToSave(undefined)).toBe(false);
    expect(fitsToSave({ big: BigInt(1) })).toBe(false);
    expect(fitsToSave({ text: "x".repeat(1_600_000) })).toBe(false);
  });
});

describe("saved page data: what is shown", () => {
  const NOW = Date.now();
  const record = (userId: string, name: string, ageMs: number): SavedPageRecord => {
    const queryKey = [["voice", name], { type: "query" }];
    return { key: savedRecordKey(userId, queryKey), userId, queryKey, savedAt: NOW - ageMs, data: { name } };
  };
  it("only the signed-in person's copies, newest first, never older than a day, at most the limit", () => {
    const records = [record("7", "old", SAVED_PAGE_MAX_AGE_MS + 1), record("9", "other", 1000), record("7", "a", 5000), record("7", "b", 1000)];
    expect(usableRecords(records, "7", NOW).map((item) => (item.data as { name: string }).name)).toEqual(["b", "a"]);
    const many = Array.from({ length: SAVED_PAGE_MAX_RECORDS + 20 }, (_, index) => record("7", `q${index}`, index));
    expect(usableRecords(many, "7", NOW)).toHaveLength(SAVED_PAGE_MAX_RECORDS);
  });
  it("a saved copy never replaces fresh data, and still counts as old so the page asks the server again", () => {
    const client = new QueryClient();
    const fresh = record("7", "fresh", 1000);
    const missing = record("7", "missing", 60_000);
    client.setQueryData(fresh.queryKey, { name: "from server" });
    expect(seedQueries(client, [fresh, missing])).toBe(1);
    expect(client.getQueryData(fresh.queryKey)).toEqual({ name: "from server" });
    expect(client.getQueryData(missing.queryKey)).toEqual({ name: "missing" });
    expect(client.getQueryState(missing.queryKey)?.dataUpdatedAt).toBe(missing.savedAt);
    expect(client.getQueryCache().find({ queryKey: missing.queryKey })?.isStaleByTime(30_000)).toBe(true);
  });
});

describe("saved page data: keeping and showing again in this tab", () => {
  const globals = globalThis as unknown as { window?: unknown };
  const hadWindow = "window" in globals;
  afterEach(async () => {
    await forgetSavedPages();
    if (!hadWindow) delete globals.window;
  });

  async function loadOnPage(client: QueryClient, pathname: string, queryKey: unknown[], data: unknown) {
    globals.window = { location: { pathname } };
    const observer = new QueryObserver(client, { queryKey, queryFn: async () => data, staleTime: 30_000 });
    const stop = observer.subscribe(() => undefined);
    await client.getQueryCache().find({ queryKey })!.promise;
    return stop;
  }

  it("an answer received on a sidebar page is shown again at once when the page reopens (even if the cache dropped it)", async () => {
    const client = new QueryClient();
    startSavedPages(client, "7");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const queryKey = [["voice", "listCalls"], { input: { page: 1 }, type: "query" }];
    const stop = await loadOnPage(client, "/admin/calls-board", queryKey, { calls: ["Invented caller 555-0100"] });
    stop();
    client.removeQueries({ queryKey });
    expect(client.getQueryData(queryKey)).toBeUndefined();
    seedSavedPages();
    expect(client.getQueryData(queryKey)).toEqual({ calls: ["Invented caller 555-0100"] });
  });

  it("answers received elsewhere, sign-in answers, and anything after sign-out are not shown", async () => {
    const client = new QueryClient();
    startSavedPages(client, "7");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const boardKey = [["opsChat", "listChannelMessages"], { input: { channel: "sales" }, type: "query" }];
    const meKey = [["agents", "me"], { type: "query" }];
    const pageKey = [["leadflowJobs", "dayBoard"], { input: { date: "2026-12-21" }, type: "query" }];
    (await loadOnPage(client, "/admin/boards/sales", boardKey, [{ id: 1 }]))();
    (await loadOnPage(client, "/admin/home", meKey, { id: 7 }))();
    (await loadOnPage(client, "/admin/schedule-board", pageKey, { jobs: [] }))();
    client.clear();
    seedSavedPages();
    expect(client.getQueryData(boardKey)).toBeUndefined();
    expect(client.getQueryData(meKey)).toBeUndefined();
    expect(client.getQueryData(pageKey)).toEqual({ jobs: [] });
    await forgetSavedPages();
    client.clear();
    seedSavedPages();
    expect(client.getQueryData(pageKey)).toBeUndefined();
  });
});

describe("smooth pages wiring", () => {
  it("the sidebar uses the page-aware switch, loads ahead on hover, and shows saved data before the fade", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("const to = inAppPath(event,");
    expect(shell).toContain("void preloadAppPage(to).then(() => { seedSavedPages(); showBoard(to, (path) => navigate(path)); });");
    expect(shell).toContain("onMouseEnter={() => warmPage(item.href)} onFocus={() => warmPage(item.href)}");
    expect(shell).toContain("if (meId !== undefined && meId !== null) { if (queryClient) startSavedPages(queryClient, String(meId)); }");
    expect(shell).toContain("else if (signedOut) void forgetSavedPages();");
  });
  it("the 12 pages load ahead of time like the board pages", () => {
    const app = read("client/src/App.tsx");
    for (const [name, key] of [["Metrics", "metrics"], ["BaseboardHome", "home"], ["Inbox", "inbox"], ["BaseboardTasks", "tasks"], ["BaseboardLeads", "leads"],
      ["BaseboardCustomers", "customers"], ["BaseboardCalls", "calls"], ["BaseboardEmails", "emails"], ["BaseboardSchedule", "schedule"],
      ["BaseboardBookings", "bookings"], ["BaseboardInvoices", "invoices"], ["BaseboardPayroll", "payroll"]]) {
      const short = key[0].toUpperCase() + key.slice(1);
      expect(app).toContain(`const ${name} = Sidebar${short}Page; // smooth pages: loads ahead of time (boardNav.ts)`);
      expect(read("client/src/baseboard/boardNav.ts")).toContain(`export const Sidebar${short}Page = preloadableLazy(() => import("@/pages/${name}"));`);
    }
    expect(app).toContain('const SettingsExactLive = lazy(() => import("./pages/SettingsExactLive"));');
  });
  it("signing out also removes the saved page data", () => {
    const store = read("client/src/baseboard/boardFeedStore.ts");
    expect(store).toContain("const pages = forgetSavedPages();");
    expect(store).toContain("Promise.all([cleared, pages])");
  });
  it("grey outlines replace the main Loading… lines (screen readers still hear them)", () => {
    const pages: Array<[string, string]> = [
      ["BaseboardHome", 'label="Loading your team’s updates…"'], ["Inbox", 'label="Loading conversations…"'], ["Inbox", 'label="Loading text history…"'],
      ["BaseboardTasks", 'label="Loading tasks…"'], ["BaseboardLeads", 'label="Loading leads…"'], ["BaseboardCustomers", 'label="Loading customer records…"'],
      ["BaseboardCalls", 'label="Loading calls…"'], ["BaseboardEmails", 'label="Loading email conversations…"'], ["BaseboardSchedule", 'label="Loading live schedule…"'],
      ["BaseboardSchedule", 'label="Loading Day Board…"'], ["BaseboardBookings", "label={`Loading ${view}`}"], ["BaseboardInvoices", 'label="Loading invoices…"'],
      ["BaseboardPayroll", 'label="Loading LeadFlow payroll data…"'],
    ];
    for (const [page, label] of pages) expect(read(`client/src/pages/${page}.tsx`)).toContain(`<BbLoadingRows ${label}`);
    const rows = read("client/src/baseboard/BbLoadingRows.tsx");
    expect(rows).toContain('role="status" aria-busy="true" aria-label={label}');
    expect(read("client/src/baseboard/baseboard.css")).toContain("@media (prefers-reduced-motion: reduce) { .bb-root .bb-loadrow i { animation: none; } }");
  });
});
