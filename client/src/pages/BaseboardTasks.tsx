// Baseboard Tasks page (owner, 2026-12-18: "the task button with 13 goes to tasks ... follow the prototype").
// The prototype's Tasks / Approvals page filled with LeadFlow's real customer tasks: the same list Command Chat's
// Tasks tab shows (claudeCustomerTasks.list), the same task popup with Claim / Take over / Mark done, the same booking
// change approval panel and the same Refresh. Nothing new is written: every action is the existing task action.
import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { ClaudeCustomerTasksProvider, CustomerTaskPopup, customerTaskIsMine, useCustomerTasks } from "@/components/ClaudeCustomerTasks";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { COMMAND_CHAT_HREF } from "@/baseboard/shellModel";
import {
  BOARD_ROOM, TASK_CHANNEL_LABEL, TASK_FILTERS, TASK_STATUS_LABEL, customerHref, displayPhone, easternDay,
  initialsOf, matchesTaskFilter, shortWhen, taskChannel, taskRowStatus, taskStats, type TaskChannel, type TaskFilter, type TaskRowStatus,
} from "@/baseboard/utilityModel";
import "@/baseboard/baseboard-pages.css";

type Row = { task: CustomerTask; status: TaskRowStatus; channel: TaskChannel; name: string };

/** "Open full conversation" from a task: texts open the customer's page on its Communication tab; emails open Emails. */
function openTaskConversation(task: CustomerTask) {
  if ("call" in task) return;
  if ("email" in task) { window.location.href = "/admin/emails-board"; return; }
  if (task.customerPhone) window.location.href = customerHref(task.customerPhone, task.customerName || "Customer", "messages");
}

function TaskRowButton({ row, onOpen }: { row: Row; onOpen: () => void }) {
  const { task } = row;
  const contact = "email" in task ? task.email.fromEmail : displayPhone(task.customerPhone);
  const who = task.status === "done" ? `Done by ${task.completedBy?.name || "Staff"}` : task.owner ? `Claimed by ${task.owner.name}` : "Unclaimed";
  return (
    <button type="button" className="bb-taskrow" onClick={onOpen} aria-label={`Open task: ${task.title}`}>
      <span className="bb-taskavatar" aria-hidden="true">{initialsOf(row.name)}</span>
      <span className="bb-taskcopy">
        <strong>{task.title}</strong>
        <span>{row.name} · {TASK_CHANNEL_LABEL[row.channel]}{contact ? ` · ${contact}` : ""}</span>
        <small>{who} · {shortWhen(task.receivedAt)} · {BOARD_ROOM}</small>
      </span>
      <span className={`bb-taskstatus is-${row.status}`}>{TASK_STATUS_LABEL[row.status]}</span>
      <span className="bb-taskchev" aria-hidden="true">⌄</span>
    </button>
  );
}

function ApprovalCard({ row, onOpen }: { row: Row; onOpen: () => void }) {
  const { task } = row;
  const contact = "email" in task ? task.email.fromEmail : displayPhone(task.customerPhone);
  return (
    <article className="bb-approval">
      <header className="bb-approval-who"><span className="bb-taskavatar" aria-hidden="true">{initialsOf(row.name)}</span><strong>{row.name}</strong><small>{BOARD_ROOM} · {shortWhen(task.receivedAt)}</small></header>
      <div className="bb-approvalcard">
        <h3>{task.title}</h3>
        <p className="bb-approval-to"><span>To</span>{row.name}{contact ? ` · ${contact}` : ""}</p>
        {task.sourceText?.trim() ? <blockquote>“{task.sourceText.trim()}”</blockquote> : null}
        <div className="bb-approval-actions">
          {"call" in task || "email" in task ? null : <button type="button" className="bb-btn bb-btn-sm" onClick={() => openTaskConversation(task)}>Open conversation</button>}
          <button type="button" className="bb-btn bb-btn-sm bb-btn-primary" onClick={onOpen}>Review &amp; approve</button>
        </div>
      </div>
    </article>
  );
}

