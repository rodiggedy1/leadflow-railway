import type { ReactNode } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import "./visit-payment-actions.css";

/**
 * Per-appointment Pre-authorize → Charge / Release (owner-approved 2026-12-02), on every appointment in the Booking CRM,
 * the first one included (owner, 2026-12-07). Every press is confirmed; nothing happens automatically and nothing is sent.
 * An appointment already paid or held from the booking's old payment buttons shows that instead of Pre-authorize.
 */
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const when = (ms: number | null) => ms ? new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

export function VisitPaymentActions({ bookingId, jobId }: { bookingId: number; jobId: number }) {
  const utils = trpc.useUtils();
  const state = trpc.bookingPaymentAdmin.visits.forBooking.useQuery({ bookingId }, { retry: false, staleTime: 15_000 });
  // After a press, also refresh the Booking CRM day list, bookings list and open booking (owner, 2026-12-03: no page reload).
  const refresh = () => {
    void utils.bookingPaymentAdmin.visits.forBooking.invalidate({ bookingId });
    void utils.bookings.dayAppointments.invalidate();
    void utils.bookings.list.invalidate();
    void utils.bookings.get.invalidate({ id: bookingId });
  };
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
  const data = state.data;
  const visit = data?.visits.find(item => item.jobId === jobId);
  if (!data || !visit) return null;
  const payment = visit.payment;
  // A hold or a pending payment always stays visible (with Release), even if the booking's card later changed.
  const open = payment?.status === "pending_card" || payment?.status === "authorized";
  if (!data.card && !open) return null;
  const card = data.card ? `${data.card.brand ?? "card"} ending ${data.card.last4}` : "saved card";
  const canStart = !data.billedThroughLaunch27 && !visit.inactive && visit.amountCents >= 50;

  let body: ReactNode;
  if (payment?.status === "pending_card") {
    body = <>
      <em>Pre-authorization pending{payment.error ? `: ${payment.error}` : ""}</em>
      <button type="button" disabled={busy} onClick={() => checkAgain.mutate({ bookingId, paymentId: payment.id })}>Check again</button>
      {payment.releasable && <button type="button" disabled={busy}
        onClick={() => { if (window.confirm("Cancel this pending payment in Stripe? The customer is not charged.")) release.mutate({ bookingId, paymentId: payment.id, confirmed: true }); }}>
        Release</button>}
    </>;
  } else if (payment?.status === "authorized") {
    const chargeAmount = visit.amountCents;
    body = <>
      <em>Pre-authorized {money(payment.amountCents)}{payment.captureBefore ? ` · charge before ${when(payment.captureBefore)}` : ""}{payment.error ? ` · last try: ${payment.error}` : ""}</em>
      <button type="button" disabled={busy || data.billedThroughLaunch27 || visit.inactive || chargeAmount > payment.amountCents}
        onClick={() => { if (window.confirm(`Charge ${money(chargeAmount)} to the ${card} for this appointment?`)) charge.mutate({ bookingId, paymentId: payment.id, expectedAmountCents: chargeAmount, confirmed: true }); }}>
        Charge {money(chargeAmount)}</button>
      <button type="button" disabled={busy}
        onClick={() => { if (window.confirm(`Release the ${money(payment.amountCents)} pre-authorization? The customer is not charged.`)) release.mutate({ bookingId, paymentId: payment.id, confirmed: true }); }}>
        Release</button>
    </>;
  } else if (payment?.status === "captured") {
    body = <em className="paid">Charged {money(payment.amountCents)}{payment.capturedAt ? ` · ${when(payment.capturedAt)}` : ""}{payment.by ? ` · ${payment.by}` : ""}</em>;
  } else {
    body = <>
      {payment?.status === "failed" && <em className="failed">Last pre-authorization failed{payment.error ? `: ${payment.error}` : ""}</em>}
      {payment?.status === "cancelled" && <em>Released{payment.cancelledAt ? ` ${when(payment.cancelledAt)}` : ""}</em>}
      {data.billedThroughLaunch27 ? <em>Billed through Launch27</em>
        : visit.paidFromBooking ? <em>{visit.paidFromBooking}</em>
        : <button type="button" disabled={busy || !canStart}
          onClick={() => { if (window.confirm(`Pre-authorize ${money(visit.amountCents)} on the ${card} for this appointment?\n\nThis places a hold; nothing is charged until you press Charge.`)) preauthorize.mutate({ bookingId, jobId, expectedAmountCents: visit.amountCents, confirmed: true }); }}>
          Pre-authorize {money(visit.amountCents)}</button>}
    </>;
  }
  return <p className="bcr-visit-payment"><span>Payment</span>{body}</p>;
}
