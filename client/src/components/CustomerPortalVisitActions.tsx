// Reminder emails and My Home (owner-approved 2026-12-26): the customer moves, skips or cancels one cleaning themselves,
// adds it to their calendar, or stops the reminder emails. Moves and skips happen straight away, except on the day itself
// ("please text us"); cleanings that only our office can change open the existing request popup instead.
import { useEffect, useState } from "react";
import { ArrowRight, CalendarDays, CalendarPlus, CheckCircle2, MessageSquareText, TriangleAlert } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { CustomerPortalAppointmentCalendar } from "@/components/CustomerPortalAppointmentCalendar";
import { customerPortalAppointmentWindows, formatCustomerPortalDateKey, type CustomerPortalAppointmentWindow } from "@/lib/customerPortalAppointment";
import { formatCustomerPortalLateRescheduleFee } from "@shared/customerPortalScheduleRequest";
import {
  arrivalSentence, calendarIcs, clockLabel, googleCalendarUrl, longDate, MIB_OFFICE_PHONE, MIB_OFFICE_SMS_LINK, outlookCalendarUrl, portalMoveTime, type Arrival,
} from "@shared/customerReminderCalendar";
import "./customer-portal-schedule-request.css";
import "./customer-portal-visit-actions.css";

export type PortalVisitAction = "reschedule" | "cancel" | "calendar";

function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="mib-portal-modal" role="dialog" aria-modal="true" aria-label={label}><main className="mib-portal-modal-card mib-portal-schedule-request__dialog mib-visit-action">
    <button type="button" className="mib-portal-close" onClick={onClose} aria-label="Close">×</button>{children}</main></div>;
}
function Done({ title, small, text, onClose }: { title: string; small: string; text: string; onClose: () => void }) {
  return <section className="mib-portal-schedule-request__confirmed"><span><CheckCircle2 /></span><small>{small}</small><h2>{title}</h2><p>{text}</p>
    <button type="button" className="mib-portal-primary" onClick={onClose}>Back to My Home <ArrowRight /></button></section>;
}
function TextUs({ onClose }: { onClose: () => void }) {
  return <section className="mib-portal-schedule-request__confirmed mib-visit-action__textus"><span><MessageSquareText /></span><small>YOUR CLEANING IS TODAY</small>
    <h2>Please text us.</h2><p>To make a change on the day of your cleaning, please text us at {MIB_OFFICE_PHONE} so we can reach your team right away.</p>
    <a className="mib-portal-primary" href={MIB_OFFICE_SMS_LINK}>Text {MIB_OFFICE_PHONE} <ArrowRight /></a>
    <button type="button" className="mib-portal-schedule-request__back" onClick={onClose}>Back to My Home</button></section>;
}
const when = (date: string, arrival: Arrival | null) => `${longDate(date)}${arrival ? ` · ${arrivalSentence(arrival)}` : ""}`;

