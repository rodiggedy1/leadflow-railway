// Baseboard Customers page (owner, 2026-12-18: "customers in top right goes to customer page ... check prototype").
// The prototype's Customers list and customer profile, filled with the same four read-only lookups the existing
// Customer Profile page uses (/admin/customer-profile stays unchanged): customerDirectory, customerConversationSession,
// getCsConversation and customerProfile. Nothing here writes data; replies still go through the SMS workspace.
import { useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { proxyRecordingUrl } from "@/lib/utils";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { easternIsoDate } from "@/baseboard/metricsToday";
import {
  CUSTOMERS_HREF, customerHref, displayPhone, initialsOf, isRecurring, matchesCustomerFilter, normalizedPhone, upcomingCount,
  type CustomerFilter,
} from "@/baseboard/utilityModel";
import "@/baseboard/baseboard-pages.css";

type Tab = "overview" | "bookings" | "messages" | "payments" | "my-home";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "overview", label: "Overview" }, { id: "bookings", label: "Bookings" }, { id: "messages", label: "Communication" },
  { id: "payments", label: "Payments" }, { id: "my-home", label: "My Home" },
];
const SMS_WORKSPACE_HREF = "/admin/sms";

type ConversationMessage = { role: string; content: string; ts?: number; senderName?: string };
type CallEntry = { id: number; durationSeconds: number; recordingUrl: string | null; transcript: string | null; summary: string | null; outcome: string; createdAt: number };
type ServiceRecord = { id: number; date: string; serviceName: string | null; address: string | null; status: string; teamName: string | null; priceCents: number; frequency: string | null; bedrooms: number | null; bathrooms: number | null; notes: string | null };
type Profile = { name: string | null; email: string | null; upcoming: ServiceRecord | null; history: ServiceRecord[]; payment: { hasStripeCard: boolean; brand: string | null; last4: string | null } | null };
type DirectoryEntry = { name: string; phone: string; email: string | null; lastServiceDate: string; serviceName: string | null; address: string | null; status: string; teamName: string | null; frequency: string | null };

