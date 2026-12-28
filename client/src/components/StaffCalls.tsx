/**
 * Calls between office staff, like Slack huddles (owner-approved 2026-12-25; server: server/staffCalls.ts).
 *
 * - `StaffCallButton` is the 📞 in a private conversation's header. It only shows when calls are set up.
 * - `StaffCallLayer` shows "Incoming call from …" (with a ring and, when the tab is in the background, a desktop alert if
 *   those are on) and the floating call window. The window is Daily's own call screen: mute, camera, share screen and
 *   leave. It is mounted once per page (the Baseboard shell, and the classic Command Chat page).
 * - AI teammates calling (owner-approved 2026-12-26; server/maya/teammateCalls.ts) ring in the same popup, with the
 *   teammate's face and what it's about. Answering opens a small live-voice window (Vapi, as in the morning meeting).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, Maximize2, Mic, MicOff, Minimize2, Phone, PhoneOff } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { teammatePhoto } from "@/baseboard/boardRoom";
import "./staff-calls.css";

export type StaffCallJoin = { callId: string; url: string; token: string; withName: string; withPhotoUrl: string | null; role: "caller" | "callee" };

// The call on this page. A module store, so the 📞 button and the call window need no shared provider.
let currentCall: StaffCallJoin | null = null;
const listeners = new Set<() => void>();
function setCurrentCall(next: StaffCallJoin | null) {
  currentCall = next;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useCurrentStaffCall() {
  return useSyncExternalStore(subscribe, () => currentCall, () => null);
}

// Only the first call layer on a page shows anything (a page could mount two).
let layerOwner: symbol | null = null;

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: true } as const;
/** Incoming ring (owner, 2026-12-26: "not hearing any ringing"): a phone-style "brrring brrring", then a pause, over and over. */
const RING_EVERY_MS = 3_600;
/** The desktop-alerts switch in Command Chat (DESKTOP_ALERTS_STORAGE_KEY in ./CommandChatSlack, not imported so this stays small). */
const DESKTOP_ALERTS_KEY = "cmd_desktop_alerts";

function useStaffCallState(fast: boolean) {
  return trpc.opsChat.staffCallState.useQuery(undefined, {
    ...QUIET,
    // Ringing has to reach people whose tab is in the background too. Without calls set up, checked once a minute only.
    refetchInterval: (query) => query.state.data?.enabled === false && !query.state.data?.teammateCalls ? 60_000 : fast ? 2_000 : 4_000,
    refetchIntervalInBackground: true,
    trpc: { context: { batch: "background" } },
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : "The call couldn't start. Please try again.";
}

/** 📞 in a private conversation's header. Hidden until calls are set up (DAILY_API_KEY), and for people no longer on staff. */
export function StaffCallButton({ withKey, name, canCall, onNotice }: { withKey: string; name: string; canCall: boolean; onNotice: (message: string) => void }) {
  const state = trpc.opsChat.staffCallState.useQuery(undefined, { ...QUIET, staleTime: 60_000, trpc: { context: { batch: "background" } } });
  const start = trpc.opsChat.startStaffCall.useMutation();
  const call = useCurrentStaffCall();
  if (!state.data?.enabled || !canCall) return null;
  const busy = start.isPending || Boolean(call);
  return <button type="button" className="sc-dm-call" aria-label={`Call ${name}`} title={call ? "You're on a call" : `Call ${name}`} disabled={busy}
    onClick={async () => {
      try {
        setCurrentCall(await start.mutateAsync({ toKey: withKey }));
      } catch (error) {
        onNotice(errorMessage(error));
      }
    }}>
    {start.isPending ? <Loader2 className="animate-spin" /> : <Phone />}
  </button>;
}

function desktopAlertsOn() {
  try {
    return typeof Notification !== "undefined" && Notification.permission === "granted" && localStorage.getItem(DESKTOP_ALERTS_KEY) === "on";
  } catch {
    return false;
  }
}

// One sound player for the page. Browsers only let a page play sound after a click or key press, so it is made ready at the
// first one anywhere on the page; a call that rings later can then be heard even if nobody has clicked since.
let ringAudio: AudioContext | null = null;
function ringPlayer(): AudioContext | null {
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return null;
    ringAudio = ringAudio ?? new Context();
    if (ringAudio.state === "suspended") void ringAudio.resume().catch(() => undefined);
    return ringAudio;
  } catch {
    return null;
  }
}
let ringUnlockWatching = false;
function readyRingOnFirstClick() {
  if (ringUnlockWatching) return;
  ringUnlockWatching = true;
  const unlock = () => {
    if (ringPlayer()?.state === "running") {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    }
  };
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
}

/** Plays the incoming ring until the returned function is called. */
function startIncomingRing(): () => void {
  const audio = ringPlayer();
  if (!audio) return () => undefined;
  const burst = (at: number) => {
    const tone = audio.createOscillator(), gain = audio.createGain();
    tone.type = "square";
    for (let t = 0; t < 0.8; t += 0.05) tone.frequency.setValueAtTime(t % 0.1 < 0.05 ? 1046 : 1318, at + t);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.09, at + 0.02);
    gain.gain.setValueAtTime(0.09, at + 0.76);
    gain.gain.linearRampToValueAtTime(0, at + 0.8);
    tone.connect(gain).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.82);
  };
  const ringOnce = () => {
    try {
      if (audio.state === "suspended") void audio.resume().catch(() => undefined);
      const start = audio.currentTime + 0.05;
      burst(start);
      burst(start + 1.05);
    } catch { /* sound is optional: the popup still shows */ }
  };
  ringOnce();
  const timer = window.setInterval(ringOnce, RING_EVERY_MS);
  return () => window.clearInterval(timer);
}

