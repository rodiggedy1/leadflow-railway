import { useEffect, type ReactNode } from "react";
import { CreditCard, Loader2 } from "lucide-react";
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
  if (state.isLoading) return <div className="bookings-card-panel missing"><Loader2 className="animate-spin" /><div><strong>Loading payment</strong><p>Checking saved card status…</p></div></div>;
  const data = state.data;
  const visit = data?.visits.find(item => item.jobId === jobId);
  if (!data || !visit) return null;
  const payment = visit.payment;
  // A hold or a pending payment always stays visible (with Release), even if the booking's card later changed.
  const open = payment?.status === "pending_card" || payment?.status === "authorized";
  if (!data.card && !open) return <div className="bookings-card-panel missing"><CreditCard /><div><strong>Payment not started</strong><p>Customer has not saved a card yet.</p></div></div>;
  const wallet = walletLabel(paymentMethod);
  const title = data.card
    ? wallet ? `${wallet} card on file •••• ${data.card.last4}` : `${data.card.brand ?? "Card"} •••• ${data.card.last4}`
    : "Saved card";
  const card = data.card ? `${data.card.brand ?? "card"} ending ${data.card.last4}` : "saved card";
  const canStart = !data.billedThroughLaunch27 && !visit.inactive && visit.amountCents >= 50;

  let status: ReactNode;
  let buttons: ReactNode = null;
  if (payment?.status === "pending_card") {
    status = `Pre-authorization pending${payment.error ? `: ${payment.error}` : ""}.`;
    buttons = <>
      <button type="button" className={solid} disabled={busy} onClick={() => checkAgain.mutate({ bookingId, paymentId: payment.id })}>Check again</button>
      {payment.releasable && <button type="button" className={outline} disabled={busy}
        onClick={() => { if (window.confirm("Cancel this pending payment in Stripe? The customer is not charged.")) release.mutate({ bookingId, paymentId: payment.id, confirmed: true }); }}>
        Release</button>}
    </>;
  } else if (payment?.status === "authorized") {
    const chargeAmount = visit.amountCents;
    // The price rose above the hold (owner, 2026-12-11): Charge takes the full price as a new charge, then releases the hold.
    const priceRose = chargeAmount > payment.amountCents;
    status = `Pre-authorized ${money(payment.amountCents)}${payment.captureBefore ? ` · charge before ${when(payment.captureBefore)}` : ""}.${priceRose ? ` The price is now ${money(chargeAmount)}; Charge takes the full price, then releases this hold.` : ""}${payment.error ? ` Last try: ${payment.error}` : ""}`;
    const question = priceRose
      ? `The price went up from ${money(payment.amountCents)} to ${money(chargeAmount)} since the pre-authorization.\n\nCharge ${money(chargeAmount)} to the ${card} for this appointment and release the ${money(payment.amountCents)} hold?\n\nIf the card is declined, the hold stays.`
      : `Charge ${money(chargeAmount)} to the ${card} for this appointment?`;
    buttons = <>
      <button type="button" className={solid} disabled={busy || data.billedThroughLaunch27 || visit.inactive || (priceRose && !data.card)}
        onClick={() => { if (window.confirm(question)) charge.mutate({ bookingId, paymentId: payment.id, expectedAmountCents: chargeAmount, confirmed: true }); }}>
        Charge {money(chargeAmount)}</button>
      <button type="button" className={outline} disabled={busy}
        onClick={() => { if (window.confirm(`Release the ${money(payment.amountCents)} pre-authorization? The customer is not charged.`)) release.mutate({ bookingId, paymentId: payment.id, confirmed: true }); }}>
        Release</button>
    </>;
  } else if (payment?.status === "captured") {
    status = `Charged ${money(payment.amountCents)}${payment.capturedAt ? ` · ${when(payment.capturedAt)}` : ""}${payment.by ? ` · ${payment.by}` : ""}.`;
    // An earlier hold Stripe couldn't release after a price-rise charge (owner, 2026-12-11): never hidden.
    const leftover = visit.leftoverHold;
    if (leftover) {
      status = `${status} An earlier ${money(leftover.amountCents)} pre-authorization is still open; release it (the customer is not charged).`;
      buttons = <button type="button" className={outline} disabled={busy}
        onClick={() => { if (window.confirm(`Release the earlier ${money(leftover.amountCents)} pre-authorization? The customer is not charged.`)) release.mutate({ bookingId, paymentId: leftover.id, confirmed: true }); }}>
        Release {money(leftover.amountCents)} hold</button>;
    }
  } else {
    const before = payment?.status === "failed" ? `Last pre-authorization failed${payment.error ? `: ${payment.error}` : ""}. `
      : payment?.status === "cancelled" ? `Released${payment.cancelledAt ? ` ${when(payment.cancelledAt)}` : ""}. ` : "";
    if (data.billedThroughLaunch27) status = `${before}Billed through Launch27.`;
    else if (visit.paidFromBooking) status = `${before}${visit.paidFromBooking}`;
    else {
      status = `${before}${wallet ? `${wallet} was securely saved.` : "Card is securely on file."} No charge has been made.`;
      buttons = <button type="button" className={solid} disabled={busy || !canStart}
        onClick={() => { if (window.confirm(`Pre-authorize ${money(visit.amountCents)} on the ${card} for this appointment?\n\nThis places a hold; nothing is charged until you press Charge.`)) preauthorize.mutate({ bookingId, jobId, expectedAmountCents: visit.amountCents, confirmed: true }); }}>
        Pre-authorize {money(visit.amountCents)}</button>;
    }
  }
  // No "bcr-visit-payment" class here: visit-payment-actions.css would turn these buttons into purple outlines.
  return <div className="space-y-3 rounded-xl border border-[#cfe9df] bg-[#f3fbf7] p-3.5">
    <div className="flex items-start gap-3"><CreditCard className="mt-0.5 h-5 w-5 shrink-0 text-[#168d61]" />
      <div><strong className="text-[12px] text-[#2a4539]">{title}</strong><p className="mt-1 text-[10px] leading-5 text-[#41695a]">{status}</p></div></div>
    {buttons && <div className="grid grid-cols-2 gap-2">{buttons}</div>}
  </div>;
}
