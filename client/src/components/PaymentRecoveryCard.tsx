import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CreditCard, Loader2, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { BookingPaymentLinkActions } from "./BookingPaymentLinkActions";

/**
 * Command Chat card: a pre-authorization was declined (owner-approved 2026-12-16). It shows the declined card and turns
 * "Ready to retry" when the customer saves a new card. Retry is a NEW pre-authorization through the existing action
 * (appointment Pre-authorize, or the Payments page Place hold), after a confirm. The card link uses the existing card-link
 * actions. Nothing is charged or sent from here otherwise. It closes itself once a pre-authorization goes through, or the
 * cleaning is cancelled/skipped or set to $0.
 */
type Card = { paymentMethodId: string; brand: string | null; last4: string | null };
type Target = { kind: "visit"; bookingId: number; jobId: number } | { kind: "payments_page"; customerPhone: string; jobLabel: string | null; cleanerJobId: number | null };
type Meta = {
  target: Target; customerName: string; customerPhone: string; publicBookingNumber: string | null; visitDate: string | null; amountCents: number;
  notes: string | null; declinedCard: Card; failure: string; failedAt: number; declines: number; newCard: (Card & { seenAt: number }) | null;
  resolution?: { outcome: "authorized" | "cancelled" | "waived"; by: string; at: number };
};
type CardMessage = { id: number; body?: string | null; metadata?: string | null };

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const cardLabel = (card: Card | null | undefined) => card?.last4 ? `${card.brand ? card.brand[0].toUpperCase() + card.brand.slice(1) : "Card"} ••${card.last4}` : "Saved card";
export const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
export const OUTCOME = { authorized: "Pre-authorization went through", cancelled: "Cleaning cancelled or skipped", waived: "Price set to $0" } as const;

export function parsePaymentRecoveryMeta(metadata: string | null | undefined): Meta | null {
  try {
    const meta = JSON.parse(metadata ?? "") as Meta;
    return meta && meta.target && (meta.target.kind === "visit" || meta.target.kind === "payments_page") && typeof meta.amountCents === "number" ? meta : null;
  } catch { return null; }
}

