// Owner-approved 2026-12-23 ("1. 2 3 4" + "after reading a completed card it collapses to one of the single line green
// versions that could be opened up"): action lines under agent messages, the exact words sent in a quote, a green wrap-up
// line, "Grant is checking the schedule…" while they work, and finished cards folding into one green line.
// Offline, invented data only. Display only: nothing here changes what an agent does or sends.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import { startAgentTyping, typersFor, typingStore } from "./chatTyping";
import { showDoing } from "./maya/chat";
import { doingLabel } from "./maya/doingLabels";
import { SENT_TEXT_MAX, sentText } from "./maya/sentText";
import { TypingLine, typingLabelDoing } from "../client/src/components/CommandChatSlackExtras";
import { actionLines, chatWrapUp, savedActions } from "../client/src/baseboard/agentActionLinesModel";
import { MAYA_INSTRUCTIONS, splitDoneTitle, teammateInstructions } from "./maya/chat";
import { AgentActionLines } from "../client/src/baseboard/AgentActionLines";
import {
  FOLD_AFTER_SEEN_MS, foldChoice, foldHeadline, foldSmall, foldable, foldStep, isScrolling, noteScroll, resetFoldChoices, saveFoldChoice, SCROLL_GLIDE_MS, tookWords,
} from "../client/src/baseboard/cardFoldModel";
import { CardFold, WrapUpLine } from "../client/src/baseboard/CardFold";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MIN = 60_000;

