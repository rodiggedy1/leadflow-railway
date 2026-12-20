// Morning meeting screen (owner, 2026-12-18), copied from the Baseboard v33.2 prototype's board call.
// The sample meeting is simulated, like the prototype: sample lines only, no microphone, no server calls, nothing saved.
// With today's real updates (owner-approved 2026-12-20, ./useMeetingTalk): Mic starts a live voice call with the team and
// "Ask the team…" asks them in writing; they answer on their boards as in chat.
// "Go to thread" opens Command chat (the prototype opens the board's thread; LeadFlow keeps its threads there).
// Live cards (owner-approved 2026-12-20, ./meetingCardsView): the right side has Live / Transcript / Done. Live shows the
// customers, cleanings and leads the teammates are talking about (real records, looked up now), newest on top; their buttons
// open the screens the office already uses, in a new tab so the call keeps going. "Yes, do it" is the same as saying yes.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { COMMAND_CHAT_HREF } from "./shellModel";
import { PORTRAITS } from "./homeBriefing";
import { MEETING_TEAM, askTheTeam, callClock, fitTiles, meetingLabel, openingLines, type MeetingLine } from "./morningMeeting";
import type { MeetingTalk } from "./useMeetingTalk";
import { meetingAgentKey } from "./morningUpdate";
import {
  ago, bookingHref, customerHref, initials, itemLine, itemName, liveCards, money, tagView, textsHref, whenLine, yesText,
  type CardItemView, type CleaningCardItem, type MeetingCardView, type MeetingFeedView,
} from "./meetingCardsView";

type PanelTab = "live" | "transcript" | "done";
/** Opens one of the office's screens in a new tab (the call keeps going here). */
const openTab = (href: string | null) => { if (href) window.open(href, "_blank", "noopener"); };

export type MeetingSession = { start: number; lines: MeetingLine[]; muted: boolean; captions: boolean; minimized: boolean };
/** Morning update (2026-12-19): with real updates, the tiles are the teammates who reported and Home plays their clips. */
export type MeetingMember = { key: string; name: string; role: string; portrait: string | null };

/** The bars of the speaking wave (heights in px), like the Home update player's. */
const SPEAKING_WAVE = [6, 11, 15, 9, 13, 7];

export function startMeeting(now = Date.now(), lines?: MeetingLine[]): MeetingSession {
  return { start: now, lines: lines ?? openingLines(), muted: false, captions: true, minimized: false };
}