/** One cleaning's Reschedule, Skip/Cancel or Add to calendar. `onRequestOnly` opens the existing request popup. */
export function CustomerPortalVisitAction({ jobId, action, onClose, onRequestOnly, onSwitch }: {
  jobId: number; action: PortalVisitAction; onClose: () => void; onRequestOnly: () => void; onSwitch: (action: PortalVisitAction) => void;
}) {
  const details = trpc.customerPortal.visitDetails.useQuery({ jobId }, { retry: false });
  const mode = details.data?.mode;
  useEffect(() => { if (mode === "request" && action === "reschedule") onRequestOnly(); }, [mode, action, onRequestOnly]);
  if (details.isLoading) return <Dialog label="Loading your cleaning" onClose={onClose}><p className="mib-visit-action__loading">Loading your cleaning…</p></Dialog>;
  if (details.error || !details.data) return <Dialog label="Cleaning not found" onClose={onClose}><section className="mib-portal-schedule-request__confirmed"><small>NOT FOUND</small>
    <h2>We couldn&apos;t find that cleaning.</h2><p>It may have changed already. Your upcoming cleanings are on My Home. Questions? Text us at {MIB_OFFICE_PHONE}.</p>
    <button type="button" className="mib-portal-primary" onClick={onClose}>Back to My Home <ArrowRight /></button></section></Dialog>;
  const visit = details.data;
  if (action === "calendar") return <CalendarChoice visit={visit} onClose={onClose} />;
  if (visit.mode === "request" && action === "reschedule") return null;
  if (visit.mode === "request") return <Dialog label="Please text us" onClose={onClose}><section className="mib-portal-schedule-request__confirmed mib-visit-action__textus"><span><MessageSquareText /></span>
    <small>{visit.recurring ? "SKIP" : "CANCEL"}</small><h2>Please text us.</h2><p>To {visit.recurring ? "skip" : "cancel"} this cleaning, please text us at {MIB_OFFICE_PHONE} and we&apos;ll take care of it.</p>
    <a className="mib-portal-primary" href={MIB_OFFICE_SMS_LINK}>Text {MIB_OFFICE_PHONE} <ArrowRight /></a>
    <button type="button" className="mib-portal-schedule-request__back" onClick={onClose}>Back to My Home</button></section></Dialog>;
  if (visit.mode === "same_day") return <Dialog label="Your cleaning is today" onClose={onClose}><TextUs onClose={onClose} /></Dialog>;
  return action === "reschedule" ? <MoveNow visit={visit} onClose={onClose} onSkipInstead={() => onSwitch("cancel")} />
    : <SkipOrCancel visit={visit} onClose={onClose} onRescheduleInstead={() => onSwitch("reschedule")} />;
}

type Visit = { jobId: number; jobDate: string; recurring: boolean; arrival: Arrival | null; address: string | null; serviceName: string | null; lateReschedule: boolean };

function MoveNow({ visit, onClose, onSkipInstead }: { visit: Visit; onClose: () => void; onSkipInstead: () => void }) {
  const utils = trpc.useUtils();
  const move = trpc.customerPortal.moveVisit.useMutation({ onSuccess: () => { void utils.customerPortal.me.invalidate(); } });
  const [date, setDate] = useState<Date | null>(null);
  const [window, setWindow] = useState<CustomerPortalAppointmentWindow | null>(null);
  const newTime = window ? portalMoveTime(window.id, visit.arrival?.start ?? null) : null;
  const dateKey = date ? formatCustomerPortalDateKey(date) : null;
  const target = dateKey && newTime ? `${longDate(dateKey)}, ${clockLabel(newTime)}` : null;
  if (move.error?.data?.code === "PRECONDITION_FAILED") return <Dialog label="Your cleaning is today" onClose={onClose}><TextUs onClose={onClose} /></Dialog>;
  if (move.isSuccess) return <Dialog label="Cleaning moved" onClose={onClose}><Done small="BOOKED" title="You're all set." onClose={onClose}
    text={`Your cleaning is now ${longDate(move.data.newDate)}, arriving at ${clockLabel(move.data.newTime)}.${visit.recurring ? " Your regular schedule stays the same." : ""} We'll text you before we arrive.`} /></Dialog>;
  return <Dialog label="Reschedule your cleaning" onClose={onClose}>
    <header className="mib-portal-schedule-request__heading"><small>RESCHEDULE</small><h2>Pick a new day.</h2>
      <p>{visit.recurring ? "Only this cleaning moves. Your regular schedule stays the same." : "Your cleaning moves as soon as you confirm."}</p></header>
    <section className="mib-portal-schedule-request__workspace">
      <div className="mib-portal-schedule-request__current"><CalendarDays /><span><small>CURRENT CLEANING</small><strong>{visit.serviceName || "Home cleaning"}</strong><em>{when(visit.jobDate, visit.arrival)}</em></span></div>
      <div className="mib-portal-schedule-request__calendar"><div className="mib-portal-appointment-field-head"><span>New day and arrival time</span><small>Booked right away.</small></div>
        <CustomerPortalAppointmentCalendar value={date} onChange={setDate} />
        <div className="mib-portal-time-window-grid" role="group" aria-label="Choose an arrival time">{customerPortalAppointmentWindows.map(option =>
          <button type="button" key={option.id} className={window?.id === option.id ? "selected" : ""} onClick={() => setWindow(option)} aria-pressed={window?.id === option.id}><strong>{option.label}</strong><span>{option.detail}</span></button>)}</div></div>
      {visit.lateReschedule && <div className="mib-portal-schedule-request__fee-warning" role="alert"><TriangleAlert /><span><strong>{formatCustomerPortalLateRescheduleFee()} late reschedule warning</strong>
        <small>This change is within 24 hours of service. A {formatCustomerPortalLateRescheduleFee()} cancellation fee may apply.</small></span></div>}
      {move.error && <p className="mib-portal-error">{move.error.message}</p>}
    </section>
    <footer className="mib-portal-schedule-request__actions"><button type="button" className="mib-portal-schedule-request__back" onClick={onSkipInstead}>{visit.recurring ? "Skip instead" : "Cancel instead"}</button>
      <button type="button" className="mib-portal-primary" disabled={!dateKey || !window || move.isPending} onClick={() => dateKey && window && move.mutate({ jobId: visit.jobId, newDate: dateKey, window: window.id })}>
        {move.isPending ? "Moving…" : target ? `Move to ${target}` : "Choose a day and time"}<ArrowRight /></button></footer>
  </Dialog>;
}

