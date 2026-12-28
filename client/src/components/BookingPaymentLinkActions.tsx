import { useEffect, useRef, useState } from "react";
import { Copy, Link2, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import "./visit-payment-actions.css";
import "./booking-payment-link-actions.css";

/**
 * Payment link in the Booking CRM's Payment section (owner-approved 2026-12-03), on EVERY booking, whatever its card or
 * payment state (owner, 2026-12-08). "Copy payment link" only copies. "Send by text" shows the existing card-link message for review and sends
 * it only after "Confirm & send". The customer's card (or Apple Pay / Google Pay) is saved onto this booking; nothing is charged.
 */
type Link = { token: string; url: string; message: string; customerPhone: string };
type LinkState = { reason: string; card: { brand: string | null; last4: string } | null };
const cardLabel = (data: LinkState | undefined) => {
  if (!data) return "Card link";
  const card = data.card ? `${data.card.brand ?? "card"} ending ${data.card.last4}` : "";
  if (data.reason === "expired" || data.reason === "declined") return `Card ${data.reason}${card ? ` (${card})` : ""}`;
  return data.reason === "card_on_file" && card ? `Card on file (${card}) · send a link to replace it` : "No card on file";
};

// look="panel": the Booking CRM drawer's look (owner-approved demo v2, 2026-12-27): its own panel, Send by text first and
// solid when there is no usable card, and the review in a message box. Same buttons, same steps; the board cards keep the default.
// startWithText (owner, 2026-12-28): the Payment declined card's "Yes, text … the link" opens straight onto the same review
// as Send by text. Nothing is sent until Confirm & send.
export function BookingPaymentLinkActions({ bookingId, look, startWithText }: { bookingId: number; look?: "panel"; startWithText?: boolean }) {
  const started = useRef(false);
  const state = trpc.bookingPaymentLink.state.useQuery({ bookingId }, { retry: false, staleTime: 15_000 });
  const create = trpc.bookingPaymentLink.create.useMutation({ onError: error => toast.error(error.message) });
  const send = trpc.bookingPaymentLink.send.useMutation({ onError: error => toast.error(error.message) });
  const [review, setReview] = useState<Link | null>(null);
  const [message, setMessage] = useState("");
  // Always shown (owner, 2026-12-08); the card state is only a label.
  const data = state.data;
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
  useEffect(() => {
    if (!startWithText || started.current) return;
    started.current = true;
    startText().catch(() => undefined); // the same review as Send by text; an error shows as the usual toast
  }, [startWithText]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirmSend = async () => {
    if (!review) return;
    const result = await send.mutateAsync({ bookingId, token: review.token, message, confirmed: true });
    if (result.success) { toast.success("Text sent to the customer."); setReview(null); }
    else toast.error(result.message);
  };

  const copyButton = <button type="button" className="vpp-btn" disabled={busy} onClick={() => { void copy().catch(() => undefined); }}><Copy size={15} /> Copy payment link</button>;
  if (look === "panel") {
    const lead = Boolean(data && data.reason !== "card_on_file");
    const textButton = <button type="button" className={lead ? "vpp-btn is-primary" : "vpp-btn"} data-send-card-link="true" disabled={busy || review !== null}
      onClick={() => { void startText().catch(() => undefined); }}><MessageSquare size={15} /> Send by text</button>;
    return <div className="bpl-actions bpl-panel" data-payment-link="true" data-tone={lead ? "lead" : undefined}>
      <span className="bpl-icon"><Link2 size={17} /></span>
      <div className="bpl-body">
        <strong className="bpl-title">{cardLabel(data)}</strong>
        <p className="bpl-note">{review ? <>Review the text to {review.customerPhone}. Nothing is sent until you press Confirm &amp; send.</>
          : "The customer can add a card, Apple Pay or Google Pay. It is saved to this booking; nothing is charged."}</p>
        <div className="bpl-row">{lead ? <>{textButton}{copyButton}</> : <>{copyButton}{textButton}</>}</div>
        {review && <div className="bpl-compose" data-payment-link-review="true">
          <div className="bpl-to"><span>To <b>{review.customerPhone}</b></span><span>Text message</span></div>
          <textarea aria-label="Payment link text" value={message} onChange={event => setMessage(event.target.value)} rows={8} maxLength={1600} />
          <div className="bpl-compose-foot">
            <button type="button" className="vpp-btn is-quiet" disabled={send.isPending} onClick={() => setReview(null)}>Cancel</button>
            <button type="button" className="vpp-btn is-primary" disabled={busy || !message.trim()} onClick={() => { void confirmSend().catch(() => undefined); }}>
              <MessageSquare size={15} /> {send.isPending ? "Sending…" : "Confirm & send"}</button>
          </div>
        </div>}
      </div>
    </div>;
  }

  return <div className="bpl-actions" data-payment-link="true">
    <p className="bcr-visit-payment">
      <em>{cardLabel(data)}</em>
      <button type="button" disabled={busy} onClick={() => { void copy().catch(() => undefined); }}><Copy size={12} /> Copy payment link</button>
      <button type="button" data-send-card-link="true" disabled={busy || review !== null} onClick={() => { void startText().catch(() => undefined); }}><MessageSquare size={12} /> Send by text</button>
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
