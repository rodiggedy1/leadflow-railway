// Baseboard Leads (owner, 2026-12-17): the prototype's Leads page (Baseboard v33.2) with the real leads and every
// function of the Leads column on the right of Command Chat. The checklist is in docs/claude/baseboard/PARITY.md and
// server/baseboardLeadsParity.test.ts fails if a function goes missing.
//
// The follow-up strip (Log call, Follow up, Done, Lost), the Undo bar, the calls list and the call notes are the same
// components Command Chat uses, so they save exactly the same way. Text opens the same Command Chat text conversation
// (with the Claude first-text draft for Thumbtack leads). Command Chat and the old /admin/leads page are unchanged.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import AdminPageGuard from "@/components/AdminPageGuard";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { useBaseboardLeads, type CommandLead } from "@/baseboard/useBaseboardLeads";
import {
  FOUND_LEAD_HINT, FOUND_LEAD_LABEL, LeadCallHistory, LeadFollowUpStrip, LeadLostUndoBar, followUpStream, leadCardTone,
  newestFirst, readLeadTabAlertMemory, updateLeadTabAlerts, waitingLabel, withoutLostLeads, writeLeadTabAlertMemory,
  type LeadBoardEntry, type LeadLostUndo, type LeadTabAlertMemory,
} from "@/components/LeadFollowUp";
import { LeadCallNotesButton, LeadCallNotesDialog } from "@/components/LeadCallNotes";
import {
  SmsConversationDrawer, firstName, formatPhoneDisplay, formatRelative, leadCardConversation, leadCardStatus, leadHref, nativeValue,
} from "@/pages/CommandChatExactLive";
import { trpc } from "@/lib/trpc";
import { ClaudeCustomerTasksProvider } from "@/components/ClaudeCustomerTasks";
import "@/baseboard/baseboard-leads-reuse.css";
import "@/baseboard/baseboard-leads-text.css";

type LeadTab = "needs" | "coming" | "new" | "booked" | "all";
export const LEAD_TABS: ReadonlyArray<{ key: LeadTab; label: string }> = [
  { key: "needs", label: "Needs you" },
  { key: "coming", label: "Coming up" },
  { key: "new", label: "New" },
  { key: "booked", label: "Booked" },
  { key: "all", label: "All" },
];
const LEAD_STRATEGY_HREF = "/admin/lead-nurturing";
/** Leads shown per page of the list ("Show more" adds the next ones). */
export const LEADS_PAGE_SIZE = 50;

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

/** The row's subtitle, as on the Command Chat lead card. */
function leadSubtitle(lead: CommandLead) {
  return lead.queue === "web" ? `Quote requested · ${lead.sourceLabel}` : `${lead.sourceLabel} · ${lead.detail}`;
}

function matchesSearch(lead: CommandLead, term: string) {
  if (!term) return true;
  const digits = term.replace(/\D/g, "");
  const haystack = [lead.name, lead.sourceLabel, lead.detail, lead.serviceType, lead.location, lead.address, lead.claimedBy].filter(Boolean).join(" ").toLowerCase();
  return haystack.includes(term) || (digits.length >= 3 && (lead.phone ?? "").replace(/\D/g, "").includes(digits));
}

export function BookingAmountDialog({ lead, amount, error, pending, onAmount, onClose, onSubmit }: { lead: CommandLead; amount: string; error: string; pending: boolean; onAmount: (value: string) => void; onClose: () => void; onSubmit: () => void }) {
  return <div className="bb-leads-modal-backdrop" onMouseDown={onClose}>
    <section className="bb-leads-modal" role="dialog" aria-modal="true" aria-label="Confirm booking" onMouseDown={(event) => event.stopPropagation()}>
      <header><div><strong>Confirm booking</strong><small>{lead.name}</small></div><button type="button" className="bb-leads-close" onClick={onClose} aria-label="Close booking amount prompt">×</button></header>
      <label>Booked amount<input type="number" min="1" step="1" value={amount} onChange={(event) => onAmount(event.target.value)} placeholder="e.g. 320" autoFocus onKeyDown={(event) => { if (event.key === "Enter" && amount.trim() && !pending) onSubmit(); }} /></label>
      {error ? <p className="bb-leads-error">{error}</p> : null}
      <p className="bb-leads-muted">Marks the lead booked and announces it in Command Chat.</p>
      <footer><button type="button" onClick={onClose}>Cancel</button><button type="button" className="bb-leads-primary" disabled={!amount.trim() || pending} onClick={onSubmit}>{pending ? "Saving…" : "Mark booked"}</button></footer>
    </section>
  </div>;
}