/** The card only moves forward (declined → new card → closed; another decline counts up), so the newer of two copies wins. */
export function newerPaymentRecoveryMeta(a: Meta | null, b: Meta | null): Meta | null {
  if (!a || !b) return a ?? b;
  const rank = (meta: Meta) => [meta.resolution ? 1 : 0, meta.declines ?? 0, meta.newCard?.seenAt ?? 0];
  const [x, y] = [rank(a), rank(b)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? a : b;
  return b;
}

/** Everything the card does (shared by the classic card and the compact card on the main Command Chat page). */
export function usePaymentRecoveryCard(msg: CardMessage) {
  const utils = trpc.useUtils();
  const stored = parsePaymentRecoveryMeta(msg.metadata);
  // The card keeps itself up to date while shown (new card saved, settled elsewhere, cancelled, $0).
  const check = trpc.paymentRecovery.check.useQuery({ messageId: msg.id }, { retry: false, refetchInterval: 60_000, refetchOnWindowFocus: true, enabled: !!stored && !stored.resolution });
  // The server also updates the card the moment a new card is saved; then the list brings the newer copy.
  const meta = newerPaymentRecoveryMeta(stored, check.data?.meta ?? null);
  const refetchCheck = check.refetch;
  const seenMetadata = useRef(msg.metadata);
  useEffect(() => {
    if (seenMetadata.current === msg.metadata) return;
    seenMetadata.current = msg.metadata;
    if (stored && !stored.resolution) void refetchCheck();
  }, [msg.metadata]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { void check.refetch(); void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); void utils.opsChat.getCommandChatData.invalidate(); };
  const visitRetry = trpc.bookingPaymentAdmin.visits.preauthorize.useMutation({ retry: false, onSettled: refresh });
  const pageRetry = trpc.stripe.createPreauth.useMutation({ retry: false, onSettled: refresh });
  const cardLink = trpc.stripe.generateCardAuthToken.useMutation({ onError: error => toast.error(error.message) });
  if (!meta) return null;
  const done = meta.resolution ?? null;
  const ready = !done && !!meta.newCard;
  const amountCents = meta.target.kind === "visit" ? check.data?.currentAmountCents ?? meta.amountCents : meta.amountCents;
  const retryCard = meta.newCard ?? meta.declinedCard;
  const busy = visitRetry.isPending || pageRetry.isPending;

  /** `confirmed`: the board card asked "are you sure" in the card itself (owner-approved redesign, 2026-12-18). */
  const retry = async (confirmed = false) => {
    if (!confirmed && !window.confirm(`Pre-authorize ${money(amountCents)} on the ${cardLabel(retryCard)} for ${meta.customerName || "this customer"}?\n\nThis places a new hold; nothing is charged until you press Charge.`)) return;
    try {
      const result = meta.target.kind === "visit"
        ? await visitRetry.mutateAsync({ bookingId: meta.target.bookingId, jobId: meta.target.jobId, expectedAmountCents: amountCents, confirmed: true })
        : await pageRetry.mutateAsync({ customerPhone: meta.target.customerPhone, amountCents, ...(meta.target.jobLabel ? { jobLabel: meta.target.jobLabel } : {}),
          ...(meta.target.cleanerJobId ? { cleanerJobId: meta.target.cleanerJobId } : {}), ...(meta.notes ? { notes: meta.notes } : {}) });
      if (result.status === "authorized" || result.status === "captured") toast.success(`Pre-authorized ${money(amountCents)}.`);
      else if (result.status === "failed") toast.error("Declined again. The card stays open.");
      else toast.message("Stripe didn't confirm yet. Use Check again on the appointment.");
    } catch (error) { toast.error((error as Error).message); }
  };
  const copyCardLink = async () => {
    const link = await cardLink.mutateAsync({ customerPhone: meta.customerPhone, ...(meta.customerName ? { customerName: meta.customerName } : {}) });
    try { await navigator.clipboard.writeText(link.url); toast.success("Card link copied. Nothing was sent: paste it into your message to the customer."); }
    catch { window.prompt("Copy this card link (nothing was sent):", link.url); }
  };
  const what = meta.target.kind === "visit" ? `Cleaning ${meta.visitDate ? dayLabel(meta.visitDate) : ""}${check.data?.visitStatus ? ` · ${check.data.visitStatus}` : ""}` : meta.target.jobLabel ?? "Payments page hold";
  return { meta, done, ready, amountCents, busy, retry, copyCardLink, cardLinkPending: cardLink.isPending, what, retryCard, check: check.data ?? null };
}

export default function PaymentRecoveryCard({ msg, onDismiss }: { msg: CardMessage; onDismiss: () => void }) {
  const card = usePaymentRecoveryCard(msg);
  if (!card) return null;
  const { meta, done, ready, amountCents, busy, retry, copyCardLink, what } = card;
  const cardLink = { isPending: card.cardLinkPending };
  const tone = done ? { border: "border-slate-300", head: "bg-slate-500", body: "bg-slate-50" } : ready ? { border: "border-emerald-500", head: "bg-emerald-600", body: "bg-emerald-50" } : { border: "border-red-400", head: "bg-red-600", body: "bg-red-50" };

  return <div className="flex justify-start" data-payment-recovery-card={msg.id}>
    <div className={`max-w-[85%] rounded-xl overflow-hidden border shadow-sm ${tone.border}`}>
      <div className={`flex items-center gap-1.5 px-3 py-1.5 ${tone.head}`}>
        {done ? <CheckCircle2 className="h-3 w-3 text-white" /> : <CreditCard className="h-3 w-3 text-white" />}
        <span className="text-[10px] font-semibold text-white uppercase tracking-widest">{done ? "Payment declined · closed" : ready ? "New card added · ready to retry" : "Payment declined · waiting for new card"}</span>
        <button className="ml-auto text-white/80 hover:text-white transition-colors" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}><X className="h-3 w-3" /></button>
      </div>
      <div className={`px-3 py-2.5 space-y-1 ${tone.body}`}>
        <p className="text-sm font-semibold text-slate-900">{meta.customerName || meta.customerPhone} · {money(amountCents)}</p>
        <p className="text-xs text-slate-600">{what}{meta.publicBookingNumber ? ` · Booking ${meta.publicBookingNumber}` : ""}</p>
        <p className="text-xs text-red-700">Declined: {cardLabel(meta.declinedCard)}: {meta.failure}{meta.declines > 1 ? ` (declined ${meta.declines} times)` : ""}</p>
        {meta.newCard && <p className="text-xs text-emerald-800">New card: {cardLabel(meta.newCard)} · added {new Date(meta.newCard.seenAt).toLocaleString()}</p>}
        {done ? <p className="text-xs text-slate-600 pt-1">{OUTCOME[done.outcome]} · {done.by} · {new Date(done.at).toLocaleString()}</p>
          : <div className="flex flex-wrap items-start gap-1.5 pt-1.5">
            <button type="button" disabled={busy || amountCents < 50} onClick={() => void retry()}
              className={`text-xs px-2 py-1 rounded-md text-white disabled:opacity-50 ${ready ? "bg-emerald-600 hover:bg-emerald-700" : "bg-slate-700 hover:bg-slate-800"}`}>
              {busy ? <Loader2 className="inline h-3 w-3 animate-spin" /> : <RotateCcw className="inline h-3 w-3" />} Retry {money(amountCents)} pre-authorization</button>
            {meta.target.kind === "payments_page" && <button type="button" disabled={cardLink.isPending} onClick={() => void copyCardLink()}
              className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50">Copy card link</button>}
            <a href={meta.target.kind === "visit" ? "/admin/bookings" : "/admin/payments"} target="_blank" rel="noreferrer"
              className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">{meta.target.kind === "visit" ? "Open Booking CRM" : "Open Payments"}</a>
            {meta.target.kind === "visit" && <div className="w-full"><BookingPaymentLinkActions bookingId={meta.target.bookingId} /></div>}
          </div>}
      </div>
    </div>
  </div>;
}

/**
 * The same card on the main Command Chat page (/admin/command-chat), drawn in that page's own alert-card style
 * (owner, 2026-12-16: the light card was too big and didn't match). Same data and the same actions; the booking's
 * card link (Copy / Send by text with review) opens under the card only when "Card link" is pressed.
 */
export function CompactPaymentRecoveryCard({ msg, time, onDismiss }: { msg: CardMessage; time: string; onDismiss: () => void }) {
  const card = usePaymentRecoveryCard(msg);
  const [linkOpen, setLinkOpen] = useState(false);
  if (!card) return null;
  const { meta, done, ready, amountCents, busy, retry, copyCardLink, what } = card;
  const target = meta.target;
  return <div className={`ccc-live-system-card ccc-live-payrec ${done ? "is-closed" : ready ? "is-ready" : "is-urgent"}`} role="note" data-payment-recovery-card={msg.id}>
    <header>{done ? <CheckCircle2 /> : <CreditCard />}<strong>{done ? "Payment declined · closed" : ready ? "New card added · ready to retry" : "Payment declined"} · {money(amountCents)}</strong><time>{time}</time>
      <button type="button" className="ccc-live-payrec-x" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}><X /></button></header>
    <p>{meta.customerName || meta.customerPhone} · {what}{meta.publicBookingNumber ? ` · ${meta.publicBookingNumber}` : ""}</p>
    <p className="is-declined">{cardLabel(meta.declinedCard)} declined: {meta.failure}{meta.declines > 1 ? ` (${meta.declines} times)` : ""}</p>
    {meta.newCard && <p className="is-new">New card {cardLabel(meta.newCard)} · added {new Date(meta.newCard.seenAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
    {done ? <p>{OUTCOME[done.outcome]} · {done.by}</p>
      : <div className="ccc-live-payrec-actions">
        <button type="button" className={ready ? "is-primary" : ""} disabled={busy || amountCents < 50} onClick={() => void retry()}>{busy ? <Loader2 className="animate-spin" /> : <RotateCcw />}Retry {money(amountCents)}</button>
        {target.kind === "payments_page"
          ? <button type="button" disabled={card.cardLinkPending} onClick={() => void copyCardLink()}>Copy card link</button>
          : <button type="button" aria-expanded={linkOpen} onClick={() => setLinkOpen(open => !open)}>Card link</button>}
        <a href={target.kind === "visit" ? "/admin/bookings" : "/admin/payments"} target="_blank" rel="noreferrer">{target.kind === "visit" ? "Booking CRM" : "Payments"}</a>
      </div>}
    {!done && linkOpen && target.kind === "visit" && <div className="ccc-live-payrec-link"><BookingPaymentLinkActions bookingId={target.bookingId} /></div>}
  </div>;
}
