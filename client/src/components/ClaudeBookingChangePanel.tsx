import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, CheckCircle2, ExternalLink, Loader2, RefreshCw, Send } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { looksLikeBookingChange } from "@shared/bookingChangeClaims";
import {
  formatArrivalWindow, formatBookingTime, isVisitChangeType, TEAM_LANGUAGE_NAMES, TEAM_TEXT_NOT_TODAY_NOTE, teamNoticeDraft,
  type BookingActionAssessment, type BookingActionRecord, type BookingActionRequest, type BookingActionType, type BookingActionView, type BookingActionVisit,
  type TeamLanguage,
} from "@shared/claudeBookingActions";
import { ADDED_STEP_ID, changePartIdOf, type CustomerTask } from "@shared/claudeCustomerTasks";
import "./claude-booking-change.css";
import { instinctHeadline, instinctOutcome, instinctOutcomes, type InstinctState } from "./InstinctCompletion";
import { FooterActions, OwnActions, PopupCallout, PopupDetails, PopupMessage, PopupRequest, longWhen, type PopupRow } from "./TaskPopupLayout";
import { BookAgainDialog } from "./BookAgainDialog";
import { agentRequest } from "@shared/agentRequest";
export { InstinctCompactCard, instinctOutcome } from "./InstinctCompletion";

/** Booking changes on SMS customer task cards: ONE card for every action type (owner-approved unified design,
 * 2026-11-29), for Claude's proposals and staff set-ups alike. Tasks without a booking change only show the optional
 * "Set up booking change" link; every existing manual control keeps working. */
const background = { trpc: { context: { batch: "background" } } } as const;
const shortDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })
  .format(new Date(`${date}T12:00:00.000Z`));

/** Only LeadFlow's own booking-change messages reach the screen; database and other server errors never do. */
class PanelMessage extends Error {}
const OWN_MESSAGE_CODES = new Set(["CONFLICT", "NOT_FOUND", "PRECONDITION_FAILED"]);
const SOMETHING_WENT_WRONG = "Something went wrong. Nothing was repeated. Refresh the task and check its status before trying again.";
function ownMessage(error: unknown): string | null {
  if (error instanceof PanelMessage) return error.message;
  const data = (error as { data?: { code?: string } })?.data;
  if (data?.code === "FORBIDDEN" || data?.code === "UNAUTHORIZED") return "You need booking access to do this.";
  if (data?.code && OWN_MESSAGE_CODES.has(data.code) && error instanceof Error && error.message) return error.message;
  return null;
}
export function errorText(error: unknown): string {
  return ownMessage(error) ?? SOMETHING_WENT_WRONG;
}
type ConfirmationSteps = {
  begin: () => Promise<{ sessionId: number; text: string }>;
  send: (reserved: { sessionId: number; text: string }) => Promise<{ smsSent?: boolean; duplicate?: boolean }>;
  finish: (outcome: "sent" | "failed") => Promise<unknown>;
};
/** "Send confirmation": reserve, send once, record the outcome once. A failure says whether the text may have gone out. */
export async function sendBookingConfirmation(steps: ConfirmationSteps): Promise<void> {
  let reserved: { sessionId: number; text: string };
  try { reserved = await steps.begin(); }
  catch (caught) { throw new PanelMessage(ownMessage(caught) ?? "The confirmation was not sent. Refresh the task and try again."); }
  let outcome: "sent" | "failed" = "failed";
  let sendFailed = false;
  try {
    const sent = await steps.send(reserved);
    outcome = sent.duplicate || sent.smsSent ? "sent" : "failed";
  } catch { sendFailed = true; }
  try { await steps.finish(outcome); }
  catch {
    throw new PanelMessage(outcome === "sent"
      ? "The confirmation was sent, but saving that failed. Don't send it again: refresh the task in two minutes and choose \"It was sent\"."
      : "The confirmation may not have been sent, and its status could not be saved. Refresh the task in two minutes and check the conversation before choosing.");
  }
  if (sendFailed) throw new PanelMessage("The confirmation may not have been sent. Check the conversation before trying again.");
  if (outcome === "failed") throw new PanelMessage("The confirmation was not sent. Check the conversation, then try again.");
}

// Texts, and (owner-approved 2026-12-03) Madison's calls with the caller's number. Staff (Quo) calls and email: no booking changes.
const isSmsTask = (task: CustomerTask) => !("email" in task) && ("call" in task
  ? task.call.provider === "vapi" && typeof task.customerPhone === "string" && task.customerPhone.length > 0
  : Number.isSafeInteger(task.sessionId));
/** The card's booking change, if any. One shared request for every card (same cache entry) lists the tasks that have
 * a booking change with a fingerprint of each record; only those cards load their details, and they reload only when
 * their own record changed. Ordinary task cards make no booking-change request. Safe to call from several places. */
export function useBookingChange(task: CustomerTask, expanded = false) {
  const sms = isSmsTask(task);
  const utils = trpc.useUtils();
  const versions = trpc.claudeCustomerTasks.bookingActionVersions.useQuery(undefined, { enabled: sms, staleTime: 30_000, refetchOnWindowFocus: false, retry: false, ...background });
  const version = sms ? versions.data?.[String(task.id)] ?? null : null;
  const hasRecord = version !== null;
  // Keyed by the record's fingerprint, outside the task-list cache: the existing "refresh every task" after any task
  // update does not reload it; it reloads only when this booking change itself changed (or after 60 s on refocus).
  const view = useQuery({
    queryKey: ["claudeBookingChange", task.id, version],
    queryFn: () => utils.client.claudeCustomerTasks.bookingAction.query({ id: task.id }, { context: { batch: "background" } }),
    enabled: hasRecord, staleTime: 60_000, refetchOnWindowFocus: true, retry: false, placeholderData: previous => previous,
    // "Sending" turns into "may have been sent" after two minutes without any write: check again while it lasts.
    refetchInterval: query => query.state.data?.record.confirmation?.status === "sending" || query.state.data?.record.teamNotice?.status === "sending" ? 30_000 : false,
  });
  // Dismissed proposals (Activity history), only while the card is open; reloads when this task's booking change changes.
  const dismissed = useQuery({
    queryKey: ["claudeBookingChangeDismissed", task.id, version],
    queryFn: () => utils.client.claudeCustomerTasks.dismissedBookingActions.query({ id: task.id }, { context: { batch: "background" } }),
    // staleTime 0: "no booking change" before and after a dismissal share one key, so a key change always reloads.
    enabled: sms && expanded, staleTime: 0, refetchOnWindowFocus: false, retry: false, placeholderData: previous => previous,
  });
  return { sms, version, hasRecord, versions, view, data: hasRecord ? (view.data ?? null) : null, dismissed: dismissed.data ?? [] };
}

// ───────────── One request, one card (owner-approved 2026-12-29): a card's other booking changes ─────────────
/** The card as each of its other changes sees it: same customer, owner and status, with that change's own number and step. */
export function changePartTasks(task: CustomerTask): CustomerTask[] {
  return task.items.flatMap(item => {
    const id = changePartIdOf(item.id);
    return id === null ? [] : [{ ...task, id, title: item.title, items: [item], ...(ADDED_STEP_ID.test(item.id) ? { sourceText: item.evidenceQuote } : {}) } as CustomerTask];
  });
}
/** Each of those changes with its details, from the same shared list and the same cache entries as useBookingChange. */
export function useChangeParts(task: CustomerTask): Array<{ part: CustomerTask; data: BookingActionView }> {
  const parts = isSmsTask(task) ? changePartTasks(task) : [];
  const utils = trpc.useUtils();
  const versions = trpc.claudeCustomerTasks.bookingActionVersions.useQuery(undefined, { enabled: parts.length > 0, staleTime: 30_000, refetchOnWindowFocus: false, retry: false, ...background });
  const views = useQueries({ queries: parts.map(part => {
    const version = versions.data?.[String(part.id)] ?? null;
    return { queryKey: ["claudeBookingChange", part.id, version], enabled: version !== null, staleTime: 60_000, retry: false,
      queryFn: () => utils.client.claudeCustomerTasks.bookingAction.query({ id: part.id }, { context: { batch: "background" } }) };
  }) });
  return parts.flatMap((part, index) => {
    const data = versions.data?.[String(part.id)] ? views[index]?.data as BookingActionView | null | undefined : null;
    return data ? [{ part, data }] : [];
  });
}
/** The popup's own block for each of those changes: the same steps as the first one, with its buttons under it. */
export function ChangePartPanels({ parts }: { parts: Array<{ part: CustomerTask; data: BookingActionView }> }) {
  return <>{parts.map(({ part, data }) => <ChangePartPanel key={part.id} part={part} data={data} />)}</>;
}
function ChangePartPanel({ part, data }: { part: CustomerTask; data: BookingActionView }) {
  const manual = useManualBookingChange(part, data);
  return <section className="cct-block" aria-label={`Also in this request: ${part.title}`}><h5>Also in this request</h5>
    {manual && <ManualBookingNotice task={part} manual={manual} />}
    <OwnActions><ClaudeBookingChangePanel task={part} manual={manual} /></OwnActions></section>;
}

