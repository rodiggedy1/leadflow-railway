// Baseboard Bookings — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of the live Bookings page disappears from the new Bookings page, or if the
// page's data or actions drift from the old page's (same workspace, same components, same settings).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardBookings.tsx");
const OLD = read("client/src/pages/BookingsCRMExactLive.tsx");
const WS = read("client/src/components/NativeBookingsWorkspace.tsx");
const SEARCH = read("client/src/components/BookingCrmSearch.tsx");
const PICKER = read("client/src/components/BookingDatePicker.tsx");
const CANCEL = read("client/src/components/BookingCancelReinstate.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const BOOKINGS_SECTION = PARITY.slice(PARITY.indexOf("## Bookings ("), PARITY.indexOf("## Payroll ("));

// The new page also passes openOn={linked} (a link from the morning meeting's cards opens one booking, 2026-12-20).
const DRAWER = "<BookingDetailDrawer model={model} onBookAgain={setBookAgainFor} onReclean={setRecleanFor} onCancel={() => setCancelOpen(true)} onReinstate={(bookingId, jobId) => setReinstateFor({ bookingId, jobId })} />";
const PAGE_DRAWER = DRAWER.replace("model={model} ", "model={model} openOn={linked} ");
const CANCEL_DIALOG = "{cancelOpen && model.active && <CancelBookingDialog model={model} onClose={() => setCancelOpen(false)} />}";
const REINSTATE_DONE = "onDone={() => { setReinstateFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); }}";
const BOOK_AGAIN = "{(bookAgainFor !== null || recleanFor !== null) && <BookAgainDialog {...(recleanFor ?? bookAgainFor)!} reclean={recleanFor !== null} onClose={() => { setBookAgainFor(null); setRecleanFor(null); }}";
const OPEN_BOOKING = "onOpenBooking={(bookingId, date) => { model.setView(\"bookings\"); model.setStatus(\"All\"); model.setQuery(\"\"); model.setDate(date); model.setActiveKey(`booking:${bookingId}`); }} />}";
const SEARCH_USE = "<BookingCrmSearch model={model} onBookAgain={setBookAgainFor} onReclean={setRecleanFor} />";

/** Each "Kept" or "Added" row of the Bookings section of PARITY.md and the code that proves it is there. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["New booking button (opens the internal booking form)", [[PAGE, "onClick={() => window.location.assign(\"/review/internal-booking\")}"], [OLD, "onClick={() => window.location.assign(\"/review/internal-booking\")}"]]],
  ["Refresh team & card details from Launch27", [[PAGE, "model.refreshLeadflowJobDetails.mutate(undefined, {"], [PAGE, "`Launch27 details: ${result.refreshed}/${result.checked} jobs refreshed; ${result.dateErrors} day errors.`"]]],
  ["Import next 30 days (off once the first import is done)", [[PAGE, "model.importLeadflowJobs.mutate(undefined, {"], [PAGE, "disabled={model.importLeadflowJobs.isPending || model.leadflowJobsImportStatus.data?.completed === true}"], [PAGE, "\"Initial import completed\" : \"Import next 30 days\""]]],
  ["Tabs Bookings, Leads, Quotes and Cancelled", [[PAGE, "BOOKINGS_TABS.map(item => ("], [PAGE, "if (next === \"cancelled\") { setShowCancelled(true); return; }"], [PAGE, "setView(next);"]]],
  ["Cancel selected booking", [[PAGE, "disabled={!model.active || model.cancellationPending} onClick={() => setCancelOpen(true)}"], [PAGE, CANCEL_DIALOG], [OLD, CANCEL_DIALOG]]],
  ["Cancelled list: open a booking or reinstate it", [[PAGE, "<CancelledPanel onOpen={bookingId => model.setActiveKey(`booking:${bookingId}`)} onReinstate={(bookingId, jobId) => setReinstateFor({ bookingId, jobId })} />"], [CANCEL, "trpc.bookings.cancelledList.useQuery("]]],
  ["Day buttons around the selected date and the month calendar", [[PAGE, "dayKeys.map(option => {"], [PAGE, "onClick={() => setDate(option)}"], [PAGE, "<BookingDatePicker value={date} onChange={setDate} />"], [PICKER, "export function BookingDatePicker("]]],
  ["Counts: bookings, teams assigned, cards on file, revenue", [[PAGE, "<strong>{metricRows.length}</strong>"], [PAGE, "<small>Teams assigned</small><strong>{assigned}"], [PAGE, "<small>Cards on file</small><strong>{cards}"], [PAGE, "<strong>${(revenueCents / 100).toLocaleString()}</strong><span>active first-clean totals</span>"]]],
  ["Search all bookings (book again and reclean from a result)", [[PAGE, SEARCH_USE], [OLD, SEARCH_USE], [SEARCH, "onClick={event => { event.stopPropagation(); setOpen(false); onReclean(source); }}>Reclean</button>"]]],
  ["Status filters All, Confirmed, Needs attention and Completed", [[PAGE, "BOOKINGS_STATUS_FILTERS.map(option => ("], [PAGE, "onClick={() => setStatus(option)}"]]],
  ["Filters menu: show skipped and cancelled appointments", [[PAGE, "<BookingListFilters showInactive={Boolean(model.showInactiveAppointments)} onShowInactive={model.setShowInactiveAppointments} />"], [OLD, "Show skipped and cancelled appointments"]]],
  ["Import and refresh notices and errors", [[PAGE, "`Import failed: ${model.importLeadflowJobs.error.message}`"], [PAGE, "`Launch27 detail refresh failed: ${model.refreshLeadflowJobDetails.error.message}`"], [PAGE, ": model.importSummary}"]]],
  ["Loading, error and empty list states", [[PAGE, "<BbLoadingRows label={`Loading ${view}`} />"], [PAGE, "<h3>Could not load {view}</h3>"], [PAGE, "<h3>No {view} found</h3>"]]],
  ["Booking rows: time or arrival window, status dot, customer, address, service, home, frequency, source, team, payment, total", [[PAGE, "<BookingListRow key={row.key} row={row} selected={activeKey === row.key} onSelect={() => setActiveKey(row.key)} />"], [OLD, "export function BookingListRow("], [OLD, "getBookingArrivalWindowLabel(row.requestedLocalTime, row.arrivalPreference)"], [OLD, "className=\"bcr-customer-portrait\""]]],
  ["Booking drawer: Overview, Appointments, Payments, Notes, Field management and Activity", [[PAGE, PAGE_DRAWER], [OLD, DRAWER], [OLD, "{ tab: \"overview\", label: \"Overview\" },"], [OLD, "{ tab: \"field\", label: \"Field management\" },"], [OLD, "<BookingActivityPanel bookingId={active.id} />"]]],
  ["Drawer actions: reschedule, edit price, edit details, extras, frequency, team, Save changes", [[PAGE, PAGE_DRAWER], [OLD, "onClick={() => setRescheduleFor(active.key)}>Change</button>"], [OLD, "onClick={() => setEditPriceFor(active.key)}>Edit price</button>"], [OLD, "setEditDetailsFor(active.key)"], [OLD, "className=\"bcr-extras-toggle\""], [OLD, "aria-label=\"Frequency\""], [OLD, "aria-label=\"Team\""]]],
  ["Drawer actions: book again, reclean, move to LeadFlow, skip or unassign a visit, reinstate, cancel booking", [[PAGE, PAGE_DRAWER], [OLD, "onClick={() => onBookAgain(active.source === \"booking\" ? { bookingId: active.id } : { launch27JobId: active.id })}>Book again</button>"], [OLD, "onClick={() => onReclean(active.source === \"booking\" ? { bookingId: active.id } : { launch27JobId: active.id })}>Reclean</button>"], [OLD, "onClick={() => setMoveFor(active.key)}>Move to LeadFlow</button>"], [OLD, "aria-label={skip ? \"Skip this visit\" : \"Unassign this visit\"}"], [OLD, "{model.cancellationPending ? \"Cancelling…\" : \"Cancel booking\"}"]]],
  ["Payments: card link, pre-authorize and charge each appointment, team payout", [[PAGE, PAGE_DRAWER], [OLD, "<BookingPaymentLinkActions bookingId={active.id} look=\"panel\" />"], [OLD, "<VisitPaymentActions bookingId={active.id}"], [OLD, "trpc.leadflowJobs.getPayrollPayoutSummary.useQuery("]]],
  ["Before and after photos open full size", [[PAGE, "<PhotoLightbox model={model} />"], [OLD, "className=\"bcr-photo-lightbox\""]]],
  ["Cancel, reinstate and book again popups", [[PAGE, CANCEL_DIALOG], [PAGE, "teams={model.bookingTeams ?? []}"], [PAGE, REINSTATE_DONE], [OLD, REINSTATE_DONE], [PAGE, BOOK_AGAIN], [OLD, BOOK_AGAIN], [PAGE, OPEN_BOOKING], [OLD, OPEN_BOOKING]]],
  ["The list refreshes by itself when a booking changes", [[PAGE, "<NativeBookingsWorkspace realtimeEnabled={agentId !== null} render={model => <BaseboardBookingsView model={model} />} />"], [WS, "onBookingFunnelUpdate: refreshBookingAndFunnelQueries,"]]],
  ["Previous day and next day arrows", [[PAGE, "aria-label=\"Previous day\" onClick={() => setDate(addDays(date, -1))}"], [PAGE, "aria-label=\"Next day\" onClick={() => setDate(addDays(date, 1))}"]]],
  ["Today button", [[PAGE, "onClick={() => setDate(todayInNewYork())}>Today</button>"]]],
  ["Count of rows shown under the list", [[PAGE, "{bookingsCountLabel(rows.length, view)}"]]],
];

describe("Baseboard Bookings — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same functions", () => {
    const rows = [...BOOKINGS_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("uses the same bookings workspace as the old page (same data, same actions)", () => {
    expect(PAGE).toContain('import NativeBookingsWorkspace from "@/components/NativeBookingsWorkspace";');
    expect(OLD).toContain("<NativeBookingsWorkspace");
    for (const call of [
      "trpc.bookings.list.useQuery(listInput, {",
      "trpc.bookings.dayAppointments.useQuery(",
      "trpc.leadflowJobs.list.useQuery(",
      "trpc.bookingFunnel.list.useQuery(funnelListInput, {",
      "trpc.leadflowJobs.importNextThirtyDays.useMutation();",
      "trpc.leadflowJobs.syncDate.useMutation();",
      "trpc.leadflowJobs.refreshImportedDetails.useMutation();",
    ]) expect(WS, call).toContain(call);
  });

  it("uses the old page's own rows, drawer and popups, not copies", () => {
    expect(PAGE).toContain('import { BookingDetailDrawer, BookingListFilters, BookingListRow, PhotoLightbox } from "@/pages/BookingsCRMExactLive";');
    expect(PAGE).toContain('import { CancelBookingDialog, CancelledPanel, ReinstateDialog } from "@/components/BookingCancelReinstate";');
    expect(PAGE).toContain('import { BookAgainDialog, type BookAgainSource } from "@/components/BookAgainDialog";');
    for (const name of ["export function BookingListRow(", "export function PhotoLightbox(", "export function BookingDetailDrawer(", "export function BookingListFilters("]) expect(OLD, name).toContain(name);
    // The drawer and popups keep the old page's own layout rules (that wrapper is display: contents here).
    expect(PAGE).toContain('<div className="operations-crm-review booking-crm-review bb-book-legacy">');
  });
});
