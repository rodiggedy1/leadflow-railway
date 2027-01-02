// Speed stage 1 (owner-approved 2027-01-02): speed timing, code files kept between releases, emoji/chat code only where
// used, video scripts on public pages only, background requests in their own batch. Invented data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";
import { speedElementName, speedPagePattern, speedRequestNames } from "../shared/speedNames";
import { cleanSpeedName, recordSpeed, recordSpeedReport, resetSpeedTimings, speedSummary, SPEED_TARGET_MS } from "./speedTimings";
import { registerSpeedReportRoute, SPEED_REPORT_PATH } from "./speedReportRoute";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

beforeEach(() => resetSpeedTimings());

describe("speed names never carry customer data", () => {
  it("turns record numbers, links and tokens in an address into :id", () => {
    expect(speedPagePattern("/admin/bookings/123")).toBe("/admin/bookings/:id");
    expect(speedPagePattern("/book/QF-8f3a9c?ref=casey@example.test")).toBe("/book/:id");
    expect(speedPagePattern("/admin/board/command#top")).toBe("/admin/board/command");
    expect(speedPagePattern("")).toBe("/");
    expect(speedPagePattern("/admin/customers/Casey%20Lark")).toBe("/admin/customers/:id");
  });

  it("names a clicked button by its tag and code style name only, never its words", () => {
    const button = { tagName: "BUTTON", className: "bb-card-btn px-3 text-sm", textContent: "Call Casey Lark (555) 201-3344", closest: () => null };
    expect(speedElementName(button)).toBe("button.bb-card-btn");
    const span = { tagName: "SPAN", className: "", textContent: "Nora Fictional", closest: () => button };
    expect(speedElementName(span)).toBe("button.bb-card-btn");
    expect(speedElementName({ tagName: "DIV", className: "p-4 w-10", closest: () => null })).toBe("div");
    expect(speedElementName({ tagName: "svg", className: { baseVal: "icon" }, closest: () => null })).toBe("svg");
    expect(speedElementName(null)).toBe("page");
  });

  it("reads request names from a request address and drops anything odd", () => {
    expect(speedRequestNames("/api/trpc/opsChat.listChannelMessages,agents.me?batch=1&input=%7B%7D")).toEqual(["opsChat.listChannelMessages", "agents.me"]);
    expect(speedRequestNames("https://example.test/api/trpc/leads.getUnansweredCsCount")).toEqual(["leads.getUnansweredCsCount"]);
    expect(speedRequestNames("/api/trpc/Casey Lark,555-201-3344,a.b")).toEqual(["a.b"]);
    expect(speedRequestNames("/api/speed-report")).toEqual([]);
  });

  it("refuses free text in every kind of name", () => {
    for (const bad of ["Casey Lark", "5552013344", "casey@example.test", "/admin/bookings/123", "/admin/board button.bb-card-btn 555", "/admin/board Call Casey"]) {
      expect(cleanSpeedName("click", bad)).toBeNull();
      expect(cleanSpeedName("page", bad)).toBeNull();
      expect(cleanSpeedName("request", bad)).toBeNull();
    }
    expect(cleanSpeedName("click", "/admin/board/:id button.bb-card-btn")).toBe("/admin/board/:id button.bb-card-btn");
    expect(cleanSpeedName("page", "/admin/bookings/:id")).toBe("/admin/bookings/:id");
    expect(cleanSpeedName("request", "opsChat.listChannelMessages")).toBe("opsChat.listChannelMessages");
  });

  it("keeps no names, phones, emails or message text from a browser report", () => {
    const kept = recordSpeedReport({
      entries: [
        { kind: "click", name: "/admin/board button.bb-card-btn", ms: 45 },
        { kind: "click", name: "Call Casey Lark", ms: 90 },
        { kind: "request", name: "opsChat.sendMessage", ms: 120, body: "Hi Nora, your cleaning is at 10" },
        { kind: "request", name: "555-201-3344", ms: 30 },
        { kind: "page", name: "/admin/customers/casey@example.test", ms: 900 },
        { kind: "server", name: "opsChat.sendMessage", ms: 1 },
        { kind: "click", name: "/admin/board div", ms: "fast" },
      ],
    });
    expect(kept).toBe(2);
    const text = JSON.stringify(speedSummary());
    for (const secret of ["Casey", "Lark", "Nora", "555", "example.test", "cleaning"]) expect(text).not.toContain(secret);
    expect(speedSummary().rows.map(row => `${row.kind}:${row.name}`).sort()).toEqual(["click:/admin/board button.bb-card-btn", "request:opsChat.sendMessage"]);
  });
});

