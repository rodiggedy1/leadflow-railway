import { useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Modal } from "@/components/BookingCancelReinstate";

/**
 * "Move to LeadFlow" on a Launch27 job (owner-approved 2026-12-09).
 * A. Customer not in LeadFlow yet: the job's Launch27 schedule is migrated here, with the migration page's own migration.
 * B. Customer already has a LeadFlow booking: add this job to it as an appointment, or delete this Launch27 copy.
 * Nothing is sent to customers or teams; Launch27 isn't changed; payments follow the existing billing switch.
 */
const money = (cents: number | null | undefined) => cents == null ? "—" : `$${(cents / 100).toFixed(2)}`;
const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const FREQUENCY: Record<string, string> = { "one-time": "One time", weekly: "Weekly", biweekly: "Every 2 weeks", triweekly: "Every 3 weeks", fourweekly: "Every 4 weeks", monthly: "Monthly" };
const box = { border: "1px solid #e4e7ec", borderRadius: 10, padding: 12, marginTop: 10 } as const;
const note = (color: string) => ({ display: "block", color, fontSize: 13, marginTop: 4 }) as const;

export function Launch27MoveDialog({ jobId, onClose, onDone }: { jobId: number; onClose: () => void; onDone: (message: string) => void }) {
  const utils = trpc.useUtils();
  const state = trpc.launch27Migration.moveState.useQuery({ jobId }, { retry: false, staleTime: 0 });
  const preview = trpc.launch27Migration.movePreview.useMutation({ retry: false });
  const migrate = trpc.launch27Migration.moveMigrate.useMutation({ retry: false });
  const addVisit = trpc.launch27Migration.moveVisit.useMutation({ retry: false });
  const removeCopy = trpc.launch27Migration.removeCopy.useMutation({ retry: false });
  const [ownBooking, setOwnBooking] = useState(false);
  const busy = migrate.isPending || addVisit.isPending || removeCopy.isPending;
  const data = state.data;
  const inLeadflow = Boolean(data?.bookings.length);
  const showMigrate = Boolean(data && !data.blocked && (!inLeadflow || ownBooking));

  // A: read Launch27 once the popup knows the customer isn't in LeadFlow (or staff chose "its own booking").
  useEffect(() => {
    if (showMigrate && !preview.data && !preview.isPending && !preview.error) preview.mutate({ jobId });
  }, [showMigrate, preview, jobId]);

  const finish = async (message: string) => {
    await utils.invalidate();
    onDone(message);
  };
  const fail = (error: unknown) => toast.error((error as Error).message);

  const runMigrate = async (scheduleKey: string) => {
    try {
      const outcome = await migrate.mutateAsync({ jobId, scheduleKey });
      if (outcome?.result !== "migrated") { toast.error(outcome?.reason ?? "Not moved."); return; }
      await finish(`Moved to LeadFlow as ${outcome.publicBookingNumber}: ${outcome.visitsConverted ?? 0} visits converted, ${outcome.visitsCreated ?? 0} added, ${outcome.laterVisitsAdded ?? 0} later visits.`);
    } catch (error) { fail(error); }
  };
  const runAddVisit = async (bookingId: number) => {
    try {
      const result = await addVisit.mutateAsync({ jobId, bookingId });
      await finish(`Added to ${result.publicBookingNumber} as the ${dayLabel(result.date)} appointment${result.teamName ? ` (${result.teamName})` : " (unassigned)"}.`);
    } catch (error) { fail(error); }
  };
  const runRemove = async () => {
    if (!data || !window.confirm(`Delete this Launch27 copy of ${data.job.customerName} (${dayLabel(data.job.date)}) from LeadFlow?\n\nIt leaves the Day Board, the Booking CRM and the team app. Launch27 isn't changed. You can put it back from Settings → Launch27 migration.`)) return;
    try {
      await removeCopy.mutateAsync({ jobId, confirmed: true });
      await finish("Launch27 copy deleted from LeadFlow.");
    } catch (error) { fail(error); }
  };

  const schedule = preview.data?.schedule ?? null;
  const blocking = schedule?.flags.filter(flag => flag.severity === "blocking") ?? [];
  const toConfirm = schedule?.flags.filter(flag => flag.severity === "confirm" && flag.code !== "possible_duplicate") ?? [];
  const noVisitThatDay = inLeadflow && !data!.bookings.some(booking => booking.visitOnDate);

  return <Modal label="Move to LeadFlow" onClose={busy ? () => undefined : onClose}>
    <div style={{ padding: "0 16px 16px" }} aria-busy={state.isLoading || preview.isPending || busy}>
      {state.isLoading && <p><Loader2 size={14} className="animate-spin" /> Checking this job…</p>}
      {state.error && <p style={note("#b42318")}>{state.error.message}</p>}
      {data && <>
        <p style={{ margin: "8px 0 0" }}><b>{data.job.customerName}</b> · {dayLabel(data.job.date)} · {money(data.job.amountCents)}{data.job.teamName ? ` · ${data.job.teamName}` : ""}</p>
        <small style={note("#475467")}>{data.job.serviceName ?? "Service not listed"}{data.job.address ? ` · ${data.job.address}` : ""}</small>
        {data.blocked && <p style={note("#b42318")}><AlertTriangle size={13} /> {data.blocked}</p>}

        {/* B: already a LeadFlow booking. */}
        {!data.blocked && inLeadflow && !ownBooking && <div style={box}>
          <b>Already {data.bookings.length === 1 ? "a LeadFlow booking" : `${data.bookings.length} LeadFlow bookings`}</b>
          {data.bookings.map(booking => <div key={booking.id} style={{ marginTop: 8 }}>
            <small style={note("#344054")}>{booking.publicBookingNumber} · {FREQUENCY[booking.recurrence] ?? booking.recurrence} · {booking.serviceName}{booking.address ? ` · ${booking.address}` : ""}</small>
            {booking.visitOnDate
              ? <small style={note("#475467")}>Already has a visit on {dayLabel(data.job.date)}: this Launch27 job is a duplicate.</small>
              : data.canAddVisit && <button type="button" className="bcr-book-again" style={{ marginTop: 6 }} disabled={busy} onClick={() => void runAddVisit(booking.id)}>
                {addVisit.isPending ? "Adding…" : `Add this visit to ${booking.publicBookingNumber}`}</button>}
          </div>)}
          {data.canAddVisit && <small style={note("#475467")}>Adding keeps this job's date, time, price ({money(data.job.amountCents)}) and team.</small>}
          {noVisitThatDay && <small style={note("#9a6700")}><AlertTriangle size={12} /> No LeadFlow booking has a visit on {dayLabel(data.job.date)}. Deleting this copy leaves no cleaning for {data.job.customerName} that day; add it to a booking instead to keep it.</small>}
          <button type="button" className="bcr-save-changes" style={{ marginTop: 10, background: "#b42318" }} disabled={busy} onClick={() => void runRemove()}>
            {removeCopy.isPending ? "Deleting…" : "Delete this Launch27 copy"}</button>
          <div><button type="button" className="settings-quiet" style={{ marginTop: 8, fontSize: 12 }} disabled={busy} onClick={() => setOwnBooking(true)}>
            It's a different schedule: move it as its own LeadFlow booking</button></div>
        </div>}

        {/* A: migrate this customer's Launch27 schedule. */}
        {showMigrate && <div style={box}>
          <b>{inLeadflow ? "Move as its own LeadFlow booking" : "Not in LeadFlow yet"}</b>
          {preview.isPending && <p><Loader2 size={14} className="animate-spin" /> Reading this customer's upcoming visits in Launch27…</p>}
          {preview.error && <p style={note("#b42318")}>{preview.error.message}</p>}
          {preview.data && !schedule && <p style={note("#b42318")}>Launch27 doesn't list this job among its upcoming visits any more, so it can't be moved.</p>}
          {schedule && <>
            <small style={note("#344054")}>{FREQUENCY[schedule.recurrence ?? ""] ?? schedule.launch27Frequency} · {schedule.visits.length} upcoming visit{schedule.visits.length === 1 ? "" : "s"} from {dayLabel(schedule.firstVisit.date)}{schedule.firstVisit.localTime ? ` at ${schedule.firstVisit.localTime}` : ""}</small>
            <small style={note("#344054")}>First visit {money(schedule.firstVisit.amountCents)}{schedule.laterVisitAmountCents !== null ? ` · later visits ${money(schedule.laterVisitAmountCents)}` : ""} (exact Launch27 prices)</small>
            <small style={note("#344054")}>Team: {schedule.leadflowTeam?.name ?? (schedule.launch27Team ? `none linked to "${schedule.launch27Team.title}" (unassigned)` : "unassigned")}</small>
            {blocking.map(flag => <small key={flag.code} style={note("#b42318")}><AlertTriangle size={12} /> {flag.message}</small>)}
            {toConfirm.map(flag => <small key={flag.code} style={note("#9a6700")}><AlertTriangle size={12} /> {flag.message}</small>)}
            {!preview.data!.recurringVisitsOn && schedule.recurrence !== "one-time" && <small style={note("#b42318")}>Turn on Recurring visits (Settings → General) first.</small>}
            <small style={note("#475467")}>Nothing is sent to the customer or the team. Launch27 isn't changed.</small>
            <button type="button" className="bcr-book-again" style={{ marginTop: 10 }}
              disabled={busy || blocking.length > 0 || schedule.status === "migrated" || schedule.status === "blocked"} onClick={() => void runMigrate(schedule.key)}>
              {migrate.isPending ? "Moving…" : "Move to LeadFlow"}</button>
          </>}
          {inLeadflow && <div><button type="button" className="settings-quiet" style={{ marginTop: 8, fontSize: 12 }} disabled={busy} onClick={() => setOwnBooking(false)}>Back</button></div>}
        </div>}
      </>}
    </div>
  </Modal>;
}
