// Baseboard Calls page (owner, 2026-12-17): route, sidebar link, read only, paging. Offline, no data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";
import { transcriptLines } from "../client/src/baseboard/callTranscript";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const PAGE = read("client/src/pages/BaseboardCalls.tsx");
const CSS = read("client/src/baseboard/baseboard.css");

describe("Baseboard Calls — page", () => {
  it("has its own route; the old All Calls page keeps its route", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardCalls = SidebarCallsPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarCallsPage = preloadableLazy(() => import("@/pages/BaseboardCalls"));');
    expect(APP).toContain('<Route path={"/admin/calls-board"} component={BaseboardCalls} />');
    expect(APP).toContain('<Route path={"/admin/calls"} component={AllCalls} />');
  });

  it("the sidebar's Calls link opens the new page", () => {
    expect(BB_NAV_ITEMS.find((item) => item.key === "calls")?.href).toBe("/admin/calls-board");
  });

  it("only reads: no mutations, so it never calls anyone, sends a text or changes a record", () => {
    expect(PAGE).not.toContain("useMutation");
    expect(PAGE).not.toMatch(/\.mutate(Async)?\(/);
    const queries = [...PAGE.matchAll(/trpc\.([\w.]+)\.useQuery\(/g)].map((m) => m[1]).sort();
    expect(queries).toEqual(["agents.me", "voice.getCallTranscript", "voice.listCalls", "voice.stats"]);
  });

  it("loads 50 calls at a time from the server and counts every call", () => {
    expect(PAGE).toContain("utils.voice.listCalls.fetch({ limit: CALLS_PAGE_SIZE, offset: calls.length, omitTranscripts: true })");
    expect(PAGE).toContain("Showing {calls.length.toLocaleString()} of {total.toLocaleString()} calls");
    expect(PAGE).toContain("Calls could not be loaded.");
    // Each call shows once even when the first page refreshes after older pages were loaded.
    expect(PAGE).toContain(".filter((call) => (seen.has(call.id) ? false : (seen.add(call.id), true)))");
  });

  it("keeps the page's styles inside the Baseboard root", () => {
    const rules = CSS.split("\n").filter((line) => line.includes(".bb-calls"));
    expect(rules.length).toBeGreaterThan(20);
    for (const line of rules) expect(line.trim(), line).toMatch(/^\.bb-root \.bb-calls/);
  });

  it("splits a transcript into speaker and words without changing any text", () => {
    expect(transcriptLines("AI: Hello, this is Madison.\nUser: Hi, I need a quote\nfor Friday.\n\nAI: Sure.")).toEqual([
      { who: "AI", text: "Hello, this is Madison." },
      { who: "User", text: "Hi, I need a quote for Friday." },
      { who: "AI", text: "Sure." },
    ]);
    expect(transcriptLines("no speaker here")).toEqual([{ who: "", text: "no speaker here" }]);
  });
});
