import { useEffect, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";

/**
 * Per-appointment Pre-authorize → Charge / Release (owner-approved 2026-12-02), for the appointment open in the Booking
 * CRM's Payment section, every appointment alike (owner, 2026-12-07). Shown in the booking payment panel's look
 * (owner, 2026-12-07). Every press is confirmed; nothing happens automatically and nothing is sent.
 * An appointment already paid or held from the booking's old payment buttons shows that instead of Pre-authorize.
 */
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const when = (ms: number | null) => ms ? new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const walletLabel = (paymentMethod?: string | null) => paymentMethod === "apple_pay" ? "Apple Pay" : paymentMethod === "google_pay" ? "Google Pay" : null;
// "!" on the text colour: the Booking CRM page sets every button to the drawer's near-white text (.operations-crm-review button).
const solid = "rounded-lg bg-[#168d61] px-3 py-2 text-[10px] font-bold text-white! disabled:opacity-50";
const outline = "rounded-lg border border-[#a5d8c3] bg-white px-3 py-2 text-[10px] font-bold text-[#276b53]! disabled:opacity-50";

/*
 * Look of the drawer's Payment card (owner-approved demo v2, 2026-12-27; look only, every button and confirm unchanged):
 * a small card picture, the amount with a status tag, the existing status line, and Card saved → Pre-authorized → Charged.
 * Styles: booking-drawer-v10.css (dark) and baseboard-bookings-light.css (light), under .vpp.
 */
type Tone = "hold" | "pending" | "paid" | "saved" | "failed" | "released";
const TAG: Record<Tone, string> = { hold: "On hold", pending: "Pending", paid: "Charged", saved: "Not held yet", failed: "Failed", released: "Released" };
type Step = "done" | "now" | "bad" | "";
const STEPS = ["Card saved", "Pre-authorized", "Charged"];
const BRAND: Record<string, string> = { visa: "VISA", mastercard: "Mastercard", amex: "AMEX", american_express: "AMEX", discover: "Discover" };
const brandMark = (brand: string | null) => brand ? BRAND[brand.toLowerCase()] ?? brand.charAt(0).toUpperCase() + brand.slice(1) : "Card";
const primaryButton = "vpp-btn is-primary";
const plainButton = "vpp-btn";
function PaySteps({ steps }: { steps: Step[] }) {
  return <ol className="vpp-steps" aria-label="Payment progress">
    {STEPS.map((name, index) => <li key={name} data-step={steps[index] || undefined}>
      <span className="vpp-dot">{steps[index] === "done" && <Check aria-hidden="true" />}</span>{name}</li>)}
  </ol>;
}
function EmptyCard({ title, line, busy }: { title: string; line: string; busy?: boolean }) {
  return <div className="vpp" data-tone={busy ? undefined : "none"} aria-busy={busy || undefined}>
    <div className="vpp-top">
      <div className="vpp-cardline"><span className="vpp-mini is-empty">{busy && <Loader2 className="animate-spin" />}</span>
        <div><strong className="vpp-name">{title}</strong><p className="vpp-sub">{line}</p></div></div>
      {!busy && <PaySteps steps={["", "", ""]} />}
    </div>
  </div>;
}

export function VisitPaymentActions({ bookingId, jobId, priceCents, paymentMethod }: { bookingId: number; jobId: number; priceCents?: number | null; paymentMethod?: string | null }) {
  const utils = trpc.useUtils();
  const state = trpc.bookingPaymentAdmin.visits.forBooking.useQuery({ bookingId }, { retry: false, staleTime: 15_000 });
  // After a press, also refresh the Booking CRM day list, bookings list and open booking (owner, 2026-12-03: no page reload).
  const refresh = () => {
    void utils.bookingPaymentAdmin.visits.forBooking.invalidate({ bookingId });
    void utils.bookings.dayAppointments.invalidate();
    void utils.bookings.list.invalidate();
    void utils.bookings.get.invalidate({ id: bookingId });
  };
  // The appointment's price changed (Edit price, or anyone else): reload so the buttons show the new amount (owner, 2026-12-07).
  const shownCents = state.data?.visits.find(item => item.jobId === jobId)?.amountCents;
  useEffect(() => {
    if (priceCents != null && shownCents != null && priceCents !== shownCents) void utils.bookingPaymentAdmin.visits.forBooking.invalidate({ bookingId });
  }, [priceCents, shownCents, bookingId]);
  const report = (result: { status: string; message: string | null }) => {
    if (result.status === "failed" || result.message) toast[result.status === "failed" ? "error" : "message"](result.message ?? "Stripe refused the payment.");
    else toast.success(result.status === "authorized" ? "Pre-authorized." : result.status === "captured" ? "Charged." : result.status === "cancelled" ? "Released." : "Updated.");
  };
  const options = { onError: (error: { message: string }) => toast.error(error.message), onSuccess: report, onSettled: refresh };
  const preauthorize = trpc.bookingPaymentAdmin.visits.preauthorize.useMutation(options);
  const checkAgain = trpc.bookingPaymentAdmin.visits.checkAgain.useMutation(options);
  const charge = trpc.bookingPaymentAdmin.visits.charge.useMutation(options);
  const release = trpc.bookingPaymentAdmin.visits.release.useMutation(options);
  const busy = preauthorize.isPending || checkAgain.isPending || charge.isPending || release.isPending;
  if (state.isLoading) return <EmptyCard busy title="Loading payment" line="Checking saved card status…" />;
  const data = state.data;
  const visit = data?.visits.find(item => item.jobId === jobId);
  if (!data || !visit) return null;
  const payment = visit.payment;
  // A hold or a pending payment always stays visible (with Release), even if the booking's card later changed.
  const open = payment?.status === "pending_card" || payment?.status === "authorized";
  if (!data.card && !open) return <EmptyCard title="No card on file" line="Customer has not saved a card yet." />;
  const wallet = walletLabel(paymentMethod);
  // The brand capitalised for display ("visa" → "Visa"), as in the demo.
  const name = data.card ? wallet ? `${wallet} card on file` : data.card.brand ? data.card.brand.charAt(0).toUpperCase() + data.card.brand.slice(1) : "Card" : "Saved card";
  const card = data.card ? `${data.card.brand ?? "card"} ending ${data.card.last4}` : "saved card";
  const canStart = !data.billedThroughLaunch27 && !visit.inactive && visit.amountCents >= 50;

  let status: ReactNode;
  let buttons: ReactNode = null;
  let tone: Tone | null = null;
  let steps: Step[] | null = null;
  let shownAmount = visit.amountCents;
  if (payment?.status === "pending_card") {
    status = `Pre-authorization pending${payment.error ? `: ${payment.error}` : ""}.`;
    [tone, steps, shownAmount] = ["pending", ["done", "now", ""], payment.amountCents];
    buttons = <>
      <button type="button" className={primaryButton} disabled={busy} onClick={() => checkAgain.mutate({ bookingId, paymentId: payment.id })}>Check again</button>
      {payment.releasable && <button type="button" className={plainButton} disabled={busy}
        onClick={() => { if (window.confirm("Cancel this pending payment in Stripe? The customer is not charged.")) release.mutate({ bookingId, paymentId: payment.id, confirmed: true }); }}>
        Release</button>}
    </>;
  } else if (payment?.status === "authorized") {
    const chargeAmount = visit.amountCents;
    // Price above the hold (owner-approved 2026-12-31): Charge stays available; the server takes the full price as a new
    // payment on the same card first and releases this hold only after that went through.
    const aboveHold = chargeAmount > payment.amountCents;
    [tone, steps, shownAmount] = ["hold", ["done", "now", ""], payment.amountCents];
    status = `Pre-authorized ${money(payment.amountCents)}${payment.captureBefore ? ` · charge before ${when(payment.captureBefore)}` : ""}.${payment.error ? ` Last try: ${payment.error}` : ""}`
      + (aboveHold ? ` The price is now ${money(chargeAmount)}, more than this hold: Charge takes ${money(chargeAmount)} on the same card, then releases this hold.` : "");
    const question = aboveHold
      ? `Charge ${money(chargeAmount)} to the ${card} for this appointment?\n\nThe ${money(payment.amountCents)} hold is less than the price, so ${money(chargeAmount)} is charged as a new payment on the same card. The ${money(payment.amountCents)} hold is released only after that goes through; if the card declines, the hold stays.`
      : `Charge ${money(chargeAmount)} to the ${card} for this appointment?`;
    buttons = <>
      <button type="button" className={primaryButton} disabled={busy || data.billedThroughLaunch27 || visit.inactive}
        onClick={() => { if (window.confirm(question)) charge.mutate({ bookingId, paymentId: payment.id, expectedAmountCents: chargeAmount, confirmed: true }); }}>
        Charge {money(chargeAmount)}</button>
      <button type="button" className={plainButton} disabled={busy}
        onClick={() => { if (window.confirm(`Release the ${money(payment.amountCents)} pre-authorization? The customer is not charged.`)) release.mutate({ bookingId, paymentId: payment.id, confirmed: true }); }}>
        Release</button>
    </>;
  } else if (payment?.status === "captured") {
    [tone, steps, shownAmount] = ["paid", ["done", "done", "done"], payment.amountCents];
    status = `Charged ${money(payment.amountCents)}${payment.capturedAt ? ` · ${when(payment.capturedAt)}` : ""}${payment.by ? ` · ${payment.by}` : ""}.`;
  } else {
    const before = payment?.status === "failed" ? `Last pre-authorization failed${payment.error ? `: ${payment.error}` : ""}. `
      : payment?.status === "cancelled" ? `Released${payment.cancelledAt ? ` ${when(payment.cancelledAt)}` : ""}. ` : "";
    if (data.billedThroughLaunch27) status = `${before}Billed through Launch27.`;
    else if (visit.paidFromBooking) status = `${before}${visit.paidFromBooking}`;
    else {
      [tone, steps] = payment?.status === "failed" ? ["failed", ["done", "bad", ""]] : payment?.status === "cancelled" ? ["released", ["done", "", ""]] : ["saved", ["done", "", ""]];
      status = `${before}${wallet ? `${wallet} was securely saved.` : "Card is securely on file."} No charge has been made.`;
      buttons = <button type="button" className={primaryButton} disabled={busy || !canStart}
        onClick={() => { if (window.confirm(`Pre-authorize ${money(visit.amountCents)} on the ${card} for this appointment?\n\nThis places a hold; nothing is charged until you press Charge.`)) preauthorize.mutate({ bookingId, jobId, expectedAmountCents: visit.amountCents, confirmed: true }); }}>
        Pre-authorize {money(visit.amountCents)}</button>;
    }
  }
  // No "bcr-visit-payment" class here: visit-payment-actions.css would turn these buttons into purple outlines.
  return <div className="vpp" data-tone={tone ?? undefined}>
    <div className="vpp-top">
      <div className="vpp-cardline">
        <span className="vpp-mini" data-brand={wallet ? undefined : data.card?.brand?.toLowerCase()}><em>{wallet ?? brandMark(data.card?.brand ?? null)}</em></span>
        <strong className="vpp-name">{name}{data.card && <span className="vpp-last4"> •••• {data.card.last4}</span>}</strong>
      </div>
      <div className="vpp-amount"><strong>{money(shownAmount)}</strong>{tone && <span className="vpp-tag" data-tone={tone}><i aria-hidden="true" />{TAG[tone]}</span>}</div>
      <p className="vpp-status">{status}</p>
      {payment?.status === "failed" && <RemovedCardNotice bookingId={bookingId} busy={busy} onChanged={refresh} />}
      {steps && <PaySteps steps={steps} />}
    </div>
    {buttons && <div className="vpp-foot">{buttons}</div>}
  </div>;
}

/**
 * Removed card (owner-approved 2026-12-24), shown only after a failed pre-authorization: LeadFlow asks Stripe whether the
 * saved card is still on the customer. If not, it says so plainly, points to Send card link, and offers the customer's
 * current card in Stripe, which replaces the booking's card only after the confirm. Nothing is charged here.
 */
function RemovedCardNotice({ bookingId, busy, onChanged }: { bookingId: number; busy: boolean; onChanged: () => void }) {
  const utils = trpc.useUtils();
  const check = trpc.bookingPaymentAdmin.visits.cardCheck.useQuery({ bookingId }, { retry: false, staleTime: 60_000 });
  const useCard = trpc.bookingPaymentAdmin.visits.useCurrentCard.useMutation({
    onError: (error: { message: string }) => toast.error(error.message),
    onSuccess: (card: { brand: string | null; last4: string }) => toast.success(`The booking now uses the ${card.brand ?? "card"} ending ${card.last4}. Nothing was charged.`),
    onSettled: () => { onChanged(); void utils.bookingPaymentAdmin.visits.cardCheck.invalidate({ bookingId }); void utils.bookingPaymentLink.state.invalidate({ bookingId }); },
  });
  const data = check.data;
  if (!data?.removed) return null;
  const current = data.currentCard;
  const label = current ? `${current.brand ? current.brand[0].toUpperCase() + current.brand.slice(1) : "Card"} ending ${current.last4}` : "";
  // The booking's existing Send by text (card link) button, just below in the same Payment section: it opens its review;
  // nothing is sent until Confirm & send.
  const openCardLink = (from: HTMLElement) => {
    const link = from.closest("section")?.querySelector<HTMLButtonElement>("[data-send-card-link]") ?? document.querySelector<HTMLButtonElement>("[data-send-card-link]");
    if (!link) { toast.message("Use Send by text under Payment to send the customer a card link."); return; }
    link.scrollIntoView({ block: "center", behavior: "smooth" });
    link.click();
  };
  return <div className="rounded-lg border border-[#f0c9a8] bg-[#fff7ef] p-2.5 text-[10px] leading-5 text-[#7a3f12]" data-removed-card="true">
    <p><strong>This card was removed in Stripe.</strong> Send the customer a card link.</p>
    {current && <p className="mt-1">The customer has another card in Stripe: <strong>{label}</strong>{current.expMonth && current.expYear ? ` (expires ${String(current.expMonth).padStart(2, "0")}/${String(current.expYear).slice(-2)})` : ""}.</p>}
    <div className="mt-2 grid grid-cols-2 gap-2">
      <button type="button" className={solid} disabled={busy || useCard.isPending} onClick={event => openCardLink(event.currentTarget)}>Send card link</button>
      {current && <button type="button" className={outline} disabled={busy || useCard.isPending}
        onClick={() => { if (window.confirm(`Use ${label} instead?\n\nThis only changes the card saved on this booking. Nothing is charged until you press Pre-authorize or Charge.`)) useCard.mutate({ bookingId, last4: current.last4, expMonth: current.expMonth, expYear: current.expYear, confirmed: true }); }}>
        Use {label} instead</button>}
    </div>
  </div>;
}
