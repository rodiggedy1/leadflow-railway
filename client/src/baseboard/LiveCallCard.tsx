/**
 * The live call card (owner-approved 2026-12-30: "when the ai is on a call … a cooler experience", per the demo): docked just
 * above the typing box of the board (and the thread) where a teammate is making a call. Ringing: amber, rings going out from
 * their photo. On the call: green, a running timer, moving bars while someone talks, who is talking and the last lines said.
 * The data comes with the chat's "… is typing" check (opsChat.getTyping `calls`, server/maya/liveCalls.ts); when the call
 * ends the card goes and the teammate's usual result message (recording and transcript) appears in the chat.
 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Phone } from "lucide-react";
import "./live-call.css";

export type LiveCallLine = { who: "ai" | "person"; text: string };
export type LiveCall = {
  id: string; teammate: string; personName: string; about: string; state: "ringing" | "live";
  speaking: "ai" | "person" | null; lines: LiveCallLine[]; liveForMs?: number; pretend?: true;
};

const first = (name: string) => name.trim().split(/\s+/)[0] || name.trim();
export const callClock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The status line under the name: "Ringing…", or the time on the call and who is talking. */
export function liveCallStatus(call: LiveCall, liveMs: number): string {
  if (call.state === "ringing") return "Ringing…";
  const who = call.speaking === "ai" ? `${first(call.teammate)} is talking` : call.speaking === "person" ? `${first(call.personName)} is talking` : "";
  return who ? `${callClock(liveMs)} · ${who}` : callClock(liveMs);
}

export function liveCallTitle(call: LiveCall): string {
  return call.state === "ringing" ? `${first(call.teammate)} is calling ${call.personName}` : `${first(call.teammate)} is on a call with ${call.personName}`;
}

/** Ticks once a second while `on`; the time on the call counts on from the last check. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** The time on the call now: what the server said, plus the time since that answer arrived. */
export function useLiveMs(call: LiveCall | null | undefined): number {
  const receivedAt = useMemo(() => Date.now(), [call?.liveForMs, call?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = useTick(call?.state === "live");
  return call?.state === "live" ? (call.liveForMs ?? 0) + Math.max(0, now - receivedAt) : 0;
}

const BARS = 18;

function LiveCallCard({ call, photo }: { call: LiveCall; photo: string | null }) {
  const liveMs = useLiveMs(call);
  const talking = call.state === "live" && call.speaking !== null;
  const className = `bb-live-call is-${call.state}${talking ? " is-talking" : ""}${call.speaking === "ai" ? " is-ai-talking" : ""}`;
  return <section className={className} aria-label={liveCallTitle(call)} aria-live="polite">
    <div className="bb-live-call-top">
      <span className="bb-live-call-face" aria-hidden="true">
        <i className="bb-live-call-ring" /><i className="bb-live-call-ring" /><i className="bb-live-call-ring" />
        <span className="bb-live-call-photo">{first(call.teammate).slice(0, 1).toUpperCase()}{photo && <img src={photo} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} />}</span>
        <span className="bb-live-call-badge"><Phone /></span>
      </span>
      <span className="bb-live-call-text">
        <b className="bb-live-call-title">{liveCallTitle(call)}</b>
        <span className="bb-live-call-status"><i className="bb-live-call-dot" aria-hidden="true" />{liveCallStatus(call, liveMs)}</span>
      </span>
      <span className="bb-live-call-wave" aria-hidden="true">
        {Array.from({ length: BARS }, (_, index) => <i key={index} style={{ "--bar": index } as CSSProperties} />)}
      </span>
    </div>
    {call.about && <p className="bb-live-call-about"><b>About:</b> {call.about}</p>}
    {call.lines.length > 0 && <ol className="bb-live-call-lines">
      {call.lines.map((line, index) => <li key={`${index}-${line.text.slice(0, 20)}`} className={`is-${line.who}`}>
        <b>{line.who === "ai" ? first(call.teammate) : first(call.personName)}</b><span>{line.text}</span>
      </li>)}
    </ol>}
    {call.pretend && <p className="bb-live-call-note">Staging: a pretend call, nobody is dialled.</p>}
  </section>;
}

/** Every call under way in this chat, docked above the typing box; nothing when there's none. */
export function LiveCallDock({ calls, photoFor }: { calls: readonly LiveCall[]; photoFor?: (name: string) => string | null | undefined }) {
  if (!calls.length) return null;
  return <div className="bb-live-calls">{calls.map((call) => <LiveCallCard key={call.id} call={call} photo={photoFor?.(call.teammate) ?? null} />)}</div>;
}

/** The board header: "On a call · 0:23" over the teammate's photo while they're on one. */
export function LiveCallFaceLabel({ call }: { call: LiveCall }) {
  const liveMs = useLiveMs(call);
  return <>{call.state === "ringing" ? "Calling…" : `On a call · ${callClock(liveMs)}`}</>;
}
