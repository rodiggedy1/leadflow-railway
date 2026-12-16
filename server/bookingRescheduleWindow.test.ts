// Booking CRM Reschedule window (owner, 2026-12-16): it opens on the open visit's own date and time, it is the only save
// for date and time, it says "✓ Saved" and closes by itself, problems show inside it, and it has a month calendar with
// the usual start times plus a custom time. Offline: executes the actual source with synthetic hooks and spies.
import React from "react";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { bookingRescheduleDateSchema, bookingRescheduleTimeSchema, isRecurringBookingFrequency } from "../shared/bookingReschedule";
import * as jsxRuntime from "react/jsx-runtime";

const workspacePath = "client/src/components/NativeBookingsWorkspace.tsx";
const calendarPath = "client/src/components/RescheduleCalendar.tsx";
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workspaceSource = read(workspacePath);
const pageSource = read("client/src/pages/BookingsCRMExactLive.tsx");
const workspaceAst = ts.createSourceFile(workspacePath, workspaceSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const compile = (source: string) => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
} }).outputText;
/** The actual calendar module, with the given React hooks (real ones for markup, plain ones to reach click handlers). */
function loadCalendar(react: unknown = React) {
  const module = { exports: {} as any };
  const code = ts.transpileModule(read(calendarPath), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  runInNewContext(code, { module, exports: module.exports, Intl, Date, require: (id: string) => {
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return jsxRuntime;
    if (id === "lucide-react") return { ChevronLeft: () => null, ChevronRight: () => null };
    throw new Error(`Unexpected import ${id}`);
  } }, { timeout: 1500 });
  return module.exports;
}
const { RescheduleCalendar, RESCHEDULE_TIMES, rescheduleTimeLabel, rescheduleWhenLabel, todayInNewYork } = loadCalendar();
function arrow(name: string) {
  const found: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(workspaceAst);
  if (found.length !== 1 || !found[0].initializer) throw new Error(`Expected one ${name}`);
  return found[0].initializer.getText(workspaceAst);
}
const workspaceCode = compile([
  ...["scheduleFailed", "requestScheduleSave", "confirmScheduleSave", "scheduleSaved", "updateActiveBookingSchedule",
    "updateFunnelRecordSchedule", "updatePortalRecordSchedule", "updateActiveRecordSchedule"].map(name => `const ${name} = ${arrow(name)};`),
  "exports.save = updateActiveRecordSchedule; exports.confirm = confirmScheduleSave;",
].join("\n"));

// The booking started on Dec 3 at 8:30; the visit open in the drawer is Dec 17 at 9:30 (the owner's example).
const booking = {
  key: "booking:81", source: "booking", id: 81, customerName: "Synthetic customer", recurrence: "weekly",
  requestedLocalDate: "2026-12-03", requestedLocalTime: "08:30",
};
const visitNow = { date: "2026-12-17", time: "09:30" };
function harness(options: { active?: any; scheduleNow?: { date: string; time: string }; jobId?: number | null; refusal?: string | null } = {}) {
  const active = options.active ?? booking;
  const job = { isPending: false, mutate: vi.fn() };
  const details = { isPending: false, mutate: vi.fn() };
  const funnel = { isPending: false, mutate: vi.fn() };
  const portal = { isPending: false, mutate: vi.fn() };
  let queued: { value: any } | undefined;
  const context: Record<string, any> = {
    exports: {}, Error, active, scheduleNow: options.scheduleNow ?? visitNow, rescheduleDate: "", rescheduleTime: "",
    scheduleSavePending: false, pendingReschedule: null,
    updateLeadflowJob: job, updateBookingDetails: details, updateFunnelSchedule: funnel, updatePortalSchedule: portal,
    movableAppointmentJobId: () => options.jobId === undefined ? 501 : options.jobId,
    bookingMoveRefusal: () => options.refusal ?? null, bookingRescheduleDateSchema, bookingRescheduleTimeSchema, isRecurringBookingFrequency,
    // React state: the new value is seen from the next event on, not inside the running handler.
    setPendingReschedule: vi.fn((value: any) => { queued = { value }; }),
    setImportSummary: vi.fn(), setDate: vi.fn(), refreshBookingAndFunnelQueries: vi.fn(),
  };
  runInNewContext(workspaceCode, context, { timeout: 1500 });
  const event = (run: () => void) => {
    try { run(); } finally { if (queued) { context.pendingReschedule = queued.value; queued = undefined; } }
  };
  return {
    context, job, details, funnel, portal,
    pick(date: string, time: string) { context.rescheduleDate = date; context.rescheduleTime = time; },
    save(result?: { onSaved?: () => void; onFailed?: (message: string) => void }) { event(() => context.exports.save(result)); },
    choose(mode: string) { event(() => context.exports.confirm(mode)); },
  };
}

describe("Reschedule window: the visit's own date and time (owner, 2026-12-16)", () => {
  it("the date and time the window starts on, and compares with, are the open visit's own", () => {
    expect(workspaceSource).toContain("const scheduleNow = {");
    expect(workspaceSource).toContain('date: (active?.source === "booking" && activeAppointment?.date ? activeAppointment.date : active?.requestedLocalDate) ?? ""');
    expect(workspaceSource).toContain('time: (active?.source === "booking" && activeAppointment?.date ? activeAppointment.time ?? active.requestedLocalTime : active?.requestedLocalTime) ?? ""');
    expect(workspaceSource).toContain("setRescheduleDate(schedulable ? scheduleNow.date : \"\");");
    expect(workspaceSource).toContain("setRescheduleTime(schedulable ? scheduleNow.time : \"\");");
    // Each time the window opens it starts again from the visit's date and time.
    expect(pageSource).toContain("if (model.scheduleNow) { model.setRescheduleDate(model.scheduleNow.date); model.setRescheduleTime(model.scheduleNow.time); }");
  });

  it("moving the Dec 17 visit to 8:30 (the booking's first time) is a change and moves that visit", () => {
    const h = harness(); h.pick("2026-12-17", "08:30"); h.save();
    expect(h.context.pendingReschedule).toMatchObject({ date: "2026-12-17", time: "08:30" });
    h.choose("visit");
    expect(h.job.mutate).toHaveBeenCalledOnce();
    expect(h.job.mutate.mock.calls[0][0]).toEqual({ jobId: 501, jobDate: "2026-12-17", jobTime: "08:30", rescheduleMode: "visit", source: "booking_crm" });
  });

  it("a time-only change keeps the visit on its own day (never the booking's first date)", () => {
    const h = harness(); h.pick("2026-12-17", "12:30"); h.save(); h.choose("subsequent");
    expect(h.job.mutate.mock.calls[0][0]).toMatchObject({ jobId: 501, jobDate: "2026-12-17", jobTime: "12:30", rescheduleMode: "subsequent" });
    expect(h.details.mutate).not.toHaveBeenCalled();
  });

  it("the visit's current date and time is not a change: nothing is written, the window is just told it is done", () => {
    const h = harness(); const onSaved = vi.fn();
    h.pick("2026-12-17", "09:30"); h.save({ onSaved });
    expect(h.context.pendingReschedule).toBeNull();
    expect(h.job.mutate).not.toHaveBeenCalled();
    // Same as before for an unchanged booking: the booking save runs with nothing to change.
    expect(h.details.mutate.mock.calls[0][0]).toEqual({ bookingId: 81, requestedLocalDate: "2026-12-17", requestedLocalTime: "09:30" });
    h.details.mutate.mock.calls[0][1].onSuccess();
    expect(onSaved).toHaveBeenCalledOnce(); expect(h.context.setImportSummary).toHaveBeenLastCalledWith(null);
  });

  it("a one-time booking without appointment records compares with, and moves, the booking itself", () => {
    const oneTime = { ...booking, recurrence: "one-time" };
    const h = harness({ active: oneTime, scheduleNow: { date: "2026-12-03", time: "08:30" }, jobId: null });
    h.pick("2026-12-04", "10:30"); h.save();
    expect(h.details.mutate.mock.calls[0][0]).toEqual({ bookingId: 81, requestedLocalDate: "2026-12-04", requestedLocalTime: "10:30", rescheduleMode: "visit" });
  });
});

describe("Reschedule window: Saved, then it closes; problems inside the window (owner, 2026-12-16)", () => {
  it("success: no green banner, the window's onSaved runs, the day list follows the new date", () => {
    const h = harness(); const onSaved = vi.fn(), onFailed = vi.fn();
    h.pick("2026-12-18", "10:30"); h.save({ onSaved, onFailed }); h.choose("visit");
    h.job.mutate.mock.calls[0][1].onSuccess();
    expect(onSaved).toHaveBeenCalledOnce(); expect(onFailed).not.toHaveBeenCalled();
    expect(h.context.setImportSummary).toHaveBeenLastCalledWith(null);
    expect(h.context.setDate).toHaveBeenCalledWith("2026-12-18");
    expect(h.context.refreshBookingAndFunnelQueries).toHaveBeenCalled();
  });

  it("a failed save shows its message in the window, not as a banner", () => {
    const h = harness(); const onSaved = vi.fn(), onFailed = vi.fn();
    h.pick("2026-12-18", "10:30"); h.save({ onSaved, onFailed }); h.choose("visit");
    h.job.mutate.mock.calls[0][1].onError({ message: "Synthetic failure" });
    expect(onFailed).toHaveBeenCalledWith("Booking schedule could not be saved: Synthetic failure");
    expect(onSaved).not.toHaveBeenCalled(); expect(h.context.setImportSummary).not.toHaveBeenCalled();
  });

  it("a refusal and an invalid date or time also show in the window", () => {
    const refused = harness({ refusal: "Completed or inactive visits cannot be rescheduled.", jobId: null }); const onFailed = vi.fn();
    refused.pick("2026-12-18", "10:30"); refused.save({ onFailed });
    expect(onFailed).toHaveBeenCalledWith("Completed or inactive visits cannot be rescheduled.");
    expect(refused.job.mutate).not.toHaveBeenCalled();
    const invalid = harness(); const onInvalid = vi.fn();
    invalid.pick("2026-12-18", "9:00"); invalid.save({ onFailed: onInvalid });
    expect(onInvalid).toHaveBeenCalledWith("Choose a valid booking date and time before saving.");
  });

  it.each([
    ["funnel", "updateFunnelSchedule", { id: 81, requestedLocalDate: "2026-12-18", requestedLocalTime: "10:30", rescheduleMode: "visit" }],
    ["portal", "updatePortalSchedule", { id: 81, requestedLocalDate: "2026-12-18", requestedLocalTime: "10:30", rescheduleMode: "visit" }],
    ["leadflow", "updateLeadflowJob", { jobId: 81, jobDate: "2026-12-18", jobTime: "10:30", rescheduleMode: "visit" }],
  ] as const)("%s records save the same way and tell the window", (source, mutation, payload) => {
    const record = { ...booking, source, key: `${source}:81`, recurrence: "one-time", requestedLocalDate: "2026-12-17", requestedLocalTime: "09:30" };
    const h = harness({ active: record, scheduleNow: { date: "2026-12-17", time: "09:30" } }); const onSaved = vi.fn();
    h.pick("2026-12-18", "10:30"); h.save({ onSaved });
    const mutate = (h.context[mutation] as { mutate: ReturnType<typeof vi.fn> }).mutate;
    expect(mutate.mock.calls[0][0]).toEqual(payload);
    mutate.mock.calls[0][1].onSuccess();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("the drawer shows Saved, then closes the window by itself; an error stays in the window", () => {
    expect(pageSource).toContain("setRescheduleResult({ saved: true, error: null });");
    expect(pageSource).toContain("rescheduleCloseTimer.current = setTimeout(() => setRescheduleFor(current => current === key ? null : current), 1100);");
    expect(pageSource).toContain("onFailed: (message: string) => setRescheduleResult({ saved: false, error: message }),");
  });

  it("Save booking updates is not a second date/time save, and no 'saved' banners are left in the drawer", () => {
    const detailsSave = workspaceSource.slice(workspaceSource.indexOf("const updateActiveBookingDetails ="), workspaceSource.indexOf("const updateActiveBookingSchedule ="));
    expect(detailsSave).not.toContain("rescheduleDate"); expect(detailsSave).not.toContain("updateLeadflowJob");
    expect(detailsSave).not.toContain("requestedLocalDate: targetDate");
    for (const gone of ["booking updates were saved", "schedule was saved", "was skipped.", "is now Unassigned", "booking was cancelled.", "Price saved.", "Final team payout recorded"]) {
      expect(workspaceSource + pageSource).not.toContain(gone);
    }
    expect(read("client/src/components/BookingCancelReinstate.tsx")).toContain("model.setImportSummary?.(null);");
    // The remaining message box is not green any more.
    expect(read("client/src/pages/booking-drawer-v10.css")).not.toContain("background: #193b32");
  });
});

describe("Reschedule calendar (owner, 2026-12-16)", () => {
  const props = {
    date: "2026-12-18", time: "10:30", currentDate: "2026-12-17", currentTime: "09:30",
    onDate: () => undefined, onTime: () => undefined, onSave: () => undefined,
    saving: false, saved: false, error: null as string | null, today: "2026-12-16",
  };
  const html = (extra: Partial<typeof props> = {}) => renderToStaticMarkup(React.createElement(RescheduleCalendar, { ...props, ...extra }));

  it("a full month of big day buttons, today outlined, the visit's day amber, the new day green", () => {
    const page = html();
    expect(page).toContain("December 2026");
    expect(page.match(/class="bcr-rs-day[^"]*"[^>]*aria-label="[A-Za-z]+day, December \d+, 2026"/g)).toHaveLength(31);
    expect(page).toMatch(/class="bcr-rs-day bcr-rs-today"[^>]*aria-label="Wednesday, December 16, 2026"/);
    expect(page).toMatch(/class="bcr-rs-day bcr-rs-current"[^>]*aria-label="Thursday, December 17, 2026"/);
    expect(page).toMatch(/class="bcr-rs-day bcr-rs-picked" aria-pressed="true" aria-label="Friday, December 18, 2026"/);
    // Dec 1, 2026 is a Tuesday: two empty cells first.
    expect(page.indexOf("bcr-rs-empty")).toBeLessThan(page.indexOf("December 1, 2026"));
    expect((page.slice(0, page.indexOf("December 1, 2026")).match(/bcr-rs-empty/g) ?? []).length).toBe(2);
  });

  it("times: 8:30, 10:30, 12:30, 2:30 and 4:30, plus a custom time", () => {
    expect([...RESCHEDULE_TIMES]).toEqual(["08:30", "10:30", "12:30", "14:30", "16:30"]);
    const page = html();
    for (const label of ["8:30 AM", "10:30 AM", "12:30 PM", "2:30 PM", "4:30 PM", "Custom time"]) expect(page).toContain(label);
    expect(page).toMatch(/class="bcr-rs-time bcr-rs-picked"[^>]*>10:30 AM</);
    // A time that is not one of the five shows in the custom box (here the visit's 9:30).
    expect(html({ time: "09:30", date: "2026-12-17" })).toContain('value="09:30"');
    expect(html({ time: "09:15" })).toContain("bcr-rs-custom bcr-rs-custom-on");
  });

  it("one Save: from → to, disabled until something changes, Saving…, then ✓ Saved; errors in red inside", () => {
    const changed = html();
    expect(changed).toContain('<div class="bcr-rs-from">Thu, Dec 17 · 9:30 AM</div>');
    expect(changed).toContain('<div class="bcr-rs-to">→ Fri, Dec 18 · 10:30 AM</div>');
    expect(changed).toMatch(/<button type="button" class="bcr-rs-save">Save new date &amp; time<\/button>/);
    expect(html({ date: "2026-12-17", time: "09:30" })).toMatch(/class="bcr-rs-save" disabled="">Save new date &amp; time</);
    expect(html({ saving: true })).toMatch(/disabled="">Saving…</);
    expect(html({ saved: true, date: "2026-12-18", currentDate: "2026-12-18", time: "10:30", currentTime: "10:30" })).toMatch(/class="bcr-rs-save bcr-rs-saved" disabled="">✓ Saved</);
    expect(html({ error: "Synthetic problem" })).toContain('<p class="bcr-rs-error" role="alert">Synthetic problem</p>');
    expect((html().match(/<button[^>]*class="bcr-rs-save/g) ?? []).length).toBe(1);
  });

  it("clicks: a day, a time, the custom time and the month arrows", () => {
    // Run the real component with plain hooks to reach its click handlers.
    const onDate = vi.fn(), onTime = vi.fn(), onSave = vi.fn();
    let view: string | undefined;
    const hooks = {
      useState: (initial: () => string) => { view ??= initial(); return [view, (next: string) => { view = next; }]; },
      useEffect: () => undefined,
    };
    const plain = loadCalendar(hooks);
    const render = () => plain.RescheduleCalendar({ ...props, onDate, onTime, onSave });
    const all = (tree: any): any[] => Array.isArray(tree) ? tree.flatMap(all) : React.isValidElement(tree) ? [tree, ...all((tree.props as any).children)] : [];
    const tree = render();
    all(tree).find(node => node.props?.["aria-label"] === "Tuesday, December 22, 2026").props.onClick();
    expect(onDate).toHaveBeenCalledWith("2026-12-22");
    all(tree).find(node => node.type === "button" && node.props.children === "4:30 PM").props.onClick();
    expect(onTime).toHaveBeenCalledWith("16:30");
    all(tree).find(node => node.props?.["aria-label"] === "Custom time").props.onChange({ target: { value: "07:45" } });
    expect(onTime).toHaveBeenLastCalledWith("07:45");
    all(tree).find(node => node.props?.className === "bcr-rs-save").props.onClick();
    expect(onSave).toHaveBeenCalledOnce();
    all(tree).find(node => node.props?.["aria-label"] === "Next month").props.onClick();
    expect(view).toBe("2027-01");
    const january = render();
    expect(all(january).some(node => node.props?.["aria-label"] === "Friday, January 1, 2027")).toBe(true);
    all(january).find(node => node.props?.["aria-label"] === "Previous month").props.onClick();
    expect(view).toBe("2026-12");
  });

  it("labels and today in New York", () => {
    expect(rescheduleTimeLabel("00:15")).toBe("12:15 AM");
    expect(rescheduleTimeLabel("12:30")).toBe("12:30 PM");
    expect(rescheduleWhenLabel("2026-12-17", "09:30")).toBe("Thu, Dec 17 · 9:30 AM");
    // 10:30 PM in New York on Dec 16 is already Dec 17 in UTC.
    expect(todayInNewYork(new Date("2026-12-17T03:30:00Z"))).toBe("2026-12-16");
  });
});
