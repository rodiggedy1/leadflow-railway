// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts).
// Mic on: a live voice call (Vapi, as in the hiring interviews) with everyone who gave an update, each in their own
// voice; whoever is speaking (or spoke last) listens first, and saying another teammate's name hands over to them.
// "Ask the team…": the typed question goes to the teammate named first, else the one speaking or who answered last.
// Either way the teammate answers on their board as in chat; the meeting shows and speaks the answer.
// The update playing pauses while someone talks. Nothing carries on or moves to the next person by itself (owner,
// 2026-12-20): saying or typing "who's next", "carry on" or a teammate's name does (meetingCommand → onCommand).
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { meetingCommand, type MeetingCommand } from "./morningMeeting";
import { meetingAgentKey, meetingOrder, type MeetingLineView } from "./morningUpdate";

type TalkMember = { key: string; name: string };
type VapiLike = {
  on(event: string, listener: (...args: any[]) => void): void;
  start(assistant?: unknown, overrides?: unknown, squad?: unknown): Promise<unknown>;
  stop(): void;
};

export type MeetingTalk = ReturnType<typeof useMeetingTalk>;

/** Right after "who's next" (or a name), the live voice's reply, if any, doesn't pause the update just started. */
export const MEETING_COMMAND_GRACE_MS = 4000;

export function useMeetingTalk({ members, current, onLine, hold, onCommand }: {
  /** The meeting's tiles (key = the update's player key). */
  members: TalkMember[];
  /** The update playing now, if any: they listen first. */
  current: string | null;
  onLine: (line: MeetingLineView) => void;
  /** Pauses the update playing (someone is talking). */
  hold: () => void;
  /** "Who's next", "carry on" or a teammate called up by name. */
  onCommand: (command: MeetingCommand) => void;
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
  const commandAt = useRef(0);
  const latest = useRef({ members, onLine, hold, onCommand });
  latest.current = { members, onLine, hold, onCommand };

  const byName = (name: string | undefined) => latest.current.members.find((member) => member.name === name) ?? null;
  const agentKeys = (first: string | null) => meetingOrder(latest.current.members.map((member) => member.key), first).map(meetingAgentKey);
  /** A hand-off phrase moves the meeting; true when it was one. */
  const command = (text: string) => {
    const found = meetingCommand(text, latest.current.members);
    if (!found) return false;
    commandAt.current = Date.now();
    latest.current.onCommand(found);
    return true;
  };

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
        if (Date.now() - commandAt.current > MEETING_COMMAND_GRACE_MS) latest.current.hold();
        setSpeaking(byName(answering.current ?? undefined)?.key ?? null);
      });
      call.on("speech-end", () => { if (vapi.current === call) setSpeaking(null); });
      call.on("message", (message: any) => {
        if (vapi.current !== call || !message) return;
        // You talking, or an answer being looked up: the update pauses (and stays paused until you move the meeting on).
        if (message.type === "speech-update" && message.role === "user") {
          if (message.status === "started") latest.current.hold();
          return;
        }
        if (message.type === "tool-calls") { latest.current.hold(); return; }
        if (message.type === "transfer-update") {
          const to = message.toAssistant?.name ?? message.destination?.assistantName;
          if (typeof to === "string") answering.current = to;
          return;
        }
        if (message.type === "transcript" && message.transcriptType === "final" && typeof message.transcript === "string" && message.transcript.trim()) {
          const text = message.transcript.trim();
          const who = message.role === "user" ? "You" : answering.current ?? "Team";
          if (message.role !== "user") lastKey.current = byName(answering.current ?? undefined)?.key ?? lastKey.current;
          latest.current.onLine({ who, text });
          if (message.role === "user") command(text);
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

  /** A typed question's answer, out loud. */
  const say = (text: string, audio: string | null) => {
    clip.current?.pause();
    if (audio) {
      const sound = new Audio(`data:audio/mpeg;base64,${audio}`);
      clip.current = sound;
      void sound.play().catch(() => undefined);
    } else if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
  };

  const ask = async (typed: string) => {
    const text = typed.trim();
    if (!text) return;
    latest.current.onLine({ who: "You", text });
    // "Who's next", "carry on" or a name typed moves the meeting; it isn't a question for anyone.
    if (command(text)) return;
    setAsking((count) => count + 1);
    latest.current.hold();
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
    }
  };

  const end = () => {
    stopCall();
    clip.current?.pause();
    if (pass.current) endMutation.mutate({ pass: pass.current });
    pass.current = null;
  };

  // Leaving Home ends the call.
  useEffect(() => () => { vapi.current?.stop(); clip.current?.pause(); }, []);

  return { status, speaking, asking: asking > 0, toggleMic, ask, end };
}
