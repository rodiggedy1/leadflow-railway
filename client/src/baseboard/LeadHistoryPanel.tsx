/**
 * Lead side panel (owner-approved 2026-12-24): tapping a person in the "Leads right now" card opens this panel on the
 * right, in the same look as the Follow-ups panel. It shows who the lead is and every call and text with them on one
 * list, newest first (leadBoard.history, server/leads/leadHistory.ts). "Open texts" opens the existing texts drawer,
 * where staff reply as before.
 * Display only: nothing in it sends, calls or changes anything. It refreshes about every 30 seconds while open.
 */
import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { trpc } from "@/lib/trpc";
import { getCustomerAvatarUrl } from "@/lib/customerAvatar";
import type { PipelineLeadView, PipelineSourceKey, PipelineStageKey } from "./LeadPipelineCard";
import "./follow-ups.css";
import "./lead-history.css";

export type LeadHistoryTextView = { kind: "text"; id: string; atMs: number; from: "them" | "us"; sender: string | null; body: string; media: number };
export type LeadHistoryCallView = {
  kind: "call"; id: string; atMs: number; direction: "incoming" | "outgoing"; by: string | null; via: "quo" | "office" | "madison";
  outcome: string; durationSec: number | null; result: string | null; note: string | null; summary: string | null;
};
export type LeadHistoryItemView = LeadHistoryTextView | LeadHistoryCallView;
export type LeadHistoryData = { name: string | null; phone: string | null; items: LeadHistoryItemView[]; counts: { texts: number; calls: number }; more: number; generatedAtMs: number };

export const HISTORY_REFRESH_MS = 30_000;
// Clock (owner, 2026-12-24): the same clock as the texts drawer, i.e. this computer's own time zone.
const TZ: string | undefined = undefined;
const SOURCE_NAME: Record<PipelineSourceKey, string> = {
  thumbtack: "Thumbtack", website: "Website", phone: "Phone call", google: "Google", bark: "Bark", followups: "Follow-ups", past: "Past customer",
};
const STAGE: Record<PipelineStageKey, { label: string; ink: string; fill: string; dot: string }> = {
  new: { label: "New", ink: "#2f5e96", fill: "#eaf2fa", dot: "#6f98c6" },
  talking: { label: "Talking", ink: "#2a6b40", fill: "#e8f4eb", dot: "#6faa80" },
  quoted: { label: "Quoted", ink: "#5e4494", fill: "#f1ecf8", dot: "#9b83c6" },
  booked: { label: "Booked", ink: "#7a5a06", fill: "#fbf2d9", dot: "#c9a23c" },
  lost: { label: "Lost", ink: "#9a4335", fill: "#f8eae7", dot: "#cc8a7e" },
};
const OUTCOME: Record<string, string> = {
  pending: "In progress", answered: "Answered", short: "Short call", no_answer: "No answer", busy: "Busy", failed: "Didn't go through",
  voicemail: "Voicemail", office_missed: "Office didn't pick up",
  // Calls Madison answered.
  booked: "Booked on the call", quote_given: "Gave a price", faq_answered: "Answered questions", transferred: "Passed to the office",
  no_action: "No action", callback_requested: "Asked for a callback",
};
const RESULT: Record<string, string> = { voicemail: "Left a voicemail", talked: "Talked", callback: "Callback", not_interested: "Not interested" };
const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Lead";

