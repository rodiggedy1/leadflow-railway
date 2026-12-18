/**
 * Lockout card (owner-approved 2026-12-18; server/lockoutCase.ts). Shows who can't get in, every text LeadFlow sent (word
 * for word), replies, and each AI call with its outcome, recording and transcript. Buttons always say exactly what happens:
 * "Yes, text Emily", "Yes, call Emily", "Yes, call Emily again (final notice)", "No thanks".
 */
import { useState } from "react";
import { DoorClosed, MessageSquare, Phone, PhoneCall, StickyNote } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { proxyRecordingUrl } from "@/lib/utils";
import { useTaskPopupLook } from "@/components/taskPopupLook";
import { BoardCard, CardButton, CardConfirm, CardPanel, CardRows, ClaimFoot, DoneLine, useBoardCardClaim } from "./BoardCard";
// The old Command Chat page (dark look) has none of the board's card styles; this file styles the card there only.
import "./lockout-classic.css";

type Step = "customer_texted" | "needs_text" | "asked_team" | "offer_call" | "calling" | "after_call" | "office" | "closed";
const STATUS: Record<Step, { label: string; attention?: boolean }> = {
  customer_texted: { label: "Customer texted" }, needs_text: { label: "Needs you", attention: true }, asked_team: { label: "Waiting for the team" },
  offer_call: { label: "Needs you", attention: true }, calling: { label: "Calling" }, after_call: { label: "Called" },
  office: { label: "Office decides", attention: true }, closed: { label: "Closed" },
};
const first = (name: string | null | undefined) => String(name ?? "").trim().replace(/^team\s+/i, "").split(/\s+/)[0] || "them";
const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const outcomeText = (outcome: string | null) => !outcome ? "Waiting for the result" : outcome === "answered" ? "Answered" : outcome === "no_answer" ? "No answer"
  : outcome === "voicemail" ? "Voicemail" : outcome === "failed" ? "Didn't connect" : outcome.replace(/_/g, " ");
const duration = (seconds: number | null) => !seconds ? null : seconds < 60 ? `0:${String(seconds).padStart(2, "0")}` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

export function lockoutIntro(body: string): string {
  return body.trim() || "A team can't get into today's job.";
}

