/**
 * Emergency card (owner-approved 2026-12-25; server/emergencyCase.ts). A team can't make it to today's jobs: the card shows
 * which jobs, each job's state (offered to N teams / taken by X / nobody yet), every text LeadFlow sent word for word, and
 * the buttons [Offer again] [Assign a team myself] [Text Emily to reschedule]. While the team hasn't said which jobs, staff
 * can tick them here. Texts LeadFlow wasn't allowed to send on its own wait under "Send these texts".
 */
import { useState } from "react";
import { MessageSquare, Siren, StickyNote } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useTaskPopupLook } from "@/components/taskPopupLook";
import { BoardCard, CardButton, CardConfirm, CardPanel, CardRows, ClaimFoot, DoneLine, useBoardCardClaim } from "./BoardCard";
import { ChangeStrip } from "./ChangeCard";
import { teamStrip } from "./changeCardModel";
import "./lockout-classic.css";

const first = (name: string | null | undefined) => String(name ?? "").trim().replace(/^team\s+/i, "").split(/\s+/)[0] || "them";
const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

export function emergencyIntro(body: string): string {
  return body.trim() || "A team can't make it to today's jobs.";
}

type Job = { jobId: number; customerName: string; town: string | null; timeLabel: string; service: string; state: string; offeredTo: string[]; skipped: string[];
  takenBy: { teamName: string; laterTime: string | null } | null };
export function jobLine(job: Job): string {
  if (job.state === "taken") return `Taken by ${job.takenBy?.teamName ?? "another team"}${job.takenBy?.laterTime ? ` (can come at ${job.takenBy.laterTime})` : ""}`;
  if (job.state === "offered") return `Offered to ${job.offeredTo.length} team${job.offeredTo.length === 1 ? "" : "s"}, nobody yet`;
  if (job.state === "office") return job.offeredTo.length ? `Nobody has taken it (offered to ${job.offeredTo.length})` : "Nobody to offer it to";
  if (job.state === "confirmed") return "Getting it covered";
  if (job.state === "closed") return "Customer asked to reschedule";
  if (job.state === "checking") return "Checking with the team";
  return "They can still make it";
}

