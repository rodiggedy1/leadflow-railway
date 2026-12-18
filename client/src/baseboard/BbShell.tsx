// Baseboard shell: left sidebar, top utility bar and scrolling content area (prototype v33.2).
// Read-only: every count comes from an existing query; nothing here changes data except "Sign out", which uses the
// existing agents.logout endpoint.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { trpc } from "@/lib/trpc";
import NotificationBell from "@/components/NotificationBell";
import { NAV_ENTRIES } from "@/components/AdminHeader";
import { BbIcon } from "./BbIcon";
import { BASEBOARD_SAMPLE_FIGURES, easternIsoDate } from "./metricsToday";
import { PORTRAITS } from "./homeBriefing";
import {
  AGENT_WORKSPACE_HREF, BB_BOARDS, BB_NAV_ITEMS, COMMAND_CHAT_HREF, HOME_HREF, SETTINGS_HREF, WORKSPACE_NAME,
  allPagesMenu, badge, initials, isOnline, sortDirectMessages, type BbNavKey,
} from "./shellModel";
import "./baseboard.css";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;
const NARROW_KEY = "bb-sidebar-narrow";

function readNarrow(): boolean {
  try { return window.localStorage.getItem(NARROW_KEY) === "1"; } catch { return false; }
}

function useOutsideClose(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) close(); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close]);
  return ref;
}

