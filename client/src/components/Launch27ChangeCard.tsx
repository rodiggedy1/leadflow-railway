import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

/**
 * Command Chat card: a migrated customer changed a cleaning in Launch27 and LeadFlow doesn't show it (owner-approved
 * 2026-12-15). The buttons use the existing Booking CRM actions (move this visit only / cancel this visit); nothing is
 * changed until staff click, nothing is sent to the customer or team, and nothing is written to Launch27.
 */
type VisitAt = { date: string; time: string | null };
type CardMeta = {
  kind: "moved" | "cancelled" | "added"; bookingId: number; publicBookingNumber: string; customerName: string;
  from: VisitAt | null; to: VisitAt | null; leadflowJobId: number | null;
  resolution?: { outcome: "moved" | "cancelled" | "kept"; by: string; at: number };
};
type CardMessage = { id: number; body?: string | null; metadata?: string | null; createdAt?: string | Date | number | null };

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const timeLabel = (time: string | null) => {
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return "";
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
};
export const launch27ChangeWhen = (at: VisitAt) => `${dayLabel(at.date)}${at.time ? ` at ${timeLabel(at.time)}` : ""}`;
const OUTCOME = { moved: "LeadFlow visit moved", cancelled: "LeadFlow visit cancelled", kept: "Kept LeadFlow as is" } as const;

export function parseLaunch27ChangeMeta(metadata: string | null | undefined): CardMeta | null {
  try {
    const meta = JSON.parse(metadata ?? "") as CardMeta;
    return meta && typeof meta.bookingId === "number" && ["moved", "cancelled", "added"].includes(meta.kind) ? meta : null;
  } catch { return null; }
}

export default function Launch27ChangeCard({ msg, onDismiss }: { msg: CardMessage; onDismiss: () => void }) {
  const utils = trpc.useUtils();
  const meta = parseLaunch27ChangeMeta(msg.metadata);
  const refresh = () => { void utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); void utils.opsChat.getCommandChatData.invalidate(); };
  const resolve = trpc.launch27Migration.resolveChangeCard.useMutation({ onSettled: refresh });
  const move = trpc.leadflowJobs.update.useMutation({ retry: false });
  const cancel = trpc.bookings.cancelByStaff.useMutation({ retry: false });
  const busy = resolve.isPending || move.isPending || cancel.isPending;
  const done = meta?.resolution ?? null;

  const moveVisit = async () => {
    if (!meta?.leadflowJobId || !meta.to) return;
    if (!window.confirm(`Move ${meta.customerName || "this customer"}'s LeadFlow visit to ${launch27ChangeWhen(meta.to)}?\n\nOnly this visit moves. Nothing is sent to the customer or the team.`)) return;
    try {
      await move.mutateAsync({ jobId: meta.leadflowJobId, jobDate: meta.to.date, ...(meta.to.time ? { jobTime: meta.to.time } : {}), rescheduleMode: "visit", source: "booking_crm" });
      await resolve.mutateAsync({ messageId: msg.id, outcome: "moved" });
      toast.success("LeadFlow visit moved.");
    } catch (error) { toast.error((error as Error).message); }
  };
  const cancelVisit = async () => {
    if (!meta?.leadflowJobId || !meta.from) return;
    if (!window.confirm(`Cancel ${meta.customerName || "this customer"}'s LeadFlow visit on ${launch27ChangeWhen(meta.from)}?\n\nOnly this visit is cancelled. Nothing is sent to the customer or the team.`)) return;
    try {
      await cancel.mutateAsync({ bookingId: meta.bookingId, jobId: meta.leadflowJobId, scope: "visit", reason: "Cancelled in Launch27 by the customer" });
      await resolve.mutateAsync({ messageId: msg.id, outcome: "cancelled" });
      toast.success("LeadFlow visit cancelled.");
    } catch (error) { toast.error((error as Error).message); }
  };
  const keep = async () => {
    try { await resolve.mutateAsync({ messageId: msg.id, outcome: "kept" }); } catch (error) { toast.error((error as Error).message); }
  };

  return <div className="flex justify-start" data-launch27-change-card={msg.id}>
    <div className={`max-w-[85%] rounded-xl overflow-hidden border shadow-sm ${done ? "border-slate-300" : "border-amber-400"}`}>
      <div className={`flex items-center gap-1.5 px-3 py-1.5 ${done ? "bg-slate-500" : "bg-amber-600"}`}>
        {done ? <CheckCircle2 className="h-3 w-3 text-white" /> : <AlertTriangle className="h-3 w-3 text-amber-100" />}
        <span className="text-[10px] font-semibold text-white uppercase tracking-widest">Changed in Launch27</span>
        <button className="ml-auto text-white/80 hover:text-white transition-colors" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}><X className="h-3 w-3" /></button>
      </div>
      <div className={`px-3 py-2.5 ${done ? "bg-slate-50" : "bg-amber-50"}`}>
        <p className="text-sm text-slate-900">{msg.body}</p>
        {meta?.publicBookingNumber && <p className="text-xs text-slate-500 mt-0.5">Booking {meta.publicBookingNumber}</p>}
        {done ? <p className="text-xs text-slate-600 mt-2">{OUTCOME[done.outcome]} by {done.by} · {new Date(done.at).toLocaleString()}</p>
          : meta && <div className="flex flex-wrap gap-1.5 mt-2">
            {meta.kind === "moved" && meta.leadflowJobId && meta.to && <button type="button" disabled={busy} onClick={() => void moveVisit()}
              className="text-xs px-2 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">{move.isPending ? <Loader2 className="inline h-3 w-3 animate-spin" /> : null} Move LeadFlow visit to {launch27ChangeWhen(meta.to)}</button>}
            {meta.kind === "cancelled" && meta.leadflowJobId && meta.from && <button type="button" disabled={busy} onClick={() => void cancelVisit()}
              className="text-xs px-2 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">{cancel.isPending ? <Loader2 className="inline h-3 w-3 animate-spin" /> : null} Cancel LeadFlow visit</button>}
            <a href="/admin/bookings" target="_blank" rel="noreferrer" className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Open Booking CRM</a>
            <button type="button" disabled={busy} onClick={() => void keep()} className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50">Keep LeadFlow as is</button>
          </div>}
      </div>
    </div>
  </div>;
}