// A small in-memory stand-in for the browser's localStorage.
const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("React", React); // the shared board pieces use the page's React
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  });
  resetFoldChoices();
});
afterEach(() => { typingStore.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("idea 4: typing says what they're doing", () => {
  it("each tool has a short fixed label; texts and calls name the person by first name only", () => {
    expect(doingLabel("schedule_for_day", {})).toBe("checking the schedule");
    expect(doingLabel("text_customer", { customerName: "Dana Whitfield", phone: "5550100", text: "Hi" })).toBe("texting Dana");
    expect(doingLabel("text_customer", { phone: "5550100", text: "Hi" })).toBe("texting the customer");
    expect(doingLabel("ask_teammate", { teammate: "Grant", question: "?" })).toBe("asking Grant");
    expect(doingLabel("finish_card", {})).toBe("wrapping up");
    expect(doingLabel("no_such_tool", {})).toBeNull();
  });

  it("the words the AI chose for the text never reach the label (only the tool and a name)", () => {
    const label = doingLabel("text_customer", { customerName: "Dana", text: "Your code is 4417 and the key is under the mat" });
    expect(label).toBe("texting Dana");
    expect(doingLabel("text_team", { team: "A very long team name that keeps going and going" })!.length).toBeLessThanOrEqual(40);
  });

  it("the label rides on the typing signal, in memory only; without one the signal looks exactly as before", () => {
    const typing = startAgentTyping("thread:7", "Grant Ellis");
    expect(typersFor("thread:7", "staff-1")).toEqual({ typers: ["Grant Ellis"], agents: ["Grant Ellis"] });
    typing.doing?.("checking the schedule");
    expect(typersFor("thread:7", "staff-1")).toEqual({ typers: ["Grant Ellis"], agents: ["Grant Ellis"], doing: { "Grant Ellis": "checking the schedule" } });
    typing.doing?.(null);
    expect(typersFor("thread:7", "staff-1").doing).toBeUndefined();
    typing();
    typing.doing?.("too late");
    expect(typersFor("thread:7", "staff-1")).toEqual({ typers: [], agents: [] });
  });

  it("showDoing passes each tool call's label to the typing signal and ignores tools without one", () => {
    const seen: Array<string | null> = [];
    const typing = Object.assign(() => undefined, { doing: (label: string | null) => { seen.push(label); } });
    const onTool = showDoing(typing);
    onTool("upcoming_visits", {});
    onTool("unknown_tool", {});
    onTool("call_person", { personName: "Sam Ortiz" });
    expect(seen).toEqual([doingLabel("upcoming_visits", {}), "calling Sam"]);
    expect(seen[0]).toBeTruthy();
  });

  it("the screen says it only when one agent is typing; otherwise the usual words", () => {
    expect(typingLabelDoing(["Grant Ellis"], { "Grant Ellis": "checking the schedule" })).toBe("Grant is checking the schedule…");
    expect(typingLabelDoing(["Grant Ellis"], {})).toBe("Grant is typing…");
    expect(typingLabelDoing(["Grant Ellis", "Jordan Lee"], { "Grant Ellis": "checking the schedule" })).toBe("Grant and Jordan are typing…");
    const html = renderToStaticMarkup(React.createElement(TypingLine, { typers: ["Grant Ellis"], agents: ["Grant Ellis"], doing: { "Grant Ellis": "texting Dana" } }));
    expect(html).toContain("<em>Grant is texting Dana</em>");
  });

  it("a label can never stop or change an agent's work (the hook is wrapped and only shows words)", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toMatch(/try \{ input\.onTool\?\.\(call\.name, raw\); \} catch \{/);
    expect(chat).toContain("onTool: showDoing(stopTyping)");
  });
});

describe("idea 3: the exact words sent", () => {
  it("the full text is kept on the action record; a very long email is cut with …", () => {
    expect(sentText("Hi Dana, you're all set for Thursday at 12:30.")).toBe("Hi Dana, you're all set for Thursday at 12:30.");
    const long = "x".repeat(SENT_TEXT_MAX + 50);
    expect(sentText(long)).toHaveLength(SENT_TEXT_MAX);
    expect(sentText(long).endsWith("…")).toBe(true);
  });

  it("the summaries the agents and the done receipt already read are unchanged (still cut at 160)", () => {
    const tools = read("server/maya/tools.ts");
    expect(tools).toContain('`Texted ${text(input.customerName) || phone}: "${body.slice(0, 160)}"`, body);');
    const followTools = read("server/maya/followThroughTools.ts");
    expect(followTools).toMatch(/sent \? \{ sent: sentText\(sent\) \} : \{\}/);
  });
});

describe("idea 1: one line per thing they did, under their message", () => {
  const meta = (actions: unknown[]) => JSON.stringify({ mayaActions: actions });

  it("texts show their line and the exact words; the full text beats the 160-character summary", () => {
    const full = `Hi Dana, ${"we moved Thursday to 12:30 and Riley's team will be there. ".repeat(4)}Thanks!`;
    const lines = actionLines(meta([{ tool: "text_customer", ok: true, summary: `Texted Dana Whitfield: "${full.slice(0, 160)}"`, sent: full }]));
    expect(lines).toEqual([{ text: "Texted Dana Whitfield", failed: false, detail: null, quote: full }]);
  });

  it("an older record without the full text still shows the start the summary kept", () => {
    const lines = actionLines(meta([{ tool: "text_team", ok: true, summary: 'Texted Team Riley: "Running 10 min late?"' }]));
    expect(lines[0]).toMatchObject({ text: "Texted Team Riley", quote: "Running 10 min late?" });
  });

  it("something that didn't work is shown as such, never hidden", () => {
    const lines = actionLines(meta([{ tool: "text_customer", ok: false, summary: "That isn't a US phone number." }]));
    expect(lines).toEqual([{ text: "Didn't work: That isn't a US phone number.", failed: true, detail: null, quote: null }]);
  });

  it("bookkeeping steps are left out, repeats are dropped, and bad metadata shows nothing", () => {
    const lines = actionLines(meta([
      { tool: "claim_task", ok: true, summary: "Claimed" },
      { tool: "set_reminder", ok: true, summary: 'Reminder: "Call Dana back"' },
      { tool: "set_reminder", ok: true, summary: 'Reminder: "Call Dana back"' },
      { tool: "finish_card", ok: true, summary: "Handled" },
    ]));
    expect(lines.map(line => line.text)).toEqual(["Set a reminder"]);
    expect(actionLines("not json")).toEqual([]);
    expect(actionLines(null)).toEqual([]);
    expect(savedActions(JSON.stringify({ mayaActions: [null, 3, { tool: "x" }] }))).toEqual([]);
  });

  it("renders grey check lines and a quote box; nothing at all for a message without actions", () => {
    const html = renderToStaticMarkup(React.createElement(AgentActionLines, {
      metadata: meta([{ tool: "text_customer", ok: true, summary: 'Texted Dana: "See you at 12:30"', sent: "See you at 12:30" },
        { tool: "add_note", ok: false, summary: "Booking not found" }]),
    }));
    expect(html).toContain("bb-act-lines");
    expect(html).toContain("See you at 12:30");
    expect(html).toContain("is-failed");
    // A sent text shows as the words in a quote, captioned with who it went to, with no grey check line of its own.
    expect(html).toMatch(/<blockquote class="bb-act-quote">See you at 12:30<small>Texted Dana<\/small><\/blockquote>/);
    expect(html.match(/class="bb-act-line"/g)?.length).toBe(1);
    expect(renderToStaticMarkup(React.createElement(AgentActionLines, { metadata: null }))).toBe("");
  });
});

describe("finished cards fold into one green line", () => {
  const opened = Date.now();

  it("only done cards fold: handled, checked or closed; never needs-you, working, asked or failed", () => {
    for (const state of ["handled", "checked", "closed"]) expect(foldable(state)).toBe(true);
    for (const state of ["needs_you", "you", "working", "asked", "failed", "open", null, undefined]) expect(foldable(state)).toBe(false);
  });

  it("folds only once you scroll to it or past it, never by itself (owner, 2026-12-29: 'all cards stay open until you scroll past it')", () => {
    const at = { onScreen: true, offScreen: false, seen: false, scrolling: true };
    expect(foldStep(at)).toBe("fold-soon");
    expect(foldStep({ ...at, onScreen: false, offScreen: true, seen: true })).toBe("fold-now");
    // Not seen yet (just an edge of it), or still partly on screen: stays.
    expect(foldStep({ ...at, onScreen: false, offScreen: true })).toBe("stay");
    expect(foldStep({ ...at, onScreen: false, seen: true })).toBe("stay");
    // The board opened on it, or other cards moved it: you didn't scroll, so it stays open.
    for (const onScreen of [true, false]) expect(foldStep({ onScreen, offScreen: !onScreen, seen: true, scrolling: false })).toBe("stay");
    expect(FOLD_AFTER_SEEN_MS).toBe(3_000);
  });

  it("only your own scrolling counts; the board moving by itself doesn't, a trackpad's glide does", () => {
    noteScroll(false, 1_000);
    expect(isScrolling(1_000)).toBe(false);
    noteScroll(true, 2_000);
    noteScroll(false, 2_000 + SCROLL_GLIDE_MS - 1);
    expect(isScrolling(2_000 + SCROLL_GLIDE_MS + 50)).toBe(true);
    expect(isScrolling(2_000 + 2 * SCROLL_GLIDE_MS)).toBe(false);
  });

  it("the line reads the agent's own summary, the team and how long it took", () => {
    expect(foldHeadline("Handled: Moved Dana to Thursday 12:30 and told Team Riley")).toBe("Moved Dana to Thursday 12:30 and told Team Riley");
    expect(foldHeadline(null)).toBe("Done");
    expect(foldHeadline("x".repeat(300))).toHaveLength(120);
    expect(foldSmall(["Maya", "Grant", "Felix"], opened, opened + 2 * MIN)).toBe("3 agents · 2 minutes");
    expect(foldSmall(["Felix Moreau"], opened, opened + 20_000)).toBe("Felix · under a minute");
    expect(tookWords(opened, opened + 65 * MIN)).toBe("1 h 5 min");
    expect(tookWords(null, opened)).toBe("");
  });

  it("your open/fold click is remembered in this browser only", () => {
    expect(foldChoice("card:9")).toBeNull();
    saveFoldChoice("card:9", "open");
    expect(foldChoice("card:9")).toBe("open");
    expect(JSON.parse(store.get("bb-card-fold-v1")!)).toEqual({ "card:9": "open" });
    saveFoldChoice("card:9", "folded");
    expect(foldChoice("card:9")).toBe("folded");
  });

  const info = (over: Record<string, unknown> = {}) => ({ state: "handled", summary: "Moved Dana to Thursday", team: ["Maya", "Grant"],
    startedAt: opened - 40 * MIN, doneAt: opened - 38 * MIN, ...over });
  const fold = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(CardFold,
    { cardKey: "card:1", info: info(), ...props } as never, React.createElement("div", { className: "the-card" }, "Full card")));

  it("a finished card you haven't scrolled past is open, however long ago it finished", () => {
    for (const doneAt of [opened - 38 * MIN, opened - 9 * 24 * 60 * MIN, null]) {
      const html = fold({ info: info({ doneAt }) });
      expect(html).toContain("Full card");
      expect(html).toContain('aria-expanded="true"');
    }
  });

  it("once you've scrolled past it: only its green line, with a button to open it", () => {
    saveFoldChoice("card:1", "folded");
    const html = fold({});
    expect(html).not.toContain("Full card");
    expect(html).toContain("bb-fold-line");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Moved Dana to Thursday");
    expect(html).toContain("2 agents · 2 minutes · no one needed to step in");
    expect(html).toContain('title="Open card"');
    expect(html).not.toContain("<span>Open card</span>");
  });

  it("opened by you: the green line, then the whole card below it, so the line never moves", () => {
    saveFoldChoice("card:1", "open");
    const html = fold({});
    expect(html).toContain("Full card");
    expect(html).toContain('aria-expanded="true"');
    expect(html.indexOf("bb-fold-line")).toBeLessThan(html.indexOf("Full card"));
  });

  it("needs-you, working and unknown cards are untouched: just the card, no line", () => {
    expect(fold({ info: info({ state: "needs_you" }) })).toBe('<div class="the-card">Full card</div>');
    expect(fold({ info: info({ state: "working" }) })).toBe('<div class="the-card">Full card</div>');
    expect(fold({ info: null })).toBe('<div class="the-card">Full card</div>');
  });

  it("a card that just finished stays open first (it folds after a few seconds on screen)", () => {
    const html = fold({ info: info({ doneAt: Date.now() + 60_000 }) });
    expect(html).toContain("Full card");
    expect(html).toContain('aria-expanded="true"');
  });

  it("the thread's wrap-up line is the same green line, without a button", () => {
    const html = renderToStaticMarkup(React.createElement(WrapUpLine, { info: info() }));
    expect(html).toContain("is-static");
    expect(html).not.toContain("<button");
    expect(html).toContain("Moved Dana to Thursday");
  });

  it("wired into the board's done cards, the task done cards and the thread panel", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("<CardFold cardKey={`card:${message.id}`}");
    expect(page).toContain('className="bb-thread-wrapup"');
    // Threads show the done list as its own message (owner-approved 2026-12-27, threads only); the board feed keeps these lines.
    expect(page).toContain(": <AgentActionLines metadata={metadata} author={from} repliedAt={ts} />)}");
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain('<CardFold cardKey={`task:${task.id}`} info={receipt ? { state: receipt.state === "closed" ? "closed" : "open"');
  });
});

