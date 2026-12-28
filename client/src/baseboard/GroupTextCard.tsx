/**
 * A group text card under an AI teammate's message (owner-approved 2026-12-23, server/groupTexts.ts). A group text the
 * person in the chat asked for starts sending by itself once the reply is posted (owner, 2026-12-28); one a teammate
 * drafted on their own waits here for Send. The card shows who got it and their answers (Yes / No / Other), with Stop,
 * Retry and Remind (and Resume when a send was interrupted for a long time).
 * The look is the owner-approved demo of 2026-12-28 ("Build this design"): a progress ring, number tiles that filter the
 * list, one text bubble with language tabs, rows on one grid, the first 8 people of a long list with "Show all", and a
 * Minimize that folds a finished card into one line. Motion is off for people who ask their device for less motion.
 * The group text's id is in the message's metadata (groupText.id).
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { trpc } from "@/lib/trpc";
import "./group-text-card.css";

/** The group text on a message, or null (every other message). */
export function groupTextIdFromMetadata(metadata: string | null | undefined): number | null {
  if (!metadata) return null;
  try {
    const id = (JSON.parse(metadata) as { groupText?: { id?: unknown } }).groupText?.id;
    return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
  } catch { return null; }
}

type Filter = "all" | "yes" | "no" | "other" | "none" | "notSent" | "uncertain";
type Person = { id: number; name: string; language: string; included: boolean; note: string | null; status: string; error: string | null;
  sentAtMs: number | null; reply: { kind: "yes" | "no" | "other"; text: string; at: number } | null; reminder: string | null };

const clock = (ms: number | null) => ms ? new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) : "";
const spanish = (language: string) => language.toLowerCase().startsWith("es");
/** Someone texted one by one before the card (on it unticked, already sent). */
export const alreadyTexted = (person: Pick<Person, "included" | "status">) => !person.included && person.status === "sent";
/** A long list shows this many people until "Show all" is pressed. */
export const FIRST_PEOPLE_SHOWN = 8;
const AVATAR_COLORS = ["#2E5E8C", "#8A4FB8", "#B4541A", "#1F7A6B", "#7A6A1F", "#A23B62", "#3D6B2F", "#5A6470"];
export function initialsOf(name: string): string {
  const words = name.replace(/^\s*team\s+/i, "").trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words.length > 1 ? words[words.length - 1]![0] : words[0]?.[1] ?? "")).toUpperCase();
}
export function avatarColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]!;
}
const firstName = (name: string) => name.replace(/^\s*team\s+/i, "").trim().split(/\s+/)[0] || name;

/** The right-hand label for one person. */
export function personStatus(person: Person, draft: boolean): { className: string; text: string } {
  // Texted one by one just before the card was drafted (owner-approved 2026-12-23): already sent; the card never texts them.
  if (alreadyTexted(person)) return person.reply ? { className: person.reply.kind, text: person.reply.kind === "yes" ? "Yes" : person.reply.kind === "no" ? "No" : "Answered" }
    : { className: "sent", text: "Already texted ✓" };
  if (draft) return person.included ? { className: "wait", text: "Will get it" } : { className: "off", text: "Left out" };
  if (person.reply) return { className: person.reply.kind, text: person.reply.kind === "yes" ? "Yes" : person.reply.kind === "no" ? "No" : "Answered" };
  switch (person.status) {
    case "waiting": return { className: "wait", text: "Waiting to send" };
    case "sending": return { className: "sending", text: "Sending…" };
    case "sent": return { className: "sent", text: person.reminder === "sent" ? "Reminded · no answer yet" : "Sent · no answer yet" };
    case "failed": return { className: "fail", text: "Not sent" };
    case "unsure": return { className: "fail", text: "Delivery uncertain" };
    default: return { className: "off", text: "Not sent" };
  }
}

/** The people a filter shows. */
export function filterPeople(people: Person[], filter: Filter): Person[] {
  return people.filter((person) => {
    if (filter === "all") return true;
    if (filter === "none") return person.status === "sent" && !person.reply;
    if (filter === "notSent") return person.status === "failed";
    if (filter === "uncertain") return person.status === "unsure";
    return person.reply?.kind === filter;
  });
}

