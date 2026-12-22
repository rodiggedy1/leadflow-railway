// Baseboard Calls (owner, 2026-12-17): the prototype's Calls page (Baseboard v33.2) with the real Madison calls and every
// function of the AI call cards in Command Chat (IncomingCallHandoffCard in CommandChatExactLive.tsx): caller name and
// number, outcome, call type, length, date and time, the recording, the call summary and the transcript (loaded only
// when it is opened). The checklist is in docs/claude/baseboard/PARITY.md and server/baseboardCallsParity.test.ts fails
// if a function goes missing. Read only: this page never calls anyone, sends a text or changes a record.
// Command Chat and the old /admin/calls page are unchanged.
import { useMemo, useState } from "react";
import AdminPageGuard from "@/components/AdminPageGuard";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { trpc } from "@/lib/trpc";
import { proxyRecordingUrl } from "@/lib/utils";
import { transcriptLines } from "@/baseboard/callTranscript";
import { callCueLabel, dateLabel, formatCallDuration, formatPhoneDisplay, formatTime, outcomeLabel } from "@/pages/CommandChatExactLive";

/** Calls loaded per page ("Load more" fetches the next ones from the server). */
export const CALLS_PAGE_SIZE = 50;
const ownRequest = { trpc: { context: { batch: "none" } } } as const;
const background = { trpc: { context: { batch: "background" } } } as const;

type CallRow = {
  id: number; vapiCallId: string | null; sessionId: number | null; callerPhone: string | null; durationSeconds: number | null;
  summary: string | null; recordingUrl: string | null; outcome: string; endedReason: string | null; createdAt: Date | string;
  callerName: string | null; hasTranscript?: boolean;
};

const callTime = (call: CallRow) => new Date(call.createdAt).getTime();

function CallTranscript({ call }: { call: CallRow }) {
  const [open, setOpen] = useState(false);
  // Same on-demand transcript call as Command Chat's call card.
  const transcriptQuery = trpc.voice.getCallTranscript.useQuery({ vapiCallId: call.vapiCallId ?? "" }, {
    enabled: open && Boolean(call.hasTranscript && call.vapiCallId), staleTime: 5 * 60_000,
    trpc: { context: { batch: "none" } },
  });
  const transcript = transcriptQuery.data?.transcript?.trim() || null;
  const transcriptPending = !transcript && Boolean(call.hasTranscript) && transcriptQuery.isLoading;
  return <details onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>View transcript</summary>
    {transcript ? transcriptLines(transcript).map((line, index) => <div className="bb-calls-line" key={index}>{line.who ? <strong>{line.who}</strong> : null}<span>{line.text}</span></div>)
      : transcriptPending ? <p className="bb-calls-muted">Loading transcript…</p>
      : open ? <p className="bb-calls-muted">No transcript stored.</p> : null}
  </details>;
}

function CallCard({ call }: { call: CallRow }) {
  const name = call.callerName?.trim() || "Incoming caller";
  const recordingUrl = proxyRecordingUrl(call.recordingUrl);
  const cue = callCueLabel(call.summary || call.endedReason);
  const detailText = call.summary?.trim() || call.endedReason?.trim() || null;
  const ts = callTime(call);
  const duration = formatCallDuration(call.durationSeconds);
  return <article className="bb-calls-card" aria-label={`AI-handled inbound call from ${name}`}>
    <div className="bb-calls-head">
      <span className="bb-calls-icon" aria-hidden="true">↙</span>
      <div><strong>{name}</strong><div className="bb-calls-muted">{call.callerPhone ? formatPhoneDisplay(call.callerPhone) : "No number"}</div></div>
      <span className={`bb-calls-outcome${cue === "Callback" ? " bb-calls-attention" : ""}`}>{outcomeLabel(call.outcome)}</span>
    </div>
    <div className="bb-calls-meta">Madison · AI-handled inbound call · {dateLabel(ts)} · {formatTime(ts)} · {duration}</div>
    <div><span className="bb-calls-cue">{cue}</span></div>
    {detailText ? <p>{detailText}</p> : null}
    {recordingUrl ? <audio controls preload="none" src={recordingUrl} aria-label={`Call recording for ${name}`} /> : null}
    <div className="bb-calls-note">{recordingUrl ? `Recording available · ${duration}` : "No recording stored"}</div>
    {call.hasTranscript ? <CallTranscript call={call} /> : <div className="bb-calls-note">No transcript stored</div>}
  </article>;
}

