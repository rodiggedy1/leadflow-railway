// Baseboard Invoices (owner, 2026-12-17): the prototype's Invoices page (Baseboard v33.2 .ivpage) with every function of
// the live invoice workspace (/admin/invoices/collect, InvoiceCollection.tsx + ExistingInvoicePanel.tsx). The builder's
// helpers are word-for-word copies in baseboard/invoiceApi.ts (InvoiceCollection.tsx is frozen by its own tests).
// - The list, number cards, tabs and invoice popup read saved invoices through the same /admin/existing/* calls.
// - "Group invoice" is the old "One invoice. Every service date." builder in a popup: same /admin/lookup, mark-paid,
//   issue and send calls with the same request bodies, so it creates the same customer page where the customer pays one
//   date or all of them through Stripe. New: the client is found by NAME first (read-only /admin/clients/search), then
//   the dates are chosen as a separate step. Phone/email entry is still there.
// The prototype's Void / Save draft / Send reminder buttons were demo-only and are not built (see PARITY.md).
// Checklist: docs/claude/baseboard/PARITY.md; server/baseboardInvoicesParity.test.ts fails if a function goes missing.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InvoicePersonPanel } from "@/baseboard/InvoiceCards";
import { ArrowRight, Check, Copy, Download, ExternalLink, FileText, Loader2, LockKeyhole, Plus, RefreshCw, Search, X } from "lucide-react";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import {
  INVOICE_TABS, boardInvoiceStatus, clientMatchDetail, customerSubtitle, dateRangeShortcut, easternToday, filterInvoices, invoiceInitials,
  invoiceStats, shortInvoiceNumber, statusBadgeClass, tabCount, type InvoiceBoardDetail, type InvoiceClientMatch, type InvoiceTab,
} from "@/baseboard/invoicesBoard";
import { API, day, money, request, serviceBalance, validDate, type IssuedResult, type LookupResult } from "@/baseboard/invoiceApi";
import {
  day as savedDay, editable, eligibleLine, existingInvoiceAmounts, existingInvoicePublicUrl, statusLabel,
} from "@/components/invoices/ExistingInvoicePanel";
import { safeSum, type InvoiceClient, type InvoiceExistingSearchResult, type InvoiceExistingSummary, type InvoiceExistingView, type InvoiceService } from "../../../shared/payableInvoice";
import "@/baseboard/baseboard-invoices.css";

function useEscape(onEscape: () => void) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => { if (event.key === "Escape") onEscape(); };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onEscape]);
}

