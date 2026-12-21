// Baseboard Home (owner, 2026-12-17): the daily briefing screen from the Baseboard v33.2 prototype, copied as is.
// Morning update (owner-approved 2026-12-19): once an AI teammate has duties, "Your team, today", the stage, Play all,
// the new-updates count, "What needs your attention" and the Morning meeting show its real 7:00 AM update with its
// ElevenLabs clip (server/maya/morning.ts). Until then, and always for the Human team, the prototype's sample content
// (client/src/baseboard/homeBriefing.ts). The old operations dashboard (/admin/dashboard)
// is unchanged and still reachable; only the Baseboard menu's "Home" link points here.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import AdminPageGuard from "@/components/AdminPageGuard";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { COMMAND_CHAT_HREF } from "@/baseboard/shellModel";
import {
  BRIEFINGS, HUMAN_TEAM, HUMAN_UPDATES, INITIALLY_HEARD, NAMES, PORTRAITS, PRESENCE_LABEL,
  allUpdateKeys, updateText,
} from "@/baseboard/homeBriefing";
import { MorningMeeting, startMeeting, type MeetingSession } from "@/baseboard/MorningMeeting";
import type { MeetingCommand, MeetingMoved } from "@/baseboard/morningMeeting";
import { useMeetingTalk } from "@/baseboard/useMeetingTalk";
import { setVoiceQuiet, watchClipLevel } from "@/baseboard/talkingVoice";
import {
  attentionItems, clipLabel, clipSeconds, homeBriefings, meetingFromBriefings, meetingOpening, withOpening, type HomeBriefingView, type MorningTodayView,
} from "@/baseboard/morningUpdate";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";

const METRICS_HREF = "/admin/metrics";
const WAVE = [5, 10, 14, 7, 12, 5];

function go(href: string) { window.location.href = href; }
function onActivate(action: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); action(); }
  };
}

/** What a play button plays: a recorded clip when there is one, else the browser reads the text aloud. */
type VoiceSource = { text: string; audio?: string | null; seconds?: number | null };

const HEARD_STORE = "bbMorningHeard";
function readHeard(): string[] {
  try { const list = JSON.parse(window.localStorage.getItem(HEARD_STORE) || "[]"); return Array.isArray(list) ? list.filter((key) => typeof key === "string") : []; } catch { return []; }
}
function writeHeard(keys: Iterable<string>) {
  try { window.localStorage.setItem(HEARD_STORE, JSON.stringify(Array.from(keys).slice(-60))); } catch { /* private window: fine */ }
}

/**
 * The player. Sample mode is the prototype's, unchanged (browser voice). With real morning updates (2026-12-19) each
 * update plays its ElevenLabs clip, falling back to the browser voice if there is no clip or it won't play; "heard"
 * is remembered in this browser so the new-updates count stays right after a reload.
 */