export function MorningMeeting({ session, onChange, onEnd, team, speaking, talk }: {
  session: MeetingSession;
  onChange: (next: MeetingSession) => void;
  onEnd: () => void;
  team?: MeetingMember[];
  speaking?: string | null;
  /** Real updates: the live call and the typed questions (the sample meeting stays simulated). */
  talk?: MeetingTalk | null;
}) {
  const members: MeetingMember[] = team ?? MEETING_TEAM.map((member) => ({ ...member, portrait: PORTRAITS[member.key] }));
  const [now, setNow] = useState(() => Date.now());
  const [typed, setTyped] = useState("");
  const body = useRef<HTMLDivElement>(null);
  // Everyone fits on the stage (owner, 2026-12-20): the tiles are sized to the space, pictures whole.
  const stage = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<number | null>(null);
  useEffect(() => {
    const box = stage.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const measure = () => setSide(fitTiles(members.length, box.clientWidth, box.clientHeight));
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(box);
    return () => watcher.disconnect();
  }, [members.length, session.minimized]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // Live cards: a meeting with today's real updates follows along from the start (nothing is said or posted).
  const [tab, setTab] = useState<PanelTab>(talk ? "live" : "transcript");
  const hasTalk = Boolean(talk);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { talk?.follow(); }, [hasTalk]);
  const feed = (talk?.feed ?? null) as MeetingFeedView | null;
  const seen = useRef(new Map<string, number>());
  const [speaker, setSpeaker] = useState<{ key: string; turn: number } | null>(null);
  const speakingNow = talk?.speaking ?? speaking;
  useEffect(() => {
    if (!speakingNow) return;
    const key = meetingAgentKey(speakingNow);
    setSpeaker((last) => (last?.key === key ? last : { key, turn: (last?.turn ?? 0) + 1 }));
  }, [speakingNow]);
  useEffect(() => { if (body.current) body.current.scrollTop = body.current.scrollHeight; }, [session.lines, session.captions, session.minimized, tab]);

  if (session.minimized) {
    return (
      <div className="bb-callmini" role="region" aria-label="Morning meeting minimized">
        <span>● &nbsp; Board call</span>
        <button type="button" onClick={() => onChange({ ...session, minimized: false })}>Return to call</button>
        <button type="button" className="bb-endmini" onClick={onEnd}>End</button>
      </div>
    );
  }

  const say = (event: FormEvent) => {
    event.preventDefault();
    if (talk) void talk.ask(typed);
    else onChange({ ...session, lines: askTheTeam(session.lines, typed) });
    setTyped("");
  };
  const micLabel = talk ? (talk.status === "on" ? "Mic on" : talk.status === "connecting" ? "Connecting…" : "Mic off") : session.muted ? "Mic off" : "Mic on";

  return (
    <section className="bb-callview" aria-label="Board call">
      <div className="bb-calltop">
        <div className="bb-calllabel">
          <h1>Morning meeting</h1>
          <div>{meetingLabel(session.start)}</div>
        </div>
        <button type="button" onClick={() => { window.location.href = COMMAND_CHAT_HREF; }}>▢ &nbsp; Go to thread</button>
        <button type="button" onClick={() => onChange({ ...session, minimized: true })}>▣ &nbsp; Minimize</button>
        <button type="button" className="bb-endcall" onClick={onEnd}>☎ &nbsp; End</button>
      </div>
      <div className="bb-calllayout">
        <div className="bb-callstage">
          <div className="bb-calltiles" ref={stage}>
            {members.map((member) => (
              <div key={member.key} className="bb-calltile" style={side ? { width: side } : undefined}>
                {member.portrait ? <img src={member.portrait} alt={member.name} /> : null}
                <div className="bb-calltilefoot">
                  <div><strong>{member.name}</strong><small>{member.role}</small></div>
                  <div className="bb-calltileside">
                    {/* Speaking: a moving voice wave (owner, 2026-12-20), beside the name so it never covers the picture. */}
                    {speakingNow === member.key
                      ? <span className="bb-callstatus bb-callspeaking" role="status" aria-label="Speaking" title="Speaking">
                          <span className="bb-vwave">{SPEAKING_WAVE.map((height, index) => <i key={index} style={{ ["--h" as string]: `${height}px`, ["--d" as string]: `${index * 0.09}s` }} />)}</span>
                        </span>
                      : <span className="bb-callstatus">Standing by</span>}
                    <span className="bb-callwave">·······</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="bb-callbottom">
            <strong>You</strong>
            <span className="bb-callwave">····················</span>
            <span className="bb-calltimer">{callClock(session.start, now)}</span>
            <button type="button" aria-pressed={talk ? talk.status === "off" : session.muted}
              onClick={() => (talk ? talk.toggleMic() : onChange({ ...session, muted: !session.muted }))}>
              ♩ &nbsp; {micLabel}
            </button>
          </div>
        </div>
        <div className="bb-transcript">
          <div className="bb-transcripthead">
            <div className="bb-meettabs" role="tablist" aria-label="Meeting panel">
              <button type="button" role="tab" aria-selected={tab === "live"} className={tab === "live" ? "on" : ""} onClick={() => setTab("live")}>Live</button>
              <button type="button" role="tab" aria-selected={tab === "transcript"} className={tab === "transcript" ? "on" : ""} onClick={() => setTab("transcript")}>Transcript</button>
              <button type="button" role="tab" aria-selected={tab === "done"} className={tab === "done" ? "on" : ""} onClick={() => setTab("done")}>
                Done{feed?.done.length ? <span className="bb-meetcount">{feed.done.length}</span> : null}
              </button>
            </div>
            <button type="button" className="bb-captiontoggle" onClick={() => onChange({ ...session, captions: !session.captions })}>
              ▤ &nbsp; Captions {session.captions ? "on" : "off"}
            </button>
          </div>
          {tab === "transcript" ? (
            <div className="bb-transcriptbody" ref={body}>
              {session.captions
                ? session.lines.map((line, index) => <div key={index} className="bb-transcriptline"><strong>{line.who}</strong><span>{line.text}</span></div>)
                : <p className="bb-muted">Captions are off.</p>}
              {session.captions && talk?.asking ? <div className="bb-transcriptline bb-muted"><span>Checking…</span></div> : null}
            </div>
          ) : tab === "live" ? (
            <LivePanel feed={feed} speaker={speaker} seen={seen.current} members={members} now={now} talk={talk ?? null} />
          ) : (
            <DonePanel feed={feed} members={members} now={now} />
          )}
          <form className="bb-callprompt" onSubmit={say}>
            <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Ask the team…" aria-label={talk ? "Message the team" : "Simulated call message"} />
            <button type="submit" aria-label="Send">↑</button>
          </form>
        </div>
      </div>
    </section>
  );
}

const portraitOf = (members: MeetingMember[], teammateKey: string) => members.find((member) => meetingAgentKey(member.key) === teammateKey)?.portrait ?? null;

function LivePanel({ feed, speaker, seen, members, now, talk }: {
  feed: MeetingFeedView | null; speaker: { key: string; turn: number } | null; seen: Map<string, number>; members: MeetingMember[]; now: number; talk: MeetingTalk | null;
}) {
  if (!talk) return <div className="bb-meetfeed"><p className="bb-muted">Cards show up here in a meeting with today's updates.</p></div>;
  const cards = liveCards(feed, speaker, seen, now);
  const offers = Object.entries(feed?.offers ?? {}).sort(([a], [b]) => Number(b === speaker?.key) - Number(a === speaker?.key));
  const nameOf = (key: string) => members.find((member) => meetingAgentKey(member.key) === key)?.name ?? null;
  return (
    <div className="bb-meetfeed" aria-live="polite">
      {offers.map(([key, offer]) => {
        const name = nameOf(key);
        if (!name) return null;
        return (
          <div key={`offer:${key}`} className="bb-meetoffer">
            <MeetFrom name={name} portrait={portraitOf(members, key)} when="offered" />
            <p>{offer.question}</p>
            {offer.steps.length ? <ul>{offer.steps.map((step, index) => <li key={index}>{step}</li>)}</ul> : null}
            <div className="bb-meetacts">
              <button type="button" className="bb-meetbtn primary" disabled={talk.asking} onClick={() => void talk.ask(yesText(name))}>Yes, do it</button>
            </div>
          </div>
        );
      })}
      {cards.map(({ card, current }) => <LiveCard key={card.id} card={card} current={current} members={members} now={now} />)}
      {talk.asking ? <p className="bb-muted bb-meetlooking">Looking it up…</p> : null}
      {!cards.length && !offers.length && !talk.asking
        ? <p className="bb-muted">When someone talks about a customer, a cleaning or a lead, it shows up here.</p> : null}
    </div>
  );
}

function MeetFrom({ name, portrait, when, tag }: { name: string; portrait: string | null; when: string; tag?: ReturnType<typeof tagView> }) {
  return (
    <div className="bb-meetfrom">
      {portrait ? <img src={portrait} alt="" /> : null}
      <span><strong>{name}</strong> · {when}</span>
      {tag ? <span className={`bb-meetpill ${tag.tone}`}>{tag.label}</span> : null}
    </div>
  );
}

function LiveCard({ card, current, members, now }: { card: MeetingCardView; current: boolean; members: MeetingMember[]; now: number }) {
  const single = card.items.length === 1 ? card.items[0] : null;
  const tag = tagView(card.tag);
  const when = current ? "talking about this" : ago(card.at, now);
  return (
    <article className={`bb-meetcard${current ? " focus" : ""}`}>
      <MeetFrom name={card.teammate} portrait={portraitOf(members, card.teammateKey)} when={when} tag={tag} />
      {single ? <SingleItem item={single} title={card.title} why={card.why} now={now} /> : (
        <>
          <h3>{card.title || `${card.items.length} ${card.items.every((item) => item.kind === "lead") ? "leads" : "records"}`}</h3>
          {card.why ? <div className="bb-meetsub">{card.why}</div> : null}
          <div className="bb-meetrows">
            {card.items.map((item) => <ItemRow key={item.kind === "cleaning" ? `c${item.jobId}` : `${item.kind}${item.phone}`} item={item} now={now} />)}
          </div>
        </>
      )}
    </article>
  );
}

function SingleItem({ item, title, why, now }: { item: CardItemView; title: string | null; why: string | null; now: number }) {
  const cleaning: CleaningCardItem | null = item.kind === "cleaning" ? item : item.kind === "customer" ? item.next : null;
  const phone = item.kind === "cleaning" ? item.phone : item.phone;
  const note = why || title || item.note;
  if (item.kind === "lead") {
    return (
      <>
        <h3>{item.name}</h3>
        <div className="bb-meetsub">{itemLine(item, now) || "Lead"}</div>
        {note ? <div className="bb-meetsub">{note}</div> : null}
        {item.last ? <div className="bb-meetquote">{item.last.fromCustomer ? "They wrote" : "Last text from us"}: “{item.last.text}”</div> : null}
        <div className="bb-meetacts">
          <button type="button" className="bb-meetbtn primary" onClick={() => openTab(customerHref(phone))}>Open lead</button>
          <button type="button" className="bb-meetbtn" onClick={() => openTab(textsHref(phone))}>Text</button>
        </div>
      </>
    );
  }
  return (
    <>
      <h3>{itemName(item)}</h3>
      {note ? <div className="bb-meetsub">{note}</div> : null}
      {cleaning ? (
        <div className="bb-meetfacts">
          <div><small>{item.kind === "customer" ? "Next cleaning" : "Cleaning"}</small><b>{whenLine(cleaning, now)}</b></div>
          <div><small>Team</small><b className={cleaning.team ? "" : "warn"}>{cleaning.team || "No team yet"}</b></div>
          {cleaning.service ? <div><small>Service</small><b>{cleaning.service}</b></div> : null}
          {money(cleaning.priceCents) ? <div><small>Price</small><b>{money(cleaning.priceCents)}</b></div> : null}
        </div>
      ) : <div className="bb-meetsub">No upcoming cleaning.</div>}
      <div className="bb-meetacts">
        {cleaning && bookingHref(cleaning) ? <button type="button" className="bb-meetbtn primary" onClick={() => openTab(bookingHref(cleaning))}>Open booking</button> : null}
        {cleaning && bookingHref(cleaning) ? <button type="button" className="bb-meetbtn" onClick={() => openTab(bookingHref(cleaning, "overview"))}>{cleaning.team ? "Change team" : "Assign team"}</button> : null}
        {phone ? <button type="button" className="bb-meetbtn" onClick={() => openTab(textsHref(phone))}>Open texts</button> : null}
        {cleaning && bookingHref(cleaning) ? <button type="button" className="bb-meetbtn" onClick={() => openTab(bookingHref(cleaning, "payments"))}>Charge…</button> : null}
      </div>
    </>
  );
}

function ItemRow({ item, now }: { item: CardItemView; now: number }) {
  const cleaning = item.kind === "cleaning" ? item : item.kind === "customer" ? item.next : null;
  const open = item.kind === "lead" ? customerHref(item.phone) : bookingHref(cleaning) ?? customerHref(item.phone);
  return (
    <div className="bb-meetrow">
      <span className="bb-meetini">{initials(itemName(item))}</span>
      <span className="bb-meetrowtext"><b>{itemName(item)}</b><small>{itemLine(item, now)}</small></span>
      {item.kind === "cleaning" && !item.team && bookingHref(item)
        ? <button type="button" className="bb-meetbtn primary" onClick={() => openTab(bookingHref(item))}>Assign team</button> : null}
      {item.kind === "lead" ? <button type="button" className="bb-meetbtn" onClick={() => openTab(textsHref(item.phone))}>Text</button> : null}
      {open ? <button type="button" className="bb-meetbtn" onClick={() => openTab(open)}>Open</button> : null}
    </div>
  );
}

function DonePanel({ feed, members, now }: { feed: MeetingFeedView | null; members: MeetingMember[]; now: number }) {
  const done = feed?.done ?? [];
  return (
    <div className="bb-meetfeed">
      {done.length ? done.map((item) => (
        <div key={item.id} className="bb-meetdone">
          {portraitOf(members, item.teammateKey) ? <img src={portraitOf(members, item.teammateKey)!} alt="" /> : null}
          <span><strong>{item.teammate}</strong> {item.text}</span>
          <small>{ago(item.at, now)}</small>
        </div>
      )) : <p className="bb-muted">What the team does during the meeting shows up here.</p>}
    </div>
  );
}
