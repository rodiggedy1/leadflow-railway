// Launch27 changes by migrated customers (owner-approved 2026-12-15): the comparison rules, offline (no database, no network).
import { describe, expect, it } from "vitest";
import type { Launch27Booking } from "./launch27";
import type { MigratedLaunch27Registry } from "./launch27MigrationRegistry";
import {
  alreadyInLeadFlow, buildPicture, changeCardText, launch27Changes, leadflowVisitFor, timeLabel, watchedBookingOf,
  type Launch27Picture, type LeadflowVisit, type PictureVisit,
} from "./launch27ChangeWatch";

const TODAY = "2026-12-15";
const picture = (visits: Record<string, PictureVisit>, start = TODAY, end = "2026-12-28"): Launch27Picture => ({ v: 1, start, end, takenAt: 0, visits });
const v = (date: string, time: string | null, bookingId = 1, state: PictureVisit["state"] = "active"): PictureVisit => ({ date, time, state, bookingId });
const lf = (id: number, date: string, time: string | null, launch27BookingId: number | null = null): LeadflowVisit => ({ id, date, time, launch27BookingId });

describe("launch27Changes: only what changed in Launch27", () => {
  it("nothing changed → no changes", () => {
    const before = picture({ "100": v("2026-12-16", "08:30") });
    expect(launch27Changes(before, picture({ "100": v("2026-12-16", "08:30") }), TODAY)).toEqual([]);
  });

  it("the same Launch27 visit moved to another day (Marshall Moore: Dec 16 → Dec 15)", () => {
    const changes = launch27Changes(picture({ "100": v("2026-12-16", "08:30") }), picture({ "100": v("2026-12-15", "08:30") }), TODAY);
    expect(changes).toEqual([{ kind: "moved", bookingId: 1, launch27Key: "100", from: { date: "2026-12-16", time: "08:30" }, to: { date: "2026-12-15", time: "08:30" } }]);
  });

  it("a time change on the same day is a move; an unknown time is not", () => {
    expect(launch27Changes(picture({ "100": v("2026-12-16", "08:30") }), picture({ "100": v("2026-12-16", "11:00") }), TODAY)[0]).toMatchObject({ kind: "moved" });
    expect(launch27Changes(picture({ "100": v("2026-12-16", null) }), picture({ "100": v("2026-12-16", "11:00") }), TODAY)).toEqual([]);
  });

  it("a moved visit that got a new Launch27 ID is still one move", () => {
    const changes = launch27Changes(picture({ "100": v("2026-12-16", "08:30") }), picture({ "200": v("2026-12-18", "09:00") }), TODAY);
    expect(changes).toEqual([{ kind: "moved", bookingId: 1, launch27Key: "200", from: { date: "2026-12-16", time: "08:30" }, to: { date: "2026-12-18", time: "09:00" } }]);
  });

  it("cancelled in Launch27, or removed from Launch27 → cancelled", () => {
    expect(launch27Changes(picture({ "100": v("2026-12-16", "08:30") }), picture({ "100": v("2026-12-16", "08:30", 1, "cancelled") }), TODAY))
      .toEqual([{ kind: "cancelled", bookingId: 1, launch27Key: "100", at: { date: "2026-12-16", time: "08:30" } }]);
    expect(launch27Changes(picture({ "100": v("2026-12-16", "08:30") }), picture({}), TODAY))
      .toEqual([{ kind: "cancelled", bookingId: 1, launch27Key: "100", at: { date: "2026-12-16", time: "08:30" } }]);
  });

  it("a new Launch27 cleaning on a day already watched → added; reinstated → added", () => {
    expect(launch27Changes(picture({}), picture({ "300": v("2026-12-20", "10:00", 2) }), TODAY))
      .toEqual([{ kind: "added", bookingId: 2, launch27Key: "300", at: { date: "2026-12-20", time: "10:00" } }]);
    expect(launch27Changes(picture({ "300": v("2026-12-20", "10:00", 2, "cancelled") }), picture({ "300": v("2026-12-20", "10:00", 2) }), TODAY)[0]).toMatchObject({ kind: "added" });
  });

  it("a day that only just came into view is never 'added' (the window moved, Launch27 didn't change)", () => {
    const before = picture({}, "2026-12-14", "2026-12-27");
    expect(launch27Changes(before, picture({ "400": v("2026-12-28", "10:00") }), TODAY)).toEqual([]);
  });

  it("a forecast that became a real Launch27 booking on the same day is neither added nor cancelled", () => {
    const before = picture({ "f:1:2026-12-22": v("2026-12-22", "08:30") });
    expect(launch27Changes(before, picture({ "500": v("2026-12-22", "08:30") }), TODAY)).toEqual([]);
  });

  it("days that have passed and visits Launch27 marks done are ignored", () => {
    const before = picture({ "100": v("2026-12-14", "08:30"), "101": v("2026-12-16", "08:30") }, "2026-12-14", "2026-12-27");
    expect(launch27Changes(before, picture({ "101": v("2026-12-16", "08:30", 1, "done") }), TODAY)).toEqual([]);
  });

  it("changes are kept per customer (one customer's removal never pairs with another's new visit)", () => {
    const changes = launch27Changes(picture({ "100": v("2026-12-16", "08:30", 1) }), picture({ "200": v("2026-12-18", "09:00", 2) }), TODAY);
    expect(changes.map(change => [change.kind, change.bookingId]).sort()).toEqual([["added", 2], ["cancelled", 1]]);
  });
});

