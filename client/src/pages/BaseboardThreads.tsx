// Threads page (owner-approved 2026-12-24: "show demo first please take ideas from slack and other worldclass companies
// with thread lists" → "Approve Threads plan"). Every thread a person started on Command Chat and the eight boards in one
// list (owner, 2026-12-24: "threads are things started by people not bots"), with the open thread beside it in the boards'
// own thread pane ("they use the new thread design"), so replies, Add teammate and AI answers work exactly as on the board.
// The only things saved by this page are your own read / follow / done marks (server/threadsInbox.ts).
// Redesign (owner-approved 2026-12-24 after the demo: "Build it like demo"): the first thread opens by itself, a Mark done
// button above the open thread (the card leaves, the next thread opens, Undo for 5 seconds), separate cards in each
// board's colour, a green ring that glides between cards, and the thread sliding in from the direction you moved.
import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { BOARD_PERSONAS } from "@/baseboard/BoardDelivered";
import { BOARD_TEAMS, teammatePhoto } from "@/baseboard/boardRoom";
import { THREADS_TABS, boardTone, filterThreads, groupThreads, nextAfterLeaving, pickOpenThread, replyLabel, shortAgo, type ThreadItem, type ThreadsTab } from "@/baseboard/threadsModel";
import "@/baseboard/baseboard-board.css";
import "@/baseboard/threads-page.css";

// The boards' thread pane (client/src/pages/CommandChatExactLive.tsx), loaded with the page's first open thread.
const StandaloneBoardThread = lazy(() => import("@/pages/CommandChatExactLive").then((module) => ({ default: module.StandaloneBoardThread })));

const QUIET = { retry: false, refetchOnWindowFocus: false } as const;
const MORE_DAYS = 30;
const MAX_DAYS = 365;
const LEAVE_MS = 320;
const UNDO_MS = 5_000;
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
  if (thread.done) return <span className="th-chip is-done">✓ Done</span>;
  if (thread.waitingOnMe && thread.lastReply) return <span className="th-chip is-waiting">● {thread.lastReply.from} is waiting on you</span>;
  if (thread.working) return <span className="th-chip is-working"><span className="th-dots"><i /><i /><i /></span>{thread.working.name} is working</span>;
  return null;
}

function ThreadRow({ thread, open, leaving, enterDelay, photoFor, onOpen, onFollow, onDone }: {
  thread: ThreadItem; open: boolean; leaving: boolean; enterDelay: number | null; photoFor: PhotoFor; onOpen: () => void; onFollow: () => void; onDone: () => void;
}) {
  const unread = thread.following && thread.unread && !thread.done;
  const last = thread.lastReply;
  const tone = boardTone(thread.channel);
  const style = (enterDelay === null ? {} : { animationDelay: `${enterDelay}ms` }) as CSSProperties;
  return (
    <div className={`th-row${open ? " is-open" : ""}${unread ? " is-unread" : ""}${thread.done ? " is-done" : ""}${leaving ? " is-leaving" : ""}${enterDelay === null ? "" : " is-entering"}`}
      role="button" tabIndex={0} style={style}
      aria-label={`Open thread: ${thread.title}`} aria-current={open ? "true" : undefined} onClick={onOpen} onKeyDown={(event) => { if (event.key === "Enter") onOpen(); }} data-thread={thread.parentId}>
      <span className="th-stripe" style={{ background: tone.color }} aria-hidden="true" />
      <div className="th-row-main">
        <div className="th-row-top">
          <span className="th-board" style={{ color: tone.color, background: tone.bg }}># {thread.boardLabel}</span>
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
            <button type="button" className="th-quick-done" title={thread.done ? "Reopen" : "Mark done (E)"} aria-label={thread.done ? "Reopen" : "Mark done"} onClick={onDone}>{thread.done ? "↩ Reopen" : "✓ Done"}</button>
          </span>
        </div>
      </div>
    </div>
  );
}

