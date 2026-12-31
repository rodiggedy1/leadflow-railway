import NativeBookingsWorkspace from "@/components/NativeBookingsWorkspace";
import { InternalBooking } from "@/pages/InternalBooking";
import CustomerBookingLinksAdmin from "@/pages/CustomerBookingLinksAdmin";
import { BookingPaymentActions } from "@/components/BookingPaymentActions";
import { VisitPaymentActions } from "@/components/VisitPaymentActions";
import { BookingPaymentLinkActions } from "@/components/BookingPaymentLinkActions";
import { PortalRequestPaymentActions } from "@/components/PortalRequestPaymentActions";
import { trpc } from "@/lib/trpc";
import { BookingTeamMagicLink } from "@/components/BookingTeamMagicLink";
import { CancelBookingDialog, CancelledPanel, Modal, ReinstateDialog } from "@/components/BookingCancelReinstate";
import { BookingActivityPanel } from "@/components/BookingActivity";
import { PortalJobStatus, RemovePortalPhoto } from "@/components/PortalJobCorrections";
import { EditPriceDialog } from "@/components/EditPriceDialog";
import { EditCustomerDetailsDialog } from "@/components/EditCustomerDetailsDialog";
import { BookingCrmSearch } from "@/components/BookingCrmSearch";
import { BookAgainDialog, type BookAgainSource } from "@/components/BookAgainDialog";
import { Launch27MoveDialog } from "@/components/Launch27MoveDialog";
import { NativeBookingAmountEditor, type NativeBookingAmountSaveControl, type NativeBookingAmountSaveState } from "@/components/NativeBookingAmountEditor";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "@shared/publicBookingPricing";
import { getBookingArrivalWindowLabel } from "@/lib/bookingArrivalDisplay";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  CircleHelp,
  ClipboardList,
  Copy,
  CreditCard,
  Download,
  Filter,
  House,
  ImageIcon,
  Loader2,
  Link2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Phone,
  Plus,
  Search,
  Trash2,
  Users,
  UserPlus,
  WalletCards,
  X,
} from "lucide-react";
import "./operations-crm-review.css";
import "./bookings-crm-review.css";
import "./bookings-typography-cohesion.css";
import "./bookings-avatar-cohesion.css";
import "./bookings-customer-avatar-cohesion.css";
import "./bookings-portraits.css";
import "./bookings-crm-exact-live.css";
import "./bookings-appointments.css";
import "./bookings-notes.css";
import "./booking-drawer-v10.css";
import { RescheduleCalendar, rescheduleWhenLabel } from "@/components/RescheduleCalendar";
import { BookingDatePicker } from "@/components/BookingDatePicker";
import { BookingPreferredTeam, BookingTeamWishTag } from "@/components/BookingPreferredTeam";

const NAV = [
  { label: "Home", icon: House },
  { label: "Bookings", icon: CalendarDays },
  { label: "Messages", icon: MessageCircle, count: "2" },
  { label: "Payments", icon: CreditCard },
  { label: "My Home", icon: House },
  { label: "Reviews", icon: ClipboardList },
  { label: "Account", icon: Users },
];
const AVATAR_COLORS = [
  "#d76b5b",
  "#4ca1af",
  "#d19d48",
  "#9871d3",
  "#4e9a72",
  "#c46a85",
];
const CUSTOMER_PORTRAITS = [
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/gUCwvRBUvWDZUkGx.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/ypcLWxzXhQzCCWcC.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/DOtabpUhLIcbLXur.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/CucZtKJOfkDlJvMg.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bCfFsxIPapKjJReA.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bvdqcqtPZSJhgtqq.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/VjRgwvLUkGAKxnVA.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/qRwiNDAHRQQTxPbz.png",
] as const;
const initialsFor = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0])
    .join("")
    .toUpperCase() || "?";
const avatarColorFor = (value: string) =>
  AVATAR_COLORS[
    Math.abs(
      Array.from(value).reduce(
        (total, character) => total + character.charCodeAt(0),
        0
      )
    ) % AVATAR_COLORS.length
  ];
const customerPortraitFor = (value: string) =>
  CUSTOMER_PORTRAITS[
    Math.abs(
      Array.from(value).reduce(
        (total, character) => total + character.charCodeAt(0),
        0
      )
    ) % CUSTOMER_PORTRAITS.length
  ];