const initials = (name: string) => name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join("") || "?";
const ringingFor = (startedAt: number, now: number) => {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

function Avatar({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  return photoUrl ? <img className="sc-avatar" src={photoUrl} alt="" /> : <span className="sc-avatar" aria-hidden="true">{name.trim().charAt(0).toUpperCase() || "?"}</span>;
}

/** The ringing box and the call window. */
export function StaffCallLayer() {
  const [owner] = useState(() => Symbol("staff-call-layer"));
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    if (layerOwner) return;
    layerOwner = owner;
    setIsOwner(true);
    return () => { if (layerOwner === owner) layerOwner = null; };
  }, [owner]);
  return isOwner ? <StaffCallLayerInner /> : null;
}

function StaffCallLayerInner() {
  const call = useCurrentStaffCall();
  const state = useStaffCallState(Boolean(call));
  const answer = trpc.opsChat.answerStaffCall.useMutation();
  const decline = trpc.opsChat.declineStaffCall.useMutation();
  const answerTeammate = trpc.opsChat.answerTeammateCall.useMutation();
  const declineTeammate = trpc.opsChat.declineTeammateCall.useMutation();
  const [aiCall, setAiCall] = useState<TeammateCallJoin | null>(null);
  const [notice, setNotice] = useState("");
  const incoming = aiCall ? null : state.data?.incoming.find((ring) => ring.callId !== call?.callId) ?? null;
  const answering = answer.isPending || answerTeammate.isPending;
  const fromPhoto = incoming ? incoming.fromPhotoUrl ?? (incoming.teammate ? teammatePhoto(incoming.fromName) : null) : null;

  // Another person answered an AI teammate's call that rang for me too: "Rohan answered Maya's call".
  const toldTaken = useRef(new Set<string>());
  const taken = state.data?.teammateTaken ?? [];
  useEffect(() => {
    for (const one of taken) {
      if (toldTaken.current.has(one.callId)) continue;
      toldTaken.current.add(one.callId);
      setNotice(`${one.byName} answered ${one.teammate}'s call.`);
    }
  }, [taken]);

  // Ring while a call is ringing for me (until I answer, decline or silence it), flash the tab's title, and tell me once on
  // the desktop when the tab is in the background.
  const alerted = useRef(new Set<string>());
  const ringingId = incoming && !call ? incoming.callId : "";
  const ringingFrom = incoming?.fromName ?? "";
  const [silencedId, setSilencedId] = useState("");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { readyRingOnFirstClick(); }, []);
  useEffect(() => (ringingId && silencedId !== ringingId ? startIncomingRing() : undefined), [ringingId, silencedId]);
  useEffect(() => {
    if (!ringingId) return;
    const flash = `Incoming call · ${ringingFrom}`;
    let base: string | null = null, on = false;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
      on = !on;
      if (on) { if (document.title !== flash) { base = document.title; document.title = flash; } }
      else if (document.title === flash && base !== null) document.title = base;
    }, 900);
    return () => {
      window.clearInterval(timer);
      if (document.title === flash && base !== null) document.title = base;
    };
  }, [ringingId, ringingFrom]);
  useEffect(() => {
    if (!ringingId) return;
    if (!alerted.current.has(ringingId) && document.visibilityState !== "visible" && desktopAlertsOn()) {
      alerted.current.add(ringingId);
      try {
        const alert = new Notification(`Incoming call from ${ringingFrom}`, { body: "Open LeadFlow to answer.", tag: `staff-call-${ringingId}` });
        alert.onclick = () => { window.focus(); alert.close(); };
      } catch { /* desktop alerts are optional */ }
    }
  }, [ringingId, ringingFrom]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const join = async () => {
    if (!incoming) return;
    try {
      if (incoming.teammate) setAiCall(await answerTeammate.mutateAsync({ callId: incoming.callId }));
      else setCurrentCall(await answer.mutateAsync({ callId: incoming.callId }));
    } catch (error) {
      setNotice(errorMessage(error));
      void state.refetch();
    }
  };
  const refuse = async () => {
    if (!incoming) return;
    try {
      if (incoming.teammate) await declineTeammate.mutateAsync({ callId: incoming.callId });
      else await decline.mutateAsync({ callId: incoming.callId });
    } catch { /* the ring ends on its own */ }
    void state.refetch();
  };

  const mine = call && state.data?.mine?.callId === call.callId ? state.data.mine : null;
  return <>
    {incoming && !call ? <div className="sc-ov" role="alertdialog" aria-modal="true" aria-label={`Incoming call from ${incoming.fromName}`}>
      <div className="sc-call">
        <span className="sc-kick">Incoming call</span>
        <div className="sc-face"><i />{fromPhoto ? <img src={fromPhoto} alt="" /> : <span>{initials(incoming.fromName)}</span>}</div>
        <h2>{incoming.fromName}</h2>
        <p>{incoming.teammate ? "AI teammate · voice call" : "is calling you · voice call"}</p>
        {incoming.about ? <p className="sc-about">{incoming.about}</p> : null}
        <div className="sc-timer">Ringing {ringingFor(incoming.startedAt, now)}</div>
        <div className="sc-acts">
          <button type="button" className="sc-act sc-no" onClick={refuse} disabled={decline.isPending || declineTeammate.isPending || answering}><i><Phone /></i>Decline</button>
          <button type="button" className="sc-act sc-yes" onClick={join} disabled={answering}><i>{answering ? <Loader2 className="animate-spin" /> : <Phone />}</i>Answer</button>
        </div>
        {silencedId !== incoming.callId ? <button type="button" className="sc-mute" onClick={() => setSilencedId(incoming.callId)}>Silence ring</button> : null}
      </div>
    </div> : null}
    {aiCall ? <TeammateCallWindow call={aiCall} onClosed={() => { setAiCall(null); void state.refetch(); }} onNotice={setNotice} /> : null}
    {call ? <CallWindow call={call} status={mine?.status ?? (call.role === "caller" ? "ringing" : "active")} outcome={mine?.outcome ?? null} onNotice={setNotice} /> : null}
    {notice ? <div className="sc-notice" role="status">{notice}</div> : null}
  </>;
}

