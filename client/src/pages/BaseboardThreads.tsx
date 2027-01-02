// Threads page (owner-approved 2026-12-24: "show demo first please take ideas from slack and other worldclass companies
// with thread lists" → "Approve Threads plan"). Every thread a person started on Command Chat and the eight boards in one
// list (owner, 2026-12-24: "threads are things started by people not bots"), with the open thread beside it in the boards'
// own thread pane ("they use the new thread design"), so replies, Add teammate and AI answers work exactly as on the board.
// The only things saved by this page are your own read / follow marks (server/threadsInbox.ts).
// Redesign (owner-approved 2026-12-24 after the demo: "Build it like demo"): the first thread opens by itself, separate
// plain cards (unread ones light blue; owner, 2026-12-27), and the thread sliding in from the direction you moved.
// Read / unread like Slack (owner, 2026-12-24: "let's go to slack read/unread"): opening a thread marks it read and takes it
// out of the count; Mark unread (U) brings it back, like Slack (owner: "do it the slack way"). No Done, no Mark read.
import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { ClaudeCustomerTasksProvider } from "@/components/ClaudeCustomerTasks";
import { taskConversationHref } from "@/baseboard/utilityModel";
import { BOARD_PERSONAS } from "@/baseboard/BoardDelivered";
import { BOARD_TEAMS, teammatePhoto } from "@/baseboard/boardRoom";
import { THREADS_TABS, boardTone, filterThreads, groupThreads, pickOpenThread, replyLabel, shortAgo, type ThreadItem, type ThreadsTab } from "@/baseboard/threadsModel";
import "@/baseboard/baseboard-board.css";
import "@/baseboard/threads-page.css";

// The boards' thread pane (client/src/pages/CommandChatExactLive.tsx), loaded with the page's first open thread.
/** A task's "open conversation" from a task card here: that customer's messages (or Emails), as from the tasks panel. */
function openTaskConversation(task: Parameters<typeof taskConversationHref>[0]) {
  const href = taskConversationHref(task);
  if (href) window.location.href = href;
}

const StandaloneBoardThread = lazy(() => import("@/pages/CommandChatExactLive").then((module) => ({ default: module.StandaloneBoardThread })));

const QUIET = { retry: false, refetchOnWindowFocus: false } as const;
const MORE_DAYS = 30;
const MAX_DAYS = 365;
type Direction = "down" | "up";

type PhotoFor = (name: string) => string | null;

function photoLookup(photoMap: Record<string, string | null>): PhotoFor {
  return (name) => {
    const key = name.trim().toLowerCase();
    const persona = Object.values(BOARD_PERSONAS).find((entry) => entry.name.toLowerCase() === key);
    if (persona) return persona.photo;
    for (const team of Object.values(BOARD_TEAMS)) for (const bot of team) if (bot.name.toLowerCase() === key) return bot.photo;
    return teammatePhoto(name) ?? photoMap[name] ?? null;
  };
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

function Avatar({ name, photoFor, size }: { name: string; photoFor: PhotoFor; size: number }) {
  const photo = photoFor(name);
  const style = { width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.38)) };
  return photo ? <img className="th-av" src={photo} alt="" style={style} title={name} /> : <span className="th-av" style={style} title={name} aria-hidden="true">{initials(name)}</span>;
}

function StatusChip({ thread }: { thread: ThreadItem }) {
  if (thread.waitingOnMe && thread.lastReply) return <span className="th-chip is-waiting">● {thread.lastReply.from} is waiting on you</span>;
  if (thread.working) return <span className="th-chip is-working"><span className="th-dots"><i /><i /><i /></span>{thread.working.name} is working</span>;
  return null;
}

