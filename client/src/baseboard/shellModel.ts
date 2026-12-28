// Baseboard shell: which existing LeadFlow page each sidebar item opens, and small pure helpers.
// Owner decision (2026-12-17): the Baseboard sidebar replaces the old top tabs; every old destination stays
// reachable through the workspace menu (see allPagesMenu).
import type { BbIconName } from "./BbIcon";

export type BbNavKey = "home" | "metrics" | "inbox" | "tasks" | "leads" | "customers" | "calls" | "emails" | "schedule" | "bookings" | "threads" | "money" | "invoices" | "payroll";

/** The new Baseboard Home page (BaseboardHome.tsx). The sidebar Home item and the Baseboard logo both open it. */
export const HOME_HREF = "/admin/home";

export type BbNavItem = { key: BbNavKey; label: string; href: string; icon?: BbIconName; glyph?: string };

export const BB_NAV_ITEMS: readonly BbNavItem[] = [
  { key: "home", label: "Home", href: HOME_HREF, glyph: "⌂" },
  { key: "metrics", label: "Metrics", href: "/admin/metrics", glyph: "▥" },
  { key: "inbox", label: "Inbox", href: "/admin/sms", icon: "inbox" },
  // Tasks and Customers in the left menu (owner, 2026-12-18: "put back the task link in left nav", "put back customers").
  { key: "tasks", label: "Tasks", href: "/admin/tasks", icon: "tasks" },
  { key: "leads", label: "Leads", href: "/admin/leads-board", icon: "leads" },
  { key: "customers", label: "Customers", href: "/admin/customers", icon: "customers" },
  { key: "calls", label: "Calls", href: "/admin/calls-board", icon: "calls" },
  { key: "emails", label: "Emails", href: "/admin/emails-board", icon: "emails" },
  { key: "schedule", label: "Schedule", href: "/admin/schedule-board", icon: "schedule" },
  { key: "bookings", label: "Bookings", href: "/admin/bookings-board", icon: "bookings" },
  // Threads page (owner-approved 2026-12-24): every thread on Command Chat and the boards in one list, like Slack.
  { key: "threads", label: "Threads", href: "/admin/threads", icon: "threads" },
  // Money Desk page (owner, 2026-12-28: "it should be a page … in the left nav after threads").
  { key: "money", label: "Money Desk", href: "/admin/money-desk", glyph: "$" },
  { key: "invoices", label: "Invoices", href: "/admin/invoices-board", icon: "invoices" },
  { key: "payroll", label: "Payroll", href: "/admin/payroll-board", icon: "payroll" },
] as const;

/**
 * Pages reached from the workspace dropdown instead of the sidebar list (owner, 2026-12-18: "put some of the left nav
 * links behind the dropdown so the list isn't so long"). Same links, same pages; only where they are shown changes.
 */
export const BB_MENU_NAV_KEYS: readonly BbNavKey[] = ["customers", "invoices", "payroll"];
export const BB_SIDEBAR_ITEMS = BB_NAV_ITEMS.filter((item) => !BB_MENU_NAV_KEYS.includes(item.key));
export const BB_MENU_ITEMS = BB_NAV_ITEMS.filter((item) => BB_MENU_NAV_KEYS.includes(item.key));

/**
 * The sidebar's "Boards" list (owner, 2026-12-18: "Change the boards to this list", in this order, with Marketing then changed to Payments;
 * "mib command will be called command chat"). Command Chat is the old mib-command board: same page, same chat room ("command").
 * The other eight are team chat rooms (owner, 2026-12-18: "build out the boards"), each at /admin/boards/<key>.
 */
export const BB_BOARDS = [
  // `faces`: the two team pictures stacked beside each board, as in the prototype (look only).
  { key: "command", label: "Command Chat", glyph: "✦", faces: ["maya", "felix"], href: "/admin/boards/mib-command" },
  { key: "announcements", label: "Announcements", glyph: "#", faces: ["bloom", "maya"], href: "/admin/boards/announcements" },
  { key: "same-day-operations", label: "Same day operations", glyph: "#", faces: ["felix", "dana"], href: "/admin/boards/same-day-operations" },
  { key: "sales", label: "Sales", glyph: "#", faces: ["maya", "priya"], href: "/admin/boards/sales" },
  // Owner, 2026-12-25: "money desk should be a board not a page", placed "AFTER SALES".
  { key: "money-desk", label: "Money Desk", glyph: "💰", faces: ["maya", "mabel"], href: "/admin/boards/money-desk" },
  { key: "renewals", label: "Renewals", glyph: "#", faces: ["mabel", "bloom"], href: "/admin/boards/renewals" },
  { key: "payments", label: "Payments", glyph: "#", faces: ["mabel", "sprig"], href: "/admin/boards/payments" },
  { key: "schedule", label: "Schedule", glyph: "#", faces: ["felix", "marco"], href: "/admin/boards/schedule" },
  { key: "outbound-sales", label: "Human resources", glyph: "#", faces: ["bronwen", "priya"], href: "/admin/boards/outbound-sales" },
  { key: "office", label: "Quality control", glyph: "#", faces: ["dana", "marco"], href: "/admin/boards/office" },
] as const;

export const COMMAND_CHAT_HREF = "/admin/command-chat";
export const SETTINGS_HREF = "/admin/settings";
export const AGENT_WORKSPACE_HREF = "/agent";
export const WORKSPACE_NAME = "Maids in Black";

export type MenuGroup = { label: string; links: Array<{ label: string; href: string }> };

type HeaderEntry = { id: string; label: string; href?: string; children?: Array<{ id: string; label: string; href: string }> };

/**
 * Every destination of the old Metrics top menu (AdminHeader NAV_ENTRIES), plus the two links that lived in its
 * logo row (AI Center via the logo, and "Workspace" for agents). Nothing that was reachable is dropped.
 */
export function allPagesMenu(entries: readonly HeaderEntry[]): MenuGroup[] {
  const groups: MenuGroup[] = [];
  const singles: Array<{ label: string; href: string }> = [];
  for (const entry of entries) {
    if (entry.children?.length) groups.push({ label: entry.label, links: entry.children.map((child) => ({ label: child.label, href: child.href })) });
    else if (entry.href) singles.push({ label: entry.label, href: entry.href });
  }
  singles.push({ label: "AI Center", href: "/admin/command-center" }, { label: "Agent workspace", href: AGENT_WORKSPACE_HREF });
  groups.push({ label: "More", links: singles });
  return groups;
}

/** Same rule as Command Chat's presence dot: online only when seen in the last 2 minutes and not away/on a call. */
export function isOnline(agent: { lastSeenAt: number | null; awayStatus: string | null; onCallSince: number | null }, now: number): boolean {
  if (agent.onCallSince || agent.awayStatus || !agent.lastSeenAt) return false;
  return Math.floor((now - agent.lastSeenAt) / 60_000) <= 2;
}

export type DmPerson = { agentId: number; name: string; photoUrl: string | null; unread: number; lastMessage: { ts: number } | null };

/** Direct messages: unread first, then most recent conversation; people never messaged come last. */
export function sortDirectMessages<T extends DmPerson>(people: T[], limit = 5): T[] {
  return [...people]
    .sort((a, b) => (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0) || (b.lastMessage?.ts ?? 0) - (a.lastMessage?.ts ?? 0) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function badge(count: number | null | undefined): string | null {
  if (!count || count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}