function BaseboardCallsPage() {
  const utils = trpc.useUtils();
  const { data: agentMe } = trpc.agents.me.useQuery(undefined, { staleTime: 5 * 60 * 1000, retry: 2, refetchOnWindowFocus: true });
  const isAuthenticated = Boolean(agentMe);
  // Same call list as Command Chat's call cards (transcripts left out and loaded on demand), refreshed every 30 seconds.
  const firstPage = trpc.voice.listCalls.useQuery(
    { limit: CALLS_PAGE_SIZE, offset: 0, omitTranscripts: true },
    { enabled: isAuthenticated, staleTime: 30_000, refetchInterval: 30_000, refetchIntervalInBackground: false, ...ownRequest },
  );
  const stats = trpc.voice.stats.useQuery({ days: 30 }, { enabled: isAuthenticated && !firstPage.isLoading, staleTime: 60_000, ...background });
  const [olderCalls, setOlderCalls] = useState<CallRow[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [query, setQuery] = useState("");
  const [outcome, setOutcome] = useState("all");

  // Newest first, each call once (the first page refreshes while older pages stay loaded).
  const calls = useMemo(() => {
    const seen = new Set<number>();
    return [...((firstPage.data?.calls ?? []) as CallRow[]), ...olderCalls]
      .filter((call) => (seen.has(call.id) ? false : (seen.add(call.id), true)))
      .sort((left, right) => callTime(right) - callTime(left));
  }, [firstPage.data, olderCalls]);
  const total = firstPage.data?.total ?? 0;
  const loadMore = async () => {
    setLoadingMore(true); setLoadMoreError(false);
    try {
      const page = await utils.voice.listCalls.fetch({ limit: CALLS_PAGE_SIZE, offset: calls.length, omitTranscripts: true });
      setOlderCalls((current) => [...current, ...(page.calls as CallRow[])]);
    } catch { setLoadMoreError(true); } finally { setLoadingMore(false); }
  };

  const outcomes = useMemo(() => Array.from(new Set(calls.map((call) => call.outcome))).sort(), [calls]);
  const term = query.trim().toLowerCase();
  const digits = term.replace(/\D/g, "");
  const visible = calls.filter((call) => (outcome === "all" || call.outcome === outcome)
    && (!term || [call.callerName, call.callerPhone, call.summary].join(" ").toLowerCase().includes(term)
      || (digits.length >= 3 && (call.callerPhone ?? "").replace(/\D/g, "").includes(digits))));

  const avg = stats.data ? formatCallDuration(stats.data.avgDurationSeconds) : "—";
  const tiles = [
    { label: "Total calls", value: firstPage.data ? total.toLocaleString() : "—" },
    { label: "Last 30 days", value: stats.data ? stats.data.totalCalls.toLocaleString() : "—" },
    { label: "Booked · 30 days", value: stats.data ? stats.data.bookedCount.toLocaleString() : "—" },
    { label: "Average length · 30 days", value: avg },
  ];

  return <BbShell active="calls">
    <section className="bb-calls">
      <div className="bb-calls-heading">
        <div><h1>Calls</h1><div className="bb-calls-muted">Customer conversations · Recordings and transcripts</div></div>
        <span className="bb-calls-muted">Madison, the AI phone agent</span>
      </div>
      <div className="bb-calls-summary">
        {tiles.map((tile) => <div key={tile.label}><strong>{tile.value}</strong><small>{tile.label}</small></div>)}
      </div>
      <div className="bb-calls-controls">
        <input type="search" placeholder="Search name, number or summary…" aria-label="Search calls" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="bb-calls-filters" role="group" aria-label="Filter by outcome">
        {["all", ...outcomes].map((value) => <button type="button" key={value} className={value === outcome ? "bb-calls-on" : undefined} aria-pressed={value === outcome} onClick={() => setOutcome(value)}>{value === "all" ? "All" : outcomeLabel(value)}</button>)}
      </div>
      {!isAuthenticated ? <p className="bb-calls-muted">Sign in to see calls. <a href="/admin/command-chat">Open Command Chat to sign in</a>.</p>
        : firstPage.isLoading ? <BbLoadingRows label="Loading calls…" />
        : firstPage.isError && !firstPage.data ? <p className="bb-calls-muted" role="alert">Calls could not be loaded. <button type="button" className="bb-calls-btn" onClick={() => void firstPage.refetch()}>Try again</button></p>
        : <>
          <div className="bb-calls-grid">
            {visible.length ? visible.map((call) => <CallCard key={call.id} call={call} />) : <div className="bb-calls-empty">{calls.length ? "No calls match this view." : "No calls yet."}</div>}
          </div>
          <div className="bb-calls-more">
            <span className="bb-calls-muted">Showing {calls.length.toLocaleString()} of {total.toLocaleString()} calls{term || outcome !== "all" ? " · search and filters cover the calls loaded so far" : ""}</span>
            {calls.length < total ? <button type="button" className="bb-calls-btn" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : `Load ${Math.min(CALLS_PAGE_SIZE, total - calls.length)} more`}</button> : null}
            {loadMoreError ? <span className="bb-calls-muted" role="alert">Could not load more calls. Try again.</span> : null}
          </div>
        </>}
    </section>
  </BbShell>;
}

export default function BaseboardCalls() {
  return <AdminPageGuard pageId="calls"><BaseboardCallsPage /></AdminPageGuard>;
}