const REASONS = ["Traveling", "Not needed this time", "Something else"] as const;
function SkipOrCancel({ visit, onClose, onRescheduleInstead }: { visit: Visit; onClose: () => void; onRescheduleInstead: () => void }) {
  const utils = trpc.useUtils();
  const change = trpc.customerPortal.skipOrCancelVisit.useMutation({ onSuccess: () => { void utils.customerPortal.me.invalidate(); } });
  const [reason, setReason] = useState<string | null>(null);
  const skip = visit.recurring;
  if (change.error?.data?.code === "PRECONDITION_FAILED") return <Dialog label="Your cleaning is today" onClose={onClose}><TextUs onClose={onClose} /></Dialog>;
  if (change.isSuccess) return <Dialog label={skip ? "Cleaning skipped" : "Cleaning cancelled"} onClose={onClose}><Done small={skip ? "SKIPPED" : "CANCELLED"} onClose={onClose}
    title={skip ? "Skipped." : "Cancelled."} text={skip ? `We've skipped ${longDate(visit.jobDate)}.${change.data.nextVisitDate ? ` Your next cleaning is ${longDate(change.data.nextVisitDate)}.` : " Your regular schedule continues."}`
      : `Your cleaning on ${longDate(visit.jobDate)} is cancelled. We'd love to see you again; you can book anytime in My Home.`} /></Dialog>;
  return <Dialog label={skip ? "Skip this cleaning" : "Cancel this cleaning"} onClose={onClose}>
    <header className="mib-portal-schedule-request__heading"><small>{skip ? "SKIP" : "CANCEL"}</small><h2>{skip ? "Skip this cleaning?" : "Cancel this cleaning?"}</h2>
      <p>{skip ? "Your regular schedule continues after this one." : "This is a one-time cleaning."}</p></header>
    <section className="mib-portal-schedule-request__workspace">
      <div className="mib-portal-schedule-request__current"><CalendarDays /><span><small>CLEANING</small><strong>{visit.serviceName || "Home cleaning"}</strong><em>{when(visit.jobDate, visit.arrival)}</em></span></div>
      <div className="mib-visit-action__reasons" role="group" aria-label="Reason (optional)"><span>Reason <em>Optional</em></span>
        {REASONS.map(option => <button type="button" key={option} className={reason === option ? "selected" : ""} aria-pressed={reason === option} onClick={() => setReason(reason === option ? null : option)}>{option}</button>)}</div>
      {visit.lateReschedule && <div className="mib-portal-schedule-request__fee-warning" role="alert"><TriangleAlert /><span><strong>{formatCustomerPortalLateRescheduleFee()} late change warning</strong>
        <small>This change is within 24 hours of service. A {formatCustomerPortalLateRescheduleFee()} cancellation fee may apply.</small></span></div>}
      {change.error && <p className="mib-portal-error">{change.error.message}</p>}
    </section>
    <footer className="mib-portal-schedule-request__actions"><button type="button" className="mib-portal-schedule-request__back" onClick={onRescheduleInstead}>Reschedule instead</button>
      <button type="button" className="mib-portal-primary" disabled={change.isPending} onClick={() => change.mutate({ jobId: visit.jobId, reason })}>
        {change.isPending ? (skip ? "Skipping…" : "Cancelling…") : skip ? `Skip ${longDate(visit.jobDate)}` : "Cancel my cleaning"}<ArrowRight /></button></footer>
  </Dialog>;
}

