// Tasks panel beside Command Chat (owner-approved 2026-12-19, demo "Tasks side panel"), opened from the top-bar Tasks
// button. The tasks, their Open / Mine / Done lists and every action are the existing Command Chat task queue: Claim and
// Take over call the same claim action, Open text the same conversation opener, Open task the existing task popup.
// Quick close (owner, 2026-12-19: "opening the task shouldn't be a requirement"): Looks good closes an AI-handled task in
// one click; Mark done shows only the existing completion confirmation box. An unclaimed task is claimed to you first;
// a task a teammate claimed still needs Take over first.
import { useContext, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarDays, Check, CreditCard, FileText, Loader2, Mail, MessageSquare, Phone, Receipt, RefreshCw, RotateCcw, Users, X, type LucideIcon } from "lucide-react";
import { latestTaskText, type CustomerTask } from "@shared/claudeCustomerTasks";
import { CustomerTaskPopup, TaskCompletionConfirm, customerTaskQueues, useCustomerTasks, type CustomerTaskView } from "@/components/ClaudeCustomerTasks";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useTaskPopupLook } from "@/components/taskPopupLook";
import { LEADFLOW_AI_ACTOR } from "@shared/claudeBookingActions";
import { instinctHandledAt } from "@/components/InstinctCompletion";
import { BOARD_PERSONAS } from "./BoardDelivered";
import { BoardPeople } from "./BoardCard";
import { TASKS_HREF } from "./utilityModel";
import { BbCard } from "./cardLook";
import { closedByAgent, filterClosed, splitNeedPersonByDay, splitOpenTasks, taskDetailLine, taskKindIcon, taskOverdue, taskTabFaces, taskTeamName, taskUrgency, taskWho, tasksDoneToday, type ClosedFilter, type TaskFace, type TaskKindIcon, type TaskWho } from "./boardTasksModel";
import "./baseboard-tasks-panel.css";

/** Done shows today's finished tasks (newest first, at most this many) and links to the Tasks page for the rest. */
const DONE_SHOWN = 50;

/** Redesign (owner-approved 2026-12-20, demo "Tasks panel redesign"): a type icon on the left instead of a customer face. */
export const KIND_ICONS: Record<TaskKindIcon, LucideIcon> = {
  call: Phone, refund: Receipt, damage: AlertTriangle, reclean: RotateCcw, bill: CreditCard, team: Users, calendar: CalendarDays, note: FileText,
};

export const aiHandled = (task: CustomerTask) => instinctHandledAt(task) !== null;
const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";

