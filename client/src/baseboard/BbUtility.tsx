// Baseboard utility bar pieces in the prototype design (owner, 2026-12-18): the Search side panel, the Notifications
// popover and the live task count. Read-only except "Mark all read", which uses the same two read markers Command
// Chat already uses (the mention marker in this browser, and opsChat.markAllActiveThreadsRead for threads).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PhoneCall } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { TeamAvailabilityButton } from "@/pages/CommandChatTeamAvailability";
import { BbIcon } from "./BbIcon";
import { BB_BOARDS, COMMAND_CHAT_HREF } from "./shellModel";
import "./baseboard-utility.css";
import {
  AI_CALLS_HREF, buildNotices, customerHref, displayPhone, filterNotices, initialsOf, mentionSeenKey, shortWhen,
  type NoticeFilter,
} from "./utilityModel";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;

/** The prototype's right-hand panel: white, 350px, title + close, a muted line under the title. */
export function BbSidePanel({ title, subtitle, label, onClose, children }: { title: string; subtitle?: string; label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <section className="bb-sidepanel" role="dialog" aria-label={label}>
      <header className="bb-sidepanel-head"><h3>{title}</h3><button type="button" className="bb-sidepanel-close" aria-label="Close" onClick={onClose}>×</button></header>
      {subtitle ? <p className="bb-sidepanel-sub">{subtitle}</p> : null}
      {children}
    </section>
  );
}