/** A booking change LeadFlow cannot make: the customer's booking is in Launch27, or which system it is in is not clear.
 * null = native LeadFlow (or not a booking change), so the existing approve, execute and verify workflow applies. */
/** "both" = bookings in both systems: notice shown, and a native appointment can still be changed by the native workflow. */
export type ManualBookingChange = { source: "launch27" | "both" | "unknown"; launch27BookingIds: number[] } | null;
const launch27BookingUrl = (id: number) => `https://maidsinblack.launch27.com/admin/bookings/${id}`;
/** A record for a native visit (executable, or already changed by LeadFlow) keeps the native workflow. */
const nativeRecord = (view: BookingActionView | null) => Boolean(view && (view.record.status !== "proposed" || (view.assessment?.executable && view.assessment.visit)));
/** Pure decision, tested on its own. Anything other than a confirmed native booking is manual. */
export function manualBookingChange(task: CustomerTask, view: BookingActionView | null,
  source: { source: "native" | "launch27" | "both" | "unknown"; launch27BookingIds: number[] } | null | undefined, sourceFailed: boolean): ManualBookingChange {
  if (!needsBookingSource(task, view) || view?.record.request.type === "book_again") return null;
  if (sourceFailed) return { source: "unknown", launch27BookingIds: [] };
  if (!source || source.source === "native") return null;
  return { source: source.source, launch27BookingIds: source.launch27BookingIds };
}
/** Only OPEN booking-change cards without a native record need to know the booking system; completed tasks never ask. */
export const needsBookingSource = (task: CustomerTask, view: BookingActionView | null) => task.status !== "done" && !nativeRecord(view)
  && Boolean(view || looksLikeBookingChange(task.title, task.sourceText, ...task.items.map(item => item.title)));
/** Which booking system this customer's visits are in. One shared request (one cache entry) answers every card on screen,
 * like the shared booking-change list; a card never makes its own lookup. A new task missing from the answer asks the
 * shared request again once. */
export function useManualBookingChange(task: CustomerTask, view: BookingActionView | null): ManualBookingChange {
  const relevant = needsBookingSource(task, view);
  const sources = trpc.claudeCustomerTasks.bookingSources.useQuery(undefined, { enabled: relevant, staleTime: 120_000, refetchOnWindowFocus: false, retry: false, ...background });
  const entry = sources.data?.[String(task.id)];
  const answered = sources.data !== undefined, missing = relevant && answered && !entry;
  useEffect(() => {
    if (missing) void sources.refetch({ cancelRefetch: false }); // shared and de-duplicated: one request however many cards ask
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, task.id]);
  return relevant ? manualBookingChange(task, view, entry, sources.isError) : null;
}
const changeKind = (text: string) => /\bcancel/i.test(text) ? "cancellation" : /\bskip/i.test(text) ? "skipped appointment"
  : /\bfrequen|\bbi-?weekly\b|\bevery (other|two|three|four|2|3|4) weeks?\b|\bmonthly\b/i.test(text) ? "frequency change"
  : /\bpause/i.test(text) ? "pause" : /\breschedul|\bpostpone|\bmove\b|\bdifferent (day|date|time)\b/i.test(text) ? "reschedule" : "booking change";
/** One line for the collapsed card. */
export const manualBookingStatus = (manual: NonNullable<ManualBookingChange>) => ({ tone: "warning" as const,
  text: manual.source === "launch27" ? "Manual action required — Launch27" : manual.source === "both" ? "Check booking — Launch27 and LeadFlow"
    : "Manual action required — booking system not confirmed" });
/** Shown on every booking-change card that LeadFlow cannot change itself. Never shows a success or verified status. */
export function ManualBookingNotice({ task, manual }: { task: CustomerTask; manual: NonNullable<ManualBookingChange> }) {
  const kind = changeKind([task.title, task.sourceText, ...task.items.map(item => item.title)].join(" \n "));
  const l27 = manual.source === "launch27";
  return <section className="cbc-manual" role="status" aria-label="Manual action required">
    <p className="cbc-manual-title"><AlertTriangle aria-hidden="true" />{manualBookingStatus(manual).text}</p>
    <p className="cbc-manual-text">The {kind} has <strong>NOT</strong> been made automatically. {l27
      ? "Make the change in Launch27, then close this task."
      : manual.source === "both" ? `This customer has bookings in Launch27 and LeadFlow. A Launch27 booking must be changed by hand in Launch27${"call" in task || "email" in task ? "" : "; a LeadFlow booking can be changed below"}.`
      : "LeadFlow could not confirm where this booking is. Check Launch27 and make the change by hand, then close this task."}</p>
    {manual.launch27BookingIds.map(id => <a key={id} className="cbc-manual-link" href={launch27BookingUrl(id)} target="_blank" rel="noopener noreferrer">
      <ExternalLink aria-hidden="true" />Open booking {id} in Launch27</a>)}
    {!manual.launch27BookingIds.length && <p className="cbc-muted">No Launch27 booking link was found. Search for the customer in Launch27.</p>}
  </section>;
}

type StatusTone = "pending" | "done" | "warning";
/** One short line for the collapsed card (null when there is no booking change). */
export function bookingChangeStatus(view: BookingActionView | null, taskDone = false, closedByAi = false): { tone: StatusTone; text: string } | null {
  if (!view) return null;
  const { record, assessment } = view;
  const confirmation = record.confirmation;
  // Autonomous booking actions: what Instinct did is the first thing staff see (wording: owner's visual upgrade, 2026-12-01).
  // Handled by Instinct: green. Closed by the AI when fully done; kept open (Awaiting review) when a warning needs staff.
  if (record.autopilot?.outcome === "resolved") return { tone: "done", text: taskDone ? (closedByAi ? "Handled by Instinct · Closed" : "Handled by Instinct · Reviewed") : "Handled by Instinct · Awaiting review" };
  if (record.autopilot?.outcome === "open") return record.execution ? { tone: "warning", text: "Partially handled by Instinct · staff action needed" }
    : { tone: "warning", text: "Instinct couldn't make this change · staff needed" };
  if (record.autopilot?.outcome === "not_run" && record.status === "proposed") return { tone: "warning", text: "Not done automatically · needs staff" };
  if (record.status === "proposed") return assessment && !assessment.executable ? { tone: "warning", text: "Booking change needs review" } : { tone: "pending", text: "Awaiting approval" };
  if (record.status === "executed" || record.status === "verification_failed") return { tone: "warning", text: "Changed · not verified yet" };
  const notice = record.teamNotice?.status;
  if (notice === "failed" || notice === "not_sent") return { tone: "warning", text: "Verified · Team text not sent" };
  if (notice === "uncertain") return { tone: "warning", text: "Verified · Team text may have been sent" };
  if (record.status === "verified") {
    if (confirmation?.status === "uncertain") return { tone: "warning", text: "Confirmation may have been sent" };
    if (confirmation?.status === "sending") return { tone: "pending", text: "Verified · Sending confirmation" };
    return { tone: "done", text: "Verified · Confirmation pending" };
  }
  return { tone: "done", text: `Verified · ${confirmation?.status === "sent" ? "Confirmation sent" : "No confirmation needed"}` };
}
/** Booking-change history for the card's Activity history. */
export function bookingChangeHistory(record: BookingActionRecord | null | undefined): Array<{ at: number; text: string }> {
  return (record?.history ?? []).map(entry => ({ at: entry.at,
    text: `Booking change ${entry.action.replace(/_/g, " ")}${entry.actor ? ` · ${entry.actor.name}` : ""}${entry.note ? ` · ${entry.note}` : ""}` }));
}

