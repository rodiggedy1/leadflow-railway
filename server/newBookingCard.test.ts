// The new-booking card (owner, 2026-12-31: "new bookings look like this … i would rather use our new card … never close
// it"): every "🎉 New booking!" post shows as the change card, done, and it never folds, on the boards and in threads.
// Offline, invented data only (Casey Lark, Nora Fictional, Dana Reyes, 555 numbers). Display only: nothing here changes a
// booking or sends a text.
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { newBookingView, readNewBooking } from "../client/src/baseboard/changeCardModel";

vi.stubGlobal("React", React);
const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const AT = Date.UTC(2026, 11, 31, 11, 8, 0);

// A website booking as the booking notice now posts it.
const online = (over: Record<string, unknown> = {}, card: Record<string, unknown> = {}) => JSON.stringify({
  personName: "Casey Lark", amount: "$140.00", note: "Standard Cleaning · 2027-01-07 at 08:30", bookingId: 7,
  bookedByAgentId: null, bookedByAgentName: null,
  card: { date: "2027-01-07", time: "08:30", window: null, service: "Standard Cleaning", bedrooms: 2, bathrooms: 1,
    address: "12 Example St", recurrence: "biweekly", cashAppPaid: false, bookingNumber: "MIB-7", ...card }, ...over });
const body = "🎉 New booking! Casey Lark — $140.00 · Standard Cleaning · 2027-01-07 at 08:30";

describe("reading a new-booking post", () => {
  it("a website booking: name, price, service, day, time, rooms, address and how often", () => {
    expect(readNewBooking(online(), body)).toEqual({ customer: "Casey Lark", amount: "$140.00", service: "Standard Cleaning",
      date: "2027-01-07", time: "8:30 AM", whenText: null, bedrooms: 2, bathrooms: 1, address: "12 Example St",
      recurrence: "biweekly", cashAppPaid: false, how: "online", bookedBy: null });
  });
  it("an arrival window is shown as the window", () => {
    expect(readNewBooking(online({}, { window: "8 AM to 12 PM" }), body).time).toBe("8 AM to 12 PM");
  });
  it("a booking staff made in LeadFlow says who booked it", () => {
    const booking = readNewBooking(online({ bookedByAgentId: 4, bookedByAgentName: "Dana Reyes" }), body);
    expect(booking).toMatchObject({ how: "staff", bookedBy: "Dana Reyes" });
  });
  it("older posts (before this change) still get the card from their note", () => {
    const legacy = JSON.stringify({ personName: "Casey Lark", amount: "$140.00", note: "Standard Cleaning · 2027-01-07 at 8:30 AM to 10:30 AM", bookingId: 7 });
    expect(readNewBooking(legacy, body)).toMatchObject({ service: "Standard Cleaning", date: "2027-01-07", time: "8:30 AM to 10:30 AM",
      bedrooms: null, address: null, how: "online" });
    const raw = JSON.stringify({ personName: "Casey Lark", amount: "$140.00", note: "Standard Cleaning · 2027-01-07 at 08:30", bookingId: 7 });
    expect(readNewBooking(raw, body)).toMatchObject({ date: "2027-01-07", time: "8:30 AM" });
  });
  it("a My Home service booking", () => {
    const meta = JSON.stringify({ personName: "Nora Fictional", amount: "$95.00", note: "Handyman · 2027-01-09 10:00", publicRequestNumber: "PR-1", serviceId: "handyman" });
    expect(readNewBooking(meta, "🎉 New booking! Nora Fictional — $95.00 · Handyman · 2027-01-09 10:00")).toMatchObject({
      customer: "Nora Fictional", service: "Handyman", date: "2027-01-09", time: "10:00 AM", how: "my_home" });
  });
  it("an announced booking (sales chat or the header button) with no date", () => {
    const meta = JSON.stringify({ personName: "Casey Lark", amount: "$320", note: "Standard Cleaning" });
    expect(readNewBooking(meta, "🎉 New booking! Casey Lark — $320 · Standard Cleaning", "Jo Park")).toMatchObject({
      customer: "Casey Lark", amount: "$320", service: "Standard Cleaning", date: null, how: "posted", bookedBy: "Jo Park" });
    const header = JSON.stringify({ personName: "Casey Lark", amount: "$320", note: null, manualHeaderBooking: true, bookedByAgentMetricName: "Robin Vale" });
    expect(readNewBooking(header, "🎉 New booking! Casey Lark — $320", "🎉 New Booking").bookedBy).toBe("Robin Vale");
  });
  it("the post's own author name is never taken for a person", () => {
    expect(readNewBooking(JSON.stringify({ personName: "Casey Lark" }), "🎉 New booking! Casey Lark", "🎉 New Booking").bookedBy).toBeNull();
  });
  it("a post with no metadata is read from its words", () => {
    expect(readNewBooking(null, "🎉 New booking: Casey Lark · $210")).toMatchObject({ customer: "Casey Lark", amount: "$210" });
    expect(readNewBooking("not json", "")).toMatchObject({ customer: "A customer", amount: null });
  });
});

