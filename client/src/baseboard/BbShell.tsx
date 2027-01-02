// Baseboard shell: left sidebar, top utility bar and scrolling content area (prototype v33.2).
// Read-only: every count comes from an existing query; nothing here changes data except "Sign out" (the existing
// agents.logout endpoint) and the Notifications "Mark all read" (your own read markers; see BbUtility.tsx).
import { Suspense, lazy, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { navigate } from "wouter/use-browser-location";
import { trpc } from "@/lib/trpc";
import { SIGN_IN_PATH } from "@/lib/adminSignIn";
import { NAV_ENTRIES } from "@/components/AdminHeader";
import { BbIcon } from "./BbIcon";
import { easternIsoDate } from "./metricsToday";
import { UtilityCallsAndAvailability, UtilityLeadsButton, UtilityNotifications, UtilityTasksLink } from "./BbUtility";
import { CommandSearch, type CommandSearchTexts } from "./BoardTexts";
import { NewTextsButton, TextArrivalCards } from "./NewTextsButton";
import { PageTextCards } from "./PageTextCards";
import { ArrivalStack } from "./arrivalStack";
import { shortcutOnPage } from "./commandBarModel";
import type { LeadsSummary } from "./BoardLeadsRuntime";
import { BoardTasksPanel } from "./BoardTasksPanel";
import { TaskCardList } from "./TaskCards";
import type { CardListKind } from "./cardLook";
import { LeadsColumnOpener } from "./leadsColumn";
import { dmBoardHref, taskConversationHref } from "./utilityModel";
import { ClaudeCustomerTasksProvider } from "@/components/ClaudeCustomerTasks";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { PORTRAITS } from "./homeBriefing";
import { boardTeam } from "./boardRoom";
import { TaskPopupLookContext } from "@/components/taskPopupLook";
import {
  AGENT_WORKSPACE_HREF, BB_BOARDS, BB_MENU_ITEMS, BB_SIDEBAR_ITEMS, COMMAND_CHAT_HREF, HOME_HREF, SETTINGS_HREF, WORKSPACE_NAME,
  allPagesMenu, badge, initials, isOnline, sortDirectMessages, type BbNavKey,
} from "./shellModel";
import { forgetBoardFeeds } from "./boardFeedStore";
import { BoardReminderPopup } from "./BoardReminderPopup";
import { StaffCallLayer } from "@/components/StaffCalls";
import { MentionAlertLayer } from "@/components/MentionAlerts";
import { inAppPath, preloadAppPage, preloadBoardPage, showBoard } from "./boardNav";
import { forgetSavedPages, seedSavedPages, startSavedPages } from "./savedPages";
import { QueryClientContext } from "@tanstack/react-query";
import { useOpsStream } from "@/hooks/useOpsStream";
import { liveRefresh } from "./liveRefresh";
import { refreshChannelFeed, useLiveBoardUpdates } from "@/lib/liveBoardUpdates";
import { createThrottledRefresh, shownBoardNumber, signalChangesBoardNumbers } from "./boardNumbersRefresh";
import "./baseboard.css";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;
// Speed (owner, 2027-01-02): the sidebar's counts and routine refreshes go out in their own background batch, so they never
// hold up what someone just clicked.
const BACKGROUND = { ...QUIET, trpc: { context: { batch: "background" } } } as const;
const NARROW_KEY = "bb-sidebar-narrow";
// Smooth boards (owner-approved 2026-12-20): the sidebar looks the same from board to board. Its scroll position and the
// open/closed Boards list are kept for this tab while you switch boards (forgotten on reload, as before).
let sidebarScrollTop = 0;
let boardsListOpen = true;
/** A board chat loaded on hover counts as fresh this long, so resting on links does not reload it again and again. */
const WARM_FOR_MS = 15_000;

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

// Workspace dropdown (owner, 2026-12-18): Customers, Invoices and Payroll live here instead of the sidebar list, above
// Settings, Command Chat and every classic LeadFlow page (folded under "All LeadFlow pages" so the menu stays short).
function WorkspaceSwitcher({ active }: { active: BbNavKey | null }) {
  const [open, setOpen] = useState(false);
  const [allOpen, setAllOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const groups = allPagesMenu(NAV_ENTRIES);
  const current = BB_MENU_ITEMS.find((item) => item.key === active) ?? null;
  return (
    <div className="bb-workspace-wrap" ref={ref}>
      <button type="button" className={`bb-workspace${current ? " is-active" : ""}${open ? " is-open" : ""}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <img className="bb-workspace-logo" src="/mib-logo-96.png" alt="" width="34" height="34" />{/* owner, 2026-12-26: the Maids in Black logo, flat on the sidebar */}
        <span className="bb-workspace-text"><span className="bb-workspace-name">{WORKSPACE_NAME}</span><small>{current ? current.label : "Workspace"}</small></span>
        <BbIcon name="chevrons" />
      </button>
      {open ? (
        <div className="bb-menu bb-menu-workspace" role="menu" aria-label="Workspace menu">
          <div className="bb-wsmenu-label">Workspace</div>
          {BB_MENU_ITEMS.map((item) => (
            <a role="menuitem" key={item.key} href={item.href} className={`bb-wsmenu-item${item.key === active ? " is-active" : ""}`} aria-current={item.key === active ? "page" : undefined}>
              {item.icon ? <BbIcon name={item.icon} /> : null}<span>{item.label}</span>
            </a>
          ))}
          <hr />
          <a role="menuitem" className="bb-wsmenu-item" href={SETTINGS_HREF}><BbIcon name="settings" /><span>Settings</span></a>
          <a role="menuitem" className="bb-wsmenu-item" href={COMMAND_CHAT_HREF}><span className="bb-wsmenu-glyph" aria-hidden="true">✦</span><span>Command Chat</span></a>
          <hr />
          <button type="button" className="bb-wsmenu-item bb-wsmenu-more" aria-expanded={allOpen} onClick={() => setAllOpen((value) => !value)}>
            <span className="bb-wsmenu-glyph" aria-hidden="true">▤</span><span>All LeadFlow pages</span><span className="bb-wsmenu-caret" aria-hidden="true">{allOpen ? "⌃" : "⌄"}</span>
          </button>
          {allOpen ? (
            <div className="bb-wsmenu-all">
              {groups.map((group) => (
                <div key={group.label}>
                  <div className="bb-menu-label">{group.label}</div>
                  {group.links.map((link) => <a role="menuitem" key={`${group.label}-${link.href}-${link.label}`} href={link.href}>{link.label}</a>)}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The owner menu: at the bottom of the sidebar, and (command bar, owner-approved 2026-12-22) as the initials circle at
 *  the right of the top bar, `compact`. Both are the same menu with the same three items. */
function OwnerMenu({ name, compact = false }: { name: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  // Signing out also removes the saved board feed from this browser (boardFeedStore.ts); it never holds up signing out.
  const logout = trpc.agents.logout.useMutation({ onSettled: () => { void forgetBoardFeeds().finally(() => { window.location.href = SIGN_IN_PATH; }); } });
  return (
    <div className={`bb-owner${compact ? " bb-owner-compact" : ""}`} ref={ref}>
      {compact ? (
        <button type="button" className="bb-owner-chip" aria-haspopup="menu" aria-expanded={open} aria-label={`${name || "Signed in"}: account menu`} title={name || "Account"} onClick={() => setOpen((value) => !value)}>
          <span className="bb-owner-avatar">{initials(name)}</span>
        </button>
      ) : (
        <button type="button" className="bb-footbtn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          <span className="bb-owner-avatar">{initials(name)}<span className="bb-presence" /></span>
          <span className="bb-owner-text"><strong>{name || "Signed in"}</strong> <small>Workspace owner</small></span>
          <BbIcon name="chevrons" />
        </button>
      )}
      {open ? (
        <div className={`bb-menu ${compact ? "bb-menu-owner-top" : "bb-menu-owner"}`} role="menu">
          <a role="menuitem" href={SETTINGS_HREF}>Account settings</a>
          <a role="menuitem" href={AGENT_WORKSPACE_HREF}>Agent workspace</a>
          <hr />
          <button type="button" role="menuitem" disabled={logout.isPending} onClick={() => logout.mutate()}>Sign out</button>
        </div>
      ) : null}
    </div>
  );
}

const NO_TEAMS: ReadonlyMap<string, string> = new Map();
/** Leads panel and new-lead alert (owner-approved 2026-12-21): loaded after the page has shown, for the person signed in. */
const BoardLeadsRuntime = lazy(() => import("./BoardLeadsRuntime"));
const NO_LEADS: LeadsSummary = { count: 0, ringing: false, waitingSince: null };

/** A task's "open conversation" from the tasks panel on a page other than Command Chat: go to that customer's messages
 *  (or the Emails page), the same place the Tasks page sends you. */
function openTaskConversation(task: CustomerTask) {
  const href = taskConversationHref(task);
  if (href) window.location.href = href;
}

/** `aside` is an optional full-height pane to the right of the page (the Inbox conversation view). */
/** `activeBoard` highlights a board in the sidebar (the MIB Command board page); `active` is null there. */
export function BbShell({ active, activeBoard, children, aside: pageAside, searchTexts, onSearchMessages, onOpenTasks, tasksOpen }: {
  active: BbNavKey | null; activeBoard?: string; children: ReactNode; aside?: ReactNode;
  /** The boards run their own tasks panel (it shares the board's task list and team tags). Every other page leaves these
   *  out and the shell opens the same panel itself (owner, 2026-12-19: "click on tasks from any page"). */
  onOpenTasks?: () => void; tasksOpen?: boolean;
  /** The boards' texts, for the top bar's one search (owner-approved 2026-12-22). Other pages search customers, boards
   *  and pages only. */
  searchTexts?: CommandSearchTexts;
  /** On a board: the search's "Search board messages" row opens the board's own message search with the typed words. */
  onSearchMessages?: (words: string) => void;
}) {
  const [narrow, setNarrow] = useState(readNarrow);
  const [boardsOpen, setBoardsOpenState] = useState(() => boardsListOpen);
  const setBoardsOpen = (update: (value: boolean) => boolean) => setBoardsOpenState((value) => { boardsListOpen = update(value); return boardsListOpen; });
  const sidebarRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (sidebarRef.current) sidebarRef.current.scrollTop = sidebarScrollTop; }, []);

  // Board links and the sidebar pages switch inside the app (no browser reload); every other link works as before.
  const utils = trpc.useUtils();
  // Read without requiring a provider, so the shell still renders where none is set up (page previews and tests).
  const queryClient = useContext(QueryClientContext);
  const onShellClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor) return;
    const to = inAppPath(event, { href: anchor.href, target: anchor.target, download: anchor.hasAttribute("download") }, window.location.origin);
    if (!to) return;
    event.preventDefault();
    if (to === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    void preloadAppPage(to).then(() => { seedSavedPages(); showBoard(to, (path) => navigate(path)); });
  };
  // Resting on a board in the sidebar loads its page and its team chat before the click (read only).
  const warmBoard = (board: { key: string; href: string }) => {
    void preloadBoardPage(board.href);
    if (board.key === "command") return;
    void utils.opsChat.listChannelMessages.prefetch({ channel: board.key as never }, { staleTime: WARM_FOR_MS, trpc: { context: { batch: "none" } } }).catch(() => undefined);
  };
  // Resting on a sidebar page loads its page code before the click (its saved data is already in this tab).
  const warmPage = (href: string) => { void preloadAppPage(href); };
  const toggleNarrow = () => setNarrow((value) => {
    const next = !value;
    try { window.localStorage.setItem(NARROW_KEY, next ? "1" : "0"); } catch { /* per-viewer convenience only */ }
    return next;
  });

  // Tasks panel beside the page, on every page (owner, 2026-12-19). One right-hand pane at a time: while it is open it
  // takes the place of the page's own pane (the Inbox conversation); closing it brings that back.
  const [ownTasksOpen, setOwnTasksOpen] = useState(false);
  const closeOwnTasks = useCallback(() => setOwnTasksOpen(false), []);
  const toggleOwnTasks = useCallback(() => setOwnTasksOpen((value) => !value), []);
  const pageRunsTasks = Boolean(onOpenTasks);
  const tasksActive = pageRunsTasks ? Boolean(tasksOpen) : ownTasksOpen;

  // Leads panel beside the page, on every page (owner-approved 2026-12-21). Still one right-hand pane at a time: opening
  // Leads closes Tasks and the other way round; the page's own pane (a board thread, the Inbox conversation) comes back
  // when Leads closes, and opening a new one closes Leads.
  const [leadsOpen, setLeadsOpen] = useState(false);
  const [leadsSummary, setLeadsSummary] = useState<LeadsSummary>(NO_LEADS);
  // Card look (owner-approved 2026-12-31, "Build the card look"): the Texts button slides its latest 10 in as cards at
  // the top right; the same button, Close or Esc slides them back out. Leads and Tasks skip that step and open their full
  // panels (owner, 2027-01-01).
  const [cardList, setCardList] = useState<CardListKind | null>(null);
  const toggleCardList = (kind: CardListKind) => setCardList((current) => current === kind ? null : kind);
  const closeCardList = useCallback(() => setCardList(null), []);
  const tasksOpenRef = useRef(tasksActive);
  tasksOpenRef.current = tasksActive;
  const openLeads = useCallback(() => {
    setOwnTasksOpen(false);
    if (onOpenTasks && tasksOpenRef.current) onOpenTasks();
    setCardList(null);
    setLeadsOpen(true);
  }, [onOpenTasks]);
  const closeLeads = useCallback(() => setLeadsOpen(false), []);
  // The Leads and Tasks buttons open their full panels straight away; the cards swoop in there (owner, 2027-01-01:
  // "open full leads panel and full tasks panel but still have the cards slide in").
  const toggleLeads = () => { if (leadsOpen) closeLeads(); else openLeads(); };
  // Opening Tasks (the board's or the page's own) closes Leads.
  const tasksWereOpen = useRef(tasksActive);
  useEffect(() => {
    if (tasksActive && !tasksWereOpen.current) { setLeadsOpen(false); setCardList(null); }
    tasksWereOpen.current = tasksActive;
  }, [tasksActive]);
  const hasPageAside = Boolean(pageAside);
  const hadPageAside = useRef(hasPageAside);
  useEffect(() => {
    if (hasPageAside && !hadPageAside.current && !tasksOpenRef.current) setLeadsOpen(false);
    hadPageAside.current = hasPageAside;
  }, [hasPageAside]);
  // While Leads is open it takes the place of the page's own pane.
  const aside = leadsOpen ? null : pageAside;
  const shownAside = !pageRunsTasks && ownTasksOpen ? (
    <ClaudeCustomerTasksProvider callerId="" onOpenConversation={openTaskConversation}>
      <BoardTasksPanel onClose={closeOwnTasks} teams={NO_TEAMS} />
    </ClaudeCustomerTasksProvider>
  ) : aside;

  const me = trpc.agents.me.useQuery(undefined, { ...BACKGROUND, staleTime: 5 * 60_000 });
  const signedIn = Boolean((me.data as { id?: number | string } | null | undefined)?.id);
  // Saved page data (owner, 2026-12-21): shown at once for the person signed in; removed when nobody is signed in.
  const meId = (me.data as { id?: number | string } | null | undefined)?.id;
  const signedOut = me.isSuccess && !me.data;
  useEffect(() => {
    if (meId !== undefined && meId !== null) { if (queryClient) startSavedPages(queryClient, String(meId)); }
    else if (signedOut) void forgetSavedPages();
  }, [meId, signedOut, queryClient]);
  const inbox = trpc.leads.getUnansweredCsCount.useQuery(undefined, { ...BACKGROUND, staleTime: 60_000, refetchInterval: 60_000 });
  const overview = trpc.leadflowJobs.dashboardOverview.useQuery({ date: easternIsoDate() }, { ...BACKGROUND, staleTime: 30_000, refetchInterval: 60_000 });
  const emails = trpc.gmail.getUnreadCount.useQuery(undefined, { ...BACKGROUND, staleTime: 60_000 });
  const missed = trpc.missedCalls.getPendingCount.useQuery(undefined, { ...BACKGROUND, staleTime: 55_000, refetchInterval: 60_000 });
  // Threads page (owner-approved 2026-12-24): followed threads with new replies.
  const threadsUnread = trpc.opsChat.threadsUnreadCount.useQuery(undefined, { ...BACKGROUND, staleTime: 30_000, refetchInterval: 60_000 });
  // New messages per board for the signed-in person (owner, 2026-12-18: "put the numbers next to the boards").
  // Board numbers update right away (owner-approved 2026-12-21): they also refresh when you come back to the tab, and on
  // the live "new message" signal (at most once every 3 seconds). The 30-second check stays as a safety net.
  const boardUnread = trpc.opsChat.boardUnreadCounts.useQuery(undefined, { ...BACKGROUND, staleTime: 20_000, refetchInterval: 30_000, refetchOnWindowFocus: true });
  const refreshBoardNumbers = useRef<ReturnType<typeof createThrottledRefresh> | null>(null);
  if (!refreshBoardNumbers.current) refreshBoardNumbers.current = createThrottledRefresh(() => liveRefresh.request("board-numbers", () => utils.opsChat.boardUnreadCounts.invalidate()));
  useEffect(() => () => refreshBoardNumbers.current?.cancel(), []);
  // Live board updates (owner-approved 2027-01-02, @/lib/liveBoardUpdates): catch up after a reconnect, download only changes.
  const liveBoard = useLiveBoardUpdates(signedIn);
  useOpsStream({
    onNewMessage: (channel, _jobId, threadParentId) => {
      if (signalChangesBoardNumbers(channel, threadParentId)) refreshBoardNumbers.current?.request();
      // Mention cards (owner-approved 2026-12-26) show within seconds on every page (same refresh as Command Chat's own).
      if (channel === "command") liveRefresh.request("feed:command", () => refreshChannelFeed(utils, "command", liveBoard));
    },
    onSuperAlert: () => { void utils.opsChat.getPendingSuperAlerts.invalidate(); },
    // Caught up: the missed signals above already refreshed what they changed.
    onConnected: ({ caughtUp }) => { if (!caughtUp) refreshBoardNumbers.current?.request(); },
  }, { enabled: signedIn, label: "BoardNumbers", catchUp: liveBoard });
  // Opening a board clears its number at once (it is saved as seen on the board itself).
  const clearBoardNumber = (boardKey: string) => {
    utils.opsChat.boardUnreadCounts.setData(undefined, (counts) => counts ? { ...(counts as Record<string, number>), [boardKey]: 0 } : counts);
  };
  const dms = trpc.opsChat.directMessageInbox.useQuery(undefined, { ...BACKGROUND, staleTime: 30_000, refetchInterval: 60_000 });
  const statuses = trpc.opsChat.getAgentStatusList.useQuery(undefined, { ...BACKGROUND, staleTime: 60_000, refetchInterval: 60_000 });

  const counts: Partial<Record<BbNavKey, string | null>> = {
    inbox: badge((inbox.data as { count?: number } | undefined)?.count),
    leads: badge((overview.data as { metrics?: { unrespondedLeads?: number } } | undefined)?.metrics?.unrespondedLeads),
    calls: badge((missed.data as { count?: number } | undefined)?.count),
    emails: badge((emails.data as { count?: number } | undefined)?.count),
    threads: badge((threadsUnread.data as { count?: number } | undefined)?.count),
  };
  const unreadByBoard = (boardUnread.data ?? {}) as Record<string, number>;
  const now = Date.now();
  const statusById = new Map(((statuses.data as { agents?: Array<{ id: number; lastSeenAt: number | null; awayStatus: string | null; onCallSince: number | null }> } | undefined)?.agents ?? []).map((agent) => [agent.id, agent]));
  const people = sortDirectMessages(((dms.data ?? []) as Array<{ agentId: number; name: string; photoUrl: string | null; unread: number; lastMessage: { ts: number } | null }>));
  const myName = (me.data as { name?: string } | null | undefined)?.name ?? "";

  // Task popups opened from any Baseboard page use the light look (owner, 2026-12-18: "Restyle task popup").
  return (
    <TaskPopupLookContext.Provider value="light">
    <div className={`bb-root bb-shell${narrow ? " bb-narrow" : ""}${shownAside ? " bb-has-aside" : ""}${!shownAside && leadsOpen ? " bb-has-aside" : ""}`} onClick={onShellClick}>
      {/* Arrival cards (owner-approved 2026-12-31): new leads, mentions and new texts in one column at the top right. */}
      <ArrivalStack>
      <aside className="bb-sidebar" aria-label="Main navigation" ref={sidebarRef} onScroll={(event) => { sidebarScrollTop = event.currentTarget.scrollTop; }}>
        <div className="bb-brand">
          <a className="bb-brand-home" href={HOME_HREF} aria-label="Baseboard home"><span className="bb-brand-logo" aria-hidden="true">{/* Logo B, "Rooms" (owner picked it 2026-12-26): four boards, the one you're in lit up. Ink colours, no tile (owner picked option 1, 2026-12-26). */}<svg width="26" height="26" viewBox="0 0 24 24"><defs><linearGradient id="bb-logo-ink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3a3633" /><stop offset="1" stopColor="#1c1a19" /></linearGradient></defs><rect x="2" y="2" width="9" height="9" rx="2.5" fill="url(#bb-logo-ink)" /><rect x="13" y="2" width="9" height="9" rx="2.5" fill="#dcd8d2" /><rect x="2" y="13" width="9" height="9" rx="2.5" fill="#dcd8d2" /><rect x="13" y="13" width="9" height="9" rx="2.5" fill="#dcd8d2" /></svg></span> Baseboard</a>
          <button type="button" className="bb-brand-toggle" onClick={toggleNarrow} aria-label={narrow ? "Widen sidebar" : "Narrow sidebar"} title={narrow ? "Widen sidebar" : "Narrow sidebar"}>◫</button>
        </div>
        <WorkspaceSwitcher active={active} />
        <nav aria-label="Pages">
          {BB_SIDEBAR_ITEMS.map((item) => (
            <a key={item.key} href={item.href} className={`bb-nav${item.key === active ? " is-active" : ""}`} aria-current={item.key === active ? "page" : undefined}
              onMouseEnter={() => warmPage(item.href)} onFocus={() => warmPage(item.href)}>
              {item.icon ? <BbIcon name={item.icon} /> : <span className="bb-nav-glyph" aria-hidden="true">{item.glyph}</span>}
              <span className="bb-nav-label">{item.label}</span>
              {counts[item.key] ? <span className={`bb-nav-count${item.key === "threads" ? " bb-nav-count-threads" : ""}`}>{counts[item.key]}</span> : null}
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
              const unread = badge(shownBoardNumber(board.key, activeBoard, unreadByBoard));
              return (
                <a key={board.key} href={board.href} className={`bb-room${unread ? " has-unread" : ""}${board.key === activeBoard ? " is-active" : ""}`} aria-current={board.key === activeBoard ? "page" : undefined}
                  onMouseEnter={() => warmBoard(board)} onFocus={() => warmBoard(board)} onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) clearBoardNumber(board.key); }}>
                  {/* The eight boards show two of their own AI team (owner, 2026-12-18); Command Chat keeps its faces. */}
                  <span className="bb-stack" aria-hidden="true">{(boardTeam(board.key).length ? boardTeam(board.key).slice(0, 2).map((member) => member.photo) : board.faces.map((face) => PORTRAITS[face])).map((photo, index) => <img key={index} src={photo} alt="" />)}</span>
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
              <a key={person.agentId} href={dmBoardHref(person.agentId)} className={`bb-room${unread ? " has-unread" : ""}`}>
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
          {/* Command bar (owner-approved 2026-12-22, "Build option B"; no page name, owner 2026-12-22): one search in the
              middle (texts, customers, boards and pages; on a board, its messages too, which replaces the old search
              icon), your work on the right: the Leads and Tasks counters (same panels), AI Calls, team availability,
              notifications and your account menu. Every button opens what it opened before. */}
          <CommandSearch texts={searchTexts} onSearchMessages={onSearchMessages} shortcut={shortcutOnPage(active)} />
          <div className="bb-utility-end">
            {/* Waiting on reply was taken out of the top bar (owner, 2026-12-26: mostly Thumbtack's system emails). */}
            {/* Owner-approved 2026-12-24: "N new texts", whose list opens by itself when a text comes in (boards only). */}
            {/* Owner, 2026-12-26 (idea D): Texts, Leads and Tasks sit together in one soft grouped control. */}
            <span className="bb-utility-group">
            {signedIn && searchTexts ? <NewTextsButton texts={searchTexts} listOpen={cardList === "texts"} onToggleList={() => toggleCardList("texts")} onCloseList={closeCardList} /> : null}
            {/* Owner, 2026-12-21: a Leads button beside Tasks (since 2026-12-31 it slides in the latest 10 leads as cards). */}
            {signedIn ? <UtilityLeadsButton onOpen={toggleLeads} active={leadsOpen} count={leadsSummary.count} ringing={leadsSummary.ringing} waitingSince={leadsSummary.waitingSince} /> : null}
            <UtilityTasksLink onOpen={onOpenTasks ?? toggleOwnTasks} active={tasksActive} />
            </span>
            <span className="bb-utility-divider" aria-hidden="true" />
            <UtilityCallsAndAvailability />
            <UtilityNotifications myName={myName} />
            <OwnerMenu name={myName} compact />
          </div>
        </header>
        <div className="bb-feed"><LeadsColumnOpener.Provider value={openLeads}>{children}</LeadsColumnOpener.Provider></div>
      </div>
      {shownAside}
      {signedIn ? (
        <Suspense fallback={leadsOpen ? <aside className="bb-tasks-side" aria-label="Leads"><p className="bb-tp-empty">Loading leads…</p></aside> : null}>
          <BoardLeadsRuntime open={leadsOpen} onOpen={openLeads} onClose={closeLeads} onSummary={setLeadsSummary} listOpen={cardList === "leads"} onCloseList={closeCardList} />
        </Suspense>
      ) : null}
      <TaskCardList open={cardList === "tasks"} onClose={closeCardList} onOpenConversation={openTaskConversation}
        onOpenAll={() => { setCardList(null); if (!tasksActive) (onOpenTasks ?? toggleOwnTasks)(); }} />
      <BoardReminderPopup />
      {/* New-text cards on every page (owner-approved 2027-01-01, "Every page"): on a board from the board's own text list,
          elsewhere from the same list loaded here. Worked out from the texts, so a page change or refresh never loses them. */}
      {signedIn && searchTexts?.newTexts ? <TextArrivalCards texts={searchTexts} unreadIds={searchTexts.newTexts.unreadIds} />
        : signedIn && queryClient ? <PageTextCards /> : null}
      {/* Calls between office staff (owner-approved 2026-12-25): the ring and the call window, on every Baseboard page. */}
      {signedIn && queryClient ? <StaffCallLayer /> : null}
      {/* Mention cards, the mention sound and the super-alert alarm (owner-approved 2026-12-26), on every Baseboard page. */}
      {signedIn && queryClient ? <MentionAlertLayer /> : null}
      </ArrivalStack>
    </div>
    </TaskPopupLookContext.Provider>
  );
}
