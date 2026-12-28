// Money Desk page (owner, 2026-12-28: "it should be a page … in the left nav after threads", built to the owner's demo
// "Cohort studio inside the Money Desk board"). The five cohorts on the left, the people on the picked cohort in the
// middle, and on the right its one text with Send, and the Money Desk board chat (the same messages as the board, so
// everything stays in its history; typed messages go to Rafael). A Reports button shows the four morning lists.
// Nothing is sent until a person presses Send and confirms (or asks Rafael to send it in their own message).
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { toast } from "sonner";
import type { AppRouter } from "../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useOpsStream } from "@/hooks/useOpsStream";
import { MoneyDeskCard } from "./MoneyDeskCard";
import {
  COHORT_COLOR, STUDIO_POLL_MS, TEXT_LIMIT, areaLabel, avatarColor, canPutBack, forRafael, initials, lengthLine, peopleWord,
  previewRow, previewText, quickAsks, rowNote, sendLabel, tunePills, worthLabel, type StudioCohortKey,
} from "./moneyDeskStudioModel";
import "./money-desk-studio.css";

type Change = { state?: string | null; skipTexted?: boolean; minDollars?: number | null; onlyNew?: boolean; remove?: string[]; putBack?: string[]; text?: string | null; reset?: boolean };
type ChatMessage = inferRouterOutputs<AppRouter>["opsChat"]["listChannelMessages"][number];
const BOARD = "money-desk";

function useVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