describe("nothing else changes", () => {
  it("no database schema or migration change against the hand-offs branch", () => {
    const changed = execSync("git diff --name-only def4e7cc2e13399e13340f9e975bc1e753170044 -- drizzle server/versioned-migrations shared", { cwd: new URL("..", import.meta.url) }).toString().trim();
    // The only schema change since: the two group-text tables (owner-approved 2026-12-23), new tables only.
    expect(changed.split("\n").filter(Boolean).sort()).toEqual(["server/versioned-migrations/0092_create_group_texts.postconditions.json",
      "server/versioned-migrations/0092_create_group_texts.sql", "server/versioned-migrations/0093_create_group_text_recipients.postconditions.json",
      "server/versioned-migrations/0093_create_group_text_recipients.sql", "server/versioned-migrations/manifest.json"]);
  });

  it("the fold keeps its memory in the browser only (no server call)", () => {
    const model = read("client/src/baseboard/cardFoldModel.ts");
    const component = read("client/src/baseboard/CardFold.tsx");
    expect(model + component).not.toMatch(/trpc|fetch\(/);
    expect(model).toContain("localStorage");
  });
});

describe("the green line looks the same on task cards (owner, 2026-12-23: 'still some are white')", () => {
  it("the board's white-button rule for task cards leaves the green line alone", () => {
    const css = read("client/src/baseboard/baseboard-board.css");
    const rule = css.split("\n").find(line => line.startsWith(".bb-root .bb-board .cct-card button:not("));
    expect(rule).toBeTruthy();
    expect(rule).toContain(":not(.bb-fold-line)");
    expect(rule).toContain("background: #ffffff");
  });
});

describe("opening a green line doesn't make the page jump (owner, 2026-12-23)", () => {
  it("while a card you clicked opens or folds, the board doesn't pull you to the bottom", async () => {
    const { holdBoardScroll, boardScrollHeld } = await import("../client/src/baseboard/boardScroll");
    holdBoardScroll(800, 1_000);
    expect(boardScrollHeld(1_500)).toBe(true);
    expect(boardScrollHeld(1_801)).toBe(false);
    const scroll = read("client/src/baseboard/boardScroll.ts");
    expect(scroll).toMatch(/if \(boardScrollHeld\(\)\) \{ nearBottomRef\.current = isNearBottom\(stream\); return; \}/);
    const component = read("client/src/baseboard/CardFold.tsx");
    expect(component).toMatch(/function toggle\(\) \{\n    holdBoardScroll\(/);
    // Same when a card you scrolled to shows or drops its "folds in a moment" line, and when it folds by itself.
    expect(component).toContain("holdBoardScroll();\n        setWaiting(true);");
    expect(component).toContain("holdBoardScroll(); setWaiting(false); };");
    expect(component).toContain("holdBoardScroll(FOLD_ANIMATION_MS + 350); foldNow();");
    // No focus ring left behind by a mouse click.
    expect(component).toContain("if (event.detail > 0) event.currentTarget.blur()");
  });
});

describe("order inside a finished message (owner, 2026-12-23: person's comment, green card, then bigger card)", () => {
  it("the fold sits inside the message, under its words, on agent cards and task cards", () => {
    const live = read("client/src/pages/CommandChatExactLive.tsx");
    expect(live).toMatch(/<BoardDelivered name=\{who\.name\}[^>]*>\n\s*<CardFold cardKey=\{`card:\$\{message\.id\}`\}/);
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toMatch(/line=\{boardLine\}>\n\s*<CardFold cardKey=\{`task:\$\{task\.id\}`\}/);
    expect(tasks).not.toMatch(/\{boardCard\}<\/CardFold>/);
  });
});

// Owner, 2026-12-23 ("do all four"), comparing the live board with the approved demo.
describe("chat replies read like the demo", () => {
  const texted = (extra: Record<string, unknown> = {}) => JSON.stringify({ requestAt: 1_000_000, mayaActions: [
    { tool: "schedule_for_day", ok: true, summary: "Read today's schedule" },
    { tool: "text_team", ok: true, summary: 'Texted Theo: "Please finish signing your form"', sent: "Please finish signing your form." },
  ], ...extra });

  it("1+2: the instructions say the result once, don't retell the quoted words, and write phone numbers readably", () => {
    expect(MAYA_INSTRUCTIONS).toContain("the exact words already show under your message, so don't paste or retell them");
    expect(MAYA_INSTRUCTIONS).toContain("Say the result in one short sentence with a little context");
    expect(MAYA_INSTRUCTIONS).toContain('add one last line that starts with "Done:" and gives the outcome in 2 to 5 words');
    expect(MAYA_INSTRUCTIONS).toContain("Don't list what you didn't change.");
    expect(MAYA_INSTRUCTIONS).toContain("write it like (302) 981-6191");
    // Every board teammate gets the same line.
    const grant = teammateInstructions({ name: "Grant", role: "Scheduling", channel: "schedule", place: "the Schedule board" } as never, null);
    expect(grant).toContain("don't paste or retell them");
    expect(grant).toContain("It shows on the green done line under your message");
    // When they were asked is saved with the reply, for the green line's "how long".
    expect(read("server/maya/chat.ts")).toContain("if (actions.length && Number.isFinite(askedAt)) metadata.requestAt = askedAt;");
  });

  it("3: a green done line closes a reply that did something, with who and how long", () => {
    const info = chatWrapUp(texted(), "Maya", 1_000_000 + 2 * MIN);
    expect(info).toMatchObject({ summary: "Texted Theo", team: ["Maya"], startedAt: 1_000_000, note: "" });
    const html = renderToStaticMarkup(React.createElement(AgentActionLines, { metadata: texted(), author: "Maya", repliedAt: 1_000_000 + 2 * MIN }));
    expect(html).toContain("bb-chat-wrapup");
    expect(html).toContain("Texted Theo");
    expect(html).toContain("· Maya · 2 minutes");
    expect(html).not.toContain("no one needed to step in");
    expect(html.indexOf("bb-act-quote")).toBeLessThan(html.indexOf("bb-chat-wrapup"));
    // Said once: the green line names who it went to, so the quote has no caption repeating it.
    expect(html).toContain('<blockquote class="bb-act-quote">Please finish signing your form.</blockquote>');
    expect(html.match(/Texted Theo/g)).toHaveLength(1);
  });

  it("3: no green line when nothing was done, something failed, is left for a person, or a reminder is still running", () => {
    expect(chatWrapUp(JSON.stringify({ mayaActions: [{ tool: "schedule_for_day", ok: true, summary: "Read today's schedule" }] }), "Maya", 1)).toBeNull();
    expect(chatWrapUp(texted({ mayaActions: [{ tool: "text_team", ok: false, summary: "text_team: no phone" }] }), "Maya", 1)).toBeNull();
    expect(chatWrapUp(JSON.stringify({ mayaActions: [{ tool: "text_team", ok: true, summary: 'Texted Theo: "Hi"' },
      { tool: "create_task", ok: true, summary: 'Created task #4 "Call Theo"' }] }), "Maya", 1)).toBeNull();
    expect(chatWrapUp(JSON.stringify({ mayaActions: [{ tool: "text_team", ok: true, summary: 'Texted Theo: "Hi"' },
      { tool: "set_timer", ok: true, summary: 'Timer: check at 3:00 PM: "Did Theo sign?"' }] }), "Maya", 1)).toBeNull();
    // Without the author (older callers), nothing extra shows.
    expect(renderToStaticMarkup(React.createElement(AgentActionLines, { metadata: texted() }))).not.toContain("bb-chat-wrapup");
    // Two things done: the first, "and 1 more".
    expect(chatWrapUp(JSON.stringify({ mayaActions: [{ tool: "text_team", ok: true, summary: 'Texted Theo: "Hi"' },
      { tool: "add_note", ok: true, summary: 'Note: "Prefers mornings"' }] }), "Maya", 1)?.summary).toBe("Texted Theo and 1 more");
  });

  it("4: the quote is a touch smaller and softer with tighter lines; board text drawn like the demo", () => {
    const quote = read("client/src/baseboard/agent-actions.css");
    expect(quote).toMatch(/\.bb-act-quote \{[^}]*color: #55554f; font-size: 14\.5px;\s*line-height: 1\.5;/);
    const board = read("client/src/baseboard/baseboard-board.css");
    expect(board).toMatch(/\.ccc-group-message,\n[^\n]*\.bb-delivered \{ -webkit-font-smoothing: auto;/);
    expect(board).toMatch(/\.bb-delivered-line \{ font-size: 15\.5px; line-height: 1\.55; \}/);
  });
});

// Owner, 2026-12-23: "i prefer how this has a bit of context ... and there is a bit of context on the green bar vs just texted theo".
describe("a bit of context on the green bar", () => {
  it("the agent's last 'Done: …' line becomes the green bar's title and leaves the message", () => {
    expect(splitDoneTitle("Done 🙌 I reminded Theo to finish signing his form.\nDone: Theo nudged to sign")).toEqual(
      { text: "Done 🙌 I reminded Theo to finish signing his form.", title: "Theo nudged to sign" });
    expect(splitDoneTitle("All set.\n**Done:** Late team handled.")).toEqual({ text: "All set.", title: "Late team handled" });
    // No such line, a "Done:" in the middle, or nothing else in the message: left exactly as written.
    expect(splitDoneTitle("Done 🙌 Texted Theo.")).toEqual({ text: "Done 🙌 Texted Theo.", title: null });
    expect(splitDoneTitle("Done: Theo nudged\nAnything else?")).toEqual({ text: "Done: Theo nudged\nAnything else?", title: null });
    expect(splitDoneTitle("Done: just this")).toEqual({ text: "Done: just this", title: null });
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("if (actions.length && done.title) metadata.doneTitle = done.title;");
    // Card follow-through takes the line off too (the card keeps its own summary).
    expect(read("server/maya/followThrough.ts")).toContain("text: splitDoneTitle(result.text).text, summary: outcome?.summary ?? null");
  });

  it("the green bar shows their title, with the quote keeping who it went to", () => {
    const metadata = JSON.stringify({ requestAt: 1_000_000, doneTitle: "Theo nudged to sign", mayaActions: [
      { tool: "text_team", ok: true, summary: 'Texted Theo: "Please finish signing"', sent: "Please finish signing your form." }] });
    const html = renderToStaticMarkup(React.createElement(AgentActionLines, { metadata, author: "Maya", repliedAt: 1_000_000 + 2 * MIN }));
    expect(html).toContain("Theo nudged to sign");
    expect(html).toContain("· Maya · 2 minutes");
    expect(html).toContain("<small>Texted Theo</small>");
    // Without a title (older replies, or the agent left it out): what they did, as before.
    expect(chatWrapUp(JSON.stringify({ mayaActions: [{ tool: "text_team", ok: true, summary: 'Texted Theo: "Hi"' }] }), "Maya", 1)?.summary).toBe("Texted Theo");
  });
});
