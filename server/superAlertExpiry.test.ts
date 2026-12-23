/**
 * Super Alerts (owner-approved 2026-12-23): only alerts from the last 24 hours pop up, so old ones stop coming back.
 * Nothing in the database is changed or deleted. A failed "Reply in thread" already shows an error and keeps the button.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { chatSuperAlerts } from "../drizzle/schema";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");

describe("Super Alerts shown", () => {
  const router = read("server/opsChatRouter.ts");
  const pending = router.slice(router.indexOf("getPendingSuperAlerts:"), router.indexOf("acknowledgeSuperAlert:"));
  it("only the last 24 hours, still only the caller's unanswered ones", () => {
    expect(router).toContain("export const SUPER_ALERT_SHOW_MS = 24 * 60 * 60 * 1000;");
    expect(pending).toContain("const since = new Date(Date.now() - SUPER_ALERT_SHOW_MS);");
    expect(pending).toContain("gte(chatSuperAlerts.createdAt, since)");
    expect(pending).toContain("eq(chatSuperAlerts.targetAgentName, callerName)");
    expect(pending).toContain("isNull(chatSuperAlerts.repliedAt)");
  });
  it("is read-only: no update or delete when listing", () => {
    expect(pending).not.toMatch(/\.update\(|\.delete\(|DELETE|UPDATE/);
  });
  it("createdAt is a date column, so the comparison is with a Date", () => {
    const column = getTableConfig(chatSuperAlerts).columns.find((entry) => entry.name === "createdAt");
    expect(column?.columnType).toBe("MySqlTimestamp");
  });
  it("a failed Reply in thread shows an error and the overlay stays (unchanged)", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain('onError: () => showNotice("Super Alert could not be acknowledged. Please try again."),');
  });
});
