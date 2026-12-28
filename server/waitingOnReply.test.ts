// Waiting on reply (owner-approved 2026-12-25): the list's rules. Invented people and 555 numbers only.
import { describe, expect, it } from "vitest";
import {
  LOOK_BACK_MS, WAIT_AFTER_MS, askedByLabel, inWindowMs, lineLabel, morningLine, parseDismissed, waitingQuestion, waitingRows, type SessionInput,
} from "./leads/waitingOnReply";
import { easternToMs } from "./leads/leadFollowUpRules";

const HOUR = 3_600_000;
const at = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const history = (...turns: Array<Record<string, unknown>>) => JSON.stringify(turns);
const session = (over: Partial<SessionInput> & { messageHistory: unknown }): SessionInput => ({
  id: 1, leadPhone: "+15555550101", leadName: "Nova Test", leadSource: "cs-inbound", smsOptOut: 0, updatedAt: new Date(at(20, 12)), ...over,
});

describe("hours that count (9 AM–8 PM Eastern)", () => {
  it("counts only the window", () => {
    expect(inWindowMs(at(20, 10), at(20, 14))).toBe(4 * HOUR);
    expect(inWindowMs(at(20, 18), at(21, 11))).toBe(4 * HOUR); // 6–8 PM, then 9–11 AM
    expect(inWindowMs(at(20, 21), at(21, 8))).toBe(0); // overnight
    expect(inWindowMs(at(20, 9), at(22, 9))).toBe(22 * HOUR);
  });
});

describe("which question we're waiting on", () => {
  it("our last text asks something and the customer hasn't answered", () => {
    const h = history(
      { role: "user", content: "Is someone coming today?", ts: at(20, 9) },
      { role: "assistant", content: "We can be there 1-3 PM or 3-5 PM. Which works?", ts: at(20, 9, 5), senderName: "Instinct" },
    );
    expect(waitingQuestion([h])).toEqual({ question: "We can be there 1-3 PM or 3-5 PM. Which works?", askedBy: "Instinct", askedAtMs: at(20, 9, 5) });
  });
  it("nothing when the customer answered, or our last text asks nothing", () => {
    expect(waitingQuestion([history(
      { role: "assistant", content: "Which works?", ts: at(20, 9) }, { role: "user", content: "3-5 please", ts: at(20, 10) },
    )])).toBeNull();
    expect(waitingQuestion([history({ role: "assistant", content: "See you at 3!", ts: at(20, 9) })])).toBeNull();
  });
  it("a staff member's name, and the old AI name, show who asked", () => {
    expect(waitingQuestion([history({ role: "assistant", content: "Gate code?", ts: at(20, 9), senderName: "Lena Staff" })])?.askedBy).toBe("Lena Staff");
    expect(askedByLabel("LeadFlow AI", "assistant")).toBe("Instinct");
    expect(askedByLabel(undefined, "admin")).toBe("Team");
  });
  it("internal notes and Thumbtack's automatic notice don't count as texts", () => {
    const h = history(
      { role: "assistant", content: "What size is the home?", ts: at(20, 9) },
      { role: "user", content: "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.", ts: at(20, 9, 1) },
      { role: "note", content: "Called, no answer", ts: at(20, 9, 2) },
    );
    expect(waitingQuestion([h])?.question).toBe("What size is the home?");
  });
  it("a text saved in two places is read once (lead copy + customer line copy)", () => {
    const a = history({ role: "assistant", content: "Does Friday work?", ts: at(20, 9), opMsgId: "m1", senderName: "Instinct" });
    const b = history({ role: "assistant", content: "Does Friday work?", ts: at(20, 9), opMsgId: "m1" });
    expect(waitingQuestion([b, a])?.askedBy).toBe("Instinct");
  });
  it("nothing after the customer opted out", () => {
    expect(waitingQuestion([history(
      { role: "user", content: "STOP", ts: at(20, 9) }, { role: "assistant", content: "Are you sure?", ts: at(20, 9, 1) },
    )])).toBeNull();
  });
});

