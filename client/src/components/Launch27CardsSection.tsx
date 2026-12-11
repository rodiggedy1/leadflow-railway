import { useMemo, useState } from "react";
import { CheckCircle2, Copy, CreditCard, Loader2, RefreshCw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

/**
 * Launch27 cards → LeadFlow (owner-approved 2026-12-02), on Settings → Migration. Check cards reads Stripe and changes
 * nothing; "Bring over" makes a ready card the booking's card on file (nothing charged, no message); the billing switch
 * decides who bills migrated customers; Undo reverses a brought-over card while it hasn't been used. Card links are only
 * copied for staff to send themselves.
 */
type Status = "on_file" | "ready" | "expired" | "no_card" | "not_found" | "review";
const STATUS: Record<Status, { label: string; tone: string }> = {
  on_file: { label: "Card on file", tone: "#0f7b3f" }, ready: { label: "Ready", tone: "#175cd3" }, expired: { label: "Expired", tone: "#b42318" },
  no_card: { label: "No card", tone: "#b42318" }, not_found: { label: "Not found in Stripe", tone: "#b42318" }, review: { label: "Needs review", tone: "#9a6700" },
};
const ORDER: Status[] = ["ready", "on_file", "expired", "no_card", "not_found", "review"];
const expiry = (card: { expMonth: number | null; expYear: number | null } | null) => card?.expMonth && card.expYear ? `${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}` : "—";

export default function Launch27CardsSection() {
  const utils = trpc.useUtils();
  const billing = trpc.launch27Migration.billing.useQuery(undefined, { retry: false });
  const check = trpc.launch27Migration.checkCards.useMutation({ onError: error => toast.error(error.message) });
  const bringOver = trpc.launch27Migration.bringOverCards.useMutation({ onError: error => toast.error(error.message) });
  const undo = trpc.launch27Migration.undoCards.useMutation({ onError: error => toast.error(error.message) });
  const setBilling = trpc.launch27Migration.setBilling.useMutation({ onError: error => toast.error(error.message), onSettled: () => { void utils.launch27Migration.billing.invalidate(); void utils.bookings.dayAppointments.invalidate(); void utils.bookings.list.invalidate(); void utils.bookings.get.invalidate(); } });
  const cardLink = trpc.stripe.generateCardAuthToken.useMutation({ onError: error => toast.error(error.message) });
  const [filter, setFilter] = useState<Status | "all">("all");
  const [selected, setSelected] = useState<number[]>([]);
  const data = check.data;
  const rows = useMemo(() => (data?.rows ?? []).filter(row => filter === "all" || row.status === filter), [data, filter]);
  const ready = (data?.rows ?? []).filter(row => row.status === "ready").map(row => row.bookingId);
  const chosen = selected.filter(id => ready.includes(id));
  const runCheck = () => { setSelected([]); check.mutate(); };
  const runBringOver = async () => {
    if (!chosen.length) return;
    if (!window.confirm(`Bring over ${chosen.length} card${chosen.length === 1 ? "" : "s"} as the booking's card on file?\n\nNothing is charged and no message is sent. Each card is checked in Stripe again first. You can undo a card until it is used.`)) return;
    const outcomes = await bringOver.mutateAsync({ bookingIds: chosen, confirmed: true });
    const done = outcomes.filter(outcome => outcome.result === "brought_over").length;
    toast.success(`${done} of ${chosen.length} brought over.`);
    check.mutate();
    setSelected([]);
  };
  const runUndo = async (bookingId: number, name: string) => {
    if (!window.confirm(`Undo the brought-over card for ${name}?\n\nThe booking goes back to having no card in LeadFlow. Nothing in Stripe changes.`)) return;
    const [outcome] = await undo.mutateAsync({ bookingIds: [bookingId], confirmed: true });
    if (outcome?.result === "undone") toast.success("Undone."); else toast.error(outcome?.reason ?? "Not undone.");
    check.mutate();
  };
  const copyLink = async (row: { customerPhone: string; customerName: string }) => {
    const result = await cardLink.mutateAsync({ customerPhone: row.customerPhone, customerName: row.customerName });
    try { await navigator.clipboard.writeText(result.url); toast.success("Card link copied. Nothing was sent: paste it into your message to the customer."); }
    catch { window.prompt("Copy this card link (nothing was sent):", result.url); }
  };
  const switchBilling = (inLeadflow: boolean) => {
    const message = inLeadflow
      ? "Switch billing for ALL migrated Launch27 customers to LeadFlow?\n\nStaff can then pre-authorize and charge them in LeadFlow. Make sure Launch27 no longer charges them. Nothing is charged by this switch."
      : "Switch billing back to Launch27?\n\nLeadFlow will refuse new pre-authorizations and appointment charges for migrated customers. Holds already placed stay until you release them in the booking.";
    if (window.confirm(message)) setBilling.mutate({ inLeadflow, confirmed: true });
  };
  const on = billing.data?.on ?? false;

  return <>
    <section className="settings-card" aria-label="Launch27 billing">
      <header><div><span>Payments</span><h2>Who bills migrated customers</h2>
        <p>{on ? <>Billing is in <b>LeadFlow</b> since {new Date(billing.data!.since!).toLocaleString()}{billing.data?.by ? ` (${billing.data.by})` : ""}. Staff pre-authorize and charge migrated customers in LeadFlow.</>
          : <>Migrated customers are still billed through <b>Launch27</b>. LeadFlow refuses to pre-authorize or charge them until you switch.</>}</p></div>
        {billing.isError ? null : <button type="button" className={on ? "settings-quiet" : "settings-save"} disabled={billing.isLoading || setBilling.isPending} onClick={() => switchBilling(!on)}>
          {setBilling.isPending ? <Loader2 size={14} className="animate-spin" /> : <CreditCard size={14} />}{on ? "Switch back to Launch27" : "Switch billing to LeadFlow"}</button>}
      </header>
    </section>

    <section className="settings-card" aria-label="Launch27 cards">
      <header><div><span>Cards</span><h2>Bring Launch27 cards into LeadFlow</h2>
        <p>Check cards looks up the card in Stripe for each migrated customer and every LeadFlow card booking that has no card yet (a card they saved in LeadFlow first, else their Launch27 card, else a card on their other Stripe records with the same email) and changes nothing. Bring over makes a ready card the booking's card on file: nothing is charged and nothing is sent.</p></div>
        <button type="button" className="settings-save" disabled={check.isPending} onClick={runCheck}>{check.isPending ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}Check cards</button>
      </header>
      {data && <>
        <p style={{ margin: "0 0 10px" }}>{data.rows.length} booking{data.rows.length === 1 ? "" : "s"}: {ORDER.map(status => `${data.totals[status]} ${STATUS[status].label.toLowerCase()}`).join(" · ")}.</p>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "0 0 10px" }}>
          {(["all", ...ORDER] as const).map(value => <button key={value} type="button" className={`settings-quiet ${filter === value ? "is-active" : ""}`} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === "all" ? "All" : STATUS[value].label}</button>)}
          <button type="button" className="settings-quiet" disabled={!ready.length} onClick={() => setSelected(ready)}>Select all ready ({ready.length})</button>
          <button type="button" className="settings-save" disabled={!chosen.length || bringOver.isPending} onClick={() => void runBringOver()}>
            {bringOver.isPending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}Bring over selected ({chosen.length})</button>
        </div>
        <div className="settings-pay-list" role="list">
          {rows.map(row => <article key={row.bookingId} role="listitem" style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <input type="checkbox" aria-label={`Select ${row.customerName}`} disabled={row.status !== "ready"} checked={selected.includes(row.bookingId)}
              onChange={() => setSelected(selected.includes(row.bookingId) ? selected.filter(id => id !== row.bookingId) : [...selected, row.bookingId])} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{row.customerName}</b> <small style={{ color: STATUS[row.status as Status].tone, fontWeight: 600 }}>· {STATUS[row.status as Status].label}</small>
              <small style={{ display: "block" }}>{row.publicBookingNumber} · {row.customerPhone}{row.card ? ` · ${row.card.brand ?? "Card"} ending ${row.card.last4}, expires ${expiry(row.card)} (${row.card.from === "leadflow" ? "saved in LeadFlow" : "from Launch27"})` : ""}</small>
              <small style={{ display: "block" }}>{row.reason}</small>
              {row.expiryPassed && <small style={{ display: "block", color: "#9a6700", fontWeight: 600 }}>Old expiry date: brought over anyway. If Stripe declines it, send the customer a card link.</small>}
            </div>
            {(row.status === "expired" || row.status === "no_card" || row.status === "not_found" || row.status === "review" || row.expiryPassed) &&
              <button type="button" className="settings-quiet" disabled={cardLink.isPending} onClick={() => void copyLink(row)}><Copy size={14} />Copy card link</button>}
            {row.broughtOverAt && (row.status === "on_file" || row.status === "expired") &&
              <button type="button" className="settings-quiet" disabled={undo.isPending} onClick={() => void runUndo(row.bookingId, row.customerName)}><Undo2 size={14} />Undo</button>}
          </article>)}
          {!rows.length && <div className="settings-live-empty">No customers{filter === "all" ? "" : " with this status"}.</div>}
        </div>
        {bringOver.data && <div style={{ paddingTop: 10 }} aria-label="Last bring-over results">{bringOver.data.map(outcome => <small key={outcome.bookingId} style={{ display: "block", color: outcome.result === "brought_over" ? "#0f7b3f" : "#b42318" }}>
          {outcome.publicBookingNumber} · {outcome.customerName}: {outcome.result === "brought_over" ? `card ending ${outcome.last4} on file` : `not brought over: ${outcome.reason}`}</small>)}</div>}
        <p style={{ fontSize: 12, paddingTop: 10 }}>For missing cards, or a card Stripe declines, "Copy card link" copies a secure link for you to send the customer yourself; LeadFlow sends nothing. When they save a card, press Check cards again. A card whose saved expiry date has passed is still brought over: banks often keep approving it, so Stripe is the real test.</p>
      </>}
    </section>
  </>;
}
