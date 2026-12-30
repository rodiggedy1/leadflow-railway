// The change card (owner-approved demo "My Home change card", 2026-12-30; owner: "Build groups A and B"): skipped, moved,
// cancelled or a new team, in one look on every board card that shows such a change. Offline, invented data only
// (Casey Lark, Nora Fictional, team "Rita & Jo", 555 numbers). Display only: nothing here changes a booking or sends a text.
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  clockText, myHomeView, portalRequestView, readMyHomeChange, shortDay, teamStrip, tileParts, tileText,
} from "../client/src/baseboard/changeCardModel";

vi.stubGlobal("React", React);
const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const AT = Date.UTC(2026, 11, 30, 13, 9, 0);

const card = (over: Record<string, unknown> = {}) => JSON.stringify({ change: "skipped", jobId: 9, bookingId: 7, customerName: "Casey Lark",
  card: { from: { date: "2027-01-02", time: "12:30" }, to: null, next: "2027-01-09", service: "Standard cleaning", address: "12 Example St",
    team: "Rita & Jo", reason: "Traveling", oneTime: false, payment: false, lateFee: false, phone: "(202) 555-0147", ...over } });

describe("dates and times on the strip", () => {
  it("reads a day as its weekday, number and month, never shifted by time zone", () => {
    expect(tileParts("2027-01-02")).toEqual({ weekday: "SAT", day: "2", month: "JAN" });
    expect(shortDay("2027-01-09")).toBe("Sat, Jan 9");
  });
  it("turns 24-hour times into the board's clock and keeps windows as written", () => {
    expect(clockText("12:30")).toBe("12:30 PM");
    expect(clockText("08:05")).toBe("8:05 AM");
    expect(clockText("8-10 AM")).toBe("8-10 AM");
    expect(clockText("")).toBeNull();
    expect(tileText({ label: "Was", date: "2027-01-02", time: "12:30 PM", tone: "off" })).toBe("Sat, Jan 2 · 12:30 PM");
  });
});

describe("My Home: the customer changed it themselves (arrives done)", () => {
  it("a skip: old day crossed out, next cleaning in green, what happened, the fold line, nothing to do", () => {
    const view = myHomeView(readMyHomeChange(card(), "Customer skipped a cleaning in My Home")!, AT);
    expect(view.state).toBe("done");
    expect(view.title).toBe("Casey Lark skipped a cleaning");
    expect(view.sub).toBe("Changed by the customer in My Home · (202) 555-0147");
    expect(view.strip.from).toMatchObject({ label: "Skipped", date: "2027-01-02", time: "12:30 PM", tone: "off" });
    expect(view.strip.to).toMatchObject({ label: "Next cleaning", date: "2027-01-09", tone: "new" });
    expect(view.steps.map(step => step.text)).toEqual(["Casey skipped it in My Home", "Taken off the schedule and Rita & Jo's app", "Regular schedule continues Sat, Jan 9"]);
    expect(view.steps.every(step => step.kind === "done")).toBe(true);
    expect(view.chips.map(chip => chip.text)).toEqual(["Standard cleaning", "Team Rita & Jo", "12 Example St", "Reason: Traveling"]);
    expect(view.foldLine).toBe("Casey Lark skipped Sat, Jan 2 · 12:30 PM · next cleaning Sat, Jan 9 · nothing to do");
    expect(view.status).toContain("Nothing for us to do.");
  });
  it("a move: was → moved to, same price, same team", () => {
    const view = myHomeView(readMyHomeChange(JSON.stringify({ ...JSON.parse(card()), change: "moved",
      card: { ...JSON.parse(card()).card, to: { date: "2027-01-05", time: "14:00" }, next: null, reason: null } }), "")!, AT);
    expect(view.title).toBe("Casey Lark moved their cleaning");
    expect(view.strip.from.label).toBe("Was");
    expect(view.strip.to).toMatchObject({ label: "Now", date: "2027-01-05", time: "2:00 PM", tone: "new" });
    expect(view.steps.at(-1)!.text).toBe("Same price, same team");
    expect(view.foldLine).toBe("Casey Lark moved Sat, Jan 2 · 12:30 PM to Tue, Jan 5 · 2:00 PM · nothing to do");
  });
  it("a one-time cancel: nothing after this", () => {
    const view = myHomeView(readMyHomeChange(JSON.stringify({ ...JSON.parse(card()), change: "cancelled", card: { ...JSON.parse(card()).card, next: null, oneTime: true, reason: null } }), "")!, AT);
    expect(view.strip.from.label).toBe("Cancelled");
    expect(view.strip.to).toMatchObject({ label: "One-time", kind: "none", text: "No cleanings after this" });
    expect(view.steps.at(-1)!.text).toBe("It was a one-time cleaning");
  });
  it("payment needs a look: Over to you, with the step a person has to do, and no fold until someone marks it done", () => {
    const view = myHomeView(readMyHomeChange(card({ payment: true }), "")!, AT);
    expect(view.state).toBe("you");
    expect(view.steps.at(-1)).toMatchObject({ kind: "you", text: "Payment needs a look (Cancelled tab)" });
    expect(view.foldLine).not.toContain("nothing to do");
  });
  it("older cards (no data) are read from their lines, so they get the same card", () => {
    const body = ["Customer skipped a cleaning in My Home", "Nora Fictional · (302) 555-0101", "Skipped: Saturday, January 2, 12:30 PM",
      "Service: Standard cleaning", "Team: Rita & Jo", "Reason: Away", "The regular schedule continues; next cleaning Saturday, January 9."].join("\n");
    const change = readMyHomeChange(JSON.stringify({ change: "skipped", customerName: "Nora Fictional" }), body)!;
    expect(change).toMatchObject({ kind: "skipped", customer: "Nora Fictional", phone: "(302) 555-0101", team: "Rita & Jo", reason: "Away" });
    expect(change.from.text).toBe("Saturday, January 2, 12:30 PM");
    expect(change.next).toEqual({ date: null, text: "Saturday, January 9" });
    const view = myHomeView(change, AT);
    expect(view.strip.from).toMatchObject({ kind: "text", text: "Saturday, January 2, 12:30 PM", tone: "off" });
    expect(view.state).toBe("done");
  });
  it("a card that isn't a change is left to the old layout", () => {
    expect(readMyHomeChange(JSON.stringify({}), "Something else")).toBeNull();
  });
});

