/**
 * Under an AI teammate's message about a call they made (owner-approved 2026-12-19: "come back and @ me and let me know
 * what happened on the call with the audio and transcript if i want to play it"): the recording to play and the
 * transcript to open. The call's result is in the message's metadata (agentCall, server/maya/calls.ts).
 */
import { useState } from "react";
import { proxyRecordingUrl } from "@/lib/utils";
import "./agent-call.css";

export type AgentCallMeta = { personName: string; recordingUrl: string | null; transcript: string | null; pretend?: boolean };

/** The call result in a message's metadata, or null (every other message). */
export function agentCallFromMetadata(metadata: string | null | undefined): AgentCallMeta | null {
  if (!metadata) return null;
  try {
    const call = (JSON.parse(metadata) as { agentCall?: Record<string, unknown> }).agentCall;
    if (!call || typeof call !== "object") return null;
    const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
    return { personName: text(call.personName) ?? "them", recordingUrl: text(call.recordingUrl), transcript: text(call.transcript), ...(call.pretend === true ? { pretend: true } : {}) };
  } catch { return null; }
}

export function AgentCallResult({ call }: { call: AgentCallMeta }) {
  const [open, setOpen] = useState(false);
  const audio = call.recordingUrl ? proxyRecordingUrl(call.recordingUrl) : null;
  if (!audio && !call.transcript) return null;
  return <div className="bb-agent-call">
    {audio && <audio controls preload="none" src={audio} aria-label={`Recording of the call to ${call.personName}`} />}
    {call.transcript && <>
      <button type="button" className="bb-agent-call-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide transcript" : "View transcript"}</button>
      {open && <pre className="bb-agent-call-transcript">{call.transcript}</pre>}
    </>}
  </div>;
}
