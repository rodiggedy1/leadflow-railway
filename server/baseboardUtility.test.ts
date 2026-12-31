// Baseboard utility bar, Tasks page and Customers page (owner, 2026-12-18). Offline, invented data only.
// Checks the pure rules (notifications, task statuses and filters, customer helpers), the routes, and that the
// new styles stay inside Baseboard.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildNotices, customerHref, displayPhone, filterNotices, initialsOf, isRecurring, matchesCustomerFilter, matchesTaskFilter,
  mentionPatternFor, mentionSeenKey, taskRowStatus, taskStats, upcomingCount,
} from "../client/src/baseboard/utilityModel";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

describe("Notifications rules", () => {
  const T = Date.UTC(2026, 11, 18, 15, 0);
  const base = { people: [], threads: [], messages: [], photoFor: () => null, dmHref: "/admin/command-chat" };

  it("uses Command Chat's @mention rule and its 'last seen' key", () => {
    const pattern = mentionPatternFor(["Sam Owner"])!;
    expect(pattern.test("thanks @Sam Owner!")).toBe(true);
    expect(pattern.test("@sam owner can you check")).toBe(true);
    expect(pattern.test("Sam Owner without the at sign")).toBe(false);
    expect(mentionPatternFor(["", " "])).toBeNull();
    expect(mentionSeenKey("Sam Owner")).toBe("cmd_lastSeenMsgId_Sam Owner");
  });

  it("lists mentions, thread replies and private messages, newest first, never my own", () => {
    const notices = buildNotices({ ...base, myNames: ["Sam Owner"], lastSeenMentionId: 10,
      messages: [
        { id: 9, ts: T - 5000, from: "Jordan Lee", body: "@Sam Owner old one", threadParentId: null },
        { id: 11, ts: T - 1000, from: "Riley Park", body: "@Sam Owner please call back", threadParentId: null },
        { id: 12, ts: T - 900, from: "Sam Owner", body: "@Sam Owner note to self", threadParentId: null },
        { id: 13, ts: T - 800, from: "Riley Park", body: "@Sam Owner in a thread", threadParentId: 2 },
      ],
      threads: [
        { parentId: 2, parentBody: "Parent", lastReplyFrom: "Avery Stone", lastReplyBody: "On my way", lastReplyTs: T - 500, hasUnread: true },
        { parentId: 3, parentBody: "Parent", lastReplyFrom: "Sam Owner", lastReplyBody: "Mine", lastReplyTs: T - 400, hasUnread: false },
      ],
      people: [
        { key: "agent:7", agentId: 7, name: "Jordan Lee", photoUrl: null, unread: 2, lastMessage: { body: "Hi", ts: T - 100, mine: false } },
        { key: "agent:8", agentId: 8, name: "Riley Park", photoUrl: null, unread: 0, lastMessage: { body: "Sent by me", ts: T, mine: true } },
      ],
    });
    expect(notices.map((notice) => notice.key)).toEqual(["dm-agent:7", "thread-2", "mention-11", "mention-9"]);
    expect(notices.map((notice) => notice.unread)).toEqual([true, true, true, false]);
    expect(filterNotices(notices, "unread")).toHaveLength(3);
    expect(filterNotices(notices, "mentions").map((notice) => notice.key)).toEqual(["mention-11", "mention-9"]);
    expect(notices[0]).toMatchObject({ title: "Message from Jordan Lee", where: "Direct message" });
    expect(notices[1]).toMatchObject({ title: "Avery Stone replied in a thread", where: "Command Chat" });
    // Owner, 2026-12-27: clicking a thread reply opens that thread on the board, not just the board.
    expect(notices[1].href).toBe("/admin/boards/mib-command?thread=2");
  });
});

describe("Tasks page rules", () => {
  it("maps LeadFlow task states onto the prototype's statuses", () => {
    expect(taskRowStatus({ status: "done" }, true)).toBe("completed");
    expect(taskRowStatus({ status: "unclaimed" }, true)).toBe("approval");
    expect(taskRowStatus({ status: "claimed" }, true)).toBe("approval");
    expect(taskRowStatus({ status: "unclaimed" }, false)).toBe("attention");
    expect(taskRowStatus({ status: "claimed" }, false)).toBe("progress");
  });

  it("filters and counts like the prototype", () => {
    const statuses = ["completed", "approval", "attention", "progress", "attention"] as const;
    expect(taskStats(statuses)).toEqual({ total: 5, completed: 1, toConfirm: 1, attention: 2 });
    expect(statuses.filter((status) => matchesTaskFilter(status, "attention"))).toHaveLength(2);
    expect(statuses.filter((status) => matchesTaskFilter(status, "confirm"))).toEqual(["approval"]);
    expect(statuses.filter((status) => matchesTaskFilter(status, "confirmed"))).toEqual(["completed"]);
    expect(statuses.filter((status) => matchesTaskFilter(status, "all"))).toHaveLength(5);
  });
});