type DailyFrame = {
  join(options: { url: string; token: string }): Promise<unknown>;
  leave(): Promise<void>;
  destroy(): Promise<void>;
  on(event: string, handler: () => void): unknown;
};

// Ringing for the caller (owner-approved 2026-12-26: "outbound calling does not play any ringing sound"): the usual
// "ring… ring" you hear on a phone (440 + 480 Hz, two seconds on, four off), made in the browser, no sound file. It plays
// only on the caller's page while the other person's phone is ringing, and stops when they answer, decline or miss it.
export const RINGBACK = { tones: [440, 480], onSeconds: 2, everySeconds: 6, volume: 0.06 } as const;
function startRingback(): () => void {
  let context: AudioContext | null = null;
  let timer: number | undefined;
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return () => undefined;
    const audio = new Context();
    context = audio;
    if (audio.state === "suspended") void audio.resume().catch(() => undefined);
    const ringOnce = () => {
      const start = audio.currentTime + 0.05;
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(RINGBACK.volume, start + 0.03);
      gain.gain.setValueAtTime(RINGBACK.volume, start + RINGBACK.onSeconds - 0.03);
      gain.gain.linearRampToValueAtTime(0, start + RINGBACK.onSeconds);
      gain.connect(audio.destination);
      for (const frequency of RINGBACK.tones) {
        const tone = audio.createOscillator();
        tone.type = "sine";
        tone.frequency.value = frequency;
        tone.connect(gain);
        tone.start(start);
        tone.stop(start + RINGBACK.onSeconds + 0.05);
      }
    };
    ringOnce();
    timer = window.setInterval(ringOnce, RINGBACK.everySeconds * 1000);
  } catch { /* sound is optional: the window still says "Ringing…" */ }
  return () => {
    if (timer !== undefined) window.clearInterval(timer);
    void context?.close().catch(() => undefined);
  };
}

