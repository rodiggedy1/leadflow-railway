/**
 * Invoice cards (owner-approved 2026-12-25, server/invoiceSchedules.ts):
 *  - InvoiceSetupCard: under a teammate's reply when they drafted invoices for a customer. It says exactly what will
 *    happen; nothing is created or emailed until someone presses Confirm. Then it shows the set-up with Pause / Resume / Stop.
 *  - InvoicePersonPanel: one person's invoices (number, week, amount, paid, balance, status, emailed, last reminder) and
 *    their weekly set-ups. Used under a teammate's reply and on the Invoices page.
 * The ids are in the message's metadata (invoiceSetup.id, invoicePerson.search).
 */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { API } from "@/baseboard/invoiceApi";
import "./invoice-cards.css";

export function invoiceCardsFromMetadata(metadata: string | null | undefined): { setupId: number | null; personSearch: string | null } {
  if (!metadata) return { setupId: null, personSearch: null };
  try {
    const parsed = JSON.parse(metadata) as { invoiceSetup?: { id?: unknown }; invoicePerson?: { search?: unknown } };
    const id = parsed.invoiceSetup?.id;
    const search = parsed.invoicePerson?.search;
    return { setupId: typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null, personSearch: typeof search === "string" ? search : null };
  } catch { return { setupId: null, personSearch: null }; }
}

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (date: string | null | undefined) => date ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }) : "";
const range = (from: string, to: string) => from === to ? day(from) : `${day(from)} – ${day(to)}`;
const when = (ms: number | null | undefined) => ms ? new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const todayEastern = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

const SETUP_STATUS: Record<string, { text: string; className: string }> = {
  draft: { text: "Waiting for Confirm", className: "is-draft" },
  active: { text: "Running", className: "is-live" },
  paused: { text: "Paused", className: "is-warn" },
  stopped: { text: "Stopped", className: "is-stopped" },
  done: { text: "Done", className: "is-done" },
  cancelled: { text: "Cancelled", className: "is-stopped" },
};
const RUN_STATE: Record<string, string> = {
  sent: "Invoice emailed", send_unsure: "Email not confirmed", no_cleanings: "Nothing to bill", failed: "Not made", working: "Working…",
  draft: "Made, not emailed yet",
};

/** Paid / Open / Overdue / Part paid (and the invoice service's other states). */
export function invoiceStatusLabel(invoice: { status: string; dueDate: string; paidCents: number; balanceCents: number }, today = todayEastern()): { text: string; className: string } {
  if (invoice.status === "paid") return { text: "Paid", className: "is-paid" };
  if (invoice.status === "void") return { text: "Void", className: "is-void" };
  if (invoice.status === "payment_review") return { text: "Payment in review", className: "is-warn" };
  if (invoice.balanceCents > 0 && invoice.dueDate < today) return { text: invoice.paidCents > 0 ? "Overdue · part paid" : "Overdue", className: "is-overdue" };
  if (invoice.paidCents > 0) return { text: "Part paid", className: "is-warn" };
  return { text: "Open", className: "is-open" };
}

type Setup = {
  id: number; kind: "weekly" | "once"; status: string; clientName: string; clientEmail: string; weekdayName: string; dueDays: number; remind: boolean;
  remindEveryDays: number; periodFrom: string | null; periodTo: string | null; confirmedBy: string | null; requestedBy: string | null;
  nextRun: { sendDate: string; from: string; to: string } | null;
  runs: Array<{ periodFrom: string; periodTo: string; state: string; invoiceId: number | null; invoiceNumber: string | null; note: string | null }>;
  preview: { from: string; to: string; cleanings: Array<{ date: string; description: string; amountCents: number }>; totalCents: number; skipped: Array<{ date: string; reason: string }> } | null;
  draftInvoice?: { id: number; number: string; url: string } | null;
};

