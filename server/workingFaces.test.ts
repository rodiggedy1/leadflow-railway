// Owner-approved 2026-12-23: board header photos while an agent works, as in the "agents talking" demo: one hop when they
// start, an outline in their colour, and a label above saying what they're doing ("Texting Dana"). Display only.
// Offline, invented names only.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAgentTyping, startAgentWorking, typersFor, typingStore } from "./chatTyping";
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
    // On a call, "On a call · 0:23" takes the label's place (owner-approved 2026-12-30, ./liveCallCard.test.ts).
    expect(page).toContain('const working = onCall ? "on a call" : workingLabel(member.name, commandTypers.agents, commandTypers.doing);');
    expect(page).toContain('className={`ccc-live-presence-agent bb-ai-face${working ? " is-working" : ""}${onCall ? " is-on-call" : ""}`}');
    expect(page).toContain('{onCall ? <span className="bb-face-doing is-on-call" role="status"><LiveCallFaceLabel call={onCall} /></span> : working && <span className="bb-face-doing" role="status">{working}</span>}');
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

// Owner, 2026-12-23: "i tried it didn't see anything on the photos". Most agent work happens in a thread or on a card, which
// the header never saw; now any work on a board lights up that board's header photo.
describe("work in a thread or on a card shows on the board's header photo", () => {
  afterEach(() => { typingStore.clear(); vi.useRealTimers(); });

  it("a reply in a thread: typing in the thread, and working on the board (header only)", () => {
    const stop = startAgentTyping("thread:42", "Maya", "command");
    stop.doing?.("texting Dana");
    expect(typersFor("thread:42", "me")).toEqual({ typers: ["Maya"], agents: ["Maya"], doing: { Maya: "texting Dana" } });
    // The board's main chat: Maya in `agents` for the header photo, but no "Maya is typing" under its box.
    expect(typersFor("command", "me")).toEqual({ typers: [], agents: ["Maya"], doing: { Maya: "texting Dana" } });
    expect(typersFor("sales", "me")).toEqual({ typers: [], agents: [] });
    stop();
    expect(typersFor("command", "me")).toEqual({ typers: [], agents: [] });
  });

  it("working a card on their own: typing in the card's thread with what they're doing, the header photo, nothing in the board's chat (owner, 2026-12-29)", () => {
    const stop = startAgentTyping("thread:77", "Grant", "sales");
    expect(typersFor("thread:77", "me")).toEqual({ typers: ["Grant"], agents: ["Grant"] });
    stop.doing?.("checking the schedule");
    expect(typersFor("thread:77", "me")).toEqual({ typers: ["Grant"], agents: ["Grant"], doing: { Grant: "checking the schedule" } });
    expect(typersFor("sales", "me")).toEqual({ typers: [], agents: ["Grant"], doing: { Grant: "checking the schedule" } });
    stop();
    expect(typersFor("thread:77", "me")).toEqual({ typers: [], agents: [] });
    expect(typersFor("sales", "me")).toEqual({ typers: [], agents: [] });
  });

  it("the header-only signal: only the board's header photo, no typing line", () => {
    const stop = startAgentWorking("sales", "Grant");
    stop.doing?.("checking the schedule");
    expect(typersFor("sales", "me")).toEqual({ typers: [], agents: ["Grant"], doing: { Grant: "checking the schedule" } });
    expect(typersFor("command", "me")).toEqual({ typers: [], agents: [] });
    stop();
    expect(typersFor("sales", "me")).toEqual({ typers: [], agents: [] });
  });

  it("an answer in the board's main chat is unchanged (shown once)", () => {
    const stop = startAgentTyping("command", "Maya", "command");
    expect(typersFor("command", "me")).toEqual({ typers: ["Maya"], agents: ["Maya"] });
    stop();
  });

  it("goes away by itself if something stops early", () => {
    vi.useFakeTimers();
    startAgentWorking("command", "Maya");
    vi.setSystemTime(Date.now() + 7_000);
    expect(typersFor("command", "me", Date.now() + 7_000)).toEqual({ typers: [], agents: [] });
  });

  it("is wired for chat replies, hand-offs and cards", () => {
    expect(read("server/maya/chat.ts")).toContain("deps.typing?.(agentTypingKey(message, teammate.channel), teammate.name, teammate.channel)");
    const follow = read("server/maya/followThrough.ts");
    expect(follow).toContain("deps.typing?.(agentTypingKey(ask, ask.channel ?? COMMAND), teammate.name, teammate.channel)");
    // On a card too: the line shows in the card's thread (its first message), with the header photo as before.
    expect(follow).toContain("deps.typing(agentTypingKey({ threadParentId: root.id }, teammate.channel), teammate.name, teammate.channel)");
    expect(follow).toContain("deps.working?.(teammate.channel, teammate.name)");
    expect(follow).toContain("} finally { working?.(); }");
    expect(read("server/maya/live.ts")).toContain("working: startAgentWorking,");
  });
});

// Owner, 2026-12-23: "still doesn't work". The 8 other boards draw their own header photos (.bb-roomface), which had
// no working look; they now get the same one, from the same signal.
describe("the other boards' header photos light up too", () => {
  it("board photos use the working signal, colour and label", () => {
    const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
    expect(layout).toContain('import { agentColor, workingLabel } from "./workingFaces";');
    expect(layout).toContain("const doing = workingLabel(member.name, props.working?.agents ?? [], props.working?.doing);");
    expect(layout).toContain('className={`bb-roomface${doing ? " is-working" : ""}`}');
    expect(layout).toContain('{doing && <span className="bb-face-doing" role="status">{doing}</span>}');
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("working={commandTypers}");
  });
  it("board photos get the outline and one hop, and no motion when reduced", () => {
    const css = read("client/src/baseboard/working-faces.css");
    expect(css).toMatch(/\.bb-roomface\.is-working \{[^}]*border-color: var\(--bb-agent-c[^}]*animation: bb-face-hop \.6s/);
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*\.bb-roomface\.is-working,/);
  });
});
