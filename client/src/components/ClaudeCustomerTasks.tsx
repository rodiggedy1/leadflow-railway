import React, { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { taskIntro } from "@/baseboard/taskIntro";
import { handledWorkLine } from "@/baseboard/boardHandled";
import { BOOKING_LINK_TITLE, bookingLinkVia } from "@/baseboard/cardContext";
import { boardTeam } from "@/baseboard/boardRoom";
import { CurrentBoard, boardLead } from "@/baseboard/boardLead";
import DOMPurify from "dompurify";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronUp, ClipboardList, Clock3, History, Info, Loader2, Mail, MessageCircle, MessageSquare, Phone, RefreshCw } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { proxyRecordingUrl } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CLAUDE_CUSTOMER_TASK_ACTION, changeFlagOf, latestTaskText, taskLaterMessages, type ChangeFlagDecision, type CustomerTask } from "@shared/claudeCustomerTasks";
import { agentRequest } from "@shared/agentRequest";
import "./claude-customer-tasks.css";
import "./task-popup-light.css";
import { useTaskPopupLook } from "./taskPopupLook";
import { BOARD_PERSONAS, BoardDelivered, feedTime } from "@/baseboard/BoardDelivered";
import { PopupSendButtons, popupSendLabel, popupSendNote, useCardSends } from "@/baseboard/CardSends";
import { FollowThroughCards, FollowThroughLine } from "@/baseboard/followThroughLine";
import { ClosedBy, DoneCard } from "@/baseboard/DoneReceipt";
import { taskReceipt } from "@/baseboard/doneReceiptModel";
import { CardFold } from "@/baseboard/CardFold";
import { BoardCard, CardButton, CardLink, CardPanel, CardRows, DoneLine, GmailIcon, HasIt, TextBubbleIcon, NoLineYet } from "@/baseboard/BoardCard";
import { BoardBookingChange, BoardChangePart, bookingChangeStrip } from "@/baseboard/BoardBookingChange";
import { ChangeStrip } from "@/baseboard/ChangeCard";
import { ChangePartPanels, ClaudeBookingChangePanel, InstinctCompactCard, ManualBookingNotice, bookingChangeHistory, bookingChangeStatus, instinctOutcome, manualBookingStatus, useBookingChange, useChangeParts, useManualBookingChange } from "./ClaudeBookingChangePanel";
import { InstinctStepsList, InstinctWorkCard, SlimDoneCard, instinctHandledAt, instinctSlim } from "./InstinctCompletion";
import { FlagAnswers, OpenFlag } from "./ChangeFlagSteps";
import { OwnActions, PopupCallout, PopupFooterSlot, PopupMessage, PopupRequest } from "./TaskPopupLayout";

export type CustomerTaskView = "open" | "mine" | "done";
export type CustomerTaskActions = {
  claim: (id: number, expectedOwnerId?: string) => Promise<void>;
  completeItem: (id: number, itemId: string) => Promise<void>;
  /** One tap on a fee, money or schedule-conflict step (owner-approved 2026-12-30). Never charges anything. */
  answerFlag: (id: number, itemId: string, decision: ChangeFlagDecision) => Promise<void>;
  complete: (id: number, note: string) => Promise<void>;
};
type TaskContextValue = {
  callerId: string;
  tasks: CustomerTask[];
  loading: boolean;
  failed: boolean;
  transientFailure: boolean;
  pendingIds: ReadonlySet<number>;
  actions: CustomerTaskActions;
  onOpenConversation?: (task: CustomerTask) => void;
  refresh: () => void;
};
const TaskContext = createContext<TaskContextValue | null>(null);