export function LeadPanel({ lead, entry, smsInbox, hasCalls, claimPending, bookingPending, bridgePending, onClose, onClaim, onUnclaim, onBook, onUnbook, onText, onBridge, onOpenNotes, onSaved, onNotice, onLost }: {
  lead: CommandLead; entry: LeadBoardEntry | null; smsInbox: Parameters<typeof leadCardStatus>[1]; hasCalls: boolean | null;
  claimPending: boolean; bookingPending: boolean; bridgePending: boolean;
  onClose: () => void; onClaim: (lead: CommandLead) => void; onUnclaim: (lead: CommandLead) => void; onBook: (lead: CommandLead) => void; onUnbook: (lead: CommandLead) => void;
  onText: (lead: CommandLead) => void; onBridge: (lead: CommandLead) => void; onOpenNotes: (lead: CommandLead, button: HTMLButtonElement) => void;
  onSaved: () => void; onNotice: (message: string) => void; onLost: (undo: LeadLostUndo | null) => void;
}) {
  const status = leadCardStatus(lead, smsInbox);
  const conversation = leadCardConversation(lead, smsInbox);
  const tone = status.kind === "booked" ? null : leadCardTone(entry);
  const chips = [lead.serviceType, lead.requestedDates, lead.homeSize || (lead.bedrooms && lead.bathrooms ? `${lead.bedrooms} Bed · ${lead.bathrooms} Bath` : lead.rooms), lead.propertyType, lead.frequency, lead.status, lead.leadPrice, lead.negotiationId && `Negotiation ${lead.negotiationId}`, ...lead.extras].filter(Boolean) as string[];
  const copyPhone = (phone: string) => { void navigator.clipboard?.writeText(phone); onNotice("Phone copied."); };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <aside className="bb-leads-panel" role="dialog" aria-label={`${lead.name} lead details`}>
    <button type="button" className="bb-leads-close" aria-label="Close lead details" onClick={onClose}>×</button>
    <h3>{lead.name}{lead.unlisted ? <i className="bb-leads-found" title={FOUND_LEAD_HINT}>{FOUND_LEAD_LABEL}</i> : null}</h3>
    <p className="bb-leads-panel-sub">{[lead.sourceLabel, lead.serviceType || lead.detail, formatRelative(lead.receivedAt ?? lead.ts)].filter(Boolean).join(" · ")}</p>
    <div className="bb-leads-detail">
      <div className="bb-leads-line">
        {lead.phone ? <button type="button" disabled={bridgePending} onClick={() => onBridge(lead)} aria-label={`Call ${lead.name} through office`}>☎ {bridgePending ? "Starting…" : "Bridge call"}</button> : null}
        {lead.phone ? <button type="button" onClick={() => onText(lead)}>Text</button> : null}
        <button type="button" className={lead.claimedBy ? "bb-leads-claimed" : undefined} disabled={claimPending} title={lead.claimedBy ? `Unclaim lead from ${lead.claimedBy}` : "Claim lead"} aria-label={lead.claimedBy ? `Unclaim lead from ${lead.claimedBy}` : "Claim lead"} onClick={() => lead.claimedBy ? onUnclaim(lead) : onClaim(lead)}>{lead.claimedBy ? `✓ ${lead.claimedBy}` : "Claim"}</button>
        <span className="bb-leads-notes"><LeadCallNotesButton name={lead.name} hasCalls={hasCalls} onOpen={(button) => onOpenNotes(lead, button)} /></span>
        <button type="button" className={lead.isBooked ? "bb-leads-booked" : "bb-leads-primary"} disabled={bookingPending || !lead.sessionId} title={lead.isBooked ? "Unbook this lead" : lead.sessionId ? "Mark booked" : "This lead has no conversation yet, so it cannot be booked here"} onClick={() => lead.isBooked ? onUnbook(lead) : onBook(lead)}>{lead.isBooked ? `✓ Booked${lead.bookedByAgentName ? ` · ${firstName(lead.bookedByAgentName)}` : ""}` : "Mark booked"}</button>
      </div>

      <section className="bb-leads-card">
        <h3>Lead briefing</h3>
        <p>{lead.summary || lead.description || (lead.queue === "web" ? `Quote requested through ${lead.sourceLabel}.` : `${lead.sourceLabel} request: ${lead.detail}.`)}</p>
        <div className="bb-leads-quote">
          {lead.priceLabel ? <span>{lead.sourceLabel === "Thumbtack" ? "Lead price" : "Quote"} <strong>{lead.priceLabel}</strong></span> : null}
          <span className={`bb-leads-tag${tone && tone.tone !== "coming" ? " bb-leads-attn" : ""}`}>{tone?.badge ?? status.label}</span>
          <span className="bb-leads-muted">{status.label} {formatRelative(status.ts)}</span>
        </div>
        {chips.length ? <div className="bb-leads-chips">{chips.map((value) => <span key={value}>{value}</span>)}</div> : null}
      </section>

      <section className="bb-leads-card">
        <h3>Next action</h3>
        {entry ? <div className="bb-leads-strip"><LeadFollowUpStrip entry={entry} lead={lead} onSaved={onSaved} onNotice={onNotice} onLost={onLost} /></div>
          : <p className="bb-leads-muted">Calls and follow-ups show here once the lead list has loaded.</p>}
        <p className="bb-leads-muted">Owner: {lead.claimedBy ?? "Unclaimed"} · Received {formatRelative(lead.receivedAt ?? lead.ts)}{conversation?.calledAt ? ` · Called ${formatRelative(conversation.calledAt)}` : ""}</p>
      </section>

      <section className="bb-leads-card">
        <h3>Contact</h3>
        {lead.phone ? <div className="bb-leads-phone">
          <div><strong>{formatPhoneDisplay(lead.phone)}</strong><small>Customer phone · Provided by {lead.sourceLabel}</small></div>
          <span><button type="button" aria-label="Copy phone" onClick={() => copyPhone(lead.phone!)}>Copy</button><button type="button" aria-label={`Call ${lead.name} through office`} disabled={bridgePending} onClick={() => onBridge(lead)}>☎ Call</button></span>
        </div> : <p className="bb-leads-muted">No phone number yet.</p>}
        <dl className="bb-leads-dl">
          {lead.location ? <><dt>Location</dt><dd>{lead.location}</dd></> : null}
          {lead.address && lead.address !== lead.location ? <><dt>Address</dt><dd>{lead.address}</dd></> : null}
          {lead.requestedDates ? <><dt>Requested cleaning dates</dt><dd>{lead.requestedDates}</dd></> : null}
        </dl>
      </section>

      <section className="bb-leads-card">
        <h3>Lead info</h3>
        <dl className="bb-leads-dl">
          {lead.negotiationId ? <><dt>Negotiation ID</dt><dd>{lead.negotiationId}</dd></> : null}
          {lead.requestId ? <><dt>Request ID</dt><dd>{lead.requestId}</dd></> : null}
          {lead.customerId ? <><dt>Customer ID</dt><dd>{lead.customerId}</dd></> : null}
          {lead.category ? <><dt>Category</dt><dd>{lead.category}{lead.categoryId ? ` (${lead.categoryId})` : ""}</dd></> : null}
          {lead.status ? <><dt>Status</dt><dd>{lead.status}</dd></> : null}
          {lead.leadPrice ? <><dt>Thumbtack lead price</dt><dd>{lead.leadPrice}{nativeValue(lead.leadPriceBreakdown) ? ` · ${nativeValue(lead.leadPriceBreakdown)}` : ""}</dd></> : null}
          {lead.travelPreferences.length > 0 ? <><dt>Travel preferences</dt><dd>{lead.travelPreferences.join(", ")}</dd></> : null}
          {lead.pets ? <><dt>Pets</dt><dd>{lead.pets}</dd></> : null}
          {lead.createdAt ? <><dt>Thumbtack created at</dt><dd>{new Date(lead.createdAt).toLocaleString()}</dd></> : null}
          <dt>Source</dt><dd>{lead.sourceLabel}</dd>
        </dl>
      </section>

      {entry ? <section className="bb-leads-card bb-leads-history"><h3>Activity timeline</h3><LeadCallHistory entry={entry} /></section> : null}
      {lead.summary ? <section className="bb-leads-card"><h3>Customer request summary</h3><p>{lead.summary}</p></section> : null}
      {lead.description && lead.description !== lead.summary ? <section className="bb-leads-card"><h3>Original customer request</h3><p>{lead.description}</p></section> : null}
      {lead.proposedTimes.length > 0 ? <section className="bb-leads-card"><h3>Proposed time windows</h3><ul className="bb-leads-list">{lead.proposedTimes.map((time, index) => <li key={`${time.start}-${time.end}-${index}`}>{time.start ? new Date(time.start).toLocaleString() : ""}{time.end ? ` – ${new Date(time.end).toLocaleString()}` : ""}</li>)}</ul></section> : null}
      {lead.nativeDetails.length > 0 ? <section className="bb-leads-card"><h3>All Thumbtack request fields</h3><dl className="bb-leads-dl">{lead.nativeDetails.map((detail, index) => <Fragment key={`${detail.question}-${index}`}><dt>{detail.question || "Request detail"}</dt><dd>{detail.answer || "—"}</dd></Fragment>)}</dl></section> : null}
      {(lead.estimate || lead.attachments.length > 0 || lead.requestReviewLink || lead.refundRequestLink) ? <section className="bb-leads-card"><h3>Native payload references</h3><dl className="bb-leads-dl">
        {lead.estimate ? <><dt>Estimate</dt><dd>{nativeValue(lead.estimate)}</dd></> : null}
        {lead.attachments.length > 0 ? <><dt>Attachments</dt><dd>{nativeValue(lead.attachments)}</dd></> : null}
        {lead.requestReviewLink ? <><dt>Review link</dt><dd><a href={lead.requestReviewLink} target="_blank" rel="noreferrer">Open Thumbtack review</a></dd></> : null}
        {lead.refundRequestLink ? <><dt>Refund link</dt><dd><a href={lead.refundRequestLink} target="_blank" rel="noreferrer">Open refund request</a></dd></> : null}
      </dl></section> : null}
      <a className="bb-leads-crm" href={leadHref(lead)}>Open CRM ›</a>
    </div>
  </aside>;
}