describe("speed numbers", () => {
  it("counts each name with its middle, slow-end and slowest times and how often it passed 80 ms", () => {
    expect(SPEED_TARGET_MS).toBe(80);
    for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 300]) recordSpeed("server", "opsChat.listChannelMessages", ms);
    recordSpeed("server", "agents.me", 5);
    const rows = speedSummary().rows;
    expect(rows[0]).toMatchObject({ kind: "server", name: "opsChat.listChannelMessages", count: 10, overTarget: 2, middleMs: 50, slowMs: 300, slowestMs: 300, averageMs: 75 });
    expect(rows[1]).toMatchObject({ name: "agents.me", count: 1, overTarget: 0 });
  });

  it("refuses silly times and stays bounded", () => {
    expect(recordSpeed("server", "a.b", -1)).toBe(false);
    expect(recordSpeed("server", "a.b", Number.NaN)).toBe(false);
    expect(recordSpeed("server", "a.b", 11 * 60_000)).toBe(false);
    for (let i = 0; i < 500; i++) recordSpeed("server", "a.b", i);
    const row = speedSummary().rows[0];
    expect(row.count).toBe(500);
    expect(row.slowestMs).toBe(499);
    expect(recordSpeedReport({ entries: Array.from({ length: 1000 }, () => ({ kind: "click", name: "/admin div", ms: 1 })) })).toBe(200);
  });

  it("times every server request by name, in memory only", async () => {
    const { router, publicProcedure, adminAgentProcedure } = await import("./_core/trpc");
    const app = router({ speedCheck: router({ ping: publicProcedure.query(() => "pong"), locked: adminAgentProcedure.query(() => "never") }) });
    const caller = app.createCaller({ req: { headers: {} }, res: {}, user: null } as never);
    expect(await caller.speedCheck.ping()).toBe("pong");
    await expect(caller.speedCheck.locked()).rejects.toThrow();
    const names = speedSummary().rows.filter(row => row.kind === "server").map(row => row.name).sort();
    expect(names).toEqual(["speedCheck.locked", "speedCheck.ping"]);
    const trpcSource = read("server/_core/trpc.ts");
    expect(trpcSource.match(/t\.procedure\.use\(/g)).toHaveLength(1);
    expect(trpcSource).toContain("const timedProcedure = t.procedure.use(speedMiddleware);");
    expect(read("server/speedTimings.ts")).not.toMatch(/getDb|drizzle|insert\(|writeFile/);
  });
});

describe("browser speed reports", () => {
  // Calls the route's handler directly (no network), as Express would.
  function route(authorized: boolean) {
    let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
    let path = "";
    registerSpeedReportRoute({ post: (p: string, h: typeof handler) => { path = p; handler = h; } } as never, async () => authorized);
    expect(path).toBe(SPEED_REPORT_PATH);
    return async (body: unknown) => {
      const reply = { status: 200, headers: {} as Record<string, string> };
      const res = {
        status(code: number) { reply.status = code; return res; },
        set(name: string, value: string) { reply.headers[name] = value; return res; },
        json() { return res; },
        end() { return res; },
      };
      await handler!({ body, headers: {} }, res);
      return reply;
    };
  }

  it("needs a staff sign-in and keeps the numbers", async () => {
    expect((await route(false)({ entries: [{ kind: "click", name: "/admin div", ms: 20 }] })).status).toBe(401);
    expect(speedSummary().rows).toHaveLength(0);
    const ok = await route(true)({ entries: [{ kind: "click", name: "/admin div", ms: 20 }] });
    expect(ok).toEqual({ status: 204, headers: { "Cache-Control": "no-store" } });
    expect(speedSummary().rows).toMatchObject([{ kind: "click", name: "/admin div", count: 1 }]);
    expect((await route(true)("not json")).status).toBe(204);
  });

  it("is not a tRPC request, so sending numbers never marks the shared board copies as changed", () => {
    expect(SPEED_REPORT_PATH.startsWith("/api/trpc")).toBe(false);
    expect(read("server/_core/index.ts")).toContain("registerSpeedReportRoute(app);");
    expect(read("server/opsStream.ts")).toContain("export async function isAuthorizedOpsUser(req: Request)");
    expect(read("server/speedRouter.ts")).toContain("summary: adminAgentProcedure.query(");
  });

  it("is sent only from staff pages, and the Speed page is for admins", () => {
    const client = read("client/src/lib/speedTimings.ts");
    expect(client).toContain("const STAFF_PAGE = /^\\/(admin|agent|review)(\\/|$)/;");
    expect(client).toContain('"/api/speed-report"');
    expect(read("client/src/main.tsx")).toContain("startSpeedTimings();");
    expect(read("client/src/main.tsx")).toContain("trpc.createClient({ links: createTrpcLinks() })");
    expect(read("client/src/App.tsx")).toContain('<Route path={"/admin/speed"} component={SpeedPage} />');
    expect(read("client/src/pages/SpeedPage.tsx")).toContain("The Speed page is for admins.");
  });
});