function WorkspaceSwitcher() {
  const [open, setOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const groups = allPagesMenu(NAV_ENTRIES);
  return (
    <div className="bb-workspace-wrap" ref={ref}>
      <button type="button" className="bb-workspace" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="bb-workspace-initial">{WORKSPACE_NAME[0]}</span>
        <span className="bb-workspace-name">{WORKSPACE_NAME}</span>
        <span className="bb-workspace-caret" aria-hidden="true">⌄</span>
      </button>
      {open ? (
        <div className="bb-menu bb-menu-workspace" role="menu" aria-label="All pages">
          {groups.map((group) => (
            <div key={group.label}>
              <div className="bb-menu-label">{group.label}</div>
              {group.links.map((link) => <a role="menuitem" key={`${group.label}-${link.href}-${link.label}`} href={link.href}>{link.label}</a>)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function OwnerMenu({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const logout = trpc.agents.logout.useMutation({ onSettled: () => { window.location.href = AGENT_WORKSPACE_HREF; } });
  return (
    <div className="bb-owner" ref={ref}>
      <button type="button" className="bb-footbtn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="bb-owner-avatar">{initials(name)}<span className="bb-presence" /></span>
        <span className="bb-owner-text"><strong>{name || "Signed in"}</strong> <small>Workspace owner</small></span>
        <BbIcon name="chevrons" />
      </button>
      {open ? (
        <div className="bb-menu bb-menu-owner" role="menu">
          <a role="menuitem" href={SETTINGS_HREF}>Account settings</a>
          <a role="menuitem" href={AGENT_WORKSPACE_HREF}>Agent workspace</a>
          <hr />
          <button type="button" role="menuitem" disabled={logout.isPending} onClick={() => logout.mutate()}>Sign out</button>
        </div>
      ) : null}
    </div>
  );
}

function CustomerSearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useOutsideClose(open, () => setOpen(false));
  const term = query.trim();
  const { data } = trpc.opsChat.searchCustomers.useQuery({ query: term }, { ...QUIET, enabled: open && term.length >= 2, staleTime: 30_000 });
  const results = ((data as { customers?: Array<{ phone: string; name: string; address: string | null }> } | undefined)?.customers ?? []).slice(0, 6);
  return (
    <div ref={ref}>
      <button type="button" className="bb-iconbtn" title="Search" aria-label="Search" aria-expanded={open} onClick={() => setOpen((value) => !value)}><BbIcon name="search" /></button>
      {open ? (
        <div className="bb-menu bb-search-pop" role="dialog" aria-label="Search customers">
          <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search customers…" aria-label="Search customers" />
          {term.length >= 2 ? (
            results.length ? results.map((result) => (
              <a key={`${result.phone}-${result.name}`} href={`/admin/customer-profile?phone=${encodeURIComponent(result.phone)}&name=${encodeURIComponent(result.name)}`}>
                {result.name || result.phone}<small>{result.address || result.phone}</small>
              </a>
            )) : <p className="bb-search-empty">No matching customers</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** `aside` is an optional full-height pane to the right of the page (the Inbox conversation view). */
/** `activeBoard` highlights a board in the sidebar (the MIB Command board page); `active` is null there. */
export function BbShell({ active, activeBoard, children, aside }: { active: BbNavKey | null; activeBoard?: string; children: ReactNode; aside?: ReactNode }) {
  const [narrow, setNarrow] = useState(readNarrow);
  const [boardsOpen, setBoardsOpen] = useState(true);
  const toggleNarrow = () => setNarrow((value) => {
    const next = !value;
    try { window.localStorage.setItem(NARROW_KEY, next ? "1" : "0"); } catch { /* per-viewer convenience only */ }
    return next;
  });

  const me = trpc.agents.me.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const inbox = trpc.leads.getUnansweredCsCount.useQuery(undefined, { ...QUIET, staleTime: 60_000, refetchInterval: 60_000 });
  const overview = trpc.leadflowJobs.dashboardOverview.useQuery({ date: easternIsoDate() }, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const emails = trpc.gmail.getUnreadCount.useQuery(undefined, { ...QUIET, staleTime: 60_000 });
  const missed = trpc.missedCalls.getPendingCount.useQuery(undefined, { ...QUIET, staleTime: 55_000, refetchInterval: 60_000 });
  const boardUnread = trpc.opsChat.getUnreadCounts.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const dms = trpc.opsChat.directMessageInbox.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const statuses = trpc.opsChat.getAgentStatusList.useQuery(undefined, { ...QUIET, staleTime: 60_000, refetchInterval: 60_000 });

  const counts: Partial<Record<BbNavKey, string | null>> = {
    inbox: badge((inbox.data as { count?: number } | undefined)?.count),
    leads: badge((overview.data as { metrics?: { unrespondedLeads?: number } } | undefined)?.metrics?.unrespondedLeads),
    calls: badge((missed.data as { count?: number } | undefined)?.count),
    emails: badge((emails.data as { count?: number } | undefined)?.count),
  };
  const unreadByBoard = (boardUnread.data ?? {}) as Record<string, number>;
  const now = Date.now();
  const statusById = new Map(((statuses.data as { agents?: Array<{ id: number; lastSeenAt: number | null; awayStatus: string | null; onCallSince: number | null }> } | undefined)?.agents ?? []).map((agent) => [agent.id, agent]));
  const people = sortDirectMessages(((dms.data ?? []) as Array<{ agentId: number; name: string; photoUrl: string | null; unread: number; lastMessage: { ts: number } | null }>));
  const myName = (me.data as { name?: string } | null | undefined)?.name ?? "";

  return (
    <div className={`bb-root bb-shell${narrow ? " bb-narrow" : ""}${aside ? " bb-has-aside" : ""}`}>
      <aside className="bb-sidebar" aria-label="Main navigation">
        <div className="bb-brand">
          <a className="bb-brand-home" href={HOME_HREF} aria-label="Baseboard home"><span className="bb-brand-logo" aria-hidden="true">✣</span> Baseboard</a>
          <button type="button" className="bb-brand-toggle" onClick={toggleNarrow} aria-label={narrow ? "Widen sidebar" : "Narrow sidebar"} title={narrow ? "Widen sidebar" : "Narrow sidebar"}>◫</button>
        </div>
        <WorkspaceSwitcher />
        <nav aria-label="Pages">
          {BB_NAV_ITEMS.map((item) => (
            <a key={item.key} href={item.href} className={`bb-nav${item.key === active ? " is-active" : ""}`} aria-current={item.key === active ? "page" : undefined}>
              {item.icon ? <BbIcon name={item.icon} /> : <span className="bb-nav-glyph" aria-hidden="true">{item.glyph}</span>}
              <span className="bb-nav-label">{item.label}</span>
              {counts[item.key] ? <span className="bb-nav-count">{counts[item.key]}</span> : null}
            </a>
          ))}
        </nav>

        <div className="bb-section">
          <button type="button" onClick={() => setBoardsOpen((value) => !value)} aria-expanded={boardsOpen}>{boardsOpen ? "⌄" : "›"}　Boards</button>
          <a className="bb-section-add" href={COMMAND_CHAT_HREF} aria-label="Open Command Chat">+</a>
        </div>
        {boardsOpen ? (
          <div>
            {BB_BOARDS.map((board) => {
              const unread = badge(unreadByBoard[board.key]);
              return (
                <a key={board.key} href={board.href} className={`bb-room${unread ? " has-unread" : ""}${board.key === activeBoard ? " is-active" : ""}`} aria-current={board.key === activeBoard ? "page" : undefined}>
                  <span className="bb-stack" aria-hidden="true">{board.faces.map((face) => <img key={face} src={PORTRAITS[face]} alt="" />)}</span>
                  <span className="bb-room-name">{board.label}</span>
                  {unread ? <span className="bb-room-unread">{unread}</span> : null}
                </a>
              );
            })}
          </div>
        ) : null}

        <div className="bb-section">Direct messages</div>
        <div>
          {people.map((person) => {
            const status = statusById.get(person.agentId);
            const unread = badge(person.unread);
            return (
              <a key={person.agentId} href={COMMAND_CHAT_HREF} className={`bb-room${unread ? " has-unread" : ""}`}>
                {person.photoUrl ? <img className="bb-avatar" src={person.photoUrl} alt="" /> : <span className="bb-avatar" aria-hidden="true">{initials(person.name)}</span>}
                <span className="bb-room-name">{person.name}</span>
                {/* Green dot always shown for now (owner, 2026-12-18); "online" in the tooltip only when the person really is. */}
                <span className="bb-presence" title={status && isOnline(status, now) ? "online" : undefined} />
                {unread ? <span className="bb-room-unread">{unread}</span> : null}
              </a>
            );
          })}
        </div>

        <div className="bb-settingsfoot">
          <a className="bb-footbtn" href={SETTINGS_HREF}><BbIcon name="settings" /><span>Settings</span></a>
          <OwnerMenu name={myName} />
        </div>
      </aside>

      <div className="bb-main">
        <header className="bb-utility">
          <a className="bb-iconbtn" href="/admin/customer-profile" title="Customers" aria-label="Customers"><BbIcon name="customers" /></a>
          <a className="bb-iconbtn" href={COMMAND_CHAT_HREF} title="Tasks and approvals (sample count)" aria-label="Tasks and approvals">
            <BbIcon name="tasks" /><span className="bb-count-bubble">{BASEBOARD_SAMPLE_FIGURES.taskBadge}</span>
          </a>
          <CustomerSearch />
          {/* Same notification bell the old Metrics header showed, with the same setting (enabled=false). */}
          <div className="bb-bell-slot" title="Notifications"><NotificationBell enabled={false} /></div>
        </header>
        <div className="bb-feed">{children}</div>
      </div>
      {aside}
    </div>
  );
}
