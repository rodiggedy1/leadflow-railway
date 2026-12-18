// Baseboard Home (owner, 2026-12-17): the daily briefing screen from the Baseboard v33.2 prototype, copied as is.
// Sample content only (see client/src/baseboard/homeBriefing.ts). The old operations dashboard (/admin/dashboard)
// is unchanged and still reachable; only the Baseboard menu's "Home" link points here.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import AdminPageGuard from "@/components/AdminPageGuard";
import { BbShell } from "@/baseboard/BbShell";
import { COMMAND_CHAT_HREF } from "@/baseboard/shellModel";
import {
  BRIEFINGS, HUMAN_TEAM, INITIALLY_HEARD, NAMES, PORTRAITS, PRESENCE_LABEL,
  allUpdateKeys, unreadUpdateKeys, updateSeconds, updateText,
} from "@/baseboard/homeBriefing";
import { MorningMeeting, startMeeting, type MeetingSession } from "@/baseboard/MorningMeeting";

const METRICS_HREF = "/admin/metrics";
const WAVE = [5, 10, 14, 7, 12, 5];

function go(href: string) { window.location.href = href; }
function onActivate(action: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); action(); }
  };
}

function useBriefingVoice() {
  const [briefingIndex, setBriefingIndex] = useState(0);
  const [activeUpdate, setActiveUpdate] = useState<string | null>(null);
  const [voicePaused, setVoicePaused] = useState(false);
  const [queueRunning, setQueueRunning] = useState(false);
  const [heard, setHeard] = useState<Set<string>>(() => new Set(INITIALLY_HEARD));
  const token = useRef(0);
  const queue = useRef<string[]>([]);
  const queueOn = useRef(false);
  const active = useRef<string | null>(null);
  const paused = useRef(false);

  const setActive = (key: string | null) => { active.current = key; setActiveUpdate(key); };
  const setPaused = (value: boolean) => { paused.current = value; setVoicePaused(value); };
  const setQueue = (value: boolean) => { queueOn.current = value; setQueueRunning(value); };

  useEffect(() => () => { token.current += 1; window.speechSynthesis?.cancel(); }, []);

  const playUpdate = useCallback(function play(key: string, fromQueue = false) {
    const synth = window.speechSynthesis;
    if (!synth) { window.alert("Audio playback is unavailable in this browser."); return; }
    if (!fromQueue && active.current === key) {
      const next = !paused.current;
      setPaused(next);
      if (next) synth.pause(); else synth.resume();
      return;
    }
    if (!fromQueue) { queue.current = []; setQueue(false); }
    const mine = ++token.current;
    synth.cancel();
    setPaused(false);
    setActive(null);
    const text = updateText(key);
    if (!text) { setQueue(false); return; }
    setActive(key);
    const index = BRIEFINGS.findIndex((item) => item.key === key);
    if (index >= 0) setBriefingIndex(index);
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.96;
    utterance.onend = () => {
      if (mine !== token.current) return;
      setHeard((current) => new Set(current).add(key));
      setActive(null);
      setPaused(false);
      if (queueOn.current && queue.current.length) { play(queue.current.shift()!, true); return; }
      setQueue(false);
    };
    utterance.onerror = () => {
      if (mine !== token.current) return;
      setActive(null);
      setPaused(false);
      setQueue(false);
      queue.current = [];
    };
    synth.speak(utterance);
  }, []);

  const playAll = () => {
    if (queueOn.current) {
      token.current += 1;
      queue.current = [];
      setQueue(false);
      setActive(null);
      setPaused(false);
      window.speechSynthesis?.cancel();
      return;
    }
    if (!window.speechSynthesis) { window.alert("Audio playback is unavailable in this browser."); return; }
    queue.current = unreadUpdateKeys(heard);
    if (!queue.current.length) queue.current = allUpdateKeys();
    setQueue(true);
    playUpdate(queue.current.shift()!, true);
  };

  return { briefingIndex, setBriefingIndex, activeUpdate, voicePaused, queueRunning, heard, playUpdate, playAll };
}

