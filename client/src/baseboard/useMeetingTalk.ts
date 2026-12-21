// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts).
// Mic on: a live voice call (Vapi, as in the hiring interviews) with everyone who gave an update, each in their own
// voice; whoever is speaking (or spoke last) listens first, and saying another teammate's name hands over to them.
// "Ask the team…": the typed question goes to the teammate named first, else the one speaking or who answered last.
// Either way the teammate answers on their board as in chat; the meeting shows and speaks the answer.
// The update playing pauses while someone talks. Nothing carries on or moves to the next person by itself (owner,
// 2026-12-20). The AI decides when the owner hands the floor over or moves the meeting along, in any words: the live
// voice calls move_meeting (or, typed, the server decides) and onCommand plays that update. The live voice can't be
// heard while it plays (the page's own lock), so it can't talk over or pause the recording.
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { closingQuestion, finishedNote, floorNote, heardNote, meetingMove, meetingMovesIn, type MeetingCommand, type MeetingMoved } from "./morningMeeting";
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

export function useMeetingTalk({ members, current, onLine, hold, onCommand }: {
  /** The meeting's tiles (key = the update's player key). */
  members: TalkMember[];
  /** The update playing now, if any: they listen first. */
  current: string | null;
  onLine: (line: MeetingLineView) => void;
  /** Pauses the update playing (someone is talking). */
  hold: () => void;
  /** The AI's hand-off (the next person, carry on, a teammate by name, or again); returns whose turn it is and whether
   *  their update is playing (an update that already played isn't played again unless asked: owner-approved 2026-12-21). */
  onCommand: (command: MeetingCommand) => MeetingMoved;
}) {
  const start = trpc.morningUpdate.meetingStart.useMutation();
  const askMutation = trpc.morningUpdate.meetingAsk.useMutation();
  const endMutation = trpc.morningUpdate.meetingEnd.useMutation();
  const [status, setStatus] = useState<"off" | "connecting" | "on">("off");
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [asking, setAsking] = useState(0);
  const vapi = useRef<VapiLike | null>(null);
  const pass = useRef<string | null>(null);
  /** The pass the screen's live cards follow (the latest one). */
  const [passToken, setPassToken] = useState<string | null>(null);
  const following = useRef(false);
  // The live cards beside the call (owner-approved 2026-12-20): read-only, every few seconds while the meeting is open.
  const feedQuery = trpc.morningUpdate.meetingFeed.useQuery({ pass: passToken ?? "" }, { enabled: Boolean(passToken), refetchInterval: 4000 });
  const answering = useRef<string | null>(null);
  const lastKey = useRef<string | null>(null);
  /** Who has the floor (owner-approved 2026-12-21, "Quiet tiles"): their tile says Listening while the mic is on. */
  const [floor, setFloor] = useState<string | null>(null);
  const giveFloor = (key: string) => { lastKey.current = key; setFloor(key); };
  const clip = useRef<HTMLAudioElement | null>(null);
  /** The page's lock is on: a recording the live voice handed over to is playing. */
  const muted = useRef(false);
  const latest = useRef({ members, onLine, hold, onCommand });
  latest.current = { members, onLine, hold, onCommand };

  const byName = (name: string | undefined) => latest.current.members.find((member) => member.name === name) ?? null;
  const agentKeys = (first: string | null) => meetingOrder(latest.current.members.map((member) => member.key), first).map(meetingAgentKey);
  const control = (call: VapiLike | null, message: unknown) => { if (call) { try { call.send(message); } catch { /* call ending */ } } };
  /** The page's own lock on the live voice's sound (owner-approved 2026-12-21: Vapi's server mute didn't stop the voice
   *  being heard). The Vapi SDK plays the voice through <audio data-participant-id> players it adds to the page, and adds
   *  a new, unmuted one each time the voice's audio restarts; while locked, every such player is muted and its track
   *  switched off, including new ones as they appear. Whatever the voice says, nothing is heard until it's unlocked. */
  const lock = useRef<MutationObserver | null>(null);
  const silence = (off: boolean) => {
    if (typeof document === "undefined") return;
    const apply = () => document.querySelectorAll<HTMLAudioElement>("audio[data-participant-id]").forEach((player) => {
      player.muted = off;
      const stream = player.srcObject;
      if (typeof MediaStream !== "undefined" && stream instanceof MediaStream) stream.getAudioTracks().forEach((track) => { track.enabled = !off; });
    });
    lock.current?.disconnect();
    lock.current = null;
    apply();
    if (off && typeof MutationObserver !== "undefined") {
      lock.current = new MutationObserver(apply);
      lock.current.observe(document.body, { childList: true });
    }
  };
  // Owner, 2026-12-21 ("now it's stuck on listening after she asks a question"): the lock follows the recording itself.
  // On while a recording plays; off as soon as it ends, fails or stops (no update playing), it pauses for a question,
  // or the owner talks (Vapi's talking signal or the owner's words in the transcript, whichever comes first). Vapi's
  // server mute isn't used any more: it isn't confirmed and other users report it staying muted.
  const setMuted = (value: boolean) => {
    if (muted.current === value) return;
    muted.current = value;
    silence(value);
  };
  /** Plays what the AI moved the meeting to, and tells the live call whose turn it is (their follow-ups go to them).
   *  True when a recording is playing now. */
  const moved = (command: MeetingCommand) => {
    const turn = latest.current.onCommand(command);
    const name = turn ? latest.current.members.find((member) => member.key === turn.key)?.name : null;
    if (!turn || !name) return false;
    giveFloor(turn.key);
    control(vapi.current, { type: "add-message", message: { role: "system", content: turn.playing ? floorNote(name) : heardNote(name) }, triggerResponseEnabled: false });
    return turn.playing;
  };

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
    silence(false);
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
        // Muted (a recording it handed over to is playing): nothing is heard, so it doesn't pause the recording.
        if (vapi.current !== call || muted.current) return;
        latest.current.hold();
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
          if (!moves.length) { setMuted(false); latest.current.hold(); return; }
          setMuted(true);
          // Nothing playing (their update already played): they listen at once (owner-approved 2026-12-21).
          if (!moved(moves[0])) setMuted(false);
          return;
        }
        if (message.type === "transfer-update") {
          const to = message.toAssistant?.name ?? message.destination?.assistantName;
          if (typeof to === "string") answering.current = to;
          return;
        }
        // The owner's words, even part-way through: they're talking, so the lock comes off (in case the talking signal
        // didn't come) and the update pauses, as for that signal.
        if (message.type === "transcript" && message.role === "user" && muted.current && typeof message.transcript === "string" && message.transcript.trim()) {
          setMuted(false);
          latest.current.hold();
        }
        if (message.type === "transcript" && message.transcriptType === "final" && typeof message.transcript === "string" && message.transcript.trim()) {
          const text = message.transcript.trim();
          const who = message.role === "user" ? "You" : answering.current ?? "Team";
          const answered = message.role !== "user" ? byName(answering.current ?? undefined)?.key : null;
          if (answered) giveFloor(answered);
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

  /** A recorded update played to the end (owner, 2026-12-21: it asked "want me to text the customer" and then didn't hear
   *  the answer): the live voice is told the question it ended on, so the answer goes to them. The lock comes off as the
   *  recording ends (no update playing); after a move, Vapi no longer asks the AI to reply, so nothing is left to hear. */
  const finished = (key: string, text: string | null) => {
    const name = latest.current.members.find((member) => member.key === key)?.name;
    if (!name) return;
    giveFloor(key);
    const call = vapi.current;
    if (!call) return;
    control(call, { type: "add-message", message: { role: "system", content: finishedNote(name, closingQuestion(text)) }, triggerResponseEnabled: false });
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
      if (tile) giveFloor(tile.key);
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

  // No update playing any more (it ended, failed or was stopped): the live voice can be heard again.
  useEffect(() => { if (!current) setMuted(false); }, [current]);

  // Leaving Home ends the call.
  useEffect(() => () => { lock.current?.disconnect(); vapi.current?.stop(); clip.current?.pause(); }, []);

  return { status, speaking, listening: status === "on" ? floor : null, asking: asking > 0, toggleMic, ask, end, follow, finished, pass: passToken, feed: passToken ? feedQuery.data ?? null : null };
}
