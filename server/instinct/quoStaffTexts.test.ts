import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import * as ts from "typescript";
import * as quoStaffTexts from "./quoStaffTexts";

const { isQuoStaffText, noteOwnText, noteOwnTextId, OWN_TEXT_MEMORY_MS, pauseForQuoStaffText, RESTART_GRACE_MS, simulateServerStartForTests } = quoStaffTexts;

// Owner, 2026-12-08: a staff text typed in the Quo app pauses Instinct for 3 hours; LeadFlow's own texts never do.
const PHONE = "+12025550123";
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const later = (ms = 1000) => iso(Date.now() + ms);
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  simulateServerStartForTests(Date.now() - 60 * MIN); // a server that has been running for an hour
  fetchMock = vi.fn(() => { throw Error("OFFLINE_ONLY"); });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { expect(fetchMock).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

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
  it("differences in spaces or line breaks in Quo's copy of LeadFlow's text don't make it a staff text", () => {
    noteOwnText(PHONE, "Thanks Tina!\n\nYour first-cleaning quote is $320.\r\nExtras:\nNo add-ons selected ");
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Thanks Tina!\nYour first-cleaning quote is $320.\nExtras:  No add-ons selected", createdAt: later() })).toBe(false);
  });
  it("the same wording to a different customer is still a staff text", () => {
    noteOwnText(PHONE, "See you tomorrow!");
    expect(isQuoStaffText("+12025550999", { id: "MSG-3", direction: "outgoing", text: "See you tomorrow!", createdAt: later() })).toBe(true);
  });
  it("ignores incoming texts and empty or undated texts", () => {
    expect(isQuoStaffText(PHONE, { direction: "incoming", text: "Hi", createdAt: later() })).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "  ", createdAt: later() })).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "No time" })).toBe(false);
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

describe("delayed Quo notices and server restarts never turn LeadFlow's own text into a staff text", () => {
  it("a late notice within 2 hours is still recognized as LeadFlow's own text", () => {
    const sentAt = Date.now();
    noteOwnText(PHONE, "Reminder: your cleaning is tomorrow at 10 AM.", sentAt);
    noteOwnTextId("MSG-late-1", sentAt);
    for (const delay of [1 * MIN, 30 * MIN, 119 * MIN]) {
      expect(isQuoStaffText(PHONE, { id: "MSG-late-1", direction: "outgoing", text: "Reminder: your cleaning is tomorrow at 10 AM.", createdAt: iso(sentAt) }, sentAt + delay)).toBe(false);
      expect(isQuoStaffText(PHONE, { id: "MSG-other-id", direction: "outgoing", text: "Reminder: your cleaning is tomorrow at 10 AM.", createdAt: iso(sentAt) }, sentAt + delay)).toBe(false);
    }
  });
  it("a notice more than 2 hours late is ignored (it can no longer be checked, so it never pauses)", () => {
    const sentAt = Date.now();
    noteOwnText(PHONE, "Your cleaner is on the way!", sentAt);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Your cleaner is on the way!", createdAt: iso(sentAt) }, sentAt + OWN_TEXT_MEMORY_MS + MIN)).toBe(false);
    // The same applies to a real staff text reported that late (the known limitation: no pause for it).
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Staff text reported very late", createdAt: iso(sentAt) }, sentAt + OWN_TEXT_MEMORY_MS + MIN)).toBe(false);
  });
  it("a restart forgets what was sent before it: those texts never pause, whenever their notice arrives", () => {
    const sentAt = Date.now() - 2 * MIN;
    noteOwnText(PHONE, "Thanks Tina! Here's your price.", sentAt);
    simulateServerStartForTests(Date.now()); // the server restarts; its memory is empty
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Thanks Tina! Here's your price.", createdAt: iso(sentAt) })).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Thanks Tina! Here's your price.", createdAt: iso(sentAt) }, Date.now() + 10 * MIN)).toBe(false);
  });
  it("during a deploy the old server may still send for a few minutes: texts in the first 5 minutes after a start never pause", () => {
    const startedAt = Date.now();
    simulateServerStartForTests(startedAt);
    // Sent by the OLD server after the new one started (the new server never saw it).
    const oldServerText = { direction: "outgoing", text: "You're booked! 🎉 Your cleaning is reserved for Friday.", createdAt: iso(startedAt + 90_000) };
    expect(isQuoStaffText(PHONE, oldServerText, startedAt + 2 * MIN)).toBe(false);
    // After the grace period, a text this server didn't send is a staff text again.
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Staff text", createdAt: iso(startedAt + RESTART_GRACE_MS + 1000) }, startedAt + RESTART_GRACE_MS + 2000)).toBe(true);
  });
});

