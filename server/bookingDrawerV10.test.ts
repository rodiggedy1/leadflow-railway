// Booking CRM drawer V10 redesign (owner-approved 2026-12-09): a new look only. Every existing button, field and
// action must still be in the drawer, with the same handlers. Offline, invented data, renders the real drawer.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const page = readFileSync(resolve(root, "client/src/pages/BookingsCRMExactLive.tsx"), "utf8");
const css = readFileSync(resolve(root, "client/src/pages/booking-drawer-v10.css"), "utf8");
const noop = () => null;
const childModules: Record<string, unknown> = {
  "@/components/NativeBookingsWorkspace": { default: noop },
  "@/pages/InternalBooking": { InternalBooking: noop },
  "@/pages/CustomerBookingLinksAdmin": { default: noop },
  "@/components/BookingPaymentActions": { BookingPaymentActions: noop },
  "@/components/PortalRequestPaymentActions": { PortalRequestPaymentActions: noop },
  "@/components/BookingTeamMagicLink": { BookingTeamMagicLink: noop },
  "@/components/NativeBookingAmountEditor": { NativeBookingAmountEditor: noop },
  "@/components/BookingCancelReinstate": { CancelBookingDialog: noop, CancelledPanel: noop, ReinstateDialog: noop, Modal: noop },
  "@/components/BookingActivity": { BookingActivityPanel: noop },
  "@/components/EditPriceDialog": { EditPriceDialog: noop },
  "@/components/EditCustomerDetailsDialog": { EditCustomerDetailsDialog: noop },
  "@/components/RescheduleCalendar": { RescheduleCalendar: noop },
  "@/components/BookingDatePicker": { BookingDatePicker: noop },
  "@/components/BookingVisitMemory": { BookingConfirmationNotes: noop, BookingTeamRequest: noop },
  "@/components/BookingCrmSearch": { BookingCrmSearch: noop },
  // Instinct memory (owner-approved Step 2, 2026-12-17): its own read-only panel, rendered as nothing here.
  "@/components/InstinctMemoryPanel": { InstinctMemoryPanel: noop },
  "@/components/BookAgainDialog": { BookAgainDialog: noop },
  "@/components/Launch27MoveDialog": { Launch27MoveDialog: noop },
  "@/components/VisitPaymentActions": { VisitPaymentActions: noop },
  "@/components/BookingPaymentLinkActions": { BookingPaymentLinkActions: noop },
  "@/components/PortalJobCorrections": { PortalJobStatus: noop, RemovePortalPhoto: noop },
  "@shared/publicBookingPricing": { PUBLIC_BOOKING_PRICED_EXTRAS: {} },
  "@/lib/bookingArrivalDisplay": { getBookingArrivalWindowLabel: () => null },
  "@/lib/trpc": { trpc: new Proxy({}, { get() { throw new Error("Offline CRM must not call a backend"); } }) },
};
function drawer() {
  const module = { exports: {} as any };
  const runtime = { ...jsxRuntime };
  for (const key of ["jsx", "jsxs"] as const) runtime[key] = ((type: any, props: any, elementKey: any) =>
    jsxRuntime[key](typeof type === "function" ? noop : type, props, elementKey)) as any;
  const code = ts.transpileModule(page + "\nexport { BookingDetailDrawer };\n", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, { module, exports: module.exports,
    require(id: string) {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return runtime;
      if (id === "lucide-react") return new Proxy({}, { get: () => noop });
      if (id.endsWith(".css")) return {};
      if (Object.hasOwn(childModules, id)) return childModules[id];
      throw new Error(`Offline CRM rejected import ${id}`);
    },
  });
  return module.exports.BookingDetailDrawer;
}
const today = "2026-12-09";
const appointments = [
  { jobId: 9, date: "2026-12-15", state: "scheduled", bookingVisit: false, teamName: "Synthetic Team" },
  { jobId: 10, date: "2026-12-29", state: "scheduled", bookingVisit: false, teamName: "Synthetic Team" },
];
function markup(source: string, extra: Record<string, unknown> = {}, props: Record<string, unknown> = {}, appts: any[] = appointments) {
  const active = {
    source, key: `${source}:701`, id: 701, publicNumber: source === "leadflow" ? "L27-900701" : "B-900701", customerName: "Synthetic Customer",
    status: "assigned", requestedLocalDate: "2026-12-15", requestedLocalTime: "10:30", address: "701 Test Avenue",
    serviceName: "Standard cleaning", firstCleaningTotalCents: 19100, bedrooms: 2, bathrooms: 1,
    recurrence: "weekly", extras: [], assignedTeamName: "Synthetic Team", assignedTeamId: 8,
    paymentStatus: "card_on_file", paymentMethod: "card", specialRequestNotes: ["Side door"], staffNotes: "Two cleaners", customerPhone: "", customerEmail: null,
    ...extra,
  };
  const query = { isLoading: false, isError: false, isFetching: false, data: null };
  const mutation = { isPending: false };
  const model = {
    active, staffSignoffQuery: query, staffPhotosQuery: query, staffMessagesQuery: query, detailQuery: query,
    assignBookingTeam: mutation, bookingTeamsQuery: query, bookingTeams: [], updateLeadflowJob: mutation,
    updateBookingDetails: mutation, updateFunnelSchedule: mutation, updatePortalSchedule: mutation,
    customerMagicLink: mutation, beforePhotos: [], afterPhotos: [], staffMessages: [],
    rescheduleDate: "2026-12-15", rescheduleTime: "10:30", teamPortalLinkVersion: { current: 0 },
    activeAppointmentJobId: 9, activeAppointment: appts[0],
    appointmentsQuery: { ...query, data: { today, appointments: appts } }, unassignActiveAppointment: () => undefined,
    skipActiveAppointment: () => undefined, updateActiveRecordSchedule: () => undefined,
  };
  return renderToStaticMarkup(React.createElement(drawer(), { model, onBookAgain: () => undefined, onCancel: () => undefined, onReinstate: () => undefined, ...props }));
}
const tabs = (html: string) => [...html.matchAll(/role="tab"[^>]*>(?:<[^>]+>)*([^<]+)</g)].map(match => match[1].trim());

