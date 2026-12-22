// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts).
// Mic on: a live voice call (Vapi, as in the hiring interviews) with everyone who gave an update, each in their own
// voice; whoever is speaking (or spoke last) listens first, and saying another teammate's name hands over to them.
// "Ask the team…": the typed question goes to the teammate named first, else the one speaking or who answered last.
// Either way the teammate answers on their board as in chat; the meeting shows and speaks the answer.
// The update playing pauses while someone talks. Nothing carries on or moves to the next person by itself (owner,
// 2026-12-20). The AI decides when the owner hands the floor over or moves the meeting along, in any words: the live
// voice calls move_meeting (or, typed, the server decides) and onCommand plays that update. The live voice is muted
// while it plays, until the owner speaks again, so it can't talk over or pause the recording.
// Who has the floor (owner-approved 2026-12-21): the server decides and hands the live call over itself when an update
// starts (started → meetingFloor); this screen only tells it which update started.
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { meetingMove, meetingMovesIn, type MeetingCommand } from "./morningMeeting";
import { meetingAgentKey, meetingOrder, type MeetingLineView } from "./morningUpdate";
import { setVoiceLevel } from "./talkingVoice";

type TalkMember = { key: string; name: string };
type VapiLike = {
  on(event: string, listener: (...args: any[]) => void): void;
  start(assistant?: unknown, overrides?: unknown, squad?: unknown): Promise<unknown>;
  stop(): void;
  send(message: unknown): void;
};

export type MeetingTalk = ReturnType<typeof useMeetingTalk>;

