import { trpc } from "@/lib/trpc";
import { useOpsStream } from "@/hooks/useOpsStream";
import { BookingRescheduleChoice } from "@/components/BookingRescheduleChoice";
import { bookingRescheduleDateSchema, bookingRescheduleTimeSchema, isRecurringBookingFrequency, type BookingRescheduleMode } from "@shared/bookingReschedule";
import { BookingPaymentActions } from "@/components/BookingPaymentActions";
import { PortalRequestPaymentActions } from "@/components/PortalRequestPaymentActions";
import { InternalBooking } from "@/pages/InternalBooking";
import { BOOKING_WIDGET_PRICED_EXTRAS } from "@shared/bookingWidgetConfig";
import type { BookingArrivalPreference } from "@shared/bookingArrival";
import { getPublicBookingArrivalPreference } from "@shared/publicBookingPricing";
import { getBookingArrivalWindowLabel } from "@/lib/bookingArrivalDisplay";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Filter,
  ImageIcon,
  Loader2,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Search,
  Users,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "@/pages/bookings-preview.css";

type StatusFilter = "All" | "Confirmed" | "Needs attention" | "Completed";
type NativeExtra = { id: string; label: string; quantity: number };
type StaffJobPhoto = {
  id: number;
  photoUrl: string;
  thumbnailUrl: string | null;
  filename: string | null;
  photoType: string;
  createdAt: Date;
};
type StaffJobSignoff = {
  signatureUrl: string | null;
  customerResponse: string | null;
  customerNotes: string | null;
  customerNotHome: boolean;
  signedOffAt: Date;
} | null;
type StaffBookingMessage = {
  id: number;
  senderRole: string;
  body: string;
  notificationStatus: string;
  notificationError: string | null;
  createdAt: Date;
};
type WorkspaceRow = {
  key: string;
  source: "booking" | "funnel" | "portal" | "leadflow";
  id: number;
  publicNumber: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  status: string;
  requestedLocalDate: string | null;
  requestedLocalTime: string | null;
  arrivalPreference?: BookingArrivalPreference | null;
  address: string | null;
  serviceName: string | null;
  homeType?: "House" | "Apartment" | "Townhome" | "Condo" | null;
  paymentMethod?: "card" | "cashapp" | "invoice" | "apple_pay" | "google_pay" | null;
  bedrooms: number | null;
  bathrooms: number | null;
  recurrence: string | null;
  extras: NativeExtra[];
  specialRequestNotes: string[];
  staffNotes?: string | null;
  assignmentStatus: string;
  assignedTeamId?: number | null;
  assignedTeamName: string | null;
  paymentStatus: string;
  paymentBrand: string | null;
  paymentLast4: string | null;
  stripePaymentMethodId: string | null;
  paymentChargedAt: number | null;
  firstCleaningTotalCents: number | null;
  futureVisitTotalCents: number | null;
  originalFirstCleaningTotalCents?: number;
  originalFutureVisitTotalCents?: number | null;
  manualAmountRevision?: number;
  companyNotes: string | null;
  /** Release 2: a booking migrated from Launch27, still billed in Launch27 until the payment migration. */
  billedThroughLaunch27?: boolean;
  /** A booking migrated from a Launch27 hourly or flat-rate service: "Hourly · X cleaners · Y hours" or
   * "4 bed · bathrooms not recorded", shown instead of home details. */
  migratedHomeLabel?: string | null;
  /** Booked with Reclean (owner, 2026-12-16). */
  reclean?: boolean;
  /** Native booking rows in the day list: the actual appointment (Day Board visit) this row stands for. */
  appointment?: { jobId: number; state: string; bookingVisit: boolean; date: string; time: string | null; amountCents?: number | null } | null;
  /** An opened native booking: the appointment whose own team the drawer's team card shows (owner, 2026-12-12) — the
   * appointment it was opened from, else its next upcoming appointment ("next"). Null for a booking with no appointment
   * (its own team is shown, as before); "loading" while its appointments are still loading. */
  teamAppointment?: { jobId: number; date: string; time: string | null; next: boolean } | "loading" | null;
};

const ACTIVE_BOOKING_SOURCES: WorkspaceRow["source"][] = [
  "booking",
  "funnel",
  "leadflow",
];
const LEADFLOW_JOB_ORIGIN_LAUNCH27 = "launch27_import";
const isCancelledBookingStatus = (status: string) =>
  ["cancelled", "canceled"].includes(status.trim().toLowerCase());
/** Appointment states hidden from the day list by default (shown with Filters → show skipped and cancelled). */
const INACTIVE_APPOINTMENT_STATES: readonly string[] = ["skipped", "cancelled", "rescheduled"];
const isInactiveBookingStatus = (status: string) =>
  ["cancelled", "canceled", "skipped", "rescheduled", "missing_from_launch27"].includes(
    status.trim().toLowerCase()
  );
const isActiveBookingRow = (row: WorkspaceRow) =>
  ACTIVE_BOOKING_SOURCES.includes(row.source) &&
  !isInactiveBookingStatus(row.status) &&
  (row.source !== "funnel" || row.status === "booked");

const API_STATUS: Record<
  Exclude<StatusFilter, "All">,
  "confirmed" | "needs_attention" | "completed"