describe("the list", () => {
  const asked = history({ role: "assistant", content: "Which time works?", ts: at(20, 9), senderName: "Instinct" });
  it("owner's rules (2026-12-25): 1 in-window hour, last 7 days", () => {
    expect(WAIT_AFTER_MS).toBe(HOUR);
    expect(LOOK_BACK_MS).toBe(7 * 24 * HOUR);
  });
  it("listed after 1 in-window hour, not before", () => {
    expect(waitingRows([session({ messageHistory: asked })], {}, at(20, 9, 59))).toEqual([]);
    const rows = waitingRows([session({ messageHistory: asked })], {}, at(20, 10));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phoneKey: "5555550101", leadName: "Nova Test", line: "Customer line", askedBy: "Instinct", waitedInWindowMs: WAIT_AFTER_MS });
  });
  it("the owner's example: a booking-time question with a list of arrival windows", () => {
    const text = "No need to apologize, Nova! Saturday, January 16 it is. Which afternoon arrival time works best?\n\n12:30–2:30 PM\n2:30–4:30 PM\n4:30–6:30 PM";
    const h = history({ role: "user", content: "Sorry for the late reply, Saturday works", ts: at(20, 13) }, { role: "assistant", content: text, ts: at(20, 13, 1), senderName: "Instinct" });
    expect(waitingRows([session({ messageHistory: h })], {}, at(20, 14))).toEqual([]);
    expect(waitingRows([session({ messageHistory: h })], {}, at(20, 14, 2))).toMatchObject([{ question: text, askedBy: "Instinct" }]);
  });
  it("most recent first (owner, 2026-12-25); opted-out phones and dismissed questions are left out", () => {
    const older = session({ id: 2, leadPhone: "+15555550102", leadName: "Rosa Prueba", leadSource: "thumbtack",
      messageHistory: history({ role: "assistant", content: "How many bathrooms?", ts: at(19, 10) }) });
    const optedOut = session({ id: 3, leadPhone: "+15555550103", smsOptOut: 1, messageHistory: asked });
    const rows = waitingRows([session({ messageHistory: asked }), older, optedOut], {}, at(21, 12));
    expect(rows.map(row => row.leadName)).toEqual(["Nova Test", "Rosa Prueba"]);
    expect(rows[1].line).toBe("Thumbtack");
    expect(waitingRows([session({ messageHistory: asked })], { "5555550101": at(20, 9) }, at(21, 12))).toEqual([]);
  });
  it("a dismissed phone comes back when we ask a new question", () => {
    const again = history({ role: "assistant", content: "Which time works?", ts: at(20, 9) }, { role: "user", content: "3", ts: at(20, 10) },
      { role: "assistant", content: "Want us to bring a ladder?", ts: at(20, 11) });
    expect(waitingRows([session({ messageHistory: again })], { "5555550101": at(20, 9) }, at(21, 12))).toHaveLength(1);
  });
  it("the lead line names the row over the customer-service copy", () => {
    const lead = session({ id: 4, leadSource: "widget", leadName: null, messageHistory: asked });
    const cs = session({ id: 5, leadSource: "cs-inbound", messageHistory: asked, updatedAt: new Date(at(20, 13)) });
    const [row] = waitingRows([lead, cs], {}, at(21, 12));
    expect(row).toMatchObject({ line: "Website", sessionId: 5, leadName: "Nova Test" });
  });
});

describe("labels", () => {
  it("line tags", () => {
    expect(lineLabel("cs-inbound")).toBe("Customer line");
    expect(lineLabel("thumbtack-sms")).toBe("Thumbtack");
    expect(lineLabel("bark")).toBe("Bark");
    expect(lineLabel("form")).toBe("Website");
  });
  it("Maya's 9 AM line", () => {
    const row = (waitedMs: number) => ({ waitedMs }) as never;
    expect(morningLine([])).toBeNull();
    expect(morningLine([row(5 * HOUR), row(5 * HOUR), row(2.5 * 24 * HOUR)])).toBe("3 customers haven't answered us. Oldest: 2 days.");
    expect(morningLine([row(5 * HOUR)])).toBe("1 customer hasn't answered us. Oldest: 5 hours.");
  });
  it("saved dismissals tolerate bad values", () => {
    expect(parseDismissed("not json")).toEqual({});
    expect(parseDismissed(JSON.stringify({ a: 5, b: "x" }))).toEqual({ a: 5 });
  });
});