export function customerTaskIdFromMessage(message: { quickAction: string | null; metadata: string | null }): number | null {
  if (message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) return null;
  try {
    const value: unknown = JSON.parse(message.metadata ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const id = (value as { taskId?: unknown }).taskId;
    return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch { return null; }
}

export function customerTaskIsMine(task: CustomerTask, callerId: string): boolean {
  return Boolean(callerId) && task.owner?.id === callerId;
}

export function customerTaskQueues(tasks: readonly CustomerTask[], callerId: string): Record<CustomerTaskView, CustomerTask[]> {
  const sorted = [...tasks].sort((left, right) => right.receivedAt - left.receivedAt || right.id - left.id);
  return {
    open: sorted.filter((task) => task.status !== "done"),
    mine: sorted.filter((task) => task.status === "claimed" && customerTaskIsMine(task, callerId)),
    done: sorted.filter((task) => task.status === "done"),
  };
}

export function customerTaskReplyStatus(status: CustomerTask["reply"]["status"]): string {
  switch (status) {
    case "prepared": return "Prepared · not sent";
    case "sent": return "Sent · provider accepted, delivery not verified";
    case "uncertain": return "Uncertain · sending not confirmed";
    case "suppressed": return "Suppressed · not sent";
    case "not_applicable": return "Not applicable · AI call";
  }
}

function taskTimestamp(value: number): string {
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function taskAge(value: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - value) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

/** Own only the existing tRPC caches; the page retains its one Ops SSE connection. */
export function ClaudeCustomerTasksProvider({ callerId, children, onOpenConversation }: { callerId: string; children: ReactNode; onOpenConversation?: (task: CustomerTask) => void }) {
  const utils = trpc.useUtils();
  // Use the same Ops authentication as task mutations. Do not reintroduce the
  // global auth.me request or infer identity from a cached display name/cookie.
  const identity = trpc.claudeCustomerTasks.identity.useQuery(undefined, { staleTime: 300_000, retry: false, refetchOnWindowFocus: false });
  const effectiveCallerId = identity.data?.id || "";
  const query = trpc.claudeCustomerTasks.list.useQuery({}, { staleTime: 0, refetchOnWindowFocus: true, retry: false });
  const transientFailure = [identity.error, query.error].every(error => {
    const code = error?.data?.code;
    const httpStatus = error?.data?.httpStatus;
    return (!code || ["INTERNAL_SERVER_ERROR", "TIMEOUT", "TOO_MANY_REQUESTS", "BAD_GATEWAY", "SERVICE_UNAVAILABLE", "GATEWAY_TIMEOUT"].includes(code))
      && (httpStatus === undefined || httpStatus === 408 || httpStatus === 429 || httpStatus >= 500);
  });
  const claim = trpc.claudeCustomerTasks.claim.useMutation();
  const completeItem = trpc.claudeCustomerTasks.completeItem.useMutation();
  const answerFlag = trpc.changeFlags.answer.useMutation();
  const complete = trpc.claudeCustomerTasks.complete.useMutation();
  const inFlight = useRef(new Set<number>());
  const [pendingIds, setPendingIds] = useState<ReadonlySet<number>>(new Set());
  const refresh = () => { void utils.claudeCustomerTasks.invalidate(); };
  const applyRecord = (record: CustomerTask) => {
    utils.claudeCustomerTasks.get.setData({ id: record.id }, record);
    utils.claudeCustomerTasks.list.setData({}, (current) => current
      ? current.some((task) => task.id === record.id)
        ? current.map((task) => task.id === record.id ? record : task)
        : [...current, record]
      : undefined);
  };
  const cancelReads = (id: number) => Promise.all([
    utils.claudeCustomerTasks.list.cancel({}), utils.claudeCustomerTasks.get.cancel({ id }),
  ]);
  const run = async (id: number, request: () => Promise<CustomerTask>) => {
    if (inFlight.current.has(id)) throw new Error("This task update is already saving. Please wait.");
    inFlight.current.add(id);
    setPendingIds(new Set(inFlight.current));
    try {
      await cancelReads(id);
      const record = await request();
      await cancelReads(id);
      applyRecord(record);
    }
    finally {
      // A conflict must refresh the canonical owner/status too; never claim locally.
      try { await utils.claudeCustomerTasks.invalidate(); } catch { /* Keep a saved canonical record if refresh fails. */ }
      inFlight.current.delete(id);
      setPendingIds(new Set(inFlight.current));
    }
  };
  const actions: CustomerTaskActions = {
    claim: (id, expectedOwnerId) => run(id, () => expectedOwnerId === undefined
      ? claim.mutateAsync({ id })
      : claim.mutateAsync({ id, expectedOwnerId })),
    completeItem: (id, itemId) => run(id, () => completeItem.mutateAsync({ id, itemId })),
    answerFlag: (id, itemId, decision) => run(id, () => answerFlag.mutateAsync({ id, itemId, decision })),
    complete: (id, note) => run(id, () => complete.mutateAsync({ id, note: note.trim() })),
  };
  return <TaskContext.Provider value={{ callerId: effectiveCallerId, tasks: query.data ?? [], loading: query.isLoading || identity.isLoading,
    failed: query.isError || identity.isError, transientFailure, pendingIds, actions, onOpenConversation, refresh }}>{children}</TaskContext.Provider>;
}

/** Exported for the Baseboard Tasks page (owner, 2026-12-18), which lists the same tasks with the same actions. */
/** Whether the task list is available here (the Threads page has none): a thread's top card checks this first. */
export function useHasCustomerTasks() {
  return useContext(TaskContext) !== null;
}

/** The task list where there is one, else null (a thread's top card falls back to Maya and the title, owner 2026-12-28). */
export function useOptionalCustomerTasks() {
  return useContext(TaskContext);
}

export function useCustomerTasks() {
  const value = useContext(TaskContext);
  if (!value) throw new Error("Customer tasks require the authenticated Command Chat task provider.");
  return value;
}

/** Number of open tasks (the queue's "Open" count), for the Baseboard board's "Tasks · N" tab. */
export function useOpenCustomerTaskCount(): number {
  const context = useCustomerTasks();
  return customerTaskQueues(context.tasks, context.callerId).open.length;
}

/** Exact persisted SMS session only: no phone/name matching or call/email tasks. */
export function customerSmsConversationTasks(tasks: readonly CustomerTask[], sessionId: number): CustomerTask[] {
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return [];
  return tasks.filter(task => !("call" in task) && !("email" in task) && task.sessionId === sessionId)
    .sort((left, right) => left.receivedAt - right.receivedAt || left.id - right.id);
}

type SmsTaskSourceMessage = { role?: unknown; opMsgId?: unknown; openPhoneId?: unknown; openPhoneMessageId?: unknown; providerMessageId?: unknown; metadata?: unknown };
/** Same retained provider-ID aliases as the saved SMS binding; never infer from text/time. */
export function customerSmsTaskMessageAnchors(messages: readonly SmsTaskSourceMessage[]): Array<string | null> {
  const counts = new Map<string, number>();
  const candidates = messages.map(message => {
    if (!message) return null;
    const metadata = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
      ? message.metadata as SmsTaskSourceMessage : null;
    const ids = Array.from(new Set([message, metadata].flatMap(part => part
      ? [part.opMsgId, part.openPhoneId, part.openPhoneMessageId, part.providerMessageId] : [])
      .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))));
    ids.forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1));
    return (message.role === "user" || message.role === "customer") && ids.length === 1 ? ids[0] : null;
  });
  return candidates.map(id => id !== null && counts.get(id) === 1 ? id : null);
}

/** Reuse the shared authenticated list and task card; opening a task is read-only. */
export function ClaudeSmsConversationTasks({ sessionId, children }: { sessionId: number; children: (afterMessage: (sourceMessageId: string) => ReactNode) => ReactNode }) {
  const context = useCustomerTasks();
  const look = useTaskPopupLook();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const tasks = customerSmsConversationTasks(context.tasks, sessionId);
  const selected = tasks.find(task => task.id === selectedId) ?? null;
  const byMessage = new Map<string, CustomerTask[]>();
  tasks.forEach(task => byMessage.set(task.sourceMessageId, [...(byMessage.get(task.sourceMessageId) ?? []), task]));
  const afterMessage = (sourceMessageId: string) => {
    const attached = byMessage.get(sourceMessageId) ?? [];
    if (!attached.length) return null;
    return <div className="cct-message-tasks" aria-label="Tasks from this message">
      {context.failed && <p role="alert">Tasks could not be refreshed. {context.transientFailure && "Showing the last loaded status. "}<button type="button" onClick={() => void context.refresh()}>Retry</button></p>}
      {context.loading ? <p role="status">Loading task status…</p> : (!context.failed || context.transientFailure) && attached.map(task =>
        <button className="cct-message-task" key={task.id} type="button" aria-haspopup="dialog" aria-label={`View task: ${task.title} — ${task.status === "done" ? "Done" : "Open"}`} onClick={event => { opener.current = event.currentTarget; setSelectedId(task.id); }}>
          <span className="cct-message-task-label"><ClipboardList aria-hidden="true" />Task</span><span className="cct-message-task-title">{task.title}</span><span className="cct-message-task-status" data-status={task.status === "done" ? "done" : "open"}>{task.status === "done" ? "Done" : "Open"}</span>
        </button>
      )}
    </div>;
  };
  return <>
    {children(afterMessage)}
    <Dialog open={Boolean(selected)} onOpenChange={open => { if (!open) setSelectedId(null); }}>
      <DialogContent className="cct-task-popup cct-related-task-dialog" {...look} onOpenAutoFocus={focusPopup} onEscapeKeyDown={keepPopupForEditor} onCloseAutoFocus={event => { event.preventDefault(); opener.current?.focus({ preventScroll: true }); }}><DialogTitle className="sr-only">Task details</DialogTitle><DialogDescription className="sr-only">Existing task from this SMS conversation</DialogDescription>
        <TaskContext.Provider value={{ ...context, onOpenConversation: () => setSelectedId(null) }}>
          {selected && <ClaudeCustomerTaskStreamCard taskId={selected.id} defaultExpanded />}
        </TaskContext.Provider>
      </DialogContent>
    </Dialog>
  </>;
}

export function ClaudeCustomerTasksQueue() {
  const context = useCustomerTasks();
  return <CustomerTaskQueue tasks={context.tasks} callerId={context.callerId} loading={context.loading}
    failed={context.failed} pendingIds={context.pendingIds} actions={context.actions} onOpenConversation={context.onOpenConversation} onRefresh={context.refresh} />;
}

