import { AlertTriangle, CalendarPlus, CheckCircle2, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

/**
 * Command Chat card: a migrated customer changed a cleaning in Launch27 and LeadFlow doesn't show it (owner-approved
 * 2026-12-15). The buttons use the existing Booking CRM actions (move this visit only / cancel this visit); nothing is
 * changed until staff click, nothing is sent to the customer or team, and nothing is written to Launch27.
 */
type VisitAt = { date: string; time: string | null };
type CardMeta = {
  /** "new_booking" (owner, 2026-12-16): a new Launch27 booking by a customer not in LeadFlow (no LeadFlow booking: bookingId 0). */
  kind: "moved" | "cancelled" | "added" | "new_booking"; bookingId: number; publicBookingNumber: string; customerName: string;
  from: VisitAt | null; to: VisitAt | null; leadflowJobId: number | null; launch27Key?: string; newCustomer?: boolean;
  resolution?: { outcome: "moved" | "cancelled" | "kept" | "seen" | "matched"; by: string; at: number };
};
type CardMessage = { id: number; body?: string | null; metadata?: string | null; createdAt?: string | Date | number | null };

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const timeLabel = (time: string | null) => {
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return "";
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
};
export const launch27ChangeWhen = (at: VisitAt) => `${dayLabel(at.date)}${at.time ? ` at ${timeLabel(at.time)}` : ""}`;
export const LAUNCH27_OUTCOME = { moved: "LeadFlow visit moved", cancelled: "LeadFlow visit cancelled", kept: "Kept LeadFlow as is", seen: "Seen", matched: "LeadFlow now matches" } as const;

export function parseLaunch27ChangeMeta(metadata: string | null | undefined): CardMeta | null {
  try {
    const meta = JSON.parse(metadata ?? "") as CardMeta;
    return meta && typeof meta.bookingId === "number" && ["moved", "cancelled", "added", "new_booking"].includes(meta.kind) ? meta : null;
  } catch { return null; }
}

/** Who the card is about: the name saved on the card, else LeadFlow's booking (owner, 2026-12-16: some cards were saved
 * without a name). The card text then uses the name instead of "A migrated customer". */
function useCardCustomer(meta: CardMeta | null, body: string | null | undefined) {
  const lookup = trpc.launch27Migration.changeCardBookings.useQuery({ bookingIds: [meta?.bookingId ?? 0] }, {
    enabled: Boolean(meta && meta.bookingId > 0 && (!meta.customerName?.trim() || !meta.publicBookingNumber?.trim())), staleTime: 5 * 60_000, retry: false,
  });
  const found = lookup.data?.find(row => row.bookingId === meta?.bookingId) ?? null;
  const customerName = meta?.customerName?.trim() || found?.customerName?.trim() || "";
  const bookingNumber = meta?.publicBookingNumber?.trim() || found?.publicBookingNumber?.trim() || "";
  const text = customerName ? String(body ?? "").replace("A migrated customer", customerName) : String(body ?? "");
  return { customerName, bookingNumber, text };
}

export function useLaunch27ChangeCard(msg: CardMessage) {
  const utils = trpc.useUtils();
  const meta = parseLaunch27ChangeMeta(msg.metadata);
  const who = useCardCustomer(meta, msg.body);
  const refresh = () => { void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); void utils.opsChat.getCommandChatData.invalidate(); };
  const resolve = trpc.launch27Migration.resolveChangeCard.useMutation({ onSettled: refresh });
  const move = trpc.leadflowJobs.update.useMutation({ retry: false });
  const cancel = trpc.bookings.cancelByStaff.useMutation({ retry: false });
  const busy = resolve.isPending || move.isPending || cancel.isPending;
  const done = meta?.resolution ?? null;
  const name = who.customerName || "this customer";

  /** `confirmed`: the board card asked "are you sure" in the card itself (owner-approved redesign, 2026-12-18). */
  const moveVisit = async (confirmed = false) => {
    if (!meta?.leadflowJobId || !meta.to) return;
    if (!confirmed && !window.confirm(`Move ${name}'s LeadFlow visit to ${launch27ChangeWhen(meta.to)}?\n\nOnly this visit moves. Nothing is sent to the customer or the team.`)) return;
    try {
      await move.mutateAsync({ jobId: meta.leadflowJobId, jobDate: meta.to.date, ...(meta.to.time ? { jobTime: meta.to.time } : {}), rescheduleMode: "visit", source: "booking_crm" });
      await resolve.mutateAsync({ messageId: msg.id, outcome: "moved" });
      toast.success("LeadFlow visit moved.");
    } catch (error) { toast.error((error as Error).message); }
  };
  const cancelVisit = async (confirmed = false) => {
    if (!meta?.leadflowJobId || !meta.from) return;
    if (!confirmed && !window.confirm(`Cancel ${name}'s LeadFlow visit on ${launch27ChangeWhen(meta.from)}?\n\nOnly this visit is cancelled. Nothing is sent to the customer or the team.`)) return;
    try {
      await cancel.mutateAsync({ bookingId: meta.bookingId, jobId: meta.leadflowJobId, scope: "visit", reason: "Cancelled in Launch27 by the customer" });
      await resolve.mutateAsync({ messageId: msg.id, outcome: "cancelled" });
      toast.success("LeadFlow visit cancelled.");
    } catch (error) { toast.error((error as Error).message); }
  };
  const keep = async () => {
    try { await resolve.mutateAsync({ messageId: msg.id, outcome: "kept" }); } catch (error) { toast.error((error as Error).message); }
  };
  const seen = async () => {
    try { await resolve.mutateAsync({ messageId: msg.id, outcome: "seen" }); } catch (error) { toast.error((error as Error).message); }
  };
  const isNew = meta?.kind === "new_booking";
  const title = isNew ? "New booking in Launch27" : "Changed in Launch27";
  return { meta, who, busy, done, move, cancel, moveVisit, cancelVisit, keep, seen, isNew, title, name };
}

