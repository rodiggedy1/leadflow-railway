// Threads page (owner-approved 2026-12-24: "show demo first please take ideas from slack and other worldclass companies
// with thread lists" → "Approve Threads plan"). Every thread a person started on Command Chat and the eight boards in one
// list (owner, 2026-12-24: "threads are things started by people not bots"), with the open thread beside it in the boards'
// own thread pane ("they use the new thread design"), so replies, Add teammate and AI answers work exactly as on the board.
// The only things saved by this page are your own read / follow / done marks (server/threadsInbox.ts).
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { BOARD_PERSONAS } from "@/baseboard/BoardDelivered";
import { BOARD_TEAMS, teammatePhoto } from "@/baseboard/boardRoom";
import { THREADS_TABS, filterThreads, groupThreads, replyLabel, shortAgo, type ThreadItem, type ThreadsTab } from "@/baseboard/threadsModel";
import "@/baseboard/baseboard-board.css";
import "@/baseboard/threads-page.css";

// The boards' thread pane (client/src/pages/CommandChatExactLive.tsx), loaded with the page's first open thread.
const StandaloneBoardThread = lazy(() => import("@/pages/CommandChatExactLive").then((module) => ({ default: module.StandaloneBoardThread })));

const QUIET = { retry: false, refetchOnWindowFocus: false } as const;
const MORE_DAYS = 30;
const MAX_DAYS = 365;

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

function ThreadRow({ thread, open, photoFor, onOpen, onFollow, onDone }: {
  thread: ThreadItem; open: boolean; photoFor: PhotoFor; onOpen: () => void; onFollow: () => void; onDone: () => void;
}) {
  const unread = thread.following && thread.unread && !thread.done;
  const last = thread.lastReply;
  return (
    <div className={`th-row${open ? " is-open" : ""}${unread ? " is-unread" : ""}${thread.done ? " is-done" : ""}`} role="button" tabIndex={0}
      aria-label={`Open thread: ${thread.title}`} onClick={onOpen} onKeyDown={(event) => { if (event.key === "Enter") onOpen(); }} data-thread={thread.parentId}>
      <span className="th-unreaddot" aria-hidden="true" />
      <div className="th-row-main">
        <div className="th-row-top">
          <span className="th-board"># {thread.boardLabel}</span>
          {thread.mentioned ? <span className="th-at">@you</span> : null}
          <span className="th-when">{shortAgo(thread.lastActivityTs)}</span>
        </div>
        <div className="th-title">{thread.title}</div>
        {last ? <div className="th-last"><Avatar name={last.from} photoFor={photoFor} size={16} /><b>{last.from}:</b> {last.body || "Sent a photo or file"}</div> : null}
        <div className="th-row-foot">
          <span className="th-stack">{thread.participants.slice(0, 4).map((name) => <Avatar key={name} name={name} photoFor={photoFor} size={20} />)}</span>
          <span className="th-count">{replyLabel(thread.replyCount)}</span>
          {unread && thread.newCount ? <span className="th-new">{thread.newCount} new</span> : null}
          <StatusChip thread={thread} />
        </div>
      </div>
      <div className="th-hover" onClick={(event) => event.stopPropagation()}>
        <button type="button" title={thread.following ? "Unfollow (no count for this thread)" : "Follow"} aria-label={thread.following ? "Unfollow" : "Follow"} onClick={onFollow}>{thread.following ? "🔔" : "🔕"}</button>
        <button type="button" title={thread.done ? "Reopen" : "Mark done (E)"} aria-label={thread.done ? "Reopen" : "Mark done"} onClick={onDone}>{thread.done ? "↩" : "✓"}</button>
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
  const list = trpc.opsChat.threadsInbox.useQuery({ days }, { ...QUIET, refetchInterval: 30_000, refetchOnWindowFocus: true });
  const identity = trpc.opsChat.chatIdentity.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const profile = trpc.opsChat.getMyProfile.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const follow = trpc.opsChat.setThreadFollow.useMutation();
  const done = trpc.opsChat.setThreadDone.useMutation();

  const threads = useMemo(() => ((list.data?.threads ?? []) as ThreadItem[]), [list.data]);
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
  const openThread = (id: number | null) => {
    setOpenId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("thread", String(id)); else url.searchParams.delete("thread");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const toggleFollow = (thread: ThreadItem) => {
    setProblem(null);
    follow.mutate({ parentId: thread.parentId, following: !thread.following }, { onSuccess: refresh, onError: () => setProblem("That could not be saved. Please try again.") });
  };
  const toggleDone = (thread: ThreadItem) => {
    setProblem(null);
    done.mutate({ parentId: thread.parentId, done: !thread.done }, { onSuccess: refresh, onError: () => setProblem("That could not be saved. Please try again.") });
  };

  // J / K move through the list, E marks the open thread done (Superhuman / Linear style). Not while typing.
  const keys = useRef({ ordered, openId, open });
  keys.current = { ordered, openId, open };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("textarea, input, select, [contenteditable='true']")) return;
      const { ordered: rows, openId: current, open: thread } = keys.current;
      const index = rows.findIndex((row) => row.parentId === current);
      const key = event.key.toLowerCase();
      if (key === "j" && rows[index + 1]) { event.preventDefault(); openThread(rows[index + 1].parentId); }
      else if (key === "k" && index > 0) { event.preventDefault(); openThread(rows[index - 1].parentId); }
      else if (key === "e" && thread) { event.preventDefault(); toggleDone(thread); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
          <div className="th-rows">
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
                    onOpen={() => openThread(thread.parentId)} onFollow={() => toggleFollow(thread)} onDone={() => toggleDone(thread)} />
                ))}
              </div>
            ))}
            {!list.isLoading && !list.isError && days < MAX_DAYS ? (
              <button type="button" className="th-btn th-more" onClick={() => setDays((value) => Math.min(MAX_DAYS, value + MORE_DAYS))} disabled={list.isFetching}>
                {list.isFetching ? "Loading…" : `Show older (now the last ${days} days)`}
              </button>
            ) : null}
          </div>
          <div className="th-keys"><kbd>J</kbd><kbd>K</kbd> move · <kbd>E</kbd> done · <kbd>Enter</kbd> open</div>
        </div>
        {open ? (
          <div className="th-pane th-board-pane" key={open.parentId}>
            <ReadMarker parentId={open.parentId} onChanged={refresh} />
            <Suspense fallback={<div className="th-empty"><span>Loading the thread…</span></div>}>
              <StandaloneBoardThread parentId={open.parentId} channel={open.channel} callerName={myName || "MIB Team"} onClose={() => openThread(null)} onChanged={refresh} />
            </Suspense>
          </div>
        ) : (
          <div className="th-pane th-pane-empty">
            <span>{openId && !list.isLoading ? "That thread isn't in this list. Try Show older, or open it from its board." : "Pick a thread"}</span>
          </div>
        )}
      </div>
    </BbShell>
  );
}
