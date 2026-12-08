import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isQuoStaffText, noteOwnText, noteOwnTextId, OWN_TEXT_MEMORY_MS, pauseForQuoStaffText } from "./quoStaffTexts";

// Owner, 2026-12-08: a staff text typed in the Quo app pauses Instinct for 3 hours; LeadFlow's own texts never do.
const PHONE = "+12025550123";
const later = (ms = 1000) => new Date(Date.now() + ms).toISOString();
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(() => { throw Error("OFFLINE_ONLY"); })); });
afterEach(() => { expect(globalThis.fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("Quo-app staff texts", () => {
  it("an outgoing text LeadFlow didn't send is a staff text and pauses Instinct (with the staff member's name)", async () => {
    const record = vi.fn(async () => {});
    const msg = { id: "MSG-staff-1", direction: "outgoing", text: "Hi Tina, this is Rizalina from Maids in Black.", createdAt: later() };
    expect(await pauseForQuoStaffText(PHONE, msg, "Rizalina Dunay", { record })).toBe(true);
    expect(record).toHaveBeenCalledWith({ phone: PHONE, source: "quo", byName: "Rizalina Dunay", at: Date.parse(msg.createdAt) });
  });
  it("LeadFlow's own texts (Instinct, confirmations, reminders) never pause, matched by message ID or by recipient and wording", async () => {
    const record = vi.fn(async () => {});
    noteOwnText("(202) 555-0123", "You're booked! 🎉 Your cleaning is reserved.");
    expect(await pauseForQuoStaffText(PHONE, { id: "MSG-x", direction: "outgoing", text: "You're booked! 🎉 Your cleaning is reserved.", createdAt: later() }, null, { record })).toBe(false);
    noteOwnTextId("MSG-own-2");
    expect(await pauseForQuoStaffText(PHONE, { id: "MSG-own-2", direction: "outgoing", text: "Some other wording", createdAt: later() }, null, { record })).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });
  it("the same wording to a different customer is still a staff text", () => {
    noteOwnText(PHONE, "See you tomorrow!");
    expect(isQuoStaffText("+12025550999", { id: "MSG-3", direction: "outgoing", text: "See you tomorrow!", createdAt: later() })).toBe(true);
  });
  it("ignores incoming texts, empty texts and texts from before this server started (a restart never pauses by mistake)", () => {
    expect(isQuoStaffText(PHONE, { direction: "incoming", text: "Hi", createdAt: later() })).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "  ", createdAt: later() })).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Old staff text", createdAt: new Date(Date.now() - 60_000).toISOString() })).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "No time" })).toBe(false);
  });
  it("remembers LeadFlow's own texts for 30 minutes", () => {
    const now = Date.now();
    noteOwnText(PHONE, "Reminder: your cleaning is tomorrow.", now);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Reminder: your cleaning is tomorrow.", createdAt: later() }, now + 1000)).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Reminder: your cleaning is tomorrow.", createdAt: later() }, now + OWN_TEXT_MEMORY_MS + 1000)).toBe(true);
  });
  it("an unnamed Quo sender is recorded without a name; a failure is logged and never throws", async () => {
    const record = vi.fn(async () => {});
    expect(await pauseForQuoStaffText(PHONE, { id: "MSG-4", direction: "outgoing", text: "Checking on this now", createdAt: later() }, "OpenPhone", { record })).toBe(true);
    expect(record.mock.calls[0][0]).toMatchObject({ byName: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await pauseForQuoStaffText(PHONE, { id: "MSG-5", direction: "outgoing", text: "Another staff text", createdAt: later() }, null,
      { record: async () => { throw new Error("db down"); } })).toBe(false);
    expect(error).toHaveBeenCalled();
  });
});