// ───────────── One booking-change card for every action (owner-approved unified design, 2026-11-29) ─────────────
// Claude's proposals and staff set-ups use the same card: Action → Appointment → only that action's fields → a summary
// of the result → only the relevant notes → one Approve button. Fields are edited on the card and saved automatically
// with the existing edit step; approval, execution, verification and confirmation use the existing steps unchanged.
// A future action type is added to ACTIONS and to its fields and summary below; it never gets a screen of its own.
type ActionType = BookingActionRequest["type"];
const ACTIONS: Array<{ type: ActionType; label: string; approve: string; done: string }> = [
  { type: "reschedule_visit", label: "Reschedule", approve: "Approve reschedule", done: "Rescheduled" },
  { type: "cancel_visit", label: "Cancel", approve: "Approve cancellation", done: "Cancelled" },
  { type: "skip_visit", label: "Skip appointment", approve: "Approve skip", done: "Skipped" },
  { type: "update_instructions", label: "Update cleaning instructions", approve: "Approve instructions", done: "Instructions updated" },
  { type: "reassign_team", label: "Change team", approve: "Approve team change", done: "Team changed" },
];
export const actionOf = (type: ActionType | null) => ACTIONS.find(action => action.type === type) ?? null;
const visitWhen = (date: string, time: string | null, window: { start: string; end: string } | null) =>
  `${shortDate(date)} · ${window ? formatArrivalWindow(window) : time ? formatBookingTime(time) : "time not set"}`;
/** Cancel works on a booking's own appointment; reschedule (owner, 2026-11-30) and the other actions on any upcoming appointment. */
const visitsFor = (type: ActionType | null, visits: BookingActionVisit[]) => type === "cancel_visit" ? visits.filter(visit => !visit.continuation) : visits;

type Draft = { type: ActionType | null; jobId: number | null; visitDate: string; newDate: string; newTime: string;
  instructions: string; scope: "visit" | "future"; teamId: number | null; teamName: string | null; evidenceQuote: string | null;
  teamTranslations: BookingActionRequest["teamTranslations"] | null; teamMessage: BookingActionRequest["teamMessage"] | null };
const draftOf = (request: BookingActionRequest | null): Draft => ({ type: request?.type ?? null, jobId: request?.jobId ?? null, visitDate: request?.visitDate ?? "",
  newDate: request?.newDate ?? "", newTime: request?.newTime ?? "", instructions: request?.instructions ?? "", scope: request?.scope ?? "visit",
  teamId: request?.teamId ?? null, teamName: request?.teamName ?? null, evidenceQuote: request?.evidenceQuote ?? null,
  teamTranslations: request?.teamTranslations ?? null, teamMessage: request?.teamMessage ?? null });
function requestOf(draft: Draft, visit: BookingActionVisit | undefined): BookingActionRequest {
  const type = draft.type!;
  const base = { type, visitDate: draft.visitDate, jobId: draft.jobId, newDate: null, newTime: null, evidenceQuote: draft.evidenceQuote };
  if (type === "reschedule_visit") return { ...base, newDate: draft.newDate || null, newTime: visit?.arrivalWindow ? null : draft.newTime || null,
    ...(draft.scope === "future" ? { scope: "future" as const } : {}) };
  if (!isVisitChangeType(type)) return base;
  return { ...base, scope: draft.scope, instructions: type === "update_instructions" ? draft.instructions.trim() || null : null,
    teamId: type === "reassign_team" ? draft.teamId : null, teamName: type === "reassign_team" ? draft.teamName : null,
    ...(type === "update_instructions" && draft.teamTranslations ? { teamTranslations: draft.teamTranslations } : {}),
    ...(type === "update_instructions" && draft.teamMessage ? { teamMessage: draft.teamMessage } : {}) };
}
/** Team notice: the exact team and message the server checks again when staff approve the instructions. */
export function approvedTeamNotice(request: BookingActionRequest, assessment: BookingActionAssessment, customerName: string | null) {
  const recipient = assessment.teamRecipient, visit = assessment.visit;
  if (!recipient || recipient.problem || !visit) return { cleanerProfileId: null, text: null };
  return { cleanerProfileId: recipient.cleanerProfileId, text: teamNoticeDraft({ request, language: recipient.language, customerName, date: visit.date, time: visit.time }).text };
}
/** The server's reasons, in plain words (no explanation of how recurring visits are stored). */
export const plainReason = (reason: string) => /^Cancelling one visit of a recurring booking/.test(reason) ? "For a recurring cleaning, use Skip appointment for one visit."
  : /^The customer asked for "/.test(reason) ? "Choose the new team." : reason;
/** Only the notes that matter for this action; the fields already show kept times and windows. */
function plainNotes(warnings: string[], teamName: string | null): string[] {
  return warnings.flatMap(warning => /^Within 24 hours|^Short gap:|^This customer already has a cleaning on|^This booking has no next appointment/.test(warning) || warning === TEAM_TEXT_NOT_TODAY_NOTE ? [warning]
    : /new team's schedule/.test(warning) ? [`Make sure ${teamName ?? "the new team"} is available.`] : []);
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string | null }) {
  return <><label className="cbc-field"><span>{label}</span>{children}</label>{hint && <p className="cbc-field-hint">{hint}</p>}</>;
}
function Summary({ main, sub }: { main: ReactNode; sub?: ReactNode }) {
  return <div className="cbc-summary"><b>{main}</b>{sub && <span>{sub}</span>}</div>;
}
/** Team notice after approval: instructions saved, team text sent, failed, or uncertain. "Sent" means the text service
 * accepted the text; it never means the team read or acknowledged it. */
const teamNoticeWord = (status: NonNullable<BookingActionRecord["teamNotice"]>["status"]) => status === "sent" ? "Team text sent"
  : status === "uncertain" ? "Team text may have been sent" : status === "pending" || status === "sending" ? "Team text pending" : "Team text not sent";
/** The text service's answer in plain words (the full answer stays in the history). */
function plainTeamError(error: string | null): string {
  const refused = error?.match(/^OpenPhone API returned (\d{3})/);
  if (refused) return `the text service refused it (error ${refused[1]}).`;
  if (error === "OpenPhone credentials not configured") return "texting isn't set up on this site.";
  return error ?? "the text service did not send it.";
}
function TeamNoticeLine({ record, busy, run, retry, mark }: { record: BookingActionRecord; busy: boolean;
  run: (request: () => Promise<unknown>) => Promise<void>; retry: () => Promise<unknown>; mark: (outcome: "mark_sent" | "mark_not_sent") => Promise<unknown> }) {
  const notice = record.teamNotice;
  if (!notice) return null;
  const team = notice.teamName ?? "the team", phone = notice.phoneLast4 ? ` · phone ending ${notice.phoneLast4}` : "";
  const saved = record.status === "verified" || record.status === "closed";
  if (notice.status === "sent") return <p className="cbc-team-line cbc-ok"><CheckCircle2 aria-hidden="true" />Text sent to {team}{phone}</p>;
  if (notice.status === "sending") return <p className="cbc-loading"><Loader2 aria-hidden="true" />Texting {team}…</p>;
  if (notice.status === "pending") return saved
    ? <div className="cbc-team-box"><p>The team text has not been sent yet.</p>
        <button type="button" className="cbc-secondary" disabled={busy} onClick={() => void run(retry)}><Send aria-hidden="true" />Text {team}</button></div>
    : <p className="cbc-muted">The team text is sent once the instructions are verified.</p>;
  if (notice.status === "not_sent") return <p className="cbc-block-box">Team not texted: {notice.error} Contact the team directly.</p>;
  if (notice.status === "failed") return <div className="cbc-team-box"><p className="cbc-block-box">Team text not sent: {plainTeamError(notice.error)}</p>
    {saved && <button type="button" className="cbc-secondary" disabled={busy} onClick={() => void run(retry)}><RefreshCw aria-hidden="true" />Send again</button>}</div>;
  return <div className="cbc-team-box"><p className="cbc-note-box">The text to {team} may have been sent. Check with the team before choosing.</p>
    <div className="cbc-pair">
      <button type="button" className="cbc-secondary" disabled={busy} onClick={() => void run(() => mark("mark_not_sent"))}>It was not sent</button>
      <button type="button" className="cbc-primary" disabled={busy} onClick={() => void run(() => mark("mark_sent"))}>It was sent</button>
    </div></div>;
}
/** Task popup (owner, 2026-12-07): the same layout for every booking change — what the customer wants and their message,
 * one callout (what Instinct did, or what still needs to happen), a short list of details, and the main button in the
 * popup's fixed footer. Display only: every button keeps its existing handler. */