const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((cents || 0) / 100);
function longDate(date: string) { const parsed = new Date(`${date}T12:00:00`); return Number.isNaN(parsed.valueOf()) ? date : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); }
function clock(ts?: number) { return ts ? new Date(ts).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""; }
function duration(seconds: number) { const s = Math.max(0, seconds); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
const scheduled = (service: ServiceRecord | null) => Boolean(service) && !/cancel/i.test(service!.status);
const relationship = (frequency: string | null) => isRecurring(frequency) ? "Recurring" : "One-time";

// ── List ────────────────────────────────────────────────────────────────────────
function CustomerList() {
  const [, setLocation] = useLocation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CustomerFilter>("all");
  const directory = trpc.leadflowJobs.customerDirectory.useQuery({ query: query.trim() }, { staleTime: 30_000, refetchOnWindowFocus: false });
  const all = (directory.data?.customers ?? []) as DirectoryEntry[];
  const customers = all.filter((customer) => matchesCustomerFilter(customer.frequency, filter));
  return (
    <div className="bb-crm">
      <div className="bb-crmhead"><div><h1>Customers</h1><p className="bb-crmmuted">Find a customer, then open their service, payment and conversation detail.</p></div></div>
      <div className="bb-crmstats">
        <div className="bb-crmstat"><span>{query.trim() ? "Matching customers" : "Recent customers"}</span><strong>{all.length}</strong></div>
        <div className="bb-crmstat"><span>Recurring customers</span><strong>{all.filter((customer) => isRecurring(customer.frequency)).length}</strong></div>
        <div className="bb-crmstat"><span>Upcoming services</span><strong>{upcomingCount(all, easternIsoDate())}</strong></div>
      </div>
      <div className="bb-crmtools">
        <input value={query} maxLength={80} onChange={(event) => setQuery(event.target.value)} placeholder="Search customer, phone, email, or address" aria-label="Search customers" />
        <select value={filter} onChange={(event) => setFilter(event.target.value as CustomerFilter)} aria-label="Relationship">
          <option value="all">All</option><option value="recurring">Recurring</option><option value="one-time">One-time</option>
        </select>
      </div>
      <div className="bb-crmcard bb-crmtablewrap">
        <table className="bb-crmtable">
          <thead><tr><th>Customer</th><th>Relationship</th><th>Service</th><th>Last service</th><th>Team</th><th aria-label="Open" /></tr></thead>
          <tbody>
            {customers.map((customer) => (
              <tr key={customer.phone} tabIndex={0} onClick={() => setLocation(customerHref(customer.phone, customer.name))}
                onKeyDown={(event) => { if (event.key === "Enter") setLocation(customerHref(customer.phone, customer.name)); }} aria-label={`Open ${customer.name}`}>
                <td><span className="bb-crmname"><span className="bb-crmavatar">{initialsOf(customer.name)}</span><span><strong>{customer.name}</strong><small>{displayPhone(customer.phone)}{customer.email ? ` · ${customer.email}` : ""}</small></span></span></td>
                <td><span className="bb-crmtag">{relationship(customer.frequency)}</span></td>
                <td>{customer.serviceName || "LeadFlow service"}</td>
                <td>{longDate(customer.lastServiceDate)}</td>
                <td>{customer.teamName || "Team unassigned"}</td>
                <td className="bb-crmchev">›</td>
              </tr>
            ))}
          </tbody>
        </table>
        {directory.isLoading ? <BbLoadingRows label="Loading customer records…" />
          : directory.isError ? <p className="bb-crmempty">Customer records could not be loaded. Try again from this page.</p>
          : !customers.length ? <p className="bb-crmempty">No customer records match that search.</p> : null}
      </div>
    </div>
  );
}

// ── Profile pieces ──────────────────────────────────────────────────────────────
function CallPlayer({ call }: { call: CallEntry }) {
  const audio = useRef<HTMLAudioElement>(null);
  const url = call.recordingUrl ? proxyRecordingUrl(call.recordingUrl) ?? undefined : undefined;
  return (
    <div className="bb-crmcall" aria-label="Customer call evidence">
      <div className="bb-crmline"><strong>Customer call · {call.outcome || "Call recorded"}</strong><span>{clock(call.createdAt)} · {duration(call.durationSeconds)}</span></div>
      {call.summary ? <p>{call.summary}</p> : null}
      {url ? <audio ref={audio} controls preload="none" src={url} aria-label="Play customer call" /> : <p className="bb-crmmuted">Call summary available</p>}
    </div>
  );
}

function ServiceLine({ service }: { service: ServiceRecord }) {
  return (
    <div className="bb-crmline">
      <span><strong>{service.serviceName || "Home service"}</strong><small>{longDate(service.date)} · {service.status || "Recorded"}{service.teamName ? ` · ${service.teamName}` : ""}</small></span>
      <span className="bb-crmpill">{service.priceCents ? money(service.priceCents) : "—"}</span>
    </div>
  );
}

function Overview({ name, profile, messages, calls, go }: { name: string; profile: Profile; messages: ConversationMessage[]; calls: CallEntry[]; go: (tab: Tab) => void }) {
  const service = profile.upcoming ?? profile.history[0] ?? null;
  const average = profile.history.length ? Math.round(profile.history.reduce((total, item) => total + item.priceCents, 0) / profile.history.length) : 0;
  const latestMessage = messages.at(-1);
  const latestCall = calls.at(-1) ?? null;
  const summary = latestCall?.summary?.trim() || (messages.length ? `${name} has ${messages.length} recorded message${messages.length === 1 ? "" : "s"}. Review the conversation and any call evidence before choosing the next action.` : "No customer messages or calls are attached to this record yet.");
  return (
    <div className="bb-crmworkspace">
      <div className="bb-crmstack">
        <section className="bb-crmcard">
          <div className="bb-crmsectionhead"><h3>Upcoming service</h3><span className="bb-crmtag">{scheduled(profile.upcoming) ? "Scheduled" : "Review context"}</span></div>
          <h2>{service?.serviceName || (scheduled(profile.upcoming) ? "Home service" : "No upcoming cleaning is scheduled")}</h2>
          <p className="bb-crmmuted">{service ? `${service.bedrooms ?? "—"} bedrooms · ${service.bathrooms ?? "—"} bathrooms · ${service.frequency || "One time"}` : "This profile shows the records LeadFlow has stored."}</p>
          <div className="bb-crmvisitfacts">
            <div><span>Date</span><strong>{service ? longDate(service.date) : "No upcoming service"}</strong></div>
            <div><span>Property</span><strong>{service?.address || "Address not recorded"}</strong></div>
            <div><span>Assigned team</span><strong>{service?.teamName || "Team unassigned"}</strong></div>
            <div><span>Frequency</span><strong>{service?.frequency || "Not recorded"}</strong></div>
          </div>
          <div className="bb-crmcontext"><strong>{scheduled(profile.upcoming) ? "All set" : "Customer context ready"}</strong><p>{service?.notes || "Review the message and call stream before responding."}</p></div>
          <div className="bb-crmactions">
            <button type="button" className="bb-btn bb-btn-sm" onClick={() => go("messages")}>Messages</button>
            <button type="button" className="bb-btn bb-btn-sm" onClick={() => go("messages")}>Review context</button>
            <button type="button" className="bb-btn bb-btn-sm" onClick={() => go("messages")}>Call history</button>
          </div>
          <div className="bb-crmnotes"><h3>Customer notes</h3><p>{service?.notes || latestMessage?.content || `No service note is recorded for ${name}.`}</p></div>
        </section>
        <div className="bb-crmprofilemetrics">
          <div className="bb-crmstat"><span>Service records</span><strong>{profile.history.length}</strong></div>
          <div className="bb-crmstat"><span>Avg. service</span><strong>{profile.history.length ? money(average) : "—"}</strong></div>
          <div className="bb-crmstat"><span>Plan</span><strong>{service?.frequency || "—"}</strong></div>
          <div className="bb-crmstat"><span>Messages</span><strong>{messages.length}</strong></div>
        </div>
        <section className="bb-crmcard">
          <div className="bb-crmsectionhead"><h3>Booking history</h3><button type="button" className="bb-btn bb-btn-sm" onClick={() => go("bookings")}>View all</button></div>
          {profile.history.length ? profile.history.slice(0, 3).map((item) => <ServiceLine key={item.id} service={item} />) : <p className="bb-crmmuted">No LeadFlow service records are available for this customer.</p>}
        </section>
      </div>
      <aside className="bb-crmstack">
        <section className="bb-crmcard bb-crmai"><div className="bb-crmsectionhead"><h3>✧ AI summary</h3><span className="bb-crmtag">Internal</span></div><p>{summary}</p><button type="button" className="bb-btn bb-btn-sm" onClick={() => go("messages")}>Review messages</button></section>
        <section className="bb-crmcard"><h3>My Home</h3><p className="bb-crmmuted">Saved property context</p><p><strong>{service?.bedrooms ?? "—"} bedrooms · {service?.bathrooms ?? "—"} bathrooms</strong></p><p className="bb-crmmuted">{service?.address || "Address not recorded"}</p><button type="button" className="bb-btn bb-btn-sm" onClick={() => go("my-home")}>View property</button></section>
        <section className="bb-crmcard"><h3>Recent conversation</h3><p>{latestMessage ? `“${latestMessage.content}”` : "No customer message is currently available."}</p>{latestMessage?.ts ? <p className="bb-crmmuted">{clock(latestMessage.ts)}</p> : null}<button type="button" className="bb-btn bb-btn-sm" onClick={() => go("messages")}>Messages &amp; call history</button></section>
      </aside>
    </div>
  );
}

function Messages({ name, messages, calls }: { name: string; messages: ConversationMessage[]; calls: CallEntry[] }) {
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  return (
    <div className="bb-crmworkspace">
      <section className="bb-crmcard bb-crmthread" aria-label="Customer message and call stream">
        <div className="bb-crmsectionhead"><h3>Customer messages</h3><span className="bb-crmmuted">{messages.length + calls.length} entries</span></div>
        {messages.length ? messages.map((message, index) => {
          const customer = message.role === "user" || message.role === "customer";
          return (
            <article key={`${message.ts}-${index}`} className={`bb-crmmsg${customer ? " is-customer" : ""}`}>
              <span className="bb-crmavatar">{initialsOf(customer ? name : message.senderName || "MIB")}</span>
              <div><div><strong>{customer ? name : message.senderName || "MIB team"}</strong> <small>{customer ? "Customer" : "MIB team"} · {clock(message.ts)}</small></div><p>{message.content}</p></div>
            </article>
          );
        }) : <p className="bb-crmmuted">No customer messages are attached to this conversation.</p>}
        {calls.map((call) => <CallPlayer key={call.id} call={call} />)}
        {notice ? <p className="bb-crmcontext" role="status">{notice}</p> : null}
        <form className="bb-crmcomposer" onSubmit={(event) => { event.preventDefault(); if (draft.trim()) setNotice("Continue in the existing SMS workspace to send this reply through its established routing and safeguards."); }}>
          <label htmlFor="bb-crm-draft">Reply draft</label>
          <textarea id="bb-crm-draft" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={`Draft a reply for ${name}…`} />
          <div className="bb-crmactions"><button type="submit" className="bb-btn bb-btn-sm bb-btn-primary" disabled={!draft.trim()}>Continue in SMS</button><a className="bb-btn bb-btn-sm" href={SMS_WORKSPACE_HREF}>Open Inbox</a></div>
        </form>
      </section>
      <aside className="bb-crmstack">
        <section className="bb-crmcard"><h3>Recorded calls</h3><p>{calls.length ? `${calls.length} call${calls.length === 1 ? "" : "s"} in this record` : "No call evidence"}</p><p className="bb-crmmuted">{calls.at(-1)?.summary || "Any customer calls appear in this conversation stream."}</p></section>
        <section className="bb-crmcard"><h3>Ready context</h3>
          <div className="bb-crmline"><span>Message history</span><strong>{messages.length ? "Ready" : "—"}</strong></div>
          <div className="bb-crmline"><span>Call history</span><strong>{calls.length ? "Review" : "—"}</strong></div>
        </section>
      </aside>
    </div>
  );
}

function Payments({ profile }: { profile: Profile }) {
  const payment = profile.payment;
  return (
    <div className="bb-crmgrid">
      <section className="bb-crmcard"><h3>Default payment</h3><p><strong>{payment?.brand && payment.last4 ? `${payment.brand} •••• ${payment.last4}` : "No payment method recorded"}</strong></p><p className="bb-crmmuted">{payment?.hasStripeCard ? "Payment indicator recorded" : "No payment indicator recorded"} · shown only when present in the LeadFlow service record.</p></section>
      <section className="bb-crmcard"><h3>Upcoming service</h3><p><strong>{profile.upcoming?.serviceName || "No upcoming service"}</strong></p><p className="bb-crmmuted">{profile.upcoming ? `${longDate(profile.upcoming.date)} · ${profile.upcoming.priceCents ? money(profile.upcoming.priceCents) : "No total recorded"}` : "No scheduled LeadFlow service record"}</p></section>
    </div>
  );
}

function MyHome({ profile }: { profile: Profile }) {
  const service = profile.upcoming ?? profile.history[0] ?? null;
  return (
    <div className="bb-crmgrid">
      <section className="bb-crmcard"><h3>Service address</h3><p><strong>{service?.address || "Address not recorded"}</strong></p><p className="bb-crmmuted">{service?.bedrooms ?? "—"} bedrooms · {service?.bathrooms ?? "—"} bathrooms</p></section>
      <section className="bb-crmcard"><h3>Recurring preference</h3><p><strong>{service?.frequency || "Not recorded"}</strong></p><p className="bb-crmmuted">{service?.notes || "No customer preference is stored in the service record."}</p></section>
    </div>
  );
}

function CustomerProfile({ params }: { params: URLSearchParams }) {
  const [, setLocation] = useLocation();
  const requestedTab = params.get("tab") as Tab | null;
  const [tab, setTab] = useState<Tab>(TABS.some((item) => item.id === requestedTab) ? requestedTab! : "overview");
  const sessionParam = Number(params.get("sessionId"));
  const hasSession = Number.isSafeInteger(sessionParam) && sessionParam > 0;
  const requestedPhone = params.get("phone") || "";
  const sessionLookup = trpc.leadflowJobs.customerConversationSession.useQuery({ phone: requestedPhone }, { enabled: !hasSession && normalizedPhone(requestedPhone).length === 10, staleTime: 30_000, refetchOnWindowFocus: false });
  const sessionId = hasSession ? sessionParam : sessionLookup.data?.sessionId ?? 0;
  const conversation = trpc.leads.getCsConversation.useQuery({ sessionId }, { enabled: Number.isSafeInteger(sessionId) && sessionId > 0, staleTime: 30_000, refetchOnWindowFocus: false });
  const messages = useMemo(() => { try { const parsed = JSON.parse(conversation.data?.messageHistory ?? "[]"); return Array.isArray(parsed) ? parsed.filter((value): value is ConversationMessage => Boolean(value) && typeof value.content === "string") : []; } catch { return []; } }, [conversation.data?.messageHistory]);
  const calls = useMemo(() => (conversation.data?.calls ?? []) as CallEntry[], [conversation.data?.calls]);
  const phone = conversation.data?.leadPhone || requestedPhone;
  const profileQuery = trpc.leadflowJobs.customerProfile.useQuery({ phone }, { enabled: normalizedPhone(phone).length === 10, staleTime: 60_000, refetchOnWindowFocus: false });
  const profile: Profile = (profileQuery.data as Profile | undefined) ?? { name: null, email: null, upcoming: null, history: [], payment: null };
  const name = conversation.data?.leadName || profile.name || params.get("name") || "Customer";
  const service = profile.upcoming ?? profile.history[0] ?? null;
  const loading = sessionLookup.isLoading || conversation.isLoading || profileQuery.isLoading;
  return (
    <div className="bb-crm bb-crmprofile">
      <button type="button" className="bb-crmback" onClick={() => setLocation(CUSTOMERS_HREF)}>← Customers</button>
      <div className="bb-crmhead">
        <div className="bb-crmname">
          <span className="bb-crmavatar is-big">{initialsOf(name)}</span>
          <div>
            <h1>{name}</h1>
            <p className="bb-crmmuted">{displayPhone(phone)}{profile.email ? ` · ${profile.email}` : ""}{loading ? " · Loading…" : ""}</p>
            <div className="bb-crmchips"><span className="bb-crmtag">{relationship(service?.frequency ?? null)}</span><span className="bb-crmtag">{profile.history.length} service record{profile.history.length === 1 ? "" : "s"}</span></div>
          </div>
        </div>
        <div className="bb-crmactions">
          <button type="button" className="bb-btn bb-btn-sm" onClick={() => setTab("messages")}>Message</button>
          <button type="button" className="bb-btn bb-btn-sm" onClick={() => setTab("my-home")}>View home</button>
          <a className="bb-btn bb-btn-sm" href={SMS_WORKSPACE_HREF}>Open Inbox</a>
        </div>
      </div>
      <nav className="bb-crmtabs" aria-label="Customer profile sections">
        {TABS.map((item) => <button type="button" key={item.id} className={tab === item.id ? "is-on" : ""} aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>)}
      </nav>
      {conversation.isError ? <p className="bb-crmcontext" role="status">Customer conversation could not be loaded. Open the customer again from the Inbox.</p> : null}
      {profileQuery.isError ? <p className="bb-crmcontext" role="status">LeadFlow service context could not be loaded for this customer.</p> : null}
      {tab === "overview" ? <Overview name={name} profile={profile} messages={messages} calls={calls} go={setTab} />
        : tab === "bookings" ? <section className="bb-crmcard"><h3>Booking history</h3>{profile.history.length ? profile.history.map((item) => <ServiceLine key={item.id} service={item} />) : <p className="bb-crmmuted">No LeadFlow service records are available for this customer.</p>}</section>
        : tab === "messages" ? <Messages name={name} messages={messages} calls={calls} />
        : tab === "payments" ? <Payments profile={profile} />
        : <MyHome profile={profile} />}
    </div>
  );
}

export default function BaseboardCustomers() {
  const search = useSearch();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const sessionId = Number(params.get("sessionId"));
  const detail = (Number.isSafeInteger(sessionId) && sessionId > 0) || normalizedPhone(params.get("phone")).length === 10;
  return <BbShell active="customers">{detail ? <CustomerProfile key={search} params={params} /> : <CustomerList />}</BbShell>;
}