function VoicePill({ who, voice }: { who: string; voice: ReturnType<typeof useBriefingVoice> }) {
  const text = updateText(who);
  if (!text) return null;
  const playing = voice.activeUpdate === who && !voice.voicePaused;
  const heard = voice.heard.has(who);
  const play = () => voice.playUpdate(who);
  return (
    <span className={`bb-voicepill ${heard ? "bb-heard" : ""} ${playing ? "bb-playing" : ""}`} role="button" tabIndex={0}
      aria-label={`${playing ? "Pause" : "Play"} ${NAMES[who]} sample audio update`}
      onClick={(event) => { event.stopPropagation(); play(); }}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); play(); } }}>
      {playing ? "Ⅱ" : "▶"} <span className="bb-vwave">{WAVE.map((height, index) => <i key={index} style={{ ["--h" as string]: `${height}px`, ["--d" as string]: `${index * 0.09}s` }} />)}</span>{" "}
      {playing ? "Playing" : `0:${String(updateSeconds(text)).padStart(2, "0")}`}{!heard && !playing ? <i className="bb-vnew" /> : null}
    </span>
  );
}

function BriefingPage() {
  const voice = useBriefingVoice();
  const [meeting, setMeeting] = useState<MeetingSession | null>(null);
  const openMeeting = () => setMeeting((current) => (current ? { ...current, minimized: false } : startMeeting()));
  const briefing = BRIEFINGS[voice.briefingIndex];
  const unread = unreadUpdateKeys(voice.heard).length;
  const online = HUMAN_TEAM.filter((person) => person.presence === "online").length;
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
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
          <small>{unread ? `${unread} new updates` : "All caught up"}</small>
          <button type="button" onClick={voice.playAll}>{voice.queueRunning ? "■ Stop all" : "▷ Play all"}</button>
        </div>
      </div>
      <div className="bb-briefteam">
        {BRIEFINGS.map((item, index) => (
          <div key={item.key} role="button" tabIndex={0} className={`bb-briefperson ${index === voice.briefingIndex ? "bb-chosen" : ""}`}
            onClick={() => voice.setBriefingIndex(index)} onKeyDown={onActivate(() => voice.setBriefingIndex(index))}>
            <span className="bb-voiceportrait"><img src={PORTRAITS[item.key]} alt="" /><VoicePill who={item.key} voice={voice} /></span>
            <strong>{NAMES[item.key]}</strong>
            <small>{item.dept}</small>
            <span className={`bb-briefstate ${item.priority === "Needs attention" ? "bb-urgent" : ""}`}>{item.priority}</span>
          </div>
        ))}
      </div>

      <section className="bb-humansection">
        <div className="bb-briefheading"><h2>Human team</h2><small>4 employees · {online} online</small></div>
        <div className="bb-humanteam">
          {HUMAN_TEAM.map((person) => (
            <div key={person.key} className="bb-humanperson">
              <span className="bb-voiceportrait"><img src={PORTRAITS[person.key]} alt={NAMES[person.key]} /><VoicePill who={person.key} voice={voice} /></span>
              <span className="bb-humanname">{NAMES[person.key]}</span>
              <small>{person.role}</small>
              <span className="bb-humanstatus"><i className={`bb-humanindicator bb-${person.presence}`} />{PRESENCE_LABEL[person.presence]}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="bb-briefstage">
        <img className="bb-briefportrait" src={PORTRAITS[briefing.key]} alt="" />
        <div className="bb-briefcopy">
          <small>{NAMES[briefing.key]} · {briefing.dept}</small>
          <h2>{briefing.title}</h2>
          <p>{briefing.summary}</p>
          <p className="bb-briefdetail">{briefing.detail}</p>
          <div className="bb-briefbuttons">
            <button type="button" id="briefvoice" onClick={() => voice.playUpdate(briefing.key)}>
              {voice.activeUpdate === briefing.key && !voice.voicePaused ? "Ⅱ Pause update" : "▷ Listen to update"}
            </button>
            <button type="button" onClick={() => go(COMMAND_CHAT_HREF)}>{briefing.action} ↗</button>
          </div>
        </div>
      </section>

      <div className="bb-briefheading"><h2>What needs your attention</h2><button type="button" className="bb-homecall" onClick={() => go(METRICS_HREF)}>View metrics ↗</button></div>
      <section className="bb-homeblock">
        {BRIEFINGS.slice(0, 2).map((item, index) => (
          <button type="button" key={item.key} className="bb-homerow" onClick={() => voice.setBriefingIndex(index)}>
            <span className="bb-briefrow"><img src={PORTRAITS[item.key]} alt="" /><span><strong>{item.title}</strong><small>{item.dept} · {NAMES[item.key]}</small></span></span>›
          </button>
        ))}
      </section>
      {meeting ? <MorningMeeting session={meeting} onChange={setMeeting} onEnd={() => setMeeting(null)} /> : null}
    </section>
  );
}

export default function BaseboardHome() {
  return (
    <AdminPageGuard pageId="command-center">
      <BbShell active="home">
        <BriefingPage />
      </BbShell>
    </AdminPageGuard>
  );
}