const unique = (lines: Array<string | null | undefined>): string[] => lines.filter((line, index): line is string => Boolean(line?.trim()) && lines.indexOf(line) === index);
const KINDS: Record<BookingActionType, { kicker: string; title: string }> = {
  book_again: { kicker: "Booking request", title: "Book another cleaning" },
  reschedule_visit: { kicker: "Reschedule", title: "Move a cleaning" },
  cancel_visit: { kicker: "Cancellation", title: "Cancel a cleaning" },
  skip_visit: { kicker: "Skip", title: "Skip a cleaning" },
  update_instructions: { kicker: "Cleaning instructions", title: "Update cleaning instructions" },
  reassign_team: { kicker: "Team change", title: "Change the team" },
};
export function kindOf(request: BookingActionRequest) {
  if (request.type === "update_instructions" && request.extras?.length) return request.instructions?.trim()
    ? { kicker: "Extras & instructions", title: "Change extras and instructions" } : { kicker: "Extras", title: "Change extras" };
  if (request.type === "reschedule_visit" && request.scope === "future") return { kicker: "Reschedule", title: "Move the recurring schedule" };
  return KINDS[request.type];
}
/** The date the request is about: the new date for a new booking or a reschedule, otherwise the cleaning it changes. */
function requestWhen(record: BookingActionRecord, assessment: BookingActionAssessment | null): string {
  const request = record.request, execution = record.execution, visit = assessment?.visit ?? null;
  if (execution && !execution.expected.cancelled && (request.type === "book_again" || request.type === "reschedule_visit"))
    return longWhen(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow);
  if (execution) return longWhen(execution.previous.date, execution.previous.time);
  const plan = assessment?.bookAgain;
  if (request.type === "book_again") return plan ? longWhen(plan.date, plan.time, plan.arrivalWindow) : longWhen(request.visitDate, request.newTime);
  if (request.type === "reschedule_visit" && request.newDate) return longWhen(request.newDate, visit?.arrivalWindow ? null : request.newTime ?? visit?.time ?? null, visit?.arrivalWindow ?? null);
  return visit ? longWhen(visit.date, visit.time, visit.arrivalWindow) : longWhen(request.visitDate, null);
}
function RequestTop({ task, record, assessment }: { task: CustomerTask; record: BookingActionRecord; assessment: BookingActionAssessment | null }) {
  // Made by an agent from someone's request on a board (owner-approved 2026-12-20): their words, labelled as theirs.
  const asked = agentRequest(task);
  const kind = kindOf(record.request), said = asked?.request || task.sourceText?.trim();
  return <><PopupRequest kicker={kind.kicker} title={kind.title} when={requestWhen(record, assessment)} />
    {said && <PopupMessage label={asked ? `${asked.asker.split(/\s+/)[0] || asked.asker} asked` : undefined}>“{said}”</PopupMessage>}</>;
}
/** What Instinct did on its own: done (with the follow-ups), part done (what is left), or stopped (why). */
function InstinctCallout({ state }: { state: InstinctState }) {
  const { record, run, tone } = state;
  if (tone === "handled") return <PopupCallout tone="instinct" title="Completed by Instinct"
    lines={[[instinctHeadline(record, tone).title, ...instinctOutcomes(record).map(outcome => outcome.text)].join(" · ")]} />;
  if (tone === "partial") return <PopupCallout tone="todo" title="Instinct did part of this · still to do" lines={run.remaining.length ? run.remaining : ["Check the booking."]} />;
  return <PopupCallout tone="stopped" title="Instinct couldn't make this change" lines={run.remaining} />;
}
/** Waiting for approval: why Instinct didn't do it and anything to check, each once. */
function ApprovalCallout({ record, blocking, notes }: { record: BookingActionRecord; blocking: string[]; notes: string[] }) {
  const notRun = record.autopilot?.outcome === "not_run";
  const why = unique([...(notRun ? record.autopilot!.remaining : []), ...blocking, ...notes]);
  return <PopupCallout tone="todo" title={blocking.length ? "Needs attention" : "Needs your approval"}
    lines={why.length ? why : [notRun ? "Instinct didn't make this change on its own. Check it, then approve." : "Check the change, then approve it."]} />;
}
/** The current reasons and things to check, shown as on the card before the popup; lines the callout above already says are left out. */
function ReasonBoxes({ blocking, notes, shown = [] }: { blocking: string[]; notes: string[]; shown?: string[] }) {
  return <>{blocking.filter(line => !shown.includes(line)).map(reason => <p key={reason} className="cbc-block-box">{reason}</p>)}
    {notes.filter(line => !shown.includes(line) && !blocking.includes(line)).map(note => <p key={note} className="cbc-note-box">{note}</p>)}</>;
}
const cardLine = (card: { brand: string | null; last4: string } | null, none: string) => card ? `${card.brand ?? "Card"} •• ${card.last4} · Not charged` : none;
const extrasLine = (items: Array<{ action: "add" | "remove"; label: string; quantity: number }>) =>
  items.map(item => `${item.action === "add" ? "Add" : "Remove"} ${item.label}${item.quantity > 1 ? ` ×${item.quantity}` : ""}`).join(", ");
const row = (key: string, icon: PopupRow["icon"], label: string, value: ReactNode, extra: Partial<PopupRow> = {}): PopupRow => ({ key, icon, label, value, ...extra });
/** The change as it was made, from the record only; booking numbers are folded away. The cleaning's date is the line under
 * the title, so it is not repeated here (skip and cancel keep it: the row says what happens to that cleaning). */