describe("the video scripts load at once on public pages and later on staff pages", () => {
  const html = read("client/index.html");
  const script = /<script>((?:(?!<\/script>)[\s\S])*fast\.wistia\.com\/player\.js[\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

  function run(pathname: string, readyState = "loading") {
    const added: string[] = [];
    const listeners: Record<string, () => void> = {};
    const timers: Array<() => void> = [];
    const idle: Array<() => void> = [];
    const document = { readyState, head: { appendChild: (node: { src: string }) => added.push(node.src) }, createElement: () => ({}) as { src: string } };
    const window = {
      location: { pathname },
      addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; },
      requestIdleCallback: (fn: () => void) => idle.push(fn),
    };
    vm.runInNewContext(script, { window, document, setTimeout: (fn: () => void) => timers.push(fn) });
    const settle = () => {
      listeners.load?.();
      while (timers.length || idle.length) (timers.shift() ?? idle.shift())!();
    };
    return { added, settle };
  }

  it("has no video script tags left in the page head", () => {
    expect(script).not.toBe("");
    expect(html).not.toContain('<script src="https://fast.wistia.com');
    expect(html).toContain("wistia-player[media-id='bzlt49ipk1']:not(:defined)");
    expect(html).toContain("wistia-player[media-id='jtv8f50ale']:not(:defined)");
  });

  it.each(["/", "/apply", "/book/QF-1", "/pay/abc", "/welcome/Jo", "/review/customer-booking-link", "/book-now", "/my-home"])("loads them at once on %s", path => {
    const { added } = run(path);
    expect(added).toEqual([
      "https://fast.wistia.com/player.js",
      "https://fast.wistia.com/embed/bzlt49ipk1.js",
      "https://fast.wistia.com/embed/jtv8f50ale.js",
      "https://fast.wistia.com/embed/hwmi77abbz.js",
    ]);
  });

  it.each(["/admin/board/command", "/admin", "/agent", "/review/settings"])("waits on the staff page %s until it has opened", path => {
    const { added, settle } = run(path);
    expect(added).toEqual([]);
    settle();
    expect(added).toHaveLength(4);
  });

  it("still loads them on a staff page that had already finished opening", () => {
    const { added, settle } = run("/admin/settings", "complete");
    expect(added).toEqual([]);
    settle();
    expect(added).toHaveLength(4);
  });
});

describe("code is split so each screen downloads only what it uses", () => {
  const config = read("vite.config.ts");

  it("no longer forces the chat code or every library into files every page loads", () => {
    expect(config).not.toContain('return "CommandChat"');
    expect(config).not.toMatch(/if \(id\.includes\("node_modules\/"\)\) \{\s*return "vendor-misc";/);
    expect(config).not.toContain('return "vendor-charts"');
    expect(config).not.toContain('return "vendor-framer"');
  });

  it("keeps React in one file that loads up front, as before", () => {
    const rule = /if \((\/node_modules[^\n]*\/)\.test\(id\)\) \{\s*return "vendor-misc";/.exec(config);
    expect(rule).not.toBeNull();
    const pattern = new RegExp(rule![1].slice(1, -1));
    for (const id of ["/x/node_modules/react/index.js", "/x/node_modules/react-dom/client.js", "/x/node_modules/scheduler/index.js", "/x/node_modules/use-sync-external-store/shim/index.js"]) expect(pattern.test(id)).toBe(true);
    for (const id of ["/x/node_modules/react-router/index.js", "/x/node_modules/emoji-picker-react/dist/index.js", "/x/node_modules/recharts/index.js"]) expect(pattern.test(id)).toBe(false);
    expect(config).toContain('return "vendor-emoji"');
  });
});

describe("background requests go out on their own", () => {
  it("sends the sidebar counts and routine checks in the background batch", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain('const BACKGROUND = { ...QUIET, trpc: { context: { batch: "background" } } } as const;');
    for (const name of ["leads.getUnansweredCsCount", "leadflowJobs.dashboardOverview", "gmail.getUnreadCount", "missedCalls.getPendingCount", "opsChat.threadsUnreadCount", "opsChat.boardUnreadCounts", "opsChat.directMessageInbox", "opsChat.getAgentStatusList"]) {
      expect(shell).toMatch(new RegExp(`trpc\\.${name.replace(".", "\\.")}\\.useQuery\\([^\\n]*\\{ \\.\\.\\.BACKGROUND,`));
    }
    const utility = read("client/src/baseboard/BbUtility.tsx");
    for (const name of ["claudeCustomerTasks.list", "opsChat.getMyProfile", "opsChat.listActiveThreads", "opsChat.directMessageInbox", "opsChat.getAllAgentPhotoMap"]) {
      expect(utility).toMatch(new RegExp(`trpc\\.${name.replace(".", "\\.")}\\.useQuery\\([^\\n]*\\{ \\.\\.\\.BACKGROUND,`));
    }
    // The Command board asks for the same feed itself, so this one keeps its usual request.
    expect(utility).toMatch(/trpc\.opsChat\.listChannelMessages\.useQuery\(\{ channel: "command" \}, \{ \.\.\.QUIET,/);
    const watcher = read("client/src/components/LeadAssignmentWatcher.tsx");
    expect(watcher.match(/trpc: \{ context: \{ batch: "background" \} \}/g)).toHaveLength(2);
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("refetchInterval: 3_000, refetchIntervalInBackground: false, ...background });");
  });
});
