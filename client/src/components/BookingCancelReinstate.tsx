// Booking CRM (owner-approved 2026-11-30): cancellation confirmation, Cancelled tab and reinstatement. Staff only.
// Nothing here charges, refunds, releases or pre-authorizes anything; payments that need attention are only shown.
import { useEffect, useState } from "react";
import { AlertTriangle, Lock, RotateCcw, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import "./booking-cancel-reinstate.css";

const FREQUENCY: Record<string, string> = { "one-time": "One time", weekly: "Weekly", biweekly: "Every 2 weeks", triweekly: "Every 3 weeks", fourweekly: "Every 4 weeks", monthly: "Monthly" };
export const frequencyLabel = (value: string | null | undefined) => (value && FREQUENCY[value]) || value || "—";
export const dateLabel = (date: string | null | undefined) => date
  ? new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "—";
export const timeLabel = (time: string | null | undefined) => {
  if (!time || !/^\d{2}:\d{2}/.test(time)) return "";
  const [h, m] = time.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const money = (cents: number | null | undefined) => cents == null ? "—" : `$${(cents / 100).toFixed(2)}`;
const when = (at: number | null | undefined) => at ? new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const errorText = (error: unknown) => (error as { message?: string })?.message || "Please try again.";

export function Modal({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="bcx-backdrop" role="dialog" aria-modal="true" aria-label={label} onClick={onClose}>
      <section className="bcx-modal" onClick={event => event.stopPropagation()}>
        <header><h2>{label}</h2><button type="button" aria-label="Close" onClick={onClose}><X size={16} /></button></header>
        {children}
      </section>
    </div>
  );
}

// ───────────── Cancellation confirmation ─────────────
type CancelChoice = "visit" | "reschedule" | "future";
export function CancelBookingDialog({ model, onClose }: { model: any; onClose: () => void }) {
  const active = model.active;
  const utils = trpc.useUtils();
  const native = active?.source === "booking";
  const [jobId, setJobId] = useState<number | null>(model.activeAppointmentJobId ?? null);
  const preview = trpc.bookings.cancellationPreview.useQuery({ bookingId: active?.id ?? 0, jobId }, { enabled: Boolean(native && active?.id), staleTime: 0 });
  const cancel = trpc.bookings.cancelByStaff.useMutation({ retry: false });
  const reschedule = trpc.leadflowJobs.update.useMutation({ retry: false });
  const rescheduleBooking = trpc.bookings.updateDetails.useMutation({ retry: false });
  // Nothing is preselected: staff always choose the scope themselves (owner, 2026-11-30).
  const [choice, setChoice] = useState<CancelChoice | null>(null);
  const [reason, setReason] = useState("");
  const [moveDate, setMoveDate] = useState("");
  const [moveTime, setMoveTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const data = preview.data;
  const appointment = data?.appointment ?? null;
  useEffect(() => {
    if (!data) return;
    if (!data.recurring && choice === "visit") setChoice(null);
    if (appointment) { setMoveDate(appointment.date); setMoveTime(appointment.time ?? "09:00"); }
    if (appointment?.jobId && jobId === null) setJobId(appointment.jobId);
  }, [data?.appointment?.jobId, data?.appointment?.date, data?.recurring]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!active) return null;
  const done = (message: string, notice: string | null = null) => {
    void message; // Done: the dialog closes; no green banner (owner, 2026-12-16), except when no next visit was added.
    model.setImportSummary?.(null);
    if (notice) model.setImportSummary?.(notice);
    model.refreshBookingAndFunnelQueries?.();
    void utils.bookings.cancelledList.invalidate();
    onClose();
  };
  if (!native) {
    // Leads, quotes and portal requests: the same cancellation as before, after a confirmation.
    return (
      <Modal label="Cancel this request?" onClose={onClose}>
        <dl className="bcx-facts"><dt>Customer</dt><dd>{active.customerName}</dd>
          <dt>Requested</dt><dd>{dateLabel(active.requestedLocalDate)}{active.requestedLocalTime ? ` · ${timeLabel(active.requestedLocalTime)}` : ""}</dd></dl>
        <footer className="bcx-actions">
          <button type="button" onClick={onClose}>Keep booking</button>
          <button type="button" className="danger" disabled={model.cancellationPending} onClick={() => { model.cancelActiveRecord(); onClose(); }}>Confirm cancellation</button>
        </footer>
      </Modal>
    );
  }
  const busy = cancel.isPending || reschedule.isPending || rescheduleBooking.isPending;
  const attention = data ? (choice === "visit" ? data.paymentAttention.visit : choice === "future" ? data.paymentAttention.future : []) : [];
  const submit = async () => {
    if (!data || busy || !choice) return;
    setError(null);
    try {
      if (choice === "reschedule" && appointment) {
        // An appointment with a record moves on its own (as on the Day Board); a first appointment without a record yet is
        // the booking's own date and time (the booking's existing schedule save, this appointment only).
        if (appointment.jobId) await reschedule.mutateAsync({ jobId: appointment.jobId, jobDate: moveDate, jobTime: moveTime, rescheduleMode: "visit" });
        else await rescheduleBooking.mutateAsync({ bookingId: data.bookingId, requestedLocalDate: moveDate, requestedLocalTime: moveTime, rescheduleMode: "visit" });
        done(`${data.customerName}'s ${dateLabel(appointment.date)} appointment was moved to ${dateLabel(moveDate)} ${timeLabel(moveTime)}.`);
        return;
      }
      const result = await cancel.mutateAsync({ bookingId: data.bookingId, jobId: appointment?.jobId ?? null, scope: choice === "visit" ? "visit" : "future", reason: reason.trim() || null });
      const count = result.record.affected.length;
      const flagged = result.record.paymentAttention.length ? " Payment needs review (see the Cancelled tab)." : "";
      done(choice === "visit" && appointment
        ? `${data.customerName}'s ${dateLabel(appointment.date)} appointment was cancelled. The recurring schedule continues${result.nextVisit?.date ? ` (next: ${dateLabel(result.nextVisit.date)})` : ""}.${flagged}`
        : `${data.customerName}'s ${data.recurring ? "recurring schedule" : "booking"} was cancelled (${count} appointment${count === 1 ? "" : "s"}).${flagged}`,
        result.scheduleNotice ? `Cancelled. ${result.scheduleNotice}` : null);
    } catch (failure) { setError(errorText(failure)); }
  };
  return (
    <Modal label={data && !data.recurring ? "Cancel booking?" : "Cancel appointment?"} onClose={onClose}>
      {preview.isLoading ? <p className="bcx-muted">Loading…</p> : preview.isError || !data ? <p className="bcx-error">{errorText(preview.error)}</p> : <>
        <dl className="bcx-facts">
          <dt>Customer</dt><dd>{data.customerName}</dd>
          <dt>Appointment</dt><dd>{appointment ? `${dateLabel(appointment.date)}${appointment.time ? ` · ${timeLabel(appointment.time)}` : ""}${appointment.firstVisit ? " · first appointment" : ""}`
            : "No upcoming appointment"}</dd>
          <dt>Price</dt><dd>{money(appointment?.amountCents ?? data.bookingAmountCents)}</dd>
          <dt>Frequency</dt><dd>{frequencyLabel(data.recurrence)}</dd>
          {appointment?.teamName && <><dt>Team</dt><dd>{appointment.teamName}</dd></>}
        </dl>
        {data.appointments.length > 1 && (
          <label className="bcx-field">Appointment
            <select value={appointment?.jobId ?? ""} disabled={busy} onChange={event => setJobId(Number(event.target.value))}>
              {data.appointments.map(row => <option key={row.jobId} value={row.jobId}>{dateLabel(row.date)}{row.time ? ` · ${timeLabel(row.time)}` : ""}{row.teamName ? ` · ${row.teamName}` : ""}</option>)}
            </select>
          </label>
        )}
        {(appointment || data.recurring) && (
          <div className="bcx-choices" role="radiogroup" aria-label="What to do">
            {data.recurring && appointment && <label className={choice === "visit" ? "selected" : ""}><input type="radio" name="bcx-choice" checked={choice === "visit"} onChange={() => setChoice("visit")} />
              <span><strong>Cancel this appointment only</strong><small>Other appointments keep their dates, prices, notes and team.</small></span></label>}
            {appointment && <label className={choice === "reschedule" ? "selected" : ""}><input type="radio" name="bcx-choice" checked={choice === "reschedule"} onChange={() => setChoice("reschedule")} />
              <span><strong>Reschedule this appointment</strong><small>Move only this appointment to another date or time.</small></span></label>}
            <label className={choice === "future" ? "selected" : ""}><input type="radio" name="bcx-choice" checked={choice === "future"} onChange={() => setChoice("future")} />
              <span><strong>{data.recurring ? "Cancel this and all future appointments" : "Cancel this booking"}</strong>
                <small>{data.recurring ? `${appointment ? `This appointment and ${data.laterCount} later one${data.laterCount === 1 ? "" : "s"}` : "Every upcoming appointment"}; the schedule stops. Completed appointments are not affected.` : "Completed appointments are not affected."}</small></span></label>
          </div>
        )}
        {choice && (
          <p className={`bcx-consequence ${choice === "future" && data.recurring ? "ends" : ""}`} role="note">
            {choice === "visit" ? `The recurring schedule continues${data.scheduleNext ? `: next appointment ${dateLabel(data.scheduleNext)}` : ""}. Only this appointment is cancelled.`
              : choice === "reschedule" ? (data.recurring ? "The recurring schedule continues unchanged. Only this appointment moves." : "Only this appointment moves.")
              : data.recurring ? "The recurring schedule will be cancelled. No more appointments will be made for this customer." : "This one-time booking will be cancelled."}
          </p>
        )}
        {!choice && <p className="bcx-muted">Choose what to do.</p>}
        {choice === "reschedule" && appointment ? (
          <div className="bcx-row">
            <label className="bcx-field">Date<input type="date" value={moveDate} disabled={busy} onChange={event => setMoveDate(event.target.value)} /></label>
            <label className="bcx-field">Time<input type="time" value={moveTime} disabled={busy} onChange={event => setMoveTime(event.target.value)} /></label>
          </div>
        ) : (
          <label className="bcx-field">Reason (optional)
            <textarea rows={2} maxLength={500} value={reason} disabled={busy} placeholder="e.g. Customer is traveling" onChange={event => setReason(event.target.value)} />
          </label>
        )}
        {data.started && choice !== "reschedule" && <p className="bcx-warning"><AlertTriangle size={13} />The team has already started this appointment.</p>}
        {attention.map(text => <p key={text} className="bcx-warning"><AlertTriangle size={13} />{text}</p>)}
        {error && <p className="bcx-error" role="alert">{error}</p>}
      </>}
      <footer className="bcx-actions">
        <button type="button" disabled={busy} onClick={onClose}>Keep booking</button>
        {choice === "reschedule"
          ? <button type="button" className="primary" disabled={busy || !data || !moveDate || !moveTime} onClick={submit}>{busy ? "Saving…" : "Save new date"}</button>
          : <button type="button" className="danger" disabled={busy || !data || !choice} onClick={submit}>{busy ? "Cancelling…" : "Confirm cancellation"}</button>}
      </footer>
    </Modal>
  );
}

// ───────────── Reinstate ─────────────
export function ReinstateDialog({ bookingId, jobId, teams, onClose, onDone }: { bookingId: number; jobId: number | null; teams: Array<{ id: number; name: string }>;
  onClose: () => void; onDone: (message: string) => void }) {
  const utils = trpc.useUtils();
  const preview = trpc.bookings.reinstatePreview.useQuery({ bookingId, jobId }, { staleTime: 0 });
  const reinstate = trpc.bookings.reinstate.useMutation({ retry: false });
  const data = preview.data;
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [date, setDate] = useState(""), [time, setTime] = useState(""), [teamId, setTeamId] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return;
    setPicked(new Set(data.appointments.map(row => row.jobId)));
    setDate(data.date); setTime(data.time ?? "09:00"); setTeamId(data.teamId ? String(data.teamId) : "");
  }, [data]);
  const title = !data ? "Reinstate" : data.mode === "appointment" ? "Reinstate appointment" : data.recurrence === "one-time" ? "Reinstate booking" : "Reinstate recurring schedule";
  const chosen = data ? data.appointments.filter(row => picked.has(row.jobId)) : [];
  const currentTeam = data?.appointments[0]?.teamId ?? data?.teamId ?? null;
  const submit = async () => {
    if (!data) return;
    setError(null);
    try {
      const result = await reinstate.mutateAsync({ bookingId, mode: data.mode, jobIds: chosen.map(row => row.jobId), date, time,
        teamId: teamId && Number(teamId) !== currentTeam ? Number(teamId) : null, reason: null });
      void utils.bookings.cancelledList.invalidate();
      onDone(`${data.customerName}: reinstated (${result.dates.length} appointment${result.dates.length === 1 ? "" : "s"}${result.dates[0] ? `, next ${dateLabel(result.dates.sort()[0])}` : ""}).`);
    } catch (failure) { setError(errorText(failure)); }
  };
  return (
    <Modal label={title} onClose={onClose}>
      {preview.isLoading ? <p className="bcx-muted">Loading…</p> : preview.isError || !data ? <p className="bcx-error">{errorText(preview.error)}</p> : <>
        <dl className="bcx-facts"><dt>Customer</dt><dd>{data.customerName}</dd><dt>Frequency</dt><dd>{frequencyLabel(data.recurrence)}</dd></dl>
        {data.mode === "schedule" && data.appointments.length > 0 && <>
          <p className="bcx-muted">Appointments to restore{data.recorded ? " (the ones this cancellation took)" : ". Cancelled before cancellations were recorded: untick any that were skipped on purpose"}:</p>
          <ul className="bcx-list" aria-label="Appointments to restore">
            {data.appointments.map(row => (
              <li key={row.jobId}><label><input type="checkbox" checked={picked.has(row.jobId)} onChange={event => {
                const next = new Set(picked); if (event.target.checked) next.add(row.jobId); else next.delete(row.jobId); setPicked(next);
              }} />{dateLabel(row.date)}{row.time ? ` · ${timeLabel(row.time)}` : ""} · {money(row.amountCents)}{row.teamName ? ` · ${row.teamName}` : ""}</label></li>
            ))}
          </ul>
        </>}
        {data.mode === "appointment" && <p className="bcx-muted">Restores the {dateLabel(data.appointments[0]?.date)} appointment ({money(data.appointments[0]?.amountCents)}). Other appointments are not changed.</p>}
        {data.createsAppointment && <p className="bcx-muted">Its cancelled appointments are all in the past: one appointment is created on the date below and the schedule continues from it.</p>}
        <div className="bcx-row">
          <label className="bcx-field">Date<input type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
          <label className="bcx-field">Time<input type="time" value={time} onChange={event => setTime(event.target.value)} /></label>
          <label className="bcx-field">Team<select value={teamId} onChange={event => setTeamId(event.target.value)}>
            <option value="">{currentTeam ? "Keep current team" : "No team"}</option>
            {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
          </select></label>
        </div>
        {data.mode === "schedule" && chosen.length > 1 && <p className="bcx-muted">Date and time apply to the first appointment; the others keep their dates.</p>}
        {error && <p className="bcx-error" role="alert">{error}</p>}
      </>}
      <footer className="bcx-actions">
        <button type="button" disabled={reinstate.isPending} onClick={onClose}>Keep cancelled</button>
        <button type="button" className="primary" disabled={reinstate.isPending || !data || !date || !time || (data.mode === "schedule" && data.appointments.length > 0 && chosen.length === 0)} onClick={submit}>
          <RotateCcw size={13} />{reinstate.isPending ? "Reinstating…" : "Reinstate"}</button>
      </footer>
    </Modal>
  );
}

// ───────────── Cancelled tab ─────────────
const TYPE_LABEL: Record<string, string> = { one_time_booking: "Cancelled booking", recurring_schedule: "Cancelled schedule", appointment: "Cancelled appointment", skipped_appointment: "Skipped appointment" };
export function CancelledPanel({ onOpen, onReinstate }: { onOpen: (bookingId: number) => void; onReinstate: (bookingId: number, jobId: number | null) => void }) {
  const list = trpc.bookings.cancelledList.useQuery(undefined, { staleTime: 10_000 });
  const [search, setSearch] = useState("");
  const [type, setType] = useState<string>("all");
  const items = (list.data?.items ?? []).filter(item => (type === "all" || item.type === type)
    && (!search.trim() || `${item.customerName} ${item.publicBookingNumber}`.toLowerCase().includes(search.trim().toLowerCase())));
  return (
    <section className="bcx-panel" aria-label="Cancelled bookings and appointments">
      <div className="bcx-panel-head">
        <input value={search} placeholder="Search customer or booking number" aria-label="Search cancelled" onChange={event => setSearch(event.target.value)} />
        <select value={type} aria-label="Type" onChange={event => setType(event.target.value)}>
          <option value="all">All types</option>
          {Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <small>{list.data ? `From ${dateLabel(list.data.from)}` : ""}</small>
      </div>
      {list.isLoading ? <p className="bcx-muted">Loading…</p> : list.isError ? <p className="bcx-error">{errorText(list.error)}</p>
        : items.length === 0 ? <p className="bcx-muted">Nothing cancelled.</p>
        : <ul className="bcx-items">
          {items.map(item => (
            <li key={item.key} className={`bcx-item ${item.type}`}>
              <div className="bcx-item-main">
                <span className={`bcx-badge ${item.type}`}>{TYPE_LABEL[item.type]}</span>
                <button type="button" className="bcx-link" onClick={() => onOpen(item.bookingId)}>{item.customerName}</button>
                <small>{item.publicBookingNumber}{item.migrated ? " · migrated" : ""}</small>
              </div>
              <div className="bcx-item-facts">
                <span><strong>{dateLabel(item.date)}{item.time ? ` · ${timeLabel(item.time)}` : ""}</strong></span>
                <span>{money(item.amountCents)}</span>
                <span>{frequencyLabel(item.recurrence)}</span>
                {item.type === "recurring_schedule" && <span>{item.appointmentCount} appointment{item.appointmentCount === 1 ? "" : "s"}</span>}
              </div>
              <div className="bcx-item-why">
                <span>{item.reason ? item.reason : <em>No reason recorded</em>}</span>
                <span className="bcx-by">{item.by ? `${item.by}${item.at ? ` · ${when(item.at)}` : ""}` : "—"}</span>
              </div>
              {item.paymentAttention.length > 0 && <p className="bcx-warning" title={item.paymentAttention.join(" ")}><Lock size={11} />Payment needs review</p>}
              <div className="bcx-item-actions">
                <button type="button" onClick={() => onOpen(item.bookingId)}>Open</button>
                <button type="button" className="primary" onClick={() => onReinstate(item.bookingId, item.jobId)}><RotateCcw size={12} />Reinstate</button>
              </div>
            </li>
          ))}
        </ul>}
    </section>
  );
}