export function EmergencyCaseCard({ messageId }: { messageId: number }) {
  const utils = trpc.useUtils();
  const card = trpc.emergencyCase.get.useQuery({ messageId }, { retry: false, refetchInterval: query => query.state.data?.active ? 15_000 : false });
  const [notice, setNotice] = useState<string | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const [picking, setPicking] = useState<Record<number, string>>({});
  const refresh = () => {
    void utils.emergencyCase.get.invalidate({ messageId });
    void utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
  };
  const fail = (error: { message: string }) => setNotice(error.message);
  const confirm = trpc.emergencyCase.confirmJobs.useMutation({ onSuccess: () => { setTicked([]); refresh(); }, onError: fail });
  const sendHeld = trpc.emergencyCase.sendHeld.useMutation({ onSuccess: result => { setNotice(`Sent ${result.sent} text${result.sent === 1 ? "" : "s"}.`); refresh(); }, onError: fail });
  const offerAgain = trpc.emergencyCase.offerAgain.useMutation({ onSuccess: result => { setNotice(result.offered ? `Offered again to ${result.offered} team${result.offered === 1 ? "" : "s"}.` : "Nobody new could be texted."); refresh(); }, onError: fail });
  const assign = trpc.emergencyCase.assignTeam.useMutation({ onSuccess: result => { setNotice(result.result === "won" ? "Done: the team is changed and the customer is told." : "Another team already has that job."); refresh(); }, onError: fail });
  const reschedule = trpc.emergencyCase.reschedule.useMutation({ onSuccess: result => { setNotice(result.result === "sent" ? "Texted." : `Not sent (${result.result}).`); refresh(); }, onError: fail });
  const close = trpc.emergencyCase.close.useMutation({ onSuccess: refresh, onError: fail });
  const busy = confirm.isPending || sendHeld.isPending || offerAgain.isPending || assign.isPending || reschedule.isPending || close.isPending;
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const claim = useBoardCardClaim(messageId, card.data ? JSON.stringify(card.data.meta) : null);
  const base = `bb-feed-card bb-lockout${boardLook ? "" : " bb-lockout-classic"}`;

  if (card.isLoading) return <div className={base} aria-busy="true"><p className="bb-feed-muted">Loading the emergency…</p></div>;
  if (!card.data) return <div className={base}><p className="bb-feed-muted">This emergency couldn't be loaded.</p></div>;
  const { meta, active, teams } = card.data;
  const team = first(meta.teamName);
  const jobs = meta.jobs as Job[];
  const covering = jobs.filter(job => !["checking", "not_affected"].includes(job.state));
  const needsYou = meta.held.length > 0 || jobs.some(job => job.state === "office");
  const tag = !active ? undefined : needsYou ? "Needs you" : meta.step === "asking_team" ? "Asking the team" : "Covering jobs";

  const steps = [
    ...meta.texts.map((entry, index) => ({ at: entry.at, node: <li key={`t${index}`} className={entry.status === "failed" ? "is-failed" : ""}>
      <MessageSquare aria-hidden="true" /><div><div className="bcd-what">{entry.status === "held" ? "Waiting to text" : entry.status === "skipped" ? "Didn't text" : "I texted"} {entry.to} <small>{entry.by === "LeadFlow AI" ? "" : `(${entry.by}) `}· {clock(entry.at)}</small></div>
        <p className="bcd-said">{entry.body}</p>
        {entry.status === "failed" ? <p className="bcd-snote">Didn't go through{entry.detail ? `: ${entry.detail}` : ""}</p> : entry.detail ? <p className="bcd-snote">{entry.detail}</p> : null}</div></li> })),
    ...meta.notes.map((entry, index) => ({ at: entry.at, node: <li key={`n${index}`}><StickyNote aria-hidden="true" /><div><div className="bcd-what"><small>{clock(entry.at)}</small></div><p className="bcd-snote">{entry.text}</p></div></li> })),
  ].sort((a, b) => a.at - b.at);

  const pickJobs = active && meta.step === "asking_team" ? <CardPanel label={`Which jobs can't ${team} make?`}>
    {jobs.filter(job => job.state === "checking").map(job => <label key={job.jobId} className="bcd-snote" style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <input type="checkbox" checked={ticked.includes(job.jobId)} onChange={event => setTicked(event.target.checked ? [...ticked, job.jobId] : ticked.filter(id => id !== job.jobId))} />
      {job.customerName}{job.town ? ` in ${job.town}` : ""} · {job.timeLabel}</label>)}
    <CardButton primary disabled={busy || !ticked.length} onClick={() => confirm.mutate({ messageId, jobIds: ticked })}>Cover {ticked.length === 1 ? "this job" : "these jobs"}</CardButton>
  </CardPanel> : null;

  const jobPanel = covering.length ? <CardPanel label="Jobs">
    <ol className="bcd-steps">{covering.map(job => {
      const open = active && ["confirmed", "offered", "office"].includes(job.state);
      return <li key={job.jobId}><Siren aria-hidden="true" /><div>
        <div className="bcd-what">{job.customerName} <small>{[job.town, job.timeLabel, job.service].filter(Boolean).join(" · ")}</small></div>
        {job.state === "taken" && job.takenBy ? <ChangeStrip strip={teamStrip(meta.teamName, job.takenBy.teamName, job.takenBy.laterTime ? `can come at ${job.takenBy.laterTime}` : null)} />
          : <p className="bcd-snote">{jobLine(job)}{job.offeredTo.length && job.state !== "taken" ? `: ${job.offeredTo.join(", ")}` : ""}</p>}
        {job.skipped.length > 0 && job.state !== "taken" && <p className="bcd-snote">Not offered: {job.skipped.join(", ")}</p>}
        {open && <div className="bcd-foot">
          <CardButton disabled={busy} onClick={() => offerAgain.mutate({ messageId, jobId: job.jobId })}>Offer again</CardButton>
          <select aria-label={`Team for ${job.customerName}`} value={picking[job.jobId] ?? ""} disabled={busy}
            onChange={event => setPicking({ ...picking, [job.jobId]: event.target.value })}>
            <option value="">Assign a team myself…</option>
            {teams.map(option => <option key={option.teamId} value={option.teamId}>{option.name}</option>)}
          </select>
          {picking[job.jobId] && <CardButton primary disabled={busy} onClick={() => assign.mutate({ messageId, jobId: job.jobId, teamId: Number(picking[job.jobId]) })}>Give it to {first(teams.find(option => String(option.teamId) === picking[job.jobId])?.name)}</CardButton>}
          <CardButton disabled={busy} onClick={() => reschedule.mutate({ messageId, jobId: job.jobId })}>Text {first(job.customerName)} to reschedule</CardButton>
        </div>}
      </div></li>;
    })}</ol>
  </CardPanel> : null;

  const held = active && meta.held.length ? <CardConfirm text={`I haven't sent ${meta.held.length} text${meta.held.length === 1 ? "" : "s"} on my own (urgent same-day texts are off or limited to test numbers). Send ${meta.held.length === 1 ? "it" : "them"} now?`}
    small={meta.held.map(item => `${item.name}: "${item.body}"`).join(" · ")}>
    <CardButton primary disabled={busy} onClick={() => sendHeld.mutate({ messageId })}>Send {meta.held.length === 1 ? "this text" : "these texts"}</CardButton></CardConfirm> : null;

  return <BoardCard icon={<Siren aria-hidden="true" />} title={`${team} can't make it today`} label={`Emergency: ${meta.teamName}`}
    tag={tag} tagTone={needsYou ? "warn" : "info"} className={active ? undefined : "is-done"}>
    <CardRows rows={[["Team", meta.teamName], ["What happened", meta.reason || "Not said"], ["Started by", meta.startedBy]]} />
    {meta.evidenceQuote && <CardPanel label={`${team} said`}><p className="bcd-quote">{meta.evidenceQuote}</p></CardPanel>}
    {pickJobs}
    {jobPanel}
    {held}
    {steps.length > 0 && <CardPanel label="What I've done"><ol className="bcd-steps">{steps.map(entry => entry.node)}</ol></CardPanel>}
    {notice && <p className="bcd-fine" role="status">{notice}</p>}
    {active ? <ClaimFoot claim={claim} claimPrimary actions={<CardButton disabled={busy} onClick={() => close.mutate({ messageId })}>Close</CardButton>} />
      : <DoneLine label="Closed" name={meta.closedBy ?? "LeadFlow AI"} agent={!meta.closedBy} at={meta.closedAt} />}
  </BoardCard>;
}
