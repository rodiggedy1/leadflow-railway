// Tasks panel beside Command Chat (owner-approved 2026-12-19, demo "Tasks side panel", edge tab style #2): the green
// edge tab on the right of the board and the panel it slides open. The tasks, their Open / Mine / Done lists and every
// action are the existing Command Chat task queue: Claim and Take over call the same claim action, Open text the same
// conversation opener, and Mark done / Looks good / approvals open the existing task popup with its confirmation.
import { useContext, useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, Loader2, RefreshCw, SquareCheckBig, X } from "lucide-react";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { CustomerTaskPopup, customerTaskQueues, useCustomerTasks, type CustomerTaskView } from "@/components/ClaudeCustomerTasks";
import { instinctHandledAt } from "@/components/InstinctCompletion";
import { BOARD_PERSONAS } from "./BoardDelivered";
import { BoardPeople } from "./BoardCard";
import { customerPortraitFor } from "./inboxModel";
import { TASKS_HREF } from "./utilityModel";
import { splitOpenTasks, taskTabFaces, taskTabSummary, taskTeamName, taskUrgency, taskWho, type TaskFace } from "./boardTasksModel";
import "./baseboard-tasks-panel.css";

/** Done can hold thousands of tasks; the panel shows the newest and links to the Tasks page for the rest. */
const DONE_SHOWN = 50;

const aiHandled = (task: CustomerTask) => instinctHandledAt(task) !== null;
const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";

