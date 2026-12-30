// Done cards (owner-approved demo "Done cards", 2026-12-23): when an AI teammate finishes a card it changes on the board.
// A green "Done" pill with who closed it and how long it took, the title says what happened, "What Maya did" lists every
// step with its time, the last line is who closed it, and a DONE stamp lands. The first time a finished card is
// scrolled into view its steps tick off one by one, the stamp lands with a small burst in the teammate's colour and they
// say a word; after that it never plays again on that browser. Cards that are not finished look different on purpose:
// "Handled" (task still open), "Waiting" and "Over to you". Display only: no task, booking or card is changed here.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BoardCard, CardLink, cardClock, Face, firstName } from "./BoardCard";
import { DONE_MOMENT_WINDOW_MS, doneWord, followThroughSteps, shouldCelebrate, tookText, type DoneStep } from "./doneReceiptModel";
import type { FollowThroughInfo } from "./followThroughLine";
import { leadflowSteps, type LeadFlowClosed } from "./leadflowClosed";
import { listNames } from "./agentHandoffsModel";
import "./done-receipt.css";

export type ReceiptState = "closed" | "handled" | "wait" | "you";

/** Each teammate's colour for the burst (their photo's main colour). */
const COLOURS: Record<string, string> = { Maya: "#d4795a", Grant: "#2f6bd8", Elena: "#7c5cd6", Felix: "#e0a030", Marcus: "#0f9d8a", Bloom: "#d45a8a", Amara: "#c2853a" };
const colourOf = (name: string) => COLOURS[firstName(name)] ?? "#3f7a57";

const SEEN_KEY = "bb-done-moments";
function readSeen(): Set<string> {
  try { const list = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "[]"); return new Set(Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []); }
  catch { return new Set(); }
}
function markSeen(key: string) {
  try { const list = Array.from(readSeen()).filter(item => item !== key); list.push(key); window.localStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-3000))); } catch { /* private mode */ }
}
const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export type MomentPhase = "settled" | "ready" | "playing" | "slam";
const STEP_GAP = 230;

/**
 * The one-time finish moment. "ready" (steps hidden) only for a closed card this browser has not
 * seen finish; it plays when the card is mostly in view (or its top half fills the screen on a phone). Everything else, and
 * anyone with reduce motion on, is "settled" straight away, so nothing ever stays hidden.
 */
export function useDoneMoment(key: string, doneAt: number | null, enabled: boolean, steps: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<MomentPhase>(() => enabled && typeof window !== "undefined" && typeof IntersectionObserver === "function" && !reducedMotion()
    && shouldCelebrate(doneAt, Date.now(), readSeen(), key) ? "ready" : "settled");
  useEffect(() => {
    if (phase !== "ready" || !ref.current) return;
    const element = ref.current;
    const timers: number[] = [];
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (!entry?.isIntersecting) return;
      const tallEnough = entry.intersectionRatio >= 0.55 || entry.intersectionRect.height >= window.innerHeight * 0.5;
      if (!tallEnough) return;
      observer.disconnect();
      markSeen(key);
      setPhase("playing");
    }, { threshold: [0, 0.25, 0.4, 0.55, 0.8, 1] });
    observer.observe(element);
    // A card finished long ago on another screen never waits hidden for more than the window.
    timers.push(window.setTimeout(() => setPhase(current => current === "ready" ? "settled" : current), DONE_MOMENT_WINDOW_MS));
    return () => { observer.disconnect(); timers.forEach(timer => window.clearTimeout(timer)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === "ready", key]);
  // Its own effect, so leaving "ready" never cancels the finish: the steps tick in, the stamp lands, then it settles.
  useEffect(() => {
    if (phase !== "playing") return;
    const end = 120 + steps * STEP_GAP + 250;
    const slam = window.setTimeout(() => setPhase("slam"), end);
    const settle = window.setTimeout(() => setPhase("settled"), end + 2400);
    return () => { window.clearTimeout(slam); window.clearTimeout(settle); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === "playing" || phase === "slam"]);
  return { ref, phase };
}

function Tick({ kind }: { kind: DoneStep["kind"] }) {
  return <svg className="bdr-tick" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" />{kind === "wait" ? null : kind === "you"
    ? <path d="M12 7.5v5.5M12 16.4v.1" /> : <path d="M7.6 12.4l3 3 5.8-6" />}</svg>;
}
const PillIcon = ({ state }: { state: ReceiptState }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
  <circle cx="12" cy="12" r="9.5" strokeWidth="2" />{state === "wait" ? <path d="M12 7v5l3 2" /> : state === "you" ? <path d="M12 7.5v5.5M12 16.4v.1" /> : <path d="M8 12.5l2.7 2.7L16.2 9.6" />}</svg>;

function Stamp({ colour, burst }: { colour: string; burst: boolean }) {
  const bits = useMemo(() => Array.from({ length: 22 }, (_, index) => {
    const angle = (Math.PI * 2 * index) / 22 + ((index * 37) % 10) / 25;
    const distance = 50 + ((index * 53) % 60);
    const palette = [colour, colour, "#3f7a57", "#e8b64c", "#9cc9ab"];
    return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance + 30, spin: (index * 47) % 540, colour: palette[index % palette.length]!, round: index % 3 === 0,
      time: 900 + ((index * 71) % 400) };
  }), [colour]);
  return <div className="bdr-stamp" aria-hidden="true">
    <span className="bdr-ring" />
    <svg viewBox="0 0 100 100" focusable="false">
      <circle cx="50" cy="50" r="46" fill="none" stroke="#3f7a57" strokeWidth="3" />
      <circle cx="50" cy="50" r="40" fill="none" stroke="#3f7a57" strokeWidth="1.2" strokeDasharray="2 3" />
      <path d="M38 32l7.5 7.5L62 23" fill="none" stroke="#3f7a57" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <text x="50" y="66" textAnchor="middle" fontSize="20" fontWeight="800" letterSpacing="1.5" fill="#3f7a57">DONE</text>
    </svg>
    {burst ? <span className="bdr-burst">{bits.map((bit, index) => <i key={index} style={{ "--x": `${bit.x}px`, "--y": `${bit.y}px`, "--r": `${bit.spin}deg`,
      background: bit.colour, borderRadius: bit.round ? "50%" : undefined, animationDuration: `${bit.time}ms` } as CSSProperties} />)}</span> : null}
  </div>;
}

