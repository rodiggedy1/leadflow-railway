/**
 * Under an AI teammate's message about a call they made (owner-approved 2026-12-19: "come back and @ me and let me know
 * what happened on the call with the audio and transcript if i want to play it"): the recording to play and the
 * transcript to open. The call's result is in the message's metadata (agentCall, server/maya/calls.ts).
 * Owner, 2026-12-19: "need a better looking audio player" and the transcript "with better looking ui": a round play button,
 * a progress bar you can drag, the time, and the transcript as the call's turns (who said what).
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Pause, Play } from "lucide-react";
import { proxyRecordingUrl } from "@/lib/utils";
import "./agent-call.css";

export type AgentCallMeta = { personName: string; recordingUrl: string | null; transcript: string | null; durationSeconds?: number | null; pretend?: boolean };

/** The call result in a message's metadata, or null (every other message). */
export function agentCallFromMetadata(metadata: string | null | undefined): AgentCallMeta | null {
  if (!metadata) return null;
  try {
    const call = (JSON.parse(metadata) as { agentCall?: Record<string, unknown> }).agentCall;
    if (!call || typeof call !== "object") return null;
    const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
    const seconds = typeof call.durationSeconds === "number" && call.durationSeconds > 0 ? call.durationSeconds : null;
    return { personName: text(call.personName) ?? "them", recordingUrl: text(call.recordingUrl), transcript: text(call.transcript),
      ...(seconds ? { durationSeconds: seconds } : {}), ...(call.pretend === true ? { pretend: true } : {}) };
  } catch { return null; }
}

export type TranscriptTurn = { who: "caller" | "person" | "other"; label: string; text: string };

/** The call's transcript as turns ("AI: …" is the AI caller, Ava; "User: …" is the person called). */
export function transcriptTurns(transcript: string, personName: string): TranscriptTurn[] {
  const first = personName.trim().split(/\s+/)[0] || personName;
  const turns: TranscriptTurn[] = [];
  for (const line of transcript.split(/\n+/).map((value) => value.trim()).filter(Boolean)) {
    const match = line.match(/^([^:]{1,30}):\s*(.*)$/);
    const speaker = match?.[1].trim() ?? "";
    const turn: TranscriptTurn = !match ? { who: "other", label: "", text: line }
      : /^(ai|assistant|ava|bot)$/i.test(speaker) ? { who: "caller", label: "Ava (AI caller)", text: match[2] }
      : /^(user|customer|caller|client|human)$/i.test(speaker) ? { who: "person", label: first, text: match[2] }
      : { who: "other", label: speaker, text: match[2] };
    const last = turns[turns.length - 1];
    if (last && last.who === turn.who && last.label === turn.label) last.text = `${last.text} ${turn.text}`.trim();
    else turns.push(turn);
  }
  return turns;
}

const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

function CallPlayer({ src, personName, knownSeconds }: { src: string; personName: string; knownSeconds: number | null }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState<number>(knownSeconds ?? 0);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = () => {
    const element = audio.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => setPlaying(false));
    else element.pause();
  };
  const progress = length > 0 ? Math.min(100, (at / length) * 100) : 0;
  return <div className="bb-agent-call-player">
    <audio ref={audio} preload="metadata" src={src}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setAt(0); }}
      onTimeUpdate={(event) => setAt(event.currentTarget.currentTime)}
      onLoadedMetadata={(event) => { const value = event.currentTarget.duration; if (Number.isFinite(value) && value > 0) setLength(value); }} />
    <button type="button" className="bb-agent-call-play" onClick={toggle} aria-label={playing ? "Pause the recording" : `Play the recording of the call to ${personName}`}>
      {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
    </button>
    <input className="bb-agent-call-seek" type="range" min={0} max={length || 1} step={0.1} value={Math.min(at, length || 1)} aria-label="Position in the recording"
      style={{ ["--bb-call-progress" as string]: `${progress}%` }}
      onChange={(event) => { const value = Number(event.target.value); if (audio.current) audio.current.currentTime = value; setAt(value); }} />
    <span className="bb-agent-call-time">{clock(at)} / {length > 0 ? clock(length) : "–:––"}</span>
  </div>;
}

export function AgentCallResult({ call }: { call: AgentCallMeta }) {
  const [open, setOpen] = useState(false);
  const audio = call.recordingUrl ? proxyRecordingUrl(call.recordingUrl) : null;
  if (!audio && !call.transcript) return null;
  const turns = call.transcript ? transcriptTurns(call.transcript, call.personName) : [];
  return <div className="bb-agent-call">
    {audio && <CallPlayer src={audio} personName={call.personName} knownSeconds={call.durationSeconds ?? null} />}
    {call.transcript && <>
      <button type="button" className={`bb-agent-call-toggle${open ? " is-open" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide transcript" : "View transcript"}<ChevronDown aria-hidden="true" />
      </button>
      {open && <ol className="bb-agent-call-transcript">
        {turns.map((turn, index) => <li key={index} className={`is-${turn.who}`}>
          {turn.label && <b>{turn.label}</b>}<p>{turn.text}</p>
        </li>)}
      </ol>}
    </>}
  </div>;
}
