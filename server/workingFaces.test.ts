// Owner-approved 2026-12-23: board header photos while an agent works, as in the "agents talking" demo: one hop when they
// start, an outline in their colour, and a label above saying what they're doing ("Texting Dana"). Display only.
// Offline, invented names only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentColor, workingLabel } from "../client/src/baseboard/workingFaces";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

describe("working photos in the board header", () => {
  it("says what the agent is doing, only while they are working on this board", () => {
    expect(workingLabel("Maya", ["Maya"], { Maya: "texting Dana" })).toBe("Texting Dana");
    expect(workingLabel("Grant", ["Grant"], { Grant: "checking the schedule" })).toBe("Checking the schedule");
    // Working, but no tool said what yet.
    expect(workingLabel("Maya", ["Maya"], {})).toBe("Working on it");
    // Not working, or only a person typing: no outline, no label.
    expect(workingLabel("Maya", [], {})).toBeNull();
    expect(workingLabel("Maya", ["Grant"], { Grant: "checking the schedule" })).toBeNull();
    expect(workingLabel("", ["Maya"], {})).toBeNull();
  });

  it("uses each agent's colour from the demo", () => {
    expect(agentColor("Maya")).toBe("#c2557a");
    expect(agentColor("Grant")).toBe("#3d6fb5");
    expect(agentColor("Felix")).toBe("#d98a2b");
    expect(agentColor("Elena")).toBe("#3f7a57");
    expect(agentColor("Marcus")).toBe("#7a5cc2");
    expect(agentColor("Theo")).toBe("#315a49");
  });

  it("is wired to the board's own typing signal and header photos", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const working = workingLabel(member.name, commandTypers.agents, commandTypers.doing);");
    expect(page).toContain('className={`ccc-live-presence-agent bb-ai-face${working ? " is-working" : ""}`}');
    expect(page).toContain('{working && <span className="bb-face-doing" role="status">{working}</span>}');
    // Clicking the photo still tags the agent, as before.
    expect(page).toContain("aria-label={`Ask ${member.name}`} onClick={() => setAiMentionRequest({ name: member.name, at: Date.now() })}");
  });

  it("hops once (not on a loop), outlines in their colour, and stays still for reduced motion", () => {
    const working = read("client/src/baseboard/working-faces.css");
    // Its own file, loaded by the board page, so the board stylesheet keeps no animations (baseboardBoardPolish.test.ts).
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain('import "@/baseboard/working-faces.css";');
    expect(working).toContain(".is-working .ccc-live-presence-trigger { border-color: var(--bb-agent-c, #315a49); box-shadow: 0 0 0 2px var(--bb-agent-c, #315a49); animation: bb-face-hop .6s");
    expect(working).not.toMatch(/infinite/);
    expect(working).toContain("@keyframes bb-face-hop");
    expect(working).toContain(".bb-face-doing { position: absolute;");
    expect(working).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
