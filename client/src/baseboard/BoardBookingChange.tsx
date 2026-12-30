// Board card (owner-approved text card, 2026-12-18): a booking change Maya set up, right on the card. Current and proposed
// appointment side by side; Edit (the task popup), Deny and Approve on the card while it waits for an OK; "Was / Moved to"
// and the green Approved line after. Uses the exact approve and dismiss steps of the task popup (ClaudeBookingChangePanel);
// every later step (Check again, the customer confirmation) stays in the popup.
import { useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { formatArrivalWindow, formatBookingTime, type BookingActionView } from "@shared/claudeBookingActions";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { actionOf, approvedTeamNotice, errorText, plainReason, useManualBookingChange, type ManualBookingChange } from "@/components/ClaudeBookingChangePanel";
import { CardButton, CardCompare, CardRows, CardSlot, DoneLine, type Slot } from "./BoardCard";
import { ChangeStrip } from "./ChangeCard";
import type { ChangeStripData } from "./changeCardModel";

const longDay = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" })
  .format(new Date(`${date}T12:00:00.000Z`));
const hours = (time: string | null, window: { start: string; end: string } | null) => window ? formatArrivalWindow(window) : time ? formatBookingTime(time) : null;
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** The appointment boxes and rows for this change (from the record and LeadFlow's own check only). */
function changeView(view: BookingActionView): { compare?: { from: Slot; to: Slot }; single?: Slot; rows?: Array<[ReactNode, ReactNode]> } {
  const { record, assessment } = view;
  const request = record.request, execution = record.execution, visit = assessment?.visit ?? null;
  const done = record.status !== "proposed" && execution;
  if (request.type === "book_again") {
    const plan = done ? null : assessment?.bookAgain;
    if (done && execution.expected.date) return { single: { label: "New booking", day: longDay(execution.expected.date), time: hours(execution.expected.time, execution.expected.arrivalWindow),
      team: execution.bookAgain?.teamName ?? "Unassigned", tone: "new" } };
    return plan ? { single: { label: "Proposed booking", day: longDay(plan.date), time: hours(plan.time, plan.arrivalWindow),
      team: [plan.team?.name ?? "Unassigned", money(plan.priceCents)].join(" · "), tone: "new" } } : {};
  }
  if (request.type === "reschedule_visit") {
    if (done && !execution.expected.cancelled && execution.expected.date) return { compare: {
      from: { label: "Was", day: longDay(execution.previous.date), time: hours(execution.previous.time, null) },
      to: { label: "Moved to", day: longDay(execution.expected.date), time: hours(execution.expected.time, execution.expected.arrivalWindow), tone: "new" } } };
    if (!visit || !request.newDate) return {};
    return { compare: {
      from: { label: "Current appointment", day: longDay(visit.date), time: hours(visit.time, visit.arrivalWindow), team: visit.teamName },
      to: { label: "Proposed appointment", day: longDay(request.newDate), time: hours(visit.arrivalWindow ? null : request.newTime ?? visit.time, visit.arrivalWindow),
        team: visit.teamName, tone: "new" } } };
  }
  const when = done ? { date: execution.previous.date, time: execution.previous.time, window: null } : visit ? { date: visit.date, time: visit.time, window: visit.arrivalWindow } : null;
  if (!when) return {};
  if (request.type === "cancel_visit" || request.type === "skip_visit") {
    const word = request.type === "cancel_visit" ? (done ? "Cancelled" : "Cancel this cleaning") : (done ? "Skipped" : "Skip this cleaning");
    return { single: { label: word, day: longDay(when.date), time: hours(when.time, when.window), team: done ? null : visit?.teamName, tone: "gone" } };
  }
  const rows: Array<[ReactNode, ReactNode]> = [["Cleaning", [longDay(when.date), hours(when.time, when.window)].filter(Boolean).join(" · ")]];
  if (request.type === "update_instructions") {
    if (request.instructions?.trim()) rows.push(["Instructions", request.instructions.trim()]);
    if (request.extras?.length) rows.push(["Extras", request.extras.map(item => `${item.action === "add" ? "Add" : "Remove"} ${item.label}${item.quantity > 1 ? ` ×${item.quantity}` : ""}`).join(", ")]);
  }
  if (request.type === "reassign_team") rows.push(["Team", <>{visit?.teamName && visit.teamName !== request.teamName ? <s>{visit.teamName}</s> : null}{visit?.teamName && visit.teamName !== request.teamName ? " → " : ""}{request.teamName ?? "New team"}</>]);
  if (request.scope === "future") rows.push(["Applies to", "This and every later cleaning"]);
  return { rows };
}

/**
 * The change card's strip for a move, skip, cancel or new team (owner-approved demo 2026-12-30): the old date crossed out,
 * the new one in green; while it waits for an OK, the proposed one dashed. Null for other changes (they keep their rows).
 */
export function bookingChangeStrip(view: BookingActionView): ChangeStripData | null {
  const { record, assessment } = view;
  const request = record.request, execution = record.execution, visit = assessment?.visit ?? null;
  const done = record.status !== "proposed" && execution;
  if (request.type === "reschedule_visit") {
    if (done && !execution.expected.cancelled && execution.expected.date) return {
      from: { label: "Was", date: execution.previous.date, time: hours(execution.previous.time, null), tone: "off" },
      to: { label: "Moved to", date: execution.expected.date, time: hours(execution.expected.time, execution.expected.arrivalWindow), tone: "new" } };
    if (done || !visit || !request.newDate) return null;
    return { from: { label: "Now", date: visit.date, time: hours(visit.time, visit.arrivalWindow), tone: "plain" },
      to: { label: "Proposed", date: request.newDate, time: hours(visit.arrivalWindow ? null : request.newTime ?? visit.time, visit.arrivalWindow), tone: "ask" } };
  }
  if (request.type === "cancel_visit" || request.type === "skip_visit") {
    const when = done ? { date: execution.previous.date, time: execution.previous.time, window: null } : visit ? { date: visit.date, time: visit.time, window: visit.arrivalWindow } : null;
    if (!when?.date) return null;
    const word = request.type === "cancel_visit" ? (done ? "Cancelled" : "To cancel") : (done ? "Skipped" : "To skip");
    return { from: { label: word, date: when.date, time: hours(when.time, when.window), tone: done ? "off" : "ask" }, to: null };
  }
  if (request.type === "reassign_team" && request.teamName) {
    const was = visit?.teamName && visit.teamName !== request.teamName ? visit.teamName : null;
    return { from: { label: done ? "Was" : "Now", kind: "team", text: was ?? "Current team", tone: done ? "off" : "plain" },
      to: { label: done ? "New team" : "Proposed", kind: "team", text: request.teamName, tone: done ? "new" : "ask" } };
  }
  return null;
}

/** Another change of the same card (one request, one card; owner-approved 2026-12-29), with its own Edit / Deny / Approve. */
export function BoardChangePart({ part, view, onEdit }: { part: CustomerTask; view: BookingActionView; onEdit: () => void }) {
  const manual = useManualBookingChange(part, view);
  return <div className="bcd-part" role="group" aria-label={part.title}>
    <p className="bcd-fine"><b>{part.title}</b></p>
    <BoardBookingChange task={part} view={view} manual={manual} onEdit={onEdit} />
  </div>;
}

export function BoardBookingChange({ task, view, manual, onEdit }: { task: CustomerTask; view: BookingActionView; manual: ManualBookingChange; onEdit: () => void }) {
  const utils = trpc.useUtils();
  const dismiss = trpc.claudeCustomerTasks.dismissBookingAction.useMutation();
  const execute = trpc.claudeCustomerTasks.executeBookingAction.useMutation();
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const { record, assessment } = view;
  const shown = changeView(view);
  const run = async (kind: "approve" | "deny", request: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(kind); setError("");
    try { await request(); }
    catch (caught) { setError(errorText(caught)); }
    finally {
      busyRef.current = false; setBusy(null);
      try { await Promise.all([utils.claudeCustomerTasks.bookingActionVersions.invalidate(), utils.claudeCustomerTasks.list.invalidate()]); } catch { /* next refresh */ }
    }
  };
  const bookAgain = record.request.type === "book_again";
  const plan = assessment?.bookAgain;
  const blocking = (assessment?.manualReasons ?? []).map(plainReason);
  const ready = bookAgain ? Boolean(plan && blocking.length === 0)
    : Boolean(view.enabled && assessment?.executable && assessment.visit);
  const approve = () => void run("approve", () => bookAgain
    ? execute.mutateAsync({ id: task.id, revision: record.revision, jobId: plan!.sourceBookingId, availabilityConfirmed: false })
    : execute.mutateAsync({ id: task.id, revision: record.revision, jobId: assessment!.visit!.jobId, availabilityConfirmed: true,
      ...(record.request.type === "update_instructions" ? { teamNotice: approvedTeamNotice(record.request, assessment!, task.customerName) } : {}) }));
  const canApprove = !manual || manual.source === "both";
  const execution = record.execution;
  const byInstinct = record.autopilot?.outcome === "resolved";
  const waiting = record.status === "proposed" && record.autopilot?.outcome !== "resolved";
  const after = execution && record.status !== "proposed";
  const followUp = after && (record.status === "executed" || record.status === "verification_failed") ? "Changed, but not checked yet. Open the task to check it."
    : after && record.status === "verified" && record.confirmation?.status === "ready" ? `${task.customerName?.split(/\s+/)[0] || "The customer"} hasn't been texted yet. Open the task to send the confirmation.`
    : after && record.confirmation?.status === "uncertain" ? "The confirmation may have been sent. Open the task to check." : null;
  const strip = bookingChangeStrip(view);
  // With the strip, the team row would say the same thing twice.
  const rows = strip && record.request.type === "reassign_team" ? shown.rows?.filter(([label]) => label !== "Team") : shown.rows;
  return <>
    {strip ? <ChangeStrip strip={strip} /> : <>
      {shown.compare && <CardCompare from={shown.compare.from} to={shown.compare.to} />}
      {shown.single && <CardSlot slot={shown.single} visit />}
    </>}
    {rows && rows.length > 0 && <CardRows rows={rows} facts />}
    {waiting && blocking.map(reason => <p key={reason} className="bcd-fine">{reason}</p>)}
    {followUp && <p className="bcd-fine">{followUp}</p>}
    {error && <p className="bcd-error" role="alert">{error}</p>}
    {waiting && canApprove && <div className="bcd-foot">
      <CardButton disabled={busy !== null} onClick={onEdit}>Edit</CardButton>
      <CardButton disabled={busy !== null} onClick={() => void run("deny", () => dismiss.mutateAsync({ id: task.id, revision: record.revision }))}>
        {busy === "deny" ? <Loader2 className="animate-spin" /> : null}Deny</CardButton>
      <CardButton primary disabled={busy !== null || !ready} title={!view.enabled && !bookAgain ? "Booking changes are switched off" : undefined} onClick={approve}>
        {busy === "approve" ? <Loader2 className="animate-spin" /> : null}{actionOf(bookAgain ? null : record.request.type) ? "Approve" : "Approve booking"}</CardButton>
    </div>}
    {after && (byInstinct
      ? <DoneLine label="Handled" name="Maya" agent at={execution.at} />
      : <DoneLine label="Approved" name={execution.by.name} at={execution.at} />)}
  </>;
}
