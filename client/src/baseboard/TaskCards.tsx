// The top bar's Tasks button (owner-approved 2026-12-31, "Build the card look"): the latest 10 open tasks slide in as
// cards in the arrival column, the same card as texts and leads. Every button is the tasks panel's own action:
// - Claim: the same claim action.
// - Mark done: the same completion confirmation box (tick box, optional note); an unclaimed task is claimed to you first.
// - Looks good: closes a task the AI team already handled, in one click (same as the panel).
// - Open text / Open task: the same conversation opener and task popup.
// A task finished while the list is open shrinks to a slim green "Done" line; it never disappears ("cards should never
// disappear completely"). "All tasks" opens the tasks panel as before.
import React, { useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { latestTaskText, type CustomerTask } from "@shared/claudeCustomerTasks";
import {
  ClaudeCustomerTasksProvider, CustomerTaskPopup, TaskCompletionConfirm, useCustomerTasks, useOptionalCustomerTasks,
} from "@/components/ClaudeCustomerTasks";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useTaskPopupLook } from "@/components/taskPopupLook";
import { LEADFLOW_AI_ACTOR } from "@shared/claudeBookingActions";
import { KIND_ICONS, TaskClaimer, aiHandled, canOpenText, displayContact, taskAge } from "./BoardTasksPanel";
import { taskCardsShown, taskDetailLine, taskKindIcon, taskOverdue, taskTeamName, taskUrgency } from "./boardTasksModel";
import { BbCard, CardList, LATEST_CARDS, LIST_LEAVE_MS, cardListLabel, usePresence } from "./cardLook";

const NO_TEAMS: ReadonlyMap<string, string> = new Map();
const FAILED = "Task update failed. The latest owner and status are being refreshed; retry after reviewing them.";