function taskAge(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

function displayContact(task: CustomerTask): string {
  if ("email" in task) return task.email.fromEmail;
  const us = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(task.customerPhone ?? "");
  return us ? `(${us[1]}) ${us[2]}-${us[3]}` : task.customerPhone ?? "";
}

function taskChannel(task: CustomerTask): string {
  if ("call" in task) return task.call.provider === "openphone" ? "Phone call" : "AI call";
  return "email" in task ? "Email" : "Text";
}

function canOpenText(task: CustomerTask): boolean {
  if ("call" in task) return false;
  return "email" in task ? Boolean(task.email.threadId) : typeof task.sessionId === "number" && Number.isSafeInteger(task.sessionId) && task.sessionId > 0;
}

/** A face for the edge tab or a row: the AI teammate's photo, or the staff member's profile photo (initials without one). */
function WhoFace({ who, photoFor, size }: { who: TaskFace; photoFor: (name: string) => string | null; size: "tab" | "row" }) {
  if (who.kind === "ai") {
    const persona = BOARD_PERSONAS[who.face];
    return size === "tab" ? <img src={persona.photo} alt={persona.name} title={`${persona.name} handled a task`} />
      : <span className="bb-tp-aiface" title={`Handled by ${persona.name}`}><img src={persona.photo} alt={persona.name} /><i aria-hidden="true"><Check /></i></span>;
  }
  const photo = photoFor(who.name);
  const label = who.mine ? "You" : who.name;
  return photo ? <img className={who.mine ? "is-mine" : undefined} src={photo} alt="" aria-label={label} title={size === "tab" ? `${who.name} is on a task` : label} />
    : <span className={`bb-tp-ini${who.mine ? " is-mine" : ""}`} title={label} aria-label={label}>{initialsOf(who.name)}</span>;
}

/** The green tab on the board's right edge (demo style #2): count, "Tasks" in stacked letters, up to three faces of who
 *  is working on tasks, a pulsing dot when something is urgent, and a hover card with the numbers. */
export function BoardTasksTab({ open, onToggle, teams }: { open: boolean; onToggle: () => void; teams: ReadonlyMap<string, string> }) {
  const context = useCustomerTasks();
  const { photoFor } = useContext(BoardPeople);
  const queues = useMemo(() => customerTaskQueues(context.tasks, context.callerId), [context.tasks, context.callerId]);
  const summary = taskTabSummary(queues.open, queues.mine, aiHandled);
  const faces = taskTabFaces(queues.open.map((task) => taskWho(task, context.callerId, aiHandled(task), taskTeamName(task, teams))));
  return (
    <button type="button" className={`bb-tp-edge${open ? " is-open" : ""}`} aria-expanded={open} aria-controls="bb-tasks-panel"
      aria-label={`${open ? "Close" : "Open"} tasks${summary.open ? `, ${summary.open} open` : ""}${summary.urgent ? `, ${summary.urgent} urgent` : ""}`} onClick={onToggle}>
      {summary.urgent ? <span className="bb-tp-pulse" aria-hidden="true" /> : null}
      <SquareCheckBig className="bb-tp-edge-icon" aria-hidden="true" />
      {summary.open ? <b>{summary.open > 99 ? "99+" : summary.open}</b> : null}
      <span className="bb-tp-word" aria-hidden="true">Tasks</span>
      {faces.length ? <span className="bb-tp-stack" aria-hidden="true">{faces.map((who) => (
        <WhoFace key={who.kind === "ai" ? `ai-${who.face}` : `p-${who.id}`} who={who} photoFor={photoFor} size="tab" />
      ))}</span> : null}
      <ChevronLeft className="bb-tp-chev" aria-hidden="true" />
      <span className="bb-tp-peek" aria-hidden="true">
        <strong>Tasks</strong>
        <span className="is-urgent">Urgent<em>{summary.urgent}</em></span>
        <span>Needs a person<em>{summary.needPerson}</em></span>
        <span>Yours<em>{summary.mine}</em></span>
        <span className="is-ai">Handled by AI<em>{summary.handledByAi}</em></span>
      </span>
    </button>
  );
}

function TaskRow({ task, teams, now, expanded, onToggle, onPopup }: {
  task: CustomerTask; teams: ReadonlyMap<string, string>; now: number; expanded: boolean; onToggle: () => void; onPopup: () => void;
}) {
  const context = useCustomerTasks();
  const { photoFor } = useContext(BoardPeople);
  const [error, setError] = useState("");
  const team = taskTeamName(task, teams);
  const handled = aiHandled(task);
  const who = taskWho(task, context.callerId, handled, team);
  const { urgent, title } = taskUrgency(task.title);
  const name = team ?? (task.customerName || ("call" in task && task.call.provider === "openphone" ? "Caller" : "Customer"));
  const contact = displayContact(task);
  const pending = context.pendingIds.has(task.id);
  const mine = who.kind === "person" && who.mine;
  const claim = (expectedOwnerId?: string) => {
    setError("");
    void context.actions.claim(task.id, expectedOwnerId).catch(() => setError("Task update failed. The latest owner and status are being refreshed; retry after reviewing them."));
  };
  const did = handled ? task.items.map((item) => item.title.trim()).filter(Boolean).join(" ") : "";
  return (
    <li className={`bb-tp-item${handled ? " is-ai" : ""}${expanded ? " is-open" : ""}`}>
      <button type="button" className="bb-tp-row" aria-expanded={expanded} onClick={onToggle}>
        <span className="bb-tp-pic"><img src={customerPortraitFor(name || contact || String(task.id))} alt="" /></span>
        <span className="bb-tp-copy">
          <span className="bb-tp-title">{urgent ? <span className="bb-tp-urgent">Urgent</span> : null}{title}{team ? <span className="bb-tp-team">Team</span> : null}</span>
          <span className="bb-tp-sub">{[name, taskChannel(task), contact].filter(Boolean).join(" · ")}</span>
          {did ? <span className="bb-tp-what">{did}</span> : null}
        </span>
        <span className="bb-tp-who">
          {who.kind === "none" ? <span className="bb-tp-unclaimed" title="Not claimed yet" aria-label="Not claimed yet" /> : <WhoFace who={who} photoFor={photoFor} size="row" />}
          <small>{task.status === "done" ? "Done" : who.kind === "ai" ? BOARD_PERSONAS[who.face].name : mine ? "You" : who.kind === "person" ? who.name.split(/\s+/)[0] : ""}{" · "}{taskAge(task.status === "done" && task.completedAt ? task.completedAt : task.receivedAt, now)}</small>
        </span>
      </button>
      {expanded ? (
        <div className="bb-tp-detail">
          <blockquote>{task.sourceText.length > 400 ? `${task.sourceText.slice(0, 400).trimEnd()}…` : task.sourceText}</blockquote>
          <div className="bb-tp-acts">
            {task.status === "unclaimed" && !handled ? <button type="button" className="is-primary" disabled={pending || !context.callerId} onClick={() => claim()}>{pending ? <><Loader2 aria-hidden="true" />Claiming…</> : "Claim"}</button> : null}
            {task.status === "claimed" && !mine && task.owner && !handled ? <button type="button" className="is-primary" disabled={pending || !context.callerId} title={`Take over from ${task.owner.name}`} onClick={() => claim(task.owner!.id)}>{pending ? <><Loader2 aria-hidden="true" />Taking over…</> : "Take over"}</button> : null}
            {handled && task.status !== "done" ? <button type="button" className="is-primary" onClick={onPopup}>Looks good</button> : null}
            {mine && task.status === "claimed" && !handled ? <button type="button" className="is-primary" onClick={onPopup}>Mark done</button> : null}
            {canOpenText(task) && context.onOpenConversation ? <button type="button" onClick={() => context.onOpenConversation!(task)}>{"email" in task ? "Open email" : "Open text"}</button> : null}
            <button type="button" onClick={onPopup}>Open task</button>
          </div>
          {error ? <p className="bb-tp-error" role="alert">{error}</p> : null}
        </div>
      ) : null}
    </li>
  );
}

/** The panel: Tasks title with Refresh and close, Open / Mine / Done with their counts, then the rows. Open is split into
 *  "Needs a person" (urgent first) and "Handled by the AI team" (green, with Maya, Felix or Mabel). */
export function BoardTasksPanel({ onClose, teams }: { onClose: () => void; teams: ReadonlyMap<string, string> }) {
  const context = useCustomerTasks();
  const [view, setView] = useState<CustomerTaskView>("open");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [popupId, setPopupId] = useState<number | null>(null);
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
  const row = (task: CustomerTask) => (
    <TaskRow key={task.id} task={task} teams={teams} now={now} expanded={expandedId === task.id}
      onToggle={() => setExpandedId((current) => current === task.id ? null : task.id)} onPopup={() => setPopupId(task.id)} />
  );
  const split = splitOpenTasks(queues.open, aiHandled);
  const aiFaces = taskTabFaces(split.handledByAi.map((task) => taskWho(task, context.callerId, true, taskTeamName(task, teams))));
  const tabs: Array<{ key: CustomerTaskView; label: string }> = [{ key: "open", label: "Open" }, { key: "mine", label: "Mine" }, { key: "done", label: "Done" }];
  const list = queues[view];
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
            {tab.label}<span>{queues[tab.key].length}</span>
          </button>
        ))}
      </div>
      <div className="bb-tp-list">
        {context.loading ? <p className="bb-tp-empty">Loading tasks…</p>
          : context.failed && !context.tasks.length ? <p className="bb-tp-empty">Tasks could not be loaded. <button type="button" className="bb-tp-link" onClick={context.refresh}>Try again</button></p>
          : !list.length ? <p className="bb-tp-empty">{view === "open" ? "No open tasks." : view === "mine" ? "You have no claimed tasks." : "No finished tasks yet."}</p>
          : view === "open" ? (
            <>
              {split.needPerson.length ? <>
                <div className="bb-tp-grp">Needs a person <span>{split.needPerson.length}</span></div>
                <ul>{split.needPerson.map(row)}</ul>
              </> : null}
              {split.handledByAi.length ? <>
                <div className="bb-tp-grp is-ai">
                  <span className="bb-tp-grpfaces" aria-hidden="true">{aiFaces.map((who) => who.kind === "ai" ? <img key={who.face} src={BOARD_PERSONAS[who.face].photo} alt="" /> : null)}</span>
                  Handled by the AI team <span>{split.handledByAi.length}</span>
                </div>
                <ul>{split.handledByAi.map(row)}</ul>
              </> : null}
            </>
          ) : (
            <>
              <ul>{(view === "done" ? list.slice(0, DONE_SHOWN) : list).map(row)}</ul>
              {view === "done" && list.length > DONE_SHOWN ? <p className="bb-tp-more">Showing the newest {DONE_SHOWN}. <a href={TASKS_HREF}>See all on the Tasks page</a></p> : null}
            </>
          )}
      </div>
      {popupTask ? <CustomerTaskPopup task={popupTask} open onOpenChange={(open) => { if (!open) setPopupId(null); }} /> : null}
    </aside>
  );
}