/** Pure input seams allow synthetic SSR validation without importing the real app. */
export function CustomerTaskQueue({ tasks, callerId, loading = false, failed = false, pendingIds = new Set<number>(), actions, onOpenConversation, onRefresh }: {
  tasks: CustomerTask[]; callerId: string; loading?: boolean; failed?: boolean; pendingIds?: ReadonlySet<number>;
  actions: CustomerTaskActions; onOpenConversation?: (task: CustomerTask) => void; onRefresh: () => void;
}) {
  const [view, setView] = useState<CustomerTaskView>("open");
  const queues = customerTaskQueues(tasks, callerId);
  return <section className="cct-queue" aria-label="Customer tasks">
    <div className="cct-queue-controls">
      <div className="cct-views" role="group" aria-label="Task queue view">
        {(["open", "mine", "done"] as const).map((option) => <button type="button" key={option}
          aria-pressed={view === option} onClick={() => setView(option)}>
          {option === "open" ? "Open" : option === "mine" ? "Mine" : "Done"}<b>{queues[option].length}</b>
        </button>)}
      </div>
      <button type="button" className="cct-refresh" title="Refresh tasks" aria-label="Refresh tasks" onClick={onRefresh}><RefreshCw /></button>
    </div>
    {failed && <p className="cct-feedback" role="alert">Tasks could not be refreshed. Retry to get the latest status.</p>}
    {loading ? <p className="cct-feedback" role="status"><Loader2 />Loading tasks…</p> : <>
      <div className="cct-task-list">{queues[view].map((task) => <TaskCard key={task.id} task={task} callerId={callerId}
        pending={pendingIds.has(task.id)} actions={actions} onOpenConversation={onOpenConversation} />)}</div>
      {!queues[view].length && !failed && <p className="cct-feedback">{view === "open" ? "No open tasks." : view === "mine" ? "No tasks claimed by you." : "No staff-confirmed tasks yet."}</p>}
    </>}
  </section>;
}

/** Stream metadata is an id pointer, never a stale task snapshot or message-body inference. */
export function ClaudeCustomerTaskStreamCard({ taskId, defaultExpanded = false }: { taskId: number | null; defaultExpanded?: boolean }) {
  const context = useCustomerTasks();
  const validId = taskId !== null && Number.isSafeInteger(taskId) && taskId > 0;
  if (!validId) return <p className="cct-feedback" role="status">Task reference unavailable.</p>;
  const task = context.tasks.find(record => record.id === taskId) ?? null;
  if (context.failed && (!task || !context.transientFailure)) return <p className="cct-feedback" role="alert">Task could not be refreshed. <button type="button" onClick={() => void context.refresh()}>Retry</button></p>;
  if (context.loading) return <p className="cct-feedback" role="status"><Loader2 />Loading task…</p>;
  if (!task) return <p className="cct-feedback" role="status">Task record unavailable.</p>;
  return <>
    <TaskCard key={task.id} task={task} callerId={context.callerId} pending={context.pendingIds.has(task.id)}
      actions={context.actions} onOpenConversation={context.onOpenConversation} placement="stream" defaultExpanded={defaultExpanded} />
    {context.failed && <p className="cct-feedback" role="alert">Task could not be refreshed. Showing the last loaded status. <button type="button" onClick={() => void context.refresh()}>Retry</button></p>}
  </>;
}

/** Canonical call evidence needs no SMS session or conversation lookup. */
export function CustomerTaskCallRecording({ taskId }: { taskId: number }) {
  const recording = trpc.claudeCustomerTasks.recording.useQuery({ id: taskId }, { retry: false, staleTime: 0, refetchOnWindowFocus: false });
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = proxyRecordingUrl(recording.data?.url);
  const retry = () => { setFailedUrl(null); setAttempt(value => value + 1); void recording.refetch(); };
  if (recording.isLoading) return <p role="status">Loading call recording…</p>;
  if (recording.isError) return <p role="alert">Call recording unavailable. <button type="button" onClick={retry}>Retry</button></p>;
  if (!url) return <p>Call recording unavailable.</p>;
  return <section aria-label="Call recording"><h4>Call recording</h4>
    <audio key={`${url}:${attempt}`} controls preload="metadata" className="w-full" aria-label="Call recording" src={url} onError={() => setFailedUrl(url)} />
    {failedUrl === url && <p role="alert">Audio could not be loaded. <button type="button" onClick={retry}>Retry</button></p>}
    <a href={url} target="_blank" rel="noopener noreferrer">Open call recording</a>
  </section>;
}
/** Display-only source slices: preserve paragraph boundaries and all original words. */
export function phoneCallReadingParagraphs(content: string): string[] {
  return content.split(/\r?\n[\t ]*\r?\n/).filter(paragraph => paragraph.trim()).flatMap(paragraph => {
    const sentences = typeof Intl.Segmenter === "function"
      ? Array.from(new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(paragraph), item => item.segment)
      : [paragraph];
    const result: string[] = [];
    let current = "";
    for (const sentence of sentences) {
      if (current && current.length + sentence.length > 350) { result.push(current); current = ""; }
      if (sentence.length > 600) {
        if (current) { result.push(current); current = ""; }
        result.push(...(sentence.match(/(?:\s*\S+){1,45}\s*/g) ?? [sentence]));
      } else current += sentence;
    }
    if (current) result.push(current);
    return result;
  });
}

export function CustomerTaskPhoneTranscript({ task }: { task: Extract<CustomerTask, { call: unknown }> }) {
  const saved = task.call.provider === "openphone" && task.call.transcriptSource === "saved";
  const blocks = task.call.transcript.split(saved ? /(?=^[\t ]*Unattributed:)/im : /(?=^[\t ]*(?:Caller|Staff|Unattributed):)/im).filter(block => block.trim());
  const hasUnknownSpeaker = saved || blocks.some(block => !/^[\t ]*(?:Caller|Staff):/i.test(block));
  return <div className="cct-phone-transcript">
    {hasUnknownSpeaker && <p className="cct-phone-transcript-notice">Speaker not identified{saved ? " — this transcript may include both sides of the call." : " for some or all of this recording."}</p>}
    {blocks.map((block, index) => {
      const match = block.match(/^[\t ]*(Caller|Staff|Unattributed):([\s\S]*)$/i);
      const labeled = match && (!saved || /^unattributed$/i.test(match[1]));
      const content = labeled ? match[2] : block;
      return <article className="cct-call-turn" data-speaker={labeled ? match[1].toLowerCase() : "unattributed"} key={index}>
        {labeled && <strong className="cct-call-speaker">{match[1]}:</strong>}
        {phoneCallReadingParagraphs(content).map((paragraph, paragraphIndex) => <p className="cct-verbatim" key={paragraphIndex}>{paragraph}</p>)}
      </article>;
    })}
  </div>;
}

/** Use the AI Calls page's line/label presentation, without inventing speaker identity.
 * Saved Whisper evidence is not diarized: label-like words inside it remain prose. */
