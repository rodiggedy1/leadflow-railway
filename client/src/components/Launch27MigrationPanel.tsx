import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Loader2, RefreshCw, ToggleLeft, ToggleRight, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import Launch27CardsSection from "./Launch27CardsSection";

/**
 * Launch27 → LeadFlow booking migration (Release 2, admin only). Preview reads Launch27 and writes nothing; "Migrate"
 * creates LeadFlow bookings for the ticked schedules; "Undo" reverses a booking only while nothing has happened since.
 * Nothing here sends a message to a customer or team, and payments stay in Launch27.
 */
const money = (cents: number | null | undefined) => cents == null ? "—" : `$${(cents / 100).toFixed(2)}`;
const FREQUENCY: Record<string, string> = { "one-time": "One time", weekly: "Weekly", biweekly: "Every 2 weeks", triweekly: "Every 3 weeks", fourweekly: "Every 4 weeks", monthly: "Monthly" };
const STATUS: Record<string, { label: string; tone: string }> = {
  ready: { label: "Ready", tone: "#0f7b3f" }, needs_confirmation: { label: "Confirm first", tone: "#9a6700" },
  blocked: { label: "Needs review", tone: "#b42318" }, migrated: { label: "Already in LeadFlow", tone: "#475467" },
};
const maskStripe = (id: string | null) => id ? `${id.slice(0, 4)}…${id.slice(-4)}` : "—";
const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export default function Launch27MigrationPanel() {
  const utils = trpc.useUtils();
  const status = trpc.launch27Migration.status.useQuery(undefined, { retry: false });
  const preview = trpc.launch27Migration.preview.useMutation({ onError: error => toast.error(error.message) });
  const migrate = trpc.launch27Migration.migrate.useMutation({ onError: error => toast.error(error.message), onSettled: () => void utils.launch27Migration.status.invalidate() });
  const undo = trpc.launch27Migration.undo.useMutation({ onError: error => toast.error(error.message), onSettled: () => void utils.launch27Migration.status.invalidate() });
  const [days, setDays] = useState(45);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "ready" | "needs_confirmation" | "blocked">("all");
  const data = preview.data;
  // Customers already in LeadFlow aren't listed (owner, 2026-12-09); the totals line still counts them.
  const schedules = useMemo(() => (data?.schedules ?? []).filter(row => row.status !== "migrated" && (filter === "all" || row.status === filter)), [data, filter]);
  const selectable = (key: string) => data?.schedules.some(row => row.key === key && (row.status === "ready" || row.status === "needs_confirmation")) ?? false;
  const toggle = (list: string[], key: string) => list.includes(key) ? list.filter(item => item !== key) : [...list, key];
  const runPreview = () => { setSelected([]); setConfirmed([]); preview.mutate({ days }); };
  const runMigrate = async () => {
    const keys = selected.filter(selectable);
    if (!keys.length) return;
    if (!window.confirm(`Create ${keys.length} LeadFlow booking${keys.length === 1 ? "" : "s"} from Launch27?\n\nNothing is sent to customers or teams. Payments stay in Launch27. You can undo a booking until something happens on it.`)) return;
    const result = await migrate.mutateAsync({ days, scheduleKeys: keys, confirmDuplicates: confirmed.filter(key => keys.includes(key)) });
    const done = result.outcomes.filter(outcome => outcome.result === "migrated").length;
    toast.success(`${done} of ${keys.length} migrated.`);
    preview.mutate({ days });
    setSelected([]);
  };
  const lastOutcomes = migrate.data?.outcomes ?? [];
  const batches = status.data?.batches ?? [];

  return <section className="settings-single" aria-label="Launch27 migration">
    <section className="settings-card">
      <header><div><span>Booking migration</span><h2>Launch27 → LeadFlow</h2>
        <p>Moves customers' upcoming Launch27 bookings into LeadFlow, so staff and AI manage them here. Prices are kept exactly; Day Board visits keep their history, photos and portal activity. Nothing is sent to customers or teams. <b>Payments stay in Launch27.</b></p></div></header>
      <div className="settings-live-fields">
        {status.isLoading ? <Loader2 className="settings-live-loader animate-spin" /> : status.isError ? <div className="settings-live-empty">Only admin staff can use the migration tool.</div> : <>
          <article className="settings-live-field"><div><b>Launch27 source</b><p>{status.data?.source === "launch27" ? "Live Launch27 (read only)." : "Not available: Launch27 isn't connected here."}</p></div></article>
          <article className="settings-live-field"><div><b>Recurring visits</b><p>{status.data?.recurringVisitsOn ? "On: LeadFlow adds each migrated customer's later visits." : "Off. Turn on Recurring visits (General tab) before migrating: migrated customers rely on it for their visits after the Launch27 dates."}</p></div></article>
          <article className="settings-live-field"><div><b>Preview window</b><p>Upcoming Launch27 visits from today. Today's visits are included unless the team has already started or finished them. A longer window reads Launch27 for more days.</p></div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <select aria-label="Preview window" value={days} onChange={event => setDays(Number(event.target.value))}>{[14, 30, 45, 60, 90].map(value => <option key={value} value={value}>{value} days</option>)}</select>
              <button type="button" className="settings-save" disabled={preview.isPending || !status.data?.source} onClick={runPreview}>{preview.isPending ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}Preview</button>
            </div></article>
        </>}
      </div>
    </section>

    {data && <section className="settings-card" aria-label="Migration preview">
      <header><div><span>Preview · live Launch27 · {dayLabel(data.window.startDate)} – {dayLabel(data.window.endDate)}</span>
        <h2>{data.schedules.length} schedule{data.schedules.length === 1 ? "" : "s"}</h2>
        <p>{data.totals.ready} ready · {data.totals.needs_confirmation} to confirm · {data.totals.blocked} need review · {data.totals.migrated} already in LeadFlow (not listed). Nothing has been changed.</p></div>
        <button type="button" className="settings-save" disabled={!selected.filter(selectable).length || migrate.isPending || !data.recurringVisitsOn} onClick={() => void runMigrate()}>
          {migrate.isPending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}Migrate selected ({selected.filter(selectable).length})</button></header>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "0 0 10px" }}>
        {(["all", "ready", "needs_confirmation", "blocked"] as const).map(value => <button key={value} type="button" className={`settings-quiet ${filter === value ? "is-active" : ""}`} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === "all" ? "All" : STATUS[value].label}</button>)}
        <button type="button" className="settings-quiet" onClick={() => setSelected(data.schedules.filter(row => row.status === "ready").map(row => row.key))}>Select all ready</button>
      </div>
      <div className="settings-pay-list" role="list">
        {schedules.map(row => {
          const expanded = open === row.key;
          const canSelect = row.status === "ready" || row.status === "needs_confirmation";
          return <article key={row.key} role="listitem" data-schedule-key={row.key} style={{ display: "block" }}>
            <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
              <input type="checkbox" aria-label={`Select ${row.customerName}`} disabled={!canSelect} checked={selected.includes(row.key)} onChange={() => setSelected(toggle(selected, row.key))} />
              <button type="button" aria-label={expanded ? "Hide details" : "Show details"} onClick={() => setOpen(expanded ? null : row.key)} style={{ background: "none", border: 0, padding: 0 }}>{expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <b>{row.customerName}</b> <small style={{ color: STATUS[row.status].tone, fontWeight: 600 }}>· {STATUS[row.status].label}</small>
                <small style={{ display: "block" }}>{row.recurrence ? FREQUENCY[row.recurrence] : `Launch27: ${row.launch27Frequency || "no frequency"}`}{row.discountLabel ? ` (${row.discountLabel})` : ""} · next {dayLabel(row.firstVisit.date)} {row.firstVisit.localTime ?? ""} · {money(row.firstVisit.amountCents)}{row.recurrence && row.recurrence !== "one-time" ? `, then ${money(row.laterVisitAmountCents)}` : ""} · {row.visits.length} visit{row.visits.length === 1 ? "" : "s"} · {row.leadflowTeam ? row.leadflowTeam.name : row.launch27Team ? `${row.launch27Team.title} (not linked)` : "No team"}</small>
                {row.flags.filter(item => item.severity !== "info").map(item => <small key={item.code} style={{ display: "block", color: item.severity === "blocking" ? "#b42318" : "#9a6700" }}><AlertTriangle size={12} /> {item.message}</small>)}
                {row.status === "needs_confirmation" && <label style={{ display: "block", fontSize: 12 }}><input type="checkbox" checked={confirmed.includes(row.key)} onChange={() => setConfirmed(toggle(confirmed, row.key))} /> {row.flags.filter(item => item.severity === "confirm").every(item => item.code === "possible_duplicate") ? "I checked: this is a different schedule, migrate it." : "I checked the points above: migrate it."}</label>}
              </div>
            </div>
            {expanded && <div style={{ padding: "8px 0 4px 52px", fontSize: 13 }}>
              <p>{row.customerPhone} · {row.customerEmail} · {row.address}</p>
              <p>{row.serviceName} · {row.hourly ? row.hourly.label : row.homeLabel ?? `${row.bedrooms ?? "?"} bed · ${row.bathrooms ?? "?"} bath`}{row.extras.length ? ` · Extras: ${row.extras.join(", ")}` : ""}</p>
              {row.instructions && <p><b>Instructions:</b> {row.instructions}</p>}
              {row.staffNotes && <p><b>Staff notes:</b> {row.staffNotes}</p>}
              <p>Stripe customer (kept for the payment migration): {maskStripe(row.stripeCustomerId)}</p>
              {row.existingBookings.length > 0 && <p>Existing LeadFlow bookings: {row.existingBookings.map(item => `${item.publicBookingNumber} (${FREQUENCY[item.recurrence] ?? item.recurrence}, ${item.status})`).join(", ")}</p>}
              <table style={{ width: "100%", borderCollapse: "collapse" }}><thead><tr><th align="left">Date</th><th align="left">Time</th><th align="left">Price</th><th align="left">Team</th><th align="left">Day Board</th></tr></thead>
                <tbody>{row.visits.map(visit => <tr key={visit.launch27BookingId}><td>{dayLabel(visit.date)}</td><td>{visit.localTime ?? "—"}</td><td>{money(visit.amountCents)}</td><td>{visit.teamTitle ?? "—"}</td>
                  <td>{visit.state === "imported" ? "converted in place" : visit.state === "not_imported" ? "added" : "already LeadFlow"}</td></tr>)}</tbody></table>
              {row.flags.filter(item => item.severity === "info").map(item => <small key={item.code} style={{ display: "block" }}>{item.message}</small>)}
            </div>}
          </article>;
        })}
        {!schedules.length && <div className="settings-live-empty">No schedules{filter === "all" ? " in this window" : " with this status"}.</div>}
      </div>
      {data.services.length > 0 && <details style={{ paddingTop: 10 }} aria-label="Launch27 services in this window">
        <summary><b>Launch27 services in this window ({data.services.length})</b> · how each one is migrated</summary>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}><thead><tr><th align="left">Launch27 service</th><th align="left">Schedules</th><th align="left">Migrated as</th><th align="left">Shown as</th><th align="left">Launch27 fields</th></tr></thead>
          <tbody>{data.services.map(service => <tr key={service.name}><td>{service.name || "—"}</td><td>{service.schedules} ({service.visits} visits)</td>
            <td style={{ color: service.treatedAs.includes("needs home details") ? "#b42318" : undefined }}>{service.treatedAs.join(" / ")}</td><td>{service.details.join(" / ")}</td>
            <td>{service.launch27Parameters.join(", ") || "—"}</td></tr>)}</tbody></table>
      </details>}
      {lastOutcomes.length > 0 && <div style={{ paddingTop: 10 }} aria-label="Last migration results">
        <b>Last migration</b>
        {lastOutcomes.map(outcome => <small key={outcome.key} style={{ display: "block", color: outcome.result === "migrated" ? "#0f7b3f" : "#b42318" }}>
          {outcome.customerName || outcome.key}: {outcome.result === "migrated" ? `${outcome.publicBookingNumber} · ${outcome.visitsConverted} converted, ${outcome.visitsCreated} added, ${outcome.laterVisitsAdded} later visits` : outcome.reason}</small>)}
      </div>}
    </section>}

    {/* Cards and billing (owner-approved 2026-12-02). */}
    {status.isSuccess && <Launch27CardsSection />}

    <section className="settings-card" aria-label="Migration batches">
      <header><div><span>Undo</span><h2>Migrated batches</h2><p>Undo puts the Day Board visits back exactly as they were and removes the LeadFlow booking. It's refused for any booking with activity since migration (a change, an AI action, team-portal activity, a message or a payment record); those are listed for you.</p></div></header>
      <div className="settings-pay-list">
        {batches.map(batch => {
          const active = batch.bookings.filter(item => !item.undoneAt);
          return <article key={batch.batchId} style={{ display: "block" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <div><b>{new Date(batch.migratedAt).toLocaleString()}</b><small style={{ display: "block" }}>by {batch.migratedBy} · {batch.bookings.length} booking{batch.bookings.length === 1 ? "" : "s"}{active.length !== batch.bookings.length ? ` · ${batch.bookings.length - active.length} undone` : ""}</small></div>
              <button type="button" className="settings-quiet" disabled={!active.length || undo.isPending} onClick={() => { if (window.confirm(`Undo ${active.length} migrated booking${active.length === 1 ? "" : "s"}?`)) undo.mutate({ batchId: batch.batchId }); }}><Undo2 size={14} />Undo batch</button>
            </div>
            {batch.bookings.map(item => <small key={item.bookingId} style={{ display: "block" }}>{item.publicBookingNumber} · {item.customerName} · {item.visits} visits{item.undoneAt ? ` · undone ${new Date(item.undoneAt).toLocaleString()}` : ""}
              {!item.undoneAt && <button type="button" className="settings-quiet" style={{ marginLeft: 8 }} disabled={undo.isPending} onClick={() => { if (window.confirm(`Undo ${item.customerName}?`)) undo.mutate({ bookingIds: [item.bookingId] }); }}>Undo</button>}</small>)}
          </article>;
        })}
        {!batches.length && <div className="settings-live-empty">No migrations yet.</div>}
      </div>
      {undo.data && <div style={{ paddingTop: 10 }} aria-label="Last undo results">{undo.data.map(outcome => <small key={outcome.bookingId} style={{ display: "block", color: outcome.result === "undone" ? "#0f7b3f" : "#b42318" }}>
        {outcome.publicBookingNumber} · {outcome.customerName}: {outcome.result === "undone" ? "undone" : outcome.result === "already_undone" ? "already undone" : `not undone: ${outcome.reasons.join(" ")}`}</small>)}</div>}
    </section>

    {/* Move to LeadFlow from the Booking CRM (owner-approved 2026-12-09): each job added to a booking or removed as a copy, with its undo. */}
    {status.isSuccess && <MovedLaunch27Jobs />}

    {/* Launch27 changes by migrated customers (owner-approved 2026-12-15). */}
    {status.isSuccess && <Launch27ChangeWatchSection />}
  </section>;
}

/** Launch27 changes by migrated customers (owner-approved 2026-12-15): off by default; "Check now" does the same as the 30-minute check. */
function Launch27ChangeWatchSection() {
  const utils = trpc.useUtils();
  const state = trpc.launch27Migration.changeWatch.useQuery(undefined, { retry: false });
  const save = trpc.launch27Migration.setChangeWatch.useMutation({ onError: error => toast.error(error.message), onSettled: () => void utils.launch27Migration.changeWatch.invalidate() });
  const run = trpc.launch27Migration.runChangeWatchNow.useMutation({ onError: error => toast.error(error.message), onSettled: () => void utils.launch27Migration.changeWatch.invalidate() });
  const enabled = state.data?.enabled ?? false;
  const last = state.data?.lastRun ?? null;
  return <section className="settings-card" aria-label="Launch27 changes by migrated customers">
    <header><div><span>Alerts</span><h2>Launch27 changes by migrated customers</h2>
      <p>LeadFlow keeps a picture of migrated customers' cleanings in Launch27 for the next 90 days. It checks the next 14 days every 30 minutes (6 AM–9:30 PM) and all 90 days every night and on Check now. When a migrated customer moves, cancels or adds a cleaning in Launch27 and LeadFlow doesn't show it, a card appears in Command Chat. A new booking in Launch27 by any other customer (including new customers LeadFlow has never seen) also raises a "New booking in Launch27" card; Launch27's own repeat visits of a recurring booking don't. Changes made in LeadFlow never raise a card. Nothing is changed automatically, nothing is sent, and nothing is written to Launch27.</p></div></header>
    <div className="settings-live-fields">
      {state.isLoading ? <Loader2 className="settings-live-loader animate-spin" /> : state.isError ? <div className="settings-live-empty">Only admin staff can view or change this setting.</div> : <>
        <article className="settings-live-field"><div><b>Watch Launch27 for changes</b><p>Off until you turn it on. The first check only takes a picture of the next 90 days in Launch27 (no cards); it takes about a minute. Turning it off forgets the picture.</p></div>
          <button type="button" className={`settings-toggle ${enabled ? "is-on" : ""}`} disabled={save.isPending} aria-pressed={enabled}
            onClick={() => save.mutate({ enabled: !enabled })}>{enabled ? <ToggleRight size={29} /> : <ToggleLeft size={29} />}<span>{enabled ? "Enabled" : "Disabled"}</span></button></article>
        <article className="settings-live-field"><div><b>Last check</b>
          {last ? <p>{new Date(last.at).toLocaleString()} ({last.by}{last.scope === "near" ? ", next 14 days" : last.scope === "full" ? ", all 90 days" : ""}): {last.error ? last.error
            : last.firstPicture ? `first picture taken: ${last.visitsWatched} visits of ${last.customersWatched} migrated customers (${dayLabel(last.start)} – ${dayLabel(last.end)}).`
            : `${last.visitsWatched} visits of ${last.customersWatched} migrated customers checked; ${last.changesSeen} Launch27 change${last.changesSeen === 1 ? "" : "s"}, ${last.alreadyInLeadFlow} already in LeadFlow, ${last.cardsCreated} card${last.cardsCreated === 1 ? "" : "s"} raised${last.othersFirstPicture ? "; new bookings by other customers are watched from now on"
              : typeof last.newBookingCards === "number" ? ` (${last.newBookingCards} for new Launch27 booking${last.newBookingCards === 1 ? "" : "s"})` : ""}.`}</p>
            : <p>Not checked yet.</p>}</div>
          <button type="button" className="settings-quiet" disabled={!enabled || run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}Check now</button></article>
      </>}
    </div>
  </section>;
}

function MovedLaunch27Jobs() {
  const utils = trpc.useUtils();
  const records = trpc.launch27Migration.moveRecords.useQuery(undefined, { retry: false });
  const undo = trpc.launch27Migration.undoMove.useMutation({
    onError: error => toast.error(error.message),
    onSuccess: () => toast.success("Undone."),
    onSettled: () => void utils.launch27Migration.moveRecords.invalidate(),
  });
  const rows = records.data ?? [];
  return <section className="settings-card" aria-label="Launch27 jobs moved from the Booking CRM">
    <header><div><span>Undo</span><h2>Launch27 jobs moved from the Booking CRM</h2>
      <p>Jobs added to a LeadFlow booking or removed as a duplicate with "Move to LeadFlow". Put back restores a removed copy exactly; Undo turns an added appointment back into the Launch27 job it was, while nothing has happened to it since.</p></div></header>
    <div className="settings-pay-list">
      {rows.map(row => <article key={row.id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <div><b>{row.customerName} · {dayLabel(row.date)}</b>
          <small style={{ display: "block" }}>{row.kind === "moved" ? `Added to ${row.publicBookingNumber}` : "Launch27 copy removed"} · by {row.by} · {new Date(row.at).toLocaleString()}{row.undoneAt ? ` · undone ${new Date(row.undoneAt).toLocaleString()}` : ""}</small></div>
        {!row.undoneAt && <button type="button" className="settings-quiet" disabled={undo.isPending}
          onClick={() => { if (window.confirm(row.kind === "moved" ? `Turn ${row.customerName}'s ${row.date} appointment back into a Launch27 job?` : `Put back ${row.customerName}'s Launch27 job of ${row.date}?`)) undo.mutate({ recordId: row.id }); }}>
          <Undo2 size={14} />{row.kind === "moved" ? "Undo" : "Put back"}</button>}
      </article>)}
      {!rows.length && <div className="settings-live-empty">{records.isLoading ? "Loading…" : "None yet."}</div>}
    </div>
  </section>;
}
