// Baseboard Metrics page (owner-approved 2026-12-17). Offline, invented data, no backend: the page is rendered with a
// fake trpc that answers only the read-only queries the page uses. Checks real data reaches the prototype layout,
// every section of the old Metrics page is still there, sample figures are labelled, and nothing writes data.
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The vitest server config compiles JSX with the classic transform; existing app files (AdminHeader) rely on the
// automatic transform the Vite client build uses, so make React visible globally before the page is imported.
(globalThis as any).React = React;

const calls: string[] = [];
const mutations: string[] = [];

const FIXTURES: Record<string, unknown> = {
  "agents.me": { id: 1, name: "Test Owner", isAdmin: true, pagePermissions: null },
  "leadflowJobs.dashboardOverview": {
    jobs: [
      { jobStatus: "completed" }, { jobStatus: "completed" }, { jobStatus: "completed" },
      { jobStatus: "in_progress" }, { jobStatus: "on_the_way" },
      { jobStatus: "assigned" }, { jobStatus: "assigned" },
    ],
    metrics: { jobsToday: 7, completedJobs: 3, scheduledValueCents: 123456, newLeads: 9, unrespondedLeads: 4 },
    activities: [{ id: 1, eventType: "booking_confirmed", title: "Invented booking confirmed", body: null, createdAt: "2026-12-17T14:24:00Z" }],
  },
  "bookings.todayStats": { bookedCount: 5, bookedRevenue: 1890, bookingDetails: [] },
  "leads.getUnansweredCsCount": { count: 6 },
  "gmail.getUnreadCount": { count: 2 },
  "missedCalls.getPendingCount": { count: 1 },
  "opsChat.boardUnreadCounts": { command: 0, sales: 4, office: 120 },
  "opsChat.directMessageInbox": [{ agentId: 7, key: "k", name: "Invented Person", photoUrl: null, unread: 2, lastMessage: { id: 1, ts: 1, from: "x", body: "y", mine: false } }],
  "opsChat.getAgentStatusList": { agents: [{ id: 7, lastSeenAt: Date.now(), awayStatus: null, onCallSince: null }] },
  "metrics.getAiAlerts": { alerts: [{ type: "warning", title: "Invented alert", summary: "Summary", detail: "Detail" }] },
};

function overview(range: string) {
  if (range === "today") return { sources: [{ source: "Thumbtack", leads: 3, booked: 1 }, { source: "Website", leads: 2, booked: 0 }, { source: "Empty", leads: 0, booked: 0 }] };
  return {
    kpis: { totalRevenue: 98765, totalLeads: 432, totalBooked: 120, convRate: 28, avgJobValue: 210 },
    monthly: [{ month: "Dec", revenue: 4321, leads: 40, booked: 11, conv: 27, recurring: 15 }],
    funnel: [{ step: "Leads", value: 432, pct: 100 }, { step: "Booked", value: 120, pct: 28 }],
    quality: [{ label: "On-time arrival", value: 93 }],
    operational: { avgResponseSecs: 75, closeRateAfterQuote: 41 },
    serviceTypeBreakdown: [{ name: "Standard", value: 10 }],
    sources: [{ source: "Google Ads", leads: 50, booked: 10 }],
  };
}

function fakeTrpc(path: string[] = []): unknown {
  return new Proxy(() => undefined, {
    get(_target, key: string) {
      if (key === "useQuery") {
        return (input: { range?: string } | undefined) => {
          const name = path.join(".");
          calls.push(name);
          const data = name === "metrics.getOverview" ? overview(input?.range ?? "12m") : FIXTURES[name];
          return { data, isLoading: false, isError: false, isFetching: false, refetch: () => undefined };
        };
      }
      if (key === "useMutation") {
        return () => { mutations.push(path.join(".")); return { mutate: () => undefined, isPending: false }; };
      }
      if (key === "useUtils" || key === "useContext") return () => fakeTrpc([]);
      return fakeTrpc([...path, key]);
    },
  });
}