describe("Booking CRM drawer V10 (owner-approved 2026-12-09): same actions, new layout", () => {
  it("a LeadFlow booking shows the six tabs; every tab's content stays in the page (only hidden), so nothing is lost by switching", () => {
    const html = markup("booking");
    expect(tabs(html)).toEqual(["Overview", "Appointments", "Payments", "Notes", "Field management", "Activity"]);
    expect(html.match(/role="tabpanel"/g)?.length).toBe(5);
    expect(html.match(/role="tabpanel"[^>]*hidden=""/g)?.length).toBe(4);
  });
  it("Launch27 jobs and online bookings hide the tabs that do not apply to them", () => {
    expect(tabs(markup("leadflow"))).toEqual(["Overview", "Payments", "Notes", "Field management"]);
    expect(tabs(markup("funnel"))).toEqual(["Overview", "Payments", "Notes", "Field management"]);
  });
  it("every LeadFlow booking button is still reachable: footer, Actions menu and Reschedule popup", () => {
    const html = markup("booking");
    for (const label of ["Reschedule", "Save changes", "Actions", "Book again", "Skip this visit", "Unassign this visit",
      "Cancel booking", 'aria-label="Reschedule"', "Edit price", "Copy portal link", "Close booking detail panel"]) expect(html).toContain(label);
    expect(html).not.toContain("Move to LeadFlow");
    expect(markup("booking", { status: "cancelled" })).toContain("Reinstate booking");
  });
  it("a cancelled or skipped visit shows Reinstate this visit in place of Reschedule; it opens the reinstate popup for that visit (owner, 2026-12-17)", () => {
    for (const state of ["cancelled", "skipped"]) {
      const html = markup("booking", {}, {}, [{ ...appointments[0], state }, appointments[1]]);
      const menu = html.slice(html.indexOf('class="bcr-v10-menu"'));
      expect(menu).toContain("Reinstate this visit");
      expect(menu.slice(0, menu.indexOf(">Booking<"))).not.toContain(">Reschedule<");
      expect(menu).not.toContain("Skip this visit");
    }
    expect(markup("booking")).not.toContain("Reinstate this visit");                                   // a scheduled visit: Reschedule as before
    expect(page).toContain("onClick={() => onReinstate!(active.id, model.activeAppointmentJobId)}");     // the same popup as the Appointments tab
    const cancelledBooking = markup("booking", { status: "cancelled" }, {}, [{ ...appointments[0], state: "cancelled" }]);
    expect(cancelledBooking).toContain("Reinstate booking");
    expect(cancelledBooking).not.toContain("Reinstate this visit");
  });
  it("a Launch27 job keeps Move to LeadFlow (visible in the footer), Reschedule, Cancel and both notes boxes", () => {
    const html = markup("leadflow");
    for (const label of ["Move to LeadFlow", "Reschedule", 'aria-label="Reschedule"', "Cancel booking", "Customer notes", "Staff notes", "Side door", "Two cleaners"]) expect(html).toContain(label);
    expect(html).not.toContain("Save booking updates");
    expect(html).toContain("Save changes");   // one Save for its new date/time (owner, 2026-12-16)
  });
  it("the menu and the Reschedule popup start closed", () => {
    const html = markup("booking");
    expect(html).toMatch(/class="bcr-v10-menu" role="menu" hidden=""/);
    expect(html).toMatch(/class="bcr-v10-reschedule bcr-v10-reschedule-cal" role="dialog" aria-label="Reschedule" hidden=""/);
  });
  it("every existing action keeps its original handler, unchanged", () => {
    for (const handler of [
      // Closing asks first when something is not saved (owner, 2026-12-16).
      "onClick={requestClose}",
      "onClick={() => setEditPriceFor(active.key)}",
      "model.assignActiveBookingTeam(Number(event.target.value))",
      "onClick={model.copyCustomerMagicLink}",
      // Reschedule window with a calendar (owner, 2026-12-16): it picks (same model fields); the one "Save changes" saves.
      "model.setRescheduleDate(value)",
      "model.setRescheduleTime(value)",
      "onDone={() => closeReschedule(true)}",
      "model.saveDrawerChanges({",
      "onClose={() => setOneTimeFor(null)}",
      "onClose={() => setMoveFor(null)}",
      // No green "saved" banner (owner, 2026-12-16): the popup closes and the drawer reloads.
      "onDone={() => { setMoveFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); model.setActiveKey(null); }}",
      "onClose={() => setEditPriceFor(null)}",
      "onSaved={() => { setEditPriceFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); }}",
      "onClick={() => onBookAgain(active.id)}",
      "onClick={() => setMoveFor(active.key)}",
      // Skip / Unassign now run from their confirm popup (owner, 2026-12-10); same model actions.
      "onClick={() => { setConfirmFor(null); model.skipActiveAppointment(); }}",
      "onClick={() => { setConfirmFor(null); model.unassignActiveAppointment(); }}",
      "onClick={() => onReinstate(active.id, null)}",
      "onClick={onCancel ?? model.cancelActiveRecord}",
      // The footer's extras/price go to the model's one save (it saves them with updateActiveBookingDetails).
      "extras: activeCommercialDraft.extras.map(extra => ({",
      "model.updateLeadflowJob.mutate(",
      "model.setPhotoLightbox({",
    ]) expect(page).toContain(handler);
  });
  it("Overview has one compact Service card: service, home size, extras and the price shown once (owner, 2026-12-10)", () => {
    const html = markup("booking");
    const overview = html.slice(html.indexOf('aria-label="Overview"'), html.indexOf('aria-label="Appointments"'));
    expect(overview.match(/aria-label="Service"/g)?.length).toBe(1);
    for (const text of ["Standard cleaning", "2 bedrooms · 1 bathroom", "$191.00", "Edit price"]) expect(overview).toContain(text);
    expect(overview.match(/\$191/g)?.length).toBe(1);
    for (const old of ["SERVICE &amp; EXTRAS", "BOOKING DETAILS", "Extras &amp; price", "1 bathrooms", "Nothing extra"]) expect(overview).not.toContain(old);
    expect(markup("leadflow")).toContain("None");   // extras line for a Launch27 job, read-only as before
    expect(markup("booking", { bedrooms: 1, bathrooms: 2 })).toContain("1 bedroom · 2 bathrooms");
  });
  it("UI only: Edit price just unfolds the existing price editor; the same footer save is used, unchanged", () => {
    expect(page).toContain('<div hidden={!priceOpen} className="bcr-v10-price-editor">');
    expect(page).toContain("const priceShown = priceOpenFor === active.key || Boolean(amountSaveState?.dirty);");
    expect(page).toContain("onClick={() => setPriceOpenFor(priceShown ? null : active.key)}");
    expect(page).toContain("saveControlRef={amountSaveControlRef}");
    expect(page).toContain("beforeSubmit: amountControl.dirty");
    expect(page).toContain('{extrasOpen ? "Done" : selectedExtraCount ? "Change extras" : "+ Add extras"}');
  });
  it("customer phone and email sit in the header; the separate Customer card is gone (owner, 2026-12-10)", () => {
    const html = markup("booking", { customerPhone: "(555) 010-0199", customerEmail: "synthetic@example.test" });
    const header = html.slice(0, html.indexOf('aria-label="Overview"'));
    const contact = header.slice(header.indexOf('class="bcr-v10-contact"'));
    for (const text of ["(555) 010-0199", "synthetic@example.test", "Copy portal link"]) expect(contact).toContain(text);
    expect(html.match(/Copy portal link/g)?.length).toBe(1);
    expect(html).not.toContain(">CUSTOMER<");
    expect(markup("booking", { customerPhone: "(555) 010-0199" })).toContain("Email not entered yet");
    expect(markup("leadflow", { customerPhone: "(555) 010-0199" })).toContain("Copy portal link");
    // The portal link is a button of its own, not one of the info pills (owner, 2026-12-16).
    expect(contact).toMatch(/<button type="button" class="bcr-v10-portal"[^>]*>.*Copy portal link<\/button>/s);
    expect(contact).not.toContain("bcr-v10-chip-action");
  });
  it("header redesign + Edit details (owner, 2026-12-16): no crumb; Edit details opens the name/address/email popup for a LeadFlow booking", () => {
    const html = markup("booking", { customerPhone: "(555) 010-0199", customerEmail: "synthetic@example.test" });
    expect(html).not.toContain("Bookings / Details");
    const header = html.slice(0, html.indexOf('aria-label="Visit summary"'));
    expect(header).toContain('class="bcr-v10-edit"');
    expect(header.indexOf("Edit details")).toBeLessThan(header.indexOf("Close booking detail panel"));
    expect(html.match(/Edit details/g)?.length).toBe(1);
    expect(page).toContain('onClick={() => active.source === "booking" ? setEditDetailsFor(active.key) : showTab("overview")}');
    expect(page).toContain('{editDetailsFor === active.key && active.source === "booking" && (');
    expect(page).toContain("onSaved={() => { setEditDetailsFor(null); model.setImportSummary?.(null); model.refreshBookingAndFunnelQueries?.(); }}");
    // The visit card keeps time, status, service line, price, address and the upcoming-visits link.
    // The address sits with phone and email in the top row (owner, 2026-12-16); the visit card keeps time, service, price and upcoming visits.
    expect(header.slice(header.indexOf('class="bcr-v10-contact"'))).toContain("701 Test Avenue");
    expect(html.match(/701 Test Avenue/g)?.length).toBeGreaterThanOrEqual(1);
    const hero = html.slice(html.indexOf('aria-label="Visit summary"'), html.indexOf('role="tablist"'));
    for (const text of ["Standard cleaning", "$191.00", "upcoming visit"]) expect(hero).toContain(text);
    expect(hero).not.toContain("701 Test Avenue");
    expect(markup("booking", { address: null })).toContain("Address not entered yet");
    expect(markup("leadflow")).toContain("Edit details");   // Launch27 jobs keep the old behaviour (opens Overview)
  });
  it("the visit date looks like a calendar page: month band, day number and weekday (owner, 2026-12-16)", () => {
    const html = markup("booking");
    const tile = html.slice(html.indexOf('class="bcr-v10-date is-cal"'));
    expect(tile.slice(0, tile.indexOf("</div>"))).toMatch(/<small>DEC<\/small><strong>15<\/strong><em>TUE<\/em>/);
    expect(css).toContain(".bcr-v10-date.is-cal small { margin: 0; padding: 6px 0 3px; border-radius: 9px 9px 0 0; background: #e5484d;");
  });
  it("UI only: the header My Home button keeps its handler and its disabled rule, unchanged", () => {
    expect(page.match(/onClick=\{model\.copyCustomerMagicLink\}/g)?.length).toBe(1);
    const flat = page.replace(/\s+/g, " ");
    expect(flat).toContain("disabled={ model.customerMagicLink.isPending || !active.customerName || !active.customerPhone }");
    expect(flat).toContain('"Customer name and phone number are required"');
  });
  it("the team row: the appointment's Team for bookings (owner, 2026-12-12), Assigned team for Launch27 jobs; same dropdown and handlers", () => {
    const booking = markup("booking");
    const team = booking.slice(booking.indexOf('aria-label="Team"'));
    expect(team).toContain(">Team</small>");
    expect(team).toContain('aria-label="Assign cleaning team"');
    expect(booking).not.toContain("Booking default team. Each appointment&#x27;s own team is shown under Appointments.</p>");
    expect(markup("leadflow")).toContain("Assigned team");
    expect(page).toContain("model.assignActiveBookingTeam(Number(event.target.value))");
    expect(page).toContain('<small data-saving={model.assignBookingTeam.isPending ? "true" : undefined}>');
    expect(page).toContain('"Saving assignment…"');
    expect(css).toContain(".bcr-v10-team .bcr-team-assignment-picker small[data-saving] { display: inline;");
  });
  it("Overview is one details sheet: Instructions, Service, Extras, Frequency and team rows, in that order (owner, 2026-12-10)", () => {
    for (const source of ["booking", "leadflow"]) {
      const html = markup(source);
      const overview = html.slice(html.indexOf('aria-label="Overview"'), html.indexOf(source === "booking" ? 'aria-label="Appointments"' : 'aria-label="Payments"'));
      expect(overview.match(/class="bcr-v10-sheet"/g)?.length).toBe(1);
      // The booking's extras line comes from the price/extras editor, which renders after its data loads (not in this offline render).
      const labels = source === "booking" ? ["Instructions", "Service", "Frequency", "Team"] : ["Instructions", "Service", "Extras", "Frequency", "Assigned team"];
      const order = labels.map(label => overview.indexOf(`>${label}<`));
      expect(order.every(index => index > 0), `${source} ${order}`).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      for (const old of ["RECURRING PREFERENCE", ">SERVICE<", "Cleaning instructions"]) expect(overview).not.toContain(old);
    }
  });
  it("UI only: the frequency buttons keep their handlers; the team dropdown is the same select, laid over the name", () => {
    expect(page).toContain("model.updateActiveBookingSchedule({");
    expect(page).toContain("{ jobId: active.id, frequency },");
    expect(page).toContain("setOneTimeFor(active.key)");
    expect(css).toContain(".bcr-v10-team .bcr-team-assignment-picker select { position: absolute; inset: 0;");
    expect(css).toContain(".bcr-v10-team .bcr-team-assignment-picker:focus-within { outline:");
  });
  it("UI only: extras show as tiles, up to three per row (one per row on phones); same + and − buttons (owner, 2026-12-10)", () => {
    expect(css).toContain(".bcr-v10-extras .bcr-extra-editor-grid { margin-top: 14px; display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));");
    expect(css).toContain("grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 6px; }");
    expect(page).toContain("onClick={() => updateQuantity(id, quantity - 1)}");
    expect(page).toContain("onClick={() => updateQuantity(id, quantity + 1)}");
  });
  it("Actions menu holds every action, This visit then Booking; Reschedule is in it, not a separate footer button (owner, 2026-12-10)", () => {
    const html = markup("booking");
    const menu = html.slice(html.indexOf('class="bcr-v10-menu"'));
    const order = ["This visit", "Reschedule", "Skip this visit", "Unassign this visit", "Booking", "Book again", "Cancel booking"].map(label => menu.indexOf(label));
    expect(order.every(index => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const footer = html.slice(html.indexOf("bcr-workspace-detail-footer"));
    expect(footer.indexOf("Reschedule")).toBeGreaterThan(footer.indexOf('class="bcr-v10-menu"'));   // only inside the menu
    expect(markup("leadflow").slice(markup("leadflow").indexOf('class="bcr-v10-menu"'))).toContain("Reschedule");
    expect(page).toContain("onClick={() => setRescheduleFor(active.key)}");
  });
  it("Skip and Unassign only open a confirm popup; the work runs only from the popup's main button; closing does nothing (owner, 2026-12-10)", () => {
    expect(page).toContain("onClick={() => setConfirmFor({ key: active.key, kind: \"skip\" })}");
    expect(page).toContain("onClick={() => setConfirmFor({ key: active.key, kind: \"unassign\" })}");
    // Each model action is called exactly once, inside the popup.
    expect(page.match(/model\.skipActiveAppointment\b/g)).toHaveLength(1);
    expect(page.match(/model\.unassignActiveAppointment\b/g)).toHaveLength(1);
    expect(page).toContain(">Skip visit</button>");
    expect(page).toContain(">Unassign visit</button>");
    expect(page).toContain("<button type=\"button\" onClick={() => setConfirmFor(null)}>{skip ? \"Keep visit\" : \"Keep team\"}</button>");
    expect(page).toContain("<button type=\"button\" aria-label=\"Close\" onClick={() => setConfirmFor(null)}><X size={16} /></button>");
    expect(page).toContain("setMenuFor(null); if (rescheduleOpen) closeReschedule(false); setConfirmFor(null);");   // Escape closes it too
    expect(markup("booking")).not.toContain("bcr-v10-confirm\"");   // starts closed
  });
  it("live price while extras change: the price the save will give, at the top and on the Service card (owner, 2026-12-10); arrival window for the opened visit", () => {
    // Same rule as the save: a recurring visit = its price + the extras' list price difference; a one-time booking = the
    // booking price with the extras; a manual price on a one-time booking stays (and says so).
    expect(page).toContain("{(extrasOpen || extrasChanged) && (");
    expect(page).toContain(".reduce((sum, id) => sum + ((quantities[id] ?? 0) - (startingQuantities[id] ?? 0)) * unitCents(id), 0);");
    expect(page).toContain(": appointmentExtras ? Math.max(0, (savedPriceCents ?? 0) + extrasDeltaCents)");
    expect(page).toContain(": finalPriceIsValid ? parsedFinalPrice : null;");
    expect(page).toContain("const priceKept = !appointmentExtras && hasManualAmount;");
    expect(page).toContain("a manual price is set. Use Edit price to change it.");
    expect(page).toContain("<span>New price for {opened ? \"this visit\" : \"the first visit\"}</span>");
    // The top and the Service card show it, marked "not saved yet"; Payment overview keeps the saved price.
    expect(page).toContain("const heroTotal = pendingTotalCents !== null ? `$${(pendingTotalCents / 100).toFixed(2)}` : savedTotal;");
    expect(page).toContain("<small>{heroTotalLabel}{notSavedNote}</small>");
    expect(page).toContain("\"first visit\" : \"visit\"}{notSavedNote}");
    expect(page).toContain("<strong>{savedTotal}</strong>");
    // Nothing unsaved: the saved price, exactly as before.
    expect(markup("booking")).not.toContain("not saved yet");
    // The save itself is unchanged: same handler and same input.
    expect(page).toContain("appointmentExtras: appointment ? { jobId: appointment.jobId, previous: appointment.previous, scope: appointment.scope,");
    // The opened visit uses the same arrival-window helper as the booking (shows the window only when the start matches).
    expect(page).toContain(": getBookingArrivalWindowLabel(heroTime, active.arrivalPreference) ?? displayTime(heroTime);");
    expect(page).not.toContain("opened ? displayTime(heroTime)");
  });
  it("the new styles only apply inside the booking drawer", () => {
    // Animation definitions (@keyframes bcr-v10-*) are named, not page selectors, so they are left out here.
    expect(css.match(/@keyframes [\w-]+/g)).toEqual(["@keyframes bcr-v10-fade", "@keyframes bcr-v10-toast"]);
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").replace(/@media[^{]*\{/g, "").match(/[^{}]+(?=\{)/g) ?? [];
    for (const selector of selectors.flatMap(group => group.split(",")).map(s => s.trim()).filter(Boolean))
      expect(selector.startsWith("aside.ocr-detail-drawer.bcr-workspace-detail")).toBe(true);
  });
});