/** onFinished: an update played to the end (the morning meeting tells the live call; owner-approved 2026-12-21). */
function useBriefingVoice(sources: Record<string, VoiceSource>, order: string[], cardKeys: string[], initiallyHeard: readonly string[], remember: boolean,
  onFinished?: (key: string) => void) {
  const [briefingIndex, setBriefingIndex] = useState(0);
  const [activeUpdate, setActiveUpdate] = useState<string | null>(null);
  const [voicePaused, setVoicePaused] = useState(false);
  const [queueRunning, setQueueRunning] = useState(false);
  const [heard, setHeard] = useState<Set<string>>(() => new Set(initiallyHeard));
  const token = useRef(0);
  const queue = useRef<string[]>([]);
  const queueOn = useRef(false);
  const active = useRef<string | null>(null);
  const paused = useRef(false);
  const mode = useRef<"audio" | "speech" | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  /** Talking photo (owner-approved 2026-12-20): measures the playing clip's loudness for the speaker's photo; stops it. */
  const levelWatch = useRef<(() => void) | null>(null);
  /** Paused by the meeting (hold), not by hand. */
  const held = useRef(false);
  const latest = useRef({ sources, order, cardKeys, onFinished });
  latest.current = { sources, order, cardKeys, onFinished };

  const setActive = (key: string | null) => { active.current = key; setActiveUpdate(key); };
  const setPaused = (value: boolean) => { paused.current = value; setVoicePaused(value); };
  const setQueue = (value: boolean) => { queueOn.current = value; setQueueRunning(value); };
  const stopSound = () => {
    held.current = false;
    window.speechSynthesis?.cancel();
    const audio = player.current;
    if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); }
    mode.current = null;
    levelWatch.current?.();
    levelWatch.current = null;
    setVoiceQuiet(true);
  };

  useEffect(() => () => { token.current += 1; stopSound(); }, []);
  useEffect(() => { if (remember) writeHeard(heard); }, [heard, remember]);

  const playUpdate = useCallback(function play(key: string, fromQueue = false) {
    const source = latest.current.sources[key];
    const synth = window.speechSynthesis;
    if (!source?.audio && !synth) { window.alert("Audio playback is unavailable in this browser."); return; }
    if (!fromQueue && active.current === key) {
      const next = !paused.current;
      setPaused(next);
      setVoiceQuiet(next);
      if (mode.current === "audio" && player.current) { if (next) player.current.pause(); else void player.current.play().catch(() => undefined); }
      else if (next) synth?.pause(); else synth?.resume();
      return;
    }
    if (!fromQueue) { queue.current = []; setQueue(false); }
    const mine = ++token.current;
    stopSound();
    setPaused(false);
    setActive(null);
    const text = source?.text;
    if (!text) { setQueue(false); return; }
    setActive(key);
    const index = latest.current.cardKeys.indexOf(key);
    if (index >= 0) setBriefingIndex(index);
    const finished = () => {
      if (mine !== token.current) return;
      mode.current = null;
      setHeard((current) => new Set(current).add(key));
      setActive(null);
      setPaused(false);
      latest.current.onFinished?.(key);
      if (queueOn.current && queue.current.length) { play(queue.current.shift()!, true); return; }
      setQueue(false);
    };
    const failed = () => {
      if (mine !== token.current) return;
      mode.current = null;
      setActive(null);
      setPaused(false);
      setQueue(false);
      queue.current = [];
    };
    const speak = () => {
      if (mine !== token.current) return;
      if (!synth) { failed(); return; }
      mode.current = "speech";
      setVoiceQuiet(false);
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 0.96;
      utterance.onend = finished;
      utterance.onerror = failed;
      synth.speak(utterance);
    };
    if (source.audio) {
      const audio = player.current ?? (player.current = new Audio());
      mode.current = "audio";
      audio.onended = finished;
      audio.onerror = () => { audio.onerror = null; speak(); };
      audio.src = source.audio;
      levelWatch.current?.();
      levelWatch.current = watchClipLevel(audio);
      setVoiceQuiet(false);
      void audio.play().catch(() => { if (mode.current === "audio") speak(); });
      return;
    }
    speak();
  }, []);

  const stopAll = () => {
    token.current += 1;
    queue.current = [];
    setQueue(false);
    setActive(null);
    setPaused(false);
    stopSound();
  };

  /** Plays the given updates in a row (Morning meeting plays everyone's). */
  const playList = (keys: string[]) => {
    const playable = keys.filter((key) => latest.current.sources[key]?.text);
    if (!playable.length) return;
    queue.current = playable;
    setQueue(true);
    playUpdate(queue.current.shift()!, true);
  };

  const playAll = () => {
    if (queueOn.current) { stopAll(); return; }
    const { sources: all, order: keys } = latest.current;
    if (!window.speechSynthesis && !keys.some((key) => all[key]?.audio)) { window.alert("Audio playback is unavailable in this browser."); return; }
    const unheard = keys.filter((key) => !heard.has(key));
    playList(unheard.length ? unheard : keys);
  };

  /** Morning meeting (owner, 2026-12-20): the update playing pauses while someone in the meeting talks (hold). It carries
   *  on only when the owner says so ("carry on": carryOn); nothing moves on by itself. */
  const hold = () => {
    if (!active.current || paused.current) return;
    held.current = true;
    setPaused(true);
    setVoiceQuiet(true);
    if (mode.current === "audio" && player.current) player.current.pause();
    else window.speechSynthesis?.pause();
  };
  /** Carries on with the paused update; false when nothing is paused. */
  const carryOn = () => {
    held.current = false;
    if (!active.current || !paused.current) return false;
    setPaused(false);
    setVoiceQuiet(false);
    if (mode.current === "audio" && player.current) void player.current.play().catch(() => undefined);
    else window.speechSynthesis?.resume();
    return true;
  };

  const unread = order.filter((key) => !heard.has(key)).length;
  return { briefingIndex, setBriefingIndex, activeUpdate, voicePaused, queueRunning, heard, unread, sources, playUpdate, playAll, playList, stopAll, hold, carryOn };
}