/** The pill at the top: what state the card is in, and who / when / how long. */
function statusLine(state: ReceiptState, name: string, closedAt: number | null, startedAt: number | null, closer: string | null, verb: string, team: readonly string[] = []): { label: string; note: string | null } {
  const first = firstName(name) || name;
  const all = team.length > 1 ? listNames(team) : first;
  if (state === "closed") {
    const by = closer ?? all;
    return { label: "Done", note: [`${verb} by ${by}`, closedAt ? cardClock(closedAt) : null, closer ? null : tookText(startedAt, closedAt)].filter(Boolean).join(" · ") };
  }
  if (state === "handled") return { label: `Handled by ${all}`, note: "Task still open" };
  if (state === "wait") return { label: "Waiting", note: `${first} will check back` };
  return { label: "Over to you", note: `${first} did what an agent can` };
}

export type DoneCardProps = {
  /** Unique per card (the one-time moment is remembered by this). */
  momentKey: string;
  agent: { name: string; photo?: string | null };
  state: ReceiptState;
  icon: ReactNode; title: ReactNode; sub?: ReactNode; label?: string;
  steps: DoneStep[];
  startedAt: number | null; closedAt: number | null;
  /** A person closed it after the agent's work (shown instead of the agent's name). */
  closer?: string | null;
  /** The bottom row (links and the card's own buttons). */
  footer?: ReactNode;
  /** Shown under the steps (an error, a note). */
  extra?: ReactNode;
  /** Attached under another card (the teammate finished someone else's card). */
  attached?: boolean;
  /** "Closed" (a task) or "Finished" (a card a teammate followed up). */
  verb?: string;
  /** The teammate who did it is the one who posted the card: a check on their photo and their word when it lands. */
  senderDone?: boolean;
  /** Several teammates worked on it (agents asking each other, owner-approved 2026-12-23): all their names and faces. */
  team?: string[];
  /** The change card (./ChangeCard): the date strip and chips, above the steps. */
  body?: ReactNode;
  /** Replaces "What Maya did" (the change card says "What happened"). */
  stepsLabel?: string;
  /** Replaces the small words after the pill ("Handled automatically · 8:09 AM"). */
  note?: string | null;
  /** Another receipt below already stamps it: no stamp and no done moment here. */
  quiet?: boolean;
};