describe("Customers page rules", () => {
  it("tells recurring from one-time customers", () => {
    expect(isRecurring("Every 2 weeks")).toBe(true);
    expect(isRecurring("Weekly")).toBe(true);
    expect(isRecurring("One time")).toBe(false);
    expect(isRecurring("one-time")).toBe(false);
    expect(isRecurring(null)).toBe(false);
    expect(matchesCustomerFilter("Weekly", "recurring")).toBe(true);
    expect(matchesCustomerFilter("Weekly", "one-time")).toBe(false);
    expect(matchesCustomerFilter(null, "one-time")).toBe(true);
  });

  it("counts upcoming services and builds links and labels", () => {
    expect(upcomingCount([{ lastServiceDate: "2026-12-20", status: "scheduled" }, { lastServiceDate: "2026-12-21", status: "cancelled" }, { lastServiceDate: "2026-12-01", status: "completed" }], "2026-12-18")).toBe(1);
    expect(customerHref("+12025550100", "Pat Doe", "messages")).toBe("/admin/customers?phone=%2B12025550100&name=Pat+Doe&tab=messages");
    expect(displayPhone("+12025550100")).toBe("(202) 555-0100");
    expect(displayPhone("")).toBe("No phone recorded");
    expect(initialsOf("Pat Doe")).toBe("PD");
  });
});

describe("Routes, links and styles", () => {
  const app = read("client/src/App.tsx");
  const shell = read("client/src/baseboard/BbShell.tsx");
  const utility = read("client/src/baseboard/BbUtility.tsx");
  const pagesCss = read("client/src/baseboard/baseboard-pages.css");

  it("adds /admin/tasks and /admin/customers and keeps the old customer profile page", () => {
    expect(app).toContain('<Route path={"/admin/tasks"} component={BaseboardTasks} />');
    expect(app).toContain('<Route path={"/admin/customers"} component={BaseboardCustomers} />');
    expect(app).toContain('"/admin/customer-profile"');
  });

  it("workspace dropdown (owner, 2026-12-18): Customers, Invoices and Payroll move from the sidebar list into the dropdown", async () => {
    const { BB_MENU_ITEMS, BB_SIDEBAR_ITEMS, BB_NAV_ITEMS } = await import("../client/src/baseboard/shellModel");
    expect(BB_MENU_ITEMS.map((item) => item.key)).toEqual(["customers", "invoices", "payroll"]);
    expect(BB_SIDEBAR_ITEMS.map((item) => item.key)).toEqual(["home", "metrics", "inbox", "tasks", "leads", "calls", "emails", "schedule", "bookings", "threads", "money"]); // Threads link added 2026-12-24 (owner-approved Threads page); Money Desk page after it (owner, 2026-12-28)
    // Nothing lost: every page is in exactly one of the two places, with the same link.
    expect([...BB_SIDEBAR_ITEMS, ...BB_MENU_ITEMS].map((item) => item.href).sort()).toEqual(BB_NAV_ITEMS.map((item) => item.href).sort());
    expect(shell).toContain("{BB_SIDEBAR_ITEMS.map((item) => (");
    expect(shell).toContain("{BB_MENU_ITEMS.map((item) => (");
    expect(shell).toContain("<WorkspaceSwitcher active={active} />");
    // Settings, Command Chat and every classic page stay reachable from the dropdown.
    expect(shell).toContain('href={SETTINGS_HREF}><BbIcon name="settings" /><span>Settings</span></a>');
    expect(shell).toContain('href={COMMAND_CHAT_HREF}>');
    expect(shell).toContain("const groups = allPagesMenu(NAV_ENTRIES);");
    expect(shell).toContain("{group.links.map((link) => <a role=\"menuitem\"");
  });

  it("the utility bar's buttons open Tasks, Search and Notifications; Tasks and Customers are also in the left menu", () => {
    expect(shell).not.toContain('title="Customers"');
    const nav = read("client/src/baseboard/shellModel.ts");
    expect(nav).toContain('{ key: "tasks", label: "Tasks", href: "/admin/tasks", icon: "tasks" }');
    expect(nav).toContain('{ key: "customers", label: "Customers", href: "/admin/customers", icon: "customers" }');
    // Every page (owner, 2026-12-19): the Tasks button opens the tasks panel; the Tasks page is in the left menu.
    expect(shell).toContain("<UtilityTasksLink onOpen={() => toggleCardList(\"tasks\")} active={cardList === \"tasks\" || tasksActive} />");
    expect(shell).toContain("onOpenAll={() => { setCardList(null); if (!tasksActive) (onOpenTasks ?? toggleOwnTasks)(); }}");
    expect(utility).toContain('<button type="button" className={`bb-tasksbtn${active ? " is-active" : ""}`}');
    expect(shell).toContain("<CommandSearch texts={searchTexts}");
    expect(shell).toContain("<UtilityNotifications myName={myName} />");
    expect(read("client/src/baseboard/BoardTexts.tsx")).toContain("trpc.opsChat.searchCustomers.useQuery(");
  });

  it("keeps every new page style inside Baseboard", () => {
    const selectors = pagesCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]+\{/g, "").split("}").map((block) => block.split("{")[0]!.trim()).filter(Boolean)
      .flatMap((head) => head.split(",").map((part) => part.trim()));
    expect(selectors.length).toBeGreaterThan(50);
    expect(selectors.filter((selector) => !selector.startsWith(".bb-root"))).toEqual([]);
  });
});