export function CustomerTaskCallTranscript({ task }: { task: Extract<CustomerTask, { call: unknown }> }) {
  if (task.call.provider === "openphone") return <CustomerTaskPhoneTranscript task={task} />;
  const unattributed = false; // The existing AI-call line/label presentation is unchanged.
  return <div className="cct-call-transcript">{task.call.transcript.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const match = line.match(/^\s*(Assistant|AI|User|Caller|Customer|Client|Staff|Unattributed):([\s\S]*)$/i);
    const labeled = match && (!unattributed || /^unattributed$/i.test(match[1]));
    const content = labeled ? match[2] : line;
    // Neutral reading paragraphs only; do not imply new speakers or alter words.
    const paragraphs = content.match(/(?:\s*\S+){1,60}\s*/g) ?? [content];
    return <article className="cct-call-turn" key={index}>
      {labeled && <strong className="cct-call-speaker">{match[1]}:</strong>}
      {paragraphs.map((paragraph, paragraphIndex) => <p className="cct-verbatim" key={paragraphIndex}>{paragraph}</p>)}
    </article>;
  })}</div>;
}
export function CustomerTaskCallEvidence({ task }: { task: Extract<CustomerTask, { call: unknown }> }) {
  const [open, setOpen] = useState(false);
  const look = useTaskPopupLook();
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><button type="button" className="cct-conversation-link">Open full call</button></DialogTrigger>
    <DialogContent className="cct-confirm-dialog" {...look}>
      <DialogTitle>{task.call.provider === "openphone" ? "Full staff call" : "Full AI call"}</DialogTitle>
      <DialogDescription>{task.customerName || (task.call.provider === "openphone" ? "Caller" : "Customer")}{task.customerPhone && ` · ${task.customerPhone}`}</DialogDescription>
      <div className="cct-confirm-body">
        <section aria-label="Full call transcript"><h4>Full call transcript</h4><CustomerTaskCallTranscript task={task} /></section>
        {open && task.call.recordingUrl && <CustomerTaskCallRecording taskId={task.id} />}
      </div>
    </DialogContent>
  </Dialog>;
}

export function TaskCompletionConfirm({ task, note, pending, error, allowed, onNote, onCancel, onConfirm, initiallyConfirmed = false }: {
  task: CustomerTask; note: string; pending: boolean; error: string; allowed: boolean;
  onNote: (note: string) => void; onCancel: () => void; onConfirm: () => void; initiallyConfirmed?: boolean;
}) {
  // The Mark done popup body, the same for SMS, email and call tasks (owner, 2026-11-28). Closing needs the confirmation
  // box ticked; the note is optional. Closing still performs no booking change, customer message or conversation closure.
  // The box lives here, so it starts unticked every time the popup opens (the popup's content is removed when it closes).
  const [confirmed, onConfirmed] = useState(initiallyConfirmed);
  return <div className="cct-confirm-body">
    <p className="cct-confirm-task">{task.title}<small>{task.customerName || ("email" in task ? task.email.fromEmail : task.customerPhone)}</small></p>
    <p>Closing this task means the entire issue has been resolved, all necessary actions have been completed, and the customer has been responded to where applicable.</p>
    <div className="cct-confirm-warning" role="note"><strong>Closing a task while an issue remains unresolved is strictly prohibited.</strong>
      <span>If further action is required, leave the task open until the issue is fully resolved.</span></div>
    <label className="cct-confirm-check"><input type="checkbox" checked={confirmed} disabled={pending} onChange={(event) => onConfirmed(event.target.checked)} />
      <span>{TASK_COMPLETION_CONFIRMATION}</span></label>
    <label>Completion note <span>(optional)</span><textarea value={note} onChange={(event) => onNote(event.target.value)} placeholder="Add any relevant details about how this issue was resolved..." rows={3} maxLength={2000} /></label>
    {!allowed && <p className="cct-feedback" role="alert">Only the current task owner can mark this done.</p>}
    {error && <p className="cct-feedback" role="alert">{error}</p>}
    <footer><button type="button" disabled={pending} onClick={onCancel}>Keep task open</button><button type="button" className="cct-primary"
      disabled={pending || !allowed || !confirmed} onClick={() => { if (confirmed) onConfirm(); }}>{pending ? <Loader2 /> : <Check />}{pending ? "Saving…" : "Confirm & close task"}</button></footer>
  </div>;
}

export const TASK_COMPLETION_CONFIRMATION = "I confirm that this issue is fully resolved, all required actions are complete, and the customer has been responded to where applicable.";

/** Same compact card in the queue and stream, always supplied a canonical backend record. */
/** Board feed: a short plain-text excerpt of what the customer sent (email HTML reduced to its text). */
function boardExcerpt(task: CustomerTask) {
  // One task per person (owner, 2026-12-19): the card shows the person's newest text.
  // A card an agent made from a board request shows the request itself (owner-approved 2026-12-20).
  const source = agentRequest(task)?.request || latestTaskText(task)?.trim() || task.items[0]?.evidenceQuote?.trim() || "";
  if (!source) return "";
  let text = source;
  if ("email" in task && task.email.bodyFormat === "html") {
    text = typeof DOMParser !== "undefined" ? new DOMParser().parseFromString(source, "text/html").body.textContent ?? "" : source.replace(/<[^>]*>/g, " ");
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 220 ? `${text.slice(0, 217).trimEnd()}…` : text;
}

/** The agent's line on a board card (owner, 2026-12-18: "the agents are always AI"): written by a small AI from the task
 * and the conversation (read only on the server). No line until it's ready; never a line written in code. */
function BoardAgentLine({ taskId, status, agent }: { taskId: number; status: string; agent: string }) {
  const agentLine = trpc.opsChat.boardAgentLine.useQuery({ taskId, status, agent }, {
    // Written once (owner-approved 2026-12-19): when the card's status changes, the saved line stays on screen.
    retry: false, refetchOnWindowFocus: false, staleTime: 60_000, placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.pending ? 6_000 : false),
  });
  return agentLine.data?.line ? <>{agentLine.data.line}</> : <NoLineYet />;
}