const displayDate = (value: string) =>
  new Date(`${value}T12:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
const displayTime = (value: string) => {
  const [hour, minute] = value.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
};
const displayRequestedTime = (value: string) =>
  /^\d{2}:\d{2}$/.test(value) ? displayTime(value) : value;
const labelStatus = (value: string | null | undefined) => {
  const normalized = typeof value === "string" && value.trim() ? value : "unknown";
  return normalized === "lead"
    ? "Lead / In progress"
    : normalized === "payment_incomplete"
      ? "Reservation started / Payment incomplete"
      : normalized === "needs_attention"
        ? "Needs attention"
        : normalized === "pending_payment"
          ? "Pending payment"
          : normalized === "missing_from_launch27"
            ? "No longer in Launch27"
            : normalized.charAt(0).toUpperCase() + normalized.slice(1);
};
// The appointment the booking drawer was opened from (owner, 2026-12-01): its status, price and team payment are that
// date's, not the booking's first visit's. Null when the booking was opened without one (then the booking's own values).
const openedAppointment = (active: any, model: any): { jobId: number; state: string; date: string; amountCents?: number | null } | null =>
  active?.source === "booking" && model?.activeAppointment?.date ? model.activeAppointment : null;
const labelRecurrence = (value: string | null | undefined) => {
  const normalized = typeof value === "string" && value.trim() ? value : "one-time";
  return normalized === "biweekly"
    ? "Every 2 weeks"
    : normalized === "triweekly"
      ? "Every 3 weeks"
    : normalized === "fourweekly"
      ? "Every 4 weeks"
    : normalized === "one-time"
      ? "One-time"
      : normalized.charAt(0).toUpperCase() + normalized.slice(1);
};
const labelPaymentMethod = (value: string | null | undefined) =>
  value === "cashapp" ? "Cash App" : value === "apple_pay" ? "Apple Pay" : value === "google_pay" ? "Google Pay" : value === "invoice" ? "Check" : "Card";
const photoDownloadUrl = (photo: any, index: number) =>
  `/api/media-proxy?url=${encodeURIComponent(photo.photoUrl)}&download=1&filename=${encodeURIComponent(photo.filename?.trim() || `cleaner-photo-${index + 1}.jpg`)}`;
const sourceLabel = (row: any) =>
  row.status === "missing_from_launch27"
    ? "No longer in Launch27"
    : row.source === "funnel"
      ? labelStatus(row.status)
      : row.source === "portal"
        ? "Service request"
        : row.source === "leadflow"
          ? "Launch27 import"
          : `Native booking${
              row.extras.length > 0
                ? ` · +${row.extras.length} extra${row.extras.length > 1 ? "s" : ""}`
                : ""
            }`;
const formatCents = (value: number | null | undefined) =>
  ((value ?? 0) / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });

/**
 * Booking CRM drawer (owner-approved 2026-12-31): "Copy customer photo link" for the cleaning whose photos the drawer shows.
 * The link opens the customer's photo page (/photos/<token>) on this same site. Making it writes nothing and sends nothing; staff send it.
 */
function PhotoPageLinkButton({ bookingKey }: { bookingKey: string }) {
  const mutation = trpc.leadflowJobs.staffPhotoPageLink.useMutation();
  const [link, setLink] = useState<{ key: string; url: string; copied: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setLink(null); setError(null); }, [bookingKey]);
  const shown = link?.key === bookingKey ? link : null;
  const copy = () => {
    setError(null);
    mutation.mutate({ bookingKey }, {
      onSuccess: async ({ token }: { token: string }) => {
        const url = `${window.location.origin.replace(/\/+$/, "")}/photos/${token}`;
        let copied = false;
        try { await navigator.clipboard.writeText(url); copied = true; } catch { copied = false; }
        setLink({ key: bookingKey, url, copied });
      },
      onError: (failure: { message?: string }) => setError(failure.message || "The photo link could not be made."),
    });
  };
  return <div className="bcr-photo-page-link" style={{ display: "grid", gap: 6, margin: "0 0 12px" }}>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <button type="button" className="bcr-v10-link" onClick={copy} disabled={mutation.isPending}>
        {mutation.isPending ? <Loader2 className="animate-spin" size={14} /> : shown?.copied ? <Check size={14} /> : <Copy size={14} />}
        {" "}{shown?.copied ? "Copied customer photo link" : "Copy customer photo link"}
      </button>
      {shown && <a className="bcr-v10-link" href={shown.url} target="_blank" rel="noopener noreferrer"><Link2 size={14} /> Preview</a>}
    </div>
    {shown && !shown.copied && <input readOnly value={shown.url} aria-label="Customer photo link" onFocus={(event) => event.currentTarget.select()} style={{ width: "100%", fontSize: 13 }} />}
    {shown && <small style={{ opacity: .75 }}>The customer sees these photos, the team's sign-off and their next visit. The link works for 60 days.</small>}
    {error && <small role="alert" style={{ color: "#b3261e" }}>{error}</small>}
  </div>;
}

function MibReviewLogo() {
  return (
    <div className="bcr-logo-mark" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}

/**
 * The payment column's hold/charge status for one row (owner-approved 2026-12-03): an appointment shows only its own
 * card payment, every appointment alike (owner, 2026-12-07: never the booking's). A booking row without appointments
 * shows the booking's hold. Null = the column as before.
 */
function rowPaymentStatus(row: any): { label: string; tone: "ok" | "pending" | "failed" } | null {
  const money = (cents: unknown) => typeof cents === "number" && cents > 0 ? ` $${(cents / 100).toFixed(cents % 100 ? 2 : 0)}` : "";
  if (row.appointment) {
    const visit = row.visitPayment as { status: string; amountCents: number } | null | undefined;
    if (visit?.status === "captured") return { label: `Charged${money(visit.amountCents)}`, tone: "ok" };
    if (visit?.status === "authorized") return { label: `On hold${money(visit.amountCents)}`, tone: "ok" };
    if (visit?.status === "pending_card") return { label: "Hold pending – check", tone: "pending" };
    if (visit?.status === "failed") return { label: "Hold failed", tone: "failed" };
    // No payment of its own: the card, never the booking's hold or charge.
    if ((row.paymentStatus === "captured" || row.paymentStatus === "authorized") && !row.billedThroughLaunch27 && row.source === "booking" && row.paymentMethod !== "cashapp" && row.paymentMethod !== "invoice")
      return { label: row.paymentLast4 ? `${row.paymentBrand ?? "Card"} •••• ${row.paymentLast4}` : "Card on file", tone: "ok" };
    return null;
  }
  if (row.paymentStatus === "authorized") return { label: "On hold", tone: "ok" };
  return null;
}

export function BookingListRow({
  row,
  selected,
  onSelect,
}: {
  row: any;
  selected: boolean;
  onSelect: () => void;
}) {
  const home =
    row.source === "portal"
      ? "Service request"
      : row.migratedHomeLabel
      ? row.migratedHomeLabel
      : row.bedrooms === null || row.bathrooms === null
        ? "Details in progress"
        : row.bedrooms === 0
          ? `Studio · ${row.bathrooms} baths`
          : `${row.bedrooms} bed · ${row.bathrooms} baths`;
  const hasCard =
    row.paymentStatus === "card_on_file" || row.paymentStatus === "captured";
  const isNonCardBooking =
    row.source === "booking" &&
    (row.paymentMethod === "cashapp" || row.paymentMethod === "invoice");
  const sourceMissing = row.status === "missing_from_launch27";
  const payment = rowPaymentStatus(row);
  return (
    <button
      type="button"
      className={`bcr-booking-row ${selected ? "selected" : ""} ${sourceMissing || row.status === "needs_attention" ? "needs-attention" : ""}`}
      onClick={onSelect}
    >
      <span className="bcr-customer-cell">
        <b>
          {row.status === "lead"
            ? "Lead"
            : row.requestedLocalTime
              ? getBookingArrivalWindowLabel(row.requestedLocalTime, row.arrivalPreference) ?? displayRequestedTime(row.requestedLocalTime)
              : "—"}
        </b>
        <i
          className={
            sourceMissing ||
            row.status === "lead" ||
            row.status === "needs_attention"
              ? "bcr-status-dot attention"
              : "bcr-status-dot"
          }
        />
        <span>
          <span className="bcr-customer-name">
            <img
              className="bcr-customer-portrait"
              src={customerPortraitFor(row.customerName)}
              alt={`Customer portrait illustration for ${row.customerName}`}
            />
            <strong>{row.customerName}</strong>
          </span>
          <small>
            <MapPin size={11} />
            {row.address ?? "Details in progress"}
          </small>
        </span>
      </span>
      <span className="bcr-service-cell">
        <strong>{row.serviceName ?? "Booking lead"}</strong>
        <small>
          {home}
          {row.recurrence ? ` · ${labelRecurrence(row.recurrence)}` : ""}
        </small>
        {/* A reclean reads "Reclean" (owner, 2026-12-16), with the appointment's state only when it is not the usual first visit. */}
        <em>{row.reclean ? "Reclean" : sourceLabel(row)}{row.appointment && !(row.reclean && row.appointment.bookingVisit && (row.appointment.state === "scheduled" || row.appointment.state === "past")) ? ` · ${appointmentRowLabel(row.appointment)}` : ""}</em>
      </span>
      <span className="bcr-team-cell">
        <i
          style={{
            background: row.assignedTeamName
              ? avatarColorFor(row.assignedTeamName)
              : "#353535",
          }}
        >
          {row.assignedTeamName ? initialsFor(row.assignedTeamName) : "?"}
        </i>
        <span>
          <strong>
            {row.assignedTeamName ??
              (row.assignmentStatus === "assigned" ? "Assigned" : "Unassigned")}
          </strong>
          <small>
            {sourceMissing
              ? "Review source removal"
              : row.assignmentStatus === "assigned"
                ? "Team assigned"
                : "Needs review"}
          </small>
        </span>
      </span>
      {payment ? (
        <span className={payment.tone === "ok" ? "bcr-payment-ok" : "bcr-payment-missing"} style={payment.tone === "failed" ? { color: "#f07a6a" } : undefined}>
          <CreditCard size={14} />
          {payment.label}
        </span>
      ) : (
      <span
        className={hasCard || isNonCardBooking || row.billedThroughLaunch27 ? "bcr-payment-ok" : "bcr-payment-missing"}
      >
        <CreditCard size={14} />
        {row.billedThroughLaunch27
          ? "Billed through Launch27"
          : row.paymentStatus === "captured"
          ? row.paymentMethod === "cashapp"
            ? "Cash App · paid"
            : "Paid"
          : isNonCardBooking
            ? labelPaymentMethod(row.paymentMethod)
          : hasCard
            ? row.paymentMethod === "apple_pay" || row.paymentMethod === "google_pay"
              ? `${labelPaymentMethod(row.paymentMethod)} card on file${row.paymentLast4 ? ` •••• ${row.paymentLast4}` : ""}`
              : `${row.paymentBrand ?? "Card"}${row.paymentLast4 ? ` •••• ${row.paymentLast4}` : " on file"}`
            : "Not started"}
      </span>
      )}
      <strong className="bcr-row-price">
        {row.firstCleaningTotalCents === null
          ? "—"
          : `$${(row.firstCleaningTotalCents / 100).toFixed(0)}`}
      </strong>
      <MoreHorizontal size={18} />
    </button>
  );
}

export function PhotoLightbox({ model }: { model: any }) {
  const { photoLightbox, activePhoto, setPhotoLightbox } = model;
  if (!photoLightbox || !activePhoto) return null;
  return (
    <div
      className="bcr-photo-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`${photoLightbox.label} photo viewer`}
      onClick={() => setPhotoLightbox(null)}
    >
      <header onClick={event => event.stopPropagation()}>
        <span>
          {photoLightbox.label} · {photoLightbox.index + 1} of{" "}
          {photoLightbox.photos.length}
        </span>
        <a href={photoDownloadUrl(activePhoto, photoLightbox.index)}>
          <Download size={15} />
          Download original
        </a>
        {typeof activePhoto.id === "number" && model.activePhotoBookingKey && (
          <RemovePortalPhoto key={activePhoto.id} bookingKey={model.activePhotoBookingKey} photoId={activePhoto.id} onRemoved={() => setPhotoLightbox(null)} />
        )}
        <button
          type="button"
          onClick={() => setPhotoLightbox(null)}
          aria-label="Close photo viewer"
        >
          <X size={18} />
        </button>
      </header>
      {photoLightbox.index > 0 && (
        <button
          type="button"
          className="bcr-photo-previous"
          onClick={event => {
            event.stopPropagation();
            setPhotoLightbox((current: any) =>
              current && current.index > 0
                ? { ...current, index: current.index - 1 }
                : current
            );
          }}
          aria-label="Previous photo"
        >
          <ChevronLeft />
        </button>
      )}
      <div
        className="bcr-photo-full"
        onClick={event => event.stopPropagation()}
      >
        <img
          src={activePhoto.photoUrl}
          alt={`${photoLightbox.label} cleaner photo`}
        />
      </div>
      {photoLightbox.index < photoLightbox.photos.length - 1 && (
        <button
          type="button"
          className="bcr-photo-next"
          onClick={event => {
            event.stopPropagation();
            setPhotoLightbox((current: any) =>
              current && current.index < current.photos.length - 1
                ? { ...current, index: current.index + 1 }
                : current
            );
          }}
          aria-label="Next photo"
        >
          <ChevronRight />
        </button>
      )}
    </div>
  );
}

function BookingPayrollPanel({ active, model }: { active: any; model: any }) {
  const [showEditor, setShowEditor] = useState(false);
  const [finalPayout, setFinalPayout] = useState("");
  const [reason, setReason] = useState("");
  const payrollSource = active.source === "booking" ? "booking" : "leadflow";
  const appointment = openedAppointment(active, model);
  const payrollDate: string | null = appointment?.date ?? active.requestedLocalDate ?? null;
  const summaryQuery = trpc.leadflowJobs.getPayrollPayoutSummary.useQuery(
    {
      jobId: active.id,
      source: payrollSource,
      ...(payrollSource === "booking" && payrollDate
        ? { serviceDate: payrollDate }
        : {}),
    },
    {
      enabled: active.source === "leadflow" || active.source === "booking",
      staleTime: 15_000,
    }
  );
  const setFinalPayoutMutation =
    trpc.leadflowJobs.setPayrollFinalPayout.useMutation({
      onSuccess: async () => {
        await Promise.all([
          summaryQuery.refetch(),
          model.leadflowJobsQuery.refetch(),
        ]);
        model.refreshBookingAndFunnelQueries();
        setFinalPayout("");
        setReason("");
        setShowEditor(false);
        // Recorded: the new payout shows; no green banner (owner, 2026-12-16).
        model.setImportSummary(null);
      },
      onError: error =>
        model.setImportSummary(
          `Final payout could not be updated: ${error.message}`
        ),
    });
  useEffect(() => {
    setShowEditor(false);
    setFinalPayout("");
    setReason("");
  }, [active.id]);
  // Reload the payout when the team, price or status changes while the booking is open (owner, 2026-12-01): before,
  // a payout first loaded with no team kept showing "could not be loaded" after a team was assigned.
  const payoutInputs = JSON.stringify([active.key, payrollDate, active.assignedTeamId, active.firstCleaningTotalCents, appointment?.amountCents, appointment?.state, active.status]);
  const lastPayoutInputs = useRef(payoutInputs);
  useEffect(() => {
    if (lastPayoutInputs.current === payoutInputs) return;
    lastPayoutInputs.current = payoutInputs;
    if (active.source === "leadflow" || active.source === "booking") void summaryQuery.refetch();
  }, [payoutInputs]);
  if (active.source !== "leadflow" && active.source !== "booking") return null;

  const summary = summaryQuery.data;
  const adjustments = Array.isArray(summary?.adjustments)
    ? summary.adjustments
    : [];
  const targetFinalPayCents = Math.round(Number(finalPayout) * 100);
  const adjustmentCents =
    summary?.finalPayCents == null
      ? null
      : targetFinalPayCents - summary.finalPayCents;
  const submit = () => {
    if (!Number.isFinite(targetFinalPayCents) || targetFinalPayCents < 0) {
      model.setImportSummary("Enter a final payout of zero or more.");
      return;
    }
    if (reason.trim().length < 3) {
      model.setImportSummary("Add a brief payout reason.");
      return;
    }
    if (adjustmentCents === 0) {
      model.setImportSummary("The final payout already matches that amount.");
      return;
    }
    if (
      !window.confirm(
        `Set ${active.assignedTeamName || "the assigned team"}'s final payout to ${formatCents(targetFinalPayCents)}? This records a ${adjustmentCents && adjustmentCents > 0 ? "+" : ""}${formatCents(adjustmentCents)} ledger adjustment and updates Cleaner Portal immediately.`
      )
    )
      return;
    setFinalPayoutMutation.mutate({
      jobId: active.id,
      source: payrollSource,
      ...(payrollSource === "booking" && payrollDate
        ? { serviceDate: payrollDate }
        : {}),
      targetFinalPayCents,
      reason: reason.trim(),
    });
  };

  return (
    <section className="bcr-editor-section bcr-payroll-section">
      <div className="bcr-payroll-heading">
        <div>
          <small>TEAM PAYMENT</small>
          <h3>
            <CircleDollarSign size={15} />
            Cleaner Portal payout
          </h3>
          <p>Uses the team assigned to this booking.</p>
        </div>
        <button
          type="button"
          onClick={() => setShowEditor(value => !value)}
          disabled={!summary?.canAdjust || summaryQuery.isLoading}
        >
          {showEditor ? "Close" : "Set final payout"}
        </button>
      </div>
      {summaryQuery.isLoading ? (
        <p className="bcr-payroll-muted">Loading current payout…</p>
      ) : summary?.canAdjust && summary.finalPayCents !== null ? (
        <>
          <div className="bcr-payroll-total">
            <span>Current final payout</span>
            <b>{formatCents(summary.finalPayCents)}</b>
            <small>
              {summary.assignedTeamName ||
                active.assignedTeamName ||
                "Assigned team"}{" "}
              · {formatCents(summary.basePayCents)} base
              {summary.adjustmentCents !== 0
                ? ` · ${summary.adjustmentCents > 0 ? "+" : ""}${formatCents(summary.adjustmentCents)} ledger`
                : ""}
            </small>
          </div>
          {showEditor && (
            <div className="bcr-payroll-form">
              <label>
                Final payout ($)
                <input
                  inputMode="decimal"
                  type="number"
                  step="0.01"
                  min="0"
                  value={finalPayout}
                  onChange={event => setFinalPayout(event.target.value)}
                  placeholder="e.g. 75.00"
                />
              </label>
              {adjustmentCents !== null && Number.isFinite(adjustmentCents) && (
                <p>
                  {adjustmentCents === 0
                    ? "No ledger change."
                    : `${adjustmentCents > 0 ? "+" : ""}${formatCents(adjustmentCents)} will be recorded to reach this final payout.`}
                </p>
              )}
              <label>
                Reason
                <textarea
                  maxLength={500}
                  value={reason}
                  onChange={event => setReason(event.target.value)}
                  placeholder="Internal reason required for the payout record"
                />
              </label>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setShowEditor(false);
                    setFinalPayout("");
                    setReason("");
                  }}
                  disabled={setFinalPayoutMutation.isPending}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={submit}
                  disabled={
                    setFinalPayoutMutation.isPending ||
                    !finalPayout ||
                    reason.trim().length < 3
                  }
                >
                  {setFinalPayoutMutation.isPending
                    ? "Saving…"
                    : "Set final payout"}
                </button>
              </div>
            </div>
          )}
          {adjustments.length > 0 && (
            <div className="bcr-payroll-history">
              <span>Adjustment history</span>
              {adjustments.slice(0, 4).map((adjustment: any) => (
                <article key={adjustment.id}>
                  <b
                    className={
                      adjustment.amountCents > 0 ? "is-positive" : "is-negative"
                    }
                  >
                    {adjustment.amountCents > 0 ? "+" : ""}
                    {formatCents(adjustment.amountCents)}
                  </b>
                  <p>
                    {adjustment.reason}
                    <small>
                      {adjustment.createdByAgentName} ·{" "}
                      {new Date(adjustment.createdAt).toLocaleString("en-US", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </small>
                  </p>
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="bcr-payroll-muted">
          {summaryQuery.isError
            ? "Current payout could not be loaded."
            : summary?.unavailableReason || "Current payout is unavailable."}
        </p>
      )}
    </section>
  );
}

function NativeBookingCommercialEditor({
  active,
  model,
  onDraftChange,
  amountSaveControlRef,
  onAmountSaveStateChange,
  priceOpen = true,
}: {
  active: any;
  model: any;
  priceOpen?: boolean;
  amountSaveControlRef: MutableRefObject<NativeBookingAmountSaveControl | null>;
  onAmountSaveStateChange: (state: NativeBookingAmountSaveState) => void;
  onDraftChange: (draft: {
    bookingKey: string;
    firstCleaningTotalCents: number | null;
    extras: Array<{ id: string; label: string; quantity: number }>;
    isSaveable: boolean;
    appointment?: { jobId: number; previous: Array<{ id: string; quantity: number }>; scope: "visit" | "future" } | null;
    pendingTotalCents?: number | null;
  }) => void;
}) {
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [finalPrice, setFinalPrice] = useState("");
  // Extras follow the open appointment (owner, 2026-12-07): on a recurring booking, the upcoming appointment open in the
  // drawer starts from its own extras, and a change goes to that appointment only unless staff choose this and future.
  const opened = openedAppointment(active, model) as { jobId: number; state: string; extras?: string[] | null; amountCents?: number | null } | null;
  const appointmentExtras = active.recurrence !== "one-time" && opened?.state === "scheduled" && Array.isArray(opened.extras)
    ? opened.extras.map(id => ({ id, quantity: active.extras.find((extra: any) => extra.id === id)?.quantity ?? 1 })) : null;
  const appointmentExtrasKey = appointmentExtras ? JSON.stringify(appointmentExtras) : null;
  const [extrasScope, setExtrasScope] = useState<"visit" | "future">("visit");
  // The legacy extras/notes save must never write an effective manual override
  // into the original creation price. Extras retain their existing raw delta.
  const originalFirstCleaningTotalCents =
    active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents;
  const hasManualAmount = (active.manualAmountRevision ?? 0) > 0;
  useEffect(() => {
    setQuantities(
      Object.fromEntries(
        (appointmentExtras ?? active.extras).map((extra: any) => [extra.id, extra.quantity])
      )
    );
    setFinalPrice(((originalFirstCleaningTotalCents ?? 0) / 100).toFixed(2));
    setExtrasScope("visit");
  }, [
    active.extras,
    originalFirstCleaningTotalCents,
    active.key,
    appointmentExtrasKey,
  ]);
  const updateQuantity = (id: string, nextQuantity: number) => {
    const currentQuantity = quantities[id] ?? 0;
    const boundedQuantity = Math.max(0, Math.min(50, nextQuantity));
    const next = { ...quantities };
    if (boundedQuantity < 1) delete next[id];
    else next[id] = boundedQuantity;
    const priceDeltaCents =
      (boundedQuantity - currentQuantity) *
      (PUBLIC_BOOKING_PRICED_EXTRAS[id]?.unitPrice ?? 0) *
      100;
    if (priceDeltaCents)
      setFinalPrice(currentPrice => {
        const currentCents = Math.round(Number(currentPrice) * 100);
        return Number.isFinite(currentCents)
          ? (Math.max(0, currentCents + priceDeltaCents) / 100).toFixed(2)
          : currentPrice;
      });
    setQuantities(next);
  };
  const parsedFinalPrice = Math.round(Number(finalPrice) * 100);
  const finalPriceIsValid =
    /^\d+(?:\.\d{1,2})?$/.test(finalPrice) &&
    Number.isSafeInteger(parsedFinalPrice) &&
    parsedFinalPrice >= 0;
  const extras = Object.entries(quantities)
    .filter(([, quantity]) => Number.isInteger(quantity) && quantity > 0)
    .map(([id, quantity]) => ({ id, quantity }));
  const extrasKey = JSON.stringify(extras);
  // Live price while extras change (owner, 2026-12-10): the price this save will give the visit, shown before saving. It
  // follows the save's own rule: an upcoming visit of a recurring booking gets its current price plus the extras' list
  // price difference; a one-time booking gets the booking price with the extras; a manual price on a one-time booking
  // stays as it is (unchanged rule, shown as such).
  const unitCents = (id: string) => PUBLIC_BOOKING_PRICED_EXTRAS[id]
    ? PUBLIC_BOOKING_PRICED_EXTRAS[id].unitPrice * 100
    : Number(active.extras.find((extra: any) => extra.id === id)?.unitPriceCents ?? 0);
  const startingQuantities: Record<string, number> = Object.fromEntries(
    (appointmentExtras ?? active.extras).map((extra: any) => [extra.id, Number(extra.quantity) || 0]));
  const extrasDeltaCents = Array.from(new Set([...Object.keys(startingQuantities), ...Object.keys(quantities)]))
    .reduce((sum, id) => sum + ((quantities[id] ?? 0) - (startingQuantities[id] ?? 0)) * unitCents(id), 0);
  const priceKept = !appointmentExtras && hasManualAmount;
  const savedPriceCents: number | null = opened?.amountCents ?? (hasManualAmount ? active.firstCleaningTotalCents : originalFirstCleaningTotalCents) ?? null;
  const pendingTotalCents: number | null = extrasDeltaCents === 0 || priceKept ? null
    : appointmentExtras ? Math.max(0, (savedPriceCents ?? 0) + extrasDeltaCents)
    : finalPriceIsValid ? parsedFinalPrice : null;
  useEffect(() => {
    onDraftChange({
      pendingTotalCents,
      bookingKey: active.key,
      firstCleaningTotalCents: finalPriceIsValid
        ? parsedFinalPrice
        : originalFirstCleaningTotalCents,
      extras: extras.map(extra => ({
        ...extra,
        label:
          PUBLIC_BOOKING_PRICED_EXTRAS[extra.id]?.label ??
          active.extras.find((current: any) => current.id === extra.id)
            ?.label ??
          extra.id,
      })),
      isSaveable: finalPriceIsValid,
      appointment: appointmentExtras && opened ? { jobId: opened.jobId, previous: appointmentExtras, scope: extrasScope } : null,
    });
  }, [
    appointmentExtrasKey,
    extrasScope,
    active.extras,
    originalFirstCleaningTotalCents,
    active.key,
    extrasKey,
    finalPriceIsValid,
    onDraftChange,
    parsedFinalPrice,
    pendingTotalCents,
  ]);
  const isPending = model.updateBookingDetails.isPending || model.bookingSavePending;
  // Shorter drawer (owner, 2026-12-01): only the booking's extras show; "Add extras" opens the full list.
  const [extrasOpenFor, setExtrasOpenFor] = useState<string | null>(null);
  const extrasOpen = extrasOpenFor === active.key;
  const selectedExtraCount = Object.values(quantities).filter(quantity => quantity > 0).length;
  // Compact Service card (owner, 2026-12-10): extras are small tags on one line with one "Add extras" button; the full list
  // opens only on request. The this-visit / this-and-future choice shows while extras are being changed.
  const startingExtrasKey = JSON.stringify(Object.entries(Object.fromEntries(
    (appointmentExtras ?? active.extras).map((extra: any) => [extra.id, extra.quantity]))).filter(([, quantity]) => Number(quantity) > 0).sort());
  const extrasChanged = JSON.stringify(Object.entries(quantities).filter(([, quantity]) => quantity > 0).sort()) !== startingExtrasKey;
  const extraLabel = (id: string) => PUBLIC_BOOKING_PRICED_EXTRAS[id]?.label ?? active.extras.find((current: any) => current.id === id)?.label ?? id;
  return (
    <div className="bcr-v10-extras">
      <div className="bcr-v10-extras-row">
        <span className="bcr-v10-extras-label">Extras</span>
        <div className="bcr-v10-chips">
          {extras.length
            ? extras.map(extra => <span key={extra.id} className="bcr-v10-chip">{extraLabel(extra.id)}{extra.quantity > 1 ? ` × ${extra.quantity}` : ""}</span>)
            : <span className="bcr-v10-chip bcr-v10-chip-empty">None</span>}
        </div>
        <button type="button" className="bcr-extras-toggle" aria-expanded={extrasOpen} onClick={() => setExtrasOpenFor(extrasOpen ? null : active.key)}>
          {extrasOpen ? "Done" : selectedExtraCount ? "Change extras" : "+ Add extras"}
        </button>
      </div>
      {extrasOpen && <div
        className="bcr-extra-editor-grid"
        aria-label="Additional booking extras"
      >
        {Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).filter(([id]) => extrasOpen || (quantities[id] ?? 0) > 0).map(([id, extra]) => {
          const quantity = quantities[id] ?? 0;
          return (
            <div
              className={
                quantity
                  ? "bcr-extra-editor-item selected"
                  : "bcr-extra-editor-item"
              }
              key={id}
            >
              <span>
                <strong>{extra.label}</strong>
                <small>
                  ${extra.unitPrice}
                  {extra.quantityUnit ? ` / ${extra.quantityUnit}` : ""}
                </small>
              </span>
              <div className="bcr-extra-stepper">
                <button
                  type="button"
                  aria-label={`Remove ${extra.label}`}
                  disabled={isPending || quantity === 0}
                  onClick={() => updateQuantity(id, quantity - 1)}
                >
                  −
                </button>
                <b>{quantity}</b>
                <button
                  type="button"
                  aria-label={`Add ${extra.label}`}
                  disabled={isPending || quantity >= 50}
                  onClick={() => updateQuantity(id, quantity + 1)}
                >
                  +
                </button>
              </div>
            </div>
          );
        })}
      </div>}
      {/* Live price while extras are being changed (owner, 2026-12-10): the price this visit will have once saved, next to
          its saved price. Shown only while the list is open or extras changed. */}
      {(extrasOpen || extrasChanged) && (
        <p className="bcr-v10-extras-price" aria-live="polite">
          {priceKept && extrasDeltaCents !== 0
            ? <><span>Price</span><strong>Stays {formatCents(savedPriceCents)}: a manual price is set. Use Edit price to change it.</strong></>
            : pendingTotalCents !== null
            ? <><span>New price for {opened ? "this visit" : "the first visit"}</span><strong>{formatCents(pendingTotalCents)} <small>(was {formatCents(savedPriceCents)})</small></strong></>
            : <><span>Price</span><strong>{formatCents(savedPriceCents)} {opened ? "this visit" : "first visit"}</strong></>}
        </p>
      )}
      {appointmentExtras && (extrasOpen || extrasChanged) && <fieldset className="bcr-extras-scope" aria-label="Which appointments get these extras" disabled={isPending}>
        <label><input type="radio" name="bcr-extras-scope" checked={extrasScope === "visit"} onChange={() => setExtrasScope("visit")} /> This appointment only</label>
        <label><input type="radio" name="bcr-extras-scope" checked={extrasScope === "future"} onChange={() => setExtrasScope("future")} /> This and future appointments</label>
      </fieldset>}
      {/* The existing price editor, unchanged (same field, same choice, saved by "Save changes"). It is only folded
          away until "Edit price" is tapped, and stays open while it holds an unsaved price. */}
      <div hidden={!priceOpen} className="bcr-v10-price-editor">
      <NativeBookingAmountEditor
        key={active.key}
        active={active}
        disabled={isPending || model.detailQuery.isFetching || model.scheduleSavePending}
        onAmountUpdated={model.refreshBookingAndFunnelQueries}
        saveControlRef={amountSaveControlRef}
        onSaveStateChange={onAmountSaveStateChange}
        onReload={async () => {
          const result = await model.detailQuery.refetch();
          if (result.error) throw result.error;
          model.refreshBookingAndFunnelQueries();
        }}
      />
      </div>
    </div>
  );
}

// ───────────── Notes (owner, 2026-11-30): one compact section; each kind saved on its own, never with prices or extras ─────────────
const noteTime = (at: number | null | undefined) => at
  ? new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  : "";
const noteError = (error: unknown) => (error as { message?: string })?.message || "Please try again.";
const appointmentLabel = (date: string | null, time: string | null) => date ? `${displayDate(date)}${time ? ` · ${displayTime(time)}` : ""}` : "Appointment";
type NoteForm = "general" | "appointment" | "staff";
const noteName = (row: { label: string }) => row.label.endsWith(" note") ? row.label : `${row.label} note`;
/** Which note a row is, for Edit and Delete (owner, 2026-12-12). Customer notes can only be deleted. */
type NoteTargetRef = { type: "general" } | { type: "appointment"; jobId: number; source: "staff" | "ai"; at: number } | { type: "staff"; at: number } | { type: "customer" } | { type: "launch27" };
type NoteRow = { key: string; kind: "general" | "customer" | "imported" | "appointment" | "staff"; label: string; scope?: string; text: string; by?: string | null; at?: number | null;
  edited?: string | null; target?: NoteTargetRef; canEdit?: boolean; canDelete?: boolean; locked?: string };
function BookingNotesSection({ model, bookingId }: { model?: any; bookingId: number }) {
  const notesQuery = trpc.bookings.notes.useQuery({ bookingId }, { staleTime: 10_000 });
  const saveGeneral = trpc.bookings.saveGeneralInstructions.useMutation({ retry: false });
  const addAppointment = trpc.bookings.addAppointmentInstructions.useMutation({ retry: false });
  const addOffice = trpc.bookings.addOfficeNote.useMutation({ retry: false });
  const changeNote = trpc.bookings.changeNote.useMutation({ retry: false });
  const notes = notesQuery.data;
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [form, setForm] = useState<NoteForm | null>(null);
  const [generalMode, setGeneralMode] = useState<"add" | "edit">("add");
  const [text, setText] = useState("");
  const [jobId, setJobId] = useState<number | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setForm(null); setText(""); setJobId(null); setMessage(null); setShowAll(false); setEditing(null); }, [bookingId]);
  const upcoming = notes?.upcoming ?? [];
  const selectedJobId = upcoming.some(visit => visit.jobId === jobId) ? jobId : upcoming[0]?.jobId ?? null;
  const busy = saveGeneral.isPending || addAppointment.isPending || addOffice.isPending || changeNote.isPending;
  const open = (next: NoteForm) => {
    if (form === next) { setForm(null); return; }
    setForm(next); setMessage(null); setGeneralMode("add"); setText(""); setJobId(null); setEditing(null);
  };
  const chooseGeneralMode = (mode: "add" | "edit") => { setGeneralMode(mode); setText(mode === "edit" ? notes?.general.text ?? "" : ""); };
  // After a save the notes, and (for instructions) the Appointments list and Day Board rows, show the change at once.
  const done = (summary: string, appointments = true) => { setForm(null); setText(""); setMessage({ text: summary, error: false }); void notesQuery.refetch(); if (appointments) model?.refreshBookingAndFunnelQueries?.(); };
  const failed = (error: unknown) => { setMessage({ text: `Not saved: ${noteError(error)}`, error: true }); void notesQuery.refetch(); };
  const submit = async () => {
    if (!notes || busy) return;
    try {
      if (form === "general") {
        if (generalMode === "edit") {
          // Editing replaces the instructions: make removing existing lines a deliberate choice.
          const kept = new Set(text.split("\n").map(line => line.trim()).filter(Boolean));
          const removed = (notes.general.text ?? "").split("\n").map(line => line.trim()).filter(line => line && !kept.has(line));
          if (removed.length && !window.confirm(`This removes ${removed.length} existing line${removed.length === 1 ? "" : "s"} of the general instructions. Continue?`)) return;
        }
        const result = await saveGeneral.mutateAsync({ bookingId, text, expectedText: notes.general.text ?? null, append: generalMode === "add" });
        done(result.changed ? `General note saved${result.updatedVisits ? ` · ${result.updatedVisits} upcoming appointment${result.updatedVisits === 1 ? "" : "s"} updated` : ""}.` : "No changes to save.");
      } else if (form === "appointment" && selectedJobId !== null) {
        const result = await addAppointment.mutateAsync({ bookingId, jobId: selectedJobId, text });
        const visit = upcoming.find(row => row.jobId === result.jobId);
        done(`Appointment note saved for ${appointmentLabel(result.jobDate, visit?.time ?? null)}.`);
      } else if (form === "staff") {
        await addOffice.mutateAsync({ bookingId, text });
        done("Staff note saved.", false);
      }
    } catch (error) { failed(error); }
  };
  // Edit or delete one note (owner, 2026-12-12): saved at once; the notes, the Appointments list, the Day Board rows and the
  // assigned team's portal show the change straight away. A note someone else changed meanwhile is never overwritten.
  const saveEdit = async (row: NoteRow, nextText: string | null) => {
    if (!notes || busy || !row.target) return;
    try {
      const target = row.target;
      if (target.type === "general") {
        const result = await saveGeneral.mutateAsync({ bookingId, text: nextText ?? "", expectedText: notes.general.text ?? null, append: false });
        done(!result.changed ? "No changes to save." : nextText === null ? "General note deleted." : `General note saved${result.updatedVisits ? ` · ${result.updatedVisits} upcoming appointment${result.updatedVisits === 1 ? "" : "s"} updated` : ""}.`);
      } else {
        const result = await changeNote.mutateAsync(target.type === "appointment" ? { ...target, bookingId, expectedText: row.text, text: nextText }
          : target.type === "staff" ? { ...target, bookingId, expectedText: row.text, text: nextText }
          : target.type === "customer" ? { type: "customer", bookingId, expectedText: row.text }
          : { type: "launch27", bookingId, expectedText: row.text, text: nextText });
        done(!result.changed ? "No changes to save." : `${noteName(row)} ${nextText === null ? "deleted" : "saved"}.`, target.type !== "staff");
      }
      setEditing(null);
    } catch (error) { failed(error); }
  };
  const remove = (row: NoteRow) => {
    if (!window.confirm(row.kind === "customer" ? "Delete this customer note? It is removed from the booking and from today's and upcoming appointments."
      : row.kind === "staff" ? "Delete this staff note?" : row.kind === "appointment" ? "Delete this appointment note? That appointment will no longer show it."
      : `Delete this ${noteName(row).toLowerCase()}? Today's and upcoming appointments will no longer show it.`)) return;
    void saveEdit(row, null);
  };
  const startEdit = (row: NoteRow) => { setForm(null); setMessage(null); setEditing({ key: row.key, text: row.text }); };
  const PAST = "Past appointment · locked";
  const rows: NoteRow[] = !notes ? [] : [
    ...(notes.general.text ? [{ key: "general", kind: "general" as const, label: "General", scope: "All upcoming appointments", text: notes.general.text, by: notes.general.updatedBy, at: notes.general.updatedAt,
      target: { type: "general" as const }, canEdit: true, canDelete: true }] : []),
    ...notes.customerNotes.map((note, index) => ({ key: `customer-${index}`, kind: "customer" as const, label: "Customer note", scope: "From the booking", text: note,
      target: { type: "customer" as const }, canEdit: false, canDelete: notes.customerNotesDeletable,
      locked: notes.customerNotesDeletable ? undefined : "Made in the office booking form · cannot be deleted here" })),
    ...(notes.launch27StaffNotes ? [{ key: "imported", kind: "imported" as const, label: "Launch27 note", scope: "Imported", text: notes.launch27StaffNotes,
      edited: notes.launch27Edited ? `Edited by ${notes.launch27Edited.by}` : null, target: { type: "launch27" as const }, canEdit: true, canDelete: true }] : []),
    ...[...notes.appointments.map((entry, index) => ({ key: `a-${entry.jobId}-${entry.source}-${entry.at}-${index}`, kind: "appointment" as const, label: "Appointment",
        scope: appointmentLabel(entry.jobDate, entry.jobTime), text: entry.text, by: entry.source === "ai" ? `${entry.by} (booking change)` : entry.by, at: entry.at,
        edited: entry.edited ? `Edited by ${entry.edited.by}` : null, target: { type: "appointment" as const, jobId: entry.jobId, source: entry.source, at: entry.at },
        canEdit: entry.changeable, canDelete: entry.changeable, locked: entry.changeable ? undefined : PAST })),
      ...notes.office.map((entry, index) => ({ key: `s-${entry.at}-${index}`, kind: "staff" as const, label: "Staff", text: entry.text, by: entry.by, at: entry.at,
        edited: entry.edited ? `Edited by ${entry.edited.by}` : null, target: { type: "staff" as const, at: entry.at }, canEdit: true, canDelete: true }))]
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
  ];
  const LIMIT = 5;
  const shown = showAll ? rows : rows.slice(0, LIMIT);
  const canSubmit = !busy && (form !== "appointment" || selectedJobId !== null)
    && (form === "general" && generalMode === "edit" ? text.trim() !== (notes?.general.text ?? "").trim() : text.trim().length > 0);
  return (
    <section className="bcr-editor-section bcr-notes" aria-label="Booking notes">
      <div className="bcr-notes-head">
        <small>NOTES</small>
        <div className="bcr-notes-buttons" role="group" aria-label="Add a note">
          <button type="button" aria-pressed={form === "general"} disabled={!notes} onClick={() => open("general")}><Plus size={13} />General note</button>
          <button type="button" aria-pressed={form === "appointment"} disabled={!notes || upcoming.length === 0}
            title={notes && upcoming.length === 0 ? "This booking has no upcoming appointments (today or later) to add a note to." : undefined} onClick={() => open("appointment")}><Plus size={13} />Appointment note{notes && upcoming.length === 0 ? <small> · none upcoming</small> : null}</button>
          <button type="button" aria-pressed={form === "staff"} disabled={!notes} onClick={() => open("staff")}><Lock size={12} />Staff note</button>
        </div>
      </div>
      {form && notes && (
        <div className={`bcr-notes-form ${form}`} role="group" aria-label={form === "general" ? "General note" : form === "appointment" ? "Appointment note" : "Staff note"}>
          {form === "general" && (
            <div className="bcr-notes-modes" role="radiogroup" aria-label="General note mode">
              <button type="button" role="radio" aria-checked={generalMode === "add"} onClick={() => chooseGeneralMode("add")}>Add a line</button>
              <button type="button" role="radio" aria-checked={generalMode === "edit"} disabled={!notes.general.text} onClick={() => chooseGeneralMode("edit")}>Edit all</button>
              <span>Applies to all upcoming appointments</span>
            </div>
          )}
          {form === "appointment" && (
            <select value={selectedJobId ?? ""} disabled={busy} aria-label="Appointment" onChange={event => setJobId(Number(event.target.value))}>
              {upcoming.map(visit => (
                <option key={visit.jobId} value={visit.jobId}>{appointmentLabel(visit.date, visit.time)}{visit.teamName ? ` · ${visit.teamName}` : ""}</option>
              ))}
            </select>
          )}
          {form === "staff" && <span className="bcr-notes-private"><Lock size={10} />Private · staff only, never shown to cleaners or the customer</span>}
          <textarea autoFocus rows={form === "general" && generalMode === "edit" ? 6 : 4} value={text} disabled={busy}
            maxLength={form === "general" ? 4000 : form === "appointment" ? 1000 : 2000}
            aria-label={form === "general" ? (generalMode === "edit" ? "Edit general instructions" : "New general instruction") : form === "appointment" ? "Note for this appointment" : "New staff note"}
            placeholder={form === "general" ? "e.g. Use the side door." : form === "appointment" ? "e.g. Please also clean inside the oven." : "e.g. Customer prefers a call, not a text."}
            onChange={event => setText(event.target.value)} />
          <div className="bcr-notes-actions">
            <button type="button" className="primary" disabled={!canSubmit} onClick={submit}>{busy ? "Saving…" : "Save"}</button>
            <button type="button" disabled={busy} onClick={() => { setForm(null); setText(""); }}>Cancel</button>
          </div>
        </div>
      )}
      {message && <p className={message.error ? "bcr-notes-error" : "bcr-notes-saved"} role={message.error ? "alert" : "status"}>{message.text}</p>}
      {notesQuery.isLoading ? <p className="bcr-notes-empty">Loading notes…</p>
        : notesQuery.isError || !notes ? <p className="bcr-notes-error">Notes could not be loaded. Close and reopen the booking.</p>
        : rows.length === 0 ? <p className="bcr-notes-empty">No notes yet.</p>
        : <ul className="bcr-notes-list" aria-label="Notes">
          {shown.map(row => (
            <li key={row.key} className={`bcr-note ${row.kind}`}>
              <div className="bcr-note-meta">
                <span className={`bcr-note-type ${row.kind}`}>{row.kind === "staff" && <Lock size={9} />}{row.label}</span>
                {row.kind === "staff" && <span className="bcr-note-private">Private</span>}
                {row.scope && <span className={row.kind === "appointment" ? "bcr-note-when" : "bcr-note-scope"}>{row.scope}</span>}
                {(row.by || row.at) && <span className="bcr-note-by">{[row.by, noteTime(row.at)].filter(Boolean).join(" · ")}</span>}
                {(row.canEdit || row.canDelete) && editing?.key !== row.key && (
                  <span className="bcr-note-tools">
                    {row.canEdit && <button type="button" disabled={busy} aria-label={`Edit ${noteName(row).toLowerCase()}`} title="Edit" onClick={() => startEdit(row)}><Pencil size={12} /></button>}
                    {row.canDelete && <button type="button" disabled={busy} aria-label={`Delete ${noteName(row).toLowerCase()}`} title="Delete" onClick={() => remove(row)}><Trash2 size={12} /></button>}
                  </span>
                )}
              </div>
              {editing?.key === row.key ? (
                <div className="bcr-note-edit" role="group" aria-label={`Edit ${noteName(row).toLowerCase()}`}>
                  <textarea autoFocus rows={Math.min(8, Math.max(3, editing.text.split("\n").length + 1))} value={editing.text} disabled={busy}
                    maxLength={row.kind === "appointment" ? 1000 : row.kind === "staff" ? 2000 : 4000} aria-label={`${noteName(row)} text`}
                    onChange={event => setEditing({ key: row.key, text: event.target.value })} />
                  <div className="bcr-notes-actions">
                    <button type="button" className="primary" disabled={busy || !editing.text.trim() || editing.text.trim() === row.text.trim()} onClick={() => void saveEdit(row, editing.text)}>{busy ? "Saving…" : "Save"}</button>
                    <button type="button" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                </div>
              ) : <p>{row.text}</p>}
              {(row.edited || row.locked) && <small className="bcr-note-foot">{[row.edited, row.locked].filter(Boolean).join(" · ")}</small>}
            </li>
          ))}
        </ul>}
      {rows.length > LIMIT && <button type="button" className="bcr-notes-more" onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show all ${rows.length} notes`}</button>}
    </section>
  );
}

// ───────────── Appointments (the booking's Day Board visit records; read-only) ─────────────
const APPOINTMENT_STATE: Record<string, string> = {
  scheduled: "Scheduled", past: "Past · not marked completed", completed: "Completed",
  skipped: "Skipped", cancelled: "Cancelled", rescheduled: "Rescheduled",
};
const appointmentRowLabel = (appointment: { state: string; bookingVisit: boolean }) =>
  appointment.state === "scheduled" || appointment.state === "past"
    ? (appointment.bookingVisit ? "First visit" : "Recurring visit")
    : APPOINTMENT_STATE[appointment.state] ?? appointment.state;
// Appointment instructions, compact (owner, 2026-12-01): the booking's shared notes are shown once (Notes section); each
// appointment shows one line and "See note" opens exactly what the team sees. Only what is special to this appointment is
// previewed. Display only: the stored instructions and what the cleaners receive are unchanged.
const instructionLines = (text: string | null | undefined) => (text ?? "").split("\n").map(line => line.trim()).filter(Boolean);
function AppointmentInstructions({ text, general, recorded }: { text: string | null; general: string | null; recorded: string[] }) {
  const [open, setOpen] = useState(false);
  const all = instructionLines(text);
  if (!all.length) return <p><span>Instructions</span><em className="bcr-appt-none">None</em></p>;
  const shared = new Set(instructionLines(general));
  const shown = new Set(recorded.flatMap(note => instructionLines(note)));
  const own = all.filter(line => !shared.has(line) && !shown.has(line));
  const sharedCount = all.filter(line => shared.has(line)).length;
  const summary = sharedCount && own.length ? "Booking notes + appointment note" : sharedCount ? "Standard booking notes" : own.length ? "Appointment note" : "Appointment notes below";
  return (
    <div className="bcr-appt-notes">
      <span>Instructions</span>
      <div>
        <div className="bcr-appt-summary">
          <em>{summary}</em>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide" : "See note"}</button>
        </div>
        {!open && own.length > 0 && <p className="bcr-appt-own" title={own.join("\n")}>{own.join(" · ")}</p>}
        {open && <div className="bcr-appt-full" aria-label="Instructions the team sees">{all.map((line, index) => <span key={index} className={shared.has(line) ? "" : "own"}>{line}</span>)}</div>}
      </div>
    </div>
  );
}
function AppointmentItem({ appointment, highlighted, onReinstate, general, bookingId }: { appointment: any; highlighted: boolean; onReinstate?: (jobId: number) => void; general?: string | null; bookingId?: number }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { if (highlighted) ref.current?.scrollIntoView?.({ block: "nearest" }); }, [highlighted]);
  return (
    <article ref={ref} className={`bcr-appointment state-${appointment.state}${highlighted ? " highlighted" : ""}`} aria-current={highlighted ? "true" : undefined}>
      <header>
        <strong>{displayDate(appointment.date)}{appointment.time ? ` · ${displayTime(appointment.time)}` : ""}</strong>
        <span className={`bcr-appointment-state ${appointment.state}`}>{APPOINTMENT_STATE[appointment.state] ?? appointment.state}</span>
        {onReinstate && (appointment.state === "cancelled" || appointment.state === "skipped") && (
          <button type="button" className="bcr-appointment-reinstate" onClick={() => onReinstate(appointment.jobId)}>Reinstate</button>
        )}
      </header>
      {highlighted && <small className="bcr-appointment-selected">Selected appointment</small>}
      <p><span>Team</span>{appointment.teamName ?? "Unassigned"}{appointment.bookingVisit ? " · booking's first visit" : ""}</p>
      <AppointmentInstructions text={appointment.instructions} general={general ?? null}
        recorded={appointment.changes.filter((change: any) => change.kind === "update_instructions").map((change: any) => String(change.label).replace(/^Instructions added: /, "").replace(/ \(this and future appointments\)$/, ""))} />
      {appointment.changes.filter((change: any) => change.kind === "update_instructions").map((change: any, index: number) => (
        <p key={`note-${change.at}-${index}`} className="bcr-appointment-note">
          <span>Note</span>{String(change.label).replace(/^Instructions added: /, "")} · {change.by}, {new Date(change.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
        </p>
      ))}
      {appointment.changes.filter((change: any) => change.kind !== "update_instructions").map((change: any, index: number) => (
        <p key={`${change.at}-${index}`} className="bcr-appointment-change">
          {change.label} · booking change by {change.by}, {new Date(change.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
          {change.verified ? " · verified" : " · not verified yet"}
        </p>
      ))}
    </article>
  );
}
function BookingAppointmentsSection({ model, onReinstate }: { model: any; onReinstate?: (jobId: number) => void }) {
  const query = model.appointmentsQuery;
  const highlighted: number | null = model.activeAppointmentJobId ?? null;
  const [showPast, setShowPast] = useState(false);
  const list: any[] = query.data?.appointments ?? [];
  const today: string = query.data?.today ?? "";
  const upcoming = list.filter(appointment => appointment.date >= today);
  const past = list.filter(appointment => appointment.date < today).reverse();
  const pastShown = showPast || past.some(appointment => appointment.jobId === highlighted);
  // Shorter drawer (owner, 2026-12-01): the selected (or next) appointment; the others behind "Show all upcoming".
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const focus = upcoming.find(appointment => appointment.jobId === highlighted) ?? upcoming.find(appointment => appointment.state === "scheduled") ?? upcoming[0] ?? null;
  const visibleUpcoming = showAllUpcoming || !focus ? upcoming : [focus];
  // The booking's shared notes (customer's notes + general note), shown once in the Notes section.
  const general = [...(Array.isArray(model.active?.specialRequestNotes) ? model.active.specialRequestNotes : []), model.active?.companyNotes ?? ""].filter(Boolean).join("\n") || null;
  return (
    <section className="bcr-editor-section bcr-appointments" aria-label="Appointments">
      <div className="bcr-section-title"><div><small>APPOINTMENTS</small><h3>Each visit, as on the Day Board</h3></div></div>
      <p className="bcr-appointments-note">Date, time, team, instructions and status here belong to each appointment. The booking details below are the booking's defaults.</p>
      {query.isLoading ? <p className="bcr-home-line">Loading appointments…</p>
        : query.isError ? <p className="bcr-home-line">Appointments could not be loaded. Close and reopen the booking.</p>
        : list.length === 0 ? <p className="bcr-home-line">No appointments scheduled yet.</p>
        : <>
          <small className="bcr-appointments-group">{showAllUpcoming || upcoming.length <= 1 || focus?.jobId === highlighted ? "Upcoming" : "Next appointment"}</small>
          {visibleUpcoming.length ? visibleUpcoming.map(appointment => <AppointmentItem key={appointment.jobId} appointment={appointment} highlighted={appointment.jobId === highlighted} onReinstate={onReinstate} general={general} bookingId={model.active?.id} />)
            : <p className="bcr-home-line">No upcoming appointments.</p>}
          {upcoming.length > 1 && (
            <button type="button" className="bcr-appointments-toggle" aria-expanded={showAllUpcoming} onClick={() => setShowAllUpcoming(!showAllUpcoming)}>
              {showAllUpcoming ? "Show only the next appointment" : `Show all upcoming appointments (${upcoming.length})`}
            </button>
          )}
          {past.length > 0 && (
            <button type="button" className="bcr-appointments-toggle" onClick={() => setShowPast(!pastShown)}>
              {pastShown ? "Hide past appointments" : `Show past appointments (${past.length})`}
            </button>
          )}
          {pastShown && past.map(appointment => <AppointmentItem key={appointment.jobId} appointment={appointment} highlighted={appointment.jobId === highlighted} onReinstate={onReinstate} general={general} bookingId={model.active?.id} />)}
        </>}
    </section>
  );
}

// Switching a recurring booking to one-time (owner, 2026-12-07): staff choose which upcoming appointment stays (the next
// one unless they pick another). The other upcoming appointments are cancelled; past and completed ones stay as they are.
const upcomingAppointments = (model: any): Array<{ jobId: number; date: string; time: string | null; teamName: string | null; amountCents: number | null }> =>
  (model.appointmentsQuery?.data?.appointments ?? []).filter((appointment: any) => appointment.state === "scheduled" && appointment.date >= (model.appointmentsQuery?.data?.today ?? ""));
function OneTimeDialog({ model, onClose }: { model: any; onClose: () => void }) {
  const upcoming = upcomingAppointments(model);
  const [jobId, setJobId] = useState<number | null>(upcoming[0]?.jobId ?? null);
  const others = upcoming.filter(appointment => appointment.jobId !== jobId).length;
  return (
    <Modal label="Switch to one-time?" onClose={onClose}>
      <label className="bcx-field">Appointment to keep
        <select value={jobId ?? ""} disabled={model.scheduleSavePending} onChange={event => setJobId(Number(event.target.value))}>
          {upcoming.map(appointment => <option key={appointment.jobId} value={appointment.jobId}>
            {appointmentLabel(appointment.date, appointment.time)}{appointment.teamName ? ` · ${appointment.teamName}` : ""}{appointment.amountCents != null ? ` · ${formatCents(appointment.amountCents)}` : ""}</option>)}
        </select>
      </label>
      <p className="bcx-consequence ends" role="note">
        {others ? `The other ${others} upcoming appointment${others === 1 ? " is" : "s are"} cancelled. ` : ""}This appointment keeps its date, time and price. Past and completed appointments stay as they are.
      </p>
      <footer className="bcx-actions">
        <button type="button" onClick={onClose}>Keep recurring</button>
        <button type="button" className="danger" disabled={jobId === null || model.scheduleSavePending}
          onClick={() => { model.updateActiveBookingSchedule({ recurrence: "one-time", keepJobId: jobId! }); onClose(); }}>Switch to one-time</button>
      </footer>
    </Modal>
  );
}

type DrawerTab = "overview" | "appointments" | "payments" | "notes" | "field" | "activity";

export function BookingDetailDrawer({ model, onCancel, onReinstate, onBookAgain, onReclean, openOn }: { model: any; onCancel?: () => void; onReinstate?: (bookingId: number, jobId: number | null) => void; onBookAgain?: (source: BookAgainSource) => void; onReclean?: (source: BookAgainSource) => void;
  /** A link opened this booking on one of its tabs (Baseboard Bookings, from the morning meeting's cards, 2026-12-20). */
  openOn?: { key: string; tab: string } | null }) {
  const { active } = model;
  const [commercialDraft, setCommercialDraft] = useState<{
    bookingKey: string;
    firstCleaningTotalCents: number | null;
    extras: Array<{ id: string; label: string; quantity: number }>;
    isSaveable: boolean;
    appointment?: { jobId: number; previous: Array<{ id: string; quantity: number }>; scope: "visit" | "future" } | null;
    pendingTotalCents?: number | null;
  } | null>(null);
  const amountSaveControlRef = useRef<NativeBookingAmountSaveControl | null>(null);
  const [amountSaveState, setAmountSaveState] = useState<NativeBookingAmountSaveState | null>(null);
  // Details / Activity (owner, 2026-11-30): each booking opens on its details.
  // Drawer V10 (owner, 2026-12-09): Overview, Appointments, Payments, Notes, Field management and Activity. Every booking
  // opens on its Overview. The tabs only arrange the existing sections; every section stays mounted (hidden when not shown).
  const [drawerTab, setDrawerTab] = useState<{ key: string | null; tab: DrawerTab }>(() => openOn ? { key: openOn.key, tab: openOn.tab as DrawerTab } : { key: null, tab: "overview" });
  const activityShown = Boolean(active) && active.source === "booking" && drawerTab?.key === active.key && drawerTab?.tab === "activity";
  const [editPriceFor, setEditPriceFor] = useState<string | null>(null);   // "Edit price" popup (owner, 2026-12-01)
  const [editDetailsFor, setEditDetailsFor] = useState<string | null>(null);   // "Edit details" popup: name, address, email (owner, 2026-12-16)
  const [priceOpenFor, setPriceOpenFor] = useState<string | null>(null);   // Overview "Edit price": unfolds the price editor (owner, 2026-12-10)
  const [oneTimeFor, setOneTimeFor] = useState<string | null>(null);   // "Switch to one-time" popup (owner, 2026-12-07)
  const [moveFor, setMoveFor] = useState<string | null>(null);   // "Move to LeadFlow" popup for a Launch27 job (owner, 2026-12-09)
  const [menuFor, setMenuFor] = useState<string | null>(null);   // Footer "Actions" menu (drawer V10)
  const [rescheduleFor, setRescheduleFor] = useState<string | null>(null);   // Actions "Reschedule" popup: the same date/time fields and Save schedule
  // Actions menu confirmations (owner, 2026-12-10): Skip / Unassign ask first in a popup; the action runs only on its button.
  const [confirmFor, setConfirmFor] = useState<{ key: string; kind: "skip" | "unassign" } | null>(null);
  const [dismissedSummary, setDismissedSummary] = useState<string | null>(null);   // A save message closed with its X (shows again when it changes)
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuOpen = Boolean(active) && menuFor === active.key;
  const rescheduleOpen = Boolean(active) && rescheduleFor === active.key;
  const confirmKind = active && confirmFor && confirmFor.key === active.key ? confirmFor.kind : null;
  // One save (owner, 2026-12-16). The Reschedule window only picks: Done keeps the pick, its X or Escape puts back what
  // was there when it opened. The drawer's one "Save changes" saves the new date/time with the extras and price, then the
  // drawer closes and a short note says what was saved. Closing the drawer with unsaved changes asks first.
  const rescheduleOpenedWith = useRef<{ date: string; time: string } | null>(null);
  useEffect(() => {
    if (rescheduleOpen) rescheduleOpenedWith.current = { date: model.rescheduleDate, time: model.rescheduleTime };
  }, [rescheduleOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeReschedule = (keep: boolean) => {
    const openedWith = rescheduleOpenedWith.current;
    if (!keep && openedWith) { model.setRescheduleDate(openedWith.date); model.setRescheduleTime(openedWith.time); }
    rescheduleOpenedWith.current = null;
    setRescheduleFor(null);
  };
  const [discardFor, setDiscardFor] = useState<string | null>(null);   // "Discard unsaved changes?" when closing the drawer
  const [savedNote, setSavedNote] = useState<string | null>(null);   // "Saved · …" after Save changes; fades by itself
  const savedNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (savedNoteTimer.current) clearTimeout(savedNoteTimer.current); }, []);
  const showSavedNote = (text: string) => {
    setSavedNote(text);
    if (savedNoteTimer.current) clearTimeout(savedNoteTimer.current);
    savedNoteTimer.current = setTimeout(() => setSavedNote(null), 4000);
  };
  const savedNoteView = savedNote
    ? <div className="bcr-saved-note" role="status"><Check size={15} aria-hidden="true" /><span>{savedNote}</span></div>
    : null;
  useEffect(() => {
    if (!menuOpen && !rescheduleOpen && !confirmKind) return;
    const outside = (event: MouseEvent) => { if (menuOpen && menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuFor(null); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setMenuFor(null); if (rescheduleOpen) closeReschedule(false); setConfirmFor(null); } };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [menuOpen, rescheduleOpen, confirmKind]);
  if (!active) return savedNoteView;
  const draftMatchesActiveBooking =
    active.source === "booking" && commercialDraft?.bookingKey === active.key;
  const activeCommercialDraft = draftMatchesActiveBooking
    ? commercialDraft
    : active.source === "booking"
      ? {
          bookingKey: active.key,
          firstCleaningTotalCents:
            active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents,
          extras: active.extras,
          isSaveable: true,
          appointment: null,
        }
      : null;
  // What "Save changes" would save (owner, 2026-12-16): extras/price, and a new date/time picked in the Reschedule window.
  const extrasKey = (extras: Array<{ id: string; quantity: number }>) =>
    JSON.stringify(extras.map(({ id, quantity }) => ({ id, quantity })).sort((a, b) => a.id.localeCompare(b.id)));
  const draftAppointment = activeCommercialDraft?.appointment;
  const detailsChanged = activeCommercialDraft ? (draftAppointment ? extrasKey(activeCommercialDraft.extras) !== extrasKey(draftAppointment.previous)
    : activeCommercialDraft.firstCleaningTotalCents !== (active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents) ||
    extrasKey(activeCommercialDraft.extras) !== extrasKey(active.extras ?? [])) : false;
  const detailsDirty = detailsChanged || Boolean(amountSaveState?.dirty);
  const canReschedule = (["leadflow", "booking", "funnel", "portal"] as const).includes(active.source);
  const selectedVisitInactive = Boolean(onReinstate && active.source === "booking" && model.activeAppointmentJobId != null
    && !["cancelled", "canceled"].includes(String(active.status).toLowerCase())
    && model.appointmentsQuery?.data?.appointments?.some((appointment: any) => appointment.jobId === model.activeAppointmentJobId
      && (appointment.state === "cancelled" || appointment.state === "skipped")));
  const scheduleDirty = canReschedule && Boolean(model.scheduleDirty);
  const hasUnsavedChanges = detailsDirty || scheduleDirty;
  const forgetDrafts = () => { setCommercialDraft(null); setAmountSaveState(null); setPriceOpenFor(null); setDiscardFor(null); };
  const requestClose = () => {
    if (hasUnsavedChanges) { setDiscardFor(active.key); return; }
    model.setActiveKey(null);
  };
  const discardAndClose = () => { model.resetReschedule?.(); forgetDrafts(); model.setActiveKey(null); };
  const opened = openedAppointment(active, model);
  // Payment follows the open appointment (owner, 2026-12-06; every appointment alike, 2026-12-07): its own payment buttons
  // (Pre-authorize → Charge / Release, at its price). A Cash App booking's first visit keeps its Cash App panel (unchanged).
  const openDatePaymentJobId: number | null = active.source === "booking" && model.activeAppointmentJobId != null
    && model.appointmentsQuery?.data?.appointments?.some((appointment: any) => appointment.jobId === model.activeAppointmentJobId
      && (active.paymentMethod !== "cashapp" || !appointment.bookingVisit))
    ? model.activeAppointmentJobId : null;
  const shownStatus = opened && (["completed", "skipped", "cancelled", "rescheduled"].includes(opened.state) || active.status === "completed") ? opened.state : active.status;
  const displayedFirstCleaningTotalCents =
    opened?.amountCents != null
      ? opened.amountCents
      : active.source === "booking" && (active.manualAmountRevision ?? 0) > 0
      ? active.firstCleaningTotalCents
      : draftMatchesActiveBooking
        ? commercialDraft.firstCleaningTotalCents
        : active.firstCleaningTotalCents;
  const displayedExtras = draftMatchesActiveBooking
    ? commercialDraft.extras
    : active.extras;
  const signoff = model.staffSignoffQuery.data;
  const drawerTabs: Array<{ tab: DrawerTab; label: string }> = [
    { tab: "overview", label: "Overview" },
    ...(active.source === "booking" ? [{ tab: "appointments" as const, label: "Appointments" }] : []),
    { tab: "payments", label: "Payments" },
    { tab: "notes", label: "Notes" },
    { tab: "field", label: "Field management" },
    ...(active.source === "booking" ? [{ tab: "activity" as const, label: "Activity" }] : []),
  ];
  const shownTab: DrawerTab = drawerTab?.key === active.key && drawerTabs.some(item => item.tab === drawerTab.tab) ? drawerTab.tab : "overview";
  const showTab = (tab: DrawerTab) => { setDrawerTab({ key: active.key, tab }); scrollRef.current?.scrollTo?.({ top: 0 }); };
  // The visit summary shows the appointment the drawer was opened from; otherwise the booking's requested date and time.
  const openedVisit = opened ? model.appointmentsQuery?.data?.appointments?.find((appointment: any) => appointment.jobId === opened.jobId) ?? null : null;
  const heroDate: string | null = opened ? opened.date : active.requestedLocalDate ?? null;
  const heroTime: string | null = opened ? openedVisit?.time ?? null : active.requestedLocalTime ?? null;
  // The booking's arrival window shows for the opened visit too (owner, 2026-12-10), when the visit starts at the window's
  // start; a visit moved to another time shows its exact time (same helper rule as the day list).
  const heroTimeLabel: string | null = !heroTime ? null
    : getBookingArrivalWindowLabel(heroTime, active.arrivalPreference) ?? displayTime(heroTime);
  const heroCaption = opened ? "Selected visit" : active.source === "booking" ? "Booking start (first visit)" : "Requested time";
  const heroTotalLabel = opened ? "Selected visit total" : active.source === "booking" ? "First visit total" : "Visit total";
  const priceShown = priceOpenFor === active.key || Boolean(amountSaveState?.dirty);
  const savedTotal = displayedFirstCleaningTotalCents === null ? "—" : `$${(displayedFirstCleaningTotalCents / 100).toFixed(2)}`;
  // While extras are changed and not saved yet, the price at the top and on the Service card is the price the save will
  // give (owner, 2026-12-10); Payment overview keeps the saved price.
  const pendingTotalCents: number | null = draftMatchesActiveBooking ? commercialDraft?.pendingTotalCents ?? null : null;
  const heroTotal = pendingTotalCents !== null ? `$${(pendingTotalCents / 100).toFixed(2)}` : savedTotal;
  const notSavedNote = pendingTotalCents !== null ? " · not saved yet" : "";
  const heroLine = [
    active.serviceName,
    active.migratedHomeLabel || (active.bedrooms === null || active.bathrooms === null ? null
      : `${active.bedrooms === 0 ? "Studio" : `${active.bedrooms} bed`} · ${active.bathrooms} bath`),
    active.recurrence ? labelRecurrence(active.recurrence) : null,
  ].filter(Boolean).join(" · ");
  // Same rule as the one-time popup's upcoming list (scheduled, today or later); kept inline so the drawer stays self-contained.
  const upcomingCount: number = active.source === "booking" ? (model.appointmentsQuery?.data?.appointments ?? [])
    .filter((appointment: any) => appointment.state === "scheduled" && appointment.date >= (model.appointmentsQuery?.data?.today ?? "")).length : 0;
  const tabIconPaths: Record<DrawerTab, string> = {   // the prototype's line icons, drawn inline
    overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    appointments: "M3 5h18v16H3z M7 3v4 M17 3v4 M3 10h18",
    payments: "M3 5h18v15H3z M3 10h18 M6 16h4",
    notes: "M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5",
    field: "M5 5h14v16H5z M9 3h6v4H9z M8 14l3 3 5-6",
    activity: "M3 12a9 9 0 1 0 3-7 M3 3v6h6 M12 7v5l3 2",
  };
  const sourceText = active.source === "leadflow" ? "Launch27 import" : active.source === "portal" ? "Service request"
    : active.source === "funnel" ? "Online booking" : active.reclean ? "Reclean" : "LeadFlow booking";
  // Cleaning instructions on Overview: the real note text (customer's booking notes, and a booking's general note), read-only.
  const instructionsText = [...(Array.isArray(active.specialRequestNotes) ? active.specialRequestNotes : []),
    active.source === "booking" ? active.companyNotes ?? "" : ""].filter(Boolean).join("\n");
  const statusTone = shownStatus === "lead" || shownStatus === "needs_attention" || shownStatus === "missing_from_launch27" ? "attention" : shownStatus === "payment_incomplete" ? "payment" : "";
  const statusPill = <span className={`bcr-detail-status ${statusTone}`}>{labelStatus(shownStatus)}</span>;
  return (
    <>
      <button
        type="button"
        className="ocr-drawer-backdrop"
        aria-label="Close booking detail"
        onClick={requestClose}
      />
      <aside
        className="ocr-detail-drawer bcr-workspace-detail"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bcr-detail-title"
      >
        <header className="bcr-workspace-detail-header bcr-v10-top">
          {/* Header redesign (owner, 2026-12-16): who (name, number, contact) on top, the selected visit below. Same actions. */}
          <div className="bcr-v10-identity">
            <span className="bcr-v10-avatar" aria-hidden="true">{initialsFor(active.customerName || "")}</span>
            <div className="bcr-v10-grow">
              <h2 id="bcr-detail-title">{active.customerName}{active.reclean && <span className="bcr-v10-reclean">Reclean</span>}</h2>
              <small className="bcr-v10-meta">{[active.publicNumber, sourceText].filter(Boolean).join(" · ")}</small>
            </div>
            {/* Edit details (owner, 2026-12-16): name, address and email of a LeadFlow booking; other records open Overview as before. */}
            <button type="button" className="bcr-v10-edit" onClick={() => active.source === "booking" ? setEditDetailsFor(active.key) : showTab("overview")}>
              <Pencil size={13} />Edit details
            </button>
            <button
              type="button"
              className="bcr-v10-close"
              aria-label="Close booking detail panel"
              onClick={requestClose}
            >
              <X size={18} />
            </button>
          </div>
          {/* Customer contact and address in the header (owner, 2026-12-10 / 2026-12-16); the same My Home link button as before, now a quiet "Copy portal link" action (owner, 2026-12-16). */}
          <div className="bcr-v10-contact">
            {active.customerPhone && <span className="bcr-v10-chip"><Phone size={12} />{active.customerPhone}</span>}
            <span className={`bcr-v10-chip${active.customerEmail ? "" : " is-empty"}`}><Mail size={12} />{active.customerEmail ?? "Email not entered yet"}</span>
            <span className={`bcr-v10-chip${active.address ? "" : " is-empty"}`}><MapPin size={12} />{active.address ?? "Address not entered yet"}</span>
            <button
              type="button"
              className="bcr-v10-portal"
              disabled={
                model.customerMagicLink.isPending ||
                !active.customerName ||
                !active.customerPhone
              }
              onClick={model.copyCustomerMagicLink}
              title={
                active.customerName && active.customerPhone
                  ? "Copy this customer's reusable one-year portal (My Home) link"
                  : "Customer name and phone number are required"
              }
            >
              <Link2 size={12} />{model.customerMagicLink.isPending ? "Copying…" : "Copy portal link"}
            </button>
          </div>
          <section className="bcr-v10-hero" aria-label="Visit summary">
            <div className="bcr-v10-hero-main">
              <div className={heroDate ? "bcr-v10-date is-cal" : "bcr-v10-date"} aria-hidden="true">
                {heroDate ? <>
                  <small>{new Date(`${heroDate}T12:00:00`).toLocaleDateString("en-US", { month: "short" }).toUpperCase()}</small>
                  <strong>{heroDate.slice(8, 10)}</strong>
                  <em>{new Date(`${heroDate}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" }).toUpperCase()}</em>
                </> : <CalendarDays size={20} />}
              </div>
              <div className="bcr-v10-grow">
                <small className="bcr-v10-caption">{heroCaption}{heroDate ? ` · ${displayDate(heroDate)}` : ""}</small>
                <div className="bcr-v10-hero-time">
                  <span className="bcr-v10-big">{heroTimeLabel ?? "Not selected yet"}</span>
                  {statusPill}
                </div>
                <div className="bcr-v10-hero-line">
                  <small>{heroLine || "Booking details in progress"}</small>
                  {active.source === "booking" && model.appointmentsQuery && (
                    <button type="button" className="bcr-v10-link" onClick={() => showTab("appointments")}>
                      {upcomingCount} upcoming visit{upcomingCount === 1 ? "" : "s"} ↗
                    </button>
                  )}
                </div>
                {scheduleDirty && (
                  <div className="bcr-v10-pending">
                    <span>Moving to <strong>{rescheduleWhenLabel(model.rescheduleDate, model.rescheduleTime)}</strong> · not saved yet</span>
                    <button type="button" className="bcr-v10-link" onClick={() => setRescheduleFor(active.key)}>Change</button>
                    <button type="button" className="bcr-v10-link" onClick={() => model.resetReschedule?.()}>Undo</button>
                  </div>
                )}
              </div>
              <div className="bcr-v10-hero-price">
                <div className="bcr-v10-big">{heroTotal}</div>
                <small>{heroTotalLabel}{notSavedNote}</small>
              </div>
            </div>
          </section>
        </header>
        <nav className="bcr-drawer-tabs bcr-v10-tabs" role="tablist" aria-label="Booking views">
          {drawerTabs.map(item => (
            <button type="button" role="tab" key={item.tab} aria-selected={shownTab === item.tab}
              className={shownTab === item.tab ? "active" : ""} onClick={() => showTab(item.tab)}>
              <svg className="bcr-v10-tab-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={tabIconPaths[item.tab]} /></svg> {item.label}
            </button>
          ))}
        </nav>
        {/* Owner, 2026-12-03: save messages (a failed team or booking save) also show here, not only behind the panel. */}
        {model.importSummary && model.importSummary !== dismissedSummary && (
          <div className="bcr-live-notice bcr-drawer-notice bcr-v10-toast" role="status">
            <span>{model.importSummary}</span>
            <button type="button" aria-label="Close message" onClick={() => setDismissedSummary(model.importSummary)}><X size={14} /></button>
          </div>
        )}
        <div ref={scrollRef} className="ocr-detail-drawer-scroll bcr-workspace-detail-scroll bcr-v10-content">
          {activityShown ? <BookingActivityPanel bookingId={active.id} /> : <>
          <div role="tabpanel" className="bcr-v10-panel" aria-label="Overview" hidden={shownTab !== "overview"}>
          {/* One details sheet (owner, 2026-12-10): label column on the left, value in the middle, action on the right. Layout only. */}
          <div className="bcr-v10-sheet">
          <section className="bcr-editor-section bcr-v10-instructions">
            <div className="bcr-v10-section-head">
              <h3 className="bcr-v10-label">Instructions</h3>
              <button type="button" className="bcr-v10-link" onClick={() => showTab("notes")}>View notes ↗</button>
            </div>
            {instructionsText
              ? <p className="bcr-v10-instructions-text">{instructionsText}</p>
              : <p className="bcr-v10-empty-line">No cleaning instructions recorded.</p>}
          </section>
          {/* One compact Service card (owner, 2026-12-10): service, home size, extras and the price shown once. */}
          <section className="bcr-editor-section bcr-v10-service" aria-label="Service">
            <div className="bcr-v10-service-head">
              <div className="bcr-v10-grow">
                <small className="bcr-v10-caption bcr-v10-label">Service</small>
                <h3>{active.serviceName ?? "Booking details in progress"}</h3>
                <p className="bcr-home-line">
                  {active.migratedHomeLabel
                    ? active.migratedHomeLabel
                    : active.bedrooms === null || active.bathrooms === null
                    ? "Room details not entered yet"
                    : `${active.bedrooms === 0 ? "Studio" : `${active.bedrooms} ${active.bedrooms === 1 ? "bedroom" : "bedrooms"}`} · ${active.bathrooms} ${Number(active.bathrooms) === 1 ? "bathroom" : "bathrooms"}`}
                </p>
              </div>
              <div className="bcr-v10-service-price">
                <strong>{heroTotal}</strong>
                <small>
                  {opened ? "this visit" : active.source === "booking" ? "first visit" : "visit"}{notSavedNote}
                  {active.source === "booking" && <> · <button type="button" className="bcr-v10-link" aria-expanded={priceShown} onClick={() => setPriceOpenFor(priceShown ? null : active.key)}>{priceShown ? "Hide price" : "Edit price"}</button></>}
                </small>
              </div>
            </div>
            {active.source === "booking" ? (
              <NativeBookingCommercialEditor
                active={active}
                model={model}
                onDraftChange={setCommercialDraft}
                amountSaveControlRef={amountSaveControlRef}
                onAmountSaveStateChange={setAmountSaveState}
                priceOpen={priceShown}
              />
            ) : (
              <div className="bcr-v10-extras-row">
                <span className="bcr-v10-extras-label">Extras</span>
                <div className="bcr-v10-chips">
                  {displayedExtras.length
                    ? displayedExtras.map((extra: any) => <span key={extra.id} className="bcr-v10-chip">{extra.label}{extra.quantity > 1 ? ` × ${extra.quantity}` : ""}</span>)
                    : <span className="bcr-v10-chip bcr-v10-chip-empty">None</span>}
                </div>
              </div>
            )}
          </section>
          <section className="bcr-editor-section bcr-v10-frequency" aria-label="Frequency">
            <small className="bcr-v10-label">Frequency</small>
            {active.source === "leadflow" ? (
              <div className="bcr-choice-grid">
                {(
                  [
                    "One time",
                    "Weekly",
                    "Bi-weekly",
                    "Tri-weekly",
                    "Four-weekly",
                    "Monthly",
                  ] as const
                ).map(frequency => (
                  <button
                    type="button"
                    key={frequency}
                    className={
                      active.recurrence
                        ?.toLowerCase()
                        .replace(/-/g, "")
                        .startsWith(frequency.toLowerCase().replace("-", ""))
                        ? "choice-active"
                        : ""
                    }
                    disabled={model.updateLeadflowJob.isPending}
                    onClick={() =>
                      model.updateLeadflowJob.mutate(
                        { jobId: active.id, frequency },
                        { onSuccess: model.refreshBookingAndFunnelQueries }
                      )
                    }
                  >
                    {frequency}
                  </button>
                ))}
              </div>
            ) : active.source === "booking" ? (
              <div className="bcr-choice-grid">
                {(["one-time", "weekly", "biweekly", "triweekly", "fourweekly", "monthly"] as const).map(
                  frequency => (
                    <button
                      type="button"
                      key={frequency}
                      className={
                        active.recurrence === frequency ? "choice-active" : ""
                      }
                      onClick={() =>
                        frequency === "one-time" && active.recurrence !== "one-time" && upcomingAppointments(model).length
                          ? setOneTimeFor(active.key)
                          : model.updateActiveBookingSchedule({
                          recurrence: frequency,
                        })
                      }
                    >
                      {labelRecurrence(frequency)}
                    </button>
                  )
                )}
              </div>
            ) : (
              <div className="bcr-choice-grid">
                <button type="button" className="choice-active" disabled>
                  {active.recurrence
                    ? labelRecurrence(active.recurrence)
                    : "Not selected"}
                </button>
              </div>
            )}
            <p className="bcr-editor-hint">
              {active.source === "leadflow"
                ? "The selected interval creates the next LeadFlow job at end of the service day."
                : active.source === "booking"
                  ? active.recurrence === "one-time"
                    ? "One-time service. Select a cadence to begin recurring visits."
                    : `Future visits use the ${labelRecurrence(active.recurrence)} cadence.`
                  : !active.recurrence
                    ? "Preference not entered yet."
                    : active.recurrence === "one-time"
                      ? "One-time request."
                      : "No future visits were created. Confirm the recurring plan during review."}
            </p>
          </section>
          {/* One-line team card (owner, 2026-12-10): same dropdown and same portal-link button, side by side. */}
          <section className="bcr-editor-section bcr-v10-team" aria-label="Team">
            {/* The appointment's own team (owner, 2026-12-12): the appointment the drawer was opened from, else the next one. */}
            <small className="bcr-v10-label" title={active.source === "booking" ? "The appointment's own team. Each appointment's team is shown under Appointments." : undefined}>
              {active.source === "booking" ? "Team" : "Assigned team"}
            </small>
            {active.source === "booking" ? (
              <label className="bcr-team-assignment-picker">
                <span>
                  <i
                    style={{
                      background: active.assignedTeamName
                        ? avatarColorFor(active.assignedTeamName)
                        : "#353535",
                    }}
                  >
                    {active.assignedTeamName
                      ? initialsFor(active.assignedTeamName)
                      : "?"}
                  </i>
                  <strong>
                    {active.assignedTeamName ??
                      (active.teamAppointment === "loading"
                        ? "Loading…"
                        : active.teamAppointment
                          ? "Unassigned"
                          : "Choose a cleaning team")}
                  </strong>
                  {/* ★ Preferred / ⊘ Don't send next to the name (owner's demo, 2026-12-27). */}
                  <BookingTeamWishTag bookingId={active.id} assignedTeamId={active.assignedTeamId ?? null} />
                  <small data-saving={model.assignBookingTeam.isPending ? "true" : undefined}>
                    {model.assignBookingTeam.isPending
                      ? "Saving assignment…"
                      : active.teamAppointment === "loading"
                        ? "Loading appointments…"
                        : active.teamAppointment
                          ? `${active.teamAppointment.next ? "Next appointment" : "This appointment"} · ${appointmentLabel(active.teamAppointment.date, active.teamAppointment.time)}`
                          : active.assignedTeamName
                            ? "Native booking assignment"
                            : "Select an active team"}
                  </small>
                </span>
                <select
                  aria-label="Assign cleaning team"
                  value={active.assignedTeamId ?? ""}
                  disabled={
                    model.assignBookingTeam.isPending ||
                    active.teamAppointment === "loading" ||
                    model.bookingTeamsQuery.isLoading ||
                    model.bookingTeams.length === 0
                  }
                  onChange={event =>
                    model.assignActiveBookingTeam(Number(event.target.value))
                  }
                >
                  <option value="" disabled>
                    {model.bookingTeamsQuery.isLoading
                      ? "Loading teams…"
                      : model.bookingTeams.length
                        ? "Choose a team"
                        : "No active teams"}
                  </option>
                  {active.assignedTeamId &&
                    !model.bookingTeams.some(
                      (team: any) => team.id === active.assignedTeamId
                    ) && (
                      <option value={active.assignedTeamId} disabled>
                        {active.assignedTeamName}
                      </option>
                    )}
                  {model.bookingTeams.map((team: any) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <button type="button" className="bcr-team-option active" disabled>
                <i
                  style={{
                    background: active.assignedTeamName
                      ? avatarColorFor(active.assignedTeamName)
                      : "#353535",
                  }}
                >
                  {active.assignedTeamName
                    ? initialsFor(active.assignedTeamName)
                    : "?"}
                </i>
                <span>
                  <strong>{active.assignedTeamName ?? "Unassigned"}</strong>
                  <small>
                    {active.assignedTeamName
                      ? "Launch27 assignment"
                      : "No team assigned"}
                  </small>
                </span>
              </button>
            )}
            {(active.source === "booking" || active.source === "leadflow") && (
              <BookingTeamMagicLink
                key={`${active.key}:${active.assignedTeamId ?? "unassigned"}:${active.source === "booking" && (model.assignBookingTeam.isPending || model.detailQuery.isFetching) ? "refreshing" : "ready"}`}
                source={active.source}
                id={active.id}
                jobId={active.source === "booking" && active.teamAppointment && active.teamAppointment !== "loading" ? active.teamAppointment.jobId : undefined}
                assignedTeamName={active.assignedTeamName}
                assignmentVersionRef={model.teamPortalLinkVersion}
                disabled={active.source === "booking" && (model.assignBookingTeam.isPending || model.detailQuery.isFetching)}
              />
            )}
            {/* The customer's preferred team (owner-approved 2026-12-25): right under the assigned team, red when different. */}
            {active.source === "booking" && (
              <BookingPreferredTeam bookingId={active.id} assignedTeamId={active.assignedTeamId ?? null} teams={model.bookingTeams}
                avatar={name => ({ initials: initialsFor(name), color: avatarColorFor(name) })}
                onAssignTeam={teamId => model.assignActiveBookingTeam(teamId)}
                assignDisabled={model.assignBookingTeam.isPending || active.teamAppointment === "loading"} />
            )}
          </section>
          </div>
          </div>
          {active.source === "booking" && (
          <div role="tabpanel" className="bcr-v10-panel" aria-label="Appointments" hidden={shownTab !== "appointments"}>
          {onBookAgain && (
            <div className="bcr-v10-section-head bcr-v10-panel-head">
              <small>APPOINTMENTS</small>
              <button type="button" className="bcr-v10-link" onClick={() => onBookAgain({ bookingId: active.id })}>+ Book again</button>
              {onReclean && <button type="button" className="bcr-v10-link" onClick={() => onReclean({ bookingId: active.id })}>+ Reclean</button>}
            </div>
          )}
          {active.source === "booking" && model.appointmentsQuery && <BookingAppointmentsSection model={model} onReinstate={onReinstate ? jobId => onReinstate(active.id, jobId) : undefined} />}
          </div>
          )}
          <div role="tabpanel" className="bcr-v10-panel" aria-label="Payments" hidden={shownTab !== "payments"}>
          <section className="bcr-editor-section bcr-v10-pay-overview">
            <div className="bcr-v10-section-head">
              <small>PAYMENT OVERVIEW</small>
              {active.source === "booking" && (
                <button type="button" className="bcr-edit-price" onClick={() => setEditPriceFor(active.key)}>Edit price</button>
              )}
            </div>
            <div className="bcr-v10-pay-total">
              <small>{heroTotalLabel}</small>
              <strong>{savedTotal}</strong>
              {heroDate && <small>{displayDate(heroDate)}{heroTimeLabel ? ` · ${heroTimeLabel}` : ""}</small>}
            </div>
          </section>
          <section className="bcr-editor-section">
            <small>PAYMENT</small>
            {active.source === "booking" && active.billedThroughLaunch27 && (
              <p className="bcr-defaults-note bcr-payment-scope-note" role="note" data-billed-through-launch27="true">
                <strong>Billed through Launch27.</strong> This booking was migrated from Launch27, which still preauthorizes and charges each visit. Mirror any LeadFlow reschedule, skip, cancellation or price change in Launch27 before charging there, and don't use LeadFlow payment links or invoices for it.
              </p>
            )}
            {openDatePaymentJobId != null ? (<>
              <VisitPaymentActions bookingId={active.id} jobId={openDatePaymentJobId} paymentMethod={active.paymentMethod}
                priceCents={model.appointmentsQuery?.data?.appointments?.find((appointment: any) => appointment.jobId === openDatePaymentJobId)?.amountCents ?? null} />
              {active.paymentMethod !== "cashapp" && active.firstCleaningTotalCents !== null && (
                <BookingPaymentActions
                  holdOnly
                  bookingId={active.id}
                  totalCents={active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents}
                  holdTotalCents={active.firstCleaningTotalCents}
                  paymentStatus={active.paymentStatus}
                  paymentMethod={active.paymentMethod}
                />
              )}
            </>) : <>{active.source === "leadflow" ? (
              <div
                className={
                  active.paymentStatus === "card_on_file"
                    ? "bcr-card-panel"
                    : "bcr-card-panel missing"
                }
              >
                <CreditCard />
                <div>
                  <strong>
                    {active.paymentStatus === "card_on_file"
                      ? `${active.paymentBrand ?? "Card"}${active.paymentLast4 ? ` •••• ${active.paymentLast4}` : " on file"}`
                      : "No card on file"}
                  </strong>
                  <p>
                    Imported from Launch27. Payment actions remain unchanged.
                  </p>
                </div>
              </div>
            ) : active.source === "booking" &&
              active.paymentMethod === "cashapp" &&
              active.paymentStatus === "captured" &&
              active.firstCleaningTotalCents !== null ? (
              <BookingPaymentActions
                bookingId={active.id}
                totalCents={active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents}
                paymentStatus={active.paymentStatus}
                paymentMethod={active.paymentMethod}
              />
            ) : active.source === "booking" &&
              active.paymentMethod === "cashapp" ? (
              <div className="bcr-card-panel">
                <CreditCard />
                <div>
                  <strong>Cash App</strong>
                  <p>
                    {active.paymentStatus === "charge_pending"
                      ? "Cash App payment is in progress."
                      : "Cash App payment has not been completed."}
                  </p>
                </div>
              </div>
            ) : active.source === "booking" &&
              active.paymentMethod === "invoice" ? (
              <div className="bcr-card-panel">
                <CreditCard />
                <div>
                  <strong>{labelPaymentMethod(active.paymentMethod)}</strong>
                  <p>Collection after service. No card is required.</p>
                </div>
              </div>
            ) : active.source === "booking" &&
              active.firstCleaningTotalCents !== null ? (
              <BookingPaymentActions
                bookingId={active.id}
                totalCents={active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents}
                    holdTotalCents={active.firstCleaningTotalCents}
                paymentStatus={active.paymentStatus}
                paymentMethod={active.paymentMethod}
              />
            ) : model.portalPaymentAvailable &&
              active.firstCleaningTotalCents !== null ? (
              <PortalRequestPaymentActions
                requestId={active.id}
                totalCents={active.firstCleaningTotalCents}
                onPaymentUpdated={model.refreshBookingAndFunnelQueries}
              />
            ) : (
              <div className="bcr-card-panel missing">
                <CreditCard />
                <div>
                  <strong>Payment not started</strong>
                  <p>
                    Card collection is not connected for this in-progress lead.
                  </p>
                </div>
              </div>
            )}</>}
            {active.source === "booking" && <BookingPaymentLinkActions bookingId={active.id} look="panel" />}
          </section>
          <BookingPayrollPanel active={active} model={model} />
          </div>
          <div role="tabpanel" className="bcr-v10-panel" aria-label="Notes" hidden={shownTab !== "notes"}>
          {active.source === "booking" && model.appointmentsQuery && <BookingNotesSection model={model} bookingId={active.id} />}
          {active.source !== "booking" && (
          <section className="bcr-editor-section">
            <small>NOTES &amp; SPECIAL REQUESTS</small>
            {active.source === "leadflow" && <p className="bcr-home-line">Customer notes</p>}
            {active.source !== "booking" && <textarea
              value={active.specialRequestNotes.join("\n")}
              readOnly
              placeholder="No special requests"
            />}
            {active.source === "leadflow" && <>
              <p className="bcr-home-line">Staff notes</p>
              <textarea value={active.staffNotes ?? ""} readOnly placeholder="No staff notes" aria-label="Launch27 staff notes" />
            </>}
          </section>
          )}
          </div>
          <div role="tabpanel" className="bcr-v10-panel" aria-label="Field management" hidden={shownTab !== "field"}>
          {shownTab === "field" && <PortalJobStatus bookingKey={model.activePhotoBookingKey} />}
          <section className="bcr-editor-section">
            <div className="bcr-photo-review-title">
              <div>
                <small>CLEANER PHOTOS</small>
                <h3>Before &amp; after</h3>
                <p>Uploaded from the cleaner visit portal.</p>
              </div>
              <ImageIcon />
            </div>
            {/* The customer's photo page (owner-approved 2026-12-31): a link staff send the customer after the cleaning. */}
            {(model.staffPhotosQuery.data?.length ?? 0) > 0 && <PhotoPageLinkButton bookingKey={model.activePhotoBookingKey} />}
            {model.staffPhotosQuery.isLoading ? (
              <div className="bcr-photo-review-empty">
                <Loader2 className="animate-spin" />
                Loading photos…
              </div>
            ) : model.staffPhotosQuery.isError ? (
              <div className="bcr-photo-review-empty error">
                Photos could not be loaded for this booking.
              </div>
            ) : (
              <div className="bcr-photo-groups">
                {(
                  [
                    {
                      label: "Before",
                      detail: "Visit condition",
                      photos: model.beforePhotos,
                    },
                    {
                      label: "After",
                      detail: "Finished result",
                      photos: model.afterPhotos,
                    },
                  ] as const
                ).map(group => (
                  <section
                    className={`bcr-photo-group ${group.label === "After" ? "after" : ""}`}
                    key={group.label}
                  >
                    <header>
                      <div>
                        <strong>{group.label}</strong>
                        <span>{group.detail}</span>
                      </div>
                      <small>
                        {group.photos.length} photo
                        {group.photos.length === 1 ? "" : "s"}
                      </small>
                    </header>
                    {group.photos.length ? (
                      <div className="bcr-photo-grid">
                        {group.photos.map((photo: any, index: number) => (
                          <button
                            type="button"
                            key={photo.id}
                            className="bcr-photo-thumb"
                            onClick={() =>
                              model.setPhotoLightbox({
                                label: group.label,
                                photos: group.photos,
                                index,
                              })
                            }
                            aria-label={`Open ${group.label.toLowerCase()} photo ${index + 1}`}
                          >
                            <img
                              src={photo.thumbnailUrl ?? photo.photoUrl}
                              alt={`${group.label} photo ${index + 1}`}
                            />
                            <b>{group.label}</b>
                            <em>View</em>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="bcr-photo-review-empty">
                        No {group.label.toLowerCase()} photos uploaded.
                      </div>
                    )}
                  </section>
                ))}
              </div>
            )}
          </section>
          <section className="bcr-editor-section">
            <div className="bcr-photo-review-title">
              <div>
                <small>CUSTOMER SIGN-OFF</small>
                <h3>Visit confirmation</h3>
                <p>Captured by the cleaner after the visit.</p>
              </div>
            </div>
            {model.staffSignoffQuery.isLoading ? (
              <div className="bcr-photo-review-empty">
                <Loader2 className="animate-spin" />
                Loading sign-off…
              </div>
            ) : model.staffSignoffQuery.isError ? (
              <div className="bcr-photo-review-empty error">
                Customer sign-off could not be loaded for this booking.
              </div>
            ) : !signoff ? (
              <div className="bcr-photo-review-empty">
                No customer sign-off recorded.
              </div>
            ) : signoff.customerNotHome ? (
              <div className="bcr-signoff-not-home">
                Customer was not home — sign-off bypassed.
              </div>
            ) : (
              <div className="bcr-signoff-summary">
                <div>
                  <small>SATISFACTION</small>
                  <strong
                    className={`bcr-signoff-response ${signoff.customerResponse ?? "issue"}`}
                  >
                    {signoff.customerResponse === "great"
                      ? "Everything looks great"
                      : signoff.customerResponse === "touchup"
                        ? "Needs one touch-up"
                        : "Major issue"}
                  </strong>
                </div>
                {signoff.customerNotes && (
                  <div>
                    <small>CUSTOMER NOTES</small>
                    <p>{signoff.customerNotes}</p>
                  </div>
                )}
                {signoff.signatureUrl && (
                  <div>
                    <small>SIGNATURE</small>
                    <img src={signoff.signatureUrl} alt="Customer signature" />
                  </div>
                )}
              </div>
            )}
          </section>
          <section className="bcr-editor-section">
            <div className="bcr-photo-review-title">
              <div>
                <small>BOOKING MESSAGES</small>
                <h3>Cleaner &amp; customer</h3>
                <p>Saved with this booking.</p>
              </div>
              <MessageCircle />
            </div>
            {active.source !== "leadflow" ? (
              <div className="bcr-photo-review-empty">
                Messages are available for LeadFlow bookings.
              </div>
            ) : model.staffMessagesQuery.isLoading ? (
              <div className="bcr-photo-review-empty">
                <Loader2 className="animate-spin" />
                Loading messages…
              </div>
            ) : model.staffMessagesQuery.isError ? (
              <div className="bcr-photo-review-empty error">
                Messages could not be loaded for this booking.
              </div>
            ) : model.staffMessages.length ? (
              <div className="bcr-message-stack">
                {model.staffMessages.map((message: any) => (
                  <div className="bcr-card-panel" key={message.id}>
                    <MessageCircle />
                    <div>
                      <strong>
                        {message.senderRole === "customer"
                          ? "Customer"
                          : "Cleaning team"}
                      </strong>
                      <p>{message.body}</p>
                      {message.notificationStatus === "failed" && (
                        <small>
                          Customer notification failed:{" "}
                          {message.notificationError ||
                            "Unknown delivery error"}
                        </small>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bcr-photo-review-empty">
                No messages on this booking yet.
              </div>
            )}
          </section>
          </div>
          </>}
        </div>
        <div className="bcr-v10-reschedule bcr-v10-reschedule-cal" role="dialog" aria-label="Reschedule" hidden={!rescheduleOpen}>
          <header>
            <div>
              <strong>{active.source === "booking" ? "Reschedule this visit" : "Reschedule"}</strong>
              <small>{active.source === "booking" ? "Booking date & time. Notes and instructions are in the Notes tab." : "Requested date & time"}</small>
            </div>
            <button type="button" aria-label="Close reschedule" onClick={() => closeReschedule(false)}><X size={16} /></button>
          </header>
            {(["leadflow", "booking", "funnel", "portal"] as const).includes(active.source) && (
              <RescheduleCalendar
                date={model.rescheduleDate}
                time={model.rescheduleTime}
                currentDate={model.scheduleNow?.date ?? active.requestedLocalDate ?? ""}
                currentTime={model.scheduleNow?.time ?? active.requestedLocalTime ?? ""}
                onDate={(value: string) => model.setRescheduleDate(value)}
                onTime={(value: string) => model.setRescheduleTime(value)}
                onDone={() => closeReschedule(true)}
              />
            )}
        </div>
        {confirmKind && active.source === "booking" && (() => {
          // Confirm popup for Skip / Unassign (owner, 2026-12-10): nothing happens until its main button is pressed.
          const visit = model.appointmentsQuery?.data?.appointments?.find((appointment: any) => appointment.jobId === model.activeAppointmentJobId);
          const when = visit?.date ? displayDate(visit.date) : "this date";
          const skip = confirmKind === "skip";
          return (
            <div className="bcr-v10-reschedule bcr-v10-confirm" role="dialog" aria-label={skip ? "Skip this visit" : "Unassign this visit"}>
              <header>
                <div>
                  <strong>{skip ? "Skip this visit?" : "Unassign this visit?"}</strong>
                  <small>{active.customerName || "This customer"} · {when}{!skip && visit?.teamName ? ` · ${visit.teamName}` : ""}</small>
                </div>
                <button type="button" aria-label="Close" onClick={() => setConfirmFor(null)}><X size={16} /></button>
              </header>
              <p>{skip
                ? "Only this visit is skipped. The recurring schedule continues."
                : "Takes the team off this visit only. It will show as Unassigned and leave the team's app. Nothing is sent to anyone."}</p>
              <div className="bcr-v10-confirm-buttons">
                <button type="button" onClick={() => setConfirmFor(null)}>{skip ? "Keep visit" : "Keep team"}</button>
                {skip
                  ? <button type="button" className="bcr-v10-confirm-go" disabled={model.skipAppointmentPending}
                      onClick={() => { setConfirmFor(null); model.skipActiveAppointment(); }}>Skip visit</button>
                  : <button type="button" className="bcr-v10-confirm-go" disabled={model.unassignAppointmentPending}
                      onClick={() => { setConfirmFor(null); model.unassignActiveAppointment(); }}>Unassign visit</button>}
              </div>
            </div>
          );
        })()}
        {oneTimeFor === active.key && active.source === "booking" && <OneTimeDialog model={model} onClose={() => setOneTimeFor(null)} />}
        {moveFor === active.key && active.source === "leadflow" && (
          <Launch27MoveDialog jobId={active.id} customerName={active.customerName || "this customer"} onClose={() => setMoveFor(null)}
            onDone={() => { setMoveFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); model.setActiveKey(null); }} />
        )}
        {editDetailsFor === active.key && active.source === "booking" && (
          <EditCustomerDetailsDialog active={active} onClose={() => setEditDetailsFor(null)}
            onSaved={() => { setEditDetailsFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); }} />
        )}
        {editPriceFor === active.key && active.source === "booking" && (
          <EditPriceDialog active={active} appointment={openedAppointment(active, model)} onClose={() => setEditPriceFor(null)}
            onSaved={() => { setEditPriceFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); }} />
        )}
        {discardFor === active.key && (
          <div className="bcr-v10-reschedule bcr-v10-confirm" role="alertdialog" aria-label="Discard unsaved changes">
            <header>
              <div>
                <strong>Discard unsaved changes?</strong>
                <small>{active.customerName || "This booking"}</small>
              </div>
              <button type="button" aria-label="Close" onClick={() => setDiscardFor(null)}><X size={16} /></button>
            </header>
            <p>{[scheduleDirty ? `The move to ${rescheduleWhenLabel(model.rescheduleDate, model.rescheduleTime)}` : null,
              detailsDirty ? "the extras or price changes" : null].filter(Boolean).join(" and ")} {scheduleDirty && detailsDirty ? "have" : "has"} not been saved.</p>
            <div className="bcr-v10-confirm-buttons">
              <button type="button" onClick={() => setDiscardFor(null)}>Keep editing</button>
              <button type="button" className="bcr-v10-confirm-go" onClick={discardAndClose}>Discard</button>
            </div>
          </div>
        )}
        <footer className="bcr-workspace-detail-footer">
          {/* Move to LeadFlow (owner, 2026-12-09): every Launch27 job can become (part of) a LeadFlow booking. */}
          {active.source === "leadflow" && String(active.publicNumber ?? "").startsWith("L27-") && (
            <button type="button" className="bcr-book-again" onClick={() => setMoveFor(active.key)}>Move to LeadFlow</button>
          )}
          {/* One "Save changes" (owner, 2026-12-16): the new date/time from the Reschedule window, the extras and the price,
              together. Greyed out until something changes; after saving the drawer closes and a short note confirms it. */}
          {(canReschedule || activeCommercialDraft) && (
            <button
              type="button"
              className="bcr-save-changes"
              disabled={
                !hasUnsavedChanges ||
                Boolean(detailsDirty && activeCommercialDraft && !activeCommercialDraft.isSaveable) ||
                model.scheduleSavePending ||
                model.bookingSavePending ||
                model.detailQuery.isFetching ||
                Boolean(amountSaveState?.dirty && !amountSaveState.canSave)
              }
              onClick={() => {
                let details: unknown[] | undefined;
                if (detailsDirty && activeCommercialDraft) {
                  const amountControl = amountSaveControlRef.current;
                  const amountIdentity = JSON.stringify([active.key, active.source, active.id, active.requestedLocalDate,
                    active.firstCleaningTotalCents, active.manualAmountRevision ?? 0, active.recurrence]);
                  if (!amountControl || amountControl.identity !== amountIdentity || (amountControl.dirty && !amountControl.canSave)) return;
                  const appointment = activeCommercialDraft.appointment;
                  details = [{
                    extras: activeCommercialDraft.extras.map(extra => ({
                      id: extra.id,
                      quantity: extra.quantity,
                    })),
                    firstCleaningTotalCents:
                      activeCommercialDraft.firstCleaningTotalCents ?? 0,
                  }, {
                    detailsChanged,
                    appointmentExtras: appointment ? { jobId: appointment.jobId, previous: appointment.previous, scope: appointment.scope,
                      extras: activeCommercialDraft.extras.map(extra => ({ id: extra.id, quantity: extra.quantity })) } : undefined,
                    beforeSubmit: amountControl.dirty
                      ? () => amountControl.save({ deferRefresh: true })
                      : undefined,
                  }];
                }
                const name = active.customerName || "Booking";
                const movedTo = scheduleDirty ? rescheduleWhenLabel(model.rescheduleDate, model.rescheduleTime) : null;
                model.saveDrawerChanges({
                  details,
                  onSaved: () => {
                    forgetDrafts();
                    model.setActiveKey(null);
                    showSavedNote(movedTo ? `Saved · ${name} moved to ${movedTo}` : `Saved · ${name}`);
                  },
                });
              }}
            >
              {model.updateBookingDetails?.isPending || model.bookingSavePending || model.scheduleSavePending
                ? "Saving…"
                : "Save changes"}
            </button>
          )}
          {/* Shown at the left of the footer (CSS order); after Save in the source so Save stays the first footer button. */}
          <div className="bcr-v10-actions" ref={menuRef}>
            <button type="button" className="bcr-v10-actions-toggle" aria-haspopup="menu" aria-expanded={menuOpen}
              onClick={() => setMenuFor(menuOpen ? null : active.key)}>
              <span aria-hidden="true">•••</span> Actions <span aria-hidden="true">⌄</span>
            </button>
            {/* Every action, in one menu (owner, 2026-12-10): This visit, then Booking. Choosing an item only opens its popup;
                the popup's own button does the work. Any choice closes the menu. */}
            <div className="bcr-v10-menu" role="menu" hidden={!menuOpen} onClick={() => setMenuFor(null)}>
          <small className="bcr-v10-menu-label">This visit</small>
          {/* A cancelled or skipped visit (owner, 2026-12-17): Reinstate it here (the same popup as the Appointments tab's
              Reinstate, where its date and time can be changed) in place of Reschedule. */}
          {selectedVisitInactive ? (
            <button type="button" className="bcr-v10-reschedule-toggle bcr-reinstate-visit"
              onClick={() => onReinstate!(active.id, model.activeAppointmentJobId)}>
              Reinstate this visit
            </button>
          ) : (["leadflow", "booking", "funnel", "portal"] as const).includes(active.source) && (
            <button type="button" className="bcr-v10-reschedule-toggle" aria-expanded={rescheduleOpen}
              onClick={() => setRescheduleFor(active.key)}>
              Reschedule
            </button>
          )}
          {active.source === "booking" && active.recurrence !== "one-time" && model.activeAppointmentJobId != null
            && model.appointmentsQuery?.data?.appointments?.some((appointment: any) => appointment.jobId === model.activeAppointmentJobId && appointment.state === "scheduled") && (
            <button
              type="button"
              className="bcr-cancel-booking bcr-skip-visit"
              disabled={model.skipAppointmentPending}
              onClick={() => setConfirmFor({ key: active.key, kind: "skip" })}
              title="Skips only the selected appointment. The recurring schedule continues."
            >
              {model.skipAppointmentPending ? "Skipping…" : "Skip this visit"}
            </button>
          )}
          {active.source === "booking" && model.activeAppointmentJobId != null
            && model.appointmentsQuery?.data?.appointments?.some((appointment: any) => appointment.jobId === model.activeAppointmentJobId && appointment.state === "scheduled"
              && appointment.teamName && appointment.date >= (model.appointmentsQuery?.data?.today ?? "")) && (
            <button
              type="button"
              className="bcr-cancel-booking bcr-skip-visit"
              disabled={model.unassignAppointmentPending}
              onClick={() => setConfirmFor({ key: active.key, kind: "unassign" })}
              title="Takes the team off only the selected visit. The booking's team and other visits stay as they are."
            >
              {model.unassignAppointmentPending ? "Unassigning…" : "Unassign this visit"}
            </button>
          )}
          <small className="bcr-v10-menu-label">Booking</small>
          {/* Book again (owner, 2026-12-01): the same booking for a new date, in one popup; with the other booking buttons. */}
          {/* Launch27 imports (owner, 2026-12-31: "l27 imports should act the same as leadflow bookings"): the same two buttons. */}
          {(active.source === "booking" || active.source === "leadflow") && onBookAgain && <button type="button" className="bcr-book-again"
            onClick={() => onBookAgain(active.source === "booking" ? { bookingId: active.id } : { launch27JobId: active.id })}>Book again</button>}
          {/* Reclean (owner, 2026-12-16): Book again as a one-time cleaning, last cleaning's team, $0 (editable). */}
          {(active.source === "booking" || active.source === "leadflow") && onReclean && <button type="button" className="bcr-book-again"
            onClick={() => onReclean(active.source === "booking" ? { bookingId: active.id } : { launch27JobId: active.id })}>Reclean</button>}
          {onReinstate && active.source === "booking" && ["cancelled", "canceled"].includes(String(active.status).toLowerCase()) ? (
            <button type="button" className="bcr-save-changes bcr-reinstate" onClick={() => onReinstate(active.id, null)}>Reinstate booking</button>
          ) : (
            <button
              type="button"
              className="bcr-cancel-booking"
              disabled={model.cancellationPending}
              onClick={onCancel ?? model.cancelActiveRecord}
            >
              {model.cancellationPending ? "Cancelling…" : "Cancel booking"}
            </button>
          )}
            </div>
          </div>
        </footer>
      </aside>
    </>
  );
}

/** The day list's Filters menu: one option, off by default; closes on Escape or a click outside. */
export function BookingListFilters({ showInactive, onShowInactive }: { showInactive: boolean; onShowInactive: (show: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return (
    <div className="bcr-filters" ref={ref}>
      <button type="button" className={`bcr-filter-button${showInactive ? " active" : ""}`} aria-expanded={open} aria-haspopup="true"
        onClick={() => setOpen(value => !value)}>
        <Filter size={14} />
        Filters{showInactive ? " · 1" : ""}
      </button>
      {open && (
        <div className="bcr-filters-menu" role="group" aria-label="Booking list filters">
          <label>
            <input type="checkbox" checked={showInactive} onChange={event => onShowInactive(event.target.checked)} />
            <span>
              Show skipped and cancelled appointments
              <small>Includes appointments moved to another day. They always stay in each booking's Appointments section.</small>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

function ExactBookingsCRMShell({ model }: { model: any }) {
  const [newBookingOpen, setNewBookingOpen] = useState(false);
  const [newQuoteOpen, setNewQuoteOpen] = useState(false);
  // Cancelled tab and the cancel / reinstate popups (owner, 2026-11-30).
  const [showCancelled, setShowCancelled] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [bookAgainFor, setBookAgainFor] = useState<BookAgainSource | null>(null);
  const [recleanFor, setRecleanFor] = useState<BookAgainSource | null>(null);
  const [reinstateFor, setReinstateFor] = useState<{ bookingId: number; jobId: number | null } | null>(null);
  const {
    view,
    setView,
    date,
    setDate,
    dates,
    rows,
    activeKey,
    setActiveKey,
    metricRows,
    assigned,
    cards,
    revenueCents,
    query,
    setQuery,
    status,
    setStatus,
  } = model;
  return (
    <div
      className="operations-crm-review booking-crm-review bcr-full-workspace"
      data-live-bookings="true"
    >
      <aside
        className="ocr-sidebar bcr-sidebar"
        aria-label="Bookings workspace navigation"
      >
        <div className="ocr-brand bcr-brand">
          <MibReviewLogo />
          <div>
            <strong>Maids in Black</strong>
            <span>Bookings workspace</span>
          </div>
        </div>
        <div className="ocr-nav-scroll">
          <nav className="ocr-nav-primary">
            {NAV.map(({ label, icon: Icon, count }) => (
              <button
                type="button"
                key={label}
                className={label === "Bookings" ? "is-active" : ""}
                data-presentation-only="true"
              >
                <Icon size={14} strokeWidth={1.4} />
                <span>{label}</span>
                {count && <b>{count}</b>}
              </button>
            ))}
          </nav>
        </div>
        <div className="ocr-nav-utility">
          <button type="button" data-presentation-only="true">
            <UserPlus size={14} />
            Invite teammates
          </button>
          <button type="button" data-presentation-only="true">
            <CircleHelp size={14} />
            Help
          </button>
        </div>
        <div className="ocr-sidebar-footer">
          <div className="ocr-trial">
            <div>
              <strong>Bookings</strong>
              <span>Live workspace</span>
            </div>
            <button type="button" data-presentation-only="true">
              <WalletCards size={14} />
              Workspace
            </button>
          </div>
        </div>
      </aside>
      <main className="ocr-workspace bcr-workspace">
        <header className="ocr-header">
          <div className="bcr-page-intro">
            <p>OPERATIONS · BOOKINGS</p>
            <h1>Bookings</h1>
            <span>
              {view === "bookings"
                ? "Native requests and isolated Launch27 imports appear here for review."
                : view === "leads"
                  ? "Phone-captured booking leads appear here while customers finish the flow."
                  : "Personalized customer booking links created by your team."}
            </span>
          </div>
          <div className="bcr-header-actions">
            <button
              type="button"
              className="bcr-new-booking"
              onClick={() => window.location.assign("/review/internal-booking")}
            >
              <Plus size={14} />
              New booking
            </button>
            <button
              type="button"
              className="bcr-header-button"
              disabled={model.refreshLeadflowJobDetails.isPending}
              onClick={() =>
                model.refreshLeadflowJobDetails.mutate(undefined, {
                  onSuccess: (result: any) => {
                    model.setImportSummary(
                      `Launch27 details: ${result.refreshed}/${result.checked} jobs refreshed; ${result.dateErrors} day errors.`
                    );
                    void model.leadflowJobsQuery.refetch();
                  },
                })
              }
            >
              <CreditCard size={14} />
              {model.refreshLeadflowJobDetails.isPending
                ? "Refreshing…"
                : "Refresh team & card details"}
            </button>
            <button
              type="button"
              className="bcr-header-button"
              disabled={
                model.importLeadflowJobs.isPending ||
                model.leadflowJobsImportStatus.data?.completed === true
              }
              title={
                model.leadflowJobsImportStatus.data?.completed
                  ? "The initial 30-day Launch27 import is complete."
                  : undefined
              }
              onClick={() =>
                model.importLeadflowJobs.mutate(undefined, {
                  onSuccess: (result: any) => {
                    model.setImportSummary(
                      `30-day import: ${result.totals.active} active jobs; ${result.totals.created} added; ${result.totals.updated} refreshed; ${result.totals.errors} day errors.`
                    );
                    void model.leadflowJobsQuery.refetch();
                    void model.leadflowJobsImportStatus.refetch();
                  },
                })
              }
            >
              <CalendarDays size={14} />
              {model.importLeadflowJobs.isPending
                ? "Importing…"
                : model.leadflowJobsImportStatus.data?.completed
                  ? "Initial import completed"
                  : "Import next 30 days"}
            </button>
          </div>
        </header>
        <section className="bcr-workspace-toolbar">
          <div className="ocr-tabs bcr-view-tabs">
            <button
              type="button"
              className={view === "bookings" && !showCancelled ? "is-active" : ""}
              onClick={() => { setShowCancelled(false); setView("bookings"); }}
            >
              Bookings
            </button>
            <button
              type="button"
              className={view === "leads" && !showCancelled ? "is-active" : ""}
              onClick={() => { setShowCancelled(false); setView("leads"); }}
            >
              Leads
            </button>
            <button
              type="button"
              className={view === "quotes" && !showCancelled ? "is-active" : ""}
              onClick={() => { setShowCancelled(false); setView("quotes"); }}
            >
              Quotes
            </button>
            <button
              type="button"
              className={showCancelled ? "is-active" : ""}
              onClick={() => setShowCancelled(true)}
            >
              Cancelled
            </button>
          </div>
          {view === "bookings" && !showCancelled && (
            <div className="bcr-toolbar-operations">
              {/* The "Sync <day>" button is hidden (owner, 2026-12-23, after a sync preceded a database outage). */}
              <button
                type="button"
                className="bcr-inline-action"
                disabled={!model.active || model.cancellationPending}
                onClick={() => setCancelOpen(true)}
              >
                <X size={14} />
                {model.cancellationPending
                  ? "Cancelling…"
                  : "Cancel selected booking"}
              </button>
            </div>
          )}
        </section>
        {showCancelled && (
          <CancelledPanel
            onOpen={bookingId => model.setActiveKey(`booking:${bookingId}`)}
            onReinstate={(bookingId, jobId) => setReinstateFor({ bookingId, jobId })}
          />
        )}
        {!showCancelled && <>
        {view === "bookings" && (
          <section className="bcr-date-rail" aria-label="Select booking date">
            {dates.filter((option: string) => /^\d{4}-\d{2}-\d{2}$/.test(option)).map((option: string) => {
              const item = new Date(`${option}T12:00:00`);
              return (
                <button
                  type="button"
                  key={option}
                  className={date === option ? "date-active" : ""}
                  onClick={() => setDate(option)}
                >
                  <small>
                    {item
                      .toLocaleDateString("en-US", { weekday: "short" })
                      .toUpperCase()}
                  </small>
                  <strong>{item.getDate()}</strong>
                  {date === option && <i />}
                </button>
              );
            })}
            {/* Owner, 2026-12-17: the whole box opens a month calendar (was the browser's date box with a tiny icon). */}
            <BookingDatePicker value={date} onChange={setDate} />
          </section>
        )}
        <section className="bcr-metric-row" aria-label="Booking metrics">
          <article>
            <span className="bcr-metric-icon coral">
              <CalendarDays size={16} />
            </span>
            <div>
              <small>{view === "bookings" ? "BOOKINGS" : view === "leads" ? "LEADS" : "QUOTES"}</small>
              <strong>{metricRows.length}</strong>
              <p>{view === "bookings" ? "on selected date" : view === "leads" ? "in progress" : "created by agents"}</p>
            </div>
          </article>
          <article>
            <span className="bcr-metric-icon violet">
              <Users size={16} />
            </span>
            <div>
              <small>TEAMS ASSIGNED</small>
              <strong>
                {assigned}
                <em>/{metricRows.length}</em>
              </strong>
              <p>
                {metricRows.length - assigned
                  ? `${metricRows.length - assigned} needs a team`
                  : "Everything covered"}
              </p>
            </div>
          </article>
          <article>
            <span className="bcr-metric-icon green">
              <CreditCard size={16} />
            </span>
            <div>
              <small>CARDS ON FILE</small>
              <strong>
                {cards}
                <em>/{metricRows.length}</em>
              </strong>
              <p>
                {metricRows.length - cards
                  ? `${metricRows.length - cards} not started`
                  : "All secured"}
              </p>
            </div>
          </article>
          <article>
            <span className="bcr-metric-icon gold">$</span>
            <div>
              <small>REVENUE</small>
              <strong>${(revenueCents / 100).toLocaleString()}</strong>
              <p>active first-clean totals</p>
            </div>
          </article>
        </section>
        <section className="bcr-list-toolbar">
          {/* Search every booking on every date (owner, 2026-12-01); the box still filters this day's list as before. */}
          <BookingCrmSearch model={model} onBookAgain={setBookAgainFor} onReclean={setRecleanFor} />
          <div className="bcr-status-tabs">
            {view === "bookings" ? (
              (
                ["All", "Confirmed", "Needs attention", "Completed"] as const
              ).map(option => (
                <button
                  type="button"
                  key={option}
                  className={status === option ? "active" : ""}
                  onClick={() => setStatus(option)}
                >
                  {option}
                </button>
              ))
            ) : view === "leads" ? (
              <button type="button" className="active">
                Lead / In progress
              </button>
            ) : (
              <button type="button" className="active">
                All quotes
              </button>
            )}
          </div>
          {view === "bookings" ? (
            // Filters menu (owner, 2026-11-29): one option. Skipped and cancelled appointments are hidden from the
            // day list by default; they always stay in the booking's Appointments section.
            <BookingListFilters
              showInactive={Boolean(model.showInactiveAppointments)}
              onShowInactive={model.setShowInactiveAppointments}
            />
          ) : (
            <button type="button" className="bcr-filter-button" disabled>
              <Filter size={14} />
              Filters
            </button>
          )}
        </section>
        {(model.importSummary ||
          model.importLeadflowJobs.error ||
          model.refreshLeadflowJobDetails.error) && (
          <div
            className="bcr-live-notice"
            role={
              model.importLeadflowJobs.error ||
              model.refreshLeadflowJobDetails.error
                ? "alert"
                : "status"
            }
          >
            {model.importLeadflowJobs.error
              ? `Import failed: ${model.importLeadflowJobs.error.message}`
              : model.refreshLeadflowJobDetails.error
                ? `Launch27 detail refresh failed: ${model.refreshLeadflowJobDetails.error.message}`
                : model.importSummary}
          </div>
        )}
        <section
          className="bcr-booking-list"
          aria-label={
            view === "bookings"
              ? "LeadFlow bookings list"
              : view === "leads"
                ? "Native LeadFlow leads list"
                : "Customer booking quotes list"
          }
        >
          <div className="bcr-booking-list-head">
            <span>TIME &amp; CUSTOMER</span>
            <span>SERVICE</span>
            <span>TEAM</span>
            <span>PAYMENT</span>
            <span>TOTAL</span>
            <span />
          </div>
          {model.listQuery.isLoading ||
          model.funnelListQuery.isLoading ||
          model.leadflowJobsQuery.isLoading ? (
            <div className="bcr-empty-day">
              <Loader2 className="animate-spin" />
              <h3>Loading {view}</h3>
            </div>
          ) : model.listQuery.error ||
            model.funnelListQuery.error ||
            model.leadflowJobsQuery.error ? (
            <div className="bcr-empty-day">
              <X />
              <h3>Could not load {view}</h3>
              <p>
                {model.listQuery.error?.message ??
                  model.funnelListQuery.error?.message ??
                  model.leadflowJobsQuery.error?.message}
              </p>
            </div>
          ) : rows.length ? (
            rows.map((row: any) => (
              <BookingListRow
                key={row.key}
                row={row}
                selected={activeKey === row.key}
                onSelect={() => setActiveKey(row.key)}
              />
            ))
          ) : (
            <div className="bcr-empty-day">
              <CalendarDays size={22} />
              <h3>No {view} found</h3>
              <p>
                {view === "bookings"
                  ? "Try another date or clear your filters."
                  : view === "leads"
                    ? "New phone-captured leads will appear here."
                    : "Create a quote to give a customer a personalized booking link."}
              </p>
            </div>
          )}
        </section>
        </>}
      </main>
      <BookingDetailDrawer model={model} onBookAgain={setBookAgainFor} onReclean={setRecleanFor} onCancel={() => setCancelOpen(true)} onReinstate={(bookingId, jobId) => setReinstateFor({ bookingId, jobId })} />
      {cancelOpen && model.active && <CancelBookingDialog model={model} onClose={() => setCancelOpen(false)} />}
      {reinstateFor && (
        <ReinstateDialog
          bookingId={reinstateFor.bookingId}
          jobId={reinstateFor.jobId}
          teams={model.bookingTeams ?? []}
          onClose={() => setReinstateFor(null)}
          onDone={() => { setReinstateFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); }}
        />
      )}
      <PhotoLightbox model={model} />
      {newBookingOpen && <InternalBooking onClose={() => setNewBookingOpen(false)} />}
      {(bookAgainFor !== null || recleanFor !== null) && <BookAgainDialog {...(recleanFor ?? bookAgainFor)!} reclean={recleanFor !== null} onClose={() => { setBookAgainFor(null); setRecleanFor(null); }}
        onOpenBooking={(bookingId, date) => { model.setView("bookings"); model.setStatus("All"); model.setQuery(""); model.setDate(date); model.setActiveKey(`booking:${bookingId}`); }} />}
      {newQuoteOpen && (
        <div className="bcr-quote-modal-backdrop" role="dialog" aria-modal="true" aria-label="Create customer quote" onClick={() => setNewQuoteOpen(false)}>
          <section className="bcr-quote-modal" onClick={event => event.stopPropagation()}>
            <header className="bcr-quote-modal-header"><div><small>BOOKINGS · AGENT TOOL</small><h2>New quote</h2><p>Build a personalized link without leaving the Booking CRM.</p></div><button type="button" aria-label="Close new quote" onClick={() => setNewQuoteOpen(false)}><X size={18} /></button></header>
            <div className="bcr-quote-modal-scroll"><CustomerBookingLinksAdmin /></div>
          </section>
        </div>
      )}
    </div>
  );
}

export default function BookingsCRMExactLive({
  realtimeEnabled,
}: {
  realtimeEnabled: boolean;
}) {
  return (
    <NativeBookingsWorkspace
      realtimeEnabled={realtimeEnabled}
      render={model => <ExactBookingsCRMShell model={model} />}
    />
  );
}
