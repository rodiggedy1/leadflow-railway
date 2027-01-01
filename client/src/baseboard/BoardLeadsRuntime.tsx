// Leads side panel and new-lead alert (owner-approved 2026-12-21, demo "Leads side panel"). Loaded by the Baseboard shell
// for the person signed in, on every Baseboard page and board, after the page itself has shown.
//
// Everything a lead can do here is the Leads page's own code: the leads and every action come from useBaseboardLeads
// (Command Chat's lead list and actions, line for line), the follow-up strip (Log call, Follow up, Done, Lost), the Undo
// bar, the details popup, the booking box, the call notes and the text conversation are the same components the Leads
// page uses. Nothing here sends a text or places a call by itself: only the buttons the staff member presses do.
//
// The new-lead alert (owner decisions 2026-12-21): everyone signed in sees it; it rings again every minute until someone
// claims the lead; it still rings when the AI has already texted the lead. It disappears for everyone once the lead is
// claimed, booked or closed. "Hide for me" hides it in this browser only.
import { LEAD_SOUND_ON } from "@/lib/alertSounds";
import { InArrivalSlot } from "./arrivalStack";
import { BbCard, CardList, LATEST_CARDS, cardListLabel } from "./cardLook";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Eye, MessageSquare, Phone, RefreshCw, X } from "lucide-react";
import { useBaseboardLeads, type CommandLead } from "./useBaseboardLeads";
import {
  FOUND_LEAD_HINT, FOUND_LEAD_LABEL, LeadFollowUpStrip, LeadLostUndoBar, waitingLabel,
  type LeadBoardEntry, type LeadLostUndo,
} from "@/components/LeadFollowUp";
import { followUpWhen, thumbtackMark } from "@/components/leadFollowUpModel";
import { LeadCallNotesDialog } from "@/components/LeadCallNotes";
import { SmsConversationDrawer, firstName, formatPhoneDisplay, formatRelative, leadCardStatus } from "@/pages/CommandChatExactLive";
import { BookingAmountDialog, LEADS_PAGE_SIZE, LeadPanel } from "@/pages/BaseboardLeads";
import { useDesktopAlerts } from "@/components/CommandChatSlack";
import { ClaudeCustomerTasksProvider } from "@/components/ClaudeCustomerTasks";
import { trpc } from "@/lib/trpc";
import { BB_SIDEBAR_ITEMS } from "./shellModel";
import { teammatePhoto } from "./boardRoom";
import {
  clockText, clockTone, hideAlarmLead, leadCameIn, leadDueAt, leadInitials, leadOpenForAlarm, leadReceivedAt, leadRowStatus, leadRowWaiting, leadSourceTone, leadTown,
  leadsButtonCount, leadsPanelLists, personPhoto, readLastRing, readNewLeadAlarm, shouldRing, updateNewLeadAlarm,
  writeLastRing, writeNewLeadAlarm, type LeadsPanelTab, type NewLeadAlarmMemory,
} from "./leadsPanelModel";
import "@/baseboard/baseboard-leads-reuse.css";
import "@/baseboard/baseboard-leads-text.css";
import "./baseboard-tasks-panel.css";
import "./baseboard-leads-panel.css";

const LEADS_PAGE_HREF = BB_SIDEBAR_ITEMS.find((item) => item.key === "leads")?.href ?? "/admin/leads-board";
/** The same "mute" switch Command Chat's sounds use. */
const MUTE_KEY = "ops_notification_muted";
const TITLE_PREFIX = "🔔 New lead · ";

// ── One clock for every waiting timer on the screen (one timer, not one per row) ─────────────────────────────────
const tickers = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
function subscribeTick(onTick: () => void) {
  tickers.add(onTick);
  if (!tickTimer) tickTimer = setInterval(() => tickers.forEach((tick) => tick()), 1000);
  return () => { tickers.delete(onTick); if (!tickers.size && tickTimer) { clearInterval(tickTimer); tickTimer = null; } };
}
function useSecondNow(): number {
  return useSyncExternalStore(subscribeTick, () => Math.floor(Date.now() / 1000), () => Math.floor(Date.now() / 1000)) * 1000;
}

function WaitClock({ since, label = "Waiting since it came in" }: { since: number; label?: string }) {
  const now = useSecondNow();
  const waited = Math.max(0, now - since);
  return <span className={`bb-lp-clock is-${clockTone(waited)}`} title={label}>{clockText(waited)}</span>;
}

// ── Sound (the two-note chime from the demo; no sound file) ───────────────────────────────────────────────────
let audioContext: AudioContext | null = null;
function playChime() {
  if (!LEAD_SOUND_ON) return;
  try {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    audioContext = audioContext ?? new Context();
    if (audioContext.state === "suspended") void audioContext.resume().catch(() => undefined);
    const start = audioContext.currentTime;
    for (const [frequency, delay] of [[880, 0], [1175, 0.16]] as const) {
      const oscillator = audioContext.createOscillator(), gain = audioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start + delay);
      gain.gain.linearRampToValueAtTime(0.18, start + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + delay + 0.5);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(start + delay);
      oscillator.stop(start + delay + 0.55);
    }
  } catch { /* no sound in this browser: the alert still shows */ }
}

