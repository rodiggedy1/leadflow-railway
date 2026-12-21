// Baseboard Home (owner, 2026-12-17): the prototype's daily briefing, sample content only.
// These checks keep it display-only and make sure the old operations dashboard stays reachable.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MEETING_ROOM, MEETING_TEAM, askTheTeam, callClock, meetingLabel, openingLines } from "../client/src/baseboard/morningMeeting";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const app = read("client/src/App.tsx");
const page = read("client/src/pages/BaseboardHome.tsx");
const data = read("client/src/baseboard/homeBriefing.ts");
const shell = read("client/src/baseboard/shellModel.ts");

describe("Baseboard Home", () => {
  it("has its own address and the Baseboard menu's Home link points to it", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(app).toContain('const BaseboardHome = SidebarHomePage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarHomePage = preloadableLazy(() => import("@/pages/BaseboardHome"));');
    expect(app).toContain('<Route path={"/admin/home"} component={BaseboardHome} />');
    expect(shell).toContain('export const HOME_HREF = "/admin/home";');
    expect(shell).toContain('{ key: "home", label: "Home", href: HOME_HREF, glyph: "⌂" }');
  });

  it("the Baseboard logo at the top of the sidebar also opens Home", () => {
    const bbShell = read("client/src/baseboard/BbShell.tsx");
    expect(bbShell).toContain('<a className="bb-brand-home" href={HOME_HREF} aria-label="Baseboard home">');
  });

  it("leaves the old operations dashboard where it was", () => {
    expect(app).toContain('<Route path={"/admin/dashboard"} component={AdminOperationsDashboardExactLiveRoute} />');
  });

  it("sample content stays sample (no server calls in it); the page's only server calls are the morning update's", () => {
    expect(data).not.toMatch(/trpc|fetch\(/);
    expect(page.match(/trpc\.[\w.]+/g)).toEqual(["trpc.useUtils", "trpc.morningUpdate.today.useQuery", "trpc.morningUpdate.refresh.useMutation"]);
    expect(page).not.toMatch(/fetch\(/);
  });

  it("keeps the prototype's five AI team updates and four people", () => {
    expect(data.match(/\{ key: "(maya|bloom|mabel|felix|sprig)", dept:/g)?.length).toBe(5);
    expect(data.match(/\{ key: "(bronwen|dana|marco|priya)", role:/g)?.length).toBe(4);
  });

  it("plays updates with the browser's own voice, like the prototype (no audio files, no outside service)", () => {
    expect(page).toContain("new SpeechSynthesisUtterance(text)");
    expect(page).toContain("utterance.rate = 0.96;");
    expect(page).toContain("window.speechSynthesis?.cancel()");
  });
});

describe("Morning meeting (owner, 2026-12-18)", () => {
  const meeting = read("client/src/baseboard/MorningMeeting.tsx");
  const model = read("client/src/baseboard/morningMeeting.ts");
  const metrics = read("client/src/pages/Metrics.tsx");

  it("Home's Morning meeting button opens the meeting screen, not Command chat", () => {
    expect(page).toContain('<button type="button" className="bb-homecall" onClick={openMeeting}>♧ Morning meeting</button>');
    expect(page).toContain("<MorningMeeting session={meeting} onChange={setMeeting} onEnd={endMeeting}");
    expect(page).not.toContain("onClick={() => go(COMMAND_CHAT_HREF)}>♧ Morning meeting");
  });

  it("the Metrics page no longer has a Morning meeting button", () => {
    expect(metrics).not.toContain("Morning meeting");
  });

  it("shows the prototype's three AI employees from #same-day-operations", () => {
    expect(MEETING_ROOM).toBe("same-day-operations");
    expect(MEETING_TEAM).toEqual([
      { key: "maya", name: "Maya", role: "Customer success" },
      { key: "felix", name: "Felix", role: "Operations" },
      { key: "mabel", name: "Mabel", role: "Invoicing" },
    ]);
  });

  it("starts with the prototype's two opening lines", () => {
    expect(openingLines()).toEqual([
      { who: "You", text: "Hey team, how are things going today?" },
      { who: "Maya", text: "I’ve reviewed the latest activity in this board. We have a few updates ready for your review." },
    ]);
  });

  it("Ask the team adds your line and the prototype's sample reply; blank text adds nothing", () => {
    const start = openingLines();
    expect(askTheTeam(start, "   ")).toBe(start);
    const next = askTheTeam(start, "  Who is running late?  ");
    expect(next.slice(2)).toEqual([
      { who: "You", text: "Who is running late?" },
      { who: "Maya", text: "I can bring that into our room discussion for follow-up." },
    ]);
    expect(start).toHaveLength(2);
  });

  it("shows the call clock and the date label like the prototype", () => {
    expect(callClock(0, 5_000)).toBe("0:05");
    expect(callClock(0, 125_000)).toBe("2:05");
    expect(callClock(10_000, 0)).toBe("0:00");
    expect(meetingLabel(new Date(2026, 11, 17, 9).getTime())).toBe("Thursday, December 17, 2026 · #same-day-operations");
  });

  it("has every prototype control: Go to thread, Minimize, End, Mic, Captions, Ask the team, Return to call", () => {
    for (const label of ["Go to thread", "Minimize", "End", "Mic off", "Mic on", "Captions ", "Captions are off.", "Ask the team…", "Return to call", "Standing by", "Board call"]) {
      expect(meeting, label).toContain(label);
    }
  });

  it("is a simulated call: no microphone, no recording, no server calls, nothing saved", () => {
    for (const source of [meeting, model]) {
      expect(source).not.toMatch(/getUserMedia|MediaRecorder|trpc|fetch\(|useMutation|useQuery|localStorage|WebSocket/);
    }
  });
});
