// Owner, 2026-12-26: a waiting lead no longer rings again every minute ("you can turn this off").
// The first ring when a new lead comes in, the panel's alert, the tab title and desktop pop-ups are unchanged.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const runtime = readFileSync(new URL("../client/src/baseboard/BoardLeadsRuntime.tsx", import.meta.url), "utf8");

describe("new-lead ring: once, no repeat", () => {
  it("no timer rings again while a lead waits", () => {
    expect(runtime).not.toMatch(/setInterval\(\s*\(\)\s*=>\s*\{\s*ringOnce\(/);
    expect(runtime).not.toContain("ringOnce(0, ringingCount)");
  });
  it("the one ring for a fresh lead is still there, with its desktop pop-up", () => {
    expect(runtime).toContain("if (result.fresh.length && ringOnce(result.fresh.length, result.ringing.length)) {");
    expect(runtime).toContain("if (!muted()) playChime();");
    expect(runtime).toContain('notifyDesktop({ title: "New lead"');
  });
  it("the waiting tab title still follows waiting leads", () => {
    expect(runtime).toContain("const ringingCount = ringingLeads.length;");
    expect(runtime).toContain("if (!ringingCount) { strip(); return; }");
  });
});
