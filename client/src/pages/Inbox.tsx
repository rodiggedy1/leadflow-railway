/* Baseboard Inbox (/admin/sms) — prototype v33.2 design.
   Every query, mutation and behaviour is the same as the previous page (client/src/pages/SmsExactLive.tsx,
   kept in the repo for rollback): same conversation list and polling, name lookup, outbound sync, AI draft
   (stream with fallback), optimistic send with the same reply-line routing, internal notes, resolve,
   customer/team details, missions (payment link, quote, agreement), conversation actions, new message,
   photo viewer. Only the layout and styling are new. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import Picker from "@emoji-mart/react";
import emojiData from "@emoji-mart/data";
import {
  AlertTriangle, BookOpen, CalendarDays, ChevronLeft, ChevronRight, Copy, CreditCard, ExternalLink, FileText, Link2, Lock,
  Loader2, MapPin, MessageCircle, Pencil, Phone, RefreshCw, ShieldAlert, Smile, Sparkles, X,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { proxyRecordingUrl } from "@/lib/utils";
import { useOpsStream } from "@/hooks/useOpsStream";
import { getCsInboxReplyPhoneNumberIdForSelectedConversation } from "@shared/csInboxPhoneNumberRouting";
import { batchCsInboxPhonesForNameLookup, mergeCsInboxNameMaps } from "@shared/csInboxPhoneNameBatching";
import { SERVICE_AGREEMENT_SMS } from "@shared/csServiceAgreement";
import { buildDefaultQuoteSms } from "@shared/quoteSmsTemplate";
import { EXTRAS_LIST, calculateExtrasTotal } from "@shared/extras";
import { toast } from "sonner";
import FAQPanel from "@/components/FAQPanel";
import ObjectionsPanel from "@/components/ObjectionsPanel";
import WorldClassReplyPanel from "@/components/WorldClassReplyPanel";
import InsertResponseModal from "@/components/InsertResponseModal";
import CsRightPanelClient from "@/components/CsRightPanelClient";
import CsRightPanelTeam from "@/components/CsRightPanelTeam";
// The same two Instinct pieces Command chat shows in its SMS conversation (owner, 2026-12-17).
import { InstinctCustomerCard } from "@/components/InstinctCustomerCard";
import { InstinctPauseBar } from "@/components/InstinctPauseBar";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
// Command chat's "Get Claude draft" box, same rules (owner, 2026-12-17).
import { useInboxClaudeDraft } from "@/baseboard/useInboxClaudeDraft";
// Faster Inbox (owner, 2026-12-18): newest 50 first, load more, search on the server, instant open from a browser copy.
import { INBOX_PAGE_SIZE, readInboxCache, writeInboxCache } from "@/baseboard/inboxCache";
// Same speed and look as the text window on the boards and Leads (owner, 2026-12-22, "Approve option B"): the history
// loads on its own, the last text shows at once, hovering a row loads it ahead, and texts are grouped like the text window.
import { TEXT_HISTORY_OPTIONS, usePreloadTextHistory } from "@/baseboard/textHistory";
import { newSentText, NOT_SENT_NOTICE, restoreDraft, SEND_STATE_LABEL, sendOutcome, sendStateFor, withSendResult, type SentText } from "@/baseboard/sendingTexts";
import { smsGroupFlags } from "@/components/smsReplyBox";
import "@/baseboard/baseboard-inbox-thread.css";
import {
  INBOX_FILTERS, QUOTE_BASE_PRICE, QUOTE_BATH_OPTIONS, QUOTE_BATH_PRICE, QUOTE_EXTRA_KEYS, QUOTE_SERVICE_SURCHARGES, QUOTE_SERVICE_TYPES,
  callDurationLabel, customerPortraitFor, getLane, imageMediaUrls, isActiveConversation, isTeamMember, isVideoMedia,
  matchesFilter, matchesSearch, mediaDisplayUrl, rowStatus, rowTime, sortConversations, tierLabel, toConversation, toThreadMessages,
  type CallEntry, type CustomerMission, type InboxFilter, type LiveConversation, type PaymentLinkConfirmCard, type RawMessage, type ThreadMessage,
} from "@/baseboard/inboxModel";

type InlineClientProfile = { todayJob?: unknown | null } | null | undefined;

function InboxAvatar({ conversation, small = false }: { conversation: LiveConversation; small?: boolean }) {
  const className = `bb-inbox-avatar${small ? " bb-small" : ""}`;
  if (!isTeamMember(conversation)) return <span className={className}><img src={customerPortraitFor(conversation.name)} alt="" /></span>;
  return <span className={`${className} bb-team`} aria-hidden="true">{conversation.initials}</span>;
}

/** The sender's photo (or initials) beside a sent text's name, as in the text window. */
function SenderFace({ name, photoUrl }: { name: string; photoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).map(word => word[0]).join("").slice(0, 2).toUpperCase() || "?";
  return photoUrl && !failed ? <img className="bb-msg-face" src={photoUrl} alt="" onError={() => setFailed(true)} /> : <span className="bb-msg-face" aria-hidden="true">{initials}</span>;
}

const clockTime = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function AgentLabel({ name, photoUrl }: { name?: string | null; photoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!name) return <span title="No human agent reply yet">Unassigned</span>;
  return <span className="bb-inbox-agent" title={`Last human agent: ${name}`}>{photoUrl && !failed ? <img src={photoUrl} alt="" onError={() => setFailed(true)} /> : null}{name}</span>;
}

function NewMessageModal({ close, refresh }: { close: () => void; refresh: () => void }) {
  const [tab, setTab] = useState<"customer" | "lead">("customer");
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [leadDetails, setLeadDetails] = useState("");
  const [leadDraft, setLeadDraft] = useState("");
  const [leadPhone, setLeadPhone] = useState("");
  const [leadName, setLeadName] = useState("");
  const [stage, setStage] = useState<"paste" | "review">("paste");
  const sendWorkspaceMessage = trpc.leads.sendWorkspaceMessage.useMutation({ onSuccess: () => { refresh(); close(); } });
  const generateFirstMessage = trpc.tools.generateFirstMessage.useMutation({
    onSuccess: result => { setLeadDraft(result.message ?? ""); setStage("review"); },
  });
  const sendCustomer = () => {
    if (!phone.trim() || !message.trim()) return;
    sendWorkspaceMessage.mutate({ phone: phone.trim(), message: message.trim(), name: name.trim() || undefined });
  };
  const analyseLead = () => {
    if (!leadDetails.trim()) return;
    generateFirstMessage.mutate({ bookingDetails: leadDetails.trim() });
  };
  const sendLead = () => {
    if (!leadPhone.trim() || !leadDraft.trim()) return;
    sendWorkspaceMessage.mutate({ phone: leadPhone.trim(), message: leadDraft.trim(), name: leadName.trim() || undefined });
  };
  return (
    <div className="bb-modal-backdrop" role="dialog" aria-modal="true" aria-label="New message">
      <section className="bb-modal">
        <header className="bb-modal-head"><strong>New message</strong><button type="button" className="bb-icon-plain" onClick={close} aria-label="Close"><X size={18} /></button></header>
        <div className="bb-inbox-filters bb-modal-tabs">
          <button type="button" className={tab === "customer" ? "bb-on" : ""} onClick={() => setTab("customer")}>Customer</button>
          <button type="button" className={tab === "lead" ? "bb-on" : ""} onClick={() => setTab("lead")}>Lead</button>
        </div>
        {tab === "customer" ? <>
          <label className="bb-field">Customer phone<input value={phone} onChange={event => setPhone(event.target.value)} placeholder="(202) 555-0000" /></label>
          <label className="bb-field">Customer name<input value={name} onChange={event => setName(event.target.value)} placeholder="Customer name" /></label>
          <label className="bb-field">Message<textarea value={message} onChange={event => setMessage(event.target.value)} placeholder="Write a message…" rows={4} /></label>
          <footer className="bb-modal-foot"><button type="button" className="bb-btn bb-btn-sm" onClick={close}>Cancel</button><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" onClick={sendCustomer} disabled={sendWorkspaceMessage.isPending || !phone.trim() || !message.trim()}>{sendWorkspaceMessage.isPending ? "Sending…" : "Send"}</button></footer>
        </> : stage === "paste" ? <>
          <label className="bb-field">Paste lead details<textarea value={leadDetails} onChange={event => setLeadDetails(event.target.value)} rows={6} placeholder="Paste the lead exactly as received. Madison will extract the details and prepare the first message." /></label>
          <footer className="bb-modal-foot"><button type="button" className="bb-btn bb-btn-sm" onClick={close}>Cancel</button><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" onClick={analyseLead} disabled={generateFirstMessage.isPending || !leadDetails.trim()}>{generateFirstMessage.isPending ? "Analyzing…" : "Analyze lead"}</button></footer>
        </> : <>
          <label className="bb-field">Customer phone<input value={leadPhone} onChange={event => setLeadPhone(event.target.value)} placeholder="(202) 555-0000" /></label>
          <label className="bb-field">Customer name<input value={leadName} onChange={event => setLeadName(event.target.value)} placeholder="Customer name" /></label>
          <label className="bb-field">First message<textarea value={leadDraft} onChange={event => setLeadDraft(event.target.value)} rows={5} placeholder="Write a message…" /></label>
          <footer className="bb-modal-foot"><button type="button" className="bb-btn bb-btn-sm" onClick={() => setStage("paste")}>Back</button><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" onClick={sendLead} disabled={sendWorkspaceMessage.isPending || !leadPhone.trim() || !leadDraft.trim()}>{sendWorkspaceMessage.isPending ? "Sending…" : "Send & create"}</button></footer>
        </>}
      </section>
    </div>
  );
}