function CalendarChoice({ visit, onClose }: { visit: Visit; onClose: () => void }) {
  if (!visit.arrival) return <Dialog label="Add to calendar" onClose={onClose}><section className="mib-portal-schedule-request__confirmed"><small>ADD TO CALENDAR</small>
    <h2>Time not set yet.</h2><p>We&apos;ll text you the arrival time. Questions? Text us at {MIB_OFFICE_PHONE}.</p>
    <button type="button" className="mib-portal-primary" onClick={onClose}>Back to My Home <ArrowRight /></button></section></Dialog>;
  const event = { jobId: visit.jobId, date: visit.jobDate, arrival: visit.arrival, address: visit.address };
  const downloadIcs = () => {
    const url = URL.createObjectURL(new Blob([calendarIcs(event)], { type: "text/calendar;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "maids-in-black-cleaning.ics";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return <Dialog label="Add to calendar" onClose={onClose}>
    <header className="mib-portal-schedule-request__heading"><small>ADD TO CALENDAR</small><h2>Save the date.</h2><p>{when(visit.jobDate, visit.arrival)}</p></header>
    <section className="mib-visit-action__calendars">
      <button type="button" onClick={downloadIcs}><CalendarPlus /><span>Apple Calendar</span></button>
      <a href={googleCalendarUrl(event)} target="_blank" rel="noopener noreferrer"><CalendarPlus /><span>Google Calendar</span></a>
      <a href={outlookCalendarUrl(event)} target="_blank" rel="noopener noreferrer"><CalendarPlus /><span>Outlook</span></a>
    </section>
  </Dialog>;
}

/** "Stop email reminders" (from the email's footer). Texts on the day are unchanged. */
export function CustomerPortalStopReminders({ onClose }: { onClose: () => void }) {
  const stop = trpc.customerPortal.stopReminderEmails.useMutation();
  if (stop.isSuccess) return <Dialog label="Reminder emails stopped" onClose={onClose}><Done small="DONE" title="Reminder emails stopped." onClose={onClose}
    text="We won't email you reminders anymore. Want them back? Reply to any of our emails or text us." /></Dialog>;
  return <Dialog label="Stop reminder emails" onClose={onClose}>
    <header className="mib-portal-schedule-request__heading"><small>EMAIL REMINDERS</small><h2>Stop reminder emails?</h2>
      <p>You won&apos;t get the 3-day and 1-day emails anymore. You&apos;ll still get our texts on the day of your cleaning.</p></header>
    {stop.error && <p className="mib-portal-error">{stop.error.message}</p>}
    <footer className="mib-portal-schedule-request__actions"><button type="button" className="mib-portal-schedule-request__back" onClick={onClose}>Keep them</button>
      <button type="button" className="mib-portal-primary" disabled={stop.isPending} onClick={() => stop.mutate()}>{stop.isPending ? "Stopping…" : "Stop reminder emails"}<ArrowRight /></button></footer>
  </Dialog>;
}