// ── Saved invoice popup (prototype ivOpen) — ExistingInvoicePanel's open / refresh / mark-paid / copy steps ─────────
function SavedInvoiceDialog({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: (summary: InvoiceExistingSummary) => void }) {
  const [view, setView] = useState<InvoiceExistingView | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mounted = useRef(false);
  const currentRequest = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const saving = useRef(false);
  const markKey = useRef(crypto.randomUUID());
  const current = (abort: AbortController) => mounted.current && !abort.signal.aborted && currentRequest.current === abort;
  const clearSelection = () => { setSelected([]); setPaidConfirmed(false); markKey.current = crypto.randomUUID(); };
  const begin = (name: string) => {
    currentRequest.current?.abort();
    const abort = new AbortController(); currentRequest.current = abort;
    busyRef.current = true; saving.current = name === "save";
    setBusy(true); setAction(name); setError(""); setNotice("");
    return abort;
  };
  const finish = (abort: AbortController) => { if (!current(abort)) return; busyRef.current = false; saving.current = false; setBusy(false); setAction(""); };
  const replaceView = (data: InvoiceExistingView) => {
    setView(data); clearSelection();
    const totals = existingInvoiceAmounts(data.invoice);
    if (totals) onChanged({ id: data.invoice.id, number: data.invoice.number, clientName: data.invoice.clientName, from: data.invoice.from, to: data.invoice.to, dueDate: data.invoice.dueDate, status: data.invoice.status, ...totals });
  };
  const open = async (refresh = false) => {
    if (!mounted.current || saving.current || (refresh && busyRef.current)) return;
    const abort = begin(refresh ? "refresh" : "open");
    clearSelection(); if (!refresh) setView(null);
    try {
      const data = await request<InvoiceExistingView>(`/admin/existing/${id}`, "GET", undefined, abort.signal);
      if (!current(abort)) return;
      if (data.invoice.id !== id) throw new Error("Invoice data could not be verified. Refresh saved invoice.");
      replaceView(data);
    } catch (value) { if (current(abort)) { setView(null); setError(value instanceof Error ? value.message : "Could not open this invoice. Please try again."); } }
    finally { finish(abort); }
  };
  useEffect(() => {
    mounted.current = true; void open();
    return () => { mounted.current = false; currentRequest.current?.abort(); currentRequest.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const close = useCallback(() => { if (!saving.current) onClose(); }, [onClose]);
  useEscape(close);
  const invoice = view?.invoice;
  const totals = invoice ? existingInvoiceAmounts(invoice) : null;
  const canEdit = !!invoice && !!totals && editable(invoice) && new Set(invoice.lines.map(row => row.id)).size === invoice.lines.length && /^[a-f0-9]{64}$/.test(view!.reviewHash);
  const eligible = canEdit ? invoice!.lines.filter(eligibleLine) : [];
  const selectedRows = eligible.filter(row => selected.includes(row.id));
  const selectedAmount = safeSum(selectedRows.map(row => row.amountCents));
  const changeSelection = (ids: number[]) => {
    if (!mounted.current || busyRef.current || !canEdit) return;
    setSelected(Array.from(new Set(ids)).filter(value => eligible.some(row => row.id === value))); setPaidConfirmed(false); setError(""); setNotice(""); markKey.current = crypto.randomUUID();
  };
  const save = async () => {
    if (!mounted.current || busyRef.current || !view || !canEdit || !paidConfirmed || !selectedRows.length) return;
    const abort = begin("save");
    try {
      const data = await request<InvoiceExistingView>(`/admin/existing/${id}/mark-paid`, "POST", { requestId: markKey.current, lineIds: selectedRows.map(row => row.id), reviewHash: view.reviewHash, confirmed: true }, abort.signal);
      if (!current(abort)) return;
      if (data.invoice.id !== id) throw new Error("Invoice data could not be verified. Refresh saved invoice.");
      replaceView(data); setNotice("Invoice updated. Payment recorded by staff. No charge was made and no email or SMS was sent. The invoice number and customer link are unchanged.");
    } catch (value) {
      // Keep the same UUID and selection after ambiguous failures; no automatic retry.
      if (current(abort)) setError(value instanceof Error ? value.message : "Invoice updates could not be saved. Retry the same selection or refresh saved invoice before changing it.");
    } finally { finish(abort); }
  };
  const publicUrl = view && typeof window !== "undefined" ? existingInvoicePublicUrl(view.url, window.location.origin) : null;
  const copy = async () => {
    if (!mounted.current || busyRef.current || !publicUrl) return;
    try { await navigator.clipboard.writeText(publicUrl); if (mounted.current) { setNotice("Invoice link copied."); setError(""); } }
    catch { if (mounted.current) setError("Could not copy the link. Open the customer page and copy its address."); }
  };
  const badge = invoice && totals ? boardInvoiceStatus({ status: invoice.status, dueDate: invoice.dueDate, balanceCents: totals.balanceCents }, easternToday()) : null;

  return (
    <div className="bb-inv-backdrop" onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="bb-inv-dialog" role="dialog" aria-modal="true" aria-labelledby="bb-inv-saved-title">
        <header className="bb-inv-dialog-head">
          <div>
            <h2 id="bb-inv-saved-title">{invoice?.number || "Saved invoice"}</h2>
            {badge && <span className={`bb-inv-badge ${statusBadgeClass(badge)}`} title={statusLabel(invoice!.status)}>{badge}</span>}
          </div>
          <button type="button" className="bb-inv-icon" aria-label="Close" disabled={action === "save"} onClick={close}><X size={16} /></button>
        </header>
        {action === "open" && <p className="bb-inv-loading" role="status"><Loader2 size={15} className="bb-inv-spin" /> Opening saved invoice…</p>}
        {view && invoice && <>
          <h3>{view.client.name}</h3>
          <div className="bb-inv-line"><span>Service period</span><b>{savedDay(invoice.from)} — {savedDay(invoice.to)}</b></div>
          <div className="bb-inv-line"><span>Due date</span><b>{savedDay(invoice.dueDate)}</b></div>
          {canEdit && eligible.length > 0 && <label className="bb-inv-check bb-inv-selectall"><input type="checkbox" checked={eligible.every(row => selected.includes(row.id))} disabled={busy} onChange={() => changeSelection(eligible.every(row => selected.includes(row.id)) ? [] : eligible.map(row => row.id))} />Select all fully unpaid lines <span>{selectedRows.length} selected</span></label>}
          <div className="bb-inv-lines">
            {invoice.lines.map(row => (
              <label className={`bb-inv-service ${selected.includes(row.id) ? "is-selected" : ""} ${row.paidCents >= row.amountCents ? "is-paid" : ""}`} key={row.id}>
                <input type="checkbox" aria-label={`Mark ${savedDay(row.date)} service already paid`} checked={selected.includes(row.id)} disabled={busy || !canEdit || !eligibleLine(row)} onChange={() => changeSelection(selected.includes(row.id) ? selected.filter(value => value !== row.id) : [...selected, row.id])} />
                <div className="bb-inv-service-info">
                  <strong>{row.description}</strong>
                  <span>{savedDay(row.date)} · {row.address || "Address needs review"}</span>
                  {(row.manualPaidCents || 0) > 0 && <small>{money(row.manualPaidCents!)} recorded by staff</small>}
                  <small>{row.paidCents >= row.amountCents ? (row.manualPaidCents || 0) > 0 ? "Paid — recorded by staff" : "Paid" : row.paidCents > 0 ? "Partially paid — needs staff review; this line is read-only." : "Unpaid"}</small>
                </div>
                <div className="bb-inv-service-amount"><b>{money(row.amountCents)}</b><small>Paid {money(row.paidCents)}</small><small>Remaining {money(row.amountCents - row.paidCents)}</small></div>
              </label>
            ))}
          </div>
          {totals ? <>
            <div className="bb-inv-line"><span>Original invoice total</span><b>{money(totals.amountCents)}</b></div>
            <div className="bb-inv-line"><span>Already paid</span><b>{money(totals.paidCents)}</b></div>
            <div className="bb-inv-line bb-inv-balance"><strong>Balance due</strong><strong>{money(totals.balanceCents)}</strong></div>
          </> : <p className="bb-inv-error" role="alert">Invoice amounts need review. No payment can be recorded here.</p>}
          {!editable(invoice) && <p className="bb-inv-note">{invoice.activeAttemptId ? "A checkout is in progress. This invoice is read-only until that attempt is resolved. Refresh saved invoice to read the latest saved state; this does not contact Stripe." : invoice.status === "paid" ? "This invoice is fully paid and read-only. No payment is due." : invoice.status === "void" ? "This invoice is voided and read-only." : "A payment adjustment needs review. This invoice is read-only; recorded payments do not confirm that every line is paid."}</p>}
          {canEdit && <div className="bb-inv-markpaid">
            <h4>Payment already received?</h4>
            <p>Selected service lines: <strong>{selectedRows.length}</strong> · <strong>{money(selectedAmount)}</strong>. This records payment only; it does not charge the customer.</p>
            {invoice.lines.some(row => row.paidCents > 0 && row.paidCents < row.amountCents) && <p className="bb-inv-note">Partially paid lines, including partial Stripe payments, need staff review and cannot be selected here.</p>}
            <label className="bb-inv-check"><input type="checkbox" checked={paidConfirmed} disabled={busy || !selectedRows.length} onChange={event => { if (!busyRef.current) setPaidConfirmed(event.target.checked); }} />I confirm payment was already received for the {selectedRows.length} selected service line{selectedRows.length === 1 ? "" : "s"} ({money(selectedAmount)}).</label>
            <button type="button" className="bb-inv-primary" disabled={busy || !paidConfirmed || !selectedRows.length} onClick={() => void save()}>{action === "save" ? "Saving invoice updates…" : "Save invoice updates"}</button>
          </div>}
          {!publicUrl && <p className="bb-inv-note">The customer link is unavailable on this domain. Open the configured invoice workspace to use it.</p>}
          <p className="bb-inv-note">Refresh reads saved invoice data only. No Stripe check, new invoice, automatic email or SMS is created here.</p>
          <footer className="bb-inv-foot">
            <button type="button" className="bb-inv-button" disabled={busy} onClick={() => void open(true)}><RefreshCw size={14} />{action === "refresh" ? "Refreshing…" : "Refresh saved invoice"}</button>
            <a className="bb-inv-button" href={`${API}/admin/${invoice.id}/pdf`} target="_blank" rel="noopener noreferrer"><Download size={14} />Download PDF</a>
            {publicUrl && <button type="button" className="bb-inv-button" disabled={busy} onClick={() => void copy()}><Copy size={14} />Copy invoice link</button>}
            {publicUrl && <a className="bb-inv-primary" href={publicUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"><ExternalLink size={14} />Open customer page</a>}
          </footer>
        </>}
        {notice && <p className="bb-inv-notice" role="status">{notice}</p>}
        {error && <p className="bb-inv-error" role="alert">{error}</p>}
      </section>
    </div>
  );
}

// ── Group invoice popup — InvoiceCollectionPage's builder (lookup, mark paid, issue, send), client found by name first ──
function GroupInvoiceDialog({ onClose, onIssued }: { onClose: () => void; onIssued: () => void }) {
  const [nameQuery, setNameQuery] = useState("");
  const [matches, setMatches] = useState<InvoiceClientMatch[] | null>(null);
  const [picked, setPicked] = useState<InvoiceClientMatch | null>(null);
  const [byContact, setByContact] = useState(false);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [client, setClient] = useState<InvoiceClient | null>(null);
  const [services, setServices] = useState<InvoiceService[]>([]);
  const [reviewHash, setReviewHash] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ready, setReady] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [sendConfirmed, setSendConfirmed] = useState(false);
  const [sent, setSent] = useState(false);
  const [issued, setIssued] = useState<IssuedResult | null>(null);
  const [loaded, setLoaded] = useState(false);
  const issueKey = useRef(crypto.randomUUID());
  const markKey = useRef(crypto.randomUUID());
  const sendKey = useRef(crypto.randomUUID());
  const mounted = useRef(false);
  const currentRequest = useRef<AbortController | null>(null);
  const selectedRows = services.filter(row => row.eligible && selected.includes(row.id));
  const eligible = services.filter(row => row.eligible);
  const invoiceRows = eligible.filter(row => serviceBalance(row) > 0);
  const periodTotal = eligible.reduce((sum, row) => sum + row.amountCents, 0);
  const periodPaidTotal = eligible.reduce((sum, row) => sum + (row.paidCents || 0), 0);
  const periodBalance = eligible.reduce((sum, row) => sum + serviceBalance(row), 0);
  const currentlyUnpaid = selectedRows.filter(row => serviceBalance(row) > 0);
  const balance = selectedRows.reduce((sum, row) => sum + serviceBalance(row), 0);
  const hasContact = !!phone.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const today = easternToday();
  const current = (abort: AbortController) => mounted.current && !abort.signal.aborted && currentRequest.current === abort;
  const begin = (name: string) => { currentRequest.current?.abort(); const abort = new AbortController(); currentRequest.current = abort; setBusy(true); setAction(name); setError(""); setNotice(""); return abort; };
  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    request<{ paymentsReady: boolean; message?: string }>("/admin/status", "GET", undefined, abort.signal).then(data => {
      if (!mounted.current || abort.signal.aborted) return;
      setReady(data.paymentsReady); setStatusMessage(data.message || ""); setStatusLoaded(true);
    }).catch(value => {
      if (!mounted.current || abort.signal.aborted) return;
      setReady(false); setStatusLoaded(true); setStatusMessage(value instanceof Error ? value.message : "Invoice configuration could not be checked.");
    });
    return () => { mounted.current = false; abort.abort(); currentRequest.current?.abort(); };
  }, []);
  const invalidateSelection = () => { setPaidConfirmed(false); setIssued(null); setSendConfirmed(false); setSent(false); setNotice(""); issueKey.current = crypto.randomUUID(); markKey.current = crypto.randomUUID(); };
  const reset = () => { currentRequest.current?.abort(); currentRequest.current = null; setBusy(false); setAction(""); setClient(null); setServices([]); setReviewHash(""); setSelected([]); setLoaded(false); setError(""); invalidateSelection(); };
  const changeSelection = (ids: string[]) => { setSelected(ids); setPaidConfirmed(false); setNotice(""); markKey.current = crypto.randomUUID(); };
  const toggle = (id: string) => { if (busy || issued || !invoiceRows.some(row => row.id === id)) return; changeSelection(selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id]); };
  const findClients = async () => {
    if (busy) return;
    if (nameQuery.trim().length < 2) { setError("Enter at least two letters of the client's name."); return; }
    const abort = begin("clients"); setMatches(null);
    try {
      const data = await request<{ clients: InvoiceClientMatch[] }>("/admin/clients/search", "POST", { name: nameQuery.trim() }, abort.signal);
      if (!current(abort)) return;
      setMatches(data.clients);
    } catch (value) { if (current(abort)) setError(value instanceof Error ? value.message : "Could not find clients."); }
    finally { if (current(abort)) { setBusy(false); setAction(""); } }
  };
  const pick = (match: InvoiceClientMatch) => { reset(); setPicked(match); setPhone(match.phone); setEmail(match.email); };
  const changeClient = () => { reset(); setPicked(null); setPhone(""); setEmail(""); };
  const load = async () => {
    if (!validDate(from) || !validDate(to) || from > to) { setError("Choose a valid From and To service-date period."); return; }
    if (!phone.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError("Enter a phone or email."); return; }
    const abort = begin("lookup"); setClient(null); setServices([]); setReviewHash(""); setSelected([]); invalidateSelection();
    try {
      const data: LookupResult = await request<LookupResult>("/admin/lookup", "POST", { phone, email, from, to }, abort.signal);
      if (!current(abort)) return;
      setClient(data.client); setServices(data.services); setReviewHash(data.reviewHash); setLoaded(true);
    } catch (value) { if (current(abort)) setError(value instanceof Error ? value.message : "Could not load services."); }
    finally { if (current(abort)) { setBusy(false); setAction(""); } }
  };
  const markPaid = async () => {
    if (busy || !client || !reviewHash || !paidConfirmed || !currentlyUnpaid.length || issued) return;
    const abort = begin("mark");
    try {
      const data: LookupResult = await request<LookupResult>("/admin/mark-paid", "POST", { requestId: markKey.current, clientId: client.id, ...(client.id === 0 ? { phone: client.phone, email: client.email || "" } : {}), from, to, serviceIds: currentlyUnpaid.map(row => row.id), reviewHash }, abort.signal);
      if (!current(abort)) return;
      setClient(data.client); setServices(data.services); setReviewHash(data.reviewHash);
      setSelected([]);
      setPaidConfirmed(false); issueKey.current = crypto.randomUUID(); markKey.current = crypto.randomUUID();
      setNotice("Prior payment recorded. No charge was made. The invoice automatically includes the remaining unpaid services.");
    } catch (value) { if (current(abort)) setError(value instanceof Error ? value.message : "Prior payment could not be recorded."); }
    finally { if (current(abort)) { setBusy(false); setAction(""); } }
  };
  const issue = async () => {
    if (busy || issued || !client || !invoiceRows.length || !validDate(from) || !validDate(to) || from > to || !ready || !validDate(dueDate) || !reviewHash) return;
    const abort = begin("issue");
    try {
      const result = await request<IssuedResult>("/admin/issue", "POST", { requestId: issueKey.current, clientId: client.id, ...(client.id === 0 ? { phone: client.phone, email: client.email || "" } : {}), from, to, dueDate, serviceIds: invoiceRows.map(row => row.id), reviewHash, confirmedUnpaid: true }, abort.signal);
      if (!current(abort)) return;
      setIssued(result); setSendConfirmed(false); setSent(false); sendKey.current = crypto.randomUUID();
      onIssued();
    } catch (value) { if (current(abort)) setError(value instanceof Error ? value.message : "Invoice could not be issued."); }
    finally { if (current(abort)) { setBusy(false); setAction(""); } }
  };
  const send = async () => {
    if (busy || !issued || !client?.email || !sendConfirmed || sent) return;
    const abort = begin("send");
    try {
      const result = await request<{ message?: string }>(`/admin/${issued.invoice.id}/send`, "POST", { requestId: sendKey.current, confirmed: true }, abort.signal);
      if (!current(abort)) return;
      setSent(true); setSendConfirmed(false); setNotice(result.message || "Invoice email sent to the verified billing recipient.");
    } catch (value) { if (current(abort)) setError(value instanceof Error ? value.message : "Invoice email could not be sent."); }
    finally { if (current(abort)) { setBusy(false); setAction(""); } }
  };
  const copy = async () => { if (!issued) return; try { await navigator.clipboard.writeText(new URL(issued.url, window.location.origin).href); if (mounted.current) setNotice("Invoice link copied."); } catch { if (mounted.current) setError("Could not copy the link. Open the customer page and copy its address."); } };
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);
  useEscape(close);
  const shortcut = (kind: "thisMonth" | "lastMonth" | "last3Months") => { const range = dateRangeShortcut(kind, today); reset(); setFrom(range.from); setTo(range.to); };

  return (
    <div className="bb-inv-backdrop">
      <section className="bb-inv-dialog bb-inv-group" role="dialog" aria-modal="true" aria-labelledby="bb-inv-group-title">
        <header className="bb-inv-dialog-head">
          <div>
            <h2 id="bb-inv-group-title">Group invoice</h2>
            <p>One invoice for several cleanings. The customer can pay one date, several dates or all of them in one secure checkout.</p>
          </div>
          <button type="button" className="bb-inv-icon" aria-label="Close" disabled={busy} onClick={close}><X size={16} /></button>
        </header>

        <section className="bb-inv-step">
          <div className="bb-inv-step-title"><span>1</span><div><h3>Client</h3><p>{byContact ? "Find bookings by phone or email." : "Search by the client's name, then pick the right person."}</p></div></div>
          {picked && !byContact ? (
            <div className="bb-inv-picked">
              <span className="bb-inv-avatar">{invoiceInitials(picked.name)}</span>
              <div><b>{picked.name}</b><small>{clientMatchDetail(picked, day)}</small></div>
              <button type="button" className="bb-inv-button" disabled={busy || !!issued} onClick={changeClient}>Change</button>
            </div>
          ) : byContact ? (
            <div className="bb-inv-fields">
              <label>Client phone<input value={phone} onChange={event => { reset(); setPhone(event.target.value); }} autoComplete="off" /></label>
              <label>Billing email<input type="email" value={email} onChange={event => { reset(); setEmail(event.target.value); }} autoComplete="off" /></label>
            </div>
          ) : (
            <>
              <form className="bb-inv-namesearch" onSubmit={event => { event.preventDefault(); void findClients(); }}>
                <label className="bb-inv-searchfield"><Search size={15} /><input aria-label="Client name" placeholder="Client name…" value={nameQuery} maxLength={120} onChange={event => { setNameQuery(event.target.value); setMatches(null); }} autoComplete="off" /></label>
                <button type="submit" className="bb-inv-primary" disabled={busy}>{action === "clients" ? "Finding…" : "Find client"}</button>
              </form>
              {matches && (matches.length ? (
                <div className="bb-inv-matches" role="list" aria-label="Matching clients">
                  {matches.map(match => (
                    <button type="button" role="listitem" className="bb-inv-match" key={`${match.email}|${match.phone}`} onClick={() => pick(match)}>
                      <span className="bb-inv-avatar">{invoiceInitials(match.name)}</span>
                      <span><b>{match.name}</b><small>{clientMatchDetail(match, day)}</small></span>
                      <ArrowRight size={15} />
                    </button>
                  ))}
                </div>
              ) : <p className="bb-inv-note">No clients match that name. Check the spelling, or use phone or email instead.</p>)}
            </>
          )}
          <button type="button" className="bb-inv-link" disabled={busy || !!issued} onClick={() => { changeClient(); setByContact(value => !value); setMatches(null); }}>
            {byContact ? "Search by name instead" : "Use phone or email instead"}
          </button>
        </section>

        <section className={`bb-inv-step ${hasContact ? "" : "is-waiting"}`}>
          <div className="bb-inv-step-title"><span>2</span><div><h3>Dates</h3><p>Choose the service dates to bill. Every unpaid cleaning in this period goes on the invoice.</p></div></div>
          <div className="bb-inv-shortcuts">
            <button type="button" className="bb-inv-chip" disabled={busy || !!issued} onClick={() => shortcut("thisMonth")}>This month</button>
            <button type="button" className="bb-inv-chip" disabled={busy || !!issued} onClick={() => shortcut("lastMonth")}>Last month</button>
            <button type="button" className="bb-inv-chip" disabled={busy || !!issued} onClick={() => shortcut("last3Months")}>Last 3 months</button>
          </div>
          <div className="bb-inv-fields">
            <label>From service date<input type="date" value={from} onChange={event => { reset(); setFrom(event.target.value); }} /></label>
            <label>To service date<input type="date" value={to} onChange={event => { reset(); setTo(event.target.value); }} /></label>
          </div>
          <div className="bb-inv-step-foot">
            <span>{client ? <><Check size={14} /> {client.name}</> : hasContact ? "Pull this client's bookings for the dates above." : "Pick a client first."}</span>
            <button type="button" className="bb-inv-primary" onClick={load} disabled={busy || !hasContact}>{action === "lookup" ? "Loading…" : "Pull bookings"}<ArrowRight size={14} /></button>
          </div>
        </section>

        {loaded && <section className="bb-inv-step">
          <div className="bb-inv-step-title"><span>3</span><div><h3>Review service dates</h3><p>All unpaid dates are invoiced automatically. Paid dates remain visible for your records.</p></div><em>{services.length} services · {invoiceRows.length} unpaid</em></div>
          {services.length ? <div className="bb-inv-lines">{services.map(row => (
            <label className={`bb-inv-service ${selected.includes(row.id) ? "is-selected" : ""} ${serviceBalance(row) === 0 ? "is-paid" : ""}`} key={row.id}>
              <input type="checkbox" aria-label={`Mark ${day(row.date)} service already paid`} checked={selected.includes(row.id)} onChange={() => toggle(row.id)} disabled={!row.eligible || serviceBalance(row) === 0 || busy || !!issued} />
              <div className="bb-inv-service-info">
                <strong>{row.description}</strong>
                <span>{day(row.date)} · {row.address || "Address needs review"}</span>
                <small>{serviceBalance(row) === 0 ? row.paymentSource === "manual" ? "Paid — recorded by staff" : "Paid" : row.reason || (row.paidCents ? `${money(row.paidCents)} payment recorded · review remaining balance` : "Review this unpaid service before issuing")}</small>
              </div>
              <div className="bb-inv-service-amount"><b>{money(row.amountCents)}</b><small>{serviceBalance(row) === 0 ? "Paid" : row.paidCents ? `${money(serviceBalance(row))} remaining` : "Unpaid"}</small></div>
            </label>
          ))}</div> : <div className="bb-inv-empty"><FileText size={24} /><b>No services found</b><span>No cleanings for this client in these dates. We never fill in missing service dates or prices.</span></div>}
          {services.length > 0 && <div className="bb-inv-markpaid">
            <h4>Already paid before this invoice?</h4>
            <p>Use the row checkboxes only to record payments already received. They do not change which unpaid dates are invoiced. No charge is made.</p>
            <label className="bb-inv-check"><input type="checkbox" checked={invoiceRows.length > 0 && invoiceRows.every(row => selected.includes(row.id))} disabled={!invoiceRows.length || busy || !!issued} onChange={() => changeSelection(invoiceRows.every(row => selected.includes(row.id)) ? [] : invoiceRows.map(row => row.id))} />Select all unpaid dates to mark paid</label>
            <label className="bb-inv-check"><input type="checkbox" checked={paidConfirmed} onChange={event => setPaidConfirmed(event.target.checked)} disabled={busy || !currentlyUnpaid.length || !!issued} />I confirm payment was already received for the {currentlyUnpaid.length} selected unpaid service{currentlyUnpaid.length === 1 ? "" : "s"} ({money(balance)}).</label>
            <button type="button" className="bb-inv-button" onClick={markPaid} disabled={busy || !client || !reviewHash || !paidConfirmed || !currentlyUnpaid.length || !!issued}>{action === "mark" ? "Recording payment…" : "Mark selected services already paid"}<Check size={14} /></button>
          </div>}
        </section>}

        {loaded && <section className="bb-inv-step bb-inv-summary">
          <div className="bb-inv-step-title"><span>4</span><div><h3>Create the invoice</h3><p>{client?.name || "Matching bookings"} · {from && to ? `${day(from)} — ${day(to)}` : "Service-date period not selected"}</p></div></div>
          <div className="bb-inv-line"><span>Unpaid services</span><b>{invoiceRows.length}</b></div>
          <div className="bb-inv-line"><span>Service total</span><b>{money(periodTotal)}</b></div>
          <div className="bb-inv-line"><span>Already paid</span><b>{money(periodPaidTotal)}</b></div>
          <div className="bb-inv-line bb-inv-balance"><strong>Remaining balance</strong><strong>{money(periodBalance)}</strong></div>
          <p className="bb-inv-note">All unpaid services in this period. Recorded payments are deducted automatically.</p>
          <label className="bb-inv-due">Payment due date<input type="date" value={dueDate} disabled={busy} onChange={event => { setDueDate(event.target.value); invalidateSelection(); }} /></label>
          {!ready && <p className="bb-inv-gate">{statusLoaded ? statusMessage || "Secure payments are not configured. Please contact your administrator." : "Checking invoice configuration…"}</p>}
          {client && !invoiceRows.length && <p className="bb-inv-gate">No eligible unpaid services in this period. Nothing remains to invoice.</p>}
          {client && invoiceRows.length > 0 && !validDate(dueDate) && <p className="bb-inv-gate">Choose a payment due date to create the invoice page.</p>}
          <button type="button" className="bb-inv-primary bb-inv-create" onClick={issue} disabled={busy || !!issued || !client || !invoiceRows.length || !validDate(from) || !validDate(to) || from > to || !ready || !validDate(dueDate) || !reviewHash}>{action === "issue" ? "Creating invoice…" : "Create invoice page"}<ArrowRight size={15} /></button>
          <div className="bb-inv-secure"><LockKeyhole size={13} /> No charge is made when creating an invoice.</div>
          {issued && <div className="bb-inv-created">
            <strong><Check size={15} /> Invoice page created · {issued.invoice.number}</strong>
            <div className="bb-inv-created-actions">
              <a className="bb-inv-primary" href={issued.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />Open customer page</a>
              <button type="button" className="bb-inv-button" onClick={copy}><Copy size={14} /> Copy invoice link</button>
              <a className="bb-inv-button" href={`${API}/admin/${issued.invoice.id}/pdf`} target="_blank" rel="noopener noreferrer"><Download size={14} />Download PDF</a>
            </div>
            <small>{sent ? "Invoice email sent." : "No email or SMS has been sent."}</small>
            {client?.email ? <>
              <label className="bb-inv-check"><input type="checkbox" checked={sendConfirmed} onChange={event => setSendConfirmed(event.target.checked)} disabled={busy || sent} /><span>Send this invoice to the verified billing email: <strong>{client.email}</strong></span></label>
              <button type="button" className="bb-inv-button" onClick={send} disabled={busy || !sendConfirmed || sent}>{action === "send" ? "Sending invoice…" : sent ? "Invoice sent" : "Send invoice"}<ArrowRight size={13} /></button>
            </> : <small>No verified billing email is stored. The invoice has not been emailed.</small>}
          </div>}
        </section>}

        {notice && <p className="bb-inv-notice" role="status">{notice}</p>}
        {error && <p className="bb-inv-error" role="alert">{error}</p>}
        <footer className="bb-inv-foot"><button type="button" className="bb-inv-button" disabled={busy} onClick={close}>{issued ? "Done" : "Cancel"}</button></footer>
      </section>
    </div>
  );
}

// ── The page (prototype .ivpage) ────────────────────────────────────────────────────────────────────────────────────
export default function BaseboardInvoices() {
  const [rows, setRows] = useState<InvoiceExistingSummary[]>([]);
  const [matchedSearch, setMatchedSearch] = useState<string | null>(null);
  const [beforeId, setBeforeId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<InvoiceTab>("All");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const [details, setDetails] = useState<Map<number, InvoiceBoardDetail>>(() => new Map());
  const asked = useRef(new Set<number>());
  const mounted = useRef(false);
  const currentRequest = useRef<AbortController | null>(null);
  const today = easternToday();

  // ExistingInvoicePanel.find: the server search (invoice number, client name, phone or email; blank = recent), 50 a page.
  const find = useCallback(async (search: string, more = false, cursor: number | null = null) => {
    currentRequest.current?.abort();
    const abort = new AbortController(); currentRequest.current = abort;
    setLoading(true); setError("");
    try {
      const data = await request<InvoiceExistingSearchResult>("/admin/existing/search", "POST", { search, ...(more && cursor ? { beforeId: cursor } : {}) }, abort.signal);
      if (!mounted.current || abort.signal.aborted) return;
      const page = data.invoices.slice(0, 50);
      setRows(old => Array.from(new Map((more ? [...old, ...page] : page).map(row => [row.id, row])).values()));
      setMatchedSearch(search);
      setBeforeId(Number.isSafeInteger(data.nextBeforeId) && data.nextBeforeId! > 0 && (!more || !cursor || data.nextBeforeId! < cursor) ? data.nextBeforeId : null);
    } catch (value) { if (mounted.current && !abort.signal.aborted) setError(value instanceof Error ? value.message : "Could not find invoices. Please try again."); }
    finally { if (mounted.current && currentRequest.current === abort) setLoading(false); }
  }, []);
  useEffect(() => {
    mounted.current = true; void find("");
    return () => { mounted.current = false; currentRequest.current?.abort(); };
  }, [find]);

  // Issue date and service name for the rows on screen (read-only, 50 at a time). A failed read only leaves them blank.
  useEffect(() => {
    const missing = rows.map(row => row.id).filter(id => !asked.current.has(id));
    for (let start = 0; start < missing.length; start += 50) {
      const ids = missing.slice(start, start + 50);
      ids.forEach(id => asked.current.add(id));
      void request<{ details: InvoiceBoardDetail[] }>("/admin/board/details", "POST", { ids })
        .then(data => { if (mounted.current) setDetails(old => { const next = new Map(old); for (const detail of data.details ?? []) next.set(detail.id, detail); return next; }); })
        .catch(() => { ids.forEach(id => asked.current.delete(id)); });
    }
  }, [rows]);

  // Typing filters the loaded rows at once; after "Search all" the rows already match the server search.
  const localFilter = query.trim() === (matchedSearch ?? "").trim() ? "" : query;
  const shown = useMemo(() => filterInvoices(rows, tab, localFilter, today), [rows, tab, localFilter, today]);
  const stats = useMemo(() => invoiceStats(rows, today), [rows, today]);
  const searchAll = () => { const text = query.trim(); setTab("All"); void find(text); };
  const clearSearch = () => { setQuery(""); setTab("All"); void find(""); };
  const updateRow = useCallback((summary: InvoiceExistingSummary) => setRows(old => old.map(row => row.id === summary.id ? summary : row)), []);
  const closeSaved = useCallback(() => setOpenId(null), []);
  const closeGroup = useCallback(() => setGroupOpen(false), []);
  const afterIssue = useCallback(() => { void find(matchedSearch ?? ""); }, [find, matchedSearch]);

  return (
    <BbShell active="invoices">
      <section className="bb-inv">
        <header className="bb-inv-head">
          <div>
            <h1>Invoices</h1>
            <p>Track invoices, collect payments and follow up with customers.</p>
          </div>
          <div className="bb-inv-actions">
            <button type="button" className="bb-inv-primary" onClick={() => setGroupOpen(true)}><Plus size={15} />Group invoice</button>
          </div>
        </header>

        <div className="bb-inv-stats">
          {stats.map(stat => <article key={stat.label}><small>{stat.label}</small><strong>{money(stat.cents)}</strong><small>{stat.note}</small></article>)}
        </div>

        <div className="bb-inv-tools">
          <div className="bb-inv-tabs" role="tablist" aria-label="Invoice status">
            {INVOICE_TABS.map(name => <button type="button" role="tab" aria-selected={tab === name} className={tab === name ? "selected" : ""} key={name} onClick={() => setTab(name)}>{name} <small>{tabCount(rows, name, today)}</small></button>)}
          </div>
          <form className="bb-inv-search" onSubmit={event => { event.preventDefault(); searchAll(); }}>
            <label className="bb-inv-searchfield"><Search size={15} /><input aria-label="Search invoices" placeholder="Search invoices…" value={query} maxLength={320} onChange={event => setQuery(event.target.value)} /></label>
            <button type="submit" className="bb-inv-button" disabled={loading}>Search all</button>
          </form>
        </div>
        {matchedSearch ? <p className="bb-inv-hint">Showing every saved invoice matching “{matchedSearch}”. <button type="button" className="bb-inv-link" onClick={clearSearch}>Show recent invoices</button></p> : null}
        {error && <p className="bb-inv-error" role="alert">{error}</p>}
        {/* One person's invoices, emails, reminders and weekly set-ups (owner-approved 2026-12-25, server/invoiceSchedules.ts). */}
        {matchedSearch ? <InvoicePersonPanel key={matchedSearch} search={matchedSearch} title={`Repeat invoices & reminders · ${matchedSearch}`} /> : null}

        <div className="bb-inv-tablewrap">
          <table className="bb-inv-table">
            <colgroup><col className="c-num" /><col className="c-cust" /><col className="c-date" /><col className="c-date" /><col className="c-status" /><col className="c-amt" /><col className="c-chev" /></colgroup>
            <thead><tr><th>Invoice</th><th>Customer</th><th className="hide-sm">Issued</th><th className="hide-sm">Due date</th><th>Status</th><th className="num">Amount</th><th aria-hidden="true"></th></tr></thead>
            <tbody>
              {loading && !rows.length ? <tr><td colSpan={7}><BbLoadingRows label="Loading invoices…" /></td></tr>
                : shown.length ? shown.map(row => {
                  const status = boardInvoiceStatus(row, today);
                  const detail = details.get(row.id), subtitle = customerSubtitle(detail);
                  return (
                    <tr key={row.id} tabIndex={0} role="button" aria-label={`Open ${row.number} for ${row.clientName}`} onClick={() => setOpenId(row.id)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpenId(row.id); } }}>
                      <td className="bb-inv-numcell" title={row.number}><b>{shortInvoiceNumber(row.number)}</b></td>
                      <td><div className="bb-inv-person"><span className="bb-inv-avatar">{invoiceInitials(row.clientName)}</span><div className="bb-inv-person-text"><b title={row.clientName}>{row.clientName}</b>{subtitle && <small title={subtitle}>{subtitle}</small>}</div></div></td>
                      <td className="hide-sm">{detail?.issuedOn ? savedDay(detail.issuedOn) : "—"}</td>
                      <td className="hide-sm">{savedDay(row.dueDate)}</td>
                      <td><span className={`bb-inv-badge ${statusBadgeClass(status)}`} title={statusLabel(row.status)}>{status}</span></td>
                      <td className="num strong">{money(row.amountCents)}{row.balanceCents > 0 && row.paidCents > 0 && <small className="bb-inv-due">{money(row.balanceCents)} due</small>}</td>
                      <td className="chev">›</td>
                    </tr>
                  );
                }) : <tr><td colSpan={7} className="bb-inv-empty-cell">{matchedSearch !== null && !rows.length ? (matchedSearch ? "No matching invoices." : "No invoices yet. Create one with Group invoice.") : "No invoices match your filters."}</td></tr>}
            </tbody>
          </table>
        </div>
        {beforeId && <button type="button" className="bb-inv-button bb-inv-more" disabled={loading} onClick={() => void find(matchedSearch ?? "", true, beforeId)}>{loading ? "Loading…" : "Load more invoices"}</button>}
      </section>
      {openId !== null && <SavedInvoiceDialog id={openId} onClose={closeSaved} onChanged={updateRow} />}
      {groupOpen && <GroupInvoiceDialog onClose={closeGroup} onIssued={afterIssue} />}
    </BbShell>
  );
}