export function MoneyDeskStudio() {
  const [tab, setTab] = useState<"cohorts" | "reports">("cohorts");
  const [picked, setPicked] = useState<StudioCohortKey | undefined>(undefined);
  const visible = useVisible();
  const utils = trpc.useUtils();
  const studio = trpc.moneyDesk.cohorts.useQuery({ key: picked }, {
    refetchInterval: visible && tab === "cohorts" ? STUDIO_POLL_MS : false, refetchOnWindowFocus: true, placeholderData: (previous) => previous,
  });
  const reports = trpc.moneyDesk.reports.useQuery(undefined, { enabled: tab === "reports", staleTime: 60_000 });
  const data = studio.data;
  const cohort = data?.cohort;
  useEffect(() => { if (!picked && cohort) setPicked(cohort.key as StudioCohortKey); }, [picked, cohort]);

  const change = trpc.moneyDesk.changeCohort.useMutation({
    onSuccess: () => void utils.moneyDesk.cohorts.invalidate(),
    onError: (error) => toast.error(error.message),
  });
  const send = trpc.moneyDesk.sendCohort.useMutation({
    onSuccess: (result) => { toast.success(`Sending to ${peopleWord(result.people)}. Replies show on the card in the board chat.`); void utils.moneyDesk.cohorts.invalidate(); void utils.opsChat.listChannelMessages.invalidate({ channel: BOARD }); },
    onError: (error) => toast.error(error.message),
  });
  const apply = (next: Change) => { if (cohort) change.mutate({ key: cohort.key as StudioCohortKey, change: next }); };

  const [draft, setDraft] = useState<string | null>(null);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { setDraft(null); setPreviewIndex(0); setConfirming(false); }, [cohort?.key, cohort?.text]);
  const rows = cohort?.rows ?? [];
  const showing = previewRow(rows, previewIndex);
  const preview = cohort ? previewText(cohort.text, showing) : "";
  const summaries = data?.summaries ?? [];
  const newTotal = summaries.reduce((sum, item) => sum + item.newCount, 0);
  const textedTotal = summaries.reduce((sum, item) => sum + item.sentPeople, 0);
  const changedChoices = cohort ? (cohort.choices.state || !cohort.choices.skipTexted || cohort.choices.minCents || cohort.choices.onlyNew
    || cohort.choices.removed.length || cohort.choices.added.length) : false;

  return (
    <div className="mds">
      <header className="mds-top">
        <div className="mds-title">
          <h1># Money Desk</h1>
          <span>Rafael · Sofia · Maya · refreshed this morning · {newTotal} new since yesterday</span>
        </div>
        <div className="mds-top-right">
          <button type="button" className={`mds-pill-btn${tab === "reports" ? " is-on" : ""}`} aria-pressed={tab === "reports"}
            onClick={() => setTab((current) => (current === "reports" ? "cohorts" : "reports"))}>{tab === "reports" ? "Back to cohorts" : "Reports"}</button>
          <span className="mds-stat">{textedTotal} texted</span>
        </div>
      </header>

      <div className="mds-cols">
        <aside className="mds-rail" aria-label="Today's cohorts">
          <span className="mds-eyebrow">Today's cohorts</span>
          {summaries.map((item) => {
            const key = item.key as StudioCohortKey;
            const on = tab === "cohorts" && item.key === cohort?.key;
            return (
              <button type="button" key={item.key} className={`mds-cohort${on ? " is-on" : ""}`} aria-pressed={on}
                onClick={() => { setTab("cohorts"); setPicked(key); }}>
                <span className="mds-cohort-top">
                  <i className="mds-dot" style={{ background: COHORT_COLOR[key] }} aria-hidden="true" />
                  <strong>{item.name}</strong>
                  <b>{item.count}</b>
                </span>
                <span className="mds-cohort-rule">{item.rule}</span>
                <span className="mds-cohort-foot">
                  {item.newCount ? <span className="mds-newchip"><i className="mds-newdot" aria-hidden="true" />+{item.newCount} new today</span> : null}
                  {item.worthCents ? <span className="mds-worth">{worthLabel(key, item.worthCents)}</span> : null}
                  {item.sentPeople ? <span className="mds-sentchip">✓ {item.sentPeople} texted</span> : null}
                </span>
              </button>
            );
          })}
          {!data && studio.isLoading ? <div className="mds-empty">Building today's cohorts…</div> : null}
          {studio.isError ? <div className="mds-empty">The cohorts couldn't load. <button type="button" className="mds-link" onClick={() => void studio.refetch()}>Try again</button></div> : null}
        </aside>

        {tab === "reports" ? (
          <section className="mds-card mds-reports" aria-label="Reports">
            {reports.isLoading ? <div className="mds-empty">Loading the lists…</div>
              : reports.data ? <MoneyDeskCard metadata={JSON.stringify({ moneyDeskCard: reports.data.card })} /> : <div className="mds-empty">No lists yet today.</div>}
          </section>
        ) : (
          <section className="mds-card mds-detail" aria-label="People">
            {cohort ? (
              <>
                <div className="mds-detail-head">
                  <div className="mds-detail-title"><h2>{cohort.name}</h2><span>{cohort.rule}</span></div>
                  <div className="mds-tune" role="group" aria-label="Fine-tune">
                    <span className="mds-tune-label">Fine-tune:</span>
                    {tunePills(cohort.choices).map((pill) => (
                      <button type="button" key={pill.id} className={`mds-pill${pill.on ? " is-on" : ""}`} aria-pressed={pill.on} onClick={() => apply(pill.change)}>{pill.label}</button>
                    ))}
                    {changedChoices ? <button type="button" className="mds-link" onClick={() => apply({ reset: true })}>Reset</button> : null}
                  </div>
                </div>
                <div className="mds-sumbar">
                  <b>{peopleWord(cohort.gets)} get it</b>
                  {cohort.leftOut ? <span className="mds-leftout">{cohort.leftOut} left out by your fine-tuning</span> : null}
                  {cohort.worthCents ? <span className="mds-sumworth">Worth about <b>{worthLabel(cohort.key as StudioCohortKey, cohort.worthCents)}</b> if they book</span> : null}
                </div>
                <ul className="mds-people">
                  {rows.map((row) => {
                    const note = rowNote(row);
                    return (
                      <li key={row.phone} className={`mds-row${row.gets ? "" : " is-out"}`}>
                        <span className="mds-avatar" style={{ background: avatarColor(row.name) }} aria-hidden="true">{initials(row.name)}</span>
                        <span className="mds-who">
                          <span className="mds-name"><b>{row.name}</b>{row.isNew ? <span className="mds-newtag">NEW TODAY</span> : null}</span>
                          <small>{row.detail}</small>
                        </span>
                        <span className="mds-area">{areaLabel(row)}</span>
                        <span className={`mds-note is-${note.tone}`} title={row.why ?? undefined}>{note.label}</span>
                        {row.gets
                          ? <button type="button" className="mds-x" aria-label={`Take ${row.name} off`} onClick={() => apply({ remove: [row.phone] })}>
                              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
                            </button>
                          : canPutBack(row)
                            ? <button type="button" className="mds-x" aria-label={`Put ${row.name} back`} onClick={() => apply({ putBack: [row.phone] })}>
                                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
                              </button>
                            : <span className="mds-x is-blank" />}
                      </li>
                    );
                  })}
                  {!rows.length ? <li className="mds-empty">Nobody on this cohort today.</li> : null}
                </ul>
              </>
            ) : <div className="mds-empty">{studio.isLoading ? "Building today's cohorts…" : "Pick a cohort."}</div>}
          </section>
        )}

        <div className="mds-side">
          {cohort && tab === "cohorts" ? (
            <section className="mds-card mds-text" aria-label="The text">
              <div className="mds-text-head">
                <span className="mds-eyebrow">The text</span>
                <span className="mds-by">· {cohort.textBy ? `changed by ${cohort.textBy}` : "drafted by Rafael"}</span>
                {showing && draft === null ? <button type="button" className="mds-as" onClick={() => setPreviewIndex((index) => index + 1)}>As {showing.name.split(/\s+/)[0]} ›</button> : null}
              </div>
              <div className="mds-bubble-box">
                {draft === null ? (
                  <button type="button" className="mds-bubble" title="Tap to change the text" onClick={() => setDraft(cohort.text)}>{preview}</button>
                ) : (
                  <textarea className="mds-edit" aria-label="The text" value={draft} maxLength={TEXT_LIMIT} rows={5} autoFocus onChange={(event) => setDraft(event.target.value)} />
                )}
                <span className="mds-len">
                  {draft === null ? `${lengthLine(preview)} · tap the text to change it` : `{name} and {price} fill in for each person · ${draft.length}/${TEXT_LIMIT}`}
                </span>
                {draft !== null ? (
                  <span className="mds-edit-row">
                    <button type="button" className="mds-btn is-primary" disabled={change.isPending || !draft.trim() || draft === cohort.text}
                      onClick={() => { apply({ text: draft }); setDraft(null); }}>Save text</button>
                    <button type="button" className="mds-btn" onClick={() => setDraft(null)}>Cancel</button>
                    {!cohort.ownText ? <button type="button" className="mds-link" onClick={() => { apply({ text: null }); setDraft(null); }}>Back to the usual text</button> : null}
                  </span>
                ) : null}
              </div>
              {cohort.sentPeople ? <div className="mds-done">Sent to {peopleWord(cohort.sentPeople)} today ✓ <span>Replies land on the card in the board chat</span></div> : null}
              {confirming ? (
                <div className="mds-confirm" role="alertdialog" aria-label="Send now?">
                  <span>Send this text to {peopleWord(cohort.gets)} now? One text a second, each person once.</span>
                  <span className="mds-edit-row">
                    <button type="button" className="mds-btn is-primary" disabled={send.isPending}
                      onClick={() => send.mutate({ key: cohort.key as StudioCohortKey }, { onSettled: () => setConfirming(false) })}>{sendLabel(cohort.gets, send.isPending)}</button>
                    <button type="button" className="mds-btn" disabled={send.isPending} onClick={() => setConfirming(false)}>Cancel</button>
                  </span>
                </div>
              ) : (
                <button type="button" className="mds-send" disabled={!cohort.gets || send.isPending || draft !== null}
                  title={draft !== null ? "Save the text first" : undefined} onClick={() => setConfirming(true)}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 2 11 13" /><path d="M22 2 15 22 11 13 2 9z" /></svg>
                  {sendLabel(cohort.gets, send.isPending)}
                </button>
              )}
            </section>
          ) : null}
          <BoardChat cohortName={cohort?.name ?? "this cohort"} visible={visible} />
        </div>
      </div>
    </div>
  );
}

/** The Money Desk board chat: the board's own messages (so everything stays in its history); typed messages go to Rafael. */
function BoardChat({ cohortName, visible }: { cohortName: string; visible: boolean }) {
  const utils = trpc.useUtils();
  const me = trpc.agents.me.useQuery(undefined, { staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const myName = (me.data as { name?: string } | null | undefined)?.name || "MIB Team";
  const feed = trpc.opsChat.listChannelMessages.useQuery({ channel: BOARD }, { refetchInterval: visible ? 30_000 : false, refetchOnWindowFocus: true });
  useOpsStream({
    onNewMessage: (channel) => { if (channel === BOARD) void utils.opsChat.listChannelMessages.invalidate({ channel: BOARD }); },
  }, { enabled: visible, label: "MoneyDeskChat" });
  const sendMessage = trpc.opsChat.sendMessage.useMutation({
    onSuccess: () => void utils.opsChat.listChannelMessages.invalidate({ channel: BOARD }),
    onError: (error) => toast.error(error.message || "That message couldn't be sent. Please try again."),
  });
  const [typed, setTyped] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const messages = useMemo(() => ((feed.data ?? []) as ChatMessage[])
    .filter((message) => !message.threadParentId && (message.body ?? "").trim())
    .sort((a, b) => a.ts - b.ts || a.id - b.id)
    .slice(-40), [feed.data]);
  useEffect(() => { const list = listRef.current; if (list) list.scrollTop = list.scrollHeight; }, [messages.length]);
  const post = (body: string) => {
    if (!body.trim() || sendMessage.isPending) return;
    sendMessage.mutate({ channel: BOARD, body, authorName: myName, authorRole: "office" });
  };
  const onSubmit = (event: FormEvent) => { event.preventDefault(); const body = typed.trim(); if (!body) return; post(forRafael(body)); setTyped(""); };

  return (
    <section className="mds-card mds-chat" aria-label="Board chat">
      <div className="mds-chat-head"><strong>Board chat</strong><span>Rafael, Sofia and Maya · stays in the Money Desk history</span></div>
      <div className="mds-chat-list" ref={listRef}>
        {messages.map((message) => {
          const mine = message.role === "office" && message.from === myName;
          return (
            <div key={message.id} className={`mds-msg${mine ? " is-mine" : ""}`}>
              {mine ? message.body : <><b>{message.from}:</b> {message.body}</>}
            </div>
          );
        })}
        {!messages.length ? <div className="mds-empty">{feed.isLoading ? "Loading the board chat…" : "Nothing on the board yet today."}</div> : null}
      </div>
      <div className="mds-chat-foot">
        <div className="mds-asks">
          {quickAsks(cohortName).map((ask) => (
            <button type="button" key={ask.label} className="mds-ask" disabled={sendMessage.isPending} onClick={() => post(ask.message)}>{ask.label}</button>
          ))}
        </div>
        <form className="mds-form" onSubmit={onSubmit}>
          <label htmlFor="mds-ask" className="mds-sr">Message Money Desk</label>
          <input id="mds-ask" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Message Money Desk, e.g. @Rafael only 3+ bedrooms" maxLength={3900} />
          <button type="submit" disabled={!typed.trim() || sendMessage.isPending}>Ask</button>
        </form>
      </div>
    </section>
  );
}