export function taskAge(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

export function displayContact(task: CustomerTask): string {
  if ("email" in task) return task.email.fromEmail;
  const us = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(task.customerPhone ?? "");
  return us ? `(${us[1]}) ${us[2]}-${us[3]}` : task.customerPhone ?? "";
}

function taskChannel(task: CustomerTask): string {
  if ("call" in task) return task.call.provider === "openphone" ? "Phone call" : "AI call";
  return "email" in task ? "Email" : "Text";
}

function ChannelIcon({ task }: { task: CustomerTask }) {
  const Icon = "call" in task ? Phone : "email" in task ? Mail : MessageSquare;
  return <Icon role="img" aria-label={taskChannel(task)} />;
}

export function canOpenText(task: CustomerTask): boolean {
  if ("call" in task) return false;
  return "email" in task ? Boolean(task.email.threadId) : typeof task.sessionId === "number" && Number.isSafeInteger(task.sessionId) && task.sessionId > 0;
}

/** A face on a row: the AI teammate's photo, or the staff member's profile photo (initials without one). */
function WhoFace({ who, photoFor }: { who: TaskFace; photoFor: (name: string) => string | null }) {
  if (who.kind === "ai") {
    const persona = BOARD_PERSONAS[who.face];
    return <span className="bb-tp-aiface" title={`Handled by ${persona.name}`}><img src={persona.photo} alt={persona.name} /><i aria-hidden="true"><Check /></i></span>;
  }
  const photo = photoFor(who.name);
  const label = who.mine ? "You" : who.name;
  return photo ? <img className={who.mine ? "is-mine" : undefined} src={photo} alt="" aria-label={label} title={label} />
    : <span className={`bb-tp-ini${who.mine ? " is-mine" : ""}`} title={label} aria-label={label}>{initialsOf(who.name)}</span>;
}

/** Who has the task, at the right end of its card: their profile photo (or the AI teammate's) and name, with an AI tag when an
 *  AI teammate closed it. Nobody yet: the dashed "not claimed" circle, unless the card has its own Claim button. */
export function TaskClaimer({ task, teams, hideEmpty = false }: { task: CustomerTask; teams: ReadonlyMap<string, string>; hideEmpty?: boolean }) {
  const context = useCustomerTasks();
  const { photoFor } = useContext(BoardPeople);
  const team = taskTeamName(task, teams);
  const handled = aiHandled(task);
  const agentCloser = closedByAgent(task) ? task.completedBy!.name.trim().split(/\s+/)[0]!.toLowerCase() : null;
  const closerFace = agentCloser && agentCloser in BOARD_PERSONAS ? agentCloser as keyof typeof BOARD_PERSONAS : null;
  const who: TaskWho = closerFace ? { kind: "ai", face: closerFace } : taskWho(task, context.callerId, handled, team);
  if (who.kind === "none") return hideEmpty ? null : <span className="bb-tp-unclaimed" title="Not claimed yet" aria-label="Not claimed yet" />;
  const label = who.kind === "ai" ? BOARD_PERSONAS[who.face].name : who.mine ? "You" : who.name.split(/\s+/)[0];
  return <span className="bb-tp-whoname"><WhoFace who={who} photoFor={photoFor} /><span>{label}</span>{agentCloser ? <span className="bb-tp-aitag">AI</span> : null}</span>;
}

function TaskRow({ task, index, teams, now, expanded, onToggle, onPopup }: {
  task: CustomerTask; index: number; teams: ReadonlyMap<string, string>; now: number; expanded: boolean; onToggle: () => void; onPopup: () => void;
}) {
  const context = useCustomerTasks();
  const [error, setError] = useState("");
  const team = taskTeamName(task, teams);
  const handled = aiHandled(task);
  // Closed by an AI teammate (owner-approved 2026-12-23): their photo and an AI tag, like the demo's Closed list.
  const agentCloser = closedByAgent(task) ? task.completedBy!.name.trim().split(/\s+/)[0]!.toLowerCase() : null;
  const closerFace = agentCloser && agentCloser in BOARD_PERSONAS ? agentCloser as keyof typeof BOARD_PERSONAS : null;
  const who: TaskWho = closerFace ? { kind: "ai", face: closerFace } : taskWho(task, context.callerId, handled, team);
  const { urgent, title } = taskUrgency(task.title);
  const contact = displayContact(task);
  // Contact as an icon plus the name; the number or address shows on hover and in the task popup.
  const name = team ?? (task.customerName || contact || ("call" in task && task.call.provider === "openphone" ? "Caller" : "Customer"));
  const KindIcon = KIND_ICONS[taskKindIcon(task, team)];
  const overdue = taskOverdue(task, now);
  const pending = context.pendingIds.has(task.id);
  const mine = who.kind === "person" && who.mine;
  const claim = (expectedOwnerId?: string) => {
    setError("");
    void context.actions.claim(task.id, expectedOwnerId).catch(() => setError("Task update failed. The latest owner and status are being refreshed; retry after reviewing them."));
  };
  // Quick close: unclaimed → claim to you, then close; yours → close; held by LeadFlow AI → take it over, then close.
  // A teammate's task is not closable here (Take over first).
  const look = useTaskPopupLook();
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState("");
  const [closeError, setCloseError] = useState("");
  const ownerId = task.owner?.id;
  const canClose = task.status !== "done" && Boolean(context.callerId)
    && (task.status === "unclaimed" || mine || (handled && task.status === "claimed" && ownerId === LEADFLOW_AI_ACTOR.id));
  const close = async (closeNote: string) => {
    if (task.status === "unclaimed") await context.actions.claim(task.id);
    else if (!mine && ownerId) await context.actions.claim(task.id, ownerId);
    await context.actions.complete(task.id, closeNote);
  };
  const failed = "Task update failed. The latest owner and status are being refreshed; retry after reviewing them.";
  const looksGood = () => { setError(""); void close("").catch(() => setError(failed)); };
  const did = handled ? task.items.map((item) => item.title.trim()).filter(Boolean).join(" ") : "";
  const detail = handled ? "" : taskDetailLine(task, title);
  // Claim right on the row for an unclaimed task (same claim action as the Claim button in the opened row).
  const rowClaim = task.status === "unclaimed" && !handled;
  const takeOver = task.status === "claimed" && !mine && Boolean(task.owner) && !(handled && ownerId === LEADFLOW_AI_ACTOR.id);
  const text = latestTaskText(task);
  const tag = urgent ? <span className="bb-acard-tag is-urgent">Urgent</span> : team ? <span className="bb-acard-tag is-team">Team</span>
    : handled ? <span className="bb-acard-tag is-team">AI handled</span> : <span className="bb-acard-tag">Task</span>;
  const openText = canOpenText(task) && context.onOpenConversation
    ? <button type="button" onClick={() => context.onOpenConversation!(task)}>{"email" in task ? "Open email" : "Open text"}</button> : null;
  // Card look (owner-approved 2026-12-31, demo "full panels"): the same card as the Tasks button's latest 10. Same rules and
  // actions as the row it replaces; a finished task shrinks to a slim green "Done" line with who closed it.
  return (
    <li className={`bb-pcard bb-tp-pcard${handled ? " is-ai" : ""}${overdue ? " is-late" : ""}`}>
      <BbCard tone="task" index={index} open={expanded} onToggle={onToggle} done={task.status === "done"} label={`Task: ${title}`}
        face={<span className={`bb-acard-icon${urgent ? " is-urgent" : ""}`} aria-hidden="true"><KindIcon /></span>}
        name={title} tag={tag}
        when={<span className={overdue ? "is-late" : undefined}>{overdue ? "Overdue · " : ""}{taskAge(task.status === "done" && task.completedAt ? task.completedAt : task.receivedAt, now)}</span>}
        side={<TaskClaimer task={task} teams={teams} hideEmpty={rowClaim} />}
        line={did || detail || null}
        sub={<span className="bb-tp-sub" title={[taskChannel(task), contact].filter(Boolean).join(" · ")}><ChannelIcon task={task} /><span>{name}</span></span>}
        more={<>
          {/* One task per person (owner, 2026-12-19): the person's newest text. */}
          {text ? <p className="bb-acard-quote">{text.length > 400 ? `${text.slice(0, 400).trimEnd()}…` : text}</p> : null}
          <div className="bb-acard-small">
            {openText}
            {canClose || takeOver ? <button type="button" onClick={onPopup}>Open task</button> : null}
          </div>
          {error ? <p className="bb-acard-error" role="alert">{error}</p> : null}
        </>}
        buttons={<>
          {handled && canClose ? <button type="button" className="is-primary" disabled={pending} title="Close this task" onClick={looksGood}>{pending ? <><Loader2 aria-hidden="true" />Closing…</> : "Looks good"}</button> : null}
          {!handled && canClose ? <button type="button" className="is-primary" disabled={pending} title="Confirm this task is complete and close it"
            onClick={() => { setNote(""); setCloseError(""); setConfirming(true); }}>Mark done</button> : null}
          {rowClaim ? <button type="button" disabled={pending || !context.callerId} title="Claim this task" onClick={() => claim()}>{pending ? <><Loader2 aria-hidden="true" />Claiming…</> : "Claim"}</button> : null}
          {!canClose && !takeOver ? <button type="button" onClick={onPopup}>Open task</button> : null}
          {takeOver ? <button type="button" disabled={pending || !context.callerId} title={`Take over from ${task.owner!.name}`} onClick={() => claim(task.owner!.id)}>{pending ? <><Loader2 aria-hidden="true" />Taking over…</> : "Take over"}</button> : null}
        </>} />
      {/* Mark done: only the existing completion confirmation (tick box, optional note), not the whole task. */}
      <Dialog open={confirming} onOpenChange={(open) => { if (!pending) setConfirming(open); }}>
        <DialogContent className="cct-confirm-dialog" {...look}><DialogTitle><AlertTriangle aria-hidden="true" className="cct-confirm-icon" />Confirm task completion</DialogTitle>
          <DialogDescription className="sr-only">Staff confirmation only</DialogDescription>
          <TaskCompletionConfirm task={task} note={note} pending={pending} error={closeError} allowed={canClose}
            onNote={setNote} onCancel={() => setConfirming(false)} onConfirm={() => {
              if (!canClose || pending) return; // the box calls this only once its confirmation is ticked
              setCloseError("");
              void close(note.trim()).then(() => setConfirming(false), () => setCloseError(failed));
            }} />
        </DialogContent>
      </Dialog>
    </li>
  );
}

/** The panel: Tasks title with Refresh and close, Open / Mine / Done today with their counts, then the rows. Open is split
 *  into "Today · needs a person" and "Overdue" (urgent first in each) and "Handled by the AI team" (Maya, Felix or Mabel). */
export function BoardTasksPanel({ onClose, teams }: { onClose: () => void; teams: ReadonlyMap<string, string> }) {
  const context = useCustomerTasks();
  const [view, setView] = useState<CustomerTaskView>("open");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [popupId, setPopupId] = useState<number | null>(null);
  const [closedFilter, setClosedFilter] = useState<ClosedFilter>("all");
  const queues = useMemo(() => customerTaskQueues(context.tasks, context.callerId), [context.tasks, context.callerId]);
  const now = Date.now();
  const popupTask = popupId === null ? null : context.tasks.find((task) => task.id === popupId) ?? null;
  // Escape closes the panel, except while a task popup is open (Escape closes the popup first).
  useEffect(() => {
    if (popupId !== null) return;
    // A popup that just closed on this Escape has already marked it handled (defaultPrevented).
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[role='dialog'][data-state='open']")) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [popupId, onClose]);
  const row = (from = 0) => (task: CustomerTask, at: number) => (
    <TaskRow key={task.id} task={task} index={from + at} teams={teams} now={now} expanded={expandedId === task.id}
      onToggle={() => setExpandedId((current) => current === task.id ? null : task.id)} onPopup={() => setPopupId(task.id)} />
  );
  const split = splitOpenTasks(queues.open, aiHandled);
  const byDay = splitNeedPersonByDay(split.needPerson, now);
  const doneToday = tasksDoneToday(queues.done, now);
  const lists: Record<CustomerTaskView, CustomerTask[]> = { open: queues.open, mine: queues.mine, done: doneToday };
  const closedShown = filterClosed(doneToday, closedFilter);
  const aiFaces = taskTabFaces(split.handledByAi.map((task) => taskWho(task, context.callerId, true, taskTeamName(task, teams))));
  const tabs: Array<{ key: CustomerTaskView; label: string }> = [{ key: "open", label: "Open" }, { key: "mine", label: "Mine" }, { key: "done", label: "Closed today" }];
  const list = lists[view];
  return (
    <aside id="bb-tasks-panel" className="bb-tasks-side" aria-label="Tasks">
      <header className="bb-tp-head">
        <h3>Tasks</h3>
        <button type="button" className="bb-tp-icon" title="Refresh" aria-label="Refresh tasks" onClick={context.refresh}><RefreshCw /></button>
        <button type="button" className="bb-tp-icon" title="Close" aria-label="Close tasks" onClick={onClose}><X /></button>
      </header>
      <div className="bb-tp-seg" role="tablist" aria-label="Task lists">
        {tabs.map((tab) => (
          <button type="button" role="tab" key={tab.key} aria-selected={view === tab.key} onClick={() => { setView(tab.key); setExpandedId(null); }}>
            {tab.label}<span>{lists[tab.key].length}</span>
          </button>
        ))}
      </div>
      <div className="bb-tp-list">
        {context.loading ? <p className="bb-tp-empty">Loading tasks…</p>
          : context.failed && !context.tasks.length ? <p className="bb-tp-empty">Tasks could not be loaded. <button type="button" className="bb-tp-link" onClick={context.refresh}>Try again</button></p>
          : !list.length ? <p className="bb-tp-empty">{view === "open" ? "No open tasks." : view === "mine" ? "You have no claimed tasks." : <>Nothing closed today yet. <a href={TASKS_HREF}>See all on the Tasks page</a></>}</p>
          : view === "open" ? (
            <>
              {byDay.today.length ? <>
                <div className="bb-tp-grp">Today · needs a person <span>{byDay.today.length}</span></div>
                <ul>{byDay.today.map(row())}</ul>
              </> : null}
              {byDay.overdue.length ? <>
                <div className="bb-tp-grp is-late"><i className="bb-tp-dot" aria-hidden="true" />Overdue <span>{byDay.overdue.length}</span></div>
                <ul>{byDay.overdue.map(row(byDay.today.length))}</ul>
              </> : null}
              {split.handledByAi.length ? <>
                <div className="bb-tp-grp is-ai">
                  <span className="bb-tp-grpfaces" aria-hidden="true">{aiFaces.map((who) => who.kind === "ai" ? <img key={who.face} src={BOARD_PERSONAS[who.face].photo} alt="" /> : null)}</span>
                  Handled by the AI team <span>{split.handledByAi.length}</span>
                </div>
                <ul>{split.handledByAi.map(row(byDay.today.length + byDay.overdue.length))}</ul>
              </> : null}
            </>
          ) : (
            <>
              {view === "done" ? <div className="bb-tp-chips" role="group" aria-label="Closed by">
                {([["all", "Everyone"], ["ai", "AI team"], ["people", "People"]] as const).map(([key, label]) =>
                  <button type="button" key={key} aria-pressed={closedFilter === key} onClick={() => { setClosedFilter(key); setExpandedId(null); }}>{label}</button>)}
              </div> : null}
              {view === "done" && !closedShown.length ? <p className="bb-tp-empty">{closedFilter === "ai" ? "The AI team hasn't closed anything today." : "Nobody has closed anything today."}</p> : null}
              <ul>{(view === "done" ? closedShown.slice(0, DONE_SHOWN) : list).map(row())}</ul>
              {view === "done" ? <p className="bb-tp-more">{closedShown.length > DONE_SHOWN ? `Showing the newest ${DONE_SHOWN} from today. ` : "Showing today’s. "}<a href={TASKS_HREF}>See all on the Tasks page</a></p> : null}
            </>
          )}
      </div>
      {popupTask ? <CustomerTaskPopup task={popupTask} open onOpenChange={(open) => { if (!open) setPopupId(null); }} /> : null}
    </aside>
  );
}