function doneDetails(record: BookingActionRecord): { heading: string; aside?: string | null; rows: PopupRow[]; more?: PopupRow[] } {
  const execution = record.execution!, change = execution.change, before = longWhen(execution.previous.date, execution.previous.time);
  const scope = row("scope", "repeat", "Applies to", change?.scope === "future" || execution.series ? "This and every later cleaning" : "This cleaning only");
  const number = row("number", "booking", "Booking", execution.publicBookingNumber);
  if (record.request.type === "book_again") {
    const made = execution.bookAgain;
    return { heading: "New booking", aside: made ? money(made.priceCents) : null,
      rows: made ? [row("team", "team", "Team", made.teamName ?? `Unassigned${made.teamNote ? ` · ${made.teamNote}` : ""}`),
        row("payment", "payment", "Payment", cardLine(made.card, "No saved card · send the card link"))] : [],
      more: [number, ...(made ? [row("from", "booking", "Copied from", made.sourcePublicBookingNumber)] : [])] };
  }
  if (record.request.type === "reschedule_visit" && !execution.expected.cancelled) return { heading: "Change", more: [number], rows: [row("from", "date", "Was", before),
    row("to", "date", "Now", longWhen(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow)), scope] };
  if (record.request.type === "cancel_visit" || execution.expected.cancelled) return { heading: "Change", more: [number], rows: [row("visit", "date", "Cancelled", before)] };
  if (change?.kind === "skip_visit") return { heading: "Change", more: [number], rows: [row("visit", "date", "Skipped", before),
    ...(change.continuation ? [row("next", "date", "Next cleaning", longWhen(change.continuation.date, change.continuation.time))] : [])] };
  if (change?.kind === "update_instructions") return { heading: "Change", more: [number], rows: [
    ...(change.instructions ? [row("notes", "note", "New instructions", change.instructions, { long: true })] : []),
    ...(change.extras ? [row("extras", "extras", "Extras", extrasLine(change.extras.items)),
      ...(change.extras.beforeCents !== change.extras.afterCents ? [row("price", "price", "Price", money(change.extras.afterCents), { old: money(change.extras.beforeCents) })] : [])] : []),
    scope] };
  if (change?.kind === "reassign_team") return { heading: "Change", more: [number], rows: [row("team", "team", "Team", change.team?.name ?? "New team", { old: change.original.teamName }), scope] };
  return { heading: "Change", more: [number], rows: [row("visit", "date", "Cleaning", before)] };
}
/** The footer's main button: the light one once someone has the task (before that, Claim task is). */
const mainClass = (task: CustomerTask) => task.status === "unclaimed" ? undefined : "cct-primary";

/** The booking-change card of an SMS task card (null for other tasks). */
export function ClaudeBookingChangePanel({ task, manual = null }: { task: CustomerTask; manual?: ManualBookingChange }) {
  const { sms, hasRecord, versions, view, data } = useBookingChange(task);
  const [settingUp, setSettingUp] = useState(false);
  useEffect(() => { if (data) setSettingUp(false); }, [data]);
  if (!sms) return null;
  if (versions.isLoading || (hasRecord && view.isLoading)) return <p className="cbc-loading"><Loader2 aria-hidden="true" />Loading booking change…</p>;
  if (!data) {
    // Launch27 or unclear booking: the card shows "Manual action required" instead of the native set-up.
    if ((manual && manual.source !== "both") || task.status === "done" || versions.isError || (hasRecord && view.isError)) return null;
    return settingUp ? <BookingChangeCard task={task} manual={manual} data={null} fetching={false} onCancelSetup={() => setSettingUp(false)} />
      : <button type="button" className="cbc-setup-link" onClick={() => setSettingUp(true)}><CalendarClock aria-hidden="true" />Set up booking change</button>;
  }
  return <BookingChangeCard task={task} manual={manual} data={data} fetching={view.isFetching} onCancelSetup={() => setSettingUp(false)} />;
}

function BookingChangeCard({ task, manual, data, fetching, onCancelSetup }: {
  task: CustomerTask; manual: ManualBookingChange; data: BookingActionView | null; fetching: boolean; onCancelSetup: () => void;
}) {
  const utils = trpc.useUtils();
  const record = data?.record ?? null;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [confirmationText, setConfirmationText] = useState<string | null>(null);
  const setup = trpc.claudeCustomerTasks.setupBookingAction.useMutation();
  const edit = trpc.claudeCustomerTasks.editBookingAction.useMutation();
  const dismiss = trpc.claudeCustomerTasks.dismissBookingAction.useMutation();
  const execute = trpc.claudeCustomerTasks.executeBookingAction.useMutation();
  const verify = trpc.claudeCustomerTasks.verifyBookingAction.useMutation();
  const begin = trpc.claudeCustomerTasks.beginBookingConfirmation.useMutation();
  const finish = trpc.claudeCustomerTasks.finishBookingConfirmation.useMutation();
  const send = trpc.leads.sendMessage.useMutation();
  const retryTeam = trpc.claudeCustomerTasks.retryTeamNotice.useMutation();
  const markTeam = trpc.claudeCustomerTasks.markTeamNotice.useMutation();
  const refresh = async () => {
    // Only what this card's step can change: the booking-change fingerprints (a changed one reloads this card) and the task list.
    try { await Promise.all([utils.claudeCustomerTasks.bookingActionVersions.invalidate(), utils.claudeCustomerTasks.list.invalidate()]); }
    catch { /* the next refresh picks it up */ }
  };
  /** One request at a time per card; the server separately guarantees each step happens at most once. */
  const run = async (request: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    try { await request(); }
    catch (caught) { setError(errorText(caught)); }
    finally { busyRef.current = false; setBusy(false); await refresh(); }
  };
  const feedback = error ? <p className="cct-feedback" role="alert">{error}</p> : null;
  const teamLine = record ? <TeamNoticeLine record={record} busy={busy} run={run} retry={() => retryTeam.mutateAsync({ id: task.id })}
    mark={outcome => markTeam.mutateAsync({ id: task.id, outcome })} /> : null;

  // Instinct ran on its own: what it did (or why it stopped) in the callout; its steps are under Activity in the popup.
  const instinct = record ? instinctOutcome(task, data) : null;
  const callout = instinct ? <InstinctCallout state={instinct} /> : null;
  // Why Instinct didn't do it stays visible after staff take the change over (as on the card before the popup).
  const notRun = record && record.status !== "proposed" && record.autopilot?.outcome === "not_run" && record.autopilot.remaining.length
    ? <PopupCallout tone="done" title="Not done automatically by Instinct" lines={record.autopilot.remaining} /> : null;
  const top = record ? <RequestTop task={task} record={record} assessment={data?.assessment ?? null} /> : null;
  const main = mainClass(task);
  if (record?.request.type === "book_again") return <BookAgainChange task={task} data={data!} record={record} top={top} callout={callout} notRun={notRun} busy={busy} run={run} main={main}
    approve={() => execute.mutateAsync({ id: task.id, revision: record.revision, jobId: data!.assessment!.bookAgain!.sourceBookingId, availabilityConfirmed: false })}
    check={() => verify.mutateAsync({ id: task.id })} dismissIt={() => dismiss.mutateAsync({ id: task.id, revision: record.revision })} feedback={feedback} />;
  if (record && record.status !== "proposed") {
    const action = actionOf(record.request.type)!;
    const confirmation = record.confirmation;
    const details = <PopupDetails {...doneDetails(record)} />;
    if (record.status === "executed" || record.status === "verification_failed") return <section className="tp-booking" aria-label="Booking change">
      {top}
      {callout}
      <PopupCallout tone="stopped" title="Changed · not verified"
        lines={unique([`${action.done}. The change was saved and will not be made again. Check it before sending a confirmation.`, record.verification?.explanation])} />
      {notRun}
      {details}
      {teamLine}
      {feedback}
      <FooterActions><button type="button" className={main} disabled={busy} onClick={() => void run(() => verify.mutateAsync({ id: task.id }))}>
        {busy ? <><Loader2 aria-hidden="true" />Checking…</> : <><RefreshCw aria-hidden="true" />Check again</>}</button></FooterActions>
    </section>;
    if (record.status === "verified" && confirmation) {
      const text = confirmationText ?? confirmation.text;
      const sendConfirmation = () => void run(() => sendBookingConfirmation({
        begin: () => begin.mutateAsync({ id: task.id, text }),
        send: reserved => send.mutateAsync({ sessionId: reserved.sessionId, message: reserved.text }),
        finish: outcome => finish.mutateAsync({ id: task.id, outcome }),
      }));
      return <section className="tp-booking" aria-label="Booking change">
        {top}
        {callout}
        {confirmation.status === "uncertain"
          ? <PopupCallout tone="todo" title="The confirmation may have been sent" lines={["Check the conversation before choosing."]} />
          : !callout && <PopupCallout tone="todo" title={`${action.done} by ${record.execution!.by.name} · customer not texted yet`}
            lines={["Done and verified. Send the customer the confirmation below, or choose No confirmation needed."]} />}
        {notRun}
        {details}
        {teamLine}
        {confirmation.status === "ready" && <section className="tp-confirm" aria-label="Customer confirmation">
          <p className="cbc-field-title">Customer confirmation</p>
          <textarea className="cbc-textarea" aria-label="Confirmation to the customer" value={text} disabled={busy} maxLength={1600} onChange={event => setConfirmationText(event.target.value)} />
          <div className="tp-links"><button type="button" className="tp-link-muted" disabled={busy} onClick={() => void run(() => finish.mutateAsync({ id: task.id, outcome: "skipped" }))}>No confirmation needed</button></div>
        </section>}
        {confirmation.status === "sending" && <p className="cbc-loading"><Loader2 aria-hidden="true" />Sending the confirmation…</p>}
        {feedback}
        {confirmation.status === "ready" && <FooterActions><button type="button" className={main} disabled={busy || !text.trim()} onClick={sendConfirmation}>
          {busy ? <><Loader2 aria-hidden="true" />Sending…</> : <><Send aria-hidden="true" />Send confirmation</>}</button></FooterActions>}
        {confirmation.status === "uncertain" && <FooterActions>
          <button type="button" disabled={busy} onClick={() => void run(() => finish.mutateAsync({ id: task.id, outcome: "mark_not_sent" }))}>It was not sent</button>
          <button type="button" className={main} disabled={busy} onClick={() => void run(() => finish.mutateAsync({ id: task.id, outcome: "mark_sent" }))}>It was sent</button>
        </FooterActions>}
      </section>;
    }
    const notice = record.teamNotice;
    return <section className="tp-booking" aria-label="Booking change">
      {top}
      {callout ?? <PopupCallout tone="done" title={`Completed by ${record.execution!.by.name}`}
        lines={[[action.done, "Verified", notice ? teamNoticeWord(notice.status) : null, confirmation?.status === "sent" ? "Confirmation sent" : "No confirmation needed"].filter(Boolean).join(" · ")]} />}
      {notRun}
      {details}
      {notice && notice.status !== "sent" && teamLine}
    </section>;
  }
  return <ProposedCard task={task} manual={manual} data={data} record={record} fetching={fetching} busy={busy} run={run} refresh={refresh} top={top} callout={callout} main={main}
    setup={setup} edit={edit} dismiss={dismiss} execute={execute} onCancelSetup={onCancelSetup} error={error} setError={setError} />;
}

