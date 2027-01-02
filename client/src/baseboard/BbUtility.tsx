// Baseboard utility bar pieces in the prototype design (owner, 2026-12-18): the Search side panel, the Notifications
// popover and the live task count. Read-only except "Mark all read", which uses the same two read markers Command
// Chat already uses (the mention marker in this browser, and opsChat.markAllActiveThreadsRead for threads).
import { useEffect, useMemo, useRef, useState } from "react";
import { PhoneCall } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { TeamAvailabilityButton } from "@/pages/CommandChatTeamAvailability";
import { BbIcon } from "./BbIcon";
import { taskUrgency } from "./boardTasksModel";
import { counterLabel } from "./commandBarModel";
import { clockText, clockTone } from "./leadsPanelModel";
import "./baseboard-utility.css";
import {
  AI_CALLS_HREF, buildNotices, dmBoardHref, filterNotices, initialsOf, mentionSeenKey, shortWhen,
  type NoticeFilter,
} from "./utilityModel";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;
// Speed (owner, 2027-01-02): routine counts go out in their own background batch. The Command board's feed below keeps its
// usual request, because the board itself asks for the very same list.
const BACKGROUND = { ...QUIET, trpc: { context: { batch: "background" } } } as const;

/** The "Tasks" counter with the real number of open tasks (the Command Chat task list's "Open" count). It opens the tasks
 *  panel beside the page, on every page (owner, 2026-12-19: "click on tasks from any page and get the task bar opening");
 *  the Tasks page stays in the left menu. Command bar (owner-approved 2026-12-22): "9 tasks" with a dot that is red only
 *  while an open task is marked Urgent (the same "Urgent" rule as the tasks panel), grey otherwise. */
export function UtilityTasksLink({ onOpen, active = false }: { onOpen: () => void; active?: boolean }) {
  const list = trpc.claudeCustomerTasks.list.useQuery({}, { ...BACKGROUND, staleTime: 30_000, refetchInterval: 60_000 });
  const openTasks = (list.data ?? []).filter((task) => task.status !== "done");
  const open = openTasks.length;
  const urgent = openTasks.some((task) => taskUrgency(task.title ?? "").urgent);
  const label = `Tasks and approvals${open ? `, ${open} open` : ""}${urgent ? ", some urgent" : ""}`;
  return (
    <button type="button" className={`bb-tasksbtn${active ? " is-active" : ""}`} title={counterLabel(open, "open task", "open tasks")} aria-label={label} aria-expanded={active} onClick={onOpen}>
      <i className={`bb-counter-dot${urgent ? " is-urgent" : ""}`} aria-hidden="true" /><BbIcon name="tasks" />
      <span>{counterLabel(open, "task", "tasks")}</span>{open ? <b>{open > 99 ? "99+" : open}</b> : null}
    </button>
  );
}

/** The "Leads" counter beside Tasks (owner-approved 2026-12-21, demo "Leads side panel"): opens the leads panel beside the
 *  page. The number is new leads nobody has claimed plus follow-ups that need someone now; while a new lead is waiting to
 *  be claimed the dot is red and pulses (grey otherwise). */
export function UtilityLeadsButton({ onOpen, active = false, count, ringing, waitingSince = null }: {
  onOpen: () => void; active?: boolean; count: number; ringing: boolean; waitingSince?: number | null;
}) {
  const label = `Leads${count ? `, ${count} need someone` : ""}${ringing ? ", a new lead is waiting to be claimed" : ""}`;
  return (
    <button type="button" className={`bb-tasksbtn bb-leadsbtn${active ? " is-active" : ""}`} title={counterLabel(count, "lead", "leads")} aria-label={label} aria-expanded={active} aria-controls="bb-leads-panel" onClick={onOpen}>
      <i className={`bb-counter-dot${ringing ? " is-urgent" : ""}`} aria-hidden="true" /><BbIcon name="leads" />
      <span>{counterLabel(count, "lead", "leads")}</span>{count ? <b>{count > 99 ? "99+" : count}</b> : null}
      {waitingSince !== null ? <LeadWaitClock since={waitingSince} /> : null}
      {ringing ? <i className="bb-leadsbtn-ring" aria-hidden="true" /> : null}
    </button>
  );
}

/** How long the oldest unclaimed new lead has waited, ticking every second (owner-approved 2026-12-31): green under
 *  5 minutes, amber under 15, red after (the same colours as the clock on the lead card). */
function LeadWaitClock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const waited = Math.max(0, now - since);
  return <em className={`bb-leadsbtn-clock is-${clockTone(waited)}`} aria-hidden="true">{clockText(waited)}</em>;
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
  const profile = trpc.opsChat.getMyProfile.useQuery(undefined, { ...BACKGROUND, staleTime: 5 * 60_000 });
  const messages = trpc.opsChat.listChannelMessages.useQuery({ channel: "command" }, { ...QUIET, staleTime: 30_000, refetchInterval: 60_000 });
  const threads = trpc.opsChat.listActiveThreads.useQuery(undefined, { ...BACKGROUND, staleTime: 30_000, refetchInterval: 60_000 });
  const dms = trpc.opsChat.directMessageInbox.useQuery(undefined, { ...BACKGROUND, staleTime: 30_000, refetchInterval: 60_000 });
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { ...BACKGROUND, staleTime: 5 * 60_000 });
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
    myNames: [callerName, profileName], lastSeenMentionId: seenId, photoFor: (name) => photoMap[name] ?? null, dmHref: dmBoardHref,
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
            // Opening a notification closes the panel (owner, 2026-12-27).
            <a key={notice.key} href={notice.href} className={`bb-noticerow${notice.unread ? " has-unread" : ""}`} onClick={() => setOpen(false)}>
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
