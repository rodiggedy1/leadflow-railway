// Baseboard Calls — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of Command chat's AI call cards disappears from the new Calls page, or if the
// page's call data drifts from Command chat's (same server calls, same inputs).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardCalls.tsx");
const CMD = read("client/src/pages/CommandChatExactLive.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const CALLS_SECTION = PARITY.slice(PARITY.indexOf("## Calls ("), PARITY.includes("## Emails (") ? PARITY.indexOf("## Emails (") : undefined);

/** Each "Kept" row of the Calls section of PARITY.md and the code that proves it is still on the page. */
const CHECKLIST: Array<[string, string[]]> = [
  ["Caller name and phone number", ["call.callerName?.trim() || \"Incoming caller\"", "formatPhoneDisplay(call.callerPhone)"]],
  ["Call outcome", ["outcomeLabel(call.outcome)"]],
  ["Call type (Booking request, Quote request, Cancellation, Callback, Voicemail, Call summary)", ["callCueLabel(call.summary || call.endedReason)", "{cue}"]],
  ["Call length, date and time", ["formatCallDuration(call.durationSeconds)", "dateLabel(ts)", "formatTime(ts)"]],
  ["Play the call recording", ["proxyRecordingUrl(call.recordingUrl)", "<audio controls"]],
  ["Recording available / No recording stored", ["Recording available", "No recording stored"]],
  ["Call summary", ["call.summary?.trim() || call.endedReason?.trim() || null", "{detailText ? <p>{detailText}</p> : null}"]],
  ["Transcript, loaded only when opened", ["trpc.voice.getCallTranscript.useQuery({ vapiCallId: call.vapiCallId ?? \"\" }", "enabled: open && Boolean(call.hasTranscript && call.vapiCallId)", "View transcript", "Loading transcript…"]],
  ["New calls appear within 30 seconds", ["refetchInterval: 30_000"]],
];

describe("Baseboard Calls — no lost functions (PARITY.md)", () => {
  it("every Kept function in the checklist is still on the page", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const snippet of evidence) expect(PAGE, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same Kept functions", () => {
    const rows = [...CALLS_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
    expect(CALLS_SECTION).toMatch(/\| Not yet \|/);
  });

  it("reads the calls the same way Command chat's call cards do", () => {
    // Command chat: the call list without transcripts, and the transcript on demand from the same call.
    expect(CMD).toContain("trpc.voice.listCalls.useQuery(\n    { limit: 50, offset: 0, omitTranscripts: true },");
    expect(PAGE).toContain("{ limit: CALLS_PAGE_SIZE, offset: 0, omitTranscripts: true },");
    expect(PAGE).toContain("export const CALLS_PAGE_SIZE = 50;");
    expect(CMD).toContain("const transcriptQuery = trpc.voice.getCallTranscript.useQuery({ vapiCallId: handoff.vapiCallId ?? \"\" }, {");
    // The helpers are Command chat's own, not copies.
    expect(PAGE).toContain('import { callCueLabel, dateLabel, formatCallDuration, formatPhoneDisplay, formatTime, outcomeLabel } from "@/pages/CommandChatExactLive";');
    for (const name of ["export function callCueLabel", "export function outcomeLabel", "export function formatCallDuration", "export function formatTime", "export function dateLabel"]) {
      expect(CMD, name).toContain(name);
    }
  });
});