describe("My Home: the customer only asked to move it (Over to you)", () => {
  const body = ["Customer portal reschedule request", "Jo Park · (302) 555-0102", "Booking: Deep cleaning · 2027-01-04 · 10:00",
    "Requested change: 2027-01-06 · Afternoon", "Address: 4 Sample Ave", "Note: Work trip", "Portal request: #12"].join("\n");
  it("booked-for against asked-for, nothing changed yet, and the fold line once someone marks it done", () => {
    const view = portalRequestView(body, JSON.stringify({ lateReschedule: false }), AT);
    expect(view.state).toBe("you");
    expect(view.title).toBe("Jo Park asked to move a cleaning");
    expect(view.strip.from).toMatchObject({ label: "Booked for", date: "2027-01-04", time: "10:00 AM", tone: "plain" });
    expect(view.strip.to).toMatchObject({ label: "Asked for", date: "2027-01-06", time: "Afternoon", tone: "ask" });
    expect(view.steps.map(step => step.kind)).toEqual(["done", "you"]);
    expect(view.steps[0]!.detail).toBe("“Work trip”");
    expect(view.chips.map(chip => chip.text)).toEqual(["Deep cleaning", "4 Sample Ave"]);
    expect(view.foldLine).toBe("Jo Park's cleaning moved to Wed, Jan 6 · Afternoon");
  });
  it("a late move says a fee may apply and that nothing was charged", () => {
    const view = portalRequestView(body, JSON.stringify({ lateReschedule: true }), AT);
    expect(view.steps.at(-1)!.text).toBe("Within 24 hours: a late fee may apply. Not charged.");
  });
});

describe("team strip (emergency swaps)", () => {
  it("the old team crossed out, the new one in green, with when they can come", () => {
    expect(teamStrip("Rita & Jo", "Dana's team", "can come at 1 PM")).toEqual({
      from: { label: "Was", kind: "team", text: "Rita & Jo", tone: "off" },
      to: { label: "Now", kind: "team", text: "Dana's team · can come at 1 PM", tone: "new" } });
  });
});

describe("the card itself", () => {
  it("renders the strip, chips, What happened and the pill words; the DONE stamp only when done and not quiet", async () => {
    const { ChangeStrip, ChangeChips } = await import("../client/src/baseboard/ChangeCard");
    const view = myHomeView(readMyHomeChange(card(), "")!, AT);
    const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
      React.createElement(ChangeStrip, { strip: view.strip }), React.createElement(ChangeChips, { chips: view.chips })));
    expect(html).toContain("bcc-tile is-off");
    expect(html).toContain("bcc-tile is-new");
    expect(html).toContain(">SAT<");
    expect(html).toContain(">Skipped<");
    expect(html).toContain("Reason: Traveling");
    expect(renderToStaticMarkup(React.createElement(ChangeStrip, { strip: { from: view.strip.from, to: null } }))).not.toContain("bcc-arrow");
  });
  it("the done card takes the strip, its own steps label and pill words, and a quiet mode with no second stamp", () => {
    const done = read("client/src/baseboard/DoneReceipt.tsx");
    expect(done).toContain("{closed && !quiet ? <Stamp");
    expect(done).toContain("useDoneMoment(momentKey, closedAt, closed && !quiet, steps.length)");
    expect(done).toMatch(/\{body\}\s*<div className="bdr-did">/);
    const change = read("client/src/baseboard/ChangeCard.tsx");
    expect(change).toContain('stepsLabel="What happened"');
    expect(change).toContain('"Handled automatically"');
  });
});