export function DoneCard({ momentKey, agent, state, icon, title, sub, label, steps, startedAt, closedAt, closer = null, footer, extra, attached = false, verb = "Closed", senderDone = false, team = [],
  body, stepsLabel, note, quiet = false }: DoneCardProps) {
  const closed = state === "closed";
  const { ref, phase } = useDoneMoment(momentKey, closedAt, closed && !quiet, steps.length);
  const status = { ...statusLine(state, agent.name, closedAt, startedAt, closer, verb, team), ...(note !== undefined ? { note } : {}) };
  const several = team.length > 1;
  const first = firstName(agent.name) || agent.name;
  const className = ["bdr-card", `is-${state}`, phase === "ready" ? "is-ready" : "", phase === "playing" || phase === "slam" ? "is-playing" : "",
    phase === "slam" ? "is-slam" : "", phase === "slam" || phase === "settled" ? "is-played" : ""].filter(Boolean).join(" ");
  const playing = phase === "playing" || phase === "slam";
  const delay = (ms: number): CSSProperties | undefined => playing ? { animationDelay: `${ms}ms`, "--d": `${ms}ms` } as CSSProperties : undefined;
  const end = 120 + steps.length * STEP_GAP + 250;
  return <div ref={ref} className={`bdr-wrap${attached ? " is-attached" : ""}${closed ? " is-closed" : ""}${closed && senderDone ? " is-sender" : ""}`} data-done-phase={phase}>
    {closed && senderDone ? <span className="bdr-bubble" aria-hidden="true">{doneWord(agent.name)}</span> : null}
    <BoardCard className={className} label={label} icon={icon} title={title} sub={sub}
      top={<div className="bdr-status" style={delay(0)}><span className={`bdr-pill is-${state}`}><PillIcon state={state} />{status.label}</span>
        {status.note ? <small>{status.note}</small> : null}</div>}>
      {closed && !quiet ? <Stamp colour={colourOf(agent.name)} burst={phase === "slam"} /> : null}
      {body}
      <div className="bdr-did">
        <div className="bdr-did-label">{stepsLabel ? stepsLabel : <>{several ? <span className="bdr-faces">{team.map(name => <Face key={name} name={name} agent photo={name === agent.name ? agent.photo : undefined} />)}</span>
          : <Face name={agent.name} agent photo={agent.photo} />}What {several ? listNames(team) : first} did</>}</div>
        <ol className="bdr-steps">{steps.map((step, index) => <li key={index} className={`is-${step.kind}`} style={delay(120 + index * STEP_GAP)}>
          <Tick kind={step.kind} />
          <div className="bdr-what">{several && step.by ? <b className="bdr-who">{firstName(step.by) || step.by}</b> : null}{step.text}
            {step.change ? <span className="bdr-chip">{step.change.day}&nbsp; <s>{step.change.from}</s> → <b>{step.change.to}</b></span> : null}
            {step.detail ? <small>{step.detail}</small> : null}</div>
          {step.at ? <time dateTime={new Date(step.at).toISOString()}>{cardClock(step.at)}</time> : <span />}
        </li>)}</ol>
      </div>
      {extra}
      {footer ? <div className="bdr-foot" style={delay(end)}>{footer}</div> : null}
    </BoardCard>
  </div>;
}

/** "Maya closed this · 4:53 PM" on the left of the bottom row. */
export function ClosedBy({ name, photo, at, agent = true, verb = "closed" }: { name: string; photo?: string | null; at: number | null; agent?: boolean; verb?: string }) {
  return <span className="bdr-by"><Face name={name} agent={agent} photo={photo} /><span><b>{firstName(name) || name}</b> {verb} this{at ? <small> · {cardClock(at)}</small> : null}</span></span>;
}

/**
 * A teammate followed up a card on their own (server/maya/followThrough.ts) and finished it, or left it for a person: their
 * receipt joins the bottom of the card, in place of the one-line "Handled by Grant".
 */
export function FollowThroughDone({ info, cardId, onOpen, senderDone = false }: { info: FollowThroughInfo; cardId: number; onOpen?: () => void; senderDone?: boolean }) {
  const first = firstName(info.name) || info.name;
  const state: ReceiptState = info.state === "needs_you" ? "you" : "closed";
  const steps = followThroughSteps(info.actions, info.at, info.summary).filter(step => step.kind !== "closing");
  if (state === "closed") steps.push({ text: info.state === "checked" ? "Checked it and finished the card" : "Finished the card", at: info.at, kind: "closing" });
  else if (info.summary && !steps.some(step => step.text === info.summary)) steps.push({ text: info.summary, at: info.at, kind: "you" });
  const team = info.team?.length > 1 ? info.team : [];
  const who = team.length ? listNames(team) : first;
  const title = state === "closed" ? info.summary ?? `${who} handled this` : `${first} needs a person for this one`;
  return <DoneCard attached senderDone={senderDone} team={team} momentKey={`card:${cardId}`} agent={{ name: info.name }} state={state} verb="Finished" label={team.length ? "Teammates' follow-up" : `${first}'s follow-up`}
    icon={<Face name={info.name} agent />} title={title} sub={state === "closed" ? `${who} followed up on this card` : "Still open"}
    steps={steps} startedAt={info.startedAt} closedAt={state === "closed" ? info.at : null}
    footer={<>{state === "closed" ? <ClosedBy name={team.length ? team[team.length - 1]! : info.name} at={info.at} verb="finished" /> : <span className="bdr-by"><span><b>Needs a person</b> <small>· still open</small></span></span>}
      {onOpen ? <div className="bdr-links"><CardLink onClick={onOpen}>See the thread</CardLink></div> : null}</>} />;
}

/** LeadFlow closed the card by itself because the records show it is handled (./leadflowClosed): the same receipt and done moment. */
export function LeadFlowDone({ closed, cardId }: { closed: LeadFlowClosed; cardId: number }) {
  return <DoneCard attached momentKey={`card:${cardId}`} agent={{ name: "LeadFlow" }} state="closed" label="Closed by LeadFlow"
    icon={<Face name="LeadFlow" agent />} title={closed.reason} sub="LeadFlow closed this card from the records"
    steps={leadflowSteps(closed)} startedAt={closed.startedAt} closedAt={closed.at} footer={<ClosedBy name="LeadFlow" at={closed.at} />} />;
}