describe("what the card says", () => {
  it("a website booking: done, the new day in green, chips and What happened", () => {
    const view = newBookingView(readNewBooking(online(), body), AT);
    expect(view.state).toBe("done");
    expect(view.title).toBe("Casey Lark booked a cleaning");
    expect(view.sub).toBe("Booked online");
    expect(view.strip).toEqual({ from: { label: "New cleaning", date: "2027-01-07", time: "8:30 AM", kind: "date", tone: "new" }, to: null });
    expect(view.chips.map(chip => chip.text)).toEqual(["Standard Cleaning", "$140.00", "2 bed / 1 bath", "Every 2 weeks", "12 Example St"]);
    expect(view.steps.map(step => step.text)).toEqual(["Casey booked it online", "On the schedule for Thu, Jan 7", "Nothing charged until the cleaning is done"]);
    expect(view.steps.every(step => step.kind === "done")).toBe(true);
    expect(view.status).toContain("Casey just booked a cleaning for Thu, Jan 7 · 8:30 AM ($140.00) online.");
    expect(view.status).toContain("nothing for us to do");
  });
  it("Cash App paid today shows as paid", () => {
    const view = newBookingView(readNewBooking(online({}, { cashAppPaid: true }), body), AT);
    expect(view.chips.map(chip => chip.text)).toContain("$140.00 paid");
    expect(view.steps.at(-1)!.text).toBe("Cash App paid $140.00 today");
  });
  it("staff-made, My Home and announced bookings each say how they were booked", () => {
    expect(newBookingView(readNewBooking(online({ bookedByAgentName: "Dana Reyes" }), body), AT)).toMatchObject({ sub: "Booked by Dana Reyes" });
    expect(newBookingView(readNewBooking(online({ bookedByAgentName: "Dana Reyes" }), body), AT).steps[0].text).toBe("Dana booked it for Casey");
    const home = newBookingView(readNewBooking(JSON.stringify({ personName: "Nora Fictional", amount: "$95.00", note: "Handyman · 2027-01-09 10:00", publicRequestNumber: "PR-1" }), ""), AT);
    expect(home).toMatchObject({ title: "Nora Fictional booked a Handyman visit", sub: "Booked in My Home" });
    expect(home.steps.map(step => step.text)).toEqual(["Nora booked it in My Home", "Card on file, not charged today"]);
    const posted = newBookingView(readNewBooking(JSON.stringify({ personName: "Casey Lark", amount: "$320", note: "Standard Cleaning" }), "", "Jo Park"), AT);
    expect(posted).toMatchObject({ title: "Casey Lark booked a cleaning", sub: "Booked by Jo Park" });
    expect(posted.strip.from).toMatchObject({ kind: "text", text: "Date not on this post" });
    expect(posted.steps.map(step => step.text)).toEqual(["Jo booked Casey"]);
  });
  it("renders the date tile and chips in the change-card look", async () => {
    const { ChangeStrip, ChangeChips } = await import("../client/src/baseboard/ChangeCard");
    const view = newBookingView(readNewBooking(online(), body), AT);
    const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
      React.createElement(ChangeStrip, { strip: view.strip }), React.createElement(ChangeChips, { chips: view.chips })));
    expect(html).toContain("bcc-tile is-new");
    expect(html).toContain(">THU<");
    expect(html).toContain(">New cleaning<");
    expect(html).not.toContain("bcc-arrow");
    expect(html).toContain("Every 2 weeks");
  });
});

describe("wiring: on the boards and in threads, never folds", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  const cards = read("client/src/baseboard/BoardChangeCards.tsx");
  it("Maya delivers new bookings as the new card, kept open", () => {
    expect(cards).toContain('export const NEW_BOOKING = "announce_booking";');
    expect(page).toContain("if (message.quickAction === NEW_BOOKING) {");
    expect(page).toContain("<NewBookingCard message={message} at={message.ts} agent={who} />, false, true);");
    // keepOpen (the last true) is what stops the fold: the fold gets no info for these cards.
    expect(page).toContain("<CardFold cardKey={`card:${message.id}`} info={keepOpen ? null :");
  });
  it("comes before the old alert path, so new bookings never show as the plain line", () => {
    expect(page.indexOf("if (message.quickAction === NEW_BOOKING) {")).toBeLessThan(page.indexOf("const intro = system ? systemIntro(message) : null;"));
  });
  it("the same card starts its thread", () => {
    expect(page).toContain("if (boardLook && message.quickAction === NEW_BOOKING) return <NewBookingCard");
    expect(page).toContain('["payment_recovery", "launch27_change", "lockout_case", "emergency_case", NEW_BOOKING, CLAUDE_CUSTOMER_TASK_ACTION]');
  });
  it("the card is done (no Claim / Mark done) and links to the booking", () => {
    const fn = cards.slice(cards.indexOf("export function NewBookingCard"), cards.indexOf("/** The customer moved"));
    expect(fn).not.toContain("ClaimFoot");
    expect(fn).toContain('<CardLink href="/admin/bookings">Open booking</CardLink>');
  });
  it("the celebration pop-up, the old Command Chat page and the booking texts are untouched", () => {
    expect(read("client/src/components/CommandChat.tsx")).toContain('msg.quickAction === "announce_booking"');
    const notice = read("server/bookingCompletionNotifications.ts");
    expect(notice).toContain('"You\'re booked! 🎉 Your Maids in Black cleaning is confirmed."');
    expect(notice).toContain("? `🎉 New booking! ${name} — Cash App paid ${amount} today · ${celebrationNote}`");
    expect(notice).toContain(": `🎉 New booking! ${name} — ${amount} · ${celebrationNote}`,");
  });
});