describe("wiring on the boards (the old Command Chat page keeps its cards)", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  it("My Home changes and requests use the change card, delivered by Maya, and stay open (never fold)", () => {
    expect(page).toContain("if (message.quickAction === MY_HOME_CHANGE || message.quickAction === MY_HOME_REQUEST) {");
    expect(page).toContain("<MyHomeChangeCard message={message} at={message.ts} agent={who} quiet={quiet} />");
    expect(page).toContain("<PortalRequestCard message={message} at={message.ts} agent={who} quiet={quiet} />");
    expect(page).toContain("return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={status} />, card, false, true);");
    expect(page).toContain("<CardFold cardKey={`card:${message.id}`} info={keepOpen ? null : byLeadFlow ? leadflowFold(byLeadFlow) : followDone ?");
    expect(page).not.toContain("{...(keepOpen ? { info: null } : {})}");
    expect(page).not.toContain("changeCardFold");
  });
  it("the same change cards start their threads", () => {
    expect(page).toContain("? <MyHomeChangeCard message={message} at={message.ts} agent={maya} />");
    expect(page).toContain(": <PortalRequestCard message={message} at={message.ts} agent={maya} />;");
    expect(page).toContain("|| ((message.quickAction === MY_HOME_CHANGE || message.quickAction === MY_HOME_REQUEST) && Boolean(changeCardStatus(message.quickAction, message.body, message.metadata)))");
  });
  it("Felix's change cards and emergencies fold only as they did before (no new fold)", () => {
    expect(page).toContain("<BoardLaunch27Card message={message} />);");
    expect(page).toContain("<EmergencyCaseCard messageId={message.id} />); }");
  });
  it("the Launch27 card keeps its buttons and its are-you-sure", () => {
    const system = read("client/src/baseboard/BoardSystemCards.tsx");
    for (const text of [">Keep LeadFlow as is</CardButton>", ">Move to {dayLabel(meta.to.date)}</CardButton>", ">Cancel LeadFlow visit</CardButton>", ">Got it</CardButton>",
      "<ClaimFoot claim={claim} confirm={confirm} actions="]) expect(system).toContain(text);
    expect(system).toContain("<ChangeCard momentKey={`card:${message.id}`}");
  });
  it("AI text and call changes show the strip on the done card and while waiting for an OK", () => {
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain("const receiptStrip = receipt && bookingView ? bookingChangeStrip(bookingView) : null;");
    expect(tasks).toContain("body={receiptStrip ? <ChangeStrip strip={receiptStrip} /> : undefined}");
    const change = read("client/src/baseboard/BoardBookingChange.tsx");
    expect(change).toContain("{strip ? <ChangeStrip strip={strip} /> : <>");
    // Edit / Deny / Approve are unchanged.
    expect(change).toContain("<CardButton disabled={busy !== null} onClick={onEdit}>Edit</CardButton>");
  });
});

describe("the launch27 strip and the emergency fold", () => {
  it("LeadFlow has → Launch27 now says, then Was → Moved to after the move", async () => {
    const { launch27Strip } = await import("../client/src/baseboard/BoardSystemCards");
    const meta = { kind: "moved", from: { date: "2027-01-02", time: "09:00" }, to: { date: "2027-01-03", time: "13:00" } };
    expect(launch27Strip(meta, null)).toMatchObject({ from: { label: "LeadFlow has", tone: "plain" }, to: { label: "Launch27 now says", tone: "ask", time: "1:00 PM" } });
    expect(launch27Strip(meta, "moved")).toMatchObject({ from: { label: "Was", tone: "off" }, to: { label: "Moved to", tone: "new" } });
    expect(launch27Strip({ kind: "cancelled", from: meta.from }, "cancelled")).toMatchObject({ from: { label: "Cancelled", tone: "off" }, to: null });
    expect(launch27Strip({ kind: "new_booking", to: meta.to }, null)).toMatchObject({ from: { label: "New booking", tone: "new" }, to: null });
  });
});

describe("nothing a customer or the office gets is changed", () => {
  it("the office text and the card's words stay; only data is added", () => {
    const server = read("server/customerPortalVisitChange.ts");
    expect(server).toContain("...(input.card ? { card: { ...input.card, phone: account.customerPhone || null } } : {})");
    expect(server).toContain("const OFFICE_SMS");
  });
});