/** Search (prototype "Find a room or message"): boards by name and customers (the same customer search as before). */
export function UtilitySearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const term = query.trim();
  const { data, isFetching } = trpc.opsChat.searchCustomers.useQuery({ query: term }, { ...QUIET, enabled: open && term.length >= 2, staleTime: 30_000 });
  const customers = ((data as { customers?: Array<{ phone: string; name: string; address: string | null }> } | undefined)?.customers ?? []).slice(0, 8);
  const rooms = term ? BB_BOARDS.filter((board) => board.label.toLowerCase().includes(term.toLowerCase().replace(/^#/, ""))) : BB_BOARDS;
  return (
    <>
      <button type="button" className={`bb-iconbtn${open ? " is-active" : ""}`} title="Search" aria-label="Search" aria-expanded={open} onClick={() => setOpen((value) => !value)}><BbIcon name="search" /></button>
      {open ? (
        <BbSidePanel title="Search" subtitle="Find a room or customer" label="Search" onClose={() => setOpen(false)}>
          <input className="bb-sidepanel-input" autoFocus value={query} maxLength={80} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label="Search rooms and customers" />
          <div className="bb-sidepanel-results">
            {rooms.map((room) => <a className="bb-sidepanel-action" key={room.key} href={room.href}>#{room.label}</a>)}
            {term.length >= 2 ? (customers.length
              ? customers.map((customer) => (
                <a className="bb-sidepanel-action" key={`${customer.phone}-${customer.name}`} href={customerHref(customer.phone, customer.name)}>
                  {customer.name || displayPhone(customer.phone)}<small>{customer.address || displayPhone(customer.phone)}</small>
                </a>
              ))
              : <p className="bb-sidepanel-note">{isFetching ? "Searching…" : "No matching customers"}</p>)
              : <p className="bb-sidepanel-note">Type 2 letters to search customers.</p>}
          </div>
        </BbSidePanel>
      ) : null}
    </>
  );
}

/** The "Tasks" button with the real number of open tasks (the Command Chat task list's "Open" count). It opens the tasks
 *  panel beside the page, on every page (owner, 2026-12-19: "click on tasks from any page and get the task bar opening");
 *  the Tasks page stays in the left menu. */
export function UtilityTasksLink({ onOpen, active = false }: { onOpen: () => void; active?: boolean }) {
  const list = trpc.claudeCustomerTasks.list.useQuery({}, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const open = (list.data ?? []).filter((task) => task.status !== "done").length;
  const label = `Tasks and approvals${open ? `, ${open} open` : ""}`;
  return (
    <button type="button" className={`bb-tasksbtn${active ? " is-active" : ""}`} title="Tasks and approvals" aria-label={label} aria-expanded={active} onClick={onOpen}>
      <BbIcon name="tasks" /><span>Tasks</span>{open ? <b>{open > 99 ? "99+" : open}</b> : null}
    </button>
  );
}

/** The "Leads" button beside Tasks (owner-approved 2026-12-21, demo "Leads side panel"): opens the leads panel beside the
 *  page. The number is new leads nobody has claimed plus follow-ups that need someone now; a red dot pulses while a new
 *  lead is waiting to be claimed. */
export function UtilityLeadsButton({ onOpen, active = false, count, ringing }: { onOpen: () => void; active?: boolean; count: number; ringing: boolean }) {
  const label = `Leads${count ? `, ${count} need someone` : ""}${ringing ? ", a new lead is waiting to be claimed" : ""}`;
  return (
    <button type="button" className={`bb-tasksbtn bb-leadsbtn${active ? " is-active" : ""}`} title="Leads" aria-label={label} aria-expanded={active} aria-controls="bb-leads-panel" onClick={onOpen}>
      <BbIcon name="leads" /><span>Leads</span>{count ? <b>{count > 99 ? "99+" : count}</b> : null}
      {ringing ? <i className="bb-leadsbtn-ring" aria-hidden="true" /> : null}
    </button>
  );
}

/** AI Calls and team availability, first in the top bar on every page (owner, 2026-12-19: "the header on command chat is
 *  the same throughout the site"). The same link and the same team availability button Command Chat showed. */
export function UtilityCallsAndAvailability() {
  return (
    <span className="bb-board-utility">
      <a className="bb-iconbtn" href={AI_CALLS_HREF} aria-label="Open AI Calls" title="Open AI Calls"><PhoneCall /></a>
      <TeamAvailabilityButton />
    </span>
  );
}

function readSeen(key: string): number {
  try { return Number.parseInt(window.localStorage.getItem(key) ?? "0", 10) || 0; } catch { return 0; }
}

/** Notifications (prototype popover): mentions of you in Command Chat, thread replies and private messages. */
export function UtilityNotifications({ myName }: { myName: string }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<NoticeFilter>("all");
  const ref = useRef<HTMLDivElement>(null);
  const utils = trpc.useUtils();
  const profile = trpc.opsChat.getMyProfile.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const messages = trpc.opsChat.listChannelMessages.useQuery({ channel: "command" }, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const threads = trpc.opsChat.listActiveThreads.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const dms = trpc.opsChat.directMessageInbox.useQuery(undefined, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { ...QUIET, staleTime: 5 * 60_000 });
  const markThreads = trpc.opsChat.markAllActiveThreadsRead.useMutation({ onSettled: () => { void utils.opsChat.listActiveThreads.invalidate(); } });
  const callerName = myName || "MIB Team";
  const seenKey = mentionSeenKey(callerName);
  const [seenId, setSeenId] = useState(() => readSeen(seenKey));
  useEffect(() => { setSeenId(readSeen(seenKey)); }, [seenKey, open]);

  const profileName = (profile.data as { name?: string } | null | undefined)?.name ?? "";
  const photoMap = ((photos.data as { photos?: Record<string, string | null> } | undefined)?.photos ?? {});
  const notices = useMemo(() => buildNotices({
    messages: (messages.data ?? []) as Array<{ id: number; ts: number; from: string; body: string; threadParentId: number | null }>,
    threads: (threads.data ?? []) as Array<{ parentId: number; parentBody: string; lastReplyFrom: string | null; lastReplyBody: string | null; lastReplyTs: number; hasUnread: boolean }>,
    people: (dms.data ?? []) as Array<{ key: string; agentId: number; name: string; photoUrl: string | null; unread: number; lastMessage: { body: string; ts: number; mine: boolean } | null }>,
    myNames: [callerName, profileName], lastSeenMentionId: seenId, photoFor: (name) => photoMap[name] ?? null, dmHref: COMMAND_CHAT_HREF,
  }), [messages.data, threads.data, dms.data, callerName, profileName, seenId, photoMap]);
  const unread = notices.filter((notice) => notice.unread).length;
  const shown = filterNotices(notices, filter);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const markAllRead = () => {
    const newestMention = notices.filter((notice) => notice.kind === "mention").reduce((max, notice) => Math.max(max, Number(notice.key.slice("mention-".length))), seenId);
    try { window.localStorage.setItem(seenKey, String(newestMention)); } catch { /* browser storage is optional */ }
    setSeenId(newestMention);
    if (notices.some((notice) => notice.kind === "thread" && notice.unread)) markThreads.mutate();
  };

  return (
    <div className="bb-bell-slot" ref={ref}>
      <button type="button" className={`bb-iconbtn${open ? " is-active" : ""}`} title="Notifications" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <BbIcon name="bell" />{unread ? <span className="bb-count-bubble">{unread > 99 ? "99+" : unread}</span> : null}
      </button>
      {open ? (
        <div className="bb-noticepanel" role="dialog" aria-label="Notifications">
          <div className="bb-noticehead">
            <h3>Notifications</h3>
            <button type="button" className="bb-noticebtn" disabled={!unread || markThreads.isPending} onClick={markAllRead}>Mark all read</button>
            <button type="button" className="bb-noticebtn bb-noticeclose" aria-label="Close notifications" onClick={() => setOpen(false)}>×</button>
          </div>
          <div className="bb-noticefilters" role="group" aria-label="Show">
            {(["all", "unread", "mentions"] as const).map((key) => (
              <button type="button" key={key} className={`bb-noticebtn${filter === key ? " is-active" : ""}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {key === "all" ? "All" : key === "unread" ? "Unread" : "Mentions"}
              </button>
            ))}
          </div>
          {shown.map((notice) => (
            <a key={notice.key} href={notice.href} className={`bb-noticerow${notice.unread ? " has-unread" : ""}`}>
              {notice.photoUrl ? <img className="bb-noticeavatar" src={notice.photoUrl} alt="" /> : <span className="bb-noticeavatar" aria-hidden="true">{initialsOf(notice.who)}</span>}
              <span className="bb-noticecopy"><strong>{notice.title}</strong><p>{notice.body}</p><small>{notice.where} · {shortWhen(notice.ts)}</small></span>
            </a>
          ))}
          {!shown.length ? <p className="bb-noticeempty">{messages.isLoading ? "Loading…" : filter === "unread" ? "You're all caught up." : filter === "mentions" ? "No one has mentioned you yet." : "No notifications yet."}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
