/**
 * CommandChat — MIB Command Chat view.
 * Renders when the user selects the "command" channel.
 * Layout: 3 columns
 *   Left  : Ops Snapshot + Live Alerts & Escalations
 *   Center: Pinned Day Status + Conversation thread + quick-action chips + composer
 *   Right : Command Center Rules + Auto-Raised Issues + Suggested Widgets
 *
 * Composer has full parity with the job-thread composer:
 *   Photo (drag-drop + click), Voice (MediaRecorder + Whisper), Emoji picker
 */
import { ALERT_SOUNDS_OFF } from "@/lib/alertSounds";
import React, { useState, useRef, useEffect, useCallback, useMemo, memo } from "react";
import { ConversationViewport, type ConversationMessage as CVMessage } from "@/components/ConversationViewport";
import EmojiPicker, { type EmojiClickData, Theme } from "emoji-picker-react";
import { useNotificationSound } from "@/hooks/useNotificationSound";
import { useOsNotification } from "@/hooks/useOsNotification";
import { useTypingIndicator } from "@/hooks/useTypingIndicator";
import { useOpsStream } from "@/hooks/useOpsStream";
import { TypingBubble } from "@/components/TypingBubble";
import { trpc } from "@/lib/trpc";
import { senderHex } from "@/lib/senderColor";
import GlitterBurst from "@/components/GlitterBurst";
import TasksPanel, { DueTaskPopup } from "@/components/TasksPanel";
import { cn, proxyRecordingUrl } from "@/lib/utils";
import {
  AlertTriangle, Clock, CheckCheck, Loader2, Send, Megaphone, MapPin,
  X, Camera, Mic, Smile, ImageIcon, UserCheck, Zap, Phone, Wand2, MessageSquare, MessageCircle,
  Pin, Bell, BellOff, TriangleAlert, PartyPopper, StickyNote, ChevronLeft, ChevronRight,
  ExternalLink, ChevronDown, Plus,
  CheckCircle2, XCircle, Sparkles, Copy, ClipboardCheck, ClipboardList, Briefcase, UserPlus,
  CalendarDays, Headphones, Radio, BookOpen, PhoneCall, PhoneOff, PhoneMissed, Search,
  ShieldAlert, CircleCheckBig, ArrowRight, Calculator, RefreshCw, PhoneIncoming, Mail, Bot, Smartphone, RotateCcw,
  DollarSign, Check, User, Calendar, CreditCard, Play, Pause, ChevronUp, Users, Edit3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { BulkSmsConfirmCard } from "./BulkSmsConfirmCard";
import { CommandPicker } from "./AiConcierge";
import FollowUpsModal from "@/components/FollowUpsModal";
import { useAuth } from "@/_core/hooks/useAuth";
import FAQPanel from "@/components/FAQPanel";
import AiConcierge from "@/components/AiConcierge";
import { OperationsPanel } from "@/components/OperationsPanel";
import { MadisonsMovesPanel } from "@/components/MadisonsMovesPanel";
import ObjectionsPanel from "@/components/ObjectionsPanel";
import IssueDialog from "@/components/IssueDialog";
import CallLogPanel from "@/components/CallLogPanel";
import ThreadPanel from "@/components/ThreadPanel";
import AllThreadsPanel from "@/components/AllThreadsPanel";
import AICallPanel from "@/components/AICallPanel";
import { CustomerMentionChip, QuickReplyModal, CustomerData, renderMessageWithMentions, renderMessageParts } from "@/components/CustomerMentionChip";
import { getCustomerAvatarUrl, getTeamAvatarUrl } from "@/lib/customerAvatar";
import { IssueEngineOverlay, CreateIssueModal, ActiveIssuesPill } from "@/components/IssueEngineOverlay";
import { TeamEtaModal } from "@/components/TeamEtaModal";
import Launch27ChangeCard from "@/components/Launch27ChangeCard";
import PaymentRecoveryCard from "@/components/PaymentRecoveryCard";

// ── Payment Link Modal ───────────────────────────────────────────────────────
function _normalizePhone(raw: string) {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return raw.startsWith("+") ? raw : `+${raw}`;
}
function _formatTs(ts: number | null | undefined) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString();
}
function _CopyBtn({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
        copied
          ? "bg-green-100 text-green-700 border border-green-200"
          : "bg-white text-gray-700 border border-gray-200 hover:bg-gray-50"
      }`}
      title="Copy link to clipboard"
    >
      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
      {copied ? "Copied" : "Copy Link"}
    </button>
  );
}
function PaymentLinkModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [phone, setPhone] = React.useState("");
  const [name, setName] = React.useState("");
  const [jobDate, setJobDate] = React.useState("");
  const [address, setAddress] = React.useState("");
  const [result, setResult] = React.useState<{ url: string; expiresAt: number } | null>(null);

  const generate = trpc.stripe.generateCardAuthToken.useMutation({
    onSuccess: (data) => {
      setResult({ url: data.url, expiresAt: data.expiresAt });
      toast.success("Card link generated!");
    },
    onError: (err) => toast.error(err.message || "Failed to generate link"),
  });

  function handleClose() {
    setPhone(""); setName(""); setJobDate(""); setAddress(""); setResult(null);
    onClose();
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!phone.trim()) { toast.error("Phone number is required"); return; }
    generate.mutate({
      customerPhone: _normalizePhone(phone.trim()),
      customerName: name.trim() || undefined,
      jobDate: jobDate.trim() || undefined,
      jobAddress: address.trim() || undefined,
    });
  }

  const inputCls = "w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#E8735A]/30 focus:border-[#E8735A]";
  const labelCls = "block text-xs font-semibold text-gray-600 mb-1";

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-[#E8735A]/10 grid place-items-center">
              <CreditCard className="w-3.5 h-3.5 text-[#E8735A]" />
            </div>
            Generate Card Link
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-3 mt-1">
          <div>
            <label className={labelCls}><Phone className="w-3 h-3 inline mr-1" />Customer Phone *</label>
            <Input className={inputCls} placeholder="+1 (555) 000-0000" value={phone} onChange={e => setPhone(e.target.value)} required />
          </div>
          <div>
            <label className={labelCls}><User className="w-3 h-3 inline mr-1" />Customer Name</label>
            <Input className={inputCls} placeholder="Jane Smith" value={name} onChange={e => setName(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}><Calendar className="w-3 h-3 inline mr-1" />Job Date</label>
            <Input className={inputCls} placeholder="Thursday, July 10 at 10 AM" value={jobDate} onChange={e => setJobDate(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}><MapPin className="w-3 h-3 inline mr-1" />Job Address</label>
            <Input className={inputCls} placeholder="123 Main St, Washington DC" value={address} onChange={e => setAddress(e.target.value)} />
          </div>
          <div className="col-span-2">
            <Button type="submit" disabled={generate.isPending} className="w-full bg-[#E8735A] hover:bg-[#d4604a] text-white font-bold rounded-xl">
              {generate.isPending
                ? <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Generating…</span>
                : <span className="flex items-center gap-2"><CreditCard className="w-4 h-4" /> Generate Secure Card Link</span>}
            </Button>
          </div>
        </form>

        {result && (
          <div className="mt-3 rounded-xl border border-green-200 bg-green-50 p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="flex items-center gap-2 text-sm font-semibold text-green-800">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  Secure link created
                </p>
                <p className="mt-1 text-xs text-green-700">Valid for 7 days · expires {_formatTs(result.expiresAt)}</p>
              </div>
              <_CopyBtn text={result.url} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── types ─────────────────────────────────────────────────────────────────────

type StatusBucket = "issue" | "soon" | "progress" | "complete" | "assigned";

interface CommandChatProps {
  /** Channel messages already loaded by the parent (the "command" channel thread) */
  channelMsgs: Array<{
    id: number;
    from: string;
    role: string;
    body: string;
    mediaUrl?: string | null;
    quickAction?: string | null;
    metadata?: string | null;
    replyToId?: number | null;
    replyToBody?: string | null;
    replyToAuthor?: string | null;
    cleanerJobId?: number | null;
    threadParentId?: number | null;
    threadParentBody?: string | null;
    threadParentFrom?: string | null;
    replyCount?: number;
    createdAt: Date;
    lastActivityAt?: number | null;
  }>;
  channelLoading: boolean;
  callerName: string;
  /** Called when user hits Send in the composer */
  onSendMessage: (body: string, mediaUrl?: string, replyTo?: { id: number; body: string; author: string }, quickAction?: string, metadata?: string) => void;
  /** Called when user clicks "Jump to Job Thread" */
  onJumpToJob: (jobId: number) => void;
  /** Called when user sends a reply in a thread panel */
  onSendThreadReply?: (body: string, parentId: number) => void;
  /** Called when user clicks "Ops" in the in-panel tab switcher */
  onSwitchToToday: () => void;
  /** Called when user clicks "CS" in the in-panel tab switcher */
  onSwitchToCS?: () => void;
  onSwitchToCSSession?: (sessionId: number) => void;
  /** Called when user clicks a lead in the Lead Replies banner — opens LeadsInbox to that conversation */
  onSwitchToLeadsSession?: (sessionId: number) => void;
  /** Called when user clicks the Lead Ops badge in the header */
  onSwitchToLeadOps?: (sessionId?: number) => void;
  /** Current away status of the calling agent (null = available) */
  awayStatus?: string | null;
  /** Called when agent sets or clears away status */
  onSetAwayStatus?: (status: string | null) => void;
  /** Map of senderName -> "online" | "away" | "offline" for status dot overlays on avatars */
  senderStatusMap?: Record<string, "online" | "away" | "offline">;
  /** Full agent list with id/name/photoUrl/awayStatus for the online presence bar */
  agentList?: Array<{ id: number; name: string; photoUrl: string | null; awayStatus: string | null; onCallSince?: number | null }>;
  /** True when this panel is currently visible (not hidden by display:none). Used for @mention tracking. */
  isVisible?: boolean;
  /** All possible names for the current user (handles OAuth name vs DB name mismatch). Used for @mention detection. */
  myNames?: Set<string>;
  /** Increment this number from the parent to open the Tasks panel (e.g. from left nav profile picture click). */
  openTasksSignal?: number;
}

// ── helpers ───────────────────────────────────────────────────────────────────

const BUCKET_LABELS: Record<StatusBucket, string> = {
  issue:    "Needs Attention",
  soon:     "Starting Soon",
  progress: "In Progress",
  complete: "Completed",
  assigned: "Assigned",
};

const BUCKET_COLORS: Record<StatusBucket, string> = {
  issue:    "text-red-600",
  soon:     "text-amber-600",
  progress: "text-blue-600",
  complete: "text-emerald-600",
  assigned: "text-slate-500",
};

const BUCKET_BG: Record<StatusBucket, string> = {
  issue:    "bg-red-50 border-red-100",
  soon:     "bg-amber-50 border-amber-100",
  progress: "bg-blue-50 border-blue-100",
  complete: "bg-emerald-50 border-emerald-100",
  assigned: "bg-slate-50 border-slate-100",
};

function fmt12(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
}

function fmtMsgTime(d: Date): string {
  return new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

// ── ElapsedTimer: live "X min ago" display ───────────────────────────────────

function ElapsedTimer({ arrivedAt }: { arrivedAt: number }) {
  const [elapsed, setElapsed] = useState(() => Math.floor((Date.now() - arrivedAt) / 60000));
  useEffect(() => {
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - arrivedAt) / 60000)), 30_000);
    return () => clearInterval(id);
  }, [arrivedAt]);
  if (elapsed < 1) return <span className="text-emerald-600 font-semibold">just now</span>;
  if (elapsed < 60) return <span className="text-amber-600 font-semibold">{elapsed}m ago</span>;
  const h = Math.floor(elapsed / 60), m = elapsed % 60;
  return <span className="text-red-600 font-semibold">{h}h {m}m ago</span>;
}

// ── ConvertToIssueModal ──────────────────────────────────────────────────────
type ConvertModalState = {
  commentId: number;
  commentBody: string;
  title: string;
  severity: string;
  team: string;
  customer: string;
  loading: boolean;
  submitting: boolean;
};
const SEVERITY_COLORS: Record<string, string> = {
  Critical: "text-red-600",
  High: "text-orange-500",
  Medium: "text-amber-500",
  Low: "text-slate-500",
};
function ConvertToIssueModal({
  state,
  onClose,
  onFieldChange,
  onSubmit,
}: {
  state: ConvertModalState & { msgId?: number };
  onClose: () => void;
  onFieldChange: (field: keyof ConvertModalState, value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-500" />
            Create Issue
          </DialogTitle>
        </DialogHeader>
        <div className="px-1 py-2">
          {state.loading ? (
            <div className="flex items-center justify-center py-8 gap-2 text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span className="text-sm">Analyzing message...</span>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-1">Title</p>
                  <input
                    value={state.title}
                    onChange={e => onFieldChange("title", e.target.value)}
                    className="w-full text-sm font-semibold text-slate-900 bg-transparent outline-none placeholder:text-slate-300"
                    placeholder="Issue title"
                  />
                </div>
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-1">Severity</p>
                  <select
                    value={state.severity}
                    onChange={e => onFieldChange("severity", e.target.value)}
                    className={cn("w-full text-sm font-semibold bg-transparent outline-none", SEVERITY_COLORS[state.severity] ?? "text-slate-900")}
                  >
                    {["Critical", "High", "Medium", "Low"].map(s => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 mb-4">
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-1">Team</p>
                  <input
                    value={state.team}
                    onChange={e => onFieldChange("team", e.target.value)}
                    className="w-full text-sm font-semibold text-slate-900 bg-transparent outline-none placeholder:text-slate-300"
                    placeholder="e.g. Dispatch"
                  />
                </div>
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-1">Customer</p>
                  <input
                    value={state.customer}
                    onChange={e => onFieldChange("customer", e.target.value)}
                    className="w-full text-sm font-semibold text-slate-900 bg-transparent outline-none placeholder:text-slate-300"
                    placeholder="Customer name"
                  />
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-100 px-3 py-2.5 mb-1">
                <AlertTriangle className="h-3.5 w-3.5 text-red-500 shrink-0 mt-0.5" />
                <p className="text-xs font-semibold text-red-600">This should now have an owner and resolution path</p>
              </div>
            </>
          )}
        </div>
        <DialogFooter className="px-7 pb-6 flex items-center justify-end gap-3">
          <button
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
          >
            Cancel
          </button>
          <button
            onClick={onSubmit}
            disabled={state.submitting || state.loading || !state.title.trim()}
            className="rounded-xl bg-slate-900 text-white px-5 py-2.5 text-sm font-semibold hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-2"
          >
            {state.submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Create issue
            {!state.submitting && <ArrowRight className="h-3.5 w-3.5" />}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── IssueCommentThread ──────────────────────────────────────────────────────

type IssueComment = {
  id: number;
  issueKey: string;
  authorName: string;
  body: string;
  type: "text" | "system";
  createdAt: number;
};

function IssueCommentThread({
  issueKey,
  callerName,
  expanded,
  onToggle,
}: {
  issueKey: string;
  callerName: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const { data: comments = [], refetch } = trpc.opsChat.getIssueComments.useQuery(
    { issueKey },
    { enabled: expanded, refetchInterval: expanded ? 5000 : false, staleTime: 2000 }
  );

  const addComment = trpc.opsChat.addIssueComment.useMutation({
    onSuccess: () => refetch(),
  });

  // Scroll to bottom when new comments arrive
  useEffect(() => {
    if (expanded && comments.length > 0) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [expanded, comments.length]);

  async function handleSubmit() {
    const body = draft.trim();
    if (!body || submitting) return;
    setSubmitting(true);
    try {
      await addComment.mutateAsync({ issueKey, authorName: callerName, body, type: "text" });
      setDraft("");
    } finally {
      setSubmitting(false);
    }
  }

  const commentCount = comments.length;

  return (
    <div className="border-t border-slate-200 mt-4">
      {/* Toggle button */}
      <button
        onClick={onToggle}
        className="flex items-center gap-2 w-full px-6 py-3 text-left hover:bg-slate-100 transition rounded-b-2xl"
      >
        <MessageCircle className="h-4 w-4 text-slate-400 shrink-0" />
        <span className="text-xs font-semibold text-slate-500">
          {commentCount > 0 ? `${commentCount} comment${commentCount !== 1 ? "s" : ""}` : "Add comment"}
        </span>
        {commentCount > 0 && (
          <span className="ml-auto text-xs text-slate-400">{expanded ? "Hide" : "Show"}</span>
        )}
        <ChevronDown className={cn("h-3.5 w-3.5 text-slate-400 transition-transform", expanded && "rotate-180")} />
      </button>

      {/* Thread body */}
      {expanded && (
        <div className="px-6 pb-4">
          {/* Comment list */}
          {comments.length > 0 && (
            <div className="space-y-2 mb-3 max-h-48 overflow-y-auto" style={{ scrollbarWidth: "none" }}>
              {(comments as IssueComment[]).map(c => (
                <div key={c.id} className={cn(
                  "flex gap-2 items-start",
                  c.type === "system" ? "opacity-60" : ""
                )}>
                  {c.type === "system" ? (
                    <div className="w-5 h-5 rounded-full bg-slate-200 flex items-center justify-center shrink-0 mt-0.5">
                      <CheckCircle2 className="h-3 w-3 text-slate-500" />
                    </div>
                  ) : (
                    <div
                      className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0 mt-0.5"
                      style={{ background: `hsl(${Math.abs(c.authorName.split("").reduce((a, ch) => a + ch.charCodeAt(0), 0)) % 360}, 55%, 52%)` }}
                    >
                      {c.authorName.charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    {c.type !== "system" && (
                      <span className="text-[10px] font-semibold text-slate-500 mr-1.5">{c.authorName}</span>
                    )}
                    <span className={cn(
                      "text-xs",
                      c.type === "system" ? "italic text-slate-400" : "text-slate-700"
                    )}>{c.body}</span>
                    <span className="text-[9px] text-slate-300 ml-1.5">
                      {new Date(c.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" })}
                    </span>
                  </div>
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
          )}
          {/* Composer */}
          <div className="flex gap-2 items-end">
            <textarea
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder="Add a note..."
              rows={2}
              className="flex-1 min-w-0 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-blue-300 transition"
            />
            <button
              onClick={handleSubmit}
              disabled={!draft.trim() || submitting}
              className="shrink-0 rounded-xl bg-slate-800 text-white px-3 py-2 text-xs font-semibold hover:bg-slate-700 disabled:opacity-40 transition flex items-center gap-1"
            >
              {submitting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── HotLeadsTray ─────────────────────────────────────────────────────────────

type LeadMsg = {
  id: number;
  from: string;
  role: string;
  body: string;
  mediaUrl?: string | null;
  quickAction?: string | null;
  metadata?: string | null;
  replyToId?: number | null;
  replyToBody?: string | null;
  replyToAuthor?: string | null;
  cleanerJobId?: number | null;
  threadParentId?: number | null;
  threadParentBody?: string | null;
  threadParentFrom?: string | null;
  replyCount?: number;
  createdAt: Date;
};

type ClaimMutation = {
  mutate: (args: { messageId: number; sessionId?: number }) => void;
  isPending: boolean;
};

/** Returns elapsed seconds since arrivedAt, ticking every second. */
function useElapsedSecs(arrivedAt: number) {
  const [secs, setSecs] = useState(() => Math.floor((Date.now() - arrivedAt) / 1000));
  useEffect(() => {
    const id = setInterval(() => setSecs(Math.floor((Date.now() - arrivedAt) / 1000)), 1000);
    return () => clearInterval(id);
  }, [arrivedAt]);
  return secs;
}

function HotLeadClaimTimer({ arrivedAt }: { arrivedAt: number }) {
  const secs = useElapsedSecs(arrivedAt);
  const mins = Math.floor(secs / 60);
  const label = mins < 1
    ? `${secs}s`
    : mins < 60
    ? `${mins}m ${secs % 60}s`
    : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  // Color: green < 2 min, amber 2-5 min, red ≥ 5 min
  const colorClass = mins < 2 ? "text-emerald-300" : mins < 5 ? "text-yellow-200" : "text-red-200";
  return <span className={cn("font-mono font-bold tabular-nums", colorClass)}>{label}</span>;
}

type SessionStatus = {
  id: number;
  isBooked: boolean;
  bookedAt: number | null;
  bookedByAgentName: string | null;
  bookedAmount: number | null;
  stage: string;
  lostReason: string | null;
};

function HotLeadCard({
  msg,
  isFirst = false,
  claimLeadMutation,
  sessionStatus,
  onOpenFirstMsg,
  onSelectSession,
}: {
  msg: LeadMsg;
  isFirst?: boolean;
  claimLeadMutation: ClaimMutation;
  sessionStatus?: SessionStatus | null;
  onOpenFirstMsg?: (details: string) => void;
  onSelectSession?: (sessionId: number, customerName: string) => void;
}) {
  // Shake state: fires every 8 seconds while unclaimed
  const [shaking, setShaking] = useState(false);
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch {}
  const leadName    = (meta.leadName    as string)         ?? msg.from;
  const leadPhone   = (meta.leadPhone   as string)         ?? "";
  const serviceType = (meta.serviceType as string)         ?? "";
  const price       = (meta.price       as number | string) ?? "";
  const size        = (meta.size        as string)         ?? ""; // city for thumbtack-sms, home size for others
  const utmSource   = (meta.utmSource   as string | null)  ?? null;
  const manualSource = (meta.source     as string | null)  ?? null;
  const SOURCE_LABELS: Record<string, string> = {
    yelp: "Yelp", google: "Google", thumbtack: "Thumbtack",
    bark: "Bark", phone: "Phone", other: "Manual",
  };
  const sourceDisplay = manualSource
    ? (SOURCE_LABELS[manualSource] ?? manualSource)
    : utmSource && utmSource !== "thumbtack-sms"
      ? (SOURCE_LABELS[utmSource] ?? utmSource)
      : null;
  const sessionId   = (meta.sessionId   as number | null)  ?? null;
  const arrivedAt   = (meta.arrivedAt   as number)         ?? msg.createdAt.getTime();
  const claimedBy   = (meta.claimedBy   as string | null)  ?? null;
  const claimedAt   = (meta.claimedAt   as number | null)  ?? null;
  const thumbtackUrl = (meta.thumbtackUrl as string | null) ?? null;
  const isClaimed   = Boolean(claimedBy);
  const isThumbSms  = utmSource === "thumbtack-sms";

  // Derive live status from sessionStatus prop
  const isBooked  = sessionStatus?.isBooked ?? false;
  const stage     = sessionStatus?.stage ?? null;
  // Each outcome stage gets its own band — never collapse Cold into Lost
  const isLost    = !isBooked && stage === "LOST";
  const isCold    = !isBooked && stage === "COLD";
  const isFollowUp  = !isBooked && stage === "FOLLOW_UP_SCHEDULED";
  const isVoicemail  = !isBooked && stage === "VOICEMAIL";
  const isResolved   = isBooked || isLost || isCold || isFollowUp || isVoicemail;

  // Live elapsed seconds — drives both timer label and urgency colors
  const secs = useElapsedSecs(arrivedAt);
  const mins = Math.floor(secs / 60);

  // Shake every 8 seconds while unclaimed and not yet resolved
  useEffect(() => {
    if (isClaimed || isResolved) return;
    // Trigger immediately on mount
    setShaking(true);
    const onEnd = () => setShaking(false);
    const interval = setInterval(() => {
      setShaking(true);
    }, 8000);
    return () => clearInterval(interval);
  }, [isClaimed]);

  const urgencyBand = isBooked
    ? "bg-blue-600   border-blue-200"
    : isLost
    ? "bg-slate-500  border-slate-300"
    : isCold
    ? "bg-sky-700    border-sky-400"
    : isVoicemail
    ? "bg-cyan-700   border-cyan-400"
    : isFollowUp
    ? "bg-purple-600 border-purple-300"
    : isClaimed
    ? "bg-emerald-600 border-emerald-200"
    : mins < 2  ? "bg-amber-500  border-amber-300"
    : mins < 5  ? "bg-orange-500 border-orange-400"
    :             "bg-red-600    border-red-400";
  const urgencyRing = (isResolved || isClaimed) ? "" :
    mins < 2  ? "ring-amber-400"
    : mins < 5 ? "ring-orange-500"
    :            "ring-red-500";
  const timerColor = mins < 2 ? "text-emerald-200" : mins < 5 ? "text-yellow-200" : "text-red-200";
  const timerLabel = mins < 1
    ? `${secs}s`
    : mins < 60
    ? `${mins}m ${secs % 60}s`
    : `${Math.floor(mins / 60)}h ${mins % 60}m`;

  const [bandBg, borderColor] = urgencyBand.split(" ");

  // Derive pill badge label and colors for the new design
  const pillLabel = isBooked
    ? `✦ Booked${sessionStatus?.bookedByAgentName ? ` · ${sessionStatus.bookedByAgentName}` : ""}`
    : isLost
    ? `Lost${sessionStatus?.lostReason ? ` · ${sessionStatus.lostReason.replace(/_/g, " ")}` : ""}`
    : isCold    ? "Cold · No reply"
    : isVoicemail ? "Voicemail"
    : isFollowUp  ? "🔥 Follow-up"
    : isClaimed   ? `✦ Claimed · ${claimedBy}`
    : "🔥 Needs action";
  // Estimate price from service/size if no explicit price
  const svcLower = serviceType.toLowerCase();
  const sizeLower = size.toLowerCase();
  const estimatedPrice = (() => {
    if (price) return String(price);
    // Rough estimates based on service type and size keywords
    if (svcLower.includes("move") || svcLower.includes("move-out") || svcLower.includes("move out")) {
      if (sizeLower.includes("3 bed") || sizeLower.includes("3bed")) return "~$299";
      if (sizeLower.includes("2 bed") || sizeLower.includes("2bed")) return "~$249";
      return "~$199";
    }
    if (svcLower.includes("deep")) {
      if (sizeLower.includes("3 bed") || sizeLower.includes("3bed")) return "~$249";
      if (sizeLower.includes("2 bed") || sizeLower.includes("2bed")) return "~$199";
      if (sizeLower.includes("1 bed") || sizeLower.includes("1bed")) return "~$149";
      return "~$179";
    }
    if (svcLower.includes("standard") || svcLower.includes("recurring")) {
      if (sizeLower.includes("3 bed") || sizeLower.includes("3bed")) return "~$179";
      if (sizeLower.includes("2 bed") || sizeLower.includes("2bed")) return "~$149";
      return "~$129";
    }
    return "~$149";
  })();

  const pillColors = isBooked
    ? "bg-blue-50 text-blue-700 border border-blue-200"
    : isLost
    ? "bg-slate-100 text-slate-500 border border-slate-200"
    : isCold
    ? "bg-sky-50 text-sky-700 border border-sky-200"
    : isVoicemail
    ? "bg-cyan-50 text-cyan-700 border border-cyan-200"
    : isFollowUp
    ? "bg-purple-50 text-purple-700 border border-purple-200"
    : isClaimed
    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
    : "bg-red-50 text-red-600 border border-red-200";

  const cardBg = isBooked
    ? "bg-blue-50/60 border-blue-200"
    : isLost || isCold
    ? "bg-slate-50 border-slate-200"
    : isClaimed
    ? "bg-emerald-50/40 border-emerald-200"
    : isResolved
    ? "bg-slate-50 border-slate-200"
    : "bg-[#f0fdf4] border-emerald-200";

  const waitLabel = mins < 1
    ? `Waiting ${secs}s`
    : mins < 60
    ? `Waiting ${mins}m`
    : `Waiting ${Math.floor(mins / 60)}h ${mins % 60}m`;

  return (
    <div
      onAnimationEnd={() => setShaking(false)}
      className={cn(
        "relative overflow-hidden",
        !isClaimed && shaking && "animate-lead-shake",
      )}
            style={{
        background:"#fff",
        border: isFirst ? "1px solid #cfc3ff" : "1px solid #e6e9f2",
        borderRadius:"18px",
        padding:"13px 13px 11px",
        marginBottom:"10px",
        boxShadow: isFirst ? "0 14px 30px rgba(111,60,255,.13)" : "0 10px 24px rgba(35,40,73,.08)",
        transition:".18s ease",
        position:"relative"
      }}
    >
      {/* Purple left accent bar — only on selected (first) card, exact prototype .lead-card.selected:before */}
      {isFirst && <div className="absolute left-0 top-4 bottom-4 w-1 rounded-r-[6px]" style={{background:"#6f3cff"}} />}
      {/* Thumbtack label */}
      {isThumbSms && (
        <div className="flex items-center gap-1.5 px-3 pt-2.5">
          <span className="text-sky-600 text-[10px]">📌</span>
          <span className="text-[10px] font-semibold text-sky-700 uppercase tracking-widest">New Thumbtack Opportunity</span>
        </div>
      )}

      {/* Card body — clickable to open SMS */}
      <div
        className={cn(sessionId && "cursor-pointer")}
        onClick={() => {
          console.log("[Operations] HotLeadCard clicked — sessionId:", sessionId, "leadName:", leadName);
          if (sessionId) {
            window.open(`/admin/leads?session=${sessionId}&tab=sms`, "_blank");
          }
          onSelectSession?.(sessionId ?? 0, leadName ?? "");
        }}
      >
        {/* Status pill — exact prototype .lead-status */}
        <span style={{display:"inline-flex",alignItems:"center",gap:"5px",padding:"5px 8px",borderRadius:"999px",fontSize:"10px",fontWeight:800,...(isBooked?{background:"#eff6ff",color:"#1d4ed8"}:isLost||isCold?{background:"#f1f5f9",color:"#64748b"}:isFollowUp?{background:"#fff6e8",color:"#df7e00"}:isClaimed?{background:"#eafaf4",color:"#0da875"}:{background:"#fff0f2",color:"#ff475f"})}}>
          {pillLabel}
        </span>
        {/* Name — .lead-card h3: margin:8px 0 3px; font-size:16px */}
        <p style={{margin:"8px 0 3px",fontSize:"16px",fontWeight:700,color:"#11182d"}}>{leadName}</p>
        {/* Phone — .lead-card p: margin:3px 0; color:#64708b; font-size:12px */}
        {leadPhone && <p style={{margin:"3px 0",color:"#64708b",fontSize:"12px"}}>{leadPhone}</p>}
        {/* Service — .lead-card p */}
        {serviceType && <p style={{margin:"3px 0",color:"#64708b",fontSize:"12px"}}>{serviceType}</p>}
        {isThumbSms && size && <p style={{margin:"3px 0",color:"#64708b",fontSize:"12px"}}>📍 {size}</p>}
        {/* Source + wait — .lead-card p */}
        <p style={{margin:"3px 0",color:"#64708b",fontSize:"12px"}}>
          {sourceDisplay ?? ""}
          {!isResolved && !isClaimed && <> · <strong style={{color:"#11182d"}}>{waitLabel}</strong></>}
          {isClaimed && claimedAt && <> · {new Date(claimedAt).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",hour12:true,timeZone:"America/New_York"})}</>}
          {isBooked && sessionStatus?.bookedAmount && <> · <strong style={{color:"#1d4ed8"}}>${sessionStatus.bookedAmount} booked</strong></>}
        </p>
        {/* Lead actions — exact prototype: .lead-actions { display:flex; align-items:center; gap:10px; margin-top:10px; color:#6f3cff } */}
        <div style={{display:"flex",alignItems:"center",gap:"10px",marginTop:"10px",color:"#6f3cff"}}>
          <span>💬</span><span>☎</span>
          <span
            onClick={(e) => { e.stopPropagation(); if (!isClaimed && !claimLeadMutation.isPending) claimLeadMutation.mutate({ messageId: msg.id, sessionId: sessionId ?? undefined }); }}
            style={{marginLeft:"auto",background: isClaimed ? "#eafaf4" : "#f0ebff",padding:"5px 10px",borderRadius:"999px",fontWeight:800,fontSize:"11px",color: isClaimed ? "#0da875" : "#6f3cff",cursor: isClaimed ? "default" : "pointer",opacity: claimLeadMutation.isPending ? 0.6 : 1}}
          >{estimatedPrice}</span>
        </div>
      </div>

    </div>
  );
}

function HotLeadsTray({
  channelMsgs,
  claimLeadMutation,
  onCollapse,
  onOpenFirstMsg,
  searchQuery = "",
  onSelectSession,
}: {
  channelMsgs: LeadMsg[];
  claimLeadMutation: ClaimMutation;
  onCollapse: () => void;
  onOpenFirstMsg?: (details: string) => void;
  searchQuery?: string;
  onSelectSession?: (sessionId: number | null | undefined, customerName: string | null | undefined) => void;
}) {
  // Derive lead cards from channelMsgs — only new_lead quickAction, last 8h
  const cutoff = Date.now() - 8 * 60 * 60 * 1000;
  const q = searchQuery.toLowerCase().trim();
  const leads = channelMsgs
    .filter((m) => {
      if (m.quickAction !== "new_lead" || m.createdAt.getTime() <= cutoff) return false;
      if (!q) return true;
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(m.metadata ?? "{}"); } catch {}
      const name = ((meta.leadName as string) ?? m.from ?? "").toLowerCase();
      const phone = ((meta.leadPhone as string) ?? "").toLowerCase();
      const service = ((meta.serviceType as string) ?? "").toLowerCase();
      const source = ((meta.utmSource as string) ?? (meta.source as string) ?? "").toLowerCase();
      return name.includes(q) || phone.includes(q) || service.includes(q) || source.includes(q);
    })
    .slice()
    .reverse(); // newest first

  // Collect sessionIds from lead metadata to poll live status
  const sessionIds = useMemo(() => {
    const ids: number[] = [];
    for (const m of leads) {
      try {
        const meta = JSON.parse(m.metadata ?? "{}");
        if (typeof meta.sessionId === "number") ids.push(meta.sessionId);
      } catch {}
    }
    return ids;
  }, [leads]);

  const { data: sessionStatuses } = trpc.opsChat.getLeadSessionStatuses.useQuery(
    { sessionIds },
    { enabled: sessionIds.length > 0, refetchInterval: 60_000 }
  );

  // Build a map from sessionId -> status for O(1) lookup
  const statusMap = useMemo(() => {
    const m = new Map<number, SessionStatus>();
    for (const s of sessionStatuses ?? []) m.set(s.id, s);
    return m;
  }, [sessionStatuses]);

  const unclaimedCount = leads.filter((m) => {
    try { const meta = JSON.parse(m.metadata ?? "{}"); return !meta.claimedBy; } catch { return true; }
  }).length;

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase">Hot Leads</p>
          {unclaimedCount > 0 && (
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-amber-500 text-white text-[9px] font-bold animate-pulse">
              {unclaimedCount}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onCollapse}
          title="Collapse panel"
          className="w-5 h-5 rounded-full flex items-center justify-center text-slate-300 hover:bg-slate-200 hover:text-slate-600 transition-colors"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Lead cards */}
      {leads.length === 0 ? (
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-center">
          <Zap className="h-4 w-4 text-slate-300 mx-auto mb-1" />
          <p className="text-xs text-slate-400">No new leads in the last 8 hours</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {leads.map((msg, idx) => (
            <HotLeadCard
              key={msg.id}
              msg={msg}
              isFirst={idx === 0}
              claimLeadMutation={claimLeadMutation}
              onOpenFirstMsg={onOpenFirstMsg}
              onSelectSession={(sid, name) => {
                console.log("[Operations] HotLeadCard onSelectSession fired", { sid, name });
                onSelectSession?.(sid, name);
              }}
              sessionStatus={(() => {
                try {
                  const meta = JSON.parse(msg.metadata ?? "{}");
                  const sid = typeof meta.sessionId === "number" ? meta.sessionId : null;
                  return sid ? (statusMap.get(sid) ?? null) : null;
                } catch { return null; }
              })()}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ── MessageList (memoized) ───────────────────────────────────────────────────
// Extracted so that typing in the composer (setComposer) does NOT re-render
// the 500-message list. None of these props change on keystroke.

type MessageListProps = {
  channelMsgs: LeadMsg[];
  channelLoading: boolean;
  callerName: string;
  onJumpToJob: (jobId: number) => void;
  reactionsByMsgId: Record<number, Array<{ callerId: string; callerName: string; emoji: string }>>;
  commandSeenByMap: Record<number, string[]>;
  senderPhotoMap: Record<string, string | null>;
  unreadTagIds: number[];
  highlightedCmdMsgId: number | null;
  cmdMsgRefMap: React.MutableRefObject<Map<number, HTMLDivElement>>;
  msgsContainerRef: React.RefObject<HTMLDivElement | null>;
  threadScrollRef: React.RefObject<HTMLDivElement | null>;
  threadBottomRef: React.RefObject<HTMLDivElement | null>;
  toggleReactionMutation: { mutate: (args: { messageId: number; emoji: string }) => void };
  claimLeadMutation: ClaimMutation;
  scrollToCmdMsg: (id: number) => void;
  openChatConvert: (msgId: number, msgBody: string) => void;
  setReplyTo: (v: { id: number; body: string; author: string } | null) => void;
  setLightboxUrl: (url: string | null) => void;
  setFirstMsgDetails: (v: string) => void;
  setFirstMsgResult: (v: string) => void;
  setFirstMsgCopied: (v: boolean) => void;
  setFirstMsgOpen: (v: boolean) => void;
  setResolveIssueMessageId: (v: number | null) => void;
  setResolveIssueTitle: (v: string) => void;
  setResolveIssueNote: (v: string) => void;
  setResolveIssueNoteText: (v: string) => void;
  setResolveIssueOpen: (v: boolean) => void;
  dismissSystemCard: (messageId: number) => void;
  onScrollToBottom: () => void;
  setOpenThreadId: (id: number | null) => void;
  openThreadId: number | null;
  allThreadsOpen: boolean;
  setAllThreadsOpen: (v: boolean) => void;
  activeThreadCount: number;
  unreadThreadCount: number;
  leadRepliesOpen: boolean;
  setLeadRepliesOpen: (v: boolean) => void;
  leadReplies: Array<{ id: number; leadName: string; leadPhone: string | null; leadSource: string | null; stage: string; assignedAgentName: string | null; lastInboundAt: number; isUnread: boolean; ageMs: number }>;
  leadRepliesCount: number;
  unreadLeadRepliesCount: number;
  onSwitchToLeadOps?: (sessionId?: number) => void;
  superAlertMsgSet: Set<number>; // keep this - it was already here
  // Conversation row action buttons
  searchOpen: boolean;
  openSearch: () => void;
  closeSearch: () => void;
  searchQuery: string;
  setSearchQuery: (v: string) => void;
  searchResultIdx: number;
  setSearchResultIdx: (v: number) => void;
  searchMatchList: Array<{ id: number; body: string }>;
  navigateSearchResult: (dir: 1 | -1) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  notifMuted: boolean;
  toggleMute: () => void;
  pendingReminderCount: number;
  centerView: "chat" | "issues" | "calls";
  setCenterView: (v: "chat" | "issues" | "calls") => void;
  todayCallCount: number;
  emailUnreadCount: number;
  mentionPhoneMap: Record<string, string>;
  openCreateIssueModal: (defaultTitle: string) => void;
  openIssueEngine: (issueId: number | null) => void;
  onOpenConcierge: () => void;
  onCallBack: (name: string, phone: string, msgId: number) => void;
  onTextBack: (name: string, phone: string, msgId: number) => void;
  onSelectOpsSession?: (sessionId: number, customerName: string) => void;
};

// ── Collapsible Call Debrief Card ────────────────────────────────────────────
function CallDebriefCard({
  msgId, grade, wentWell, improve, nextLine, recordingUrl, callerName, callerPhone, createdAt,
}: {
  msgId: number; grade: string | null; wentWell: string | null; improve: string | null;
  nextLine: string | null; recordingUrl: string | null; callerName: string | null;
  callerPhone: string | null; createdAt: Date;
}) {
  const [expanded, setExpanded] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hasRecording = !!recordingUrl;
  const hasDetails = !!(wentWell || improve || nextLine);
  const waveHeights = [3,5,8,12,16,20,14,18,22,16,10,14,20,24,18,12,16,20,14,8,12,18,22,16,10,6,10,14,18,12,8,5];
  const gradeColors: Record<string, string> = {
    A: "bg-emerald-500", B: "bg-blue-500", C: "bg-amber-500", D: "bg-orange-500", F: "bg-red-500",
  };
  const gradeBg = grade ? (gradeColors[grade] ?? "bg-indigo-500") : null;
  const displayName = callerName ?? callerPhone ?? "Unknown caller";

  function togglePlay(e: React.MouseEvent) {
    e.stopPropagation();
    if (!audioRef.current) return;
    if (isPlaying) { audioRef.current.pause(); setIsPlaying(false); }
    else { audioRef.current.play(); setIsPlaying(true); }
  }

  return (
    <div className="flex justify-start my-1 px-1">
      <div className="w-full max-w-[520px]">
        {/* Main bubble */}
        <div
          className="rounded-2xl px-3 py-2.5 cursor-pointer select-none transition-all duration-150 bg-[#0f172a] border border-slate-700 hover:border-slate-600"
          onClick={() => setExpanded(v => !v)}
        >
          {/* Top row: phone icon + name + grade badge + time + chevron */}
          <div className="flex items-center gap-2 mb-2.5">
            <Phone className="h-3.5 w-3.5 text-teal-400 shrink-0" />
            <span className="text-xs font-semibold text-slate-800 flex-1 truncate">{displayName}</span>
            {gradeBg && (
              <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold text-white ${gradeBg}`}>{grade}</span>
            )}
            <span className="text-[10px] text-slate-500 tabular-nums">{fmtMsgTime(createdAt)}</span>
            {hasDetails && (
              expanded
                ? <ChevronUp className="h-3.5 w-3.5 text-slate-500" />
                : <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
            )}
          </div>
          {/* Audio row: play button + waveform */}
          <div className="flex items-center gap-2">
            <button
              onClick={togglePlay}
              className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                hasRecording ? "bg-teal-600 hover:bg-teal-700 text-white" : "bg-slate-700 text-slate-500 cursor-not-allowed"
              }`}
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
            </button>
            <div className="flex items-center gap-[2px] flex-1 h-7">
              {waveHeights.map((h, wi) => (
                <div key={wi} className="rounded-full w-[3px] bg-teal-600/70" style={{ height: `${h}px` }} />
              ))}
            </div>
          </div>
          {hasRecording && (
            <audio
              ref={audioRef}
              src={proxyRecordingUrl(recordingUrl)!}
              onEnded={() => setIsPlaying(false)}
              onPause={() => setIsPlaying(false)}
              className="hidden"
            />
          )}
        </div>
        {/* Expandable debrief details */}
        {hasDetails && expanded && (
          <div className="mt-1 rounded-xl border border-slate-700 bg-[#0f172a]/80 px-3 py-2.5 animate-in slide-in-from-top-1 duration-150">
            {wentWell && (
              <div className="mb-2">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-emerald-600">✔ Went well</span>
                <p className="text-xs text-slate-300 leading-relaxed mt-0.5 pl-3">{wentWell}</p>
              </div>
            )}
            {improve && (
              <div className="mb-2 border-t border-slate-700 pt-2">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-amber-600">▲ Improve</span>
                <p className="text-xs text-slate-300 leading-relaxed mt-0.5 pl-3">{improve}</p>
              </div>
            )}
            {nextLine && (
              <div className="border-t border-slate-700 pt-2">
                <p className="text-[10px] text-teal-400 font-semibold uppercase tracking-widest mb-1">Next time, say:</p>
                <p className="text-xs text-slate-200 italic leading-relaxed">"{nextLine}"</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── ETA Call Result Card ──────────────────────────────────────────────────────
// Posted to Command Chat after every ETA call (success, no-answer, unclear).
// Extends the CallDebriefCard audio player pattern with ETA-specific details.
function EtaCallResultCard({
  cleanerName, customerName, scheduledTime, step,
  recordingUrl, transcript, resultType,
  etaTimeStr, etaStatus, cleanerStatement,
  clientNotified, clientSmsBody, createdAt,
}: {
  cleanerName: string | null;
  customerName: string | null;
  scheduledTime: string | null;
  step: string | null;
  recordingUrl: string | null;
  transcript: string | null;
  resultType: "success" | "no_answer" | "unclear" | "dispatcher_needed";
  etaTimeStr: string | null;
  etaStatus: string | null;
  cleanerStatement: string | null;
  clientNotified: boolean;
  clientSmsBody: string | null;
  createdAt: Date;
}) {
  const [expanded, setExpanded] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hasRecording = !!recordingUrl;
  const hasTranscript = !!transcript && transcript.trim().length > 5;

  const waveHeights = [3,5,8,12,16,20,14,18,22,16,10,14,20,24,18,12,16,20,14,8,12,18,22,16,10,6,10,14,18,12,8,5];

  function togglePlay(e: React.MouseEvent) {
    e.stopPropagation();
    if (!audioRef.current) return;
    if (isPlaying) { audioRef.current.pause(); setIsPlaying(false); }
    else { audioRef.current.play(); setIsPlaying(true); }
  }

  const headerStyle = resultType === "success"
    ? "bg-emerald-900/60 border-b border-emerald-700/50"
    : resultType === "no_answer"
    ? "bg-slate-800/80 border-b border-slate-700/50"
    : resultType === "dispatcher_needed"
    ? "bg-red-900/60 border-b border-red-700/50"
    : "bg-amber-900/50 border-b border-amber-700/50";

  const headerIcon = resultType === "success"
    ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
    : resultType === "no_answer"
    ? <PhoneMissed className="h-3.5 w-3.5 text-slate-400 shrink-0" />
    : resultType === "dispatcher_needed"
    ? <ShieldAlert className="h-3.5 w-3.5 text-red-400 shrink-0" />
    : <TriangleAlert className="h-3.5 w-3.5 text-amber-400 shrink-0" />;

  const headerLabel = resultType === "success" ? "ETA Confirmed"
    : resultType === "no_answer" ? "No Answer — Retry Queued"
    : resultType === "dispatcher_needed" ? "No Answer — Manual Follow-up"
    : "ETA Unclear — Manual Follow-up";

  const headerLabelColor = resultType === "success" ? "text-emerald-300"
    : resultType === "no_answer" ? "text-slate-300"
    : resultType === "dispatcher_needed" ? "text-red-300"
    : "text-amber-300";

  const etaStatusBadge = etaStatus === "late"
    ? <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">Running Late</span>
    : etaStatus === "early"
    ? <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-500/20 text-blue-300 border border-blue-500/30">Arriving Early</span>
    : etaStatus === "on_time"
    ? <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">On Time</span>
    : null;

  const callAttempt = step === "eta_call_2" ? "Attempt 2" : "Attempt 1";
  const hasExpandable = hasTranscript || !!clientSmsBody;

  return (
    <div className="flex justify-start my-1 px-1">
      <div className="w-full max-w-[520px]">
        {/* Main card */}
        <div
          className="rounded-2xl overflow-hidden bg-[#0f172a] border border-slate-700 shadow-sm hover:border-slate-600 transition-all duration-150 cursor-pointer select-none"
          onClick={() => hasExpandable && setExpanded(v => !v)}
        >
          {/* Colored header strip */}
          <div className={`flex items-center gap-2 px-3 py-2 ${headerStyle}`}>
            {headerIcon}
            <span className={`text-[10px] font-bold uppercase tracking-widest ${headerLabelColor} flex-1`}>{headerLabel}</span>
            <span className="text-[10px] text-slate-500 tabular-nums">{callAttempt}</span>
            <span className="text-[10px] text-slate-500 tabular-nums ml-1">{fmtMsgTime(createdAt)}</span>
            {hasExpandable && (
              expanded
                ? <ChevronUp className="h-3.5 w-3.5 text-slate-500 ml-1" />
                : <ChevronDown className="h-3.5 w-3.5 text-slate-500 ml-1" />
            )}
          </div>

          {/* Body */}
          <div className="px-3 pt-2.5 pb-2.5">
            {/* Row 1: Cleaner → Customer + scheduled time */}
            <div className="flex items-center gap-1.5 mb-2">
              <PhoneCall className="h-3 w-3 text-slate-500 shrink-0" />
              <span className="text-xs text-slate-300 font-medium">{cleanerName ?? "Cleaner"}</span>
              <ArrowRight className="h-3 w-3 text-slate-600 shrink-0" />
              <span className="text-xs text-slate-400">{customerName ?? "Client"}</span>
              {scheduledTime && (
                <span className="ml-auto text-[10px] text-slate-500 tabular-nums">Sched. {scheduledTime}</span>
              )}
            </div>

            {/* Row 2: ETA time + status badge (success only) */}
            {resultType === "success" && etaTimeStr && (
              <div className="flex items-center gap-2 mb-2.5 pl-0.5">
                <Clock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="text-sm font-bold text-emerald-300 tabular-nums">{etaTimeStr}</span>
                {etaStatusBadge}
              </div>
            )}

            {/* Row 3: Cleaner's statement */}
            {cleanerStatement && cleanerStatement !== "(no speech detected)" && cleanerStatement !== "(extraction error)" && (
              <div className="mb-2.5 bg-slate-800/60 rounded-lg px-2.5 py-1.5 border border-slate-700/50">
                <p className="text-[10px] text-slate-500 uppercase tracking-widest mb-0.5">Cleaner said</p>
                <p className="text-xs text-slate-300 italic leading-relaxed">"{cleanerStatement}"</p>
              </div>
            )}

            {/* Row 4: Client notification status */}
            <div className="flex items-center gap-1.5 mb-2.5">
              {clientNotified ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <span className="text-xs text-emerald-400 font-medium">Client notified via SMS</span>
                </>
              ) : (
                <>
                  <XCircle className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                  <span className="text-xs text-slate-500">No SMS sent — manual follow-up needed</span>
                </>
              )}
            </div>

            {/* Row 5: Audio player */}
            <div className="flex items-center gap-2">
              <button
                onClick={togglePlay}
                className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                  hasRecording ? "bg-teal-600 hover:bg-teal-700 text-white" : "bg-slate-700 text-slate-500 cursor-not-allowed"
                }`}
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
              </button>
              <div className="flex items-center gap-[2px] flex-1 h-7">
                {waveHeights.map((h, wi) => (
                  <div key={wi} className={`rounded-full w-[3px] ${hasRecording ? "bg-teal-600/70" : "bg-slate-700"}`} style={{ height: `${h}px` }} />
                ))}
              </div>
              <span className="text-[10px] text-slate-600 shrink-0">ETA Call</span>
            </div>
            {hasRecording && (
              <audio
                ref={audioRef}
                src={proxyRecordingUrl(recordingUrl)!}
                onEnded={() => setIsPlaying(false)}
                onPause={() => setIsPlaying(false)}
                className="hidden"
              />
            )}
          </div>
        </div>

        {/* Expandable: transcript + SMS preview */}
        {hasExpandable && expanded && (
          <div className="mt-1 rounded-xl border border-slate-700 bg-[#0f172a]/80 px-3 py-2.5 animate-in slide-in-from-top-1 duration-150 space-y-3">
            {clientSmsBody && (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-emerald-600 mb-1">📱 SMS sent to client</p>
                <p className="text-xs text-slate-300 leading-relaxed bg-slate-800/60 rounded-lg px-2.5 py-1.5 border border-slate-700/50">{clientSmsBody}</p>
              </div>
            )}
            {hasTranscript && (
              <div className={clientSmsBody ? "border-t border-slate-700 pt-3" : ""}>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1">📝 Call transcript</p>
                <p className="text-xs text-slate-400 leading-relaxed whitespace-pre-wrap">{transcript}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}



// ── MadisonSmsDraftCard ─────────────────────────────────────────────────────
// Self-contained component — fetches draft by draftId, handles approve/dismiss/retry
export function MadisonSmsDraftCard({ msg, callerName, onSelectSession, onActed, compact = false }: { msg: { id: number; body: string; metadata: string | null; mediaUrl?: string | null; createdAt: string | Date }; callerName: string; onSelectSession?: (sessionId: number, customerName: string) => void; onActed?: () => void; compact?: boolean }) {
  const [editMode, setEditMode] = useState(false);
  const [editedText, setEditedText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [justActed, setJustActed] = useState<"sent" | "dismissed" | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  const utils = trpc.useUtils();

  let meta: { draftId?: number; quickActionVersion?: number; sessionId?: number } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }

  const { data: draft, isLoading } = trpc.opsChat.getSmsDraft.useQuery(
    { draftId: meta.draftId! },
    { enabled: !!meta.draftId, refetchOnWindowFocus: false }
  );

  const approveMutation = trpc.opsChat.approveSmsDraft.useMutation({
    onSuccess: () => {
      setJustActed("sent");
      utils.opsChat.getSmsDraft.invalidate({ draftId: meta.draftId! });
      utils.opsChat.getUnresolvedMadisonCount.invalidate();
      setTimeout(() => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }), 4000);
      onActed?.();
    },
  });
  const dismissMutation = trpc.opsChat.dismissSmsDraft.useMutation({
    onSuccess: () => {
      setJustActed("dismissed");
      utils.opsChat.getSmsDraft.invalidate({ draftId: meta.draftId! });
      utils.opsChat.getUnresolvedMadisonCount.invalidate();
      setTimeout(() => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }), 4000);
      onActed?.();
    },
  });
  const retryMutation = trpc.opsChat.retrySmsDraft.useMutation({
    onSuccess: () => utils.opsChat.getSmsDraft.invalidate({ draftId: meta.draftId! }),
  });

  const MADISON_PHOTO = "/madison-avatar.jpg";
  const msgTime = typeof msg.createdAt === "string" ? msg.createdAt : new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const [showConversation, setShowConversation] = useState(false);

  // Conversation history — only fetched when the toggle is opened
  const { data: conversationMessages, isLoading: convLoading } = trpc.opsChat.getSmsDraftConversation.useQuery(
    { draftId: meta.draftId!, limit: 5 },
    { enabled: !!meta.draftId && showConversation, refetchOnWindowFocus: false, staleTime: 60_000 }
  );

  const handleApprove = async (text: string) => {
    if (!meta.draftId || isSending) return;
    setIsSending(true);
    try {
      const result = await approveMutation.mutateAsync({ draftId: meta.draftId, approvedText: text, approvedBy: callerName });
      if (!result.ok) {
        console.error("[MadisonSmsDraft] approve failed:", result.reason);
      }
    } finally {
      setIsSending(false);
      setEditMode(false);
    }
  };

  const handleDismiss = () => {
    if (!meta.draftId) return;
    dismissMutation.mutate({ draftId: meta.draftId, dismissedBy: callerName });
  };

  const handleCardClick = () => {
    if (meta.sessionId) {
      const name = draft?.senderName ?? "Customer";
      console.log("[Operations] MadisonSmsDraftCard click", { sessionId: meta.sessionId, name });
      onSelectSession?.(meta.sessionId, name);
    }
  };

  const handleExpandAndEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    setEditMode(true);
    setEditedText(draft?.generatedDraft ?? "");
    if (!isExpanded) {
      setIsExpanded(true);
      setTimeout(() => textareaRef.current?.focus(), 80);
    } else {
      setTimeout(() => textareaRef.current?.focus(), 20);
    }
  };

  // ── No draftId in metadata — render minimal fallback ──
  if (!meta.draftId) {
    return (
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px", cursor: meta.sessionId ? "pointer" : "default" }} onClick={handleCardClick}>
        <img src={MADISON_PHOTO} alt="Madison" style={{ width: 40, height: 40, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 7 }}>
            <span style={{ font: "700 28px Georgia,serif", color: "#1a1a2e" }}>Madison</span>
            <span style={{ font: "800 13px Inter,system-ui", color: "#6d5cff" }}>✦ AI</span>
            <span style={{ fontSize: 11, color: "#9ca3af" }}>{msgTime}</span>
          </div>
          <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>Draft unavailable.</div>
        </div>
      </div>
    );
  }

  // ── Compact mode render ──
  if (compact && !justActed) {
    const _status = draft?.status ?? "RECEIVED";
    const isDraftReadyC = _status === "DRAFT_READY";
    const isSentC = _status === "SENT";
    const isDismissedC = _status === "DISMISSED";
    const isProcessingC = ["RECEIVED","CLASSIFIED","INTENT_RESOLVED","CONTEXT_RESOLVED","TOOLS_RUNNING","GENERATING","SENDING"].includes(_status);
    const statusBadgeC = isSentC
      ? { label: "Sent", bg: "#eef8f2", color: "#157c5a" }
      : isDismissedC
      ? { label: "Dismissed", bg: "#f3f4f6", color: "#6b7280" }
      : (_status === "FAILED")
      ? { label: "Failed", bg: "#fef2f2", color: "#dc2626" }
      : isProcessingC
      ? { label: "Drafting…", bg: "#ede9fe", color: "#6d5cff" }
      : { label: "Awaiting approval", bg: "#eef8f2", color: "#157c5a" };
    const senderNameC = draft?.senderName ?? "Customer";
    const bodyLinesC = msg.body.split("\n");
    const quotedLineC = bodyLinesC[1] ?? bodyLinesC[0] ?? "";
    const generatedDraftC = draft?.generatedDraft ?? "";
    const leadCategoryC: string | undefined = (() => { try { return JSON.parse(msg.metadata ?? "{}").leadCategory; } catch { return undefined; } })();

    return (
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }} onClick={handleCardClick}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            width: "100%",
            background: "#fff",
            border: isDraftReadyC ? "2px solid #6d5cff" : "1px solid #ebe8fb",
            borderRadius: 20,
            boxShadow: isDraftReadyC ? "0 6px 32px rgba(109,92,255,0.18)" : "0 4px 24px rgba(30,30,60,0.08)",
            overflow: "hidden",
            opacity: isDismissedC ? 0.55 : 1,
            transition: "border 0.2s, box-shadow 0.2s",
          }}>
            {isDraftReadyC && (
              <div style={{ height: 3, background: "linear-gradient(90deg, #6d5cff, #a78bfa)", borderRadius: "20px 20px 0 0" }} />
            )}

            {/* Compact header row */}
            <div style={{ display: "grid", gridTemplateColumns: "36px 1fr auto", gap: 10, padding: "12px 14px 10px", alignItems: "center", cursor: "pointer" }}>
              <img src={MADISON_PHOTO} alt="Madison" style={{ width: 36, height: 36, borderRadius: "50%", objectFit: "cover" }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 5, marginBottom: 1 }}>
                  <span style={{ font: "700 15px Georgia,serif", color: "#1a1a2e" }}>Madison</span>
                  <span style={{ font: "800 10px Inter,system-ui", color: "#6d5cff" }}>✶ AI</span>
                  <span style={{ fontSize: 11, color: "#9ca3af" }}>{msgTime}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, overflow: "hidden" }}>
                  <span style={{ fontWeight: 800, color: "#697089", whiteSpace: "nowrap" as const, flexShrink: 0 }}>{senderNameC}</span>
                  <span style={{ color: "#9ca3af", flexShrink: 0 }}>·</span>
                  <span style={{ color: "#3c4153", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const }}>&ldquo;{quotedLineC || "…"}&rdquo;</span>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                {leadCategoryC === "lead" && (
                  <div style={{ background: "#fff3e0", color: "#c2410c", padding: "3px 8px", borderRadius: 999, fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" as const }}>🔥 Lead</div>
                )}
                {leadCategoryC === "regular" && (
                  <div style={{ background: "#ede9fe", color: "#6d5cff", padding: "3px 8px", borderRadius: 999, fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" as const }}>✦ Madison</div>
                )}
                <div style={{ background: statusBadgeC.bg, color: statusBadgeC.color, padding: "4px 9px", borderRadius: 999, fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" as const }}>{
                  statusBadgeC.label}
                </div>
              </div>
            </div>

            {/* Draft preview row */}
            {(isDraftReadyC || isProcessingC) && (
              <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 8, alignItems: "center", margin: "0 14px 10px", padding: "9px 11px", borderRadius: 12, background: "#faf9ff", border: "1px solid #ece8ff" }}>
                <div style={{ width: 26, height: 26, borderRadius: 8, background: "#f3f0ff", display: "grid", placeItems: "center", color: "#6d5cff", fontSize: 13, flexShrink: 0 }}>&#128172;</div>
                {isProcessingC ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: "#9ca3af", overflow: "hidden" }}>
                    <Loader2 className="w-3 h-3 animate-spin" style={{ color: "#6d5cff", flexShrink: 0 }} />
                    <span style={{ fontStyle: "italic" }}>Drafting…</span>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: "#42475a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const }}>{generatedDraftC}</div>
                )}
                <button
                  onClick={e => { e.stopPropagation(); setIsExpanded(v => !v); }}
                  style={{ border: 0, background: "transparent", color: "#6d5cff", fontWeight: 800, fontSize: 12, cursor: "pointer", whiteSpace: "nowrap" as const, padding: "0 2px", flexShrink: 0 }}
                >
                  {isExpanded ? "Close ↑" : "Open ↓"}
                </button>
              </div>
            )}

            {/* Compact action buttons */}
            {isDraftReadyC && !isExpanded && (
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", padding: "0 14px 12px", flexWrap: "wrap" as const }}>
                <button
                  onClick={e => handleExpandAndEdit(e)}
                  style={{ padding: "7px 12px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 12 }}
                >
                  Edit
                </button>
                <button
                  onClick={e => { e.stopPropagation(); handleApprove(generatedDraftC); }}
                  disabled={isSending}
                  style={{ padding: "7px 12px", borderRadius: 10, fontWeight: 700, border: "none", background: "linear-gradient(135deg,#5d49f3,#7d66ff)", color: "#fff", cursor: isSending ? "wait" : "pointer", opacity: isSending ? 0.7 : 1, display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}
                >
                  {isSending ? <Loader2 className="w-3 h-3 animate-spin" /> : "✓"} Looks good
                </button>
                <button
                  onClick={e => { e.stopPropagation(); handleDismiss(); }}
                  style={{ padding: "7px 12px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 12, color: "#6b7280" }}
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Expanded full content */}
            {isExpanded && (
              <div style={{ borderTop: "1px solid #ebe8fb", padding: "0 16px 16px" }}>
                <div style={{ border: "1px solid #ebe8fb", borderRadius: 14, padding: 14, background: "#fbfbff", marginTop: 12 }}>
                  <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: 8, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span>{draft?.senderName ? `Latest message from ${draft.senderName}` : "Latest customer message"}</span>
                    {draft?.fromPhone && (() => { const d = draft.fromPhone.replace(/\D/g, ""); const fmt = d.length === 11 && d[0] === "1" ? `(${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}` : draft.fromPhone; return <span style={{ fontWeight: 600, color: "#6d5cff", fontSize: 10 }}>{fmt}</span>; })()}
                  </div>
                  <div style={{ display: "flex" }}>
                    <div style={{ display: "inline-block", padding: "10px 13px", borderRadius: 14, fontSize: 13, lineHeight: 1.5, maxWidth: "85%", background: "#ece7ff", color: "#222" }}>
                      {quotedLineC}
                    </div>
                  </div>

                  {isDraftReadyC && (
                    <div style={{ marginTop: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                        <strong style={{ color: "#6d5cff", fontSize: 12 }}>I’ll send this</strong>
                        <a href="#" onClick={e => { e.preventDefault(); setShowConversation(v => !v); }} style={{ color: "#6d5cff", fontWeight: 700, cursor: "pointer", textDecoration: "none", fontSize: 13 }}>
                          {showConversation ? "Hide conversation ↑" : "View conversation →"}
                        </a>
                      </div>
                      {editMode ? (
                        <textarea
                          ref={textareaRef}
                          value={editedText}
                          onChange={e => setEditedText(e.target.value)}
                          style={{ width: "100%", border: "1px solid #ddd6ff", borderRadius: 16, padding: 16, font: "13px/1.5 Inter,system-ui", resize: "vertical" as const, outline: "none", minHeight: 160, color: "#111827", background: "#fff" }}
                          autoFocus
                        />
                      ) : (
                        <textarea
                          ref={textareaRef}
                          value={generatedDraftC}
                          readOnly
                          style={{ width: "100%", border: "1px solid #ddd6ff", borderRadius: 16, padding: 16, font: "13px/1.5 Inter,system-ui", resize: "none" as const, outline: "none", minHeight: 160, color: "#111827", background: "#fff", cursor: "default" }}
                        />
                      )}

                      {showConversation && (
                        <div style={{ marginTop: 14, borderTop: "1px solid #ece8fb", paddingTop: 14 }}>
                          <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: 10 }}>Last 5 messages</div>
                          {convLoading ? (
                            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "#9ca3af" }}><Loader2 className="w-3 h-3 animate-spin" /><span>Loading…</span></div>
                          ) : !conversationMessages || conversationMessages.length === 0 ? (
                            <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>No conversation history found.</div>
                          ) : (
                            conversationMessages.map((m, i) => {
                              const isCustomer = m.role === "user";
                              const timeStr = m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
                              return (
                                <div key={i} style={{ marginBottom: 8, display: "flex", flexDirection: "column" as const, alignItems: isCustomer ? "flex-start" : "flex-end" }}>
                                  <div style={{ fontSize: 10, color: "#9ca3af", marginBottom: 3 }}>{isCustomer ? (draft?.senderName ?? "Customer") : (m.senderName ?? "Madison")}{timeStr ? ` · ${timeStr}` : ""}</div>
                                  <div style={{ display: "inline-block", padding: "8px 12px", borderRadius: 12, fontSize: 13, lineHeight: 1.45, maxWidth: "80%", background: isCustomer ? "#ece7ff" : "#f0f0f0", color: "#222", wordBreak: "break-word", overflowWrap: "break-word" }}>{m.content}</div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Expanded footer */}
                <div style={{ display: "flex", alignItems: "center", marginTop: 12 }}>
                  <button onClick={e => { e.stopPropagation(); setIsExpanded(false); setEditMode(false); }} style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13, color: "#6b7280" }}>Close ↑</button>
                  <div style={{ display: "flex", gap: 12, marginLeft: "auto" }}>
                    {isDraftReadyC && !editMode && (
                      <>
                        <button onClick={e => handleExpandAndEdit(e)} style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13 }}>Edit</button>
                        <button onClick={e => { e.stopPropagation(); handleApprove(generatedDraftC); }} disabled={isSending} style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none", background: "linear-gradient(135deg,#5d49f3,#7d66ff)", color: "#fff", cursor: isSending ? "wait" : "pointer", opacity: isSending ? 0.7 : 1, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                          {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : "✓"} Looks good
                        </button>
                      </>
                    )}
                    {isDraftReadyC && editMode && (
                      <>
                        <button onClick={e => { e.stopPropagation(); setEditMode(false); setEditedText(generatedDraftC); }} style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13 }}>Cancel</button>
                        <button onClick={e => { e.stopPropagation(); handleApprove(editedText); }} disabled={isSending || !editedText.trim()} style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none", background: "linear-gradient(135deg,#5d49f3,#7d66ff)", color: "#fff", cursor: isSending ? "wait" : "pointer", opacity: (isSending || !editedText.trim()) ? 0.7 : 1, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                          {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : "✓"} Send Edited
                        </button>
                      </>
                    )}
                    {isDraftReadyC && !editMode && (
                      <button onClick={e => { e.stopPropagation(); handleDismiss(); }} style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13, color: "#6b7280" }}>Dismiss</button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

    const status = draft?.status ?? "RECEIVED";
  const isSent = status === "SENT";
  const isDismissed = status === "DISMISSED";
  const isFailed = status === "FAILED";
  const isDraftReady = status === "DRAFT_READY";
  const isProcessing = ["RECEIVED", "CLASSIFIED", "INTENT_RESOLVED", "CONTEXT_RESOLVED", "TOOLS_RUNNING", "GENERATING", "SENDING"].includes(status);

  // Parse card body for sender info
  const bodyLines = msg.body.split("\n");
  const senderLine = bodyLines[0] ?? "";
  const quotedLine = bodyLines[1] ?? "";
  const observations = draft?.observations ? (() => { try { return JSON.parse(draft.observations as string) as string[]; } catch { return []; } })() : [];
  const generatedDraft = draft?.generatedDraft ?? "";

  // Status badge for header
  const statusBadge = isSent
    ? { label: "Sent", bg: "#eef8f2", color: "#157c5a" }
    : isDismissed
    ? { label: "Dismissed", bg: "#f3f4f6", color: "#6b7280" }
    : isFailed
    ? { label: "Failed", bg: "#fef2f2", color: "#dc2626" }
    : isProcessing
    ? { label: "Drafting…", bg: "#ede9fe", color: "#6d5cff" }
    : { label: "Awaiting approval", bg: "#eef8f2", color: "#157c5a" };

  // ── Confirmation flash before card disappears ──
  if (justActed) {
    return (
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            width: "100%",
            background: justActed === "sent" ? "#f0fdf4" : "#fafafa",
            border: `1px solid ${justActed === "sent" ? "#bbf7d0" : "#e5e7eb"}`,
            borderRadius: 20,
            padding: "18px 20px",
            display: "flex",
            alignItems: "center",
            gap: 12,
            transition: "all 0.3s",
          }}>
            <span style={{ fontSize: 22 }}>{justActed === "sent" ? "✅" : "✕"}</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, color: justActed === "sent" ? "#15803d" : "#6b7280" }}>
                {justActed === "sent" ? "Sent — Madison is handling it" : "Draft dismissed"}
              </div>
              <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 2 }}>This card will clear in a moment…</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }} onClick={handleCardClick}>
      {/* Outer wrapper — no card chrome here, just the chat row */}
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* V6 card */}
        <div style={{
          width: "100%",
          background: "#fff",
          border: isDraftReady ? "2px solid #6d5cff" : "1px solid #ebe8fb",
          borderRadius: 20,
          boxShadow: isDraftReady ? "0 6px 32px rgba(109,92,255,0.18)" : "0 4px 24px rgba(30,30,60,0.08)",
          overflow: "hidden",
          opacity: isDismissed ? 0.55 : 1,
          transition: "border 0.2s, box-shadow 0.2s, opacity 0.2s",
        }}>
          {/* ── Unanswered alarm banner — shown when cron escalated this card ── */}
          {meta.unansweredSince && (() => {
            const mins = meta.unansweredMinutes ?? Math.round((Date.now() - meta.unansweredSince!) / 60000);
            const isRed = mins >= 60;
            const label = mins >= 60 ? `${Math.floor(mins / 60)}H ${mins % 60}M` : `${mins}M`;
            return (
              <div style={{
                display: "flex", alignItems: "center", gap: 6,
                padding: "7px 16px",
                background: isRed ? "#fef2f2" : "#fffbeb",
                borderBottom: `1px solid ${isRed ? "#fecaca" : "#fde68a"}`,
              }}>
                <span style={{ fontSize: 14 }}>🚨</span>
                <span style={{
                  font: "800 11px Inter,system-ui",
                  color: isRed ? "#dc2626" : "#d97706",
                  letterSpacing: "0.08em",
                  textTransform: "uppercase" as const,
                }}>UNANSWERED · {label}</span>
              </div>
            );
          })()}
          {/* Top accent bar — only when awaiting approval */}
          {isDraftReady && (
            <div style={{ height: 3, background: "linear-gradient(90deg, #6d5cff, #a78bfa)", borderRadius: "20px 20px 0 0" }} />
          )}

          {/* ── Header ── */}
          <div style={{ display: "flex", gap: 12, padding: "16px 18px" }}>
            {/* Avatar */}
            <img
              src={MADISON_PHOTO}
              alt="Madison"
              style={{ width: 40, height: 40, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
            />
            <div style={{ flex: 1 }}>
              {/* Name + time */}
              <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 2 }}>
                <span style={{ font: "700 18px Georgia,serif", color: "#1a1a2e", lineHeight: 1 }}>Madison</span>
                <span style={{ font: "800 11px Inter,system-ui", color: "#6d5cff" }}>✶ AI</span>
                {meta.isCleaner === true ? (
                  <span style={{ font: "700 10px Inter,system-ui", color: "#15803d", background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 999, padding: "2px 7px", letterSpacing: "0.04em" }}>🚧 Team</span>
                ) : meta.leadCategory === "lead" ? (
                  <span style={{ font: "700 10px Inter,system-ui", color: "#c2410c", background: "#fff3e0", border: "1px solid #fed7aa", borderRadius: 999, padding: "2px 7px", letterSpacing: "0.04em" }}>🔥 Lead</span>
                ) : meta.leadCategory === "regular" ? (
                  <span style={{ font: "700 10px Inter,system-ui", color: "#6d5cff", background: "#ede9fe", border: "1px solid #ddd6fe", borderRadius: 999, padding: "2px 7px", letterSpacing: "0.04em" }}>✦ Madison</span>
                ) : null}
                <span style={{ fontSize: 11, color: "#9ca3af", marginLeft: 2 }}>{msgTime}</span>
              </div>
              {/* Copy — human summary */}
              {isLoading || isProcessing ? (
                <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6, fontSize: 14, color: "#9ca3af", lineHeight: 1.45 }}>
                  <Loader2 className="w-4 h-4 animate-spin" style={{ color: "#6d5cff" }} />
                  <span style={{ fontStyle: "italic" }}>Drafting a reply…</span>
                </div>
              ) : (
                <div style={{ marginTop: 4, fontSize: 14, lineHeight: 1.45, color: "#222" }}>
                  <p style={{ margin: "0.2em 0" }}>I can take this one.</p>
                  <p style={{ margin: "0.2em 0" }}>
                    {(draft as any)?.intentSummary ?? (observations.length > 0 ? observations[0] : "I drafted a reply for you.")}
                  </p>
                </div>
              )}
            </div>
            {/* Status pill */}
            <div style={{
              marginLeft: "auto",
              background: statusBadge.bg,
              color: statusBadge.color,
              padding: "5px 10px",
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              height: "max-content",
              whiteSpace: "nowrap" as const,
              flexShrink: 0,
            }}>
              {statusBadge.label}
            </div>
          </div>

          {/* ── Main body ── */}
          <div style={{ padding: "0 16px 16px" }}>
            <div style={{ border: "1px solid #ebe8fb", borderRadius: 14, padding: 14, background: "#fbfbff" }}>

              {/* Latest customer message */}
              <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: 8, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span>{draft?.senderName ? `Latest message from ${draft.senderName}` : "Latest customer message"}</span>
                {draft?.fromPhone && (() => { const d = draft.fromPhone.replace(/\D/g, ""); const fmt = d.length === 11 && d[0] === "1" ? `(${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}` : draft.fromPhone; return <span style={{ fontWeight: 600, color: "#6d5cff", fontSize: 10 }}>{fmt}</span>; })()}
              </div>
              <div style={{ display: "flex" }}>
                <div style={{
                  display: "inline-block",
                  padding: "10px 13px",
                  borderRadius: 14,
                  fontSize: 13,
                  lineHeight: 1.5,
                  maxWidth: "85%",
                  background: "#ece7ff",
                  color: "#222",
                }}>
                  {quotedLine || senderLine}
                </div>
              </div>

              {/* View conversation link when still processing */}
              {isProcessing && (
                <div style={{ marginTop: 10 }}>
                  <a
                    href="#"
                    onClick={e => { e.preventDefault(); setShowConversation(v => !v); }}
                    style={{ color: "#6d5cff", fontWeight: 700, cursor: "pointer", textDecoration: "none", fontSize: 13 }}
                  >
                    {showConversation ? "Hide conversation ↑" : "View conversation →"}
                  </a>
                  {showConversation && (
                    <div style={{ marginTop: 10, borderTop: "1px solid #ece8fb", paddingTop: 10 }}>
                      <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: 10 }}>Last 5 messages</div>
                      {convLoading ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "#9ca3af" }}>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Loading…</span>
                        </div>
                      ) : !conversationMessages || conversationMessages.length === 0 ? (
                        <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>No conversation history found.</div>
                      ) : (
                        conversationMessages.map((m, i) => {
                          const isCustomer = m.role === "user";
                          const timeStr = m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
                          return (
                            <div key={i} style={{ marginBottom: 8, display: "flex", flexDirection: "column" as const, alignItems: isCustomer ? "flex-start" : "flex-end" }}>
                              <div style={{ fontSize: 10, color: "#9ca3af", marginBottom: 3, paddingLeft: isCustomer ? 2 : 0, paddingRight: isCustomer ? 0 : 2 }}>
                                {isCustomer ? (draft?.senderName ?? "Customer") : (m.senderName ?? "Madison")}{timeStr ? ` · ${timeStr}` : ""}
                              </div>
                              <div style={{ display: "inline-block", padding: "8px 12px", borderRadius: 12, fontSize: 13, lineHeight: 1.45, maxWidth: "80%", background: isCustomer ? "#ece7ff" : "#f0f0f0", color: "#222", wordBreak: "break-word", overflowWrap: "break-word" }}>
                                {m.content}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Reply section */}
              {(isDraftReady || isSent || isDismissed || isFailed) && (
                <div style={{ marginTop: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <strong style={{ color: "#6d5cff", fontSize: 12 }}>
                      {isSent ? "Sent reply" : isDismissed ? "Draft dismissed" : isFailed ? "Draft failed" : "I'll send this"}
                    </strong>
                    {/* View conversation toggle — always shown */}
                    <a
                      href="#"
                      onClick={e => { e.preventDefault(); setShowConversation(v => !v); }}
                      style={{ color: "#6d5cff", fontWeight: 700, cursor: "pointer", textDecoration: "none", fontSize: 13 }}
                    >
                      {showConversation ? "Hide conversation ↑" : "View conversation →"}
                    </a>
                  </div>

                  {/* Textarea / draft display */}
                  {isDraftReady && (
                    editMode ? (
                      <textarea
                        value={editedText}
                        onChange={e => setEditedText(e.target.value)}
                        style={{
                          width: "100%",
                          border: "1px solid #ddd6ff",
                          borderRadius: 16,
                          padding: 16,
                          font: "13px/1.5 Inter,system-ui",
                          resize: "vertical" as const,
                          outline: "none",
                          minHeight: 200,
                          color: "#111827",
                          background: "#fff",
                        }}
                        autoFocus
                      />
                    ) : (
                      <textarea
                        value={generatedDraft}
                        readOnly
                        style={{
                          width: "100%",
                          border: "1px solid #ddd6ff",
                          borderRadius: 16,
                          padding: 16,
                          font: "13px/1.5 Inter,system-ui",
                          resize: "none" as const,
                          outline: "none",
                          minHeight: 200,
                          color: "#111827",
                          background: "#fff",
                          cursor: "default",
                        }}
                      />
                    )
                  )}

                  {/* Sent state — show approved text */}
                  {isSent && (
                    <div style={{
                      width: "100%",
                      border: "1px solid #bbf7d0",
                      borderRadius: 16,
                      padding: 16,
                      font: "13px/1.5 Inter,system-ui",
                      color: "#111827",
                      background: "#f0fdf4",
                    }}>
                      {draft?.approvedText ?? generatedDraft}
                    </div>
                  )}

                  {/* Failed state */}
                  {isFailed && (
                    <div style={{ fontSize: 14, color: "#ef4444", padding: "8px 0" }}>Pipeline failed: {draft?.errorCode ?? "unknown"}</div>
                  )}

                  {/* Conversation history (collapsible) */}
                  {showConversation && (
                    <div style={{ marginTop: 14, borderTop: "1px solid #ece8fb", paddingTop: 14 }}>
                      <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: 10 }}>Last 5 messages</div>
                      {convLoading ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "#9ca3af" }}>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Loading…</span>
                        </div>
                      ) : !conversationMessages || conversationMessages.length === 0 ? (
                        <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>No conversation history found.</div>
                      ) : (
                        conversationMessages.map((m, i) => {
                          const isCustomer = m.role === "user";
                          const timeStr = m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
                          return (
                            <div key={i} style={{ marginBottom: 8, display: "flex", flexDirection: "column" as const, alignItems: isCustomer ? "flex-start" : "flex-end" }}>
                              <div style={{ fontSize: 10, color: "#9ca3af", marginBottom: 3, paddingLeft: isCustomer ? 2 : 0, paddingRight: isCustomer ? 0 : 2 }}>
                                {isCustomer ? (draft?.senderName ?? "Customer") : (m.senderName ?? "Madison")}{timeStr ? ` · ${timeStr}` : ""}
                              </div>
                              <div style={{
                                display: "inline-block",
                                padding: "8px 12px",
                                borderRadius: 12,
                                fontSize: 13,
                                lineHeight: 1.45,
                                maxWidth: "80%",
                                background: isCustomer ? "#ece7ff" : "#f0f0f0",
                                color: "#222",
                              }}>
                                {m.content}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* ── Footer ── */}
            <div style={{ display: "flex", alignItems: "center", marginTop: 12 }}>
              <div style={{ color: "#757b90", fontSize: 12 }}>
                {isSent
                  ? `Sent by ${draft?.approvedBy ?? "agent"}${draft?.approvedText && draft.approvedText !== generatedDraft ? " (edited)" : ""}`
                  : isDismissed
                  ? "No reply sent."
                  : isFailed
                  ? ""
                  : "Madison won't send anything until you approve it."}
              </div>
              <div style={{ display: "flex", gap: 12, marginLeft: "auto" }}>
                {isDraftReady && !editMode && (
                  <>
                    <button
                      onClick={() => { setEditMode(true); setEditedText(generatedDraft); }}
                      style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13 }}
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => handleApprove(generatedDraft)}
                      disabled={isSending}
                      style={{
                        padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none",
                        background: "linear-gradient(135deg,#5d49f3,#7d66ff)",
                        color: "#fff", cursor: isSending ? "wait" : "pointer",
                        opacity: isSending ? 0.7 : 1,
                        display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13,
                      }}
                    >
                      {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : "✓"} Looks good
                    </button>
                  </>
                )}
                {isDraftReady && editMode && (
                  <>
                    <button
                      onClick={() => { setEditMode(false); setEditedText(generatedDraft); }}
                      style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13 }}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleApprove(editedText)}
                      disabled={isSending || !editedText.trim()}
                      style={{
                        padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none",
                        background: "linear-gradient(135deg,#5d49f3,#7d66ff)",
                        color: "#fff", cursor: isSending ? "wait" : "pointer",
                        opacity: (isSending || !editedText.trim()) ? 0.7 : 1,
                        display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13,
                      }}
                    >
                      {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : "✓"} Send Edited
                    </button>
                  </>
                )}
                {isDraftReady && !editMode && (
                  <button
                    onClick={handleDismiss}
                    style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13, color: "#6b7280" }}
                  >
                    Dismiss
                  </button>
                )}
                {isFailed && (
                  <button
                    onClick={() => meta.draftId && retryMutation.mutate({ draftId: meta.draftId })}
                    style={{
                      padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none",
                      background: "linear-gradient(135deg,#5d49f3,#7d66ff)",
                      color: "#fff", cursor: "pointer", fontSize: 13,
                    }}
                  >
                    ↺ Retry
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MadisonEmailDraftCard ──────────────────────────────────────────────────
// Exact clone of MadisonSmsDraftCard — same behavior, same flow.
// Differences: blue accent, mail icon label, uses approveEmailDraft/dismissEmailDraft.
export function MadisonEmailDraftCard({ msg, callerName, onActed }: { msg: { id: number; body: string; metadata: string | null; mediaUrl?: string | null; createdAt: string | Date }; callerName: string; onActed?: () => void }) {
  const [editMode, setEditMode] = useState(false);
  const [editedText, setEditedText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [justActed, setJustActed] = useState<"sent" | "dismissed" | null>(null);

  const utils = trpc.useUtils();

  let meta: { draftId?: number; quickActionVersion?: number } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }

  const { data: draft, isLoading } = trpc.opsChat.getEmailDraft.useQuery(
    { draftId: meta.draftId! },
    { enabled: !!meta.draftId, refetchOnWindowFocus: false }
  );

  const approveMutation = trpc.opsChat.approveEmailDraft.useMutation({
    onSuccess: () => {
      setJustActed("sent");
      utils.opsChat.getEmailDraft.invalidate({ draftId: meta.draftId! });
      utils.opsChat.getUnresolvedMadisonCount.invalidate();
      setTimeout(() => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }), 4000);
      onActed?.();
    },
  });
  const dismissMutation = trpc.opsChat.dismissEmailDraft.useMutation({
    onSuccess: () => {
      setJustActed("dismissed");
      utils.opsChat.getEmailDraft.invalidate({ draftId: meta.draftId! });
      utils.opsChat.getUnresolvedMadisonCount.invalidate();
      setTimeout(() => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }), 4000);
      onActed?.();
    },
  });

  const MADISON_PHOTO = "/madison-avatar.jpg";
  const msgTime = typeof msg.createdAt === "string" ? msg.createdAt : new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const [showConversation, setShowConversation] = useState(false);
  const threadId = (draft as any)?.threadId as string | undefined;
  const { data: threadData, isLoading: threadLoading } = trpc.gmail.getThread.useQuery(
    { threadId: threadId! },
    { enabled: showConversation && !!threadId, staleTime: 60_000, refetchOnWindowFocus: false }
  );
  const handleApprove = async (text: string) => {
    if (!meta.draftId || isSending) return;
    setIsSending(true);
    try {
      const result = await approveMutation.mutateAsync({ draftId: meta.draftId, approvedText: text, approvedBy: callerName });
      if (!result.ok) console.error("[MadisonEmailDraft] approve failed:", result.reason);
    } finally {
      setIsSending(false);
      setEditMode(false);
    }
  };

  const handleDismiss = () => {
    if (!meta.draftId) return;
    dismissMutation.mutate({ draftId: meta.draftId, dismissedBy: callerName });
  };

  if (!meta.draftId) {
    return (
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }}>
        <img src={MADISON_PHOTO} alt="Madison" style={{ width: 40, height: 40, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 7 }}>
            <span style={{ font: "700 28px Georgia,serif", color: "#1a1a2e" }}>Madison</span>
            <span style={{ font: "800 13px Inter,system-ui", color: "#2563eb" }}>✦ AI</span>
            <span style={{ fontSize: 11, color: "#9ca3af" }}>{msgTime}</span>
          </div>
          <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>Email draft unavailable.</div>
        </div>
      </div>
    );
  }

  const status = draft?.status ?? "RECEIVED";
  const isSent = status === "SENT";
  const isDismissed = status === "DISMISSED";
  const isFailed = status === "FAILED";
  const isDraftReady = status === "DRAFT_READY";
  const isProcessing = ["RECEIVED", "CLASSIFIED", "INTENT_RESOLVED", "CONTEXT_RESOLVED", "TOOLS_RUNNING", "GENERATING", "SENDING"].includes(status);

  const bodyLines = msg.body.split("\n");
  const senderLine = bodyLines[0] ?? "";
  const quotedLine = bodyLines[1] ?? "";
  const observations = draft?.observations ? (() => { try { return JSON.parse(draft.observations as string) as string[]; } catch { return []; } })() : [];
  const generatedDraft = draft?.generatedDraft ?? "";

  const statusBadge = isSent
    ? { label: "Sent", bg: "#eff6ff", color: "#1d4ed8" }
    : isDismissed
    ? { label: "Dismissed", bg: "#f3f4f6", color: "#6b7280" }
    : isFailed
    ? { label: "Failed", bg: "#fef2f2", color: "#dc2626" }
    : isProcessing
    ? { label: "Drafting…", bg: "#dbeafe", color: "#2563eb" }
    : { label: "Awaiting approval", bg: "#eff6ff", color: "#1d4ed8" };

  // Confirmation flash before card disappears
  if (justActed) {
    return (
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            width: "100%",
            background: justActed === "sent" ? "#eff6ff" : "#fafafa",
            border: `1px solid ${justActed === "sent" ? "#bfdbfe" : "#e5e7eb"}`,
            borderRadius: 20,
            padding: "18px 20px",
            display: "flex",
            alignItems: "center",
            gap: 12,
            transition: "all 0.3s",
          }}>
            <span style={{ fontSize: 22 }}>{justActed === "sent" ? "✅" : "✕"}</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, color: justActed === "sent" ? "#1d4ed8" : "#6b7280" }}>
                {justActed === "sent" ? "Email sent — Madison is handling it" : "Draft dismissed"}
              </div>
              <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 2 }}>This card will clear in a moment…</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          width: "100%",
          background: "#fff",
          border: isDraftReady ? "2px solid #6d5cff" : "1px solid #bfdbfe",
          borderRadius: 20,
          boxShadow: isDraftReady ? "0 6px 32px rgba(109,92,255,0.18)" : "0 4px 24px rgba(30,60,120,0.08)",
          overflow: "hidden",
          opacity: isDismissed ? 0.55 : 1,
          transition: "border 0.2s, box-shadow 0.2s, opacity 0.2s",
        }}>
          {/* Top accent bar — only when awaiting approval */}
          {isDraftReady && (
            <div style={{ height: 3, background: "linear-gradient(90deg, #6d5cff, #a78bfa)", borderRadius: "20px 20px 0 0" }} />
          )}

          {/* Header */}
          <div style={{ display: "flex", gap: 12, padding: "16px 18px" }}>
            <img src={MADISON_PHOTO} alt="Madison" style={{ width: 40, height: 40, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 2 }}>
                <span style={{ font: "700 18px Georgia,serif", color: "#1a1a2e", lineHeight: 1 }}>Madison</span>
                <span style={{ font: "800 11px Inter,system-ui", color: "#2563eb" }}>✶ AI</span>
                <span style={{ fontSize: 11, color: "#9ca3af", marginLeft: 2 }}>{msgTime}</span>
                {/* Email badge */}
                <span style={{ fontSize: 10, background: "#dbeafe", color: "#1d4ed8", borderRadius: 6, padding: "2px 7px", fontWeight: 700, marginLeft: 4 }}>✉ Email</span>
              </div>
              {isLoading || isProcessing ? (
                <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6, fontSize: 14, color: "#9ca3af", lineHeight: 1.45 }}>
                  <Loader2 className="w-4 h-4 animate-spin" style={{ color: "#2563eb" }} />
                  <span style={{ fontStyle: "italic" }}>Drafting an email reply…</span>
                </div>
              ) : (
                <div style={{ marginTop: 4, fontSize: 14, lineHeight: 1.45, color: "#222" }}>
                  <p style={{ margin: "0.2em 0" }}>I can take this one.</p>
                  <p style={{ margin: "0.2em 0" }}>
                    {(draft as any)?.intentSummary ?? (observations.length > 0 ? observations[0] : "I drafted an email reply for you.")}
                  </p>
                </div>
              )}
            </div>
            <div style={{
              marginLeft: "auto",
              background: statusBadge.bg,
              color: statusBadge.color,
              padding: "5px 10px",
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              height: "max-content",
              whiteSpace: "nowrap" as const,
              flexShrink: 0,
            }}>
              {statusBadge.label}
            </div>
          </div>

          {/* Main body */}
          <div style={{ padding: "0 16px 16px" }}>
            <div style={{ border: "1px solid #bfdbfe", borderRadius: 14, padding: 14, background: "#f8fbff" }}>

              {/* Subject line */}
              {draft?.subject && (
                <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 8, fontWeight: 600 }}>Subject: {draft.subject}</div>
              )}

              {/* Sender info */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <div>
                  {draft?.senderName && <div style={{ fontWeight: 700, fontSize: 13, color: "#111827", lineHeight: 1.3 }}>{draft.senderName}</div>}
                  {draft?.fromEmail && <div style={{ fontSize: 11, color: "#2563eb", fontWeight: 600 }}>{draft.fromEmail}</div>}
                  {!draft?.senderName && !draft?.fromEmail && <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em" }}>Latest customer email</div>}
                </div>
                {draft?.threadId && (
                  <a
                    href={`https://mail.google.com/mail/u/0/#inbox/${(draft as any).threadId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: 11, color: "#2563eb", fontWeight: 700, textDecoration: "none", whiteSpace: "nowrap" as const, flexShrink: 0 }}
                  >
                    Open in Gmail ↗
                  </a>
                )}
              </div>
              <div style={{ display: "flex" }}>
                <div style={{
                  display: "inline-block",
                  padding: "10px 13px",
                  borderRadius: 14,
                  fontSize: 13,
                  lineHeight: 1.5,
                  maxWidth: "85%",
                  background: "#dbeafe",
                  color: "#222",
                }}>
                  {quotedLine || senderLine}
                </div>
              </div>

              {/* Reply section */}
              {(isDraftReady || isSent || isDismissed || isFailed) && (
                <div style={{ marginTop: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <strong style={{ color: "#2563eb", fontSize: 12 }}>
                      {isSent ? "Sent reply" : isDismissed ? "Draft dismissed" : isFailed ? "Draft failed" : "I'll send this"}
                    </strong>
                    {draft?.threadId && (
                      <button
                        onClick={() => setShowConversation(v => !v)}
                        style={{ color: "#2563eb", fontWeight: 700, background: "none", border: "none", cursor: "pointer", fontSize: 13, padding: 0 }}
                      >
                        {showConversation ? "Hide thread ↑" : "View thread ↓"}
                      </button>
                    )}
                  </div>

                  {isDraftReady && (
                    editMode ? (
                      <textarea
                        value={editedText}
                        onChange={e => setEditedText(e.target.value)}
                        style={{
                          width: "100%",
                          border: "1px solid #bfdbfe",
                          borderRadius: 16,
                          padding: 16,
                          font: "13px/1.5 Inter,system-ui",
                          resize: "vertical" as const,
                          outline: "none",
                          minHeight: 200,
                          color: "#111827",
                          background: "#fff",
                        }}
                        autoFocus
                      />
                    ) : (
                      <textarea
                        value={generatedDraft}
                        readOnly
                        style={{
                          width: "100%",
                          border: "1px solid #bfdbfe",
                          borderRadius: 16,
                          padding: 16,
                          font: "13px/1.5 Inter,system-ui",
                          resize: "none" as const,
                          outline: "none",
                          minHeight: 200,
                          color: "#111827",
                          background: "#fff",
                          cursor: "default",
                        }}
                      />
                    )
                  )}

                  {isSent && (
                    <div style={{
                      width: "100%",
                      border: "1px solid #bfdbfe",
                      borderRadius: 16,
                      padding: 16,
                      font: "13px/1.5 Inter,system-ui",
                      color: "#111827",
                      background: "#eff6ff",
                    }}>
                      {draft?.approvedText ?? generatedDraft}
                    </div>
                  )}

                                    {isFailed && (
                    <div style={{ fontSize: 14, color: "#ef4444", padding: "8px 0" }}>Pipeline failed: {draft?.errorCode ?? "unknown"}</div>
                  )}
                  {/* Inline thread */}
                  {showConversation && (
                    <div style={{ marginTop: 14, borderTop: "1px solid #bfdbfe", paddingTop: 14 }}>
                      <div style={{ fontSize: 10, color: "#8a90a3", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: 10 }}>Email thread</div>
                      {threadLoading && <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>Loading thread…</div>}
                      {!threadLoading && threadData?.messages && threadData.messages.map((m: any, i: number) => {
                        const isUs = threadData.inboxEmail && m.fromEmail === threadData.inboxEmail;
                        return (
                          <div key={m.id ?? i} style={{ marginBottom: 10, padding: "10px 12px", borderRadius: 12, background: isUs ? "#eff6ff" : "#f9fafb", border: `1px solid ${isUs ? "#bfdbfe" : "#e5e7eb"}` }}>
                            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                              <span style={{ fontWeight: 700, fontSize: 12, color: isUs ? "#1d4ed8" : "#111827" }}>{isUs ? "Maids in Black" : (m.from || m.fromEmail || "Unknown")}</span>
                              <span style={{ fontSize: 11, color: "#9ca3af" }}>{m.date ? new Date(m.date).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}</span>
                            </div>
                            <div style={{ fontSize: 13, color: "#374151", lineHeight: 1.5, whiteSpace: "pre-wrap" as const }}>{m.bodyText || m.snippet || ""}</div>
                          </div>
                        );
                      })}
                      {!threadLoading && (!threadData?.messages || threadData.messages.length === 0) && (
                        <div style={{ fontSize: 13, color: "#9ca3af", fontStyle: "italic" }}>No messages found.</div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{ display: "flex", alignItems: "center", marginTop: 12 }}>
              <div style={{ color: "#757b90", fontSize: 12 }}>
                {isSent
                  ? `Sent by ${draft?.approvedBy ?? "agent"}${draft?.approvedText && draft.approvedText !== generatedDraft ? " (edited)" : ""}`
                  : isDismissed
                  ? "No reply sent."
                  : isFailed
                  ? ""
                  : "Madison won't send anything until you approve it."}
              </div>
              <div style={{ display: "flex", gap: 12, marginLeft: "auto" }}>
                {isDraftReady && !editMode && (
                  <>
                    <button
                      onClick={() => { setEditMode(true); setEditedText(generatedDraft); }}
                      style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #bfdbfe", background: "#fff", cursor: "pointer", fontSize: 13 }}
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => handleApprove(generatedDraft)}
                      disabled={isSending}
                      style={{
                        padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none",
                        background: "linear-gradient(135deg,#1d4ed8,#3b82f6)",
                        color: "#fff", cursor: isSending ? "wait" : "pointer",
                        opacity: isSending ? 0.7 : 1,
                        display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13,
                      }}
                    >
                      {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : "✓"} Send Email
                    </button>
                  </>
                )}
                {isDraftReady && editMode && (
                  <>
                    <button
                      onClick={() => { setEditMode(false); setEditedText(generatedDraft); }}
                      style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #bfdbfe", background: "#fff", cursor: "pointer", fontSize: 13 }}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleApprove(editedText)}
                      disabled={isSending || !editedText.trim()}
                      style={{
                        padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "none",
                        background: "linear-gradient(135deg,#1d4ed8,#3b82f6)",
                        color: "#fff", cursor: isSending ? "wait" : "pointer",
                        opacity: (isSending || !editedText.trim()) ? 0.7 : 1,
                        display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13,
                      }}
                    >
                      {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : "✓"} Send Edited
                    </button>
                  </>
                )}
                {isDraftReady && !editMode && (
                  <button
                    onClick={handleDismiss}
                    style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #bfdbfe", background: "#fff", cursor: "pointer", fontSize: 13, color: "#6b7280" }}
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MadisonPostCard ─────────────────────────────────────────────────────────
// Self-contained component so it can declare its own hooks (state + mutations)
function MadisonPostCard({ msg, callerName }: { msg: { id: number; body: string; metadata: string | null; mediaUrl?: string | null; createdAt: string | Date }; callerName: string }) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);

  const utils = trpc.useUtils();
  const dismissMutation = trpc.opsChat.dismissMadisonPost.useMutation({
    onSuccess: () => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }),
  });
  const markExecutedMutation = trpc.opsChat.markMadisonPostExecuted.useMutation({
    onSuccess: () => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }),
  });
  const postResultMutation = trpc.opsChat.postAsMadison.useMutation();
  const chatMutation = trpc.aiConcierge.chat.useMutation();
  const chainExecuteMutation = trpc.aiConcierge.chain_execute.useMutation();

  let meta: {
    variant?: string;
    action?: string | null;
    buttonLabel?: string | null;
    chainCommand?: string | null;
    stats?: Array<{ icon: string; label: string; value: string; color?: string }>;
    dismissed?: boolean;
    executedBy?: string | null;
    parentMessageId?: number | null;
  } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }

  const isResult = meta.variant === "result";
  const isDismissed = meta.dismissed === true;
  const executedBy = meta.executedBy ?? null;

  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";

  const handleActionClick = () => setIsConfirming(true);
  const handleCancelConfirm = () => setIsConfirming(false);

  const handleConfirmExecute = async () => {
    if (!meta.chainCommand) return;
    setIsConfirming(false);
    setIsExecuting(true);
    try {
      const chatResult = await chatMutation.mutateAsync({ message: meta.chainCommand });
      if (chatResult.type === "chain_confirm" && chatResult.chainExecutionId) {
        const execResult = await chainExecuteMutation.mutateAsync({ chainExecutionId: chatResult.chainExecutionId });
        const executionResult = execResult as { status: string; summary: string; successCount: number; failCount: number };
        markExecutedMutation.mutate({ messageId: msg.id, executedBy: callerName });
        const resultBody = executionResult.status === "succeeded"
          ? `All set! 🎉 ${executionResult.summary}`
          : executionResult.status === "partial"
          ? `Partially done. ${executionResult.summary}`
          : `Something went wrong. ${executionResult.summary}`;
        postResultMutation.mutate({
          body: resultBody,
          variant: "result",
          parentMessageId: msg.id,
          stats: [
            { icon: "✅", label: "Succeeded", value: String(executionResult.successCount) },
            ...(executionResult.failCount > 0 ? [{ icon: "❌", label: "Failed", value: String(executionResult.failCount) }] : []),
          ],
        });
      }
    } catch (err: any) {
      console.error("Madison action failed", err);
    } finally {
      setIsExecuting(false);
    }
  };

  const msgTime = typeof msg.createdAt === "string" ? msg.createdAt : new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  // Split body: first line is the greeting, rest is the body text
  const bodyLines = msg.body.split("\n");
  const greetingLine = bodyLines[0] ?? "";
  const bodyText = bodyLines.slice(1).join("\n").trim();

  return (
    <div key={msg.id} className="flex gap-3 items-start px-4 py-2">
      {/* Madison avatar */}
      <div className="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden" style={{ boxShadow: "0 2px 8px rgba(99,102,241,0.18)" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        {/* Sender meta row */}
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-bold text-[14px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[11px] font-semibold" style={{ color: "#7c3aed" }}>✦ AI</span>
          <span className="text-[11px]" style={{ color: "#9ca3af" }}>{msgTime}</span>
        </div>
        {/* ── Card shell ── */}
        <div
          style={{
            maxWidth: 540,
            background: isResult ? "#ffffff" : "#ffffff",
            border: isResult ? "1.5px solid #bbf7d0" : "1.5px solid #e0d9f8",
            borderRadius: 16,
            overflow: "hidden",
            boxShadow: isResult ? "0 2px 16px rgba(16,185,129,0.08)" : "0 2px 16px rgba(99,102,241,0.08)",
            opacity: isDismissed ? 0.55 : 1,
          }}
        >
          {/* Card body */}
          <div
            style={{
              padding: "20px 22px 18px",
              background: isResult ? "linear-gradient(160deg,#f0fdf4 0%,#f7fffe 100%)" : "linear-gradient(160deg,#faf9ff 0%,#f5f3ff 100%)",
            }}
          >
            {/* Greeting / result header */}
            {isResult ? (
              <div className="flex items-center gap-3 mb-3">
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center text-lg flex-shrink-0"
                  style={{ background: "#22c55e", boxShadow: "0 2px 8px rgba(34,197,94,0.3)" }}
                >✅</div>
                <div className="font-bold text-[17px]" style={{ color: "#15803d" }}>{greetingLine}</div>
              </div>
            ) : (
              <div className="font-bold text-[18px] mb-2" style={{ color: "#4f46e5" }}>
                {greetingLine}
              </div>
            )}
            {/* Body text */}
            {bodyText.length > 0 && (
              <div className="text-[14px] leading-relaxed mb-4" style={{ color: "#374151", whiteSpace: "pre-wrap" }}>
                {bodyText}
              </div>
            )}
            {/* Stats row */}
            {meta.stats && meta.stats.length > 0 && (
              <div
                className="flex mb-4 rounded-[10px] overflow-hidden"
                style={{ border: isResult ? "1px solid #bbf7d0" : "1px solid #e0d9f8", background: "#ffffff" }}
              >
                {meta.stats.map((s, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-2 px-3 py-2.5 flex-1"
                    style={{ borderRight: i < (meta.stats?.length ?? 0) - 1 ? (isResult ? "1px solid #bbf7d0" : "1px solid #e0d9f8") : "none" }}
                  >
                    <div
                      className="w-[30px] h-[30px] rounded-full flex items-center justify-center text-[14px] flex-shrink-0"
                      style={{ background: isResult ? "#dcfce7" : "#ede9fe" }}
                    >
                      {s.icon}
                    </div>
                    <div>
                      <div className="text-[10px] font-medium" style={{ color: "#9ca3af" }}>{s.label}</div>
                      <div className="text-[16px] font-extrabold leading-none" style={{ color: s.color ?? "#111827" }}>{s.value}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {/* Action buttons — recommendation card only */}
            {!isResult && !isDismissed && !executedBy && meta.action && (
              <>
                {!isConfirming && !isExecuting && (
                  <div>
                    <div className="text-[14px] font-semibold mb-3" style={{ color: "#7c3aed" }}>Want me to take care of it?</div>
                    <div className="flex gap-2.5 flex-wrap">
                      <button
                        onClick={handleActionClick}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-[10px] text-[13px] font-bold text-white"
                        style={{ background: "#4f46e5" }}
                      >
                        ✈ {meta.buttonLabel ?? "Take Action"}
                      </button>
                      <button
                        onClick={() => dismissMutation.mutate({ messageId: msg.id })}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-[10px] text-[13px] font-semibold"
                        style={{ background: "#ffffff", border: "1.5px solid #d1d5db", color: "#6b7280" }}
                      >
                        Not right now
                      </button>
                    </div>
                  </div>
                )}
                {isConfirming && (
                  <div className="rounded-xl px-4 py-3" style={{ background: "#f5f3ff", border: "1.5px solid #e0d9f8" }}>
                    <div className="text-[13px] mb-3" style={{ color: "#4b5563", lineHeight: 1.55 }}>
                      ⚡ Ready to proceed? This action will be executed immediately.
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={handleConfirmExecute}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-[13px] font-bold text-white"
                        style={{ background: "#4f46e5" }}
                      >
                        ✓ Yes, go ahead
                      </button>
                      <button
                        onClick={handleCancelConfirm}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-[13px] font-semibold"
                        style={{ background: "transparent", border: "1.5px solid #e5e7eb", color: "#9ca3af" }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {isExecuting && (
                  <div className="flex items-center gap-2 text-[13px]" style={{ color: "#7c3aed" }}>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Madison is working on it…
                  </div>
                )}
              </>
            )}
            {/* Executed badge */}
            {executedBy && !isResult && (
              <div className="flex items-center gap-1.5 text-[12px]" style={{ color: "#22c55e" }}>
                <CheckCircle2 className="w-3.5 h-3.5" />
                Action confirmed by {executedBy}
              </div>
            )}
            {/* Dismissed badge */}
            {isDismissed && (
              <div className="text-[12px]" style={{ color: "#9ca3af" }}>Dismissed — no action taken.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MadisonPaymentResultCard — persistent feed card posted after payment link is sent ──
function MadisonPaymentResultCard({ msg }: { msg: { id: number; metadata: string | null; createdAt: string | Date } }) {
  const [showMonitor, setShowMonitor] = React.useState(false);
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";

  let meta: { recipientName?: string; recipientPhone?: string; smsText?: string; paymentLinkUrl?: string; sentTime?: string } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }

  const name = meta.recipientName ?? "Customer";
  const firstName = name.split(" ")[0];
  const phone = meta.recipientPhone ?? "";
  const smsText = meta.smsText ?? "";
  const sentTime = meta.sentTime ?? "";
  const msgTime = typeof msg.createdAt === "string" ? new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="flex gap-3 items-start px-4 py-2">
      <div className="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden" style={{ boxShadow: "0 2px 8px rgba(99,102,241,0.18)" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-bold text-[14px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[11px] font-semibold" style={{ color: "#7c3aed" }}>✦ AI</span>
          <span className="text-[11px]" style={{ color: "#9ca3af" }}>{msgTime}</span>
        </div>
        <div style={{ maxWidth: 540, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 18, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,.08)" }}>
          {/* Header */}
          <div style={{ display: "flex", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid #eee" }}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "#ecfdf3", display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>💳</div>
            <div style={{ marginLeft: 14, flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: "#111827" }}>Payment Link Sent</div>
              <div style={{ fontSize: 13, color: "#666", marginTop: 2 }}>Madison completed this action successfully.</div>
            </div>
            <div style={{ marginLeft: "auto", background: "#ecfdf3", color: "#087443", padding: "6px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12, flexShrink: 0 }}>Completed</div>
          </div>
          {/* Body */}
          <div style={{ padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Customer</span>
              <b style={{ color: "#111827" }}>{name}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Phone</span>
              <b style={{ color: "#111827" }}>{phone}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Delivery</span>
              <b style={{ color: "#111827" }}>SMS • {sentTime || msgTime}</b>
            </div>
            {/* SMS text */}
            {smsText && (
              <div style={{ marginTop: 18, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 12, padding: 14, fontStyle: "italic", color: "#555", fontSize: 13, lineHeight: 1.55, wordBreak: "break-word", overflowWrap: "anywhere" }}>
                “{smsText}”
              </div>
            )}
            {/* Action buttons */}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button
                onClick={() => setShowMonitor(true)}
                style={{ background: "#5b4ff7", color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 700, cursor: "pointer", fontSize: 13 }}
              >
                View Conversation
              </button>
              {meta.paymentLinkUrl && (
                <a
                  href={meta.paymentLinkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ background: "#eef2ff", color: "#5b4ff7", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 700, cursor: "pointer", fontSize: 13, textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  Open Payment Link
                </a>
              )}
            </div>
            {/* Monitor status banner */}
            {showMonitor && (
              <div style={{ marginTop: 16, background: "#ecfdf3", border: "1px solid #b7ebce", padding: 14, borderRadius: 12, color: "#087443", fontSize: 13 }}>
                👀 Madison is monitoring this payment and will notify you if {firstName} replies or completes payment.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MadisonSmsResultCard — persistent feed card posted after @madison SMS is sent ──
function MadisonSmsResultCard({ msg }: { msg: { id: number; metadata: string | null; createdAt: string | Date } }) {
  const [showMonitor, setShowMonitor] = React.useState(false);
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  let meta: { recipientName?: string; recipientPhone?: string; smsText?: string; sentTime?: string } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
  const name = meta.recipientName ?? "Customer";
  const firstName = name.split(" ")[0];
  const msgTime = new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex gap-3 items-start px-4 py-2">
      <div className="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden" style={{ boxShadow: "0 2px 8px rgba(99,102,241,0.18)" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-bold text-[14px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[11px] font-semibold" style={{ color: "#7c3aed" }}>✦ AI</span>
          <span className="text-[11px]" style={{ color: "#9ca3af" }}>{msgTime}</span>
        </div>
        <div style={{ maxWidth: 540, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 18, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,.08)" }}>
          <div style={{ display: "flex", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid #eee" }}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "#ecfdf3", display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>📱</div>
            <div style={{ marginLeft: 14, flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: "#111827" }}>SMS Sent</div>
              <div style={{ fontSize: 13, color: "#666", marginTop: 2 }}>Madison completed this action successfully.</div>
            </div>
            <div style={{ marginLeft: "auto", background: "#ecfdf3", color: "#087443", padding: "6px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12, flexShrink: 0 }}>Completed</div>
          </div>
          <div style={{ padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Customer</span>
              <b style={{ color: "#111827" }}>{name}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Phone</span>
              <b style={{ color: "#111827" }}>{meta.recipientPhone ?? ""}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Delivery</span>
              <b style={{ color: "#111827" }}>SMS • {meta.sentTime || msgTime}</b>
            </div>
            {meta.smsText && (
              <div style={{ marginTop: 18, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 12, padding: 14, fontStyle: "italic", color: "#555", fontSize: 13, lineHeight: 1.55, wordBreak: "break-word", overflowWrap: "anywhere" }}>
                “{meta.smsText}”
              </div>
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button onClick={() => setShowMonitor(true)} style={{ background: "#5b4ff7", color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 700, cursor: "pointer", fontSize: 13 }}>View Conversation</button>
            </div>
            {showMonitor && (
              <div style={{ marginTop: 16, background: "#ecfdf3", border: "1px solid #b7ebce", padding: 14, borderRadius: 12, color: "#087443", fontSize: 13 }}>
                👀 Madison is monitoring this conversation and will notify you if {firstName} replies.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MadisonCommandSmsCard — ephemeral confirm card for @madison text [customer] ──
type MadisonSmsConfirm = {
  type: "bulk_sms_confirm";
  targetDescription: string;
  recipients: Array<{ name: string; phone: string; cleanerProfileId?: number }>;
  draftMessage: string;
  command?: string;
};
function MadisonCommandSmsCard({ card, onDismiss }: { card: MadisonSmsConfirm; onDismiss: () => void }) {
  const [smsText, setSmsText] = useState(card.draftMessage);
  const [sent, setSent] = useState(false);
  const sendMutation = trpc.aiConcierge.sendBulkSms.useMutation();
  const postResultMutation = trpc.opsChat.postSmsResult.useMutation();
  const utils = trpc.useUtils();
  const recipient = card.recipients[0];
  const name = recipient?.name ?? card.targetDescription;
  const firstName = name.split(" ")[0];
  function handleSend() {
    if (sent || sendMutation.isPending) return;
    sendMutation.mutate(
      { recipients: card.recipients, message: smsText, ...(card.command ? { command: card.command } : {}) },
      {
        onSuccess: () => {
          setSent(true);
          const sentTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          postResultMutation.mutate(
            { recipientName: name, recipientPhone: recipient?.phone ?? "", smsText, sentTime },
            { onSuccess: () => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }) }
          );
          setTimeout(() => onDismiss(), 2000);
        },
        onError: (err) => toast.error(`Failed to send SMS: ${err.message}`),
      }
    );
  }
  return (
    <div style={{ maxWidth: 420, marginBottom: 8, marginLeft: 2, marginRight: 2 }}>
      <div style={{ background: "#fff", border: "1px solid #e7eaf0", borderRadius: 20, overflow: "hidden", boxShadow: "0 12px 30px rgba(24,32,51,.08)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "1px solid #e7eaf0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ width: 44, height: 44, borderRadius: 13, background: "#efeefe", display: "grid", placeItems: "center", fontSize: 22 }}>📱</div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: "#172033" }}>Send SMS</div>
              <div style={{ fontSize: 12, color: "#667085", marginTop: 2 }}>Communication · {name}</div>
            </div>
          </div>
          <button onClick={onDismiss} style={{ background: "#f0f2f7", border: "none", borderRadius: 8, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#667085", fontSize: 14 }}>✕</button>
        </div>
        <div style={{ border: "1px solid #e7eaf0", borderRadius: 14, margin: "14px 16px 0", overflow: "hidden" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", borderBottom: "1px solid #e7eaf0", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Customer</span>
            <b style={{ color: "#172033" }}>{name}</b>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Phone</span>
            <b style={{ color: "#172033" }}>{recipient?.phone ?? ""}</b>
          </div>
        </div>
        <div style={{ padding: "14px 16px 0" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#6d5dfc", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 6 }}>Message going out</div>
          <textarea
            value={smsText}
            onChange={(e) => setSmsText(e.target.value)}
            disabled={sent || sendMutation.isPending}
            rows={4}
            style={{ width: "100%", background: "#f7f5ff", border: "1px solid #ebe7ff", borderRadius: 12, padding: "11px 12px", fontSize: 13, color: "#172033", fontFamily: "ui-monospace,SFMono-Regular,Menlo,monospace", resize: "vertical", outline: "none", wordBreak: "break-word", overflowWrap: "anywhere" }}
          />
        </div>
        <div style={{ display: "flex", gap: 8, padding: "14px 16px 16px" }}>
          <button onClick={handleSend} disabled={sent || sendMutation.isPending} style={{ flex: 1, background: "#6d5dfc", color: "#fff", border: "none", borderRadius: 11, padding: "10px 13px", fontWeight: 800, cursor: "pointer", fontSize: 13, opacity: (sent || sendMutation.isPending) ? 0.6 : 1 }}>
            {sent ? "✓ Sent" : sendMutation.isPending ? "Sending…" : `Send SMS to ${firstName}`}
          </button>
          <button onClick={onDismiss} style={{ background: "#f0f2f7", color: "#4c556b", border: "none", borderRadius: 11, padding: "10px 13px", fontWeight: 800, cursor: "pointer", fontSize: 13 }}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ── MadisonCommandPaymentCard — ephemeral confirm card shown above composer after @madison send payment link ──
// ── MadisonDisambiguationCard — shown when @madison finds multiple customers ──
interface MadisonDisambigMatch {
  phone: string;
  name: string;
  city: string | null;
  totalCleans: number;
  ltv?: number;
  lastJobDate: string | null;
  entityType?: "customer" | "cleaner";
  cleanerProfileId?: number;
  email?: string | null;
}
interface MadisonDisambigCard {
  messageHint: string | null;
  matches: MadisonDisambigMatch[];
}
function MadisonCommandDisambigCard({ card, onPick, onDismiss }: { card: MadisonDisambigCard; onPick: (phone: string, name: string) => void; onDismiss: () => void }) {
  const customers = card.matches.filter((m) => m.entityType !== "cleaner");
  const cleaners = card.matches.filter((m) => m.entityType === "cleaner");
  const hasBothSections = customers.length > 0 && cleaners.length > 0;
  const isEmailAction = card.messageHint?.startsWith("__email_client__") ?? false;
  function renderMatch(m: MadisonDisambigMatch) {
    const subtitle = isEmailAction
      ? (m.email || m.phone)
      : (m.city || m.phone);
    return (
      <button
        key={m.phone + (m.cleanerProfileId ?? "")}
        onClick={() => onPick(m.phone, m.name)}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 12, borderRadius: 12, padding: "10px 12px", textAlign: "left", background: "rgba(255,255,255,0.7)", border: "1px solid #e5d9ea", cursor: "pointer", marginBottom: 6, transition: "background .15s" }}
        onMouseEnter={e => (e.currentTarget.style.background = "#f3eeff")}
        onMouseLeave={e => (e.currentTarget.style.background = "rgba(255,255,255,0.7)")}
      >
        <span style={{ width: 32, height: 32, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, background: "rgba(116,71,245,0.12)" }}>
          {m.entityType === "cleaner" ? <Users className="w-4 h-4" style={{ color: "#7447f5" }} /> : <User className="w-4 h-4" style={{ color: "#7447f5" }} />}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: 14, fontWeight: 700, color: "#202431", margin: 0 }}>{m.name}</p>
          <p style={{ fontSize: 12, color: "#8a8a9a", margin: 0, marginTop: 2 }}>{subtitle}{m.totalCleans ? ` · ${m.totalCleans} cleans` : ""}{m.lastJobDate ? ` · last ${m.lastJobDate}` : ""}</p>
        </div>
      </button>
    );
  }

  return (
    <div style={{ maxWidth: 420, marginBottom: 8, marginLeft: 2, marginRight: 2 }}>
      <div style={{ background: "linear-gradient(135deg,#fffdf9,#f7f0ff)", border: "1px solid #e5d9ea", borderRadius: 20, overflow: "hidden", boxShadow: "0 12px 30px rgba(24,32,51,.08)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid #e5d9ea" }}>
          <p style={{ fontSize: 14, fontWeight: 700, color: "#202431", margin: 0 }}>Multiple matches — choose one</p>
          <button onClick={onDismiss} style={{ background: "#f0f2f7", border: "none", borderRadius: 8, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#667085", fontSize: 14 }}>✕</button>
        </div>
        <div style={{ padding: "12px 16px" }}>
          {hasBothSections ? (
            <>
              <p style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#8a8a9a", marginBottom: 8 }}>Customers</p>
              {customers.map(renderMatch)}
              <p style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#8a8a9a", marginBottom: 8, marginTop: 12 }}>Teams / Cleaners</p>
              {cleaners.map(renderMatch)}
            </>
          ) : (
            card.matches.map(renderMatch)
          )}
        </div>
      </div>
    </div>
  );
}

type MadisonPaymentConfirm = {
  type: "payment_link_confirm";
  recipientName: string;
  recipientFirstName: string;
  recipientPhone: string;
  paymentLinkUrl: string;
  expiresAt: number;
  smsText: string;
  command?: string;
};
function MadisonCommandPaymentCard({ card, onDismiss }: { card: MadisonPaymentConfirm; onDismiss: () => void }) {
  const [smsText, setSmsText] = useState(card.smsText);
  const [sent, setSent] = useState(false);
  const sendMutation = trpc.aiConcierge.sendPaymentLinkSms.useMutation();
  const postResultMutation = trpc.opsChat.postPaymentLinkResult.useMutation();
  const utils = trpc.useUtils();
  const expiryDate = new Date(card.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  function handleSend() {
    if (sent || sendMutation.isPending) return;
    sendMutation.mutate(
      {
        recipientPhone: card.recipientPhone,
        recipientName: card.recipientName,
        smsText,
        paymentLinkUrl: card.paymentLinkUrl,
        ...(card.command ? { command: card.command } : {}),
      },
      {
        onSuccess: () => {
          setSent(true);
          const sentTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          // Post the dedicated payment result card to the feed
          postResultMutation.mutate(
            {
              recipientName: card.recipientName,
              recipientPhone: card.recipientPhone,
              smsText,
              paymentLinkUrl: card.paymentLinkUrl,
              sentTime,
            },
            {
              onSuccess: () => {
                utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
              },
            }
          );
          setTimeout(() => onDismiss(), 2000);
        },
        onError: (err) => {
          toast.error(`Failed to send: ${err.message}`);
        },
      }
    );
  }

  return (
    <div style={{ maxWidth: 420, marginBottom: 8, marginLeft: 2, marginRight: 2 }}>
      {/* Card shell — design system vibe */}
      <div style={{ background: "#fff", border: "1px solid #e7eaf0", borderRadius: 20, padding: 18, boxShadow: "0 12px 30px rgba(24,32,51,.08)", transition: ".2s transform,.2s box-shadow" }}>

        {/* Card top: icon + title + dismiss */}
        <div style={{ display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 14 }}>
          <div style={{ width: 44, height: 44, background: "#efeefe", borderRadius: 13, display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>💳</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: "#172033" }}>Send Payment Link</div>
            <div style={{ fontSize: 12, color: "#667085", marginTop: 3 }}>Payments · {card.recipientFirstName}</div>
          </div>
          {!sent && (
            <button
              onClick={onDismiss}
              style={{ background: "#f0f2f7", border: "none", borderRadius: 8, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#667085", fontSize: 14, flexShrink: 0 }}
              title="Dismiss"
            >
              ✕
            </button>
          )}
        </div>

        {/* Data rows */}
        <div style={{ border: "1px solid #e7eaf0", borderRadius: 14, overflow: "hidden", marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", borderBottom: "1px solid #e7eaf0", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Customer</span>
            <b style={{ textAlign: "right", color: "#172033" }}>{card.recipientName}</b>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", borderBottom: "1px solid #e7eaf0", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Phone</span>
            <b style={{ textAlign: "right", color: "#172033" }}>{card.recipientPhone}</b>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", borderBottom: "1px solid #e7eaf0", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Payment link</span>
            <a href={card.paymentLinkUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#6d5dfc", fontWeight: 700, fontSize: 13, textDecoration: "none" }}>View ↗</a>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Expires</span>
            <b style={{ textAlign: "right", color: "#172033" }}>{expiryDate}</b>
          </div>
        </div>

        {/* SMS text — always visible, always editable */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#6d5dfc", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 6 }}>Message going out</div>
          <textarea
            value={smsText}
            onChange={(e) => setSmsText(e.target.value)}
            disabled={sent || sendMutation.isPending}
            rows={5}
            style={{
              width: "100%",
              background: sent ? "#f9fafb" : "#f7f5ff",
              border: "1px solid #ebe7ff",
              borderRadius: 12,
              padding: "11px 12px",
              fontSize: 13,
              color: "#172033",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              resize: "vertical",
              outline: "none",
              boxSizing: "border-box",
              lineHeight: 1.55,
              opacity: sent ? 0.6 : 1,
            }}
          />
        </div>

        {/* Actions */}
        {!sent ? (
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={handleSend}
              disabled={sendMutation.isPending || !smsText.trim()}
              style={{ flex: 1, background: "#6d5dfc", color: "#fff", border: 0, borderRadius: 11, padding: "10px 13px", fontWeight: 800, fontSize: 13, cursor: sendMutation.isPending ? "not-allowed" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, opacity: sendMutation.isPending ? 0.65 : 1 }}
            >
              {sendMutation.isPending ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Sending…</> : <>Send Link to {card.recipientFirstName}</>}
            </button>
            <button
              onClick={onDismiss}
              style={{ background: "#f0f2f7", color: "#4c556b", border: 0, borderRadius: 11, padding: "10px 13px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div style={{ background: "#ecfdf3", border: "1px solid #b7ebce", color: "#087a4b", padding: "11px 12px", borderRadius: 12, fontSize: 13, fontWeight: 700 }}>
            ✓ Payment link sent — Madison updated the conversation.
          </div>
        )}
      </div>
    </div>
  );
}

// ── AudioPlayerCC — copied verbatim from AiConcierge AudioPlayer ──────────────
function AudioPlayerCC({ url }: { url: string | null }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onloadedmetadata = null;
      audioRef.current = null;
    }
    setPlaying(false);
    setDuration(null);
  }, [url]);
  function toggle() {
    if (!url) return;
    if (!audioRef.current) {
      audioRef.current = new Audio(url);
      audioRef.current.onended = () => setPlaying(false);
      audioRef.current.onloadedmetadata = () => {
        if (audioRef.current) setDuration(audioRef.current.duration);
      };
    }
    if (playing) { audioRef.current.pause(); setPlaying(false); }
    else { void audioRef.current.play(); setPlaying(true); }
  }
  function fmtDur(s: number) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  }
  if (!url) {
    return (
      <div className="flex items-center gap-3 rounded-[18px] px-3 py-3" style={{background:"rgba(255,255,255,0.7)",border:"1px solid #e5d9ea"}}>
        <div className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-indigo-500" style={{background:"rgba(116,71,245,0.12)"}}>
          <Play className="ml-0.5 h-5 w-5 fill-current" />
        </div>
        <span className="text-xs text-indigo-400 italic">Audio loading…</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3 rounded-[18px] px-3 py-3" style={{background:"rgba(255,255,255,0.7)",border:"1px solid #e5d9ea"}}>
      <button onClick={toggle} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-lg shadow-orange-900/40">
        {playing
          ? <span className="flex gap-[3px]"><span className="h-4 w-[3px] rounded-full bg-white" /><span className="h-4 w-[3px] rounded-full bg-white" /></span>
          : <Play className="ml-0.5 h-5 w-5 fill-current" />}
      </button>
      <div className="flex h-10 flex-1 items-center gap-[3px]">
        {[5,11,17,10,20,26,18,31,22,14,27,34,20,12,25,18,30,13,22,10].map((h,i)=>(
          <span key={i} className="w-[3px] rounded-full bg-gradient-to-t from-indigo-600 to-indigo-400" style={{height:h, transformOrigin:"bottom", animation: playing ? `audioWaveCC ${0.6 + (i % 5) * 0.1}s ease-in-out ${(i * 0.05).toFixed(2)}s infinite` : "none"}} />
        ))}
      </div>
      {duration !== null && <span className="text-xs font-bold text-gray-400">{fmtDur(duration)}</span>}
      <style>{`@keyframes audioWaveCC{0%,100%{transform:scaleY(0.4)}50%{transform:scaleY(1.0)}}`}</style>
    </div>
  );
}

// ── MadisonCallResultCard — persistent feed card posted after @madison call ──
function MadisonCallResultCard({ msg }: { msg: { id: number; metadata: string | null; createdAt: string | Date } }) {
  const [transcriptOpen, setTranscriptOpen] = React.useState(false);
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  let meta: { recipientName?: string; recipientPhone?: string; summary?: string; durationSeconds?: number; recordingUrl?: string; transcript?: string; sentTime?: string } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
  const name = meta.recipientName ?? "Customer";
  const msgTime = new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const durationStr = meta.durationSeconds ? `${Math.floor(meta.durationSeconds / 60)}m ${meta.durationSeconds % 60}s` : null;
  const hasTranscript = !!meta.transcript && meta.transcript.trim().length > 5;
  const recordingUrl = meta.recordingUrl ? proxyRecordingUrl(meta.recordingUrl) : null;
  return (
    <div className="flex gap-3 items-start px-4 py-2">
      <div className="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden" style={{ boxShadow: "0 2px 8px rgba(99,102,241,0.18)" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-bold text-[14px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[11px] font-semibold" style={{ color: "#7c3aed" }}>✦ AI</span>
          <span className="text-[11px]" style={{ color: "#9ca3af" }}>{msgTime}</span>
        </div>
        <div style={{ maxWidth: 540, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 18, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,.08)" }}>
          <div style={{ display: "flex", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid #eee" }}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "#ecfdf3", display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>📞</div>
            <div style={{ marginLeft: 14, flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: "#111827" }}>Call Completed</div>
              <div style={{ fontSize: 13, color: "#666", marginTop: 2 }}>Madison completed this action successfully.</div>
            </div>
            <div style={{ marginLeft: "auto", background: "#ecfdf3", color: "#087443", padding: "6px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12, flexShrink: 0 }}>Completed</div>
          </div>
          <div style={{ padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Customer</span>
              <b style={{ color: "#111827" }}>{name}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Phone</span>
              <b style={{ color: "#111827" }}>{meta.recipientPhone ?? ""}</b>
            </div>
            {durationStr && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
                <span style={{ color: "#6b7280" }}>✓ Duration</span>
                <b style={{ color: "#111827" }}>{durationStr}</b>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: meta.summary ? "1px solid #f3f4f6" : "none", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Time</span>
              <b style={{ color: "#111827" }}>Called • {meta.sentTime || msgTime}</b>
            </div>
            {meta.summary && (
              <div style={{ marginTop: 18, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 12, padding: 14, fontStyle: "italic", color: "#555", fontSize: 13, lineHeight: 1.55 }}>
                "{meta.summary}"
              </div>
            )}
            {(recordingUrl || hasTranscript) && (
              <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 10 }}>
                {recordingUrl && <AudioPlayerCC url={recordingUrl} />}
                {hasTranscript && (
                  <div>
                    <button
                      onClick={() => setTranscriptOpen(v => !v)}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-[11px] font-bold uppercase tracking-widest transition-colors"
                      style={{ background: "rgba(255,255,255,0.7)", border: "1px solid #e5d9ea", color: "#7447f5" }}
                    >
                      <span>Call transcript</span>
                      <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-150 ${transcriptOpen ? "rotate-180" : ""}`} />
                    </button>
                    {transcriptOpen && (
                      <div className="mt-1.5 rounded-xl px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap" style={{ background: "rgba(255,255,255,0.7)", border: "1px solid #e5d9ea", color: "#4a4a5a" }}>{meta.transcript}</div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MadisonEmailResultCard — persistent feed card posted after @madison email is sent ──
function MadisonEmailResultCard({ msg }: { msg: { id: number; metadata: string | null; createdAt: string | Date } }) {
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  let meta: { recipientName?: string; recipientEmail?: string; subject?: string; sentTime?: string } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
  const name = meta.recipientName ?? "Customer";
  const msgTime = new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex gap-3 items-start px-4 py-2">
      <div className="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden" style={{ boxShadow: "0 2px 8px rgba(99,102,241,0.18)" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-bold text-[14px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[11px] font-semibold" style={{ color: "#7c3aed" }}>✶ AI</span>
          <span className="text-[11px]" style={{ color: "#9ca3af" }}>{msgTime}</span>
        </div>
        <div style={{ maxWidth: 540, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 18, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,.08)" }}>
          <div style={{ display: "flex", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid #eee" }}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "#eff6ff", display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>✉️</div>
            <div style={{ marginLeft: 14, flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: "#111827" }}>Email Sent</div>
              <div style={{ fontSize: 13, color: "#666", marginTop: 2 }}>Madison completed this action successfully.</div>
            </div>
            <div style={{ marginLeft: "auto", background: "#ecfdf3", color: "#087443", padding: "6px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12, flexShrink: 0 }}>Completed</div>
          </div>
          <div style={{ padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Customer</span>
              <b style={{ color: "#111827" }}>{name}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Email</span>
              <b style={{ color: "#111827" }}>{meta.recipientEmail ?? ""}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: meta.subject ? "1px solid #f3f4f6" : "none", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Sent</span>
              <b style={{ color: "#111827" }}>Email • {meta.sentTime || msgTime}</b>
            </div>
            {meta.subject && (
              <div style={{ marginTop: 18, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 12, padding: 14, fontStyle: "italic", color: "#555", fontSize: 13, lineHeight: 1.55, wordBreak: "break-word", overflowWrap: "anywhere" }}>
                Subject: "{meta.subject}"
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
// ── MadisonCommandEmailCard — ephemeral confirm card for @madison email [customer] ──
type MadisonEmailConfirm = {
  type: "email_confirm";
  recipientName: string;
  recipientFirstName: string;
  recipientEmail: string;
  subject: string;
  draftBody: string;
  command?: string;
};
function MadisonCommandEmailCard({ card, onDismiss }: { card: MadisonEmailConfirm; onDismiss: () => void }) {
  const [subject, setSubject] = useState(card.subject);
  const [body, setBody] = useState(card.draftBody);
  const [sent, setSent] = useState(false);
  const sendMutation = trpc.gmail.composeNew.useMutation();
  const postResultMutation = trpc.opsChat.postEmailResult.useMutation();
  const utils = trpc.useUtils();
  const name = card.recipientName;
  const firstName = card.recipientFirstName;
  function handleSend() {
    if (sent || sendMutation.isPending) return;
    const bodyHtml = body.replace(/\n/g, "<br/>");
    sendMutation.mutate(
      { to: card.recipientEmail, subject, bodyHtml },
      {
        onSuccess: () => {
          setSent(true);
          const sentTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          postResultMutation.mutate(
            { recipientName: name, recipientEmail: card.recipientEmail, subject, sentTime },
            { onSuccess: () => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }) }
          );
          setTimeout(() => onDismiss(), 2000);
        },
        onError: (err) => toast.error(`Failed to send email: ${err.message}`),
      }
    );
  }
  return (
    <div style={{ maxWidth: 480, marginBottom: 8, marginLeft: 2, marginRight: 2 }}>
      <div style={{ background: "#fff", border: "1px solid #e7eaf0", borderRadius: 20, overflow: "hidden", boxShadow: "0 12px 30px rgba(24,32,51,.08)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "1px solid #e7eaf0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ width: 44, height: 44, borderRadius: 13, background: "#eff6ff", display: "grid", placeItems: "center", fontSize: 22 }}>✉️</div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: "#172033" }}>Send Email</div>
              <div style={{ fontSize: 12, color: "#667085", marginTop: 2 }}>Communication · {name}</div>
            </div>
          </div>
          <button onClick={onDismiss} style={{ background: "#f0f2f7", border: "none", borderRadius: 8, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#667085", fontSize: 14 }}>✕</button>
        </div>
        <div style={{ border: "1px solid #e7eaf0", borderRadius: 14, margin: "14px 16px 0", overflow: "hidden" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", borderBottom: "1px solid #e7eaf0", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>To</span>
            <b style={{ color: "#172033" }}>{name} &lt;{card.recipientEmail}&gt;</b>
          </div>
          <div style={{ display: "flex", gap: 16, padding: "10px 12px", fontSize: 13, alignItems: "center" }}>
            <span style={{ color: "#667085", flexShrink: 0 }}>Subject</span>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              disabled={sent || sendMutation.isPending}
              style={{ flex: 1, background: "transparent", border: "none", outline: "none", fontSize: 13, color: "#172033", fontWeight: 600 }}
            />
          </div>
        </div>
        <div style={{ padding: "14px 16px 0" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#2563eb", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 6 }}>Email body</div>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={sent || sendMutation.isPending}
            rows={6}
            style={{ width: "100%", background: "#f0f7ff", border: "1px solid #bfdbfe", borderRadius: 12, padding: "11px 12px", fontSize: 13, color: "#172033", fontFamily: "inherit", resize: "vertical", outline: "none", wordBreak: "break-word", overflowWrap: "anywhere" }}
          />
        </div>
        <div style={{ display: "flex", gap: 8, padding: "14px 16px 16px" }}>
          <button onClick={handleSend} disabled={sent || sendMutation.isPending} style={{ flex: 1, background: "#2563eb", color: "#fff", border: "none", borderRadius: 11, padding: "10px 13px", fontWeight: 800, cursor: "pointer", fontSize: 13, opacity: (sent || sendMutation.isPending) ? 0.6 : 1 }}>
            {sent ? "✓ Sent" : sendMutation.isPending ? "Sending…" : `Send Email to ${firstName}`}
          </button>
          <button onClick={onDismiss} style={{ background: "#f0f2f7", color: "#4c556b", border: "none", borderRadius: 11, padding: "10px 13px", fontWeight: 800, cursor: "pointer", fontSize: 13 }}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
// ── MadisonInvoiceResultCard — persistent feed card for @madison invoice ──
function MadisonInvoiceResultCard({ msg }: { msg: { id: number; metadata: string | null; createdAt: string | Date } }) {
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  let meta: { customerName?: string; invoiceNumber?: number; totalCents?: number; serviceDate?: string; pdfUrl?: string; emailSentTo?: string | null } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
  const name = meta.customerName ?? "Customer";
  const total = meta.totalCents != null ? `$${(meta.totalCents / 100).toFixed(2)}` : "";
  const msgTime = new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex gap-3 items-start px-4 py-2">
      <div className="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden" style={{ boxShadow: "0 2px 8px rgba(99,102,241,0.18)" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-full h-full object-cover" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-bold text-[14px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[11px] font-semibold" style={{ color: "#7c3aed" }}>✶ AI</span>
          <span className="text-[11px]" style={{ color: "#9ca3af" }}>{msgTime}</span>
        </div>
        <div style={{ maxWidth: 540, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 18, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,.08)" }}>
          <div style={{ display: "flex", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid #eee" }}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "#fff7ed", display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>🧾</div>
            <div style={{ marginLeft: 14, flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: "#111827" }}>Invoice Generated</div>
              <div style={{ fontSize: 13, color: "#666", marginTop: 2 }}>Madison completed this action successfully.</div>
            </div>
            <div style={{ marginLeft: "auto", background: "#ecfdf3", color: "#087443", padding: "6px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12, flexShrink: 0 }}>Completed</div>
          </div>
          <div style={{ padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
              <span style={{ color: "#6b7280" }}>✓ Customer</span>
              <b style={{ color: "#111827" }}>{name}</b>
            </div>
            {meta.invoiceNumber != null && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
                <span style={{ color: "#6b7280" }}>✓ Invoice #</span>
                <b style={{ color: "#111827" }}>#{meta.invoiceNumber}</b>
              </div>
            )}
            {total && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid #f3f4f6", fontSize: 14 }}>
                <span style={{ color: "#6b7280" }}>✓ Total</span>
                <b style={{ color: "#111827" }}>{total}</b>
              </div>
            )}
            {meta.serviceDate && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: (meta.pdfUrl || meta.emailSentTo) ? "1px solid #f3f4f6" : "none", fontSize: 14 }}>
                <span style={{ color: "#6b7280" }}>✓ Service Date</span>
                <b style={{ color: "#111827" }}>{meta.serviceDate}</b>
              </div>
            )}
            {meta.emailSentTo && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: meta.pdfUrl ? "1px solid #f3f4f6" : "none", fontSize: 14 }}>
                <span style={{ color: "#6b7280" }}>✓ Emailed to</span>
                <b style={{ color: "#111827" }}>{meta.emailSentTo}</b>
              </div>
            )}
            {meta.pdfUrl && (
              <div style={{ marginTop: 16 }}>
                <a href={meta.pdfUrl} target="_blank" rel="noopener noreferrer" style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 16px", background: "#f97316", color: "#fff", borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: "none" }}>
                  📄 Download PDF
                </a>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
// ── MadisonCommandInvoiceCard — ephemeral confirm card for @madison invoice [customer] ──
type MadisonInvoiceCard = {
  type: "generate_invoice";
  templates: Array<{ id: number; customerName: string; serviceAddress: string; stripeLink: string; lineItems: unknown }>;
  customerHint?: string;
};
function MadisonCommandInvoiceCard({ card, onDismiss }: { card: MadisonInvoiceCard; onDismiss: () => void }) {
  const utils = trpc.useUtils();
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(() => {
    if (card.customerHint && card.templates.length > 0) {
      const hint = card.customerHint.toLowerCase();
      const match = card.templates.find(t => t.customerName.toLowerCase().includes(hint));
      return match?.id ?? card.templates[0]?.id ?? null;
    }
    return card.templates[0]?.id ?? null;
  });
  const today = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const [serviceDate, setServiceDate] = useState(today);
  const [result, setResult] = useState<{ id: number; invoiceNumber: number; pdfUrl: string; customerName: string; serviceDate: string; totalCents: number; customerEmail: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [toEmail, setToEmail] = useState("");
  const [editingEmail, setEditingEmail] = useState(false);
  const [emailDraft, setEmailDraft] = useState("");
  const [subject, setSubject] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const postResultMutation = trpc.opsChat.postInvoiceResult.useMutation();
  const generateMutation = trpc.invoice.generateInvoice.useMutation({
    onSuccess: (data) => {
      const customerEmail = (data as any).customerEmail ?? null;
      setResult({ id: data.id, invoiceNumber: data.invoiceNumber, pdfUrl: data.pdfUrl, customerName: data.customerName, serviceDate: data.serviceDate, totalCents: data.totalCents, customerEmail });
      if (customerEmail) setToEmail(customerEmail);
      const total = (data.totalCents / 100).toFixed(2);
      const firstName = data.customerName.split(" ")[0];
      setSubject(`Your Invoice from Maids In Black`);
      setBodyText([
        `Hi ${firstName},`,
        ``,
        `Please find your invoice attached for cleaning services on ${data.serviceDate}.`,
        ``,
        `Invoice #${data.invoiceNumber} — Total Due: $${total}`,
        ``,
        `Thank you for choosing Maids In Black!`,
        ``,
        `Maids In Black • Support@maidsinblacksupport.com • 202-888-5362 • MaidsInBlack.com`,
      ].join("\n"));
      setError(null);
    },
    onError: (e) => setError(e.message),
  });
  const sendEmailMutation = trpc.invoice.sendByEmail.useMutation({
    onSuccess: () => {
      setEmailSent(true);
      setEmailError(null);
      if (result) {
        postResultMutation.mutate(
          { customerName: result.customerName, invoiceNumber: result.invoiceNumber, totalCents: result.totalCents, serviceDate: result.serviceDate, pdfUrl: result.pdfUrl, emailSentTo: toEmail },
          { onSuccess: () => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }) }
        );
      }
    },
    onError: (e) => setEmailError(e.message),
  });
  const handleSendEmail = (invoiceId: number) => {
    sendEmailMutation.mutate({ invoiceId, toEmail: toEmail.trim() || undefined, subject: subject.trim() || undefined, bodyText: bodyText.trim() || undefined });
  };
  const selectedTemplate = card.templates.find(t => t.id === selectedTemplateId);
  const lineItems = (selectedTemplate?.lineItems as Array<{ price: number }> | null) ?? [];
  const total = lineItems.reduce((s, i) => s + (Number(i.price) || 0), 0);
  if (result) {
    return (
      <div style={{ maxWidth: 480, marginBottom: 8, marginLeft: 2, marginRight: 2 }}>
        <div style={{ background: "#fff", border: "1px solid #e7eaf0", borderRadius: 20, overflow: "hidden", boxShadow: "0 12px 30px rgba(24,32,51,.08)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "1px solid #e7eaf0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ width: 44, height: 44, borderRadius: 13, background: "#fff7ed", display: "grid", placeItems: "center", fontSize: 22 }}>🧾</div>
              <div>
                <div style={{ fontWeight: 800, fontSize: 15, color: "#172033" }}>Invoice #{result.invoiceNumber} — {result.customerName}</div>
                <div style={{ fontSize: 12, color: "#667085", marginTop: 2 }}>Total: ${(result.totalCents / 100).toFixed(2)} · {result.serviceDate}</div>
              </div>
            </div>
            <button onClick={onDismiss} style={{ background: "#f0f2f7", border: "none", borderRadius: 8, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#667085", fontSize: 14 }}>✕</button>
          </div>
          <div style={{ padding: "14px 16px" }}>
            <a href={result.pdfUrl} target="_blank" rel="noopener noreferrer" style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 16px", background: "#f97316", color: "#fff", borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: "none", marginBottom: 14 }}>
              📄 Download PDF
            </a>
            {emailSent ? (
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                <span style={{ fontSize: 13, color: "#22c55e", fontWeight: 700 }}>✓ Sent</span>
                <span style={{ fontSize: 12, color: "#6b7280" }}>to {toEmail}</span>
              </div>
            ) : (
              <div>
                {toEmail && !editingEmail ? (
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 10, padding: "8px 12px", marginBottom: 8 }}>
                      <span style={{ fontSize: 13 }}>📧</span>
                      <span style={{ flex: 1, fontSize: 12, color: "#172033", fontWeight: 500 }}>{toEmail}</span>
                      <button onClick={() => { setEmailDraft(toEmail); setEditingEmail(true); }} style={{ background: "none", border: "none", cursor: "pointer", color: "#667085", fontSize: 11, padding: "0 4px" }} title="Change email">✏️</button>
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      <label style={{ fontSize: 10, color: "#6b7280", display: "block", marginBottom: 3, textTransform: "uppercase", letterSpacing: "0.05em" }}>Subject</label>
                      <input type="text" value={subject} onChange={e => setSubject(e.target.value)} style={{ width: "100%", background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 8, color: "#172033", fontSize: 12, padding: "6px 8px", outline: "none", boxSizing: "border-box" }} />
                    </div>
                    <div style={{ marginBottom: 10 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 3 }}>
                        <label style={{ fontSize: 10, color: "#6b7280", textTransform: "uppercase", letterSpacing: "0.05em" }}>Message</label>
                        <button onClick={() => setShowPreview(p => !p)} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 10, color: "#2563eb" }}>{showPreview ? "Edit" : "Preview"}</button>
                      </div>
                      {showPreview ? (
                        <div style={{ background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 8, padding: "8px 10px", fontSize: 12, color: "#172033", whiteSpace: "pre-wrap", lineHeight: 1.6, maxHeight: 160, overflowY: "auto" }}>{bodyText}</div>
                      ) : (
                        <textarea value={bodyText} onChange={e => setBodyText(e.target.value)} rows={5} style={{ width: "100%", background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 8, color: "#172033", fontSize: 12, padding: "6px 8px", outline: "none", resize: "vertical", boxSizing: "border-box", fontFamily: "inherit", lineHeight: 1.5 }} />
                      )}
                    </div>
                    <button onClick={() => handleSendEmail(result.id)} disabled={sendEmailMutation.isPending} style={{ width: "100%", padding: "9px 0", background: sendEmailMutation.isPending ? "#9ca3af" : "#2563eb", color: "#fff", border: "none", borderRadius: 10, fontSize: 13, fontWeight: 800, cursor: sendEmailMutation.isPending ? "not-allowed" : "pointer" }}>
                      {sendEmailMutation.isPending ? "Sending…" : "Send Invoice Email"}
                    </button>
                  </div>
                ) : (
                  <div>
                    <label style={{ fontSize: 11, color: "#6b7280", display: "block", marginBottom: 4 }}>SEND TO EMAIL</label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input type="email" value={editingEmail ? emailDraft : toEmail} onChange={e => editingEmail ? setEmailDraft(e.target.value) : setToEmail(e.target.value)} placeholder="customer@email.com" autoFocus style={{ flex: 1, background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 8, color: "#172033", fontSize: 12, padding: "6px 8px", outline: "none" }} />
                      <button onClick={() => { const val = editingEmail ? emailDraft : toEmail; if (!val.trim()) return; if (editingEmail) { setToEmail(emailDraft); setEditingEmail(false); } else handleSendEmail(result.id); }} disabled={sendEmailMutation.isPending} style={{ padding: "6px 14px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}>
                        {editingEmail ? "Save" : (sendEmailMutation.isPending ? "Sending…" : "Send")}
                      </button>
                      {editingEmail && <button onClick={() => setEditingEmail(false)} style={{ background: "none", border: "none", cursor: "pointer", color: "#6b7280", fontSize: 12 }}>✕</button>}
                    </div>
                  </div>
                )}
                {emailError && <p style={{ fontSize: 11, color: "#ef4444", marginTop: 4 }}>{emailError}</p>}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div style={{ maxWidth: 480, marginBottom: 8, marginLeft: 2, marginRight: 2 }}>
      <div style={{ background: "#fff", border: "1px solid #e7eaf0", borderRadius: 20, overflow: "hidden", boxShadow: "0 12px 30px rgba(24,32,51,.08)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "1px solid #e7eaf0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ width: 44, height: 44, borderRadius: 13, background: "#fff7ed", display: "grid", placeItems: "center", fontSize: 22 }}>🧾</div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: "#172033" }}>Create Invoice</div>
              <div style={{ fontSize: 12, color: "#667085", marginTop: 2 }}>Invoice · Madison</div>
            </div>
          </div>
          <button onClick={onDismiss} style={{ background: "#f0f2f7", border: "none", borderRadius: 8, width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#667085", fontSize: 14 }}>✕</button>
        </div>
        <div style={{ padding: "14px 16px 16px" }}>
          {card.templates.length === 0 ? (
            <p style={{ fontSize: 13, color: "#f97316", margin: 0 }}>No templates found. <a href="/admin/invoices" style={{ color: "#f97316", textDecoration: "underline" }}>Create one first.</a></p>
          ) : (
            <>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.05em" }}>Customer</label>
                <select value={selectedTemplateId ?? ""} onChange={e => setSelectedTemplateId(Number(e.target.value))} style={{ width: "100%", background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 8, color: "#172033", fontSize: 13, padding: "7px 10px", outline: "none" }}>
                  {card.templates.map(t => <option key={t.id} value={t.id}>{t.customerName}</option>)}
                </select>
              </div>
              {selectedTemplate && (
                <div style={{ marginBottom: 12, fontSize: 12, color: "#6b7280" }}>{selectedTemplate.serviceAddress}</div>
              )}
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 11, fontWeight: 700, color: "#6b7280", display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.05em" }}>Service Date</label>
                <input type="text" value={serviceDate} onChange={e => setServiceDate(e.target.value)} placeholder="e.g. June 29, 2026" style={{ width: "100%", background: "#f8fafc", border: "1px solid #e7eaf0", borderRadius: 8, color: "#172033", fontSize: 13, padding: "7px 10px", outline: "none", boxSizing: "border-box" }} />
              </div>
              {total > 0 && (
                <div style={{ marginBottom: 12, fontSize: 13, color: "#6b7280" }}>Total: <b style={{ color: "#172033" }}>${total.toFixed(2)}</b></div>
              )}
              {error && <p style={{ fontSize: 12, color: "#ef4444", marginBottom: 8 }}>{error}</p>}
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => { if (!selectedTemplateId || !serviceDate.trim()) return; generateMutation.mutate({ templateId: selectedTemplateId, serviceDate: serviceDate.trim() }); }} disabled={generateMutation.isPending || !selectedTemplateId || !serviceDate.trim()} style={{ flex: 1, padding: "9px 0", background: generateMutation.isPending ? "#9ca3af" : "#f97316", color: "#fff", border: "none", borderRadius: 10, fontSize: 13, fontWeight: 800, cursor: generateMutation.isPending ? "not-allowed" : "pointer" }}>
                  {generateMutation.isPending ? "Generating…" : "Generate PDF"}
                </button>
                <button onClick={onDismiss} style={{ background: "#f0f2f7", color: "#4c556b", border: "none", borderRadius: 10, padding: "9px 13px", fontWeight: 800, cursor: "pointer", fontSize: 13 }}>Cancel</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
// ── MadisonCommandQueryResultCard — shows query results (schedule, customer info, etc.) ──
function MadisonCommandQueryResultCard({ card, onDismiss }: { card: { answer: string; status: string; undoActionId?: string | null }; onDismiss: () => void }) {
  const statusColor: Record<string, string> = {
    complete: "#34d399",
    partial: "#fbbf24",
    not_found: "#6b7280",
    ambiguous: "#a78bfa",
    error: "#f87171",
  };
  const color = statusColor[card.status] ?? "#6b7280";
  const undoMutation = trpc.aiConcierge.undoMadisonAcknowledgement.useMutation();
  const [undoState, setUndoState] = React.useState<"idle" | "loading" | "done" | "error">("idle");
  const handleUndo = async () => {
    if (!card.undoActionId || undoState !== "idle") return;
    setUndoState("loading");
    try {
      const result = await undoMutation.mutateAsync({ actionId: card.undoActionId });
      if (result.status === "reversed") { setUndoState("done"); } else { setUndoState("error"); }
    } catch { setUndoState("error"); }
  };
  return (
    <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #4f6ef7, #7c3aed)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Calendar className="w-3 h-3 text-white" />
        </div>
        <p style={{ flex: 1, fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280" }}>Operations Query</p>
        <span style={{ fontSize: 10, fontWeight: 600, color, background: `${color}22`, padding: "2px 8px", borderRadius: 10, textTransform: "capitalize", whiteSpace: "nowrap" }}>
          {card.status.replace("_", " ")}
        </span>
        <button onClick={onDismiss} style={{ marginLeft: 4, color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
      </div>
      <div style={{ padding: "12px 14px", maxHeight: 280, overflowY: "auto" }}>
        {card.answer.split("\n").filter(Boolean).map((line, i) => (
          <p key={i} style={{ fontSize: 13, color: "#c8cde8", lineHeight: 1.6, marginBottom: 4 }}>{line}</p>
        ))}
      </div>
      {card.undoActionId && (
        <div style={{ padding: "8px 14px 12px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          {undoState === "done" ? (
            <span style={{ fontSize: 12, color: "#34d399" }}>Acknowledgement reversed.</span>
          ) : undoState === "error" ? (
            <span style={{ fontSize: 12, color: "#f87171" }}>Undo failed — the window may have expired.</span>
          ) : (
            <button onClick={handleUndo} disabled={undoState === "loading"} style={{ fontSize: 12, fontWeight: 600, color: undoState === "loading" ? "#6b7280" : "#a78bfa", background: "transparent", border: "1px solid rgba(167,139,250,0.3)", borderRadius: 8, padding: "4px 12px", cursor: undoState === "loading" ? "not-allowed" : "pointer" }}>
              {undoState === "loading" ? "Undoing…" : "↩ Undo"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
// ── Group 1 read-only cards — copied from AiConcierge card views ──

// card_status
type CmdCardStatusCard = { date: string; rows: Array<{ customerName: string; cardBrand: string | null; last4: string | null; status: "on_hold" | "no_preauth" | "no_card" | "lf_on_hold" | "lf_card"; amountCents: number }> };
function MadisonCardStatusCard({ card, onDismiss }: { card: CmdCardStatusCard; onDismiss: () => void }) {
  const onHold = card.rows.filter(r => r.status === "on_hold");
  const noPreauth = card.rows.filter(r => r.status === "no_preauth");
  const noCard = card.rows.filter(r => r.status === "no_card");
  const lfOnHold = card.rows.filter(r => r.status === "lf_on_hold");
  const lfCard = card.rows.filter(r => r.status === "lf_card");
  function formatAmount(cents: number) { return `$${(cents / 100).toFixed(2)}`; }
  function formatCard(brand: string | null, last4: string | null) {
    if (!last4) return "—";
    const b = brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : "Card";
    return `${b} ···· ${last4}`;
  }
  function downloadCsv() {
    const header = "Customer,Card,Status,Amount";
    const lines = card.rows.map(r => {
      const status = r.status === "on_hold" ? `On Hold ${formatAmount(r.amountCents)}` : r.status === "no_preauth" ? "No Pre-Auth" : "No Card";
      return `"${r.customerName}","${formatCard(r.cardBrand, r.last4)}","${status}","${r.status === "on_hold" ? formatAmount(r.amountCents) : ""}"`;
    });
    const csv = [header, ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `card-status-${card.date}.csv`; a.click(); URL.revokeObjectURL(url);
  }
  const statusBadge = (row: CmdCardStatusCard["rows"][0]) => {
    if (row.status === "on_hold") return <span style={{ fontSize: 11, fontWeight: 600, color: "#34d399", background: "#34d39922", padding: "2px 7px", borderRadius: 8 }}>On Hold · {formatAmount(row.amountCents)}</span>;
    if (row.status === "no_preauth") return <span style={{ fontSize: 11, fontWeight: 600, color: "#fbbf24", background: "#fbbf2422", padding: "2px 7px", borderRadius: 8 }}>No Pre-Auth</span>;
    if (row.status === "lf_on_hold") return <span style={{ fontSize: 11, fontWeight: 600, color: "#34d399", background: "#34d39922", padding: "2px 7px", borderRadius: 8 }}>LF Hold · {formatAmount(row.amountCents)}</span>;
    if (row.status === "lf_card") return <span style={{ fontSize: 11, fontWeight: 600, color: "#fbbf24", background: "#fbbf2422", padding: "2px 7px", borderRadius: 8 }}>LF Card</span>;
    return <span style={{ fontSize: 11, fontWeight: 600, color: "#f87171", background: "#f8717122", padding: "2px 7px", borderRadius: 8 }}>No Card</span>;
  };
  return (
    <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #4f6ef7, #7c3aed)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><CreditCard className="w-3 h-3 text-white" /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280", marginBottom: 2 }}>Card Status</p>
          <p style={{ fontSize: 12, fontWeight: 600, color: "#c8cde8", marginBottom: 6 }}>{card.date} · {card.rows.length} job{card.rows.length !== 1 ? "s" : ""}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {onHold.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: "#34d399", background: "#34d39922", padding: "2px 7px", borderRadius: 8 }}>{onHold.length} on hold</span>}
            {lfOnHold.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: "#34d399", background: "#34d39922", padding: "2px 7px", borderRadius: 8 }}>{lfOnHold.length} LF hold</span>}
            {noPreauth.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: "#fbbf24", background: "#fbbf2422", padding: "2px 7px", borderRadius: 8 }}>{noPreauth.length} no pre-auth</span>}
            {lfCard.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: "#fbbf24", background: "#fbbf2422", padding: "2px 7px", borderRadius: 8 }}>{lfCard.length} LF card</span>}
            {noCard.length > 0 && <span style={{ fontSize: 11, fontWeight: 600, color: "#f87171", background: "#f8717122", padding: "2px 7px", borderRadius: 8 }}>{noCard.length} no card</span>}
          </div>
        </div>
        <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
      </div>
      <div style={{ overflowX: "auto", overflowY: "auto", maxHeight: 280 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr style={{ borderBottom: "1px solid #2a2e47" }}>{["Customer", "Card", "Status"].map(h => <th key={h} style={{ padding: "8px 14px", textAlign: "left", fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280", position: "sticky", top: 0, background: "#1a1d30", zIndex: 1 }}>{h}</th>)}</tr></thead>
          <tbody>{card.rows.map((row, i) => <tr key={i} style={{ borderBottom: i < card.rows.length - 1 ? "1px solid #2a2e4744" : undefined }}><td style={{ padding: "9px 14px", fontSize: 13, color: "#c8cde8", fontWeight: 500 }}>{row.customerName}</td><td style={{ padding: "9px 14px", fontSize: 12, color: "#8a8aaa", fontFamily: "monospace" }}>{formatCard(row.cardBrand, row.last4)}</td><td style={{ padding: "9px 14px" }}>{statusBadge(row)}</td></tr>)}</tbody>
        </table>
      </div>
      <div style={{ padding: "10px 14px", borderTop: "1px solid #2a2e47" }}>
        <button onClick={downloadCsv} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#7447f5", background: "none", border: "none", cursor: "pointer", padding: 0 }}><ExternalLink className="w-3 h-3" /> Download CSV</button>
      </div>
    </div>
  );
}

// rank_teams
type CmdTeamRatingsCard = { windowDays: number; minRatings: number; rows: Array<{ rank: number; cleanerName: string; avgRating: number; ratedJobs: number; totalJobs: number }>; excluded: number };
function MadisonTeamRatingsCard({ card, onDismiss }: { card: CmdTeamRatingsCard; onDismiss: () => void }) {
  function stars(rating: number) {
    const full = Math.floor(rating);
    const half = rating - full >= 0.5;
    return "★".repeat(full) + (half ? "½" : "") + "☆".repeat(5 - full - (half ? 1 : 0));
  }
  const medalColor = (rank: number) => rank === 1 ? "#fbbf24" : rank === 2 ? "#9ca3af" : rank === 3 ? "#cd7c3f" : "#6b7280";
  return (
    <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #fbbf24, #f59e0b)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Users className="w-3 h-3 text-white" /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280", marginBottom: 2 }}>Team Rankings</p>
          <p style={{ fontSize: 12, fontWeight: 600, color: "#c8cde8" }}>Last {card.windowDays} days · min {card.minRatings} ratings</p>
        </div>
        <span style={{ fontSize: 11, fontWeight: 600, color: "#fbbf24", background: "#fbbf2422", padding: "2px 7px", borderRadius: 8 }}>{card.rows.length} teams</span>
        <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
      </div>
      <div style={{ overflowX: "auto", overflowY: "auto", maxHeight: 280 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr style={{ borderBottom: "1px solid #2a2e47" }}>{["#", "Team", "Rating", "Jobs Rated"].map(h => <th key={h} style={{ padding: "8px 14px", textAlign: "left", fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280" }}>{h}</th>)}</tr></thead>
          <tbody>{card.rows.map((row, i) => <tr key={i} style={{ borderBottom: i < card.rows.length - 1 ? "1px solid #2a2e4744" : undefined }}><td style={{ padding: "9px 14px", fontSize: 13, fontWeight: 700, color: medalColor(row.rank) }}>{row.rank}</td><td style={{ padding: "9px 14px", fontSize: 13, color: "#c8cde8", fontWeight: 500 }}>{row.cleanerName}</td><td style={{ padding: "9px 14px", fontSize: 13, color: "#fbbf24", fontWeight: 600, whiteSpace: "nowrap" }}>{row.avgRating.toFixed(1)} <span style={{ fontSize: 11, color: "#6b7280" }}>{stars(row.avgRating)}</span></td><td style={{ padding: "9px 14px", fontSize: 12, color: "#8a8aaa" }}>{row.ratedJobs} / {row.totalJobs}</td></tr>)}</tbody>
        </table>
      </div>
      {card.excluded > 0 && <div style={{ padding: "8px 14px", borderTop: "1px solid #2a2e47", fontSize: 11, color: "#6b7280" }}>{card.excluded} team{card.excluded !== 1 ? "s" : ""} excluded (fewer than {card.minRatings} rated jobs)</div>}
    </div>
  );
}

// list_no_eta
type CmdNoEtaCard = { date: string; rows: Array<{ teamName: string; cleanerName: string; scheduledTime: string; serviceDateTime: string | null; etaStatus: "pending" | "unclear" | "no_answer"; isPastScheduled: boolean; currentJobId: number }> };
function MadisonNoEtaCard({ card, onDismiss }: { card: CmdNoEtaCard; onDismiss: () => void }) {
  const etaStatusLabel = (s: string) => {
    if (s === "no_answer") return { label: "No Answer", color: "#ef4444", bg: "#ef444422" };
    if (s === "unclear") return { label: "Unclear", color: "#f59e0b", bg: "#f59e0b22" };
    return { label: "Pending", color: "#6b7280", bg: "#6b728022" };
  };
  if (card.rows.length === 0) {
    return (
      <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
        <div style={{ background: "#1e2235", padding: "12px 14px", display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #22c55e, #16a34a)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><CheckCircle2 className="w-3 h-3 text-white" /></div>
          <p style={{ flex: 1, fontSize: 13, fontWeight: 600, color: "#c8cde8" }}>All teams have confirmed ETAs — you're good to go!</p>
          <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
        </div>
      </div>
    );
  }
  return (
    <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #f59e0b, #ef4444)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Clock className="w-3 h-3 text-white" /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280", marginBottom: 2 }}>Missing ETAs</p>
          <p style={{ fontSize: 12, fontWeight: 600, color: "#c8cde8" }}>{card.rows.length} team{card.rows.length !== 1 ? "s" : ""} without confirmed ETA</p>
        </div>
        {card.rows.some(r => r.isPastScheduled) && <span style={{ fontSize: 10, fontWeight: 700, color: "#ef4444", background: "#ef444422", padding: "2px 7px", borderRadius: 8, whiteSpace: "nowrap" }}>{card.rows.filter(r => r.isPastScheduled).length} OVERDUE</span>}
        <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
      </div>
      <div style={{ maxHeight: 280, overflowY: "auto" }}>{card.rows.map((row, i) => {
        const { label, color, bg } = etaStatusLabel(row.etaStatus);
        return (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: i < card.rows.length - 1 ? "1px solid #2a2e4744" : undefined }}>
            {row.isPastScheduled ? <span style={{ fontSize: 16, flexShrink: 0 }}>🔥</span> : <Clock className="w-4 h-4 flex-shrink-0" style={{ color: "#6b7280" }} />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: row.isPastScheduled ? "#fca5a5" : "#c8cde8", marginBottom: 1 }}>{row.teamName}</p>
              <p style={{ fontSize: 11, color: "#6b7280" }}>{row.scheduledTime}{row.isPastScheduled ? " · past scheduled time" : ""}</p>
            </div>
            <span style={{ fontSize: 11, fontWeight: 600, color, background: bg, padding: "2px 8px", borderRadius: 8, whiteSpace: "nowrap", flexShrink: 0 }}>{label}</span>
          </div>
        );
      })}</div>
    </div>
  );
}

// job_status_stream
type CmdJobStatusStreamCard = { alerts: Array<{ alertType: string; jobId: number; title: string; body: string; source: string; ts: number; resolvedAt?: number | null }>; cleanerStatuses: Array<{ id: number; cleanerName: string; status: string; label: string; emoji: string; customerName: string | null; etaLabel: string | null; issueNote: string | null; cleanerJobId: number | null; ts: number }> };
function MadisonJobStatusCard({ card, onDismiss }: { card: CmdJobStatusStreamCard; onDismiss: () => void }) {
  const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  const ALERT_STYLE: Record<string, { borderColor: string; badgeText: string; badgeColor: string; icon: string }> = {
    stale_eta:    { borderColor: "#d97706", badgeText: "ETA PASSED",  badgeColor: "#d97706", icon: "🚗" },
    noshow_alert: { borderColor: "#ef4444", badgeText: "NO CHECK-IN", badgeColor: "#ef4444", icon: "🚨" },
    late_start:   { borderColor: "#f59e0b", badgeText: "LATE START",  badgeColor: "#f59e0b", icon: "⏰" },
    issue_flag:   { borderColor: "#a78bfa", badgeText: "ISSUE",       badgeColor: "#a78bfa", icon: "⚠️" },
  };
  const STATUS_COLOR: Record<string, string> = { en_route: "#34d399", arrived: "#60a5fa", in_progress: "#a78bfa", completed: "#6b7280", issue: "#f87171" };
  const hasAlerts = card.alerts.length > 0;
  const hasStatuses = card.cleanerStatuses.length > 0;
  if (!hasAlerts && !hasStatuses) {
    return (
      <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
        <div style={{ background: "#1e2235", padding: "12px 14px", display: "flex", alignItems: "center", gap: 10 }}>
          <p style={{ flex: 1, fontSize: 13, color: "#6b7280", textAlign: "center" }}>No job activity yet today.</p>
          <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
        </div>
      </div>
    );
  }
  return (
    <div className="mb-2" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "flex-end" }}><button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button></div>
      {hasAlerts && (
        <div style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
          <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "9px 14px", display: "flex", alignItems: "center", gap: 8 }}>
            <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "#9ca3af", flex: 1 }}>Live Alerts</p>
            <span style={{ fontSize: 11, fontWeight: 700, color: "#ef4444", background: "#ef444422", padding: "1px 7px", borderRadius: 8 }}>{card.alerts.length}</span>
          </div>
          {card.alerts.map((alert, i) => {
            const s = ALERT_STYLE[alert.alertType] ?? ALERT_STYLE.noshow_alert;
            return (
              <div key={i} style={{ display: "flex", gap: 10, padding: "10px 14px", borderBottom: i < card.alerts.length - 1 ? "1px solid #2a2e4744" : undefined, borderLeft: `3px solid ${s.borderColor}` }}>
                <span style={{ fontSize: 18, lineHeight: 1, flexShrink: 0, marginTop: 1 }}>{s.icon}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                    <p style={{ fontSize: 13, fontWeight: 700, color: "#e2e8f0", lineHeight: 1.3 }}>{alert.title}</p>
                    <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: s.badgeColor, background: `${s.badgeColor}22`, padding: "1px 6px", borderRadius: 6, flexShrink: 0 }}>{s.badgeText}</span>
                  </div>
                  <p style={{ fontSize: 12, color: "#9ca3af", marginTop: 2 }}>{alert.body}</p>
                </div>
                <span style={{ fontSize: 11, color: "#6b7280", flexShrink: 0, alignSelf: "flex-start", marginTop: 2 }}>{fmtTime(alert.ts)}</span>
              </div>
            );
          })}
        </div>
      )}
      {hasStatuses && (
        <div style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
          <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "9px 14px", display: "flex", alignItems: "center", gap: 8 }}>
            <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "#9ca3af", flex: 1 }}>Team Status</p>
            <span style={{ fontSize: 11, fontWeight: 600, color: "#6b7280" }}>{card.cleanerStatuses.length} updates</span>
          </div>
          {card.cleanerStatuses.map((row, i) => {
            const dotColor = STATUS_COLOR[row.status] ?? "#6b7280";
            return (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 14px", borderBottom: i < card.cleanerStatuses.length - 1 ? "1px solid #2a2e4744" : undefined }}>
                <span style={{ fontSize: 16, flexShrink: 0 }}>{row.emoji}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <p style={{ fontSize: 13, fontWeight: 600, color: "#c8cde8" }}>{row.cleanerName}</p>
                    <span style={{ fontSize: 10, fontWeight: 700, color: dotColor, background: `${dotColor}22`, padding: "1px 6px", borderRadius: 6, textTransform: "uppercase", letterSpacing: "0.05em", flexShrink: 0 }}>{row.label}</span>
                  </div>
                  {row.customerName && <p style={{ fontSize: 11, color: "#9ca3af", marginTop: 1 }}>{row.customerName}{row.etaLabel ? ` · ETA ${row.etaLabel}` : ""}</p>}
                  {row.issueNote && <p style={{ fontSize: 11, color: "#ef4444", marginTop: 1 }}>{row.issueNote}</p>}
                </div>
                <span style={{ fontSize: 11, color: "#6b7280", flexShrink: 0 }}>{fmtTime(row.ts)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Unanswered Alarm Card ──────────────────────────────────────────────────────
// Renders a single persistent alarm card for one unanswered session.
// Created by the 5-min cron; auto-dismissed when an outbound reply is sent.
// No manual dismiss in v1 — alarm stays until the session is actually answered.
// Small helper: renders full conversation thread for a session (used by UnansweredAlarmCard)
function ConversationThread({ sessionId }: { sessionId: number | null }) {
  const { data, isLoading } = trpc.leads.getCsConversation.useQuery(
    { sessionId: sessionId! },
    { enabled: !!sessionId }
  );
  if (!sessionId) return null;
  if (isLoading) return <div style={{ padding: "8px 0", fontSize: 12, color: "#9ca3af" }}>Loading…</div>;
  let messages: Array<{ role: string; content: string; ts?: number; senderName?: string }> = [];
  try { messages = JSON.parse(data?.messageHistory ?? "[]"); } catch { /* ignore */ }
  if (messages.length === 0) return null;
  return (
    <div style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, paddingBottom: 4 }}>
      {messages.map((m, idx) => {
        const isAgent = m.role === "assistant";
        return (
          <div key={idx} style={{ display: "flex", flexDirection: "column", alignItems: isAgent ? "flex-end" : "flex-start" }}>
            {m.senderName && (
              <div style={{ fontSize: 10, color: "#9ca3af", marginBottom: 2, paddingLeft: isAgent ? 0 : 4, paddingRight: isAgent ? 4 : 0 }}>
                {m.senderName}
              </div>
            )}
            <div style={{
              maxWidth: "85%",
              background: isAgent ? "#ede9fe" : "#f3f4f6",
              color: "#1a1a2e",
              borderRadius: isAgent ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
              padding: "7px 11px",
              fontSize: 13,
              lineHeight: 1.45,
              wordBreak: "break-word",
              overflowWrap: "break-word",
            }}>
              {m.content}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function UnansweredAlarmCard({ msg, callerName, onSelectSession }: {
  msg: { id: number; body: string; metadata: string | null; lastActivityAt?: number | null };
  callerName: string;
  onSelectSession?: (sessionId: number, customerName: string) => void;
}) {
  let meta: { sessionId?: number; leadName?: string | null; lastMessagePreview?: string | null; lastCustomerMessageTs?: number | null } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
  const sessionId = typeof meta.sessionId === "number" ? meta.sessionId : null;
  const leadName = meta.leadName || "Unknown";
  // leadPhone not needed - send uses sessionId directly
  const preview = meta.lastMessagePreview || "";
  const ts = meta.lastCustomerMessageTs ?? 0;
  const utils = trpc.useUtils();
  const [ageMs, setAgeMs] = React.useState(() => ts > 0 ? Date.now() - ts : 0);
  const [replyText, setReplyText] = React.useState("");
  const [isSending, setIsSending] = React.useState(false);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [justActed, setJustActed] = React.useState<"sent" | "no_reply" | null>(null);
  const [isExpanded, setIsExpanded] = React.useState(false);
  React.useEffect(() => {
    if (!ts) return;
    const id = setInterval(() => setAgeMs(Date.now() - ts), 30_000);
    return () => clearInterval(id);
  }, [ts]);
  const fmtAge = (ms: number) => {
    const m = Math.floor(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60); const rm = m % 60;
    return rm > 0 ? `${h}h ${rm}m` : `${h}h`;
  };
  const ageMin = Math.floor(ageMs / 60000);
  const isOverdue = ageMin >= 60;
  const alarmColor = isOverdue ? "#ef4444" : "#f59e0b";
  const alarmBg = isOverdue ? "#fef2f2" : "#fffbeb";
  const alarmBorder = isOverdue ? "#fecaca" : "#fde68a";
  const sendSmsMutation = trpc.leads.sendMessage.useMutation();
  const dismissAlarmMutation = trpc.opsChat.dismissAlarmCard.useMutation({
    onSuccess: () => { utils.opsChat.listChannelMessages.invalidate({ channel: "command" }); },
  });
  const handleSend = async () => {
    if (!replyText.trim() || !sessionId || isSending) return;
    setIsSending(true);
    setSendError(null);
    try {
      await sendSmsMutation.mutateAsync({ sessionId, message: replyText.trim(), fromNumberId: "PN0wVLcpCq" });
      // Only dismiss after successful send
      await dismissAlarmMutation.mutateAsync({ msgId: msg.id, handledReason: "replied" });
      setJustActed("sent");
      setReplyText("");
    } catch (err: any) {
      setSendError(err?.message ?? "Failed to send. Try again.");
    } finally {
      setIsSending(false);
    }
  };
  const handleNoReply = async () => {
    if (isSending) return;
    setIsSending(true);
    setSendError(null);
    try {
      await dismissAlarmMutation.mutateAsync({ msgId: msg.id, handledReason: "no_reply_needed" });
      setJustActed("no_reply");
    } catch (err: any) {
      setSendError(err?.message ?? "Failed. Try again.");
    } finally {
      setIsSending(false);
    }
  };
  // After acting, return null so the card disappears immediately (invalidate removes it from list)
  if (justActed) return null;
  // accent bar + badge colors
  const accentColor = isOverdue ? "#ef4444" : "#f59e0b";
  const badgeColor = isOverdue ? "#d92d20" : "#b86600";
  const badgeBg = isOverdue ? "#fff0ef" : "#fff4dc";
  return (
    <div style={{ padding: "4px 16px" }}>
      <div style={{ background: "#fff", border: "1px solid #e7e9f0", borderRadius: 20, boxShadow: "0 8px 28px rgba(28,32,55,0.05)", overflow: "hidden" }}>
        {/* Summary row — always visible, click to expand */}
        <button
          style={{ width: "100%", border: 0, background: "transparent", padding: "16px 18px", display: "grid", gridTemplateColumns: "7px 1fr auto 22px", gap: 14, alignItems: "center", textAlign: "left" as const, cursor: "pointer" }}
          onClick={() => setIsExpanded(v => !v)}
        >
          {/* Left accent bar */}
          <span style={{ height: 43, borderRadius: 20, background: accentColor, display: "block" }} />
          {/* Name + badge + preview */}
          <span style={{ minWidth: 0 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <span style={{ fontSize: 17, fontWeight: 800, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const, color: "#18192b" }}>{leadName}</span>
              <span style={{ fontSize: 11, fontWeight: 800, padding: "5px 9px", borderRadius: 999, color: badgeColor, background: badgeBg, whiteSpace: "nowrap" as const }}>Waiting {fmtAge(ageMs)}</span>
            </span>
            {preview && <span style={{ display: "block", marginTop: 5, color: "#737b8e", fontSize: 14, whiteSpace: "nowrap" as const, overflow: "hidden", textOverflow: "ellipsis" }}>"{preview}"</span>}
          </span>
          {/* Right: no-reply button + chevron */}
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              onClick={e => { e.stopPropagation(); handleNoReply(); }}
              disabled={isSending}
              style={{ fontSize: 11, fontWeight: 800, color: "#626a79", background: "#f4f5f7", border: "1px solid #dfe2ea", borderRadius: 10, padding: "6px 10px", cursor: isSending ? "wait" : "pointer", opacity: isSending ? 0.6 : 1, whiteSpace: "nowrap" as const }}
            >✓ No reply needed</button>
            <span style={{ fontSize: 23, color: "#a5acba", transition: "transform .2s", transform: isExpanded ? "rotate(90deg)" : "none", display: "inline-block" }}>›</span>
          </span>
        </button>
        {/* Expanded detail */}
        {isExpanded && (
          <div style={{ borderTop: "1px solid #eff0f4", padding: 18 }}>
            <div style={{ display: "inline-block", fontSize: 12, fontWeight: 800, color: "#d92d20", background: "#fff1f0", border: "1px solid #ffd4d0", padding: "7px 10px", borderRadius: 999, marginBottom: 14 }}>
              🚨 UNANSWERED · {fmtAge(ageMs).toUpperCase()}
            </div>
            {/* Full conversation thread */}
            {sessionId && (
              <div style={{ marginBottom: 12 }} onClick={e => e.stopPropagation()}>
                <ConversationThread sessionId={sessionId} />
              </div>
            )}
            {/* Reply composer */}
            <textarea
              value={replyText}
              onChange={e => setReplyText(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
              placeholder={`Reply to ${leadName}…`}
              style={{ width: "100%", minHeight: 80, marginTop: 13, border: "1px solid #dfe2ea", borderRadius: 15, padding: 13, fontFamily: "inherit", fontSize: 14, outline: "none", resize: "vertical" as const, boxSizing: "border-box" as const, color: "#18192b", background: "#fff" }}
              onClick={e => e.stopPropagation()}
            />
            {sendError && (
              <div style={{ fontSize: 12, color: "#ef4444", marginTop: 6 }}>{sendError}</div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9, marginTop: 10 }}>
              <button
                onClick={e => { e.stopPropagation(); handleNoReply(); }}
                disabled={isSending}
                style={{ border: "1px solid #dfe2ea", background: "#fff", color: "#626a79", borderRadius: 12, padding: "10px 14px", fontWeight: 800, fontSize: 13, cursor: isSending ? "wait" : "pointer", opacity: isSending ? 0.6 : 1 }}
              >
                ✓ No reply needed
              </button>
              <button
                onClick={e => { e.stopPropagation(); handleSend(); }}
                disabled={isSending || !replyText.trim() || !sessionId}
                style={{ background: "#6f4cff", color: "#fff", borderRadius: 12, padding: "10px 14px", fontWeight: 800, fontSize: 13, border: "none", cursor: (isSending || !replyText.trim() || !sessionId) ? "not-allowed" : "pointer", opacity: (isSending || !replyText.trim() || !sessionId) ? 0.6 : 1, display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                {isSending ? <Loader2 style={{ width: 13, height: 13 }} className="animate-spin" /> : null}
                Send reply
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// unanswered_sms
type CmdUnansweredSmsCard = { thresholdMinutes: number; rows: Array<{ sessionId: number; leadName: string | null; leadPhone: string; lastMessagePreview: string; waitMs: number }> };
function MadisonUnansweredSmsCard({ card, onDismiss }: { card: CmdUnansweredSmsCard; onDismiss: () => void }) {
  const [resolved, setResolved] = React.useState<Set<number>>(new Set());
  const resolveSession = trpc.leads.resolveSession.useMutation({
    onMutate: ({ sessionId }) => setResolved(prev => new Set(prev).add(sessionId)),
    onError: (_err, { sessionId }) => setResolved(prev => { const s = new Set(prev); s.delete(sessionId); return s; }),
  });
  const fmtWait = (ms: number) => {
    const m = Math.floor(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) { const rm = m % 60; return rm > 0 ? `${h}h ${rm}m` : `${h}h`; }
    const d = Math.floor(h / 24); const rh = h % 24;
    return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
  };
  const waitColor = (ms: number) => {
    const m = ms / 60000;
    if (m >= 60) return { color: "#ef4444", bg: "#ef444422" };
    if (m >= 30) return { color: "#f59e0b", bg: "#f59e0b22" };
    return { color: "#6b7280", bg: "#6b728022" };
  };
  const sorted = [...card.rows].filter(r => !resolved.has(r.sessionId)).sort((a, b) => a.waitMs - b.waitMs);
  if (sorted.length === 0) {
    return (
      <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
        <div style={{ background: "#1e2235", padding: "12px 14px", display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #22c55e, #16a34a)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><CheckCircle2 className="w-3 h-3 text-white" /></div>
          <p style={{ flex: 1, fontSize: 13, fontWeight: 600, color: "#c8cde8" }}>All resolved — nice work!</p>
          <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
        </div>
      </div>
    );
  }
  return (
    <div className="mb-2" style={{ background: "#1a1d30", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ background: "#1e2235", borderBottom: "1px solid #2a2e47", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg, #f97316, #ef4444)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><MessageSquare className="w-3 h-3 text-white" /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "#6b7280", marginBottom: 2 }}>Unanswered SMS</p>
          <p style={{ fontSize: 12, fontWeight: 600, color: "#c8cde8" }}>{sorted.length} conversation{sorted.length !== 1 ? "s" : ""} waiting over {card.thresholdMinutes} min</p>
        </div>
        <button onClick={onDismiss} style={{ color: "#6b7280", background: "transparent", border: "none", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
      </div>
      <div style={{ maxHeight: 280, overflowY: "auto" }}>{sorted.map((row, i) => {
        const { color, bg } = waitColor(row.waitMs);
        const displayName = row.leadName || row.leadPhone;
        return (
          <div key={row.sessionId} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 14px", borderBottom: i < sorted.length - 1 ? "1px solid #2a2e4744" : undefined }}>
            <div style={{ width: 28, height: 28, borderRadius: "50%", background: "#2a2e47", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginTop: 2 }}><User className="w-3.5 h-3.5" style={{ color: "#6b7280" }} /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: "#c8cde8", marginBottom: 2 }}>{displayName}</p>
              {row.lastMessagePreview && <p style={{ fontSize: 12, color: "#9ca3af", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.lastMessagePreview}</p>}
            </div>
            <span style={{ fontSize: 11, fontWeight: 700, color, background: bg, padding: "2px 8px", borderRadius: 8, whiteSpace: "nowrap", flexShrink: 0 }}>{fmtWait(row.waitMs)}</span>
            <button title="Resolve" onClick={e => { e.stopPropagation(); resolveSession.mutate({ sessionId: row.sessionId }); }} style={{ background: "transparent", border: "none", cursor: "pointer", padding: "2px 4px", flexShrink: 0, opacity: 0.5 }} onMouseEnter={e => { e.currentTarget.style.opacity = "1"; }} onMouseLeave={e => { e.currentTarget.style.opacity = "0.5"; }}>
              <XCircle className="w-4 h-4" style={{ color: "#6b7280" }} />
            </button>
          </div>
        );
      })}</div>
    </div>
  );
}

// ── MadisonCallConfirmCard — ephemeral confirm card for @madison call [customer] ──
type MadisonCallConfirm = {
  type: "call_client_confirm";
  recipientName: string;
  recipientFirstName: string;
  recipientPhone: string;
  script: string;
  audience: "customer" | "cleaner";
  cleanerJobId: number;
};
type MadisonCallPending = {
  vapiCallId: string;
  recipientName: string;
  recipientPhone: string;
  script: string;
};
function todayETcc(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
function MadisonCallConfirmCard({ card, onFired, onDismiss }: { card: MadisonCallConfirm; onFired: (pending: MadisonCallPending) => void; onDismiss: () => void }) {
  const [script, setScript] = useState(card.script);
  const [fired, setFired] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  const startCall = trpc.callMatrix.startCall.useMutation({
    onSuccess: (result) => {
      setFired(true);
      const vapiCallId = result.vapiCallId ?? "";
      onFired({ vapiCallId, recipientName: card.recipientName, recipientPhone: card.recipientPhone, script });
    },
    onError: (err) => { setCallError(err.message); },
  });
  function handleCall() {
    if (fired || startCall.isPending) return;
    setCallError(null);
    startCall.mutate({
      cleanerJobId: card.cleanerJobId || 1,
      jobDate: todayETcc(),
      personName: card.recipientName,
      phone: card.recipientPhone,
      scenario: "Concierge call",
      script: script.trim(),
      audience: card.audience,
    });
  }
  return (
    <div className="mb-2 mx-1 rounded-2xl overflow-hidden" style={{ background: "#fff", border: "1px solid #e0d9f8", boxShadow: "0 4px 16px rgba(109,93,252,0.10)" }}>
      <div className="flex items-center gap-2 px-3 py-2.5" style={{ borderBottom: "1px solid #e0d9f8" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-7 h-7 rounded-full flex-shrink-0 object-cover" />
        <div className="flex items-center gap-1.5 flex-1 min-w-0">
          <span className="font-bold text-[13px]" style={{ color: "#312e81" }}>Madison</span>
          <span className="text-[10px] font-semibold" style={{ color: "#7c3aed" }}>✦ AI</span>
          <span className="ml-1 text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: "#f5f3ff", color: "#7c3aed" }}>Awaiting approval</span>
        </div>
        <button onClick={onDismiss} className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: "#f3f4f6", color: "#6b7280" }}>
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="px-3 py-3">
        <div style={{ border: "1px solid #e7eaf0", borderRadius: 14, overflow: "hidden", marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", borderBottom: "1px solid #e7eaf0", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Customer</span>
            <b style={{ textAlign: "right", color: "#172033" }}>{card.recipientName}</b>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "10px 12px", fontSize: 13 }}>
            <span style={{ color: "#667085" }}>Phone</span>
            <b style={{ textAlign: "right", color: "#172033" }}>{card.recipientPhone}</b>
          </div>
        </div>
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 6 }}>
            <Edit3 className="w-3 h-3" style={{ color: "#7447f5" }} />
            <span style={{ fontSize: 11, fontWeight: 700, color: "#6d5dfc", textTransform: "uppercase", letterSpacing: "0.08em" }}>Script</span>
          </div>
          <textarea
            value={script}
            onChange={(e) => setScript(e.target.value)}
            disabled={fired || startCall.isPending}
            rows={8}
            style={{
              width: "100%",
              background: fired ? "#f9fafb" : "#f7f5ff",
              border: "1px solid #ebe7ff",
              borderRadius: 12,
              padding: "11px 12px",
              fontSize: 13,
              color: "#172033",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              resize: "vertical",
              outline: "none",
              boxSizing: "border-box",
              lineHeight: 1.55,
              opacity: fired ? 0.6 : 1,
            }}
          />
        </div>
        {callError && <div style={{ color: "#ef4444", fontSize: 13, marginBottom: 10 }}>{callError}</div>}
        {!fired ? (
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={handleCall}
              disabled={startCall.isPending || !script.trim()}
              style={{ flex: 1, background: "#6d5dfc", color: "#fff", border: 0, borderRadius: 11, padding: "10px 13px", fontWeight: 800, fontSize: 13, cursor: startCall.isPending ? "not-allowed" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, opacity: startCall.isPending ? 0.65 : 1 }}
            >
              {startCall.isPending ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Calling…</> : <><Phone className="w-4 h-4" /> Call {card.recipientFirstName}</>}
            </button>
            <button
              onClick={onDismiss}
              style={{ background: "#f0f2f7", color: "#4c556b", border: 0, borderRadius: 11, padding: "10px 13px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div style={{ background: "#f5f3ff", border: "1px solid #ddd7ff", color: "#5b4ff7", padding: "11px 12px", borderRadius: 12, fontSize: 13, fontWeight: 700 }}>
            📞 Call placed — monitoring for result…
          </div>
        )}
      </div>
    </div>
  );
}

// ── MadisonCallPendingCard — polls callMatrix.pollCall every 5s ──────────────
function MadisonCallPendingCard({ pending, onDone }: { pending: MadisonCallPending; onDone: (result: { status: string; summary: string | null; transcript: string | null; recordingUrl: string | null; durationSeconds: number | null }) => void }) {
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);
  const { data: pollResult } = trpc.callMatrix.pollCall.useQuery(
    { vapiCallId: pending.vapiCallId },
    {
      enabled: !!pending.vapiCallId,
      refetchInterval: (query) => {
        const s = query.state.data?.status;
        return (s === "completed" || s === "voicemail" || s === "no_answer" || s === "failed") ? false : 5000;
      },
    }
  );
  const callDone = pollResult !== undefined && (pollResult.status === "completed" || pollResult.status === "voicemail" || pollResult.status === "no_answer" || pollResult.status === "failed");
  const noAnswer = pollResult?.status === "no_answer" || pollResult?.status === "failed";
  const transcript = pollResult?.transcript ?? null;
  const hasTranscript = !!transcript && transcript.trim().length > 5;
  const recordingUrl = pollResult?.recordingUrl ? proxyRecordingUrl(pollResult.recordingUrl) : null;
  // Fire onDone once when call completes
  const firedRef = useRef(false);
  useEffect(() => {
    if (callDone && !firedRef.current) {
      firedRef.current = true;
      onDoneRef.current({
        status: pollResult?.status ?? "completed",
        summary: pollResult?.summary ?? null,
        transcript: pollResult?.transcript ?? null,
        recordingUrl: pollResult?.recordingUrl ?? null,
        durationSeconds: pollResult?.durationSeconds ?? null,
      });
    }
  }, [callDone, pollResult]);
  let step2Label = "Waiting for call to complete…";
  let step2Done = false;
  let step2Failed = false;
  if (callDone) {
    if (noAnswer) { step2Failed = true; step2Label = "No answer"; }
    else if (pollResult?.status === "voicemail") { step2Done = true; step2Label = "Left voicemail"; }
    else { step2Done = true; step2Label = pollResult?.summary ? `Completed — "${pollResult.summary}"` : "Call completed"; }
  }
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  return (
    <div className="mb-2 mx-1 rounded-2xl overflow-hidden" style={{ background: "#fff", border: "1px solid #e0d9f8", boxShadow: "0 4px 16px rgba(109,93,252,0.10)" }}>
      <div className="flex items-center gap-2 px-3 py-2.5" style={{ borderBottom: "1px solid #e0d9f8" }}>
        <img src={MADISON_PHOTO} alt="Madison" className="w-7 h-7 rounded-full flex-shrink-0 object-cover" />
        <span className="font-bold text-[13px]" style={{ color: "#312e81" }}>Madison</span>
        <span className="text-[10px] font-semibold" style={{ color: "#7c3aed" }}>✦ AI</span>
        <span className="ml-1 text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: "#f5f3ff", color: "#7c3aed" }}>Calling…</span>
      </div>
      <div className="px-3 py-3 space-y-2.5">
        <div className="flex items-center gap-2.5">
          <span className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: "#ecfdf3" }}><Check className="w-3 h-3" style={{ color: "#087443" }} /></span>
          <span className="text-sm" style={{ color: "#4a4a5a" }}>Call placed to <b>{pending.recipientName}</b></span>
        </div>
        <div className="flex items-center gap-2.5">
          {step2Done ? (
            <span className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: "#ecfdf3" }}><Check className="w-3 h-3" style={{ color: "#087443" }} /></span>
          ) : step2Failed ? (
            <span className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: "#fef2f2" }}><X className="w-3 h-3" style={{ color: "#ef4444" }} /></span>
          ) : (
            <Loader2 className="w-5 h-5 animate-spin flex-shrink-0" style={{ color: "#7447f5" }} />
          )}
          <span className={`text-sm ${step2Failed ? "text-red-500" : ""}`} style={{ color: step2Failed ? undefined : "#4a4a5a" }}>{step2Label}</span>
        </div>
        {callDone && (
          <div className="pt-2 space-y-2.5" style={{ borderTop: "1px solid #e0d9f8" }}>
            {noAnswer ? (
              <div className="flex items-center gap-2 text-sm text-red-400">
                <PhoneMissed className="h-4 w-4 flex-shrink-0" /> No answer — no recording available
              </div>
            ) : (
              <AudioPlayerCC url={recordingUrl} />
            )}
            {hasTranscript && (
              <div>
                <button
                  onClick={() => setTranscriptOpen(v => !v)}
                  className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-[11px] font-bold uppercase tracking-widest transition-colors"
                  style={{ background: "rgba(255,255,255,0.7)", border: "1px solid #e5d9ea", color: "#7447f5" }}
                >
                  <span>Call transcript</span>
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-150 ${transcriptOpen ? "rotate-180" : ""}`} />
                </button>
                {transcriptOpen && (
                  <div className="mt-1.5 rounded-xl px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap" style={{ background: "rgba(255,255,255,0.7)", border: "1px solid #e5d9ea", color: "#4a4a5a" }}>{transcript}</div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const MessageList = memo(function MessageList({
  channelMsgs,
  channelLoading,
  callerName,
  onJumpToJob,
  reactionsByMsgId,
  commandSeenByMap,
  senderPhotoMap,
  unreadTagIds,
  highlightedCmdMsgId,
  cmdMsgRefMap,
  msgsContainerRef,
  threadScrollRef,
  threadBottomRef,
  toggleReactionMutation,
  claimLeadMutation,
  scrollToCmdMsg,
  openChatConvert,
  setReplyTo,
  setLightboxUrl,
  setFirstMsgDetails,
  setFirstMsgResult,
  setFirstMsgCopied,
  setFirstMsgOpen,
  setResolveIssueMessageId,
  setResolveIssueTitle,
  setResolveIssueNote,
  setResolveIssueNoteText,
  setResolveIssueOpen,
  dismissSystemCard,
  onScrollToBottom,
  setOpenThreadId,
  openThreadId,
  allThreadsOpen,
  setAllThreadsOpen,
  activeThreadCount,
  unreadThreadCount,
  leadRepliesOpen,
  setLeadRepliesOpen,
  leadReplies,
  leadRepliesCount,
  unreadLeadRepliesCount,
  onSwitchToLeadOps,
  superAlertMsgSet,
  searchOpen,
  openSearch,
  closeSearch,
  searchQuery,
  setSearchQuery,
  searchResultIdx,
  setSearchResultIdx,
  searchMatchList,
  navigateSearchResult,
  searchInputRef,
  notifMuted,
  toggleMute,
  pendingReminderCount,
  centerView,
  setCenterView,
  todayCallCount,
  emailUnreadCount,
  mentionPhoneMap,
  openCreateIssueModal,
  openIssueEngine,
  onOpenConcierge,
  onCallBack,
  onTextBack,
  onSelectOpsSession,
}: MessageListProps) {
  return (
    <>
        <div ref={threadScrollRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-6 py-4 chat-scroll-inset" onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 250) onScrollToBottom(); }}>
          <div className="flex items-center justify-between mb-4">
            {searchOpen ? (
              <div className="flex items-center gap-1.5 flex-1 min-w-0 animate-in slide-in-from-left-2 duration-200">
                <Search className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <input
                  ref={searchInputRef}
                  value={searchQuery}
                  onChange={e => { setSearchQuery(e.target.value); setSearchResultIdx(0); }}
                  onKeyDown={e => {
                    if (e.key === "Escape") closeSearch();
                    if (e.key === "Enter") navigateSearchResult(e.shiftKey ? -1 : 1);
                  }}
                  placeholder="Search messages…"
                  className="flex-1 min-w-0 text-sm bg-transparent outline-none text-slate-800 placeholder:text-slate-400"
                />
                {searchQuery && searchMatchList.length > 0 && (
                  <span className="text-[10px] text-slate-400 shrink-0 whitespace-nowrap">
                    {searchResultIdx + 1}/{searchMatchList.length}
                  </span>
                )}
                {searchQuery && searchMatchList.length === 0 && (
                  <span className="text-[10px] text-slate-400 shrink-0">No results</span>
                )}
                {searchQuery && searchMatchList.length > 0 && (
                  <>
                    <button onClick={() => navigateSearchResult(-1)} className="h-5 w-5 flex items-center justify-center rounded hover:bg-slate-100 text-slate-500" title="Previous (Shift+Enter)">
                      <ChevronLeft className="h-3 w-3" />
                    </button>
                    <button onClick={() => navigateSearchResult(1)} className="h-5 w-5 flex items-center justify-center rounded hover:bg-slate-100 text-slate-500" title="Next (Enter)">
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </>
                )}
                <button onClick={closeSearch} className="h-5 w-5 flex items-center justify-center rounded hover:bg-slate-100 text-slate-400 shrink-0" title="Close (Esc)">
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase">Conversation</p>
            )}
            <div className="flex items-center gap-1">
              {!searchOpen && pendingReminderCount > 0 && (
                <span className="flex items-center gap-1 text-[10px] font-semibold bg-sky-50 text-sky-600 border border-sky-200 rounded-full px-2 py-0.5 mr-1">
                  <Bell className="h-3 w-3" />{pendingReminderCount} reminder{pendingReminderCount !== 1 ? "s" : ""} set
                </span>
              )}
              {!searchOpen && (
                <button onClick={openSearch} title="Search messages" className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors">
                  <Search className="h-3.5 w-3.5 text-slate-400" />
                </button>
              )}
              <button onClick={toggleMute} title={notifMuted ? "Unmute notifications" : "Mute notifications"} className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors">
                {notifMuted ? <BellOff className="h-3.5 w-3.5 text-slate-400" /> : <Bell className="h-3.5 w-3.5 text-slate-400" />}
              </button>
              <button
                title="Threads"
                onClick={() => setAllThreadsOpen(true)}
                className={cn(
                  "relative h-7 w-7 flex items-center justify-center rounded-full transition-colors",
                  allThreadsOpen ? "bg-violet-50 text-violet-600" : "hover:bg-slate-100 text-slate-400"
                )}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {activeThreadCount > 0 && (
                  <span className={cn(
                    "absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full text-white text-[9px] font-bold flex items-center justify-center leading-none ring-1 ring-white",
                    unreadThreadCount > 0 ? "bg-blue-500 animate-pulse" : "bg-slate-400"
                  )}>
                    {unreadThreadCount > 0 ? (unreadThreadCount > 9 ? "9+" : unreadThreadCount) : activeThreadCount}
                  </span>
                )}
              </button>
              <button
                title="Lead Replies"
                onClick={() => setLeadRepliesOpen(!leadRepliesOpen)}
                className={cn(
                  "relative h-7 w-7 flex items-center justify-center rounded-full transition-colors",
                  leadRepliesOpen ? "bg-emerald-50 text-emerald-600" : "hover:bg-slate-100 text-slate-400"
                )}
              >
                <MessageCircle className="h-3.5 w-3.5" />
                <span className={cn(
                    "absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full text-white text-[9px] font-bold flex items-center justify-center leading-none ring-1 ring-white",
                    unreadLeadRepliesCount > 0 ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                  )}>
                    {unreadLeadRepliesCount > 0 ? (unreadLeadRepliesCount > 9 ? "9+" : unreadLeadRepliesCount) : leadRepliesCount}
                  </span>
              </button>
              <button
                title="AI Call Log"
                onClick={() => setCenterView(centerView === "calls" ? "chat" : "calls")}
                className={cn(
                  "relative h-7 w-7 flex items-center justify-center rounded-full transition-colors",
                  centerView === "calls" ? "bg-orange-50 text-orange-600" : "hover:bg-slate-100 text-slate-400"
                )}
              >
                <PhoneIncoming className="h-3.5 w-3.5" />
                {todayCallCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 bg-orange-500 text-white text-[8px] font-bold rounded-full flex items-center justify-center leading-none">
                    {todayCallCount > 9 ? "9+" : todayCallCount}
                  </span>
                )}
              </button>
              {/* AI Concierge button */}
              <button
                title="AI Operations Concierge"
                onClick={onOpenConcierge}
                className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-indigo-50 text-slate-400 hover:text-indigo-600 transition-colors"
              >
                <Bot className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div ref={msgsContainerRef} className="space-y-4" style={{ paddingBottom: '8px' }}>
            {channelLoading ? (
              <p className="text-sm text-slate-400 text-center py-8">Loading…</p>
            ) : channelMsgs.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-8">No messages yet. Start the conversation.</p>
            ) : (
              channelMsgs.map((msg) => {
                const isMine = msg.from === callerName;
                const isAlert = msg.role === "alert" || msg.role === "system";
                const isSuperAlert = superAlertMsgSet.has(msg.id);
                const isReview = msg.quickAction === "review_confirmed";
                const isCallSummary = msg.quickAction === "call_summary";
                // Parse mediaUrl — may be a JSON array of URLs or a single URL
                let mediaUrls: string[] = [];
                if (msg.mediaUrl && !isCallSummary) {
                  try { mediaUrls = JSON.parse(msg.mediaUrl); } catch { mediaUrls = [msg.mediaUrl]; }
                }

                // ── Review card (warm gold) ──────────────────────────────────────
                if (isReview) {
                  const lines = msg.body.split("\n").filter(Boolean);
                  const mainLine = lines[0] ?? "";
                  const dateLine = lines[1] ?? "";
                  const cleanMain = mainLine.replace(/\*\*/g, "").replace(/^⭐\s*/, "");
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[72%] rounded-xl overflow-hidden border border-amber-100 shadow-sm">
                        {/* Header band */}
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 border-b border-amber-100">
                          <span className="text-sm">⭐</span>
                          <span className="text-[10px] font-semibold text-amber-700 uppercase tracking-widest">Review Received</span>
                          <span className="ml-auto text-[10px] text-amber-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        {/* Body */}
                        <div className="px-3 py-2.5 bg-white">
                          <p className="text-sm font-medium text-slate-800 leading-snug">{cleanMain}</p>
                          {dateLine && (
                            <p className="text-xs text-slate-400 mt-1">{dateLine.replace(/^📅\s*/, "📅 ")}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                // Call summary — hidden per user request
                if (isCallSummary) return null;

                // ── Rating Alert card (compact dark) ─────────────────────────────
                if (msg.from === "⭐ Rating Alert" || msg.from?.includes("Rating Alert")) {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const rating = (meta.rating as number) ?? 0;
                  const starsStr = "★".repeat(rating) + "☆".repeat(5 - rating);
                  const ratingLabel = rating >= 5 ? "5-star" : rating >= 4 ? "4-star" : rating >= 3 ? "3-star" : rating >= 2 ? "2-star" : "1-star";
                  const link = (meta.link as string) ?? null;
                  const lines = msg.body.split("\n").filter(Boolean);
                  const customerLine = lines.find(l => l.startsWith("👤"))?.replace(/^👤 Customer: /, "") ?? "";
                  const jobLine = lines.find(l => l.startsWith("📍"))?.replace(/^📍 Job: /, "") ?? "";
                  const commentLine = lines.find(l => l.startsWith("💬"))?.replace(/^💬 Comment: /, "") ?? null;
                  const ratingColor = rating >= 4 ? "text-yellow-500" : rating === 3 ? "text-amber-500" : "text-red-500";
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <span className="text-[10px] text-slate-400 font-medium">★ Rating Alert · Dispatch</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className={"text-sm font-bold leading-snug " + ratingColor}>{ratingLabel} {starsStr}</p>
                          <p className="text-xs text-slate-300 mt-0.5 leading-snug">
                            {customerLine}{jobLine ? " | " + jobLine : ""}
                          </p>
                          {commentLine && <p className="text-xs text-slate-400 mt-0.5 italic">{commentLine}</p>}
                          {link && (
                            <a href={link} target="_blank" rel="noopener noreferrer" className="text-[10px] text-blue-500 hover:underline mt-1 inline-block">
                              View in Quality Dashboard →
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Customer SMS Reply card (compact dark) ────────────────────────
                if (msg.from === "📱 Customer SMS Reply" || msg.from?.includes("Customer SMS Reply")) {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const intent = (meta.intent as string) ?? "unclear";
                  const isCancellation = intent === "cancellation";
                  // Parse body: line 0 = title line, line 1 = "Customer replied...", line 2 = quoted text, line 3 = action line
                  const lines = msg.body.split("\n").filter(Boolean);
                  const titleLine = lines[0]?.replace(/^[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]\s*/u, "").replace(/\*\*/g, "") ?? "";
                  const quotedLine = lines.find(l => l.startsWith(">"))?.replace(/^>\s*"?/, "").replace(/"$/, "") ?? "";
                  const intentColor = isCancellation ? "text-red-500" : "text-amber-500";
                  const intentLabel = isCancellation ? "🚨 Cancellation" : intent === "reschedule" ? "🚨 Wants to reschedule" : "❓ Unclear Reply";
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <span className="text-[10px] text-slate-400 font-medium">📱 Customer SMS Reply · Dispatch</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className={"text-sm font-bold leading-snug " + intentColor}>{intentLabel}</p>
                          <p className="text-xs text-slate-300 font-medium mt-0.5 leading-snug">{titleLine}</p>
                          {quotedLine && (
                            <p className="text-xs text-slate-400 mt-1 leading-snug italic border-l-2 border-slate-600 pl-2">
                              "{quotedLine}"
                            </p>
                          )}
                          <p className="text-[10px] text-slate-500 mt-1.5">Review in Confirmation Calls page</p>
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── New Lead card — hidden per user request (side cards handle this now)
                if (msg.quickAction === "new_lead") return null;
                if (false && msg.quickAction === "new_lead") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const leadName = (meta.leadName as string) ?? msg.from;
                  const leadPhone = (meta.leadPhone as string) ?? "";
                  const serviceType = (meta.serviceType as string) ?? "";
                  const size = (meta.size as string) ?? "";
                  const price = (meta.price as number | string) ?? "";
                  const extrasRaw = meta.extras ?? [];
                  const extras: string[] = Array.isArray(extrasRaw)
                    ? (extrasRaw as string[])
                    : typeof extrasRaw === "string"
                      ? (() => { try { const p = JSON.parse(extrasRaw); return Array.isArray(p) ? p : [extrasRaw]; } catch { return extrasRaw ? [extrasRaw] : []; } })()
                      : [];
                  const utmSource = (meta.utmSource as string | null) ?? null;
                  const sessionId = (meta.sessionId as number | null) ?? null;
                  const arrivedAt = (meta.arrivedAt as number) ?? msg.createdAt.getTime();
                  const claimedBy = (meta.claimedBy as string | null) ?? null;
                  const claimedAt = (meta.claimedAt as number | null) ?? null;

                  const isThumbSms = utmSource === "thumbtack-sms";
                  // Build written-out headline
                  const sourceLabel = utmSource
                    ? utmSource.toLowerCase() === "widget" || utmSource.toLowerCase() === "widget form"
                      ? "Widget Form"
                      : utmSource.toLowerCase() === "google"
                        ? "Google"
                        : utmSource.toLowerCase() === "yelp"
                          ? "Yelp"
                          : utmSource
                    : null;
                  const headlineParts: string[] = [];
                  if (size) headlineParts.push(size);
                  if (serviceType) headlineParts.push(serviceType);
                  const headline = sourceLabel
                    ? `New Lead Alert: ${sourceLabel}`
                    : headlineParts.length > 0
                      ? headlineParts.join(" / ")
                      : "New Lead";
                  const detailLine = headlineParts.length > 0 ? headlineParts.join(" / ") : "";
                  const subParts = [
                    price ? `Quoted at $${price}` : null,
                    claimedBy ? `Claimed by ${claimedBy}` : "no one has claimed yet",
                  ].filter(Boolean);
                  return (
                    <div key={msg.id} className="w-full">
                      <div className={cn(
                        "w-full rounded-2xl px-5 py-4",
                        isThumbSms ? "bg-sky-50" : "bg-[#f0fdf4]"
                      )}>
                        {/* Top row: name + time inline */}
                        <div className="flex items-center gap-2 mb-2">
                          <span className="text-xs text-slate-500">{leadName}</span>
                          {leadPhone && <span className="text-xs text-slate-400">· {leadPhone}</span>}
                          <div className="flex-1" />
                          <span className="text-xs text-slate-400 shrink-0">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        {/* Headline: written-out, bold, full width */}
                        <p className="text-lg font-bold text-slate-900 leading-snug mb-1 w-full">
                          {headline}
                        </p>
                        {/* Detail line: size / service if source-based headline */}
                        {sourceLabel && detailLine && (
                          <p className="text-sm text-slate-600 mb-1">{detailLine}</p>
                        )}
                        {/* Subtext: price + claim status */}
                        <p className="text-sm text-slate-500 mb-3">{subParts.join(" · ")}</p>
                        {/* Action icons row */}
                        <div className="flex items-center gap-3">
                          {leadPhone && (
                            <a
                              href={`openphone://call?to=${leadPhone}`}
                              title={`Call ${leadName}`}
                              className="inline-flex items-center justify-center h-8 w-8 rounded-full bg-white/80 hover:bg-white text-slate-600 hover:text-slate-900 transition-colors shrink-0 shadow-sm"
                            >
                              <Phone className="h-4 w-4" />
                            </a>
                          )}
                          {sessionId && (
                            <a
                              href={`/admin/leads?session=${sessionId}&tab=sms`}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Open SMS conversation"
                              className="inline-flex items-center justify-center h-8 w-8 rounded-full bg-emerald-100 hover:bg-emerald-200 text-emerald-700 hover:text-emerald-900 transition-colors shrink-0 shadow-sm"
                            >
                              <MessageCircle className="h-4 w-4" />
                            </a>
                          )}
                          <a
                            href="https://maidsquotes-b55s3sg4.manus.space/"
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open quote generator"
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 transition-colors shrink-0 shadow-sm text-xs font-semibold"
                          >
                            <Calculator className="h-3.5 w-3.5" /> Quote
                          </a>
                          <button
                            title="Generate first outreach message for this lead"
                            onClick={() => {
                              const parts: string[] = [];
                              if (leadName)    parts.push(`Name: ${leadName}`);
                              if (leadPhone)   parts.push(`Phone: ${leadPhone}`);
                              if (serviceType) parts.push(`Service: ${serviceType}`);
                              if (size)        parts.push(`Home size: ${size}`);
                              if (price)       parts.push(`Estimated price: $${price}`);
                              if (extras.length > 0) parts.push(`Extras: ${extras.join(", ")}`);
                              setFirstMsgDetails(parts.join("\n"));
                              setFirstMsgResult("");
                              setFirstMsgCopied(false);
                              setFirstMsgOpen(true);
                            }}
                            className="inline-flex items-center justify-center h-8 w-8 rounded-full bg-violet-100 hover:bg-violet-200 text-violet-700 hover:text-violet-900 transition-colors shrink-0 shadow-sm"
                          >
                            <Wand2 className="h-4 w-4" />
                          </button>
                          <div className="flex-1" />
                          {claimedBy ? (
                            <div className="flex items-center gap-1 text-xs text-emerald-700 font-semibold">
                              <UserCheck className="h-3.5 w-3.5" />
                              <span>Claimed by {claimedBy}</span>
                              {claimedAt && (
                                <span className="text-slate-400 font-normal ml-1">at {new Date(claimedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" })}</span>
                              )}
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              className="h-8 text-xs bg-emerald-700 hover:bg-emerald-800 text-white rounded-full px-4"
                              disabled={claimLeadMutation.isPending}
                              onClick={() => claimLeadMutation.mutate({ messageId: msg.id, sessionId: sessionId ?? undefined })}
                            >
                              {claimLeadMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Claim"}
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Issue Engine Created card ─────────────────────────────────
                if (msg.quickAction === "issue_engine_created") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const ieTitle = (meta.issueTitle as string) ?? msg.body;
                  const ieNotes = (meta.notes as string | null) ?? null;
                  const ieTypeLabel = (meta.typeLabel as string) ?? "Issue";
                  const ieSeverity = (meta.severity as string) ?? "medium";
                  const sevColorMap: Record<string, string> = {
                    critical: "text-red-600", high: "text-orange-500",
                    medium: "text-amber-500", low: "text-slate-400",
                  };
                  const sevColor = sevColorMap[ieSeverity] ?? "text-amber-500";
                  const sevIconMap: Record<string, string> = {
                    critical: "🔴", high: "🟠", medium: "🟡", low: "🔵",
                  };
                  const sevIcon = sevIconMap[ieSeverity] ?? "🟡";
                  return (
                    <div key={msg.id} className="flex justify-start my-2 px-1">
                      <div className="w-full max-w-[520px] rounded-2xl overflow-hidden bg-[#0f172a] border border-slate-700 shadow-sm">
                        {/* Header row */}
                        <div className="flex items-center gap-1.5 px-4 pt-3 pb-1">
                          <span className="text-[11px] text-slate-400 font-medium">🔥 Issue Engine · Dispatch</span>
                          <span className="ml-auto text-[11px] text-slate-500 tabular-nums">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        {/* Body */}
                        <div className="px-4 pb-3">
                          <p className={`text-[15px] font-bold mb-0.5 ${sevColor}`}>
                            {sevIcon} {ieSeverity.charAt(0).toUpperCase() + ieSeverity.slice(1)} · {ieTypeLabel}
                          </p>
                          <p className="text-sm text-slate-100 font-semibold mb-1">{ieTitle}</p>
                          {ieNotes && (
                            <p className="text-xs text-slate-400 italic border-l-2 border-slate-600 pl-2 mb-2 leading-relaxed">"{ieNotes}"</p>
                          )}
                          <button
                            onClick={() => openIssueEngine((meta.issueId as number | null) ?? null)}
                            className="text-[11px] text-teal-400 hover:text-teal-300 transition"
                          >
                            View in Issue Engine →
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── General Issue card (red) ─────────────────────────────────────
                if (msg.quickAction === "general_issue") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const issTitle = (meta.issueTitle as string) ?? msg.body;
                  const issNote = (meta.issueNote as string | null) ?? null;
                  const jobTitle = (meta.jobTitle as string | null) ?? null;
                  const isResolved = !!(meta.resolvedAt);
                  return (
                    <div key={msg.id} className={cn("flex", isMine ? "justify-end" : "justify-start")}>
                      <div className={cn("max-w-[72%] rounded-xl overflow-hidden border shadow-sm", isResolved ? "border-slate-200 opacity-60" : "border-red-200")}>
                        <div className={cn("flex items-center gap-1.5 px-3 py-1.5", isResolved ? "bg-slate-400" : "bg-red-600")}>
                          <TriangleAlert className="h-3 w-3 text-red-100" />
                          <span className="text-[10px] font-semibold text-red-100 uppercase tracking-widest">{isResolved ? "Issue (Resolved)" : "Issue Raised"}</span>
                          {jobTitle && <span className="ml-1.5 text-[10px] bg-red-700 text-red-200 rounded-full px-2 py-0.5">{jobTitle}</span>}
                          <span className="ml-auto text-[10px] text-red-300">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5 bg-white">
                          <p className="text-sm font-semibold text-slate-900">{issTitle}</p>
                          {issNote && <p className="text-xs text-slate-500 mt-1 leading-relaxed">{issNote}</p>}
                          <div className="flex items-center justify-between mt-2">
                            <p className="text-[10px] text-slate-400">Raised by {msg.from}</p>
                            {!isResolved && (
                              <button
                                onClick={() => {
                                  setResolveIssueMessageId(msg.id);
                                  setResolveIssueTitle(issTitle);
                                  setResolveIssueNote(issNote ?? "");
                                  setResolveIssueNoteText("");
                                  setResolveIssueOpen(true);
                                }}
                                className="text-[10px] font-semibold text-green-600 hover:text-green-800 flex items-center gap-0.5"
                              >
                                <CheckCheck className="h-3 w-3" /> Resolve
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Reminder card (sky blue) ─────────────────────────────────────
                if (msg.quickAction === "reminder") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const remBody = (meta.reminderBody as string) ?? msg.body;
                  const setBy = (meta.setBy as string) ?? msg.from;
                  return (
                    <div key={msg.id} className={cn("flex", isMine ? "justify-end" : "justify-start")}>
                      <div className="max-w-[72%] rounded-xl overflow-hidden border border-sky-200 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-sky-600">
                          <Bell className="h-3 w-3 text-sky-100" />
                          <span className="text-[10px] font-semibold text-sky-100 uppercase tracking-widest">Reminder</span>
                          <span className="ml-auto text-[10px] text-sky-300">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5 bg-white">
                          <p className="text-sm font-medium text-slate-800">{remBody}</p>
                          <p className="text-[10px] text-slate-400 mt-1.5">Set by {setBy}</p>
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Announce Booking card (celebratory) ──────────────────────────
                if (msg.quickAction === "announce_booking") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const personName = (meta.personName as string) ?? "";
                  const amount = (meta.amount as string | null) ?? null;
                  const note = (meta.note as string | null) ?? null;
                  const bookedByAgentName = (meta.bookedByAgentName as string | null) ?? null;
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        {/* Confetti header with burst animation */}
                        <div className="relative flex items-center gap-2 px-3 py-1.5 overflow-hidden border-b border-slate-700/50">
                          {/* Glitter confetti particles — burst outward then fade */}
                          {[...Array(18)].map((_, i) => {
                            const angle = (i / 18) * 360;
                            const dist = 30 + (i % 3) * 20;
                            const tx = Math.cos((angle * Math.PI) / 180) * dist;
                            const ty = Math.sin((angle * Math.PI) / 180) * dist;
                            const colors = ["#fbbf24","#34d399","#f472b6","#60a5fa","#fb923c","#a3e635","#fff","#e879f9"];
                            const size = 3 + (i % 4);
                            return (
                              <span
                                key={i}
                                className="absolute rounded-full pointer-events-none"
                                style={{
                                  width: `${size}px`,
                                  height: `${size}px`,
                                  background: colors[i % colors.length],
                                  left: "50%",
                                  top: "50%",
                                  transform: "translate(-50%,-50%)",
                                  animation: `confetti-burst-${i % 3} ${0.6 + (i % 3) * 0.2}s ease-out ${(i * 0.04)}s both`,
                                  "--tx": `${tx}px`,
                                  "--ty": `${ty}px`,
                                } as React.CSSProperties}
                              />
                            );
                          })}
                          <PartyPopper className="h-4 w-4 text-white relative z-10" />
                          <span className="text-[10px] font-bold text-white uppercase tracking-widest relative z-10">🎉 New Booking!</span>
                          {bookedByAgentName && <span className="text-[10px] text-emerald-200 relative z-10">Booked by {bookedByAgentName}</span>}
                          <span className="ml-auto text-[10px] text-purple-200 relative z-10">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        {/* Body */}
                        <div className="px-3 py-2.5">
                          <div className="flex items-center gap-3">
                            <div className="h-9 w-9 rounded-full bg-gradient-to-br from-violet-500 to-pink-500 flex items-center justify-center text-white font-bold text-sm shrink-0">
                              {(msg.from ?? "?").charAt(0).toUpperCase()}
                            </div>
                            <div>
                              <p className="text-sm font-bold text-violet-300">Congrats to {msg.from}!</p>
                              {amount && <p className="text-sm font-semibold text-pink-300 mt-0.5">{amount}</p>}
                              {personName && <p className="text-xs text-slate-400 mt-0.5">Client: {personName}</p>}
                            </div>
                          </div>
                          {note && <p className="text-xs text-slate-400 mt-2 leading-relaxed">{note}</p>}
                          <p className="text-[10px] text-slate-500 mt-2">Announced by {msg.from}</p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── New Application (Hiring) card ─────────────────────────────────
                if (msg.quickAction === "new_application") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const appName = (meta.applicantName as string) ?? "New Applicant";
                  const appPhone = (meta.applicantPhone as string | null) ?? null;
                  const appPosition = (meta.position as string | null) ?? null;
                  const appPhoto = (meta.photoUrl as string | null) ?? null;
                  const candidateId = (meta.candidateId as number | null) ?? null;
                  const initials = appName.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[72%] rounded-xl overflow-hidden border border-amber-200 shadow-sm">
                        {/* Header */}
                        <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-700">
                          <UserPlus className="h-3 w-3 text-amber-200" />
                          <span className="text-[10px] font-semibold text-amber-100 uppercase tracking-widest">New Application</span>
                          <span className="ml-auto text-[10px] text-amber-300">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        {/* Body */}
                        <div className="px-3 py-2.5 bg-white">
                          <div className="flex items-center gap-3">
                            {/* Photo or initials avatar */}
                            {appPhoto ? (
                              <img src={appPhoto} alt={appName} className="h-10 w-10 rounded-full object-cover shrink-0 border border-amber-100" />
                            ) : (
                              <div className="h-10 w-10 rounded-full bg-gradient-to-br from-amber-400 to-orange-400 flex items-center justify-center text-white font-bold text-sm shrink-0">
                                {initials}
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="text-base font-bold text-slate-900 leading-tight">{appName}</p>
                              {appPhone && <p className="text-xs text-slate-400 mt-0.5">{appPhone}</p>}
                              {appPosition && <p className="text-xs text-amber-700 font-medium mt-0.5">{appPosition}</p>}
                            </div>
                          </div>
                          {/* Action row */}
                          <div className="flex items-center gap-2 mt-3 pt-2 border-t border-slate-100">
                            <a
                              href="/admin/hiring"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 rounded-full transition-colors"
                            >
                              <Briefcase className="h-3.5 w-3.5" />
                              View in Hiring
                            </a>

                          </div>
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Away Status card ──────────────────────────────────────────────
                if (msg.quickAction?.startsWith("away_status:")) {
                  const statusKey = msg.quickAction.split(":")[1];
                  const STATUS_MAP: Record<string, { label: string; sub: string; emoji: string; accent: string; bg: string; border: string; headerBg: string }> = {
                    away_sec: { label: "Away for a sec",  sub: "Quick break",         emoji: "☕", accent: "#92400e", bg: "#fffbeb", border: "#fde68a", headerBg: "linear-gradient(90deg,#f59e0b,#fbbf24)" },
                    lunch:    { label: "Lunch break",     sub: "Quick munch",         emoji: "🍔", accent: "#065f46", bg: "#ecfdf5", border: "#a7f3d0", headerBg: "linear-gradient(90deg,#10b981,#34d399)" },
                    back15:   { label: "Back in 15",      sub: "Short defined break", emoji: "⏰", accent: "#3730a3", bg: "#eef2ff", border: "#c7d2fe", headerBg: "linear-gradient(90deg,#6366f1,#818cf8)" },
                    eod:      { label: "Signing off",     sub: "End of day",          emoji: "🌙", accent: "#0c4a6e", bg: "#f0f9ff", border: "#bae6fd", headerBg: "linear-gradient(90deg,#0ea5e9,#38bdf8)" },
                  };
                  const s = STATUS_MAP[statusKey] ?? { label: msg.body, sub: "", emoji: "💬", accent: "#334155", bg: "#f8fafc", border: "#e2e8f0", headerBg: "#334155" };
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <span className="text-sm leading-none">{s.emoji}</span>
                          <span className="text-[10px] text-slate-400 font-medium">{s.label} · Status</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5 flex items-center gap-3">
                          <div className="h-9 w-9 rounded-full flex items-center justify-center text-white font-bold text-sm shrink-0 bg-slate-700">
                            {(msg.from ?? "?").charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <p className="text-sm font-bold text-slate-200">{msg.from}</p>
                            <p className="text-xs text-slate-400">{s.sub}</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Issue Resolved card (green) ───────────────────────────────────
                if (msg.quickAction === "issue_resolved") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const issTitle = (meta.issueTitle as string) ?? "Issue";
                  const issNote = (meta.issueNote as string | null) ?? null;
                  const jobTitle = (meta.jobTitle as string | null) ?? null;
                  const resNote = (meta.resolutionNote as string | null) ?? null;
                  const resolvedBy = (meta.resolvedBy as string) ?? msg.from;
                  return (
                    <div key={msg.id} className={cn("flex my-1 px-1", isMine ? "justify-end" : "justify-start")}>
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <CheckCheck className="h-3 w-3 text-emerald-400" />
                          <span className="text-[10px] text-slate-400 font-medium">Issue Resolved · Dispatch</span>
                          {jobTitle && <span className="ml-1.5 text-[10px] bg-slate-700 text-slate-300 rounded-full px-2 py-0.5">{jobTitle}</span>}
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <div className="rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1.5 mb-2">
                            <p className="text-[10px] font-semibold text-red-400 uppercase tracking-wide mb-0.5">Original Issue</p>
                            <p className="text-xs text-slate-300 font-medium">{issTitle}</p>
                            {issNote && <p className="text-xs text-slate-400 mt-0.5">{issNote}</p>}
                          </div>
                          {resNote && (
                            <div className="rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1.5 mb-2">
                              <p className="text-[10px] font-semibold text-emerald-400 uppercase tracking-wide mb-0.5">Resolution</p>
                              <p className="text-xs text-slate-300">{resNote}</p>
                            </div>
                          )}
                          <p className="text-[10px] text-slate-500">Resolved by {resolvedBy}</p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Follow-up Created card (violet) ─────────────────────────────
                if (msg.quickAction === "follow_up_created") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const fuName = (meta.name as string) ?? msg.body;
                  const fuType = (meta.type as string) ?? "";
                  const fuOwner = (meta.owner as string) ?? msg.from;
                  const fuPriority = (meta.priority as string) ?? "Normal";
                  const fuNextStep = (meta.nextStep as string) ?? "";
                  const fuDueLabel = (meta.dueLabel as string) ?? "";
                  const fuNote = (meta.internalNote as string | null) ?? null;
                  const priorityColor: Record<string, string> = {
                    High: "text-red-600 bg-red-50 border-red-200",
                    Normal: "text-amber-600 bg-amber-50 border-amber-200",
                    Low: "text-slate-500 bg-slate-50 border-slate-200",
                  };
                  const pClass = priorityColor[fuPriority] ?? priorityColor["Normal"];
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <ClipboardList className="h-3 w-3 text-violet-400" />
                          <span className="text-[10px] text-slate-400 font-medium">Follow-up Created · Dispatch</span>
                          {fuType && <span className="ml-1.5 text-[10px] bg-slate-700 text-slate-300 rounded-full px-2 py-0.5">{fuType}</span>}
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className="text-sm font-bold text-violet-300 leading-snug">{fuName}</p>
                          {fuNextStep && <p className="text-xs text-slate-300 mt-0.5">{fuNextStep}</p>}
                          <div className="flex items-center gap-2 mt-2 flex-wrap">
                            {fuDueLabel && (
                              <span className="text-[10px] text-slate-400 flex items-center gap-0.5">
                                <Clock className="h-3 w-3" /> {fuDueLabel}
                              </span>
                            )}
                            <span className="text-[10px] font-medium border border-slate-600 rounded-full px-2 py-0.5 text-slate-300">{fuPriority}</span>
                          </div>
                          {fuNote && <p className="text-xs text-slate-400 mt-1.5 italic">{fuNote}</p>}
                          <p className="text-[10px] text-slate-500 mt-2">Assigned to {fuOwner}</p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Call Started card ────────────────────────────────────────────────────────
                if (msg.quickAction === "call_started") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const agentName = (meta.agentName as string) ?? msg.from;
                  const direction = (meta.direction as string) ?? "incoming";
                  const dirLabel = direction === "outgoing" ? "outbound" : "inbound";
                  const callerLabel = (meta.callerLabel as string | null) ?? null;
                  return (
                    <div key={msg.id} className="flex justify-center my-1">
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-emerald-200 bg-emerald-50 shadow-sm">
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                        </span>
                        <PhoneCall className="h-3 w-3 text-emerald-600 shrink-0" />
                        <span className="text-xs font-medium text-emerald-800">
                          {agentName} {dirLabel === "outbound" ? "called" : "answered"}{callerLabel ? <> <span className="font-semibold">{callerLabel}</span></> : ""}
                        </span>
                        <span className="text-[10px] text-emerald-400">{fmtMsgTime(msg.createdAt)}</span>
                      </div>
                    </div>
                  );
                }
                // ── Call Ended card ──────────────────────────────────────────────────────────
                if (msg.quickAction === "call_ended") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const agentName = (meta.agentName as string) ?? msg.from;
                  const durationLabel = (meta.durationLabel as string | null) ?? null;
                  const direction = (meta.direction as string) ?? "incoming";
                  const dirLabel = direction === "outgoing" ? "outbound" : "inbound";
                  // callerLabel not stored in call_ended metadata; look up from call_started if needed
                  return (
                    <div key={msg.id} className="flex justify-center my-1">
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-slate-200 bg-slate-50 shadow-sm">
                        <PhoneOff className="h-3 w-3 text-slate-400 shrink-0" />
                        <span className="text-xs text-slate-600">
                          {agentName} ended {dirLabel} call{durationLabel ? <> &middot; <span className="font-medium">{durationLabel}</span></> : ""}
                        </span>
                        <span className="text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                      </div>
                    </div>
                  );
                }
                // ── Missed Call card ─────────────────────────────────────────────────────
                if (msg.quickAction === "missed_call") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const callerPhone = (meta.callerPhone as string) ?? "";
                  const phoneNumberLabel = (meta.phoneNumberLabel as string) ?? "";
                  return (
                    <div key={msg.id} className="flex justify-center my-1">
                      <a
                        href="/admin/missed-calls"
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-red-200 bg-red-50 shadow-sm hover:bg-red-100 transition-colors cursor-pointer"
                      >
                        <PhoneMissed className="h-3 w-3 text-red-500 shrink-0" />
                        <span className="text-xs text-red-700 font-medium">
                          Missed call · {callerPhone}{phoneNumberLabel ? <> &middot; {phoneNumberLabel}</> : ""}
                        </span>
                        <span className="text-[10px] text-red-400">{fmtMsgTime(msg.createdAt)}</span>
                      </a>
                    </div>
                  );
                }
                // ── Call Debrief card ────────────────────────────────────────────────────
                if (msg.quickAction === "call_debrief") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const grade = (meta.grade as string | null) ?? null;
                  const wentWell = (meta.wentWell as string | null) ?? null;
                  const improve = (meta.improve as string | null) ?? null;
                  const nextLine = (meta.nextLine as string | null) ?? null;
                  const recordingUrl = (meta.recordingUrl as string | null) ?? null;
                  const callerName = (meta.callerName as string | null) ?? null;
                  const callerPhone = (meta.callerPhone as string | null) ?? null;
                  return (
                    <CallDebriefCard
                      key={msg.id}
                      msgId={msg.id}
                      grade={grade}
                      wentWell={wentWell}
                      improve={improve}
                      nextLine={nextLine}
                      recordingUrl={recordingUrl}
                      callerName={callerName}
                      callerPhone={callerPhone}
                      createdAt={msg.createdAt}
                    />
                  );
                }
                // ── ETA Call Result card ─────────────────────────────────────────────
                if (msg.quickAction === "eta_call_result") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  return (
                    <EtaCallResultCard
                      key={msg.id}
                      cleanerName={(meta.cleanerName as string | null) ?? null}
                      customerName={(meta.customerName as string | null) ?? null}
                      scheduledTime={(meta.scheduledTime as string | null) ?? null}
                      step={(meta.step as string | null) ?? null}
                      recordingUrl={(meta.recordingUrl as string | null) ?? null}
                      transcript={(meta.transcript as string | null) ?? null}
                      resultType={((meta.resultType as string) ?? "unclear") as "success" | "no_answer" | "unclear" | "dispatcher_needed"}
                      etaTimeStr={(meta.etaTimeStr as string | null) ?? null}
                      etaStatus={(meta.etaStatus as string | null) ?? null}
                      cleanerStatement={(meta.cleanerStatement as string | null) ?? null}
                      clientNotified={!!(meta.clientNotified as boolean)}
                      clientSmsBody={(meta.clientSmsBody as string | null) ?? null}
                      createdAt={msg.createdAt}
                    />
                  );
                }
                // ── Stale ETA alert card (dark) ──────────────────────────────────
                if (msg.quickAction === "stale_eta") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const cleanerName = (meta.cleanerName as string) ?? msg.from ?? "Team";
                  const customerName = (meta.customerName as string | null) ?? null;
                  const etaStr = (meta.etaStr as string | null) ?? null;
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-amber-500/30" style={{ background: "rgba(120,53,15,0.15)" }}>
                          <TriangleAlert className="h-3 w-3 text-amber-400" />
                          <span className="text-[10px] font-semibold text-amber-400 uppercase tracking-widest">ETA Passed</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className="text-sm font-semibold text-slate-100">{cleanerName} — still on the way</p>
                          {customerName && <p className="text-xs text-slate-400 mt-0.5">For {customerName}</p>}
                          {etaStr && <p className="text-xs text-amber-400 mt-0.5">ETA was {etaStr}</p>}
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Sync watchdog alert card (amber, dismissible) ─────────────────
                // ── Sync watchdog — hidden per user request
                if (msg.quickAction === "sync_watchdog") return null;
                if (false && msg.quickAction === "sync_watchdog") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const minutesSince = (meta.minutesSince as number | null) ?? null;
                  const lastSyncStr = (meta.lastSyncStr as string | null) ?? null;
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[80%] rounded-xl overflow-hidden border border-amber-400 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-500">
                          <RefreshCw className="h-3 w-3 text-amber-100" />
                          <span className="text-[10px] font-semibold text-amber-100 uppercase tracking-widest">Sync Alert</span>
                          <span className="ml-auto text-[10px] text-amber-200">{fmtMsgTime(msg.createdAt)}</span>
                          <button
                            className="ml-1 text-amber-200 hover:text-white transition-colors"
                            title="Dismiss"
                            onClick={() => {
                              dismissSystemCard(msg.id);
                            }}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="px-3 py-2.5 bg-amber-50">
                          <p className="text-sm font-semibold text-slate-900">
                            Schedule sync overdue{minutesSince ? ` — ${minutesSince} min since last sync` : ""}
                          </p>
                          {lastSyncStr && (
                            <p className="text-xs text-amber-700 mt-0.5">Last sync: {lastSyncStr}</p>
                          )}
                          <p className="text-xs text-slate-500 mt-1">
                            Jobs added to Launch27 since the last sync may be missing from Field Management.
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Gmail re-auth required card ──────────────────────────────────────────────────────────────────────────────────
                if (msg.quickAction === "gmail_reauth_required") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const detectedAt = (meta.triggeredAt as string | null) ?? "";
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[85%] rounded-xl overflow-hidden border border-amber-400 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-500">
                          <Mail className="h-3 w-3 text-white" />
                          <span className="text-[10px] font-semibold text-white uppercase tracking-widest">Gmail Re-Authorization Required</span>
                          <span className="ml-auto text-[10px] text-amber-100">{fmtMsgTime(msg.createdAt)}</span>
                          <button className="ml-1 text-amber-100 hover:text-white transition-colors" title="Dismiss" onClick={() => dismissSystemCard(msg.id)}>
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="px-3 py-2.5 bg-amber-50">
                          <p className="text-sm font-semibold text-slate-900">OAuth token revoked by Google</p>
                          <p className="text-xs text-amber-800 mt-0.5">Real-time inbox notifications are paused. Re-authorize to restore them.</p>
                          <div className="mt-2.5 flex flex-col gap-1.5">
                            <a
                              href="https://quote.maidinblack.com/api/gmail/oauth/start"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-amber-500 hover:bg-amber-600 rounded-lg px-3 py-1.5 transition-colors w-fit"
                            >
                              <Mail className="h-3 w-3" />
                              Step 1 — Re-authorize Gmail
                            </a>
                            <a
                              href="https://quote.maidinblack.com/api/gmail/watch/setup"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-lg px-3 py-1.5 transition-colors w-fit"
                            >
                              <RefreshCw className="h-3 w-3" />
                              Step 2 — Renew watch
                            </a>
                          </div>
                          {detectedAt && <p className="text-[10px] text-slate-400 mt-2">Detected: {new Date(detectedAt).toLocaleString()}</p>}
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Portal visibility failure card (compact red alert) ───────────────────
                if (msg.quickAction === "portal_ghost") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const pgDate = (meta.date as string | null) ?? "";
                  const ghostJobCount = (meta.ghostJobCount as number | null) ?? 0;
                  const ghostJobs = (meta.ghostJobs as Array<{ jobId: number; bookingId: number; customerName: string; cleanerProfileId: number; profileName: string }> | null) ?? [];
                  const pgDateLabel = pgDate ? (() => {
                    try {
                      const [y, m, d] = pgDate.split("-").map(Number);
                      return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
                    } catch { return pgDate; }
                  })() : "";
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[85%] rounded-xl overflow-hidden border border-red-400 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600">
                          <AlertTriangle className="h-3 w-3 text-red-100" />
                          <span className="text-[10px] font-semibold text-red-100 uppercase tracking-widest">Portal Visibility Failure</span>
                          <span className="ml-auto text-[10px] text-red-200">{fmtMsgTime(msg.createdAt)}</span>
                          <button className="ml-1 text-red-200 hover:text-white transition-colors" title="Dismiss" onClick={() => dismissSystemCard(msg.id)}>
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="px-3 py-2.5 bg-red-50">
                          <p className="text-sm font-semibold text-slate-900">
                            {ghostJobCount} job{ghostJobCount !== 1 ? "s" : ""} invisible to cleaners{pgDateLabel ? ` — ${pgDateLabel}` : ""}
                          </p>
                          <p className="text-xs text-red-700 mt-0.5">Linked to ghost profiles (no portal login)</p>
                          {ghostJobs.length > 0 && (
                            <ul className="mt-2 space-y-1">
                              {ghostJobs.map((j) => (
                                <li key={j.jobId} className="flex items-center gap-1.5 text-xs text-slate-700">
                                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                                  <span className="font-medium">{j.customerName}</span>
                                  <span className="text-slate-400">#{j.jobId}</span>
                                  <span className="ml-auto text-[10px] text-slate-400 truncate max-w-[80px]">{j.profileName}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                          <p className="text-[11px] text-slate-500 mt-2">Use Portal Diagnostic in CleanerDashboard to merge ghost profiles.</p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Launch27 change by a migrated customer (owner-approved 2026-12-15) ─
                if (msg.quickAction === "launch27_change") {
                  return <Launch27ChangeCard key={msg.id} msg={msg} onDismiss={() => dismissSystemCard(msg.id)} />;
                }
                // ── Payment declined card (owner, 2026-12-16) ─────────────────────
                if (msg.quickAction === "payment_recovery") {
                  return <PaymentRecoveryCard key={msg.id} msg={msg} onDismiss={() => dismissSystemCard(msg.id)} />;
                }
                // ── Sync mismatch card (red, dismissible) ─────────────────────────
                if (msg.quickAction === "sync_mismatch") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const date = (meta.date as string | null) ?? "";
                  const l27Count = (meta.l27Count as number | null) ?? 0;
                  const dbCount = (meta.dbCount as number | null) ?? 0;
                  const missingJobs = (meta.missingJobs as Array<{ id: number; name: string; status: string }> | null) ?? [];
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[85%] rounded-xl overflow-hidden border border-red-400 shadow-sm">
                        {/* Header */}
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600">
                          <AlertTriangle className="h-3 w-3 text-red-100" />
                          <span className="text-[10px] font-semibold text-red-100 uppercase tracking-widest">Sync Mismatch</span>
                          <span className="ml-auto text-[10px] text-red-200">{fmtMsgTime(msg.createdAt)}</span>
                          <button
                            className="ml-1 text-red-200 hover:text-white transition-colors"
                            title="Dismiss"
                            onClick={() => dismissSystemCard(msg.id)}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        {/* Body */}
                        <div className="px-3 py-2.5 bg-red-50">
                          <p className="text-sm font-semibold text-slate-900">
                            {date} — Launch27 has {l27Count} job{l27Count !== 1 ? "s" : ""}, LeadFlow has {dbCount}
                          </p>
                          <p className="text-xs text-red-700 mt-0.5">
                            {missingJobs.length} job{missingJobs.length !== 1 ? "s" : ""} missing after sync
                          </p>
                          {missingJobs.length > 0 && (
                            <ul className="mt-2 space-y-1">
                              {missingJobs.map((j) => (
                                <li key={j.id} className="flex items-center gap-1.5 text-xs text-slate-700">
                                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                                  <span className="font-medium">{j.name}</span>
                                  <span className="text-slate-400">#{j.id}</span>
                                  <span className="ml-auto text-[10px] text-slate-400 capitalize">{j.status}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                          <p className="text-[11px] text-slate-500 mt-2">
                            Run a manual sync from Field Management to resolve.
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Sync OK card (green, dismissible) ───────────────────────────
                if (msg.quickAction === "sync_ok") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const date = (meta.date as string | null) ?? "";
                  const count = (meta.count as number | null) ?? 0;
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <CheckCheck className="h-3 w-3 text-emerald-400" />
                          <span className="text-[10px] text-slate-400 font-medium">Sync OK · System</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                          <button
                            className="ml-2 text-slate-500 hover:text-slate-300 transition-colors"
                            title="Dismiss"
                            onClick={() => dismissSystemCard(msg.id)}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className="text-sm font-bold text-emerald-400 leading-snug">
                            {date} — all {count} job{count !== 1 ? "s" : ""} synced
                          </p>
                          <p className="text-xs text-slate-400 mt-0.5">
                            Launch27 and LeadFlow counts match.
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Cron Error card (red, dismissible) ──────────────────────────────
                // ── Cron error — hidden per user request
                if (msg.quickAction === "cron_error") return null;
                if (false && msg.quickAction === "cron_error") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const jobName = (meta.jobName as string | null) ?? "unknown";
                  const errorMsg = (meta.errorMsg as string | null) ?? msg.body ?? "";
                  const ranAt = (meta.ranAt as string | null) ?? null;
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[80%] rounded-xl overflow-hidden border border-red-300 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600">
                          <AlertTriangle className="h-3 w-3 text-red-100" />
                          <span className="text-[10px] font-semibold text-red-100 uppercase tracking-widest">Cron Failed</span>
                          <span className="ml-auto text-[10px] text-red-200">{fmtMsgTime(msg.createdAt)}</span>
                          <button
                            className="ml-1 text-red-200 hover:text-white transition-colors"
                            title="Dismiss"
                            onClick={() => dismissSystemCard(msg.id)}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="px-3 py-2 bg-red-50">
                          <p className="text-sm font-semibold text-slate-900">{jobName}</p>
                          <p className="text-xs text-red-700 mt-0.5 break-words">{errorMsg}</p>
                          {ranAt && (
                            <p className="text-[10px] text-slate-400 mt-1">
                              {new Date(ranAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" })}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Ops Summary card (daily schedule overview) ─────────────────────
                if (msg.quickAction === "ops_summary") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const totalJobs = (meta.totalJobs as number) ?? 0;
                  const confirmed = (meta.confirmed as number) ?? 0;
                  const unconfirmed = (meta.unconfirmed as number) ?? 0;
                  const missingPhone = (meta.missingPhone as number) ?? 0;
                  const gaps = (meta.gaps as number) ?? 0;
                  const confirmedNames = (meta.confirmedNames as string[]) ?? [];
                  const unconfirmedNames = (meta.unconfirmedNames as string[]) ?? [];
                  const allGood = unconfirmed === 0 && missingPhone === 0 && gaps === 0;
                  const summaryDate = (meta.summaryDate as string) ?? "";
                  const summaryDateLabel = summaryDate
                    ? (() => {
                        try {
                          const [y, m, d] = summaryDate.split("-").map(Number);
                          return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/New_York" });
                        } catch { return summaryDate; }
                      })()
                    : "today";
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[82%] rounded-xl overflow-hidden border border-slate-300 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-700">
                          <ClipboardList className="h-3 w-3 text-slate-200" />
                          <span className="text-[10px] font-semibold text-slate-200 uppercase tracking-widest">Ops Summary</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5 bg-white">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-sm font-semibold text-slate-900">{totalJobs} job{totalJobs !== 1 ? "s" : ""} — {summaryDateLabel}</span>
                            {allGood && <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5">All confirmed 🎉</span>}
                          </div>
                          <div className="flex flex-wrap gap-2 text-xs">
                            {confirmed > 0 && (
                              <span className="flex items-center gap-1 text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5">
                                <CheckCircle2 className="h-3 w-3" />
                                {confirmed} confirmed{confirmedNames.length > 0 ? `: ${confirmedNames.join(", ")}` : ""}
                              </span>
                            )}
                            {unconfirmed > 0 && (
                              <span className="flex items-center gap-1 text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
                                <TriangleAlert className="h-3 w-3" />
                                {unconfirmed} unconfirmed{unconfirmedNames.length > 0 ? `: ${unconfirmedNames.join(", ")}` : ""}
                              </span>
                            )}
                            {missingPhone > 0 && (
                              <span className="flex items-center gap-1 text-slate-500 bg-slate-50 border border-slate-200 rounded-full px-2 py-0.5">
                                <PhoneOff className="h-3 w-3" />
                                {missingPhone} no phone
                              </span>
                            )}
                            {gaps > 0 && (
                              <span className="flex items-center gap-1 text-red-700 bg-red-50 border border-red-200 rounded-full px-2 py-0.5">
                                <TriangleAlert className="h-3 w-3" />
                                {gaps} unassigned
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Escalation flag card (unconfirmed after 8 PM call) ────────────────
                // ── Escalation flag card — hidden per user request
                if (msg.quickAction === "schedule_escalation_flag") return null;
                if (false && msg.quickAction === "schedule_escalation_flag") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const cleanerName = (meta.cleanerName as string) ?? "Unknown cleaner";
                  const cleanerPhone = (meta.cleanerPhone as string) ?? null;
                  const jobCount = Array.isArray(meta.jobIds) ? (meta.jobIds as unknown[]).length : 0;
                  const reason = (meta.reason as string) ?? "no_answer";
                  const isNoAnswer = reason === "no_answer";
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[80%] rounded-xl overflow-hidden border border-red-300 shadow-sm">
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600">
                          <PhoneOff className="h-3 w-3 text-red-100" />
                          <span className="text-[10px] font-semibold text-red-100 uppercase tracking-widest">
                            {isNoAnswer ? "No Answer" : "Did Not Confirm"}
                          </span>
                          <span className="ml-auto text-[10px] text-red-300">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5 bg-red-50">
                          <p className="text-sm font-semibold text-slate-900">
                            {cleanerName} — schedule unconfirmed
                          </p>
                          <p className="text-xs text-red-700 mt-0.5">
                            {isNoAnswer ? "Did not answer" : "Did not confirm"} after 8 PM escalation call
                            {jobCount > 0 ? ` · ${jobCount} job${jobCount !== 1 ? "s" : ""} tomorrow` : ""}
                          </p>
                          {cleanerPhone && (
                            <p className="text-xs text-slate-500 mt-1">
                              📞 Call manually: {cleanerPhone}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── SMS Undelivered alert card ─────────────────────────────────────────
                if (msg.quickAction === "sms_undelivered") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const customerName = (meta.customerName as string) ?? "Client";
                  const phone = (meta.phone as string) ?? "";
                  const step = (meta.step as string) ?? "";
                  const stepLabel = step === "client_pre_job" ? "Pre-arrival SMS"
                    : step === "client_on_the_way" ? "On-the-way SMS"
                    : step === "client_running_late" ? "Running-late SMS"
                    : "Client SMS";
                  const jobId = (meta.cleanerJobId as number | undefined) ?? msg.cleanerJobId ?? undefined;
                  return (
                    <div key={msg.id} className="w-full my-2">
                      <div className="rounded-xl border-2 border-red-400 bg-red-50 overflow-hidden shadow-sm">
                        <div className="flex items-center gap-2 px-3 py-2 bg-red-500">
                          <span className="text-white text-sm font-bold">📵 SMS Not Delivered</span>
                          <span className="ml-auto text-red-100 text-xs">{msg.createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className="text-sm font-semibold text-red-800">{stepLabel} to {customerName} was undelivered</p>
                          {phone && <p className="text-xs text-red-600 mt-0.5">Phone: {phone} — may be a landline or VoIP</p>}
                          <p className="text-xs text-red-500 mt-1 font-medium">Get an alternate mobile number and contact the client directly.</p>
                          {jobId && (
                            <button
                              onClick={() => onJumpToJob(jobId)}
                              className="mt-2 text-xs text-red-700 underline hover:text-red-900"
                            >
                              → Jump to job thread
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Skip cleaner_status cards — rendered in sidebar instead
                if (msg.quickAction === "cleaner_status") return null;
                if (msg.quickAction === "escalation_nudge") return null;
                if (msg.quickAction === "weekly_schedule") return null;
                // ── Check-in availability card ─────────────────────────────────────────
                if (msg.quickAction === "checkin_availability") {
                  let meta: { cleanerName?: string; isAvailable?: boolean; maxJobs?: number | null; note?: string | null; availabilityDate?: string } = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch {}
                  const isAvail = meta.isAvailable;
                  const jobsLabel = isAvail
                    ? `up to ${meta.maxJobs != null && meta.maxJobs >= 10 ? "4+" : meta.maxJobs ?? "?"} job${meta.maxJobs !== 1 ? "s" : ""}`
                    : null;
                  const dateLabel = meta.availabilityDate
                    ? new Date(meta.availabilityDate + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
                    : "tomorrow";
                  const timeLabel = msg.createdAt
                    ? msg.createdAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" })
                    : "";
                  return (
                    <div
                      key={msg.id}
                      ref={(el) => { if (el) cmdMsgRefMap.current.set(msg.id, el); else cmdMsgRefMap.current.delete(msg.id); }}
                      className="w-full my-1"
                    >
                      <div className={`flex items-start gap-3 px-4 py-3 rounded-2xl border-l-4 ${
                        isAvail
                          ? "bg-teal-50 border-teal-400"
                          : "bg-red-50 border-red-400"
                      }`}>
                        <span className="text-xl shrink-0 mt-0.5">{isAvail ? "✅" : "❌"}</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-slate-800">{meta.cleanerName ?? msg.from}</span>
                            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                              isAvail
                                ? "bg-teal-100 text-teal-700 border-teal-200"
                                : "bg-red-100 text-red-700 border-red-200"
                            }`}>
                              {isAvail ? `✅ Available ${dateLabel}` : `❌ Off ${dateLabel}`}
                            </span>
                            {isAvail && jobsLabel && (
                              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-teal-50 text-teal-600 border border-teal-200">
                                📋 {jobsLabel}
                              </span>
                            )}
                          </div>
                          {meta.note && (
                            <p className="text-xs text-slate-500 mt-1 italic">"{meta.note}"</p>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400 shrink-0 mt-0.5 whitespace-nowrap">{timeLabel}</span>
                      </div>
                    </div>
                  );
                }
                // ── Lead Assignment card (amber/orange) ──────────────────────────────
                if (msg.quickAction === "lead_assignment") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const laLeadName = (meta.leadName as string) ?? "Lead";
                  const laLeadPhone = (meta.leadPhone as string | null) ?? null;
                  const laAgentName = (meta.agentName as string) ?? "Agent";
                  const laAssignedByName = (meta.assignedByName as string) ?? "";
                  const laNotes = (meta.notes as string | null) ?? null;
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <Briefcase className="h-3 w-3 text-orange-400" />
                          <span className="text-[10px] text-slate-400 font-medium">Lead Assigned · Dispatch</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className="text-sm font-bold text-orange-400 leading-snug">{laLeadName}</p>
                          {laLeadPhone && <p className="text-xs text-slate-300 mt-0.5">📞 {laLeadPhone}</p>}
                          <p className="text-xs text-slate-300 mt-0.5">Assigned to <span className="font-semibold text-orange-300">{laAgentName}</span></p>
                          {laAssignedByName && <p className="text-[10px] text-slate-500 mt-0.5">By {laAssignedByName}</p>}
                          {laNotes && <p className="text-xs text-slate-400 mt-1 italic border-l-2 border-slate-600 pl-2">{laNotes}</p>}
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Voice Text Sent card ────────────────────────────────────────────────
                if (msg.quickAction === "voice_text_sent") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const vtName = (meta.contactName as string) ?? "Client";
                  const vtMsg = (meta.message as string) ?? "";
                  const vtBy = (meta.triggeredBy as string) ?? msg.from ?? "";
                  return (
                    <div key={msg.id} className="flex justify-start my-1 px-1">
                      <div className="rounded-xl overflow-hidden bg-[#0f172a] border border-slate-700" style={{ maxWidth: "480px" }}>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-700/50">
                          <MessageSquare className="h-3 w-3 text-blue-400" />
                          <span className="text-[10px] text-slate-400 font-medium">Text Sent · Dispatch</span>
                          <span className="ml-auto text-[10px] text-slate-400">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-3 py-2.5">
                          <p className="text-sm font-bold text-blue-400 leading-snug">{vtName}</p>
                          {vtMsg && (
                            <p className="text-xs text-slate-400 mt-1 leading-relaxed italic border-l-2 border-slate-600 pl-2">&ldquo;{vtMsg}&rdquo;</p>
                          )}
                          {vtBy && <p className="text-[10px] text-slate-500 mt-1.5">via voice command by {vtBy}</p>}
                        </div>
                      </div>
                    </div>
                  );
                }

                // ── Voice Call Completed card ───────────────────────────────────────────
                if (msg.quickAction === "voice_call_completed") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const vcName = (meta.contactName as string) ?? "Client";
                  const vcOutcome = (meta.outcome as string) ?? "completed";
                  const vcSummary = (meta.summary as string | null) ?? null;
                  const vcDuration = (meta.durationSeconds as number | null) ?? null;
                  const vcBy = (meta.triggeredBy as string) ?? msg.from ?? "";
                  const vcScript = (meta.script as string | null) ?? null;
                  const outcomeLabel = vcOutcome === "completed" ? "✅ Call Completed" : vcOutcome === "voicemail" ? "📬 Voicemail Left" : vcOutcome === "no_answer" ? "📵 No Answer" : "❌ Call Failed";
                  const outcomeColor = vcOutcome === "completed" ? "bg-emerald-500" : vcOutcome === "voicemail" ? "bg-violet-500" : vcOutcome === "no_answer" ? "bg-amber-500" : "bg-red-500";
                  const outcomeBorder = vcOutcome === "completed" ? "border-emerald-200" : vcOutcome === "voicemail" ? "border-violet-200" : vcOutcome === "no_answer" ? "border-amber-200" : "border-red-200";
                  const outcomeBg = vcOutcome === "completed" ? "bg-emerald-50" : vcOutcome === "voicemail" ? "bg-violet-50" : vcOutcome === "no_answer" ? "bg-amber-50" : "bg-red-50";
                  return (
                    <div key={msg.id} className="flex justify-start">
                      <div className={`max-w-[80%] rounded-xl overflow-hidden border ${outcomeBorder} shadow-sm`}>
                        <div className={`flex items-center gap-1.5 px-3 py-1.5 ${outcomeColor}`}>
                          <Phone className="h-3 w-3 text-white/80" />
                          <span className="text-[10px] font-semibold text-white/90 uppercase tracking-widest">{outcomeLabel}</span>
                          {vcDuration && <span className="text-[10px] text-white/70 ml-1">· {vcDuration}s</span>}
                          <span className="ml-auto text-[10px] text-white/70">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className={`px-3 py-2.5 ${outcomeBg}`}>
                          <p className="text-sm font-semibold text-slate-900">{vcName}</p>
                          {vcScript && (
                            <p className="text-xs text-slate-600 mt-1 leading-relaxed border-l-2 border-slate-300 pl-2 italic">&ldquo;{vcScript}&rdquo;</p>
                          )}
                          {vcSummary && (
                            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">{vcSummary}</p>
                          )}
                          {vcBy && <p className="text-[10px] text-slate-400 mt-1.5">via voice command by {vcBy}</p>}
                        </div>
                      </div>
                    </div>
                  );
                }

                if (msg.quickAction === "kudos_card") {
                  let meta: Record<string, unknown> = {};
                  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const recipientName = (meta.recipientName as string) ?? msg.body?.split("—")[0]?.trim() ?? "Team Member";
                  const recipientPhotoUrl = (meta.recipientPhotoUrl as string | null) ?? null;
                  const tagLabel = (meta.tagLabel as string) ?? "Kudos";
                  const kudosMessage = (meta.message as string) ?? msg.body ?? "";
                  const fromName = (meta.fromName as string) ?? msg.from ?? "Team";
                  const tagValue = (meta.tag as string) ?? "other";
                  const initial = (recipientName?.[0] ?? "?").toUpperCase();
                  const accentMap: Record<string, string> = {
                    nice_save: "text-emerald-300",
                    great_recovery: "text-cyan-300",
                    above_and_beyond: "text-amber-300",
                    team_player: "text-violet-300",
                    great_communication: "text-sky-300",
                    other: "text-teal-300",
                  };
                  const accentClass = accentMap[tagValue] ?? "text-teal-300";
                  return (
                    <div key={msg.id} className="flex justify-start my-2 px-1">
                      <div className="w-full max-w-[520px] rounded-2xl overflow-hidden bg-[#0f172a] border border-slate-700 shadow-sm">
                        <div className="flex items-center gap-1.5 px-4 pt-3 pb-1">
                          <span className="text-[11px] font-medium text-slate-400">🏆 Kudos</span>
                          <span className={cn("text-[11px] font-semibold", accentClass)}>· {tagLabel}</span>
                          <span className="ml-auto text-[11px] text-slate-500 tabular-nums">{fmtMsgTime(msg.createdAt)}</span>
                        </div>
                        <div className="px-4 pb-4">
                          <div className="mt-1 flex items-center gap-3">
                            {recipientPhotoUrl ? (
                              <img
                                src={recipientPhotoUrl}
                                alt={recipientName}
                                className="h-14 w-14 rounded-full object-cover ring-2 ring-white/10"
                              />
                            ) : (
                              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-700 text-lg font-bold text-white ring-2 ring-white/10">
                                {initial}
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="truncate text-base font-bold text-white">{recipientName}</p>
                              <p className="text-xs text-slate-400">Recognized in Command Chat</p>
                            </div>
                          </div>
                          <div className="mt-3 rounded-xl border border-slate-700 bg-white/[0.03] px-3 py-2.5">
                            <p className="text-sm leading-relaxed text-slate-100">{kudosMessage}</p>
                          </div>
                          <p className="mt-2 text-[11px] text-slate-400">from {fromName}</p>
                        </div>
                      </div>
                    </div>
                  );
                }
                if (msg.quickAction === "sms_to_team") {
                  const meta = (() => { try { return JSON.parse(msg.metadata ?? "{}"); } catch { return {}; } })();
                  const { teamName, phone, agentName } = meta as { teamName?: string; phone?: string; agentName?: string };
                  const fmtPhone = (p: string) => p.replace(/[^0-9]/g, "").slice(-10).replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3");
                  const tName = teamName ?? "Team";
                  const tInitials = tName.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                  const tHue = tName.split("").reduce((h: number, c: string) => ((h << 5) + h) ^ c.charCodeAt(0), 5381) % 360;
                  const senderName = agentName ?? msg.from ?? "";
                  const senderPhoto = senderPhotoMap[senderName] ?? null;
                  const senderInitials = senderName.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                  const senderHue2 = senderName.split("").reduce((h: number, c: string) => ((h << 5) + h) ^ c.charCodeAt(0), 5381) % 360;
                  const sentTime = msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }) : "";
                  return (
                    <div key={msg.id} className="flex justify-start mb-4">
                      {/* sms_to_team card — dark slate + cyan, same opt2 style */}
                      <div className="inline-flex flex-col rounded-2xl overflow-hidden shadow-lg" style={{ background: "white", border: "1px solid #e0e7ff", minWidth: "320px", boxShadow: "0 2px 16px rgba(99,102,241,0.12)" }}>
                        {/* Header: team avatar + name + badge */}
                        <div className="flex items-stretch" style={{ borderBottom: "1px solid #e0e7ff", background: "linear-gradient(135deg,#eef2ff 0%,#f5f3ff 100%)" }}>
                          {/* Team */}
                          <div className="flex items-center gap-3 px-4 py-3" style={{ flexShrink: 0 }}>
                            <div className="w-11 h-11 rounded-full flex items-center justify-center text-white font-black text-sm" style={{ background: `hsl(${tHue}, 55%, 52%)`, flexShrink: 0 }}>{tInitials}</div>
                            <div className="flex flex-col gap-1">
                              <span className="font-bold text-[15px] leading-none" style={{ whiteSpace: "nowrap", color: "#312e81" }}>{tName}</span>
                              {phone && (
                                <span className="flex items-center gap-1 text-[11px] leading-none" style={{ color: "#6366f1", whiteSpace: "nowrap" }}>
                                  <Phone className="h-3 w-3" style={{ flexShrink: 0 }} />
                                  {fmtPhone(phone)}
                                </span>
                              )}
                            </div>
                          </div>
                          {/* SMS badge */}
                          <div className="flex flex-col items-center justify-center px-4" style={{ flexShrink: 0 }}>
                            <span className="inline-flex items-center gap-1.5 font-bold text-[11px] px-3 py-1.5 rounded-full" style={{ background: "#d1fae5", border: "1.5px solid #6ee7b7", color: "#065f46", whiteSpace: "nowrap" }}>
                              <Smartphone className="h-3 w-3" />
                              SMS sent
                            </span>
                            <span className="text-[9px] mt-1" style={{ color: "#818cf8", whiteSpace: "nowrap" }}>via OpenPhone</span>
                          </div>
                        </div>
                        {/* SMS body bubble */}
                        <div className="px-4 py-3">
                          <div className="rounded-xl px-4 py-3 flex items-end justify-between gap-4" style={{ background: "#f5f3ff", border: "1px solid #ddd6fe" }}>
                            <p className="text-[14px] leading-relaxed whitespace-pre-wrap flex-1" style={{ color: "#312e81" }}>{msg.body}</p>
                            <div className="flex items-center gap-1" style={{ flexShrink: 0, color: "#a5b4fc", whiteSpace: "nowrap" }}>
                              <span className="text-[10px]">{sentTime}</span>
                              <CheckCheck className="h-3.5 w-3.5" style={{ color: "#818cf8" }} />
                            </div>
                          </div>
                        </div>
                        {/* Sender footer */}
                        <div className="flex items-center gap-2.5 px-4 pb-3" style={{ borderTop: "1px solid #f1f5f9" }}>
                          {senderPhoto ? (
                            <img src={senderPhoto} alt={senderInitials} className="w-7 h-7 rounded-full object-cover" style={{ flexShrink: 0 }} />
                          ) : (
                            <div className="w-7 h-7 rounded-full flex items-center justify-center text-white font-bold text-[10px]" style={{ background: `hsl(${senderHue2}, 55%, 52%)`, flexShrink: 0 }}>{senderInitials}</div>
                          )}
                          <div className="flex flex-col gap-0.5 pt-3">
                            <span className="text-[12px] font-semibold leading-none" style={{ color: "#4338ca", whiteSpace: "nowrap" }}>Sent by {senderName}</span>
                            {sentTime && <span className="text-[10px] leading-none" style={{ color: "#94a3b8", whiteSpace: "nowrap" }}>{new Date(msg.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} at {sentTime}</span>}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                }
                if (msg.quickAction === "sms_to_client") {
                  const meta = (() => { try { return JSON.parse(msg.metadata ?? "{}"); } catch { return {}; } })();
                  const { customerName, phone, agentName, teamName, lastJobDate } = meta as { customerName?: string; phone?: string; agentName?: string; teamName?: string | null; lastJobDate?: string | null };
                  const fmtPhone = (p: string) => p.replace(/[^0-9]/g, "").slice(-10).replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3");
                  const fmtDate = (d: string | null | undefined) => {
                    if (!d) return null;
                    const parts = d.split("-");
                    if (parts.length === 3) {
                      const dt = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
                      return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
                    }
                    return null;
                  };
                  const custAvatarUrl = phone ? getCustomerAvatarUrl(phone, customerName) : null;
                  const custName = customerName ?? "Client";
                  const custInitials = custName.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                  const custHue = custName.split("").reduce((h: number, c: string) => ((h << 5) + h) ^ c.charCodeAt(0), 5381) % 360;
                  const senderName = agentName ?? msg.from ?? "";
                  const senderPhoto = senderPhotoMap[senderName] ?? null;
                  const senderInitials = senderName.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                  const senderHue2 = senderName.split("").reduce((h: number, c: string) => ((h << 5) + h) ^ c.charCodeAt(0), 5381) % 360;
                  const sentTime = msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }) : "";
                  return (
                    <div key={msg.id} className="flex justify-start mb-4">
                      {/* Option 2: dark slate + cyan — card grows to fit content, no clipping */}
                      <div className="inline-flex flex-col rounded-2xl overflow-hidden shadow-lg" style={{ background: "white", border: "1px solid #e0e7ff", minWidth: "360px", boxShadow: "0 2px 16px rgba(99,102,241,0.12)" }}>
                        {/* Header: customer | badge | team — all shrink-0 so nothing clips */}
                        <div className="flex items-stretch" style={{ borderBottom: "1px solid #e0e7ff", background: "linear-gradient(135deg,#eef2ff 0%,#f5f3ff 100%)" }}>
                          {/* Customer */}
                          <div className="flex items-center gap-3 px-4 py-3" style={{ flexShrink: 0 }}>
                            <div className="relative" style={{ flexShrink: 0 }}>
                              {custAvatarUrl ? (
                                <img src={custAvatarUrl} alt={custInitials} className="w-11 h-11 rounded-full object-cover" />
                              ) : (
                                <div className="w-11 h-11 rounded-full flex items-center justify-center text-white font-black text-sm" style={{ background: `hsl(${custHue}, 55%, 52%)`, flexShrink: 0 }}>{custInitials}</div>
                              )}
                              <span className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-400" style={{ border: "2px solid white" }} />
                            </div>
                            <div className="flex flex-col gap-1">
                              <span className="font-bold text-[15px] leading-none" style={{ whiteSpace: "nowrap", color: "#312e81" }}>{custName}</span>
                              {phone && (
                                <span className="flex items-center gap-1 text-[11px] leading-none" style={{ color: "#6366f1", whiteSpace: "nowrap" }}>
                                  <Phone className="h-3 w-3" style={{ flexShrink: 0 }} />
                                  {fmtPhone(phone)}
                                </span>
                              )}
                            </div>
                          </div>
                          {/* SMS badge */}
                          <div className="flex flex-col items-center justify-center px-4" style={{ flexShrink: 0 }}>
                            <span className="inline-flex items-center gap-1.5 font-bold text-[11px] px-3 py-1.5 rounded-full" style={{ background: "#d1fae5", border: "1.5px solid #6ee7b7", color: "#065f46", whiteSpace: "nowrap" }}>
                              <Smartphone className="h-3 w-3" />
                              SMS sent
                            </span>
                            <span className="text-[9px] mt-1" style={{ color: "#818cf8", whiteSpace: "nowrap" }}>via OpenPhone</span>
                          </div>
                          {/* Team */}
                          {teamName && (
                            <div className="flex items-center gap-3 px-4 py-3" style={{ flexShrink: 0, borderLeft: "1px solid #e0e7ff", background: "rgba(99,102,241,0.06)" }}>
                              <img src={getTeamAvatarUrl()} alt="MIB" className="w-9 h-9 rounded-full object-cover" style={{ flexShrink: 0 }} />
                              <div className="flex flex-col gap-1">
                                <span className="font-bold uppercase tracking-widest leading-none text-[8px]" style={{ color: "#818cf8" }}>Assigned Team</span>
                                <span className="font-bold text-[13px] leading-none" style={{ whiteSpace: "nowrap", color: "#312e81" }}>{teamName}</span>
                                {lastJobDate && <span className="text-[10px] leading-none" style={{ color: "#818cf8", whiteSpace: "nowrap" }}>Last job: {fmtDate(lastJobDate)}</span>}
                              </div>
                            </div>
                          )}
                        </div>
                        {/* SMS body bubble */}
                        <div className="px-4 py-3">
                          <div className="rounded-xl px-4 py-3 flex items-end justify-between gap-4" style={{ background: "#f5f3ff", border: "1px solid #ddd6fe" }}>
                            <p className="text-[14px] leading-relaxed whitespace-pre-wrap flex-1" style={{ color: "#312e81" }}>{msg.body}</p>
                            <div className="flex items-center gap-1" style={{ flexShrink: 0, color: "#a5b4fc", whiteSpace: "nowrap" }}>
                              <span className="text-[10px]">{sentTime}</span>
                              <CheckCheck className="h-3.5 w-3.5" style={{ color: "#818cf8" }} />
                            </div>
                          </div>
                        </div>
                        {/* Sender footer */}
                        <div className="flex items-center gap-2.5 px-4 pb-3" style={{ borderTop: "1px solid #f1f5f9" }}>
                          {senderPhoto ? (
                            <img src={senderPhoto} alt={senderInitials} className="w-7 h-7 rounded-full object-cover" style={{ flexShrink: 0 }} />
                          ) : (
                            <div className="w-7 h-7 rounded-full flex items-center justify-center text-white font-bold text-[10px]" style={{ background: `hsl(${senderHue2}, 55%, 52%)`, flexShrink: 0 }}>{senderInitials}</div>
                          )}
                          <div className="flex flex-col gap-0.5 pt-3">
                            <span className="text-[12px] font-semibold leading-none" style={{ color: "#4338ca", whiteSpace: "nowrap" }}>Sent by {senderName}</span>
                            {sentTime && <span className="text-[10px] leading-none" style={{ color: "#94a3b8", whiteSpace: "nowrap" }}>{new Date(msg.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} at {sentTime}</span>}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Madison Post card ──────────────────────────────────────────────────
                if (msg.quickAction === "madison_post") { return <MadisonPostCard msg={msg} callerName={callerName} />; }
                // ── Madison Payment Result card
                if (msg.quickAction === "madison_payment_result") { return <MadisonPaymentResultCard key={msg.id} msg={msg} />; }
                if (msg.quickAction === "madison_sms_result") { return <MadisonSmsResultCard key={msg.id} msg={msg} />; }
                if (msg.quickAction === "madison_call_result") { return <MadisonCallResultCard key={msg.id} msg={msg} />; }
                if (msg.quickAction === "madison_email_result") { return <MadisonEmailResultCard key={msg.id} msg={msg} />; }
                if (msg.quickAction === "madison_invoice_result") { return <MadisonInvoiceResultCard key={msg.id} msg={msg} />; }
                // ── Unanswered Alarm card ─────────────────────────────────────────────
                if (msg.quickAction === "unanswered_alarm") {
                  return (
                    <div
                      key={`${msg.id}:${msg.lastActivityAt ?? 0}`}
                      ref={(el) => { if (el) cmdMsgRefMap.current.set(msg.id, el); else cmdMsgRefMap.current.delete(msg.id); }}
                      className={cn("w-full transition-colors duration-300", highlightedCmdMsgId === msg.id ? "bg-amber-50 rounded-2xl" : "")}
                    >
                      <UnansweredAlarmCard
                        msg={msg}
                        callerName={callerName}
                        onSelectSession={(sid, name) => {
                          onSelectOpsSession?.(sid, name);
                        }}
                      />
                    </div>
                  );
                }
                // ── Madison SMS Draft card ─────────────────────────────────────────────
                if (msg.quickAction === "madison_sms_draft") {
                  return null; // Hidden from main feed — visible in Focus view only
                  // eslint-disable-next-line no-unreachable
                  return (
                    <div
                      key={`${msg.id}:${msg.lastActivityAt ?? 0}`}
                      ref={(el) => { if (el) cmdMsgRefMap.current.set(msg.id, el); else cmdMsgRefMap.current.delete(msg.id); }}
                      className={cn("w-full transition-colors duration-300", highlightedCmdMsgId === msg.id ? "bg-amber-50 rounded-2xl" : "")}
                    >
                      <MadisonSmsDraftCard
                        msg={msg}
                        callerName={callerName}
                        compact={true}
                        onSelectSession={(sid, name) => {
                          console.log("[Operations] MadisonSmsDraftCard onSelectSession fired", { sessionId: sid, customerName: name });
                          onSelectOpsSession?.(sid, name);
                        }}
                      />
                    </div>
                  );
                }
                // ── Madison Auto-Sent card (informational, no action needed) ───────────────────────
                if (msg.quickAction === "madison_auto_sent") {
                  let autoMeta: { sessionId?: number; leadName?: string; inboundText?: string; autoReply?: string; autoSentAt?: string; autoSendConfidence?: number } = {};
                  try { autoMeta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }
                  const autoSessionId = typeof autoMeta.sessionId === "number" ? autoMeta.sessionId : null;
                  const autoName = autoMeta.leadName || "Customer";
                  const autoTs = autoMeta.autoSentAt ? new Date(autoMeta.autoSentAt) : new Date(msg.createdAt);
                  const autoTimeStr = autoTs.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                  return (
                    <div key={msg.id} style={{ padding: "4px 16px" }}>
                      <div
                        style={{ background: "#f5f3ff", border: "1px solid #ede9fe", borderRadius: 16, padding: "12px 16px", cursor: autoSessionId ? "pointer" : "default", opacity: 0.85 }}
                        onClick={() => autoSessionId && onSelectOpsSession?.(autoSessionId, autoName)}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: "#6d5cff" }}>✦ Madison replied automatically</span>
                          <span style={{ fontSize: 11, color: "#9ca3af", marginLeft: "auto" }}>Auto-sent · {autoTimeStr}</span>
                        </div>
                        <div style={{ fontSize: 13, color: "#4b5563", marginBottom: 3 }}>
                          <span style={{ fontWeight: 700 }}>{autoName}</span>: “{autoMeta.inboundText ?? ""}”
                        </div>
                        <div style={{ fontSize: 13, color: "#6d5cff" }}>
                          Madison: “{autoMeta.autoReply ?? ""}”
                        </div>
                      </div>
                    </div>
                  );
                }
                // ── Madison Email Draft card — hidden from main feed, visible in Inbox2 Email tab
                if (msg.quickAction === "madison_email_draft") {
                  return null;
                }
                // ── Madison Call Summary card ──────────────────────────────────────────
                if (msg.quickAction === "madison_call_summary") {
                  return null; // Hidden from main feed — visible in Focus view only
                  // eslint-disable-next-line no-unreachable
                  return (
                    <div
                      key={msg.id}
                      ref={(el) => { if (el) cmdMsgRefMap.current.set(msg.id, el); else cmdMsgRefMap.current.delete(msg.id); }}
                      className={cn("w-full transition-colors duration-300", highlightedCmdMsgId === msg.id ? "bg-amber-50 rounded-2xl" : "")}
                    >
                      <MadisonCallSummaryCard
                        msg={msg}
                        onCallBack={onCallBack}
                        onTextBack={onTextBack}
                        onSelectSession={(sid, name) => {
                          console.log("[Operations] MadisonCallSummaryCard selected", { sessionId: sid, customerName: name });
                          onSelectOpsSession?.(sid, name);
                        }}
                      />
                    </div>
                  );
                }
                                // ── Default bubble ─────────────────────────────────────────────────────
                {
                  const msgReactions = reactionsByMsgId[msg.id] ?? [];
                  const reactionGroups = msgReactions.reduce<Record<string, string[]>>((acc, r) => {
                    if (!acc[r.emoji]) acc[r.emoji] = [];
                    acc[r.emoji].push(r.callerName);
                    return acc;
                  }, {});
                  const authorInitial = (msg.from ?? "?")[0].toUpperCase();
                  const authorColor = senderHex(msg.from ?? "");
                  const authorPhoto = senderPhotoMap[msg.from ?? ""] ?? null;
                  const isTaggedMsg = unreadTagIds.includes(msg.id);
                  return (
                    <div
                      key={msg.id}
                      ref={(el) => { if (el) cmdMsgRefMap.current.set(msg.id, el); else cmdMsgRefMap.current.delete(msg.id); }}
                      className={cn(
                        "w-full group transition-colors duration-300",
                        highlightedCmdMsgId === msg.id ? "bg-amber-50 rounded-2xl" : "",
                        isTaggedMsg ? "border-l-4 border-amber-400 pl-2 -ml-2 rounded-r-2xl" : "",
                        msg.threadParentId ? "border-l-2 border-violet-300" : ""
                      )}
                    >
                      {/* Bubble + hover actions */}
                      <div className={"relative flex items-end gap-2 w-full" + (isMine && !isAlert ? " justify-end" : "")}>
                        {/* Avatar — left for others, right for isMine */}
                        {!isAlert && !isMine && (
                          <div className="shrink-0 self-end mb-0.5">
                            {authorPhoto ? (
                              <img src={authorPhoto} alt={msg.from} className="w-7 h-7 rounded-full object-cover border border-white shadow-sm" />
                            ) : (
                              <div className="w-7 h-7 rounded-full flex items-center justify-center text-white text-[10px] font-bold border border-white shadow-sm" style={{ background: authorColor }}>{authorInitial}</div>
                            )}
                          </div>
                        )}
                        <div className={"rounded-2xl " + (isAlert ? "max-w-[560px] px-4 py-2.5 bg-[#0f172a] text-white" : isMine ? "max-w-[75%] ml-auto px-5 py-4 bg-[#0f172a] text-white" : "w-full px-5 py-4 bg-[#f1f5f9] text-slate-900")}>
                          {/* Top row: sender label + role + time */}
                          <div className="flex items-center justify-between mb-2">
                            <span className={cn(
                              "text-xs",
                              isAlert ? "text-slate-400 font-normal" : isMine ? "text-slate-400 font-semibold" : "font-semibold"
                            )} style={{ color: isAlert || isMine ? undefined : authorColor }}>
                              {isAlert
                                ? `${msg.from}${msg.role && msg.role !== "alert" ? " · " + (msg.role === "office" ? "Office" : msg.role === "cleaner" ? "Cleaner" : "Dispatch") : ""}`
                                : isMine ? "You" : msg.from
                              }
                              {!isAlert && !isMine && (
                                <span className="font-normal text-slate-400 ml-1">
                                  · {msg.role === "alert" ? "Alert" : msg.role === "office" ? "Office" : msg.role === "cleaner" ? "Cleaner" : "Dispatch"}
                                </span>
                              )}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {isSuperAlert && (
                                <span title="Super-Alert" className="inline-flex items-center gap-0.5 rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-bold text-purple-700 border border-purple-200">
                                  <Zap className="h-2.5 w-2.5" /> SUPER
                                </span>
                              )}
                              <span className={cn("text-xs", isAlert || isMine ? "text-slate-500" : "text-slate-400")}>
                                {fmtMsgTime(msg.createdAt)}
                              </span>
                            </div>
                          </div>
                          {/* Thread reply context pill — shown when this message is a thread reply surfaced in main feed */}
                          {msg.threadParentId && (
                            <button
                              type="button"
                              onClick={() => setOpenThreadId(msg.threadParentId!)}
                              className="mb-2.5 w-full flex items-center gap-2 rounded-lg text-left group/thread"
                              style={{background:"#f5f1ff",border:"1px solid #d8ccff",borderRadius:"12px",padding:"9px 10px"}}
                            >
                              <MessageSquare className={cn("h-3.5 w-3.5 shrink-0", "text-[#673fe4]")} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className={cn("text-[10px] font-bold uppercase tracking-wider", "text-[#673fe4]")}>
                                    Thread reply
                                  </span>
                                  {msg.threadParentFrom && (
                                    <span className={cn("text-[10px]", "text-[#673fe4]")}>· {msg.threadParentFrom}</span>
                                  )}
                                </div>
                                {msg.threadParentBody && (
                                  <p className={cn("text-xs truncate mt-0.5 leading-snug", "text-[#673fe4]")}>
                                    {msg.threadParentBody.length > 80 ? msg.threadParentBody.slice(0, 80) + "…" : msg.threadParentBody}
                                  </p>
                                )}
                              </div>
                              <span className={cn(
                                "text-[10px] shrink-0 transition-colors whitespace-nowrap",
                                "text-[#673fe4] group-hover/thread:text-[#4d26d7]"
                              )}>
                                Open thread →
                              </span>
                            </button>
                          )}
                          {/* WhatsApp-style quoted block with vivid sender accent */}
                          {msg.replyToId && msg.replyToBody && (
                            <button
                              type="button"
                              onClick={() => msg.replyToId && scrollToCmdMsg(msg.replyToId)}
                              className="mb-2.5 w-full text-left cursor-pointer"
                              style={{border:"1px solid #d8ccff",background:"#f5f1ff",color:"#673fe4",borderRadius:"12px",padding:"9px 10px",fontSize:"11px",display:"block"}}
                            >
                              <p className="font-semibold mb-0.5 truncate" style={{color:"#673fe4"}}>{msg.replyToAuthor ?? "Unknown"}</p>
                              <p className="line-clamp-2 leading-snug break-words" style={{color:"#673fe4"}}>{msg.replyToBody}</p>
                              <div style={{display:"none"}} />
                            </button>
                          )}
                          {(() => {
                            const { chips, text } = renderMessageParts(msg.body, `msg-${msg.id}`, mentionPhoneMap);
                            return (
                              <>
                                {chips.length > 0 && (
                                  <div className="flex flex-col gap-2 mb-2 w-fit">
                                    {chips}
                                  </div>
                                )}
                                {text.length > 0 && (
                                  <p className={cn("leading-relaxed whitespace-pre-wrap break-words", isAlert ? "text-xl font-bold leading-snug" : "text-base")}>
                                    {text}
                                  </p>
                                )}
                              </>
                            );
                          })()}
                          {mediaUrls.length > 0 && (
                            <div className={cn("mt-2 flex flex-wrap gap-2", mediaUrls.length === 1 ? "max-w-xs" : "")}>
                              {mediaUrls.map((url, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => setLightboxUrl(url)}
                                  className="focus:outline-none"
                                >
                                  <img
                                    src={url.includes(".r2.dev/") ? `/api/media-proxy?url=${encodeURIComponent(url)}` : url}
                                    alt={`attachment-${idx}`}
                                    className="rounded-xl object-cover cursor-zoom-in hover:opacity-90 transition-opacity"
                                    style={{ width: mediaUrls.length === 1 ? "100%" : "80px", height: mediaUrls.length === 1 ? "auto" : "80px", maxWidth: "100%" }}
                                  />
                                </button>
                              ))}
                            </div>
                          )}
                          {!isAlert && (
                            <div className="flex items-center justify-end gap-1 mt-1.5">
                              <p className="text-[10px] text-slate-400">
                                {fmtMsgTime(msg.createdAt)}
                              </p>
                              {/* WhatsApp-style read receipt — only on my own messages */}
                              {isMine && (() => {
                                const seenBy = commandSeenByMap[msg.id] ?? [];
                                return (
                                  <span
                                    title={seenBy.length > 0 ? `Seen by ${seenBy.join(", ")}` : "Sent"}
                                    className="inline-flex items-center shrink-0"
                                  >
                                    {seenBy.length > 0 ? (
                                      <svg width="18" height="11" viewBox="0 0 18 11" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Seen">
                                        <path d="M1 5.5L4.5 9L10 2" stroke="#53bdeb" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                                        <path d="M5 5.5L8.5 9L14 2" stroke="#53bdeb" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                                      </svg>
                                    ) : (
                                      <svg width="12" height="11" viewBox="0 0 12 11" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Sent">
                                        <path d="M1 5.5L4.5 9L11 2" stroke="#9ca3af" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                                      </svg>
                                    )}
                                  </span>
                                );
                              })()}
                            </div>
                          )}
                          {/* Reaction pills */}
                          {Object.keys(reactionGroups).length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {Object.entries(reactionGroups).map(([emoji, names]) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  onClick={() => toggleReactionMutation.mutate({ messageId: msg.id, emoji })}
                                  title={names.join(", ")}
                                  className="flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs bg-slate-100 hover:bg-slate-200 border border-slate-200 transition"
                                >
                                  <span>{emoji}</span>
                                  <span className="text-slate-600 font-medium">{names.length}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                          {/* WhatsApp-style hover actions: Reply + quick-react strip */}
                        <div
                          className={cn(
                            "opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center gap-1 self-start mt-1",
                            isMine ? "order-first mr-1.5" : "ml-1.5"
                          )}
                        >
                          {/* Reply only shown when no thread exists on this message */}
                          {!isAlert && !(msg.replyCount && msg.replyCount > 0) && !msg.threadParentId && (
                            <button
                              onClick={() => setReplyTo({ id: msg.id, body: msg.body, author: msg.from })}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition bg-slate-100 text-slate-600 hover:bg-slate-200"
                            >
                              <ChevronDown className="h-3 w-3" />
                              <span>Reply</span>
                            </button>
                          )}
                          {/* Slack-style: Thread button — root messages only */}
                          {!isAlert && !msg.threadParentId && (
                            <button
                              onClick={() => setOpenThreadId(msg.id)}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition bg-violet-50 text-violet-600 hover:bg-violet-100 border border-violet-200"
                            >
                              <MessageSquare className="h-3 w-3" />
                              <span>{(msg.replyCount ?? 0) > 0 ? "Reply in thread" : "Thread"}</span>
                            </button>
                          )}
                          {/* Reply in thread — for thread reply messages surfaced in main feed */}
                          {!isAlert && msg.threadParentId && (
                            <button
                              onClick={() => setOpenThreadId(msg.threadParentId!)}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition bg-violet-50 text-violet-600 hover:bg-violet-100 border border-violet-200"
                            >
                              <MessageSquare className="h-3 w-3" />
                              <span>Reply in thread</span>
                            </button>
                          )}
                          <button
                            onClick={() => openCreateIssueModal(msg.body?.slice(0, 120) ?? "")}
                            className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition border border-red-200 bg-white text-red-600 hover:bg-red-50 shadow-sm"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            <span>Create Issue</span>
                          </button>
                          {!isAlert && (
                            <div className="flex gap-0.5">
                              {["👍", "❤️", "✅", "🔥"].map(e => (
                                <button
                                  key={e}
                                  type="button"
                                  onClick={() => toggleReactionMutation.mutate({ messageId: msg.id, emoji: e })}
                                  className="w-7 h-7 rounded-full flex items-center justify-center text-sm bg-slate-100 hover:bg-slate-200 transition"
                                >
                                  {e}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      {/* Reply count badge — shown below the bubble when thread has replies */}
                      {!isAlert && !msg.threadParentId && (msg.replyCount ?? 0) > 0 && (
                        <button
                          onClick={() => setOpenThreadId(msg.id)}
                          className={cn(
                            "mt-1 ml-9 flex items-center gap-1.5 text-xs font-medium text-violet-600 hover:text-violet-800 hover:bg-violet-50 px-2.5 py-1 rounded-full transition",
                            isMine ? "ml-auto mr-9" : "ml-9"
                          )}
                        >
                          <MessageSquare className="h-3 w-3" />
                          {msg.replyCount} {msg.replyCount === 1 ? "reply" : "replies"}
                        </button>
                      )}
                    </div>
                  );
                }
              })
            )}
             <div ref={threadBottomRef} />
          </div>
        </div>
    </>
  );
});

// ── MadisonCallSummaryCard ──────────────────────────────────────────────────
export function MadisonCallSummaryCard({
  msg,
  onCallBack,
  onTextBack,
  onSelectSession,
  onActed,
}: {
  msg: { id: number; body: string; metadata: string | null; mediaUrl?: string | null; createdAt: string | Date };
  onCallBack: (name: string, phone: string, msgId: number) => void;
  onTextBack: (name: string, phone: string, msgId: number) => void;
  onSelectSession?: (sessionId: number, customerName: string) => void;
  onActed?: () => void;
}) {
  const [showTranscript, setShowTranscript] = useState(false);
  const [justActed, setJustActed] = useState<"called" | "texted" | "dismissed" | null>(null);
  const utils = trpc.useUtils();
  const { user: currentUser } = useAuth();
  const dismissCallCardMutation = trpc.opsChat.markCallCardActed.useMutation({
    onSuccess: (_data, vars) => {
      const action = vars.action as string;
      setJustActed(action === "call" ? "called" : action === "text" ? "texted" : "dismissed");
      utils.opsChat.getUnresolvedMadisonCount.invalidate();
      setTimeout(() => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }), 4000);
      onActed?.();
    },
  });
  const handleDismiss = () => {
    dismissCallCardMutation.mutate({ msgId: msg.id, action: "dismiss", actedBy: currentUser?.name ?? "Agent" });
  };
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";

  let meta: {
    vapiCallId?: string;
    sessionId?: number | null;
    callerPhone?: string | null;
    callerName?: string | null;
    durationSeconds?: number;
    durationDisplay?: string;
    outcome?: string;
    intentSummary?: string;
    transcript?: string | null;
    recordingUrl?: string | null;
    actedBy?: string | null;
    actedAction?: "call" | "text" | null;
    actedAt?: string | null;
  } = {};
  try { meta = JSON.parse(msg.metadata ?? "{}"); } catch { /* ignore */ }

  const callerName = meta.callerName ?? null;
  const callerPhone = meta.callerPhone ?? null;
  const durationDisplay = meta.durationDisplay ?? "";
  const outcome = meta.outcome ?? "";

  // DB lookup for caller name when Vapi didn't collect one (hang-ups, short calls)
  const { data: clientProfile } = trpc.leads.getClientProfile.useQuery(
    { phone: callerPhone! },
    { enabled: !!callerPhone && !callerName, staleTime: 60_000, refetchOnWindowFocus: false }
  );
  const resolvedName = callerName ?? clientProfile?.name ?? null;

  // Notify parent when this card is clicked so Operations panel can show missions for this session
  const handleCardClick = () => {
    if (meta.sessionId && onSelectSession) {
      onSelectSession(meta.sessionId as number, resolvedName ?? callerPhone ?? "Unknown");
    }
  };
  const actedBy = meta.actedBy ?? null;
  const actedAction = meta.actedAction ?? null;
  const intentSummary = meta.intentSummary ?? "Called but left no details.";
  const transcript = meta.transcript ?? null;
  const recordingUrl = meta.recordingUrl ?? msg.mediaUrl ?? null;
  const msgTime = fmtMsgTime(new Date(msg.createdAt));

  const outcomeBadge = (() => {
    if (outcome === "booked") return { label: "Booked ✔", bg: "#eef8f2", color: "#157c5a" };
    if (outcome === "quote_given") return { label: "Quote given", bg: "#eff6ff", color: "#1d4ed8" };
    if (outcome === "callback_requested") return { label: "Callback requested", bg: "#fef3c7", color: "#92400e" };
    if (outcome === "faq_answered") return { label: "FAQ answered", bg: "#f0fdf4", color: "#166534" };
    if (outcome === "transferred") return { label: "Transferred", bg: "#f5f3ff", color: "#6d28d9" };
    return { label: "Call complete", bg: "#f0fdf4", color: "#166534" };
  })();

  // Always show name (resolved or phone fallback) + always show phone alongside
  const displayName = resolvedName ?? callerPhone ?? "Unknown caller";
  const callLabel = resolvedName ? resolvedName.split(" ")[0] : "Customer";

  // ── Confirmation flash before card disappears ──
  if (justActed) {
    const label = justActed === "called" ? "📞 Called — Madison is following up"
      : justActed === "texted" ? "💬 Texted — Madison is following up"
      : "Dismissed";
    const isPositive = justActed !== "dismissed";
    return (
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            width: "100%",
            background: isPositive ? "#f0fdf4" : "#fafafa",
            border: `1px solid ${isPositive ? "#bbf7d0" : "#e5e7eb"}`,
            borderRadius: 20,
            padding: "18px 20px",
            display: "flex",
            alignItems: "center",
            gap: 12,
          }}>
            <span style={{ fontSize: 22 }}>{isPositive ? "✅" : "✕"}</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, color: isPositive ? "#15803d" : "#6b7280" }}>{label}</div>
              <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 2 }}>This card will clear in a moment…</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "4px 16px", cursor: meta.sessionId ? "pointer" : "default" }}
      onClick={handleCardClick}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          width: "100%",
          background: "#fff",
          border: "1px solid #ebe8fb",
          borderRadius: 20,
          boxShadow: "0 4px 24px rgba(30,30,60,0.08)",
          overflow: "hidden",
          opacity: actedBy ? 0.55 : 1,
          transition: "opacity 0.2s",
        }}>
          {/* Header */}
          <div style={{ display: "flex", gap: 12, padding: "16px 18px 12px" }}>
            <img src={MADISON_PHOTO} alt="Madison" style={{ width: 40, height: 40, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 2, flexWrap: "wrap" as const }}>
                <span style={{ font: "700 18px Georgia,serif", color: "#1a1a2e", lineHeight: 1 }}>Madison</span>
                <span style={{ font: "800 11px Inter,system-ui", color: "#6d5cff" }}>✶ AI</span>
                <span style={{ fontSize: 11, color: "#9ca3af", marginLeft: 2 }}>{msgTime}</span>
                <span style={{
                  marginLeft: "auto",
                  background: outcomeBadge.bg,
                  color: outcomeBadge.color,
                  fontSize: 11,
                  fontWeight: 700,
                  padding: "2px 10px",
                  borderRadius: 20,
                  whiteSpace: "nowrap" as const,
                  flexShrink: 0,
                }}>{outcomeBadge.label}</span>
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.45, color: "#222", marginTop: 4 }}>
                <p style={{ margin: "0.2em 0" }}>I answered this call for you.</p>
                <p style={{ margin: "0.2em 0", color: "#444" }}>{intentSummary}</p>
              </div>
            </div>
          </div>

          {/* Summary box */}
          <div style={{ margin: "0 18px 14px", background: "#f8f7ff", borderRadius: 14, padding: "12px 14px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: "#6d5cff", textTransform: "uppercase" as const, letterSpacing: 1 }}>Call details</span>
              {(transcript || recordingUrl) && (
                <button
                  onClick={() => setShowTranscript(v => !v)}
                  style={{ fontSize: 12, color: "#6d5cff", fontWeight: 700, background: "none", border: "none", cursor: "pointer", padding: 0 }}
                >
                  {showTranscript ? "Hide transcript ↑" : "View transcript →"}
                </button>
              )}
            </div>
            <div style={{ fontSize: 13, color: "#374151", lineHeight: 1.5 }}>
              <span style={{ fontWeight: 600 }}>{displayName}</span>
              {callerPhone && callerPhone !== displayName && (() => { const d = callerPhone.replace(/\D/g, ""); const fmt = d.length === 11 && d[0] === "1" ? `(${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}` : callerPhone; return <span style={{ color: "#6d5cff", fontWeight: 600, marginLeft: 8 }}>{fmt}</span>; })()}
              {durationDisplay && <span style={{ color: "#9ca3af", marginLeft: 8 }}>· {durationDisplay}</span>}
            </div>
            {showTranscript && (
              <div style={{ marginTop: 12, borderTop: "1px solid #ece8fb", paddingTop: 12 }}>
                {recordingUrl && (
                  <audio controls src={proxyRecordingUrl(recordingUrl)!} style={{ width: "100%", height: 36, marginBottom: 10, borderRadius: 8 }} />
                )}
                {transcript && (
                  <div style={{
                    fontSize: 12,
                    color: "#374151",
                    lineHeight: 1.6,
                    maxHeight: 200,
                    overflowY: "auto" as const,
                    whiteSpace: "pre-wrap" as const,
                    background: "#fff",
                    borderRadius: 10,
                    padding: "10px 12px",
                    border: "1px solid #e5e7eb",
                  }}>
                    {transcript}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Actions */}
          {callerPhone && (
            <div style={{ display: "flex", gap: 8, padding: "0 18px 16px" }}>
              {actedBy ? (
                // Locked state — someone already acted
                <div style={{
                  flex: 1,
                  padding: "10px 14px",
                  borderRadius: 12,
                  background: "#f3f4f6",
                  color: "#6b7280",
                  fontSize: 13,
                  fontWeight: 600,
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}>
                  {actedAction === "call" ? "📞 Called" : actedAction === "text" ? "💬 Texted" : "✕ Dismissed"} {actedAction !== "dismiss" ? `by ${actedBy}` : ""}
                </div>
              ) : (
                <>
                  <button
                    onClick={() => onCallBack(callerName ?? callerPhone, callerPhone, msg.id)}
                    style={{
                      flex: 2,
                      padding: "10px 0",
                      borderRadius: 12,
                      border: "none",
                      background: "linear-gradient(135deg, #6d5cff 0%, #a78bfa 100%)",
                      color: "#fff",
                      fontWeight: 700,
                      fontSize: 13,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                    }}
                  >
                    📞 Call {callLabel}
                  </button>
                  <button
                    onClick={() => onTextBack(callerName ?? callerPhone, callerPhone, msg.id)}
                    style={{
                      flex: 2,
                      padding: "10px 0",
                      borderRadius: 12,
                      border: "1.5px solid #6d5cff",
                      background: "#fff",
                      color: "#6d5cff",
                      fontWeight: 700,
                      fontSize: 13,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                    }}
                  >
                    💬 Send Text Instead
                  </button>
                  <button
                    onClick={handleDismiss}
                    style={{ padding: "9px 14px", borderRadius: 10, fontWeight: 700, border: "1px solid #ddd6ff", background: "#fff", cursor: "pointer", fontSize: 13, color: "#6b7280" }}
                  >
                    Dismiss
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── component ─────────────────────────────────────────────────────────────────

// Module-level variable: persists across CommandChat unmount/remount cycles
// (unlike useRef which resets to its initial value on each mount).
function MissedCallPanelRow({ row, lineColor, fmtPhone, tAgo, agentName, onResolved }: {
  row: any; lineColor: string;
  fmtPhone: (p: string) => string;
  tAgo: (d: Date) => string;
  agentName: string;
  onResolved: () => void;
}) {
  const [showDialog, setShowDialog] = useState(false);
  const [notes, setNotes] = useState("");
  const markMutation = trpc.missedCalls.markCalledBack.useMutation({
    onSuccess: () => { onResolved(); setShowDialog(false); },
  });
  return (
    <div className="px-4 py-3 hover:bg-slate-50 transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 w-8 h-8 rounded-full bg-red-100 flex items-center justify-center shrink-0">
            <PhoneMissed className="h-4 w-4 text-red-500" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-sm font-semibold text-slate-900">{fmtPhone(row.callerPhone)}</span>
              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${lineColor}`}>{row.phoneNumberLabel}</span>
              {row.smsSent === 1 && (
                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-700">SMS sent</span>
              )}
            </div>
            <div className="flex items-center gap-1 mt-0.5 text-xs text-slate-400">
              <Clock className="h-3 w-3" />
              <span>{tAgo(row.calledAt)}</span>
              <span className="text-slate-200">·</span>
              <span>{new Date(row.calledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            {/* AI outcome badge — only shown when Madison handled the call */}
            {row.aiOutcome && row.aiOutcome !== 'missed' && (
              <div className="mt-1">
                <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${
                  row.aiOutcome === 'callback_requested' ? 'bg-yellow-100 text-yellow-700' :
                  row.aiOutcome === 'booked' ? 'bg-emerald-100 text-emerald-700' :
                  row.aiOutcome === 'quote_given' ? 'bg-blue-100 text-blue-700' :
                  row.aiOutcome === 'faq_answered' ? 'bg-violet-100 text-violet-700' :
                  'bg-gray-100 text-gray-600'
                }`}>
                  AI: {(row.aiOutcome as string).replace(/_/g, ' ')}
                </span>
              </div>
            )}
          </div>
        </div>
        <button
          onClick={() => setShowDialog(true)}
          className="shrink-0 flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-green-600 hover:bg-green-700 text-white transition-colors"
          disabled={markMutation.isPending}
        >
          {markMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
          Done
        </button>
      </div>
      {/* AI summary block — shown below the row when Madison handled the call */}
      {row.aiSummary && (
        <div className="mt-2 mx-0 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
          <p className="text-xs text-amber-800 leading-relaxed">{row.aiSummary}</p>
          {row.aiRecordingUrl && (
            <div className="mt-1.5 flex items-center gap-1.5">
              <Bot className="h-3 w-3 text-amber-500 shrink-0" />
              <audio controls src={proxyRecordingUrl(row.aiRecordingUrl)!} style={{ flex: 1, height: 24, minWidth: 0 }} />
            </div>
          )}
        </div>
      )}
      {showDialog && (
        <Dialog open onOpenChange={(o) => { if (!o) setShowDialog(false); }}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <CheckCircle2 className="h-4 w-4 text-green-600" />
                Mark as Called Back
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3 py-1">
              <p className="text-sm text-slate-600">{fmtPhone(row.callerPhone)} · {row.phoneNumberLabel} line</p>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Notes (optional) — e.g. Left voicemail"
                className="resize-none text-sm"
                rows={3}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setShowDialog(false)} disabled={markMutation.isPending}>Cancel</Button>
              <Button
                size="sm"
                className="bg-green-600 hover:bg-green-700 text-white"
                onClick={() => markMutation.mutate({ id: row.id, agentName, notes: notes || undefined })}
                disabled={markMutation.isPending}
              >
                {markMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle2 className="h-3 w-3 mr-1" />}
                Confirm
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ─── CS SMS History Hover Popover (uses ConversationViewport) ────────────────
function CsSmsHistoryPopover({
  sessionId,
  children,
  onOpenFull,
}: {
  sessionId: number;
  children: React.ReactNode;
  onOpenFull: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [right, setRight] = useState<number | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const { data: sessionData, isLoading } = trpc.leads.getById.useQuery(
    { id: sessionId },
    { enabled: hovered, staleTime: 60_000 }
  );
  // SMS adapter: normalize messageHistory JSON → ConversationMessage[]
  const messages = useMemo((): CVMessage[] => {
    if (!sessionData?.messageHistory) return [];
    try {
      const parsed: Array<{ role: string; content?: string; ts?: number }> = JSON.parse(
        sessionData.messageHistory as string
      );
      const updatedAt = String(sessionData.updatedAt ?? sessionData.id);
      return parsed
        .filter(
          (m) =>
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim()
        )
        .map((m, idx) => ({
          id: `${sessionId}:${idx}`,
          versionKey: `${sessionId}:${idx}:${updatedAt}`,
          author: {
            name: m.role === "assistant" ? "You" : "Customer",
            role: m.role === "assistant" ? "agent" : "customer",
          },
          content: m.content!,
          createdAt: m.ts ? new Date(m.ts) : new Date(0),
        }));
    } catch {
      return [];
    }
  }, [sessionData?.messageHistory, sessionData?.updatedAt, sessionId]);
  const handleMouseEnter = () => {
    if (rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect();
      setRight(window.innerWidth - rect.left + 8);
    }
    setHovered(true);
  };
  return (
    <div ref={rowRef} onMouseEnter={handleMouseEnter} onMouseLeave={() => setHovered(false)}>
      {children}
      {hovered && right !== null && (
        <div
          className="fixed z-[9999] w-[420px] rounded-2xl border border-slate-200 bg-white shadow-2xl"
          style={{ top: 80, right }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <ConversationViewport
            messages={messages}
            isLoading={isLoading}
            title="Recent conversation"
            ctaLabel="Open conversation →"
            onOpenFull={onOpenFull}
          />
        </div>
      )}
    </div>
  );
}

// ─── Lead Chat History Hover Popover (uses ConversationViewport) ───────────────
function LeadChatHistoryPopover({
  sessionId,
  children,
  onOpenFull,
}: {
  sessionId: number;
  children: React.ReactNode;
  onOpenFull: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [right, setRight] = useState<number | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const { data: sessionData, isLoading } = trpc.leads.getById.useQuery(
    { id: sessionId },
    { enabled: hovered, staleTime: 60_000 }
  );
  const messages = useMemo((): CVMessage[] => {
    if (!sessionData?.messageHistory) return [];
    try {
      const parsed: Array<{ role: string; content?: string; ts?: number }> = JSON.parse(
        sessionData.messageHistory as string
      );
      const updatedAt = String(sessionData.updatedAt ?? sessionData.id);
      return parsed
        .filter(
          (m) =>
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim()
        )
        .map((m, idx) => ({
          id: `${sessionId}:${idx}`,
          versionKey: `${sessionId}:${idx}:${updatedAt}`,
          author: {
            name: m.role === "assistant" ? "You" : "Customer",
            role: m.role === "assistant" ? "agent" : "customer",
          },
          content: m.content!,
          createdAt: m.ts ? new Date(m.ts) : new Date(0),
        }));
    } catch {
      return [];
    }
  }, [sessionData?.messageHistory, sessionData?.updatedAt, sessionId]);
  const handleMouseEnter = () => {
    if (rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect();
      setRight(window.innerWidth - rect.left + 8);
    }
    setHovered(true);
  };
  return (
    <div ref={rowRef} onMouseEnter={handleMouseEnter} onMouseLeave={() => setHovered(false)}>
      {children}
      {hovered && right !== null && (
        <div
          className="fixed z-[9999] w-[420px] rounded-2xl border border-slate-200 bg-white shadow-2xl"
          style={{ top: 80, right }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <ConversationViewport
            messages={messages}
            isLoading={isLoading}
            title="Recent conversation"
            ctaLabel="Open conversation →"
            onOpenFull={onOpenFull}
          />
        </div>
      )}
    </div>
  );
}
// ─── Email History Hover Popover (uses ConversationViewport) ─────────────────
function EmailHistoryPopover({
  threadId,
  children,
  onOpenFull,
}: {
  threadId: string;
  children: React.ReactNode;
  onOpenFull: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [right, setRight] = useState<number | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const { data: threadData, isLoading } = trpc.gmail.getThread.useQuery(
    { threadId },
    { enabled: hovered, staleTime: 60_000 }
  );
  // Email adapter: normalize Gmail thread messages → ConversationMessage[]
  const messages = useMemo((): CVMessage[] => {
    if (!threadData?.messages) return [];
    return [...threadData.messages].map((msg: any) => ({
      id: msg.id ?? msg.date,
      versionKey: `${msg.id ?? msg.date}:${msg.date}`,
      author: {
        name:
          threadData.inboxEmail && msg.fromEmail === threadData.inboxEmail
            ? "You"
            : msg.from || msg.fromEmail || "Unknown",
        role:
          threadData.inboxEmail && msg.fromEmail === threadData.inboxEmail
            ? "agent"
            : "customer",
      },
      content: msg.snippet || msg.bodyText || "",
      createdAt: new Date(msg.date),
    }));
  }, [threadData]);
  const handleMouseEnter = () => {
    if (rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect();
      setRight(window.innerWidth - rect.left + 8);
    }
    setHovered(true);
  };
  return (
    <div ref={rowRef} onMouseEnter={handleMouseEnter} onMouseLeave={() => setHovered(false)}>
      {children}
      {hovered && right !== null && (
        <div
          className="fixed z-[9999] w-[420px] rounded-2xl border border-slate-200 bg-white shadow-2xl"
          style={{ top: 80, right }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <ConversationViewport
            messages={messages}
            isLoading={isLoading}
            title="Recent emails"
            ctaLabel="View full thread →"
            onOpenFull={onOpenFull}
          />
        </div>
      )}
    </div>
  );
}

let _commandChatScrollTop = 0;
function KudosModal({
  open,
  onClose,
  callerName,
  agentList,
  onPosted,
}: {
  open: boolean;
  onClose: () => void;
  callerName: string;
  agentList: Array<{ id: number; name: string; photoUrl: string | null }>;
  onPosted?: (meta: {
    recipientName: string;
    recipientPhotoUrl: string | null;
    tag: "nice_save" | "great_recovery" | "above_and_beyond" | "team_player" | "great_communication" | "other";
    tagLabel: string;
    message: string;
    fromName: string;
  }) => void;
}) {
  const utils = trpc.useUtils();
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [tag, setTag] = useState<"nice_save" | "great_recovery" | "above_and_beyond" | "team_player" | "great_communication" | "other">("nice_save");
  const [message, setMessage] = useState("");

  const tagOptions = [
    { value: "nice_save" as const, label: "Nice Save" },
    { value: "great_recovery" as const, label: "Great Recovery" },
    { value: "above_and_beyond" as const, label: "Above & Beyond" },
    { value: "team_player" as const, label: "Team Player" },
    { value: "great_communication" as const, label: "Great Communication" },
    { value: "other" as const, label: "Kudos" },
  ];

  const selectedAgent = useMemo(
    () => agentList.find((agent) => agent.id === selectedAgentId) ?? null,
    [agentList, selectedAgentId]
  );

  useEffect(() => {
    if (!open) {
      setSelectedAgentId(agentList[0]?.id ?? null);
      setTag("nice_save");
      setMessage("");
      return;
    }
    if (selectedAgentId === null && agentList.length > 0) {
      setSelectedAgentId(agentList[0].id);
    }
  }, [open, agentList, selectedAgentId]);

  const postKudosMutation = trpc.opsChat.postKudos.useMutation({
    onSuccess: async (_data, variables) => {
      const tagLabel = tagOptions.find((option) => option.value === variables.tag)?.label ?? "Kudos";
      onPosted?.({
        recipientName: variables.recipientName,
        recipientPhotoUrl: variables.recipientPhotoUrl ?? null,
        tag: variables.tag,
        tagLabel,
        message: variables.message,
        fromName: variables.fromName,
      });
      toast.success("Kudos posted to Command Chat");
      onClose();
      await utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
    },
    onError: (err) => {
      toast.error("Failed to post kudos", { description: err.message });
    },
  });

  const handleSubmit = () => {
    const trimmedMessage = message.trim();
    if (!selectedAgent) {
      toast.error("Select a teammate first");
      return;
    }
    if (!trimmedMessage) {
      toast.error("Add a short kudos message");
      return;
    }
    postKudosMutation.mutate({
      recipientName: selectedAgent.name,
      recipientPhotoUrl: selectedAgent.photoUrl ?? null,
      tag,
      message: trimmedMessage,
      fromName: callerName,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-2xl border border-slate-800 bg-[#020617] text-white">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-white">
            <span className="text-lg">🏆</span>
            Send kudos
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">Pick a teammate</p>
            {agentList.length === 0 ? (
              <div className="mt-2 rounded-2xl border border-slate-800 bg-slate-900/70 px-4 py-5 text-sm text-slate-400">
                No agents are available right now.
              </div>
            ) : (
              <div className="mt-2 grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {agentList.map((agent) => {
                  const isSelected = agent.id === selectedAgentId;
                  const initial = (agent.name?.[0] ?? "?").toUpperCase();
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => setSelectedAgentId(agent.id)}
                      className={cn(
                        "flex items-center gap-3 rounded-2xl border px-3 py-3 text-left transition",
                        isSelected
                          ? "border-teal-400 bg-teal-500/10 shadow-[0_0_0_1px_rgba(45,212,191,0.35)]"
                          : "border-slate-800 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-900"
                      )}
                    >
                      {agent.photoUrl ? (
                        <img
                          src={agent.photoUrl}
                          alt={agent.name}
                          className="h-11 w-11 rounded-full object-cover ring-2 ring-white/10"
                        />
                      ) : (
                        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-700 text-sm font-bold text-white ring-2 ring-white/10">
                          {initial}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-white">{agent.name}</p>
                        <p className="text-xs text-slate-400">Recognize this teammate in Command Chat</p>
                      </div>
                      {isSelected && (
                        <div className="rounded-full border border-teal-400/30 bg-teal-400/10 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-teal-300">
                          Selected
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">Tag</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {tagOptions.map((option) => {
                const isActive = option.value === tag;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setTag(option.value)}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                      isActive
                        ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                        : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-600 hover:text-white"
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">Message</p>
              <span className="text-[11px] text-slate-500">{message.length}/500</span>
            </div>
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value.slice(0, 500))}
              placeholder="Call out what they did well..."
              rows={4}
              className="mt-2 resize-none border-slate-800 bg-slate-900 text-white placeholder:text-slate-500 focus-visible:ring-teal-400"
            />
            <p className="mt-2 text-xs text-slate-500">This will post a compact kudos card to the Command Chat from {callerName}.</p>
          </div>
        </div>

        <DialogFooter className="mt-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="border-slate-700 bg-transparent text-slate-200 hover:bg-slate-900 hover:text-white"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={postKudosMutation.isPending || !selectedAgent || !message.trim()}
            className="bg-teal-500 text-slate-950 hover:bg-teal-400"
          >
            {postKudosMutation.isPending ? "Posting..." : "Post kudos"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── FocusModal (Focus Mode popup) ────────────────────────────────────────────
// Full-screen modal overlay that shows the unresolved Madison queue.
// 3-column layout matching the Focus Mode prototype:
//   Left  : Leaderboard + streak
//   Center: Card + nav + celebration screen
//   Right : Session stats + recent wins + queue preview
type FocusRecentWin = { label: string; type: "sms" | "email" | "call"; ts: number };
function DebriefModal({ onClose, onCallBack, onTextBack }: { onClose: () => void; onCallBack: (name: string, phone: string, msgId: number) => void; onTextBack: (name: string, phone: string, msgId: number) => void; }) {
  const [view, setView] = useState<"hero" | "review" | "done">("hero");
  const [cardIndex, setCardIndex] = useState(0);
  // null = show all cards; "lead" | "regular" = filtered mode
  const [focusFilter, setFocusFilter] = useState<"lead" | "regular" | "cleaner" | null>(null);
  const [showCelebration, setShowCelebration] = useState(false);
  const actedCardIdRef = React.useRef<number | null>(null);
  const [sessionStreak, setSessionStreak] = useState(0);
  const [sessionDone, setSessionDone] = useState(0);
  const [recentWins, setRecentWins] = useState<FocusRecentWin[]>([]);
  const utils = trpc.useUtils();
  const { data: cards = [], isLoading } = trpc.opsChat.getFocusCards.useQuery(undefined, { staleTime: 0, refetchInterval: 15_000 });
  const { data: leaderboard = [] } = trpc.opsChat.getFocusLeaderboard.useQuery(undefined, { staleTime: 15_000, refetchInterval: 30_000 });
  const { data: myPtsData } = trpc.opsChat.getMyFocusPoints.useQuery(undefined, { staleTime: 15_000, refetchInterval: 30_000 });
  const awardPoints = trpc.opsChat.awardFocusPoints.useMutation();
  const callCount = cards.filter(c => c.quickAction === "madison_call_summary").length;
  const smsCount = cards.filter(c => c.quickAction === "madison_sms_draft").length;
  const emailCount = cards.filter(c => c.quickAction === "madison_email_draft").length;
  // Lead classification counts — mutually exclusive buckets
  // Teams: isCleaner === true (regardless of leadCategory)
  // Leads: leadCategory === "lead" && !isCleaner
  // Madison: leadCategory === "regular" && !isCleaner
  const getMeta = (c: typeof cards[0]) => { try { return JSON.parse(c.metadata ?? "{}"); } catch { return {}; } };
  const teamCount = cards.filter(c => getMeta(c).isCleaner === true).length;
  const leadCount = cards.filter(c => { const m = getMeta(c); return m.leadCategory === "lead" && !m.isCleaner; }).length;
  const regularCount = cards.filter(c => { const m = getMeta(c); return m.leadCategory === "regular" && !m.isCleaner; }).length;
  // Filtered card list — used in review mode
  const filteredCards = focusFilter === null
    ? cards
    : focusFilter === "cleaner"
      ? cards.filter(c => getMeta(c).isCleaner === true)
      : focusFilter === "lead"
        ? cards.filter(c => { const m = getMeta(c); return m.leadCategory === "lead" && !m.isCleaner; })
        : cards.filter(c => { const m = getMeta(c); return m.leadCategory === "regular" && !m.isCleaner; });
  const currentCard = filteredCards[cardIndex];
  const { data: focusCardCtx, isLoading: ctxLoading } = trpc.opsChat.getFocusCardContext.useQuery(
    { quickAction: currentCard?.quickAction ?? '', metadata: currentCard?.metadata ?? null },
    { enabled: !!currentCard, staleTime: 30_000 }
  );
  // For customer cards: resolve fromPhone via getSmsDraft, then call getClientProfile (same as CsInbox)
  const focusDraftId = (() => { try { return JSON.parse(currentCard?.metadata ?? '{}').draftId ?? null; } catch { return null; } })();
  const { data: focusDraft } = trpc.opsChat.getSmsDraft.useQuery(
    { draftId: focusDraftId! },
    { enabled: !!focusDraftId && currentCard?.quickAction === 'madison_sms_draft', staleTime: 30_000 }
  );
  const focusClientPhone = focusDraft?.fromPhone ?? '';
  // Try cleaner profile first — if found, it's a cleaner card; otherwise it's a customer card
  const { data: focusCleanerProfile } = trpc.leads.getCleanerProfileByPhone.useQuery(
    { phone: focusClientPhone },
    { enabled: !!focusClientPhone, refetchOnWindowFocus: false, staleTime: 60_000 }
  );
  const { data: focusCleanerTodayJobs, isLoading: focusCleanerJobsLoading } = trpc.leads.getCleanerTodayJobs.useQuery(
    { cleanerProfileId: focusCleanerProfile?.id ?? 0 },
    { enabled: !!focusCleanerProfile?.id, refetchOnWindowFocus: false, refetchInterval: 60_000 }
  );
  const focusIsCleanerCard = !!focusCleanerProfile;
  const { data: focusClientProfile, isLoading: focusProfileLoading } = trpc.leads.getClientProfile.useQuery(
    { phone: focusClientPhone },
    { enabled: !!focusClientPhone && !focusIsCleanerCard, refetchOnWindowFocus: false, staleTime: 60_000 }
  );
  const progress = filteredCards.length > 0 ? ((cardIndex + 1) / filteredCards.length) * 100 : 0;
  const pct = cards.length > 0 ? Math.round((sessionDone / cards.length) * 100) : 0;
  const medals = ["🥇", "🥈", "🥉"];
  // After Send/Dismiss the queue shrinks — clamp index safely
  // Also: if new cards arrive while on Done screen, return to review automatically
  useEffect(() => {
    if (filteredCards.length > 0 && cardIndex >= filteredCards.length) setCardIndex(filteredCards.length - 1);
    if (filteredCards.length > 0 && view === "done") { setView("review"); setCardIndex(0); }
    if (filteredCards.length === 0 && view === "review") {
      // Before showing Done, do a fresh fetch to confirm queue is truly empty
      const checkAndDone = async () => {
        const fresh = await utils.opsChat.getFocusCards.fetch();
        const applyFilter = (f: typeof focusFilter, arr: typeof cards) => {
        if (f === null) return arr;
        if (f === "cleaner") return arr.filter(c => getMeta(c).isCleaner === true);
        if (f === "lead") return arr.filter(c => { const m = getMeta(c); return m.leadCategory === "lead" && !m.isCleaner; });
        return arr.filter(c => { const m = getMeta(c); return m.leadCategory === "regular" && !m.isCleaner; });
      };
      const freshFiltered = applyFilter(focusFilter, fresh ?? []);
        if (!freshFiltered || freshFiltered.length === 0) setView("done");
        // else: fresh cards exist — stay in review, cards state will update via query
      };
      checkAndDone();
    }
  }, [filteredCards.length, cardIndex, view, focusFilter]);  // eslint-disable-line react-hooks/exhaustive-deps
  const startReview = (filter?: "lead" | "regular" | "cleaner" | null) => {
    const f = filter ?? null;
    setFocusFilter(f);
    const targetCards = f === null ? cards
      : f === "cleaner" ? cards.filter(c => getMeta(c).isCleaner === true)
      : f === "lead" ? cards.filter(c => { const m = getMeta(c); return m.leadCategory === "lead" && !m.isCleaner; })
      : cards.filter(c => { const m = getMeta(c); return m.leadCategory === "regular" && !m.isCleaner; });
    if (targetCards.length > 0) { setCardIndex(0); setView("review"); }
  };
  const goNext = () => {
    if (cardIndex < filteredCards.length - 1) {
      setCardIndex(i => i + 1);
    } else {
      // Before showing Done, do a fresh fetch to confirm queue is truly empty
      const checkAndDone = async () => {
        const fresh = await utils.opsChat.getFocusCards.fetch();
        const applyFilter2 = (f: typeof focusFilter, arr: typeof cards) => {
          if (f === null) return arr;
          if (f === "cleaner") return arr.filter(c => getMeta(c).isCleaner === true);
          if (f === "lead") return arr.filter(c => { const m = getMeta(c); return m.leadCategory === "lead" && !m.isCleaner; });
          return arr.filter(c => { const m = getMeta(c); return m.leadCategory === "regular" && !m.isCleaner; });
        };
        const freshFiltered = applyFilter2(focusFilter, fresh ?? []);
        if (!freshFiltered || freshFiltered.length === 0) setView("done");
        // else: fresh cards exist — stay in review, cards state will update via query
      };
      checkAndDone();
    }
  };
  const goPrev = () => { if (cardIndex > 0) setCardIndex(i => i - 1); };
  const backToHero = () => { setView("hero"); setCardIndex(0); setShowCelebration(false); };
  // Called by cards after their own Send/Dismiss mutation succeeds
  const onCardActed = (acted: "sent" | "dismissed" = "sent") => {
    utils.opsChat.getFocusCards.invalidate();
    if (acted === "sent") {
      actedCardIdRef.current = currentCard?.id ?? null;
      awardPoints.mutate();
      utils.opsChat.getMyFocusPoints.invalidate();
      utils.opsChat.getFocusLeaderboard.invalidate();
      setSessionStreak(s => s + 1);
      setSessionDone(d => d + 1);
      if (currentCard) {
        const type: FocusRecentWin["type"] = currentCard.quickAction === "madison_sms_draft" ? "sms" : currentCard.quickAction === "madison_email_draft" ? "email" : "call";
        setRecentWins(w => [{ label: (currentCard.body ?? "").slice(0, 40) || "Card", type, ts: Date.now() }, ...w]);
      }
      setShowCelebration(true);
    } else {
      actedCardIdRef.current = currentCard?.id ?? null;
      setSessionDone(d => d + 1);
      setSessionStreak(0);
      // Do NOT advance index — card will be removed by refetch, next card slides into same slot
    }
  };
  const onCelebrationContinue = () => {
    actedCardIdRef.current = null;
    setShowCelebration(false);
    // Do NOT advance index — acted card already removed by refetch, next card is at same slot
  };
  const MADISON_PHOTO = "https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/madison-headshot-v3-Ky5x7Vzm5HBzWn6As5hsPv.webp";
  const P = "#6d46ff"; const P2 = "#8d70ff"; const G = "#1f9d70";
  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(4px)" }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Hero screen — compact centered card */}
      {view === "hero" && (
        <div className="relative flex flex-col bg-[#f4f6fb] rounded-2xl shadow-2xl overflow-hidden" style={{ width: "min(600px, 96vw)", maxHeight: "90vh", overflowY: "auto" }}>
          <button onClick={onClose} className="absolute top-4 right-4 z-10 w-8 h-8 rounded-full bg-white/80 hover:bg-white flex items-center justify-center shadow text-slate-500 hover:text-slate-800 transition"><X className="w-4 h-4" /></button>
          <div style={{ padding: "32px 32px 28px", background: `linear-gradient(135deg, ${P}, ${P2})`, color: "#fff" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 18 }}>
              <img src={MADISON_PHOTO} alt="Madison" style={{ width: 52, height: 52, borderRadius: "50%", objectFit: "cover", border: "2px solid rgba(255,255,255,0.4)", flexShrink: 0 }} />
              <div><div style={{ font: "700 24px Georgia, serif", lineHeight: 1 }}>Focus Mode ✦</div><div style={{ fontSize: 13, opacity: 0.8, marginTop: 3 }}>Review and act on pending items</div></div>
            </div>
            {isLoading ? <div style={{ fontSize: 16, opacity: 0.8 }}>Loading…</div>
              : cards.length === 0 ? <div style={{ fontSize: 17, lineHeight: 1.6 }}>✅ <b>You're all caught up.</b> No pending items right now.</div>
              : <div style={{ fontSize: 17, lineHeight: 1.6 }}>You have <b>{cards.length} pending item{cards.length !== 1 ? "s" : ""}</b>{callCount > 0 && smsCount > 0 ? ` — ${callCount} call${callCount !== 1 ? "s" : ""}, ${smsCount} SMS draft${smsCount !== 1 ? "s" : ""}${emailCount > 0 ? `, ${emailCount} email draft${emailCount !== 1 ? "s" : ""}` : ""}.` : callCount > 0 ? ` — ${callCount} inbound call${callCount !== 1 ? "s" : ""}.` : smsCount > 0 && emailCount > 0 ? ` — ${smsCount} SMS draft${smsCount !== 1 ? "s" : ""} and ${emailCount} email draft${emailCount !== 1 ? "s" : ""}.` : smsCount > 0 ? ` — ${smsCount} SMS draft${smsCount !== 1 ? "s" : ""}.` : ` — ${emailCount} email draft${emailCount !== 1 ? "s" : ""}.`}</div>}
          </div>
          {!isLoading && cards.length > 0 && (
            <div style={{ display: "flex", borderBottom: "1px solid #f0eeff" }}>
              {callCount > 0 && <div style={{ flex: 1, padding: "18px 24px", borderRight: "1px solid #f0eeff" }}><div style={{ fontSize: 28, fontWeight: 700, color: P }}>{callCount}</div><div style={{ fontSize: 12, color: "#7a8092", fontWeight: 600, marginTop: 2 }}>Inbound Calls</div></div>}
              {smsCount > 0 && <div style={{ flex: 1, padding: "18px 24px", borderRight: emailCount > 0 ? "1px solid #f0eeff" : undefined }}><div style={{ fontSize: 28, fontWeight: 700, color: P }}>{smsCount}</div><div style={{ fontSize: 12, color: "#7a8092", fontWeight: 600, marginTop: 2 }}>SMS Drafts</div></div>}
              {emailCount > 0 && <div style={{ flex: 1, padding: "18px 24px" }}><div style={{ fontSize: 28, fontWeight: 700, color: P }}>{emailCount}</div><div style={{ fontSize: 12, color: "#7a8092", fontWeight: 600, marginTop: 2 }}>Email Drafts</div></div>}
              <div style={{ flex: 1, padding: "14px 24px", display: "flex", gap: 10, alignItems: "center", borderTop: "1px solid #f0eeff", flexWrap: "wrap" }}>
                <button onClick={() => startReview("lead")} style={{ display: "flex", alignItems: "center", gap: 6, background: "#fff3e0", border: "1px solid #fed7aa", borderRadius: 10, padding: "6px 12px", cursor: "pointer", opacity: leadCount === 0 ? 0.45 : 1 }}>
                  <span style={{ fontSize: 18, fontWeight: 700, color: "#c2410c" }}>{leadCount}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: "#c2410c" }}>🔥 Leads</span>
                </button>
                <button onClick={() => startReview("regular")} style={{ display: "flex", alignItems: "center", gap: 6, background: "#ede9fe", border: "1px solid #ddd6fe", borderRadius: 10, padding: "6px 12px", cursor: "pointer", opacity: regularCount === 0 ? 0.45 : 1 }}>
                  <span style={{ fontSize: 18, fontWeight: 700, color: "#6d5cff" }}>{regularCount}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: "#6d5cff" }}>✦ Madison</span>
                </button>
                <button onClick={() => startReview("cleaner")} style={{ display: "flex", alignItems: "center", gap: 6, background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 10, padding: "6px 12px", cursor: "pointer", opacity: teamCount === 0 ? 0.45 : 1 }}>
                  <span style={{ fontSize: 18, fontWeight: 700, color: "#15803d" }}>{teamCount}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: "#15803d" }}>🚧 Teams</span>
                </button>
              </div>
            </div>
          )}
          {!isLoading && cards.length > 0 && (
            <div style={{ padding: "20px 24px" }}>
              <button onClick={() => startReview()} style={{ width: "100%", padding: "14px", background: `linear-gradient(135deg, ${P}, ${P2})`, color: "#fff", border: "none", borderRadius: 14, fontWeight: 700, fontSize: 15, cursor: "pointer" }}>Start Focus →</button>
            </div>
          )}
        </div>
      )}
      {/* Done screen */}
      {view === "done" && (
        <div className="relative flex flex-col bg-[#f4f6fb] rounded-2xl shadow-2xl overflow-hidden" style={{ width: "min(500px, 96vw)" }}>
          <button onClick={onClose} className="absolute top-4 right-4 z-10 w-8 h-8 rounded-full bg-white/80 hover:bg-white flex items-center justify-center shadow text-slate-500 hover:text-slate-800 transition"><X className="w-4 h-4" /></button>
          <div style={{ padding: "60px 40px", textAlign: "center" }}>
            <div style={{ fontSize: 48, marginBottom: 14 }}>✅</div>
            <div style={{ font: "700 24px Georgia, serif", color: "#1a1a2e", marginBottom: 10 }}>You're all caught up</div>
            <div style={{ fontSize: 15, color: "#6b7280", marginBottom: 8 }}>No more pending items right now.</div>
            {sessionDone > 0 && <div style={{ fontSize: 14, color: P, fontWeight: 700, marginBottom: 20 }}>🔥 {sessionDone} card{sessionDone !== 1 ? "s" : ""} handled · +{sessionDone * 10} pts</div>}
            <button onClick={backToHero} style={{ padding: "12px 28px", background: `linear-gradient(135deg, ${P}, ${P2})`, color: "#fff", border: "none", borderRadius: 14, fontWeight: 700, fontSize: 15, cursor: "pointer" }}>← Back</button>
          </div>
        </div>
      )}
      {/* Review screen — 3-column full-screen layout */}
      {view === "review" && currentCard && (() => {
        const msgObj = { id: currentCard.id, body: currentCard.body, metadata: currentCard.metadata, mediaUrl: currentCard.mediaUrl, createdAt: new Date(currentCard.ts) };
        return (
          <div style={{ width: "min(1260px, 98vw)", height: "96vh", overflow: "hidden", background: "radial-gradient(circle at 10% 0,#eee8ff,transparent 28%),#f7f8ff", borderRadius: 28, boxShadow: "0 24px 80px rgba(67,45,145,.22)", fontFamily: "Inter, system-ui, sans-serif", display: "flex", flexDirection: "column" }}>
          <div style={{ display: "grid", gridTemplateColumns: "270px minmax(0,1fr) 300px", gap: 16, padding: 18, flex: 1, minHeight: 0 }}>
            {/* ── LEFT: Leaderboard ── */}
            <aside style={{ display: "flex", flexDirection: "column", gap: 14, overflowY: "auto", scrollbarWidth: "none" }}>
              {/* Brand */}
              <div style={{ background: "rgba(255,255,255,.88)", border: "1px solid #e9e6fb", borderRadius: 22, padding: "20px 18px", boxShadow: "0 4px 18px rgba(52,42,95,.06)", display: "flex", flexDirection: "column", gap: 16 }}>
                <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <div style={{ width: 44, height: 44, borderRadius: 14, background: `linear-gradient(135deg,${P},#4c2ed0)`, display: "grid", placeItems: "center", color: "#fff", fontSize: 20, flexShrink: 0 }}>◎</div>
                  <div><div style={{ fontSize: 14, fontWeight: 800, letterSpacing: "0.08em", color: "#17152d" }}>FOCUS MODE</div><div style={{ fontSize: 12, color: "#7e829c", marginTop: 3, lineHeight: 1.5 }}>One card.<br />Zero distractions.</div></div>
                </div>
                {/* Leaderboard */}
                <div style={{ borderTop: "1px solid #f0eeff", paddingTop: 14 }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: "#7e829c", letterSpacing: "0.06em", marginBottom: 10 }}>🏆 THIS WEEK</div>
                  {leaderboard.length === 0 ? (
                    <div style={{ fontSize: 12, color: "#9ca3af", textAlign: "center", padding: "8px 0" }}>No points yet. Be first! 🚀</div>
                  ) : leaderboard.map((entry, i) => (
                    <div key={entry.agentName} style={{ display: "grid", gridTemplateColumns: "28px 1fr auto", gap: 8, alignItems: "center", padding: "8px 10px", borderRadius: 13, background: i === 0 ? "#f5f1ff" : "transparent", border: i === 0 ? "1px solid #ddd4ff" : "1px solid transparent", marginBottom: 4 }}>
                      <span style={{ fontSize: 15, textAlign: "center" }}>{medals[i] ?? `${i + 1}`}</span>
                      <span style={{ fontSize: 13, fontWeight: i === 0 ? 800 : 600, color: i === 0 ? P : "#17152d", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.agentName}</span>
                      <span style={{ fontSize: 13, fontWeight: 800, color: i === 0 ? P : "#6b7280" }}>{entry.points}</span>
                    </div>
                  ))}
                </div>
                {/* My points */}
                <div style={{ background: `linear-gradient(135deg,${P},${P2})`, borderRadius: 16, padding: "14px 16px", color: "#fff" }}>
                  <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.8, marginBottom: 2 }}>YOUR POINTS THIS WEEK</div>
                  <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1 }}>{myPtsData?.points ?? 0}</div>
                  <div style={{ fontSize: 11, opacity: 0.7, marginTop: 2 }}>+10 pts per send</div>
                </div>
                {/* Streak */}
                {sessionStreak > 0 && (
                  <div style={{ background: "#fff8ed", border: "1px solid #f5dfbd", borderRadius: 16, padding: "14px 16px" }}>
                    <div style={{ fontWeight: 800, color: "#bd610d", fontSize: 13 }}>🔥 On a roll!</div>
                    <div style={{ fontSize: 13, color: "#7e829c", marginTop: 2 }}>{sessionStreak} in a row</div>
                    <div style={{ display: "flex", gap: 5, marginTop: 10, flexWrap: "wrap" }}>
                      {Array.from({ length: Math.min(sessionStreak, 7) }).map((_, i) => (
                        <div key={i} style={{ width: 22, height: 22, borderRadius: "50%", background: P, color: "#fff", display: "grid", placeItems: "center", fontSize: 11, fontWeight: 700 }}>✓</div>
                      ))}
                    </div>
                  </div>
                )}
                {/* Booking Context — cleaner: today's schedule; customer: today's job */}
                {focusClientPhone && (focusCleanerJobsLoading || focusProfileLoading) ? (
                  <div style={{ background: "#f5f3ff", borderRadius: 14, padding: "12px 14px" }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "#7e829c", letterSpacing: "0.05em", marginBottom: 8 }}>📋 LOADING...</div>
                    <div style={{ height: 10, background: "#e9e6fb", borderRadius: 6, marginBottom: 6 }} />
                    <div style={{ height: 10, background: "#e9e6fb", borderRadius: 6, width: "70%" }} />
                  </div>
                ) : focusIsCleanerCard ? (
                  /* ── CLEANER: show today's schedule (same as CsInbox Teams panel) ── */
                  <div>
                    <div className="flex items-center gap-2 mt-2 mb-3" style={{fontSize:'10px',fontWeight:900,letterSpacing:'.22em',textTransform:'uppercase',color:'#98A2B3'}}>
                      <Briefcase className="h-3.5 w-3.5" /> Today's jobs
                    </div>
                    {!focusCleanerTodayJobs || focusCleanerTodayJobs.length === 0 ? (
                      <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">No jobs scheduled today</div>
                    ) : (
                      <div className="space-y-2">
                        {focusCleanerTodayJobs.map((job) => {
                          const time = job.serviceDateTime ? new Date(job.serviceDateTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
                          const l27Url = Number(job.bookingId) > 0 ? `https://maidsinblack.launch27.com/admin/bookings/${job.bookingId}` : null;
                          const cp10 = (job.customerPhone ?? "").replace(/[^\d]/g, "").slice(-10);
                          const callHref = cp10 ? `openphone://call?to=+1${cp10}` : null;
                          const statusStyle = (s: string | null | undefined) => {
                            switch(s) {
                              case "on_the_way": return "bg-blue-50 text-blue-700 border-blue-200";
                              case "arrived": return "bg-teal-50 text-teal-700 border-teal-200";
                              case "running_late": return "bg-amber-50 text-amber-700 border-amber-200";
                              case "in_progress": return "bg-indigo-50 text-indigo-700 border-indigo-200";
                              case "completed": return "bg-emerald-50 text-emerald-700 border-emerald-200";
                              case "issue_at_property": return "bg-rose-50 text-rose-700 border-rose-200";
                              default: return "bg-slate-50 text-slate-600 border-slate-200";
                            }
                          };
                          const statusLabel = (s: string | null | undefined) => {
                            switch(s) {
                              case "on_the_way": return "On the way";
                              case "arrived": return "Arrived";
                              case "running_late": return "Running late";
                              case "in_progress": return "In progress";
                              case "completed": return "Completed";
                              case "issue_at_property": return "Issue at property";
                              default: return "Scheduled";
                            }
                          };
                          return (
                            <div key={job.id} className="rounded-[20px] border border-slate-200 bg-white shadow-sm overflow-hidden">
                              <div className="p-3 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                                    <Clock className="h-3.5 w-3.5 text-slate-400" />{time}
                                  </div>
                                  <span className={`rounded-full border text-xs font-medium px-2 py-0.5 ${statusStyle(job.jobStatus)}`}>{statusLabel(job.jobStatus)}</span>
                                </div>
                                <div className="flex items-start gap-1.5 text-xs text-slate-700">
                                  <User className="h-3.5 w-3.5 text-slate-400 mt-0.5 shrink-0" />
                                  <span className="font-medium">{job.customerName || "—"}</span>
                                </div>
                                {job.jobAddress && (
                                  <div className="flex items-start gap-1.5 text-xs text-slate-500">
                                    <MapPin className="h-3.5 w-3.5 text-slate-400 mt-0.5 shrink-0" />
                                    <span>{job.jobAddress}</span>
                                  </div>
                                )}
                                {job.serviceType && (
                                  <div className="rounded-lg bg-slate-50 border border-slate-100 px-2 py-1 text-xs text-slate-600">{job.serviceType}</div>
                                )}
                                {job.jobStatus === "issue_at_property" && job.issueNote && (
                                  <div className="rounded-lg bg-rose-50 border border-rose-200 px-2 py-1.5 text-xs text-rose-800 flex items-start gap-1.5">
                                    <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />{job.issueNote}
                                  </div>
                                )}
                                {job.jobStatus === "running_late" && job.delayMinutes && (
                                  <div className="rounded-lg bg-amber-50 border border-amber-200 px-2 py-1.5 text-xs text-amber-800">Running {job.delayMinutes} min late</div>
                                )}
                              </div>
                              {(callHref || l27Url) && (
                                <div className="flex items-center gap-1 px-3 py-2 border-t border-slate-100 bg-slate-50">
                                  {callHref && (
                                    <a href={callHref} className="flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors">
                                      <Phone className="h-3 w-3" /> Call
                                    </a>
                                  )}
                                  {l27Url && (
                                    <a href={l27Url} target="_blank" rel="noopener noreferrer" className="ml-auto flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-violet-700 bg-violet-50 hover:bg-violet-100 border border-violet-200 transition-colors">
                                      <ExternalLink className="h-3 w-3" /> L27
                                    </a>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : focusClientProfile?.todayJob ? (() => {
                  /* ── CUSTOMER: show today's job (same as CsInbox client panel) ── */
                  const tj = focusClientProfile.todayJob;
                  const tjUrl = Number(tj.bookingId) > 0 ? `https://maidsinblack.launch27.com/admin/bookings/${tj.bookingId}` : null;
                  const TjCard = tjUrl ? "a" : "div";
                  return (
                    <div>
                      <div className="text-xs uppercase tracking-[0.18em] text-slate-400 mt-2 mb-3">Today's job</div>
                      <TjCard
                        {...(tjUrl ? { href: tjUrl, target: "_blank", rel: "noopener noreferrer" } : {})}
                        className={`rounded-2xl border border-emerald-200 bg-emerald-50 p-3 space-y-1.5 block${tjUrl ? " hover:border-emerald-400 hover:bg-emerald-100 cursor-pointer transition" : ""}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-sm text-emerald-900">
                            {tj.serviceDateTime ? new Date(tj.serviceDateTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : tj.jobDate} · {tj.serviceType}
                          </div>
                          {tjUrl && <ExternalLink className="w-3 h-3 text-emerald-500 shrink-0 mt-0.5" />}
                        </div>
                        <div className="text-xs text-emerald-700 flex items-center gap-1">
                          <MapPin className="h-3 w-3" />{tj.jobAddress}
                        </div>
                        {(tj as any).teamName && (
                          <div className="text-xs text-emerald-700 flex items-center gap-1">
                            <Users className="h-3 w-3" />{(tj as any).teamName}
                          </div>
                        )}
                      </TjCard>
                    </div>
                  );
                })() : null}
              </div>
            </aside>
            {/* ── CENTER: Card ── */}
            <main style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0, flex: 1, minHeight: 0 }}>
              {/* Top bar */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center" }}>
                  <button onClick={backToHero} style={{ border: 0, background: "none", fontWeight: 700, color: "#4c4d63", cursor: "pointer", fontSize: 14, textAlign: "left" }}>× Exit Focus</button>
                  <div style={{ fontWeight: 800, fontSize: 14, color: "#17152d" }}>{cardIndex + 1} of {filteredCards.length}{focusFilter !== null ? ` (× filter)` : ""}</div>
                  <div style={{ textAlign: "right", color: "#7e829c", fontSize: 13 }}>Focus Mode 🎯</div>
                </div>
                {/* Filter tabs — always visible */}
                <div style={{ display: "flex", gap: 6, justifyContent: "center" }}>
                  <button
                    onClick={() => { setFocusFilter(null); setCardIndex(0); }}
                    style={{ padding: "4px 12px", borderRadius: 999, fontSize: 11, fontWeight: 700, border: "1px solid", cursor: "pointer",
                      background: focusFilter === null ? P : "#fff",
                      color: focusFilter === null ? "#fff" : "#6b7280",
                      borderColor: focusFilter === null ? P : "#e5e7eb" }}
                  >All ({cards.length})</button>
                  <button
                    onClick={() => { setFocusFilter("lead"); setCardIndex(0); }}
                    style={{ padding: "4px 12px", borderRadius: 999, fontSize: 11, fontWeight: 700, border: "1px solid", cursor: "pointer",
                      background: focusFilter === "lead" ? "#c2410c" : "#fff3e0",
                      color: focusFilter === "lead" ? "#fff" : "#c2410c",
                      borderColor: focusFilter === "lead" ? "#c2410c" : "#fed7aa",
                      opacity: leadCount === 0 ? 0.45 : 1 }}
                  >🔥 Leads ({leadCount})</button>
                  <button
                    onClick={() => { setFocusFilter("regular"); setCardIndex(0); }}
                    style={{ padding: "4px 12px", borderRadius: 999, fontSize: 11, fontWeight: 700, border: "1px solid", cursor: "pointer",
                      background: focusFilter === "regular" ? "#6d5cff" : "#ede9fe",
                      color: focusFilter === "regular" ? "#fff" : "#6d5cff",
                      borderColor: focusFilter === "regular" ? "#6d5cff" : "#ddd6fe",
                      opacity: regularCount === 0 ? 0.45 : 1 }}
                  >✦ Madison ({regularCount})</button>
                  <button
                    onClick={() => { setFocusFilter("cleaner"); setCardIndex(0); }}
                    style={{ padding: "4px 12px", borderRadius: 999, fontSize: 11, fontWeight: 700, border: "1px solid", cursor: "pointer",
                      background: focusFilter === "cleaner" ? "#15803d" : "#f0fdf4",
                      color: focusFilter === "cleaner" ? "#fff" : "#15803d",
                      borderColor: focusFilter === "cleaner" ? "#15803d" : "#bbf7d0",
                      opacity: teamCount === 0 ? 0.45 : 1 }}
                  >🚧 Teams ({teamCount})</button>
                </div>
              </div>
              {/* Progress bar */}
              <div style={{ height: 8, borderRadius: 999, background: "#ece9fa", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${progress}%`, background: `linear-gradient(90deg,${P},${P2})`, transition: ".3s" }} />
              </div>
              {/* Celebration or Card */}
              {showCelebration ? (
                <div style={{ border: "1px solid #e9e6fb", borderRadius: 26, background: "radial-gradient(circle at 80% 50%,#eee9ff,transparent 28%),radial-gradient(circle at 20% 50%,#fff1dd,transparent 28%),white", textAlign: "center", padding: "34px 28px", position: "relative", overflow: "hidden" }}>
                  <div style={{ width: 74, height: 74, margin: "0 auto", borderRadius: "50%", background: `linear-gradient(135deg,${P},${P2})`, color: "#fff", display: "grid", placeItems: "center", fontSize: 37, boxShadow: `0 15px 30px ${P}44` }}>✓</div>
                  <h2 style={{ fontSize: 28, margin: "12px 0 5px", fontFamily: "Georgia,serif", color: "#17152d" }}>Woohoo! 🎉</h2>
                  <p style={{ color: "#7e829c", marginBottom: 18 }}>Message sent successfully. Madison's got this one.</p>
                  <div style={{ display: "flex", justifyContent: "center", gap: 10, flexWrap: "wrap", marginBottom: 22 }}>
                    <div style={{ padding: "10px 14px", border: "1px solid #e9e6fb", borderRadius: 13, fontSize: 13, fontWeight: 800, background: "#fff" }}>⭐ +10 points</div>
                    <div style={{ padding: "10px 14px", border: "1px solid #e9e6fb", borderRadius: 13, fontSize: 13, fontWeight: 800, background: "#fff" }}>🔥 {sessionStreak} in a row</div>
                    <div style={{ padding: "10px 14px", border: "1px solid #e9e6fb", borderRadius: 13, fontSize: 13, fontWeight: 800, background: "#fff" }}>😊 Great job!</div>
                  </div>
                  <button onClick={onCelebrationContinue} style={{ padding: "13px 28px", background: `linear-gradient(135deg,${P},${P2})`, color: "#fff", border: "none", borderRadius: 14, fontWeight: 700, fontSize: 15, cursor: "pointer", boxShadow: `0 10px 22px ${P}33` }}>Continue to next card →</button>
                </div>
              ) : (
                <div key={currentCard.id} style={{ background: "#fff", borderRadius: 26, border: "1px solid #e9e6fb", boxShadow: "0 20px 55px rgba(67,45,145,.13)", overflowY: "auto", scrollbarWidth: "none", flex: 1, minHeight: 0 }}>
                  {currentCard.quickAction === "madison_sms_draft"
                    ? <MadisonSmsDraftCard key={currentCard.id} msg={msgObj} callerName="" onActed={() => onCardActed("sent")} />
                    : currentCard.quickAction === "madison_email_draft"
                    ? <MadisonEmailDraftCard key={currentCard.id} msg={msgObj} callerName="" onActed={() => onCardActed("sent")} />
                    : <MadisonCallSummaryCard key={currentCard.id} msg={msgObj} onCallBack={onCallBack} onTextBack={onTextBack} onActed={() => onCardActed("dismissed")} />}
                </div>
              )}
              {/* Nav */}
              {!showCelebration && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "130px 1fr", gap: 12 }}>
                    <button onClick={goPrev} disabled={cardIndex === 0} style={{ height: 54, border: "1px solid #ded9f5", background: "white", borderRadius: 14, fontWeight: 800, fontSize: 14, cursor: cardIndex === 0 ? "not-allowed" : "pointer", color: cardIndex === 0 ? "#d1d5db" : "#17152d" }}>← Prev</button>
                    <button onClick={goNext} style={{ height: 54, border: 0, background: `linear-gradient(135deg,${P},#7d56ff)`, color: "#fff", borderRadius: 14, fontWeight: 800, fontSize: 14, cursor: "pointer", boxShadow: `0 10px 22px ${P}33` }}>{cardIndex < filteredCards.length - 1 ? "Next →" : "Done ✓"}</button>
                  </div>
                  <div style={{ textAlign: "center", color: "#a0a3b5", fontSize: 12, marginTop: -4 }}>Next moves to the next card without acting. The card stays in your queue.</div>
                </>
              )}
            </main>
            {/* ── RIGHT: AiConcierge ── */}
            <aside style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
              {/* AiConcierge — pre-seeded with booking context */}
              <div style={{ flex: 1, minHeight: 0, borderRadius: 22, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                <AiConcierge
                  compact
                  initialSummary={focusClientProfile?.todayJob
                    ? `=== FOCUS MODE CONTEXT ===\nCustomer: ${focusClientProfile.todayJob.customerName ?? focusDraft?.senderName ?? 'Unknown'}\nToday's job: ${focusClientProfile.todayJob.serviceType ?? ''} at ${focusClientProfile.todayJob.serviceDateTime ? new Date(focusClientProfile.todayJob.serviceDateTime).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}) : focusClientProfile.todayJob.jobDate}\nAddress: ${focusClientProfile.todayJob.jobAddress ?? 'N/A'}\nTeam: ${(focusClientProfile.todayJob as any).teamName ?? 'N/A'}\nStatus: ${focusClientProfile.todayJob.jobStatus ?? focusClientProfile.todayJob.bookingStatus ?? 'scheduled'}`
                    : undefined
                  }
                />
              </div>
            </aside>
          </div>
          </div>
        );
      })()}
    </div>
  );
}
export default function CommandChat({ channelMsgs, channelLoading, callerName, onSendMessage, onJumpToJob, onSendThreadReply, onSwitchToToday, onSwitchToCS,
  onSwitchToCSSession, onSwitchToLeadsSession, onSwitchToLeadOps, awayStatus, onSetAwayStatus, senderStatusMap, agentList, isVisible, myNames: myNamesProp, openTasksSignal }: CommandChatProps) {
  const DEBUG_RENDER = import.meta.env.DEV || localStorage.getItem("debug-renders") === "1";
  if (DEBUG_RENDER) { console.log("[RENDER] CommandChat", performance.now().toFixed(1)); }
  const [composer, setComposer] = useState("");
  // Message quality check

    // @mention autocomplete
  const [mentionQuery, setMentionQuery] = useState<string | null>(null); // null = closed
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionStart, setMentionStart] = useState(0); // cursor pos of the '@'
  // @madison inline name picker state (must be declared before the useQuery calls below)
  const [madisonInlineQuery, setMadisonInlineQuery] = useState<string | null>(null);
  const [madisonInlineLockedName, setMadisonInlineLockedName] = useState<string | null>(null);
  const [madisonInlineLockedPhone, setMadisonInlineLockedPhone] = useState<string | null>(null);
  const madisonInlineDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Customer @mention — separate query for customer search
  const [customerMentionQuery, setCustomerMentionQuery] = useState<string | null>(null);
  const { data: customerMentionResults } = trpc.opsChat.searchCustomers.useQuery(
    { query: customerMentionQuery ?? "" },
    { enabled: (customerMentionQuery?.length ?? 0) >= 2, staleTime: 30_000 }
  );
  // Cleaner @mention — search cleaners/teams by name
  const { data: cleanerMentionResults } = trpc.opsChat.searchCleaners.useQuery(
    { query: customerMentionQuery ?? "" },
    { enabled: (customerMentionQuery?.length ?? 0) >= 2, staleTime: 30_000 }
  );
  // @madison inline name picker — fires while typing @madison text {name}
  const { data: madisonInlineCustomerData } = trpc.opsChat.searchCustomers.useQuery(
    { query: madisonInlineQuery ?? "" },
    { enabled: (madisonInlineQuery?.length ?? 0) >= 2, staleTime: 15_000 }
  );
  const { data: madisonInlineCleanerData } = trpc.opsChat.searchCleaners.useQuery(
    { query: madisonInlineQuery ?? "" },
    { enabled: (madisonInlineQuery?.length ?? 0) >= 2, staleTime: 15_000 }
  );
  const madisonInlineMatches = useMemo(() => {
    const customers = (madisonInlineCustomerData?.customers ?? []).map((c: { name: string; phone: string; city?: string | null; teamName?: string | null }) => ({ name: c.name, phone: c.phone, subtitle: c.city ?? c.teamName ?? "", isCleaner: false }));
    const cleaners = (madisonInlineCleanerData?.cleaners ?? []).map((c: { name: string; phone: string; teamName?: string | null }) => ({ name: c.name, phone: c.phone, subtitle: c.teamName ?? "", isCleaner: true }));
    return [...customers, ...cleaners].slice(0, 5);
  }, [madisonInlineCustomerData, madisonInlineCleanerData]);
    // Map of name → phone for @[Name] token format (populated on mention selection)
  const mentionPhoneMapRef = useRef<Record<string, string>>({});
  // ── SMS mode (triggered by @customer selection) ──────────────────────────
  const [smsTarget, setSmsTarget] = useState<{ name: string; phone: string; teamName?: string | null; lastJobDate?: string | null } | null>(null);
  const [smsDraft, setSmsDraft] = useState("");
  const smsDraftRef = useRef<HTMLTextAreaElement>(null);
  const sendClientSmsMutation = trpc.opsChat.startCsConversation.useMutation({
    onSuccess: (_data, variables) => {
      // Write a real command-channel card via onSendMessage so it:
      //   1. Gets persisted to DB (survives refetchInterval)
      //   2. Goes through the selfSentAtRef suppression path (no SSE echo wipe)
      //   3. Gets the same optimistic update as every other command message
      const meta = JSON.stringify({
        customerName: smsTarget?.name ?? "",
        phone: variables.phone,
        agentName: callerName,
        teamName: smsTarget?.teamName ?? null,
        lastJobDate: smsTarget?.lastJobDate ?? null,
        sentAt: Date.now(),
      });
      onSendMessage(variables.firstMessage, undefined, undefined, "sms_to_client", meta);
      setSmsDraft("");
      setSmsTarget(null);
      toast.success("SMS sent");
    },
    onError: (err) => {
      toast.error(`SMS failed: ${err.message}`);
    },
  });
  // ── SMS mode (triggered by @cleaner/team selection) ─────────────────────
  const [smsTeamTarget, setSmsTeamTarget] = useState<{ name: string; phone: string } | null>(null);
  const [smsTeamDraft, setSmsTeamDraft] = useState("");
  const smsTeamDraftRef = useRef<HTMLTextAreaElement>(null);
  const sendTeamSmsMutation = trpc.opsChat.startCsConversation.useMutation({
    onSuccess: (_data, variables) => {
      const meta = JSON.stringify({
        teamName: smsTeamTarget?.name ?? "",
        phone: variables.phone,
        agentName: callerName,
        sentAt: Date.now(),
      });
      onSendMessage(variables.firstMessage, undefined, undefined, "sms_to_team", meta);
      setSmsTeamDraft("");
      setSmsTeamTarget(null);
      toast.success("SMS sent to team");
    },
    onError: (err) => {
      toast.error(`SMS failed: ${err.message}`);
    },
  });
  // ── Issues tab state ─────────────────────────────────────────────────────
  const [leftTab, setLeftTab] = useState<"chat" | "issues">("chat");
  const [rightTab, setRightTab] = useState<"leads" | "followups">("leads");
  const [rightSearch, setRightSearch] = useState("");
  const [rightFilter, setRightFilter] = useState<"all"|"hot"|"new"|"follow">("all");
  const [centerView, setCenterView] = useState<"chat" | "issues" | "calls">("chat");
  // ── AI Call Command Center state ─────────────────────────────────────────
  const [issueDialogJob, setIssueDialogJob] = useState<{ id: number; date: string } | null>(null);
  const [callLogOpen, setCallLogOpen] = useState(false);
  // issueOwners: keyed by issueKey → owner name (DB-backed via getIssueOwnership)
  const [issueOwners, setIssueOwners] = useState<Record<string, string>>({});
  // issueResolved: keyed by issueKey → true when resolved (DB-backed)
  const [issueResolved, setIssueResolved] = useState<Record<string, boolean>>({}); 
  // selectedIssueKey: which issue is expanded in center Issues view
  const [selectedIssueKey, setSelectedIssueKey] = useState<string | null>(null);
  // expandedComments: set of issueKeys whose comment thread is open
  const [expandedComments, setExpandedComments] = useState<Set<string>>(new Set());
  const [chatConvertModal, setChatConvertModal] = useState<(ConvertModalState & { msgId: number }) | null>(null);
  const [highlightedIssueKey, setHighlightedIssueKey] = useState<string | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [followUpsOpen, setFollowUpsOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState(false);
  // conciergeOpen removed — OperationsPanel (missions) is in right panel; AiConcierge is in Focus Mode popup
  const [objectionOpen, setObjectionOpen] = useState(false);
  const [followUpsInitialId, setFollowUpsInitialId] = useState<number | null>(null);
  const [fuPanelExpanded, setFuPanelExpanded] = useState(true);
  const { data: fuPanelItems = [] } = trpc.followUps.list.useQuery(undefined, { staleTime: 60_000, refetchInterval: 2 * 60_000 });
  const [overdueAcknowledged, setOverdueAcknowledged] = useState<Set<number>>(new Set());
  const { user: currentUser } = useAuth();
  const currentFirstName = currentUser?.name?.split(/\s+/)[0]?.toLowerCase() ?? "";
  const overdueItems = (fuPanelItems as any[]).filter((fu) =>
    fu.dueAt < Date.now() &&
    !fu.completedAt &&
    !overdueAcknowledged.has(fu.id) &&
    currentFirstName.length > 0 &&
    (fu.owner as string)?.toLowerCase().startsWith(currentFirstName)
  );
  const showOverdueModal = overdueItems.length > 0;
  const completeFuMutation = trpc.followUps.complete.useMutation({
    onSuccess: () => { utils.followUps.list.invalidate(); },
  });
  const [broadcastMsg, setBroadcastMsg] = useState("");
  const threadBottomRef = useRef<HTMLDivElement>(null);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // ── Slack-style thread panel state ──────────────────────────────────────────
  const [openThreadId, setOpenThreadId] = useState<number | null>(null);
  const [allThreadsOpen, setAllThreadsOpen] = useState(false);
  const [leadRepliesOpen, setLeadRepliesOpen] = useState(false);
  const [csSmsOpen, setCsSmsOpen] = useState(false);
  const [missedCallsOpen, setMissedCallsOpen] = useState(false);
  const [emailsOpen, setEmailsOpen] = useState(false);
  const [quickReplyTarget, setQuickReplyTarget] = useState<{ customer: CustomerData; view: "sms" | "email"; lastMessage?: string; emailSubject?: string; isLeadChat?: boolean; sessionId?: number } | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [taskRefetchTick, setTaskRefetchTick] = useState(0);
  // ── Operations Center — active lead/session context for right panel ────────
  const [activeOpsSession, setActiveOpsSession] = useState<{ sessionId: number; customerName: string; initials: string } | null>(null);
  const [missionRefetchKey, setMissionRefetchKey] = useState(0);
  const [dueTaskPopupDismissed, setDueTaskPopupDismissed] = useState<Set<number>>(() => new Set());
  const { data: dueTasks = [] } = trpc.tasks.getDue.useQuery(undefined, {
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const visibleDueTasks = (dueTasks as any[]).filter((t: any) => !dueTaskPopupDismissed.has(t.id));
  const [threadRefetchTick, setThreadRefetchTick] = useState(0);
  const { data: activeThreads = [] } = trpc.opsChat.listActiveThreads.useQuery(undefined, {
    refetchInterval: 30_000,
  });
  const activeThreadCount = (activeThreads as any[]).length;
  const unreadThreadCount = (activeThreads as any[]).filter((t: any) => t.hasUnread).length;
  const [hiddenLeadIds, setHiddenLeadIds] = useState<Set<number>>(new Set());
  const { data: rawLeadReplies = [] } = trpc.leads.getLeadReplies.useQuery(undefined, {
    refetchInterval: 30_000,
    staleTime: 0,
  });
  const leadReplies = (rawLeadReplies as any[]).filter((l: any) => !hiddenLeadIds.has(l.id));
  const leadRepliesCount = leadReplies.length;
  const unreadLeadRepliesCount = leadReplies.filter((l: any) => l.isUnread).length;
  // ── Email inbox unread count ─────────────────────────────────────────────────
  const { data: emailUnreadData } = trpc.gmail.getUnreadCount.useQuery(undefined, {
    refetchInterval: 60_000,
    retry: false,
    staleTime: 0, // Always refetch when cache is invalidated (e.g. after marking email read in inbox)
  });
  const emailUnreadCount = emailUnreadData?.count ?? 0;
  // ── Email thread list for the slide-in panel ────────────────────────────────
  const { data: emailThreadsData } = trpc.gmail.listThreads.useQuery(
    { maxResults: 50, unreadOnly: true },
    { staleTime: 30_000, refetchInterval: 60_000, retry: false, enabled: emailsOpen }
  );
  const emailThreadsList = emailThreadsData?.threads ?? [];
  // ── Always-on poll: triggers Madison email draft cards even when sidebar is closed
  trpc.gmail.listThreads.useQuery(
    { maxResults: 20, unreadOnly: true },
    { staleTime: 60_000, refetchInterval: 60_000, retry: false }
  );
  // ── Missed Calls today count (pending only) ─────────────────────────────────
  const { data: missedCallsTodayData, refetch: refetchMissedCallsToday } = trpc.missedCalls.getPendingCount.useQuery(
    { todayOnly: true },
    { staleTime: 30_000, refetchInterval: 60_000, retry: false }
  );
  const missedCallsTodayCount = missedCallsTodayData?.count ?? 0;
  // ── Missed calls list for the slide-in panel ────────────────────────────────
  const { data: missedCallsListData = [], refetch: refetchMissedCallsList } = trpc.missedCalls.listMissedCalls.useQuery(
    { filter: "pending", limit: 100, offset: 0 },
    { staleTime: 30_000, refetchInterval: 60_000, retry: false, enabled: missedCallsOpen }
  );
  // ── Unanswered CS SMS count (202-888-5362 line only) ─────────────────────────
  const { data: csUnansweredData } = trpc.leads.getUnansweredCsCount.useQuery(undefined, {
    staleTime: 0, refetchInterval: 60_000, retry: false,
  });
  // Optimistically-hidden session IDs — removed from list immediately on checkmark click
  const [hiddenCsSessionIds, setHiddenCsSessionIds] = useState<Set<number>>(new Set());
  const rawCsUnansweredSessions = csUnansweredData?.sessions ?? [];
  const csUnansweredSessions = rawCsUnansweredSessions.filter(s => !hiddenCsSessionIds.has(s.id));
  const hiddenSessions = rawCsUnansweredSessions.filter(s => hiddenCsSessionIds.has(s.id));
  const ONE_HOUR_MS = 60 * 60 * 1000;
  const FIFTEEN_MIN_MS = 15 * 60 * 1000;
  const hiddenUrgentCount = hiddenSessions.filter(s => s.ageMs > ONE_HOUR_MS).length;
  const hiddenWarningCount = hiddenSessions.filter(s => s.ageMs > FIFTEEN_MIN_MS && s.ageMs <= ONE_HOUR_MS).length;
  const csUnansweredCount = Math.max(0, (csUnansweredData?.count ?? 0) - hiddenCsSessionIds.size);
  const csUnansweredUrgent = Math.max(0, (csUnansweredData?.urgentCount ?? 0) - hiddenUrgentCount);
  const csUnansweredWarning = Math.max(0, (csUnansweredData?.warningCount ?? 0) - hiddenWarningCount);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Guard: prevent duplicate "I'm Back" messages when button click + keystroke both fire
  const imBackFiredRef = useRef(false);

  const utils = trpc.useUtils();

  const resolveSessionFromBanner = trpc.leads.resolveSession.useMutation({
    onSuccess: (_data, variables) => {
      utils.leads.getUnansweredCsCount.invalidate();
      // Surgical cache update: mark only the resolved session — no full refetch.
      const resolvedAt = new Date();
      utils.leads.listCsInbox.setData({ showResolved: true }, (old) => {
        if (!old) return old;
        return old.map((s) =>
          s.id === variables.sessionId ? { ...s, csResolvedAt: resolvedAt } : s
        );
      });
      utils.leads.getLeadReplies.invalidate();
    },
  });
  const [hiddenEmailThreadIds, setHiddenEmailThreadIds] = useState<Set<string>>(new Set());
  const completeEmailThread = trpc.gmail.completeThread.useMutation({
    onSuccess: () => {
      utils.gmail.listThreads.invalidate();
      utils.gmail.getUnreadCount.invalidate();
    },
  });

  const { data: cmdData, isLoading: cmdLoading } = trpc.opsChat.getCommandChatData.useQuery(undefined, {
    refetchInterval: 60_000, // SSE triggers immediate refetch; interval is fallback only
  });

  // ── Recent call recordings — queried directly from DB, same as CsInbox ─────────────
  const { data: recentCallRecordings = [] } = trpc.leads.getRecentCallRecordings.useQuery(
    { limit: 20 },
    { refetchInterval: 30_000 }
  );

  // ── SSE real-time updates (CommandChat owns its own stream connection) ──────────────
  // CommandChat is rendered inside OpsChat which also calls useOpsStream.
  // Both hooks open separate SSE connections; the server handles multiple clients.
  useOpsStream({
    onNewMessage: (channel, _jobId, threadParentId) => {
      if (channel === "command" || !channel) {
        utils.opsChat.getCommandChatData.invalidate();
        utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
        // If this is a thread reply, also bump the thread refetch tick
        if (threadParentId) {
          setThreadRefetchTick(t => t + 1);
        }
      }
    },
    onJobUpdate: () => {
      utils.opsChat.getCommandChatData.invalidate();
    },
    onLeadUpdate: () => {
      utils.opsChat.getCommandChatData.invalidate();
      // Also refresh channel messages so the hot leads tray reflects claim changes
      utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
      utils.leads.list.invalidate();
      // Refresh lead replies notification immediately on any inbound lead event
      utils.leads.getLeadReplies.invalidate();
      // Refresh unanswered CS SMS count
      utils.leads.getUnansweredCsCount.invalidate();
    },
    onReactionUpdate: () => {
      refetchReactions();
    },
    onIssueComment: (issueKey) => {
      // Invalidate the specific issue's comment thread so all agents see it instantly
      utils.opsChat.getIssueComments.invalidate({ issueKey });
    },
    onLeadAssignment: () => {
      // Refresh the pending assignment query so the overlay appears for the assigned agent
      utils.leads.getPendingAssignment.invalidate();
      utils.opsChat.getCommandChatData.invalidate();
      utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
    },
    onSuperAlert: () => {
      // Refresh pending super-alerts so the overlay appears immediately for targeted agents
      utils.opsChat.getPendingSuperAlerts.invalidate();
      utils.opsChat.getSuperAlertMessageIds.invalidate();
      utils.opsChat.getCommandChatData.invalidate();
      utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
    },
    onMissedCall: () => {
      refetchMissedCallsToday();
      refetchMissedCallsList();
    },
    onMissedCallResolved: () => {
      refetchMissedCallsToday();
      refetchMissedCallsList();
    },
    onTaskUpdate: () => {
      utils.tasks.list.invalidate();
      utils.tasks.listMine.invalidate();
      utils.tasks.getDue.invalidate();
      setTaskRefetchTick(t => t + 1);
    },
    onCsMissionUpdate: (sessionId) => {
      // Only bump refetch key if the update is for the currently active session
      setActiveOpsSession(prev => {
        if (prev && prev.sessionId === sessionId) {
          setMissionRefetchKey(k => k + 1);
        }
        return prev;
      });
    },
  }, { label: "CommandChat" });

  // Fetch message IDs that triggered super-alerts (for ⚡ badge rendering)
  // MUST be declared here (early) because the message render loop at line ~924 uses superAlertMsgSet
  const { data: superAlertMsgIds = [] } = trpc.opsChat.getSuperAlertMessageIds.useQuery(
    { channel: "command" },
    { staleTime: 0, refetchInterval: 60_000 }
  );
  const superAlertMsgSet = useMemo(() => new Set(superAlertMsgIds), [superAlertMsgIds]);

  // Load all agent photo URLs for message bubble avatars
  const { data: agentPhotoData } = trpc.opsChat.getAllAgentPhotoMap.useQuery(undefined, {
    staleTime: 2 * 60 * 1000,
    retry: false,
  });
  const senderPhotoMap: Record<string, string | null> = useMemo(() => agentPhotoData?.photos ?? {}, [agentPhotoData?.photos]);
  // All agent names available for @mention autocomplete (exclude self)
  const mentionNames = useMemo(() => {
    const all = Object.keys(senderPhotoMap).filter(n => n && n !== callerName);
    // Deduplicate: if two names share the same first name, keep only the longer (full) name
    const byFirst: Record<string, string> = {};
    for (const name of all) {
      const first = name.split(" ")[0].toLowerCase();
      if (!byFirst[first] || name.length > byFirst[first].length) {
        byFirst[first] = name;
      }
    }
    return Object.values(byFirst).sort();
  }, [senderPhotoMap, callerName]);
  const mentionSuggestions = useMemo(
    () => mentionQuery === null ? [] : mentionNames.filter(n => n.toLowerCase().startsWith(mentionQuery.toLowerCase())),
    [mentionNames, mentionQuery]
  );

  // Customer mention suggestions (separate from agent mentions)
  const customerSuggestions = useMemo(
    () => customerMentionQuery === null ? [] : (customerMentionResults?.customers ?? []),
    [customerMentionQuery, customerMentionResults]
  );

  // Cleaner/team mention suggestions
  const cleanerSuggestions = useMemo(
    () => customerMentionQuery === null ? [] : (cleanerMentionResults?.cleaners ?? []),
    [customerMentionQuery, cleanerMentionResults]
  );

  // ── Notification sound + OS notification ──────────────────────────────────────
  const { playSound: playNotification, muted: notifMuted, toggleMute } = useNotificationSound();
  const { notify: osNotify, requestPermission: requestOsPermission } = useOsNotification();
  // -1 sentinel: means "not yet initialized" — prevents spurious sound on first load/remount
  const prevMsgCountRef = useRef(-1);

  // Request OS notification permission on first user interaction
  useEffect(() => {
    const unlock = () => {
      requestOsPermission();
      document.removeEventListener("click", unlock, true);
    };
    document.addEventListener("click", unlock, true);
    return () => document.removeEventListener("click", unlock, true);
  }, [requestOsPermission]);

  // ── Typing indicator ───────────────────────────────────────────────────────────
  const { typers: cmdTypers, onKeyPress: onCmdKeyPress, onBlur: onCmdBlur } = useTypingIndicator("command");

  const dismissSystemCardMutation = trpc.opsChat.dismissSystemCard.useMutation({
    onSuccess: () => {
      utils.opsChat.getCommandChatData.invalidate();
      utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
    },
  });
  const claimLeadMutation = trpc.opsChat.claimLead.useMutation({
    onSuccess: (res) => {
      if (!res.success && 'alreadyClaimedBy' in res) {
        toast.info(`Already claimed by ${res.alreadyClaimedBy}`);
      } else {
        toast.success("Lead claimed!");
        // Refresh channel messages so the hot leads tray card shows claimed state
        utils.opsChat.listChannelMessages.invalidate({ channel: "command" });
        utils.leads.list.invalidate();
      }
    },
    onError: (err) => toast.error("Claim failed", { description: err.message }),
  });

  const broadcastMutation = trpc.opsChat.broadcastSmsToCleaners.useMutation({
    onSuccess: (res) => {
      toast.success(`Broadcast sent to ${res.sent} cleaner${res.sent !== 1 ? "s" : ""}`, { description: res.failed > 0 ? `${res.failed} failed` : undefined });
      setBroadcastOpen(false);
      setBroadcastMsg("");
    },
    onError: (err) => {
      toast.error("Broadcast failed", { description: err.message });
    },
  });

  // ── Team ETA modal state ─────────────────────────────────────────────────
  const [teamEtaOpen, setTeamEtaOpen] = useState(false);
  const etaTodayDate = useMemo(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }), []);
  const { data: etaTeams } = trpc.fieldMgmt.getTeamEtaSummary.useQuery(
    { date: etaTodayDate },
    { refetchInterval: 60_000, staleTime: 30_000 }
  );
  const movingTeamsCount = useMemo(() => {
    if (!etaTeams) return 0;
    return etaTeams.filter(t => {
      const s = t.currentJobStatus as string;
      return s === "on_the_way" || s === "in_progress" || s === "finishing_up" || s === "wrapping_up";
    }).length;
  }, [etaTeams]);

  // ── Issue Engine (Phase 1) state ──────────────────────────────────────────
  const [issueEngineOverlayOpen, setIssueEngineOverlayOpen] = useState(false);
  const [issueEngineInitialId, setIssueEngineInitialId] = useState<number | null>(null);
  const [createIssueModalOpen, setCreateIssueModalOpen] = useState(false);
  const [kudosModalOpen, setKudosModalOpen] = useState(false);
  const [createIssueDefaultTitle, setCreateIssueDefaultTitle] = useState("");
  // Issue count badges per assignee (active = open + not waiting)
  const { data: issueCountsData } = trpc.opsChat.getIssueCountsByAssignee.useQuery(undefined, {
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
  const issueCountMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const row of issueCountsData ?? []) m[row.ownerName] = row.count;
    return m;
  }, [issueCountsData]);
  // ── Open Issue modal state ─────────────────────────────────────────────────
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueTitle, setIssueTitle] = useState("");
  const [issueNote, setIssueNote] = useState("");
  const [issueJobId, setIssueJobId] = useState<number | undefined>(undefined);
  const openIssueMutation = trpc.opsChat.openIssue.useMutation({
    onSuccess: () => {
      toast.success("Issue posted to Command Chat");
      setIssueOpen(false); setIssueTitle(""); setIssueNote(""); setIssueJobId(undefined);
      utils.opsChat.getCommandChatData.invalidate();
    },
    onError: (err) => toast.error("Failed to post issue", { description: err.message }),
  });

  // ── Set Reminder modal state ───────────────────────────────────────────────
  const [reminderOpen, setReminderOpen] = useState(false);
  const [reminderBody, setReminderBody] = useState("");
  const [reminderMinutes, setReminderMinutes] = useState<number>(15);
  const [reminderCustom, setReminderCustom] = useState("");
  const setReminderMutation = trpc.opsChat.setReminder.useMutation({
    onSuccess: () => {
      const mins = reminderMinutes === -1 ? parseInt(reminderCustom, 10) : reminderMinutes;
      toast.success(`Reminder set for ${mins} min from now`);
      setReminderOpen(false); setReminderBody(""); setReminderMinutes(15); setReminderCustom("");
    },
    onError: (err) => toast.error("Failed to set reminder", { description: err.message }),
  });

  // ── Pin Note modal state ───────────────────────────────────────────────────
  const [pinOpen, setPinOpen] = useState(false);
  const [pinBody, setPinBody] = useState("");
  const { data: activePin, refetch: refetchPin } = trpc.opsChat.getChannelPin.useQuery({ channel: "command" }, { refetchInterval: 60_000 });
  const { data: todayJobsData } = trpc.opsChat.listTodayJobs.useQuery(undefined, { staleTime: 60_000 });
  const pinNoteMutation = trpc.opsChat.pinNote.useMutation({
    onSuccess: () => {
      toast.success("Note pinned!"); setPinOpen(false); setPinBody(""); refetchPin();
    },
    onError: (err) => toast.error("Failed to pin note", { description: err.message }),
  });
  const dismissPinMutation = trpc.opsChat.dismissPin.useMutation({
    onSuccess: () => { toast.success("Pin dismissed"); refetchPin(); },
  });

   // ── Super-alert overlay ──────────────────────────────────────────────────────
  // Read from the shared React Query cache populated by SuperAlertWatcher (no duplicate poll).
  // SuperAlertWatcher owns the 3s polling; CommandChat just reads the cached value.
  const { data: pendingSuperAlerts = [] } = trpc.opsChat.getPendingSuperAlerts.useQuery(
    undefined,
    { staleTime: 0, refetchOnWindowFocus: false }
  );
  const acknowledgeSuperAlertMutation = trpc.opsChat.acknowledgeSuperAlert.useMutation({
    onSuccess: () => { utils.opsChat.getPendingSuperAlerts.invalidate(); },
    onError: (err) => toast.error("Failed to dismiss alert", { description: err.message }),
  });
  // Show the oldest unacknowledged super-alert as the active overlay
  const activeSuperAlert = pendingSuperAlerts[0] ?? null;

  // ── Announce Booking modal state ───────────────────────────────────────────
  const [bookingOpen, setBookingOpen] = useState(false);
  const [showGlitter, setShowGlitter] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // ── First Message Generator modal state ─────────────────────────────────────
  const [firstMsgOpen, setFirstMsgOpen] = useState(false);
  const [firstMsgDetails, setFirstMsgDetails] = useState("");
  const [firstMsgResult, setFirstMsgResult] = useState("");
  const [firstMsgCopied, setFirstMsgCopied] = useState(false);
  const generateFirstMessageMutation = trpc.tools.generateFirstMessage.useMutation({
    onSuccess: (data) => { setFirstMsgResult(data.message); setFirstMsgCopied(false); },
    onError: (err) => toast.error("Failed to generate message", { description: err.message }),
  });

  // ── Quote-reply state ─────────────────────────────────────────────────────
  const [replyTo, setReplyTo] = useState<{ id: number; body: string; author: string } | null>(null);

  // ── Read receipts (seenBy) ─────────────────────────────────────────────────
  const myCommandMsgIds = useMemo(
    () => channelMsgs.filter(m => m.from === callerName).map(m => m.id).filter(id => id > 0),
    [channelMsgs, callerName]
  );
  const { data: commandSeenByBulk } = trpc.opsChat.getSeenByBulk.useQuery(
    { messageIds: myCommandMsgIds, channel: "command" },
    { enabled: myCommandMsgIds.length > 0, refetchInterval: 60_000 }
  );
  const commandSeenByMap = useMemo(() => {
    const map: Record<number, string[]> = {};
    for (const entry of commandSeenByBulk?.reads ?? []) {
      if (!map[entry.messageId]) map[entry.messageId] = [];
      map[entry.messageId].push(entry.callerName);
    }
    return map;
  }, [commandSeenByBulk]);

  // ── Reactions ────────────────────────────────────────────────────────────────
  // getReactions is a mutation (POST) to avoid HTTP 414 when hundreds of IDs are sent.
  const cmdMsgIds = useMemo(() => channelMsgs.map(m => m.id).filter(id => Number.isFinite(id) && id > 0), [channelMsgs]);
  const [reactionsData, setReactionsData] = useState<{ reactions: Array<{ messageId: number; callerId: string; callerName: string; emoji: string }> } | undefined>(undefined);
  const getReactionsMutation = trpc.opsChat.getReactions.useMutation({
    onSuccess: (data) => setReactionsData(data),
  });
  const refetchReactions = useCallback(() => {
    if (cmdMsgIds.length > 0) getReactionsMutation.mutate({ messageIds: cmdMsgIds });
  }, [cmdMsgIds]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    refetchReactions();
    const interval = setInterval(refetchReactions, 10_000);
    return () => clearInterval(interval);
  }, [refetchReactions]);
  const reactionsByMsgId = useMemo(() =>
    (reactionsData?.reactions ?? []).reduce<Record<number, Array<{ callerId: string; callerName: string; emoji: string }>>>(
      (acc: Record<number, Array<{ callerId: string; callerName: string; emoji: string }>>, r: { messageId: number; callerId: string; callerName: string; emoji: string }) => {
        if (!acc[r.messageId]) acc[r.messageId] = [];
        acc[r.messageId].push(r);
        return acc;
      }, {}
    ),
  [reactionsData]);
  const toggleReactionMutation = trpc.opsChat.toggleReaction.useMutation({ onSuccess: () => refetchReactions() });
  const callClientRunningLateMutation = trpc.fieldMgmt.callClientRunningLate.useMutation();
  const [callingClientJobId, setCallingClientJobId] = useState<number | null>(null);
  const [clientCallDone, setClientCallDone] = useState<Set<number>>(new Set());
  // Confirmation dialog state for "Call Client (Running Late)"
  const [callConfirmState, setCallConfirmState] = useState<{
    cleanerJobId: number;
    clientName: string | null;
    etaLabel: string | null;
    detectedFromSms: boolean;
    smsText: string | null;
    isTestCard: boolean;
  } | null>(null);
  // Editable ETA time string in the confirmation dialog ("HH:MM" 24h, or "" for no ETA)
  const [editedEtaTime, setEditedEtaTime] = useState<string>("");

  /** Convert a "HH:MM" 24h string to a Unix ms timestamp for today (ET). Returns null if blank/invalid. */
  function etaTimeStringToMs(timeStr: string): number | null {
    if (!timeStr) return null;
    const [hStr, mStr] = timeStr.split(":");
    const h = parseInt(hStr, 10);
    const m = parseInt(mStr, 10);
    if (isNaN(h) || isNaN(m)) return null;
    // Build timestamp treating input as ET (America/New_York) — avoids server-timezone drift.
    const now = new Date();
    const etParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now);
    const year  = etParts.find(p => p.type === "year")!.value;
    const month = etParts.find(p => p.type === "month")!.value;
    const day   = etParts.find(p => p.type === "day")!.value;
    // Find the ET UTC offset by comparing a known UTC noon to what ET wall clock shows.
    const noonUtc = new Date(`${year}-${month}-${day}T12:00:00Z`);
    const etNoonParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(noonUtc);
    const etNoonH = parseInt(etNoonParts.find(p => p.type === "hour")!.value, 10);
    // etOffsetHours = how many hours ET is behind UTC (e.g. 4 for EDT, 5 for EST)
    const etOffsetHours = 12 - etNoonH;
    // Build the target UTC timestamp: ET wall clock time + offset = UTC
    const etMidnightUtc = Date.UTC(
      parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10)
    );
    const eta = new Date(etMidnightUtc + (h + etOffsetHours) * 3_600_000 + m * 60_000);
    // If the time is in the past by more than 1 hour, skip
    if (eta.getTime() < now.getTime() - 60 * 60 * 1000) return null;
    return eta.getTime();
  }

  /** Format a "HH:MM" 24h string as a human-readable 12h label for the call script preview. */
  function etaTimeStringToLabel(timeStr: string): string | null {
    const ms = etaTimeStringToMs(timeStr);
    if (!ms) return null;
    return new Date(ms).toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "America/New_York",
    });
  }

  async function executeCallClientRunningLate(cleanerJobId: number) {
    const etaOverrideMs = etaTimeStringToMs(editedEtaTime) ?? undefined;
    const testMode = callConfirmState?.isTestCard ?? false;
    setCallConfirmState(null);
    setEditedEtaTime("");
    setCallingClientJobId(cleanerJobId);
    try {
      await callClientRunningLateMutation.mutateAsync({ cleanerJobId, etaOverrideMs, ...(testMode ? { testMode: true } : {}) });
      setClientCallDone(prev => new Set(prev).add(cleanerJobId));
    } catch (err: any) {
      alert(err?.message ?? "Failed to call client");
    } finally {
      setCallingClientJobId(null);
    }
  }

  const chatPrefillMutation = trpc.opsChat.prefillIssueFromComment.useMutation();
  const chatConvertMutation = trpc.opsChat.convertChatMessageToIssue.useMutation();
  const openChatConvert = useCallback(async (msgId: number, msgBody: string) => {
    setChatConvertModal({ msgId, commentId: msgId, commentBody: msgBody, title: "", severity: "Medium", team: "", customer: "", loading: true, submitting: false });
    try {
      const prefill = await chatPrefillMutation.mutateAsync({ commentBody: msgBody });
      setChatConvertModal(prev => prev ? { ...prev, title: prefill.title, severity: prefill.severity, team: prefill.team, customer: prefill.customer, loading: false } : null);
    } catch {
      setChatConvertModal(prev => prev ? { ...prev, loading: false } : null);
    }
  }, [chatPrefillMutation]); // chatPrefillMutation ref is stable from trpc
  async function submitChatConvert() {
    if (!chatConvertModal || chatConvertModal.submitting) return;
    setChatConvertModal(prev => prev ? { ...prev, submitting: true } : null);
    try {
      const result = await chatConvertMutation.mutateAsync({
        messageId: chatConvertModal.msgId,
        title: chatConvertModal.title,
        severity: chatConvertModal.severity,
        team: chatConvertModal.team,
        customer: chatConvertModal.customer,
        authorName: callerName,
        channel: "command",
        sourceMessageBody: chatConvertModal.commentBody,
      });
      setChatConvertModal(null);
      utils.opsChat.getCommandChatData.invalidate();
      if (result.newIssueKey) {
        setLeftTab("issues");
        setCenterView("issues");
        setHighlightedIssueKey(result.newIssueKey);
        setTimeout(() => {
          const el = document.getElementById(`issue-card-${result.newIssueKey}`);
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(() => setHighlightedIssueKey(null), 3000);
        }, 150);
      }
    } catch {
      setChatConvertModal(prev => prev ? { ...prev, submitting: false } : null);
    }
  }

  // ── Scroll-to-original ────────────────────────────────────────────────────────────────
  const cmdMsgRefMap = useRef<Map<number, HTMLDivElement>>(new Map());
  const [highlightedCmdMsgId, setHighlightedCmdMsgId] = useState<number | null>(null);

  // ── Inline header search ────────────────────────────────────────────────────
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchMatchIds = useMemo(() => {
    if (!searchQuery.trim()) return new Set<number>();
    const q = searchQuery.toLowerCase();
    return new Set(channelMsgs.filter(m => m.body.toLowerCase().includes(q)).map(m => m.id));
  }, [searchQuery, channelMsgs]);
  const searchMatchList = useMemo(() => {
    if (!searchQuery.trim()) return [];
    return channelMsgs.filter(m => searchMatchIds.has(m.id));
  }, [searchQuery, searchMatchIds, channelMsgs]);
  const [searchResultIdx, setSearchResultIdx] = useState(0);
  function openSearch() {
    setSearchOpen(true);
    setSearchQuery("");
    setSearchResultIdx(0);
    setTimeout(() => searchInputRef.current?.focus(), 50);
  }
  function closeSearch() {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResultIdx(0);
  }
  function navigateSearchResult(dir: 1 | -1) {
    if (searchMatchList.length === 0) return;
    const next = (searchResultIdx + dir + searchMatchList.length) % searchMatchList.length;
    setSearchResultIdx(next);
    const target = searchMatchList[next];
    if (target) scrollToCmdMsg(target.id);
  }

  const scrollToCmdMsg = useCallback((id: number) => {
    const el = cmdMsgRefMap.current.get(id);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedCmdMsgId(id);
    setTimeout(() => setHighlightedCmdMsgId(null), 1800);
  }, []); // cmdMsgRefMap is a ref (stable), setHighlightedCmdMsgId is a setter (stable)

  // ── Inline issue note editing (right panel auto-raised issues) ──────────────
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");
  const updateIssueNoteMutation = trpc.opsChat.updateIssueNote.useMutation({
    onSuccess: () => {
      toast.success("Note saved");
      setEditingNoteId(null);
      utils.opsChat.getCommandChatData.invalidate();
    },
    onError: (err) => toast.error("Failed to save note", { description: err.message }),
  });

  // ── Resolve Issue modal state (Command Chat general_issue) ────────────────────
  const [resolveIssueOpen, setResolveIssueOpen] = useState(false);
  const [resolveIssueMessageId, setResolveIssueMessageId] = useState<number | null>(null);
  const [resolveIssueKey, setResolveIssueKey] = useState<string | null>(null);
  const [resolveIssueTitle, setResolveIssueTitle] = useState("");
  const [resolveIssueNote, setResolveIssueNote] = useState("");
  const [resolveIssueNoteText, setResolveIssueNoteText] = useState("");
  const [resolveIssueSubmitting, setResolveIssueSubmitting] = useState(false);
  const glitterRunning = useRef(false);
  const triggerGlitter = () => {
    if (glitterRunning.current) return; // already playing — ignore
    glitterRunning.current = true;
    setShowGlitter(true);
    // Hard fallback: force-stop after 6.5s in case onDone never fires
    setTimeout(() => {
      glitterRunning.current = false;
      setShowGlitter(false);
    }, 6500);
  };

  // ── Celebration sound helper ───────────────────────────────────────────────
  const playCelebrationSound = useCallback(() => {
    if (ALERT_SOUNDS_OFF) return;
    try {
      const audio = new Audio("https://d2xsxph8kpxj0f.cloudfront.net/310519663254023424/CAeRhAUjAZoEuxNGm5QbPr/celebration_chime_648a50c1.wav");
      audio.volume = 0.7;
      audio.play().catch(() => {/* autoplay blocked — silent fail */});
    } catch { /* ignore */ }
  }, []);

  // ── Broadcast celebration polling ─────────────────────────────────────────
  // Poll every 3s; when a new announce_booking message appears that we haven't
  // seen yet, fire glitter + sound on every agent's screen simultaneously.
  const lastSeenCelebrationId = useRef<number | null>(null);
  // Celebration polling: only poll when the panel is visible. SSE also invalidates it via onNewMessage.
  // 10s interval is sufficient — glitter fires within 10s of a booking announcement.
  const { data: latestCelebration } = trpc.opsChat.getLatestCelebration.useQuery(undefined, {
    enabled: isVisible !== false,
    refetchInterval: isVisible !== false ? 10_000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
  useEffect(() => {
    if (!latestCelebration) return;
    const id = latestCelebration.id;
    if (lastSeenCelebrationId.current === null) {
      // First load — just record the current latest, don't fire
      lastSeenCelebrationId.current = id;
      return;
    }
    if (id !== lastSeenCelebrationId.current) {
      lastSeenCelebrationId.current = id;
      triggerGlitter();
      playCelebrationSound();
    }
  }, [latestCelebration, playCelebrationSound]);
  const [bookingPerson, setBookingPerson] = useState("");
  const [bookingAmount, setBookingAmount] = useState("");
  const [bookingNote, setBookingNote] = useState("");
  const announceBookingMutation = trpc.opsChat.announceBooking.useMutation({
    onSuccess: () => {
      toast.success("Booking announced! 🎉");
      setBookingOpen(false); setBookingPerson(""); setBookingAmount(""); setBookingNote("");
      triggerGlitter();
      playCelebrationSound();
    },
    onError: (err) => toast.error("Failed to announce booking", { description: err.message }),
  });

  // ── Staged photos ──────────────────────────────────────────────────────────
  type StagedPhoto = {
    id: string;
    previewUrl: string;
    file: File;
    status: "pending" | "uploading" | "done" | "error";
    s3Url?: string;
  };
  const [stagedPhotos, setStagedPhotos] = useState<StagedPhoto[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const uploadPhoto = trpc.opsChat.uploadOpsPhoto.useMutation();

  async function stageFiles(files: FileList | File[]) {
    const arr = Array.from(files).filter(f => f.type.startsWith("image/"));
    if (!arr.length) return;
    const newItems: StagedPhoto[] = arr.map(f => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      previewUrl: URL.createObjectURL(f),
      file: f,
      status: "pending",
    }));
    setStagedPhotos(prev => [...prev, ...newItems]);
    for (const item of newItems) {
      setStagedPhotos(prev => prev.map(p => p.id === item.id ? { ...p, status: "uploading" } : p));
      try {
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve((reader.result as string).split(",")[1]);
          reader.onerror = reject;
          reader.readAsDataURL(item.file);
        });
        const { url } = await uploadPhoto.mutateAsync({
          filename: item.file.name,
          mimeType: item.file.type,
          dataBase64,
        });
        setStagedPhotos(prev => prev.map(p => p.id === item.id ? { ...p, status: "done", s3Url: url } : p));
      } catch {
        setStagedPhotos(prev => prev.map(p => p.id === item.id ? { ...p, status: "error" } : p));
        toast.error("Photo upload failed");
      }
    }
  }

  function removeStagedPhoto(id: string) {
    setStagedPhotos(prev => {
      const item = prev.find(p => p.id === id);
      if (item) URL.revokeObjectURL(item.previewUrl);
      return prev.filter(p => p.id !== id);
    });
  }

  // ── Emoji picker ───────────────────────────────────────────────────────────
  const [showEmoji, setShowEmoji] = useState(false);
  const emojiRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showEmoji) return;
    function handleClick(e: MouseEvent) {
      if (emojiRef.current && !emojiRef.current.contains(e.target as Node)) {
        setShowEmoji(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showEmoji]);

  function insertEmoji(data: EmojiClickData) {
    const el = composerRef.current;
    if (!el) { setComposer(prev => prev + data.emoji); return; }
    const start = el.selectionStart ?? composer.length;
    const end = el.selectionEnd ?? composer.length;
    const next = composer.slice(0, start) + data.emoji + composer.slice(end);
    setComposer(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + data.emoji.length, start + data.emoji.length);
    });
  }

  // ── Voice recording ────────────────────────────────────────────────────────
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const transcribeVoice = trpc.opsChat.transcribeVoiceNote.useMutation();
  const voiceCommandMutation = trpc.opsChat.voiceCommand.useMutation();
    const sendVoiceText = trpc.leads.sendMessage.useMutation();
  const postVoiceCallCard = trpc.opsChat.postVoiceCallCard.useMutation();
  const rewriteVoiceMsg = trpc.opsChat.rewriteVoiceMessage.useMutation();
  const [voiceTone, setVoiceTone] = useState<"friendly" | "professional" | "casual">("friendly");
  const [voiceRewriting, setVoiceRewriting] = useState(false);
  const [voiceBubbleEditing, setVoiceBubbleEditing] = useState(false);
  // Voice command confirmation card state
  type VoiceMatch = { sessionId: number; name: string; phone: string };
  type VoiceConfirmState = {
    message: string;
    matches: VoiceMatch[];
    selected: VoiceMatch | null;
    /** msgId of the call summary card that triggered this panel (if any) — used to mark it acted after send/call */
    callCardMsgId?: number | null;
  };
  const [voiceConfirm, setVoiceConfirm] = useState<VoiceConfirmState | null>(null);
  const [voiceConfirmMsg, setVoiceConfirmMsg] = useState("");
  const [voiceConfirmAction, setVoiceConfirmAction] = useState<"text" | "call" | "remind" | "chat">("text");
  const [voiceUnknown, setVoiceUnknown] = useState<string | null>(null); // non-null = show "didn't understand" error
  type VoiceStatusJob = {
    id: number;
    customerName: string;
    teamName: string;
    jobStatus: string | null;
    serviceDateTime: string | null;
    jobAddress: string | null;
    etaTimestamp: number | null;
    delayMinutes: number | null;
    updatedAt: string;
    jobDate: string;
  };
  const [voiceStatusJob, setVoiceStatusJob] = useState<VoiceStatusJob | null>(null);
  const [voiceStatusNotFound, setVoiceStatusNotFound] = useState<string | null>(null); // client name when no job found today
  const [voiceRemindTime, setVoiceRemindTime] = useState<string>(""); // time expression from LLM e.g. "30 minutes"
  const [voiceConfirmScenario, setVoiceConfirmScenario] = useState<string | null>(null);
  const [voiceSending, setVoiceSending] = useState(false);
  const [voiceSearchQuery, setVoiceSearchQuery] = useState("");
  const [voiceNeedsSearch, setVoiceNeedsSearch] = useState(false);
  // Voice call state (mirrors AICallPanel exactly)
  type VoiceCallStatus = "idle" | "firing" | "queued" | "ringing" | "in_progress" | "completed" | "voicemail" | "no_answer" | "failed";
  const [voiceCallStatus, setVoiceCallStatus] = useState<VoiceCallStatus>("idle");
  const [voiceCallVapiId, setVoiceCallVapiId] = useState<string | null>(null);
  const [voiceCallSummary, setVoiceCallSummary] = useState<string | null>(null);
  const [voiceCallTranscript, setVoiceCallTranscript] = useState<string | null>(null);
  const [voiceCallRecordingUrl, setVoiceCallRecordingUrl] = useState<string | null>(null);
  const [voiceCallShowTranscript, setVoiceCallShowTranscript] = useState(false);
  const [voiceCardMinimized, setVoiceCardMinimized] = useState(false);
  // ── @madison command state ─────────────────────────────────────────────────────────────────────────────
  const [madisonPendingCard, setMadisonPendingCard] = useState<MadisonPaymentConfirm | null>(null);
  const [madisonSmsPendingCard, setMadisonSmsPendingCard] = useState<MadisonSmsConfirm | null>(null);
  const [showMadisonCommands, setShowMadisonCommands] = useState(false);
  const [madisonCallConfirmCard, setMadisonCallConfirmCard] = useState<MadisonCallConfirm | null>(null);
  const [madisonCallPendingCard, setMadisonCallPendingCard] = useState<MadisonCallPending | null>(null);
  const [madisonDisambigCard, setMadisonDisambigCard] = useState<MadisonDisambigCard | null>(null);
  const [madisonEmailConfirmCard, setMadisonEmailConfirmCard] = useState<MadisonEmailConfirm | null>(null);
  const [madisonInvoiceCard, setMadisonInvoiceCard] = useState<MadisonInvoiceCard | null>(null);
  const [madisonQueryResultCard, setMadisonQueryResultCard] = useState<{ answer: string; status: string; undoActionId?: string | null } | null>(null);
  const [madisonCardStatusCard, setMadisonCardStatusCard] = useState<CmdCardStatusCard | null>(null);
  const [madisonTeamRatingsCard, setMadisonTeamRatingsCard] = useState<CmdTeamRatingsCard | null>(null);
  const [madisonNoEtaCard, setMadisonNoEtaCard] = useState<CmdNoEtaCard | null>(null);
  const [madisonJobStatusCard, setMadisonJobStatusCard] = useState<CmdJobStatusStreamCard | null>(null);
  const [madisonUnansweredSmsCard, setMadisonUnansweredSmsCard] = useState<CmdUnansweredSmsCard | null>(null);
  const [madisonChatLoading, setMadisonChatLoading] = useState(false);
  const originalMadisonMessageRef = useRef<string>("");
  const madisonChatMutation = trpc.aiConcierge.chat.useMutation();
  // Conversation history for @madison — mirrors AiConcierge's buildChatContext exactly
  const [madisonHistory, setMadisonHistory] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [madisonSummary, setMadisonSummary] = useState<string | undefined>(undefined);
  const buildMadisonContext = React.useCallback(() => {
    return { history: madisonHistory.slice(-15), summary: madisonSummary };
  }, [madisonHistory, madisonSummary]);
  const voiceCallPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voiceCallContactNameRef = useRef<string | null>(null);
  const voiceCallContactPhoneRef = useRef<string | null>(null);
  const voiceCallScriptRef = useRef<string | null>(null);
  const voiceCallUtils = trpc.useUtils();
  // markCallCardActed — lock the call summary card after one agent acts
  const markCallCardActedMutation = trpc.opsChat.markCallCardActed.useMutation({
    onSuccess: () => {
      utils.opsChat.getUnresolvedMadisonCount.invalidate();
      setTimeout(() => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }), 4000);
    },
  });
  // startCall mutation — verbatim from AICallPanel
  const voiceStartCallMutation = trpc.callMatrix.startCall.useMutation({
    onSuccess: (result) => {
      if (result.vapiCallId) {
        setVoiceCallVapiId(result.vapiCallId);
        setVoiceCallStatus("queued");
        // Start polling — verbatim from AICallPanel.startPolling
        if (voiceCallPollRef.current) clearInterval(voiceCallPollRef.current);
        voiceCallPollRef.current = setInterval(async () => {
          try {
            const poll = await voiceCallUtils.callMatrix.pollCall.fetch({ vapiCallId: result.vapiCallId! });
            const s = poll.status as VoiceCallStatus;
            setVoiceCallStatus(s);
            if (poll.summary) setVoiceCallSummary(poll.summary);
            if (poll.transcript) setVoiceCallTranscript(poll.transcript);
            if (poll.recordingUrl) setVoiceCallRecordingUrl(poll.recordingUrl);
            if (s === "completed" || s === "voicemail" || s === "no_answer" || s === "failed") {
              if (voiceCallPollRef.current) clearInterval(voiceCallPollRef.current);
              voiceCallPollRef.current = null;
              // No separate result card — status shown inline in the confirm panel
            }
          } catch { /* ignore */ }
        }, 5000);
      } else {
        setVoiceCallStatus("failed");
        toast.error("Call failed to start");
      }
    },
    onError: (err) => {
      setVoiceCallStatus("failed");
      toast.error(`Call error: ${err.message}`);
    },
  });
  // Cleanup poll on unmount
  useEffect(() => () => { if (voiceCallPollRef.current) clearInterval(voiceCallPollRef.current); }, []);
  const { data: voiceSearchResults = [] } = trpc.opsChat.searchClients.useQuery(
    { query: voiceSearchQuery },
    { enabled: !!voiceConfirm && voiceSearchQuery.trim().length >= 2 }
  );

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream, { mimeType: "audio/webm" });
      audioChunksRef.current = [];
      mr.ondataavailable = (e) => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      mr.start(100);
      mediaRecorderRef.current = mr;
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = setInterval(() => setRecordingSeconds(s => s + 1), 1000);
    } catch {
      toast.error("Microphone access denied");
    }
  }, []);

  const stopRecording = useCallback(async () => {
    const mr = mediaRecorderRef.current;
    if (!mr) return;
    if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    setIsRecording(false);
    setIsTranscribing(true);
    await new Promise<void>(resolve => {
      mr.onstop = () => resolve();
      mr.stop();
      mr.stream.getTracks().forEach(t => t.stop());
    });
    try {
      const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      const { text } = await transcribeVoice.mutateAsync({ dataBase64, mimeType: "audio/webm" });
      setComposer(prev => prev ? prev + " " + text : text);
      toast.success("Voice note transcribed");
    } catch {
      toast.error("Transcription failed");
    } finally {
      setIsTranscribing(false);
    }
    }, [transcribeVoice]);

  // ── Push-to-talk (PTT) — Ctrl+Shift+Space or hold mic button ─────────────────
  const [isPttActive, setIsPttActive] = useState(false);
  const isPttActiveRef = useRef(false); // ref for stale-closure-safe keyup handler

  // Like stopRecording but auto-submits the transcript instead of filling the composer
  const stopRecordingAndSend = useCallback(async () => {
    const mr = mediaRecorderRef.current;
    if (!mr) return;
    if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    setIsRecording(false);
    setIsPttActive(false);
    isPttActiveRef.current = false;
    setIsTranscribing(true);
    await new Promise<void>(resolve => {
      mr.onstop = () => resolve();
      mr.stop();
      mr.stream.getTracks().forEach(t => t.stop());
    });
    try {
      const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      const { text } = await transcribeVoice.mutateAsync({ dataBase64, mimeType: "audio/webm" });
      if (!text.trim()) return;

      // Route through voice command intent detection
      const result = await voiceCommandMutation.mutateAsync({ transcript: text.trim() });

      // Clear any previous unknown/status state
      setVoiceUnknown(null);
      setVoiceStatusJob(null);
      setVoiceStatusNotFound(null);

      if (result.action === "remind") {
        // Show reminder confirmation card — no contact lookup needed
        setVoiceConfirmAction("remind");
        setVoiceConfirmMsg(result.message ?? "");
        setVoiceRemindTime((result as any).scenario ?? "30 minutes");
        setVoiceConfirm({
          message: result.message ?? "",
          matches: [],
          selected: null,
        });
        setVoiceNeedsSearch(false);
        setVoiceCallStatus("idle");
        setVoiceCallVapiId(null);
        return;
      }

      if ((result.action === "text" || result.action === "call") && result.matches.length > 0 && result.message) {
        // Show confirmation card — message is already written in friendly quality by the server
        setVoiceConfirmMsg(result.message);
        setVoiceConfirmAction(result.action as "text" | "call");
        setVoiceConfirmScenario((result as any).scenario ?? null);
        setVoiceConfirm({
          message: result.message,
          matches: result.matches,
          selected: result.matches.length === 1 ? result.matches[0] : null,
        });
        setVoiceTone("friendly");
        // Reset call state for new card
        setVoiceCallStatus("idle");
        setVoiceCallVapiId(null);
        setVoiceCallSummary(null);
        setVoiceCallTranscript(null);
        setVoiceCallRecordingUrl(null);
      } else if ((result.action === "text" || result.action === "call") && result.needsSearch && result.message) {
        // No client found — show search card so user can find the contact manually
        setVoiceNeedsSearch(true);
        setVoiceSearchQuery("");
        setVoiceConfirmMsg(result.message);
        setVoiceConfirmAction(result.action as "text" | "call");
        setVoiceConfirmScenario((result as any).scenario ?? null);
        setVoiceConfirm({
          message: result.message,
          matches: [],
          selected: null,
        });
        setVoiceCallStatus("idle");
        setVoiceCallVapiId(null);
        setVoiceCallSummary(null);
        setVoiceCallTranscript(null);
        setVoiceCallRecordingUrl(null);
      } else if (result.action === "chat") {
        // Explicit chat post — send to ops chat channel
        onSendMessage(result.message ?? text.trim());
        toast.success("Posted to chat");
      } else if (result.action === "status") {
        const r = result as any;
        if (r.statusNotFound) {
          setVoiceStatusNotFound(r.detectedName ?? text.trim());
        } else {
          setVoiceStatusJob(r.statusJob);
        }
      } else {
        // Unknown / unrecognized command — show inline error, do NOT post anything
        setVoiceUnknown(text.trim());
      }
    } catch {
      toast.error("Transcription failed");
    } finally {
      setIsTranscribing(false);
    }
  }, [transcribeVoice, voiceCommandMutation, onSendMessage]);

  // Global keyboard shortcut: hold Ctrl+Shift+Space to record, release to send
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.code === "Space" && e.ctrlKey && e.shiftKey && !e.repeat && !isPttActiveRef.current) {
        e.preventDefault();
        isPttActiveRef.current = true;
        setIsPttActive(true);
        startRecording();
      }
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code === "Space" && isPttActiveRef.current) {
        e.preventDefault();
        stopRecordingAndSend();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [startRecording, stopRecordingAndSend]);

    // ── Scroll behaviour ─────────────────────────────────────────────────────────
  // Guard: when OpsChat overlay is display:none, scrollHeight = 0.
  // Only scroll when visible. On first open: jump to bottom.
  // On new messages: only scroll if user is already near the bottom (preserve reading position).
  //
  // IMPORTANT: We use double-rAF (requestAnimationFrame inside requestAnimationFrame).
  // The first rAF fires after React commits the new DOM node.
  // The second rAF fires after the browser has finished layout/paint for that frame,
  // so scrollHeight is fully updated and the scroll lands with the message fully visible.

  const initialScrollDone = useRef(false);
  const prevMsgLen = useRef(0);

  // "New message" toast — shown when a message arrives while scrolled up
  const [cmdNewMsgToast, setCmdNewMsgToast] = useState<{ from: string } | null>(null);
  const cmdToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showCmdToast(from: string) {
    if (cmdToastTimer.current) clearTimeout(cmdToastTimer.current);
    setCmdNewMsgToast({ from });
    cmdToastTimer.current = setTimeout(() => setCmdNewMsgToast(null), 6000);
  }

  function dismissCmdToast() {
    if (cmdToastTimer.current) clearTimeout(cmdToastTimer.current);
    setCmdNewMsgToast(null);
    threadBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }

  // ── @mention awareness ───────────────────────────────────────────────────────
  // localStorage key: cmd_lastSeenMsgId_{callerName}
  // Tracks the highest message id the agent has "seen" in Command Chat.
  // Any message with id > lastSeen that contains @callerName is an unread tag.
  const lsKey = `cmd_lastSeenMsgId_${callerName}`;

  // Unread tagged message ids (messages that @mention callerName and arrived after lastSeen)
  const [unreadTagIds, setUnreadTagIds] = useState<number[]>(() => []);
  // Mention history drawer state
  const [showMentionHistory, setShowMentionHistory] = useState(false);
  const [showCallPanel, setShowCallPanel] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showDebrief, setShowDebrief] = useState(false);
  // Live floating pill: shown when a new @mention arrives while the panel IS visible
  const [livePill, setLivePill] = useState<{ from: string; body: string } | null>(null);
  const livePillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevTagCountRef = useRef(-1); // -1 = not yet initialized, suppresses pill on first load

  // All names the current user might go by (handles OAuth name vs DB name mismatch)
  const effectiveNames = useMemo(() => {
    const s = new Set<string>(myNamesProp ?? []);
    if (callerName) s.add(callerName);
    return s;
  }, [myNamesProp, callerName]);

  // Build a combined regex that matches @AnyOfMyNames
  const mentionPattern = useMemo(() => {
    if (effectiveNames.size === 0) return null;
    const alts = Array.from(effectiveNames)
      .map(n => n.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&'))
      .join('|');
    return new RegExp(`@(${alts})(?:\\b|\\s|$)`, 'i');
  }, [effectiveNames]);

  // ALL messages that mention the current user (not just unread) — used for the history drawer
  const allMentions = useMemo(() => {
    if (!mentionPattern) return [];
    return channelMsgs
      .filter(m => !effectiveNames.has(m.from) && mentionPattern.test(m.body))
      .slice() // copy before reversing
      .reverse(); // newest first
  }, [channelMsgs, mentionPattern, effectiveNames]);

  // ── Unresolved Madison cards (sms draft + call summary) ─────────────────────────
  // Server returns exact count (DRAFT_READY only for SMS, no-actedBy for calls)
  // AND the specific channel message IDs that need action — used for scroll-to.
  const { data: madisonCountData, refetch: refetchMadisonCount } = trpc.opsChat.getUnresolvedMadisonCount.useQuery(undefined, {
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
  // Ordered list of unresolved msg IDs for cycling scroll-to (drafts first, then calls)
  const unresolvedMadisonMsgIds = useMemo(() => {
    const draftSet = new Set(madisonCountData?.unresolvedDraftIds ?? []);
    const callSet = new Set(madisonCountData?.unresolvedCallMsgIds ?? []);
    const emailDraftSet = new Set(madisonCountData?.unresolvedEmailDraftIds ?? []);
    return channelMsgs
      .filter(m => draftSet.has(m.id) || callSet.has(m.id) || emailDraftSet.has(m.id))
      .map(m => m.id);
  }, [channelMsgs, madisonCountData]);
  // Badge count = only cards actually visible in the feed (not ghost rows outside the window)
  const unresolvedMadisonCount = unresolvedMadisonMsgIds.length;
  const madisonCardIdxRef = useRef(0);
  function jumpToNextMadisonCard() {
    if (unresolvedMadisonMsgIds.length === 0) return;
    const idx = madisonCardIdxRef.current % unresolvedMadisonMsgIds.length;
    madisonCardIdxRef.current = idx + 1;
    const targetId = unresolvedMadisonMsgIds[idx];
    scrollToCmdMsg(targetId);
  }
  // Refresh count when channelMsgs changes (draft acted on / dismissed)
  const prevMadisonMsgsLen = useRef(unresolvedMadisonMsgIds.length);
  useEffect(() => {
    if (unresolvedMadisonMsgIds.length !== prevMadisonMsgsLen.current) {
      void refetchMadisonCount();
      prevMadisonMsgsLen.current = unresolvedMadisonMsgIds.length;
    }
  }, [unresolvedMadisonMsgIds.length, refetchMadisonCount]);
  // Compute unread tagged messages whenever channelMsgs changes
  useEffect(() => {
    if (!mentionPattern || channelMsgs.length === 0) return;
    let lastSeen = 0;
    try { lastSeen = parseInt(localStorage.getItem(lsKey) ?? "0", 10) || 0; } catch {}
    const tagged = channelMsgs.filter(
      m => m.id > lastSeen && !effectiveNames.has(m.from) && mentionPattern.test(m.body)
    );
    setUnreadTagIds(tagged.map(m => m.id));

    // Detect newly arrived tag while panel is visible → show live pill
    // prevTagCountRef starts at -1 to suppress pill on initial load
    const newCount = tagged.length;
    if (isVisible && prevTagCountRef.current >= 0 && newCount > prevTagCountRef.current) {
      const newest = tagged[tagged.length - 1];
      if (newest) {
        if (livePillTimer.current) clearTimeout(livePillTimer.current);
        setLivePill({ from: newest.from, body: newest.body });
        livePillTimer.current = setTimeout(() => setLivePill(null), 7000);
      }
    }
    prevTagCountRef.current = newCount;
  }, [channelMsgs, mentionPattern, effectiveNames, isVisible, lsKey]);

  // Mark all @mentions as seen (called on banner X dismiss)
  function markTagsSeen() {
    const maxId = channelMsgs.reduce((m, msg) => Math.max(m, msg.id), 0);
    try { localStorage.setItem(lsKey, String(maxId)); } catch {}
    setUnreadTagIds([]);
    if (livePillTimer.current) clearTimeout(livePillTimer.current);
    setLivePill(null);
    prevTagCountRef.current = 0;
  }

  // Jump to the FIRST unread mention, then remove it from the queue.
  // Saves that ID as the new lastSeen floor only if it’s the last remaining mention.
  // This way the count decrements 15 → 14 → … → 0 one jump at a time.
  function jumpToNextMention() {
    if (unreadTagIds.length === 0) return;
    const [firstId, ...rest] = unreadTagIds;
    scrollToCmdMsg(firstId);
    if (rest.length === 0) {
      // Last mention consumed — mark all seen
      markTagsSeen();
    } else {
      // Still more to go — just remove the first one from the queue
      // Save firstId as the new floor so it won’t reappear on remount
      try { localStorage.setItem(lsKey, String(firstId)); } catch {}
      setUnreadTagIds(rest);
    }
  }

  // When panel becomes visible, auto-mark tags as seen after a short delay
  // (gives the user a moment to notice the banner before it disappears)
  const wasVisible = useRef(isVisible);
  useEffect(() => {
    if (isVisible && !wasVisible.current && unreadTagIds.length > 0) {
      // Panel just became visible with pending tags — leave banner up so user can act
    }
    wasVisible.current = isVisible;
  }, [isVisible, unreadTagIds.length]);

  // Open Tasks panel when parent fires openTasksSignal (e.g. left nav profile picture click)
  useEffect(() => {
    if (openTasksSignal && openTasksSignal > 0) setTasksOpen(true);
  }, [openTasksSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  // Returns true if the scroll container is within 250px of the bottom.
  // 250px threshold (vs old 150px) ensures we catch cases where the compose
  // box is tall or the last message is partially visible.
  function isCmdNearBottom(el: HTMLDivElement) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 250;
  }

  // When the composer textarea grows (multi-line typing) OR when the scroll container
  // Single source of truth for scrolling: a MutationObserver on the messages container.
  // Whenever a child node is added (new message), immediately set scrollTop = scrollHeight.
  // This fires synchronously after DOM mutation, before paint, so it's always accurate.
  const msgsContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = threadScrollRef.current;
    const msgsDiv = msgsContainerRef.current;
    if (!container || !msgsDiv) return;

    let knownChildCount = msgsDiv.childElementCount;

    container.scrollTop = container.scrollHeight;

    const mo = new MutationObserver((mutations) => {
      const hasDirectAddition = mutations.some(
        mutation => mutation.addedNodes.length > 0
      );

      const previousCount = knownChildCount;
      const newCount = msgsDiv.childElementCount;

      // Always synchronize the tracked count, including after removals.
      knownChildCount = newCount;

      if (!hasDirectAddition || newCount <= previousCount) return;

      const nearBottom =
        container.scrollHeight -
          container.scrollTop -
          container.clientHeight <
        250;

      if (nearBottom) {
        container.scrollTop = container.scrollHeight;
      } else {
        setNewMsgCount(count => count + 1);
      }
    });

    mo.observe(msgsDiv, { childList: true });

    return () => mo.disconnect();
  }, []);

  // NOTE: Notification sound + OS notification for command channel messages is handled
  // exclusively by OpsChat.tsx (the parent) via useTabLeader to prevent duplicates.
  // CommandChat.tsx intentionally does NOT fire its own notifications.

   // ── Unclaimed leads (badge/highlight only — repeating sound removed) ───────
  const unclaimedLeads = useMemo(() => {
    return channelMsgs.filter(m => {
      if (m.quickAction !== "new_lead") return false;
      try {
        const meta = JSON.parse(m.metadata ?? "{}");
        return !meta.claimedBy;
      } catch { return false; }
    });
  }, [channelMsgs]);

  // ── Today's Revenue ticker — same query as leads page Booked Revenue card ──
  // todayDateStr must update at ET midnight so the query rolls over to the new day.
  // We recompute it every minute; when the date string changes the query input
  // changes and tRPC automatically re-fetches with the new date.
  const [todayDateStr, setTodayDateStr] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" })
  );
  useEffect(() => {
    const id = setInterval(() => {
      const next = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      setTodayDateStr(prev => (prev !== next ? next : prev));
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  const { data: todayStats } = trpc.leads.stats.useQuery(
    { dateFrom: todayDateStr, dateTo: todayDateStr },
    { refetchInterval: 60_000 }
  );
  const todayRevenue = todayStats?.bookedRevenue ?? 0;
  const todayBookingCount = todayStats?.bookedCount ?? 0;

  // My Assigned Leads Today panel
  const [showMyLeads, setShowMyLeads] = useState(false);
  const { data: myAssignedLeads = [] } = trpc.leads.myAssignedLeadsToday.useQuery(undefined, {
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  // AI Call Command Center — today's call count for badge
  const { data: todayCallLog = [] } = trpc.calls.getCallLog.useQuery(
    { jobDate: todayDateStr, limit: 100 },
    { refetchInterval: 30_000, staleTime: 15_000 }
  );
  const todayCallCount = todayCallLog.length;
  // Map cleanerJobId → most recent firedAt for the "called at" indicator on team cards
  const callLogByJobId = useMemo(() => {
    const map = new Map<number, number>();
    for (const entry of todayCallLog) {
      if (entry.cleanerJobId == null || entry.firedAt == null) continue;
      const jobId = entry.cleanerJobId as number;
      const firedAt = entry.firedAt as number;
      const existing = map.get(jobId);
      if (existing == null || firedAt > existing) {
        map.set(jobId, firedAt);
      }
    }
    return map;
  }, [todayCallLog]);
  const snapshot = cmdData?.snapshot ?? { issue: 0, soon: 0, progress: 0, complete: 0, assigned: 0 };
  const alerts = cmdData?.alerts ?? [];
  const pinnedJobs = cmdData?.pinnedJobs ?? [];
  const autoRaised = cmdData?.autoRaised ?? [];
  const manualIssues = cmdData?.manualIssues ?? [];
  const pendingReminderCount = cmdData?.pendingReminderCount ?? 0;
  const unassignedJobs = cmdData?.unassignedJobs ?? [];
  const cleanerStatuses = [...(cmdData?.cleanerStatuses ?? [])].sort((a, b) => a.ts - b.ts).filter(cs => {
    // Keep completed cards until midnight EST
    if (cs.status === "completed") {
      const now = new Date();
      const midnightEst = new Date(now.toLocaleDateString("en-US", { timeZone: "America/New_York" }));
      midnightEst.setDate(midnightEst.getDate() + 1);
      return cs.ts < midnightEst.getTime();
    }
    return true;
  });

  const totalAlerts = snapshot.issue + snapshot.soon;

  // ── Issue ownership — DB-backed ──────────────────────────────────────────
  // Build stable issueKeys for all current issues
  const allIssueKeys = useMemo(() => [
    ...alerts.filter(a => a.type !== "general_issue").map(a => `alert-${a.jobId}-${a.ts}`),
    ...manualIssues.map(m => `manual-${m.messageId}`),
  ], [alerts, manualIssues]);

  // Stable serialized key so tRPC doesn't see a new input object every render
  const allIssueKeysStr = useMemo(() => [...allIssueKeys].sort().join(","), [allIssueKeys]);
  const allIssueKeysParsed = useMemo(() => allIssueKeysStr ? allIssueKeysStr.split(",") : [], [allIssueKeysStr]);
  // Unresolved count for badge — computed outside JSX to avoid IIFE re-renders
  const unresolvedIssueCount = useMemo(
    () => allIssueKeys.filter(k => !issueResolved[k]).length,
    [allIssueKeys, issueResolved]
  );

  const { data: ownershipRows = [], refetch: refetchOwnership } = trpc.opsChat.getIssueOwnership.useQuery(
    { issueKeys: allIssueKeysParsed },
    { enabled: allIssueKeysParsed.length > 0, staleTime: 10_000, refetchInterval: 15_000 }
  );

  // Sync DB rows into local state — use a stable serialized key to avoid infinite loops
  const ownershipRowsKey = useMemo(
    () => ownershipRows.map(r => `${r.issueKey}:${r.claimedBy ?? ""}:${r.resolvedAt ?? ""}`).join("|"),
    [ownershipRows]
  );
  useEffect(() => {
    const owners: Record<string, string> = {};
    const resolved: Record<string, boolean> = {};
    for (const row of ownershipRows) {
      if (row.claimedBy) owners[row.issueKey] = row.claimedBy;
      if (row.resolvedAt) resolved[row.issueKey] = true;
    }
    setIssueOwners(owners);
    setIssueResolved(resolved);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownershipRowsKey]);

  const claimIssueMutation = trpc.opsChat.claimIssue.useMutation({
    onSuccess: () => refetchOwnership(),
  });
  const resolveIssueOwnershipMutation = trpc.opsChat.resolveIssueOwnership.useMutation({
    onSuccess: () => refetchOwnership(),
  });
  const addIssueCommentMutation = trpc.opsChat.addIssueComment.useMutation();
  function doSend() {
    const donePhotos = stagedPhotos.filter(p => p.status === "done" && p.s3Url);
    const mediaUrl = donePhotos.length > 0 ? JSON.stringify(donePhotos.map(p => p.s3Url!)) : undefined;
    let body = composer.trim() || (donePhotos.length > 0 ? "Photo" : "");

    onSendMessage(body, mediaUrl, replyTo ?? undefined);
    setComposer("");
    setReplyTo(null);
    setStagedPhotos(prev => { prev.forEach(p => URL.revokeObjectURL(p.previewUrl)); return []; });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        threadBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
      });
    });
  }

  function handleSend() {
    const hasText = composer.trim().length > 0;
    const donePhotos = stagedPhotos.filter(p => p.status === "done" && p.s3Url);
    const uploadingPhotos = stagedPhotos.filter(p => p.status === "uploading" || p.status === "pending");
    if (!hasText && donePhotos.length === 0) { return; }
    if (uploadingPhotos.length > 0) {
      toast.error("Please wait for photos to finish uploading");
      return;
    }
    // ── @madison command detection ─────────────────────────────────────────────────────────────────────────────
    if (/^@madison\b/i.test(composer.trim())) {
      const text = composer.trim();
      const message = text.replace(/^@madison\s*/i, "").trim();
      if (!message) { toast.error("Tell Madison what to do after @madison"); return; }
      if (madisonChatLoading) return;
      // Post the user's @madison message to the feed
      onSendMessage(text);
      setComposer("");
      setMadisonInlineQuery(null);
      const lockedPhone = madisonInlineLockedPhone;
      const lockedName = madisonInlineLockedName;
      setMadisonInlineLockedName(null);
      setMadisonInlineLockedPhone(null);
      originalMadisonMessageRef.current = message;
      setMadisonChatLoading(true);
      setMadisonDisambigCard(null);
      setMadisonPendingCard(null);
      setMadisonSmsPendingCard(null);
      setMadisonCallConfirmCard(null);
      setMadisonCallPendingCard(null);
      setMadisonEmailConfirmCard(null);
      setMadisonInvoiceCard(null);
      setMadisonQueryResultCard(null);
      setMadisonCardStatusCard(null);
      setMadisonTeamRatingsCard(null);
      setMadisonNoEtaCard(null);
      setMadisonJobStatusCard(null);
      setMadisonUnansweredSmsCard(null);
      // Use resolvedEntity (same as AiConcierge chip path) so the server runs parseConciergeRequest
      // and correctly routes call/email/SMS/payment based on intent — not the legacy resolvedClientPhone
      // path which always falls through to SMS.
      const madisonCtx = buildMadisonContext();
      setMadisonHistory(prev => [...prev, { role: "user", content: message }].slice(-20));
      madisonChatMutation.mutate(
        { message, ...madisonCtx, ...(lockedPhone && lockedName ? { resolvedEntity: { type: "customer" as const, phone: lockedPhone, name: lockedName } } : {}) },
        {
          onSuccess: (result) => {
            setMadisonChatLoading(false);
            // Record AI result in history (text results only — same as AiConcierge)
            if (result.type === "query_result") {
              setMadisonHistory(prev => [...prev, { role: "assistant", content: (result as any).answer }].slice(-20));
              const recent = [...madisonHistory, { role: "user", content: message }, { role: "assistant", content: (result as any).answer }]
                .map(m => `${m.role === "user" ? "Dispatcher" : "Madison"}: ${m.content}`).join("\n");
              if (recent) setMadisonSummary(recent.slice(0, 800));
            } else if (result.type === "completed") {
              setMadisonHistory(prev => [...prev, { role: "assistant", content: (result as any).message }].slice(-20));
            }
            if (result.type === "payment_link_confirm") {
              setMadisonPendingCard(result as MadisonPaymentConfirm);
            } else if (result.type === "bulk_sms_confirm") {
              setMadisonSmsPendingCard(result as MadisonSmsConfirm);
            } else if (result.type === "call_client_confirm") {
              setMadisonCallConfirmCard(result as MadisonCallConfirm);
            } else if (result.type === "email_confirm") {
              setMadisonEmailConfirmCard(result as MadisonEmailConfirm);
            } else if (result.type === "generate_invoice") {
              setMadisonInvoiceCard(result as MadisonInvoiceCard);
            } else if (result.type === "query_result") {
              setMadisonQueryResultCard({ answer: (result as any).answer, status: (result as any).status, undoActionId: (result as any).undoActionId ?? null });
            } else if (result.type === "card_status") {
              setMadisonCardStatusCard(result as any);
            } else if (result.type === "rank_teams") {
              setMadisonTeamRatingsCard(result as any);
            } else if (result.type === "list_no_eta") {
              setMadisonNoEtaCard(result as any);
            } else if (result.type === "job_status_stream") {
              setMadisonJobStatusCard(result as any);
            } else if (result.type === "unanswered_sms") {
              setMadisonUnansweredSmsCard(result as any);
            } else if (result.type === "client_disambiguation") {
              setMadisonDisambigCard(result as MadisonDisambigCard);
            } else if (result.type === "not_found") {
              toast.error(`Madison: Customer not found.`);
            } else {
              toast.info(`Madison: ${(result as any).answer ?? (result as any).message ?? "Done."}`);
            }
          },
          onError: (err) => {
            setMadisonChatLoading(false);
            toast.error(`Madison error: ${err.message}`);
          },
        }
      );
      return;
    }
    doSend();
  }

  // ── Panel resize & collapse ──────────────────────────────────────────────
  const MIN_LEFT  = 200;
  const MAX_LEFT  = 420;
  const MIN_RIGHT = 220;
  const MAX_RIGHT = 500;
  const MIN_CENTER = 330;

  const [leftWidth, setLeftWidth] = useState<number>(() => {
    try { const v = localStorage.getItem("cmd_leftWidth_v4"); return v ? Math.max(MIN_LEFT, Math.min(MAX_LEFT, Number(v))) : 264; } catch { return 264; }
  });
  const [rightWidth, setRightWidth] = useState<number>(() => {
    try { const v = localStorage.getItem("cmd_rightWidth_v4"); return v ? Math.max(MIN_RIGHT, Math.min(MAX_RIGHT, Number(v))) : 360; } catch { return 360; }
  });
  const [leftCollapsed] = useState<boolean>(false);
  const [awayOpen, setAwayOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [newMsgCount, setNewMsgCount] = useState(0);
  // Right column is always visible — never collapsed
  const rightCollapsed = false;

  const containerRef = useRef<HTMLDivElement>(null);

  // Persist to localStorage whenever values change
  useEffect(() => { try { localStorage.setItem("cmd_leftWidth_v4",  String(leftWidth));  } catch {} }, [leftWidth]);
  useEffect(() => { try { localStorage.setItem("cmd_rightWidth_v4", String(rightWidth)); } catch {} }, [rightWidth]);
  // left panel is always open
  // Clear any stale rightCollapsed value from localStorage so it never re-hides the panel
  useEffect(() => { try { localStorage.removeItem("cmd_rightCollapsed"); } catch {} }, []);

  // Drag handler factory
  function startDrag(side: "left" | "right") {
    return (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startLeft  = leftWidth;
      const startRight = rightWidth;
      const containerWidth = containerRef.current?.offsetWidth ?? window.innerWidth;

      function onMove(ev: MouseEvent) {
        const delta = ev.clientX - startX;
        if (side === "left") {
          const next = Math.max(MIN_LEFT, Math.min(MAX_LEFT, startLeft + delta));
          // Ensure center doesn't shrink below MIN_CENTER
          const centerAvail = containerWidth - next - (rightCollapsed ? 0 : rightWidth) - 8; // 8px for handles
          if (centerAvail >= MIN_CENTER) setLeftWidth(next);
        } else {
          const next = Math.max(MIN_RIGHT, Math.min(MAX_RIGHT, startRight - delta));
          const centerAvail = containerWidth - (leftCollapsed ? 0 : leftWidth) - next - 8;
          if (centerAvail >= MIN_CENTER) setRightWidth(next);
        }
      }

      function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  }

  const handleCallBack = (name: string, phone: string, msgId: number) => {
    // NOTE: do NOT mark the card acted here — mark it only after the call actually fires
    const first = name.split(" ")[0];
    const script = `Hi ${first}, this is Ava from Maids in Black. I'm following up on the call you just had with us.\n\nI wanted to make sure all your questions were answered and see if there's anything else we can help you with.\n\nWould you like to schedule a cleaning or get a quote?`;
    setVoiceConfirmMsg(script);
    setVoiceConfirmAction("call");
    setVoiceConfirmScenario(`Follow up with ${name} who called in`);
    setVoiceConfirm({ message: script, matches: [{ sessionId: 0, name, phone }], selected: { sessionId: 0, name, phone }, callCardMsgId: msgId });
    setVoiceTone("friendly");
    setVoiceCallStatus("idle");
    setVoiceCallVapiId(null);
    setVoiceCallSummary(null);
    setVoiceCallTranscript(null);
    setVoiceCallRecordingUrl(null);
    setVoiceCardMinimized(false);
  };
  const handleTextBack = (name: string, phone: string, msgId: number) => {
    // NOTE: do NOT mark the card acted here — mark it only after the SMS actually sends
    const first = name.split(" ")[0];
    const draft = `Hi ${first}, this is the Maids in Black team! We saw you just called us. How can we help you today? Feel free to reply here and we'll get right back to you. 😊`;
    setVoiceConfirmMsg(draft);
    setVoiceConfirmAction("text");
    setVoiceConfirmScenario(null);
    setVoiceConfirm({ message: draft, matches: [{ sessionId: 0, name, phone }], selected: { sessionId: 0, name, phone }, callCardMsgId: msgId });
    setVoiceTone("friendly");
    setVoiceCardMinimized(false);
  };

  return (
    <div ref={containerRef} className="flex flex-1 min-h-0 overflow-hidden" style={{ ['--workspace-gutter' as string]: '16px' } as React.CSSProperties}>
      {showGlitter && <GlitterBurst onDone={() => { glitterRunning.current = false; setShowGlitter(false); }} />}

      {/* ── My Assigned Leads Modal ────────────────────────────────────────────────────────────────────────────────── */}
      {showMyLeads && (() => {
        const myAgent = agentList?.find(a => a.name === callerName);
        const bookedLeads = myAssignedLeads.filter(l => l.isBooked);
        const notBookedLeads = myAssignedLeads.filter(l => !l.isBooked);
        const totalValue = bookedLeads.reduce((s, l) => s + l.estimatedValue, 0);
        const fmt = (d: Date | null) =>
          d ? new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '—';
        const srcLabel = (s: string | null) => {
          if (!s) return '';
          const m: Record<string, string> = { thumbtack: 'Thumbtack', google: 'Google', yelp: 'Yelp', bark: 'Bark', 'bark-sms': 'Bark', phone: 'Phone', other: 'Other' };
          return m[s.toLowerCase()] ?? s;
        };
        return (
          <div className="fixed inset-0 z-[500] flex items-end sm:items-center justify-center" onClick={() => setShowMyLeads(false)}>
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
            <div
              className="relative z-10 w-full max-w-lg mx-4 rounded-3xl bg-white shadow-2xl overflow-hidden max-h-[85vh] flex flex-col"
              onClick={e => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-6 py-5 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  {myAgent?.photoUrl ? (
                    <img src={myAgent.photoUrl} alt={callerName} className="w-10 h-10 rounded-full object-cover" />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-slate-200 flex items-center justify-center text-slate-600 font-black text-sm">
                      {callerName.charAt(0)}
                    </div>
                  )}
                  <div>
                    <div className="font-black text-slate-900 text-base">{callerName}</div>
                    <div className="text-xs text-slate-400">{myAssignedLeads.length} leads today · ${totalValue.toLocaleString()} booked</div>
                  </div>
                </div>
                <button onClick={() => setShowMyLeads(false)} className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center hover:bg-slate-200 transition-colors">
                  <X className="w-4 h-4 text-slate-600" />
                </button>
              </div>
              {/* Body */}
              <div className="overflow-y-auto flex-1 px-4 py-4 space-y-2">
                {myAssignedLeads.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 text-sm">No leads assigned today</div>
                ) : (
                  myAssignedLeads.map(lead => (
                    <div key={lead.id} className={`rounded-2xl border p-4 ${
                      lead.isBooked ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-slate-50'
                    }`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-black text-slate-900 text-sm truncate">{lead.leadName}</span>
                            {lead.isBooked && (
                              <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white">Booked</span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 mt-1 text-[11px] text-slate-500">
                            {lead.leadSource && <span>{srcLabel(lead.leadSource)}</span>}
                            <span>Arrived {fmt(lead.createdAt)}</span>
                            {lead.firstCallAt && <span>Called {fmt(lead.firstCallAt)}</span>}
                            {lead.bookedAt && <span>Booked {fmt(lead.bookedAt)}</span>}
                          </div>
                          {lead.internalNotes && (
                            <div className="mt-2 text-[11px] text-slate-600 bg-white rounded-xl px-3 py-2 border border-slate-200">
                              {lead.internalNotes}
                            </div>
                          )}
                        </div>
                        {lead.estimatedValue > 0 && (
                          <div className="shrink-0 text-right">
                            <div className="font-black text-slate-900 text-sm">${lead.estimatedValue.toLocaleString()}</div>
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
              {/* Footer */}
              {myAssignedLeads.length > 0 && (
                <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between">
                  <div className="flex gap-4 text-xs text-slate-500">
                    <span><span className="font-black text-emerald-600">{bookedLeads.length}</span> booked</span>
                    <span><span className="font-black text-slate-700">{notBookedLeads.length}</span> not booked</span>
                  </div>
                  <div className="text-sm font-black text-slate-900">${totalValue.toLocaleString()} total</div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Lead assignment overlay is now handled globally by LeadAssignmentWatcher in App.tsx */}

      {/* ── Super-Alert Blocking Overlay ──────────────────────────────────────── */}
      {activeSuperAlert && (
        <div className="absolute inset-0 z-[9998] flex items-center justify-center" style={{ background: "rgba(30, 10, 60, 0.88)" }}>
          <div
            className="relative w-full max-w-sm mx-4 rounded-2xl overflow-hidden shadow-2xl"
            style={{ animation: "pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite", border: "3px solid #a855f7" }}
          >
            {/* Header */}
            <div className="flex items-center gap-2 px-4 py-3 bg-purple-600">
              <Zap className="h-5 w-5 text-yellow-300 shrink-0" />
              <span className="text-sm font-bold text-white uppercase tracking-wider">⚡ Super-Alert from {activeSuperAlert.senderName}</span>
            </div>
            {/* Body */}
            <div className="px-5 py-4 bg-purple-50">
              <div className="mb-4 rounded-xl bg-white border border-purple-200 px-4 py-3 shadow-sm">
                <p className="text-sm text-slate-700 whitespace-pre-wrap break-words">{activeSuperAlert.messageBody}</p>
              </div>
              <p className="text-xs text-purple-700 font-medium mb-4">You must reply before you can continue.</p>
              <button
                disabled={acknowledgeSuperAlertMutation.isPending}
                onClick={() => {
                  acknowledgeSuperAlertMutation.mutate({ alertId: activeSuperAlert.id });
                  // Pre-fill reply-to so the composer is in reply mode
                  setReplyTo({
                    id: activeSuperAlert.messageId,
                    body: activeSuperAlert.messageBody,
                    author: activeSuperAlert.senderName,
                  });
                  // Focus the composer
                  setTimeout(() => composerRef.current?.focus(), 100);
                }}
                className="w-full rounded-xl bg-purple-600 hover:bg-purple-700 active:bg-purple-800 text-white font-bold py-3 text-sm transition flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {acknowledgeSuperAlertMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <MessageSquare className="h-4 w-4" />
                )}
                Reply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Lightbox ── */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/80 backdrop-blur-sm"
          onClick={() => setLightboxUrl(null)}
          onKeyDown={(e) => { if (e.key === "Escape") setLightboxUrl(null); }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          ref={(el) => el?.focus()}
        >
          {/* Close button */}
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 z-10 w-10 h-10 rounded-full bg-white/10 hover:bg-white/25 flex items-center justify-center text-white transition-colors"
            aria-label="Close photo"
          >
            <X className="w-5 h-5" />
          </button>
          {/* Open in new tab */}
          <a
            href={lightboxUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="absolute top-4 right-16 z-10 w-10 h-10 rounded-full bg-white/10 hover:bg-white/25 flex items-center justify-center text-white transition-colors"
            aria-label="Open full size"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
          {/* Image — stop propagation so clicking the image doesn't close */}
          <img
            src={lightboxUrl && lightboxUrl.includes(".r2.dev/") ? `/api/media-proxy?url=${encodeURIComponent(lightboxUrl)}` : lightboxUrl ?? undefined}
            alt="Full size"
            className="max-h-[90vh] max-w-[90vw] rounded-2xl shadow-2xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* ── LEFT PANEL: Leads & Issues ── */}
      <div
        className="shrink-0 flex flex-col overflow-hidden transition-[width] duration-200"
        style={{ width: leftCollapsed ? 0 : leftWidth, minWidth: leftCollapsed ? 0 : MIN_LEFT, overflow: leftCollapsed ? "hidden" : undefined }}
      >
        {/* Single scrollable area — header + content all scroll together */}
        {/* Single scrollable area */}
        <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}>
        <div className="rounded-[28px] overflow-hidden" style={{background:"rgba(255,255,255,.88)",backdropFilter:"blur(18px)",border:"1px solid rgba(255,255,255,.72)",boxShadow:"0 20px 55px rgba(42,48,82,.10)",padding:"18px 14px"}}>
                <div>
          {/* .eyebrow { font-size:11px; letter-spacing:.14em; color:#8b96ae; font-weight:800 } */}
          <div style={{fontSize:"11px",letterSpacing:".14em",color:"#8b96ae",fontWeight:800}}>✦ LEADS</div>
          {/* .leads-title { display:flex; justify-content:space-between; align-items:center; margin:4px 2px 12px } */}
          {/* .leads-title h2 { margin:0; font-family:Georgia,serif; font-size:26px } */}
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",margin:"4px 2px 12px"}}>
            <h2 style={{margin:0,fontFamily:"Georgia,serif",fontSize:"26px"}}>Hot leads</h2>
            <span style={{fontSize:"20px"}}>✨</span>
          </div>
          {/* .tabs { display:flex; border-bottom:1px solid #e8eaf2; margin-bottom:10px } */}
          {/* .tab { flex:1; border:0; background:transparent; padding:10px 4px; font-weight:700; color:#69748c; border-bottom:2px solid transparent } */}
          {/* .tab.active { color:#6f3cff; border-color:#6f3cff } */}
          <div style={{display:"flex",borderBottom:"1px solid #e8eaf2",marginBottom:"10px"}}>
            <button onClick={() => setRightTab("leads")} style={{flex:1,border:0,background:"transparent",padding:"10px 4px",fontWeight:700,color:rightTab==="leads"?"#6f3cff":"#69748c",borderBottom:rightTab==="leads"?"2px solid #6f3cff":"2px solid transparent",cursor:"pointer"}}>Hot leads</button>
            <button onClick={() => setRightTab("followups")} style={{flex:1,border:0,background:"transparent",padding:"10px 4px",fontWeight:700,color:rightTab==="followups"?"#6f3cff":"#69748c",borderBottom:rightTab==="followups"?"2px solid #6f3cff":"2px solid transparent",cursor:"pointer"}}>All leads</button>
          </div>
          {/* .filter-row { display:flex; gap:7px; margin:10px 0 } */}
          {/* .filter { border:0; background:transparent; color:#64708b; font-size:12px; padding:7px 10px; border-radius:999px } */}
          {/* .filter.active { background:#fff; border:1px solid #dfe3ef; color:#17213a; box-shadow:0 5px 12px rgba(40,46,75,.07) } */}
          <div style={{display:"flex",gap:"7px",margin:"10px 0",flexWrap:"wrap"}}>
            {(["all","hot","new","follow"] as const).map((f) => {
              const active = (rightFilter ?? "all") === f;
              const labels: Record<string,string> = {all:"All",hot:"Hot",new:"New",follow:"Follow-ups"};
              return (
                <button key={f} onClick={() => setRightFilter(f)} style={{border:active?"1px solid #dfe3ef":"0",background:active?"#fff":"transparent",color:active?"#17213a":"#64708b",fontSize:"12px",padding:"7px 10px",borderRadius:"999px",boxShadow:active?"0 5px 12px rgba(40,46,75,.07)":"none",cursor:"pointer",fontWeight:active?700:400}}>
                  {labels[f]}
                </button>
              );
            })}
          </div>
          {/* .search { display:flex; gap:8px; margin-bottom:12px } */}
          {/* input { width:100%; padding:11px 14px; border-radius:14px; border:1px solid #dfe3ee; background:#fff; outline:none } */}

          <div style={{display:"flex",gap:"8px",marginBottom:"12px"}}>
            <input type="text" value={rightSearch} onChange={(e) => setRightSearch(e.target.value)} placeholder="Search leads..." style={{width:"100%",padding:"11px 14px",borderRadius:"14px",border:"1px solid #dfe3ee",background:"#fff",outline:"none"}} />

          </div>
          {/* ── Hot Leads Tray (shown when rightTab === "leads") ── */}
          {rightTab === "leads" && (
          <HotLeadsTray
            channelMsgs={channelMsgs}
            claimLeadMutation={claimLeadMutation}
            searchQuery={rightSearch}
            onCollapse={() => {/* right column is always visible */}}
            onOpenFirstMsg={(details) => {
              setFirstMsgDetails(details);
              setFirstMsgResult("");
              setFirstMsgCopied(false);
              setFirstMsgOpen(true);
            }}
            onSelectSession={(sid, name) => {
              if (!sid) return;
              const safeName = name?.trim() || "Unknown Customer";
              const initials = safeName.split(/\s+/).slice(0,2).map((w: string) => w[0]).join("").toUpperCase();
              console.log("[Operations] Setting activeOpsSession from HotLeadsTray", { sid, safeName, initials });
              setActiveOpsSession({ sessionId: sid, customerName: safeName, initials });
            }}
          />
          )}

          {rightTab === "leads" && (
          <>
          <div className="border-t border-slate-200" />

          {/* Auto-Raised Issues — only under leads tab */}
          <div>
            <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-3">Auto-Raised Issues</p>
            {cmdLoading ? (
              <div className="flex items-center justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-slate-400" /></div>
            ) : autoRaised.length === 0 ? (
              <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-3 text-center">
                <CheckCheck className="h-4 w-4 text-emerald-500 mx-auto mb-1" />
                <p className="text-xs text-emerald-600 font-medium">No open issues</p>
              </div>
            ) : (
              <div className="space-y-2">
                {autoRaised.map((issue) => (
                  <div key={issue.flagId} className="rounded-xl bg-red-50 border border-red-100 p-3">
                    <div className="flex items-start justify-between gap-1">
                      <p className="text-sm font-bold text-red-700 leading-snug">{issue.jobName}</p>
                      <button
                        title="Edit note"
                        onClick={() => {
                          setEditingNoteId(issue.flagId);
                          setEditingNoteText(issue.note ?? "");
                        }}
                        className="shrink-0 mt-0.5 text-red-400 hover:text-red-600 transition"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                          <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
                        </svg>
                      </button>
                    </div>
                    {editingNoteId === issue.flagId ? (
                      <div className="mt-2 space-y-1.5">
                        <textarea
                          value={editingNoteText}
                          onChange={(e) => setEditingNoteText(e.target.value)}
                          rows={3}
                          className="w-full rounded-lg border border-red-200 bg-white text-xs text-slate-700 px-2.5 py-2 resize-none focus:outline-none focus:ring-1 focus:ring-red-400"
                          placeholder="Add a note about this issue..."
                          autoFocus
                        />
                        <div className="flex gap-1.5">
                          <button
                            onClick={() => updateIssueNoteMutation.mutate({ flagId: issue.flagId, note: editingNoteText })}
                            disabled={updateIssueNoteMutation.isPending}
                            className="flex-1 rounded-lg bg-red-600 text-white text-[10px] font-semibold py-1.5 hover:bg-red-700 transition disabled:opacity-50"
                          >
                            {updateIssueNoteMutation.isPending ? "Saving..." : "Save"}
                          </button>
                          <button
                            onClick={() => setEditingNoteId(null)}
                            className="flex-1 rounded-lg bg-white border border-red-200 text-red-600 text-[10px] font-semibold py-1.5 hover:bg-red-50 transition"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-red-600 mt-0.5 leading-snug">{issue.note || <span className="italic text-red-400">No note — click pencil to add</span>}</p>
                    )}
                    <button
                      onClick={() => onJumpToJob(issue.jobId)}
                      className="mt-2 text-[10px] font-bold tracking-widest text-red-500 uppercase hover:text-red-700 transition"
                    >
                      Jump to Job Thread →
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          </>
          )}

          {/* Follow-ups + Manual Issues — only under followups tab */}
          {rightTab === "followups" && (
          <>
            <div>
              <button
                onClick={() => setFuPanelExpanded((v) => !v)}
                className="w-full flex items-center justify-between mb-3 group"
              >
                <div className="flex items-center gap-2">
                  <ClipboardList className="h-3.5 w-3.5 text-violet-500" />
                  <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase">Follow-ups</p>
                  {fuPanelItems.length > 0 && (
                    <span className="text-[10px] font-bold bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded-full">{fuPanelItems.length}</span>
                  )}
                </div>
                <ChevronDown className={cn("h-3.5 w-3.5 text-slate-400 transition-transform", fuPanelExpanded && "rotate-180")} />
              </button>
              {fuPanelExpanded && (
                fuPanelItems.length === 0 ? (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-center">
                    <p className="text-xs text-slate-400">No active follow-ups</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(fuPanelItems as any[]).filter((fu) => !rightSearch.trim() || fu.name?.toLowerCase().includes(rightSearch.toLowerCase()) || fu.nextStep?.toLowerCase().includes(rightSearch.toLowerCase()) || fu.owner?.toLowerCase().includes(rightSearch.toLowerCase())).map((fu) => {
                      const isOverdue = fu.dueAt < Date.now();
                      const d = new Date(fu.dueAt);
                      const dueStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }) + " · " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
                      return (
                        <button
                          key={fu.id}
                          onClick={() => { setFollowUpsInitialId(fu.id); setFollowUpsOpen(true); }}
                          className="w-full text-left rounded-xl border border-slate-200 bg-white p-3 hover:border-violet-300 hover:shadow-sm transition"
                        >
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <span className="text-sm font-semibold text-slate-900 leading-tight truncate">{fu.name}</span>
                            {fu.priority === "High" && (
                              <span className="text-[10px] font-bold bg-red-50 text-red-600 px-1.5 py-0.5 rounded-full shrink-0">High</span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 mb-1.5 line-clamp-2 leading-relaxed">{fu.nextStep}</p>
                          <div className="flex flex-wrap gap-1">
                            <span className={cn("text-[10px] font-medium px-2 py-0.5 rounded-full", isOverdue ? "bg-red-50 text-red-600" : "bg-slate-100 text-slate-600")}>{dueStr}</span>
                            <span className="text-[10px] font-medium bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">{fu.owner}</span>
                            <span className="text-[10px] font-medium bg-violet-50 text-violet-700 px-2 py-0.5 rounded-full">{fu.type}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )
              )}
            </div>

            <div className="border-t border-slate-200" />

            <div>
              <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-3">Manual Issues</p>
              {cmdLoading ? (
                <div className="flex items-center justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-slate-400" /></div>
              ) : manualIssues.length === 0 ? (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-center">
                  <p className="text-xs text-slate-400">No open manual issues</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {manualIssues.map((issue) => (
                    <div key={issue.messageId} className="rounded-xl bg-orange-50 border border-orange-100 p-3">
                      <div className="flex items-start justify-between gap-1">
                        <p className="text-sm font-bold text-orange-700 leading-snug">{issue.title}</p>
                        <span className="text-[10px] text-orange-400 shrink-0 mt-0.5">{fmt12(issue.ts)}</span>
                      </div>
                      {issue.note && <p className="text-xs text-orange-600 mt-0.5 leading-snug">{issue.note}</p>}
                      {issue.jobTitle && <p className="text-[10px] text-orange-400 mt-0.5">Job: {issue.jobTitle}</p>}
                      <div className="flex items-center justify-between mt-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-orange-400">{issue.authorName}</p>
                        <button
                          onClick={() => {
                            setResolveIssueMessageId(issue.messageId);
                            setResolveIssueTitle(issue.title);
                            setResolveIssueNote(issue.note ?? "");
                            setResolveIssueNoteText("");
                            setResolveIssueOpen(true);
                          }}
                          className="text-[10px] font-semibold text-orange-500 hover:text-orange-700 underline"
                        >
                          Resolve
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
          )}

        </div>
        </div>{/* end white card */}
        </div>{/* end single scrollable area */}
      </div>
      {/* ── Left drag handle ── */}
      <div
        className="relative flex-none flex items-center justify-center"
        style={{ width: leftCollapsed ? 0 : 'var(--workspace-gutter)', cursor: leftCollapsed ? "default" : "col-resize", zIndex: 10 }}
        onMouseDown={leftCollapsed ? undefined : startDrag("left")}
      >
        <div className="w-[4px] h-full" />
      </div>

      {/* ── CENTER PANEL: Pinned Day Status + Conversation ── */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-slate-100 min-h-0" style={{ minWidth: MIN_CENTER }}>
        {/* White card wrapper with grey showing on sides */}
        <div className="bg-white rounded-2xl shadow-sm flex flex-col flex-1 min-h-0" style={{overflow: 'clip'}}>
        {/* Header */}
        <div className="px-4 pt-2 pb-2 border-b border-slate-200 bg-white shrink-0">
          {/* Compact single-row header */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-900 leading-none mr-2 whitespace-nowrap">MIB Command ✦</span>
                  {/* Stat cards */}
                  <Tooltip delayDuration={200}>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => onSwitchToLeadOps?.()}
                        className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#e4e7f0] rounded-full hover:border-[#c7b8ff] hover:bg-[#faf8ff] transition-colors cursor-pointer shadow-sm"
                      >
                        <span className="font-bold text-[#2c70ff]" style={{fontSize:"13px"}}>{todayStats?.total ?? 0}</span>
                        <span className="text-[11px] font-semibold text-[#8791a8]">Leads</span>
                      </button>
                    </TooltipTrigger>
                    {todayStats?.leadList && todayStats.leadList.length > 0 && (
                      <TooltipContent side="bottom" align="start" className="p-0 overflow-hidden min-w-[220px] max-w-[300px] max-h-[360px] overflow-y-auto bg-[#0f1623] border border-white/10 shadow-xl rounded-xl">
                        <div className="px-3 py-2 border-b border-white/10 sticky top-0 bg-[#0f1623]">
                          <p className="text-[11px] font-semibold text-white">{todayStats.leadList.length} leads with phone</p>
                        </div>
                        <div className="divide-y divide-white/[0.06]">
                          {todayStats.leadList.map((lead, i) => (
                            <div key={i} className="px-3 py-1.5 flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="text-[11px] text-white/80 truncate">{lead.leadName}</p>
                                <p className="text-[10px] text-white/40 font-mono">{lead.leadPhone}</p>
                              </div>
                              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${lead.isBooked ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/10 text-white/40'}`}>
                                {lead.isBooked ? '✓ booked' : 'open'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </TooltipContent>
                    )}
                  </Tooltip>
                  {/* Booked card */}
                  {(() => {
                    const byAgent: Record<string, number> = {};
                    (todayStats?.bookedList ?? []).forEach(b => {
                      const name = b.bookedByAgentName ?? 'Unassigned';
                      byAgent[name] = (byAgent[name] ?? 0) + 1;
                    });
                    const agentEntries = Object.entries(byAgent).sort((a, b) => b[1] - a[1]);
                    return (
                      <Tooltip delayDuration={150}>
                        <TooltipTrigger asChild>
                          <span className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#e4e7f0] rounded-full cursor-default shadow-sm">
                            <span className="font-bold text-[#2c70ff]" style={{fontSize:"13px"}}>{todayBookingCount}</span>
                            <span className="text-[11px] font-semibold text-[#8791a8]">Booked</span>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="bottom" align="start" className="p-0 overflow-hidden min-w-[180px] bg-[#0f1623] border border-white/10 shadow-xl rounded-xl">
                          <div className="px-3 py-2 border-b border-white/10">
                            <p className="text-[11px] font-semibold text-white">Bookings by agent</p>
                          </div>
                          <div className="divide-y divide-white/[0.06]">
                            {agentEntries.map(([name, count]) => (
                              <div key={name} className="px-3 py-1.5 flex items-center justify-between gap-4">
                                <span className="text-[11px] text-white/80 truncate">{name}</span>
                                <span className="text-[11px] font-bold text-emerald-400 shrink-0">{count}</span>
                              </div>
                            ))}
                          </div>
                        </TooltipContent>
                      </Tooltip>
                    );
                  })()}

                  {/* Revenue card */}
                  <Tooltip delayDuration={200}>
                    <TooltipTrigger asChild>
                      <span className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#e4e7f0] rounded-full cursor-default shadow-sm">
                        <span className="font-bold text-emerald-600" style={{fontSize:"13px"}}>${todayRevenue.toLocaleString()}</span>
                        <span className="text-[11px] font-semibold text-[#8791a8]">Today</span>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align="end" className="p-0 overflow-hidden min-w-[230px] max-w-[290px] bg-[#0f1623] border border-white/10 shadow-xl rounded-xl">
                      <div className="px-3 py-2.5 border-b border-white/10">
                        <p className="text-[12px] font-semibold text-white">${todayRevenue.toLocaleString()} booked today</p>
                        <p className="text-[10px] text-white/50">{todayBookingCount} booking{todayBookingCount !== 1 ? 's' : ''}</p>
                      </div>
                      {todayStats?.bookedList && todayStats.bookedList.length > 0 ? (
                        <div className="divide-y divide-white/[0.06]">
                          {todayStats.bookedList.map((b, i) => (
                            <div key={i} className="px-3 py-2 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-[11px] font-medium text-white truncate">{b.leadName}</p>
                                {b.bookedByAgentName && (
                                  <p className="text-[10px] text-white/40 truncate">by {b.bookedByAgentName}</p>
                                )}
                              </div>
                              <span className="text-[11px] font-semibold text-emerald-400 shrink-0">${b.amount.toLocaleString()}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="px-3 py-2.5 text-[11px] text-white/40">No bookings yet today</p>
                      )}
                    </TooltipContent>
                  </Tooltip>
                  {/* My leads button — only when assigned */}
                  {myAssignedLeads.length > 0 && (
                    <button
                      onClick={() => setShowMyLeads(v => !v)}
                      className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#e4e7f0] rounded-full hover:border-[#c7b8ff] hover:bg-[#faf8ff] transition-colors cursor-pointer shadow-sm"
                    >
                      <span className="font-bold text-amber-500" style={{fontSize:"13px"}}>{myAssignedLeads.length}</span>
                      <span className="text-[11px] font-semibold text-[#8791a8]">Mine</span>
                    </button>
                  )}
                </div>
            </div>
            {/* Issue Engine pill */}
            <ActiveIssuesPill onClick={() => setIssueEngineOverlayOpen(true)} />
            {/* Agent presence circles — far right */}
            {agentList && agentList.length > 0 && (() => {
              const MAX_SHOW = 8;
              const visible = agentList.slice(0, MAX_SHOW);
              const overflow = agentList.length - MAX_SHOW;
              return (
                <div className="flex items-center shrink-0" style={{ gap: 0 }}>
                  {visible.map((ag, idx) => {
                    const status = senderStatusMap?.[ag.name] ?? "offline";
                    const dotColor = status === "online" ? "bg-emerald-400" : status === "away" ? "bg-amber-400" : "bg-slate-300";
                    const initials = ag.name.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                    const hue = (ag.name.charCodeAt(0) * 37) % 360;
                    const isOnCall = Boolean(ag.onCallSince);
                    const issueCount = issueCountMap[ag.name] ?? 0;
                    return (
                      <div key={ag.id} className="relative" title={isOnCall ? `${ag.name} — on a call` : `${ag.name} — ${status}${issueCount > 0 ? ` · ${issueCount} open issue${issueCount > 1 ? "s" : ""}` : ""}`} style={{ marginLeft: idx === 0 ? 0 : -6, zIndex: visible.length - idx }}>
                        {ag.photoUrl ? (
                          <img src={ag.photoUrl} alt={ag.name} className={cn("w-8 h-8 rounded-full object-cover border-2 border-white shadow-sm", isOnCall && "ring-2 ring-green-400")} />
                        ) : (
                          <div className={cn("w-8 h-8 rounded-full flex items-center justify-center text-white text-[10px] font-bold border-2 border-white shadow-sm", isOnCall && "ring-2 ring-green-400")} style={{ background: `hsl(${hue}, 55%, 52%)` }}>{initials}</div>
                        )}
                        <span className={cn("absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border border-white", isOnCall ? "bg-green-500" : dotColor)} />
                        {issueCount > 0 && (
                          <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-orange-500 border border-white flex items-center justify-center text-[9px] font-bold text-white leading-none z-10">
                            {issueCount > 9 ? "9+" : issueCount}
                          </span>
                        )}
                      </div>
                    );
                  })}
                  {overflow > 0 && (
                    <div className="w-8 h-8 rounded-full bg-slate-100 border-2 border-white flex items-center justify-center text-[10px] font-bold text-slate-500 shadow-sm" style={{ marginLeft: -6 }}>+{overflow}</div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>

        {/* Issues center view — shown when centerView === 'issues' */}
        {centerView === "issues" && (() => {
          const allIssues: Array<{ key: string; title: string; body: string; sourceBody?: string | null; source: string; ts: number; type: "alert" | "manual" }> = [
            ...alerts
              .filter(a => a.type !== "general_issue")
              .map(a => ({ key: `alert-${a.jobId}-${a.ts}`, title: a.title, body: a.body, sourceBody: null, source: a.source, ts: a.ts, type: "alert" as const })),
            ...manualIssues.map(m => ({ key: `manual-${m.messageId}`, title: m.title, body: m.note ?? "", sourceBody: m.sourceBody ?? null, source: m.authorName, ts: m.ts, type: "manual" as const })),
          ].sort((a, b) => Number(b.ts) - Number(a.ts));
          return (
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5" style={{ scrollbarWidth: "none" }}>
              <div className="flex items-center justify-between mb-4">
                <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase">Active Issues</p>
                <span className="text-[10px] font-medium text-slate-400 bg-slate-100 rounded-full px-2.5 py-0.5">{allIssues.length} open</span>
              </div>
              {allIssues.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-400">
                  <CheckCheck className="h-10 w-10 opacity-30" />
                  <p className="text-sm font-medium">No open issues</p>
                  <p className="text-xs text-slate-300">All clear — nothing needs attention right now</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {allIssues.map(issue => {
                    const isResolved = issueResolved[issue.key];
                    const owner = issueOwners[issue.key];
                    // Derive customer risk from issue type
                    const customerRisk = issue.type === "alert" ? "High" : "Medium";
                    // Response pressure: time since issue was raised
                    const minutesAgo = Math.floor((Date.now() - issue.ts) / 60000);
                    const pressureLabel = minutesAgo < 1 ? "Just now" : minutesAgo < 60 ? `${minutesAgo}m ago` : `${Math.floor(minutesAgo / 60)}h ago`;
                    // Recommended action subtitle derived from issue type
                    const actionSubtitle = issue.type === "alert"
                      ? "Call cleaner, fix issue + notify client"
                      : "Claim issue, call cleaner, and notify client if arrival slips";
                    return (
                      <div
                        key={issue.key}
                        id={`issue-card-${issue.key}`}
                        className={cn(
                          "rounded-2xl border border-slate-200 bg-slate-50 shadow-sm transition hover:shadow-md",
                          highlightedIssueKey === issue.key && "ring-2 ring-red-400 ring-offset-2"
                        )}
                      >
                        <div className="px-6 pt-5 pb-6">
                          {/* Card label */}
                          <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase mb-3">
                            {isResolved ? "Resolved Issue" : "Active Issue Card"}
                          </p>

                          {/* Top row: left = emoji + title + body, right = action buttons */}
                          <div className="flex items-start justify-between gap-6 mb-5">
                            {/* Left: title + body */}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2.5 mb-1.5">
                                <span className="text-2xl shrink-0 leading-none">{isResolved ? "🟢" : issue.type === "alert" ? "🚨" : "⚠️"}</span>
                                <p className={cn(
                                  "text-xl font-bold leading-tight",
                                  isResolved ? "text-slate-400 line-through" : "text-slate-900"
                                )}>
                                  {issue.title}
                                </p>
                              </div>
                              {/* Recommended action subtitle */}
                              <p className="text-sm font-semibold text-slate-700 leading-snug mt-1.5">{actionSubtitle}</p>
                              {issue.body && (
                                <p className="text-sm text-slate-500 leading-relaxed mt-1">{issue.body}</p>
                              )}
                              {issue.sourceBody && (
                                <blockquote className="mt-2 border-l-2 border-slate-300 pl-3 text-sm text-slate-500 italic leading-snug">
                                  &ldquo;{issue.sourceBody}&rdquo;
                                </blockquote>
                              )}
                            </div>

                            {/* Right: action buttons — match goal design */}
                            <div className="flex items-center gap-3 shrink-0 self-start mt-1">
                              {!isResolved && !owner && (
                                <button
                                  onClick={() => {
                                    setIssueOwners(prev => ({ ...prev, [issue.key]: callerName }));
                                    claimIssueMutation.mutate({ issueKey: issue.key, claimedBy: callerName });
                                  }}
                                  className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white text-blue-600 text-sm font-semibold px-5 py-4 hover:bg-blue-50 hover:border-blue-200 transition min-w-[120px] justify-center"
                                >
                                  <ShieldAlert className="h-4 w-4 shrink-0" />
                                  <span>Claim issue</span>
                                </button>
                              )}
                              {!isResolved && owner && (
                                <>
                                  {/* Owner pill — light blue bg, blue border, centered icon+text */}
                                  <div className="flex flex-col items-center justify-center rounded-2xl border border-blue-200 bg-blue-50 text-blue-600 text-sm font-semibold px-5 py-3.5 min-w-[110px] gap-0.5">
                                    <ShieldAlert className="h-4 w-4" />
                                    <span className="text-xs leading-tight">Owner:</span>
                                    <span className="text-sm font-bold leading-tight">{owner}</span>
                                  </div>
                                  {/* Mark resolved — solid green, centered icon+text */}
                                  <button
                                    onClick={() => {
                                      setResolveIssueKey(issue.key);
                                      setResolveIssueMessageId(null);
                                      setResolveIssueTitle(issue.title);
                                      setResolveIssueNote(issue.body ?? "");
                                      setResolveIssueNoteText("");
                                      setResolveIssueOpen(true);
                                    }}
                                    className="flex flex-col items-center justify-center rounded-2xl bg-emerald-600 text-white text-sm font-bold px-5 py-3.5 min-w-[110px] gap-0.5 hover:bg-emerald-700 transition"
                                  >
                                    <CircleCheckBig className="h-4 w-4" />
                                    <span className="text-xs leading-tight">Mark</span>
                                    <span className="text-sm font-bold leading-tight">resolved</span>
                                  </button>
                                </>
                              )}
                              {isResolved && (
                                <div className="flex items-center gap-2 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm font-semibold px-5 py-4">
                                  <CircleCheckBig className="h-4 w-4" />
                                  <span>Resolved</span>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Bottom: 3 info tiles — white bg, light border */}
                          <div className="grid grid-cols-3 gap-3">
                            <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
                              <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400 mb-2">Ownership</p>
                              <p className="text-base font-bold text-slate-800">{owner ?? "Unclaimed"}</p>
                            </div>
                            <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
                              <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400 mb-2">Customer Risk</p>
                              <p className={cn(
                                "text-base font-bold",
                                customerRisk === "High" ? "text-red-600" : "text-amber-600"
                              )}>{customerRisk}</p>
                            </div>
                            <div className="rounded-xl border border-slate-200 bg-white px-4 py-4">
                              <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400 mb-2">Response Pressure</p>
                              <p className="text-base font-bold text-slate-800">{pressureLabel}</p>
                            </div>
                          </div>
                        </div>
                        {/* Comment thread — inline below the card content */}
                        <IssueCommentThread
                          issueKey={issue.key}
                          callerName={callerName}
                          expanded={expandedComments.has(issue.key)}
                          onToggle={() => setExpandedComments(prev => {
                            const next = new Set(prev);
                            if (next.has(issue.key)) next.delete(issue.key);
                            else next.add(issue.key);
                            return next;
                          })}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        {/* AI Call Command Center — Calls center view */}
        {centerView === "calls" && (
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5" style={{ scrollbarWidth: "none" }}>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <PhoneIncoming className="h-4 w-4 text-orange-500" />
                <p className="text-[10px] font-semibold tracking-widest text-slate-400 uppercase">AI Call Log — Today</p>
              </div>
              <button
                onClick={() => setCenterView("chat")}
                className="text-[10px] font-semibold text-slate-400 hover:text-slate-600 transition"
              >
                ✕ Close
              </button>
            </div>
            {todayCallLog.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-400">
                <PhoneIncoming className="h-10 w-10 opacity-30" />
                <p className="text-sm font-medium">No AI calls today</p>
                <p className="text-xs text-slate-300">Click ⚠ AI Call on a Team Status card to fire one</p>
              </div>
            ) : (
              <div className="space-y-3">
                {(todayCallLog as any[]).map((entry) => (
                  <div key={entry.id} className="rounded-2xl border border-slate-200 bg-white shadow-sm p-4">
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {entry.templateName ?? "Manual call"}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {entry.teamName ?? entry.clientName ?? "Unknown"}
                          {entry.calledTarget === "team" ? " (team)" : " (client)"}
                        </p>
                      </div>
                      <span className={cn(
                        "shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border",
                        entry.status === "completed" ? "bg-green-100 text-green-700 border-green-200" :
                        entry.status === "failed" ? "bg-red-100 text-red-700 border-red-200" :
                        entry.status === "no_answer" ? "bg-amber-100 text-amber-700 border-amber-200" :
                        entry.status === "fired" ? "bg-blue-100 text-blue-700 border-blue-200" :
                        "bg-gray-100 text-gray-600 border-gray-200"
                      )}>
                        {entry.status === "completed" ? "✓ Completed" :
                         entry.status === "failed" ? "✕ Failed" :
                         entry.status === "no_answer" ? "📵 No Answer" :
                         entry.status === "fired" ? "📞 Fired" : "Pending"}
                      </span>
                    </div>
                    {entry.firedAt && (
                      <p className="text-[10px] text-slate-400 mb-2">
                        Fired {new Date(entry.firedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" })}
                        {entry.firedBy ? ` by ${entry.firedBy}` : ""}
                        {entry.durationSeconds ? ` · ${Math.floor(entry.durationSeconds / 60)}m ${entry.durationSeconds % 60}s` : ""}
                      </p>
                    )}
                    {entry.recordingUrl && (
                      <div className="mb-2">
                        <audio controls src={proxyRecordingUrl(entry.recordingUrl)!} className="w-full h-8 rounded-xl" style={{ accentColor: "#f97316" }} />
                      </div>
                    )}
                    {entry.transcript && (
                      <details className="mt-1">
                        <summary className="text-[10px] font-semibold text-slate-400 cursor-pointer hover:text-slate-600">Transcript</summary>
                        <p className="text-xs text-slate-600 mt-1 leading-relaxed whitespace-pre-wrap">{entry.transcript}</p>
                      </details>
                    )}
                    {entry.notes && (
                      <p className="text-xs text-slate-500 mt-1 italic">{entry.notes}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Active Sticky Pin banner — real sticky note look (chat view only) */}
        {centerView === "chat" && activePin && (
          <div className="relative mx-4 mt-3 mb-0" style={{ transform: "rotate(-0.8deg)", filter: "drop-shadow(2px 4px 8px rgba(0,0,0,0.18))" }}>
            {/* Pushpin */}
            <div className="absolute -top-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center" style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.4))" }}>
              <div className="w-5 h-5 rounded-full bg-gradient-to-br from-red-400 to-red-600 border-2 border-red-700 shadow-md" />
              <div className="w-1.5 h-3 bg-gradient-to-b from-slate-400 to-slate-600 rounded-b-full -mt-0.5" />
            </div>
            {/* Note body */}
            <div className="rounded-sm overflow-hidden pt-3" style={{ background: "#fef08a", boxShadow: "inset 0 -2px 4px rgba(0,0,0,0.06)" }}>
              {/* Lined paper texture */}
              <div className="px-4 pt-2 pb-3" style={{
                backgroundImage: "repeating-linear-gradient(transparent, transparent 22px, #fde047 22px, #fde047 23px)",
                backgroundPositionY: "28px",
                fontFamily: "'Caveat', 'Comic Sans MS', cursive",
              }}>
                <div className="flex items-start justify-between gap-2 mb-1">
                  <p className="text-[10px] font-bold text-amber-700 uppercase tracking-widest">📌 {activePin.authorName}</p>
                  <button
                    onClick={() => dismissPinMutation.mutate({ channel: "command" })}
                    className="shrink-0 rounded-full p-0.5 text-amber-600 hover:bg-amber-300 hover:text-amber-900 transition"
                    title="Dismiss pin"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <p className="text-base text-amber-950 leading-relaxed whitespace-pre-wrap" style={{ fontFamily: "'Caveat', 'Comic Sans MS', cursive", fontSize: "1rem" }}>{activePin.body}</p>
              </div>
              {/* Torn bottom edge */}
              <div className="h-3 w-full" style={{ background: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='12' viewBox='0 0 40 12'%3E%3Cpath d='M0 0 Q5 12 10 6 Q15 0 20 8 Q25 14 30 5 Q35 0 40 8 L40 12 L0 12 Z' fill='%23fef08a'/%3E%3C/svg%3E\") repeat-x bottom", backgroundSize: "40px 12px" }} />
            </div>
          </div>
        )}


        {/* Conversation thread — relative wrapper for toast overlay */}
        <div className={cn("relative flex-1 min-h-0 flex flex-col", (centerView === "issues" || centerView === "calls") && "hidden")}>
          {/* Combined pill bar — mentions + threads in one compact row */}
          {true && (
            <div className="shrink-0 flex items-center gap-1.5 px-4 py-1.5 bg-white border-b border-slate-200 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden">
              {/* Mentions pill — shows count + jump when unread, or just See all when all read */}
              {(unreadTagIds.length > 0 || allMentions.length > 0) && (
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={unreadTagIds.length > 0 ? jumpToNextMention : () => setShowMentionHistory(true)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition",
                      unreadTagIds.length > 0
                        ? "bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100"
                        : "bg-white text-slate-500 border border-slate-200 hover:bg-slate-50"
                    )}
                  >
                    <Bell className="h-3 w-3" />
                    {unreadTagIds.length > 0 ? (
                      <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                        {unreadTagIds.length > 99 ? "99+" : unreadTagIds.length}
                      </span>
                    ) : null}
                  </button>
                  {unreadTagIds.length > 0 && (
                    <button onClick={markTagsSeen} className="text-slate-300 hover:text-slate-500 transition" title="Dismiss">
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  <button onClick={() => setShowMentionHistory(true)} className="text-[10px] text-slate-400 hover:text-slate-600 transition font-medium">
                    See all
                  </button>
                </div>
              )}
              {/* Divider between pills */}
              {(unreadTagIds.length > 0 || allMentions.length > 0) && activeThreadCount > 0 && (
                <span className="text-slate-300 text-xs">|</span>
              )}
              {/* Threads pill */}
              {activeThreadCount > 0 && (
                <button
                  onClick={() => setAllThreadsOpen(true)}
                  className="relative flex items-center gap-1.5 rounded-full border border-[#e3e6ef] bg-white text-[#4b5770] hover:border-[#c7b8ff] hover:bg-[#faf8ff] hover:text-[#6f3cff] transition whitespace-nowrap" style={{padding:"7px 10px",fontSize:"12px"}}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Threads
                  {unreadThreadCount > 0 && (
                    <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-slate-800 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                      {unreadThreadCount > 9 ? "9+" : unreadThreadCount}
                    </span>
                  )}
                </button>
              )}
              {/* Lead Replies pill — always visible */}
              {(unreadTagIds.length > 0 || activeThreadCount > 0) && (
                <span className="text-slate-300 text-xs">|</span>
              )}
              <button
                onClick={() => setLeadRepliesOpen(!leadRepliesOpen)}
                className="relative flex items-center gap-1.5 whitespace-nowrap transition"
              style={{padding:"7px 10px",fontSize:"12px",color:"#673fe4",background:"#f5f1ff",border:"1px solid #d8ccff",borderRadius:"999px"}}
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Lead Chats
                {leadRepliesCount > 0 && (
                  <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-emerald-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                    {leadRepliesCount > 9 ? "9+" : leadRepliesCount}
                  </span>
                )}
              </button>
              {/* Email Inbox pill — opens slide-in preview panel */}
              <span className="text-slate-300 text-xs">|</span>
              <button
                onClick={() => { setEmailsOpen(v => !v); if (csSmsOpen) setCsSmsOpen(false); if (leadRepliesOpen) setLeadRepliesOpen(false); if (missedCallsOpen) setMissedCallsOpen(false); if (tasksOpen) setTasksOpen(false); }}
                className={cn(
                  "relative flex items-center gap-1.5 rounded-full border transition whitespace-nowrap",
                  emailsOpen
                    ? "bg-[#faf8ff] text-[#6f3cff] border-[#c7b8ff]"
                    : "bg-white text-[#4b5770] border-[#e3e6ef] hover:bg-[#faf8ff] hover:border-[#c7b8ff] hover:text-[#6f3cff]"
                )}
              style={{padding:"7px 10px",fontSize:"12px"}}
              >
                <Mail className="h-3.5 w-3.5" />
                Email
                {emailUnreadCount > 0 && (
                  <span className={cn(
                    "ml-0.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-bold flex items-center justify-center leading-none",
                    emailsOpen ? "bg-white text-slate-900" : "bg-slate-800 text-white"
                  )}>
                    {emailUnreadCount}
                  </span>
                )}
              </button>
              {/* Missed Calls pill */}
              <span className="text-slate-300 text-xs">|</span>
              <button
                onClick={() => { setMissedCallsOpen(v => !v); if (csSmsOpen) setCsSmsOpen(false); if (leadRepliesOpen) setLeadRepliesOpen(false); if (tasksOpen) setTasksOpen(false); if (emailsOpen) setEmailsOpen(false); }}
                className={cn(
                  "relative flex items-center gap-1.5 rounded-full border transition whitespace-nowrap",
                  missedCallsOpen
                    ? "bg-[#faf8ff] text-[#6f3cff] border-[#c7b8ff]"
                    : "bg-white text-[#4b5770] border-[#e3e6ef] hover:bg-[#faf8ff] hover:border-[#c7b8ff] hover:text-[#6f3cff]"
                )}
              style={{padding:"7px 10px",fontSize:"12px"}}
              >
                <PhoneMissed className="h-3.5 w-3.5" />
                Missed
                {missedCallsTodayCount > 0 && (
                  <span className="ml-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                    {missedCallsTodayCount > 99 ? "99+" : missedCallsTodayCount}
                  </span>
                )}
              </button>

              {/* CS SMS unanswered pill — 202-888-5362 line */}
              <span className="text-slate-300 text-xs">|</span>
              <button
                onClick={() => { setCsSmsOpen(v => !v); if (leadRepliesOpen) setLeadRepliesOpen(false); if (missedCallsOpen) setMissedCallsOpen(false); if (emailsOpen) setEmailsOpen(false); }}
                className={cn(
                  "relative flex items-center gap-1.5 rounded-full border transition whitespace-nowrap",
                  csSmsOpen
                    ? "bg-[#faf8ff] text-[#6f3cff] border-[#c7b8ff]"
                    : csUnansweredUrgent > 0
                    ? "bg-white text-red-600 border-red-200 hover:bg-red-50"
                    : "bg-white text-[#4b5770] border-[#e3e6ef] hover:bg-[#faf8ff] hover:border-[#c7b8ff] hover:text-[#6f3cff]"
                )}
                style={{padding:"7px 10px",fontSize:"12px"}}
                title={
                  csUnansweredUrgent > 0
                    ? `${csUnansweredUrgent} waiting 1h+`
                    : csUnansweredWarning > 0
                    ? `${csUnansweredWarning} waiting 15min+`
                    : "All CS SMS caught up"
                }
              >
                <Smartphone className="h-3.5 w-3.5" />
                CS
                {csUnansweredCount > 0 && (
                  <span className={cn(
                    "ml-0.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-bold flex items-center justify-center leading-none",
                    csUnansweredUrgent > 0 ? "bg-red-500 text-white" : "bg-slate-700 text-white"
                  )}>
                    {csUnansweredCount > 99 ? "99+" : csUnansweredCount}
                  </span>
                )}
              </button>
              {/* Madison avatar button — cycles through all Madison cards, count from server */}
              {unresolvedMadisonCount > 0 && (
                <>
                  <span className="text-slate-300 text-xs">|</span>
                  <button
                    onClick={jumpToNextMadisonCard}
                    className="relative flex items-center gap-1.5 rounded-full border border-[#e3e6ef] bg-white hover:border-[#c7b8ff] hover:bg-[#faf8ff] transition whitespace-nowrap"
                    style={{padding:"4px 8px 4px 4px",fontSize:"12px"}}
                    title={`${unresolvedMadisonCount} unresolved Madison card${unresolvedMadisonCount === 1 ? "" : "s"} — click to jump`}
                  >
                    <img src="/madison-avatar.jpg" alt="Madison" className="w-5 h-5 rounded-full object-cover shrink-0" />
                    <span className="font-semibold text-[#6f3cff]">Madison</span>
                    <span className="min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-bold flex items-center justify-center leading-none bg-[#6f3cff] text-white">
                      {unresolvedMadisonCount > 99 ? "99+" : unresolvedMadisonCount}
                    </span>
                  </button>
                </>
              )}
              {/* Focus button */}
              <button
                onClick={() => setShowDebrief(true)}
                className="flex items-center gap-1 rounded-full border border-[#e3e6ef] bg-white hover:border-[#c7b8ff] hover:bg-[#faf8ff] transition whitespace-nowrap"
                style={{ padding: "4px 10px", fontSize: "12px" }}
                title="Open Madison Focus"
              >
                <span style={{ fontSize: 12 }}>✦</span>
                <span className="font-semibold text-[#6f3cff]">Focus</span>
              </button>
              {/* Payment Link button */}
              <button
                onClick={() => setShowPaymentModal(true)}
                className="ml-auto flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition shrink-0"
                title="Generate payment link"
              >
                <DollarSign className="h-3.5 w-3.5" />
              </button>

            </div>
          )}

          {/* AI Call Panel — slide-in from right */}
          <AICallPanel open={showCallPanel} onClose={() => setShowCallPanel(false)} />
          <PaymentLinkModal open={showPaymentModal} onClose={() => setShowPaymentModal(false)} />
          {/* Madison Debrief modal */}
          {showDebrief && <DebriefModal onClose={() => setShowDebrief(false)} onCallBack={handleCallBack} onTextBack={handleTextBack} />}

          {/* Mention History Drawer — slide-in from right */}
          {showMentionHistory && (
            <div className="absolute inset-0 z-40 flex">
              {/* Backdrop */}
              <div
                className="flex-1 bg-black/20"
                onClick={() => setShowMentionHistory(false)}
              />
              {/* Drawer panel */}
              <div className="w-80 bg-white flex flex-col shadow-2xl border-l border-slate-200 animate-in slide-in-from-right-4 duration-200">
                {/* Drawer header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 bg-slate-50">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-amber-500" />
                    <span className="text-sm font-semibold text-slate-800">Mentions</span>
                    {allMentions.length > 0 && (
                      <span className="text-xs bg-amber-100 text-amber-700 font-semibold px-1.5 py-0.5 rounded-full">
                        {allMentions.length}
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => setShowMentionHistory(false)}
                    className="text-slate-400 hover:text-slate-600 transition"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {/* Drawer body */}
                <div className="flex-1 overflow-y-auto">
                  {allMentions.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full gap-3 py-16 text-slate-400">
                      <Bell className="h-8 w-8 opacity-30" />
                      <p className="text-sm">No mentions yet</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {allMentions.map((msg) => {
                        const isUnread = unreadTagIds.includes(msg.id);
                        const photoUrl = senderPhotoMap[msg.from] ?? null;
                        const initials = msg.from.split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
                        const color = senderHex(msg.from);
                        // Highlight @mention in the body
                        const highlightedBody = msg.body.replace(
                          mentionPattern!,
                          (match) => `<mark class="bg-amber-100 text-amber-800 rounded px-0.5">${match}</mark>`
                        );
                        return (
                          <div
                            key={msg.id}
                            className={cn(
                              "px-4 py-3 hover:bg-slate-50 transition group",
                              isUnread && "bg-amber-50/60"
                            )}
                          >
                            <div className="flex items-start gap-3">
                              {/* Avatar */}
                              <div className="relative shrink-0">
                                {photoUrl ? (
                                  <img
                                    src={photoUrl}
                                    alt={msg.from}
                                    className="w-8 h-8 rounded-full object-cover shadow-sm"
                                  />
                                ) : (
                                  <div
                                    className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-sm"
                                    style={{ background: color }}
                                  >
                                    {initials}
                                  </div>
                                )}
                                {isUnread && (
                                  <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-amber-400 rounded-full border-2 border-white" />
                                )}
                              </div>
                              {/* Content */}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-1 mb-0.5">
                                  <span className="text-xs font-semibold text-slate-700 truncate">{msg.from}</span>
                                  <span className="text-[10px] text-slate-400 shrink-0">
                                    {new Date(msg.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                                    {" "}
                                    {new Date(msg.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}
                                  </span>
                                </div>
                                <p
                                  className="text-xs text-slate-600 line-clamp-3 leading-relaxed"
                                  dangerouslySetInnerHTML={{ __html: highlightedBody }}
                                />
                                <button
                                  onClick={() => {
                                    setShowMentionHistory(false);
                                    setTimeout(() => scrollToCmdMsg(msg.id), 150);
                                  }}
                                  className="mt-1.5 text-[10px] font-semibold text-violet-600 hover:text-violet-800 opacity-0 group-hover:opacity-100 transition flex items-center gap-1"
                                >
                                  <ExternalLink className="h-2.5 w-2.5" />
                                  Jump to message
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                {/* Drawer footer */}
                {unreadTagIds.length > 0 && (
                  <div className="shrink-0 px-4 py-3 border-t border-slate-100 bg-slate-50">
                    <button
                      onClick={() => {
                        setShowMentionHistory(false);
                        markTagsSeen();
                      }}
                      className="w-full text-xs font-semibold text-slate-500 hover:text-slate-700 transition"
                    >
                      Mark all {unreadTagIds.length} as read
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Live floating pill — slides up when a new @mention arrives while panel is visible */}
          {livePill && (
            <button
              onClick={() => {
                const lastId = unreadTagIds[unreadTagIds.length - 1];
                if (lastId) scrollToCmdMsg(lastId);
                setLivePill(null);
                if (livePillTimer.current) clearTimeout(livePillTimer.current);
              }}
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-full bg-violet-600 text-white text-xs font-semibold shadow-lg hover:bg-violet-700 active:scale-95 transition-all animate-in slide-in-from-bottom-2 duration-200 max-w-[80%]"
            >
              <span className="text-sm shrink-0">🔔</span>
              <span className="truncate">{livePill.from} mentioned you</span>
              <X
                className="h-3 w-3 shrink-0 opacity-70"
                onClick={(e) => { e.stopPropagation(); setLivePill(null); if (livePillTimer.current) clearTimeout(livePillTimer.current); }}
              />
            </button>
          )}

          {/* New-message toast — WhatsApp pattern */}
          {cmdNewMsgToast && (
            <button
              onClick={dismissCmdToast}
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-4 py-2 rounded-full bg-amber-500 text-white text-xs font-semibold shadow-lg hover:bg-amber-600 active:scale-95 transition-all animate-in slide-in-from-bottom-2 duration-200"
            >
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              New message from {cmdNewMsgToast.from}
            </button>
          )}
        <MessageList
          channelMsgs={channelMsgs}
          channelLoading={channelLoading}
          callerName={callerName}
          onJumpToJob={onJumpToJob}
          reactionsByMsgId={reactionsByMsgId}
          commandSeenByMap={commandSeenByMap}
          senderPhotoMap={senderPhotoMap}
          unreadTagIds={unreadTagIds}
          highlightedCmdMsgId={highlightedCmdMsgId}
          cmdMsgRefMap={cmdMsgRefMap}
          msgsContainerRef={msgsContainerRef}
          threadScrollRef={threadScrollRef}
          threadBottomRef={threadBottomRef}
          toggleReactionMutation={toggleReactionMutation}
          claimLeadMutation={claimLeadMutation}
          scrollToCmdMsg={scrollToCmdMsg}
          openChatConvert={openChatConvert}
          openCreateIssueModal={(defaultTitle) => { setCreateIssueDefaultTitle(defaultTitle); setCreateIssueModalOpen(true); }}
          setReplyTo={setReplyTo}
          setLightboxUrl={setLightboxUrl}
          setFirstMsgDetails={setFirstMsgDetails}
          setFirstMsgResult={setFirstMsgResult}
          setFirstMsgCopied={setFirstMsgCopied}
          setFirstMsgOpen={setFirstMsgOpen}
          setResolveIssueMessageId={setResolveIssueMessageId}
          setResolveIssueTitle={setResolveIssueTitle}
          setResolveIssueNote={setResolveIssueNote}
          setResolveIssueNoteText={setResolveIssueNoteText}
          setResolveIssueOpen={setResolveIssueOpen}
          dismissSystemCard={(id) => dismissSystemCardMutation.mutate({ messageId: id })}
          onScrollToBottom={() => setNewMsgCount(0)}
          setOpenThreadId={setOpenThreadId}
          openThreadId={openThreadId}
          allThreadsOpen={allThreadsOpen}
          setAllThreadsOpen={setAllThreadsOpen}
          activeThreadCount={activeThreadCount}
          unreadThreadCount={unreadThreadCount}
          leadRepliesOpen={leadRepliesOpen}
          setLeadRepliesOpen={setLeadRepliesOpen}
          leadReplies={leadReplies as any}
          leadRepliesCount={leadRepliesCount}
          unreadLeadRepliesCount={unreadLeadRepliesCount}
          onSwitchToLeadOps={onSwitchToLeadOps}
          superAlertMsgSet={superAlertMsgSet}
          searchOpen={searchOpen}
          openSearch={openSearch}
          closeSearch={closeSearch}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          searchResultIdx={searchResultIdx}
          setSearchResultIdx={setSearchResultIdx}
          searchMatchList={searchMatchList}
          navigateSearchResult={navigateSearchResult}
          searchInputRef={searchInputRef}
          notifMuted={notifMuted}
          toggleMute={toggleMute}
          pendingReminderCount={pendingReminderCount}
          centerView={centerView}
          setCenterView={setCenterView}
          todayCallCount={todayCallCount}
          emailUnreadCount={emailUnreadCount}
          mentionPhoneMap={mentionPhoneMapRef.current}
          openIssueEngine={(id) => { setIssueEngineInitialId(id); setIssueEngineOverlayOpen(true); }}
          onOpenConcierge={() => { /* concierge always open */ }}
          onCallBack={handleCallBack}
          onTextBack={handleTextBack}
          onSelectOpsSession={(sid, name) => {
            const initials = name.split(" ").map((w: string) => w[0]).join("").toUpperCase().slice(0, 2);
            setActiveOpsSession({ sessionId: sid, customerName: name, initials });
          }}
        />
        {/* New-message badge — shown when user is scrolled up */}
        {newMsgCount > 0 && (
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 z-20">
            <button
              onClick={() => {
                const container = threadScrollRef.current;
                if (container) container.scrollTop = container.scrollHeight;
                setNewMsgCount(0);
              }}
              className="flex items-center gap-1.5 bg-slate-900 text-white text-xs font-semibold px-3 py-1.5 rounded-full shadow-lg hover:bg-slate-700 transition"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              {newMsgCount} new {newMsgCount === 1 ? 'message' : 'messages'}
            </button>
          </div>
        )}
        </div>{/* end relative wrapper */}
        {chatConvertModal && (
          <ConvertToIssueModal
            state={chatConvertModal}
            onClose={() => setChatConvertModal(null)}
            onFieldChange={(field, value) => setChatConvertModal(prev => prev ? { ...prev, [field]: value } : null)}
            onSubmit={submitChatConvert}
          />
        )}
        {/* Composer — hidden when in issues view */}
        <div className={cn("relative shrink-0", (centerView === "issues" || centerView === "calls") && "hidden")}>
        <FAQPanel open={faqOpen} onClose={() => setFaqOpen(false)} context="Command Chat" />
        <ObjectionsPanel open={objectionOpen} onClose={() => setObjectionOpen(false)} />

        <div className="px-5 py-4 bg-white">

          {/* Staged photo preview strip */}
          {stagedPhotos.length > 0 && (
            <div className="flex gap-2 mb-2 flex-wrap">
              {stagedPhotos.map((p) => (
                <div key={p.id} className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200 shrink-0">
                  <img src={p.previewUrl} alt="" className="w-full h-full object-cover" />
                  {(p.status === "pending" || p.status === "uploading") && (
                    <div className="absolute inset-0 bg-white/70 flex items-center justify-center">
                      <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
                    </div>
                  )}
                  {p.status === "error" && (
                    <div className="absolute inset-0 bg-red-900/60 flex items-center justify-center">
                      <span className="text-white text-[10px] font-bold">ERR</span>
                    </div>
                  )}
                  <button
                    className="absolute top-0.5 right-0.5 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80 transition"
                    onClick={() => removeStagedPhoto(p.id)}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              <button
                className="w-16 h-16 rounded-xl border-2 border-dashed border-slate-200 flex items-center justify-center text-slate-400 hover:border-slate-400 hover:text-slate-600 transition shrink-0"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImageIcon className="h-5 w-5" />
              </button>
            </div>
          )}

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => { if (e.target.files) stageFiles(e.target.files); e.target.value = ""; }}
          />

          {/* Quote-reply preview bar */}
          {replyTo && (
            <div className="flex items-start gap-2 mb-2 px-3 py-2 bg-slate-100 rounded-xl border-l-4 border-slate-400">
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-semibold text-slate-500 mb-0.5">Replying to {replyTo.author}</p>
                <p className="text-xs text-slate-600 truncate">{replyTo.body.slice(0, 120)}{replyTo.body.length > 120 ? "…" : ""}</p>
              </div>
              <button
                onClick={() => setReplyTo(null)}
                className="shrink-0 text-slate-400 hover:text-slate-700 p-0.5"
                aria-label="Cancel reply"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Typing indicator */}
                    <TypingBubble typers={cmdTypers} />

          {/* ── Voice Command Unknown Error */}
          {voiceUnknown && (
            <div className="mb-2 mx-auto w-full max-w-sm rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-3">
              <div className="shrink-0 w-7 h-7 rounded-xl bg-amber-100 flex items-center justify-center mt-0.5">
                <span className="text-amber-600 text-sm">🎙️</span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[11px] font-bold text-amber-700 uppercase tracking-wide mb-0.5">Didn't understand</p>
                <p className="text-sm text-amber-800 italic truncate">"{voiceUnknown}"</p>
                <p className="text-[11px] text-amber-600 mt-1">Try: "Text Maria…", "Call Rohan…", "Remind me…", or "Post in chat…"</p>
              </div>
              <button
                onClick={() => setVoiceUnknown(null)}
                className="shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-amber-400 hover:text-amber-700 hover:bg-amber-100 transition mt-0.5"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* ── Voice Command Status Card ───────────────────────────────────── */}
          {voiceStatusNotFound && (
            <div className="mb-2 mx-auto w-full max-w-sm rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 flex items-start gap-3">
              <div className="shrink-0 w-7 h-7 rounded-xl bg-slate-200 flex items-center justify-center mt-0.5">
                <span className="text-slate-500 text-sm">📍</span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-0.5">No job today</p>
                <p className="text-sm text-slate-700">No job found for <span className="font-semibold">{voiceStatusNotFound}</span> today.</p>
              </div>
              <button onClick={() => setVoiceStatusNotFound(null)} className="shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition mt-0.5">
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
          {voiceStatusJob && (() => {
            const job = voiceStatusJob;
            const statusLabels: Record<string, { label: string; color: string; dot: string }> = {
              on_the_way:        { label: "On the way",       color: "bg-blue-100 text-blue-700",   dot: "bg-blue-500" },
              arrived:           { label: "Arrived",          color: "bg-green-100 text-green-700", dot: "bg-green-500" },
              running_late:      { label: "Running late",     color: "bg-red-100 text-red-700",     dot: "bg-red-500" },
              in_progress:       { label: "In progress",      color: "bg-violet-100 text-violet-700", dot: "bg-violet-500" },
              finishing_up:      { label: "Finishing up",     color: "bg-indigo-100 text-indigo-700", dot: "bg-indigo-500" },
              wrapping_up:       { label: "Wrapping up",      color: "bg-indigo-100 text-indigo-700", dot: "bg-indigo-500" },
              completed:         { label: "Completed",        color: "bg-emerald-100 text-emerald-700", dot: "bg-emerald-500" },
              issue_at_property: { label: "Issue at property", color: "bg-orange-100 text-orange-700", dot: "bg-orange-500" },
            };
            const statusMeta = job.jobStatus ? (statusLabels[job.jobStatus] ?? { label: job.jobStatus, color: "bg-slate-100 text-slate-600", dot: "bg-slate-400" }) : null;
            const updatedAgo = (() => {
              const diffMs = Date.now() - new Date(job.updatedAt).getTime();
              const mins = Math.floor(diffMs / 60_000);
              if (mins < 1) return "just now";
              if (mins < 60) return `${mins}m ago`;
              return `${Math.floor(mins / 60)}h ago`;
            })();
            const scheduledTime = job.serviceDateTime ? (() => {
              const d = new Date(job.serviceDateTime);
              return isNaN(d.getTime()) ? job.serviceDateTime : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
            })() : null;
            const etaTime = job.etaTimestamp ? (() => {
              const d = new Date(job.etaTimestamp);
              return isNaN(d.getTime()) ? null : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
            })() : null;
            return (
              <div className="mb-2 mx-auto w-full max-w-sm rounded-2xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                {/* Header */}
                <div className="flex items-center gap-3 px-4 pt-4 pb-3 border-b border-slate-100">
                  <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-slate-700 to-slate-900 flex items-center justify-center shrink-0">
                    <span className="text-white font-bold text-sm">{job.customerName[0].toUpperCase()}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Job Status</p>
                    <p className="text-[15px] font-bold text-slate-900 truncate leading-snug">{job.customerName}</p>
                  </div>
                  <button onClick={() => setVoiceStatusJob(null)} className="shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {/* Body */}
                <div className="px-4 py-3 space-y-2.5">
                  {/* Team */}
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">Team</span>
                    <span className="text-sm font-semibold text-slate-800">{job.teamName}</span>
                  </div>
                  {/* Status badge */}
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">Status</span>
                    {statusMeta ? (
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${statusMeta.color}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} />
                        {statusMeta.label}
                      </span>
                    ) : (
                      <span className="text-sm text-slate-400 italic">No update yet</span>
                    )}
                  </div>
                  {/* Delay if running late */}
                  {job.jobStatus === "running_late" && job.delayMinutes && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">Delay</span>
                      <span className="text-sm font-semibold text-red-600">{job.delayMinutes} min late</span>
                    </div>
                  )}
                  {/* ETA or scheduled time */}
                  {(etaTime || scheduledTime) && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">{etaTime ? "ETA" : "Scheduled"}</span>
                      <span className="text-sm font-semibold text-slate-800">{etaTime ?? scheduledTime}</span>
                    </div>
                  )}
                  {/* Address */}
                  {job.jobAddress && (
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide shrink-0 mt-0.5">Address</span>
                      <span className="text-xs text-slate-600 text-right leading-snug">{job.jobAddress}</span>
                    </div>
                  )}
                  {/* Last update */}
                  <p className="text-[11px] text-slate-400 pt-1 border-t border-slate-100">Last updated {updatedAgo}</p>
                </div>
              </div>
            );
          })()}

          {/* ── Voice Command Confirmation Card ─────────────────────────────── */}
          {voiceConfirm && voiceCardMinimized && (
            /* Minimized pill — fixed bottom-right, floats above chat */
            <div
              className="fixed bottom-6 right-6 z-50 rounded-2xl border border-slate-200 bg-white shadow-xl px-4 py-3 flex items-center gap-3 cursor-pointer hover:bg-slate-50 transition w-72"
              style={{boxShadow: "0 8px 32px rgba(0,0,0,0.15)"}}
              onClick={() => setVoiceCardMinimized(false)}
            >
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shrink-0">
                <span className="text-white font-bold text-sm">{(voiceConfirm.selected?.name ?? "?")[0].toUpperCase()}</span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">{voiceConfirmAction === "call" ? "AI Call" : voiceConfirmAction === "remind" ? "Set Reminder" : "Send Text"}</p>
                <p className="text-sm font-semibold text-slate-800 truncate">
                  {voiceConfirmAction === "call" && voiceCallStatus !== "idle"
                    ? (voiceCallStatus === "firing" ? "Placing call…" :
                       voiceCallStatus === "queued" ? "Call queued…" :
                       voiceCallStatus === "ringing" ? `📞 Ringing… ${voiceConfirm.selected?.name ?? ""}` :
                       voiceCallStatus === "in_progress" ? `🟢 In progress — ${voiceConfirm.selected?.name ?? ""}` :
                       voiceCallStatus === "completed" ? `✅ Done — ${voiceConfirm.selected?.name ?? ""}` :
                       voiceCallStatus === "voicemail" ? `📩 Voicemail — ${voiceConfirm.selected?.name ?? ""}` :
                       voiceCallStatus === "no_answer" ? `🔇 No answer — ${voiceConfirm.selected?.name ?? ""}` :
                       `❌ Failed — ${voiceConfirm.selected?.name ?? ""}`)
                    : (voiceConfirm.selected?.name ?? "Select contact")}
                </p>
              </div>
              {(voiceCallStatus === "firing" || voiceCallStatus === "queued" || voiceCallStatus === "ringing" || voiceCallStatus === "in_progress") && (
                <Loader2 className="h-4 w-4 animate-spin text-violet-500 shrink-0" />
              )}
              <button
                onClick={(e) => { e.stopPropagation(); if (voiceCallPollRef.current) clearInterval(voiceCallPollRef.current); setVoiceConfirm(null); setVoiceNeedsSearch(false); setVoiceSearchQuery(""); setVoiceTone("friendly"); setVoiceBubbleEditing(false); setVoiceCallStatus("idle"); setVoiceCallVapiId(null); setVoiceCallSummary(null); setVoiceCallTranscript(null); setVoiceCallRecordingUrl(null); setVoiceCardMinimized(false); }}
                className="shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {voiceConfirm && !voiceCardMinimized && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40" onClick={() => setVoiceCardMinimized(true)}>
            <div className="mb-2 mx-auto w-full max-w-md rounded-3xl border border-slate-200 bg-white shadow-2xl overflow-hidden min-h-[400px] max-h-[80vh] flex flex-col overflow-y-auto" style={{boxShadow: "0 8px 40px rgba(0,0,0,0.13)"}} onClick={e => e.stopPropagation()}>
              {/* Header — contact identity */}
              <div className="flex items-start gap-4 px-5 pt-5 pb-4">
                {/* Avatar */}
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shrink-0 shadow-md mt-0.5">
                  <span className="text-white font-bold text-lg">{(voiceConfirm.selected?.name ?? "?")[0].toUpperCase()}</span>
                </div>

                {/* Identity block */}
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-[0.12em] mb-0.5">{voiceConfirmAction === "call" ? "AI Call" : "Send Text"}</p>
                  {voiceConfirm.selected ? (
                    <p className="text-[17px] font-bold text-slate-900 truncate leading-snug">{voiceConfirm.selected.name}</p>
                  ) : (
                    <p className="text-sm text-slate-400 italic">Select a contact below</p>
                  )}

                  {/* Last service pill */}
                  {voiceConfirm.selected && (voiceConfirm.selected as any).lastJobTime && (() => {
                    try {
                      const dt = new Date((voiceConfirm.selected as any).lastJobTime);
                      const day = dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/New_York" });
                      const time = dt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
                      return (
                        <div className="flex items-center gap-1.5 mt-2">
                          <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">Last service</span>
                          <span className="inline-flex items-center gap-1 bg-violet-50 border border-violet-200 text-violet-600 text-[11px] font-semibold px-2.5 py-0.5 rounded-full">
                            <span className="w-1.5 h-1.5 rounded-full bg-violet-400 shrink-0" />
                            {day} · {time}
                          </span>
                        </div>
                      );
                    } catch { return null; }
                  })()}
                </div>

                {/* Minimize + Close buttons */}
                <div className="flex items-center gap-1 -mt-0.5">
                  <button
                    onClick={() => setVoiceCardMinimized(true)}
                    className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                    title="Minimize"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>
                  </button>
                  <button
                    onClick={() => { if (voiceCallPollRef.current) clearInterval(voiceCallPollRef.current); setVoiceConfirm(null); setVoiceNeedsSearch(false); setVoiceSearchQuery(""); setVoiceTone("friendly"); setVoiceBubbleEditing(false); setVoiceCallStatus("idle"); setVoiceCallVapiId(null); setVoiceCallSummary(null); setVoiceCallTranscript(null); setVoiceCallRecordingUrl(null); setVoiceCardMinimized(false); }}
                    className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                    title="Close"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Search bar — hidden for remind action, always visible for text/call */}
              {voiceConfirmAction !== "remind" && <div className="px-5 pb-3">
                <input
                  type="text"
                  placeholder="Search or correct contact name..."
                  value={voiceSearchQuery}
                  onChange={e => setVoiceSearchQuery(e.target.value)}
                  className="w-full text-sm text-slate-800 bg-slate-50 border border-slate-200 rounded-2xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-violet-300 focus:border-violet-400"
                />
                {voiceSearchQuery.trim().length >= 2 && (
                  <div className="mt-2 flex flex-col gap-1">
                    {voiceSearchResults.length === 0 && (
                      <p className="text-xs text-slate-400 py-1 px-1">No contacts found</p>
                    )}
                    {voiceSearchResults.map(m => (
                      <button
                        key={m.sessionId}
                        onClick={() => {
                          setVoiceNeedsSearch(false);
                          setVoiceSearchQuery("");
                          setVoiceConfirm(prev => prev ? { ...prev, selected: m, matches: [m] } : null);
                        }}
                        className="flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-slate-50 hover:bg-violet-50 border border-transparent hover:border-violet-200 transition text-left"
                      >
                        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-violet-400 to-indigo-500 flex items-center justify-center shrink-0">
                          <span className="text-white font-bold text-xs">{m.name[0].toUpperCase()}</span>
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">{m.name}</p>
                          <p className="text-xs text-slate-400 truncate">{m.phone}</p>
                          {(m as any).lastJobTime && (
                            <p className="text-[10px] text-violet-500 font-semibold truncate">
                              {(() => { try { const dt = new Date((m as any).lastJobTime); return dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/New_York" }) + " · " + dt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" }); } catch { return ""; } })()}
                            </p>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>}

              {/* Contact picker — only shown when multiple matches AND none selected yet */}
              {voiceConfirmAction !== "remind" && !voiceNeedsSearch && voiceConfirm.matches.length > 1 && !voiceConfirm.selected && (
                <div className="px-5 pb-3">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide mb-2">Who did you mean?</p>
                  <div className="flex flex-col gap-1">
                    {voiceConfirm.matches.map(m => (
                      <button
                        key={m.sessionId}
                        onClick={() => setVoiceConfirm(prev => prev ? { ...prev, selected: m } : null)}
                        className={cn(
                          "flex items-center gap-3 px-4 py-2.5 rounded-2xl border transition text-left",
                          voiceConfirm.selected?.sessionId === m.sessionId
                            ? "bg-violet-50 border-violet-300"
                            : "bg-slate-50 border-transparent hover:border-violet-200 hover:bg-violet-50"
                        )}
                      >
                        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-violet-400 to-indigo-500 flex items-center justify-center shrink-0">
                          <span className="text-white font-bold text-xs">{m.name[0].toUpperCase()}</span>
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">{m.name}</p>
                          <p className="text-xs text-slate-400 truncate">{m.phone}</p>
                        </div>
                        {voiceConfirm.selected?.sessionId === m.sessionId && (
                          <CheckCircle2 className="h-4 w-4 text-violet-600 ml-auto shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* iMessage-style tap-to-edit bubble */}
              {voiceConfirmAction !== "remind" && !voiceNeedsSearch && (
                <div className="px-5 pb-5">
                  <div className="flex justify-end min-h-[360px] items-start pt-1">
                    {voiceBubbleEditing ? (
                      <textarea
                        autoFocus
                        value={voiceConfirmMsg}
                        onChange={e => setVoiceConfirmMsg(e.target.value)}
                        onBlur={() => setVoiceBubbleEditing(false)}
                        rows={14}
                        className="w-full text-[15px] leading-relaxed bg-[#007AFF] text-white rounded-[20px] rounded-br-[6px] px-5 py-4 resize-none focus:outline-none shadow-sm placeholder:text-blue-200 caret-white"
                        style={{colorScheme: "dark"}}
                      />
                    ) : (
                      <button
                        onClick={() => setVoiceBubbleEditing(true)}
                        className="w-full bg-[#007AFF] rounded-[20px] rounded-br-[6px] px-5 py-4 shadow-sm text-left group relative"
                        title="Tap to edit"
                      >
                        <p className="text-white text-[15px] leading-relaxed whitespace-pre-wrap">{voiceConfirmMsg || "\u2026"}</p>
                        <span className="absolute -top-5 right-0 text-[10px] text-slate-400 opacity-0 group-hover:opacity-100 transition">Tap to edit</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Reminder details — only for remind action */}
              {voiceConfirmAction === "remind" && (
                <div className="px-5 pb-3">
                  <div className="rounded-2xl bg-violet-50 border border-violet-200 px-4 py-4">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-lg">⏰</span>
                      <p className="text-xs font-bold text-violet-700 uppercase tracking-wide">Reminder</p>
                    </div>
                    <p className="text-sm text-slate-700 font-medium mb-3">{voiceConfirmMsg || "Reminder"}</p>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-500">Fire in:</span>
                      <input
                        type="text"
                        value={voiceRemindTime}
                        onChange={e => setVoiceRemindTime(e.target.value)}
                        className="flex-1 text-sm font-semibold text-violet-700 bg-white border border-violet-200 rounded-xl px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-violet-300"
                        placeholder="e.g. 30 minutes, 1 hour, 3pm"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Tone rewrite buttons — only for text action */}
              {!voiceNeedsSearch && voiceConfirmAction === "text" && (
                <div className="px-5 pb-3">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide mb-2">Rewrite tone</p>
                  <div className="flex gap-2">
                    {(["friendly", "professional", "casual"] as const).map(tone => (
                      <button
                        key={tone}
                        disabled={voiceRewriting}
                        onClick={async () => {
                          if (!voiceConfirmMsg.trim() || voiceRewriting) return;
                          setVoiceTone(tone);
                          setVoiceRewriting(true);
                          try {
                            const result = await rewriteVoiceMsg.mutateAsync({
                              rawMessage: voiceConfirmMsg,
                              customerName: voiceConfirm.selected?.name ?? "Customer",
                              tone,
                            });
                            setVoiceConfirmMsg(result.message);
                          } catch {
                            toast.error("Rewrite failed");
                          } finally {
                            setVoiceRewriting(false);
                          }
                        }}
                        className={cn(
                          "flex-1 rounded-xl py-2 text-xs font-semibold transition border",
                          voiceTone === tone && !voiceRewriting
                            ? "bg-slate-900 text-white border-slate-900"
                            : "bg-white text-slate-600 border-slate-200 hover:border-slate-400 hover:text-slate-900"
                        )}
                      >
                        {voiceRewriting && voiceTone === tone ? (
                          <span className="flex items-center justify-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Rewriting…</span>
                        ) : (
                          tone === "friendly" ? "😊 Friendly" : tone === "professional" ? "👔 Professional" : "💬 Casual"
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Live call status — only for call action */}
              {voiceConfirmAction === "call" && voiceCallStatus !== "idle" && (
                <div className="px-5 pb-3">
                  <div className={cn(
                    "rounded-2xl px-4 py-3 text-sm font-semibold flex items-center gap-2",
                    voiceCallStatus === "firing" || voiceCallStatus === "queued" ? "bg-amber-50 text-amber-700 border border-amber-200" :
                    voiceCallStatus === "ringing" ? "bg-blue-50 text-blue-700 border border-blue-200" :
                    voiceCallStatus === "in_progress" ? "bg-green-50 text-green-700 border border-green-200" :
                    voiceCallStatus === "completed" ? "bg-slate-50 text-slate-700 border border-slate-200" :
                    voiceCallStatus === "voicemail" ? "bg-purple-50 text-purple-700 border border-purple-200" :
                    "bg-red-50 text-red-700 border border-red-200"
                  )}>
                    {(voiceCallStatus === "firing" || voiceCallStatus === "queued" || voiceCallStatus === "ringing" || voiceCallStatus === "in_progress") && (
                      <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                    )}
                    <span>
                      {voiceCallStatus === "firing" ? "Placing call…" :
                       voiceCallStatus === "queued" ? "Call queued…" :
                       voiceCallStatus === "ringing" ? "📞 Ringing…" :
                       voiceCallStatus === "in_progress" ? "🟢 In progress" :
                       voiceCallStatus === "completed" ? "✅ Call completed" :
                       voiceCallStatus === "voicemail" ? "📩 Voicemail left" :
                       voiceCallStatus === "no_answer" ? "🔇 No answer" :
                       "❌ Call failed"}
                    </span>
                  </div>
                  {voiceCallSummary && (
                    <p className="mt-2 text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2 border border-slate-100">{voiceCallSummary}</p>
                  )}
                  {voiceCallTranscript && (
                    <div className="mt-2">
                      <button
                        onClick={() => setVoiceCallShowTranscript(v => !v)}
                        className="text-[11px] text-violet-600 font-semibold hover:underline"
                      >
                        {voiceCallShowTranscript ? "Hide transcript" : "Show transcript"}
                      </button>
                      {voiceCallShowTranscript && (
                        <pre className="mt-1 text-[11px] text-slate-600 whitespace-pre-wrap bg-slate-50 rounded-xl px-3 py-2 border border-slate-100 max-h-32 overflow-y-auto">{voiceCallTranscript}</pre>
                      )}
                    </div>
                  )}
                  {voiceCallRecordingUrl && (
                    <audio controls src={proxyRecordingUrl(voiceCallRecordingUrl)!} className="w-full mt-2 h-8" />
                  )}
                </div>
              )}

              {/* Divider */}
              <div className="h-px bg-slate-100 mx-5" />

              {/* Action buttons */}
              <div className="flex items-center gap-2 px-5 py-4 mt-auto">
                <button
                  onClick={() => {
                    if (voiceCallPollRef.current) clearInterval(voiceCallPollRef.current);
                    setVoiceConfirm(null); setVoiceNeedsSearch(false); setVoiceSearchQuery("");
                    setVoiceTone("friendly"); setVoiceBubbleEditing(false);
                    setVoiceCallStatus("idle"); setVoiceCallVapiId(null);
                    setVoiceCallSummary(null); setVoiceCallTranscript(null); setVoiceCallRecordingUrl(null);
                  }}
                  className="flex-1 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition"
                >
                  {voiceConfirmAction === "call" && (voiceCallStatus === "completed" || voiceCallStatus === "voicemail" || voiceCallStatus === "no_answer") ? "Done" : "Cancel"}
                </button>

                {/* TEXT action send button */}
                {voiceConfirmAction === "text" && (
                  <button
                    disabled={!voiceConfirm.selected || !voiceConfirmMsg.trim() || voiceSending}
                    onClick={async () => {
                      if (!voiceConfirm.selected || !voiceConfirmMsg.trim()) return;
                      setVoiceSending(true);
                      try {
                        // sessionId=0 means we only have a phone number (e.g. from call summary card)
                        // use startCsConversation which handles session lookup/creation by phone
                        if (voiceConfirm.selected.sessionId === 0) {
                          await sendClientSmsMutation.mutateAsync({
                            phone: voiceConfirm.selected.phone,
                            firstMessage: voiceConfirmMsg.trim(),
                          });
                        } else {
                          await sendVoiceText.mutateAsync({
                            sessionId: voiceConfirm.selected.sessionId,
                            message: voiceConfirmMsg.trim(),
                            fromNumberId: "PN0wVLcpCq",
                            isVoiceCommand: true,
                          });
                        }
                        toast.success(`Texted ${voiceConfirm.selected.name} ✓`);
                        // Mark the originating call card as acted (text) — only after SMS actually sent
                        if (voiceConfirm.callCardMsgId) {
                          markCallCardActedMutation.mutate({ msgId: voiceConfirm.callCardMsgId, action: "text", actedBy: currentUser?.name ?? "Agent" });
                        }
                        setVoiceConfirm(null);
                        setVoiceConfirmMsg("");
                        setVoiceNeedsSearch(false);
                        setVoiceSearchQuery("");
                        setVoiceTone("friendly");
                        setVoiceBubbleEditing(false);
                      } catch {
                        toast.error("Failed to send — please try again");
                      } finally {
                        setVoiceSending(false);
                      }
                    }}
                    className="flex-1 rounded-2xl bg-[#007AFF] text-white px-4 py-3 text-sm font-semibold hover:bg-blue-600 disabled:opacity-40 transition flex items-center justify-center gap-2"
                  >
                    {voiceSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    {voiceSending ? "Sending…" : "Send"}
                  </button>
                )}

                {/* REMIND action button */}
                {voiceConfirmAction === "remind" && (
                  <button
                    disabled={!voiceRemindTime.trim() || voiceSending}
                    onClick={async () => {
                      if (!voiceRemindTime.trim()) return;
                      setVoiceSending(true);
                      try {
                        // Parse the time expression into a UTC epoch ms timestamp
                        const timeStr = voiceRemindTime.trim().toLowerCase();
                        let triggerAt: number;
                        const now = Date.now();
                        const minMatch = timeStr.match(/(\d+)\s*min/);
                        const hrMatch = timeStr.match(/(\d+)\s*h/);
                        const clockMatch = timeStr.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
                        if (minMatch) {
                          triggerAt = now + parseInt(minMatch[1]) * 60_000;
                        } else if (hrMatch) {
                          triggerAt = now + parseInt(hrMatch[1]) * 3_600_000;
                        } else if (clockMatch) {
                          const d = new Date();
                          let h = parseInt(clockMatch[1]);
                          const m = clockMatch[2] ? parseInt(clockMatch[2]) : 0;
                          const ampm = clockMatch[3];
                          if (ampm === "pm" && h < 12) h += 12;
                          if (ampm === "am" && h === 12) h = 0;
                          d.setHours(h, m, 0, 0);
                          if (d.getTime() <= now) d.setDate(d.getDate() + 1); // next occurrence
                          triggerAt = d.getTime();
                        } else {
                          triggerAt = now + 30 * 60_000; // fallback 30 min
                        }
                        await setReminderMutation.mutateAsync({
                          channel: "command",
                          body: voiceConfirmMsg.trim() || "Voice reminder",
                          authorName: callerName,
                          triggerAt,
                        });
                        toast.success(`⏰ Reminder set for ${voiceRemindTime}`);
                        setVoiceConfirm(null);
                        setVoiceConfirmMsg("");
                        setVoiceRemindTime("");
                      } catch {
                        toast.error("Failed to set reminder");
                      } finally {
                        setVoiceSending(false);
                      }
                    }}
                    className="flex-1 rounded-2xl bg-violet-600 text-white px-4 py-3 text-sm font-semibold hover:bg-violet-700 disabled:opacity-40 transition flex items-center justify-center gap-2"
                  >
                    {voiceSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <span>⏰</span>}
                    {voiceSending ? "Setting…" : "Set Reminder"}
                  </button>
                )}

                {/* CALL action button */}
                {voiceConfirmAction === "call" && voiceCallStatus === "idle" && (
                  <button
                    disabled={!voiceConfirm.selected || !voiceConfirmMsg.trim()}
                    onClick={() => {
                      if (!voiceConfirm.selected) return;
                      voiceCallContactNameRef.current = voiceConfirm.selected.name;
                      voiceCallContactPhoneRef.current = voiceConfirm.selected.phone;
                      voiceCallScriptRef.current = voiceConfirmMsg.trim();
                      setVoiceCallStatus("firing");
                      // Mark the originating call card as acted (call) — only after call fires
                      if (voiceConfirm.callCardMsgId) {
                        markCallCardActedMutation.mutate({ msgId: voiceConfirm.callCardMsgId, action: "call", actedBy: currentUser?.name ?? "Agent" });
                      }
                      voiceStartCallMutation.mutate({
                        cleanerJobId: 1,
                        jobDate: "",
                        personName: voiceConfirm.selected.name,
                        phone: voiceConfirm.selected.phone,
                        scenario: voiceConfirmScenario ?? voiceConfirmMsg.slice(0, 80),
                        script: voiceConfirmMsg.trim(),
                        audience: "customer",
                      });
                    }}
                    className="flex-1 rounded-2xl bg-green-600 text-white px-4 py-3 text-sm font-semibold hover:bg-green-700 disabled:opacity-40 transition flex items-center justify-center gap-2"
                  >
                    📞 Call {voiceConfirm.selected?.name?.split(" ")[0] ?? ""}
                  </button>
                )}
              </div>
            </div>
            </div>
          )}

          {/* ── @madison inline name picker — shown while typing before submit ── */}
          {!madisonChatLoading && !madisonDisambigCard && madisonInlineQuery && madisonInlineMatches.length > 0 && (
            <div className="mb-2 rounded-xl overflow-hidden" style={{background:"linear-gradient(135deg,#fffdf9,#f7f0ff)",border:"1px solid #c4b5fd",boxShadow:"0 4px 16px rgba(116,71,245,0.12)"}}>
              <div className="px-3 py-2" style={{borderBottom:"1px solid #e5d9ea"}}>
                <p className="text-xs font-semibold" style={{color:"#7447f5"}}>{madisonInlineMatches.length} {madisonInlineMatches.length === 1 ? "person" : "people"} found — who did you mean?</p>
              </div>
              <div className="flex flex-col">
                {madisonInlineMatches.map((m) => (
                  <button
                    key={m.phone}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      // Replace the name fragment in the composer with the resolved name
                      const trimmed = composer.trim();
                      const replaced = trimmed.replace(
                        /^(@madison\s+(?:text|call|email|send\s+payment\s+(?:link\s+)?to|send\s+payment\s+to|pay(?:ment)?\s+link\s+to|remind|notify|tell|ask)\s+).+/i,
                        (_, prefix) => prefix + m.name + " "
                      );
                      setComposer(replaced);
                      setMadisonInlineLockedName(m.name);
                      setMadisonInlineLockedPhone(m.phone);
                      setMadisonInlineQuery(null);
                      setTimeout(() => composerRef.current?.focus(), 0);
                    }}
                    className="flex items-center gap-2.5 px-3 py-2.5 transition-all text-left last:border-0 hover:bg-purple-50" style={{borderBottom:"1px solid #f0e8fa"}}
                  >
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center text-[10px] font-bold shrink-0" style={{background:"rgba(116,71,245,0.12)",color:"#7447f5"}}>
                      {m.name.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold truncate" style={{color:"#202431"}}>{m.name}</p>
                      <p className="text-[11px] truncate" style={{color:"#8a8a9a"}}>{m.subtitle}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* ── @madison pending card ── */}
          {madisonChatLoading && (
            <div className="mb-2 mx-1 flex items-center gap-2 px-3 py-2.5 rounded-2xl" style={{ background: "#f5f3ff", border: "1px solid #ddd7ff" }}>
              <Loader2 className="w-4 h-4 animate-spin" style={{ color: "#7447f5" }} />
              <span style={{ fontSize: 13, color: "#7447f5", fontWeight: 600 }}>Madison is thinking…</span>
            </div>
          )}
          {madisonDisambigCard && (
            <MadisonCommandDisambigCard
              card={madisonDisambigCard}
              onDismiss={() => setMadisonDisambigCard(null)}
              onPick={(phone, name) => {
                setMadisonDisambigCard(null);
                setMadisonChatLoading(true);
                // Determine command type
                // Exact copy of AiConcierge handlePickClient (lines 3457-3477)
                const disambigHint = madisonDisambigCard?.messageHint ?? null;
                const isPaymentCmd = disambigHint === "__payment_link__";
                const isCallCmd = (disambigHint ?? "").startsWith("__call_client__");
                const isEmailCmd = (disambigHint ?? "").startsWith("__email_client__");
                const callQuestionHint = isCallCmd ? (disambigHint ?? "").replace("__call_client__:", "") || null : null;
                const emailMessageHint = isEmailCmd ? (disambigHint ?? "").replace("__email_client__:", "") || null : null;
                madisonChatMutation.mutate(
                  {
                    message: isPaymentCmd ? `Send payment link to ${name}` : isCallCmd ? `Call ${name}` : isEmailCmd ? `Email ${name}` : originalMadisonMessageRef.current,
                    resolvedClientPhone: phone,
                    resolvedClientMessageHint: (isPaymentCmd || isCallCmd || isEmailCmd) ? null : disambigHint,
                    resolvedPaymentLink: isPaymentCmd,
                    resolvedClientName: (isPaymentCmd || isCallCmd || isEmailCmd) ? name : undefined,
                    resolvedCallClient: isCallCmd,
                    resolvedCallPersonName: isCallCmd ? name : undefined,
                    resolvedCallQuestionHint: callQuestionHint,
                    resolvedEmailClient: isEmailCmd,
                    resolvedEmailMessageHint: emailMessageHint,
                  },
                  {
                    onSuccess: (result) => {
                      setMadisonChatLoading(false);
                      if (result.type === "payment_link_confirm") {
                        setMadisonPendingCard(result as MadisonPaymentConfirm);
                      } else if (result.type === "bulk_sms_confirm") {
                        setMadisonSmsPendingCard(result as MadisonSmsConfirm);
                      } else if (result.type === "call_client_confirm") {
                        setMadisonCallConfirmCard(result as MadisonCallConfirm);
                      } else if (result.type === "email_confirm") {
                        setMadisonEmailConfirmCard(result as MadisonEmailConfirm);
                      } else if (result.type === "generate_invoice") {
                        setMadisonInvoiceCard(result as MadisonInvoiceCard);
                      } else if (result.type === "client_disambiguation") {
                        setMadisonDisambigCard(result as MadisonDisambigCard);
                      } else {
                        toast.info(`Madison: ${(result as any).answer ?? (result as any).message ?? "Done."}`);
                      }
                    },
                    onError: (err) => {
                      setMadisonChatLoading(false);
                      toast.error(`Madison error: ${err.message}`);
                    },
                  }
                );
              }}
            />
          )}
          {madisonPendingCard && (
            <MadisonCommandPaymentCard
              card={madisonPendingCard}
              onDismiss={() => setMadisonPendingCard(null)}
            />
          )}
          {madisonSmsPendingCard && (
            madisonSmsPendingCard.recipients.length > 1 ? (
              <BulkSmsConfirmCard
                card={{
                  targetDescription: madisonSmsPendingCard.targetDescription,
                  recipients: madisonSmsPendingCard.recipients as any,
                  draftMessage: madisonSmsPendingCard.draftMessage,
                  command: madisonSmsPendingCard.command,
                }}
                onSent={() => setMadisonSmsPendingCard(null)}
                onDismiss={() => setMadisonSmsPendingCard(null)}
              />
            ) : (
              <MadisonCommandSmsCard
                card={madisonSmsPendingCard}
                onDismiss={() => setMadisonSmsPendingCard(null)}
              />
            )
          )}
          {madisonCallConfirmCard && !madisonCallPendingCard && (
            <MadisonCallConfirmCard
              card={madisonCallConfirmCard}
              onDismiss={() => setMadisonCallConfirmCard(null)}
              onFired={(pending) => {
                setMadisonCallConfirmCard(null);
                setMadisonCallPendingCard(pending);
              }}
            />
          )}
          {madisonEmailConfirmCard && (
            <MadisonCommandEmailCard
              card={madisonEmailConfirmCard}
              onDismiss={() => setMadisonEmailConfirmCard(null)}
            />
          )}
          {madisonInvoiceCard && (
            <MadisonCommandInvoiceCard
              card={madisonInvoiceCard}
              onDismiss={() => setMadisonInvoiceCard(null)}
            />
          )}
          {madisonQueryResultCard && (
            <MadisonCommandQueryResultCard
              card={madisonQueryResultCard}
              onDismiss={() => setMadisonQueryResultCard(null)}
            />
          )}
          {madisonCardStatusCard && (
            <MadisonCardStatusCard
              card={madisonCardStatusCard}
              onDismiss={() => setMadisonCardStatusCard(null)}
            />
          )}
          {madisonTeamRatingsCard && (
            <MadisonTeamRatingsCard
              card={madisonTeamRatingsCard}
              onDismiss={() => setMadisonTeamRatingsCard(null)}
            />
          )}
          {madisonNoEtaCard && (
            <MadisonNoEtaCard
              card={madisonNoEtaCard}
              onDismiss={() => setMadisonNoEtaCard(null)}
            />
          )}
          {madisonJobStatusCard && (
            <MadisonJobStatusCard
              card={madisonJobStatusCard}
              onDismiss={() => setMadisonJobStatusCard(null)}
            />
          )}
          {madisonUnansweredSmsCard && (
            <MadisonUnansweredSmsCard
              card={madisonUnansweredSmsCard}
              onDismiss={() => setMadisonUnansweredSmsCard(null)}
            />
          )}
          {madisonCallPendingCard && (
            <MadisonCallPendingCard
              pending={madisonCallPendingCard}
              onDone={(result) => {
                // Post the persistent result card to the feed (fire-and-forget)
                void utils.client.opsChat.postCallResult.mutate({
                  recipientName: madisonCallPendingCard.recipientName,
                  recipientPhone: madisonCallPendingCard.recipientPhone,
                  summary: result.summary ?? undefined,
                  transcript: result.transcript ?? undefined,
                  recordingUrl: result.recordingUrl ?? undefined,
                  durationSeconds: result.durationSeconds ?? undefined,
                }).catch(() => { /* non-critical */ });
                // Auto-dismiss pending card after 4s
                setTimeout(() => setMadisonCallPendingCard(null), 4000);
              }}
            />
          )}
          {/* Composer box with drag-drop */}
          <div className="relative">

          {/* @mention autocomplete dropdown */}
          {mentionQuery !== null && mentionSuggestions.length > 0 && (
            <div className="absolute bottom-full mb-1 left-0 z-50 w-56 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
              {mentionSuggestions.map((name, idx) => (
                <button
                  key={name}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    const before = composer.slice(0, mentionStart);
                    const after = composer.slice(composerRef.current?.selectionStart ?? composer.length);
                    const next = before + "@" + name + " " + after;
                    setComposer(next);
                    setMentionQuery(null);
                    requestAnimationFrame(() => {
                      const pos = (before + "@" + name + " ").length;
                      composerRef.current?.focus();
                      composerRef.current?.setSelectionRange(pos, pos);
                    });
                  }}
                  className={cn(
                    "w-full flex items-center gap-2.5 px-3 py-2 text-sm text-left transition-colors",
                    idx === mentionIndex ? "bg-slate-100 text-slate-900" : "text-slate-700 hover:bg-slate-50"
                  )}
                >
                  {senderPhotoMap[name] ? (
                    <img src={senderPhotoMap[name]!} alt={name} className="w-6 h-6 rounded-full object-cover shrink-0" />
                  ) : (
                    <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0" style={{ background: `hsl(${(name.charCodeAt(0) * 37) % 360}, 55%, 52%)` }}>
                      {name[0].toUpperCase()}
                    </div>
                  )}
                  <span className="font-medium truncate">{name}</span>
                </button>
              ))}
            </div>
          )}
          {/* @mention autocomplete dropdown — customers + cleaners combined */}
          {customerMentionQuery !== null && (customerSuggestions.length > 0 || cleanerSuggestions.length > 0) && (
            <div className="absolute bottom-full mb-1 left-0 z-50 w-72 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden max-h-80 overflow-y-auto">
              {customerSuggestions.length > 0 && (
                <>
                  <div className="px-3 py-1.5 border-b border-slate-100 bg-slate-50 sticky top-0">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Customers</p>
                  </div>
                  {customerSuggestions.map((c) => {
                    const initials = c.name.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                    const hue = Math.abs(c.phone.split("").reduce((a: number, ch: string) => a + ch.charCodeAt(0), 0)) % 360;
                    return (
                      <button
                        key={c.phone}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          // Enter SMS mode instead of inserting a token
                          setSmsTarget({ name: c.name, phone: c.phone, teamName: c.teamName ?? null, lastJobDate: c.lastJobDate ?? null });
                          setCustomerMentionQuery(null);
                          // Clear the @ trigger from the composer
                          const before = composer.slice(0, mentionStart);
                          setComposer(before);
                          requestAnimationFrame(() => smsDraftRef.current?.focus());
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-left hover:bg-slate-50 transition-colors"
                      >
                        <div className="w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0" style={{ background: `hsl(${hue}, 55%, 52%)` }}>
                          {initials}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold text-slate-900 truncate">{c.name}</p>
                          <p className="text-[11px] text-slate-400 truncate">{c.frequency ?? "Customer"}{c.city ? ` · ${c.city}` : ""}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-bold text-emerald-600">${c.ltv >= 1000 ? `${(c.ltv / 1000).toFixed(1)}k` : c.ltv}</p>
                          <p className="text-[10px] text-slate-400">{c.totalCleans} cleans</p>
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
              {cleanerSuggestions.length > 0 && (
                <>
                  <div className="px-3 py-1.5 border-b border-slate-100 bg-slate-50 sticky top-0">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Cleaners / Teams</p>
                  </div>
                  {cleanerSuggestions.map((c) => {
                    const initials = c.name.split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
                    const hue = Math.abs(c.phone.split("").reduce((a: number, ch: string) => a + ch.charCodeAt(0), 0)) % 360;
                    return (
                      <button
                        key={c.phone}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          // Enter SMS mode for team/cleaner — same treatment as @customer
                          const before = composer.slice(0, mentionStart);
                          const after = composer.slice(composerRef.current?.selectionStart ?? composer.length);
                          setComposer((before + after).trim());
                          setCustomerMentionQuery(null);
                          setSmsTeamTarget({ name: c.name, phone: c.phone });
                          requestAnimationFrame(() => smsTeamDraftRef.current?.focus());
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-left hover:bg-slate-50 transition-colors"
                      >
                        <div className="w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0" style={{ background: `hsl(${hue}, 55%, 52%)` }}>
                          {initials}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold text-slate-900 truncate">{c.name}</p>
                          <p className="text-[11px] text-slate-400">Cleaner</p>
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          )}
          {/* WhatsApp single-row composer: [+] [textarea] [emoji] */}
          <div
            className={cn(
              "transition flex items-center gap-2",
              isDragging ? "ring-2 ring-slate-900/10" : ""
            )}
            style={{ margin: "0 16px 16px", padding: "10px 12px", border: isDragging ? "1px solid #b0b8cc" : "1px solid #e3e6ef", borderRadius: 18, background: isDragging ? "#f0f2f7" : "#fff", gap: 10 }}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => { e.preventDefault(); setIsDragging(false); if (e.dataTransfer.files) stageFiles(e.dataTransfer.files); }}
          >
              {/* + button opens action menu */}
              <Popover open={plusOpen} onOpenChange={setPlusOpen}>
                <PopoverTrigger asChild>
                  <button
                    style={{ width: 42, height: 42, borderRadius: "50%", border: "1px solid #e0e4ef", background: plusOpen ? "#111827" : "#fff", color: plusOpen ? "#fff" : "#6e7890", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, lineHeight: 1, flexShrink: 0, cursor: "pointer", transition: "background .15s" }}
                  >
                    ＋
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-52 p-1.5" align="start" side="top">
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide px-2 py-1">Actions</p>
                  <button onClick={() => { setBroadcastOpen(true); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <Radio className="h-4 w-4 text-slate-500" /> Broadcast
                  </button>
                  <button onClick={() => { setReminderOpen(true); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <Bell className="h-4 w-4 text-slate-500" /> Reminder
                  </button>
                  <button onClick={() => { setPinOpen(true); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <Pin className="h-4 w-4 text-slate-500" /> Pin
                  </button>
                  <button onClick={() => { setFollowUpsOpen(true); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <ClipboardList className="h-4 w-4 text-slate-500" /> Follow-ups
                  </button>
                  <button onClick={() => { setFaqOpen(true); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <BookOpen className="h-4 w-4 text-slate-500" /> FAQ
                  </button>
                  <button onClick={() => { fileInputRef.current?.click(); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <span className="text-base leading-none">📷</span> Photo
                  </button>
                  {isRecording ? (
                    <button onClick={() => { stopRecording(); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-red-50 transition flex items-center gap-2.5 text-sm text-red-600">
                      <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                      {recordingSeconds}s — Stop
                    </button>
                  ) : isTranscribing ? (
                    <button disabled className="w-full text-left px-3 py-2 rounded-lg flex items-center gap-2.5 text-sm text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin" /> Transcribing…
                    </button>
                  ) : (
                    <button onClick={() => { startRecording(); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                      <span className="text-base leading-none">🎤</span> Voice
                    </button>
                  )}
                  <button onClick={() => { setObjectionOpen(true); setPlusOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                    <span className="text-base leading-none">🛡️</span> Objections
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  {awayStatus ? (
                    <button
                      onClick={() => {
                        if (imBackFiredRef.current) return;
                        imBackFiredRef.current = true;
                        onSendMessage(`✅ ${callerName} — I'm Back`, undefined, undefined, "away_status:back");
                        onSetAwayStatus?.(null);
                        setPlusOpen(false);
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-emerald-50 transition flex items-center gap-2.5 text-sm text-emerald-700 font-semibold"
                    >
                      <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" /> I'm Back
                    </button>
                  ) : (
                    <Popover open={awayOpen} onOpenChange={setAwayOpen}>
                      <PopoverTrigger asChild>
                        <button className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition flex items-center gap-2.5 text-sm text-slate-700">
                          <span className="inline-block w-2 h-2 rounded-full bg-amber-400" /> Away
                        </button>
                      </PopoverTrigger>
                      <PopoverContent className="w-52 p-1.5" align="start" side="right">
                        <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide px-2 py-1">Set status</p>
                        {([
                          { key: "away_sec", label: "Away for a sec",  sub: "Quick break",         emoji: "☕",  accent: "#f59e0b", bg: "#fffbeb", border: "#fde68a" },
                          { key: "lunch",    label: "Lunch break",     sub: "Quick munch",         emoji: "🍔",  accent: "#10b981", bg: "#ecfdf5", border: "#a7f3d0" },
                          { key: "back15",   label: "Back in 15",      sub: "Short defined break", emoji: "⏰",  accent: "#6366f1", bg: "#eef2ff", border: "#c7d2fe" },
                          { key: "eod",      label: "Signing off",     sub: "End of day",          emoji: "🌙",  accent: "#0ea5e9", bg: "#f0f9ff", border: "#bae6fd" },
                        ] as const).map(({ key, label, sub, emoji, accent, bg, border }) => (
                          <button
                            key={key}
                            className="w-full text-left px-3 py-2.5 rounded-lg hover:opacity-90 transition flex items-center gap-3 mb-1"
                            style={{ background: bg, border: `1px solid ${border}` }}
                            onClick={() => {
                              imBackFiredRef.current = false;
                              onSendMessage(`${emoji} ${callerName} — ${label}`, undefined, undefined, `away_status:${key}`);
                              onSetAwayStatus?.(key);
                              setAwayOpen(false);
                              setPlusOpen(false);
                            }}
                          >
                            <span className="text-xl leading-none">{emoji}</span>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold leading-tight" style={{ color: accent }}>{label}</p>
                              <p className="text-[11px] text-slate-400 leading-tight">{sub}</p>
                            </div>
                          </button>
                        ))}
                      </PopoverContent>
                    </Popover>
                  )}
                </PopoverContent>
              </Popover>
            {/* Textarea grows to fill space */}
            <Textarea
              ref={composerRef}
              value={composer}
              onChange={(e) => {
                const val = e.target.value;
                // Intercept +issue to open Create Issue modal
                if (val.trim().toLowerCase() === '+issue') {
                  setComposer('');
                  setCreateIssueModalOpen(true);
                  return;
                }
                if (val.trim().toLowerCase() === '+kudos') {
                  setComposer('');
                  setKudosModalOpen(true);
                  return;
                }
                setComposer(val);
                const pos = e.target.selectionStart ?? val.length;
                const before = val.slice(0, pos);
                const atMatch = before.match(/@([\w\s]*)$/);
                // Suppress autocomplete when the whole message starts with @madison (command mode)
                const isMadisonCmd = /^@madison\b/i.test(val.trim());
                // ── @madison inline name picker: detect name fragment while typing ────────
                if (isMadisonCmd) {
                  const trimmed = val.trim();
                  // Match: @madison {verb} {name fragment...}
                  const madisonNameMatch = trimmed.match(/^@madison\s+(?:text|call|email|send\s+payment\s+(?:link\s+)?to|send\s+payment\s+to|pay(?:ment)?\s+link\s+to|remind|notify|tell|ask)\s+(.+)/i);
                  if (madisonNameMatch) {
                    const nameFragment = madisonNameMatch[1].trim();
                    // If the name is already locked (user picked from picker), don't re-trigger
                    if (madisonInlineLockedName && nameFragment.toLowerCase().startsWith(madisonInlineLockedName.toLowerCase())) {
                      // keep locked
                    } else {
                      setMadisonInlineLockedName(null);
                      if (madisonInlineDebounceRef.current) clearTimeout(madisonInlineDebounceRef.current);
                      madisonInlineDebounceRef.current = setTimeout(() => {
                        setMadisonInlineQuery(nameFragment.length >= 2 ? nameFragment : null);
                      }, 200);
                    }
                  } else {
                    setMadisonInlineQuery(null);
                    setMadisonInlineLockedName(null);
                  }
                } else {
                  setMadisonInlineQuery(null);
                  setMadisonInlineLockedName(null);
                }
                if (atMatch && !isMadisonCmd) {
                  const q = atMatch[1];
                  setMentionStart(pos - atMatch[0].length);
                  setMentionIndex(0);
                  // If query has a space it's likely a full name — search customers
                  if (q.includes(" ") || q.length >= 3) {
                    // Check if it matches an agent name first
                    const agentMatch = mentionNames.some(n => n.toLowerCase().startsWith(q.toLowerCase()));
                    if (!agentMatch && q.length >= 2) {
                      setCustomerMentionQuery(q);
                      setMentionQuery(null);
                    } else {
                      setMentionQuery(q);
                      setCustomerMentionQuery(null);
                    }
                  } else {
                    setMentionQuery(q);
                    setCustomerMentionQuery(null);
                  }
                } else {
                  setMentionQuery(null);
                  setCustomerMentionQuery(null);
                }
              }}
              placeholder={isDragging ? "Drop photos here…" : isTranscribing ? "Transcribing voice note…" : "Message the team…"}
              rows={1}
              className="flex-1 min-w-0 resize-none border-0 bg-transparent p-0 text-sm text-slate-700 focus-visible:ring-0 placeholder:text-slate-400 self-center"
              onKeyDown={(e) => {
                if (mentionQuery !== null && mentionSuggestions.length > 0) {
                  if (e.key === "ArrowDown") { e.preventDefault(); setMentionIndex(i => Math.min(i + 1, mentionSuggestions.length - 1)); return; }
                  if (e.key === "ArrowUp") { e.preventDefault(); setMentionIndex(i => Math.max(i - 1, 0)); return; }
                  if (e.key === "Tab") {
                    // Tab: insert the mention and keep composing
                    e.preventDefault();
                    const chosen = mentionSuggestions[mentionIndex];
                    if (chosen) {
                      const before = composer.slice(0, mentionStart);
                      const after = composer.slice((composerRef.current?.selectionStart ?? composer.length));
                      const next = before + "@" + chosen + " " + after;
                      setComposer(next);
                      setMentionQuery(null);
                      requestAnimationFrame(() => {
                        const pos = (before + "@" + chosen + " ").length;
                        composerRef.current?.setSelectionRange(pos, pos);
                      });
                    }
                    return;
                  }
                  if (e.key === "Enter") {
                    // Enter with dropdown open: close dropdown and send immediately
                    e.preventDefault();
                    setMentionQuery(null);
                    handleSend();
                    return;
                  }
                  if (e.key === "Escape") { e.preventDefault(); setMentionQuery(null); return; }
                }
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); return; }
                if (awayStatus && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                  if (!imBackFiredRef.current) {
                    imBackFiredRef.current = true;
                    onSendMessage(`✅ ${callerName} — I'm Back`, undefined, undefined, "away_status:back");
                    onSetAwayStatus?.(null);
                  }
                }
                onCmdKeyPress();
              }}
              onBlur={onCmdBlur}
            />
            {/* WhatsApp-style bottom bar: + menu | emoji */}
              {/* PTT mic button — hold to talk, release to send */}
              <button
                style={{ width: 42, height: 42, borderRadius: 14, border: isPttActive ? "1px solid #ef4444" : "1px solid #e0e4ef", background: isPttActive ? "#ef4444" : isTranscribing ? "#f5f3ff" : "#fff", color: isPttActive ? "#fff" : isTranscribing ? "#a78bfa" : "#6e7890", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, lineHeight: 1, flexShrink: 0, cursor: isTranscribing ? "wait" : "pointer", transition: "background .15s", userSelect: "none" }}
                onMouseDown={(e) => { e.preventDefault(); if (!isPttActiveRef.current && !isTranscribing) { isPttActiveRef.current = true; setIsPttActive(true); startRecording(); } }}
                onMouseUp={() => { if (isPttActiveRef.current) stopRecordingAndSend(); }}
                onMouseLeave={() => { if (isPttActiveRef.current) stopRecordingAndSend(); }}
                title="Hold to talk (or hold Ctrl+Shift+Space)"
                disabled={isTranscribing}
              >
                {isPttActive ? (
                  <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#fff", display: "inline-block" }} />
                ) : isTranscribing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span>🎙</span>
                )}
              </button>
              {/* Team ETA pill button */}
              <button
                onClick={() => setTeamEtaOpen(true)}
                title="Team ETA — live arrival updates"
                style={{ border: 0, background: "linear-gradient(145deg,#7145ff,#8f5cff)", color: "#fff", padding: "10px 14px", borderRadius: 999, fontSize: 11, fontWeight: 800, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}
              >
                🚐 Live ETAs
              </button>
              {/* Emoji picker */}
              <div ref={emojiRef} className="relative shrink-0">
                <button
                  className={cn("h-9 w-9 rounded-full border-2 flex items-center justify-center transition text-base", showEmoji ? "border-slate-400 bg-slate-100" : "border-slate-200 bg-white hover:border-slate-400")}
                  onClick={() => setShowEmoji(v => !v)}
                >
                  😊
                </button>
                {showEmoji && (
                  <div className="absolute bottom-11 left-0 z-50 shadow-2xl rounded-2xl overflow-hidden">
                    <EmojiPicker
                      theme={Theme.LIGHT}
                      onEmojiClick={(data) => { insertEmoji(data); setShowEmoji(false); }}
                      height={350}
                      width={300}
                      searchDisabled={false}
                      skinTonesDisabled
                      previewConfig={{ showPreview: false }}
                    />
                  </div>
                )}
              </div>
              {/* Send button — exact prototype .send */}
              <button
                onClick={handleSend}
                disabled={!composer.trim() && stagedPhotos.length === 0}
                style={{ width: 40, height: 40, borderRadius: "50%", border: 0, background: "linear-gradient(145deg,#6f3cff,#8f6bff)", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, flexShrink: 0, cursor: "pointer", opacity: (!composer.trim() && stagedPhotos.length === 0) ? 0.4 : 1, transition: "opacity .15s" }}
              >
                ➤
              </button>
          </div>
          </div>{/* end relative wrapper for @mention dropdown */}
        </div>
        </div>{/* end relative composer wrapper */}
        {/* ── SMS mode overlay ── shown when smsTarget is set */}
        {smsTarget !== null && (
          <div className="px-5 py-4" style={{ background: "linear-gradient(135deg, #1d4ed8 0%, #2563eb 50%, #3b82f6 100%)" }}>
            {/* Recipient bar */}
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-blue-200 shrink-0" />
                <span className="text-sm font-semibold text-white">
                  Texting {smsTarget.name}
                </span>
                <span className="text-xs text-blue-200">{smsTarget.phone}</span>
                <span className="text-xs text-blue-300 bg-blue-900/40 px-2 py-0.5 rounded-full">SMS from Command Chat</span>
              </div>
              <button
                type="button"
                onClick={() => { setSmsTarget(null); setSmsDraft(""); }}
                className="flex items-center gap-1 text-xs text-blue-200 hover:text-white transition-colors"
              >
                <X className="h-3.5 w-3.5" />
                Exit SMS
              </button>
            </div>
            {/* SMS textarea */}
            <textarea
              ref={smsDraftRef}
              value={smsDraft}
              onChange={(e) => setSmsDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (smsDraft.trim() && !sendClientSmsMutation.isPending) {
                    sendClientSmsMutation.mutate({ phone: smsTarget.phone, firstMessage: smsDraft.trim() });
                  }
                }
              }}
              placeholder={`Type your SMS to ${smsTarget.name}… (Enter to send)`}
              rows={3}
              className="w-full resize-none rounded-xl border border-blue-400/40 bg-white/10 text-white placeholder:text-blue-300 text-sm px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-white/30 mb-3"
            />
            {/* Send button */}
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!smsDraft.trim() || sendClientSmsMutation.isPending}
                onClick={() => {
                  if (smsDraft.trim() && !sendClientSmsMutation.isPending) {
                    sendClientSmsMutation.mutate({ phone: smsTarget.phone, firstMessage: smsDraft.trim() });
                  }
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white text-blue-700 font-semibold text-sm hover:bg-blue-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {sendClientSmsMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Send SMS
              </button>
            </div>
          </div>
        )}
        {/* ── Team SMS composer overlay (shown when smsTeamTarget is set) ── */}
        {smsTeamTarget !== null && (
          <div className="rounded-2xl overflow-hidden shadow-xl mt-2" style={{ background: "linear-gradient(135deg, #0f172a 0%, #1e293b 100%)", border: "1.5px solid rgba(6,182,212,0.3)" }}>
            {/* Recipient bar */}
            <div className="flex items-center justify-between px-4 py-2.5" style={{ background: "rgba(6,182,212,0.08)", borderBottom: "1px solid rgba(6,182,212,0.2)" }}>
              <div className="flex items-center gap-2 min-w-0">
                <Smartphone className="h-4 w-4 text-cyan-400 shrink-0" />
                <span className="text-[13px] font-bold text-white truncate">Texting {smsTeamTarget.name}</span>
                <span className="text-[11px] shrink-0" style={{ color: "rgba(255,255,255,0.4)" }}>· {smsTeamTarget.phone} · SMS from Command Chat</span>
              </div>
              <button onClick={() => { setSmsTeamTarget(null); setSmsTeamDraft(""); }} className="text-white/40 hover:text-white/80 transition-colors text-lg leading-none ml-2 shrink-0">×</button>
            </div>
            {/* Textarea */}
            <textarea
              ref={smsTeamDraftRef}
              value={smsTeamDraft}
              onChange={(e) => setSmsTeamDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (smsTeamDraft.trim() && !sendTeamSmsMutation.isPending) {
                    sendTeamSmsMutation.mutate({ phone: smsTeamTarget.phone, firstMessage: smsTeamDraft.trim(), callerName });
                  }
                }
              }}
              placeholder={`Message ${smsTeamTarget.name}…`}
              rows={3}
              className="w-full px-4 py-3 text-[14px] text-white placeholder-white/30 bg-transparent resize-none outline-none"
            />
            {/* Send button */}
            <div className="flex justify-end px-4 pb-3">
              <button
                onClick={() => {
                  if (smsTeamDraft.trim() && !sendTeamSmsMutation.isPending) {
                    sendTeamSmsMutation.mutate({ phone: smsTeamTarget.phone, firstMessage: smsTeamDraft.trim(), callerName });
                  }
                }}
                disabled={!smsTeamDraft.trim() || sendTeamSmsMutation.isPending}
                className="flex items-center gap-2 px-4 py-2 rounded-xl text-[13px] font-bold text-white transition-all disabled:opacity-40"
                style={{ background: "rgba(6,182,212,0.25)", border: "1px solid rgba(6,182,212,0.4)" }}
              >
                {sendTeamSmsMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send SMS
              </button>
            </div>
          </div>
        )}
        </div>{/* end white card */}
      </div>
      {/* ── Right drag handle ── */}
      <div
        className="relative flex-none flex items-center justify-center"
        style={{ width: rightCollapsed ? 0 : 'var(--workspace-gutter)', cursor: rightCollapsed ? "default" : "col-resize", zIndex: 10 }}
        onMouseDown={rightCollapsed ? undefined : startDrag("right")}
      >
        <div className="w-[4px] h-full" />
      </div>

      {/* ── RIGHT PANEL: Madison's Moves (global); Operations remains customer-contextual elsewhere ── */}
      <div
        className="shrink-0 flex flex-col transition-[width] duration-200"
        style={{ width: rightCollapsed ? 0 : rightWidth, minWidth: rightCollapsed ? 0 : MIN_RIGHT, overflow: rightCollapsed ? "hidden" : undefined, scrollbarWidth: "none", msOverflowStyle: "none" }}
      >
        <MadisonsMovesPanel />
        {/* end right panel */}
      </div>

      {/* ── Team ETA Modal ── */}
      <TeamEtaModal open={teamEtaOpen} onClose={() => setTeamEtaOpen(false)} />

      {/* ── Issue Engine Overlay ── */}
      <IssueEngineOverlay
        open={issueEngineOverlayOpen}
        onClose={() => { setIssueEngineOverlayOpen(false); setIssueEngineInitialId(null); }}
        callerName={callerName}
        agentPhotoMap={senderPhotoMap}
        agentList={(agentList ?? []).map(a => ({ id: a.id, name: a.name, photoUrl: a.photoUrl ?? null }))}
        initialIssueId={issueEngineInitialId}
      />
      {/* ── Create Issue Modal (+issue) ── */}
      <CreateIssueModal
        open={createIssueModalOpen}
        onClose={() => { setCreateIssueModalOpen(false); setCreateIssueDefaultTitle(""); }}
        callerName={callerName}
        defaultTitle={createIssueDefaultTitle}
        onIssueCreated={(meta) => {
          // Optimistic: inject the card into the channel cache immediately
          const tempId = Date.now() * -1;
          const tempMsg = {
            id: tempId,
            ts: Date.now(),
            from: callerName,
            role: "office" as const,
            body: meta.issueTitle,
            mediaUrl: null,
            quickAction: "issue_engine_created",
            metadata: JSON.stringify(meta),
            replyToId: null,
            replyToBody: null,
            replyToAuthor: null,
            cleanerJobId: null,
            threadParentId: null,
            threadParentBody: null,
            threadParentFrom: null,
            replyCount: 0,
          };
          utils.opsChat.listChannelMessages.setData(
            { channel: "command" },
            (prev) => prev ? [...prev, tempMsg] : [tempMsg]
          );
        }}
      />
      <KudosModal
        open={kudosModalOpen}
        onClose={() => setKudosModalOpen(false)}
        callerName={callerName}
        agentList={(agentList ?? []).map((agent) => ({ id: agent.id, name: agent.name, photoUrl: agent.photoUrl ?? null }))}
        onPosted={(meta) => {
          const tempId = Date.now() * -1;
          const tempMsg: LeadMsg = {
            id: tempId,
            from: callerName,
            role: "system",
            body: `${meta.recipientName} — ${meta.tagLabel}`,
            mediaUrl: null,
            quickAction: "kudos_card",
            metadata: JSON.stringify(meta),
            replyToId: null,
            replyToBody: null,
            replyToAuthor: null,
            cleanerJobId: null,
            threadParentId: null,
            threadParentBody: null,
            threadParentFrom: null,
            replyCount: 0,
            createdAt: new Date(),
          };
          utils.opsChat.listChannelMessages.setData(
            { channel: "command" },
            (prev) => prev ? [...prev, tempMsg] : [tempMsg]
          );
        }}
      />
      {/* ── Open Issue Dialog ── */}
      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert className="h-5 w-5 text-red-600" />
              Open Issue
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">Post a general issue to the Command Chat. Optionally tag a job.</p>
          <div className="space-y-3">
            <Input
              placeholder="Issue title (required)"
              value={issueTitle}
              onChange={(e) => setIssueTitle(e.target.value)}
            />
            <Textarea
              placeholder="Additional notes (optional)"
              value={issueNote}
              onChange={(e) => setIssueNote(e.target.value)}
              rows={3}
              className="resize-none"
            />
            {todayJobsData && todayJobsData.length > 0 && (
              <select
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-400"
                value={issueJobId ?? ""}
                onChange={(e) => setIssueJobId(e.target.value ? Number(e.target.value) : undefined)}
              >
                <option value="">Tag a job (optional)</option>
                {todayJobsData.map((j) => (
                  <option key={j.id} value={j.id}>{j.client} · {j.time}</option>
                ))}
              </select>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIssueOpen(false)}>Cancel</Button>
            <Button
              onClick={() => openIssueMutation.mutate({ title: issueTitle, note: issueNote, jobId: issueJobId, channel: "command", authorName: callerName })}
              disabled={!issueTitle.trim() || openIssueMutation.isPending}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              {openIssueMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <TriangleAlert className="h-4 w-4 mr-2" />}
              Post Issue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Set Reminder Dialog ── */}
      <Dialog open={reminderOpen} onOpenChange={setReminderOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5 text-sky-600" />
              Set Reminder
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">A reminder card will post to Command Chat at the scheduled time.</p>
          <Textarea
            placeholder="Reminder message…"
            value={reminderBody}
            onChange={(e) => setReminderBody(e.target.value)}
            rows={3}
            className="resize-none"
          />
          <div>
            <p className="text-xs font-semibold text-slate-500 mb-2">When?</p>
            <div className="flex gap-2 flex-wrap">
              {[5, 15, 30, 60].map((m) => (
                <button
                  key={m}
                  onClick={() => setReminderMinutes(m)}
                  className={cn(
                    "rounded-full px-4 py-1.5 text-xs font-semibold border transition",
                    reminderMinutes === m
                      ? "bg-sky-600 text-white border-sky-600"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-sky-50"
                  )}
                >
                  {m < 60 ? `${m} min` : "1 hr"}
                </button>
              ))}
              <button
                onClick={() => setReminderMinutes(-1)}
                className={cn(
                  "rounded-full px-4 py-1.5 text-xs font-semibold border transition",
                  reminderMinutes === -1
                    ? "bg-sky-600 text-white border-sky-600"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-sky-50"
                )}
              >
                Custom
              </button>
            </div>
            {reminderMinutes === -1 && (
              <Input
                className="mt-2 w-28"
                type="number"
                min={1}
                max={480}
                placeholder="Minutes"
                value={reminderCustom}
                onChange={(e) => setReminderCustom(e.target.value)}
              />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReminderOpen(false)}>Cancel</Button>
            <Button
              onClick={() => {
                const mins = reminderMinutes === -1 ? parseInt(reminderCustom, 10) : reminderMinutes;
                if (!mins || mins < 1) return;
                setReminderMutation.mutate({ body: reminderBody, triggerAt: Date.now() + mins * 60_000, channel: "command", authorName: callerName });
              }}
              disabled={!reminderBody.trim() || setReminderMutation.isPending || (reminderMinutes === -1 && (!reminderCustom || parseInt(reminderCustom, 10) < 1))}
              className="bg-sky-600 text-white hover:bg-sky-700"
            >
              {setReminderMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Bell className="h-4 w-4 mr-2" />}
              Set Reminder
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Pin Note Dialog ── */}
      <Dialog open={pinOpen} onOpenChange={setPinOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pin className="h-5 w-5 text-amber-600" />
              Pin a Note
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">Pins a sticky note at the top of Command Chat. Only one pin at a time — pinning a new note replaces the current one.</p>
          {/* Sticky note preview */}
          <div
            className="rounded-xl border-2 border-amber-300 overflow-hidden shadow-sm"
            style={{ background: "linear-gradient(135deg, #fef9c3 0%, #fef3c7 50%, #fde68a 100%)" }}
          >
            <div className="h-2 w-full" style={{ background: "repeating-linear-gradient(90deg, #fbbf24 0px, #fbbf24 18px, #fde68a 18px, #fde68a 36px)" }} />
            <Textarea
              placeholder="Write your sticky note…"
              value={pinBody}
              onChange={(e) => setPinBody(e.target.value)}
              rows={4}
              className="resize-none border-0 bg-transparent text-amber-900 placeholder:text-amber-400 font-medium focus-visible:ring-0 px-4 py-3"
              style={{ fontFamily: "'Caveat', 'Patrick Hand', cursive, sans-serif", fontSize: "15px", lineHeight: "1.8" }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPinOpen(false)}>Cancel</Button>
            <Button
              onClick={() => pinNoteMutation.mutate({ body: pinBody, channel: "command", authorName: callerName })}
              disabled={!pinBody.trim() || pinNoteMutation.isPending}
              className="bg-amber-500 text-white hover:bg-amber-600"
            >
              {pinNoteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Pin className="h-4 w-4 mr-2" />}
              Pin Note
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Announce Booking Dialog ── */}
      <Dialog open={bookingOpen} onOpenChange={setBookingOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PartyPopper className="h-5 w-5 text-violet-600" />
              Announce a Booking
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">Celebrate a new booking with the whole team!</p>
          <div className="space-y-3">
            <Input
              placeholder="Person's name (required)"
              value={bookingPerson}
              onChange={(e) => setBookingPerson(e.target.value)}
            />
            <Input
              placeholder="Amount (e.g. $320 recurring) — optional"
              value={bookingAmount}
              onChange={(e) => setBookingAmount(e.target.value)}
            />
            <Textarea
              placeholder="Extra note (optional)"
              value={bookingNote}
              onChange={(e) => setBookingNote(e.target.value)}
              rows={2}
              className="resize-none"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBookingOpen(false)}>Cancel</Button>
            <Button
              onClick={() => announceBookingMutation.mutate({ personName: bookingPerson, amount: bookingAmount, note: bookingNote, channel: "command", authorName: callerName })}
              disabled={!bookingPerson.trim() || announceBookingMutation.isPending}
              className="bg-gradient-to-r from-violet-600 to-pink-500 text-white hover:from-violet-700 hover:to-pink-600"
            >
              {announceBookingMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <PartyPopper className="h-4 w-4 mr-2" />}
              Announce!
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Broadcast Dialog ── */}
      <Dialog open={broadcastOpen} onOpenChange={setBroadcastOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Megaphone className="h-5 w-5 text-slate-700" />
              Broadcast to All Cleaners
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">This will send an SMS to every active cleaner with a phone number on file.</p>
          <Textarea
            value={broadcastMsg}
            onChange={(e) => setBroadcastMsg(e.target.value)}
            placeholder="Type your broadcast message…"
            rows={4}
            className="resize-none"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setBroadcastOpen(false)}>Cancel</Button>
            <Button
              onClick={() => broadcastMutation.mutate({ message: broadcastMsg })}
              disabled={!broadcastMsg.trim() || broadcastMutation.isPending}
              className="bg-slate-900 text-white hover:bg-slate-700"
            >
              {broadcastMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />}
              Send Broadcast
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Resolve Issue Modal (Command Chat general_issue) ───────────────────────────── */}
      {resolveIssueOpen && (resolveIssueMessageId !== null || resolveIssueKey !== null) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => !resolveIssueSubmitting && setResolveIssueOpen(false)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl w-full max-w-md mx-4 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-green-50 flex items-center justify-center">
                  <CheckCheck className="h-4.5 w-4.5 text-green-600" />
                </div>
                <h2 className="text-lg font-bold text-slate-900">Resolve Issue</h2>
              </div>
              <button
                className="rounded-xl p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                onClick={() => setResolveIssueOpen(false)}
                disabled={resolveIssueSubmitting}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Original issue preview */}
            <div className="rounded-xl bg-red-50 border border-red-100 px-4 py-3 mb-4">
              <p className="text-[10px] font-semibold text-red-500 uppercase tracking-wide mb-1">⚠️ Original Issue</p>
              <p className="text-sm font-semibold text-slate-900">{resolveIssueTitle}</p>
              {resolveIssueNote && <p className="text-xs text-slate-500 mt-1 leading-relaxed">{resolveIssueNote}</p>}
            </div>

            {/* Resolution note */}
            <div className="mb-4">
              <label className="text-sm font-semibold text-slate-700 mb-1.5 block">How was it resolved?</label>
              <Textarea
                value={resolveIssueNoteText}
                onChange={(e) => setResolveIssueNoteText(e.target.value)}
                placeholder="e.g. Cleaner got access via lockbox, client called back, issue was a false alarm…"
                rows={3}
                className="resize-none rounded-xl border-slate-200 text-sm"
                autoFocus
              />
            </div>

            {/* Actions */}
            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1 rounded-xl border-slate-200 text-slate-700"
                onClick={() => setResolveIssueOpen(false)}
                disabled={resolveIssueSubmitting}
              >
                Cancel
              </Button>
              <Button
                className="flex-1 rounded-xl bg-green-600 hover:bg-green-700 text-white"
                disabled={!resolveIssueNoteText.trim() || resolveIssueSubmitting}
                onClick={async () => {
                  if (!resolveIssueNoteText.trim()) return;
                  setResolveIssueSubmitting(true);
                  try {
                    if (resolveIssueMessageId) {
                      // Manual general_issue path — update message metadata
                      await openIssueMutation.mutateAsync({
                        title: "__resolve__",
                        note: "",
                        messageId: resolveIssueMessageId,
                        authorName: callerName,
                        resolutionNote: resolveIssueNoteText.trim(),
                      });
                    } else if (resolveIssueKey) {
                      // Alert / ownership path — mark resolved + add resolution note comment
                      await resolveIssueOwnershipMutation.mutateAsync({ issueKey: resolveIssueKey, resolvedBy: callerName });
                      await addIssueCommentMutation.mutateAsync({ issueKey: resolveIssueKey, authorName: callerName, body: resolveIssueNoteText.trim(), type: "text" });
                      setIssueResolved(prev => ({ ...prev, [resolveIssueKey]: true }));
                    }
                    setResolveIssueOpen(false);
                    setResolveIssueNoteText("");
                    setResolveIssueKey(null);
                    refetchOwnership();
                    toast.success("Issue resolved ✅");
                  } catch (err: unknown) {
                    toast.error("Failed to resolve issue", { description: err instanceof Error ? err.message : "Unknown error" });
                  } finally {
                    setResolveIssueSubmitting(false);
                  }
                }}
              >
                {resolveIssueSubmitting
                  ? <Loader2 className="h-4 w-4 animate-spin" />
                  : <><CheckCheck className="h-4 w-4 mr-1.5" /> Mark Resolved</>
                }
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── First Message Generator Modal ── */}
      {firstMsgOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setFirstMsgOpen(false); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg flex flex-col max-h-[90vh]">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-500 flex items-center justify-center">
                  <Wand2 className="h-4 w-4 text-white" />
                </div>
                <h2 className="text-base font-bold text-slate-900">First Message Generator</h2>
              </div>
              <button
                className="rounded-xl p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                onClick={() => setFirstMsgOpen(false)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {/* Input */}
              <div>
                <label className="text-sm font-semibold text-slate-700 mb-1.5 block">
                  Paste Booking Details
                </label>
                <p className="text-xs text-slate-400 mb-2 leading-relaxed">
                  Paste the raw booking info (name, city, home size, services, pricing, availability, etc.) and the AI will craft a personalized first outreach message.
                </p>
                <Textarea
                  value={firstMsgDetails}
                  onChange={(e) => setFirstMsgDetails(e.target.value)}
                  placeholder={`e.g.\nName: Sarah Johnson\nCity: Arlington, VA\nHome: 3 bed / 2 bath\nService: Deep clean\nQuote: $220\u2013$260\nAvailability: Tue or Thu this week`}
                  rows={6}
                  className="resize-none rounded-xl border-slate-200 text-sm font-mono"
                  autoFocus
                />
              </div>

              {/* Generated result */}
              {firstMsgResult && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-sm font-semibold text-slate-700">Generated Message</label>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(firstMsgResult).then(() => {
                          setFirstMsgCopied(true);
                          setTimeout(() => setFirstMsgCopied(false), 2500);
                        });
                      }}
                      className={cn(
                        "flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition",
                        firstMsgCopied
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                      )}
                    >
                      {firstMsgCopied
                        ? <><CheckCheck className="h-3.5 w-3.5" /> Copied!</>
                        : <><MessageSquare className="h-3.5 w-3.5" /> Copy Message</>
                      }
                    </button>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                    {firstMsgResult}
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex gap-3 px-5 py-4 border-t border-slate-100">
              <Button
                variant="outline"
                className="flex-1 rounded-xl border-slate-200 text-slate-700"
                onClick={() => setFirstMsgOpen(false)}
              >
                Close
              </Button>
              <Button
                className="flex-1 rounded-xl bg-gradient-to-r from-violet-500 to-indigo-500 hover:from-violet-600 hover:to-indigo-600 text-white"
                disabled={!firstMsgDetails.trim() || generateFirstMessageMutation.isPending}
                onClick={() => generateFirstMessageMutation.mutate({ bookingDetails: firstMsgDetails.trim() })}
              >
                {generateFirstMessageMutation.isPending
                  ? <><Loader2 className="h-4 w-4 animate-spin mr-1.5" /> Generating…</>
                  : <><Wand2 className="h-4 w-4 mr-1.5" /> Generate Message</>
                }
              </Button>
            </div>
          </div>
        </div>
      )}
      <FollowUpsModal
        open={followUpsOpen}
        onClose={() => { setFollowUpsOpen(false); setFollowUpsInitialId(null); }}
        initialItemId={followUpsInitialId}
      />

      {/* ─── Overdue Follow-up Forced-Acknowledgment Modal ─── */}
      {showOverdueModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center">
          {/* Backdrop — no click-to-dismiss */}
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div className="relative z-10 w-full max-w-md mx-4 bg-white rounded-3xl shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="bg-red-600 px-6 py-5">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20">
                  <AlertTriangle className="h-5 w-5 text-white" />
                </div>
                <div>
                  <p className="text-white font-bold text-lg leading-tight">Overdue Follow-Up{overdueItems.length > 1 ? 's' : ''}</p>
                  <p className="text-red-100 text-sm">{overdueItems.length} item{overdueItems.length > 1 ? 's' : ''} require{overdueItems.length === 1 ? 's' : ''} your attention</p>
                </div>
              </div>
            </div>
            {/* Items */}
            <div className="px-6 py-4 space-y-3 max-h-[60vh] overflow-y-auto">
              {overdueItems.map((fu: any) => {
                const d = new Date(fu.dueAt);
                const dueStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }) + " · " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
                return (
                  <div key={fu.id} className="rounded-2xl border border-red-100 bg-red-50 p-4">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <span className="font-semibold text-slate-900 text-sm leading-tight">{fu.name}</span>
                      <span className="text-[10px] font-bold bg-red-100 text-red-700 px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap">{dueStr}</span>
                    </div>
                    <p className="text-xs text-slate-600 mb-3 leading-relaxed">{fu.nextStep}</p>
                    <div className="flex gap-2">
                      <button
                        onClick={() => {
                          completeFuMutation.mutate({ id: fu.id });
                          setOverdueAcknowledged((prev) => new Set(prev).add(fu.id));
                        }}
                        className="flex-1 rounded-xl bg-slate-900 text-white text-xs font-semibold py-2 hover:bg-slate-700 transition"
                      >
                        Mark Done
                      </button>
                      <button
                        onClick={() => {
                          setOverdueAcknowledged((prev) => new Set(prev).add(fu.id));
                          setFollowUpsInitialId(fu.id);
                          setFollowUpsOpen(true);
                        }}
                        className="flex-1 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold py-2 hover:border-slate-300 transition"
                      >
                        Open
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── Call Client (Running Late) Confirmation Dialog ──────────────────────── */}
      {callConfirmState && (
        <Dialog open onOpenChange={(o) => { if (!o) setCallConfirmState(null); }}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <span className="text-lg">📞</span> Confirm: Call Client
              </DialogTitle>
            </DialogHeader>

            <div className="space-y-3 py-1">
              {/* Test mode banner */}
              {callConfirmState.isTestCard && (
                <div className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-2.5 flex items-center gap-2">
                  <span className="text-base">🧪</span>
                  <div>
                    <p className="text-[11px] font-bold text-amber-700 uppercase tracking-wide">Test Mode</p>
                    <p className="text-[11px] text-amber-600">Call will go to <span className="font-semibold">+1 (302) 981-6191</span>, not the real client.</p>
                  </div>
                </div>
              )}

              {/* Who will be called */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Client</p>
                <p className="text-sm font-semibold text-slate-800">
                  {callConfirmState.clientName ?? "(name not on file)"}
                </p>
              </div>

              {/* ETA — editable time input */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">ETA the call will give</p>
                  {editedEtaTime && (
                    <span className="text-[10px] text-red-600 font-semibold">
                      {etaTimeStringToLabel(editedEtaTime) ?? ""}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    value={editedEtaTime}
                    onChange={(e) => setEditedEtaTime(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-red-400"
                  />
                  {editedEtaTime && (
                    <button
                      onClick={() => setEditedEtaTime("")}
                      className="text-[11px] text-slate-400 hover:text-slate-600 transition px-1"
                      title="Clear ETA"
                    >
                      ✕ Clear
                    </button>
                  )}
                </div>
                {!editedEtaTime && (
                  <p className="text-[11px] text-slate-400 italic">No ETA — call will say &ldquo;running a little late&rdquo;</p>
                )}
              </div>

              {/* What the call will say — live preview based on editedEtaTime */}
              <div className="rounded-xl bg-blue-50 border border-blue-100 px-4 py-3 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-blue-400">Message that will be delivered</p>
                <p className="text-[12px] text-slate-700 leading-relaxed italic">
                  {(() => {
                    const firstName = callConfirmState.clientName?.split(" ")[0] ?? null;
                    const etaForPreview = editedEtaTime ? etaTimeStringToLabel(editedEtaTime) : null;
                    return (
                      <>
                        &ldquo;Hi{firstName ? ` ${firstName}` : ""}, this is a quick heads-up from Maid in Black — your cleaning team is running a little late
                        {etaForPreview ? ` and will arrive around ${etaForPreview}` : ""}.
                        We apologize for the delay and appreciate your patience. If you have any questions, feel free to call us back.&rdquo;
                      </>
                    );
                  })()}
                </p>
              </div>

              {/* Source badge for SMS-detected cards */}
              {callConfirmState.detectedFromSms && callConfirmState.smsText && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-amber-500">📱 Auto-detected from cleaner SMS</p>
                  <p className="text-[11px] text-amber-700 italic">&ldquo;{callConfirmState.smsText}&rdquo;</p>
                </div>
              )}
            </div>

            <DialogFooter className="gap-2">
              <button
                onClick={() => setCallConfirmState(null)}
                className="flex-1 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-semibold py-2 hover:bg-slate-50 transition"
              >
                Cancel
              </button>
              <button
                onClick={() => executeCallClientRunningLate(callConfirmState.cleanerJobId)}
                className="flex-1 rounded-xl bg-red-600 text-white text-sm font-semibold py-2 hover:bg-red-700 transition"
              >
                📞 Call Now
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* ── AI Call Command Center — Issue Dialog ── */}
      {issueDialogJob && (
        <IssueDialog
          open={!!issueDialogJob}
          onClose={() => setIssueDialogJob(null)}
          cleanerJobId={issueDialogJob.id}
          jobDate={issueDialogJob.date}
          onCallFired={() => {
            setIssueDialogJob(null);
            setCenterView("calls");
          }}
        />
      )}

      {/* ── AI Call Command Center — Call Log Sheet (alternative sheet view) ── */}
      <CallLogPanel
        open={callLogOpen}
        onClose={() => setCallLogOpen(false)}
        jobDate={todayDateStr}
      />

      {/* ── Slack-style Thread Panel (slides in from right) ── */}
      {openThreadId !== null && (
        <div
          className="fixed inset-y-0 right-0 z-[200] flex flex-col shadow-2xl"
          style={{ width: "380px", maxWidth: "90vw" }}
        >
          <ThreadPanel
            parentId={openThreadId}
            callerName={callerName}
            senderPhotoMap={senderPhotoMap}
            onClose={() => setOpenThreadId(null)}
            onSendReply={(body, parentId) => {
              if (onSendThreadReply) {
                onSendThreadReply(body, parentId);
              }
            }}
            refetchTick={threadRefetchTick}
          />
        </div>
      )}
      {/* All Threads browser — opened from header MessageSquare button */}
      <AllThreadsPanel
        open={allThreadsOpen}
        onClose={() => setAllThreadsOpen(false)}
        onOpenThread={(parentId) => {
          setAllThreadsOpen(false);
          setOpenThreadId(parentId);
        }}
      />
      {/* Lead Replies panel — opened from header MessageCircle button */}
      {/* CS SMS unanswered slide-in panel */}
      {csSmsOpen && (
        <div
          className="fixed inset-y-0 right-0 z-[200] flex flex-col bg-white shadow-2xl border-l border-slate-200 animate-in slide-in-from-right-2 duration-200"
          style={{ width: "360px", maxWidth: "90vw" }}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 shrink-0">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-orange-500" />
              <span className="text-sm font-semibold text-slate-900">Unanswered CS SMS</span>
              {csUnansweredUrgent > 0 && (
                <span className="bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 leading-none animate-pulse">
                  {csUnansweredUrgent} urgent
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {(onSwitchToCS || onSwitchToCSSession) && (
                <button
                  onClick={() => { setCsSmsOpen(false); if (onSwitchToCS) onSwitchToCS(); }}
                  className="h-7 px-2.5 flex items-center gap-1 rounded-full text-[11px] font-semibold text-orange-600 hover:bg-orange-50 transition-colors"
                  title="Open CS inbox"
                >
                  Open CS
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
              <button
                onClick={() => setCsSmsOpen(false)}
                className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors text-slate-400"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {csUnansweredSessions.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-400 py-16">
                <Smartphone className="h-8 w-8 opacity-30" />
                <p className="text-sm font-medium">No unanswered CS messages</p>
                <p className="text-xs text-slate-400">You're all caught up!</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {csUnansweredSessions.map((session) => {
                  const ageMin = Math.floor(session.ageMs / 60_000);
                  const ageDays = Math.floor(session.ageMs / 86_400_000);
                  const ageHours = Math.floor(session.ageMs / 3_600_000);
                  const ageLabel = ageMin < 1 ? 'just now' : ageMin < 60 ? `${ageMin}m ago` : ageDays >= 1 ? `${ageDays}d ago` : `${ageHours}h ${ageMin % 60}m ago`;
                  const isUrgent = session.ageMs > 60 * 60 * 1000;
                  const isWarning = !isUrgent && session.ageMs > 15 * 60 * 1000;
                  const displayName = session.leadName || session.leadPhone;
                  return (
                    <CsSmsHistoryPopover key={session.id} sessionId={session.id} onOpenFull={() => { setCsSmsOpen(false); if (onSwitchToCSSession) { onSwitchToCSSession(session.id); } else if (onSwitchToCS) { onSwitchToCS(); } }}>
                    <div className="flex items-stretch group hover:bg-slate-50 transition-colors">
                      {/* Main row — navigates to CS inbox */}
                      <button
                        onClick={() => {
                          setCsSmsOpen(false);
                          if (onSwitchToCSSession) {
                            onSwitchToCSSession(session.id);
                          } else if (onSwitchToCS) {
                            onSwitchToCS();
                          }
                        }}
                        className="flex-1 text-left px-4 py-3 min-w-0"
                      >
                        <div className="flex items-start gap-3">
                          {/* Age dot */}
                          <div className={cn(
                            "mt-1.5 h-2 w-2 rounded-full shrink-0",
                            isUrgent ? "bg-red-500 animate-pulse" : isWarning ? "bg-amber-400" : "bg-slate-300"
                          )} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-slate-900 truncate">{displayName}</span>
                              <span className={cn(
                                "text-[10px] font-semibold shrink-0",
                                isUrgent ? "text-red-500" : isWarning ? "text-amber-500" : "text-slate-400"
                              )}>{ageLabel}</span>
                            </div>
                            {session.lastMessagePreview && (
                              <p className="text-xs text-slate-500 truncate mt-0.5">{session.lastMessagePreview}</p>
                            )}
                          </div>
                          <ArrowRight className="h-3.5 w-3.5 text-slate-300 group-hover:text-orange-500 transition-colors shrink-0 mt-1" />
                        </div>
                      </button>
                      {/* ⚡ Quick-reply button — opens composer modal */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setCsSmsOpen(false);
                          const phone = session.leadPhone ?? "";
                          const name = session.leadName ?? phone;
                          setQuickReplyTarget({
                            customer: {
                              phone,
                              name,
                              email: null,
                              address: null,
                              frequency: null,
                              lastJobDate: null,
                              ltv: 0,
                              totalCleans: 0,
                              isVip: false,
                              city: "",
                            },
                            view: "sms",
                            lastMessage: session.lastMessagePreview ?? undefined,
                          });
                        }}
                        title="Quick Reply"
                        className="flex items-center gap-1 px-2.5 shrink-0 border-l border-slate-100 text-slate-400 hover:text-orange-600 hover:bg-orange-50 transition-colors text-[11px] font-semibold"
                      >
                        <span>⚡</span>
                        <span>Reply</span>
                      </button>
                      {/* Quick-resolve button — resolves without opening chat */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          // Optimistically hide immediately so count drops at once
                          setHiddenCsSessionIds(prev => new Set([...prev, session.id]));
                          resolveSessionFromBanner.mutate({ sessionId: session.id });
                        }}
                        title="Resolve"
                        className="flex items-center justify-center w-10 shrink-0 border-l border-slate-100 text-slate-300 hover:text-emerald-500 hover:bg-emerald-50 transition-colors"
                      >
                        <CircleCheckBig className="h-4 w-4" />
                      </button>
                    </div>
                    </CsSmsHistoryPopover>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {leadRepliesOpen && (
        <div
          className="fixed inset-y-0 right-0 z-[200] flex flex-col bg-white shadow-2xl border-l border-slate-200 animate-in slide-in-from-right-2 duration-200"
          style={{ width: "360px", maxWidth: "90vw" }}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 shrink-0">
            <div className="flex items-center gap-2">
              <MessageCircle className="h-4 w-4 text-emerald-600" />
              <span className="text-sm font-semibold text-slate-900">Lead Replies</span>
              {unreadLeadRepliesCount > 0 && (
                <span className="bg-emerald-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 leading-none">
                  {unreadLeadRepliesCount} new
                </span>
              )}
            </div>
            <button
              onClick={() => setLeadRepliesOpen(false)}
              className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors text-slate-400"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {leadReplies.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-400 py-16">
                <MessageCircle className="h-8 w-8 opacity-30" />
                <p className="text-sm font-medium">No pending lead replies</p>
                <p className="text-xs text-slate-400">You\'re all caught up!</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {leadReplies.map((lead) => {
                  const ageMin = Math.floor(lead.ageMs / 60_000);
                  const ageLabel = ageMin < 1 ? 'just now' : ageMin < 60 ? `${ageMin}m ago` : `${Math.floor(ageMin / 60)}h ${ageMin % 60}m ago`;
                  const sourceLabel: Record<string, string> = {
                    thumbtack: 'Thumbtack', bark: 'Bark', yelp: 'Yelp',
                    form: 'Website', widget: 'Widget', voice: 'Phone',
                  };
                  const src = lead.leadSource ? (sourceLabel[lead.leadSource] ?? lead.leadSource) : 'Direct';
                  const openLeadsChat = () => {
                    setLeadRepliesOpen(false);
                    if (onSwitchToLeadsSession) {
                      onSwitchToLeadsSession(lead.id);
                    }
                  };
                  const openQuickReply = () => {
                    setLeadRepliesOpen(false);
                    const phone = lead.leadPhone ?? "";
                    const name = lead.leadName ?? phone;
                    if (phone) {
                      setQuickReplyTarget({
                        customer: {
                          phone,
                          name,
                          email: null,
                          address: null,
                          frequency: null,
                          lastJobDate: null,
                          ltv: 0,
                          totalCleans: 0,
                          isVip: false,
                          city: "",
                        },
                        view: "sms",
                        lastMessage: lead.lastMessagePreview ?? undefined,
                        isLeadChat: true,
                        sessionId: lead.id,
                      });
                    } else {
                      openLeadsChat();
                    }
                  };
                  return (
                    <LeadChatHistoryPopover
                      key={lead.id}
                      sessionId={lead.id}
                      onOpenFull={openLeadsChat}
                    >
                      <div className="flex items-stretch group hover:bg-slate-50 transition-colors">
                        {/* Main row — opens leads chat to this conversation */}
                        <button
                          onClick={openLeadsChat}
                          className="flex-1 text-left px-4 py-3 min-w-0"
                        >
                          <div className="flex items-start gap-3">
                            {/* Unread dot */}
                            <div className={cn(
                              "mt-1.5 h-2 w-2 rounded-full shrink-0",
                              lead.isUnread ? "bg-emerald-500" : "bg-slate-200"
                            )} />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm font-semibold text-slate-900 truncate">{lead.leadName ?? lead.leadPhone}</span>
                                <span className={cn(
                                  "text-[10px] font-semibold shrink-0",
                                  ageMin < 10 ? "text-red-500" : ageMin < 60 ? "text-amber-500" : "text-slate-400"
                                )}>{ageLabel}</span>
                              </div>
                              {lead.lastMessagePreview && (
                                <p className="text-xs text-slate-500 truncate mt-0.5">{lead.lastMessagePreview}</p>
                              )}
                              {!lead.lastMessagePreview && (
                                <div className="flex items-center gap-1.5 mt-0.5">
                                  <span className="text-[10px] text-slate-400">{src}</span>
                                  {lead.assignedAgentName && (
                                    <>
                                      <span className="text-[10px] text-slate-300">·</span>
                                      <span className="text-[10px] text-slate-400">{lead.assignedAgentName}</span>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                            <ArrowRight className="h-3.5 w-3.5 text-slate-300 group-hover:text-emerald-500 transition-colors shrink-0 mt-1" />
                          </div>
                        </button>
                        {/* ⚡ Quick-reply button — opens SMS composer in CommandChat */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openQuickReply();
                          }}
                          title="Quick Reply"
                          className="flex items-center gap-1 px-2.5 shrink-0 border-l border-slate-100 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 transition-colors text-[11px] font-semibold"
                        >
                          <span>⚡</span>
                          <span>Reply</span>
                        </button>
                        {/* Quick-resolve button */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setHiddenLeadIds(prev => new Set(Array.from(prev).concat(lead.id)));
                            resolveSessionFromBanner.mutate({ sessionId: lead.id });
                          }}
                          title="Resolve"
                          className="flex items-center justify-center w-10 shrink-0 border-l border-slate-100 text-slate-300 hover:text-emerald-500 hover:bg-emerald-50 transition-colors"
                        >
                          <CircleCheckBig className="h-4 w-4" />
                        </button>
                      </div>
                    </LeadChatHistoryPopover>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {/* AI Concierge is used inside Focus Mode popup; OperationsPanel handles main right panel */}
      {/* Email Inbox slide-in panel */}
      {emailsOpen && (
        <div
          className="fixed inset-y-0 right-0 z-[200] flex flex-col bg-white shadow-2xl border-l border-slate-200 animate-in slide-in-from-right-2 duration-200"
          style={{ width: "380px", maxWidth: "90vw" }}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 shrink-0">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-blue-500" />
              <span className="text-sm font-semibold text-slate-900">Email Inbox</span>
              {emailUnreadCount > 0 && (
                <span className="bg-blue-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 leading-none">
                  {emailUnreadCount} unread
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => { window.location.href = "/admin/inbox"; }}
                className="h-7 px-2.5 flex items-center gap-1 rounded-full text-[11px] font-semibold text-blue-600 hover:bg-blue-50 transition-colors"
                title="Open full inbox"
              >
                Open inbox
                <ArrowRight className="h-3 w-3" />
              </button>
              <button
                onClick={() => setEmailsOpen(false)}
                className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors text-slate-400"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {emailThreadsList.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-400 py-16">
                <Mail className="h-8 w-8 opacity-30" />
                <p className="text-sm font-medium">All caught up</p>
                <p className="text-xs text-slate-400">No unread emails</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {emailThreadsList.filter((t: any) => !hiddenEmailThreadIds.has(t.id)).map((thread: any) => {
                  const mins = Math.floor((Date.now() - Number(thread.date)) / 60_000);
                  const timeLabel = mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`;
                  return (
                    <EmailHistoryPopover key={thread.id} threadId={thread.id} onOpenFull={() => { setEmailsOpen(false); window.location.href = `/admin/inbox?thread=${encodeURIComponent(thread.id)}`; }}>
                    <div className="flex items-stretch group hover:bg-slate-50 transition-colors">
                      {/* Main row — navigates to email inbox */}
                      <button
                        onClick={() => {
                          setEmailsOpen(false);
                          window.location.href = `/admin/inbox?thread=${encodeURIComponent(thread.id)}`;
                        }}
                        className="flex-1 text-left px-4 py-3 min-w-0"
                      >
                        <div className="flex items-start gap-2.5">
                          {/* Unread dot */}
                          <div className={cn(
                            "mt-1.5 h-2 w-2 rounded-full shrink-0 transition-colors",
                            thread.isUnread ? "bg-blue-500" : "bg-slate-200"
                          )} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2 mb-0.5">
                              <span className={cn(
                                "text-sm truncate",
                                thread.isUnread ? "font-semibold text-slate-900" : "font-medium text-slate-600"
                              )}>{thread.from || thread.fromEmail}</span>
                              <span className="text-[10px] text-slate-400 shrink-0">{timeLabel}</span>
                            </div>
                            <p className={cn(
                              "text-xs truncate mb-0.5",
                              thread.isUnread ? "font-semibold text-slate-800" : "text-slate-600"
                            )}>{thread.subject}</p>
                            {thread.snippet && (
                              <p className="text-[11px] text-slate-400 truncate">{thread.snippet}</p>
                            )}
                          </div>
                          <ArrowRight className="h-3.5 w-3.5 text-slate-300 group-hover:text-blue-500 transition-colors shrink-0 mt-1" />
                        </div>
                      </button>
                      {/* ⚡ Quick-reply button — opens composer modal */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEmailsOpen(false);
                          const fromEmail = thread.fromEmail ?? thread.from ?? "";
                          const fromName = thread.from ?? fromEmail;
                          setQuickReplyTarget({
                            customer: {
                              phone: "",
                              name: fromName,
                              email: fromEmail,
                              address: null,
                              frequency: null,
                              lastJobDate: null,
                              ltv: 0,
                              totalCleans: 0,
                              isVip: false,
                              city: "",
                            },
                            view: "email",
                            lastMessage: thread.snippet || thread.subject || undefined,
                            emailSubject: thread.subject ? `Re: ${thread.subject}` : undefined,
                          });
                        }}
                        title="Quick Reply"
                        className="flex items-center gap-1 px-2.5 shrink-0 border-l border-slate-100 text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors text-[11px] font-semibold"
                      >
                        <span>⚡</span>
                        <span>Reply</span>
                      </button>
                      {/* Resolve button — removes from panel */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setHiddenEmailThreadIds(prev => new Set([...prev, thread.id]));
                          completeEmailThread.mutate({ threadId: thread.id });
                        }}
                        title="Resolve"
                        className="flex items-center justify-center w-10 shrink-0 border-l border-slate-100 text-slate-300 hover:text-emerald-500 hover:bg-emerald-50 transition-colors"
                      >
                        <CircleCheckBig className="h-4 w-4" />
                      </button>
                    </div>
                    </EmailHistoryPopover>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Missed Calls slide-in panel */}
      {missedCallsOpen && (() => {
        const LINE_COLORS: Record<string, string> = {
          Main: "bg-blue-100 text-blue-700",
          CS: "bg-purple-100 text-purple-700",
          Bark: "bg-orange-100 text-orange-700",
          Unknown: "bg-gray-100 text-gray-600",
        };
        function fmtPhone(phone: string) {
          const d = phone.replace(/\D/g, "");
          if (d.length === 11 && d[0] === "1") return `(${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}`;
          if (d.length === 10) return `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`;
          return phone;
        }
        function tAgo(date: Date) {
          const mins = Math.floor((Date.now() - new Date(date).getTime()) / 60_000);
          if (mins < 1) return "just now";
          if (mins < 60) return `${mins}m ago`;
          const hrs = Math.floor(mins / 60);
          if (hrs < 24) return `${hrs}h ago`;
          return `${Math.floor(hrs / 24)}d ago`;
        }
        return (
          <div
            className="fixed inset-y-0 right-0 z-[200] flex flex-col bg-white shadow-2xl border-l border-slate-200 animate-in slide-in-from-right-2 duration-200"
            style={{ width: "360px", maxWidth: "90vw" }}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 shrink-0">
              <div className="flex items-center gap-2">
                <PhoneMissed className="h-4 w-4 text-red-500" />
                <span className="text-sm font-semibold text-slate-900">Missed Calls</span>
                {missedCallsTodayCount > 0 && (
                  <span className="bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 leading-none">
                    {missedCallsTodayCount} pending
                  </span>
                )}
              </div>
              <button
                onClick={() => setMissedCallsOpen(false)}
                className="h-7 w-7 flex items-center justify-center rounded-full hover:bg-slate-100 transition-colors text-slate-400"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto">
              {(missedCallsListData as any[]).length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full gap-2 text-slate-400 py-16">
                  <PhoneMissed className="h-8 w-8 opacity-30" />
                  <p className="text-sm font-medium">No pending missed calls</p>
                  <p className="text-xs text-slate-400">All caught up!</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {(missedCallsListData as any[]).map((row: any) => {
                    const lineColor = LINE_COLORS[row.phoneNumberLabel as string] ?? LINE_COLORS.Unknown;
                    return (
                      <MissedCallPanelRow
                        key={row.id}
                        row={row}
                        lineColor={lineColor}
                        fmtPhone={fmtPhone}
                        tAgo={tAgo}
                        agentName={callerName}
                        onResolved={() => { refetchMissedCallsToday(); refetchMissedCallsList(); }}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}
      {/* Tasks slide-in panel */}
      <TasksPanel
        open={tasksOpen}
        onClose={() => setTasksOpen(false)}
        isAdmin={true}
        agentList={(agentList ?? []).map(a => ({ id: a.id, name: a.name, photoUrl: a.photoUrl ?? null }))}
        refetchTick={taskRefetchTick}
      />
      {/* Due task popup — fires when tasks come due */}
      <DueTaskPopup
        tasks={visibleDueTasks as any[]}
        onDismiss={(id) => setDueTaskPopupDismissed(prev => new Set(Array.from(prev).concat(id)))}
        onMarkDone={(id) => {
          setDueTaskPopupDismissed(prev => new Set(Array.from(prev).concat(id)));
          utils.tasks.getDue.invalidate();
          utils.tasks.list.invalidate();
          utils.tasks.listMine.invalidate();
        }}
        onOpenPanel={() => setTasksOpen(true)}
      />
      {/* Quick-reply modal — opened from sidebar SMS/email rows */}
      {quickReplyTarget && (
        <QuickReplyModal
          customer={quickReplyTarget.customer}
          initialView={quickReplyTarget.view}
          onClose={() => setQuickReplyTarget(null)}
          lastMessage={quickReplyTarget.lastMessage}
          emailSubject={quickReplyTarget.emailSubject}
          isLeadChat={quickReplyTarget.isLeadChat}
          sessionId={quickReplyTarget.sessionId}
        />
      )}
    </div>
  );
}