const storageOf = () => { try { return window.localStorage; } catch { return null; } };
const muted = () => { try { return window.localStorage.getItem(MUTE_KEY) === "true"; } catch { return false; } };

/** This browser's alert memory between pages (kept in browser storage too, so every tab shares it). */
let alarmMemory: NewLeadAlarmMemory | null = null;
/** The very first look in a browser waits a minute (while the lists load) before anything can ring. */
let alarmWarmUntil: number | null = null;

/** One ring, unless another tab of this browser just rang. Returns whether this tab rang. */
function ringOnce(fresh: number, ringing: number): boolean {
  const storage = storageOf();
  const now = Date.now();
  if (!shouldRing({ ringing, fresh, lastRingAt: readLastRing(storage), nowMs: now })) return false;
  writeLastRing(storage, now);
  if (!muted()) playChime();
  return true;
}

function homeSize(lead: CommandLead) {
  return lead.homeSize || (lead.bedrooms && lead.bathrooms ? `${lead.bedrooms} bd ${lead.bathrooms} ba` : lead.rooms);
}
/** "Deep clean · 3 bd 2 ba · Sat Dec 27 · $240" */
function leadWhat(lead: CommandLead) {
  return [lead.serviceType || lead.detail, homeSize(lead), lead.requestedDates, lead.priceLabel].filter(Boolean).join(" · ");
}

function SourceFace({ lead, big = false }: { lead: CommandLead; big?: boolean }) {
  return <span className={`bb-lp-av is-${leadSourceTone(lead.sourceLabel)}${big ? " is-big" : ""}`} aria-hidden="true">{leadInitials(lead.name)}</span>;
}

/** Who has the lead: their profile photo (initials only when they have none). */
function PersonFace({ name, mine = false, photoFor }: { name: string; mine?: boolean; photoFor: (name: string) => string | null }) {
  const photo = photoFor(name);
  return photo ? <img className={mine ? "is-mine" : undefined} src={photo} alt="" aria-hidden="true" />
    : <span className={`bb-tp-ini${mine ? " is-mine" : ""}`} aria-hidden="true">{leadInitials(name)}</span>;
}

/** Who claimed the lead, at the right end of its card: their photo and first name ("You" for the person signed in). */
function LeadClaimer({ lead, callerName, photoFor }: { lead: CommandLead; callerName: string; photoFor: (name: string) => string | null }) {
  if (!lead.claimedBy) return null;
  const mine = lead.claimedBy === callerName;
  return <span className="bb-tp-whoname" title={mine ? "You" : lead.claimedBy} aria-label={`Claimed by ${mine ? "you" : lead.claimedBy}`}><PersonFace name={lead.claimedBy} mine={mine} photoFor={photoFor} /><span className="bb-lp-ownname">{mine ? "You" : firstName(lead.claimedBy)}</span></span>;
}

type RowMode = "follow" | "coming" | "all";

