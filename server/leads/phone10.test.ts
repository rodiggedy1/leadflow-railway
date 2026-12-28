import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { phone10Of } from "./phone10";

// Database cost (owner, 2026-12-28): conversation lookups by phone use the indexed leadPhone10 column.
const root = new URL("../../", import.meta.url).pathname;
function serverFiles(dir = join(root, "server")): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : serverFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("phone lookups use the phone index (owner, 2026-12-28: database cost)", () => {
  it("phone10Of gives the same value as the column: the last 10 digits, or all of them when there are fewer", () => {
    expect(phone10Of("+1 (302) 555-0142")).toBe("3025550142");
    expect(phone10Of("13025550142")).toBe("3025550142");
    expect(phone10Of("3025550142")).toBe("3025550142");
    expect(phone10Of("555-0142")).toBe("5550142");
    expect(phone10Of("no-phone-tt-12")).toBe("12");
    expect(phone10Of("")).toBe("");
  });

  it("no conversation lookup writes out the phone expression any more (the index is only used through the column)", () => {
    // claudeThumbtackFirstResponseStore.ts is kept byte-for-byte by the Instinct first-response scope test, so its one
    // lookup per new Thumbtack lead stays as it was.
    const kept = ["/leads/phone10.ts", "/instinct/claudeThumbtackFirstResponseStore.ts"];
    const offenders = serverFiles().filter((file) => !kept.some((end) => file.endsWith(end)) && readFileSync(file, "utf8").includes("RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10)"));
    expect(offenders.map((file) => file.slice(root.length))).toEqual([]);
  });

  it("every read of conversations by a list of stored phone forms also names leadPhone10 for the same forms", () => {
    const missing: string[] = [];
    for (const file of serverFiles()) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (!line.includes("leadPhone IN (")) return;
        const query = lines.slice(Math.max(0, index - 3), index + 1).join("\n");
        if (!query.includes("conversation_sessions") || /UPDATE conversation_sessions/.test(query)) return;
        // The lead history panel reads "this conversation OR this phone": the index cannot serve an OR, and naming the
        // column there makes the database work it out for every row (measured slower), so that one stays as it was.
        if (file.endsWith("/leads/leadHistory.ts") && query.includes("sessionId !== null ? sql`id = ${sessionId}`")) return;
        if (!line.includes("AND ${samePhone10(")) missing.push(`${file.slice(root.length)}:${index + 1}`);
      });
    }
    expect(missing).toEqual([]);
  });
});