describe("alreadyInLeadFlow: a change made only in LeadFlow (or already copied) raises nothing", () => {
  const moved = { kind: "moved" as const, bookingId: 1, launch27Key: "100", from: { date: "2026-12-16", time: "08:30" }, to: { date: "2026-12-15", time: "08:30" } };
  it("moved: LeadFlow still on the old day → not shown; already on the new day → shown", () => {
    expect(alreadyInLeadFlow(moved, [lf(9, "2026-12-16", "08:30")])).toBe(false);
    expect(alreadyInLeadFlow(moved, [lf(9, "2026-12-15", "08:30")])).toBe(true);
    expect(alreadyInLeadFlow(moved, [lf(9, "2026-12-15", "13:00")])).toBe(false);
    expect(alreadyInLeadFlow(moved, [lf(9, "2026-12-15", "08:30"), lf(10, "2026-12-16", "08:30")])).toBe(false);
  });
  it("cancelled: LeadFlow has nothing that day → shown; added: LeadFlow has a visit that day → shown", () => {
    const cancelled = { kind: "cancelled" as const, bookingId: 1, launch27Key: "100", at: { date: "2026-12-16", time: "08:30" } };
    expect(alreadyInLeadFlow(cancelled, [])).toBe(true);
    expect(alreadyInLeadFlow(cancelled, [lf(9, "2026-12-16", "08:30")])).toBe(false);
    const added = { kind: "added" as const, bookingId: 1, launch27Key: "300", at: { date: "2026-12-20", time: "10:00" } };
    expect(alreadyInLeadFlow(added, [lf(9, "2026-12-20", "11:00")])).toBe(true);
    expect(alreadyInLeadFlow(added, [lf(9, "2026-12-21", "10:00")])).toBe(false);
  });
  it("leadflowVisitFor picks the LeadFlow visit on the old day (same Launch27 ID first, then same time)", () => {
    const visits = [lf(8, "2026-12-16", "13:00"), lf(9, "2026-12-16", "08:30"), lf(10, "2026-12-16", "15:00", 100)];
    expect(leadflowVisitFor(moved, visits)?.id).toBe(10);
    expect(leadflowVisitFor(moved, visits.slice(0, 2))?.id).toBe(9);
    expect(leadflowVisitFor({ kind: "added", bookingId: 1, launch27Key: "1", at: { date: "2026-12-16", time: null } }, visits)).toBeNull();
  });
});

describe("card wording", () => {
  it("says what changed in Launch27 and what LeadFlow still has", () => {
    const moved = { kind: "moved" as const, bookingId: 1, launch27Key: "100", from: { date: "2026-12-16", time: "08:30" }, to: { date: "2026-12-15", time: "08:30" } };
    expect(changeCardText(moved, "Marshall Moore", lf(9, "2026-12-16", "08:30")))
      .toBe("Marshall Moore moved a cleaning in Launch27: Wed, Dec 16 at 8:30 AM → Tue, Dec 15 at 8:30 AM. LeadFlow still has Wed, Dec 16 at 8:30 AM.");
    expect(changeCardText({ kind: "cancelled", bookingId: 1, launch27Key: "1", at: { date: "2026-12-16", time: null } }, "", null))
      .toBe("A migrated customer's cleaning on Wed, Dec 16 was cancelled or removed in Launch27. LeadFlow still has it.");
    expect(timeLabel("13:05")).toBe("1:05 PM");
    expect(timeLabel("00:00")).toBe("12:00 AM");
  });
});