> = {
  Confirmed: "confirmed",
  "Needs attention": "needs_attention",
  Completed: "completed",
};
const businessDate = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const dateAtNoon = (value: string) => new Date(`${value}T12:00:00`);
const isValidDateKey = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dateAtNoon(value).getTime());
const shiftDate = (value: string, days: number) => {
  const date = dateAtNoon(isValidDateKey(value) ? value : businessDate());
  date.setDate(date.getDate() + days);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
};
const displayDate = (value: string) =>
  dateAtNoon(value).toLocaleDateString("en-US", {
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
const funnelArrivalPreference = (
  lead: { bookingId: number | null; requestedLocalTime: string | null; priceSnapshot: unknown },
  bookings: readonly { id: number; requestedLocalTime: string; arrivalPreference?: BookingArrivalPreference | null }[],
) => {
  if (!lead.bookingId) return getPublicBookingArrivalPreference(lead.priceSnapshot);
  const booking = bookings.find(value => value.id === lead.bookingId);
  return booking?.requestedLocalTime === lead.requestedLocalTime ? booking.arrivalPreference : undefined;
};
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
const labelPaymentMethod = (value: WorkspaceRow["paymentMethod"]) =>
  value === "cashapp"
    ? "Cash App"
    : value === "apple_pay"
      ? "Apple Pay"
      : value === "google_pay"
        ? "Google Pay"
      : value === "invoice"
      ? "Check"
      : value === "card"
        ? "Card"
        : "Not selected";
const extrasFrom = (value: unknown): NativeExtra[] =>
  Array.isArray(value)
    ? value.filter((item): item is NativeExtra =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof (item as NativeExtra).id === "string" &&
            typeof (item as NativeExtra).label === "string" &&
            typeof (item as NativeExtra).quantity === "number"
        )
      )
    : [];
const funnelExtrasFrom = (value: unknown): NativeExtra[] =>
  Array.isArray(value)
    ? value.flatMap(item => {
        if (!item || typeof item !== "object") return [];
        const candidate = item as { id?: unknown; quantity?: unknown };
        if (
          typeof candidate.id !== "string" ||
          typeof candidate.quantity !== "number"
        )
          return [];
        return [
          {
            id: candidate.id,
            label:
              BOOKING_WIDGET_PRICED_EXTRAS.find(
                extra => extra.id === candidate.id
              )?.label ?? candidate.id,
            quantity: candidate.quantity,
          },
        ];
      })
    : [];
const notesFrom = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
const importedExtraLabel = (id: string) => {
  const catalogLabel = BOOKING_WIDGET_PRICED_EXTRAS.find(extra => extra.id === id)?.label;
  if (catalogLabel) return catalogLabel;
  return id
    .replace(/^launch27_extra_\d+_?/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, character => character.toUpperCase()) || id;
};
const importedExtrasFrom = (value: string | null): NativeExtra[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed
          .filter((item): item is string => typeof item === "string")
          .map(id => ({
            id,
            label: importedExtraLabel(id),
            quantity: 1,
          }))
      : [];
  } catch {
    return [];
  }
};
const importedTimeFrom = (value: string | null): string | null => {
  if (!value || Number.isNaN(new Date(value).getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
};
const photoDownloadName = (photo: StaffJobPhoto, index: number) =>
  photo.filename?.trim() || `cleaner-photo-${index + 1}.jpg`;
const photoDownloadUrl = (photo: StaffJobPhoto, index: number) =>
  `/api/media-proxy?url=${encodeURIComponent(photo.photoUrl)}&download=1&filename=${encodeURIComponent(photoDownloadName(photo, index))}`;

function BookingSignoffReview({
  bookingKey,
  signoff,
  isLoading,
  isError,
}: {
  bookingKey: string;
  signoff: StaffJobSignoff | undefined;
  isLoading: boolean;
  isError: boolean;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const title = document.querySelector(
      ".bookings-detail-panel .bookings-photo-review-title"
    );
    const photoSection = title?.closest(".bookings-editor-section");
    const parent = photoSection?.parentElement;
    if (!photoSection || !parent) {
      setHost(null);
      return;
    }
    const nextHost = document.createElement("div");
    nextHost.className = "bookings-signoff-review-host";
    parent.insertBefore(nextHost, photoSection.nextSibling);
    setHost(nextHost);
    return () => nextHost.remove();
  }, [bookingKey]);
  const responseLabel =
    signoff?.customerResponse === "great"
      ? "Everything looks great"
      : signoff?.customerResponse === "touchup"
        ? "Needs one touch-up"
        : "Major issue";
  if (!host) return null;
  return createPortal(
    <section className="bookings-editor-section bookings-signoff-review">
      <div className="bookings-photo-review-title">
        <div>
          <small>CUSTOMER SIGN-OFF</small>
          <h3>Visit confirmation</h3>
          <p>Captured by the cleaner after the visit.</p>
        </div>
      </div>
      {isLoading ? (
        <div className="bookings-photo-review-empty">
          <Loader2 className="animate-spin" />
          Loading sign-off…
        </div>
      ) : isError ? (
        <div className="bookings-photo-review-empty error">
          Customer sign-off could not be loaded for this booking.
        </div>
      ) : !signoff ? (
        <div className="bookings-photo-review-empty">
          No customer sign-off recorded.
        </div>
      ) : signoff.customerNotHome ? (
        <div className="bookings-signoff-not-home">
          Customer was not home — sign-off bypassed.
        </div>
      ) : (
        <div className="bookings-signoff-summary">
          <div>
            <small>SATISFACTION</small>
            <strong
              className={`bookings-signoff-response ${signoff.customerResponse ?? "issue"}`}
            >
              {responseLabel}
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
    </section>,
    host
  );
}

function BookingMessageReview({
  bookingKey,
  source,
  messages,
  isLoading,
  isError,
}: {
  bookingKey: string;
  source: WorkspaceRow["source"];
  messages: StaffBookingMessage[];
  isLoading: boolean;
  isError: boolean;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const panel = document.querySelector(
      ".bookings-detail-panel .bookings-detail-scroll"
    );
    const anchor =
      panel?.querySelector(".bookings-signoff-review-host") ??
      panel?.querySelector(
        ".bookings-editor-section:has(.bookings-photo-review-title)"
      );
    if (!panel || !anchor) {
      setHost(null);
      return;
    }
    const nextHost = document.createElement("div");
    nextHost.className = "bookings-message-review-host";
    panel.insertBefore(nextHost, anchor.nextSibling);
    setHost(nextHost);
    return () => nextHost.remove();
  }, [bookingKey]);
  if (!host) return null;
  return createPortal(
    <section className="bookings-editor-section bookings-message-review">
      <div className="bookings-photo-review-title">
        <div>
          <small>BOOKING MESSAGES</small>
          <h3>Cleaner & customer</h3>
          <p>Saved with this booking.</p>
        </div>
        <MessageCircle />
      </div>
      {source !== "leadflow" ? (
        <div className="bookings-photo-review-empty">
          Messages are available for LeadFlow bookings.
        </div>
      ) : isLoading ? (
        <div className="bookings-photo-review-empty">
          <Loader2 className="animate-spin" />
          Loading messages…
        </div>
      ) : isError ? (
        <div className="bookings-photo-review-empty error">
          Messages could not be loaded for this booking.
        </div>
      ) : messages.length ? (
        <div className="bookings-photo-review-groups">
          {messages.map(message => (
            <div className="bookings-card-panel" key={message.id}>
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
                    {message.notificationError || "Unknown delivery error"}
                  </small>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bookings-photo-review-empty">
          No messages on this booking yet.
        </div>
      )}
    </section>,
    host
  );
}

function BookingListRow({
  row,
  selected,
  onSelect,
}: {
  row: WorkspaceRow;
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
  return (
    <button
      type="button"
      className={`bookings-row${selected ? " selected" : ""}${sourceMissing ? " source-missing" : ""}`}
      onClick={onSelect}
    >
      <span className="bookings-customer-cell">
        <b>
          {row.requestedLocalTime
            ? getBookingArrivalWindowLabel(row.requestedLocalTime, row.arrivalPreference) ?? displayRequestedTime(row.requestedLocalTime)
            : "Lead"}
        </b>
        <i
          className={
            sourceMissing
              ? "bookings-status-dot source-missing"
              : row.status === "lead" || row.status === "needs_attention"
                ? "bookings-status-dot attention"
                : "bookings-status-dot"
          }
        />
        <span>
          <strong>{row.customerName}</strong>
          <small>
            <MapPin /> {row.address ?? "Details in progress"}
          </small>
        </span>
      </span>
      <span className="bookings-service-cell">
        <strong>{row.serviceName ?? "Booking lead"}</strong>
        <small>
          {home}
          {row.recurrence ? ` · ${labelRecurrence(row.recurrence)}` : ""}
        </small>
        {sourceMissing ? (
          <em className="bookings-source-missing-label">
            No longer in Launch27
          </em>
        ) : row.source === "funnel" ? (
          <em>{labelStatus(row.status)}</em>
        ) : row.source === "portal" ? (
          <em>Service request</em>
        ) : row.source === "leadflow" ? (
          <em>Launch27 import</em>
        ) : (
          row.extras.length > 0 && (
            <em>
              +{row.extras.length} extra{row.extras.length > 1 ? "s" : ""}
            </em>
          )
        )}
      </span>
      <span className="bookings-team-cell">
        <i className="bookings-team-avatar gray">?</i>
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
      <span
        className={hasCard || isNonCardBooking ? "bookings-payment-ok" : "bookings-payment-missing"}
      >
        <CreditCard />
        {row.paymentStatus === "captured"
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
      <strong className="bookings-row-price">
        {row.firstCleaningTotalCents === null
          ? "—"
          : `$${(row.firstCleaningTotalCents / 100).toFixed(0)}`}
      </strong>
      <MoreHorizontal />
    </button>
  );
}

export default function NativeBookingsWorkspace({
  realtimeEnabled,
  initialView = "bookings",
  render,
}: {
  realtimeEnabled: boolean;
  initialView?: "bookings" | "leads" | "quotes";
  render?: (model: any) => ReactNode;
}) {
  const [view, setView] = useState<"bookings" | "leads" | "quotes">(initialView);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [date, setDate] = useState(businessDate);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("All");
  // Filters menu (owner, 2026-11-29): skipped, cancelled and moved-away appointments are hidden from the day list unless
  // staff choose to show them. They always stay in the booking's Appointments section.
  const [showInactiveAppointments, setShowInactiveAppointments] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const teamPortalLinkVersion = useRef(0);
  const bookingSaveInFlight = useRef(false);
  const [bookingSavePending, setBookingSavePending] = useState(false);
  const [newBookingOpen, setNewBookingOpen] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduleTime, setRescheduleTime] = useState("");
  const [pendingReschedule, setPendingReschedule] = useState<{
    key: string;
    previousDate: string | null;
    previousTime: string | null;
    date: string;
    time: string;
    submit: (mode: BookingRescheduleMode) => void;
  } | null>(null);
  const [photoLightbox, setPhotoLightbox] = useState<{
    label: "Before" | "After";
    photos: StaffJobPhoto[];
    index: number;
  } | null>(null);
  const listInput = useMemo(
    () => ({
      date,
      status: status === "All" ? undefined : API_STATUS[status],
      query: query.trim() || undefined,
      limit: 200,
    }),
    [date, query, status]
  );
  useEffect(() => {
    if (!isValidDateKey(date)) setDate(businessDate());
  }, [date]);
  const funnelListInput = useMemo(
    () => ({ query: query.trim() || undefined, limit: 200 }),
    [query]
  );
  const listQuery = trpc.bookings.list.useQuery(listInput, {
    staleTime: 10_000,
  });
  const bookingTeamsQuery = trpc.bookings.teams.useQuery(undefined, {
    staleTime: 60_000,
  });
  const funnelListQuery = trpc.bookingFunnel.list.useQuery(funnelListInput, {
    staleTime: 10_000,
  });
  const portalRequestsQuery = trpc.bookings.staffRequests.useQuery(
    { limit: 200 },
    { staleTime: 10_000 }
  );
  const leadflowJobsQuery = trpc.leadflowJobs.list.useQuery(
    { date, query: query.trim() || undefined },
    { staleTime: 10_000 }
  );
  // Native appointments on this day: the Day Board's own visit records, one request per day shown (never per row).
  const dayAppointmentsQuery = trpc.bookings.dayAppointments.useQuery(
    { date, query: query.trim() || undefined },
    { enabled: isValidDateKey(date), staleTime: 10_000 }
  );
  const leadflowJobsImportStatus = trpc.leadflowJobs.importStatus.useQuery(
    undefined,
    { staleTime: 10_000 }
  );
  const importLeadflowJobs =
    trpc.leadflowJobs.importNextThirtyDays.useMutation();
  const syncLeadflowJobsDate = trpc.leadflowJobs.syncDate.useMutation();
  const refreshLeadflowJobDetails =
    trpc.leadflowJobs.refreshImportedDetails.useMutation();
  const updateLeadflowJob = trpc.leadflowJobs.update.useMutation();
  const updateAppointmentExtras = trpc.bookings.updateAppointmentExtras.useMutation();
  const customerMagicLink = trpc.bookings.staffMagicLink.useMutation({
    onSuccess: ({ url }) => {
      if (!navigator.clipboard?.writeText) {
        setImportSummary(`Customer My Home link: ${url}`);
        return;
      }
      void navigator.clipboard
        .writeText(url)
        .then(() => {
          setImportSummary("Customer My Home link copied.");
        })
        .catch(() => {
          setImportSummary(`Customer My Home link: ${url}`);
        });
    },
    onError: error =>
      setImportSummary(
        `Customer My Home link could not be created: ${error.message}`
      ),
  });
  const cancelLeadflowJob = trpc.leadflowJobs.cancel.useMutation();
  const cancelBooking = trpc.bookings.cancel.useMutation();
  // "Skip this visit" on a recurring booking's appointment: the schedule continues (owner-approved 2026-11-30).
  const skipAppointment = trpc.bookings.skipAppointment.useMutation();
  const unassignAppointment = trpc.bookings.unassignAppointment.useMutation();
  const assignBookingTeam = trpc.bookings.assignTeam.useMutation();
  // Owner, 2026-12-11: the team picked in the drawer shows at once. The saved booking replaces it as soon as the booking
  // reloads after the save; if the save fails the pick is undone (the drawer shows the team that is really saved).
  const [pickedTeam, setPickedTeam] = useState<{ bookingId: number; teamId: number; teamName: string; savedAt: number | null } | null>(null);
  const updateBookingDetails = trpc.bookings.updateDetails.useMutation();
  const updateFunnelSchedule = trpc.bookingFunnel.updateSchedule.useMutation();
  const updatePortalSchedule = trpc.bookings.updateStaffRequestSchedule.useMutation();
  const cancelFunnel = trpc.bookingFunnel.cancel.useMutation();
  const cancelPortalRequest = trpc.bookings.cancelStaffRequest.useMutation();
  const selectedBookingId = activeKey?.startsWith("booking:")
    ? Number(activeKey.slice("booking:".length))
    : null;
  const selectedFunnelId = activeKey?.startsWith("funnel:")
    ? Number(activeKey.slice("funnel:".length))
    : null;
  const detailQuery = trpc.bookings.get.useQuery(
    { id: selectedBookingId ?? 0 },
    { enabled: selectedBookingId !== null, staleTime: 10_000 }
  );
  // The opened booking's appointments (loaded only when a booking is opened).
  const appointmentsQuery = trpc.bookings.appointments.useQuery(
    { bookingId: selectedBookingId ?? 0 },
    { enabled: selectedBookingId !== null, staleTime: 10_000 }
  );
  const funnelDetailQuery = trpc.bookingFunnel.get.useQuery(
    { id: selectedFunnelId ?? 0 },
    { enabled: selectedFunnelId !== null, staleTime: 10_000 }
  );
  const hasConnectedRef = useRef(false);
  // When the opened booking's payment status changes (e.g. Place hold / Charge in its Payment section), refresh the day
  // list so its payment column updates without a page reload (owner, 2026-12-03). Nothing else is refetched.
  const lastPaymentStatus = useRef<{ id: number; status: string } | null>(null);
  useEffect(() => {
    const detail = detailQuery.data as { id?: number; paymentStatus?: string } | undefined;
    if (typeof detail?.id !== "number" || typeof detail.paymentStatus !== "string") return;
    const before = lastPaymentStatus.current;
    lastPaymentStatus.current = { id: detail.id, status: detail.paymentStatus };
    if (before && before.id === detail.id && before.status !== detail.paymentStatus) void dayAppointmentsQuery.refetch();
  }, [detailQuery.data]);

  const refreshBookingAndFunnelQueries = () => {
    void funnelListQuery.refetch();
    if (selectedFunnelId !== null) void funnelDetailQuery.refetch();
    void listQuery.refetch();
    void portalRequestsQuery.refetch();
    void leadflowJobsQuery.refetch();
    void dayAppointmentsQuery.refetch();
    if (selectedBookingId !== null) void detailQuery.refetch();
    if (selectedBookingId !== null) void appointmentsQuery.refetch();
  };
  useOpsStream(
    {
      onBookingFunnelUpdate: refreshBookingAndFunnelQueries,
      onConnected: () => {
        if (!hasConnectedRef.current) {
          hasConnectedRef.current = true;
          return;
        }
        refreshBookingAndFunnelQueries();
      },
    },
    { enabled: realtimeEnabled, label: "NativeBookings" }
  );

  const bookings = listQuery.data ?? [];
  const funnelLeads = funnelListQuery.data ?? [];
  const portalRequests = portalRequestsQuery.data ?? [];
  const dayAppointments = dayAppointmentsQuery.data;
  const dayAppointmentsFailed = dayAppointmentsQuery.isError;
  const rows = useMemo<WorkspaceRow[]>(() => {
    const toBookingRow = (booking: (typeof bookings)[number]) => ({
        key: `booking:${booking.id}`,
        source: "booking" as const,
        id: booking.id,
        publicNumber: booking.publicBookingNumber,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        customerEmail: booking.customerEmail,
        status: booking.status,
        requestedLocalDate: booking.requestedLocalDate,
        requestedLocalTime: booking.requestedLocalTime,
        arrivalPreference: booking.arrivalPreference,
        address: booking.address,
        serviceName: booking.serviceName,
        homeType: booking.homeType,
        paymentMethod: booking.paymentMethod,
        bedrooms: booking.bedrooms,
        bathrooms: booking.bathrooms,
        recurrence: booking.recurrence,
        extras: extrasFrom(booking.extras),
        specialRequestNotes: notesFrom(booking.specialRequestNotes),
        assignmentStatus: booking.assignmentStatus,
        assignedTeamId: booking.assignedTeamId,
        assignedTeamName: booking.assignedTeamName,
        paymentStatus: booking.paymentStatus,
        paymentBrand: null,
        paymentLast4: null,
        stripePaymentMethodId: null,
        paymentChargedAt: null,
        firstCleaningTotalCents: booking.firstCleaningTotalCents,
        futureVisitTotalCents: booking.futureVisitTotalCents,
        originalFirstCleaningTotalCents: booking.originalFirstCleaningTotalCents,
        originalFutureVisitTotalCents: booking.originalFutureVisitTotalCents,
        manualAmountRevision: booking.manualAmountRevision,
        companyNotes: booking.companyNotes,
        billedThroughLaunch27: booking.billedThroughLaunch27,
        migratedHomeLabel: booking.migratedHomeLabel,
        reclean: booking.reclean,
      });
    // A booking with appointment records is listed on its appointments' actual dates (below), not on the booking's
    // original date. Until that day's appointments load, native rows wait (no stale or duplicate row); if they cannot
    // load, the booking rows are shown exactly as before.
    const listedByAppointment = new Set(dayAppointments?.bookingIdsWithAppointments ?? []);
    const bookingRows = bookings
      .filter(booking => !isCancelledBookingStatus(booking.status))
      .filter(booking => dayAppointmentsFailed || (dayAppointments !== undefined && !listedByAppointment.has(booking.id)))
      .map(toBookingRow);
    // One row per booking per day (same key as the booking, so a booking can never appear twice on a day). The row
    // shows that appointment's own time, team, price and status; opening it opens the booking (booking-level payment
    // and editing unchanged) with this appointment highlighted.
    const appointmentRows = (dayAppointmentsFailed ? [] : dayAppointments?.appointments ?? [])
      .filter(appointment => !bookingRows.some(row => row.id === appointment.booking.id))
      .filter(appointment => showInactiveAppointments || (!appointment.bookingCancelled && !INACTIVE_APPOINTMENT_STATES.includes(appointment.state)))
      .map(appointment => {
        const row = toBookingRow(appointment.booking);
        // A cancelled booking's open appointments read Cancelled (shown only with the Filters option).
        const state = appointment.bookingCancelled && appointment.state !== "completed" && appointment.state !== "skipped" ? "cancelled" : appointment.state;
        return {
          ...row,
          // A booking reads "completed" after any signed-off visit; an open appointment shows its own state (owner, 2026-12-01).
          status: state === "completed" || state === "skipped" || state === "cancelled" || state === "rescheduled" || row.status === "completed" ? state : row.status,
          requestedLocalDate: appointment.date,
          requestedLocalTime: appointment.time ?? row.requestedLocalTime,
          arrivalPreference: appointment.time === row.requestedLocalTime ? row.arrivalPreference : null,
          assignmentStatus: appointment.teamName ? "assigned" : "unassigned",
          assignedTeamId: appointment.teamId,
          assignedTeamName: appointment.teamName,
          firstCleaningTotalCents: appointment.amountCents ?? row.firstCleaningTotalCents,
          appointment: { jobId: appointment.jobId, state, bookingVisit: appointment.bookingVisit, date: appointment.date, time: appointment.time, amountCents: appointment.amountCents ?? null, extras: appointment.extras ?? null },
          // This appointment's own card payment (every appointment, the first included), for the payment column.
          visitPayment: appointment.payment ?? null,
        };
      });
    const funnelRows = funnelLeads
      .filter(lead => lead.source !== "customer-booking-link" && !lead.bookingId)
      .map(lead => ({
        key: `funnel:${lead.id}`,
        source: "funnel" as const,
        id: lead.id,
        publicNumber: lead.publicFunnelNumber,
        customerName: lead.customerName,
        customerPhone: lead.customerPhone,
        customerEmail: lead.customerEmail,
        status: lead.stage,
        requestedLocalDate: lead.requestedLocalDate,
        requestedLocalTime: lead.requestedLocalTime,
        arrivalPreference: funnelArrivalPreference(lead, bookings),
        address: lead.address,
        serviceName: lead.serviceName,
        bedrooms: lead.bedrooms,
        bathrooms: lead.bathrooms,
        recurrence: lead.recurrence,
        extras: funnelExtrasFrom(lead.extras),
        specialRequestNotes: notesFrom(lead.specialRequestNotes),
        assignmentStatus: "unassigned",
        assignedTeamName: null,
        paymentStatus: lead.paymentLast4 ? "card_on_file" : "not_started",
        paymentBrand: null,
        paymentLast4: lead.paymentLast4,
        stripePaymentMethodId: null,
        paymentChargedAt: null,
        firstCleaningTotalCents: lead.firstCleaningTotalCents,
        futureVisitTotalCents: lead.futureVisitTotalCents,
        companyNotes: null,
      }));
    const quoteRows = funnelLeads
      .filter(lead => lead.source === "customer-booking-link")
      .map(lead => ({
        key: `funnel:${lead.id}`,
        source: "funnel" as const,
        id: lead.id,
        publicNumber: lead.publicFunnelNumber,
        customerName: lead.customerName,
        customerPhone: lead.customerPhone,
        customerEmail: lead.customerEmail,
        status: lead.stage,
        requestedLocalDate: lead.requestedLocalDate,
        requestedLocalTime: lead.requestedLocalTime,
        arrivalPreference: funnelArrivalPreference(lead, bookings),
        address: lead.address,
        serviceName: lead.serviceName,
        bedrooms: lead.bedrooms,
        bathrooms: lead.bathrooms,
        recurrence: lead.recurrence,
        extras: funnelExtrasFrom(lead.extras),
        specialRequestNotes: notesFrom(lead.specialRequestNotes),
        assignmentStatus: "unassigned",
        assignedTeamName: null,
        paymentMethod: (lead.paymentMethod as WorkspaceRow["paymentMethod"]) ?? "card",
        paymentStatus: lead.paymentStatus ?? (lead.paymentLast4 ? "card_on_file" : "not_started"),
        paymentBrand: lead.paymentBrand ?? null,
        paymentLast4: lead.paymentLast4 ?? null,
        paymentChargedAt: null,
        firstCleaningTotalCents: lead.firstCleaningTotalCents,
        futureVisitTotalCents: lead.futureVisitTotalCents,
        companyNotes: null,
      }));
    const inProgressFunnelRows = funnelRows.filter(
      row => row.status === "lead"
    );
    const portalRequestRows = portalRequests
      .filter(request => !isCancelledBookingStatus(request.status))
      .map(request => ({
        key: `portal:${request.id}`,
        source: "portal" as const,
        id: request.id,
        publicNumber: request.publicRequestNumber,
        customerName: request.customerName,
        customerPhone: request.customerPhone,
        customerEmail: request.customerEmail,
        status: request.status,
        requestedLocalDate: request.requestedLocalDate,
        requestedLocalTime: request.requestedLocalTime,
        address: request.address,
        serviceName: request.serviceName,
        bedrooms: null,
        bathrooms: null,
        recurrence: null,
        extras: [],
        specialRequestNotes: request.customerRequest
          ? [request.customerRequest]
          : [],
        assignmentStatus: "unassigned",
        assignedTeamName: null,
        paymentStatus: request.paymentChargedAt
          ? "captured"
          : request.stripePaymentMethodId && request.paymentLast4
            ? "card_on_file"
            : "not_started",
        paymentBrand: request.paymentBrand,
        paymentLast4: request.paymentLast4,
        stripePaymentMethodId: request.stripePaymentMethodId,
        paymentChargedAt: request.paymentChargedAt,
        firstCleaningTotalCents: request.estimatedTotalCents,
        futureVisitTotalCents: null,
        companyNotes: null,
      }));
    const importedRows = (leadflowJobsQuery.data ?? [])
      .filter(
        job =>
          job.bookingId === null && !isCancelledBookingStatus(job.bookingStatus)
      )
      .map(job => {
        const isRealLaunch27Import =
          job.origin === LEADFLOW_JOB_ORIGIN_LAUNCH27 &&
          job.launch27BookingId !== null;
        const sourceReviewStatus =
          !isRealLaunch27Import && job.bookingStatus !== "rescheduled";
        return {
          key: `leadflow:job:${job.id}`,
          source: "leadflow" as const,
          id: job.id,
          publicNumber: isRealLaunch27Import
            ? `L27-${job.launch27BookingId}`
            : `LF-${job.id}`,
          customerName: job.customerName,
          customerPhone: job.customerPhone ?? "",
          customerEmail: job.customerEmail,
          status: sourceReviewStatus
            ? "missing_from_launch27"
            : job.bookingStatus,
          requestedLocalDate: job.jobDate,
          requestedLocalTime: importedTimeFrom(job.serviceDateTime),
          address: job.jobAddress,
          serviceName: job.serviceName,
          bedrooms: job.bedrooms,
          bathrooms: job.bathrooms,
          recurrence: job.frequency,
          extras: importedExtrasFrom(job.extras),
          specialRequestNotes: job.customerNotes ? [job.customerNotes] : [],
          staffNotes: job.staffNotes ?? null,
          assignmentStatus: job.teamName ? "assigned" : "unassigned",
          assignedTeamId: job.teamId,
          assignedTeamName: job.teamName,
          paymentStatus: job.hasStripeCard ? "card_on_file" : "not_started",
          paymentBrand: job.paymentBrand,
          paymentLast4: job.paymentLast4,
          stripePaymentMethodId: null,
          paymentChargedAt: null,
          firstCleaningTotalCents: job.jobTotalCents,
          futureVisitTotalCents: null,
          companyNotes: null,
        };
      });
    const scheduledRows = [
      ...funnelRows.filter(
        row => row.status !== "lead" && !isCancelledBookingStatus(row.status)
      ),
      ...bookingRows,
      ...appointmentRows,
      ...importedRows,
    ]
      .filter(row => row.requestedLocalDate === date)
      .filter(
        row =>
          row.source !== "leadflow" ||
          status === "All" ||
          status === "Confirmed"
      )
      // Booking rows are filtered by the server; appointment rows by the same status here.
      .filter(row => !("appointment" in row && row.appointment) || status === "All" || row.status === API_STATUS[status]);
    const scheduledPortalRows = portalRequestRows.filter(
      row => row.requestedLocalDate === date
    );
    if (view === "bookings") return [...scheduledPortalRows, ...scheduledRows];
    if (view === "quotes") return quoteRows;
    return inProgressFunnelRows;
  }, [
    bookings,
    date,
    dayAppointments,
    dayAppointmentsFailed,
    funnelLeads,
    leadflowJobsQuery.data,
    portalRequests,
    showInactiveAppointments,
    status,
    view,
  ]);
  // The appointment the opened row stands for (highlighted in the booking's Appointments section).
  const activeAppointment = (rows.find(row => row.key === activeKey) as WorkspaceRow | undefined)?.appointment ?? null;
  const activeAppointmentJobId = activeAppointment?.jobId ?? null;
  // Every appointment is rescheduled on its own (owner, 2026-12-07): on a recurring booking, the upcoming appointment open
  // in the Booking CRM moves like on the Day Board, and the booking and its other appointments stay as they are.
  const movableAppointmentJobId = (booking: { recurrence?: string | null }) =>
    isRecurringBookingFrequency(booking.recurrence ?? "one-time") && activeAppointment?.state === "scheduled" ? activeAppointmentJobId : null;
  // No first-appointment fallback (owner, 2026-12-07): a recurring booking's date or time is changed on the appointment staff
  // opened, never on whichever appointment sits on the booking's original date. Only a booking without appointments yet
  // keeps the booking's own schedule save.
  const bookingMoveRefusal = (booking: { recurrence?: string | null }) => {
    if (!isRecurringBookingFrequency(booking.recurrence ?? "one-time")) return null;
    if (activeAppointment) return "Completed or inactive visits cannot be rescheduled.";
    return appointmentsQuery.data?.appointments?.length === 0 ? null : "Choose the appointment to move: open it from its day, then change its date or time.";
  };
  // Extras have one way in (owner, 2026-12-07): on a recurring booking they change on the appointment staff opened, with its
  // "This appointment only / This and future appointments" choice and price difference, never through the booking itself.
  const bookingExtrasRefusal = (booking: { recurrence?: string | null }) => {
    if (!isRecurringBookingFrequency(booking.recurrence ?? "one-time")) return null;
    if (activeAppointment && activeAppointment.state !== "scheduled") return "Only an upcoming appointment's extras can be changed.";
    return appointmentsQuery.data?.appointments?.length === 0 ? null : "Choose the appointment to change: open it from its day, then change its extras.";
  };

  // The opened booking's team card shows an appointment's own team (owner, 2026-12-12): the appointment it was opened
  // from, else its next upcoming appointment. An appointment without a team reads Unassigned; the booking's default team
  // is shown only for a booking with no appointment. A team just picked still shows at once (pickedTeam).
  const appointmentTeam = (booking: { id: number; assignmentStatus: string; assignedTeamId?: number | null; assignedTeamName: string | null }) => {
    const openedRow = rows.find(row => row.key === activeKey && row.source === "booking" && row.id === booking.id);
    const opened = openedRow?.appointment ? openedRow : null;
    const listed = appointmentsQuery.data?.appointments;
    let shown: { jobId: number; date: string; time: string | null; next: boolean; teamId: number | null; teamName: string | null } | "loading" | null = null;
    if (opened?.appointment) {
      const fresh = listed?.find(item => item.jobId === opened.appointment!.jobId);
      shown = { jobId: opened.appointment.jobId, date: opened.appointment.date, time: opened.appointment.time, next: false,
        teamId: fresh ? fresh.teamId : opened.assignedTeamId ?? null, teamName: fresh ? fresh.teamName : opened.assignedTeamName };
    } else if (!listed) {
      shown = "loading";
    } else {
      const today = appointmentsQuery.data?.today ?? "";
      const next = listed.find(item => item.state === "scheduled" && item.date >= today);
      if (next) shown = { jobId: next.jobId, date: next.date, time: next.time, next: true, teamId: next.teamId, teamName: next.teamName };
    }
    const team = pickedTeam && pickedTeam.bookingId === booking.id
      ? { assignmentStatus: "assigned", assignedTeamId: pickedTeam.teamId, assignedTeamName: pickedTeam.teamName }
      : shown === "loading"
        ? { assignmentStatus: "unassigned", assignedTeamId: null, assignedTeamName: null }
        : shown
          ? { assignmentStatus: shown.teamName ? "assigned" : "unassigned", assignedTeamId: shown.teamId, assignedTeamName: shown.teamName }
          : { assignmentStatus: booking.assignmentStatus, assignedTeamId: booking.assignedTeamId, assignedTeamName: booking.assignedTeamName };
    const teamAppointment: WorkspaceRow["teamAppointment"] = shown === "loading" || shown === null ? shown
      : { jobId: shown.jobId, date: shown.date, time: shown.time, next: shown.next };
    return { ...team, teamAppointment };
  };
  const active = useMemo<WorkspaceRow | null>(() => {
    if (selectedBookingId !== null && detailQuery.data) {
      const booking = detailQuery.data;
      return {
        key: `booking:${booking.id}`,
        source: "booking",
        id: booking.id,
        publicNumber: booking.publicBookingNumber,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        customerEmail: booking.customerEmail,
        status: booking.status,
        requestedLocalDate: booking.requestedLocalDate,
        requestedLocalTime: booking.requestedLocalTime,
        arrivalPreference: booking.arrivalPreference,
        address: booking.address,
        serviceName: booking.serviceName,
        homeType: booking.homeType,
        paymentMethod: booking.paymentMethod,
        bedrooms: booking.bedrooms,
        bathrooms: booking.bathrooms,
        recurrence: booking.recurrence,
        extras: extrasFrom(booking.extras),
        specialRequestNotes: notesFrom(booking.specialRequestNotes),
        ...appointmentTeam(booking),
        paymentStatus: booking.paymentStatus,
        paymentBrand: null,
        paymentLast4: null,
        stripePaymentMethodId: null,
        paymentChargedAt: null,
        firstCleaningTotalCents: booking.firstCleaningTotalCents,
        futureVisitTotalCents: booking.futureVisitTotalCents,
        originalFirstCleaningTotalCents: booking.originalFirstCleaningTotalCents,
        originalFutureVisitTotalCents: booking.originalFutureVisitTotalCents,
        manualAmountRevision: booking.manualAmountRevision,
        companyNotes: booking.companyNotes,
        billedThroughLaunch27: booking.billedThroughLaunch27,
        migratedHomeLabel: booking.migratedHomeLabel,
        reclean: booking.reclean,
      };
    }
    if (selectedFunnelId !== null && funnelDetailQuery.data) {
      const lead = funnelDetailQuery.data;
      return {
        key: `funnel:${lead.id}`,
        source: "funnel",
        id: lead.id,
        publicNumber: lead.publicFunnelNumber,
        customerName: lead.customerName,
        customerPhone: lead.customerPhone,
        customerEmail: lead.customerEmail,
        status: lead.stage,
        requestedLocalDate: lead.requestedLocalDate,
        requestedLocalTime: lead.requestedLocalTime,
        arrivalPreference: funnelArrivalPreference(lead, bookings),
        address: lead.address,
        serviceName: lead.serviceName,
        bedrooms: lead.bedrooms,
        bathrooms: lead.bathrooms,
        recurrence: lead.recurrence,
        extras: funnelExtrasFrom(lead.extras),
        specialRequestNotes: notesFrom(lead.specialRequestNotes),
        assignmentStatus: "unassigned",
        assignedTeamName: null,
        paymentStatus: lead.paymentLast4 ? "card_on_file" : "not_started",
        ...(lead.source === "customer-booking-link" ? {
          paymentMethod: (lead.paymentMethod as WorkspaceRow["paymentMethod"]) ?? "card",
          paymentStatus: lead.paymentStatus ?? (lead.paymentLast4 ? "card_on_file" : "not_started"),
        } : {}),
        paymentBrand: null,
        paymentLast4: lead.paymentLast4,
        stripePaymentMethodId: null,
        paymentChargedAt: null,
        firstCleaningTotalCents: lead.firstCleaningTotalCents,
        futureVisitTotalCents: lead.futureVisitTotalCents,
        companyNotes: null,
      };
    }
    return rows.find(row => row.key === activeKey) ?? null;
  }, [
    activeKey,
    appointmentsQuery.data,
    bookings,
    detailQuery.data,
    funnelDetailQuery.data,
    pickedTeam,
    rows,
    selectedBookingId,
    selectedFunnelId,
  ]);
  // The booking and its appointments reloaded after the save: from now on the drawer shows the saved team (the
  // appointment's own, owner 2026-12-12 — so the pick stays until the appointments have reloaded too, with no flicker).
  useEffect(() => {
    if (pickedTeam?.savedAt != null && detailQuery.dataUpdatedAt > pickedTeam.savedAt &&
      appointmentsQuery.dataUpdatedAt > pickedTeam.savedAt) setPickedTeam(null);
  }, [pickedTeam, detailQuery.dataUpdatedAt, appointmentsQuery.dataUpdatedAt]);
  const activeSaveSelection = useRef(active);
  activeSaveSelection.current = active;
  const copyCustomerMagicLink = () => {
    if (!active?.customerName || !active.customerPhone) {
      setImportSummary(
        "Customer name and phone number are required to create a My Home link."
      );
      return;
    }
    customerMagicLink.mutate({
      customerName: active.customerName,
      customerPhone: active.customerPhone,
      customerEmail: active.customerEmail,
    });
  };
  // Owner, 2026-12-26: the sign-off, photos and portal state belong to the visit that was cleaned. A booking opened from
  // its day shows that day's visit; a booking opened on its own shows its latest visit up to today (not a future one).
  const lastCleanedVisitJobId = active?.source === "booking" && activeAppointmentJobId === null
    ? [...(appointmentsQuery.data?.appointments ?? [])]
      .filter(item => item.date <= (appointmentsQuery.data?.today ?? "") && !INACTIVE_APPOINTMENT_STATES.includes(item.state))
      .sort((x, y) => y.date.localeCompare(x.date) || y.jobId - x.jobId)[0]?.jobId ?? null
    : null;
  const openVisitJobId = active?.source === "booking" ? activeAppointmentJobId ?? lastCleanedVisitJobId : null;
  const activePhotoBookingKey = active
    ? openVisitJobId !== null ? `leadflow:${openVisitJobId}` : `${active.source}:${active.id}`
    : "leadflow:0";
  const staffPhotosQuery = trpc.leadflowJobs.staffPhotos.useQuery(
    { bookingKey: activePhotoBookingKey },
    { enabled: active !== null, staleTime: 10_000 }
  );
  const staffSignoffQuery = trpc.leadflowJobs.staffSignoff.useQuery(
    { bookingKey: activePhotoBookingKey },
    { enabled: active !== null, staleTime: 10_000 }
  );
  const staffPhotos = staffPhotosQuery.data ?? [];
  const staffMessagesQuery = trpc.leadflowJobs.staffMessages.useQuery(
    { bookingKey: activePhotoBookingKey },
    {
      enabled: active?.source === "leadflow" || active?.source === "booking",
      staleTime: 10_000,
    }
  );
  const staffMessages = (staffMessagesQuery.data ??
    []) as StaffBookingMessage[];
  const beforePhotos = staffPhotos.filter(
    photo => photo.photoType === "before"
  );
  const afterPhotos = staffPhotos.filter(
    photo => photo.photoType === "after" || photo.photoType === "general"
  );
  const activePhoto = photoLightbox
    ? photoLightbox.photos[photoLightbox.index]
    : null;

  useEffect(() => {
    if (!photoLightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPhotoLightbox(null);
      if (event.key === "ArrowLeft")
        setPhotoLightbox(current =>
          current && current.index > 0
            ? { ...current, index: current.index - 1 }
            : current
        );
      if (event.key === "ArrowRight")
        setPhotoLightbox(current =>
          current && current.index < current.photos.length - 1
            ? { ...current, index: current.index + 1 }
            : current
        );
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [photoLightbox]);

  // The date and time the open visit has now (owner, 2026-12-16): the appointment staff opened, else the record's own.
  // A schedule save is a change only when it differs from this (before, a booking's first date and time were used, so
  // moving a visit to that time did nothing and a time-only change could move the visit to the booking's first date).
  const scheduleNow = {
    date: (active?.source === "booking" && activeAppointment?.date ? activeAppointment.date : active?.requestedLocalDate) ?? "",
    time: (active?.source === "booking" && activeAppointment?.date ? activeAppointment.time ?? active.requestedLocalTime : active?.requestedLocalTime) ?? "",
  };
  // The Reschedule window starts on the date and time the open visit has now (owner, 2026-12-16: it showed the booking's
  // first date and time while the top of the drawer showed the visit's).
  useEffect(() => {
    const schedulable = active?.source === "leadflow" || active?.source === "booking" || active?.source === "funnel" || active?.source === "portal";
    setRescheduleDate(schedulable ? scheduleNow.date : "");
    setRescheduleTime(schedulable ? scheduleNow.time : "");
  }, [active?.key, active?.source, scheduleNow.date, scheduleNow.time]);

  const dates = useMemo(
    () => [-1, 0, 1, 2].map(offset => shiftDate(date, offset)),
    [date]
  );
  const activeBookingRows = useMemo(
    () => rows.filter(isActiveBookingRow),
    [rows]
  );
  const metricRows = view === "bookings" ? activeBookingRows : rows;
  const revenueCents = metricRows.reduce(
    (total, row) => total + (row.firstCleaningTotalCents ?? 0),
    0
  );
  const assigned = metricRows.filter(
    row => row.assignmentStatus === "assigned"
  ).length;
  const cards = metricRows.filter(
    row =>
      row.paymentStatus === "card_on_file" || row.paymentStatus === "captured"
  ).length;
  const portalPaymentAvailable =
    active?.source === "portal" &&
    Boolean(
      active.stripePaymentMethodId &&
        active.paymentLast4 &&
        active.firstCleaningTotalCents !== null
    );
  const cancellationPending =
    cancelLeadflowJob.isPending ||
    cancelBooking.isPending ||
    cancelFunnel.isPending ||
    cancelPortalRequest.isPending;
  const assignActiveBookingTeam = (teamId: number) => {
    if (!active || active.source !== "booking" || assignBookingTeam.isPending)
      return;
    teamPortalLinkVersion.current += 1;
    const bookingId = active.id;
    const pickedName = bookingTeamsQuery.data?.find(team => team.id === teamId)?.name;
    setPickedTeam(pickedName ? { bookingId, teamId, teamName: pickedName, savedAt: null } : null);
    assignBookingTeam.mutate(
      { bookingId: active.id, teamId },
      {
        onSuccess: ({ teamName }) => {
          setPickedTeam(current => current?.bookingId === bookingId && current.teamId === teamId ? { ...current, teamName, savedAt: Date.now() } : current);
          setImportSummary(null); // assigned: the team shows on the booking; no green banner (owner, 2026-12-16)
          refreshBookingAndFunnelQueries();
        },
        onError: error => {
          setPickedTeam(current => current?.bookingId === bookingId ? null : current);
          setImportSummary(
            `Team assignment could not be saved: ${error.message}`
          );
        },
      }
    );
  };
  const scheduleSavePending = bookingSavePending || updateLeadflowJob.isPending || updateBookingDetails.isPending || updateFunnelSchedule.isPending || updatePortalSchedule.isPending;
  useEffect(() => {
    setPendingReschedule(null);
  }, [active?.key, active?.requestedLocalDate, active?.requestedLocalTime]);
  /** How a schedule save ends (owner, 2026-12-16). `before` runs first, once any "this visit or all future" choice is made
   *  (the drawer's other changes, saved by the same "Save changes"); the schedule is saved only if it returns true. */
  type ScheduleSaveResult = { onSaved?: () => void; onFailed?: (message: string) => void; before?: () => Promise<boolean> };
  const scheduleFailed = (result: ScheduleSaveResult | undefined, message: string) => result?.onFailed ? result.onFailed(message) : setImportSummary(message);
  const requestScheduleSave = (
    requestedLocalDate: string,
    requestedLocalTime: string,
    submit: (mode: BookingRescheduleMode) => void,
    result?: ScheduleSaveResult,
  ) => {
    if (!active || scheduleSavePending || pendingReschedule) return;
    if (!bookingRescheduleDateSchema.safeParse(requestedLocalDate).success || !bookingRescheduleTimeSchema.safeParse(requestedLocalTime).success) {
      scheduleFailed(result, "Choose a valid booking date and time before saving.");
      return;
    }
    const changed = requestedLocalDate !== scheduleNow.date || requestedLocalTime !== scheduleNow.time;
    const before = result?.before;
    const run = (mode: BookingRescheduleMode) => before ? void before().then(ok => { if (ok) submit(mode); }) : submit(mode);
    if (changed && isRecurringBookingFrequency(active.recurrence)) {
      setPendingReschedule({ key: active.key, previousDate: active.requestedLocalDate, previousTime: active.requestedLocalTime, date: requestedLocalDate, time: requestedLocalTime, submit: run });
      return;
    }
    run("visit");
  };
  const confirmScheduleSave = (mode: BookingRescheduleMode) => {
    if (!pendingReschedule || scheduleSavePending) return;
    if (active?.key !== pendingReschedule.key || active.requestedLocalDate !== pendingReschedule.previousDate || active.requestedLocalTime !== pendingReschedule.previousTime) {
      setPendingReschedule(null);
      setImportSummary("This booking changed. Review its current schedule before saving.");
      return;
    }
    setPendingReschedule(null);
    pendingReschedule.submit(mode);
  };
  const scheduleSaved = (_name: string, targetDate: string, targetTime: string, result?: ScheduleSaveResult) => {
    // No banner (owner, 2026-12-16): the Reschedule window shows "Saved" and closes.
    void targetTime;
    setImportSummary(null);
    setDate(targetDate);
    refreshBookingAndFunnelQueries();
    result?.onSaved?.();
  };
  const updateActiveBookingDetails = (input: {
    extras: Array<{ id: string; quantity: number }>;
    firstCleaningTotalCents: number;
    companyNotes?: string | null;
  }, options?: { detailsChanged: boolean; beforeSubmit?: () => Promise<boolean>;
    // Extras of the open appointment of a recurring booking (owner, 2026-12-07), instead of the booking's extras.
    appointmentExtras?: { jobId: number; previous: Array<{ id: string; quantity: number }>; extras: Array<{ id: string; quantity: number }>; scope: "visit" | "future" } }): Promise<boolean> => {
    if (!active || active.source !== "booking" || scheduleSavePending || pendingReschedule || bookingSaveInFlight.current) return Promise.resolve(false);
    const booking = active;
    // Extras and price only. A new date/time is saved by saveDrawerChanges, which calls this first (owner, 2026-12-16:
    // one "Save changes" for everything). Resolves true when saved.
    const extrasKeyOf = (extras: Array<{ id: string; quantity: number }>) =>
      JSON.stringify(extras.map(({ id, quantity }) => ({ id, quantity })).sort((a, b) => a.id.localeCompare(b.id)));
    const throughAppointment = options?.appointmentExtras !== undefined && options.appointmentExtras.jobId === movableAppointmentJobId(booking);
    const extrasRefusal = !throughAppointment && extrasKeyOf(input.extras) !== extrasKeyOf(booking.extras ?? []) ? bookingExtrasRefusal(booking) : null;
    if (extrasRefusal) { setImportSummary(extrasRefusal); return Promise.resolve(false); }
    const submit = async (): Promise<boolean> => {
      if (bookingSaveInFlight.current || activeSaveSelection.current?.key !== booking.key ||
          activeSaveSelection.current.requestedLocalDate !== booking.requestedLocalDate ||
          activeSaveSelection.current.requestedLocalTime !== booking.requestedLocalTime) return false;
      bookingSaveInFlight.current = true;
      setBookingSavePending(true);
      let amountSaved = false;
      try {
        // Preserve the existing schedule-scope choice before making any write.
        // Amount-only saves never submit legacy details or reset recurring intent.
        if (options?.beforeSubmit) {
          if (!await options.beforeSubmit()) {
            setImportSummary("Booking updates stopped. Review the amount message and reload the booking before saving again.");
            refreshBookingAndFunnelQueries();
            return false;
          }
          amountSaved = true;
        }
        if (activeSaveSelection.current?.key !== booking.key ||
            activeSaveSelection.current.requestedLocalDate !== booking.requestedLocalDate ||
            activeSaveSelection.current.requestedLocalTime !== booking.requestedLocalTime) {
          setImportSummary(amountSaved ? "Amount saved. Other updates stopped because the selected booking changed." : "This booking changed. Review its current details before saving.");
          refreshBookingAndFunnelQueries();
          return false;
        }
        const appointmentExtras = options?.appointmentExtras;
        const appointmentJobId = appointmentExtras ? movableAppointmentJobId(booking) : null;
        if (appointmentJobId !== null) {
          if (!options || options.detailsChanged) {
            if (appointmentExtras?.jobId === appointmentJobId) await updateAppointmentExtras.mutateAsync({ bookingId: booking.id, ...appointmentExtras });
            else await updateBookingDetails.mutateAsync({ bookingId: booking.id, ...input });
          }
        } else if (!options || options.detailsChanged) {
          await updateBookingDetails.mutateAsync({ bookingId: booking.id, ...input });
        }
        setImportSummary(null);
        refreshBookingAndFunnelQueries();
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Please try again.";
        setImportSummary(`${amountSaved ? "Amount saved, but other booking updates" : "Booking updates"} could not be saved: ${message}`);
        if (amountSaved) refreshBookingAndFunnelQueries();
        return false;
      } finally {
        bookingSaveInFlight.current = false;
        setBookingSavePending(false);
      }
    };
    return submit();
  };
  const updateActiveBookingSchedule = (input: {
    requestedLocalDate?: string;
    requestedLocalTime?: string;
    recurrence?: "one-time" | "weekly" | "biweekly" | "triweekly" | "fourweekly" | "monthly";
    keepJobId?: number;
  }, result?: ScheduleSaveResult) => {
    if (!active || active.source !== "booking" || scheduleSavePending || pendingReschedule) return;
    const booking = active;
    // A date or time change is compared with the open visit's own date and time (owner, 2026-12-16); a frequency change
    // keeps comparing with the booking's.
    const base = input.recurrence === undefined ? scheduleNow : { date: booking.requestedLocalDate ?? "", time: booking.requestedLocalTime ?? "" };
    const targetDate = input.requestedLocalDate ?? booking.requestedLocalDate;
    const targetTime = input.requestedLocalTime ?? booking.requestedLocalTime;
    const changed = targetDate !== base.date || targetTime !== base.time;
    const appointmentJobId = changed && targetDate && targetTime && input.recurrence === undefined ? movableAppointmentJobId(booking) : null;
    const refusal = changed && input.recurrence === undefined && appointmentJobId === null ? bookingMoveRefusal(booking) : null;
    if (refusal) { scheduleFailed(result, refusal); return; }
    const submit = (rescheduleMode?: BookingRescheduleMode) => appointmentJobId !== null && targetDate && targetTime ? updateLeadflowJob.mutate(
      { jobId: appointmentJobId, jobDate: targetDate, jobTime: targetTime, rescheduleMode, source: "booking_crm" },
      {
        onSuccess: () => scheduleSaved(booking.customerName, targetDate, targetTime, result),
        onError: error => scheduleFailed(result, `Booking schedule could not be saved: ${error.message}`),
      },
    ) : updateBookingDetails.mutate(
      { bookingId: booking.id, ...input, ...(changed ? { rescheduleMode } : {}) },
      {
        onSuccess: () => {
          if (changed && targetDate && targetTime) scheduleSaved(booking.customerName, targetDate, targetTime, result);
          else { setImportSummary(null); refreshBookingAndFunnelQueries(); result?.onSaved?.(); }
        },
        onError: error => scheduleFailed(result, `Booking schedule could not be saved: ${error.message}`),
      },
    );
    if (changed) requestScheduleSave(targetDate ?? "", targetTime ?? "", submit, result);
    else submit();
  };
  const updateFunnelRecordSchedule = (input: { requestedLocalDate: string; requestedLocalTime: string }, result?: ScheduleSaveResult) => {
    if (!active || active.source !== "funnel" || scheduleSavePending || pendingReschedule) return;
    const record = active;
    requestScheduleSave(input.requestedLocalDate, input.requestedLocalTime, rescheduleMode => updateFunnelSchedule.mutate(
      { id: record.id, ...input, rescheduleMode },
      { onSuccess: () => scheduleSaved(record.customerName, input.requestedLocalDate, input.requestedLocalTime, result), onError: error => scheduleFailed(result, `Booking lead schedule could not be saved: ${error.message}`) },
    ), result);
  };
  const updatePortalRecordSchedule = (input: { requestedLocalDate: string; requestedLocalTime: string }, result?: ScheduleSaveResult) => {
    if (!active || active.source !== "portal" || scheduleSavePending || pendingReschedule) return;
    const record = active;
    requestScheduleSave(input.requestedLocalDate, input.requestedLocalTime, rescheduleMode => updatePortalSchedule.mutate(
      { id: record.id, ...input, rescheduleMode },
      { onSuccess: () => scheduleSaved(record.customerName, input.requestedLocalDate, input.requestedLocalTime, result), onError: error => scheduleFailed(result, `Service request schedule could not be saved: ${error.message}`) },
    ), result);
  };
  const updateActiveRecordSchedule = (result?: ScheduleSaveResult) => {
    if (!active || scheduleSavePending || pendingReschedule) return;
    const input = { requestedLocalDate: rescheduleDate, requestedLocalTime: rescheduleTime };
    if (active.source === "booking") return updateActiveBookingSchedule(input, result);
    if (active.source === "funnel") return updateFunnelRecordSchedule(input, result);
    if (active.source === "portal") return updatePortalRecordSchedule(input, result);
    const record = active;
    requestScheduleSave(rescheduleDate, rescheduleTime, rescheduleMode => updateLeadflowJob.mutate(
      { jobId: record.id, jobDate: rescheduleDate, jobTime: rescheduleTime, rescheduleMode },
      { onSuccess: () => scheduleSaved(record.customerName, rescheduleDate, rescheduleTime, result), onError: error => scheduleFailed(result, `Booking schedule could not be saved: ${error.message}`) },
    ), result);
  };
  // A new date/time picked in the Reschedule window and not saved yet (owner, 2026-12-16).
  const scheduleDirty = Boolean(active) && rescheduleDate !== "" &&
    (rescheduleDate !== scheduleNow.date || rescheduleTime !== scheduleNow.time);
  const resetReschedule = () => { setRescheduleDate(scheduleNow.date); setRescheduleTime(scheduleNow.time); };
  /** The drawer's one "Save changes" (owner, 2026-12-16): extras/price (`details`, the arguments of
   *  updateActiveBookingDetails) and the new date/time together. A recurring booking's "this visit or all future" choice
   *  comes first; nothing is written if it is cancelled. Then the extras/price, then the date/time. `onSaved` runs once all
   *  of it is saved; any problem shows as a message and the drawer stays open. */
  const saveDrawerChanges = (changes: { details?: Parameters<typeof updateActiveBookingDetails>; onSaved: () => void }) => {
    if (!active || scheduleSavePending || pendingReschedule || bookingSaveInFlight.current) return;
    const details = changes.details;
    if (scheduleDirty) {
      let detailsSaved = false;
      updateActiveRecordSchedule({
        before: details ? () => updateActiveBookingDetails(...details).then(ok => { detailsSaved = ok; return ok; }) : undefined,
        onSaved: changes.onSaved,
        onFailed: message => setImportSummary(detailsSaved ? `${message} The other changes were saved.` : message),
      });
      return;
    }
    if (details) void updateActiveBookingDetails(...details).then(ok => { if (ok) changes.onSaved(); });
  };
  const rescheduleChoice = <BookingRescheduleChoice open={pendingReschedule !== null} date={pendingReschedule?.date ?? ""} time={pendingReschedule?.time ?? ""} pending={scheduleSavePending} onCancel={() => setPendingReschedule(null)} onChoose={confirmScheduleSave} />;
  const skipActiveAppointment = () => {
    if (!active || active.source !== "booking" || activeAppointmentJobId === null || skipAppointment.isPending) return;
    skipAppointment.mutate({ bookingId: active.id, jobId: activeAppointmentJobId }, {
      onSuccess: result => {
        // Skipped: no green banner (owner, 2026-12-16), except when no next visit was added (owner, 2026-12-29).
        setImportSummary(result.scheduleNotice ? `Skipped. ${result.scheduleNotice}` : null);
        refreshBookingAndFunnelQueries();
        void appointmentsQuery.refetch();
        void dayAppointmentsQuery.refetch();
      },
      onError: error => setImportSummary(`Skip failed: ${error.message}`),
    });
  };
  // Unassign one appointment (owner-approved 2026-12-06): only that appointment loses its team; nothing is sent.
  const unassignActiveAppointment = () => {
    if (!active || active.source !== "booking" || activeAppointmentJobId === null || unassignAppointment.isPending) return;
    unassignAppointment.mutate({ bookingId: active.id, jobId: activeAppointmentJobId }, {
      onSuccess: result => {
        void result;
        setImportSummary(null); // unassigned: no green banner (owner, 2026-12-16)
        refreshBookingAndFunnelQueries();
        void appointmentsQuery.refetch();
        void dayAppointmentsQuery.refetch();
      },
      onError: error => setImportSummary(`Unassign failed: ${error.message}`),
    });
  };
  const cancelActiveRecord = () => {
    if (!active || cancellationPending) return;
    const onSuccess = () => {
      setImportSummary(null); // cancelled: the drawer closes; no green banner (owner, 2026-12-16)
      setActiveKey(null);
      refreshBookingAndFunnelQueries();
    };
    const onError = (error: { message: string }) =>
      setImportSummary(`Cancellation failed: ${error.message}`);
    if (active.source === "leadflow") {
      cancelLeadflowJob.mutate({ jobId: active.id }, { onSuccess, onError });
      return;
    }
    if (active.source === "booking") {
      cancelBooking.mutate({ id: active.id }, { onSuccess, onError });
      return;
    }
    if (active.source === "funnel") {
      cancelFunnel.mutate({ id: active.id }, { onSuccess, onError });
      return;
    }
    cancelPortalRequest.mutate({ id: active.id }, { onSuccess, onError });
  };

  if (render)
    return (
      <>
        {render({
          active,
          activeKey,
          activePhoto,
          activePhotoBookingKey,
          activeAppointmentJobId,
          activeAppointment,
          appointmentsQuery,
          dayAppointmentsQuery,
          assignActiveBookingTeam,
          assignBookingTeam,
          teamPortalLinkVersion,
          afterPhotos,
          assigned,
          beforePhotos,
          bookingTeams: bookingTeamsQuery.data ?? [],
          bookingTeamsQuery,
          cancellationPending,
          cancelActiveRecord,
          skipActiveAppointment,
          skipAppointmentPending: skipAppointment.isPending,
          unassignActiveAppointment,
          unassignAppointmentPending: unassignAppointment.isPending,
          cards,
          customerMagicLink,
          date,
          dates,
          detailQuery,
          funnelDetailQuery,
          funnelListQuery,
          importLeadflowJobs,
          importSummary,
          leadflowJobsImportStatus,
          leadflowJobsQuery,
          listQuery,
          metricRows,
          photoLightbox,
          portalPaymentAvailable,
          refreshBookingAndFunnelQueries,
          refreshLeadflowJobDetails,
          rescheduleDate,
          rescheduleTime,
          scheduleNow,
          scheduleDirty,
          resetReschedule,
          saveDrawerChanges,
          scheduleSavePending,
          bookingSavePending,
          revenueCents,
          rows,
          setActiveKey,
          setDate,
          setImportSummary,
          setPhotoLightbox,
          setQuery,
          setRescheduleDate,
          setRescheduleTime,
          setStatus,
          setShowInactiveAppointments,
          showInactiveAppointments,
          setView,
          staffMessages,
          staffMessagesQuery,
          staffPhotosQuery,
          staffSignoffQuery,
          status,
          syncLeadflowJobsDate,
          updateLeadflowJob,
          updateFunnelSchedule,
          updatePortalSchedule,
          updateFunnelRecordSchedule,
          updatePortalRecordSchedule,
          updateActiveBookingDetails,
          updateActiveBookingSchedule,
          updateActiveRecordSchedule,
          updateBookingDetails,
          view,
          query,
          copyCustomerMagicLink,
        })}
        {rescheduleChoice}
      </>
    );

  return (
    <main className={`bookings-ops-shell ${active ? "has-detail" : ""}`}>
      {rescheduleChoice}
      {active && (
        <BookingSignoffReview
          bookingKey={activePhotoBookingKey}
          signoff={staffSignoffQuery.data}
          isLoading={staffSignoffQuery.isLoading}
          isError={staffSignoffQuery.isError}
        />
      )}
      {active && (
        <BookingMessageReview
          bookingKey={activePhotoBookingKey}
          source={active.source}
          messages={staffMessages}
          isLoading={staffMessagesQuery.isLoading}
          isError={staffMessagesQuery.isError}
        />
      )}
      <section className="bookings-ops-main">
        <header className="bookings-ops-header">
          <div>
            <p>OPERATIONS · BOOKINGS</p>
            <h1>Bookings</h1>
            <span>
              {view === "bookings"
                ? "Native requests and isolated Launch27 imports appear here for review."
                : "Phone-captured booking leads appear here while customers finish the flow."}
            </span>
            {importSummary && <p>{importSummary}</p>}
            {importLeadflowJobs.error && (
              <p role="alert">
                Import failed: {importLeadflowJobs.error.message}
              </p>
            )}
            {refreshLeadflowJobDetails.error && (
              <p role="alert">
                Launch27 detail refresh failed:{" "}
                {refreshLeadflowJobDetails.error.message}
              </p>
            )}
          </div>
          <button
            type="button"
            className="bookings-new-booking"
            onClick={() => window.location.assign("/review/internal-booking")}
          >
            <Plus />
            New booking
          </button>
          <button
            type="button"
            className="bookings-new-booking"
            disabled={refreshLeadflowJobDetails.isPending}
            onClick={() =>
              refreshLeadflowJobDetails.mutate(undefined, {
                onSuccess: result => {
                  setImportSummary(
                    `Launch27 details: ${result.refreshed}/${result.checked} jobs refreshed; ${result.dateErrors} day errors.`
                  );
                  void leadflowJobsQuery.refetch();
                },
              })
            }
          >
            <CreditCard />
            {refreshLeadflowJobDetails.isPending
              ? "Refreshing…"
              : "Refresh team & card details"}
          </button>
          <button
            type="button"
            className="bookings-new-booking"
            disabled={
              importLeadflowJobs.isPending ||
              leadflowJobsImportStatus.data?.completed === true
            }
            title={
              leadflowJobsImportStatus.data?.completed
                ? "The initial 30-day Launch27 import is complete."
                : undefined
            }
            onClick={() =>
              importLeadflowJobs.mutate(undefined, {
                onSuccess: result => {
                  setImportSummary(
                    `30-day import: ${result.totals.active} active jobs; ${result.totals.created} added; ${result.totals.updated} refreshed; ${result.totals.errors} day errors.`
                  );
                  void leadflowJobsQuery.refetch();
                  void leadflowJobsImportStatus.refetch();
                },
              })
            }
          >
            <CalendarDays />
            {importLeadflowJobs.isPending
              ? "Importing…"
              : leadflowJobsImportStatus.data?.completed
                ? "Initial import completed"
                : "Import next 30 days"}
          </button>
        </header>
        <div className="bookings-toolbar">
          <div
            className="bookings-status-tabs"
            aria-label="Bookings workspace view"
          >
            <button
              type="button"
              className={view === "bookings" ? "active" : ""}
              onClick={() => setView("bookings")}
            >
              Bookings
            </button>
            <button
              type="button"
              className={view === "leads" ? "active" : ""}
              onClick={() => setView("leads")}
            >
              Leads
            </button>
          </div>
          {view === "bookings" && (
            <>
              {/* The "Sync <day>" button is hidden (owner, 2026-12-23, after a sync preceded a database outage). */}
              <button
                type="button"
                className="bookings-filter-button"
                disabled={!active || cancellationPending}
                onClick={cancelActiveRecord}
              >
                <X />
                {cancellationPending
                  ? "Cancelling…"
                  : "Cancel selected booking"}
              </button>
            </>
          )}
        </div>
        {view === "bookings" && (
          <div className="bookings-date-rail" aria-label="Select booking date">
            {dates.filter(isValidDateKey).map(option => {
              const item = dateAtNoon(option);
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
            <label>
              <CalendarDays />
              <input
                aria-label="Choose booking date"
                type="date"
                value={date}
                onChange={event => setDate(event.target.value)}
              />
            </label>
          </div>
        )}
        <div className="bookings-metric-row" aria-label="Booking metrics">
          <article>
            <span className="bookings-metric-icon coral">
              <CalendarDays />
            </span>
            <div>
              <small>{view === "bookings" ? "BOOKINGS" : "LEADS"}</small>
              <strong>{metricRows.length}</strong>
              <p>{view === "bookings" ? "on selected date" : "in progress"}</p>
            </div>
          </article>
          <article>
            <span className="bookings-metric-icon violet">
              <Users />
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
            <span className="bookings-metric-icon green">
              <CreditCard />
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
            <span className="bookings-metric-icon gold">$</span>
            <div>
              <small>REVENUE</small>
              <strong>${(revenueCents / 100).toLocaleString()}</strong>
              <p>active first-clean totals</p>
            </div>
          </article>
        </div>
        <div className="bookings-toolbar">
          <div className="bookings-search-box">
            <Search />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="Search customer, address, or request number"
            />
          </div>
          {view === "bookings" ? (
            <div className="bookings-status-tabs">
              {(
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
              ))}
            </div>
          ) : (
            <div className="bookings-status-tabs">
              <button type="button" className="active">
                Lead / In progress
              </button>
            </div>
          )}
          <button type="button" className="bookings-filter-button" disabled>
            <Filter />
            Filters
          </button>
        </div>
        <div
          className="bookings-list"
          aria-label={
            view === "bookings"
              ? "LeadFlow bookings list"
              : "Native LeadFlow leads list"
          }
        >
          <div className="bookings-list-head">
            <span>TIME & CUSTOMER</span>
            <span>SERVICE</span>
            <span>TEAM</span>
            <span>PAYMENT</span>
            <span>TOTAL</span>
            <span />
          </div>
          {listQuery.isLoading ||
          funnelListQuery.isLoading ||
          leadflowJobsQuery.isLoading ? (
            <div className="bookings-empty-day">
              <Loader2 className="animate-spin" />
              <h3>Loading {view}</h3>
            </div>
          ) : listQuery.error ||
            funnelListQuery.error ||
            leadflowJobsQuery.error ? (
            <div className="bookings-empty-day">
              <X />
              <h3>Could not load {view}</h3>
              <p>
                {listQuery.error?.message ??
                  funnelListQuery.error?.message ??
                  leadflowJobsQuery.error?.message}
              </p>
            </div>
          ) : rows.length ? (
            rows.map(row => (
              <BookingListRow
                key={row.key}
                row={row}
                selected={activeKey === row.key}
                onSelect={() => setActiveKey(row.key)}
              />
            ))
          ) : (
            <div className="bookings-empty-day">
              <CalendarDays />
              <h3>No {view} found</h3>
              <p>
                {view === "bookings"
                  ? "Try another date or clear your filters."
                  : "New phone-captured leads will appear here."}
              </p>
            </div>
          )}
        </div>
      </section>
      {active && (
        <aside
          className="bookings-detail-panel"
          aria-label={`Booking details for ${active.customerName}`}
        >
          <header>
            <div>
              <small>{active.publicNumber}</small>
              <h2>{active.customerName}</h2>
              <span
                className={
                  active.status === "lead" ||
                  active.status === "needs_attention"
                    ? "bookings-detail-status attention"
                    : "bookings-detail-status"
                }
              >
                {labelStatus(active.status)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveKey(null)}
              aria-label="Close booking detail panel"
            >
              <X />
            </button>
          </header>
          <div className="bookings-detail-scroll">
            <section className="bookings-detail-summary">
              <div>
                <CalendarDays />
                <span>
                  <small>REQUESTED TIME</small>
                  <strong>
                    {active.requestedLocalTime && active.requestedLocalDate
                      ? `${getBookingArrivalWindowLabel(active.requestedLocalTime, active.arrivalPreference) ?? displayTime(active.requestedLocalTime)} · ${displayDate(active.requestedLocalDate)}`
                      : "Not selected yet"}
                  </strong>
                </span>
              </div>
              <div>
                <MapPin />
                <span>
                  <small>ADDRESS</small>
                  <strong>{active.address ?? "Not entered yet"}</strong>
                </span>
              </div>
            </section>
            <section className="bookings-editor-section">
              <div className="bookings-section-title">
                <div>
                  <small>SERVICE & EXTRAS</small>
                  <h3>{active.serviceName ?? "Booking details in progress"}</h3>
                </div>
                <strong>
                  {active.firstCleaningTotalCents === null
                    ? "—"
                    : `$${(active.firstCleaningTotalCents / 100).toFixed(0)}`}
                </strong>
              </div>
              <p className="bookings-home-line">
                {active.migratedHomeLabel
                  ? active.migratedHomeLabel
                  : active.bedrooms === null || active.bathrooms === null
                  ? "Room details not entered yet"
                  : `${active.bedrooms === 0 ? "Studio" : `${active.bedrooms} bedrooms`} · ${active.bathrooms} bathrooms${active.homeType ? ` · ${active.homeType}` : ""}`}
              </p>
              <div className="bookings-selected-extras">
                {active.extras.length ? (
                  active.extras.map(extra => (
                    <button type="button" disabled key={extra.id}>
                      {extra.label}
                      {extra.quantity > 1 ? ` × ${extra.quantity}` : ""}
                    </button>
                  ))
                ) : (
                  <button type="button" disabled>
                    Nothing extra
                  </button>
                )}
              </div>
            </section>
            <section className="bookings-editor-section">
              <small>RECURRING PREFERENCE</small>
              {active.source === "leadflow" ? (
                <div className="bookings-choice-grid">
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
                      disabled={updateLeadflowJob.isPending}
                      onClick={() =>
                        updateLeadflowJob.mutate(
                          { jobId: active.id, frequency },
                          { onSuccess: refreshBookingAndFunnelQueries }
                        )
                      }
                    >
                      {frequency}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="bookings-choice-grid">
                  <button type="button" className="choice-active" disabled>
                    {active.recurrence
                      ? labelRecurrence(active.recurrence)
                      : "Not selected"}
                  </button>
                </div>
              )}
              <p className="bookings-editor-hint">
                {active.source === "leadflow"
                  ? "The selected interval creates the next LeadFlow job at end of the service day."
                  : !active.recurrence
                    ? "Preference not entered yet."
                    : active.recurrence === "one-time"
                      ? "One-time request."
                      : "No future visits were created. Confirm the recurring plan during review."}
              </p>
            </section>
            <section className="bookings-editor-section">
              <small>ASSIGNED TEAM</small>
              <div className="bookings-team-select">
                <button
                  type="button"
                  className="bookings-team-option active"
                  disabled
                >
                  <i className="bookings-team-avatar gray">?</i>
                  <span>
                    <strong>{active.assignedTeamName ?? "Unassigned"}</strong>
                    <small>
                      {active.assignedTeamName
                        ? "Launch27 assignment"
                        : "No team assigned"}
                    </small>
                  </span>
                </button>
              </div>
            </section>
            <section className="bookings-editor-section">
              <small>PAYMENT</small>
              {active.source === "booking" ? (
                active.paymentMethod === "cashapp" &&
                active.paymentStatus === "captured" &&
                active.firstCleaningTotalCents !== null ? (
                  <BookingPaymentActions
                    bookingId={active.id}
                    totalCents={active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents}
                    paymentStatus={active.paymentStatus}
                    paymentMethod={active.paymentMethod}
                  />
                ) : active.paymentMethod === "cashapp" ? (
                  <div className="bookings-card-panel">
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
                ) : active.paymentMethod === "invoice" ? (
                  <div className="bookings-card-panel">
                    <CreditCard />
                    <div>
                      <strong>{labelPaymentMethod(active.paymentMethod)}</strong>
                      <p>Collection after service. No card is required.</p>
                    </div>
                  </div>
                ) : active.firstCleaningTotalCents !== null ? (
                  <BookingPaymentActions
                    bookingId={active.id}
                    totalCents={active.originalFirstCleaningTotalCents ?? active.firstCleaningTotalCents}
                    holdTotalCents={active.firstCleaningTotalCents}
                    paymentStatus={active.paymentStatus}
                    paymentMethod={active.paymentMethod}
                  />
                ) : null
              ) : active.source === "leadflow" ? (
                <div
                  className={
                    active.paymentStatus === "card_on_file"
                      ? "bookings-card-panel"
                      : "bookings-card-panel missing"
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
              ) : portalPaymentAvailable &&
                active.firstCleaningTotalCents !== null ? (
                <PortalRequestPaymentActions
                  requestId={active.id}
                  totalCents={active.firstCleaningTotalCents}
                  onPaymentUpdated={refreshBookingAndFunnelQueries}
                />
              ) : (
                <div className="bookings-card-panel missing">
                  <CreditCard />
                  <div>
                    <strong>Payment not started</strong>
                    <p>
                      Card collection is not connected for this in-progress
                      lead.
                    </p>
                  </div>
                </div>
              )}
            </section>
            <section className="bookings-editor-section">
              <div className="bookings-photo-review-title">
                <div>
                  <small>CLEANER PHOTOS</small>
                  <h3>Before & after</h3>
                  <p>Uploaded from the cleaner visit portal.</p>
                </div>
                <ImageIcon />
              </div>
              {staffPhotosQuery.isLoading ? (
                <div className="bookings-photo-review-empty">
                  <Loader2 className="animate-spin" />
                  Loading photos…
                </div>
              ) : staffPhotosQuery.isError ? (
                <div className="bookings-photo-review-empty error">
                  Photos could not be loaded for this booking.
                </div>
              ) : (
                <div className="bookings-photo-review-groups">
                  {(
                    [
                      {
                        label: "Before",
                        detail: "Visit condition",
                        photos: beforePhotos,
                      },
                      {
                        label: "After",
                        detail: "Finished result",
                        photos: afterPhotos,
                      },
                    ] as const
                  ).map(group => (
                    <section
                      className={`bookings-photo-review-group ${group.label === "After" ? "after" : ""}`}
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
                        <div className="bookings-photo-review-grid">
                          {group.photos.map((photo, index) => (
                            <button
                              type="button"
                              key={photo.id}
                              className="bookings-photo-review-thumb"
                              onClick={() =>
                                setPhotoLightbox({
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
                              <span>View</span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="bookings-photo-review-empty">
                          No {group.label.toLowerCase()} photos uploaded.
                        </div>
                      )}
                    </section>
                  ))}
                </div>
              )}
            </section>
            <section className="bookings-editor-section">
              <small>CUSTOMER</small>
              <p className="bookings-home-line">
                {active.customerPhone}
                <br />
                {active.customerEmail ?? "Email not entered yet"}
              </p>
              <div className="bookings-customer-actions">
                <button
                  type="button"
                  disabled={
                    customerMagicLink.isPending ||
                    !active.customerName ||
                    !active.customerPhone
                  }
                  onClick={copyCustomerMagicLink}
                  title={
                    active.customerName && active.customerPhone
                      ? "Copy this customer's reusable one-year My Home link"
                      : "Customer name and phone number are required"
                  }
                >
                  {customerMagicLink.isPending ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <Copy />
                  )}{" "}
                  {customerMagicLink.isPending
                    ? "Copying…"
                    : "Copy Customer My Home Link"}
                </button>
              </div>
            </section>
            <section className="bookings-editor-section">
              <small>NOTES & SPECIAL REQUESTS</small>
              <textarea
                value={active.specialRequestNotes.join("\n")}
                readOnly
                placeholder="No special requests"
              />
              <div className="bookings-customer-actions">
                <button type="button" disabled>
                  <MessageCircle />
                  Text customer
                </button>
                {active.source === "leadflow" ? (
                  <div>
                    <label>
                      <CalendarDays />
                      Reschedule{" "}
                      <input
                        type="date"
                        value={rescheduleDate}
                        onChange={event =>
                          setRescheduleDate(event.target.value)
                        }
                      />
                    </label>
                    <button
                      type="button"
                      disabled={
                        !rescheduleDate ||
                        !rescheduleTime ||
                        rescheduleDate === active.requestedLocalDate ||
                        scheduleSavePending
                      }
                      onClick={() => updateActiveRecordSchedule()}
                    >
                      Save date
                    </button>
                  </div>
                ) : (
                  <button type="button" disabled>
                    <CalendarDays />
                    Reschedule
                  </button>
                )}
              </div>
            </section>
          </div>
          <footer>
            <button
              type="button"
              className="bookings-cancel-button"
              disabled={cancellationPending}
              onClick={cancelActiveRecord}
            >
              {cancellationPending ? "Cancelling…" : "Cancel booking"}
            </button>
            <button type="button" className="bookings-save-button" disabled>
              Save changes
            </button>
          </footer>
        </aside>
      )}
      {photoLightbox && activePhoto && (
        <div
          className="bookings-photo-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`${photoLightbox.label} photo viewer`}
          onClick={() => setPhotoLightbox(null)}
        >
          <div className="bookings-photo-lightbox__toolbar">
            <span>
              {photoLightbox.label} · {photoLightbox.index + 1} of{" "}
              {photoLightbox.photos.length}
            </span>
            <a
              href={photoDownloadUrl(activePhoto, photoLightbox.index)}
              onClick={event => event.stopPropagation()}
            >
              <Download />
              Download original
            </a>
            <button
              type="button"
              onClick={() => setPhotoLightbox(null)}
              aria-label="Close photo viewer"
            >
              <X />
            </button>
          </div>
          {photoLightbox.index > 0 && (
            <button
              type="button"
              className="bookings-photo-lightbox__previous"
              onClick={event => {
                event.stopPropagation();
                setPhotoLightbox(current =>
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
          {photoLightbox.index < photoLightbox.photos.length - 1 && (
            <button
              type="button"
              className="bookings-photo-lightbox__next"
              onClick={event => {
                event.stopPropagation();
                setPhotoLightbox(current =>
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
          <img
            src={activePhoto.photoUrl}
            alt={`${photoLightbox.label} cleaner photo`}
            onClick={event => event.stopPropagation()}
          />
        </div>
      )}
      {newBookingOpen && (
        <InternalBooking onClose={() => setNewBookingOpen(false)} />
      )}
    </main>
  );
}