// The real sendSms (compiled from server/openphone.ts with the real Quo gate; only the network is faked, nothing is sent)
// notes each text; the Quo notices that follow are LeadFlow's own and never pause Instinct.
describe("the real sendSms path", () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  function compile(file: string, dependencies: Record<string, unknown>, fetchBoundary: unknown) {
    const exports: Record<string, any> = {};
    const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const dependency = (name: string) => {
      if (Object.prototype.hasOwnProperty.call(dependencies, name)) return dependencies[name];
      throw new Error(`Unexpected dependency: ${name}`);
    };
    new Function("require", "exports", "fetch", code)(dependency, exports, fetchBoundary);
    return exports;
  }
  it("Instinct's reply, a booking confirmation and a reminder sent through sendSms never pause, by ID or by wording, even late or after Quo reformats spacing", async () => {
    let seq = 0;
    const sent: Array<{ id: string; to: string; content: string }> = [];
    const quo = vi.fn(async (_url: string, init: any) => {
      const body = JSON.parse(init.body); const id = `MSG-sent-${++seq}`;
      sent.push({ id, to: body.to[0], content: body.content });
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: { id } }), text: async () => "" };
    });
    const env = { ENV: { openPhoneApiKey: "offline-no-provider-key", openPhoneNumberId: "offline-line" } };
    const openphone = compile("openphone.ts", {
      "./_core/env": env, "./routers": { normalizePhone: (phone: string) => phone },
      "./quoGate": compile("quoGate.ts", {}, quo), "./instinct/quoStaffTexts": quoStaffTexts,
    }, quo);
    const texts = ["Thanks Tina! Here's your price:\n\nYour first-cleaning quote is $320.", "You're booked! 🎉 Your cleaning is reserved for Wednesday at 10:00 AM.",
      "Reminder: your Maids in Black cleaning is tomorrow at 10:00 AM."];
    for (const content of texts) expect((await openphone.sendSms({ to: PHONE, content, fromNumberId: "PN-cs" })).success).toBe(true);
    expect(sent.map(s => s.content)).toEqual(texts);
    const record = vi.fn(async () => {});
    for (const s of sent) {
      const createdAt = new Date().toISOString();
      // message.received (outgoing) right away, the provider list sync with Quo's own ID, and Quo's reformatted copy.
      expect(await pauseForQuoStaffText(PHONE, { id: s.id, direction: "outgoing", text: s.content, createdAt }, "OpenPhone", { record })).toBe(false);
      expect(await pauseForQuoStaffText(PHONE, { direction: "outgoing", body: s.content.replace(/\n+/g, " "), createdAt }, null, { record })).toBe(false);
      expect(isQuoStaffText(PHONE, { id: s.id, direction: "outgoing", text: s.content, createdAt }, Date.now() + 90 * MIN)).toBe(false);
    }
    expect(record).not.toHaveBeenCalled();
    // A text staff typed in the Quo app to the same customer still pauses.
    expect(await pauseForQuoStaffText(PHONE, { id: "MSG-quo-app", direction: "outgoing", text: "Hi Tina, just to confirm the 1st floor only?", createdAt: new Date().toISOString() },
      "Rizalina Dunay", { record })).toBe(true);
    expect(record).toHaveBeenCalledTimes(1);
  });
});