/** Book again by text (owner-approved 2026-12-01): the new one-time booking LeadFlow makes from the customer's last LeadFlow
 * booking. Before approval: the proposed booking, with Approve booking (footer), Edit booking (the Book again popup,
 * prefilled) and Dismiss. After: the booking made, checked, and that the customer gets the usual booking confirmation text. */
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
function BookAgainChange({ task, data, record, top, callout, notRun, busy, run, main, approve, check, dismissIt, feedback }: {
  task: CustomerTask; data: BookingActionView; record: BookingActionRecord; top: ReactNode; callout: ReactNode; notRun: ReactNode; busy: boolean; main: string | undefined;
  run: (request: () => Promise<unknown>) => Promise<void>; approve: () => Promise<unknown>; check: () => Promise<unknown>; dismissIt: () => Promise<unknown>; feedback: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const execution = record.execution;
  if (record.status !== "proposed" && execution) {
    const details = <PopupDetails {...doneDetails(record)} />;
    if (record.status === "executed" || record.status === "verification_failed") return <section className="tp-booking" aria-label="Booking change">
      {top}
      {callout}
      <PopupCallout tone="stopped" title="Booked · not verified"
        lines={unique(["The booking was made and will not be made again. Check it in the Booking CRM.", record.verification?.explanation])} />
      {notRun}
      {details}
      {feedback}
      <FooterActions><button type="button" className={main} disabled={busy} onClick={() => void run(check)}>
        {busy ? <><Loader2 aria-hidden="true" />Checking…</> : <><RefreshCw aria-hidden="true" />Check again</>}</button></FooterActions>
    </section>;
    return <section className="tp-booking" aria-label="Booking change">
      {top}
      {callout ?? <PopupCallout tone="done" title={`Completed by ${execution.by.name}`} lines={["Booked again · Verified · Usual booking confirmation to the customer"]} />}
      {notRun}
      {details}
    </section>;
  }
  const assessment = data.assessment, plan = assessment?.bookAgain;
  const blocking = assessment?.manualReasons ?? [], notes = assessment?.warnings ?? [];
  const dismissButton = <button type="button" className="tp-link-muted" disabled={busy} onClick={() => void run(dismissIt)}>Dismiss</button>;
  const rooms = plan ? [plan.bedrooms !== null ? `${plan.bedrooms} bed` : null, plan.bathrooms !== null ? `${plan.bathrooms} bath` : null].filter(Boolean).join(", ") : "";
  return <section className="tp-booking" aria-label="Booking change">
    {top}
    {callout}
    {callout ? <ReasonBoxes blocking={blocking} notes={notes} shown={record.autopilot?.remaining} /> : <ApprovalCallout record={record} blocking={blocking} notes={notes} />}
    {plan ? <PopupDetails heading="Proposed booking" aside={money(plan.priceCents)} rows={[
        row("service", "service", "Service", [plan.serviceName, rooms].filter(Boolean).join(" · ") || "Same as last time"),
        row("location", "location", "Location", plan.address),
        row("team", "team", "Team", plan.team ? `${plan.team.name} · If available` : "Unassigned"),
        row("payment", "payment", "Payment", cardLine(plan.card, "No saved card"))]}
      more={[row("extras", "extras", "Extras", plan.extras.length ? plan.extras.join(", ") : "None"), row("from", "booking", "Copied from", plan.sourcePublicBookingNumber)]}
      links={<><button type="button" disabled={busy} onClick={() => setEditing(true)}>Edit booking</button>{dismissButton}</>} />
      : <div className="tp-links">{dismissButton}</div>}
    {feedback}
    <FooterActions><button type="button" className={main} disabled={busy || !plan || blocking.length > 0} onClick={() => void run(approve)}>
      {busy ? <><Loader2 aria-hidden="true" />Booking…</> : "Approve booking"}</button></FooterActions>
    {editing && plan && <BookAgainDialog bookingId={plan.sourceBookingId} onClose={() => setEditing(false)} onOpenBooking={() => setEditing(false)} />}
  </section>;
}

/** Claude's proposal or a staff set-up, before approval: every field is edited here and saved automatically. */
function ProposedCard({ task, manual, data, record, fetching, busy, run, refresh, top, callout, main, setup, edit, dismiss, execute, onCancelSetup, error, setError }: {
  task: CustomerTask; manual: ManualBookingChange; data: BookingActionView | null; record: BookingActionRecord | null; fetching: boolean; busy: boolean;
  top: ReactNode; callout: ReactNode; main: string | undefined;
  run: (request: () => Promise<unknown>) => Promise<void>; refresh: () => Promise<void>; setup: any; edit: any; dismiss: any; execute: any;
  onCancelSetup: () => void; error: string; setError: (message: string) => void;
}) {
  const assessment = data?.assessment ?? null;
  // Appointments: from the card's own details when it has a booking change (no extra request); for a new set-up, loaded once when it opens.
  const setupVisits = trpc.claudeCustomerTasks.bookingActionVisits.useQuery({ id: task.id }, { enabled: !record, staleTime: 30_000, retry: false, ...background });
  const allVisits = record ? data?.visits ?? [] : setupVisits.data ?? [];
  const [draft, setDraft] = useState<Draft>(() => draftOf(record?.request ?? null));
  const draftRef = useRef(draft); draftRef.current = draft;
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const revisionRef = useRef(record?.revision ?? 0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  // A change saved elsewhere (another screen, or a refresh after our own save) shows here unless this card has unsaved edits.
  useEffect(() => {
    if (!record) return;
    if (record.revision > revisionRef.current) revisionRef.current = record.revision;
    if (!dirty && !saving && record.revision === revisionRef.current) setDraft(draftOf(record.request));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record?.revision]);
  const visits = visitsFor(draft.type, allVisits);
  const listed = visits.find(option => option.jobId === draft.jobId) ?? (draft.jobId === null ? visits.find(option => option.date === draft.visitDate) : undefined);
  // The appointment LeadFlow just checked for this change is the freshest copy of the selected one.
  const assessed = assessment?.visit && (draft.jobId !== null ? assessment.visit.jobId === draft.jobId : assessment.visit.date === draft.visitDate) ? assessment.visit : undefined;
  const visit = assessed && (listed?.jobId === assessed.jobId || !listed) && visits.some(option => option.jobId === assessed.jobId) ? assessed : listed;

  /** Save the latest draft (one save at a time; the newest edit always wins). A new set-up becomes a booking change
   * as soon as its action and appointment are chosen. */
  const save = () => {
    saveChain.current = saveChain.current.then(async () => {
      const current = draftRef.current;
      if (!current.type || !current.visitDate) return; // incomplete: stays unsaved, so Approve stays disabled
      const chosen = visitsFor(current.type, allVisits).find(option => option.jobId === current.jobId);
      setSaving(true); setError("");
      try {
        const saved = revisionRef.current === 0 && !record
          ? await setup.mutateAsync({ id: task.id, request: requestOf(current, chosen), itemId: task.items.length === 1 ? task.items[0].id : null })
          : await edit.mutateAsync({ id: task.id, revision: revisionRef.current, request: requestOf(current, chosen) });
        revisionRef.current = saved.revision;
        if (draftRef.current === current) setDirty(false);
        await refresh();
      } catch (caught) { setError(errorText(caught)); }
      finally { setSaving(false); }
    });
  };
  const update = (patch: Partial<Draft>, typing = false) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next; setDraft(next); setDirty(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { saveTimer.current = null; save(); }, typing ? 700 : 0);
  };
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const action = actionOf(draft.type);
  const recurring = visit ? visit.recurrence !== "one-time" : false;
  const chosenTeam = draft.teamId && draft.teamName ? { id: draft.teamId, name: draft.teamName } : null;
  const pending = dirty || saving || fetching || (record !== null && (record.revision !== revisionRef.current || record.request.type !== draft.type));
  const ready = Boolean(record && data?.enabled && assessment?.executable && assessment.visit && !pending);
  const blocking = !pending && record ? (assessment?.manualReasons ?? []).map(plainReason) : [];
  const notes = !pending && record ? plainNotes(assessment?.warnings ?? [], chosenTeam?.name ?? draft.teamName) : [];
  const showApprove = !manual || manual.source === "both";
  const times = draft.newTime && !TIMES.includes(draft.newTime) ? [draft.newTime, ...TIMES] : TIMES;
  const currentTime = visit?.time ?? null;
  const loadingVisits = !record && setupVisits.isLoading;

  const summary = !action || !visit ? null
    : draft.type === "reschedule_visit" ? (draft.newDate ? <Summary main={<><s>{visitWhen(visit.date, visit.time, visit.arrivalWindow)}</s> → {visitWhen(draft.newDate,
        visit.arrivalWindow ? null : draft.newTime || currentTime, visit.arrivalWindow)}</>}
        sub={[recurring && draft.scope === "future" ? `The recurring schedule changes: this and every later appointment move${!pending && assessment?.change ? ` (${assessment.change.laterVisitCount + 1} appointments)` : ""}`
          : recurring ? "This appointment only; the others stay as they are" : null, visit.arrivalWindow ? "Arrival window kept" : null].filter(Boolean).join(" · ") || null} /> : null)
    : draft.type === "cancel_visit" ? <Summary main={<><s>{visitWhen(visit.date, visit.time, visit.arrivalWindow)}</s> → Cancelled</>} />
    : draft.type === "skip_visit" ? <Summary main={<><s>{visitWhen(visit.date, visit.time, visit.arrivalWindow)}</s> → Skipped</>}
        sub={assessment?.change?.nextVisit && !pending ? `Next cleaning: ${visitWhen(assessment.change.nextVisit.date, assessment.change.nextVisit.time, null)} (no change)` : null} />
    : draft.type === "update_instructions" ? (draft.instructions.trim() ? <Summary main="Added to the cleaning instructions"
        sub={recurring && draft.scope === "future" ? `${shortDate(visit.date)} and every later appointment` : visitWhen(visit.date, visit.time, visit.arrivalWindow)} /> : null)
    : chosenTeam ? <Summary main={<>{visit.teamName && visit.teamName !== chosenTeam.name ? <><s>{visit.teamName}</s> → </> : null}{chosenTeam.name}</>}
        sub={recurring && draft.scope === "future" ? `${shortDate(visit.date)} and every later appointment` : visitWhen(visit.date, visit.time, visit.arrivalWindow)} /> : null;

  // Task popup (owner, 2026-12-07): a complete proposal reads as a short list of details; the fields stay on the card (same
  // auto-save) and open with Edit. A new set-up, or a proposal missing something (no team chosen yet), shows the fields.
  const [editing, setEditing] = useState(false);
  const shown = visit ? longWhen(visit.date, visit.time, visit.arrivalWindow) : "";
  const scope = visit && recurring ? [row("scope", "repeat", "Applies to", draft.scope === "future" ? "This and every later cleaning" : "This cleaning only")] : [];
  const recipient = assessment?.teamRecipient;
  const extras = record?.request.extras ?? [];
  const rows: PopupRow[] | null = !record || !action || !visit ? null
    : draft.type === "reschedule_visit" ? (draft.newDate ? [row("from", "date", "Now", shown),
        row("to", "date", "Move to", longWhen(draft.newDate, visit.arrivalWindow ? null : draft.newTime || currentTime, visit.arrivalWindow)), ...scope,
        ...(visit.teamName ? [row("team", "team", "Team", visit.teamName)] : [])] : null)
    : draft.type === "cancel_visit" ? [row("visit", "date", "Cancel", shown)]
    : draft.type === "skip_visit" ? [row("visit", "date", "Skip", shown),
        ...(assessment?.change?.nextVisit && !pending ? [row("next", "date", "Next cleaning", `${longWhen(assessment.change.nextVisit.date, assessment.change.nextVisit.time)} (no change)`)] : [])]
    : draft.type === "update_instructions" ? (draft.instructions.trim() || extras.length ? [
        ...(draft.instructions.trim() ? [row("notes", "note", "New instructions", draft.instructions.trim(), { long: true })] : []),
        ...(extras.length ? [row("extras", "extras", "Extras", extrasLine(extras))] : []),
        ...scope,
        ...(recipient && !recipient.problem && draft.instructions.trim() ? [row("text", "team", "Team text", `Sent to ${recipient.teamName ?? "the team"} when approved`)] : [])] : null)
    : chosenTeam ? [row("team", "team", "Team", chosenTeam.name, { old: visit.teamName && visit.teamName !== chosenTeam.name ? visit.teamName : null }), ...scope] : null;
  const compact = rows !== null && !editing;
  const dismissButton = record
    ? <button type="button" className="tp-link-muted" disabled={busy || saving} onClick={() => void run(() => dismiss.mutateAsync({ id: task.id, revision: revisionRef.current }))}>Dismiss</button>
    : <button type="button" className="tp-link-muted" disabled={saving} onClick={onCancelSetup}>Cancel set-up</button>;

  return <section className="tp-booking" aria-label="Booking change">
    {top}
    {record && callout}
    {record && (callout || !showApprove ? <ReasonBoxes blocking={blocking} notes={notes} shown={record.autopilot?.remaining} />
      : <ApprovalCallout record={record} blocking={blocking} notes={notes} />)}
    {compact && <PopupDetails heading="Proposed change" rows={rows!} more={[row("number", "booking", "Booking", visit!.publicBookingNumber)]}
      links={<><button type="button" disabled={busy} onClick={() => setEditing(true)}>Edit</button>{dismissButton}</>} />}
    <div className="tp-editor" hidden={compact}>
    <Field label="Action">
      <select value={draft.type ?? ""} disabled={busy} onChange={event => { const type = (event.target.value || null) as ActionType | null;
        const keep = visitsFor(type, allVisits).some(option => option.jobId === visit?.jobId); update({ type, ...(keep ? {} : { jobId: null, visitDate: "" }) }); }}>
        {!draft.type && <option value="">Choose an action</option>}
        {ACTIONS.map(option => <option key={option.type} value={option.type}>{option.label}</option>)}
      </select>
    </Field>
    <Field label="Appointment">
      <select value={visit ? String(visit.jobId) : ""} disabled={busy || loadingVisits || visits.length === 0}
        onChange={event => { const chosen = visits.find(option => option.jobId === Number(event.target.value)); update({ jobId: chosen?.jobId ?? null, visitDate: chosen?.date ?? "" }); }}>
        <option value="">{loadingVisits ? "Loading appointments…" : visits.length ? "Choose an appointment" : "No appointments available"}</option>
        {visits.map(option => <option key={option.jobId} value={option.jobId}>{visitWhen(option.date, option.time, option.arrivalWindow)}</option>)}
      </select>
    </Field>
    {draft.type === "reschedule_visit" && <>
      <Field label="New date"><input type="date" value={draft.newDate} disabled={busy} onChange={event => update({ newDate: event.target.value })} /></Field>
      <Field label="New time">{visit?.arrivalWindow
        ? <select disabled value="window"><option value="window">Keeps the {formatArrivalWindow(visit.arrivalWindow)} window</option></select>
        : <select value={draft.newTime} disabled={busy} onChange={event => update({ newTime: event.target.value })}>
            <option value="">{currentTime ? `Keep ${formatBookingTime(currentTime)}` : "Keep the current time"}</option>
            {times.map(time => <option key={time} value={time}>{formatBookingTime(time)}</option>)}</select>}</Field>
    </>}
    {draft.type === "update_instructions" && <Field label="Add">
      <textarea className="cbc-textarea" value={draft.instructions} disabled={busy} maxLength={1000} placeholder="Instructions for the cleaners"
        onChange={event => update({ instructions: event.target.value }, true)} onBlur={() => { if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; save(); } }} />
    </Field>}
    {draft.type === "reassign_team" && <TeamField draft={draft} saved={record !== null} busy={busy} update={update} />}
    {(draft.type === "update_instructions" || draft.type === "reassign_team" || draft.type === "reschedule_visit") && recurring && <Field label="Applies to">
      <select value={draft.scope} disabled={busy} onChange={event => update({ scope: event.target.value as "visit" | "future" })}>
        <option value="visit">This appointment only</option><option value="future">This and future appointments</option>
      </select>
    </Field>}
    {draft.type === "update_instructions" && record && assessment?.teamRecipient && assessment.visit && draft.instructions.trim()
      && <TeamMessageField draft={draft} request={requestOf(draft, visit)} recipient={assessment.teamRecipient} visit={assessment.visit} customerName={task.customerName}
        busy={busy} update={update} flush={() => { if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; save(); } }} />}
    {saving ? <p className="cbc-saved">Saving…</p> : record && !dirty ? <p className="cbc-saved">{fetching ? "Checking…" : "Saved"}</p> : null}
    {summary}
    {!compact && <div className="tp-links">{editing && rows && <button type="button" onClick={() => setEditing(false)}>Done editing</button>}{dismissButton}</div>}
    </div>
    {error && <p className="cct-feedback" role="alert">{error}</p>}
    {showApprove && <FooterActions>{record
      ? <button type="button" className={main} disabled={busy || !ready} title={data && !data.enabled ? "Booking changes are switched off" : undefined}
            onClick={() => { const visit = assessment?.visit; if (!ready || !record || !visit) return; void run(() => execute.mutateAsync({ id: task.id, revision: record.revision, jobId: visit.jobId, availabilityConfirmed: true,
              ...(record.request.type === "update_instructions" ? { teamNotice: approvedTeamNotice(record.request, assessment!, task.customerName) } : {}) })); }}>
            {busy ? <><Loader2 aria-hidden="true" />Approving…</> : draft.type === "update_instructions" && assessment?.teamRecipient && !assessment.teamRecipient.problem ? "Approve instructions & notify team" : action?.approve ?? "Approve"}</button>
      : <button type="button" className={main} disabled>{action?.approve ?? "Approve"}</button>}</FooterActions>}
  </section>;
}