function CallWindow({ call, status, outcome, onNotice }: { call: StaffCallJoin; status: "ringing" | "active" | "ended"; outcome: "answered" | "declined" | "missed" | null; onNotice: (message: string) => void }) {
  const holder = useRef<HTMLDivElement>(null);
  const frameRef = useRef<DailyFrame | null>(null);
  const leftRef = useRef(false);
  const [big, setBig] = useState(false);
  const leave = trpc.opsChat.leaveStaffCall.useMutation();
  const leaveAsync = leave.mutateAsync;
  const utils = trpc.useUtils();

  const close = useCallback(async () => {
    if (leftRef.current) return;
    leftRef.current = true;
    const frame = frameRef.current;
    frameRef.current = null;
    try { await leaveAsync({ callId: call.callId }); } catch { /* the call still ends when the room closes */ }
    try { await frame?.leave(); } catch { /* already left */ }
    try { await frame?.destroy(); } catch { /* already gone */ }
    setCurrentCall(null);
    void utils.opsChat.staffCallState.invalidate();
    void utils.opsChat.directMessageConversation.invalidate();
  }, [call.callId, leaveAsync, utils]);

  // Daily's call screen, inside this window. Loaded only when a call starts.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { default: DailyIframe } = await import("@daily-co/daily-js");
        if (cancelled || !holder.current) return;
        const frame = DailyIframe.createFrame(holder.current, {
          iframeStyle: { width: "100%", height: "100%", border: "0", borderRadius: "0 0 12px 12px" },
          showLeaveButton: true,
          showFullscreenButton: true,
        }) as unknown as DailyFrame;
        frameRef.current = frame;
        frame.on("left-meeting", () => { void close(); });
        await frame.join({ url: call.url, token: call.token });
      } catch (error) {
        if (cancelled) return;
        console.warn("[StaffCalls] the call screen could not open:", error);
        onNotice("The call couldn't connect. Please try again.");
        void close();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.callId]);

  // The caller hears ringing until the other person answers, declines or misses the call, or the caller hangs up.
  const ringback = call.role === "caller" && status === "ringing";
  useEffect(() => ringback ? startRingback() : undefined, [ringback]);

  // The other person declined, didn't answer, or hung up: close this window too.
  useEffect(() => {
    if (status !== "ended") return;
    if (outcome === "declined") onNotice(`${call.withName} declined the call.`);
    else if (outcome === "missed" && call.role === "caller") onNotice(`${call.withName} didn't answer.`);
    const timer = window.setTimeout(() => { void close(); }, 1_200);
    return () => window.clearTimeout(timer);
  }, [status, outcome, call.withName, call.role, close, onNotice]);

  const label = status === "ringing" ? `Calling ${call.withName}…` : status === "ended" ? "Call ended" : `On a call with ${call.withName}`;
  return <section className={`sc-window${big ? " is-big" : ""}`} aria-label={label}>
    <header>
      <Avatar name={call.withName} photoUrl={call.withPhotoUrl} />
      <span className="sc-window-title"><strong>{call.withName}</strong><small>{status === "ringing" ? "Ringing…" : status === "ended" ? "Call ended" : "Connected · not recorded"}</small></span>
      <button type="button" aria-label={big ? "Make the call window smaller" : "Make the call window bigger"} onClick={() => setBig((value) => !value)}>{big ? <Minimize2 /> : <Maximize2 />}</button>
      <button type="button" className="sc-hangup" aria-label="Hang up" onClick={() => { void close(); }}><PhoneOff /></button>
    </header>
    <div className="sc-window-frame" ref={holder} />
  </section>;
}

