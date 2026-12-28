// Money Desk cohort studio (owner-approved 2026-12-28, "ok let's try it build it"): the Money Desk board opens to three
// columns: the five cohorts on the left, the people on the picked cohort in the middle, and its one text with Send on
// the right, with the board chat (the same feed and typing box every board has) under it, so Rafael can change the list
// and the text by chat. Below 1360px the chat folds into a "Chat" tab on the right edge. A Reports tab keeps the four
// morning lists. Nothing is sent until a person presses Send (or asks Rafael to send it in their own message).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { toast } from "sonner";
import type { AppRouter } from "../../../server/routers";
import { trpc } from "@/lib/trpc";
import { MoneyDeskCard } from "./MoneyDeskCard";
import {
  CHAT_FOLD_PX, COHORT_GLYPH, STUDIO_POLL_MS, TEXT_LIMIT, areaLabel, dollars, peopleWord, previewRow, previewText, sendLabel, sortedRows,
  type StudioCohortKey,
} from "./moneyDeskStudioModel";
import "./money-desk-studio.css";

type Studio = inferRouterOutputs<AppRouter>["moneyDesk"]["cohorts"];
type Change = { state?: string | null; skipTexted?: boolean; minDollars?: number | null; onlyNew?: boolean; remove?: string[]; putBack?: string[]; text?: string | null; reset?: boolean };

function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.innerWidth >= CHAT_FOLD_PX);
  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= CHAT_FOLD_PX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return wide;
}

function useVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

