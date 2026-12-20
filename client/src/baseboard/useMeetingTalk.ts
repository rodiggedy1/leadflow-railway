// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts).
// Mic on: a live voice call (Vapi, as in the hiring interviews) with everyone who gave an update, each in their own
// voice; whoever is speaking (or spoke last) listens first, and saying another teammate's name hands over to them.
// "Ask the team…": the typed question goes to the teammate named first, else the one speaking or who answered last.
// Either way the teammate answers on their board as in chat; the meeting shows and speaks the answer.
// The updates keep playing with the mic on (owner, 2026-12-20): the one playing pauses while someone talks and carries on
// MEETING_RESUME_MS after the talking (and any lookup) is done, then the next person on the page.
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { meetingAgentKey, meetingOrder, type MeetingLineView } from "./morningUpdate";

type TalkMember = { key: string; name: string };
type VapiLike = {
  on(event: string, listener: (...args: any[]) => void): void;
  start(assistant?: unknown, overrides?: unknown, squad?: unknown): Promise<unknown>;
  stop(): void;
};

export type MeetingTalk = ReturnType<typeof useMeetingTalk>;

export const MEETING_RESUME_MS = 5000;

/** When the paused update carries on: nobody talking and no answer being looked up. Pure, for the tests. */
export function quietNow(state: { userTalking: boolean; teamTalking: boolean; lookups: number; asking: number }): boolean {
  return !state.userTalking && !state.teamTalking && state.lookups <= 0 && state.asking <= 0;
}