export function TaskCard({ task, callerId, pending = false, actions, onOpenConversation, placement = "queue", now = Date.now(), defaultExpanded = false }: {
  task: CustomerTask; callerId: string; pending?: boolean; actions: CustomerTaskActions;
  onOpenConversation?: (task: CustomerTask) => void; placement?: "queue" | "stream"; now?: number; defaultExpanded?: boolean;
}) {
  const look = useTaskPopupLook();
  // On a board, the board's lead posts the card (owner, 2026-12-20), so it's someone you can tag there.
  const hereLead = boardLead(useContext(CurrentBoard));
  // Done cards (owner-approved 2026-12-23): what a teammate did on this card on their own (from the board's messages).
  const followThrough = useContext(FollowThroughCards)?.get(task.id) ?? null;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [expanded, setExpanded] = useState(defaultExpanded);
  // Task popup (owner-approved, 2026-12-07): a card in the list or the chat opens the whole task in a popup; inside the popup
  // (and in the conversation's task dialog) the same card is shown open ("inline"), with Claim / Take over / Mark done.
  const inline = defaultExpanded;
  const [popupOpen, setPopupOpen] = useState(false);
  const open = () => { if (inline) setExpanded(true); else setPopupOpen(true); };
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busyRef = useRef(false);
  const busy = pending || saving;
  const mine = customerTaskIsMine(task, callerId);
  const editable = task.status === "claimed" && mine;
  const canComplete = editable;
  const booking = useBookingChange(task, expanded);
  // One request, one card (owner-approved 2026-12-29): the card's other booking changes, each with its own state.
  const parts = useChangeParts(task);
  const update = async (request: () => Promise<void>) => {
    if (busy || busyRef.current) return;
    busyRef.current = true;
    setSaving(true);
    setError("");
    try { await request(); }
    catch { setError("Task update failed. The latest owner and status are being refreshed; retry after reviewing them."); }
    finally { busyRef.current = false; setSaving(false); }
  };
  const call = "call" in task ? task.call : null;
  const channel = call ? call.provider === "openphone" ? "Phone call" : "AI call" : "email" in task ? "Email" : "SMS";
  const name = task.customerName || (call?.provider === "openphone" ? "Caller" : "Customer");
  const contact = "email" in task ? task.email.fromEmail : task.customerPhone;
  const done = task.status === "done";
  const sends = useCardSends(task.id, task.items.map((item) => ({ id: item.id, title: item.title, done: item.completedBy !== null })), done);
  // Launch27 or unclear booking: always "Manual action required", never an automated or verified status.
  const manual = useManualBookingChange(task, booking.data);
  const closedByAi = done && /^[a-z]+-ai$/.test(task.completedBy?.id ?? "");
  const record = booking.data?.record ?? null;
  // Something else on the card is still open (another change, or another request): it is never shown as handled.
  const openSteps = done ? [] : task.items.filter((item) => !item.completedBy && item.id !== record?.itemId);
  const moreToDo = openSteps.length > 0 && (parts.length > 0 || record?.autopilot?.outcome === "resolved");
  const changeStatuses = [booking.data, ...parts.map((entry) => entry.data)].flatMap((view) => bookingChangeStatus(view, done, closedByAi) ?? []);
  const status = manual ? manualBookingStatus(manual) : changeStatuses.find((entry) => entry.tone === "warning") ?? changeStatuses.find((entry) => entry.tone === "pending")
    ?? (moreToDo ? { tone: "pending" as const, text: `Booking change made · still to do: ${openSteps[0]!.title}${openSteps.length > 1 ? ` (+${openSteps.length - 1} more)` : ""}` } : changeStatuses[0] ?? null);
  // Instinct handled it (fully or partly) or couldn't: its own compact card while collapsed (display only, same data).
  const instinct = manual || !booking.data || moreToDo ? null : instinctOutcome(task, booking.data);
  const compactInstinct = instinct && instinct.tone !== "failed" && !expanded;
  // Instinct handled it without a booking change (cleaner texts, YES confirmations; owner 2026-12-05): same green card.
  const handledAt = !booking.sms || booking.versions.data !== undefined ? (booking.hasRecord || parts.length ? null : instinctHandledAt(task)) : null;
  const compactWork = handledAt !== null && !expanded;
  // A task staff finished, in the Command Chat feed: the slim two-line card (owner chose option B, 2026-12-12); Details opens the popup.
  const slimDone = placement === "stream" && done && !inline && !expanded && !compactInstinct && !compactWork;
  const slim = slimDone || (placement === "stream" && (compactWork || (compactInstinct && instinctSlim(instinct!))));
  // Task popup (owner's mockup, 2026-12-07): a booking change leads the popup with its own request, message, callout and
  // details; every other task gets the same layout from the task itself. The footer holds the main action.
  const bookingLed = booking.hasRecord && !booking.view.isError && (!call || call.provider === "vapi") && !("email" in task);
  const confirmationStatus = record?.confirmation?.status;
  const bookingStep = bookingLed && (record?.status === "proposed" || record?.status === "executed" || record?.status === "verification_failed"
    || (record?.status === "verified" && (confirmationStatus === "ready" || confirmationStatus === "uncertain")));
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  const created = task.activity.find((entry) => entry.action === "created")?.at ?? task.receivedAt;
  // Audit trail. Activity notes can hold internal ids (item ids, owner ids), so only human text is shown.
  const history = [
    { at: created, text: "Task prepared" },
    ...task.activity.filter((entry) => entry.action === "claimed").map((entry) => ({ at: entry.at, text: `Claimed${entry.actor ? ` · ${entry.actor.name}` : ""}` })),
    ...task.items.filter((item) => item.completedBy !== null && item.completedAt !== null)
      .map((item) => ({ at: item.completedAt!, text: `Confirmed "${item.title}" · ${item.completedBy!.name}` })),
    ...(done ? [{ at: task.completedAt ?? created, text: `Marked done · ${task.completedBy?.name || "Staff"}${task.completionNote ? ` · ${task.completionNote}` : ""}` }] : []),
    ...bookingChangeHistory(record),
    ...(booking.dismissed ?? []).flatMap((dismissed) => bookingChangeHistory(dismissed)),
    ...parts.flatMap((entry) => bookingChangeHistory(entry.data.record)),
  ].sort((a, b) => a.at - b.at);
  const canOpenConversation = !call && Boolean(onOpenConversation) && ("email" in task ? Boolean(task.email.threadId) : typeof task.sessionId === "number" && Number.isSafeInteger(task.sessionId) && task.sessionId > 0);
  // Claim / Take over / Mark done: the same buttons on the card and in the popup footer (owner, 2026-12-07: never removed).
  const taskButtons = (footer = false) => <>
    {task.status === "unclaimed" && <button type="button" className={footer && sends?.ready ? undefined : "cct-primary"} disabled={busy || !callerId}
      onClick={() => void update(() => actions.claim(task.id))}>{busy ? <><Loader2 aria-hidden="true" />Claiming…</> : footer ? "Claim task" : "Claim"}</button>}
    {task.status === "claimed" && !mine && task.owner && <button type="button" className={footer && sends?.ready ? undefined : "cct-primary"} disabled={busy || !callerId}
      title={`Take over from ${task.owner.name}`} onClick={() => void update(() => actions.claim(task.id, task.owner!.id))}>
      {busy ? <><Loader2 aria-hidden="true" />Taking over…</> : "Take over"}</button>}
    {editable && <button type="button" className={footer && !bookingStep && !sends?.ready ? "cct-primary" : undefined} disabled={busy || !canComplete} title="Confirm all actions in this task are complete"
      onClick={() => { if (!canComplete || busy) return; setError(""); setNote(""); setConfirmOpen(true); }}>Mark done</button>}
  </>;
  // A conflict, fee or money left by a booking change: a step with its answers as buttons (./ChangeFlagSteps).
  const answer = (itemId: string, decision: ChangeFlagDecision) => void update(() => actions.answerFlag(task.id, itemId, decision));
  const boardFlags = done ? [] : task.items.filter((item) => !item.completedBy && changeFlagOf(item.id))
    .map((item) => <OpenFlag key={item.id} step={item} disabled={busy || !callerId} onAnswer={answer} />);
  const checklist = <ul className="cct-items">{task.items.map((item) => {
    const confirmed = item.completedBy !== null && item.completedAt !== null;
    return <li key={item.id}>
      {confirmed ? <span className="cct-check cct-check-done" role="img" aria-label="Item human-confirmed"><Check /></span>
        : changeFlagOf(item.id) ? <span className="cct-check" role="img" aria-label="Waiting for an answer" />
        : editable ? <button type="button" className="cct-check" disabled={busy} aria-label={`Confirm completed item: ${item.title}`}
          onClick={() => void update(() => actions.completeItem(task.id, item.id))} />
        : <span className="cct-check" role="img" aria-label="Not confirmed" />}
      <div><span>{item.title}</span>
        {!confirmed && !done && <FlagAnswers stepId={item.id} title={item.title} disabled={busy || !callerId} onAnswer={answer} />}
        {call && !changeFlagOf(item.id) && <blockquote>{item.evidenceQuote}</blockquote>}
        {"email" in task && task.email.bodyFormat === "html" && <div className="cct-verbatim" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(item.evidenceQuote, { USE_PROFILES: { html: true }, FORBID_ATTR: ["style", "color", "bgcolor"] }) }} />}
      </div>
    </li>;
  })}</ul>;
  const conversationLink = "call" in task ? <CustomerTaskCallEvidence task={task} /> : <button type="button" className="cct-conversation-link" disabled={!canOpenConversation}
    onClick={() => { if (canOpenConversation && onOpenConversation) onOpenConversation(task); }}>Open full conversation</button>;
  // Baseboard board feed (owner, 2026-12-18): the task arrives as a message from Maya with a clean card underneath. Display
  // only: the same Claim / Take over / Mark done buttons, the same popup (Open task) and the same conversation link.
  const boardFeed = Boolean(look["data-cct-look"]) && placement === "stream" && !inline;
  const first = name.split(/\s+/)[0] || name;
  // Made by an agent from someone's request on a board (owner-approved 2026-12-20): "Rohan asked", not "Austin said".
  const askedBy = agentRequest(task);
  const askerFirst = askedBy ? askedBy.asker.split(/\s+/)[0] || askedBy.asker : null;
  const instinctDone = Boolean(instinct && instinct.tone !== "failed") || handledAt !== null;
  // Who did the work (owner, 2026-12-18): the AI's own change is told in the first person, with who approved/confirmed it.
  // Owner, 2026-12-18: a booking the AI made is announced by the Sales board's AI lead, with the payment follow-up.
  const bookingLink = bookingLinkVia(task, Boolean(call));
  const intro = taskIntro({ first, name, done, completedBy: task.completedBy?.name ?? null, owner: task.owner?.name ?? null, record: manual ? null : record,
    instinct: instinct && instinct.tone !== "failed" ? instinct.tone : null, handledWithoutChange: handledAt !== null, bookingLink,
    handled: "email" in task ? null : handledWorkLine(task, name) });
  // Maya's line (owner, 2026-12-18): on the boards the agent's AI writes this line; no line until it's ready.
  const announcer = hereLead ?? (bookingLink ? boardTeam("sales")[0] ?? BOARD_PERSONAS.maya : BOARD_PERSONAS.maya);
  const boardLine = <BoardAgentLine taskId={task.id} status={intro.line} agent={announcer.name} />;
  const boardTitle = bookingLink && task.title === BOOKING_LINK_TITLE ? "New booking · follow up on the payment" : task.title;
  // Card redesign (owner-approved 2026-12-18): the approved email / text / call card. Same data and the same buttons as
  // before (Claim / Take over / Mark done with its confirmation, Open task, the conversation); a booking change Maya set up
  // shows its before and after with Edit / Deny / Approve on the card (BoardBookingChange, the popup's own steps).
  const excerpt = boardExcerpt(task);
  const bookingView = booking.data && !booking.view.isError && (!call || call.provider === "vapi") && !("email" in task) ? booking.data : null;
  const waitingForOk = Boolean(bookingView && bookingView.record.status === "proposed" && bookingView.record.autopilot?.outcome !== "resolved" && (!manual || manual.source === "both"));
  const boardTag = bookingLink ? "Card link sent" : status && status.tone === "warning" && !bookingView ? status.text : null;
  const openButton = <CardButton aria-haspopup="dialog" aria-label={`Task details: ${task.title}`} onClick={open}>Open task</CardButton>;
  const hasIt = task.status === "claimed" && task.owner ? <HasIt name={task.owner.name} /> : null;
  const usualFoot = <div className="bcd-foot">
        {hasIt}
        {openButton}
        {task.status === "unclaimed" && <CardButton primary disabled={busy || !callerId} onClick={() => void update(() => actions.claim(task.id))}>
          {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}{busy ? "Claiming…" : "Claim"}</CardButton>}
        {task.status === "claimed" && !mine && task.owner && <CardButton primary disabled={busy || !callerId} title={`Take over from ${task.owner.name}`}
          onClick={() => void update(() => actions.claim(task.id, task.owner!.id))}>{busy ? "Taking over…" : "Take over"}</CardButton>}
        {editable && <CardButton primary disabled={busy || !canComplete} title="Confirm all actions in this task are complete"
          onClick={() => { if (!canComplete || busy) return; setError(""); setNote(""); setConfirmOpen(true); }}>Mark done</CardButton>}
      </div>;
  // A message or call waiting for a click (owner, 2026-12-30): its buttons are this row, Send it on the right. Claim is in Open task.
  const footButtons = sends ? sends.foot(<>{hasIt}{openButton}</>, usualFoot) : usualFoot;
  const boardFoot = done ? <DoneLine name={task.completedBy?.name || "Staff"} at={task.completedAt} note={task.completionNote} />
    : waitingForOk && !parts.length ? sends?.foot(null, null) ?? null
    : <>{instinctDone && !bookingView?.record.execution ? <DoneLine label="Handled" name={announcer.name} agent photo={announcer.photo} at={handledAt ?? instinct?.record.execution?.at ?? null} /> : null}
      {footButtons}</>;
  // Done cards (owner-approved demo, 2026-12-23): when an AI teammate did the work, the card becomes the done card: what
  // happened as the title, "What Maya did" step by step, and who closed it. Same buttons while the task is still open.
  const cardIcon = call ? <Phone aria-hidden="true" /> : "email" in task ? <GmailIcon /> : <TextBubbleIcon />;
  const receipt = boardFeed && !waitingForOk ? taskReceipt(task, { announcer: announcer.name, record: bookingView?.record ?? null, otherRecords: parts.map((entry) => entry.data.record),
    followThrough, handledAt, first, quote: excerpt ? (excerpt.length > 180 ? `${excerpt.slice(0, 177)}…` : excerpt) : null,
    source: call ? "call" : "email" in task ? "email" : "text" }) : null;
  const receiptPhoto = receipt && receipt.agent === announcer.name ? announcer.photo : undefined;
  // The change card (owner-approved demo 2026-12-30): a move, skip, cancel or new team shows the date strip, so the
  // steps don't repeat the same dates.
  const receiptStrip = receipt && bookingView ? bookingChangeStrip(bookingView) : null;
  const conversationLinks = <div className="bdr-links">
    {"call" in task ? <CustomerTaskCallEvidence task={task} />
      : canOpenConversation ? <CardLink onClick={() => { if (onOpenConversation) onOpenConversation(task); }}>{"email" in task ? "Open the email thread" : "Open the conversation"}</CardLink> : null}
    <CardLink onClick={open}>Open task</CardLink>
  </div>;
  const receiptCard = receipt ? <DoneCard momentKey={`task:${task.id}`} agent={{ name: receipt.agent, photo: receiptPhoto }} state={receipt.state} team={receipt.team}
    senderDone={receipt.state === "closed" && !receipt.closer && receipt.agent === announcer.name}
    label={`Task: ${task.title}`} icon={cardIcon} title={receipt.title}
    sub={<>{name}{contact && contact !== name ? ` · ${displayContact(contact)}` : ""}</>}
    steps={receiptStrip ? receipt.steps.map(({ change: _shown, ...step }) => step) : receipt.steps} startedAt={receipt.startedAt}
    body={receiptStrip ? <ChangeStrip strip={receiptStrip} /> : undefined} closedAt={receipt.closedAt} closer={receipt.closer}
    extra={<>{boardFlags}{sends?.panels}{task.completionNote ? <p className="bcd-done-note">“{task.completionNote}”</p> : null}{error ? <p className="bcd-error" role="alert">{error}</p> : null}</>}
    footer={receipt.state === "closed"
      ? <>{receipt.closer ? <ClosedBy name={task.completedBy?.name ?? receipt.closer} at={receipt.closedAt} agent={false} />
        : <ClosedBy name={receipt.agent} photo={receiptPhoto} at={receipt.closedAt} />}{conversationLinks}</>
      : footButtons} /> : null;
  // The message stays; under it the green line once the task is closed, and the card opens below the line (owner, 2026-12-23).
  const boardCard = boardFeed ? <BoardDelivered name={announcer.name} photo={announcer.photo} time={feedTime(task.receivedAt)} line={boardLine}>
    <CardFold cardKey={`task:${task.id}`} info={receipt ? { state: receipt.state === "closed" ? "closed" : "open", summary: receipt.title, team: receipt.team.length ? receipt.team : [receipt.agent],
      startedAt: receipt.startedAt, doneAt: receipt.closedAt, closedBy: receipt.closer } : null}>
    {receiptCard ?? <><BoardCard className={done || instinctDone ? "is-done" : undefined} label={`Task: ${task.title}`}
      icon={call ? <Phone aria-hidden="true" /> : "email" in task ? <GmailIcon /> : <TextBubbleIcon />}
      title={boardTitle} tag={boardTag} tagTone={bookingLink ? "ok" : "warn"}>
      <CardRows rows={[
        ["From", <>{name}{contact && contact !== name ? ` · ${displayContact(contact)}` : ""}</>],
        "email" in task && task.email.subject.trim() ? ["Subject", task.email.subject] : null,
      ]} />
      {(excerpt || call || canOpenConversation) && <CardPanel label={askerFirst && excerpt ? `${askerFirst} asked` : bookingView && excerpt ? `${first} said` : undefined}>
        {excerpt ? <p>{"email" in task || call ? excerpt : `“${excerpt}”`}</p> : null}
        <div className="bcd-links">
          {"call" in task ? <CustomerTaskCallEvidence task={task} />
            : canOpenConversation ? <CardLink onClick={() => { if (onOpenConversation) onOpenConversation(task); }}>{"email" in task ? "Open the email thread" : "Open the conversation"}</CardLink> : null}
        </div>
      </CardPanel>}
      {manual && !bookingView && status ? <p className="bcd-fine">{status.text}</p> : null}
      {bookingView && <BoardBookingChange task={task} view={bookingView} manual={manual} onEdit={open} />}
      {parts.map((entry) => <BoardChangePart key={entry.part.id} part={entry.part} view={entry.data} onEdit={open} />)}
      {moreToDo && openSteps.filter((item) => !changeFlagOf(item.id) && !parts.some((entry) => entry.part.items[0]!.id === item.id)).map((item) => <p key={item.id} className="bcd-fine">Still to do: {item.title}</p>)}
      {boardFlags}
      {done ? null : sends?.panels}
      {boardFoot}
    </BoardCard>
    <FollowThroughLine cardId={task.id} /></>}
    </CardFold>
  </BoardDelivered> : null;
  return <article className={`cct-card cct-card-${placement}${expanded ? " cct-card-open" : ""}${instinct && instinct.tone !== "failed" ? ` cct-card-instinct cct-card-instinct-${instinct.tone}` : handledAt !== null ? " cct-card-instinct cct-card-instinct-handled" : ""}${slim ? " cct-card-slim" : ""}${boardFeed ? " bb-task-delivered" : ""}`} {...look} data-task-id={task.id} data-task-status={task.status} aria-label={`Task: ${task.title}`}>
    {/* Folds into its green line only once the task is closed (a handled task still open keeps its buttons). */}
    {boardCard ? boardCard
      : compactInstinct ? <InstinctCompactCard task={task} state={instinct!} placement={placement} now={now} onReview={open} />
      : compactWork ? <InstinctWorkCard task={task} at={handledAt!} placement={placement} now={now} onReview={open} />
      : slimDone ? <SlimDoneCard title={task.title} onOpen={open} meta={<>{name} · {channel} · <span className="cct-slim-by">Done by {task.completedBy?.name || "Staff"}</span> · <time dateTime={new Date(task.receivedAt).toISOString()} title={taskTimestamp(task.receivedAt)}>{taskAge(task.receivedAt, now)}</time></>} />
      : inline && expanded ? <>
    <header className="cct-popup-head">
      <span className="cct-popup-avatar" aria-hidden="true">{initials(name)}</span>
      <div className="cct-popup-who"><strong>{name}</strong>
        <small>{contact ? `${displayContact(contact)} · ` : ""}{channel} · <time dateTime={new Date(task.receivedAt).toISOString()} title={taskTimestamp(task.receivedAt)}>{popupAge(task.receivedAt, now)}</time></small></div>
      <span className={`cct-popup-chip cct-popup-chip-${done ? "done" : task.owner ? "claimed" : "open"}`}>{done ? `Done · ${task.completedBy?.name || "Staff"}` : task.owner ? `Claimed by ${task.owner.name}` : "Unclaimed"}</span>
    </header>
    </> : <>
    <header className="cct-card-heading">
      <span className="cct-task-icon" aria-hidden="true">{done ? <CheckCircle2 /> : <ClipboardList />}</span>
      <div className="cct-card-title">
        <strong className={expanded ? undefined : "cct-clamp"} title={expanded ? undefined : task.title}>{task.title}</strong>
        <small className="cct-card-meta">{name} · {channel} · <time dateTime={new Date(task.receivedAt).toISOString()} title={taskTimestamp(task.receivedAt)}>{taskAge(task.receivedAt, now)}</time></small>
        {expanded && contact && <small className="cct-customer-phone">{contact}</small>}
      </div>
      {inline ? <button type="button" className="cct-expand" aria-expanded={expanded} aria-label={expanded ? "Collapse task" : "Expand task"} onClick={() => setExpanded((value) => !value)}>
        {expanded ? <ChevronUp /> : <ChevronDown />}</button>
        : <button type="button" className="cct-open" aria-haspopup="dialog" aria-label={`Task details: ${task.title}`} onClick={open}><Info aria-hidden="true" />Details</button>}
    </header>
    {!expanded && status && <p className={`cbc-status cbc-status-${status.tone}`}>{status.tone === "done" ? <CheckCircle2 aria-hidden="true" /> : status.tone === "warning" ? <AlertTriangle aria-hidden="true" /> : <Clock3 aria-hidden="true" />}{status.text}</p>}
    <div className="cct-card-status">
      <span>{done ? `Completed by ${task.completedBy?.name || "Staff"}` : task.owner ? `Claimed by ${task.owner.name}` : "Unclaimed"}</span>
      {taskButtons()}
    </div>
    {conversationLink}
    </>}
    {expanded && <PopupFooterSlot.Provider value={inline ? footerSlot : null}><div className="cct-card-body">
      {sends?.looks.map((look, index) => <div key={index}>{look.send.items.map((item, at) => <PopupMessage key={at} label={popupSendLabel(item)}>{item.text}{item.files?.map((file) => <a key={file.url} className="cct-conversation-link" href={file.url} target="_blank" rel="noreferrer">{file.name}</a>)}</PopupMessage>)}
        {popupSendNote(look) ? <p className="cct-feedback">{popupSendNote(look)}</p> : null}</div>)}
      {!bookingLed && <>
        <PopupRequest kicker={call ? call.provider === "openphone" ? "Phone call" : "AI call" : "email" in task ? "Email" : "Customer request"} title={task.title} />
        {task.sourceText?.trim() && <PopupMessage label={call ? call.provider === "openphone" ? "Call evidence" : "Caller evidence" : "email" in task ? "Customer email" : askerFirst ? `${askerFirst} asked` : "Customer message"}>{"email" in task && task.email.bodyFormat === "html"
          ? <div className="cct-verbatim" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(task.sourceText, { USE_PROFILES: { html: true }, FORBID_ATTR: ["style", "color", "bgcolor"] }) }} />
          : call ? <span className="cct-verbatim">{task.sourceText}</span> : `“${askedBy?.request || task.sourceText.trim()}”`}</PopupMessage>}
        {taskLaterMessages(task).map((entry) => <PopupMessage key={`${entry.at}-${entry.text}`} label={`Later message · ${new Date(entry.at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`}>{`“${entry.text.trim()}”`}</PopupMessage>)}
        <PopupCallout tone={handledAt !== null ? "instinct" : done ? "done" : "todo"}
          title={handledAt !== null ? "Completed by Instinct" : done ? `Completed by ${task.completedBy?.name || "staff"}` : "Needs staff · not handled by Instinct"}
          lines={done && task.completionNote ? [task.completionNote] : []}>{checklist}</PopupCallout>
      </>}
      {manual && <ManualBookingNotice task={task} manual={manual} />}
      {(!call || call.provider === "vapi") && !("email" in task) && (parts.length > 0
        ? <OwnActions><ClaudeBookingChangePanel task={task} manual={manual} /></OwnActions> : <ClaudeBookingChangePanel task={task} manual={manual} />)}
      {parts.length > 0 && <ChangePartPanels parts={parts} />}
      {bookingLed && task.items.length > 1 && <section className="cct-block"><h5>Everything in this request</h5>{checklist}</section>}
      <details className="cct-details cct-activity"><summary><span><History aria-hidden="true" />Activity ({history.length})</span><ChevronDown /></summary>
        <div className="cct-activity-body">
          {instinct && <InstinctStepsList record={instinct.record} />}
          <ul className="cct-log">{history.map((entry, index) => <li key={index}><time dateTime={new Date(entry.at).toISOString()}>{taskTimestamp(entry.at)}</time><span>{entry.text}</span></li>)}</ul>
          {!call && <p className="cct-activity-reply"><b>Reply to the customer · {customerTaskReplyStatus(task.reply.status)}</b>{"\n"}{task.reply.text}</p>}
        </div>
      </details>
    </div></PopupFooterSlot.Provider>}
    {error && !confirmOpen && <p className="cct-feedback" role="alert">{error}</p>}
    {inline && expanded && <footer className="cct-popup-foot">{"call" in task ? <CustomerTaskCallEvidence task={task} />
      : <button type="button" className="cct-conversation-link" disabled={!canOpenConversation} onClick={() => { if (canOpenConversation && onOpenConversation) onOpenConversation(task); }}>
        <MessageCircle aria-hidden="true" />Open conversation</button>}
      <div className="cct-popup-actions"><span className="cct-popup-slot" ref={setFooterSlot} />{taskButtons(true)}{sends?.looks.map((look, index) => <PopupSendButtons key={index} look={look} />)}</div></footer>}
    <Dialog open={confirmOpen} onOpenChange={(open) => { if (!busy) setConfirmOpen(open); }}>
      <DialogContent className="cct-confirm-dialog" {...look}><DialogTitle><AlertTriangle aria-hidden="true" className="cct-confirm-icon" />Confirm task completion</DialogTitle>
        <DialogDescription className="sr-only">Staff confirmation only</DialogDescription>
        <TaskCompletionConfirm task={task} note={note} pending={busy} error={error} allowed={canComplete}
          onNote={setNote} onCancel={() => setConfirmOpen(false)} onConfirm={() => {
            if (!canComplete || busy) return; // the popup only calls this once its confirmation box is ticked
            void update(async () => { await actions.complete(task.id, note.trim()); setConfirmOpen(false); });
          }} />
      </DialogContent>
    </Dialog>
    {!inline && <Dialog open={popupOpen} onOpenChange={setPopupOpen}>
      <DialogContent className="cct-task-popup" {...look} onOpenAutoFocus={focusPopup} onEscapeKeyDown={keepPopupForEditor}>
        <DialogTitle className="sr-only">Task: {task.title}</DialogTitle>
        <DialogDescription className="sr-only">{name} · {channel}</DialogDescription>
        {popupOpen && <TaskCard task={task} callerId={callerId} pending={pending} actions={actions} placement={placement} now={now} defaultExpanded
          onOpenConversation={onOpenConversation ? (opened) => { setPopupOpen(false); onOpenConversation(opened); } : undefined} />}
      </DialogContent>
    </Dialog>}
  </article>;
}