export default function Launch27ChangeCard({ msg, onDismiss }: { msg: CardMessage; onDismiss: () => void }) {
  const { meta, who, busy, done, move, cancel, moveVisit, cancelVisit, keep, seen, isNew, title } = useLaunch27ChangeCard(msg);

  return <div className="flex justify-start" data-launch27-change-card={msg.id}>
    <div className={`max-w-[85%] rounded-xl overflow-hidden border shadow-sm ${done ? "border-slate-300" : "border-amber-400"}`}>
      <div className={`flex items-center gap-1.5 px-3 py-1.5 ${done ? "bg-slate-500" : "bg-amber-600"}`}>
        {done ? <CheckCircle2 className="h-3 w-3 text-white" /> : <AlertTriangle className="h-3 w-3 text-amber-100" />}
        <span className="text-[10px] font-semibold text-white uppercase tracking-widest">{title}{isNew && meta?.newCustomer ? " · New customer" : ""}</span>
        <button className="ml-auto text-white/80 hover:text-white transition-colors" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}><X className="h-3 w-3" /></button>
      </div>
      <div className={`px-3 py-2.5 ${done ? "bg-slate-50" : "bg-amber-50"}`}>
        <p className="text-sm text-slate-900">{who.text}</p>
        {who.bookingNumber && <p className="text-xs text-slate-500 mt-0.5">Booking {who.bookingNumber}</p>}
        {done ? <p className="text-xs text-slate-600 mt-2">{LAUNCH27_OUTCOME[done.outcome]} by {done.by} · {new Date(done.at).toLocaleString()}</p>
          : meta && <div className="flex flex-wrap gap-1.5 mt-2">
            {meta.kind === "moved" && meta.leadflowJobId && meta.to && <button type="button" disabled={busy} onClick={() => void moveVisit()}
              className="text-xs px-2 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">{move.isPending ? <Loader2 className="inline h-3 w-3 animate-spin" /> : null} Move LeadFlow visit to {launch27ChangeWhen(meta.to)}</button>}
            {meta.kind === "cancelled" && meta.leadflowJobId && meta.from && <button type="button" disabled={busy} onClick={() => void cancelVisit()}
              className="text-xs px-2 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">{cancel.isPending ? <Loader2 className="inline h-3 w-3 animate-spin" /> : null} Cancel LeadFlow visit</button>}
            {isNew && <button type="button" disabled={busy} onClick={() => void seen()}
              className="text-xs px-2 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">Got it</button>}
            <a href="/admin/bookings" target="_blank" rel="noreferrer" className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Open Booking CRM</a>
            {!isNew && <button type="button" disabled={busy} onClick={() => void keep()} className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50">Keep LeadFlow as is</button>}
          </div>}
      </div>
    </div>
  </div>;
}

/**
 * The same card on the main Command Chat page (/admin/command-chat), in that page's alert-card style (owner, 2026-12-16:
 * these showed as a plain line with no customer and no buttons). Same data and the same buttons as the card above.
 */
export function CompactLaunch27ChangeCard({ msg, time, onDismiss }: { msg: CardMessage; time: string; onDismiss: () => void }) {
  const { meta, who, busy, done, move, cancel, moveVisit, cancelVisit, keep, seen, isNew, title } = useLaunch27ChangeCard(msg);
  return <div className={`ccc-live-system-card ccc-live-payrec ccc-live-l27chg ${isNew ? "is-new-booking" : ""} ${done ? "is-closed" : ""}`} role="note" data-launch27-change-card={msg.id}>
    <header>{done ? <CheckCircle2 /> : isNew ? <CalendarPlus /> : <AlertTriangle />}<strong>{title}{who.customerName ? ` · ${who.customerName}` : ""}</strong>
      {isNew && meta?.newCustomer && <span className="ccc-live-l27chg-badge">New customer</span>}<time>{time}</time>
      <button type="button" className="ccc-live-payrec-x" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}><X /></button></header>
    <p>{who.text}</p>
    {who.bookingNumber && <p className="ccc-live-l27chg-number">Booking {who.bookingNumber}</p>}
    {done ? <p>{LAUNCH27_OUTCOME[done.outcome]} · {done.by}</p>
      : meta && <div className="ccc-live-payrec-actions">
        {meta.kind === "moved" && meta.leadflowJobId && meta.to && <button type="button" className="is-primary" disabled={busy} onClick={() => void moveVisit()}>{move.isPending ? <Loader2 className="animate-spin" /> : null}Move LeadFlow visit to {launch27ChangeWhen(meta.to)}</button>}
        {meta.kind === "cancelled" && meta.leadflowJobId && meta.from && <button type="button" className="is-primary" disabled={busy} onClick={() => void cancelVisit()}>{cancel.isPending ? <Loader2 className="animate-spin" /> : null}Cancel LeadFlow visit</button>}
        {isNew ? <button type="button" className="is-primary" disabled={busy} onClick={() => void seen()}>Got it</button>
          : <button type="button" disabled={busy} onClick={() => void keep()}>Keep LeadFlow as is</button>}
        <a href="/admin/bookings" target="_blank" rel="noreferrer">Booking CRM</a>
      </div>}
  </div>;
}