function ThreadRow({ thread, open, enterDelay, photoFor, onOpen, onFollow, onUnread }: {
  thread: ThreadItem; open: boolean; enterDelay: number | null; photoFor: PhotoFor; onOpen: () => void; onFollow: () => void; onUnread: () => void;
}) {
  const unread = thread.following && thread.unread;
  const last = thread.lastReply;
  const style = (enterDelay === null ? {} : { animationDelay: `${enterDelay}ms` }) as CSSProperties;
  return (
    <div className={`th-row${open ? " is-open" : ""}${unread ? " is-unread" : ""}${enterDelay === null ? "" : " is-entering"}`}
      role="button" tabIndex={0} style={style}
      aria-label={`Open thread: ${thread.title}`} aria-current={open ? "true" : undefined} onClick={onOpen} onKeyDown={(event) => { if (event.key === "Enter") onOpen(); }} data-thread={thread.parentId}>
      <div className="th-row-main">
        <div className="th-row-top">
          <span className="th-board"># {thread.boardLabel}</span>
          {thread.mentioned ? <span className="th-at">@you</span> : null}
          <span className="th-when">{shortAgo(thread.lastActivityTs)}</span>
          <span className="th-unreaddot" aria-hidden="true" />
        </div>
        <div className="th-title">{thread.title}</div>
        {last ? <div className="th-last"><Avatar name={last.from} photoFor={photoFor} size={16} /><p><b>{last.from}:</b> {last.body || "Sent a photo or file"}</p></div> : null}
        <div className="th-row-foot">
          <span className="th-stack">{thread.participants.slice(0, 4).map((name) => <Avatar key={name} name={name} photoFor={photoFor} size={20} />)}</span>
          <span className="th-count">{replyLabel(thread.replyCount)}</span>
          {unread && thread.newCount ? <span className="th-new">{thread.newCount} new</span> : null}
          <StatusChip thread={thread} />
          <span className="th-quick" onClick={(event) => event.stopPropagation()}>
            <button type="button" title={thread.following ? "Unfollow (no count for this thread)" : "Follow"} aria-label={thread.following ? "Unfollow" : "Follow"} onClick={onFollow}>{thread.following ? "🔔" : "🔕"}</button>
            {thread.unread ? null : <button type="button" className="th-quick-read" title="Mark unread (U)" onClick={onUnread}>Mark unread</button>}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Above the open thread: its board, title, Follow, Open in board and Mark unread. */
function ThreadBar({ thread, onFollow, onUnread }: { thread: ThreadItem; onFollow: () => void; onUnread: () => void }) {
  const tone = boardTone(thread.channel);
  const people = thread.participants.slice(0, 4).join(", ");
  return (
    <div className="th-bar">
      <div className="th-bar-titles">
        <div className="th-bar-meta"><span className="th-board" style={{ color: tone.color, background: tone.bg }}># {thread.boardLabel}</span><small>{replyLabel(thread.replyCount)}{people ? ` · ${people}` : ""}</small></div>
        <h2 title={thread.title}>{thread.title}</h2>
      </div>
      <div className="th-bar-actions">
        <button type="button" className="th-btn" onClick={onFollow} title="F">{thread.following ? "🔔 Following" : "🔕 Follow"}</button>
        <a className="th-btn th-bar-board" href={thread.boardHref}>Open in board ↗</a>
        {thread.unread ? null : <button type="button" className="th-btn th-read-btn" onClick={onUnread}>Mark unread <kbd>U</kbd></button>}
      </div>
    </div>
  );
}

/** Marks the open thread read up to its newest reply (the board does the same when a thread is opened). */
function ReadMarker({ parentId, onChanged }: { parentId: number; onChanged: () => void }) {
  const detail = trpc.opsChat.getThreadReplies.useQuery({ parentId }, { refetchInterval: 8_000, refetchOnWindowFocus: true });
  const markRead = trpc.opsChat.markRead.useMutation();
  const marked = useRef(0);
  const newestId = (detail.data?.replies ?? []).reduce((max, reply) => Math.max(max, reply.id), 0);
  useEffect(() => {
    if (!newestId || newestId <= marked.current) return;
    marked.current = newestId;
    markRead.mutate({ lastMessageId: newestId, channel: `thread:${parentId}` }, { onSuccess: onChanged, onError: () => { marked.current = 0; } });
  }, [newestId, parentId]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Same width as the page's phone rules (threads-page.css), where the open thread replaces the list. */
function narrowScreen(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 720px)").matches;
}

function threadFromUrl(): number | null {
  const value = Number(new URLSearchParams(window.location.search).get("thread"));
  return Number.isInteger(value) && value > 0 ? value : null;
}

export default function BaseboardThreads() {
  const utils = trpc.useUtils();
  const [days, setDays] = useState(MORE_DAYS);
  const [tab, setTab] = useState<ThreadsTab>("all");
  const [board, setBoard] = useState("all");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<number | null>(() => threadFromUrl());
  // Read means you clicked the card (owner, 2026-12-27): a thread opened by itself is not marked read.
  const [clickedId, setClickedId] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [direction, setDirection] = useState<Direction>("down");
  // Mark unread shows straight away, before the server answers (cleared once the list has the server's answer).
  const [unreadOverride, setUnreadOverride] = useState<Record<number, boolean>>({});
  const entering = useRef(true);
  const autoOpen = useRef(true);
  // No jumping while you click through (owner, 2027-01-02): threads you opened since picking this tab stay in it (a card
  // you read on Unread stays where it is, just no longer blue), and a click never scrolls the list; only J / K and the
  // thread that opens by itself bring a card into view.
  const [openedHere, setOpenedHere] = useState<ReadonlySet<number>>(() => new Set());
  const scrollOnOpen = useRef(true);
  const chooseTab = (key: ThreadsTab) => { setTab(key); setOpenedHere(new Set()); };
  const list = trpc.opsChat.threadsInbox.useQuery({ days }, { ...QUIET, refetchInterval: 30_000, refetchOnWindowFocus: true });
  const identity = trpc.opsChat.chatIdentity.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const profile = trpc.opsChat.getMyProfile.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const follow = trpc.opsChat.setThreadFollow.useMutation();
  const setRead = trpc.opsChat.setThreadRead.useMutation();
  const markAll = trpc.opsChat.markAllThreadsRead.useMutation();

  const threads = useMemo(() => ((list.data?.threads ?? []) as ThreadItem[]).map((thread) => (thread.parentId in unreadOverride
    ? { ...thread, unread: unreadOverride[thread.parentId], newCount: unreadOverride[thread.parentId] ? Math.max(1, thread.newCount) : 0 } : thread)), [list.data, unreadOverride]);
  const photoFor = useMemo(() => photoLookup(((photos.data as { photos?: Record<string, string | null> } | undefined)?.photos ?? {})), [photos.data]);
  const myName = (profile.data as { name?: string } | null | undefined)?.name || (identity.data as { name?: string } | null | undefined)?.name || "";
  // The open thread stays in its tab while it is open (opening it marks it read, which would drop it from Unread).
  const kept = useMemo(() => (openId === null ? openedHere : new Set([...Array.from(openedHere), openId])), [openedHere, openId]);
  const shown = useMemo(() => filterThreads(threads, tab, board, query, kept), [threads, tab, board, query, kept]);
  const groups = useMemo(() => groupThreads(shown, tab), [shown, tab]);
  const ordered = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  // Tab numbers are the same as the sidebar's: threads you follow (server/threadsInbox.ts threadsCounts).
  const serverCounts = list.data?.counts;
  const counts: Partial<Record<ThreadsTab, number>> = { unread: serverCounts?.unread ?? 0, waiting: serverCounts?.waiting ?? 0, mentions: serverCounts?.mentions ?? 0 };
  const boards = useMemo(() => Array.from(new Map(threads.map((thread) => [thread.channel, thread.boardLabel])).entries()), [threads]);
  const open = threads.find((thread) => thread.parentId === openId) ?? null;

  const refresh = () => {
    void utils.opsChat.threadsInbox.invalidate();
    void utils.opsChat.threadsUnreadCount.invalidate();
    void utils.opsChat.listActiveThreads.invalidate();
  };
  const openThread = (id: number | null, dir?: Direction) => {
    if (dir) setDirection(dir);
    else if (id !== null) {
      const rows = keys.current.ordered;
      setDirection(rows.findIndex((row) => row.parentId === id) < rows.findIndex((row) => row.parentId === keys.current.openId) ? "up" : "down");
    }
    setOpenId(id);
    if (id !== null) setOpenedHere((current) => (current.has(id) ? current : new Set([...Array.from(current), id])));
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("thread", String(id)); else url.searchParams.delete("thread");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const toggleFollow = (thread: ThreadItem) => {
    setProblem(null);
    follow.mutate({ parentId: thread.parentId, following: !thread.following }, { onSuccess: refresh, onError: () => setProblem("That could not be saved. Please try again.") });
  };
  const clearOverride = (parentId: number) => setUnreadOverride((current) => { const next = { ...current }; delete next[parentId]; return next; });
  // Mark unread (like Slack): only moves your own read mark back to before the newest reply; the card stays where it is.
  const markUnread = (thread: ThreadItem) => {
    if (thread.unread) return;
    setProblem(null);
    setUnreadOverride((current) => ({ ...current, [thread.parentId]: true }));
    setRead.mutate({ parentId: thread.parentId, read: false }, {
      onSuccess: () => { void Promise.all([utils.opsChat.threadsInbox.invalidate(), utils.opsChat.threadsUnreadCount.invalidate(), utils.opsChat.listActiveThreads.invalidate()]).finally(() => clearOverride(thread.parentId)); },
      onError: () => { clearOverride(thread.parentId); setProblem("That could not be saved. Please try again."); },
    });
  };

  // Mark all as read (owner-approved 2026-12-27): every unread thread in the list, for you only.
  const anyUnread = threads.some((thread) => thread.unread);
  const markAllRead = () => {
    setProblem(null);
    markAll.mutate({ days }, { onSuccess: refresh, onError: () => setProblem("That could not be saved. Please try again.") });
  };

  // J / K move through the list, U marks the open thread unread, F follows. Not while typing.
  const keys = useRef({ ordered, openId, open, markUnread: (_thread: ThreadItem) => {}, toggleFollow: (_thread: ThreadItem) => {} });
  keys.current = { ordered, openId, open, markUnread, toggleFollow };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("textarea, input, select, [contenteditable='true']")) return;
      const { ordered: rows, openId: current, open: thread, markUnread: unreadIt, toggleFollow: follow } = keys.current;
      const index = rows.findIndex((row) => row.parentId === current);
      const key = event.key.toLowerCase();
      if ((key === "j" || key === "k") && !event.repeat) scrollOnOpen.current = true;
      if (key === "j" && rows[index + 1]) { event.preventDefault(); setClickedId(rows[index + 1].parentId); openThread(rows[index + 1].parentId, "down"); }
      else if (key === "k" && index > 0) { event.preventDefault(); setClickedId(rows[index - 1].parentId); openThread(rows[index - 1].parentId, "up"); }
      else if (key === "u" && thread) { event.preventDefault(); unreadIt(thread); }
      else if (key === "f" && thread) { event.preventDefault(); follow(thread); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The first thread opens by itself (and the next one when a tab or filter hides the open thread). Not on a phone,
  // where the open thread covers the list, and not after you closed the thread yourself.
  useEffect(() => {
    if (list.isLoading || !autoOpen.current || narrowScreen()) return;
    const pick = pickOpenThread(ordered, threads, openId);
    if (pick !== openId) { scrollOnOpen.current = true; openThread(pick, "down"); }
  }, [ordered, threads, openId, list.isLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // The green ring glides to the open card.
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const [ring, setRing] = useState<{ top: number; height: number; shown: boolean }>({ top: 0, height: 0, shown: false });
  const ringStyle: CSSProperties = { opacity: ring.shown ? 1 : 0, height: ring.height, transform: `translateY(${ring.top}px)` };
  const scrolledFor = useRef<number | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const row = openId !== null ? rowsRef.current?.querySelector<HTMLElement>(`[data-thread="${openId}"]`) : null;
      // Only a real change of place updates the ring, so a list refresh never starts a render loop.
      if (!row) { setRing((current) => (current.shown ? { ...current, shown: false } : current)); return; }
      const top = row.offsetTop, height = row.offsetHeight;
      setRing((current) => (current.shown && current.top === top && current.height === height ? current : { top, height, shown: true }));
      const box = rowsRef.current;
      if (box && scrolledFor.current !== openId && scrollOnOpen.current && (top < box.scrollTop + 40 || top + height > box.scrollTop + box.clientHeight)) row.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
      scrolledFor.current = openId;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [openId, groups]);
  // Cards fade in once, when the list first arrives.
  useEffect(() => { if (groups.length) entering.current = false; }, [groups.length]);
  let enterIndex = 0;

  return (
    <BbShell active="threads">
      <div className={`th-page${open ? " has-open" : ""}`}>
        <div className="th-list">
          <div className="th-head">
            <div className="th-h1row"><h1>Threads</h1><span className="th-sub">Threads started by the team on Command Chat and the boards</span></div>
            <div className="th-tools">
              <input className="th-search" placeholder="Search threads" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search threads" />
              <select className="th-select" value={board} onChange={(event) => setBoard(event.target.value)} aria-label="Board">
                <option value="all">All boards</option>
                {boards.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
              <button type="button" className="th-btn th-markall" disabled={!anyUnread || markAll.isPending} onClick={markAllRead}>{markAll.isPending ? "Marking…" : "Mark all as read"}</button>
            </div>
            <nav className="th-tabs" aria-label="Show">
              {THREADS_TABS.map(({ key, label }) => (
                <button key={key} type="button" className={tab === key ? "is-on" : ""} aria-pressed={tab === key} onClick={() => chooseTab(key)}>
                  {label}{counts[key] ? <span className={key === "waiting" ? "is-warn" : ""}>{counts[key]}</span> : null}
                </button>
              ))}
            </nav>
          </div>
          {problem ? <p className="th-error" role="alert" style={{ margin: "8px 18px 0" }}>{problem}</p> : null}
          <div className="th-rows" ref={rowsRef}>
            <div className="th-ring" style={ringStyle} aria-hidden="true" />
            {list.isLoading ? <div className="th-empty"><span>Loading threads…</span></div> : null}
            {list.isError ? <div className="th-empty"><b>Threads could not be loaded</b><button type="button" className="th-btn" onClick={() => void list.refetch()}>Try again</button></div> : null}
            {!list.isLoading && !list.isError && !groups.length ? (
              <div className="th-empty"><div>🎉</div><b>{tab === "all" && !query && board === "all" ? "No threads yet" : "Nothing here"}</b><span>Threads with a reply in the last {days} days show up here.</span></div>
            ) : null}
            {groups.map((group) => (
              <div key={group.key} className="th-group">
                <div className={`th-grouplabel${group.key === "waiting" ? " is-needs" : ""}`}>{group.label} <span>{group.items.length}</span></div>
                {group.items.map((thread) => (
                  <ThreadRow key={thread.parentId} thread={thread} open={thread.parentId === openId} photoFor={photoFor}
                    enterDelay={entering.current ? Math.min(400, 40 * enterIndex++) : null}
                    onOpen={() => { autoOpen.current = true; scrollOnOpen.current = false; setClickedId(thread.parentId); openThread(thread.parentId); }} onFollow={() => toggleFollow(thread)} onUnread={() => markUnread(thread)} />
                ))}
              </div>
            ))}
            {!list.isLoading && !list.isError && days < MAX_DAYS ? (
              <button type="button" className="th-btn th-more" onClick={() => setDays((value) => Math.min(MAX_DAYS, value + MORE_DAYS))} disabled={list.isFetching}>
                {list.isFetching ? "Loading…" : `Show older (now the last ${days} days)`}
              </button>
            ) : null}
          </div>
          <div className="th-keys"><kbd>J</kbd><kbd>K</kbd> move · <kbd>U</kbd> unread · <kbd>F</kbd> follow</div>
        </div>
        {open ? (
          <div className={`th-pane th-board-pane th-in-${direction}`} key={open.parentId}>
            {clickedId === open.parentId ? <ReadMarker parentId={open.parentId} onChanged={refresh} /> : null}
            <ThreadBar thread={open} onFollow={() => toggleFollow(open)} onUnread={() => markUnread(open)} />
            <Suspense fallback={<div className="th-empty"><span>Loading the thread…</span></div>}>
              {/* Task-card threads (owner, 2026-12-28): the card at the top needs the task list, as on the boards. */}
              <ClaudeCustomerTasksProvider callerId="" onOpenConversation={openTaskConversation}>
                <StandaloneBoardThread parentId={open.parentId} channel={open.channel} callerName={myName || "MIB Team"} onClose={() => { autoOpen.current = false; openThread(null); }} onChanged={refresh} />
              </ClaudeCustomerTasksProvider>
            </Suspense>
          </div>
        ) : (
          <div className="th-pane th-pane-empty">
            {openId && !list.isLoading ? <span>That thread isn't in this list. Try Show older, or open it from its board.</span>
              : list.isLoading ? <span>Loading…</span>
              : <div className="th-allclear"><div>🎉</div><b>All caught up</b><span>Nothing to open here.</span></div>}
          </div>
        )}
      </div>
    </BbShell>
  );
}