/** The text with {name} shown as a highlighted first name, as one person would get it. */
function MessageText({ text, name }: { text: string; name: string }) {
  const parts = text.split(/\{\s*name\s*\}/i);
  return <>{parts.map((part, index) => <span key={index}>{part}{index < parts.length - 1 && <b className="bb-gt-namechip">{name}</b>}</span>)}</>;
}

const Check = () => <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path className="bb-gt-draw" d="M4 12.5 9.5 18 20 6" /></svg>;
const Cross = () => <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>;
const Bubble = () => <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>;
const Spinner = () => <svg aria-hidden="true" className="bb-gt-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-9-9" /></svg>;
const Plane = ({ size = 16 }: { size?: number }) => <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 2 11 13" /><path d="M22 2 15 22 11 13 2 9z" /></svg>;
const Lock = () => <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>;
const STATUS_ICON: Record<string, () => ReactElement> = { sending: Spinner, sent: Check, yes: Check, no: Cross, other: Bubble };
const BURST = ["#1E7A4F", "#2E5E8C", "#C2571A", "#B8860B", "#8A4FB8", "#1E7A4F", "#2E5E8C", "#C2571A", "#B8860B", "#1F7A6B"];

export function GroupTextCard({ id }: { id: number }) {
  const utils = trpc.useUtils();
  const view = trpc.groupText.get.useQuery({ id }, {
    // Every 2 seconds while sending, every 15 while answers come in.
    refetchInterval: (query) => {
      const data = query.state.data as { status?: string; finishedAtMs?: number | null } | null | undefined;
      if (!data) return false;
      if (data.status === "sending" || data.status === "paused") return 2_000;
      if (data.status === "sent" && data.finishedAtMs && Date.now() - data.finishedAtMs < 48 * 3600_000) return 15_000;
      return false;
    },
  });
  const refresh = () => utils.groupText.get.invalidate({ id });
  const [error, setError] = useState<string | null>(null);
  const handle = { onSuccess: (result: { ok: boolean; reason?: string }) => { setError(result.ok ? null : result.reason ?? "That didn't work."); void refresh(); },
    onError: () => setError("That didn't work. Try again.") };
  const send = trpc.groupText.send.useMutation(handle);
  const stop = trpc.groupText.stop.useMutation(handle);
  const cancel = trpc.groupText.cancel.useMutation(handle);
  const retry = trpc.groupText.retry.useMutation(handle);
  const remind = trpc.groupText.remind.useMutation(handle);
  const resume = trpc.groupText.resume.useMutation(handle);
  // A "Delivery uncertain" person is retried only after this in-card warning is confirmed.
  const [confirmRetry, setConfirmRetry] = useState<number | null>(null);
  const include = trpc.groupText.setIncluded.useMutation(handle);
  const edit = trpc.groupText.edit.useMutation(handle);
  const [editing, setEditing] = useState<{ en: string; es: string } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [lang, setLang] = useState<"en" | "es">("en");
  const [expanded, setExpanded] = useState(false);
  const [folded, setFolded] = useState<boolean | null>(null);
  const [plane, setPlane] = useState(false);
  const [burst, setBurst] = useState(false);
  const busy = send.isPending || stop.isPending || cancel.isPending || retry.isPending || remind.isPending || resume.isPending || edit.isPending;
  const data = view.data;
  const people = (data?.people ?? []) as Person[];
  const shown = useMemo(() => filterPeople(people, filter), [people, filter]);
  const everyone = Boolean(data && data.status === "sent" && data.counts.noAnswer === 0 && data.counts.sent > 0);
  const status = data?.status;

  // A finished card opens folded (one line); one that finishes while it's on screen celebrates and stays open.
  const seen = useRef<{ status?: string; everyone?: boolean } | null>(null);
  useEffect(() => {
    if (!data) return;
    const before = seen.current;
    seen.current = { status, everyone };
    if (!before) {
      setFolded(everyone || status === "stopped" || status === "cancelled");
      if (status === "sending" && data.sendStartedAtMs && Date.now() - data.sendStartedAtMs < 5_000) setPlane(true);
      return;
    }
    if (before.status === "draft" && status === "sending") setPlane(true);
    if (!before.everyone && everyone) setBurst(true);
  }, [data, status, everyone]);
  useEffect(() => { if (!plane) return; const timer = setTimeout(() => setPlane(false), 1200); return () => clearTimeout(timer); }, [plane]);
  useEffect(() => { if (!burst) return; const timer = setTimeout(() => setBurst(false), 1300); return () => clearTimeout(timer); }, [burst]);

  if (view.isLoading) return <div className="bb-group-text"><div className="bb-gt-head is-plain"><span className="bb-gt-title">Group text</span><span className="bb-gt-sub">Loading…</span></div></div>;
  if (!data) return <div className="bb-group-text"><div className="bb-gt-head is-plain"><span className="bb-gt-title">This group text isn't available.</span></div></div>;

  const c = data.counts;
  const draft = data.status === "draft";
  const english = people.filter((person) => (person.included || alreadyTexted(person)) && !spanish(person.language));
  const spanishPeople = people.filter((person) => (person.included || alreadyTexted(person)) && spanish(person.language));
  const done = people.filter((person) => person.included && ["sent", "failed", "unsure"].includes(person.status)).length;
  const textedBefore = people.filter(alreadyTexted).length;
  const remindable = people.filter((person) => person.included && person.status === "sent" && !person.reply && person.reminder === null).length;
  const total = draft ? c.ticked : c.people - (people.filter((person) => !person.included).length);
  const everybody = draft ? c.ticked + textedBefore : c.people - c.skipped;
  const pill = draft ? { className: "draft", text: "Draft" } : data.status === "sending" ? { className: "live", text: `Sending ${Math.min(done, total)} of ${total}` }
    : data.status === "sent" ? { className: everyone ? "done" : "live", text: everyone ? "Everyone answered" : "Sent · collecting answers" }
    : data.status === "paused" ? { className: "stopped", text: "Paused · interrupted" }
    : data.status === "stopped" ? { className: "stopped", text: "Stopped" } : { className: "draft", text: "Cancelled" };
  const sub = draft ? `${c.ticked} ${c.ticked === 1 ? "person" : "people"} · not sent yet${textedBefore ? ` · ${textedBefore} already texted` : ""}`
    : data.status === "cancelled" ? "Nothing was sent" : `Sent by ${data.sentBy ?? "someone"} at ${clock(data.sendStartedAtMs)} · ${c.sent} of ${everybody} delivered`;
  const answered = c.yes + c.no + c.other;
  const live = data.status === "sending" || (data.status === "sent" && !everyone);
  const isFolded = Boolean(folded) && !draft && data.status !== "sending" && data.status !== "paused";

  // The ring: delivered (light), then yes, no and other answers, out of everyone on the card.
  const R = 30, C = 2 * Math.PI * R;
  const seg = (n: number) => (everybody ? (Math.min(n, everybody) / everybody) * C : 0);
  const ringBig = draft ? String(c.ticked) : data.status === "sending" ? `${c.sent}/${everybody}` : `${answered}/${everybody}`;
  const ringSmall = draft ? "to send" : data.status === "sending" ? "sent" : "answered";
  const pct = (n: number) => `${everybody ? Math.round((n / everybody) * 100) : 0}%`;

  const showEs = lang === "es" && Boolean(data.textEs);
  const sample = firstName((showEs ? spanishPeople[0] : english[0])?.name ?? (showEs ? "Luis" : "Dana"));
  const tiles: Array<[Filter, number, string]> = [["yes", c.yes, "Yes"], ["no", c.no, "No"], ["other", c.other, "Other answer"],
    draft ? ["all", c.ticked, "To send"] : ["none", c.noAnswer, "No answer yet"],
    ...(c.failed ? [["notSent", c.failed, "Not sent"] as [Filter, number, string]] : []), ...(c.unsure ? [["uncertain", c.unsure, "Delivery uncertain"] as [Filter, number, string]] : [])];
  const long = people.length > FIRST_PEOPLE_SHOWN + 2;
  const capped = long && filter === "all" && !expanded;
  const rows = capped ? shown.slice(0, FIRST_PEOPLE_SHOWN) : shown;
  const stack = people.filter((person) => person.included || alreadyTexted(person)).slice(0, 5);
  const more = everybody - stack.length;

  return <div className={`bb-group-text is-${data.status}`} aria-label={`Group text: ${data.title}`}>
    <div className="bb-gt-head">
      <div className="bb-gt-ring">
        <svg width="72" height="72" viewBox="0 0 72 72" role="img" aria-label={draft ? `${c.ticked} to send` : `${c.sent} of ${everybody} delivered, ${answered} answered`}>
          <circle cx="36" cy="36" r={R} className="bb-gt-ring-track" />
          <circle cx="36" cy="36" r={R} className="bb-gt-ring-seg is-sent" style={{ strokeDasharray: `${seg(c.sent)} ${C}` }} />
          <circle cx="36" cy="36" r={R} className="bb-gt-ring-seg is-yes" style={{ strokeDasharray: `${seg(c.yes)} ${C}` }} />
          <circle cx="36" cy="36" r={R} className="bb-gt-ring-seg is-no" style={{ strokeDasharray: `${seg(c.no)} ${C}`, strokeDashoffset: -seg(c.yes) }} />
          <circle cx="36" cy="36" r={R} className="bb-gt-ring-seg is-other" style={{ strokeDasharray: `${seg(c.other)} ${C}`, strokeDashoffset: -seg(c.yes + c.no) }} />
        </svg>
        <span className="bb-gt-ring-text"><b>{ringBig}</b><small>{ringSmall}</small></span>
        {burst && BURST.map((color, index) => {
          const angle = (index / BURST.length) * Math.PI * 2;
          return <i key={index} aria-hidden="true" className="bb-gt-burst" style={{ background: color, ["--dx" as string]: `${Math.round(Math.cos(angle) * 52)}px`, ["--dy" as string]: `${Math.round(Math.sin(angle) * 52)}px` }} />;
        })}
      </div>
      <div className="bb-gt-headtext">
        <div className="bb-gt-headrow">
          <span className={`bb-gt-pill is-${pill.className}`}>{live && <i className="bb-gt-dot" aria-hidden="true" />}{pill.text}</span>
          <span className="bb-gt-kind">Group text</span>
        </div>
        <span className="bb-gt-title">{data.title}</span>
        <span className="bb-gt-sub">{sub}</span>
      </div>
      <div className="bb-gt-stack" aria-hidden="true">
        {stack.map((person) => <span key={person.id} className={`bb-gt-face${person.reply ? ` is-${person.reply.kind}` : ""}`} style={person.reply ? undefined : { background: avatarColor(person.name) }}>{initialsOf(person.name)}</span>)}
        {more > 0 && <span className="bb-gt-face is-more">+{more}</span>}
      </div>
      {plane && <span className="bb-gt-plane" aria-hidden="true"><Plane size={24} /></span>}
    </div>
    {data.status === "sending" && <div className="bb-gt-progress" aria-hidden="true"><i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} /></div>}

    {isFolded ? <div className="bb-gt-folded">
      <div className="bb-gt-bar" aria-hidden="true"><i className="is-yes" style={{ width: pct(c.yes) }} /><i className="is-no" style={{ width: pct(c.no) }} /><i className="is-other" style={{ width: pct(c.other) }} /></div>
      <span>{data.status === "cancelled" ? "Nothing was sent" : `${c.yes} yes · ${c.no} no · ${c.other} other · ${c.noAnswer} no answer yet`}</span>
    </div> : <>
      <div className="bb-gt-msg">
        <div className="bb-gt-msgmain">
          <div className="bb-gt-msghead">
            <span className="bb-gt-label">The message</span>
            {data.textEs && !editing && <div className="bb-gt-tabs" role="group" aria-label="Language">
              <button type="button" className={lang === "en" ? "is-on" : ""} aria-pressed={lang === "en"} onClick={() => setLang("en")}>English · {english.length}</button>
              <button type="button" className={lang === "es" ? "is-on" : ""} aria-pressed={lang === "es"} onClick={() => setLang("es")}>Spanish · {spanishPeople.length}</button>
            </div>}
          </div>
          {editing ? <div className="bb-gt-edit">
            <label>English<textarea value={editing.en} maxLength={1600} onChange={(event) => setEditing({ ...editing, en: event.target.value })} /></label>
            <label>Spanish<textarea value={editing.es} maxLength={1600} onChange={(event) => setEditing({ ...editing, es: event.target.value })} /></label>
            <div className="bb-gt-edit-buttons">
              <button type="button" className="bb-gt-btn is-primary" disabled={busy || !editing.en.trim()} onClick={() => edit.mutate({ id, textEn: editing.en, textEs: editing.es.trim() ? editing.es : null },
                { onSuccess: (result) => { handle.onSuccess(result); if (result.ok) setEditing(null); }, onError: handle.onError })}>Save</button>
              <button type="button" className="bb-gt-btn" onClick={() => setEditing(null)}>Cancel</button>
            </div>
          </div> : <>
            <div className="bb-gt-bubble" key={showEs ? "es" : "en"}><MessageText text={showEs ? data.textEs! : data.textEn} name={sample} /></div>
            <span className="bb-gt-hint">Each person sees their own first name{data.textEs ? ", in their language" : ""}.</span>
          </>}
        </div>
        <div className="bb-gt-tiles" role="group" aria-label="Show">
          {tiles.map(([key, count, label]) => <button type="button" key={key} disabled={draft} aria-pressed={!draft && filter === key}
            className={`bb-gt-tile is-${key}${!draft && filter === key && key !== "all" ? " is-on" : ""}`}
            onClick={() => { setFilter(filter === key ? "all" : key); setExpanded(false); }}><b>{count}</b><span>{label}</span></button>)}
        </div>
      </div>

      <div className="bb-gt-people">
        <div className="bb-gt-peoplehead">
          <span className="bb-gt-label">{draft ? "Who gets it" : answered ? "Answers" : "People"}</span>
          <span className="bb-gt-showing">{filter !== "all" ? `${shown.length} shown` : capped ? `Showing ${rows.length} of ${people.length}` : long ? `All ${people.length}` : ""}</span>
          {filter !== "all" && <button type="button" className="bb-gt-link" onClick={() => setFilter("all")}>Show everyone</button>}
        </div>
        <ul className={`bb-gt-rows${long && !capped ? " is-scroll" : ""}`}>
          {rows.map((person) => {
            const label = personStatus(person, draft);
            const Icon = STATUS_ICON[label.className];
            return <li key={person.id} className={`bb-gt-row${draft && !person.included && !alreadyTexted(person) ? " is-off" : ""}`}>
              <span className="bb-gt-cell">{draft && !alreadyTexted(person) && <input type="checkbox" className="bb-gt-check" checked={person.included} disabled={include.isPending} aria-label={`Send to ${person.name}`}
                onChange={(event) => include.mutate({ id, recipientId: person.id, included: event.target.checked }, handle)} />}</span>
              <span className="bb-gt-avatar" aria-hidden="true" style={{ background: avatarColor(person.name) }}>{initialsOf(person.name)}</span>
              <span className="bb-gt-who">
                <span className="bb-gt-nameline"><span className="bb-gt-name">{person.name}</span>{person.note && <span className="bb-gt-note">{person.note}</span>}</span>
                {person.reply && <span className="bb-gt-reply" key={person.reply.at}>“{person.reply.text}”</span>}
                {!person.reply && person.error && ["failed", "unsure"].includes(person.status) && <span className="bb-gt-error">{person.error}</span>}
              </span>
              <span className="bb-gt-tag">{spanish(person.language) ? "ES" : "EN"}</span>
              <span className="bb-gt-right">
                <span key={label.text} className={`bb-gt-status is-${label.className}`}>{Icon && <Icon />}{label.text}</span>
                {!draft && ["failed", "unsure"].includes(person.status) && !["cancelled", "paused"].includes(data.status) && confirmRetry !== person.id &&
                  <button type="button" className="bb-gt-link" disabled={busy} onClick={() => person.status === "unsure" ? setConfirmRetry(person.id)
                    : retry.mutate({ id, recipientIds: [person.id] }, handle)}>Retry</button>}
              </span>
              {confirmRetry === person.id && person.status === "unsure" && <div className="bb-gt-confirm" role="alert">
                <span>⚠️ The first text to {person.name} may already have arrived. Retrying could text them twice.</span>
                <button type="button" className="bb-gt-btn is-primary" disabled={busy}
                  onClick={() => { setConfirmRetry(null); retry.mutate({ id, recipientIds: [person.id], confirmUncertain: true }, handle); }}>Send again anyway</button>
                <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => setConfirmRetry(null)}>Don't send</button>
              </div>}
            </li>;
          })}
          {!rows.length && <li className="bb-gt-empty">Nobody here.</li>}
        </ul>
        {long && filter === "all" && <button type="button" className="bb-gt-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show fewer" : `Show all ${people.length} people`}</button>}
        {data.notReachable.length > 0 && <p className="bb-gt-unreachable">Can't be texted: {data.notReachable.join(", ")}</p>}
      </div>
    </>}

    <div className="bb-gt-foot">
      {draft && <>
        <button type="button" className="bb-gt-btn is-primary" disabled={busy || !c.ticked} onClick={() => { setPlane(true); send.mutate({ id }, handle); }}><Plane />{send.isPending ? "Starting…" : `Send to ${c.ticked} ${c.ticked === 1 ? "person" : "people"}`}</button>
        <button type="button" className="bb-gt-btn" disabled={busy || Boolean(editing)} onClick={() => setEditing({ en: data.textEn, es: data.textEs ?? "" })}>Edit message</button>
        <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => cancel.mutate({ id }, handle)}>Cancel</button>
        <span className="bb-gt-safe"><Lock />Each person gets it once</span>
      </>}
      {data.status === "sending" && <>
        <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => stop.mutate({ id }, handle)}>Stop</button>
        <span className="bb-gt-safe"><Lock />One text a second · nobody gets it twice</span>
      </>}
      {data.status === "sent" && <>
        {data.canRemind && <button type="button" className="bb-gt-btn is-primary" disabled={busy} onClick={() => remind.mutate({ id }, handle)}>{`Remind the ${remindable} who haven't answered`}</button>}
        {c.failed > 0 && <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => retry.mutate({ id }, handle)}>{`Retry the ${c.failed} not sent`}</button>}
        <button type="button" className="bb-gt-btn" onClick={() => setFolded(!isFolded)}>{isFolded ? "Open" : "Minimize"}</button>
        <span className="bb-gt-safe"><Lock />Sent once{data.finishedAtMs ? ` · finished at ${clock(data.finishedAtMs)}` : ""}{c.reminded ? ` · ${c.reminded} reminded` : ""}</span>
      </>}
      {data.status === "paused" && <>
        <button type="button" className="bb-gt-btn is-primary" disabled={busy || !c.waiting} onClick={() => resume.mutate({ id }, handle)}>{`Resume sending to ${c.waiting} ${c.waiting === 1 ? "person" : "people"}`}</button>
        <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => stop.mutate({ id }, handle)}>Stop</button>
        <span className="bb-gt-safe">This send was interrupted. Nothing more goes out until someone presses Resume.{c.sent ? ` ${c.sent} already got it and won't get it again.` : ""}</span>
      </>}
      {(data.status === "stopped" || data.status === "cancelled") && <>
        <button type="button" className="bb-gt-btn" onClick={() => setFolded(!isFolded)}>{isFolded ? "Open" : "Minimize"}</button>
        <span className="bb-gt-safe">{data.status === "stopped" ? `Stopped. ${c.sent} got it; the rest weren't sent.` : "Cancelled. Nothing was sent."}</span>
      </>}
    </div>
    {error && <p className="bb-gt-alert" role="alert">{error}</p>}
  </div>;
}