/** Above the open thread: its board, title, Follow, Open in board and the Mark done button. */
function ThreadBar({ thread, onFollow, onDone }: { thread: ThreadItem; onFollow: () => void; onDone: () => void }) {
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
        <button type="button" className={`th-btn th-done-btn${thread.done ? " is-reopen" : ""}`} onClick={onDone}>{thread.done ? "↩ Reopen" : "✓ Mark done"} <kbd>E</kbd></button>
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
  const [problem, setProblem] = useState<string | null>(null);
  const [direction, setDirection] = useState<Direction>("down");
  // Done marks show straight away, before the server answers (cleared once the list has the server's answer).
  const [doneOverride, setDoneOverride] = useState<Record<number, boolean>>({});
  const [leavingId, setLeavingId] = useState<number | null>(null);
  const [undo, setUndo] = useState<{ parentId: number; done: boolean; wasOpen: boolean } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const entering = useRef(true);
  const autoOpen = useRef(true);
  const list = trpc.opsChat.threadsInbox.useQuery({ days }, { ...QUIET, refetchInterval: 30_000, refetchOnWindowFocus: true });
  const identity = trpc.opsChat.chatIdentity.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const profile = trpc.opsChat.getMyProfile.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const follow = trpc.opsChat.setThreadFollow.useMutation();
  const done = trpc.opsChat.setThreadDone.useMutation();

  const threads = useMemo(() => ((list.data?.threads ?? []) as ThreadItem[]).map((thread) => (thread.parentId in doneOverride ? { ...thread, done: doneOverride[thread.parentId] } : thread)), [list.data, doneOverride]);
  const photoFor = useMemo(() => photoLookup(((photos.data as { photos?: Record<string, string | null> } | undefined)?.photos ?? {})), [photos.data]);
  const myName = (profile.data as { name?: string } | null | undefined)?.name || (identity.data as { name?: string } | null | undefined)?.name || "";
  const shown = useMemo(() => filterThreads(threads, tab, board, query), [threads, tab, board, query]);
  const groups = useMemo(() => groupThreads(shown, tab), [shown, tab]);
  const ordered = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  // Tab numbers are the same as the sidebar's: threads you follow, not done (server/threadsInbox.ts threadsCounts).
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
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("thread", String(id)); else url.searchParams.delete("thread");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const toggleFollow = (thread: ThreadItem) => {
    setProblem(null);
    follow.mutate({ parentId: thread.parentId, following: !thread.following }, { onSuccess: refresh, onError: () => setProblem("That could not be saved. Please try again.") });
  };
  const clearOverride = (parentId: number) => setDoneOverride((current) => { const next = { ...current }; delete next[parentId]; return next; });
  const saveDone = (parentId: number, value: boolean) => {
    setDoneOverride((current) => ({ ...current, [parentId]: value }));
    done.mutate({ parentId, done: value }, {
      onSuccess: () => { void Promise.all([utils.opsChat.threadsInbox.invalidate(), utils.opsChat.threadsUnreadCount.invalidate(), utils.opsChat.listActiveThreads.invalidate()]).finally(() => clearOverride(parentId)); },
      onError: () => { clearOverride(parentId); setProblem("That could not be saved. Please try again."); },
    });
  };
  // Mark done (or Reopen under Done): the card folds away, the next thread opens, and Undo shows for 5 seconds.
  const toggleDone = (thread: ThreadItem) => {
    if (leavingId !== null) return;
    setProblem(null);
    const value = !thread.done;
    const wasOpen = keys.current.openId === thread.parentId;
    const next = nextAfterLeaving(keys.current.ordered, thread.parentId);
    setLeavingId(thread.parentId);
    window.setTimeout(() => {
      setLeavingId(null);
      saveDone(thread.parentId, value);
      if (wasOpen) openThread(next, "down");
    }, reducedMotion() ? 0 : LEAVE_MS);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ parentId: thread.parentId, done: value, wasOpen });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };
  const undoDone = () => {
    if (!undo) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    saveDone(undo.parentId, !undo.done);
    if (undo.wasOpen) openThread(undo.parentId, "up");
    setUndo(null);
  };
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  // J / K move through the list, E marks the open thread done (Superhuman / Linear style). Not while typing.
  const keys = useRef({ ordered, openId, open, toggleDone: (_thread: ThreadItem) => {}, toggleFollow: (_thread: ThreadItem) => {} });
  keys.current = { ordered, openId, open, toggleDone, toggleFollow };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("textarea, input, select, [contenteditable='true']")) return;
      const { ordered: rows, openId: current, open: thread, toggleDone: markDone, toggleFollow: follow } = keys.current;
      const index = rows.findIndex((row) => row.parentId === current);
      const key = event.key.toLowerCase();
      if (key === "j" && rows[index + 1]) { event.preventDefault(); openThread(rows[index + 1].parentId, "down"); }
      else if (key === "k" && index > 0) { event.preventDefault(); openThread(rows[index - 1].parentId, "up"); }
      else if (key === "e" && thread) { event.preventDefault(); markDone(thread); }
      else if (key === "f" && thread) { event.preventDefault(); follow(thread); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The first thread opens by itself (and the next one when a tab or filter hides the open thread). Not on a phone,
  // where the open thread covers the list, and not after you closed the thread yourself.
  useEffect(() => {
    if (list.isLoading || leavingId !== null || !autoOpen.current || narrowScreen()) return;
    const pick = pickOpenThread(ordered, threads, openId);
    if (pick !== openId) openThread(pick, "down");
  }, [ordered, threads, openId, list.isLoading, leavingId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The green ring glides to the open card.
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const [ring, setRing] = useState<{ top: number; height: number; shown: boolean }>({ top: 0, height: 0, shown: false });
  const ringStyle: CSSProperties = { opacity: ring.shown ? 1 : 0, height: ring.height, transform: `translateY(${ring.top}px)` };
  const scrolledFor = useRef<number | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const row = openId !== null && leavingId !== openId ? rowsRef.current?.querySelector<HTMLElement>(`[data-thread="${openId}"]`) : null;
      // Only a real change of place updates the ring, so a list refresh never starts a render loop.
      if (!row) { setRing((current) => (current.shown ? { ...current, shown: false } : current)); return; }
      const top = row.offsetTop, height = row.offsetHeight;
      setRing((current) => (current.shown && current.top === top && current.height === height ? current : { top, height, shown: true }));
      const box = rowsRef.current;
      if (box && scrolledFor.current !== openId && (top < box.scrollTop + 40 || top + height > box.scrollTop + box.clientHeight)) row.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
      scrolledFor.current = openId;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [openId, groups, leavingId]);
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
            </div>
            <nav className="th-tabs" aria-label="Show">
              {THREADS_TABS.map(({ key, label }) => (
                <button key={key} type="button" className={tab === key ? "is-on" : ""} aria-pressed={tab === key} onClick={() => setTab(key)}>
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
                  <ThreadRow key={thread.parentId} thread={thread} open={thread.parentId === openId} leaving={thread.parentId === leavingId} photoFor={photoFor}
                    enterDelay={entering.current ? Math.min(400, 40 * enterIndex++) : null}
                    onOpen={() => { autoOpen.current = true; openThread(thread.parentId); }} onFollow={() => toggleFollow(thread)} onDone={() => toggleDone(thread)} />
                ))}
              </div>
            ))}
            {!list.isLoading && !list.isError && days < MAX_DAYS ? (
              <button type="button" className="th-btn th-more" onClick={() => setDays((value) => Math.min(MAX_DAYS, value + MORE_DAYS))} disabled={list.isFetching}>
                {list.isFetching ? "Loading…" : `Show older (now the last ${days} days)`}
              </button>
            ) : null}
          </div>
          <div className="th-keys"><kbd>J</kbd><kbd>K</kbd> move · <kbd>E</kbd> done · <kbd>F</kbd> follow</div>
        </div>
        {open ? (
          <div className={`th-pane th-board-pane th-in-${direction}`} key={open.parentId}>
            <ReadMarker parentId={open.parentId} onChanged={refresh} />
            <ThreadBar thread={open} onFollow={() => toggleFollow(open)} onDone={() => toggleDone(open)} />
            <Suspense fallback={<div className="th-empty"><span>Loading the thread…</span></div>}>
              <StandaloneBoardThread parentId={open.parentId} channel={open.channel} callerName={myName || "MIB Team"} onClose={() => { autoOpen.current = false; openThread(null); }} onChanged={refresh} />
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
      <div className={`th-toast${undo ? " is-on" : ""}`} role="status" aria-live="polite">
        {undo ? <><span className="th-toast-check" aria-hidden="true">✓</span><span>{undo.done ? "Marked done" : "Reopened"}</span><button type="button" onClick={undoDone}>Undo</button></> : null}
      </div>
    </BbShell>
  );
}