export function MoneyDeskStudio({ chat }: { chat: ReactNode }) {
  const [tab, setTab] = useState<"cohorts" | "reports">("cohorts");
  const [picked, setPicked] = useState<StudioCohortKey | undefined>(undefined);
  const [chatOpen, setChatOpen] = useState(false);
  const wide = useWide();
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
    onSuccess: (result) => { toast.success(`Sending to ${peopleWord(result.people)}. Replies show on the card in the chat.`); void utils.moneyDesk.cohorts.invalidate(); },
    onError: (error) => toast.error(error.message),
  });
  const apply = (next: Change) => { if (cohort) change.mutate({ key: cohort.key as StudioCohortKey, change: next }); };

  const [draft, setDraft] = useState<string | null>(null);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { setDraft(null); setPreviewIndex(0); setConfirming(false); }, [cohort?.key, cohort?.text]);
  const rows = useMemo(() => sortedRows(cohort?.rows ?? []), [cohort?.rows]);
  const text = draft ?? cohort?.text ?? "";
  const showing = previewRow(cohort?.rows ?? [], previewIndex);

  const chatColumn = <div className="mds-chat" aria-label="Board chat">{chat}</div>;
  return (
    <div className={`mds${wide ? "" : " is-narrow"}${chatOpen ? " is-chat-open" : ""}`}>
      <nav className="mds-tabs" aria-label="Money Desk">
        <button type="button" aria-pressed={tab === "cohorts"} onClick={() => setTab("cohorts")}>Cohorts</button>
        <button type="button" aria-pressed={tab === "reports"} onClick={() => setTab("reports")}>Reports</button>
        {data?.day ? <span className="mds-day">Rebuilt this morning at 7 · NEW TODAY marks who joined since yesterday</span> : null}
      </nav>
      <div className="mds-body">
        {tab === "reports" ? (
          <section className="mds-reports" aria-label="Reports">
            {reports.isLoading ? <div className="mds-empty">Loading the lists…</div>
              : reports.data ? <MoneyDeskCard metadata={JSON.stringify({ moneyDeskCard: reports.data.card })} /> : <div className="mds-empty">No lists yet today.</div>}
          </section>
        ) : (
          <>
            <aside className="mds-cohorts" aria-label="Cohorts">
              {(data?.summaries ?? []).map((item) => (
                <button type="button" key={item.key} className={`mds-cohort${item.key === cohort?.key ? " is-on" : ""}`} aria-pressed={item.key === cohort?.key}
                  onClick={() => setPicked(item.key as StudioCohortKey)}>
                  <span className="mds-glyph" aria-hidden="true">{COHORT_GLYPH[item.key as StudioCohortKey]}</span>
                  <span className="mds-cohort-text"><strong>{item.name}</strong><small>{item.rule}</small></span>
                  <span className="mds-cohort-n"><b>{item.gets}</b>{item.newCount ? <em>+{item.newCount} new</em> : null}{item.sentPeople ? <i>✓ {item.sentPeople} sent</i> : null}</span>
                </button>
              ))}
              {!data && studio.isLoading ? <div className="mds-empty">Building today's cohorts…</div> : null}
              {studio.isError ? <div className="mds-empty">The cohorts couldn't load. <button type="button" onClick={() => void studio.refetch()}>Try again</button></div> : null}
            </aside>
            <section className="mds-people" aria-label="People">
              {cohort ? (
                <>
                  <header className="mds-people-head">
                    <div><strong>{cohort.name}</strong><small>{peopleWord(cohort.gets)} get the text{cohort.leftOut ? ` · ${cohort.leftOut} left out` : ""}{cohort.worthCents ? ` · worth ${dollars(cohort.worthCents)}` : ""}</small></div>
                  </header>
                  <div className="mds-tune" role="group" aria-label="Fine-tune">
                    <label className="mds-chip"><input type="checkbox" checked={cohort.choices.skipTexted} onChange={(event) => apply({ skipTexted: event.target.checked })} />Skip texted this week</label>
                    <label className="mds-chip"><input type="checkbox" checked={(cohort.choices.minCents ?? 0) >= 18_000} onChange={(event) => apply({ minDollars: event.target.checked ? 180 : 0 })} />$180 and up</label>
                    <label className="mds-chip"><input type="checkbox" checked={cohort.choices.onlyNew} onChange={(event) => apply({ onlyNew: event.target.checked })} />Only new today</label>
                    <select className="mds-chip" aria-label="Area" value={cohort.choices.state ?? "any"} onChange={(event) => apply({ state: event.target.value === "any" ? null : event.target.value })}>
                      <option value="any">Every area</option>
                      {["DC", "MD", "VA"].map((state) => <option key={state} value={state}>Only {state}</option>)}
                    </select>
                    <button type="button" className="mds-link" onClick={() => apply({ reset: true })}>Reset</button>
                  </div>
                  <ul className="mds-list">
                    {rows.map((row) => (
                      <li key={row.phone} className={`mds-row${row.gets ? "" : " is-out"}`}>
                        <span className="mds-who"><b>{row.name}</b>{row.isNew ? <span className="mds-new">NEW TODAY</span> : null}<small>{row.detail}{areaLabel(row) ? ` · ${areaLabel(row)}` : ""}</small></span>
                        <span className="mds-amt">{row.priceCents ? dollars(row.priceCents) : ""}{row.why ? <small>{row.why}</small> : null}</span>
                        {row.gets
                          ? <button type="button" className="mds-x" aria-label={`Take ${row.name} off`} title="Take off" onClick={() => apply({ remove: [row.phone] })}>×</button>
                          : row.why === "Texted today" ? <span className="mds-x" /> : <button type="button" className="mds-link" onClick={() => apply({ putBack: [row.phone] })}>Put back</button>}
                      </li>
                    ))}
                    {!rows.length ? <li className="mds-empty">Nobody on this cohort today.</li> : null}
                  </ul>
                </>
              ) : null}
            </section>
            <section className="mds-right" aria-label="Text and send">
              {cohort ? (
                <div className="mds-compose">
                  <label htmlFor="mds-text">One text to everyone{cohort.textBy ? <small> · changed by {cohort.textBy}</small> : null}</label>
                  <textarea id="mds-text" value={text} maxLength={TEXT_LIMIT} rows={4} onChange={(event) => setDraft(event.target.value)} />
                  <div className="mds-compose-row">
                    <small>{"{name}"} and {"{price}"} fill in for each person · {text.length}/{TEXT_LIMIT}</small>
                    {draft !== null && draft !== cohort.text ? <button type="button" className="mds-btn" disabled={change.isPending} onClick={() => apply({ text: draft })}>Save text</button> : null}
                    {!cohort.ownText && draft === null ? <button type="button" className="mds-link" onClick={() => apply({ text: null })}>Back to the usual text</button> : null}
                  </div>
                  {showing ? (
                    <button type="button" className="mds-preview" onClick={() => setPreviewIndex((index) => index + 1)} title="Show the next person">
                      <span>As {showing.name.split(/\s+/)[0]} ›</span>{previewText(text, showing)}
                    </button>
                  ) : null}
                  {confirming ? (
                    <div className="mds-confirm" role="alertdialog" aria-label="Send now?">
                      <span>Send this text to {peopleWord(cohort.gets)} now? One text a second, each person once.</span>
                      <button type="button" className="mds-btn" onClick={() => setConfirming(false)} disabled={send.isPending}>Cancel</button>
                      <button type="button" className="mds-btn is-primary" disabled={send.isPending || (draft !== null && draft !== cohort.text)}
                        onClick={() => send.mutate({ key: cohort.key as StudioCohortKey }, { onSettled: () => setConfirming(false) })}>{sendLabel(cohort.gets, send.isPending)}</button>
                    </div>
                  ) : (
                    <button type="button" className="mds-btn is-primary mds-send" disabled={!cohort.gets || send.isPending || (draft !== null && draft !== cohort.text)}
                      title={draft !== null && draft !== cohort.text ? "Save the text first" : undefined} onClick={() => setConfirming(true)}>{sendLabel(cohort.gets, send.isPending)}</button>
                  )}
                </div>
              ) : null}
              {wide ? chatColumn : null}
            </section>
          </>
        )}
      </div>
      {!wide ? (
        <>
          <button type="button" className="mds-chat-tab" aria-expanded={chatOpen} onClick={() => setChatOpen((open) => !open)}>{chatOpen ? "Close" : "Chat"}</button>
          <div className="mds-chat-drawer" hidden={!chatOpen}>{chatColumn}</div>
        </>
      ) : tab === "reports" ? <div className="mds-chat-reports">{chatColumn}</div> : null}
    </div>
  );
}
