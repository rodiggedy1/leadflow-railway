// Task popup layout (owner, 2026-12-07): every task popup answers four questions at a glance — what the customer wants
// (the request and their message), what Instinct has done and what still needs to happen (ONE callout), and what to do
// (the fixed footer). Details are a short list; extras and booking numbers are folded away; Instinct's steps, the history
// and the auto-reply are under Activity. DISPLAY ONLY: the same buttons and handlers as before. The real components
// rendered offline (fake tRPC, no network, invented data). The footer move itself was checked in a real browser.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).React = React;
let current: any = null;
vi.mock("@tanstack/react-query", () => ({ useQueries: () => [], useQuery: (o: any) => o.enabled ? { data: o.queryKey[0] === "claudeBookingChange" ? current : [], isLoading: false, isError: false, isFetching: false } : { data: undefined, isLoading: false, isError: false } }));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: async () => ({}) }) });
  const query = (data: unknown) => ({ useQuery: () => ({ data, isLoading: false, isError: false }) });
  return { trpc: {
    useUtils: () => ({ claudeCustomerTasks: { invalidate: async () => {} }, client: {} }),
    claudeCustomerTasks: { bookingActionVersions: { useQuery: () => ({ data: current ? { "41": "v1" } : {}, isLoading: false, isError: false }) }, bookingSources: query({ launch27: [], native: [] }), bookingActionVisits: query([]),
      setupBookingAction: mutation(), editBookingAction: mutation(), dismissBookingAction: mutation(), executeBookingAction: mutation(), verifyBookingAction: mutation(),
      beginBookingConfirmation: mutation(), finishBookingConfirmation: mutation(), retryTeamNotice: mutation(), markTeamNotice: mutation() },
    bookings: { teams: query([]) }, leads: { sendMessage: mutation() },
  } };
});
const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
const now = Date.UTC(2026, 11, 7, 20, 0);
const task = (extra: any = {}): any => ({ id: 41, version: 1, kind: "claude_customer_task", sessionId: 7, customerName: "Dana Wells", customerPhone: "+12025550148",
  sourceMessageId: "m1", sourceText: "Hi! I'd like to book again for Saturday, December 12 at 08:30", receivedAt: now - 6 * 86400_000, receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100",
  title: "Book another cleaning", items: [{ id: "i1", title: "Book another cleaning", evidenceQuote: "book again", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Thanks Dana! We'll confirm your booking shortly.", status: "sent", providerMessageId: "x" }, activity: [{ action: "created", actor: null, at: now - 6 * 86400_000, note: null }], ...extra });
const visit = { jobId: 601, bookingId: 77, publicBookingNumber: "MIB-2291", date: "2026-12-11", time: "09:00", arrivalWindow: null, serviceName: "Standard cleaning", address: "12 Test Ln, Temple Hills, MD", teamName: "Team Alma", recurrence: "weekly", canonicalVisit: false, continuation: true };
const base = (extra: any) => ({ version: 1, taskId: 41, source: "claude", itemId: "i1", revision: 1, status: "proposed", execution: null, verification: null, confirmation: null,
  history: [{ action: "proposed", actor: null, at: now - 6 * 86400_000, note: null }], ...extra });
const assess = (extra: any = {}) => ({ executable: true, manualReasons: [], warnings: [], visit, paymentStatus: "card_on_file", effectiveNewTime: null, requiresAvailabilityConfirmation: false,
  change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: { date: "2026-12-18", time: "09:00" }, team: null, currentTeamName: "Team Alma" }, ...extra });
const exec = (change: any, extra: any = {}) => ({ by: AI, at: now - 3600_000, bookingId: 77, jobId: 601, publicBookingNumber: "MIB-2291", canonicalVisit: false, previous: { date: "2026-12-11", time: "09:00" },
  expected: { date: "2026-12-11", time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: false, lateRescheduleWarning: false, change, ...extra });
const chg = (extra: any) => ({ kind: "update_instructions", scope: "visit", wholeBooking: false, changedJobIds: [601], instructions: null, team: null, original: { teamId: 1, teamName: "Team Alma", notesSha: "x" },
  continuation: null, protectedJobIds: [], protectedFingerprint: "f", ...extra });
const verified = { outcome: "verified", method: "direct_readback", explanation: "ok", checkedAt: now - 3500_000, attempts: 1 };
const scenarios: Record<string, [any, any]> = {
  again: [task(), { enabled: true, visits: [visit], record: base({ request: { type: "book_again", visitDate: "2026-12-12", jobId: null, newDate: null, newTime: "08:30", evidenceQuote: "x" },
      autopilot: { outcome: "not_run", at: now, done: [], remaining: ["Customer has an existing monthly schedule. Confirm whether this is an additional cleaning."], completedAt: null } }),
    assessment: assess({ executable: false, manualReasons: ["Customer has an existing monthly schedule. Confirm whether this is an additional cleaning."], bookAgain: { sourceBookingId: 5, sourcePublicBookingNumber: "MIB-1880",
      date: "2026-12-12", time: "08:30", arrivalWindow: null, serviceName: "Deep cleaning", address: "12 Test Ln, Temple Hills, MD", bedrooms: 2, bathrooms: 1, extras: ["Inside fridge"], priceCents: 20000,
      card: { brand: "Visa", last4: "2053" }, team: { id: 3, name: "Team Alma" } } }) }],
  handled: [task({ status: "claimed", owner: { id: "11", name: "Ana" }, title: "Move Thursday's cleaning", sourceText: "Can you move Thursday's cleaning to Friday at 2?" }),
    { enabled: true, visits: [], assessment: null, record: base({ status: "closed", request: { type: "reschedule_visit", visitDate: "2026-12-10", jobId: null, newDate: "2026-12-11", newTime: "14:00", evidenceQuote: "x", scope: "visit" },
      execution: exec(undefined, { previous: { date: "2026-12-10", time: "09:00" }, expected: { date: "2026-12-11", time: "14:00", arrivalWindow: null, cancelled: false } }), verification: verified,
      teamNotice: { status: "sent", teamName: "Team Alma", phoneLast4: "0199", at: now - 3400_000, error: null }, confirmation: { text: "x", status: "sent", by: AI, at: now - 3300_000 },
      autopilot: { outcome: "resolved", at: now - 3600_000, done: [], remaining: [], completedAt: now - 3300_000 } }) }],
  instructions: [task({ status: "claimed", owner: { id: "11", name: "Ana" }, title: "Gate code", sourceText: "The gate code is 4512 now, and please skip the fridge this time." }),
    { enabled: true, visits: [], assessment: null, record: base({ status: "verified", request: { type: "update_instructions", visitDate: "2026-12-11", jobId: null, newDate: null, newTime: null, evidenceQuote: "x", scope: "visit", instructions: "Gate code is 4512." },
      execution: exec(chg({ instructions: "Gate code is 4512.", extras: { items: [{ id: "f", label: "Inside fridge", action: "remove", quantity: 1, unitPriceCents: 3500 }], jobId: 601, date: "2026-12-11", beforeCents: 18500, afterCents: 15000, method: "appointment" } })),
      verification: verified, teamNotice: { status: "sent", teamName: "Team Alma", phoneLast4: "0199", at: now - 3400_000, error: null }, confirmation: { text: "Hi Dana, done!", status: "ready", by: null, at: null },
      autopilot: { outcome: "open", at: now - 3600_000, done: [], remaining: ["The customer confirmation was not sent: send it from the card."], completedAt: null } }) }],
  skip: [task({ status: "claimed", owner: { id: "11", name: "Ana" }, title: "Skip next week", sourceText: "Can we skip next week's cleaning?" }),
    { enabled: true, visits: [visit], record: base({ request: { type: "skip_visit", visitDate: "2026-12-11", jobId: null, newDate: null, newTime: null, evidenceQuote: "x", scope: "visit" } }), assessment: assess() }],
  plain: [task({ title: "Customer asked about parking", sourceText: "Where should your team park? There's street parking only.", items: [{ id: "i1", title: "Tell the team: street parking only", evidenceQuote: "x", completedBy: null, completedAt: null }] }), null],
};
const renderCard = async (key: keyof typeof scenarios, extra: any = {}) => {
  const { TaskCard } = await import("../client/src/components/ClaudeCustomerTasks");
  const [t, data] = scenarios[key]; current = data;
  return renderToStaticMarkup(React.createElement(TaskCard, { task: { ...t, ...extra }, callerId: "11", actions: { claim: async () => {}, completeItem: async () => {}, complete: async () => {} }, now, defaultExpanded: true }))
    .replace(/<!-- -->/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "");
};
const footer = (html: string) => html.match(/<footer class="cct-popup-foot">[\s\S]*?<\/footer>/)?.[0] ?? "";
/** Everything above Activity: what staff read first. */
const primary = (html: string) => html.split('<details class="cct-details cct-activity">')[0]!;
const activity = (html: string) => html.split('<details class="cct-details cct-activity">')[1]?.split("</details>")[0] ?? "";
const count = (html: string, text: string) => html.split(text).length - 1;

describe("the four questions, in the same order for every kind of task", () => {
  it("book again: the request, the customer's words, why it needs attention, the proposed booking; Claim task in the footer", async () => {
    const html = await renderCard("again");
    expect(html).toContain('<header class="tp-request"><p class="tp-kicker">Booking request</p><h3 class="tp-title">Book another cleaning</h3><p class="tp-when">Saturday, December 12 · 8:30 AM</p></header>');
    expect(html).toContain("<figcaption>Customer message</figcaption><blockquote>“Hi! I&#x27;d like to book again for Saturday, December 12 at 08:30”</blockquote>");
    // The reason is shown once, even though it is both the reason Instinct didn't run and the booking's blocking reason.
    expect(html).toContain('<section class="tp-callout tp-callout-todo" aria-label="Needs attention">');
    expect(count(html, "Customer has an existing monthly schedule.")).toBe(1);
    expect(html).toContain('<div class="tp-details-head"><h4>Proposed booking</h4><strong>$200.00</strong></div>');
    for (const [label, value] of [["Service", "Deep cleaning · 2 bed, 1 bath"], ["Location", "12 Test Ln, Temple Hills, MD"], ["Team", "Team Alma · If available"], ["Payment", "Visa •• 2053 · Not charged"]])
      expect(html).toContain(`<dt>${label}</dt><dd><span>${value}</span></dd>`);
    expect(html).toMatch(/<details class="tp-more"><summary>View extras &amp; booking details<\/summary><dl class="tp-rows"><div class="tp-row"><dt>Extras<\/dt><dd><span>Inside fridge<\/span><\/dd><\/div><div class="tp-row"><dt>Copied from<\/dt><dd><span>MIB-1880<\/span>/);
    expect(html).toContain('<div class="tp-links"><button type="button">Edit booking</button><button type="button" class="tp-link-muted">Dismiss</button></div>');
    // Blocked, so Approve waits (same rule as before); unclaimed, so Claim task is the light button.
    expect(html).toContain('<button type="button" disabled="">Approve booking</button>');
    expect(footer(html)).toContain('<button type="button" class="cct-primary">Claim task</button>');
    expect(footer(html)).toContain('<button type="button" class="cct-conversation-link" disabled="">Open conversation</button>');
    // Not in the main view: booking numbers, AI status boxes, technical words.
    expect(primary(html)).not.toMatch(/MIB-2291|Proposed by Claude|Handled by Instinct|Show steps|ici-detail|cbc-ai/);
  });
  it("completed by Instinct: one green band with what it did and the follow-ups; the steps are under Activity", async () => {
    const html = await renderCard("handled");
    expect(html).toContain('<header class="tp-request"><p class="tp-kicker">Reschedule</p><h3 class="tp-title">Move a cleaning</h3><p class="tp-when">Friday, December 11 · 2:00 PM</p></header>');
    expect(html).toContain('<section class="tp-callout tp-callout-instinct" aria-label="Completed by Instinct"><p class="tp-callout-title">Completed by Instinct</p><p class="tp-callout-text">Rescheduled to Fri, Dec 11, 2 PM · Verified · Team texted · Confirmation sent</p></section>');
    expect(html).toContain("<dt>Was</dt><dd><span>Thursday, December 10 · 9:00 AM</span></dd>");
    expect(primary(html)).not.toMatch(/tp-steps|Customer request understood|Booking independently verified|<button/);
    for (const step of ["Customer request understood", "Appointment rescheduled", "Booking independently verified", "Cleaning team notified", "Customer confirmation sent"])
      expect(activity(html)).toContain(`<span>${step}</span>`);
    expect(activity(html)).toContain("Reply to the customer · Sent");
    expect(html).not.toMatch(/<details class="cct-details cct-activity" open/); // folded
    expect(footer(html)).toContain('class="cct-primary" title="Confirm all actions in this task are complete">Mark done</button>');
  });
  it("part done: what is still to do, the confirmation to send, and Send confirmation as the light button (Mark done stays)", async () => {
    const html = await renderCard("instructions");
    expect(html).toContain('<section class="tp-callout tp-callout-todo" aria-label="Instinct did part of this · still to do">');
    expect(html).toContain('<div class="tp-row tp-row-long"><dt>New instructions</dt><dd><span>Gate code is 4512.</span></dd></div>');
    expect(html).toContain("<dt>Price</dt><dd><s>$185.00</s><span>$150.00</span></dd>");
    expect(html).toContain('<button type="button" class="cct-primary">Send confirmation</button>');
    expect(footer(html)).toContain('<button type="button" title="Confirm all actions in this task are complete">Mark done</button>');
    expect(activity(html)).toContain('<li class="tp-step-fail">');
    // The cleaning's date once (under the title), not again as a row.
    expect(count(primary(html), "Friday, December 11 · 9:00 AM")).toBe(1);
  });
  it("waiting for approval: the change as a short list; the fields stay on the card behind Edit", async () => {
    const html = await renderCard("skip");
    expect(html).toContain('<section class="tp-callout tp-callout-todo" aria-label="Needs your approval">');
    expect(html).toContain("<dt>Next cleaning</dt><dd><span>Friday, December 18 · 9:00 AM (no change)</span></dd>");
    expect(html).toContain('<div class="tp-editor" hidden="">'); expect(html).toContain("<span>Action</span>");
    expect(html).toContain('<button type="button" class="cct-primary">Approve skip</button>');
    expect(count(html, "Approve skip")).toBe(1);
  });
  it("a task without a booking change: the request, the message, and plainly whether Instinct handled it", async () => {
    const open = await renderCard("plain");
    expect(open).toContain('<header class="tp-request"><p class="tp-kicker">Customer request</p><h3 class="tp-title">Customer asked about parking</h3></header>');
    expect(open).toContain('<section class="tp-callout tp-callout-todo" aria-label="Needs staff · not handled by Instinct">');
    expect(open).toContain("<span>Tell the team: street parking only</span>");
    const handled = await renderCard("plain", { items: [{ id: "i1", title: "Tell the team: street parking only", evidenceQuote: "x", completedBy: AI, completedAt: now - 60_000 }] });
    expect(handled).toContain('<section class="tp-callout tp-callout-instinct" aria-label="Completed by Instinct">');
    const closed = await renderCard("plain", { status: "done", owner: { id: "11", name: "Ana" }, completedBy: { id: "11", name: "Ana" }, completedAt: now,
      items: [{ id: "i1", title: "Tell the team: street parking only", evidenceQuote: "x", completedBy: { id: "11", name: "Ana" }, completedAt: now }] });
    expect(closed).toContain('<section class="tp-callout tp-callout-done" aria-label="Completed by Ana">');
  });
});

describe("header and footer", () => {
  it("the age in words", async () => {
    const age = async (ms: number) => (await renderCard("plain", { receivedAt: now - ms })).match(/<time [^>]*>([^<]+)<\/time><\/small>/)?.[1];
    expect(await age(20_000)).toBe("Just now"); expect(await age(60_000)).toBe("1 minute ago"); expect(await age(19 * 60_000)).toBe("19 minutes ago");
    expect(await age(3 * 3600_000)).toBe("3 hours ago"); expect(await age(86400_000)).toBe("1 day ago"); expect(await age(6 * 86400_000)).toBe("6 days ago");
  });
  it("the booking change's main button goes to the popup's fixed footer; outside the popup it stays in place", async () => {
    const { FooterActions } = await import("../client/src/components/TaskPopupLayout");
    expect(renderToStaticMarkup(React.createElement(FooterActions, null, React.createElement("button", null, "Approve")))).toBe('<div class="tp-actions"><button>Approve</button></div>');
    const source = readFileSync("client/src/components/ClaudeCustomerTasks.tsx", "utf8"), layout = readFileSync("client/src/components/TaskPopupLayout.tsx", "utf8");
    expect(layout).toContain("return slot ? createPortal(children, slot) : <div className=\"tp-actions\">{children}</div>;");
    expect(source).toContain("<PopupFooterSlot.Provider value={inline ? footerSlot : null}>");
    expect(source).toContain('<span className="cct-popup-slot" ref={setFooterSlot} />');
  });
});

describe("layout pieces", () => {
  it("longWhen, callout lines, details with folded rows", async () => {
    const { longWhen, PopupCallout, PopupDetails } = await import("../client/src/components/TaskPopupLayout");
    expect(longWhen("2026-12-12", "08:30")).toBe("Saturday, December 12 · 8:30 AM");
    expect(longWhen("2026-12-12", null)).toBe("Saturday, December 12");
    expect(longWhen("2026-12-12", "08:00", { start: "08:00", end: "12:00" })).toBe("Saturday, December 12 · 8:00 AM–12:00 PM");
    const r = (el: any) => renderToStaticMarkup(el).replace(/<svg[\s\S]*?<\/svg>/g, "");
    expect(r(React.createElement(PopupCallout, { tone: "done", title: "Done", lines: ["One"] }))).toBe('<section class="tp-callout tp-callout-done" aria-label="Done"><p class="tp-callout-title">Done</p><p class="tp-callout-text">One</p></section>');
    expect(r(React.createElement(PopupCallout, { tone: "stopped", title: "Stopped", lines: ["A", "B"] }))).toContain('<ul class="tp-callout-list"><li>A</li><li>B</li></ul>');
    expect(r(React.createElement(PopupCallout, { tone: "todo", title: "To do" }))).toBe('<section class="tp-callout tp-callout-todo" aria-label="To do"><p class="tp-callout-title">To do</p></section>');
    const details = r(React.createElement(PopupDetails, { heading: "Change", rows: [{ key: "t", icon: "team", label: "Team", value: "B", old: "A" }], more: [] }));
    expect(details).toBe('<section class="tp-details" aria-label="Change"><div class="tp-details-head"><h4>Change</h4></div><dl class="tp-rows"><div class="tp-row"><dt>Team</dt><dd><s>A</s><span>B</span></dd></div></dl></section>');
  });
});

// Owner, 2026-12-07 ("approve booking does nothing"): a footer button that can't be used looks switched off, not like a live button.
it("a disabled footer button (even the main one) looks switched off", () => {
  const css = readFileSync("client/src/components/claude-customer-tasks.css", "utf8");
  expect(css).toContain(".cct-popup-actions button:disabled, .cct-popup-actions button.cct-primary:disabled { border-color: #2e2b37; background: transparent; color: #6f6c7a; opacity: 1; cursor: not-allowed; }");
});

// Owner, 2026-12-07 ("the task blends into the background"): the page behind the popup is dimmed and blurred, above the page's panels.
it("the task popup has a dimmed, blurred backdrop and a lighter surface than the page", () => {
  const css = readFileSync("client/src/components/claude-customer-tasks.css", "utf8");
  expect(css).toContain('[data-slot="dialog-overlay"]:has(+ .cct-task-popup) { z-index: 9999; background: rgba(6, 5, 9, .72); backdrop-filter: blur(3px);');
  expect(css).toContain("border: 1px solid #46424f; border-radius: 20px; background: #1c1b21;");
});

// Owner, 2026-12-07: "make the color make it clear that it was done by Instinct ... completed by INSTINCT".
it("Instinct's work is a green band that says Completed by Instinct; staff work and to-dos have their own colours", () => {
  const css = readFileSync("client/src/components/task-popup.css", "utf8");
  expect(css).toContain(".tp-callout-instinct { border-color: #23533f; background: linear-gradient(135deg, rgba(16, 185, 129, .22)");
  expect(css).toContain(".tp-callout-instinct .tp-callout-title { color: #6ee7b7; font-size: 18px; }");
  expect(css).toContain('.cct-task-popup[data-slot="dialog-content"]:has(.tp-callout-instinct) { border-color: #2f6b52;');
  expect(css).toContain(".tp-callout-todo { border-color: #4a3d22;");
});

// Owner, 2026-12-07: the down-arrow was "a weird way to open a card popup"; not click-anywhere either ("put a standard ui spot
// to click"): an "ⓘ Details" button, Apple's info button for more about an item.
it("a card in the list opens the popup from its ⓘ Details button only (no down-arrow, no click-anywhere)", () => {
  const source = readFileSync("client/src/components/ClaudeCustomerTasks.tsx", "utf8");
  expect(source).toContain('className="cct-open" aria-haspopup="dialog" aria-label={`Task details: ${task.title}`} onClick={open}><Info aria-hidden="true" />Details</button>');
  expect(source).not.toContain('aria-label="Open task" onClick={open}><ChevronDown /></button>');
  expect(source).not.toContain("openFromCard");
});

// Release check (2026-12-08): the popup must not hide anything staff saw on the card before it. Instinct's summary is shown
// IN ADDITION to the current warnings, never instead of them.
describe("nothing staff saw before the popup is hidden", () => {
  const stopped = { outcome: "open", at: now - 3600_000, done: [], remaining: ["Instinct stopped: the new time is outside the team's hours."], completedAt: null };
  const skipWith = (record: any, assessment: any = assess()) => [scenarios.skip[0], { ...scenarios.skip[1], record: base({ ...scenarios.skip[1].record, ...record }), assessment }] as [any, any];
  const render = async (key: string, pair: [any, any], extra: any = {}) => { scenarios[key] = pair; try { return await renderCard(key as any, extra); } finally { delete scenarios[key]; } };
  it("waiting for approval after Instinct stopped: Instinct's reason AND the current reasons and notes", async () => {
    const html = await render("x1", skipWith({ autopilot: stopped }, assess({ executable: false, manualReasons: ["The customer has no saved card."], warnings: ["Short gap: the team has another cleaning right before this one."] })));
    expect(html).toContain('<section class="tp-callout tp-callout-stopped" aria-label="Instinct couldn&#x27;t make this change">');
    expect(html).toContain("Instinct stopped: the new time is outside the team&#x27;s hours.");
    expect(html).toContain('<p class="cbc-block-box">The customer has no saved card.</p>');
    expect(html).toContain('<p class="cbc-note-box">Short gap: the team has another cleaning right before this one.</p>');
  });
  it("a book-again request Instinct stopped on still shows why it can't be approved", async () => {
    const [t, data] = scenarios.again;
    const html = await render("x2", [t, { ...data, record: { ...data.record, autopilot: stopped } }]);
    expect(html).toContain('<section class="tp-callout tp-callout-stopped"');
    expect(html).toContain('<p class="cbc-block-box">Customer has an existing monthly schedule. Confirm whether this is an additional cleaning.</p>');
  });
  it("changed but not verified, after Instinct: both Instinct's part AND the not-verified warning", async () => {
    const html = await render("x3", skipWith({ status: "verification_failed", execution: exec(chg({ kind: "skip_visit" })),
      verification: { outcome: "mismatch", method: "direct_readback", explanation: "The appointment still shows as scheduled.", checkedAt: now, attempts: 1 },
      autopilot: { ...stopped, remaining: ["Check the booking."] } }));
    expect(html).toContain('aria-label="Instinct did part of this · still to do"');
    expect(html).toContain('aria-label="Changed · not verified"');
    expect(html).toContain("The appointment still shows as scheduled.");
  });
  it("a confirmation that may have been sent, after Instinct: both callouts", async () => {
    const html = await render("x4", skipWith({ status: "verified", execution: exec(chg({ kind: "skip_visit" })), verification: verified,
      confirmation: { text: "x", status: "uncertain", by: AI, at: now }, autopilot: { ...stopped, remaining: ["Check whether the confirmation was sent."] } }));
    expect(html).toContain('aria-label="Instinct did part of this · still to do"');
    expect(html).toContain('aria-label="The confirmation may have been sent"');
  });
  it("why Instinct didn't do it stays visible after staff made the change", async () => {
    const html = await render("x5", skipWith({ status: "closed", execution: exec(chg({ kind: "skip_visit" }), { by: { id: "11", name: "Ana" } }), verification: verified,
      confirmation: { text: "x", status: "sent", by: { id: "11", name: "Ana" }, at: now },
      autopilot: { outcome: "not_run", at: now - 7200_000, done: [], remaining: ["Automatic skips are switched off."], completedAt: null } }));
    expect(html).toContain('aria-label="Completed by Ana"');
    expect(html).toContain('aria-label="Not done automatically by Instinct"');
    expect(html).toContain("Automatic skips are switched off.");
  });
  it("a phone-call task shows the caller's words in the popup, as the card's Call evidence did", async () => {
    const html = await render("x6", [task({ id: 903, sessionId: null, title: "Add the oven", sourceText: "Caller: Please add the oven to Friday.",
      call: { provider: "openphone", providerCallId: "SYNTHETIC", voiceCallId: 77, transcript: "Caller: Please add the oven to Friday.", recordingUrl: null, callbackTaskIds: [] },
      reply: { text: "", status: "not_applicable", providerMessageId: null } }), null]);
    expect(html).toContain('<figure class="tp-message"><figcaption>Call evidence</figcaption><blockquote><span class="cct-verbatim">Caller: Please add the oven to Friday.</span></blockquote></figure>');
  });
  it("Edit booking opens on top of the popup and fits inside it; Escape closes the editor first, then the popup", () => {
    const css = readFileSync("client/src/components/claude-customer-tasks.css", "utf8"), source = readFileSync("client/src/components/ClaudeCustomerTasks.tsx", "utf8");
    expect(css).toContain(".cct-task-popup .bcx-backdrop { z-index: 20; border-radius: 20px; }");
    expect(css).toContain(".cct-task-popup .bcx-modal { max-height: 100%; }");
    expect(source).toContain('const keepPopupForEditor = (event: KeyboardEvent) => { if (document.querySelector(".cct-task-popup .bcx-backdrop")) event.preventDefault(); };');
    // Every task popup keeps this rule (Command Chat's two, plus the Baseboard Tasks page popup, owner 2026-12-18).
    expect(count(source, '<DialogContent className="cct-task-popup')).toBe(3);
    expect(count(source, "onEscapeKeyDown={keepPopupForEditor}")).toBe(count(source, '<DialogContent className="cct-task-popup'));
  });
});