function InlineCustomerMission({ mission, conversation, profile, close }: { mission: CustomerMission; conversation: LiveConversation; profile: InlineClientProfile; close: () => void }) {
  const jobSeed = (profile?.todayJob ?? {}) as { bedrooms?: string | null; bathrooms?: string | null; serviceType?: string | null };
  const [paymentCard, setPaymentCard] = useState<PaymentLinkConfirmCard | null>(null);
  const [paymentSmsText, setPaymentSmsText] = useState("");
  const [agreementText, setAgreementText] = useState(SERVICE_AGREEMENT_SMS);
  const [quoteStep, setQuoteStep] = useState<"configure" | "compose">("configure");
  const [quoteText, setQuoteText] = useState("");
  const [beds, setBeds] = useState(() => Math.min(Math.max(Number(String(jobSeed.bedrooms ?? "1").match(/\d+/)?.[0] ?? 1), 1), 7));
  const [baths, setBaths] = useState(() => QUOTE_BATH_OPTIONS.includes(Number(String(jobSeed.bathrooms ?? "1").match(/\d+\.?\d*/)?.[0] ?? 1)) ? Number(String(jobSeed.bathrooms ?? "1").match(/\d+\.?\d*/)?.[0] ?? 1) : 1);
  const [serviceType, setServiceType] = useState(() => QUOTE_SERVICE_TYPES.find(type => type.toLowerCase().includes(String(jobSeed.serviceType ?? "").toLowerCase().split(" ")[0])) ?? "Standard Cleaning");
  const [extras, setExtras] = useState<string[]>([]);
  const [finalPriceInput, setFinalPriceInput] = useState("");
  const [notes, setNotes] = useState("");
  const createPaymentLink = trpc.aiConcierge.chat.useMutation({ onSuccess: (result: unknown) => {
    const card = result as { type?: string } & PaymentLinkConfirmCard;
    if (card.type === "payment_link_confirm") { setPaymentCard(card); setPaymentSmsText(card.smsText); }
  } });
  const sendPaymentLink = trpc.aiConcierge.sendPaymentLinkSms.useMutation({ onSuccess: () => { toast.success("Payment link sent to customer."); close(); }, onError: error => toast.error(error.message || "Failed to send payment link") });
  const sendQuote = trpc.csMissions.sendQuoteSms.useMutation({ onSuccess: () => { toast.success("Quote sent to customer."); close(); }, onError: error => toast.error(error.message || "Failed to send quote") });
  const sendAgreement = trpc.csMissions.sendQuoteSms.useMutation({ onSuccess: () => { toast.success("Service agreement sent to customer."); close(); }, onError: error => toast.error(error.message || "Failed to send service agreement") });
  useEffect(() => {
    if (mission !== "payment") return;
    createPaymentLink.mutate({ message: `Send payment link to ${conversation.name}`, resolvedClientPhone: conversation.phone, resolvedPaymentLink: true, resolvedClientName: conversation.name });
  // A payment link is generated only when its visible mission flow is opened (same as the previous page).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission, conversation.id]);
  const calculatedPrice = (QUOTE_BASE_PRICE[beds] ?? 119) + baths * QUOTE_BATH_PRICE + (QUOTE_SERVICE_SURCHARGES[serviceType] ?? 0) + calculateExtrasTotal(extras);
  const finalPrice = finalPriceInput === "" ? calculatedPrice : Math.max(0, Number(finalPriceInput) || 0);
  const firstName = conversation.name.split(" ")[0] || "there";
  const quoteUrl = (() => { const params = new URLSearchParams({ beds: String(beds), baths: String(baths), type: serviceType, price: String(calculatedPrice) }); if (finalPriceInput !== "") params.set("finalPrice", String(finalPrice)); if (calculatedPrice > finalPrice) params.set("discount", String(calculatedPrice - finalPrice)); if (notes.trim()) params.set("notes", notes.trim()); if (extras.length) params.set("extras", extras.join(",")); return `https://quote.maidinblack.com/welcome/${encodeURIComponent(firstName)}?${params.toString()}`; })();
  const head = (icon: ReactElement, title: string, label: string) => <header className="bb-mission-head"><span>{icon}{title}</span><button type="button" className="bb-icon-plain" onClick={close} aria-label={label}><X size={14} /></button></header>;
  if (mission === "payment") return <section className="bb-mission" aria-label="Send payment link">{head(<CreditCard size={14} />, "Send payment link", "Close payment link")}{createPaymentLink.isPending && <p className="bb-note">Generating a secure payment link…</p>}{paymentCard && <><p className="bb-mission-to">To <b>{paymentCard.recipientName}</b> · {paymentCard.recipientPhone}</p><label className="bb-field">Message to send<textarea value={paymentSmsText} onChange={event => setPaymentSmsText(event.target.value)} rows={5} /></label><footer className="bb-mission-foot"><a href={paymentCard.paymentLinkUrl} target="_blank" rel="noreferrer">View link <ExternalLink size={12} /></a><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" disabled={!paymentSmsText.trim() || sendPaymentLink.isPending} onClick={() => sendPaymentLink.mutate({ recipientPhone: paymentCard.recipientPhone, recipientName: paymentCard.recipientName, smsText: paymentSmsText.trim(), paymentLinkUrl: paymentCard.paymentLinkUrl })}>{sendPaymentLink.isPending ? "Sending…" : `Send to ${paymentCard.recipientFirstName}`}</button></footer></>}</section>;
  if (mission === "agreement") return <section className="bb-mission" aria-label="Send service agreement">{head(<FileText size={14} />, "Send service agreement", "Close service agreement")}<p className="bb-mission-to">Send to <b>{conversation.name}</b></p><label className="bb-field">Message to send<textarea value={agreementText} onChange={event => setAgreementText(event.target.value)} rows={6} /></label><footer className="bb-mission-foot"><span /><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" disabled={!agreementText.trim() || sendAgreement.isPending} onClick={() => sendAgreement.mutate({ missionId: 0, sessionId: conversation.id, text: agreementText.trim() })}>{sendAgreement.isPending ? "Sending…" : `Send to ${firstName}`}</button></footer></section>;
  return <section className="bb-mission" aria-label="Send quote">{head(<FileText size={14} />, "Send quote", "Close quote")}{quoteStep === "configure" ? <>
    <div className="bb-mission-grid"><label className="bb-field">Beds<select value={beds} onChange={event => setBeds(Number(event.target.value))}>{[1, 2, 3, 4, 5, 6, 7].map(value => <option key={value} value={value}>{value}</option>)}</select></label><label className="bb-field">Baths<select value={baths} onChange={event => setBaths(Number(event.target.value))}>{QUOTE_BATH_OPTIONS.map(value => <option key={value} value={value}>{value}</option>)}</select></label><label className="bb-field">Type<select value={serviceType} onChange={event => setServiceType(event.target.value)}>{QUOTE_SERVICE_TYPES.map(value => <option key={value} value={value}>{value.replace(" Cleaning", "")}</option>)}</select></label></div>
    <div className="bb-field">Extras<div className="bb-mission-extras">{QUOTE_EXTRA_KEYS.map(key => { const extra = EXTRAS_LIST.find(item => item.key === key); return extra ? <button key={key} type="button" className={extras.includes(key) ? "bb-on" : ""} onClick={() => setExtras(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key])}>{extra.label} +${extra.price}</button> : null; })}</div></div>
    <div className="bb-mission-price"><span>Calculated <b>${calculatedPrice}</b></span><label>Final $<input inputMode="decimal" value={finalPriceInput} onChange={event => setFinalPriceInput(event.target.value)} placeholder={String(calculatedPrice)} /></label></div>
    <label className="bb-field">Notes<input value={notes} onChange={event => setNotes(event.target.value)} placeholder="Optional notes for the quote" /></label>
    <footer className="bb-mission-foot"><span /><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" onClick={() => { setQuoteText(buildDefaultQuoteSms({ firstName, welcomeUrl: quoteUrl, hasDiscount: calculatedPrice > finalPrice })); setQuoteStep("compose"); }}>Review message</button></footer>
  </> : <>
    <label className="bb-field">Message to send<textarea value={quoteText} onChange={event => setQuoteText(event.target.value)} rows={6} /></label>
    <footer className="bb-mission-foot"><button className="bb-btn bb-btn-sm" type="button" onClick={() => setQuoteStep("configure")}>Back</button><button className="bb-btn bb-btn-sm bb-btn-primary" type="button" disabled={!quoteText.trim() || sendQuote.isPending} onClick={() => sendQuote.mutate({ missionId: 0, sessionId: conversation.id, text: quoteText.trim() })}>{sendQuote.isPending ? "Sending…" : "Send quote"}</button></footer>
  </>}</section>;
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return <div className="bb-detail-row"><small>{label}</small><b>{value}</b></div>;
}

function CustomerDetails({ conversation, openTools, activeMission, setActiveMission }: { conversation: LiveConversation; openTools: () => void; activeMission: CustomerMission | null; setActiveMission: (mission: CustomerMission | null) => void }) {
  const { data: profile } = trpc.leadflowJobs.smsCustomerContext.useQuery({ phone: conversation.phone }, { enabled: !!conversation.phone, refetchOnWindowFocus: false, refetchInterval: 120_000 });
  const today = profile?.todayJob;
  const missions: Array<[CustomerMission, string, string, ReactElement]> = [
    ["payment", "Send payment link", "Generate & send a payment link via SMS.", <CreditCard key="p" size={16} />],
    ["quote", "Send quote", "Build & send a personalized quote.", <FileText key="q" size={16} />],
    ["agreement", "Send service agreement", "Send the Satisfaction Guarantee via SMS.", <FileText key="a" size={16} />],
  ];
  return <div className="bb-details" aria-label="Customer details">
    <section className="bb-details-head"><InboxAvatar conversation={conversation} /><div><b>{profile?.name ?? conversation.name}</b><small>{profile?.firstBookingDate ? `Customer since ${new Date(profile.firstBookingDate).getFullYear()}` : "Customer"} · {conversation.phone}</small></div></section>
    <section><div className="bb-details-title"><span>Missions</span><button type="button" className="bb-link-btn" onClick={openTools}>+ Add</button></div>
      <div className="bb-mission-list">{missions.map(([key, title, sub, icon]) => <button key={key} type="button" className={`bb-mission-btn${activeMission === key ? " bb-on" : ""}`} onClick={() => setActiveMission(activeMission === key ? null : key)}><i>{icon}</i><span><b>{title}</b><small>{sub}</small></span></button>)}</div>
      {activeMission && <InlineCustomerMission key={`${conversation.id}-${activeMission}`} mission={activeMission} conversation={conversation} profile={profile} close={() => setActiveMission(null)} />}
    </section>
    <section><div className="bb-details-title"><span><CalendarDays size={14} />Today’s job</span></div>{today ? <div className="bb-details-card"><div className="bb-details-split"><b>{today.serviceDateTime ? new Date(today.serviceDateTime).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Scheduled"}</b><span className="bb-pill">{today.jobStatus ?? today.bookingStatus ?? "Scheduled"}</span></div><strong>{(today as { teamName?: string | null }).teamName ?? "Team pending"}</strong>{today.jobAddress && <p><MapPin size={12} />{today.jobAddress}</p>}<small>{today.serviceType ?? "Service details unavailable"}</small></div> : <p className="bb-note">No job scheduled for today.</p>}</section>
    <section><div className="bb-details-title"><span>Client profile</span></div><div className="bb-details-grid"><DetailRow label="Frequency" value={profile?.frequency ?? "—"} /><DetailRow label="Avg price" value={profile?.avgPrice ? `$${profile.avgPrice}` : "—"} /><DetailRow label="Total bookings" value={profile?.totalBookings ?? "—"} /><DetailRow label="Last booking" value={profile?.recentJobs?.[0]?.date ?? "—"} /></div></section>
    <section><div className="bb-details-card bb-details-know"><strong>Know before you reply</strong><p><b>Last job</b> {profile?.recentJobs?.[0] ? `${profile.recentJobs[0].serviceType ?? "Service"} on ${profile.recentJobs[0].date ?? "a prior date"}` : "No prior booking history."}</p><p><b>History</b> {profile?.totalBookings ? `${profile.totalBookings} recorded booking${profile.totalBookings === 1 ? "" : "s"}.` : "No booking count available."}</p><p><b>Thread</b> {conversation.hasUnanswered ? "Customer is awaiting a reply." : "No current reply is required."}</p><p className="bb-note">Review the live customer and booking context before sending. Keep the reply concise and confirm facts that affect the appointment.</p></div></section>
    <section><div className="bb-details-title"><span>Recent jobs</span></div>{profile?.recentJobs?.length ? profile.recentJobs.slice(0, 2).map((job, index) => <div className="bb-detail-line" key={`${job.date}-${index}`}><b>{job.serviceType ?? "Service"}</b><small>{job.date ?? "—"} · {job.status ?? "—"}</small></div>) : <p className="bb-note">No recent jobs available.</p>}</section>
    <section><div className="bb-details-title"><span>Thread status</span></div><div className="bb-details-status"><button type="button" onClick={openTools}>Customers<ChevronRight size={14} /></button><button type="button" onClick={openTools}>{tierLabel(conversation.csStatusTier) ?? getLane(conversation, Date.now())}<ChevronRight size={14} /></button><button type="button" onClick={openTools}>{conversation.wait} since last message<ChevronRight size={14} /></button></div></section>
  </div>;
}

function TeamDetails({ conversation, openTools }: { conversation: LiveConversation; openTools: () => void }) {
  const { data: cleanerProfile } = trpc.leads.getCleanerProfileByPhone.useQuery({ phone: conversation.phone }, { enabled: !!conversation.phone, refetchOnWindowFocus: false });
  const { data: todayJobs } = trpc.leadflowJobs.smsTeamTodayJobs.useQuery({ cleanerProfileId: cleanerProfile?.id ?? 0 }, { enabled: !!cleanerProfile?.id, refetchOnWindowFocus: false, refetchInterval: 60_000 });
  return <div className="bb-details" aria-label="Team member details">
    <section className="bb-details-head"><InboxAvatar conversation={conversation} /><div><b>{conversation.name}</b><small>Team member · {conversation.phone}</small></div></section>
    <section><div className="bb-details-title"><span>Missions</span><button type="button" className="bb-link-btn" onClick={openTools}>+ Add</button></div><div className="bb-mission-list"><button type="button" className="bb-mission-btn" onClick={openTools}><i><MapPin size={16} /></i><span><b>Get ETA</b><small>Open the team action panel.</small></span></button></div></section>
    <section><div className="bb-details-title"><span><CalendarDays size={14} />Today’s jobs</span></div>{!todayJobs ? <p className="bb-note">Loading today’s jobs…</p> : todayJobs.length === 0 ? <p className="bb-note">No jobs scheduled today.</p> : todayJobs.map(job => <div className="bb-details-card" key={job.id}><div className="bb-details-split"><b>{job.serviceDateTime ? new Date(job.serviceDateTime).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "—"}</b><span className={`bb-pill${job.jobStatus === "running_late" ? " bb-warn" : ""}`}>{String(job.jobStatus ?? job.bookingStatus ?? "Scheduled").replaceAll("_", " ")}</span></div><strong>{job.customerName || "Customer"}</strong>{job.jobAddress && <p><MapPin size={12} />{job.jobAddress}</p>}{job.jobStatus === "running_late" && job.delayMinutes ? <small className="bb-danger-text"><AlertTriangle size={11} />Running {job.delayMinutes} min late</small> : null}<footer className="bb-details-actions"><button type="button" onClick={openTools}><Phone size={13} />Call client</button><button type="button" onClick={openTools}><MessageCircle size={13} />Text client</button>{Number(job.bookingId) > 0 ? <a href={`https://maidsinblack.launch27.com/admin/bookings/${job.bookingId}`} target="_blank" rel="noreferrer">L27</a> : null}</footer></div>)}</section>
    <section><div className="bb-details-title"><span>Team actions</span></div><div className="bb-details-actions"><button type="button" onClick={openTools}><Link2 size={13} />Send magic link</button><button type="button" onClick={openTools}><Copy size={13} />Copy magic link</button></div></section>
    <section><div className="bb-details-title"><span>Thread status</span></div><div className="bb-details-status"><button type="button" onClick={openTools}>Teams<ChevronRight size={14} /></button><button type="button" onClick={openTools}>{tierLabel(conversation.csStatusTier) ?? getLane(conversation, Date.now())}<ChevronRight size={14} /></button><button type="button" onClick={openTools}>{conversation.wait} since last message<ChevronRight size={14} /></button></div></section>
  </div>;
}

function ToolDialog({ conversation, close, setCompose, messages }: { conversation: LiveConversation; close: () => void; setCompose: (value: string) => void; messages: { sender: ThreadMessage["sender"]; text: string; ts?: number }[] }) {
  return <div className="bb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Conversation actions" onClick={close}><section className="bb-modal bb-modal-wide" onClick={event => event.stopPropagation()}><header className="bb-modal-head"><strong>Conversation actions</strong><button type="button" className="bb-icon-plain" onClick={close} aria-label="Close conversation actions"><X size={18} /></button></header><div className="bb-modal-scroll">{isTeamMember(conversation) ? <CsRightPanelTeam selected={{ id: conversation.id, name: conversation.name, initials: conversation.initials, phone: conversation.phone, queue: conversation.queue, status: conversation.csStatusTier ?? undefined, wait: conversation.wait }} /> : <CsRightPanelClient selected={{ id: conversation.id, name: conversation.name, initials: conversation.initials, phone: conversation.phone, queue: conversation.queue, status: conversation.csStatusTier ?? undefined, wait: conversation.wait, stats: { bookings: 0, complaints: 0 } }} setCompose={setCompose} messages={messages} />}</div></section></div>;
}

export default function Inbox() {
  const utils = trpc.useUtils();
  const [selected, setSelected] = useState<LiveConversation | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("All messages");
  const [limit, setLimit] = useState(INBOX_PAGE_SIZE);
  const [serverSearch, setServerSearch] = useState("");
  const [cached] = useState(() => readInboxCache<Record<string, unknown>>());
  const [showNewMessage, setShowNewMessage] = useState(false);
  const [compose, setCompose] = useState("");
  const [composeMode, setComposeMode] = useState<"reply" | "note">("reply");
  const [plusOpen, setPlusOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [faqOpen, setFaqOpen] = useState(false);
  const [objectionsOpen, setObjectionsOpen] = useState(false);
  const [worldClassOpen, setWorldClassOpen] = useState(false);
  const [responsesOpen, setResponsesOpen] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [activeMission, setActiveMission] = useState<CustomerMission | null>(null);
  const [expandedCalls, setExpandedCalls] = useState<Set<number>>(new Set());
  const [mmsLightbox, setMmsLightbox] = useState<{ urls: string[]; index: number } | null>(null);
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [autoDraftText, setAutoDraftText] = useState("");
  const [autoDraftLoading, setAutoDraftLoading] = useState(false);
  const [autoDraftReady, setAutoDraftReady] = useState(false);
  const selectedIdRef = useRef<number | null>(null);
  const selectedRef = useRef<LiveConversation | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const autoDraftedForRef = useRef<number | null>(null);
  const autoDraftSessionIdRef = useRef<number | null>(null);
  const autoDraftFallbackSessionIdRef = useRef<number | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const composeRef = useRef<HTMLTextAreaElement>(null);

  // Search runs on the server (every saved conversation), a moment after typing stops.
  useEffect(() => {
    const timer = window.setTimeout(() => setServerSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const view = filter === "Resolved" ? "resolved" as const : "active" as const;
  useEffect(() => { setLimit(INBOX_PAGE_SIZE); }, [view, serverSearch]);
  const listInput = useMemo(() => ({ showResolved: true, page: { limit, view, ...(serverSearch ? { search: serverSearch } : {}) } }), [limit, view, serverSearch]);
  const isDefaultList = view === "active" && !serverSearch && limit === INBOX_PAGE_SIZE;
  // Live updates (useOpsStream below) refresh the list as messages arrive; this 30-second check is only a backup.
  const { data: rawRows, refetch: refetchInbox, isLoading: inboxLoading, isFetching: inboxFetching, isPlaceholderData: inboxPlaceholder } = trpc.leads.listCsInbox.useQuery(
    listInput,
    {
      staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 30_000,
      placeholderData: previous => previous,
      ...(isDefaultList && cached ? { initialData: cached.rows as never, initialDataUpdatedAt: cached.savedAt } : {}),
    },
  );
  const hasMore = (rawRows?.length ?? 0) >= limit;
  const { data: agentPhotoMapData } = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, {
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
  const agentPhotoMap = agentPhotoMapData?.photos ?? {};
  const phoneBatches = useMemo(() => batchCsInboxPhonesForNameLookup(rawRows?.map(row => row.leadPhone)), [rawRows]);
  const nameCache = useRef(new Map<string, { expires: number; names: Record<string, string> }>());
  const [names, setNames] = useState<Record<string, string>>(() => cached?.names ?? {});
  const mmsLightboxUrl = mmsLightbox ? mediaDisplayUrl(mmsLightbox.urls[mmsLightbox.index]) : null;
  const closeMmsLightbox = () => setMmsLightbox(null);
  const previousMmsPhoto = () => setMmsLightbox(current => current && current.index > 0 ? { ...current, index: current.index - 1 } : current);
  const nextMmsPhoto = () => setMmsLightbox(current => current && current.index < current.urls.length - 1 ? { ...current, index: current.index + 1 } : current);

  useEffect(() => {
    if (!mmsLightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMmsLightbox();
      if (event.key === "ArrowLeft") previousMmsPhoto();
      if (event.key === "ArrowRight") nextMmsPhoto();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mmsLightbox]);
  useEffect(() => {
    let cancelled = false;
    const missing = phoneBatches.filter(batch => (nameCache.current.get(batch.join(","))?.expires ?? 0) <= Date.now());
    const publish = () => { if (!cancelled) setNames(mergeCsInboxNameMaps(phoneBatches.map(batch => nameCache.current.get(batch.join(","))?.names))); };
    if (!missing.length) { publish(); return () => { cancelled = true; }; }
    void Promise.allSettled(missing.map(async batch => {
      const fetched = await utils.leadflowJobs.smsResolveNames.fetch({ phones: batch });
      nameCache.current.set(batch.join(","), { names: fetched, expires: Date.now() + 60_000 });
    })).then(publish);
    return () => { cancelled = true; };
  }, [phoneBatches, utils]);

  const conversations = useMemo(() => (rawRows ?? []).map(row => toConversation(row as unknown as Record<string, unknown>, names)), [rawRows, names]);
  // Keep the browser copy of the default list fresh (only after a real server answer, never the copy itself).
  useEffect(() => {
    if (isDefaultList && rawRows && !inboxFetching && rawRows !== (cached?.rows as unknown)) writeInboxCache(rawRows, names);
  }, [isDefaultList, rawRows, names, inboxFetching, cached]);
  useEffect(() => { selectedIdRef.current = selected?.id ?? null; selectedRef.current = selected; autoDraftSessionIdRef.current = selected?.id ?? null; }, [selected]);
  useEffect(() => {
    if (!selected) return;
    const refreshed = conversations.find(conversation => conversation.id === selected.id);
    if (refreshed && refreshed.lastInboundPhoneNumberId !== selected.lastInboundPhoneNumberId) setSelected(current => current?.id === refreshed.id ? { ...current, lastInboundPhoneNumberId: refreshed.lastInboundPhoneNumberId } : current);
  }, [conversations, selected]);

  useOpsStream({ onLeadUpdate: () => {
    void utils.leads.listCsInbox.invalidate();
    if (selectedIdRef.current) void utils.leads.getCsConversation.invalidate({ sessionId: selectedIdRef.current });
  } }, { label: "SmsExactLive" });

  // The server already searched everything for `serverSearch`; filter on screen only while typing or waiting for its answer.
  const matchesLocalSearch = (conversation: LiveConversation) => (search.trim() === serverSearch && !inboxPlaceholder) || matchesSearch(conversation, search);
  const now = Date.now();
  const activeConversations = useMemo(() => conversations.filter(isActiveConversation), [conversations]);
  // Same lookup the old board made: the conversations on screen, capped at 800.
  const activeCardSessionIds = useMemo(
    () => Array.from(new Set(conversations.filter(conversation => (filter === "Resolved" ? !isActiveConversation(conversation) : isActiveConversation(conversation)) && matchesLocalSearch(conversation)).map(conversation => conversation.id))).sort((a, b) => a - b).slice(0, 800),
    [conversations, filter, search, serverSearch, inboxPlaceholder],
  );
  const lastAgentNames = trpc.leads.getCsInboxLastAgents.useQuery(
    { sessionIds: activeCardSessionIds },
    { enabled: activeCardSessionIds.length > 0, staleTime: 30_000, refetchOnWindowFocus: false },
  );
  const lastAgentNameBySessionId = (lastAgentNames.data ?? {}) as Record<number, string | null | undefined>;
  const rows = useMemo(() => sortConversations(conversations.filter(conversation =>
    matchesLocalSearch(conversation) && matchesFilter(conversation, filter, now, lastAgentNameBySessionId[conversation.id], Boolean(lastAgentNames.data)),
  // `now` changes every render; the list refreshes with the 5-second inbox poll like the old board.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  )), [conversations, search, serverSearch, inboxPlaceholder, filter, lastAgentNames.data]);

  const syncQuoOutbound = trpc.opsChat.syncCsOutboundMessages.useMutation({ onSuccess: (_result, variables) => { void utils.leads.listCsInbox.invalidate(); void utils.leads.getCsConversation.invalidate({ sessionId: variables.sessionId }); } });
  useEffect(() => {
    if (!selected || !selected.phone.trim()) return;
    syncQuoOutbound.mutate({ sessionId: selected.id, leadPhone: selected.phone });
  // This is the established outbound sync contract, scoped only to the selected conversation.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selected?.phone]);

  const { data: detail, isLoading: detailLoading, isError: detailError } = trpc.leads.getCsConversation.useQuery({ sessionId: selected?.id ?? 0 }, { enabled: !!selected, staleTime: 0, refetchOnWindowFocus: false, refetchInterval: 30_000, ...TEXT_HISTORY_OPTIONS });
  const textHistory = usePreloadTextHistory();
  const { data: clientProfile } = trpc.leadflowJobs.smsCustomerContext.useQuery({ phone: selected?.phone ?? "" }, { enabled: !!selected && !isTeamMember(selected), staleTime: 60_000, refetchOnWindowFocus: false });
  const detailMessages = useMemo(() => {
    const detailWithHistory = detail as (typeof detail & { messageHistory?: string }) | undefined;
    if (!detailWithHistory?.messageHistory) return selected?.messages ?? [];
    let source: RawMessage[] = [];
    try { source = JSON.parse(detailWithHistory.messageHistory); } catch { source = []; }
    return toThreadMessages(source);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.messageHistory, selected?.messages]);
  const smsConversationContext = useMemo(() => detailMessages.slice(-5)
    .map(message => `${message.sender === "client" ? "Customer" : "Agent"}: ${message.text}`)
    .join("\n"), [detailMessages]);
  // "Get Claude draft" (copied from Command chat): the conversation as Command chat sees it, from the same list row.
  const selectedRow = useMemo(() => selected ? (rawRows ?? []).find(row => row.id === selected.id) as unknown as Record<string, unknown> | undefined : undefined, [rawRows, selected]);
  const claudeConversation = selected ? {
    id: selected.id, leadPhone: selected.phone || null, personType: isTeamMember(selected) ? "team" as const : "customer" as const,
    lastInboundPhoneNumberId: selected.lastInboundPhoneNumberId ?? null, lastSenderRole: selected.lastSenderRole ?? null,
    lastMessageTs: null, lastMessageText: null,
  } : null;
  const claudeLiveConversation = selected && selectedRow ? {
    id: selected.id, leadPhone: typeof selectedRow.leadPhone === "string" ? selectedRow.leadPhone : null,
    personType: isTeamMember(selected) ? "team" as const : "customer" as const,
    lastInboundPhoneNumberId: typeof selectedRow.lastInboundPhoneNumberId === "string" ? selectedRow.lastInboundPhoneNumberId : null,
    lastSenderRole: typeof selectedRow.lastSenderRole === "string" ? selectedRow.lastSenderRole : null,
    lastMessageTs: typeof selectedRow.lastMessageTs === "number" ? selectedRow.lastMessageTs : null,
    lastMessageText: typeof selectedRow.lastMessageText === "string" ? selectedRow.lastMessageText : null,
  } : null;
  const claudeDraft = useInboxClaudeDraft({
    conversation: claudeConversation, liveClaudeConversation: claudeLiveConversation,
    routingConversation: selected, routingConversations: conversations,
    detail: detail as { sessionId?: number; leadPhone?: string | null; messageHistory?: string | null } | undefined,
    setDraft: setCompose, smsComposerRef: composeRef,
  });
  /** Filling the reply box any other way ends the Claude-draft marking, as in Command chat. */
  const replaceCompose = (text: string) => { claudeDraft.clear(); setCompose(text); };
  const calls = useMemo(() => ((detail as { calls?: CallEntry[] } | undefined)?.calls ?? []), [detail]);
  const timeline = useMemo(() => [
    ...detailMessages.map(message => ({ type: "message" as const, timestamp: message.ts ?? 0, message })),
    ...calls.map(call => ({ type: "call" as const, timestamp: call.createdAt, call })),
  ].sort((a, b) => a.timestamp - b.timestamp), [detailMessages, calls]);
  const renderableTimeline = useMemo(() => timeline.filter(entry => entry.type === "call" || Boolean(entry.message.text.trim()) || Boolean(entry.message.media?.length)), [timeline]);
  // While the history loads, the conversation's last text (already in the list) shows at once. Display only: the AI
  // drafts, the tools and sending use the real history (detailMessages), never this preview.
  const previewMessage = selected && detailLoading && !renderableTimeline.length && selected.lastMessage.trim()
    ? { out: selected.lastSenderRole !== "user", text: selected.lastMessage, ts: selected.lastMsgTs }
    : null;
  // Name and time once per run of texts from one sender, and a line for each new day (same helper as the text window).
  const timelineGroups = useMemo(() => smsGroupFlags(renderableTimeline.map((entry, index) => entry.type === "call"
    ? { sender: `call:${index}`, ts: entry.timestamp || undefined }
    : {
      sender: entry.message.sender === "client" ? "in"
        : entry.message.sender === "agent" ? `out:${entry.message.senderLabel ?? entry.message.senderName ?? "Agent"}` : `${entry.message.sender}:${index}`,
      ts: entry.message.ts,
    }), Date.now()), [renderableTimeline]);
  useEffect(() => { if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight; }, [renderableTimeline, selected?.id, showDetails, previewMessage?.text]);
  // The "+" menu closes on Escape or a click outside the reply area.
  useEffect(() => {
    if (!plusOpen) return;
    const onDown = (event: MouseEvent) => { if (!(event.target as Element | null)?.closest?.(".bb-composewrap")) setPlusOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPlusOpen(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [plusOpen]);
  // The reply box grows with its text (up to the CSS max-height), like the prototype's single-line pill.
  useEffect(() => { const box = composeRef.current; if (!box) return; box.style.height = "22px"; if (compose) box.style.height = `${Math.min(box.scrollHeight, 140)}px`; }, [compose, selected?.id]);

  // Instant send (owner-approved 2026-12-22, @/baseboard/sendingTexts): the text shows in the thread and the box empties
  // the moment Send is pressed; the send carries on in the background. Nothing about the send itself changed.
  const [sends, setSends] = useState<SentText[]>([]);
  const sendsInFlight = useRef(new Map<object, string>());
  const composeNow = useRef(compose);
  composeNow.current = compose;
  const finishSend = (variables: { sessionId: number; message: string; claudeDraftSource?: unknown }, outcome: "sent" | "failed", duplicate = false) => {
    const sentId = sendsInFlight.current.get(variables);
    if (!sentId) return;
    sendsInFlight.current.delete(variables);
    setSends(current => withSendResult(current, sentId, outcome));
    // The same words were already sent seconds ago: reload so only the first copy shows.
    if (duplicate) void utils.leads.getCsConversation.invalidate({ sessionId: variables.sessionId });
    if (outcome === "failed") {
      // The words go back in an empty box in the same conversation, still marked as a Claude draft if they were one.
      if (selectedIdRef.current === variables.sessionId && restoreDraft(composeNow.current, variables.message) === variables.message) {
        if (variables.claudeDraftSource) claudeDraft.restore(variables.claudeDraftSource);
        setCompose(variables.message);
      }
      toast.error(NOT_SENT_NOTICE);
    }
  };
  const sendMessage = trpc.leads.sendMessage.useMutation({
    onSuccess: (result, variables) => finishSend(variables, sendOutcome(result), Boolean(result.duplicate)),
    onError: (_error, variables) => finishSend(variables, "failed"),
  });
  const showSentText = (sessionId: number, message: string, timestamp: number) => {
    utils.leads.listCsInbox.setData(listInput, old => old?.map(row => {
      if (row.id !== sessionId) return row;
      const rowWithHistory = row as typeof row & { messageHistory?: string };
      return {
        ...row,
        messageHistory: JSON.stringify([...(JSON.parse(rowWithHistory.messageHistory ?? "[]") as RawMessage[]), { role: "assistant", content: message, ts: timestamp }]),
        hasUnanswered: false,
        lastSenderRole: "assistant",
        lastMsgTs: timestamp,
      } as unknown as typeof row;
    }));
    utils.leads.getCsConversation.setData({ sessionId }, old => old ? { ...old, messageHistory: JSON.stringify([...(JSON.parse(old.messageHistory ?? "[]") as RawMessage[]), { role: "assistant", content: message, ts: timestamp }]) } : old);
  };
  const saveNote = trpc.opsChat.addCsInbox2Note.useMutation({
    onSuccess: (result, variables) => {
      claudeDraft.clear(); setCompose(""); setComposeMode("reply");
      utils.leads.getCsConversation.setData({ sessionId: variables.sessionId }, old => old ? { ...old, messageHistory: JSON.stringify([...(JSON.parse(old.messageHistory ?? "[]") as RawMessage[]), result.note]) } : old);
    },
  });
  const resolveSession = trpc.leads.resolveSession.useMutation({ onSuccess: (_result, variables) => {
    setResolvingId(variables.sessionId);
    window.setTimeout(() => { setResolvingId(null); setSelected(null); utils.leads.listCsInbox.setData(listInput, old => old?.map(row => row.id === variables.sessionId ? ({ ...row, csResolvedAt: new Date() } as unknown as typeof row) : row)); void utils.leads.getUnansweredCsCount.invalidate(); }, 900);
  } });
  const sendCurrent = () => {
    if (!selected || !compose.trim()) return;
    const fromNumberId = getCsInboxReplyPhoneNumberIdForSelectedConversation(selected, conversations);
    // A reply taken from "Use reply" is sent marked as a reviewed Claude draft, exactly as Command chat sends it.
    const claudeDraftSource = claudeDraft.forSend();
    const sessionId = selected.id;
    const message = compose.trim();
    const sent = newSentText(String(sessionId), message, Date.now());
    // On the screen at once, the box empty and ready for the next text.
    claudeDraft.clear();
    setCompose("");
    setSends(current => [...current, sent]);
    showSentText(sessionId, message, sent.ts);
    const variables = { sessionId, message, fromNumberId, source: "cs_inbox" as const, ...(claudeDraftSource ? { claudeDraftSource } : {}) };
    sendsInFlight.current.set(variables, sent.id);
    sendMessage.mutate(variables);
  };
  const saveCurrentNote = () => { if (selected && compose.trim()) saveNote.mutate({ sessionId: selected.id, note: compose.trim() }); };

  const csAutoDraft = trpc.opsChat.csReply.useMutation({
    onSuccess: result => {
      if (!autoDraftFallbackSessionIdRef.current || autoDraftFallbackSessionIdRef.current !== autoDraftSessionIdRef.current) return;
      const reply = typeof result.reply === "string" ? result.reply : "";
      setAutoDraftText(reply);
      setAutoDraftReady(Boolean(reply.trim()));
      setAutoDraftLoading(false);
    },
    onError: () => {
      if (autoDraftFallbackSessionIdRef.current === autoDraftSessionIdRef.current) setAutoDraftLoading(false);
    },
  });
  const streamAutoDraft = useCallback(async () => {
    if (!selected || !detail || !smsConversationContext || autoDraftedForRef.current === selected.id) return;
    autoDraftedForRef.current = selected.id;
    const controller = new AbortController();
    streamAbortRef.current?.abort();
    streamAbortRef.current = controller;
    autoDraftFallbackSessionIdRef.current = null;
    const jobContext = clientProfile?.todayJob ? `${clientProfile.todayJob.serviceType ?? "Service"}\n${clientProfile.todayJob.jobAddress ?? ""}` : "";
    const request = { conversationContext: smsConversationContext, customerName: selected.name, jobContext };
    setAutoDraftText("");
    setAutoDraftReady(false);
    setAutoDraftLoading(true);
    try {
      const response = await fetch("/api/cs-reply-stream", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(request), signal: controller.signal });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffered = "";
      let accumulated = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (autoDraftSessionIdRef.current !== selected.id) { void reader.cancel(); return; }
        buffered += decoder.decode(value, { stream: true });
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const dataString = trimmed.slice(5).trim();
          if (dataString === "[DONE]") continue;
          let event: { token?: string; error?: string };
          try { event = JSON.parse(dataString); } catch { continue; }
          if (event.error) throw new Error(event.error);
          if (event.token) { accumulated += event.token; setAutoDraftText(accumulated); }
        }
      }
      if (autoDraftSessionIdRef.current === selected.id) {
        if (!accumulated.trim()) throw new Error("Stream returned an empty draft");
        setAutoDraftReady(true);
        setAutoDraftLoading(false);
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError" && autoDraftSessionIdRef.current === selected.id) {
        autoDraftFallbackSessionIdRef.current = selected.id;
        setAutoDraftText("");
        setAutoDraftReady(false);
        setAutoDraftLoading(true);
        csAutoDraft.mutate(request);
      }
    } finally {
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
    }
  }, [clientProfile?.todayJob, csAutoDraft, detail, selected, smsConversationContext]);
  useEffect(() => {
    void streamAutoDraft();
  }, [streamAutoDraft]);
  const regenerateAutoDraft = useCallback(() => {
    autoDraftedForRef.current = null;
    void streamAutoDraft();
  }, [streamAutoDraft]);
  const insertAutoDraft = useCallback(() => {
    if (!autoDraftText.trim()) return;
    claudeDraft.clear();
    setCompose(autoDraftText);
    setAutoDraftReady(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDraftText]);

  const selectConversation = (conversation: LiveConversation) => { window.dispatchEvent(new Event("review-workspace-collapse")); streamAbortRef.current?.abort(); autoDraftedForRef.current = null; autoDraftSessionIdRef.current = conversation.id; autoDraftFallbackSessionIdRef.current = null; setAutoDraftText(""); setAutoDraftReady(false); setAutoDraftLoading(false); setSelected(conversation); claudeDraft.clear(); setCompose(""); setComposeMode("reply"); setShowTools(false); setActiveMission(null); setPlusOpen(false); setShowEmojiPicker(false); };
  const closeThread = () => { streamAbortRef.current?.abort(); setSelected(null); setShowTools(false); setPlusOpen(false); setShowEmojiPicker(false); };
  const openTools = () => setShowTools(true);
  const pickTool = (open: () => void) => { setPlusOpen(false); open(); };

  const firstName = selected?.name.split(" ")[0] ?? "";
  const jobContext = clientProfile?.todayJob ? `${clientProfile.todayJob.serviceType ?? "Service"}\n${clientProfile.todayJob.jobAddress ?? ""}` : "";

  const thread = selected ? (
    <section className="bb-thread bb-inbox-thread" aria-label="Message thread">
      <header className="bb-thread-head">
        <strong>{selected.name}<small>{selected.phone} · {isTeamMember(selected) ? "Team member" : "Customer"}</small></strong>
        <button type="button" className="bb-thread-iconbtn" onClick={openTools} title="Conversation actions" aria-label="Conversation actions">···</button>
        <button type="button" className="bb-thread-iconbtn" onClick={closeThread} title="Close thread" aria-label="Close thread">×</button>
      </header>
      <div className="bb-smsbar">
        <button type="button" disabled={resolveSession.isPending} onClick={() => resolveSession.mutate({ sessionId: selected.id })}>{resolveSession.isPending ? "Resolving…" : "Resolve"}</button>
        <button type="button" className={showDetails ? "bb-on" : ""} aria-pressed={showDetails} onClick={() => setShowDetails(open => !open)}>{showDetails ? "Back to messages" : isTeamMember(selected) ? "Team details" : "Customer details"}</button>
        {!isTeamMember(selected) && selected.phone ? <a href={`/admin/customer-profile?phone=${encodeURIComponent(selected.phone)}`}>Customer profile ↗</a> : null}
      </div>
      {!showDetails && !isTeamMember(selected) && selected.id > 0 && <div className="bb-instinct-card"><InstinctCustomerCard sessionId={selected.id} /></div>}
      {/* Command chat's AI summary line, from the same list row (owner, 2026-12-17). */}
      {!showDetails && typeof selectedRow?.aiSummary === "string" && selectedRow.aiSummary.trim() && <div className="bb-ai-summary"><Sparkles size={13} /><span><b>AI summary</b><small>{selectedRow.aiSummary}</small></span></div>}
      {showDetails ? (
        <div className="bb-thread-feed">{isTeamMember(selected) ? <TeamDetails conversation={selected} openTools={openTools} /> : <CustomerDetails conversation={selected} openTools={openTools} activeMission={activeMission} setActiveMission={setActiveMission} />}</div>
      ) : (
        <div className="bb-thread-feed" ref={threadRef}>
          {previewMessage ? <>
            <div className="bb-msg-day" role="status"><Loader2 size={13} className="animate-spin" />Loading earlier texts…</div>
            <article className={`bb-msg bb-gstart bb-gend${previewMessage.out ? " bb-out" : ""}`}><small>{previewMessage.out ? "Last text sent" : isTeamMember(selected) ? selected.name : "Customer"}{previewMessage.ts ? ` · ${clockTime(previewMessage.ts)}` : ""}</small><p className="bb-bubble-text">{previewMessage.text}</p></article>
          </> : renderableTimeline.map((entry, index) => {
            const group = timelineGroups[index];
            const divider = group?.day ? <div className="bb-msg-day" role="separator" key={`day-${index}`}>{group.day}</div> : null;
            if (entry.type === "call") {
              const call = entry.call;
              const open = expandedCalls.has(call.id);
              return [divider, <article className="bb-call-card" key={`call-${call.id}`}>
                <button type="button" className="bb-call-toggle" aria-expanded={open} onClick={() => setExpandedCalls(current => { const next = new Set(current); if (next.has(call.id)) next.delete(call.id); else next.add(call.id); return next; })}>
                  <span className="bb-call-icon"><Sparkles size={14} /></span>
                  <span><b>AI call</b><small>{call.outcome?.replaceAll("_", " ") || "Completed"} · {Math.floor((call.durationSeconds ?? 0) / 60)}:{String((call.durationSeconds ?? 0) % 60).padStart(2, "0")}</small></span>
                  <span className="bb-call-caret">{open ? "Hide" : "Details"}</span>
                </button>
                {open && <div className="bb-call-detail">{call.recordingUrl ? <audio controls src={proxyRecordingUrl(call.recordingUrl) ?? undefined} /> : <small>No recording available.</small>}{call.summary && <p>{call.summary}</p>}{call.transcript && <pre>{call.transcript}</pre>}</div>}
              </article>];
            }
            const message = entry.message;
            if (message.sender === "note") return [divider, <article className="bb-note-card" key={`message-${index}`}><header><Lock size={12} />Internal note · {message.senderName ?? "Agent"}<time>{message.time}</time></header>{message.text.trim() && <p>{message.text}</p>}</article>];
            const out = message.sender === "agent";
            const label = out ? message.senderLabel ?? message.senderName ?? "Agent" : message.sender === "client" ? isTeamMember(selected) ? selected.name : "Customer" : message.senderName ?? "System";
            const automatic = out && label.endsWith("· Automatic");
            const faceName = automatic ? "Claude AI" : message.senderName?.trim() || label;
            const time = message.ts ? clockTime(message.ts) : message.time;
            const sendState = out ? sendStateFor(sends, String(selected.id), { content: message.text, ts: message.ts }) : null;
            return [divider,
              <article className={`bb-msg${out ? " bb-out" : ""}${out && (automatic || message.senderName === "Instinct") ? " bb-ai" : ""}${group?.start === false ? "" : " bb-gstart"}${group?.end === false ? "" : " bb-gend"}`} key={`message-${index}`}>
                <small>{out ? <span className="bb-msg-sender"><SenderFace name={faceName} photoUrl={automatic ? null : agentPhotoMap[faceName] ?? null} />{label}</span> : label}{time ? ` · ${time}` : ""}</small>
                {message.text.trim() && <p className="bb-bubble-text">{message.text}</p>}
                {message.media?.length ? <div className="bb-media">{message.media.map(url => isVideoMedia(url) ? <video controls preload="metadata" key={url} src={mediaDisplayUrl(url)}>Your browser cannot play this video.</video> : <button type="button" key={url} onClick={() => { const photos = imageMediaUrls(message.media ?? []); setMmsLightbox({ urls: photos, index: photos.indexOf(url) }); }} title="Click to enlarge"><img src={mediaDisplayUrl(url)} alt="MMS photo" /></button>)}</div> : null}
                {sendState && <small className={`bb-send-state${sendState === "failed" ? " bb-failed" : ""}`} role="status">{SEND_STATE_LABEL[sendState]}</small>}
                {group && group.end && !group.start && time ? <time>{time}</time> : null}
              </article>,
            ];
          })}
          {/* Same history states as Command chat: loading, could not load, or empty. */}
          {!renderableTimeline.length && !previewMessage && (detailLoading ? <BbLoadingRows label="Loading text history…" rows={4} /> : detailError ? <p className="bb-empty bb-thread-empty" role="status">Text history could not be loaded.</p> : <p className="bb-empty bb-thread-empty">No messages yet.</p>)}
        </div>
      )}
      <FAQPanel open={faqOpen} onClose={() => setFaqOpen(false)} context="CS Chat" />
      <InsertResponseModal open={responsesOpen} onClose={() => setResponsesOpen(false)} onInsert={text => { replaceCompose(text); setResponsesOpen(false); }} customerFirstName={firstName} />
      <WorldClassReplyPanel open={worldClassOpen} onClose={() => setWorldClassOpen(false)} onInsert={text => { replaceCompose(text); setWorldClassOpen(false); }} conversationContext={smsConversationContext} customerName={selected.name} jobContext={jobContext} />
      {composeMode === "reply" && autoDraftLoading && <div className="bb-draft-status" aria-live="polite"><RefreshCw size={13} className="animate-spin" />AI is drafting a reply…</div>}
      {composeMode === "reply" && !autoDraftLoading && autoDraftReady && autoDraftText && <article className="bb-draft"><header><span><Sparkles size={13} />Suggested reply</span><small>Review before sending</small></header><p>{autoDraftText}</p><div><button type="button" className="bb-btn bb-btn-sm bb-btn-primary" onClick={insertAutoDraft}><Pencil size={13} />Insert into reply</button><button type="button" className="bb-btn bb-btn-sm" onClick={regenerateAutoDraft}><RefreshCw size={13} />Regenerate</button></div></article>}
      {composeMode === "reply" && claudeDraft.visible && <article className="bb-claude-draft" aria-label="Optional Claude draft"><header><span><Sparkles size={13} />Claude alternative</span><small>Optional · review only</small></header>
        {claudeDraft.current && <><small className="bb-claude-draft-line">Reply on {claudeDraft.current.receivingPhoneNumber}</small><p>{claudeDraft.current.replyText}</p></>}
        {claudeDraft.error && <p role="status" className="bb-claude-draft-error">{claudeDraft.error}</p>}
        <div><button type="button" className="bb-btn bb-btn-sm bb-btn-primary" disabled={!claudeDraft.eligible || claudeDraft.pending} onClick={claudeDraft.generate}>{claudeDraft.pending ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}{claudeDraft.pending ? "Getting Claude draft…" : "Get Claude draft"}</button>
          {claudeDraft.current && <><button type="button" className="bb-btn bb-btn-sm" disabled={!claudeDraft.allowUse} onClick={claudeDraft.use}><Pencil size={13} />Use reply</button><button type="button" className="bb-btn bb-btn-sm" onClick={claudeDraft.discard}>Discard</button></>}
        </div></article>}
      {!isTeamMember(selected) && <div className="bb-instinct-pause"><InstinctPauseBar phone={selected.phone || null} hasDraft={compose.trim().length > 0} /></div>}
      <div className="bb-smsnotice">{composeMode === "note" ? <>Internal note · only your team sees this · <button type="button" className="bb-link-btn" onClick={() => setComposeMode("reply")}>Switch to reply</button></> : `Replies here are sent to ${firstName || "the customer"} by text`}</div>
      <div className="bb-composewrap">
        <ObjectionsPanel open={objectionsOpen} onClose={() => setObjectionsOpen(false)} />
        {plusOpen && <div className="bb-plus-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => pickTool(() => setComposeMode(mode => mode === "note" ? "reply" : "note"))}><Lock size={14} />{composeMode === "note" ? "Write a reply instead" : "Internal note"}</button>
          {composeMode === "reply" && <>
            <button type="button" role="menuitem" onClick={() => pickTool(() => { setWorldClassOpen(true); setFaqOpen(false); setObjectionsOpen(false); })}><Sparkles size={14} />Suggest a reply</button>
            <button type="button" role="menuitem" onClick={() => pickTool(() => setFaqOpen(true))}><BookOpen size={14} />FAQ</button>
            <button type="button" role="menuitem" onClick={() => pickTool(() => setResponsesOpen(true))}><FileText size={14} />Saved responses</button>
            <button type="button" role="menuitem" onClick={() => pickTool(() => setObjectionsOpen(true))}><ShieldAlert size={14} />Objections</button>
            <button type="button" role="menuitem" onClick={() => pickTool(() => setShowEmojiPicker(true))}><Smile size={14} />Emoji</button>
          </>}
        </div>}
        {showEmojiPicker && <div className="bb-emoji-pop"><Picker data={emojiData} onEmojiSelect={(emoji: { native: string }) => { setCompose(current => current + emoji.native); setShowEmojiPicker(false); }} theme="light" previewPosition="none" skinTonePosition="none" /><button type="button" className="bb-link-btn" onClick={() => setShowEmojiPicker(false)}>Close</button></div>}
        <form className={`bb-composer${composeMode === "note" ? " bb-note-mode" : ""}`} onSubmit={event => { event.preventDefault(); if (composeMode === "note") saveCurrentNote(); else sendCurrent(); }}>
          <button type="button" className="bb-composer-plus" title="More options" aria-label="More options" aria-expanded={plusOpen} onClick={() => setPlusOpen(open => !open)}>+</button>
          <textarea ref={composeRef} aria-label={composeMode === "note" ? "Internal note" : "Reply"} rows={1} value={compose} onBeforeInput={claudeDraft.composer.onBeforeInput} onPaste={claudeDraft.composer.onPaste} onCut={claudeDraft.composer.onCut} onChange={event => { claudeDraft.composer.onEdit(event.target.value); setCompose(event.target.value); }} placeholder={composeMode === "note" ? "Add an internal note…" : `Reply to ${firstName}…`} onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (composeMode === "note") saveCurrentNote(); else sendCurrent(); } else claudeDraft.composer.onKeyDown(event); }} />
          <button type="submit" className="bb-composer-send" title={composeMode === "note" ? "Save note" : "Send reply"} aria-label={composeMode === "note" ? "Save note" : "Send reply"} disabled={composeMode === "note" ? saveNote.isPending || !compose.trim() : !compose.trim()}>{composeMode === "note" && saveNote.isPending ? "…" : "↑"}</button>
        </form>
      </div>
    </section>
  ) : null;

  return (
    <BbShell active="inbox" aside={thread}>
      <section className={`bb-inbox${selected ? " bb-thread-open" : ""}`}>
        <div className="bb-inbox-heading">
          <div><h1>Inbox</h1><div className="bb-muted">All customer and team conversations</div></div>
          <div className="bb-inbox-heading-side"><span className="bb-muted">{activeConversations.length}{hasMore && view === "active" ? "+" : ""} conversations</span><button type="button" className="bb-btn bb-btn-sm" onClick={() => setShowNewMessage(true)}>New message</button></div>
        </div>
        <label className="bb-inbox-search"><span aria-hidden="true">⌕</span><input aria-label="Search conversations" placeholder="Search conversations…" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <div className="bb-inbox-filters" role="tablist" aria-label="Filter conversations">
          {INBOX_FILTERS.map(option => <button key={option} type="button" role="tab" aria-selected={filter === option} className={filter === option ? "bb-on" : ""} onClick={() => setFilter(option)}>{option}</button>)}
        </div>
        <div className="bb-inbox-rows">
          {rows.map(conversation => {
            if (resolvingId === conversation.id) return <div className="bb-inbox-row bb-resolving" key={conversation.id}>Resolved</div>;
            const status = rowStatus(conversation, now);
            const agent = lastAgentNameBySessionId[conversation.id] ?? null;
            const isCall = conversation.latestInteractionType === "call";
            return (
              <button type="button" key={conversation.id} className={`bb-inbox-row${selected?.id === conversation.id ? " bb-selected" : ""}`} onClick={() => selectConversation(conversation)}
                onPointerEnter={() => textHistory.preload(conversation.id)} onPointerLeave={textHistory.cancel} onFocus={() => textHistory.preload(conversation.id)}>
                <InboxAvatar conversation={conversation} />
                <span className="bb-inbox-copy">
                  <span className="bb-inbox-name">{conversation.name}{conversation.hasUnanswered ? <i className="bb-inbox-dot" title="Waiting for a reply" /> : null}</span>
                  <span className="bb-inbox-preview">{isCall ? conversation.latestCallSummary || conversation.lastMessage : conversation.lastMessage || "No messages yet"}</span>
                  <span className="bb-inbox-meta"><span>{isCall ? `AI call · ${callDurationLabel(conversation.latestCallDuration)}` : "SMS"}</span><span>·</span><span>{isTeamMember(conversation) ? "Team" : tierLabel(conversation.csStatusTier) ?? "Customer"}</span><span>·</span><AgentLabel name={agent} photoUrl={agent ? agentPhotoMap[agent] ?? null : null} /></span>
                </span>
                <span className="bb-inbox-right">{rowTime(conversation, now)}{status ? <span className={`bb-${status.tone}`}>{status.label}</span> : null}</span>
              </button>
            );
          })}
          {!rows.length && (inboxLoading ? <BbLoadingRows label="Loading conversations…" rows={7} /> : <p className="bb-inbox-empty">No conversations</p>)}
          {hasMore ? <button type="button" className="bb-btn bb-btn-sm bb-inbox-more" disabled={inboxFetching} onClick={() => setLimit(current => current + INBOX_PAGE_SIZE)}>{inboxFetching ? "Loading…" : "Load more conversations"}</button> : null}
        </div>
      </section>
      {showNewMessage && <NewMessageModal close={() => setShowNewMessage(false)} refresh={() => { void refetchInbox(); }} />}
      {selected && showTools && <ToolDialog conversation={selected} close={() => setShowTools(false)} setCompose={replaceCompose} messages={detailMessages} />}
      {mmsLightbox && mmsLightboxUrl && <div className="bb-lightbox" role="dialog" aria-modal="true" aria-label="MMS photo viewer" onClick={closeMmsLightbox}>
        <button className="bb-lightbox-close" type="button" onClick={closeMmsLightbox} aria-label="Close photo"><X size={20} /></button>
        <a className="bb-lightbox-original" href={mmsLightbox.urls[mmsLightbox.index]} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()} aria-label="Open original photo"><ExternalLink size={18} /></a>
        {mmsLightbox.index > 0 && <button className="bb-lightbox-prev" type="button" onClick={event => { event.stopPropagation(); previousMmsPhoto(); }} aria-label="Previous photo"><ChevronLeft size={22} /></button>}
        {mmsLightbox.index < mmsLightbox.urls.length - 1 && <button className="bb-lightbox-next" type="button" onClick={event => { event.stopPropagation(); nextMmsPhoto(); }} aria-label="Next photo"><ChevronRight size={22} /></button>}
        {mmsLightbox.urls.length > 1 && <span className="bb-lightbox-count">{mmsLightbox.index + 1} / {mmsLightbox.urls.length}</span>}
        <img src={mmsLightboxUrl} alt="MMS photo enlarged" onClick={event => event.stopPropagation()} />
      </div>}
    </BbShell>
  );
}
