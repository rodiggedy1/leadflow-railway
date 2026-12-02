// Owner-approved 2026-12-01 (#10): the booking change runs whatever happened to Instinct's reply (sent, failed, unknown or
// held back). The text handler starts it once Instinct has finished with the text, never only after an accepted reply.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the booking change starts whatever happened to the reply", () => {
  const source = readFileSync("server/instinct/claudeCustomerSmsApplication.ts", "utf8");
  it("starts after the attempt (in a finally), for that text, and no longer waits for an accepted reply", () => {
    expect(source).toContain("try { result = await service(input); return result; }");
    expect(source).toMatch(/finally \{[\s\S]*runBookingAutopilotInBackground\(\{ sessionId: input\.sessionId, providerMessageId: input\.providerMessageId \}\)/);
    expect(source).not.toContain("if (accepted)");
    expect(source.match(/runBookingAutopilotInBackground/g)).toHaveLength(1);
  });
  it("never starts while staff are handling the customer (owner, 2026-12-02)", () => {
    expect(source).toMatch(/finally \{\s*\/\/[\s\S]*?if \(result\?\.outcome !== "paused"\) \{\s*try \{ \(await import\("\.\/bookingAutopilot"\)\)\.runBookingAutopilotInBackground/);
  });
  it("never throws into the text handler if the booking change can't start", () => {
    expect(source).toContain('catch (error) { console.error("[BookingAutopilot] not started:"');
  });
});