vi.mock("@/lib/trpc", () => ({ trpc: fakeTrpc() }));
vi.mock("@/components/AdminPageGuard", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/NotificationBell", () => ({ default: () => React.createElement("span", { "data-bell": "existing" }) }));
vi.mock("recharts", async () => {
  const stub = ({ children }: { children?: React.ReactNode }) => React.createElement("div", { "data-chart": true }, children);
  const names = ["Area", "AreaChart", "Bar", "CartesianGrid", "Cell", "ComposedChart", "Legend", "Line", "LineChart", "Pie", "PieChart", "ResponsiveContainer", "Tooltip", "XAxis", "YAxis"];
  return Object.fromEntries(names.map((name) => [name, stub]));
});

const root = resolve(import.meta.dirname, "..");

describe("Baseboard Metrics page", async () => {
  const { default: Metrics } = await import("../client/src/pages/Metrics");
  const html = renderToStaticMarkup(React.createElement(Metrics));
  const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

  it("wraps the page in the scoped Baseboard root with the Metrics item active", () => {
    expect(html).toContain('class="bb-root bb-shell');
    expect(html).toMatch(/<a href="\/admin\/metrics" class="bb-nav is-active" aria-current="page">/);
  });

  it("fills the prototype's daily briefing with real data", () => {
    expect(text).toMatch(/Good (morning|afternoon|evening), Test\./);
    expect(text).toContain("Your team has 7 cleanings on the schedule today.");
    expect(text).toContain("$1,235"); // scheduled revenue 123456 cents
    expect(text).toContain("7 appointments today");
    expect(text).toContain("$1,890 booked today");
    expect(text).toContain("4 awaiting first contact");
    expect(text).toContain("3 / 7");
    expect(text).toContain("3 completed");
    expect(text).toContain("2 in progress");
    expect(text).toContain("2 upcoming");
    expect(text).toContain("Thumbtack");
    expect(text).toContain("3 leads");
    expect(text).not.toContain("Empty");
    expect(text).toContain("Invented booking confirmed");
  });

  it("labels the figures that have no data source yet as samples", () => {
    expect(text).toContain("AI actions *");
    expect(text).toContain("Tasks awaiting review *");
    expect(text).toContain("Pending approvals *");
    expect(text).toContain("AI workforce *");
    expect(text).toMatch(/Sample figures from the Baseboard prototype/);
  });

  it("keeps every section of the previous Metrics page", () => {
    for (const title of [
      "Refresh", "Today", "7 days", "30 days", "90 days", "12 months", "All sources",
      "Total revenue", "Lead volume", "Booking conversion", "Avg job value",
      "Revenue, leads, and bookings over time", "Live data", "Sales funnel", "Conversion rate over time",
      "Recurring customer growth", "Lead source performance", "AI growth alerts", "Bookings by job type",
      "Operational health", "Avg response time", "Close rate after quote",
    ]) expect(text, title).toContain(title);
    expect(text).toContain("$98,765");
    expect(text).toContain("Google Ads");
    expect(text).toContain("Invented alert");
    expect(text).toContain("1m 15s");
    expect(text).toContain("41%");
  });

  it("shows Performance first, under the greeting, and today's cards after it (owner, 2026-12-18)", () => {
    const greeting = text.search(/Good (morning|afternoon|evening), Test\./);
    const performance = text.indexOf("Performance Revenue, leads, bookings");
    const todayHead = text.indexOf("Today Today's schedule, sales and what needs your attention.");
    expect(greeting).toBeGreaterThanOrEqual(0);
    expect(performance).toBeGreaterThan(greeting);
    expect(text.indexOf("Total revenue")).toBeGreaterThan(performance);
    expect(todayHead).toBeGreaterThan(text.indexOf("Operational health"));
    for (const later of ["Scheduled revenue", "Needs your attention", "Sales today", "AI workforce *", "Latest activity", "Sample figures from the Baseboard prototype"]) {
      expect(text.indexOf(later), later).toBeGreaterThan(todayHead);
    }
  });

  it("uses only existing read-only queries and starts no data changes", () => {
    expect(new Set(calls)).toEqual(new Set([
      "agents.me", "leads.getUnansweredCsCount", "leadflowJobs.dashboardOverview", "gmail.getUnreadCount",
      "missedCalls.getPendingCount", "opsChat.boardUnreadCounts", "opsChat.directMessageInbox", "opsChat.getAgentStatusList",
      "opsChat.searchCustomers", "bookings.todayStats", "metrics.getOverview", "metrics.getAiAlerts",
      // Utility bar (owner, 2026-12-18): open-task count and the Notifications popover (all existing read-only queries).
      "claudeCustomerTasks.list", "opsChat.getMyProfile", "opsChat.listChannelMessages", "opsChat.listActiveThreads", "opsChat.getAllAgentPhotoMap",
      // Same top bar on every page (owner, 2026-12-19): the team availability icon's existing read-only list.
      "opsChat.teamAvailabilityNotes",
      // Reminder popup on every page (owner-approved 2026-12-19): the existing read-only list of the caller's due reminders.
      "opsChat.getDueReminders",
    ]));
    // Only Sign out, Notifications' "Mark all read" (the caller's own thread read markers) and the reminder popup's existing
    // Snooze / Done are prepared; all run only when clicked.
    expect(new Set(mutations)).toEqual(new Set(["agents.logout", "opsChat.markAllActiveThreadsRead", "opsChat.dismissReminder", "opsChat.snoozeReminder"]));
  });

  it("shows real sidebar counts and Command Chat boards and direct messages", () => {
    expect(html).toMatch(/href="\/admin\/sms" class="bb-nav"[^>]*>.*?<span class="bb-nav-count">6<\/span>/);
    expect(html).toMatch(/href="\/admin\/emails-board" class="bb-nav"[^>]*>.*?<span class="bb-nav-count">2<\/span>/);
    expect(text).toContain("Command Chat");
    expect(text).toContain("Same day operations");
    // New-message numbers next to the boards (owner, 2026-12-18), "99+" above 99; none when a board has nothing new.
    expect(html).toMatch(/href="\/admin\/boards\/sales" class="bb-room has-unread"[^>]*>.*?<span class="bb-room-unread">4<\/span>/);
    expect(html).toMatch(/href="\/admin\/boards\/office" class="bb-room has-unread"[^>]*>.*?<span class="bb-room-unread">99\+<\/span>/);
    expect(html).toContain('href="/admin/boards/renewals" class="bb-room"');
    expect(html).toContain('href="/admin/boards/mib-command" class="bb-room"');
    expect(text).toContain("Invented Person");
    // The old bell never loaded anything (its query was switched off); the prototype Notifications button replaces it.
    expect(html).toContain('aria-label="Notifications');
    expect(html).toContain('href="/admin/tasks"');
    // Customers, Invoices and Payroll moved into the workspace dropdown (owner, 2026-12-18); see baseboardUtility.test.ts.
    expect(html).not.toContain('href="/admin/customers" class="bb-nav');
    expect(html).toContain('class="bb-workspace"');
  });

  it("keeps every destination of the old Metrics top menu reachable", async () => {
    const header = readFileSync(resolve(root, "client/src/components/AdminHeader.tsx"), "utf8");
    const navBlock = header.slice(header.indexOf("export const NAV_ENTRIES"), header.indexOf("// ── Voice nav badge"));
    const hrefs = Array.from(navBlock.matchAll(/^\s*\{[^/\n]*href: "([^"]+)"/gm)).map((match) => match[1]);
    expect(hrefs.length).toBeGreaterThan(25);
    const { allPagesMenu } = await import("../client/src/baseboard/shellModel");
    const { NAV_ENTRIES } = await import("../client/src/components/AdminHeader");
    const menuHrefs = new Set(allPagesMenu(NAV_ENTRIES).flatMap((group) => group.links.map((link) => link.href)));
    for (const href of [...hrefs, "/admin/command-center", "/agent"]) expect(menuHrefs.has(href), href).toBe(true);
  });
});

describe("Baseboard Metrics helpers", async () => {
  const today = await import("../client/src/baseboard/metricsToday");
  const shell = await import("../client/src/baseboard/shellModel");

  it("splits today's visits into completed, in progress and upcoming", () => {
    expect(today.splitOperations([])).toEqual({ total: 0, completed: 0, inProgress: 0, upcoming: 0, completedPct: 0, inProgressPct: 0 });
    const split = today.splitOperations([{ jobStatus: "completed" }, { jobStatus: "arrived" }, { jobStatus: "wrapping_up" }, { jobStatus: "assigned" }]);
    expect(split).toMatchObject({ total: 4, completed: 1, inProgress: 2, upcoming: 1, completedPct: 25, inProgressPct: 50 });
  });

  it("uses Eastern time for the date, greeting and activity times", () => {
    const lateEveningUtc = new Date("2026-12-18T03:30:00Z"); // 10:30 PM on Dec 17 in New York
    expect(today.easternIsoDate(lateEveningUtc)).toBe("2026-12-17");
    expect(today.easternLongDate(lateEveningUtc)).toBe("Thursday, December 17");
    expect(today.greetingFor(lateEveningUtc)).toBe("Good evening");
    expect(today.greetingFor(new Date("2026-12-17T14:00:00Z"))).toBe("Good morning");
    expect(today.greetingFor(new Date("2026-12-17T19:00:00Z"))).toBe("Good afternoon");
    expect(today.easternTime("2026-12-17T14:24:00Z")).toBe("9:24 AM");
  });

  it("formats money, plurals, names and event labels", () => {
    expect(today.formatCents(842050)).toBe("$8,421");
    expect(today.formatDollars(2340)).toBe("$2,340");
    expect(today.plural(1, "lead")).toBe("1 lead");
    expect(today.plural(0, "cleaning")).toBe("0 cleanings");
    expect(today.firstName("  Ada  Lovelace ")).toBe("Ada");
    expect(today.firstName(null)).toBe("");
    expect(today.eventLabel("booking_confirmed")).toBe("Booking confirmed");
    expect(today.eventLabel(null)).toBe("Activity");
  });

  it("orders today's sources by leads and drops empty ones", () => {
    expect(today.todaySources([{ source: "B", leads: 1, booked: 0 }, { source: "A", leads: 5, booked: 1 }, { source: "C", leads: 0, booked: 0 }]).map((row) => row.source)).toEqual(["A", "B"]);
  });

  it("matches Command Chat's online rule and badge caps", () => {
    const now = 1_000_000_000;
    expect(shell.isOnline({ lastSeenAt: now - 60_000, awayStatus: null, onCallSince: null }, now)).toBe(true);
    expect(shell.isOnline({ lastSeenAt: now - 5 * 60_000, awayStatus: null, onCallSince: null }, now)).toBe(false);
    expect(shell.isOnline({ lastSeenAt: now, awayStatus: "lunch", onCallSince: null }, now)).toBe(false);
    expect(shell.badge(0)).toBeNull();
    expect(shell.badge(150)).toBe("99+");
    expect(shell.initials("Ada Byron Lovelace")).toBe("AL");
  });

  it("sorts direct messages: unread first, then most recent", () => {
    const people = [
      { agentId: 1, name: "Old", photoUrl: null, unread: 0, lastMessage: { ts: 1 } },
      { agentId: 2, name: "Unread", photoUrl: null, unread: 3, lastMessage: { ts: 0 } },
      { agentId: 3, name: "Recent", photoUrl: null, unread: 0, lastMessage: { ts: 9 } },
      { agentId: 4, name: "Never", photoUrl: null, unread: 0, lastMessage: null },
    ];
    expect(shell.sortDirectMessages(people).map((p) => p.name)).toEqual(["Unread", "Recent", "Old", "Never"]);
  });
});
