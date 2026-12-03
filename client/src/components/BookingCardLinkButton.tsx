import { Copy } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import "./visit-payment-actions.css";

/**
 * "Copy card link" in the Booking CRM's Payment section (owner-approved 2026-12-03), for a Launch27-migrated booking with
 * no card yet. Same link as Settings → Launch27 migration → Cards: it only copies; LeadFlow sends nothing. The saved card
 * reaches the booking through Check cards → Bring over (a link card is never attached to a booking automatically).
 */
export function BookingCardLinkButton({ customerPhone, customerName }: { customerPhone: string; customerName: string | null }) {
  const cardLink = trpc.stripe.generateCardAuthToken.useMutation({ onError: error => toast.error(error.message) });
  const copy = async () => {
    const result = await cardLink.mutateAsync({ customerPhone, ...(customerName ? { customerName } : {}) });
    try { await navigator.clipboard.writeText(result.url); toast.success("Card link copied. Nothing was sent: paste it into your message to the customer."); }
    catch { window.prompt("Copy this card link (nothing was sent):", result.url); }
  };
  return <div data-card-link="true">
    <p className="bcr-visit-payment"><button type="button" disabled={cardLink.isPending} onClick={() => { void copy().catch(() => undefined); }}><Copy size={12} /> Copy card link</button></p>
    <p className="bcr-defaults-note">Copies a secure link to send the customer yourself; nothing is sent. When they save a card, go to Settings → Launch27 migration → Cards, press Check cards, then Bring over.</p>
  </div>;
}
