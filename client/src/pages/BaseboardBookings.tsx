// Baseboard Bookings (owner, 2026-12-17): the prototype's Bookings page (Baseboard v33.2) with every function of the
// live Bookings page (/admin/bookings, BookingsCRMExactLive.tsx). The data and every action come from the same
// NativeBookingsWorkspace; the list rows, the booking drawer, the search, the filters menu, the Cancelled panel and every
// popup (cancel, reinstate, book again, reclean, photos) are the old page's own components. Only the layout and colours
// change. The checklist is in docs/claude/baseboard/PARITY.md; server/baseboardBookingsParity.test.ts fails if a function
// goes missing. The old page is unchanged.
import { useEffect, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, CreditCard, Loader2, Plus, X } from "lucide-react";
import AdminPageGuard from "@/components/AdminPageGuard";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { useAgentPermissions } from "@/hooks/useAgentPermissions";
import NativeBookingsWorkspace from "@/components/NativeBookingsWorkspace";
import { BookingCrmSearch } from "@/components/BookingCrmSearch";
import { BookingDatePicker, addDays } from "@/components/BookingDatePicker";
import { todayInNewYork } from "@/components/RescheduleCalendar";
import { BookAgainDialog } from "@/components/BookAgainDialog";
import { CancelBookingDialog, CancelledPanel, ReinstateDialog } from "@/components/BookingCancelReinstate";
import { BookingDetailDrawer, BookingListFilters, BookingListRow, PhotoLightbox } from "@/pages/BookingsCRMExactLive";
import { bookingLinkFrom } from "@/baseboard/meetingCardsView";
import {
  BOOKINGS_STATUS_FILTERS, BOOKINGS_TABS, bookingsCountLabel, bookingsDayButton, bookingsFirstStat, bookingsIntro,
  type BookingsTab, type BookingsView,
} from "@/baseboard/bookingsBoard";
import "@/baseboard/baseboard-bookings-light.css";
import "@/baseboard/baseboard-bookings.css";

const shortDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const longDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

