// Morning meeting screen (owner, 2026-12-18), copied from the Baseboard v33.2 prototype's board call.
// The sample meeting is simulated, like the prototype: sample lines only, no microphone, no server calls, nothing saved.
// With today's real updates (owner-approved 2026-12-20, ./useMeetingTalk): Mic starts a live voice call with the team and
// "Ask the team…" asks them in writing; they answer on their boards as in chat.
// "Go to thread" opens Command chat (the prototype opens the board's thread; LeadFlow keeps its threads there).
import { useEffect, useRef, useState, type FormEvent } from "react";
import { COMMAND_CHAT_HREF } from "./shellModel";
import { PORTRAITS } from "./homeBriefing";
import { MEETING_TEAM, askTheTeam, callClock, meetingLabel, openingLines, type MeetingLine } from "./morningMeeting";
import type { MeetingTalk } from "./useMeetingTalk";

export type MeetingSession = { start: number; lines: MeetingLine[]; muted: boolean; captions: boolean; minimized: boolean };
/** Morning update (2026-12-19): with real updates, the tiles are the teammates who reported and Home plays their clips. */
export type MeetingMember = { key: string; name: string; role: string; portrait: string | null };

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

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { if (body.current) body.current.scrollTop = body.current.scrollHeight; }, [session.lines, session.captions, session.minimized]);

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
  const speakingNow = talk?.speaking ?? speaking;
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
          <div className="bb-calltiles">
            {members.map((member) => (
              <div key={member.key} className="bb-calltile">
                {member.portrait ? <img src={member.portrait} alt={member.name} /> : null}
                <span className="bb-callstatus">{speakingNow === member.key ? "Speaking" : "Standing by"}</span>
                <div className="bb-calltilefoot">
                  <div><strong>{member.name}</strong><small>{member.role}</small></div>
                  <span className="bb-callwave">·······</span>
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
            Transcript
            <button type="button" className="bb-captiontoggle" onClick={() => onChange({ ...session, captions: !session.captions })}>
              ▤ &nbsp; Captions {session.captions ? "on" : "off"}
            </button>
          </div>
          <div className="bb-transcriptbody" ref={body}>
            {session.captions
              ? session.lines.map((line, index) => <div key={index} className="bb-transcriptline"><strong>{line.who}</strong><span>{line.text}</span></div>)
              : <p className="bb-muted">Captions are off.</p>}
            {session.captions && talk?.asking ? <div className="bb-transcriptline bb-muted"><span>Checking…</span></div> : null}
          </div>
          <form className="bb-callprompt" onSubmit={say}>
            <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Ask the team…" aria-label={talk ? "Message the team" : "Simulated call message"} />
            <button type="submit" aria-label="Send">↑</button>
          </form>
        </div>
      </div>
    </section>
  );
}