describe("buildPicture: migrated customers only", () => {
  const registry: MigratedLaunch27Registry = {
    entries: [{ bookingId: 7, phoneKey: "3025550100", addressKey: "1mainst", serviceKey: "2bedrooms", recurrence: "weekly", anchorDate: "2026-12-01" }],
    bookingIds: new Set([7, 8]), handledLaunch27Ids: new Set(),
  } as never;
  const booking = (patch: Partial<Launch27Booking>): Launch27Booking => ({ id: 1, phone: "(302) 555-0100", address: "1 Main St", serviceNames: ["2 bedrooms"], frequency: "Weekly",
    serviceDate: "2026-12-16T13:30:00Z", bookingStatus: "assigned", completed: false, ...patch } as Launch27Booking);

  it("keeps migrated customers' visits (by Launch27 ID or by phone + address) and skips everyone else", () => {
    const entries = [
      { date: "2026-12-16", booking: booking({ id: 11 }) },                                        // same phone + address → booking 7
      { date: "2026-12-17", booking: booking({ id: 12, phone: "(302) 555-0199", address: "9 Other Rd" }) }, // not migrated
      { date: "2026-12-18", booking: booking({ id: 13, phone: "(302) 555-0199", address: "9 Other Rd" }) }, // migrated visit (bound to booking 8)
      { date: "2026-12-19", booking: booking({ id: undefined as never, serviceDate: "2026-12-19" }) },  // forecast without an ID
      { date: "2026-12-20", booking: booking({ id: 14, bookingStatus: "cancelled" }) },
      { date: "2027-01-30", booking: booking({ id: 15 }) },                                         // outside the window
    ];
    const out = buildPicture(entries, { start: TODAY, end: "2026-12-28" }, registry, new Map([[13, 8]]), 1);
    expect(out.visits).toEqual({
      "11": { date: "2026-12-16", time: "08:30", state: "active", bookingId: 7 },
      "13": { date: "2026-12-18", time: "08:30", state: "active", bookingId: 8 },
      "f:7:2026-12-19": { date: "2026-12-19", time: null, state: "active", bookingId: 7 },
      "14": { date: "2026-12-20", time: "08:30", state: "cancelled", bookingId: 7 },
    });
  });

  it("watchedBookingOf ignores a Launch27 ID bound to a booking that isn't migrated", () => {
    expect(watchedBookingOf(booking({ phone: "", address: "" }), "2026-12-16", registry, 99)).toBeNull();
    expect(watchedBookingOf(booking({}), "2026-12-16", registry, 99)).toBe(7);
  });
});

describe("the task made with a card (owner, 2026-12-15)", () => {
  const card = changeCardText({ kind: "moved", bookingId: 1, launch27Key: "100", from: { date: "2026-12-16", time: "08:30" }, to: { date: "2026-12-15", time: "08:30" } },
    "Marsha Mover (fictional)", lf(5, "2026-12-16", "08:30"));
  const cancelled = changeCardText({ kind: "cancelled", bookingId: 1, launch27Key: "100", at: { date: "2026-12-16", time: "08:30" } }, "Marsha Mover (fictional)", lf(5, "2026-12-16", "08:30"));
  const added = changeCardText({ kind: "added", bookingId: 1, launch27Key: "100", at: { date: "2026-12-16", time: "08:30" } }, "Marsha Mover (fictional)", null);
  const task = (sourceMessageId: string, status = "unclaimed") => ({ metadata: JSON.stringify({ taskId: 1, task: { title: "T", status, sourceMessageId, items: [{ title: "Do it", completedAt: null }] } }) });

  it("title and item say what changed and where to fix it", async () => {
    const { launch27ChangeTaskTitle, launch27ChangeTaskItem } = await import("./launch27ChangeWatch");
    expect(launch27ChangeTaskTitle("Marsha Mover (fictional)")).toBe("Changed in Launch27: Marsha Mover (fictional)");
    expect(launch27ChangeTaskTitle(" ")).toBe("Changed in Launch27: a migrated customer");
    expect(launch27ChangeTaskItem(card)).toBe("Marsha Mover (fictional) moved a cleaning in Launch27: Wed, Dec 16 at 8:30 AM → Tue, Dec 15 at 8:30 AM. LeadFlow still has Wed, Dec 16 at 8:30 AM. Use the Changed in Launch27 card in Command Chat to update LeadFlow.");
  });

  it("Instinct never sees it (its other open tasks still are)", async () => {
    const { openStaffTasksFromRows } = await import("./instinct/smsCustomerRecords");
    expect(openStaffTasksFromRows([task("launch27-change:41"), task("openphone-msg-1")])).toEqual([{ title: "T", status: "unclaimed", items: [{ title: "Do it", done: false }] }]);
  });

  it("the task screen never treats it as a customer's booking-change request (no booking buttons)", async () => {
    const { looksLikeBookingChange } = await import("../shared/bookingChangeClaims");
    const { launch27ChangeTaskTitle, launch27ChangeTaskItem } = await import("./launch27ChangeWatch");
    for (const text of [card, cancelled, added]) expect(looksLikeBookingChange(launch27ChangeTaskTitle("Marsha Mover (fictional)"), text, launch27ChangeTaskItem(text))).toBe(false);
  });

  it("the AI handling audit leaves it out", async () => {
    const { readAuditRows } = await import("./aiHandlingAudit");
    const meta = (sourceMessageId: string) => JSON.stringify({ taskId: 1, task: { title: "T", status: "unclaimed", sourceMessageId, sourceText: "Hi", receivedAt: Date.parse("2026-12-15T15:00:00Z"),
      customerPhone: "+13025557001", items: [{ title: "Do it" }], reply: { text: "x", status: "suppressed" } } });
    const db = { execute: async () => [[{ id: 2, createdAt: new Date("2026-12-15T15:00:00Z"), taskMeta: meta("launch27-change:41"), actionMeta: null },
      { id: 1, createdAt: new Date("2026-12-15T15:00:00Z"), taskMeta: meta("openphone-msg-1"), actionMeta: null }]] };
    const out = await readAuditRows(db as never, "2026-12-15", "2026-12-15");
    expect(out.rows.map(row => row.taskId)).toEqual([1]);
  });
});
