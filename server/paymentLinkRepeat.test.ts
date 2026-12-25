/** No second card link in a day (owner, 2026-12-23). Offline, invented data. */
import { describe, expect, it } from "vitest";
import { lastCardLinkSent, PAYMENT_LINK_REPEAT_WINDOW_MS } from "./maya/paymentLinkRepeat";

const NOW = Date.parse("2026-12-22T20:55:00Z");
const since = NOW - PAYMENT_LINK_REPEAT_WINDOW_MS;
const link = "Please add a card here: https://example.invalid/add-payment/bp1_invented";

describe("lastCardLinkSent", () => {
  it("finds the newest card link we sent in the last 24 hours, from staff, Instinct or an agent", () => {
    const history = JSON.stringify([
      { role: "assistant", content: link, ts: NOW - 8 * 60_000, senderName: "Jo Staff" },
      { role: "assistant", content: link, ts: NOW - 7 * 60_000, senderName: "Elena" },
      { role: "user", content: "My bank cleared it", ts: NOW - 60_000 },
    ]);
    expect(lastCardLinkSent([history], since)).toEqual({ at: NOW - 7 * 60_000, by: "Elena" });
  });
  it("ignores links older than a day, the customer's own texts, other texts and unreadable histories", () => {
    const history = [
      { role: "assistant", content: link, ts: NOW - PAYMENT_LINK_REPEAT_WINDOW_MS - 60_000, senderName: "Jo Staff" },
      { role: "user", content: `is this right? ${link}`, ts: NOW - 60_000 },
      { role: "assistant", content: "See you tomorrow at 8:30!", ts: NOW - 60_000 },
    ];
    expect(lastCardLinkSent([JSON.stringify(history), "not json", null], since)).toBeNull();
  });
  it("a link with no sender name is from LeadFlow", () => {
    expect(lastCardLinkSent([[{ role: "assistant", content: link, ts: NOW - 60_000 }]], since)).toEqual({ at: NOW - 60_000, by: "LeadFlow" });
  });
});