/** Baseboard Tasks page (owner, 2026-12-18): opens a task in the same popup a task card opens, with the same card,
 *  the same Claim / Take over / Mark done buttons, booking change panel and conversation link. */
export function CustomerTaskPopup({ task, open, onOpenChange }: { task: CustomerTask; open: boolean; onOpenChange: (open: boolean) => void }) {
  const context = useCustomerTasks();
  const look = useTaskPopupLook();
  const name = task.customerName || ("call" in task && task.call.provider === "openphone" ? "Caller" : "Customer");
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="cct-task-popup" {...look} onOpenAutoFocus={focusPopup} onEscapeKeyDown={keepPopupForEditor}>
      <DialogTitle className="sr-only">Task: {task.title}</DialogTitle>
      <DialogDescription className="sr-only">{name}</DialogDescription>
      {open && <TaskCard task={task} callerId={context.callerId} pending={context.pendingIds.has(task.id)} actions={context.actions} defaultExpanded
        onOpenConversation={context.onOpenConversation ? (opened) => { onOpenChange(false); context.onOpenConversation!(opened); } : undefined} />}
    </DialogContent>
  </Dialog>;
}

/** The popup header's age in words ("6 days ago"; the list keeps its short "6d"). */
function popupAge(value: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - value) / 60_000);
  const say = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  return minutes < 1 ? "Just now" : minutes < 60 ? say(minutes, "minute") : minutes < 1440 ? say(Math.floor(minutes / 60), "hour") : say(Math.floor(minutes / 1440), "day");
}
/** Up to two initials for the popup's customer badge, from words only ("Dana (Staging Test)" → "DS"). */
const initials = (name: string) => name.split(/[^A-Za-z\u00C0-\u024F'’-]+/).filter(word => /^[A-Za-z\u00C0-\u024F]/.test(word)).slice(0, 2).map(word => word[0]!.toUpperCase()).join("") || "?";
/** A US number reads as (202) 555-0104 in the popup header; anything else (email, other countries) as stored. */
const displayContact = (contact: string) => { const us = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(contact); return us ? `(${us[1]}) ${us[2]}-${us[3]}` : contact; };
/** The popup itself takes focus when it opens (not its first link or button, which would show a focus ring). */
const focusPopup = (event: Event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true }); };
/** An editor opened from the popup (Edit booking) closes on Escape by itself; Escape then leaves the task popup open, as before the popup. */
const keepPopupForEditor = (event: KeyboardEvent) => { if (document.querySelector(".cct-task-popup .bcx-backdrop")) event.preventDefault(); };
