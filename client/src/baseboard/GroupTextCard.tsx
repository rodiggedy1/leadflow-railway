/**
 * A group text card under an AI teammate's message (owner-approved 2026-12-23, server/groupTexts.ts; the approved demo):
 * the teammate drafts it, a person checks who gets it and presses Send, and the app sends it to each person once. The
 * card then shows who got it and their answers (Yes / No / Other), with Stop, Retry and Remind (and Resume when a send was
 * interrupted for a long time).
 * The group text's id is in the message's metadata (groupText.id).
 */
import { useMemo, useState } from "react";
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
  const busy = send.isPending || stop.isPending || cancel.isPending || retry.isPending || remind.isPending || resume.isPending || edit.isPending;
  const data = view.data;
  const people = (data?.people ?? []) as Person[];
  const shown = useMemo(() => people.filter((person) => {
    if (filter === "all") return true;
    if (filter === "none") return person.status === "sent" && !person.reply;
    if (filter === "notSent") return person.status === "failed";
    if (filter === "uncertain") return person.status === "unsure";
    return person.reply?.kind === filter;
  }), [people, filter]);
  if (view.isLoading) return <div className="bb-group-text"><div className="bb-gt-head"><span className="bb-gt-title">Group text</span><span className="bb-gt-sub">Loading…</span></div></div>;
  if (!data) return <div className="bb-group-text"><div className="bb-gt-head"><span className="bb-gt-title">This group text isn't available.</span></div></div>;

  const c = data.counts;
  const draft = data.status === "draft";
  const english = people.filter((person) => person.included && !spanish(person.language)).length;
  const spanishCount = people.filter((person) => person.included && spanish(person.language)).length;
  const done = people.filter((person) => person.included && ["sent", "failed", "unsure"].includes(person.status)).length;
  const textedBefore = people.filter(alreadyTexted).length;
  const remindable = people.filter((person) => person.included && person.status === "sent" && !person.reply && person.reminder === null).length;
  const total = draft ? c.ticked : c.people - (people.filter((person) => !person.included).length);
  const pill = draft ? { className: "draft", text: "Draft" } : data.status === "sending" ? { className: "live", text: `Sending ${Math.min(done, total)} of ${total}` }
    : data.status === "sent" ? { className: c.noAnswer === 0 && c.sent > 0 ? "done" : "live", text: c.noAnswer === 0 && c.sent > 0 ? "Everyone answered" : "Sent · collecting answers" }
    : data.status === "paused" ? { className: "stopped", text: "Paused · interrupted" }
    : data.status === "stopped" ? { className: "stopped", text: "Stopped" } : { className: "draft", text: "Cancelled" };
  const sub = draft ? `${c.ticked} ${c.ticked === 1 ? "person" : "people"} · not sent yet${textedBefore ? ` · ${textedBefore} already texted` : ""}`
    : data.status === "cancelled" ? "Nothing was sent" : `Sent by ${data.sentBy ?? "someone"} at ${clock(data.sendStartedAtMs)}`;
  const answered = c.yes + c.no + c.other;
  const pct = (n: number) => `${c.sent ? Math.round((n / c.sent) * 100) : 0}%`;

  return <div className="bb-group-text" aria-label={`Group text: ${data.title}`}>
    <div className="bb-gt-head">
      <span className={`bb-gt-pill is-${pill.className}`}>{pill.text}</span>
      <span className="bb-gt-title">Group text · {data.title}</span>
      <span className="bb-gt-sub">{sub}</span>
    </div>

    <div className="bb-gt-sec">
      <div className="bb-gt-label">Message (each person gets their first name and their language)</div>
      {editing ? <div className="bb-gt-edit">
        <label>English<textarea value={editing.en} maxLength={1600} onChange={(event) => setEditing({ ...editing, en: event.target.value })} /></label>
        <label>Spanish<textarea value={editing.es} maxLength={1600} onChange={(event) => setEditing({ ...editing, es: event.target.value })} /></label>
        <div className="bb-gt-edit-buttons">
          <button type="button" className="bb-gt-btn is-primary" disabled={busy || !editing.en.trim()} onClick={() => edit.mutate({ id, textEn: editing.en, textEs: editing.es.trim() ? editing.es : null },
            { onSuccess: (result) => { handle.onSuccess(result); if (result.ok) setEditing(null); }, onError: handle.onError })}>Save</button>
          <button type="button" className="bb-gt-btn" onClick={() => setEditing(null)}>Cancel</button>
        </div>
      </div> : <div className="bb-gt-bubbles">
        <div className="bb-gt-bubble"><span className="bb-gt-lang">English{draft ? ` · ${english} ${english === 1 ? "person" : "people"}` : ""}</span>{data.textEn}</div>
        {data.textEs && <div className="bb-gt-bubble"><span className="bb-gt-lang">Spanish{draft ? ` · ${spanishCount} ${spanishCount === 1 ? "person" : "people"}` : ""}</span>{data.textEs}</div>}
      </div>}
    </div>

    {!draft && data.status !== "cancelled" && <div className="bb-gt-sec">
      <div className="bb-gt-counts" role="group" aria-label="Show">
        {([["all", c.people - c.skipped, "Everyone"], ["yes", c.yes, "Yes"], ["no", c.no, "No"], ["other", c.other, "Other answer"], ["none", c.noAnswer, "No answer yet"],
          ...(c.failed ? [["notSent", c.failed, "Not sent"]] : []), ...(c.unsure ? [["uncertain", c.unsure, "Delivery uncertain"]] : [])] as Array<[Filter, number, string]>).map(([key, count, label]) =>
          <button type="button" key={key} className={`bb-gt-count is-${key}${filter === key ? " is-on" : ""}`} onClick={() => setFilter(key)}><b>{count}</b>{label}</button>)}
      </div>
      {c.sent > 0 && <div className="bb-gt-bar" aria-hidden="true"><i className="is-yes" style={{ width: pct(c.yes) }} /><i className="is-no" style={{ width: pct(c.no) }} /><i className="is-other" style={{ width: pct(c.other) }} /></div>}
    </div>}

    <div className="bb-gt-sec">
      <div className="bb-gt-label">{draft ? "Who gets it" : answered ? "Answers" : "People"}</div>
      <ul className="bb-gt-rows">
        {shown.map((person) => {
          const status = personStatus(person, draft);
          return <li key={person.id} className={`bb-gt-row${draft && !person.included && !alreadyTexted(person) ? " is-off" : ""}`}>
            {draft && !alreadyTexted(person) ? <input type="checkbox" className="bb-gt-check" checked={person.included} disabled={include.isPending} aria-label={`Send to ${person.name}`}
              onChange={(event) => include.mutate({ id, recipientId: person.id, included: event.target.checked }, handle)} /> : <span />}
            <span className="bb-gt-name">{person.name}
              {person.reply && <span className="bb-gt-reply">“{person.reply.text}”</span>}
              {!person.reply && person.error && ["failed", "unsure"].includes(person.status) && <span className="bb-gt-error">{person.error}</span>}
            </span>
            <span className="bb-gt-tag">{spanish(person.language) ? "Spanish" : "English"}</span>
            <span className="bb-gt-note">{person.note ?? ""}</span>
            <span className="bb-gt-right">
              <span className={`bb-gt-status is-${status.className}`}>{status.text}</span>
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
        {!shown.length && <li className="bb-gt-empty">Nobody here.</li>}
      </ul>
      {data.notReachable.length > 0 && <p className="bb-gt-unreachable">Can't be texted: {data.notReachable.join(", ")}</p>}
    </div>

    <div className="bb-gt-foot">
      {draft && <>
        <button type="button" className="bb-gt-btn is-primary" disabled={busy || !c.ticked} onClick={() => send.mutate({ id }, handle)}>{send.isPending ? "Starting…" : `Send to ${c.ticked} ${c.ticked === 1 ? "person" : "people"}`}</button>
        <button type="button" className="bb-gt-btn" disabled={busy || Boolean(editing)} onClick={() => setEditing({ en: data.textEn, es: data.textEs ?? "" })}>Edit message</button>
        <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => cancel.mutate({ id }, handle)}>Cancel</button>
        <span className="bb-gt-safe">🔒 Each person gets it once</span>
      </>}
      {data.status === "sending" && <>
        <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => stop.mutate({ id }, handle)}>Stop</button>
        <span className="bb-gt-safe">One text a second · 🔒 nobody gets it twice</span>
      </>}
      {data.status === "sent" && <>
        {data.canRemind && <button type="button" className="bb-gt-btn is-primary" disabled={busy} onClick={() => remind.mutate({ id }, handle)}>{`Remind the ${remindable} who haven't answered`}</button>}
        {c.failed > 0 && <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => retry.mutate({ id }, handle)}>{`Retry the ${c.failed} not sent`}</button>}
        <span className="bb-gt-safe">🔒 Sent once{data.finishedAtMs ? ` · finished at ${clock(data.finishedAtMs)}` : ""}{c.reminded ? ` · ${c.reminded} reminded` : ""}</span>
      </>}
      {data.status === "paused" && <>
        <button type="button" className="bb-gt-btn is-primary" disabled={busy || !c.waiting} onClick={() => resume.mutate({ id }, handle)}>{`Resume sending to ${c.waiting} ${c.waiting === 1 ? "person" : "people"}`}</button>
        <button type="button" className="bb-gt-btn" disabled={busy} onClick={() => stop.mutate({ id }, handle)}>Stop</button>
        <span className="bb-gt-safe">This send was interrupted. Nothing more goes out until someone presses Resume.{c.sent ? ` ${c.sent} already got it and won't get it again.` : ""}</span>
      </>}
      {data.status === "stopped" && <span className="bb-gt-safe">Stopped. {c.sent} got it; the rest weren't sent.</span>}
      {data.status === "cancelled" && <span className="bb-gt-safe">Cancelled. Nothing was sent.</span>}
    </div>
    {error && <p className="bb-gt-alert" role="alert">{error}</p>}
  </div>;
}
