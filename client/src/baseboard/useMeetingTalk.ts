// Talking back in the morning meeting (owner-approved 2026-12-20, server/maya/meeting.ts).
// Mic on: a live voice call (Vapi, as in the hiring interviews) with everyone who gave an update, each in their own
// voice; saying another teammate's name hands over to them.
// "Ask the team…": the typed question goes to the teammate named first, else the one on the line or who answered last.
// Either way the teammate answers on their board as in chat; the meeting shows and speaks the answer.
// Nothing moves to the next person by itself (owner, 2026-12-20). The AI decides when the owner hands the floor over or
// moves the meeting along, in any words: the live voice calls move_meeting (or, typed, the server decides).
// Who has the floor (owner-approved 2026-12-21): the server decides and hands the live call over itself.
// All live (owner-approved 2026-12-22, "why cant it all be live?"): no recordings in the meeting any more, so nothing to
// pause, mute or resume. Opening the meeting starts the live call (start); Maya says her opening in it, and each teammate
// gives their update live when it's their turn (the server gives the turn: server/maya/meeting.ts nextTurn). You can cut
// in at any time.
import { useEffect, useRef, useState } from "react";
import { sayDatesAndTimes } from "@shared/morningVoice";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { meetingMovesIn } from "./morningMeeting";
import { meetingAgentKey, type MeetingLineView } from "./morningUpdate";
import { setVoiceLevel } from "./talkingVoice";

type TalkMember = { key: string; name: string };
type VapiLike = {
  on(event: string, listener: (...args: any[]) => void): void;
  start(assistant?: unknown, overrides?: unknown, squad?: unknown): Promise<unknown>;
  stop(): void;
  send(message: unknown): void;
  say?(message: string, endCallAfterSpoken?: boolean, interruptionsEnabled?: boolean): void;
};

export type MeetingTalk = ReturnType<typeof useMeetingTalk>;

export function useMeetingTalk({ members, first = null, opening = null, onLine }: {
  /** The meeting's tiles (key = the update's player key), in page order. */
  members: TalkMember[];
  /** Who is on the line when the call starts (Maya, who opens the meeting). */
  first?: string | null;
  /** Maya's opening, said in the call as soon as it connects (once per meeting). */
  opening?: string | null;
  onLine: (line: MeetingLineView) => void;
}) {
  const start = trpc.morningUpdate.meetingStart.useMutation();
  const askMutation = trpc.morningUpdate.meetingAsk.useMutation();
  const endMutation = trpc.morningUpdate.meetingEnd.useMutation();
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
  /** The opening has been said in this meeting (a call started again doesn't say it twice). */
  const opened = useRef(false);
  /** A call is being started (the screen's card pass waits for it, so there is only one pass). */
  const starting = useRef(false);
  const latest = useRef({ members, first, opening, onLine });
  latest.current = { members, first, opening, onLine };

  const byName = (name: string | undefined) => latest.current.members.find((member) => member.name === name) ?? null;
  /** Checking clears when the answer comes back, they start talking, the turn moves on or the call ends. */
  const setAnswering = (name: string | null) => { answering.current = name; setFloor(byName(name ?? undefined)?.key ?? null); setChecking(false); };
  const agentKeys = () => latest.current.members.map((member) => meetingAgentKey(member.key));
  /** The tile of whoever answers now (the one on the line), else whoever answered last. */
  const answeringKey = () => byName(answering.current ?? undefined)?.key ?? lastKey.current;

  const newPass = async () => {
    const firstKey = latest.current.first;
    const started = await start.mutateAsync({ keys: agentKeys(), previous: pass.current ?? undefined, first: firstKey ? meetingAgentKey(firstKey) : undefined });
    pass.current = started.pass;
    setPassToken(started.pass);
    return started;
  };

  const stopCall = () => {
    const call = vapi.current;
    vapi.current = null;
    setStatus("off");
    setSpeaking(null);
    setFloor(null);
    setChecking(false);
    if (call) { try { call.stop(); } catch { /* already ended */ } }
  };

  const startCall = async () => {
    if (starting.current || vapi.current) return;
    starting.current = true;
    setStatus("connecting");
    try {
      const started = await newPass();
      if (!started.live) {
        setStatus("off");
        toast.message("Live voice isn't set up here. Type your question in Ask the team instead, or play the updates on Home.");
        return;
      }
      const { default: Vapi } = await import("@vapi-ai/web");
      const call = new Vapi(started.live.publicKey) as unknown as VapiLike;
      vapi.current = call;
      setAnswering(started.members[0]?.name ?? null);
      call.on("call-start", () => {
        if (vapi.current !== call) return;
        setStatus("on");
        // Maya opens the meeting, live, in her own voice (she's on the line first). You can cut in.
        const opening = latest.current.opening?.trim();
        if (opening && !opened.current && call.say) {
          opened.current = true;
          try { call.say(sayDatesAndTimes(opening), false, true); } catch (error) { console.warn("[Meeting] opening:", error); }
        }
      });
      // Ended by the call itself (not by Mic or End): say so, so a silent screen is never mistaken for listening.
      call.on("call-end", () => { if (vapi.current === call) { stopCall(); toast.message("The live call ended. Press Mic to talk again."); } });
      call.on("speech-start", () => {
        if (vapi.current !== call) return;
        setChecking(false);
        setSpeaking(byName(answering.current ?? undefined)?.key ?? null);
      });
      call.on("speech-end", () => { if (vapi.current === call) setSpeaking(null); });
      // Talking photo (owner-approved 2026-12-20): how loud the teammate is, so their photo's mouth follows the voice.
      // Only read here; the call itself is unchanged.
      call.on("volume-level", (level: number) => { if (vapi.current === call) setVoiceLevel(level); });
      call.on("message", (message: any) => {
        if (vapi.current !== call || !message) return;
        // An answer being looked up: "Checking…" on their tile. Moving the meeting along is the server's (it gives the turn).
        if (message.type === "tool-calls") {
          if (!meetingMovesIn(message, latest.current.members).length) setChecking(true);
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
    } finally {
      starting.current = false;
      // The call couldn't even get a pass: the screen's cards still follow along.
      if (!pass.current) follow();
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
    setAsking((count) => count + 1);
    try {
      const to = answeringKey();
      if (!pass.current) await newPass();
      const sendOnce = () => askMutation.mutateAsync({ pass: pass.current!, text, to: to ? meetingAgentKey(to) : undefined });
      // A pass ends 30 minutes after its last use (or when the server restarts): start a new one and ask once more.
      const answer = await sendOnce().catch(async () => { await newPass(); return await sendOnce(); });
      // The AI read it as moving the meeting along: the server gave that teammate their turn in the live call.
      if (answer.move) {
        if (answer.text) latest.current.onLine({ who: "Meeting", text: answer.text });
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
    opened.current = false;
    clip.current?.pause();
    if (pass.current) endMutation.mutate({ pass: pass.current });
    pass.current = null;
    setPassToken(null);
  };

  /** The meeting screen opened: a pass to follow along (the live cards), before anyone talks. Nothing is said or posted. */
  const follow = () => {
    if (pass.current || following.current || starting.current) return;
    following.current = true;
    void newPass().catch((error) => console.warn("[Meeting] cards unavailable:", error)).finally(() => { following.current = false; });
  };

  // Leaving Home ends the call.
  useEffect(() => () => { vapi.current?.stop(); clip.current?.pause(); }, []);

  return { status, speaking, floor, checking, asking: asking > 0, start: startCall, toggleMic, ask, end, follow, pass: passToken, feed: passToken ? feedQuery.data ?? null : null };
}