type Voice = ReturnType<typeof useBriefingVoice>;

function VoicePill({ who, label, voice }: { who: string; label: string; voice: Voice }) {
  const source = voice.sources[who];
  if (!source?.text) return null;
  const playing = voice.activeUpdate === who && !voice.voicePaused;
  const heard = voice.heard.has(who);
  const play = () => voice.playUpdate(who);
  return (
    <span className={`bb-voicepill ${heard ? "bb-heard" : ""} ${playing ? "bb-playing" : ""}`} role="button" tabIndex={0}
      aria-label={`${playing ? "Pause" : "Play"} ${label}`}
      onClick={(event) => { event.stopPropagation(); play(); }}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); play(); } }}>
      {playing ? "Ⅱ" : "▶"} <span className="bb-vwave">{WAVE.map((height, index) => <i key={index} style={{ ["--h" as string]: `${height}px`, ["--d" as string]: `${index * 0.09}s` }} />)}</span>{" "}
      {playing ? "Playing" : clipLabel(clipSeconds(source.text, source.seconds))}{!heard && !playing ? <i className="bb-vnew" /> : null}
    </span>
  );
}

function Portrait({ src, name, className }: { src: string | null; name: string; className?: string }) {
  return src ? <img className={className} src={src} alt="" /> : <span className={className} aria-hidden="true" style={{ display: "grid", placeItems: "center", fontWeight: 700 }}>{name.slice(0, 1)}</span>;
}

const SAMPLE_CARDS: HomeBriefingView[] = BRIEFINGS.map((item) => ({
  key: item.key, name: NAMES[item.key], dept: item.dept, title: item.title, summary: item.summary, detail: item.detail, priority: item.priority,
  urgent: item.priority === "Needs attention", action: item.action, href: COMMAND_CHAT_HREF, portrait: PORTRAITS[item.key], text: null, audio: null,
  seconds: null, voiceKey: item.key,
}));
const HUMAN_SOURCES: Record<string, VoiceSource> = Object.fromEntries(Object.keys(HUMAN_UPDATES).map((key) => [key, { text: updateText(key)! }]));
const SAMPLE_SOURCES: Record<string, VoiceSource> = Object.fromEntries(allUpdateKeys().map((key) => [key, { text: updateText(key)! }]));

/**
 * live = today's real morning updates (the AI teammates with duties); null = the prototype's sample briefing, unchanged.
 * showSampleNote: nobody has duties yet, so say how to get real updates.
 */