function LeadRow({ lead, entry, mode, index, expanded, onToggle, callerName, photoFor, data, onDetails, onLost }: {
  lead: CommandLead; entry: LeadBoardEntry | null; mode: RowMode; index: number; expanded: boolean; onToggle: () => void; callerName: string; photoFor: (name: string) => string | null;
  data: ReturnType<typeof useBaseboardLeads>; onDetails: (lead: CommandLead) => void; onLost: (undo: LeadLostUndo | null) => void;
}) {
  const status = leadCardStatus(lead, data.smsInbox);
  const mine = Boolean(lead.claimedBy) && lead.claimedBy === callerName;
  const rowClaim = !lead.claimedBy && !lead.isBooked;
  const now = Date.now();
  // Status as a coloured dot and word (or "Maya texted" with her photo), the source and the town; the time turns red only
  // while the lead waits on us and nobody has claimed it (owner-approved 2026-12-21).
  const statusInput = { booked: lead.isBooked, claimed: Boolean(lead.claimedBy), textKind: status.kind, entry };
  const rowStatus = leadRowStatus({ ...statusInput, dueLabel: followUpWhen(leadDueAt(lead, entry), now) });
  const waiting = leadRowWaiting(statusInput);
  const town = leadTown(lead.location);
  const timeText = mode === "follow" ? (entry?.actNowReason === "replied" || entry?.actNowReason === "missed_call"
      ? `waiting ${waitingLabel(entry.waitingSinceMs ?? leadReceivedAt(lead), now)}` : `Due ${followUpWhen(leadDueAt(lead, entry), now)}`)
    : mode === "coming" ? followUpWhen(leadDueAt(lead, entry), now)
    : formatRelative(leadReceivedAt(lead));
  const mayaPhoto = teammatePhoto("Maya");
  const what = leadWhat(lead);
  // The home size is already on the line under the name; the dates stay in the opened card because that line can be cut off.
  const facts = [lead.requestedDates, leadCameIn(leadReceivedAt(lead), now)].filter(Boolean) as string[];
  const quote = lead.summary || lead.description || "";
  // Thumbtack cards (owner-approved 2026-12-24): "Bought" (green) or "Not bought" (grey), same rule as "Leads right now".
  const bought = thumbtackMark(entry);
  // Card look (owner-approved 2026-12-31, demo "full panels"): the same card as the new-lead alert. Green ring while nobody
  // has the lead (or Thumbtack bought it); a plain card once it is claimed or booked; a grey card for "Not bought".
  const tag = bought ? <span className={`bb-acard-tag${bought.tone === "bought" ? " is-lead" : ""}`}>{bought.label}</span>
    : lead.isBooked ? <span className="bb-acard-tag">Booked</span>
    : rowClaim ? <span className="bb-acard-tag is-lead">New lead</span> : null;
  const ring = bought ? bought.tone === "bought" : rowClaim;
  const textButton = lead.phone ? <button type="button" onClick={() => data.openText(lead)}><MessageSquare aria-hidden="true" />Text</button> : null;
  // Closed: Call and Claim (Text once someone has it). Opened: every action the row had, in one row.
  const second = rowClaim ? <button type="button" className={lead.phone ? undefined : "is-primary"} disabled={data.claimPending} title={`Claim ${lead.name}`} onClick={() => data.claimLead(lead)}>Claim</button>
    : textButton ?? <button type="button" onClick={() => onDetails(lead)}><Eye aria-hidden="true" />Details</button>;
  return (
    <li className={`bb-pcard bb-lp-pcard${ring ? "" : " is-quiet"}${bought ? ` is-tt-${bought.tone}` : ""}`}>
      <BbCard tone="lead" index={index} open={expanded} onToggle={onToggle} label={`Lead: ${lead.name}`}
        face={<SourceFace lead={lead} />} name={lead.name} tag={tag}
        when={<span className={waiting ? "is-late" : undefined}>{timeText}</span>}
        side={<LeadClaimer lead={lead} callerName={callerName} photoFor={photoFor} />}
        line={what || lead.sourceLabel}
        sub={<>
          {rowStatus.kind === "ai"
            ? <>{mayaPhoto ? <img className="bb-lp-aiface" src={mayaPhoto} alt="" aria-hidden="true" /> : null}<span className="bb-lp-ai">{rowStatus.label}</span></>
            : <span className={`bb-lp-st is-${rowStatus.tone}`}>{rowStatus.label}</span>}
          <span className="bb-lp-where" title={lead.unlisted ? FOUND_LEAD_HINT : undefined}>{`· ${[lead.sourceLabel, rowStatus.kind !== "ai" ? town : "", lead.unlisted ? FOUND_LEAD_LABEL : ""].filter(Boolean).join(" · ")}`}</span>
        </>}
        more={<>
          <dl className="bb-acard-facts">
            {lead.phone ? <><dt>Phone</dt><dd>{formatPhoneDisplay(lead.phone)}</dd></> : null}
            {facts.map((fact, at) => <React.Fragment key={fact}><dt>{at === facts.length - 1 ? "Came in" : "Dates"}</dt><dd>{fact}</dd></React.Fragment>)}
          </dl>
          {quote ? <p className="bb-acard-quote">{quote.length > 400 ? `${quote.slice(0, 400).trimEnd()}…` : quote}</p> : null}
          {entry ? <div className="bb-leads-strip"><LeadFollowUpStrip entry={entry} lead={lead} onSaved={data.refreshBoard} onNotice={data.showNotice} onLost={onLost} /></div> : null}
        </>}
        buttons={<>
          {lead.phone ? <button type="button" className="is-primary" disabled={data.callPending} aria-label={`Call ${lead.name} through office`} onClick={() => void data.callLead(lead)}><Phone aria-hidden="true" />{data.callPending ? "Starting…" : "Call"}</button> : null}
          {second}
          {expanded ? <>
            {rowClaim ? textButton : null}
            <button type="button" disabled={data.bookingPending || !lead.sessionId} title={lead.isBooked ? "Unbook this lead" : lead.sessionId ? "Mark booked" : "This lead has no conversation yet, so it cannot be booked here"}
              onClick={() => lead.isBooked ? void data.unbookLead(lead) : data.requestLeadBooked(lead)}>{lead.isBooked ? `✓ Booked${lead.bookedByAgentName ? ` · ${firstName(lead.bookedByAgentName)}` : ""}` : "Book"}</button>
            {rowClaim || lead.phone ? <button type="button" onClick={() => onDetails(lead)}><Eye aria-hidden="true" />Details</button> : null}
            {/* Unclaim (or claim a booked lead, which has no Claim button). */}
            {lead.claimedBy || !rowClaim ? <button type="button" className="bb-acard-link" disabled={data.claimPending}
              title={lead.claimedBy ? `Unclaim lead from ${lead.claimedBy}` : "Claim lead"}
              onClick={() => lead.claimedBy ? void data.unclaimLead(lead) : data.claimLead(lead)}>{lead.claimedBy ? `✓ ${mine ? "You" : firstName(lead.claimedBy)} · Unclaim` : "Claim"}</button> : null}
          </> : null}
        </>} />
    </li>
  );
}