const dayKey = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
/** "2:15 PM" on this computer's clock (same as the texts drawer). */
export const timeWords = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(ms));
/** "Today", "Yesterday", or "Mon, Dec 22" (this computer's days). */
export function dayWords(ms: number, nowMs: number): string {
  if (dayKey(ms) === dayKey(nowMs)) return "Today";
  if (dayKey(ms) === dayKey(nowMs - 86_400_000)) return "Yesterday";
  const sameYear = dayKey(ms).slice(0, 4) === dayKey(nowMs).slice(0, 4);
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(new Date(ms));
}
/** "45 sec", "3 min", "1 hr 5 min". */
export function durationWords(sec: number | null): string | null {
  if (sec === null || sec <= 0) return null;
  if (sec < 60) return `${Math.round(sec)} sec`;
  const minutes = Math.round(sec / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}
/** "(215) 555-0134". */
export function phoneWords(phone: string | null): string | null {
  const digits = (phone ?? "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : null;
}
/** A call's title line: "They called · Madison answered", "We called · Carolann", "Office line call". */
export function callTitle(call: LeadHistoryCallView): string {
  if (call.via === "madison") return "They called · Madison answered";
  const who = call.direction === "incoming" ? "They called" : call.via === "office" ? "We called (office line)" : "We called";
  return call.by ? `${who} · ${call.by}` : who;
}
/** A call's outcome line: "Answered · 3 min", "No answer". */
export function callOutcome(call: LeadHistoryCallView): string {
  return [OUTCOME[call.outcome] ?? call.outcome.replace(/_/g, " "), durationWords(call.durationSec)].filter(Boolean).join(" · ");
}
/** The items split into days, newest day first (items are already newest first). */
export function historyDays(items: LeadHistoryItemView[], nowMs: number): Array<{ label: string; items: LeadHistoryItemView[] }> {
  const days: Array<{ key: string; label: string; items: LeadHistoryItemView[] }> = [];
  for (const item of items) {
    const key = dayKey(item.atMs);
    const last = days[days.length - 1];
    if (last && last.key === key) last.items.push(item);
    else days.push({ key, label: dayWords(item.atMs, nowMs), items: [item] });
  }
  return days.map(({ label, items: list }) => ({ label, items: list }));
}

function PhoneIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" />
  </svg>;
}

function HistoryItem({ item }: { item: LeadHistoryItemView }) {
  if (item.kind === "text") {
    return <li className={`bb-lh-text is-${item.from}`}>
      <p className="bb-lh-meta"><b>{item.from === "them" ? "Them" : item.sender ?? "Agent"}</b><time>{timeWords(item.atMs)}</time></p>
      <div className="bb-lh-bubble">
        {item.body}
        {item.media > 0 && <small>{item.media === 1 ? "1 photo" : `${item.media} photos`}</small>}
      </div>
    </li>;
  }
  const missed = ["no_answer", "busy", "failed", "voicemail", "office_missed"].includes(item.outcome);
  return <li className={`bb-lh-call${missed ? " is-missed" : ""}`}>
    <span className="bb-lh-call-icon"><PhoneIcon /></span>
    <div>
      <p className="bb-lh-meta"><b>{callTitle(item)}</b><time>{timeWords(item.atMs)}</time></p>
      <p className="bb-lh-outcome">{callOutcome(item)}{item.result && <span className="bb-lh-result">{RESULT[item.result] ?? item.result}</span>}</p>
      {item.note && <p className="bb-lh-note">{item.note}</p>}
      {item.summary && <blockquote className="bb-lh-summary"><small>Madison's summary</small>{item.summary}</blockquote>}
    </div>
  </li>;
}

/** The panel's picture (separate from the data so it can be checked with invented leads). */
export function LeadHistoryPanelView({ lead, data, loading = false, failed = false, nowMs, openTexts, onClose }: {
  lead: PipelineLeadView; data: LeadHistoryData | null; loading?: boolean; failed?: boolean; nowMs: number;
  openTexts: ((lead: PipelineLeadView) => void) | null; onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const stage = STAGE[lead.stage];
  const photo = lead.phone ? getCustomerAvatarUrl(lead.phone, lead.name) : null;
  const phone = phoneWords(lead.phone ?? data?.phone ?? null);
  const days = data ? historyDays(data.items, data.generatedAtMs || nowMs) : [];
  const details = [lead.serviceType, lead.bedrooms ? `${lead.bedrooms} bed` : null, lead.bathrooms ? `${lead.bathrooms} bath` : null].filter(Boolean).join(" · ");

  const panel = <div className="bb-fu-layer">
    <button type="button" className="bb-fu-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
    <aside className="bb-fu-panel bb-lh" role="dialog" aria-modal="true" aria-label={`${lead.name}: calls and texts`}>
      <header className="bb-fu-head">
        <span className="bb-ledger-face" style={{ width: 44, height: 44 }}>
          {photo ? <img src={photo} alt="" /> : <span className="bb-ledger-initial">{firstName(lead.name)[0]}</span>}
        </span>
        <div>
          <h3>{lead.name}</h3>
          <p><span className="bb-fu-pill" style={{ color: stage.ink, background: stage.fill }}><i style={{ background: stage.dot }} />{stage.label}</span>
            <span className="bb-fu-src">{lead.via ?? SOURCE_NAME[lead.source]}</span>
            {phone && <span className="bb-fu-src">{phone}</span>}</p>
          {details && <p className="bb-lh-details">{details}</p>}
        </div>
        <button ref={closeRef} type="button" className="bb-fu-close" aria-label="Close" onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div className="bb-fu-body">
        {failed && !data ? <p className="bb-lh-empty">The calls and texts couldn't be loaded. It tries again in a moment.</p>
          : !data ? <p className="bb-lh-empty">{loading ? "Loading calls and texts…" : ""}</p>
          : data.items.length === 0 ? <p className="bb-lh-empty">No calls or texts with {firstName(lead.name)} yet.</p>
          : <>
            <p className="bb-lh-count">{data.counts.calls === 1 ? "1 call" : `${data.counts.calls} calls`} · {data.counts.texts === 1 ? "1 text" : `${data.counts.texts} texts`}</p>
            {days.map((day) => <section key={day.label} className="bb-lh-day" aria-label={day.label}>
              <h4>{day.label}</h4>
              <ol className="bb-lh-list">{day.items.map((item) => <HistoryItem key={item.id} item={item} />)}</ol>
            </section>)}
            {data.more > 0 && <p className="bb-lh-empty">{data.more} older {data.more === 1 ? "item is" : "items are"} in their texts.</p>}
          </>}
      </div>
      <footer className="bb-fu-foot">
        {openTexts
          ? <button type="button" className="bb-fu-open" onClick={() => { onClose(); openTexts(lead); }}>Open {firstName(lead.name)}'s texts</button>
          : <a className="bb-fu-open" href={`/admin/leads?leadId=${lead.sessionId}`}>Open {firstName(lead.name)}'s lead</a>}
      </footer>
    </aside>
  </div>;
  return typeof document === "undefined" ? panel : createPortal(panel, document.body);
}

/** The panel with its data (leadBoard.history). */
export function LeadHistoryPanel({ lead, nowMs, openTexts, onClose }: {
  lead: PipelineLeadView; nowMs: number; openTexts: ((lead: PipelineLeadView) => void) | null; onClose: () => void;
}) {
  const query = trpc.leadBoard.history.useQuery({ sessionId: lead.sessionId > 0 ? lead.sessionId : null, phone: lead.phone }, {
    refetchInterval: HISTORY_REFRESH_MS, refetchIntervalInBackground: false, retry: 1,
  });
  return <LeadHistoryPanelView lead={lead} data={(query.data as LeadHistoryData | undefined) ?? null} loading={query.isLoading}
    failed={Boolean(query.error)} nowMs={nowMs} openTexts={openTexts} onClose={onClose} />;
}