function TasksBody() {
  const context = useCustomerTasks();
  const versions = trpc.claudeCustomerTasks.bookingActionVersions.useQuery(undefined, { staleTime: 30_000, refetchOnWindowFocus: false, retry: false });
  const [view, setView] = useState<"tasks" | "approvals">("tasks");
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [day, setDay] = useState("");
  const [channel, setChannel] = useState<TaskChannel | "all">("all");
  const [mineOnly, setMineOnly] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);

  const rows = useMemo<Row[]>(() => {
    const withChange = new Set(Object.keys(versions.data ?? {}));
    return [...context.tasks]
      .sort((a, b) => b.receivedAt - a.receivedAt || b.id - a.id)
      .map((task) => ({ task, status: taskRowStatus(task, "call" in task || "email" in task ? false : withChange.has(String(task.id))), channel: taskChannel(task),
        name: task.customerName || ("call" in task && task.call.provider === "openphone" ? "Caller" : "Customer") }));
  }, [context.tasks, versions.data]);
  const scoped = rows.filter((row) => (!day || easternDay(row.task.receivedAt) === day) && (channel === "all" || row.channel === channel)
    && (!mineOnly || customerTaskIsMine(row.task, context.callerId)));
  const stats = taskStats(scoped.map((row) => row.status));
  const shown = scoped.filter((row) => matchesTaskFilter(row.status, filter));
  const approvals = rows.filter((row) => row.status === "approval");
  const opened = openId === null ? null : context.tasks.find((task) => task.id === openId) ?? null;

  return (
    <div className="bb-taskpage">
      <div className="bb-taskhead">
        <div>
          <h1 className="bb-taskh1">Tasks</h1>
          <nav className="bb-tasktabs" aria-label="Tasks or approvals">
            <button type="button" className={view === "tasks" ? "is-on" : ""} aria-pressed={view === "tasks"} onClick={() => setView("tasks")}>Tasks</button>
            <button type="button" className={view === "approvals" ? "is-on" : ""} aria-pressed={view === "approvals"} onClick={() => setView("approvals")}>Approvals · {approvals.length}</button>
          </nav>
        </div>
        {view === "tasks" ? (
          <div className="bb-taskpickers">
            <input type="date" aria-label="Task date" value={day} onChange={(event) => setDay(event.target.value)} />
            {day ? <button type="button" className="bb-btn bb-btn-sm" onClick={() => setDay("")}>All dates</button> : null}
            <select aria-label="Filter by type" value={channel} onChange={(event) => setChannel(event.target.value as TaskChannel | "all")}>
              <option value="all">All types</option>
              {(Object.keys(TASK_CHANNEL_LABEL) as TaskChannel[]).map((key) => <option key={key} value={key}>{TASK_CHANNEL_LABEL[key]}</option>)}
            </select>
            <button type="button" className="bb-btn bb-btn-sm" title="Refresh tasks" aria-label="Refresh tasks" onClick={context.refresh}>↻</button>
          </div>
        ) : null}
      </div>

      {context.failed ? <p className="bb-taskfeedback" role="alert">Tasks could not be refreshed. <button type="button" className="bb-btn bb-btn-sm" onClick={context.refresh}>Retry</button></p> : null}

      {view === "tasks" ? <>
        <div className="bb-taskstats">
          <div><strong>{stats.total}</strong><span>Total tasks</span></div>
          <div><strong>{stats.completed}</strong><span>Completed</span></div>
          <div><strong>{stats.toConfirm}</strong><span>To confirm</span></div>
          <div><strong>{stats.attention}</strong><span>Needs attention</span></div>
        </div>
        <div className="bb-taskfilters" role="group" aria-label="Show">
          {TASK_FILTERS.map((item) => <button type="button" key={item.key} className={filter === item.key ? "is-on" : ""} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>{item.label}</button>)}
          <label className="bb-taskmine"><input type="checkbox" checked={mineOnly} onChange={(event) => setMineOnly(event.target.checked)} />Only mine</label>
        </div>
        {context.loading ? <p className="bb-taskempty">Loading tasks…</p>
          : shown.length ? <div className="bb-tasklist">{shown.map((row) => <TaskRowButton key={row.task.id} row={row} onOpen={() => setOpenId(row.task.id)} />)}</div>
          : <p className="bb-taskempty">{filter === "all" && !day && channel === "all" && !mineOnly ? "No tasks yet." : "No tasks match these filters."}</p>}
      </> : <>
        <p className="bb-taskintro">Booking changes your AI team prepared. Open one to approve, edit or dismiss it.</p>
        {approvals.length ? approvals.map((row) => <ApprovalCard key={row.task.id} row={row} onOpen={() => setOpenId(row.task.id)} />)
          : <p className="bb-taskempty">{context.loading ? "Loading approvals…" : "Nothing waiting for approval."}</p>}
      </>}

      {opened ? <CustomerTaskPopup task={opened} open onOpenChange={(open) => { if (!open) setOpenId(null); }} /> : null}
    </div>
  );
}

export default function BaseboardTasks() {
  const me = trpc.agents.me.useQuery(undefined, { retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const agent = me.data as { id: number; name: string } | null | undefined;
  return (
    <BbShell active="tasks">
      {me.isLoading ? <p className="bb-taskempty">Loading…</p>
        : !agent ? <p className="bb-taskempty">Please sign in on <a href={COMMAND_CHAT_HREF}>Command Chat</a> to see tasks.</p>
        : <ClaudeCustomerTasksProvider callerId={String(agent.id)} onOpenConversation={openTaskConversation}><TasksBody /></ClaudeCustomerTasksProvider>}
    </BbShell>
  );
}