/** Team notice (instructions only): who is texted on approval and the prepared message, editable here and saved with
 * the change. A translation is used only for the instructions it was made for; the cleaner-portal link is added when sent. */
function TeamMessageField({ draft, request, recipient, visit, customerName, busy, update, flush }: { draft: Draft; request: BookingActionRequest;
  recipient: NonNullable<BookingActionAssessment["teamRecipient"]>; visit: BookingActionVisit; customerName: string | null; busy: boolean;
  update: (patch: Partial<Draft>, typing?: boolean) => void; flush: () => void }) {
  if (recipient.problem) return <p className="cbc-note-box">{recipient.problem} Approving saves the instructions only.</p>;
  const language: TeamLanguage = recipient.language;
  const prepared = teamNoticeDraft({ request, language, customerName, date: visit.date, time: visit.time });
  const note = prepared.editReset ? "The instructions changed, so your edit was replaced. Check the message."
    : prepared.edited ? null
    : prepared.translation === "translated" ? "Translated by Claude from the instructions."
    : prepared.translation === "outdated" ? "The instructions changed, so the earlier translation is not used. Edit the message if needed."
    : prepared.translation === "missing" ? `No ${TEAM_LANGUAGE_NAMES[language]} translation: the instructions are in their original words. Edit the message if needed.` : null;
  return <div className="cbc-team-message">
    <Field label="Team message">
      <textarea className="cbc-textarea" aria-label="Message to the team" value={prepared.text} disabled={busy} maxLength={1000}
        onChange={event => update({ teamMessage: event.target.value.trim() ? { text: event.target.value, instructions: draft.instructions.trim(), language } : null }, true)}
        onBlur={flush} />
    </Field>
    <p className="cbc-field-hint">To {recipient.teamName ?? "the team"} · {TEAM_LANGUAGE_NAMES[language]}{recipient.phoneLast4 ? ` · phone ending ${recipient.phoneLast4}` : ""} · portal link added when sent</p>
    {note && <p className="cbc-field-hint">{note}</p>}
  </div>;
}