function BaseboardBookingsView({ model }: { model: any }) {
  // Cancelled tab and the cancel / reinstate / book again / reclean popups, exactly as on the old page.
  const [showCancelled, setShowCancelled] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [bookAgainFor, setBookAgainFor] = useState<number | null>(null);
  const [recleanFor, setRecleanFor] = useState<number | null>(null);
  const [reinstateFor, setReinstateFor] = useState<{ bookingId: number; jobId: number | null } | null>(null);
  // A link to one booking (the morning meeting's cards, 2026-12-20): opens it the way Book again's "Open booking" does.
  const [linked] = useState(() => bookingLinkFrom(typeof window === "undefined" ? "" : window.location.search));
  useEffect(() => {
    if (!linked) return;
    model.setView("bookings"); model.setStatus("All"); model.setQuery("");
    if (linked.date) model.setDate(linked.date);
    model.setActiveKey(linked.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked]);
  const { view, setView, date, setDate, dates, rows, activeKey, setActiveKey, metricRows, assigned, cards, revenueCents, status, setStatus } = model as {
    view: BookingsView; setView: (view: BookingsView) => void; date: string; setDate: (date: string) => void; dates: string[]; rows: any[];
    activeKey: string | null; setActiveKey: (key: string | null) => void; metricRows: any[]; assigned: number; cards: number; revenueCents: number;
    status: string; setStatus: (status: string) => void;
  };
  const tab: BookingsTab = showCancelled ? "cancelled" : view;
  const chooseTab = (next: BookingsTab) => {
    if (next === "cancelled") { setShowCancelled(true); return; }
    setShowCancelled(false);
    setView(next);
  };
  const first = bookingsFirstStat(view);
  const loading = model.listQuery.isLoading || model.funnelListQuery.isLoading || model.leadflowJobsQuery.isLoading;
  const loadError = model.listQuery.error || model.funnelListQuery.error || model.leadflowJobsQuery.error;
  const dayKeys = dates.filter((option: string) => /^\d{4}-\d{2}-\d{2}$/.test(option));

  const refreshDetails = () => model.refreshLeadflowJobDetails.mutate(undefined, {
    onSuccess: (result: any) => {
      model.setImportSummary(`Launch27 details: ${result.refreshed}/${result.checked} jobs refreshed; ${result.dateErrors} day errors.`);
      void model.leadflowJobsQuery.refetch();
    },
  });
  const importThirtyDays = () => model.importLeadflowJobs.mutate(undefined, {
    onSuccess: (result: any) => {
      model.setImportSummary(`30-day import: ${result.totals.active} active jobs; ${result.totals.created} added; ${result.totals.updated} refreshed; ${result.totals.errors} day errors.`);
      void model.leadflowJobsQuery.refetch();
      void model.leadflowJobsImportStatus.refetch();
    },
  });
  const syncDay = () => model.syncLeadflowJobsDate.mutate({ date }, {
    onSuccess: (result: any) => {
      model.setImportSummary(`Launch27 ${result.date}: ${result.active} active jobs; ${result.created} added; ${result.updated} updated; ${result.sourceMissing} marked no longer in Launch27; ${result.alreadyPresent} already present.`);
      void model.leadflowJobsQuery.refetch();
    },
  });

  return (
    <div className="bb-book">
      <header className="bb-book-head">
        <div>
          <h1>Bookings</h1>
          <p>{bookingsIntro(tab)}</p>
        </div>
        <div className="bb-book-actions">
          <button type="button" className="bb-book-button" disabled={model.refreshLeadflowJobDetails.isPending} onClick={refreshDetails}>
            <CreditCard size={14} />{model.refreshLeadflowJobDetails.isPending ? "Refreshing…" : "Refresh team & card details"}
          </button>
          <button type="button" className="bb-book-button"
            disabled={model.importLeadflowJobs.isPending || model.leadflowJobsImportStatus.data?.completed === true}
            title={model.leadflowJobsImportStatus.data?.completed ? "The initial 30-day Launch27 import is complete." : undefined}
            onClick={importThirtyDays}>
            <CalendarDays size={14} />{model.importLeadflowJobs.isPending ? "Importing…" : model.leadflowJobsImportStatus.data?.completed ? "Initial import completed" : "Import next 30 days"}
          </button>
          <button type="button" className="bb-book-primary" onClick={() => window.location.assign("/review/internal-booking")}>
            <Plus size={15} />New booking
          </button>
        </div>
      </header>

      <nav className="bb-book-tabs" aria-label="Booking views">
        {BOOKINGS_TABS.map(item => (
          <button type="button" key={item.key} className={tab === item.key ? "is-on" : ""} aria-pressed={tab === item.key} onClick={() => chooseTab(item.key)}>{item.label}</button>
        ))}
        {tab === "bookings" && (
          <span className="bb-book-tab-tools">
            <button type="button" className="bb-book-button" disabled={model.syncLeadflowJobsDate.isPending} onClick={syncDay}>
              <CalendarDays size={14} />{model.syncLeadflowJobsDate.isPending ? "Syncing…" : `Sync ${shortDate(date)}`}
            </button>
            <button type="button" className="bb-book-button" disabled={!model.active || model.cancellationPending} onClick={() => setCancelOpen(true)}>
              <X size={14} />{model.cancellationPending ? "Cancelling…" : "Cancel selected booking"}
            </button>
          </span>
        )}
      </nav>

      {showCancelled ? (
        <div className="bb-book-cancelled">
          <CancelledPanel onOpen={bookingId => model.setActiveKey(`booking:${bookingId}`)} onReinstate={(bookingId, jobId) => setReinstateFor({ bookingId, jobId })} />
        </div>
      ) : <>
        {view === "bookings" && (
          <section className="bb-book-dates" aria-label="Select booking date">
            <button type="button" className="bb-book-step" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}><ChevronLeft size={16} /></button>
            {dayKeys.map(option => {
              const day = bookingsDayButton(option);
              return (
                <button type="button" key={option} className={`bb-book-day${date === option ? " is-on" : ""}`} aria-pressed={date === option} onClick={() => setDate(option)}>
                  <small>{day.weekday}</small><strong>{day.day}</strong>
                </button>
              );
            })}
            <button type="button" className="bb-book-step" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}><ChevronRight size={16} /></button>
            {/* The old page's month calendar: the whole box opens it. */}
            <div className="bb-book-picker"><BookingDatePicker value={date} onChange={setDate} /></div>
            <button type="button" className="bb-book-button" onClick={() => setDate(todayInNewYork())}>Today</button>
            <span className="bb-book-dateline">{longDate(date)}</span>
          </section>
        )}

        <section className="bb-book-stats" aria-label="Booking metrics">
          <article><small>{first.label}</small><strong>{metricRows.length}</strong><span>{first.note}</span></article>
          <article><small>Teams assigned</small><strong>{assigned}<em>/{metricRows.length}</em></strong><span>{metricRows.length - assigned ? `${metricRows.length - assigned} needs a team` : "Everything covered"}</span></article>
          <article><small>Cards on file</small><strong>{cards}<em>/{metricRows.length}</em></strong><span>{metricRows.length - cards ? `${metricRows.length - cards} not started` : "All secured"}</span></article>
          <article><small>Revenue</small><strong>${(revenueCents / 100).toLocaleString()}</strong><span>active first-clean totals</span></article>
        </section>

        <section className="bb-book-tools">
          {/* Search every booking on every date; the box still filters this day's list. */}
          <div className="bb-book-search"><BookingCrmSearch model={model} onBookAgain={setBookAgainFor} onReclean={setRecleanFor} /></div>
          <div className="bb-book-status">
            {view === "bookings"
              ? BOOKINGS_STATUS_FILTERS.map(option => (
                <button type="button" key={option} className={status === option ? "is-on" : ""} aria-pressed={status === option} onClick={() => setStatus(option)}>{option}</button>
              ))
              : <button type="button" className="is-on">{view === "leads" ? "Lead / In progress" : "All quotes"}</button>}
          </div>
          {view === "bookings" && (
            <div className="bb-book-filter">
              <BookingListFilters showInactive={Boolean(model.showInactiveAppointments)} onShowInactive={model.setShowInactiveAppointments} />
            </div>
          )}
        </section>

        {(model.importSummary || model.importLeadflowJobs.error || model.refreshLeadflowJobDetails.error) && (
          <div className="bb-book-notice" role={model.importLeadflowJobs.error || model.refreshLeadflowJobDetails.error ? "alert" : "status"}>
            {model.importLeadflowJobs.error
              ? `Import failed: ${model.importLeadflowJobs.error.message}`
              : model.refreshLeadflowJobDetails.error
                ? `Launch27 detail refresh failed: ${model.refreshLeadflowJobDetails.error.message}`
                : model.importSummary}
          </div>
        )}

        <section className="bb-book-table" aria-label={view === "bookings" ? "LeadFlow bookings list" : view === "leads" ? "Native LeadFlow leads list" : "Customer booking quotes list"}>
          <div className="bb-book-thead" aria-hidden="true">
            <span className="bb-book-th-first"><span>Time</span><span /><span>Customer</span></span>
            <span>Service</span><span>Team</span><span>Payment</span><span>Total</span><span />
          </div>
          <div className="bb-book-rows">
            {loading ? (
              <BbLoadingRows label={`Loading ${view}`} />
            ) : loadError ? (
              <div className="bb-book-empty"><X /><h3>Could not load {view}</h3><p>{model.listQuery.error?.message ?? model.funnelListQuery.error?.message ?? model.leadflowJobsQuery.error?.message}</p></div>
            ) : rows.length ? (
              rows.map((row: any) => <BookingListRow key={row.key} row={row} selected={activeKey === row.key} onSelect={() => setActiveKey(row.key)} />)
            ) : (
              <div className="bb-book-empty">
                <CalendarDays size={22} />
                <h3>No {view} found</h3>
                <p>{view === "bookings" ? "Try another date or clear your filters." : view === "leads" ? "New phone-captured leads will appear here." : "Create a quote to give a customer a personalized booking link."}</p>
              </div>
            )}
          </div>
        </section>
        {!loading && !loadError && <div className="bb-book-foot"><span>{bookingsCountLabel(rows.length, view)}</span></div>}
      </>}

      {/* The old page's drawer and popups keep their own layout rules (that wrapper is display: contents here). */}
      <div className="operations-crm-review booking-crm-review bb-book-legacy">
        <BookingDetailDrawer model={model} openOn={linked} onBookAgain={setBookAgainFor} onReclean={setRecleanFor} onCancel={() => setCancelOpen(true)} onReinstate={(bookingId, jobId) => setReinstateFor({ bookingId, jobId })} />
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
        {(bookAgainFor !== null || recleanFor !== null) && <BookAgainDialog bookingId={(recleanFor ?? bookAgainFor)!} reclean={recleanFor !== null} onClose={() => { setBookAgainFor(null); setRecleanFor(null); }}
          onOpenBooking={(bookingId, date) => { model.setView("bookings"); model.setStatus("All"); model.setQuery(""); model.setDate(date); model.setActiveKey(`booking:${bookingId}`); }} />}
      </div>
    </div>
  );
}

export function BaseboardBookingsPage() {
  const { agentId } = useAgentPermissions();
  return (
    <BbShell active="bookings">
      <NativeBookingsWorkspace realtimeEnabled={agentId !== null} render={model => <BaseboardBookingsView model={model} />} />
    </BbShell>
  );
}

export default function BaseboardBookings() {
  return <AdminPageGuard pageId="bookings"><BaseboardBookingsPage /></AdminPageGuard>;
}