function useSetupButtons(refresh: () => void) {
  const [error, setError] = useState<string | null>(null);
  const handle = { onSuccess: (result: { ok: boolean; reason?: string }) => { setError(result.ok ? null : result.reason ?? "That didn't work."); refresh(); },
    onError: (failure: { message?: string }) => setError(failure.message || "That didn't work. Try again.") };
  const confirm = trpc.invoiceSchedule.confirm.useMutation(handle);
  const cancel = trpc.invoiceSchedule.cancel.useMutation(handle);
  const pause = trpc.invoiceSchedule.pause.useMutation(handle);
  const resume = trpc.invoiceSchedule.resume.useMutation(handle);
  const stop = trpc.invoiceSchedule.stop.useMutation(handle);
  const busy = confirm.isPending || cancel.isPending || pause.isPending || resume.isPending || stop.isPending;
  return { error, busy, confirm, cancel, pause, resume, stop };
}

/** What a set-up does, in plain words. */
function setupSentence(setup: Setup): string {
  const reminders = setup.remind ? ` Once an invoice is past due, a reminder email every ${setup.remindEveryDays} days until it's paid.` : " No reminder emails.";
  if (setup.kind === "once") {
    return `One invoice for ${range(setup.periodFrom ?? "", setup.periodTo ?? "")}, emailed to ${setup.clientEmail} with its PDF, due ${setup.dueDays} days after it's sent.${reminders}`;
  }
  return `Every ${setup.weekdayName} morning: an invoice for the 7 days before (their unpaid cleanings), emailed to ${setup.clientEmail} with its PDF, due ${setup.dueDays} days later. A week with no cleanings sends nothing.${reminders}`;
}