export function LockoutCaseCard({ messageId }: { messageId: number }) {
  const utils = trpc.useUtils();
  const card = trpc.lockoutCase.get.useQuery({ messageId }, { retry: false, refetchInterval: query => query.state.data?.active ? 15_000 : false });
  const [notice, setNotice] = useState<string | null>(null);
  const [openTranscript, setOpenTranscript] = useState<number | null>(null);
  const done = (result: { ok?: boolean; message?: string } | undefined) => {
    if (result?.message) setNotice(result.message);
    void utils.lockoutCase.get.invalidate({ messageId });
    void utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
  };
  const fail = (error: { message: string }) => setNotice(error.message);
  const text = trpc.lockoutCase.textCustomer.useMutation({ onSuccess: done, onError: fail });
  const call = trpc.lockoutCase.callCustomer.useMutation({ onSuccess: done, onError: fail });
  const decline = trpc.lockoutCase.decline.useMutation({ onSuccess: () => done({ message: "OK, no call. The office takes it from here." }), onError: fail });
  const close = trpc.lockoutCase.close.useMutation({ onSuccess: () => done(undefined), onError: fail });
  const staging = trpc.lockoutCase.stagingStep.useMutation({ onSuccess: () => done(undefined), onError: fail });
  const busy = text.isPending || call.isPending || decline.isPending || close.isPending || staging.isPending;
  // Baseboard pages provide the light look; anywhere else (the old Command Chat page) the card gets its dark styles.
  const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);
  const base = `bb-feed-card bb-lockout${boardLook ? "" : " bb-lockout-classic"}`;
  // Card redesign (owner-approved 2026-12-18): Claim / Mark done kept in the card's own message.
  const claim = useBoardCardClaim(messageId, card.data ? JSON.stringify(card.data.meta) : null);

  if (card.isLoading) return <div className={base} aria-busy="true"><p className="bb-feed-muted">Loading the lockout…</p></div>;
  if (!card.data) return <div className={base}><p className="bb-feed-muted">This lockout couldn't be loaded.</p></div>;
  const { meta, calls, active, stagingTools } = card.data;
  const step = meta.step as Step;
  const customer = first(meta.customerName), team = first(meta.cleanerName);
  const status = STATUS[step] ?? STATUS.closed;
  const finalCall = meta.round >= 1;
  const timeline = [
    ...meta.texts.map((entry, index) => ({ at: entry.at, key: `t${index}`, node: <li key={`t${index}`} className={entry.status === "failed" ? "is-failed" : ""}>
      <MessageSquare aria-hidden="true" /><div><b>I texted {entry.to === "customer" ? customer : team}{entry.by === "LeadFlow AI" ? "" : ` (${entry.by} said yes)`} · {clock(entry.at)}</b>
        <blockquote>{entry.body}</blockquote>
        {entry.status === "failed" ? <small className="is-attention">Didn't go through{entry.detail ? `: ${entry.detail}` : ""}</small> : entry.detail ? <small>{entry.detail}</small> : null}</div></li> })),
    ...meta.notes.map((entry, index) => ({ at: entry.at, key: `n${index}`, node: <li key={`n${index}`}><StickyNote aria-hidden="true" /><div><b>{clock(entry.at)}</b><p>{entry.text}</p></div></li> })),
    ...calls.map((entry, index) => ({ at: entry.at, key: `c${index}`, node: <li key={`c${index}`} className="bb-lockout-call">
      <PhoneCall aria-hidden="true" /><div>
        <b>I called {customer}{entry.final ? " (final notice)" : ""} ({entry.by} said yes) · {clock(entry.at)}</b>
        {entry.error ? <small className="is-attention">The call didn't go through: {entry.error}</small> : <>
          <span className="bb-lockout-outcome"><span className={`bb-feed-chip ${entry.outcome && entry.outcome !== "answered" ? "is-attention" : ""}`}>{outcomeText(entry.ended ? entry.outcome : null)}</span>{duration(entry.durationSeconds) && <small>{duration(entry.durationSeconds)}</small>}</span>
          {entry.summary && <p>{entry.summary}</p>}
          {entry.recordingUrl && <audio controls preload="none" src={proxyRecordingUrl(entry.recordingUrl) ?? undefined} aria-label={`Recording of the call to ${customer}`} />}
          {entry.transcript && <>
            <button type="button" className="bb-feed-link" onClick={() => setOpenTranscript(openTranscript === index ? null : index)}>{openTranscript === index ? "Hide transcript" : "View transcript"}</button>
            {openTranscript === index && <pre className="bb-lockout-transcript">{entry.transcript}</pre>}</>}
        </>}</div></li> })),
  ].sort((a, b) => a.at - b.at);

  if (boardLook) {
    // Card redesign (owner-approved 2026-12-18): the approved frame. What the team said, "What I've done" (every text word
    // for word, notes, each call with its recording and transcript), Felix's yes/no question in the card, Claim / Close / got in.
    const steps = [
      ...meta.texts.map((entry, index) => ({ at: entry.at, node: <li key={`t${index}`} className={entry.status === "failed" ? "is-failed" : ""}>
        <MessageSquare aria-hidden="true" /><div><div className="bcd-what">I texted {entry.to === "customer" ? customer : team} <small>{entry.by === "LeadFlow AI" ? "" : `(${entry.by} said yes) `}· {clock(entry.at)}</small></div>
          <p className="bcd-said">{entry.body}</p>
          {entry.status === "failed" ? <p className="bcd-snote">Didn't go through{entry.detail ? `: ${entry.detail}` : ""}</p> : entry.detail ? <p className="bcd-snote">{entry.detail}</p> : null}</div></li> })),
      ...meta.notes.map((entry, index) => ({ at: entry.at, node: <li key={`n${index}`}><StickyNote aria-hidden="true" /><div><div className="bcd-what"><small>{clock(entry.at)}</small></div><p className="bcd-snote">{entry.text}</p></div></li> })),
      ...calls.map((entry, index) => ({ at: entry.at, node: <li key={`c${index}`}><PhoneCall aria-hidden="true" /><div>
        <div className="bcd-what">I called {customer}{entry.final ? " (final notice)" : ""} <small>({entry.by} said yes) · {clock(entry.at)}</small>
          {!entry.error && <span className={`bcd-outcome${entry.outcome && entry.outcome !== "answered" ? " is-warn" : ""}`}>{outcomeText(entry.ended ? entry.outcome : null)}{duration(entry.durationSeconds) ? ` · ${duration(entry.durationSeconds)}` : ""}</span>}</div>
        {entry.error ? <p className="bcd-snote">The call didn't go through: {entry.error}</p> : <>
          {entry.summary && <p className="bcd-snote">{entry.summary}</p>}
          {entry.recordingUrl && <audio controls preload="none" src={proxyRecordingUrl(entry.recordingUrl) ?? undefined} aria-label={`Recording of the call to ${customer}`} />}
          {entry.transcript && <>
            <button type="button" className="bcd-folded" onClick={() => setOpenTranscript(openTranscript === index ? null : index)}>{openTranscript === index ? "Hide transcript" : "View transcript"}</button>
            {openTranscript === index && <pre className="bcd-transcript">{entry.transcript}</pre>}</>}
        </>}</div></li> })),
    ].sort((a, b) => a.at - b.at);
    const question = !active ? null
      : step === "needs_text" ? <CardConfirm text={`Text ${customer} that ${team} is at the door?`}>
          <CardButton disabled={busy} onClick={() => decline.mutate({ messageId })}>No thanks</CardButton>
          <CardButton primary disabled={busy} onClick={() => text.mutate({ messageId })}>Yes, text {customer}</CardButton></CardConfirm>
      : step === "offer_call" ? <CardConfirm text={finalCall ? `Call ${customer} again?` : `Call ${customer} now?`} small={`The AI phone agent calls ${customer} and tells them ${team} is at the door.`}>
          <CardButton disabled={busy} onClick={() => decline.mutate({ messageId })}>No thanks</CardButton>
          <CardButton primary disabled={busy} onClick={() => call.mutate({ messageId })}>{finalCall ? `Yes, call ${customer} again (final notice)` : `Yes, call ${customer}`}</CardButton></CardConfirm>
      : null;
    return <BoardCard icon={<DoorClosed aria-hidden="true" />} title={`${team} can't get into ${customer}'s`} label={`Lockout: ${meta.customerName}`}
      tag={active ? status.label : undefined} tagTone={status.attention ? "warn" : "info"} className={active ? undefined : "is-done"}>
      <CardRows rows={[["Cleaning", [meta.jobTime, meta.address].filter(Boolean).join(" · ") || "Today's cleaning"], ["Team", meta.cleanerName]]} />
      {meta.evidenceQuote && <CardPanel label={`${team} said`}><p className="bcd-quote">{meta.evidenceQuote}</p></CardPanel>}
      {steps.length > 0 && <CardPanel label="What I've done"><ol className="bcd-steps">{steps.map(entry => entry.node)}</ol></CardPanel>}
      {notice && <p className="bcd-fine" role="status">{notice}</p>}
      {question}
      {active ? <ClaimFoot claim={claim} claimPrimary actions={<>
          <CardButton disabled={busy} onClick={() => close.mutate({ messageId, gotIn: false })}>Close</CardButton>
          <CardButton disabled={busy} onClick={() => close.mutate({ messageId, gotIn: true })}>{team} got in</CardButton></>} />
        : <DoneLine label={meta.outcome === "got_in" ? `${team} got in` : "Closed"} name={meta.outcome === "expired" ? "Felix" : meta.closedBy} agent={meta.outcome === "expired"} at={meta.closedAt} />}
      {active && stagingTools && <div className="bcd-foot" aria-label="Staging test buttons">
        <span className="bcd-fine">Staging test (nothing is really sent or called):</span>
        <CardButton disabled={busy} onClick={() => staging.mutate({ messageId, action: "skip" })}>Skip the 5-minute wait</CardButton>
        <CardButton disabled={busy} onClick={() => staging.mutate({ messageId, action: "team_yes" })}>{team} replies YES</CardButton>
        <CardButton disabled={busy} onClick={() => staging.mutate({ messageId, action: "team_no" })}>{team} replies NO</CardButton>
      </div>}
    </BoardCard>;
  }

  return <div className={`${base}${active ? "" : " is-closed"}`} data-lockout-step={step}>
    <div className="bb-feed-task-head">
      <span className="bb-feed-icon"><DoorClosed /></span>
      <div className="bb-feed-task-title"><strong>{meta.cleanerName} can't get into {meta.customerName}'s</strong>
        <small>{[meta.jobTime, meta.address].filter(Boolean).join(" · ") || "Today's cleaning"}</small></div>
      <span className={`bb-feed-chip ${status.attention ? "is-attention" : ""}`}>{status.label}</span>
    </div>
    {meta.evidenceQuote && <blockquote className="bb-lockout-quote" title={`${meta.cleanerName}'s text`}>{meta.evidenceQuote}</blockquote>}
    {timeline.length > 0 && <ul className="bb-lockout-timeline">{timeline.map(entry => entry.node)}</ul>}
    {notice && <p className="bb-feed-muted" role="status">{notice}</p>}
    {active && <div className="bb-feed-foot">
      {step === "needs_text" && <>
        <button type="button" className="cct-primary" disabled={busy} onClick={() => text.mutate({ messageId })}><MessageSquare size={14} />Yes, text {customer}</button>
        <button type="button" disabled={busy} onClick={() => decline.mutate({ messageId })}>No thanks</button></>}
      {step === "offer_call" && <>
        <button type="button" className="cct-primary" disabled={busy} onClick={() => call.mutate({ messageId })}><Phone size={14} />{finalCall ? `Yes, call ${customer} again (final notice)` : `Yes, call ${customer}`}</button>
        <button type="button" disabled={busy} onClick={() => decline.mutate({ messageId })}>No thanks</button></>}
      <span className="bb-lockout-spacer" />
      <button type="button" className="bb-feed-link" disabled={busy} onClick={() => close.mutate({ messageId, gotIn: true })}>{team} got in</button>
      <button type="button" className="bb-feed-link" disabled={busy} onClick={() => close.mutate({ messageId, gotIn: false })}>Close</button>
    </div>}
    {active && stagingTools && <div className="bb-feed-foot bb-lockout-staging" aria-label="Staging test buttons">
      <small className="bb-feed-muted">Staging test (nothing is really sent or called):</small>
      <button type="button" disabled={busy} onClick={() => staging.mutate({ messageId, action: "skip" })}>Skip the 5-minute wait</button>
      <button type="button" disabled={busy} onClick={() => staging.mutate({ messageId, action: "team_yes" })}>{team} replies YES</button>
      <button type="button" disabled={busy} onClick={() => staging.mutate({ messageId, action: "team_no" })}>{team} replies NO</button>
    </div>}
  </div>;
}
