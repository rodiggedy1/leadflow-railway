import { useState } from "react";
import { Copy, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import "./visit-payment-actions.css";
import "./booking-payment-link-actions.css";

/**
 * Payment link in the Booking CRM's Payment section (owner-approved 2026-12-03), for any booking with no card or an
 * expired card. "Copy payment link" only copies. "Send by text" shows the existing card-link message for review and sends
 * it only after "Confirm & send". The customer's card (or Apple Pay / Google Pay) is saved onto this booking; nothing is charged.
 */
type Link = { token: string; url: string; message: string; customerPhone: string };

export function BookingPaymentLinkActions({ bookingId }: { bookingId: number }) {
  const state = trpc.bookingPaymentLink.state.useQuery({ bookingId }, { retry: false, staleTime: 15_000 });
  const create = trpc.bookingPaymentLink.create.useMutation({ onError: error => toast.error(error.message) });
  const send = trpc.bookingPaymentLink.send.useMutation({ onError: error => toast.error(error.message) });
  const [review, setReview] = useState<Link | null>(null);
  const [message, setMessage] = useState("");
  const data = state.data;
  if (!data?.eligible) return null;
  const busy = create.isPending || send.isPending;

  const copy = async () => {
    const link = await create.mutateAsync({ bookingId });
    try { await navigator.clipboard.writeText(link.url); toast.success("Payment link copied. Nothing was sent: paste it into your message to the customer."); }
    catch { window.prompt("Copy this payment link (nothing was sent):", link.url); }
  };
  const startText = async () => {
    const link = await create.mutateAsync({ bookingId });
    setReview(link);
    setMessage(link.message);
  };
  const confirmSend = async () => {
    if (!review) return;
    const result = await send.mutateAsync({ bookingId, token: review.token, message, confirmed: true });
    if (result.success) { toast.success("Text sent to the customer."); setReview(null); }
    else toast.error(result.message);
  };

  return <div className="bpl-actions" data-payment-link="true">
    <p className="bcr-visit-payment">
      <em>{data.reason === "expired" || data.reason === "declined" ? `Card ${data.reason}${data.card ? ` (${data.card.brand ?? "card"} ending ${data.card.last4})` : ""}` : "No card on file"}</em>
      <button type="button" disabled={busy} onClick={() => { void copy().catch(() => undefined); }}><Copy size={12} /> Copy payment link</button>
      <button type="button" disabled={busy || review !== null} onClick={() => { void startText().catch(() => undefined); }}><MessageSquare size={12} /> Send by text</button>
    </p>
    {review ? <div className="bpl-review" data-payment-link-review="true">
      <p className="bcr-defaults-note">Review the text to {review.customerPhone}. Nothing is sent until you press Confirm &amp; send.</p>
      <textarea aria-label="Payment link text" value={message} onChange={event => setMessage(event.target.value)} rows={8} maxLength={1600}
        style={{ width: "100%", boxSizing: "border-box", fontSize: 12, lineHeight: "16px", padding: 6, borderRadius: 4, border: "1px solid #6c59fa", background: "transparent", color: "inherit" }} />
      <p className="bcr-visit-payment">
        <button type="button" disabled={busy || !message.trim()} onClick={() => { void confirmSend().catch(() => undefined); }}>{send.isPending ? "Sending…" : "Confirm & send"}</button>
        <button type="button" disabled={send.isPending} onClick={() => setReview(null)}>Cancel</button>
      </p>
    </div> : <p className="bcr-defaults-note">The customer can add a card, Apple Pay or Google Pay. It is saved to this booking; nothing is charged.</p>}
  </div>;
}
