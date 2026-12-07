import { describe, expect, it } from "vitest";
import { unansweredCustomerText } from "./staffNoReply";

const customer = (content: string, ts: number, id = `IN-${ts}`) => ({ role: "user", content, ts, opMsgId: id, receivingPhoneNumberId: "PN-1" });

describe("unansweredCustomerText", () => {
  it("returns the customer's latest text when nothing was sent after it", () => {
    const history = [customer("Hi", 1), { role: "assistant", content: "Hello", ts: 2 }, customer("Please add $50.", 3, "IN-x")];
    expect(unansweredCustomerText(JSON.stringify(history))).toEqual({ id: "IN-x", text: "Please add $50.", ts: 3, receivingPhoneNumberId: "PN-1" });
  });
  it("is null once anything was sent to the customer after their text (staff, Instinct, automatic)", () => {
    for (const role of ["assistant", "agent", "office", "system_outbound"])
      expect(unansweredCustomerText([customer("Please add $50.", 3), { role, content: "Done", ts: 4 }])).toBeNull();
  });
  it("ignores notes and system lines when deciding what is latest", () => {
    expect(unansweredCustomerText([customer("Thanks", 3, "IN-a"), { role: "note", content: "called", ts: 5 }, { role: "system", content: "x", ts: 6 }])?.id).toBe("IN-a");
  });
  it("is null for unusable history or a text without one message ID or time", () => {
    expect(unansweredCustomerText("not json")).toBeNull();
    expect(unansweredCustomerText([])).toBeNull();
    expect(unansweredCustomerText([{ role: "user", content: "Hi", ts: 3 }])).toBeNull();
    expect(unansweredCustomerText([{ role: "user", content: "Hi", opMsgId: "IN-1" }])).toBeNull();
    expect(unansweredCustomerText([{ role: "user", content: "  ", ts: 3, opMsgId: "IN-1" }])).toBeNull();
  });
});
