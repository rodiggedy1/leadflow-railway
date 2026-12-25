/**
 * Schedule → "Emergency: team can't work" (owner-approved 2026-12-25; server/emergencyCase.ts). Pick the team and, if you
 * know them, tick the jobs they can't make. With no ticks, LeadFlow asks the team which jobs. Then the emergency card in
 * Command Chat takes over (customer texts, offers to the other teams, first team to accept gets the job).
 */
import { useState } from "react";
import { Siren, X } from "lucide-react";
import { trpc } from "@/lib/trpc";

export function EmergencyStartPopup({ onClose }: { onClose: () => void }) {
  const today = trpc.emergencyCase.todaysTeams.useQuery(undefined, { retry: false });
  const [teamId, setTeamId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [jobIds, setJobIds] = useState<number[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const start = trpc.emergencyCase.start.useMutation({
    onSuccess: result => setMessage(result.alreadyOpen ? "This team's emergency is already open. See its card in Command Chat." : "Started. Follow it on the emergency card in Command Chat."),
    onError: error => setMessage(error.message),
  });
  const team = today.data?.teams.find(entry => entry.teamId === teamId);
  return <div className="scr-modal-backdrop" onClick={onClose}>
    <section className="scr-modal" role="dialog" aria-label="Emergency: team can't work" onClick={event => event.stopPropagation()}>
      <header><div><Siren /><span><b>Emergency: team can't work</b><small>LeadFlow tells the customers and offers the jobs to the other teams working today</small></span></div>
        <button type="button" aria-label="Close" onClick={onClose}><X /></button></header>
      <div className="scr-live-team-form">
        {today.isLoading ? <p>Loading today's teams…</p> : !today.data?.teams.length ? <p>No team has jobs left today.</p> : <>
          <label>Team
            <select value={teamId ?? ""} onChange={event => { setTeamId(event.target.value ? Number(event.target.value) : null); setJobIds([]); }}>
              <option value="">Pick the team…</option>
              {today.data.teams.map(entry => <option key={entry.teamId} value={entry.teamId}>{entry.teamName} ({entry.jobs.length} job{entry.jobs.length === 1 ? "" : "s"})</option>)}
            </select></label>
          <label>What happened<input value={reason} maxLength={120} placeholder="For example: car broke down" onChange={event => setReason(event.target.value)} /></label>
          {team && <fieldset><legend>Jobs they can't make (leave empty to ask the team)</legend>
            {team.jobs.map(job => <label key={job.jobId} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={jobIds.includes(job.jobId)} onChange={event => setJobIds(event.target.checked ? [...jobIds, job.jobId] : jobIds.filter(id => id !== job.jobId))} />
              {job.customerName}{job.town ? ` in ${job.town}` : ""} · {job.timeLabel}</label>)}
          </fieldset>}
        </>}
        {message && <p role="status">{message}</p>}
        <div>
          <button type="button" onClick={onClose}>{start.isSuccess ? "Done" : "Cancel"}</button>
          <button type="button" disabled={!teamId || start.isPending || start.isSuccess}
            onClick={() => start.mutate({ teamId: teamId!, reason: reason.trim() || undefined, jobIds: jobIds.length ? jobIds : undefined })}>
            {start.isPending ? "Starting…" : jobIds.length ? "Start: cover these jobs" : "Start: ask the team"}</button>
        </div>
      </div>
    </section>
  </div>;
}