export function useMeetingTalk({ members, current, recordingPlaying = false, onLine, hold, onCommand }: {
  /** The meeting's tiles (key = the update's player key). */
  members: TalkMember[];
  /** The update playing now, if any: they listen first. */
  current: string | null;
  /** A saved recording is playing out loud right now (not paused). */
  recordingPlaying?: boolean;
  onLine: (line: MeetingLineView) => void;
  /** Pauses the update playing (someone is talking). */
  hold: () => void;
  /** The AI's hand-off (the next person, carry on, or a teammate by name); returns the update it started playing, if any. */
  onCommand: (command: MeetingCommand) => string | null;
}) {
  const start = trpc.morningUpdate.meetingStart.useMutation();
  const askMutation = trpc.morningUpdate.meetingAsk.useMutation();
  const endMutation = trpc.morningUpdate.meetingEnd.useMutation();
  const floorMutation = trpc.morningUpdate.meetingFloor.useMutation();
  const [status, setStatus] = useState<"off" | "connecting" | "on">("off");
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [asking, setAsking] = useState(0);
  // Whose turn it is on the live call, and whether they're checking something (owner-approved 2026-12-22): the tile shows
  // "Listening" or "Checking…" so they never look like they've gone back to standby.
  const [floor, setFloor] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const vapi = useRef<VapiLike | null>(null);
  const pass = useRef<string | null>(null);
  /** The pass the screen's live cards follow (the latest one). */
  const [passToken, setPassToken] = useState<string | null>(null);
  const following = useRef(false);
  // The live cards beside the call (owner-approved 2026-12-20): read-only, every few seconds while the meeting is open.
  const feedQuery = trpc.morningUpdate.meetingFeed.useQuery({ pass: passToken ?? "" }, { enabled: Boolean(passToken), refetchInterval: 4000 });
  const answering = useRef<string | null>(null);
  const lastKey = useRef<string | null>(null);
  const clip = useRef<HTMLAudioElement | null>(null);
  /** The live voice is muted while a recording it handed over to plays (until the owner speaks again). */
  const muted = useRef(false);
  const latest = useRef({ members, onLine, hold, onCommand });
  latest.current = { members, onLine, hold, onCommand };

  const byName = (name: string | undefined) => latest.current.members.find((member) => member.name === name) ?? null;
  /** Checking clears when the answer comes back, they start talking, the turn moves on or the call ends. */
  const setAnswering = (name: string | null) => { answering.current = name; setFloor(byName(name ?? undefined)?.key ?? null); setChecking(false); };
  const agentKeys = (first: string | null) => meetingOrder(latest.current.members.map((member) => member.key), first).map(meetingAgentKey);
  const control = (call: VapiLike | null, message: unknown) => { if (call) { try { call.send(message); } catch { /* call ending */ } } };
  const setMuted = (value: boolean) => {
    if (muted.current === value) return;
    muted.current = value;
    control(vapi.current, { type: "control", control: value ? "mute-assistant" : "unmute-assistant" });
  };
  /** Plays what the AI moved the meeting to (the update starting gives that teammate the floor: started). */
  const moved = (command: MeetingCommand) => { latest.current.onCommand(command); };

  const newPass = async (first: string | null) => {
    const started = await start.mutateAsync({ keys: agentKeys(first), previous: pass.current ?? undefined });
    pass.current = started.pass;
    setPassToken(started.pass);
    return started;
  };

  const stopCall = () => {
    const call = vapi.current;
    vapi.current = null;
    muted.current = false;
    setStatus("off");
    setSpeaking(null);
    setFloor(null);
    setChecking(false);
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
      setAnswering(started.members[0]?.name ?? null);
      call.on("call-start", () => { if (vapi.current === call) setStatus("on"); });
      // Ended by the call itself (not by Mic or End): say so, so a silent screen is never mistaken for listening.
      call.on("call-end", () => { if (vapi.current === call) { stopCall(); toast.message("The live call ended. Press Mic to talk again."); } });
      call.on("speech-start", () => {
        // Muted (a recording it handed over to is playing): nothing is heard, so it doesn't pause the recording.
        if (vapi.current !== call || muted.current) return;
        latest.current.hold();
        setChecking(false);
        setSpeaking(byName(answering.current ?? undefined)?.key ?? null);
      });
      call.on("speech-end", () => { if (vapi.current === call) setSpeaking(null); });
      // Talking photo (owner-approved 2026-12-20): how loud the teammate is, so their photo's mouth follows the voice.
      // Only read here; the call itself is unchanged. Not while muted (a recording is playing and is measured itself).
      call.on("volume-level", (level: number) => { if (vapi.current === call && !muted.current) setVoiceLevel(level); });
      call.on("message", (message: any) => {
        if (vapi.current !== call || !message) return;
        // You talking, or an answer being looked up: the update pauses (and stays paused until you move the meeting on).
        // You talking also unmutes the live voice, so it can answer you.
        if (message.type === "speech-update" && message.role === "user") {
          if (message.status === "started") { setMuted(false); latest.current.hold(); }
          return;
        }
        if (message.type === "tool-calls") {
          const moves = meetingMovesIn(message, latest.current.members);
          if (!moves.length) { latest.current.hold(); setChecking(true); return; }
          setMuted(true);
          moved(moves[0]);
          return;
        }
        if (message.type === "tool-calls-result") { setChecking(false); return; }
        if (message.type === "transfer-update") {
          const to = message.toAssistant?.name ?? message.destination?.assistantName;
          if (typeof to === "string") setAnswering(to);
          return;
        }
        // The server handed the call to a teammate: their name on what they say.
        if (message.type === "assistant.started") {
          // A new voice on the call starts unmuted: while a recording is playing, it's muted again at once
          // (owner-approved 2026-12-22), so it can't speak over the recording.
          if (muted.current) control(call, { type: "control", control: "mute-assistant" });
          const to = message.newAssistant?.name;
          if (typeof to === "string" && byName(to)) setAnswering(to);
          return;
        }
        if (message.type === "transcript" && message.transcriptType === "final" && typeof message.transcript === "string" && message.transcript.trim()) {
          const text = message.transcript.trim();
          const who = message.role === "user" ? "You" : answering.current ?? "Team";
          if (message.role !== "user") lastKey.current = byName(answering.current ?? undefined)?.key ?? lastKey.current;
          latest.current.onLine({ who, text });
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

  /** A teammate's recorded update started (owner-approved 2026-12-21): with the live call on, the server gives them the
   *  floor and hands them the call. If it can't, the meeting says so; the mic stays as it is. */
  const started = (key: string) => {
    const call = vapi.current;
    const token = pass.current;
    if (!call || !token || !latest.current.members.some((member) => member.key === key)) return;
    void floorMutation.mutateAsync({ pass: token, key: meetingAgentKey(key) })
      .then((result) => { if (!result.ok && result.text && vapi.current === call) toast.message(result.text); })
      .catch((error) => console.warn("[Meeting] floor:", error));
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
    setAsking((count) => count + 1);
    latest.current.hold();
    try {
      const to = current ?? lastKey.current;
      if (!pass.current) await newPass(to);
      const sendOnce = () => askMutation.mutateAsync({ pass: pass.current!, text, to: to ? meetingAgentKey(to) : undefined });
      // A pass ends 30 minutes after its last use (or when the server restarts): start a new one and ask once more.
      const answer = await sendOnce().catch(async () => { await newPass(to); return await sendOnce(); });
      // The AI read it as moving the meeting along: play that update instead of answering.
      if (answer.move) {
        const command = meetingMove(answer.move, latest.current.members);
        if (command) moved(command);
        else latest.current.onLine({ who: "Meeting", text: `${answer.move} isn't in this meeting.` });
        return;
      }
      const tile = latest.current.members.find((member) => meetingAgentKey(member.key) === answer.key);
      if (tile) lastKey.current = tile.key;
      latest.current.onLine({ who: answer.name ?? "Team", text: answer.text });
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
    setPassToken(null);
  };

  /** The meeting screen opened: a pass to follow along (the live cards), before anyone talks. Nothing is said or posted. */
  const follow = () => {
    if (pass.current || following.current) return;
    following.current = true;
    void newPass(current ?? lastKey.current).catch((error) => console.warn("[Meeting] cards unavailable:", error)).finally(() => { following.current = false; });
  };

  // No echo (owner-approved 2026-12-22): while a saved recording plays out loud, the live voice is muted, so the teammate
  // can't say their update over their own recording. It speaks again as soon as the recording pauses (you start talking)
  // or ends.
  useEffect(() => { if (status === "on") setMuted(recordingPlaying); }, [recordingPlaying, status]);

  // Leaving Home ends the call.
  useEffect(() => () => { vapi.current?.stop(); clip.current?.pause(); }, []);

  return { status, speaking, floor, checking, asking: asking > 0, toggleMic, ask, end, follow, started, pass: passToken, feed: passToken ? feedQuery.data ?? null : null };
}