function TaskCard({ task, index, open, onToggle, onPopup, onLeave, teams }: {
  task: CustomerTask; index: number; open: boolean; onToggle: () => void; onPopup: () => void; onLeave: () => void; teams: ReadonlyMap<string, string>;
}) {
  const context = useCustomerTasks();
  const look = useTaskPopupLook();
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState("");
  const [closeError, setCloseError] = useState("");
  const now = Date.now();
  const team = taskTeamName(task, teams);
  const handled = aiHandled(task);
  const { urgent, title } = taskUrgency(task.title);
  const contact = displayContact(task);
  const name = team ?? (task.customerName || contact || ("call" in task && task.call.provider === "openphone" ? "Caller" : "Customer"));
  const KindIcon = KIND_ICONS[taskKindIcon(task, team)];
  const overdue = taskOverdue(task, now);
  const pending = context.pendingIds.has(task.id);
  const ownerId = task.owner?.id;
  const mine = Boolean(context.callerId) && ownerId === context.callerId;
  // Same rules as the tasks panel's quick close.
  const canClose = task.status !== "done" && Boolean(context.callerId)
    && (task.status === "unclaimed" || mine || (handled && task.status === "claimed" && ownerId === LEADFLOW_AI_ACTOR.id));
  const close = async (closeNote: string) => {
    if (task.status === "unclaimed") await context.actions.claim(task.id);
    else if (!mine && ownerId) await context.actions.claim(task.id, ownerId);
    await context.actions.complete(task.id, closeNote);
  };
  const claim = (expectedOwnerId?: string) => {
    setError("");
    void context.actions.claim(task.id, expectedOwnerId).catch(() => setError(FAILED));
  };
  const detail = handled ? task.items.map((item) => item.title.trim()).filter(Boolean).join(" ") : taskDetailLine(task, title);
  const text = latestTaskText(task);
  const takeOver = task.status === "claimed" && !mine && task.owner && !(handled && ownerId === LEADFLOW_AI_ACTOR.id);
  const tag = urgent ? <span className="bb-acard-tag is-urgent">Urgent</span> : team ? <span className="bb-acard-tag is-team">Team</span> : <span className="bb-acard-tag">Task</span>;
  return (
    <>
      <BbCard tone="task" index={index} open={open} onToggle={onToggle} done={task.status === "done"} label={`Task: ${title}`}
        face={<span className={`bb-acard-icon${urgent ? " is-urgent" : ""}`} aria-hidden="true"><KindIcon /></span>}
        name={title} tag={tag}
        when={<span className={overdue ? "is-late" : undefined}>{overdue ? "Overdue · " : ""}{taskAge(task.receivedAt, now)}</span>}
        side={<TaskClaimer task={task} teams={teams} hideEmpty={task.status === "unclaimed" && !handled} />}
        line={[name, detail].filter(Boolean).join(" · ")}
        more={<>
          {text ? <p className="bb-acard-quote">{text.length > 400 ? `${text.slice(0, 400).trimEnd()}…` : text}</p> : null}
          <div className="bb-acard-small">
            {takeOver ? <button type="button" disabled={pending || !context.callerId} title={`Take over from ${task.owner!.name}`} onClick={() => claim(task.owner!.id)}>Take over</button> : null}
            {canOpenText(task) && context.onOpenConversation ? <button type="button" onClick={() => { context.onOpenConversation!(task); onLeave(); }}>{"email" in task ? "Open email" : "Open text"}</button> : null}
            {canClose || task.status === "unclaimed" ? <button type="button" onClick={onPopup}>Open task</button> : null}
          </div>
          {error ? <p className="bb-acard-error" role="alert">{error}</p> : null}
        </>}
        buttons={<>
          {handled && canClose ? <button type="button" className="is-primary" disabled={pending} title="Close this task" onClick={() => { setError(""); void close("").catch(() => setError(FAILED)); }}>{pending ? <><Loader2 aria-hidden="true" />Closing…</> : "Looks good"}</button> : null}
          {!handled && canClose ? <button type="button" className="is-primary" disabled={pending} title="Confirm this task is complete and close it"
            onClick={() => { setNote(""); setCloseError(""); setConfirming(true); }}>Mark done</button> : null}
          {task.status === "unclaimed" && !handled ? <button type="button" disabled={pending || !context.callerId} title="Claim this task" onClick={() => claim()}>{pending ? "Claiming…" : "Claim"}</button> : null}
          {!canClose && task.status !== "unclaimed" ? <button type="button" onClick={onPopup}>Open task</button> : null}
        </>} />
      {/* Mark done: only the existing completion confirmation (tick box, optional note), as in the tasks panel. */}
      <Dialog open={confirming} onOpenChange={(value) => { if (!pending) setConfirming(value); }}>
        <DialogContent className="cct-confirm-dialog" {...look}><DialogTitle><AlertTriangle aria-hidden="true" className="cct-confirm-icon" />Confirm task completion</DialogTitle>
          <DialogDescription className="sr-only">Staff confirmation only</DialogDescription>
          <TaskCompletionConfirm task={task} note={note} pending={pending} error={closeError} allowed={canClose}
            onNote={setNote} onCancel={() => setConfirming(false)} onConfirm={() => {
              if (!canClose || pending) return; // the box calls this only once its confirmation is ticked
              setCloseError("");
              void close(note.trim()).then(() => setConfirming(false), () => setCloseError(FAILED));
            }} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function TaskCardsInner({ open, onClose, onOpenAll, teams }: { open: boolean; onClose: () => void; onOpenAll: () => void; teams: ReadonlyMap<string, string> }) {
  const context = useCustomerTasks();
  const [openId, setOpenId] = useState<number | null>(null);
  const [popupId, setPopupId] = useState<number | null>(null);
  const seen = useRef(new Set<number>());
  const shown = taskCardsShown(context.tasks, seen.current, LATEST_CARDS);
  for (const task of shown) seen.current.add(task.id);
  const popupTask = popupId === null ? null : context.tasks.find((task) => task.id === popupId) ?? null;
  const openCount = shown.filter((task) => task.status !== "done").length;
  return (
    <>
      <CardList open={open} label={cardListLabel("tasks", openCount)} onClose={onClose}
        extra={<button type="button" onClick={onOpenAll}>All tasks</button>}>
        {shown.map((task, index) => (
          <TaskCard key={task.id} task={task} index={index} teams={teams} open={openId === task.id}
            onToggle={() => setOpenId((current) => current === task.id ? null : task.id)} onPopup={() => setPopupId(task.id)} onLeave={onClose} />
        ))}
        {!shown.length ? <p className="bb-clist-empty">{context.loading ? "Loading tasks…" : context.failed ? "Tasks could not be loaded." : "No open tasks."}</p> : null}
      </CardList>
      {popupTask ? <CustomerTaskPopup task={popupTask} open onOpenChange={(value) => { if (!value) setPopupId(null); }} /> : null}
    </>
  );
}

/** Uses the page's task list where there is one (the boards); elsewhere it loads the same list while it is open. */
export function TaskCardList({ open, onClose, onOpenAll, onOpenConversation, teams = NO_TEAMS }: {
  open: boolean; onClose: () => void; onOpenAll: () => void; onOpenConversation: (task: CustomerTask) => void; teams?: ReadonlyMap<string, string>;
}) {
  const pageTasks = useOptionalCustomerTasks();
  const { shown } = usePresence(open, LIST_LEAVE_MS);
  if (!shown) return null;
  const inner = <TaskCardsInner open={open} onClose={onClose} onOpenAll={onOpenAll} teams={teams} />;
  return pageTasks ? inner : <ClaudeCustomerTasksProvider callerId="" onOpenConversation={onOpenConversation}>{inner}</ClaudeCustomerTasksProvider>;
}