function BriefingPage({ live, showSampleNote, onRefresh, refreshing }: {
  live: MorningTodayView | null; showSampleNote: boolean; onRefresh: () => void; refreshing: boolean;
}) {
  const cards = live ? homeBriefings(live) : SAMPLE_CARDS;
  /** Maya's opening for the meeting (owner-approved 2026-12-20): it plays first when the meeting opens. */
  const opening = live ? meetingOpening(live) : null;
  const sources: Record<string, VoiceSource> = live
    ? { ...HUMAN_SOURCES, ...Object.fromEntries(cards.filter((card) => card.voiceKey && card.text).map((card) => [card.voiceKey!, { text: card.text!, audio: card.audio, seconds: card.seconds }])),
      ...(opening ? { [opening.key]: { text: opening.text, audio: opening.audio, seconds: opening.seconds } } : {}) }
    : SAMPLE_SOURCES;
  const order = live ? cards.flatMap((card) => (card.voiceKey && card.text ? [card.voiceKey] : [])) : allUpdateKeys();
  /** An update played to the end: set below, once the meeting's live call exists. */
  const updateEnded = useRef<(key: string) => void>(() => undefined);
  const voice = useBriefingVoice(sources, order, cards.map((card) => card.voiceKey ?? card.key), live ? readHeard() : INITIALLY_HEARD, Boolean(live),
    (key) => updateEnded.current(key));
  const [meeting, setMeeting] = useState<MeetingSession | null>(null);
  /** The open meeting has today's real updates (talking back works), not the prototype's sample. */
  const [meetingLive, setMeetingLive] = useState(false);
  const liveMeeting = live ? meetingFromBriefings(cards) : null;
  /** The meeting's updates in page order, and the one that played last. */
  const meetingSpeakers = liveMeeting ? liveMeeting.team.map((member) => member.key).filter((key) => sources[key]?.text) : [];
  const meetingAt = useRef<string | null>(null);
  /** The updates that played to the end in this meeting (calling on them again doesn't replay them). */
  const meetingPlayed = useRef(new Set<string>());
  /** Maya's tile shows her speaking while her opening plays. */
  const mayaTile = liveMeeting?.team.find((member) => member.name === "Maya")?.key ?? null;
  const addMeetingLine = (line: { who: string; text: string }) => setMeeting((open) => (open ? { ...open, lines: [...open.lines, line] } : open));
  const playInMeeting = (key: string): MeetingMoved => { meetingAt.current = key; voice.playList([key]); return { key, playing: true }; };
  /** The AI's hand-off (useMeetingTalk): next → the next update on the page; a name → that person's; carry on → the paused
   *  update (else the next); again → the update asked for (else the last one) from the start. Returns whose turn it is.
   *  Owner-approved 2026-12-21: calling on someone never restarts their update. Paused, it carries on; already played in this
   *  meeting, it isn't played again (only when asked to hear it again) and they listen. */
  const moveMeeting = (command: MeetingCommand): MeetingMoved => {
    if (command.kind === "resume" && voice.carryOn()) return null;
    if (command.kind === "again") {
      const key = command.key ?? meetingAt.current;
      return key && sources[key]?.text ? playInMeeting(key) : null;
    }
    if (command.kind === "person") {
      const member = liveMeeting?.team.find((entry) => entry.key === command.key);
      if (sources[command.key]?.text) {
        if (voice.activeUpdate === command.key) { voice.carryOn(); return { key: command.key, playing: true }; }
        if (meetingPlayed.current.has(command.key)) return { key: command.key, playing: false };
        return playInMeeting(command.key);
      }
      if (member) addMeetingLine({ who: "Meeting", text: `${member.name} has no update today.` });
      return null;
    }
    const at = meetingAt.current ? meetingSpeakers.indexOf(meetingAt.current) : -1;
    const next = meetingSpeakers[at + 1];
    if (next) return playInMeeting(next);
    voice.stopAll();
    addMeetingLine({ who: "Meeting", text: "That's everyone." });
    return null;
  };
  const openMeeting = () => {
    if (meeting) { setMeeting({ ...meeting, minimized: false }); return; }
    setMeetingLive(Boolean(liveMeeting && liveMeeting.team.length));
    meetingPlayed.current = new Set();
    if (liveMeeting && liveMeeting.team.length) {
      setMeeting(startMeeting(Date.now(), withOpening(liveMeeting.lines, opening)));
      // Maya opens the meeting (owner-approved 2026-12-20); then nothing plays until the owner calls on someone or says
      // go. Without her opening (it couldn't be written), the first update plays, as before.
      if (opening) { meetingAt.current = null; voice.playList([opening.key]); return; }
      const first = meetingSpeakers[0];
      meetingAt.current = first ?? null;
      if (first) voice.playList([first]);
      return;
    }
    setMeeting(startMeeting());
  };
  // Talking back (owner-approved 2026-12-20): only in a meeting with today's real updates.
  const talk = useMeetingTalk({
    members: liveMeeting ? liveMeeting.team : [],
    current: voice.activeUpdate,
    onLine: addMeetingLine,
    // Turning the mic on doesn't stop the updates (owner, 2026-12-20): they pause while someone talks, and move on only
    // when the owner moves the meeting along, in any words (the AI decides).
    hold: () => voice.hold(),
    onCommand: moveMeeting,
  });
  // An update that played to the end in the meeting: remembered, and the live call listens for the answer to its question.
  updateEnded.current = (key) => {
    if (!meeting || !meetingLive) return;
    meetingPlayed.current.add(key);
    talk.finished(key, sources[key]?.text ?? null);
  };
  const endMeeting = () => { if (live) { voice.stopAll(); talk.end(); } setMeeting(null); };
  const briefing = cards[Math.min(voice.briefingIndex, cards.length - 1)];
  const briefingVoice = briefing.voiceKey && voice.sources[briefing.voiceKey] ? briefing.voiceKey : null;
  const attention = live ? attentionItems(live) : null;
  const reported = live ? live.agents.some((agent) => agent.report) : false;
  const online = HUMAN_TEAM.filter((person) => person.presence === "online").length;
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const unread = voice.unread;
  return (
    <section className="bb-homepage bb-briefing">
      <div className="bb-homeintro">
        <div>
          <div className="bb-homedate">{today} · Daily briefing</div>
          <h1>Good morning, Rohan.</h1>
          <div className="bb-homebrief">Here’s what your AI team wants you to know today.</div>
        </div>
        <button type="button" className="bb-homecall" onClick={openMeeting}>♧ Morning meeting</button>
      </div>

      <div className="bb-briefheading">
        <h2>Your team, today</h2>
        <div className="bb-voicequeue">
          <small>{unread ? `${unread} new update${unread === 1 && live ? "" : "s"}` : "All caught up"}</small>
          <button type="button" onClick={voice.playAll}>{voice.queueRunning ? "■ Stop all" : "▷ Play all"}</button>
          {live ? <button type="button" title="Run everyone’s morning check now (doesn’t affect the 7:00 AM check)" onClick={onRefresh} disabled={refreshing || live.running}>{refreshing || live.running ? "Checking…" : "↻ Refresh"}</button> : null}
        </div>
      </div>
      {showSampleNote ? (
        <p className="bb-briefdetail">These are sample updates. Give an agent duties in chat (for example “@Maya every morning check every job tomorrow has a team”) and its real update shows here.</p>
      ) : null}
      <div className="bb-briefteam">
        {cards.map((item, index) => (
          <div key={item.key} role="button" tabIndex={0} className={`bb-briefperson ${index === voice.briefingIndex ? "bb-chosen" : ""}`}
            onClick={() => voice.setBriefingIndex(index)} onKeyDown={onActivate(() => voice.setBriefingIndex(index))}>
            <span className="bb-voiceportrait"><Portrait src={item.portrait} name={item.name} />{item.voiceKey ? <VoicePill who={item.voiceKey} label={live ? `${item.name}'s morning update` : `${item.name} sample audio update`} voice={voice} /> : null}</span>
            <strong>{item.name}</strong>
            <small>{item.dept}</small>
            <span className={`bb-briefstate ${item.urgent ? "bb-urgent" : ""}`}>{item.priority}</span>
          </div>
        ))}
      </div>

      <section className="bb-humansection">
        <div className="bb-briefheading"><h2>Human team</h2><small>4 employees · {online} online</small></div>
        <div className="bb-humanteam">
          {HUMAN_TEAM.map((person) => (
            <div key={person.key} className="bb-humanperson">
              <span className="bb-voiceportrait"><img src={PORTRAITS[person.key]} alt={NAMES[person.key]} /><VoicePill who={person.key} label={`${NAMES[person.key]} sample audio update`} voice={voice} /></span>
              <span className="bb-humanname">{NAMES[person.key]}</span>
              <small>{person.role}</small>
              <span className="bb-humanstatus"><i className={`bb-humanindicator bb-${person.presence}`} />{PRESENCE_LABEL[person.presence]}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="bb-briefstage">
        <Portrait className="bb-briefportrait" src={briefing.portrait} name={briefing.name} />
        <div className="bb-briefcopy">
          <small>{briefing.name} · {briefing.dept}</small>
          <h2>{briefing.title}</h2>
          <p>{briefing.summary}</p>
          <p className="bb-briefdetail">{briefing.detail}</p>
          <div className="bb-briefbuttons">
            <button type="button" id="briefvoice" disabled={!briefingVoice} onClick={() => { if (briefingVoice) voice.playUpdate(briefingVoice); }}>
              {briefingVoice && voice.activeUpdate === briefingVoice && !voice.voicePaused ? "Ⅱ Pause update" : "▷ Listen to update"}
            </button>
            <button type="button" onClick={() => go(briefing.href)}>{briefing.action} ↗</button>
          </div>
        </div>
      </section>

      <div className="bb-briefheading"><h2>What needs your attention</h2><button type="button" className="bb-homecall" onClick={() => go(METRICS_HREF)}>View metrics ↗</button></div>
      <section className="bb-homeblock">
        {attention
          ? attention.length
            ? attention.map((item) => (
              <button type="button" key={item.key} className="bb-homerow" onClick={() => go(item.href)}>
                <span className="bb-briefrow"><Portrait src={item.portrait} name={item.name} /><span><strong>{item.text}</strong><small>{item.note ? `${item.note} · ` : ""}{item.dept} · {item.name}</small></span></span>›
              </button>
            ))
            : <div className="bb-homerow"><span className="bb-briefrow"><span><strong>{reported ? "Nothing needs your attention today." : "Nothing flagged yet today."}</strong><small>{reported ? "Every check came back fine." : live!.running ? "Your team is checking now." : `Your team checks in at ${live!.time}.`}</small></span></span></div>
          : BRIEFINGS.slice(0, 2).map((item, index) => (
            <button type="button" key={item.key} className="bb-homerow" onClick={() => voice.setBriefingIndex(index)}>
              <span className="bb-briefrow"><img src={PORTRAITS[item.key]} alt="" /><span><strong>{item.title}</strong><small>{item.dept} · {NAMES[item.key]}</small></span></span>›
            </button>
          ))}
      </section>
      {meeting ? (
        <MorningMeeting session={meeting} onChange={setMeeting} onEnd={endMeeting}
          team={liveMeeting && liveMeeting.team.length ? liveMeeting.team : undefined} speaking={live ? (opening && voice.activeUpdate === opening.key ? mayaTile : voice.activeUpdate) : null}
          talk={meetingLive ? talk : null} />
      ) : null}
    </section>
  );
}

/** Today's real updates (polled: every 10 s while the check runs, else every minute), or the sample briefing when
 *  nobody has duties yet or the updates can't be read. */
function HomeBriefing() {
  const utils = trpc.useUtils();
  const today = trpc.morningUpdate.today.useQuery(undefined, {
    refetchInterval: (query) => (query.state.data?.running ? 10_000 : 60_000),
    retry: 1,
  });
  const refresh = trpc.morningUpdate.refresh.useMutation({
    onSuccess: (result) => {
      if (!result.started) toast.message(result.reason);
      void utils.morningUpdate.today.invalidate();
    },
    onError: (error) => toast.error(error.message || "The check couldn't start."),
  });
  if (today.isLoading) return <section className="bb-homepage bb-briefing"><BbLoadingRows label="Loading your team’s updates…" rows={4} /></section>;
  const data = today.data as MorningTodayView | undefined;
  const live = data && data.agents.length ? data : null;
  return (
    <BriefingPage key={live ? "live" : "sample"} live={live} showSampleNote={Boolean(data && !data.agents.length)}
      onRefresh={() => refresh.mutate()} refreshing={refresh.isPending} />
  );
}

export default function BaseboardHome() {
  return (
    <AdminPageGuard pageId="command-center">
      <BbShell active="home">
        <HomeBriefing />
      </BbShell>
    </AdminPageGuard>
  );
}