/** "Change team": the active teams (one shared request for all cards, only while a team change is shown). The team the
 * customer named is chosen automatically when exactly one active team matches; otherwise staff choose it here. */
function TeamField({ draft, saved, busy, update }: { draft: Draft; saved: boolean; busy: boolean; update: (patch: Partial<Draft>) => void }) {
  const teams = trpc.bookings.teams.useQuery(undefined, { staleTime: 300_000, retry: false, ...background });
  const options = teams.data ?? [];
  const askedFor = useRef(draft.teamId ? null : draft.teamName);
  const hint = !draft.teamId ? draft.teamName?.trim().toLowerCase() : null;
  const matches = hint ? options.filter(team => team.name.toLowerCase().includes(hint)) : [];
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current || !saved || matches.length !== 1) return;
    applied.current = true;
    update({ teamId: matches[0].id, teamName: matches[0].name });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches.length, saved]);
  return <Field label="New team" hint={askedFor.current ? `Customer asked for “${askedFor.current}”.` : null}>
    <select value={draft.teamId ? String(draft.teamId) : ""} disabled={busy || teams.isLoading}
      onChange={event => { const team = options.find(option => option.id === Number(event.target.value)); update({ teamId: team?.id ?? null, teamName: team?.name ?? null }); }}>
      <option value="">{teams.isLoading ? "Loading teams…" : teams.isError ? "Teams could not be loaded" : "Choose a team"}</option>
      {draft.teamId && !options.some(team => team.id === draft.teamId) && <option value={draft.teamId}>{draft.teamName}</option>}
      {options.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
    </select>
  </Field>;
}

const TIMES = Array.from({ length: 25 }, (_, index) => `${String(7 + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);