export function useMeetingTalk({ members, current, onLine, hold, resume }: {
  /** The meeting's tiles (key = the update's player key). */
  members: TalkMember[];
  /** The update playing now, if any: they listen first. */
  current: string | null;
  onLine: (line: MeetingLineView) => void;
  /** Pauses the update playing (someone is talking) / carries on with it. */
  hold: () => void;
  resume: () => void;
}) {
  const start = trpc.morningUpdate.meetingStart.useMutation();
  const askMutation = trpc.morningUpdate.meetingAsk.useMutation();
  const endMutation = trpc.morningUpdate.meetingEnd.useMutation();
  const [status, setStatus] = useState<"off" | "connecting" | "on">("off");
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [asking, setAsking] = useState(0);
  const vapi = useRef<VapiLike | null>(null);
  const pass = useRef<string | null>(null);
  const answering = useRef<string | null>(null);
  const lastKey = useRef<string | null>(null);
  const clip = useRef<HTMLAudioElement | null>(null);
  const latest = useRef({ members, onLine, hold, resume });
  latest.current = { members, onLine, hold, resume };
  const talk = useRef({ userTalking: false, teamTalking: false, lookups: 0, asking: 0 });
  const resumeTimer = useRef<number | null>(null);
  const cancelResume = () => { if (resumeTimer.current != null) { window.clearTimeout(resumeTimer.current); resumeTimer.current = null; } };
  /** Someone started talking (or a question was asked): the update pauses. */
  const busy = () => { cancelResume(); latest.current.hold(); };
  /** Something finished: once all is quiet for a few seconds, the update carries on. */
  const settle = () => {
    cancelResume();
    if (!quietNow(talk.current)) return;
    resumeTimer.current = window.setTimeout(() => { resumeTimer.current = null; if (quietNow(talk.current)) latest.current.resume(); }, MEETING_RESUME_MS);
  };

  const byName = (name: string | undefined) => latest.current.members.find((member) => member.name === name) ?? null;
  const agentKeys = (first: string | null) => meetingOrder(latest.current.members.map((member) => member.key), first).map(meetingAgentKey);

  const newPass = async (first: string | null) => {
    const started = await start.mutateAsync({ keys: agentKeys(first) });
    pass.current = started.pass;
    return started;
  };

  const stopCall = () => {
    const call = vapi.current;
    vapi.current = null;
    setStatus("off");
    setSpeaking(null);
    talk.current = { ...talk.current, userTalking: false, teamTalking: false, lookups: 0 };
    settle();
    if (call) { try { call.stop(); } catch { /* already ended */ } }
  };

  const startCall = async () => {
    setStatus("connecting");
    try {
      const first = current ?? lastKey.current;
      const started = await newPass(first);
      if (!started.live) {
        setStatus("off");
        toast.message("Live voice isn't set up here. Type your question in Ask the team instead.");
        return;
      }
      const { default: Vapi } = await import("@vapi-ai/web");
      const call = new Vapi(started.live.publicKey) as unknown as VapiLike;
      vapi.current = call;
      answering.current = started.members[0]?.name ?? null;
      call.on("call-start", () => { if (vapi.current === call) setStatus("on"); });
      call.on("call-end", () => { if (vapi.current === call) stopCall(); });
      call.on("speech-start", () => {
        if (vapi.current !== call) return;
        talk.current.teamTalking = true;
        busy();
        setSpeaking(byName(answering.current ?? undefined)?.key ?? null);
      });
      call.on("speech-end", () => {
        if (vapi.current !== call) return;
        talk.current.teamTalking = false;
        setSpeaking(null);
        settle();
      });
      call.on("message", (message: any) => {
        if (vapi.current !== call || !message) return;
        // You talking: the update pauses; an answer being looked up keeps it paused.
        if (message.type === "speech-update" && message.role === "user") {
          talk.current.userTalking = message.status === "started";
          if (talk.current.userTalking) busy(); else settle();
          return;
        }
        if (message.type === "tool-calls") { talk.current.lookups += 1; busy(); return; }
        if (message.type === "tool-calls-result" || message.type === "tool.completed") {
          talk.current.lookups = Math.max(0, talk.current.lookups - 1);
          settle();
          return;
        }
        if (message.type === "transfer-update") {
          const to = message.toAssistant?.name ?? message.destination?.assistantName;
          if (typeof to === "string") answering.current = to;
          return;
        }
        if (message.type === "transcript" && message.transcriptType === "final" && typeof message.transcript === "string" && message.transcript.trim()) {
          const who = message.role === "user" ? "You" : answering.current ?? "Team";
          if (message.role !== "user") lastKey.current = byName(answering.current ?? undefined)?.key ?? lastKey.current;
          latest.current.onLine({ who, text: message.transcript.trim() });
        }
      });
      const failed = (text: string) => (detail: unknown) => {
        console.error("[Meeting] call:", detail);
        if (vapi.current === call) { stopCall(); toast.error(text); }
      };
      call.on("error", failed("The live call stopped. Check the microphone and press Mic again."));
      call.on("call-start-failed", failed("The live call couldn't start. Press Mic to try again."));
      await call.start(undefined, undefined, started.live.squad);
    } catch (error) {
      console.error("[Meeting] start:", error);
      stopCall();
      toast.error(error instanceof Error ? error.message : "The live call couldn't start.");
    }
  };

  const toggleMic = () => {
    if (status === "off") void startCall();
    else stopCall();
  };

  /** A typed question's answer, out loud; the paused update carries on after it. */
  const say = (text: string, audio: string | null) => {
    clip.current?.pause();
    const done = () => { talk.current.asking = Math.max(0, talk.current.asking - 1); settle(); };
    talk.current.asking += 1;
    if (audio) {
      const sound = new Audio(`data:audio/mpeg;base64,${audio}`);
      clip.current = sound;
      sound.onended = done;
      sound.onerror = done;
      void sound.play().catch(done);
    } else if (typeof window !== "undefined" && window.speechSynthesis) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.onend = done;
      utterance.onerror = done;
      window.speechSynthesis.speak(utterance);
    } else done();
  };

  const ask = async (typed: string) => {
    const text = typed.trim();
    if (!text) return;
    latest.current.onLine({ who: "You", text });
    setAsking((count) => count + 1);
    talk.current.asking += 1;
    busy();
    try {
      const to = current ?? lastKey.current;
      if (!pass.current) await newPass(to);
      const sendOnce = () => askMutation.mutateAsync({ pass: pass.current!, text, to: to ? meetingAgentKey(to) : undefined });
      // A pass ends 30 minutes after its last use (or when the server restarts): start a new one and ask once more.
      const answer = await sendOnce().catch(async () => { await newPass(to); return await sendOnce(); });
      const tile = latest.current.members.find((member) => meetingAgentKey(member.key) === answer.key);
      if (tile) lastKey.current = tile.key;
      latest.current.onLine({ who: answer.name, text: answer.text });
      if (status === "off") say(answer.text, answer.audio);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The team couldn't answer.");
    } finally {
      setAsking((count) => count - 1);
      talk.current.asking = Math.max(0, talk.current.asking - 1);
      settle();
    }
  };

  const end = () => {
    stopCall();
    cancelResume();
    clip.current?.pause();
    if (pass.current) endMutation.mutate({ pass: pass.current });
    pass.current = null;
  };

  // Leaving Home ends the call.
  useEffect(() => () => { cancelResume(); vapi.current?.stop(); clip.current?.pause(); }, []);

  return { status, speaking, asking: asking > 0, toggleMic, ask, end };
}