function SetupBody({ setup, refresh, compact = false }: { setup: Setup; refresh: () => void; compact?: boolean }) {
  const buttons = useSetupButtons(refresh);
  const [stopping, setStopping] = useState(false);
  const status = SETUP_STATUS[setup.status] ?? { text: setup.status, className: "is-draft" };
  return (
    <div className="bb-ic-setup">
      <div className="bb-ic-head">
        <span className={`bb-ic-pill ${status.className}`}>{status.text}</span>
        <span className="bb-ic-title">{setup.kind === "weekly" ? "Weekly invoices" : "One invoice"} · {setup.clientName}</span>
        <span className="bb-ic-sub">#{setup.id}</span>
      </div>
      <div className="bb-ic-sec">
        <p className="bb-ic-text">{setupSentence(setup)}</p>
        {setup.nextRun && setup.status !== "draft" && <p className="bb-ic-muted">Next invoice: {day(setup.nextRun.sendDate)} (for {range(setup.nextRun.from, setup.nextRun.to)}).</p>}
        {setup.status === "draft" && setup.kind === "weekly" && setup.nextRun && <p className="bb-ic-muted">After Confirm, the first invoice goes out {day(setup.nextRun.sendDate)} (for {range(setup.nextRun.from, setup.nextRun.to)}).</p>}
      </div>
      {!compact && setup.status === "draft" && setup.preview && (
        <div className="bb-ic-sec">
          <div className="bb-ic-label">{setup.kind === "weekly" ? `For example, last week (${range(setup.preview.from, setup.preview.to)})` : `What it bills (${range(setup.preview.from, setup.preview.to)})`}</div>
          {setup.preview.cleanings.length ? (
            <ul className="bb-ic-lines">
              {setup.preview.cleanings.map((line, n) => <li key={n}><span>{day(line.date)}</span><span className="bb-ic-desc">{line.description}</span><b>{dollars(line.amountCents)}</b></li>)}
              <li className="bb-ic-total"><span /><span>Total</span><b>{dollars(setup.preview.totalCents)}</b></li>
            </ul>
          ) : <p className="bb-ic-muted">No unpaid cleanings in those dates.</p>}
          {setup.preview.skipped.length > 0 && <p className="bb-ic-muted">Not billed: {setup.preview.skipped.map((s) => `${day(s.date)} (${s.reason})`).join(", ")}</p>}
        </div>
      )}
      {setup.status === "draft" && setup.draftInvoice && (
        <div className="bb-ic-sec">
          <div className="bb-ic-label">Invoice {setup.draftInvoice.number} · made, not emailed yet</div>
          <p className="bb-ic-text"><a href={`${API}/admin/${setup.draftInvoice.id}/pdf`} target="_blank" rel="noopener noreferrer">Open the PDF</a></p>
          <p className="bb-ic-text">Invoice link: <a href={setup.draftInvoice.url} target="_blank" rel="noopener noreferrer">{setup.draftInvoice.url}</a></p>
        </div>
      )}
      {setup.runs.length > 0 && setup.status !== "draft" && (
        <div className="bb-ic-sec">
          <div className="bb-ic-label">Recent weeks</div>
          <ul className="bb-ic-runs">
            {setup.runs.slice(0, compact ? 3 : 6).map((run) => (
              <li key={run.periodFrom}><span>{range(run.periodFrom, run.periodTo)}</span><span className={`bb-ic-run is-${run.state}`}>{RUN_STATE[run.state] ?? run.state}{run.invoiceNumber ? ` · ${run.invoiceNumber}` : ""}</span>
                {run.note && <small>{run.note}</small>}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="bb-ic-actions">
        {setup.status === "draft" && <>
          <button type="button" className="bb-ic-btn is-primary" disabled={buttons.busy} onClick={() => buttons.confirm.mutate({ id: setup.id })}>
            {buttons.confirm.isPending ? "Confirming…" : setup.kind === "weekly" ? "Confirm" : "Confirm and send"}</button>
          <button type="button" className="bb-ic-btn" disabled={buttons.busy} onClick={() => buttons.cancel.mutate({ id: setup.id })}>Cancel</button>
          <span className="bb-ic-muted">{setup.draftInvoice ? "Nothing is emailed until Confirm and send. Cancel leaves this invoice unsent." : "Nothing is created or emailed until Confirm."}</span>
        </>}
        {setup.status === "active" && setup.kind === "weekly" && <button type="button" className="bb-ic-btn" disabled={buttons.busy} onClick={() => buttons.pause.mutate({ id: setup.id })}>Pause</button>}
        {setup.status === "paused" && <button type="button" className="bb-ic-btn is-primary" disabled={buttons.busy} onClick={() => buttons.resume.mutate({ id: setup.id })}>Resume</button>}
        {(setup.status === "active" || setup.status === "paused") && setup.kind === "weekly" && (stopping
          ? <><span className="bb-ic-muted">Stop for good? Invoices already sent keep their reminders.</span>
            <button type="button" className="bb-ic-btn is-danger" disabled={buttons.busy} onClick={() => { setStopping(false); buttons.stop.mutate({ id: setup.id }); }}>Stop</button>
            <button type="button" className="bb-ic-btn" onClick={() => setStopping(false)}>Keep</button></>
          : <button type="button" className="bb-ic-btn" disabled={buttons.busy} onClick={() => setStopping(true)}>Stop</button>)}
      </div>
      {buttons.error && <p className="bb-ic-error">{buttons.error}</p>}
    </div>
  );
}

export function InvoiceSetupCard({ id }: { id: number }) {
  const utils = trpc.useUtils();
  const view = trpc.invoiceSchedule.get.useQuery({ id }, { refetchInterval: (query) => (query.state.data as { status?: string } | null | undefined)?.status === "draft" ? 20_000 : false });
  if (view.isLoading) return <div className="bb-invoice-card"><div className="bb-ic-sec bb-ic-muted">Loading invoice set-up…</div></div>;
  if (view.isError) return <div className="bb-invoice-card"><div className="bb-ic-sec bb-ic-muted">{view.error.message || "This invoice set-up couldn't be loaded."}</div></div>;
  if (!view.data) return <div className="bb-invoice-card"><div className="bb-ic-sec bb-ic-muted">This invoice set-up is gone.</div></div>;
  return <div className="bb-invoice-card"><SetupBody setup={view.data as Setup} refresh={() => void utils.invoiceSchedule.get.invalidate({ id })} /></div>;
}

type PersonInvoice = { id: number; number: string; clientName: string; from: string; to: string; dueDate: string; status: string; amountCents: number;
  paidCents: number; balanceCents: number; emailedAtMs: number | null; reminders: { on: boolean; sentCount: number; lastSentAtMs: number | null; stoppedReason: string | null } | null };

function reminderText(invoice: PersonInvoice): string {
  const r = invoice.reminders;
  if (!r) return "Off";
  const last = r.lastSentAtMs ? `${r.sentCount} sent, last ${when(r.lastSentAtMs)}` : "none sent yet";
  if (r.on) return `On · ${last}`;
  const why = r.stoppedReason === "paid" ? "paid" : r.stoppedReason === "void" ? "void" : r.stoppedReason === "send_unsure" ? "email not confirmed" : "stopped";
  return `Off (${why})${r.sentCount ? ` · ${r.sentCount} sent` : ""}`;
}

export function InvoicePersonPanel({ search, title }: { search: string; title?: string }) {
  const utils = trpc.useUtils();
  const view = trpc.invoiceSchedule.person.useQuery({ search }, { refetchInterval: 60_000 });
  const refresh = () => void utils.invoiceSchedule.person.invalidate({ search });
  const [error, setError] = useState<string | null>(null);
  const reminders = trpc.invoiceSchedule.reminders.useMutation({
    onSuccess: (result) => { setError(result.ok ? null : result.reason ?? "That didn't work."); refresh(); },
    onError: (failure) => setError(failure.message || "That didn't work. Try again."),
  });
  const data = view.data as { search: string; invoices: PersonInvoice[]; setups: Setup[] } | undefined;
  return (
    <div className="bb-invoice-card">
      <div className="bb-ic-head">
        <span className="bb-ic-title">{title ?? (search ? `Invoices · ${search}` : "Running invoice set-ups")}</span>
      </div>
      {view.isLoading && <div className="bb-ic-sec bb-ic-muted">Loading…</div>}
      {view.isError && <div className="bb-ic-sec bb-ic-error">{view.error.message || "Invoices couldn't be loaded."}</div>}
      {data && data.setups.map((setup) => <div className="bb-ic-nested" key={setup.id}><SetupBody setup={setup} refresh={refresh} compact /></div>)}
      {data && search && (
        <div className="bb-ic-sec">
          {data.invoices.length ? (
            <div className="bb-ic-table-wrap">
              <table className="bb-ic-table">
                <thead><tr><th>Invoice</th><th>Dates</th><th>Amount</th><th>Paid</th><th>Balance</th><th>Status</th><th>Emailed</th><th>Reminders</th></tr></thead>
                <tbody>
                  {data.invoices.map((invoice) => {
                    const status = invoiceStatusLabel(invoice);
                    const owed = invoice.status !== "paid" && invoice.status !== "void" && invoice.balanceCents > 0;
                    return (
                      <tr key={invoice.id}>
                        <td><b>{invoice.number}</b><small>{invoice.clientName}</small></td>
                        <td>{range(invoice.from, invoice.to)}<small>Due {day(invoice.dueDate)}</small></td>
                        <td>{dollars(invoice.amountCents)}</td>
                        <td>{dollars(invoice.paidCents)}</td>
                        <td>{dollars(invoice.balanceCents)}</td>
                        <td><span className={`bb-ic-pill ${status.className}`}>{status.text}</span></td>
                        <td>{invoice.emailedAtMs ? when(invoice.emailedAtMs) : "—"}</td>
                        <td>{reminderText(invoice)}
                          {owed && <button type="button" className="bb-ic-link" disabled={reminders.isPending}
                            onClick={() => reminders.mutate({ invoiceId: invoice.id, on: !invoice.reminders?.on })}>{invoice.reminders?.on ? "Stop reminders" : "Turn on reminders"}</button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="bb-ic-muted">No invoices found for “{search}”.</p>}
        </div>
      )}
      {data && !search && !data.setups.length && <div className="bb-ic-sec bb-ic-muted">No weekly invoice set-ups are running.</div>}
      {error && <p className="bb-ic-error">{error}</p>}
    </div>
  );
}
