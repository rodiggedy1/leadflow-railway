/**
 * Team portal corrections in the Booking CRM (owner, 2026-12-13): when a team marks the wrong customer's job completed or
 * adds photos to the wrong appointment, staff can Reopen job and Remove photo. Each asks to confirm, is recorded on the
 * booking's Activity tab, and sends nothing to the customer or the team.
 */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import "./portal-job-corrections.css";

const when = (at: number | null | undefined) => at == null ? null
  : new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
const dateLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export const REOPEN_CONFIRM_TEXT = "Reopen this job? It will no longer show as Completed in the team portal, and the customer sign-off is removed, so the team can do the job again. Photos stay unless you remove them. Nothing is sent to the customer or the team.";
export const REMOVE_PHOTO_CONFIRM_TEXT = "Remove this photo from the appointment? The team and staff will no longer see it here. Nothing is sent to anyone.";

function useRefreshPortalViews() {
  const utils = trpc.useUtils();
  return async () => {
    await Promise.all([
      utils.leadflowJobs.staffPortalState.invalidate(),
      utils.leadflowJobs.staffSignoff.invalidate(),
      utils.leadflowJobs.staffPhotos.invalidate(),
      utils.bookings.activity.invalidate(),
    ]);
  };
}

/** The appointment's team portal status, with Reopen job when it is marked completed (Field management tab). */
export function PortalJobStatus({ bookingKey }: { bookingKey: string }) {
  const state = trpc.leadflowJobs.staffPortalState.useQuery({ bookingKey }, { staleTime: 10_000 });
  const refresh = useRefreshPortalViews();
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const reopen = trpc.leadflowJobs.staffReopenPortalJob.useMutation({
    onSuccess: async () => { setConfirming(false); setMessage({ tone: "ok", text: "Job reopened. The team can complete it again in the portal." }); await refresh(); },
    onError: error => { setConfirming(false); setMessage({ tone: "error", text: error.message || "The job could not be reopened." }); },
  });
  const data = state.data;
  if (state.isLoading || state.isError || !data) return null;
  const signedOnly = !data.completed && data.signedOffAt != null;
  if (!data.completed && !signedOnly && !message) return null;
  return (
    <section className="bcr-editor-section bcr-portal-status" aria-label="Team portal status">
      <div className="bcr-photo-review-title">
        <div>
          <small>TEAM PORTAL</small>
          <h3>{data.completed ? "Marked completed" : signedOnly ? "Customer sign-off saved" : "Not completed"}</h3>
          <p>
            {dateLabel(data.jobDate)} appointment
            {data.portalTeam ? ` · by ${data.portalTeam}` : ""}
            {data.completed && when(data.completedAt) ? ` · ${when(data.completedAt)}` : ""}
          </p>
        </div>
      </div>
      {message && <p className={`bcr-portal-status-note ${message.tone}`} role="status">{message.text}</p>}
      {(data.completed || signedOnly) && (data.past ? (
        <p className="bcr-portal-status-note">This appointment is in the past, so it stays as it is.</p>
      ) : confirming ? (
        <div className="bcr-portal-confirm" role="alertdialog" aria-label="Reopen job">
          <p>{REOPEN_CONFIRM_TEXT}</p>
          <div>
            <button type="button" className="bcr-portal-danger" disabled={reopen.isPending}
              onClick={() => data && reopen.mutate({ bookingKey, leadflowJobId: data.leadflowJobId })}>
              {reopen.isPending ? "Reopening…" : "Yes, reopen job"}
            </button>
            <button type="button" disabled={reopen.isPending} onClick={() => setConfirming(false)}>Keep as done</button>
          </div>
        </div>
      ) : (
        <button type="button" className="bcr-portal-action" onClick={() => { setMessage(null); setConfirming(true); }}>Reopen job</button>
      ))}
    </section>
  );
}

/** Remove photo, inside the photo viewer. */
export function RemovePortalPhoto({ bookingKey, photoId, onRemoved }: { bookingKey: string; photoId: number; onRemoved: () => void }) {
  const refresh = useRefreshPortalViews();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = trpc.leadflowJobs.staffRemovePortalPhoto.useMutation({
    onSuccess: async () => { setConfirming(false); onRemoved(); await refresh(); },
    onError: failure => { setConfirming(false); setError(failure.message || "The photo could not be removed."); },
  });
  if (confirming) return (
    <span className="bcr-photo-remove-confirm" role="alertdialog" aria-label="Remove photo">
      <span>{REMOVE_PHOTO_CONFIRM_TEXT}</span>
      <button type="button" className="bcr-portal-danger" disabled={remove.isPending} onClick={() => remove.mutate({ bookingKey, photoId })}>
        {remove.isPending ? "Removing…" : "Yes, remove"}
      </button>
      <button type="button" disabled={remove.isPending} onClick={() => setConfirming(false)}>Keep photo</button>
    </span>
  );
  return (
    <>
      {error && <span className="bcr-photo-remove-error" role="status">{error}</span>}
      <button type="button" className="bcr-photo-remove" onClick={() => { setError(null); setConfirming(true); }}>Remove photo</button>
    </>
  );
}