function BaseboardLeadsPage() {
  const data = useBaseboardLeads();
  const { leads, board, smsInbox } = data;
  const [tab, setTab] = useState<LeadTab>("needs");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [lostUndo, setLostUndo] = useState<LeadLostUndo | null>(null);
  const [callNotesLead, setCallNotesLead] = useState<CommandLead | null>(null);
  const callNotesTrigger = useRef<HTMLButtonElement | null>(null);

  // Same list rules as the Command Chat Leads column: newest first, lost leads leave the list.
  const orderedLeads = useMemo(() => newestFirst(withoutLostLeads(leads, board)), [board, leads]);
  const followUps = useMemo(() => board ? followUpStream(orderedLeads, board) : null, [board, orderedLeads]);

  // Call notes: same availability check as Command Chat.
  const callNotesUtils = trpc.useUtils();
  const callNotesAvailabilityInput = useMemo(() => ({ leads: leads.map(lead => ({ key: String(lead.id), sessionId: lead.sessionId, phone: lead.phone })) }), [leads]);
  const callNotesAvailability = trpc.voice.getLeadCallNotesAvailability.useQuery(callNotesAvailabilityInput, {
    enabled: data.isAuthenticated && leads.length > 0, staleTime: 30_000, refetchOnWindowFocus: false, retry: false,
    trpc: { context: { batch: "background" } },
  });
  const callNotesAvailableById = new Map((callNotesAvailability.isError ? [] : (callNotesAvailability.data as { leads?: Array<{ key: string; hasCalls: boolean }> } | undefined)?.leads ?? []).map(item => [item.key, item.hasCalls]));

  // Tab alerts, as in Command Chat (owner-approved 2026-12-15): "All" blinks while a new lead has not been called or
  // texted by staff, "Needs you" while a lead that moved into "Needs you now" has not been. The page never switches tabs
  // by itself. A browser's first look starts with no blinks (for its first minute, while the lists load).
  const alertMemory = useRef<{ memory: LeadTabAlertMemory | null; warmUntil: number } | null>(null);
  const [newLeadAlertCount, setNewLeadAlertCount] = useState(0);
  const [followUpAlertCount, setFollowUpAlertCount] = useState(0);
  useEffect(() => {
    if (!board || !followUps) return;
    const storage = (() => { try { return window.localStorage; } catch { return null; } })();
    if (!alertMemory.current) {
      const stored = readLeadTabAlertMemory(storage);
      alertMemory.current = { memory: stored, warmUntil: stored ? 0 : Date.now() + 60_000 };
    }
    const nowMs = Date.now();
    const result = updateLeadTabAlerts(nowMs < alertMemory.current.warmUntil ? null : alertMemory.current.memory, {
      leads: orderedLeads.map((lead) => ({ key: String(lead.id), receivedAtMs: lead.receivedAt ?? lead.ts, entry: board.get(String(lead.id)) ?? null })),
      needingYou: followUps.now.flatMap((lead) => { const entry = board.get(String(lead.id)); return entry ? [{ key: String(lead.id), entry }] : []; }),
    }, nowMs);
    alertMemory.current.memory = result.memory;
    writeLeadTabAlertMemory(storage, result.memory);
    setNewLeadAlertCount(result.newLeadAlerts.length);
    setFollowUpAlertCount(result.followUpAlerts.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, leads]);

  const sources = useMemo(() => Array.from(new Set(orderedLeads.map((lead) => lead.sourceLabel).filter(Boolean))).sort(), [orderedLeads]);
  const term = search.trim().toLowerCase();
  const filter = (list: CommandLead[]) => list.filter((lead) => (source === "all" || lead.sourceLabel === source) && matchesSearch(lead, term));
  const isNew = (lead: CommandLead) => board?.get(String(lead.id))?.actNowReason === "new_not_called" && !lead.isBooked;
  const tabLeads: Record<LeadTab, CommandLead[]> = {
    needs: followUps?.now ?? [],
    coming: followUps?.upcoming ?? [],
    new: orderedLeads.filter(isNew),
    booked: orderedLeads.filter((lead) => lead.isBooked),
    all: orderedLeads,
  };
  const visible = filter(tabLeads[tab]);
  // Load speed (owner, 2026-12-17): the list shows LEADS_PAGE_SIZE leads at a time with "Show more", so a long list
  // opens fast. Counts, tabs, search and source filter still cover every lead; changing any of them starts again at the top.
  const [shownCount, setShownCount] = useState(LEADS_PAGE_SIZE);
  useEffect(() => { setShownCount(LEADS_PAGE_SIZE); }, [tab, term, source]);
  const shown = visible.slice(0, shownCount);
  const selected = selectedId === null ? null : leads.find((lead) => lead.id === selectedId) ?? null;
  const refreshBoard = data.refreshBoard;

  const activeCount = orderedLeads.filter((lead) => !lead.isBooked).length;
  const tiles = [
    { label: "Needs you now", value: followUps ? String(followUps.now.length) : "—" },
    { label: "Active leads", value: String(activeCount) },
    { label: "Coming up", value: followUps ? String(followUps.upcoming.length) : "—" },
    { label: "Booked", value: String(tabLeads.booked.length) },
  ];
  const emptyText: Record<LeadTab, string> = {
    needs: "No replies, missed calls, follow-ups or calls due right now.",
    coming: "No follow-ups or callbacks set for later.",
    new: "No new leads waiting for a first call.",
    booked: "No booked leads in the list.",
    all: "No leads in this queue.",
  };

  const rowTag = (lead: CommandLead) => {
    const entry = board?.get(String(lead.id)) ?? null;
    const status = leadCardStatus(lead, smsInbox);
    const tone = status.kind === "booked" ? null : leadCardTone(entry);
    const sub = entry?.group === "act_now" && entry.waitingSinceMs !== null ? waitingLabel(entry.waitingSinceMs, Date.now())
      : lead.priceLabel ?? `${status.label} ${formatRelative(status.ts)}`;
    return { label: tone?.badge ?? status.label, attn: Boolean(tone && tone.tone !== "coming"), hot: tone?.tone === "hot", sub, entry, status };
  };

  return <BbShell active="leads">
    <section className="bb-leads">
      <div className="bb-leads-head">
        <div><h1>Leads</h1><p className="bb-leads-muted">AI manages the follow-up. Your team closes the sale.</p></div>
        <a className="bb-leads-btn" href={LEAD_STRATEGY_HREF}>Lead strategy ↗</a>
      </div>
      <div className="bb-leads-metrics">
        {tiles.map((tile) => <div className="bb-leads-tile" key={tile.label}><span className="bb-leads-muted">{tile.label}</span><strong>{tile.value}</strong></div>)}
      </div>
      <div className="bb-leads-line">
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search leads…" aria-label="Search leads" />
        <select value={source} onChange={(event) => setSource(event.target.value)} aria-label="Lead source">
          <option value="all">All sources</option>
          {sources.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {lostUndo ? <div className="bb-leads-undo"><LeadLostUndoBar key={lostUndo.sessionId} undo={lostUndo} onClose={() => setLostUndo(null)} onSaved={refreshBoard} onNotice={data.showNotice} /></div> : null}
      <div className="bb-leads-tabs" role="tablist" aria-label="Lead views">
        {LEAD_TABS.map((item) => {
          const flashing = (item.key === "all" && newLeadAlertCount > 0) || (item.key === "needs" && followUpAlertCount > 0);
          const alertNote = item.key === "all" && newLeadAlertCount ? `, ${newLeadAlertCount} new not called or texted yet` : item.key === "needs" && followUpAlertCount ? `, ${followUpAlertCount} new needing you` : "";
          return <button type="button" role="tab" key={item.key} aria-selected={tab === item.key} aria-label={`${item.label}: ${tabLeads[item.key].length}${alertNote}`} className={`${tab === item.key ? "is-active" : ""}${flashing ? " bb-leads-flash" : ""}`.trim() || undefined} onClick={() => setTab(item.key)}>
            {item.label} · {item.key === "needs" || item.key === "coming" ? (followUps ? tabLeads[item.key].length : "…") : tabLeads[item.key].length}
          </button>;
        })}
      </div>
      {data.leadsLoading && !leads.length ? <BbLoadingRows label="Loading leads…" />
        : data.leadsError && !leads.length ? <p className="bb-leads-muted" role="alert">Leads could not be loaded. <button type="button" className="bb-leads-btn" onClick={data.retryLeads}>Try again</button></p>
        : !data.isAuthenticated ? <p className="bb-leads-muted">Sign in to see leads. <a href="/admin/command-chat">Open Command Chat to sign in</a>.</p>
        : visible.length ? <div className="bb-leads-rows">
          {shown.map((lead) => {
            const tag = rowTag(lead);
            const conversation = leadCardConversation(lead, smsInbox);
            return <div key={lead.id} className={`bb-leads-row${selectedId === lead.id ? " is-selected" : ""}${tag.hot ? " is-warning" : ""}`} role="button" tabIndex={0} aria-label={`Open ${lead.name}`} onClick={() => setSelectedId(lead.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedId(lead.id); } }}>
              <span className="bb-leads-avatar" aria-hidden="true">{initialsOf(lead.name)}</span>
              <div className="bb-leads-rowmain">
                <strong>{lead.name}{lead.unlisted ? <i className="bb-leads-found" title={FOUND_LEAD_HINT}>{FOUND_LEAD_LABEL}</i> : null}</strong>
                <div className="bb-leads-sub">{[leadSubtitle(lead), lead.location].filter(Boolean).join(" · ")}</div>
                <div className="bb-leads-sub">{[`${tag.status.label} ${formatRelative(tag.status.ts)}`, `Received ${formatRelative(lead.receivedAt ?? lead.ts)}`, conversation?.calledAt ? `Called ${formatRelative(conversation.calledAt)}` : null, lead.phone ? formatPhoneDisplay(lead.phone) : null, lead.claimedBy ? `Claimed by ${firstName(lead.claimedBy)}` : "Unclaimed"].filter(Boolean).join(" · ")}</div>
              </div>
              <div className="bb-leads-rowside">
                <span className={`bb-leads-tag${tag.attn ? " bb-leads-attn" : ""}${tag.hot ? " bb-leads-hot" : ""}`}>{tag.label}</span>
                <div className="bb-leads-sub">{tag.sub}</div>
              </div>
              <span className="bb-leads-chevron" aria-hidden="true">›</span>
            </div>;
          })}
          {visible.length > shown.length ? <div className="bb-leads-more">
            <span className="bb-leads-muted">Showing {shown.length} of {visible.length}</span>
            <button type="button" className="bb-leads-btn" onClick={() => setShownCount((count) => count + LEADS_PAGE_SIZE)}>Show {Math.min(LEADS_PAGE_SIZE, visible.length - shown.length)} more</button>
          </div> : null}
        </div>
        : <div className="bb-leads-rows"><p className="bb-leads-empty">{term || source !== "all" ? "No leads match this search." : emptyText[tab]}</p></div>}
      <p className="bb-leads-foot">{board ? "Newest first · Needs you: replies, missed calls and calls due" : "Quote forms and Thumbtack · newest first"}</p>
    </section>

    {selected ? <LeadPanel lead={selected} entry={board?.get(String(selected.id)) ?? null} smsInbox={smsInbox} hasCalls={callNotesAvailableById.get(String(selected.id)) ?? null}
      claimPending={data.claimPending} bookingPending={data.bookingPending} bridgePending={data.callPending}
      onClose={() => setSelectedId(null)} onClaim={data.claimLead} onUnclaim={(lead) => void data.unclaimLead(lead)} onBook={data.requestLeadBooked} onUnbook={(lead) => void data.unbookLead(lead)}
      onText={data.openText} onBridge={(lead) => void data.testBridge(lead)} onOpenNotes={(lead, button) => { callNotesTrigger.current = button; setCallNotesLead(lead); }}
      onSaved={refreshBoard} onNotice={data.showNotice} onLost={setLostUndo} /> : null}

    {data.leadBookingDraft ? <BookingAmountDialog lead={data.leadBookingDraft.lead} amount={data.leadBookingDraft.amount} error={data.leadBookingDraft.error} pending={data.bookingPending} onAmount={data.setBookingAmount} onClose={data.cancelBooking} onSubmit={() => { void data.confirmLeadBooked(); }} /> : null}
    {callNotesLead ? <LeadCallNotesDialog lead={callNotesLead} onClose={() => { setCallNotesLead(null); void callNotesUtils.voice.getLeadCallNotesAvailability.invalidate(callNotesAvailabilityInput); }} returnFocus={() => callNotesTrigger.current?.focus()} /> : null}
    {data.notice ? <div className="bb-leads-notice" role="status" onClick={data.clearNotice}>{data.notice}</div> : null}

    {/* Text: the same Command Chat text conversation panel. Its styles need a Command Chat ancestor, so it is drawn in a
        thin wrapper on the page body that takes no space and has no background of its own. */}
    {data.text ? createPortal(<div className="ccc-app ccc-live bb-root bb-leads-text" style={{ position: "fixed", inset: 0, height: 0, minHeight: 0, overflow: "visible", background: "transparent", zIndex: 60 }}>
      {/* The text panel needs the same customer-task provider Command Chat wraps it in. */}
      <ClaudeCustomerTasksProvider callerId={data.callerId}>
        <SmsConversationDrawer {...data.text} onNotice={data.showNotice} onOpenLeadDetails={(lead) => { data.closeText(); setSelectedId(lead.id); }} onSessionResolved={data.textSessionResolved} onClose={data.closeText} />
      </ClaudeCustomerTasksProvider>
    </div>, document.body) : null}
  </BbShell>;
}

export default function BaseboardLeads() {
  return <AdminPageGuard pageId="leads"><BaseboardLeadsPage /></AdminPageGuard>;
}