function NewLeadAlert({ leads, index, taken, photoFor, onNext, onClaimCall, onClaimText, onView, onHide, claimPending }: {
  leads: CommandLead[]; index: number; taken: { by: string; who: string; name: string } | null; photoFor: (name: string) => string | null; onNext: () => void;
  onClaimCall: (lead: CommandLead) => void; onClaimText: (lead: CommandLead) => void; onView: (lead: CommandLead) => void; onHide: (lead: CommandLead) => void;
  claimPending: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (taken) {
    return <div className="bb-lp-alert" role="status"><div className="bb-lp-acard"><div className="bb-lp-taken"><PersonFace name={taken.who} photoFor={photoFor} />Taken by {taken.by} · {taken.name}</div></div></div>;
  }
  const lead = leads[index] ?? leads[0];
  if (!lead) return null;
  // Card look (owner-approved 2026-12-31): the same card as texts and tasks, with a green ring and a New lead tag. Same
  // four actions as before: Claim & call, Claim & text (or Claim without a phone), View and Hide for me (the ×).
  return (
    <div className="bb-lp-alert" role="alertdialog" aria-label={`New lead: ${lead.name}`}>
      <BbCard tone="lead" open={open} onToggle={() => setOpen((value) => !value)} label={`New lead from ${lead.sourceLabel}: ${lead.name}`}
        face={<SourceFace lead={lead} />} name={lead.name} tag={<span className="bb-acard-tag is-lead">New lead</span>}
        when={<WaitClock since={leadReceivedAt(lead)} />} line={leadWhat(lead) || lead.sourceLabel}
        more={<>
          <dl className="bb-acard-facts">
            <dt>Source</dt><dd>{lead.sourceLabel}</dd>
            {lead.location ? <><dt>Where</dt><dd>{lead.location}</dd></> : null}
            {lead.phone ? <><dt>Phone</dt><dd>{formatPhoneDisplay(lead.phone)}</dd></> : null}
          </dl>
          <div className="bb-acard-small">
            <button type="button" onClick={() => onView(lead)}>View</button>
            <button type="button" onClick={() => onHide(lead)}>Hide for me</button>
          </div>
          <p className="bb-acard-note bb-lp-afoot">Rings again every minute until someone claims it · everyone signed in sees this</p>
        </>}
        buttons={<>
          {lead.phone ? <button type="button" className="is-primary" disabled={claimPending} onClick={() => onClaimCall(lead)}><Phone aria-hidden="true" />Claim &amp; call</button> : null}
          {lead.phone ? <button type="button" disabled={claimPending} onClick={() => onClaimText(lead)}><MessageSquare aria-hidden="true" />Claim &amp; text</button>
            : <button type="button" className="is-primary" disabled={claimPending} onClick={() => onClaimCall(lead)}>Claim</button>}
          {leads.length > 1 ? <button type="button" className="bb-acard-link" onClick={onNext} aria-label={`${leads.length - 1} more new leads, show the next one`}>+{leads.length - 1} more</button> : null}
        </>}
        onClose={() => onHide(lead)} closeLabel="Hide for me" />
    </div>
  );
}

/** One lead in the Leads button's latest-10 list: Call (the office call, as on the lead row) and Claim; a click opens the
 *  lead's facts with Text and Details (the existing details popup, which has every other lead action). */
function LeadCard({ lead, index, open, onToggle, data, callerName, photoFor, onDetails }: {
  lead: CommandLead; index: number; open: boolean; onToggle: () => void; data: ReturnType<typeof useBaseboardLeads>; callerName: string;
  photoFor: (name: string) => string | null; onDetails: (lead: CommandLead) => void;
}) {
  const now = Date.now();
  const mine = Boolean(lead.claimedBy) && lead.claimedBy === callerName;
  const claimable = !lead.claimedBy && !lead.isBooked;
  // Who claimed it shows as their photo and name (owner, 2027-01-01: "if you claim should be able to see your photo").
  const tag = lead.isBooked ? <span className="bb-acard-tag">Booked</span>
    : lead.claimedBy ? null
    : <span className="bb-acard-tag is-lead">New lead</span>;
  return (
    <BbCard tone="lead" index={index} open={open} onToggle={onToggle} label={`Lead: ${lead.name}`}
      face={<SourceFace lead={lead} />} name={lead.name} tag={tag} when={formatRelative(leadReceivedAt(lead))} line={leadWhat(lead) || lead.sourceLabel}
      side={<LeadClaimer lead={lead} callerName={callerName} photoFor={photoFor} />}
      more={<>
        <dl className="bb-acard-facts">
          <dt>Source</dt><dd>{lead.sourceLabel}</dd>
          {lead.location ? <><dt>Where</dt><dd>{lead.location}</dd></> : null}
          {lead.phone ? <><dt>Phone</dt><dd>{formatPhoneDisplay(lead.phone)}</dd></> : null}
          {lead.requestedDates ? <><dt>Dates</dt><dd>{lead.requestedDates}</dd></> : null}
          <dt>Came in</dt><dd>{leadCameIn(leadReceivedAt(lead), now)}</dd>
          {lead.claimedBy ? <><dt>Claimed</dt><dd>{mine ? "You" : lead.claimedBy}</dd></> : null}
        </dl>
        <div className="bb-acard-small">
          {lead.phone ? <button type="button" onClick={() => data.openText(lead)}>Text</button> : null}
          <button type="button" onClick={() => onDetails(lead)}>Details</button>
        </div>
      </>}
      buttons={<>
        {lead.phone ? <button type="button" className="is-primary" disabled={data.callPending} aria-label={`Call ${lead.name} through office`} onClick={() => void data.callLead(lead)}><Phone aria-hidden="true" />{data.callPending ? "Starting…" : "Call"}</button> : null}
        {claimable ? <button type="button" className={lead.phone ? undefined : "is-primary"} disabled={data.claimPending} title={`Claim ${lead.name}`} onClick={() => data.claimLead(lead)}>Claim</button>
          : lead.phone ? <button type="button" onClick={() => data.openText(lead)}><MessageSquare aria-hidden="true" />Text</button> : <button type="button" onClick={() => onDetails(lead)}>Details</button>}
      </>} />
  );
}

/** waitingSince: when the oldest new lead nobody has claimed came in (the top bar shows how long it has waited). */
export type LeadsSummary = { count: number; ringing: boolean; waitingSince: number | null };

/** `listOpen`: the top bar's Leads button slid in the latest 10 leads as cards (owner-approved 2026-12-31, "Build the card
 *  look"); "All leads" there opens this panel as before. */
export default function BoardLeadsRuntime({ open, onOpen, onClose, onSummary, listOpen, onCloseList }: {
  open: boolean; onOpen: () => void; onClose: () => void; onSummary: (summary: LeadsSummary) => void; listOpen: boolean; onCloseList: () => void;
}) {
  const data = useBaseboardLeads();
  const { leads, board, callerName } = data;
  const lists = useMemo(() => leadsPanelLists(leads, board), [board, leads]);
  const count = leadsButtonCount(lists);
  const entryOf = useCallback((lead: CommandLead) => board?.get(String(lead.id)) ?? null, [board]);
  // Teammates' photos: the same list (and cache) the top bar and boards use.
  const photos = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, { retry: false, throwOnError: false, refetchOnWindowFocus: false, staleTime: 5 * 60_000 });
  const photoMap = (photos.data as { photos?: Record<string, string | null> } | undefined)?.photos;
  const photoFor = useCallback((name: string) => personPhoto(photoMap, name) ?? teammatePhoto(name), [photoMap]);

  // ── Panel state ────────────────────────────────────────────────────────────────────────────────────────
  const [tab, setTab] = useState<LeadsPanelTab>("all");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [shownCount, setShownCount] = useState(LEADS_PAGE_SIZE);
  const [lostUndo, setLostUndo] = useState<LeadLostUndo | null>(null);
  const [detailsId, setDetailsId] = useState<number | null>(null);
  const [callNotesLead, setCallNotesLead] = useState<CommandLead | null>(null);
  const [cardOpenId, setCardOpenId] = useState<number | null>(null);
  const callNotesTrigger = useRef<HTMLButtonElement | null>(null);
  const details = detailsId === null ? null : leads.find((lead) => lead.id === detailsId) ?? null;
  const lastActionAt = useRef(0);
  const acted = () => { lastActionAt.current = Date.now(); };

  // ── New-lead alert ─────────────────────────────────────────────────────────────────────────────────────
  const [ringingKeys, setRingingKeys] = useState<string[]>([]);
  const [alertIndex, setAlertIndex] = useState(0);
  const [taken, setTaken] = useState<{ by: string; who: string; name: string } | null>(null);
  const claimedHere = useRef(new Set<string>());
  const desktop = useDesktopAlerts(data.showNotice);
  const notifyDesktop = desktop.notify;
  const leadByKey = useMemo(() => new Map(leads.map((lead) => [String(lead.id), lead])), [leads]);
  const ringingLeads = useMemo(() => ringingKeys.map((key) => leadByKey.get(key)).filter((lead): lead is CommandLead => Boolean(lead)), [leadByKey, ringingKeys]);

  useEffect(() => {
    if (!data.isAuthenticated || data.leadsLoading) return;
    const storage = storageOf();
    const nowMs = Date.now();
    const stored = readNewLeadAlarm(storage) ?? alarmMemory;
    if (alarmWarmUntil === null) alarmWarmUntil = stored ? 0 : nowMs + 60_000;
    const result = updateNewLeadAlarm(nowMs < alarmWarmUntil ? null : stored, leads.map((lead) => ({
      key: String(lead.id), receivedAtMs: leadReceivedAt(lead), phone: lead.phone, open: leadOpenForAlarm(lead, board?.get(String(lead.id))),
    })), nowMs);
    alarmMemory = result.memory;
    writeNewLeadAlarm(storage, result.memory);
    setRingingKeys((current) => current.length === result.ringing.length && current.every((key, index) => key === result.ringing[index]) ? current : result.ringing);
    if (result.fresh.length && ringOnce(result.fresh.length, result.ringing.length)) {
      for (const key of result.fresh.slice(0, 3)) {
        const lead = leads.find((item) => String(item.id) === key);
        if (lead) notifyDesktop({ title: "New lead", body: [lead.name, lead.sourceLabel, leadWhat(lead)].filter(Boolean).join(" · "), tag: `cmd-lead-${lead.id}`, onClick: () => { setTab("all"); setExpandedId(lead.id); onOpen(); } });
      }
    }
  }, [board, data.isAuthenticated, data.leadsLoading, leads, notifyDesktop, onOpen]);

  // A new lead rings once when it comes in. No repeat ring while it waits (owner, 2026-12-26: "you can turn this off").
  const ringingCount = ringingLeads.length;

  // While the tab is in the background and a lead is ringing, the tab title says so.
  useEffect(() => {
    const strip = () => { if (document.title.startsWith(TITLE_PREFIX)) document.title = document.title.slice(TITLE_PREFIX.length); };
    if (!ringingCount) { strip(); return; }
    const sync = () => {
      if (document.visibilityState === "hidden") { if (!document.title.startsWith(TITLE_PREFIX)) document.title = TITLE_PREFIX + document.title; }
      else strip();
    };
    sync();
    const timer = setInterval(sync, 2_000);
    document.addEventListener("visibilitychange", sync);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", sync); strip(); };
  }, [ringingCount]);

  // A teammate claimed a ringing lead: "Taken by …" for a moment, then the alert moves on.
  const previousRinging = useRef<CommandLead[]>([]);
  const takenTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (takenTimer.current) clearTimeout(takenTimer.current); }, []);
  useEffect(() => {
    const before = previousRinging.current;
    previousRinging.current = ringingLeads;
    const gone = before.filter((lead) => !ringingLeads.some((item) => item.id === lead.id));
    for (const lead of gone) {
      const current = leadByKey.get(String(lead.id));
      if (current?.claimedBy && current.claimedBy !== callerName && !claimedHere.current.has(String(lead.id))) {
        setTaken({ by: firstName(current.claimedBy), who: current.claimedBy, name: current.name });
        if (takenTimer.current) clearTimeout(takenTimer.current);
        takenTimer.current = setTimeout(() => setTaken(null), 3_000);
        break;
      }
    }
  }, [callerName, leadByKey, ringingLeads]);
  useEffect(() => { if (alertIndex >= ringingLeads.length && alertIndex !== 0) setAlertIndex(0); }, [alertIndex, ringingLeads.length]);

  const hideForMe = (lead: CommandLead) => {
    const storage = storageOf();
    const key = String(lead.id);
    const memory = readNewLeadAlarm(storage) ?? alarmMemory;
    if (memory) { alarmMemory = hideAlarmLead(memory, key, Date.now()); writeNewLeadAlarm(storage, alarmMemory); }
    setRingingKeys((current) => current.filter((item) => item !== key));
  };
  const focusLead = (lead: CommandLead) => {
    setTab("all");
    setExpandedId(lead.id);
    onOpen();
  };
  const claimFromAlert = (lead: CommandLead) => { acted(); claimedHere.current.add(String(lead.id)); data.claimLead(lead); };

  const waitingSince = ringingLeads.length ? Math.min(...ringingLeads.map(leadReceivedAt)) : null;
  useEffect(() => { onSummary({ count, ringing: ringingCount > 0, waitingSince }); }, [count, onSummary, ringingCount, waitingSince]);

  // Escape closes the panel, except while a popup, the details or the text conversation is open.
  useEffect(() => {
    if (!open || details || data.text || data.leadBookingDraft || callNotesLead) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[role='dialog'][data-state='open']")) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [callNotesLead, data.leadBookingDraft, data.text, details, onClose, open]);

  // The latest-10 list sits above everything in the card column; when a lead's text conversation, details or booking box
  // opens from it, the list slides away so the person can type (owner, 2027-01-01). Its Leads button brings it back.
  // Only when one of them opens (or changes to another lead): the list can still be opened over one already open.
  const listOpenNow = useRef(listOpen);
  listOpenNow.current = listOpen;
  const textOpen = data.text?.conversation ?? null;
  useEffect(() => {
    if (listOpenNow.current && (detailsId !== null || textOpen || data.leadBookingDraft || callNotesLead)) onCloseList();
  }, [callNotesLead, data.leadBookingDraft, detailsId, onCloseList, textOpen]);

  // Call notes for the lead in the details popup (same check as the Leads page, for that one lead).
  const callNotesUtils = trpc.useUtils();
  const detailsNotesInput = useMemo(() => ({ leads: details ? [{ key: String(details.id), sessionId: details.sessionId, phone: details.phone }] : [] }), [details]);
  const detailsNotes = trpc.voice.getLeadCallNotesAvailability.useQuery(detailsNotesInput, {
    enabled: Boolean(details), staleTime: 30_000, refetchOnWindowFocus: false, retry: false, trpc: { context: { batch: "background" } },
  });
  const detailsHasCalls = (detailsNotes.isError ? undefined : (detailsNotes.data as { leads?: Array<{ key: string; hasCalls: boolean }> } | undefined)?.leads?.[0]?.hasCalls) ?? null;

  const row = (mode: RowMode, from = 0) => (lead: CommandLead, at: number) => (
    <LeadRow key={lead.id} lead={lead} entry={entryOf(lead)} mode={mode} index={from + at} expanded={expandedId === lead.id} callerName={callerName} photoFor={photoFor} data={data}
      onToggle={() => setExpandedId((current) => current === lead.id ? null : lead.id)} onDetails={(item) => setDetailsId(item.id)} onLost={setLostUndo} />
  );
  // Same tabs, numbers and wording as Command Chat's lead column (owner, 2026-12-21: "it should be exactly the same").
  const tabs: Array<{ key: LeadsPanelTab; label: string; count: number | null; cls: string }> = [
    { key: "all", label: "All leads", count: lists.all.length, cls: "" },
    { key: "followups", label: "Follow-ups", count: lists.loaded ? lists.now.length : null, cls: lists.now.length ? "is-hot" : "" },
  ];
  const hint = <span>{lists.loaded ? "Newest first" : "Quote forms and Thumbtack · newest first"}</span>;
  const allShown = lists.all.slice(0, shownCount);
  const showNotice = Boolean(data.notice) && (open || listOpen || Boolean(details) || Date.now() - lastActionAt.current < 8_000);

  return <>
    {open ? (
      <aside id="bb-leads-panel" className="bb-tasks-side bb-leads-side" aria-label="Leads">
        <header className="bb-tp-head">
          <h3>Leads</h3>
          <a className="bb-lp-pagelink" href={LEADS_PAGE_HREF}>Leads page</a>
          <button type="button" className="bb-tp-icon" title="Refresh" aria-label="Refresh leads" onClick={() => { data.refreshBoard(); data.retryLeads(); }}><RefreshCw /></button>
          <button type="button" className="bb-tp-icon" title="Close" aria-label="Close leads" onClick={onClose}><X /></button>
        </header>
        <div className="bb-tp-seg" role="tablist" aria-label="Lead lists">
          {tabs.map((item) => (
            <button type="button" role="tab" key={item.key} aria-selected={tab === item.key} onClick={() => { setTab(item.key); setExpandedId(null); setShownCount(LEADS_PAGE_SIZE); }}>
              {item.label}<span className={item.cls || undefined}>{item.count ?? "…"}</span>
            </button>
          ))}
        </div>
        {/* "New look" (owner-approved 2026-12-21): one line under the tabs, "Newest first" and the coming-up note. */}
        <p className="bb-lp-hint">{hint}{lists.upcoming.length > 0 ? <em>+{lists.upcoming.length} follow-up{lists.upcoming.length === 1 ? "" : "s"} coming up later</em> : null}</p>
        {lostUndo ? <div className="bb-lp-undo"><LeadLostUndoBar key={lostUndo.sessionId} undo={lostUndo} onClose={() => setLostUndo(null)} onSaved={data.refreshBoard} onNotice={data.showNotice} /></div> : null}
        <div className="bb-tp-list">
          {data.leadsLoading && !leads.length ? <p className="bb-tp-empty">Loading leads…</p>
            : data.leadsError && !leads.length ? <p className="bb-tp-empty">Leads could not be loaded. <button type="button" className="bb-tp-link" onClick={data.retryLeads}>Try again</button></p>
            : tab !== "all" && !lists.loaded ? <p className="bb-tp-empty">Loading calls and follow-ups…</p>
            : tab === "followups" ? <>
              <div className="bb-tp-grp">Needs you now <span>{lists.now.length}</span></div>
              {lists.now.length ? <ul>{lists.now.map(row("follow"))}</ul> : <p className="bb-tp-empty">No replies, missed calls, follow-ups or calls due right now.</p>}
              {lists.upcoming.length ? <><div className="bb-tp-grp bb-lp-later">Coming up <span>{lists.upcoming.length}</span></div><ul>{lists.upcoming.map(row("coming", lists.now.length))}</ul></> : null}
            </>
            : lists.all.length ? <>
              <ul>{allShown.map(row("all"))}</ul>
              {lists.all.length > allShown.length ? <p className="bb-tp-more">Showing {allShown.length} of {lists.all.length}. <button type="button" className="bb-tp-link" onClick={() => setShownCount((value) => value + LEADS_PAGE_SIZE)}>Show more</button></p> : null}
            </> : <p className="bb-tp-empty">No leads yet.</p>}
        </div>
      </aside>
    ) : null}

    {/* The Leads button's latest 10, as cards in the arrival column (newest first, same order as "All leads"). */}
    <CardList open={listOpen} label={cardListLabel("leads", Math.min(LATEST_CARDS, lists.all.length))} onClose={onCloseList}
      extra={<button type="button" onClick={() => { onCloseList(); onOpen(); }}>All leads</button>}>
      {lists.all.slice(0, LATEST_CARDS).map((lead, index) => (
        <LeadCard key={lead.id} lead={lead} index={index} open={cardOpenId === lead.id} data={data} callerName={callerName} photoFor={photoFor} onDetails={(item) => setDetailsId(item.id)}
          onToggle={() => setCardOpenId((current) => current === lead.id ? null : lead.id)} />
      ))}
      {!lists.all.length ? <p className="bb-clist-empty">{data.leadsLoading ? "Loading leads…" : "No leads yet."}</p> : null}
    </CardList>

    {/* In the arrival column at the top right, above mentions and texts; it stays until the lead is claimed or hidden. */}
    {(ringingLeads.length || taken) ? <InArrivalSlot slot="leads"><NewLeadAlert leads={ringingLeads} index={alertIndex} taken={taken} photoFor={photoFor} claimPending={data.claimPending}
      onNext={() => setAlertIndex((value) => (value + 1) % Math.max(1, ringingLeads.length))}
      onClaimCall={(lead) => { claimFromAlert(lead); focusLead(lead); if (lead.phone) void data.callLead(lead); }}
      onClaimText={(lead) => { claimFromAlert(lead); focusLead(lead); data.openText(lead); }}
      onView={(lead) => { hideForMe(lead); focusLead(lead); }}
      onHide={(lead) => { acted(); hideForMe(lead); data.showNotice(`Hidden for you. ${lead.name} is still in Leads.`); }} /></InArrivalSlot> : null}

    {details ? <LeadPanel lead={details} entry={entryOf(details)} smsInbox={data.smsInbox} hasCalls={detailsHasCalls}
      claimPending={data.claimPending} bookingPending={data.bookingPending} bridgePending={data.callPending}
      onClose={() => setDetailsId(null)} onClaim={data.claimLead} onUnclaim={(lead) => void data.unclaimLead(lead)} onBook={data.requestLeadBooked} onUnbook={(lead) => void data.unbookLead(lead)}
      onText={data.openText} onBridge={(lead) => void data.testBridge(lead)} onOpenNotes={(lead, button) => { callNotesTrigger.current = button; setCallNotesLead(lead); }}
      onSaved={data.refreshBoard} onNotice={data.showNotice} onLost={setLostUndo} /> : null}
    {data.leadBookingDraft ? <BookingAmountDialog lead={data.leadBookingDraft.lead} amount={data.leadBookingDraft.amount} error={data.leadBookingDraft.error} pending={data.bookingPending} onAmount={data.setBookingAmount} onClose={data.cancelBooking} onSubmit={() => { acted(); void data.confirmLeadBooked(); }} /> : null}
    {callNotesLead ? <LeadCallNotesDialog lead={callNotesLead} onClose={() => { setCallNotesLead(null); void callNotesUtils.voice.getLeadCallNotesAvailability.invalidate(detailsNotesInput); }} returnFocus={() => callNotesTrigger.current?.focus()} /> : null}
    {showNotice ? <div className="bb-leads-notice" role="status" onClick={data.clearNotice}>{data.notice}</div> : null}
    {data.text ? createPortal(<div className="ccc-app ccc-live bb-root bb-leads-text" style={{ position: "fixed", inset: 0, height: 0, minHeight: 0, overflow: "visible", background: "transparent", zIndex: 60 }}>
      <ClaudeCustomerTasksProvider callerId={data.callerId}>
        <SmsConversationDrawer {...data.text} onNotice={data.showNotice} onOpenLeadDetails={(lead) => { data.closeText(); setDetailsId(lead.id); }} onSessionResolved={data.textSessionResolved} onClose={data.closeText} />
      </ClaudeCustomerTasksProvider>
    </div>, document.body) : null}
  </>;
}
