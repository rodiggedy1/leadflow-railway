/** Booking-change confirmations show as Instinct, not "LeadFlow AI" (owner, 2026-12-23). Offline, invented data. */
import { describe, expect, it } from "vitest";
import { showLeadFlowAiAsInstinct } from "./instinct/customerSmsAttribution";

describe("confirmation texts show as Instinct", () => {
  it("an old confirmation saved as LeadFlow AI is shown as Instinct; nothing else changes", () => {
    const history = [
      { role: "assistant", content: "Hi Dee, your cleaning on Wednesday has been cancelled.", ts: 2, senderName: "LeadFlow AI" },
      { role: "assistant", content: "On my way", ts: 3, senderName: "Jo Staff" },
      { role: "user", content: "LeadFlow AI is a funny name", ts: 4 },
      { role: "note", content: "x", ts: 5, senderName: "LeadFlow AI" },
    ];
    const shown = JSON.parse(showLeadFlowAiAsInstinct(JSON.stringify(history)));
    expect(shown.map((turn: { senderName?: string }) => turn.senderName)).toEqual(["Instinct", "Jo Staff", undefined, "LeadFlow AI"]);
    expect(shown[0].content).toBe(history[0].content);
  });
  it("histories without it, or unreadable ones, come back exactly as they were", () => {
    const plain = JSON.stringify([{ role: "assistant", content: "Hi", senderName: "Instinct" }]);
    expect(showLeadFlowAiAsInstinct(plain)).toBe(plain);
    expect(showLeadFlowAiAsInstinct('not json "LeadFlow AI"')).toBe('not json "LeadFlow AI"');
  });
  it("new confirmations are saved as Instinct", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./instinct/bookingAutopilot.ts", import.meta.url), "utf8");
    expect(source).toContain('senderName: deps.senderName ?? INSTINCT_NAME');
    expect(source).toContain('const INSTINCT_NAME = "Instinct"');
  });
});