// ── An AI teammate's call (server/maya/teammateCalls.ts) ─────────────────────────────────────────────────────────────

type TeammateCallJoin = { callId: string; publicKey: string; assistant: Record<string, unknown>; teammate: string; about: string };
type VapiCall = {
  start(assistant?: unknown): Promise<unknown>;
  stop(): void;
  setMuted(mute: boolean): void;
  on(event: string, handler: (...args: any[]) => void): unknown;
};

/** The live voice with the teammate: their face, what's being said, Mute and Hang up. Not recorded by LeadFlow. */
function TeammateCallWindow({ call, onClosed, onNotice }: { call: TeammateCallJoin; onClosed: () => void; onNotice: (message: string) => void }) {
  const vapi = useRef<VapiCall | null>(null);
  const heard = useRef<string[]>([]);
  const closed = useRef(false);
  const [lines, setLines] = useState<Array<{ who: string; text: string }>>([]);
  const [status, setStatus] = useState<"connecting" | "active">("connecting");
  const [muted, setMuted] = useState(false);
  const end = trpc.opsChat.endTeammateCall.useMutation();
  const endAsync = end.mutateAsync;
  const photo = teammatePhoto(call.teammate);

  const close = useCallback(async () => {
    if (closed.current) return;
    closed.current = true;
    const live = vapi.current;
    vapi.current = null;
    try { live?.stop(); } catch { /* already ended */ }
    try { await endAsync({ callId: call.callId, heard: heard.current.slice(-20) }); } catch { /* the server ends it on its own */ }
    onClosed();
  }, [call.callId, endAsync, onClosed]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { default: Vapi } = await import("@vapi-ai/web");
        if (cancelled) return;
        const live = new Vapi(call.publicKey) as unknown as VapiCall;
        vapi.current = live;
        live.on("call-start", () => { if (vapi.current === live) setStatus("active"); });
        live.on("call-end", () => { if (vapi.current === live) void close(); });
        live.on("message", (message: any) => {
          if (vapi.current !== live || message?.type !== "transcript" || message.transcriptType !== "final") return;
          const text = typeof message.transcript === "string" ? message.transcript.trim() : "";
          if (!text) return;
          if (message.role === "user") heard.current.push(text);
          setLines((now) => [...now, { who: message.role === "user" ? "You" : call.teammate, text }].slice(-6));
        });
        const failed = () => { if (vapi.current === live) { onNotice("The call stopped. Check the microphone."); void close(); } };
        live.on("error", failed);
        live.on("call-start-failed", failed);
        await live.start(call.assistant);
      } catch (error) {
        if (cancelled) return;
        console.warn("[StaffCalls] the AI teammate call could not start:", error);
        onNotice("The call couldn't connect. Check the microphone.");
        void close();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.callId]);

  const toggleMute = () => {
    const next = !muted;
    try { vapi.current?.setMuted(next); setMuted(next); } catch { /* not connected yet */ }
  };

  return <section className="sc-window sc-ai" aria-label={`On a call with ${call.teammate}`}>
    <header>
      <Avatar name={call.teammate} photoUrl={photo} />
      <span className="sc-window-title"><strong>{call.teammate}</strong><small>{status === "connecting" ? "Connecting…" : "AI teammate · connected"}</small></span>
      <button type="button" aria-label={muted ? "Unmute" : "Mute"} className={muted ? "is-on" : undefined} onClick={toggleMute}>{muted ? <MicOff /> : <Mic />}</button>
      <button type="button" className="sc-hangup" aria-label="Hang up" onClick={() => { void close(); }}><PhoneOff /></button>
    </header>
    <div className="sc-ai-body">
      {call.about ? <p className="sc-ai-about">{call.about}</p> : null}
      {lines.length ? lines.map((line, index) => <p key={index} className={line.who === "You" ? "sc-ai-you" : "sc-ai-them"}><b>{line.who}</b> {line.text}</p>)
        : <p className="sc-ai-wait">{status === "connecting" ? "Connecting the call…" : `${call.teammate} is about to speak.`}</p>}
    </div>
  </section>;
}
