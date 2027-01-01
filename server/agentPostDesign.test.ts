// Owner-approved 2026-12-27, THREADS ONLY ("this was supposed to be for threads"; "I never asked for this: No emoji"): in a
// thread, the done list as its own message in a "Done · N steps" box, long notes cut with Show, and agent replies in parts
// (headline, facts grid, "Needs you" box with buttons). The board feed and the agents' emoji lines stay as on main.
// Offline, invented data only. Display only.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import { readPostParts } from "./maya/postParts";
import { MAYA_INSTRUCTIONS, THREAD_POST_PARTS, teammateInstructions } from "./maya/chat";
import { AGENT_PERSONAS } from "./boardAgentLines";
import { actionLines } from "../client/src/baseboard/agentActionLinesModel";
import { AgentActionLines } from "../client/src/baseboard/AgentActionLines";
import { AgentDoneMessage } from "../client/src/baseboard/AgentDoneMessage";
import { AgentPostBody } from "../client/src/baseboard/AgentPostBody";
import { answerText, answerThreadId, bookingLink, cutNote, paragraphs, postPartsFrom } from "../client/src/baseboard/agentPostModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
beforeEach(() => { vi.stubGlobal("React", React); });

const POST = [
  "@Sam Rivera Dana is booked for tomorrow.",
  "Facts: When: Mon 12/28, 1 PM | Service: Standard, monthly | Home: 3 bed, 1.5 bath | Address: 412 Maple St",
  "Needs you: Price is $289, you set $200 | The calculator says $289 for this home. [Open booking 1234]",
  "Needs you: No team yet | Want me to put Rosa Lima on it? [Assign Rosa Lima] [Pick another team]",
  "",
  "Customer not texted yet.",
].join("\n");

describe("the parts of an agent's post (server)", () => {
  it("reads the headline, the facts, each thing that needs a person, and the rest", () => {
    expect(readPostParts(POST)).toEqual({
      headline: "@Sam Rivera Dana is booked for tomorrow.",
      rest: "Customer not texted yet.",
      facts: [{ label: "When", value: "Mon 12/28, 1 PM" }, { label: "Service", value: "Standard, monthly" },
        { label: "Home", value: "3 bed, 1.5 bath" }, { label: "Address", value: "412 Maple St" }],
      needs: [
        { title: "Price is $289, you set $200", detail: "The calculator says $289 for this home.", answers: [], bookingId: 1234 },
        { title: "No team yet", detail: "Want me to put Rosa Lima on it?", answers: ["Assign Rosa Lima", "Pick another team"], bookingId: null },
      ],
    });
  });

  it("a post without the parts has none (it shows as written)", () => {
    expect(readPostParts("Done, I reminded Theo to finish signing his application.")).toBeNull();
    expect(readPostParts("Two things:\n\nOne. Two.")).toBeNull();
    expect(readPostParts("")).toBeNull();
    expect(readPostParts(null)).toBeNull();
  });

  it("tolerates bold labels, a need with no detail, odd facts, and keeps at most 3 answers", () => {
    const parts = readPostParts("Heads up.\n**Facts:** When: today | nonsense | : empty\n**Needs you:** Call Kelly back [A] [B] [C] [D] [A]");
    expect(parts?.facts).toEqual([{ label: "When", value: "today" }]);
    expect(parts?.needs).toEqual([{ title: "Call Kelly back", detail: null, answers: ["A", "B", "C"], bookingId: null }]);
    expect(parts?.headline).toBe("Heads up.");
  });

  it("saved on a thread reply's metadata only; the words stay as written", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("const parts = message.threadParentId ? readPostParts(text) : null;");
    expect(chat).toContain("if (parts) metadata.postParts = parts;");
    expect(chat).toContain("return postMayaMessage(db, message, text, deps, Object.keys(metadata).length ? metadata : null, teammate, options);");
  });
});

describe("how agents write: parts only in threads, emoji as before", () => {
  const grant = teammateInstructions({ name: "Grant", role: "Scheduling", channel: "schedule", place: "the Schedule board" } as never, null);

  it("the parts line is added only when the teammate answers inside a thread", () => {
    expect(THREAD_POST_PARTS).toContain("In this thread, for a longer reply");
    expect(THREAD_POST_PARTS).toContain("\"Facts: When: Mon 12/28, 1 PM | Service: Standard, monthly");
    expect(THREAD_POST_PARTS).toContain("[Assign Rosa Lima] [Pick another team]");
    expect(THREAD_POST_PARTS).toContain("[Open booking 1234]");
    for (const text of [MAYA_INSTRUCTIONS, grant]) expect(text).not.toContain("Facts:");
    const chat = read("server/maya/chat.ts");
    expect(chat).toMatch(/if \(message\.threadParentId\) \{?\s*system = withOwnInstructions\(system, THREAD_POST_PARTS\);/);
    // The shared lines for board teammates are unchanged (taken by position).
    expect(grant).toContain("Only say something is done when a tool result says it was done.");
    expect(grant).toContain("don't paste or retell them");
    expect(grant).not.toContain("You are Maya");
  });

  it("the agents' instructions and voices are exactly as on main (emoji untouched)", () => {
    expect(MAYA_INSTRUCTIONS).toContain("at most one emoji.");
    expect(MAYA_INSTRUCTIONS).toContain("\"Done 🙌 I reminded Theo to finish signing his application.\"");
    expect(MAYA_INSTRUCTIONS).toContain("An occasional 🙌 when it's sorted or 🙏 when asking for help.");
    expect(grant).toContain("at most one emoji.");
    const main = execSync("git show 27f93bbd:server/boardAgentLines.ts", { encoding: "utf8" });
    // The only change since (owner, 2026-12-28): Mabel asks "text them the card link?" on a declined Booking CRM card.
    const lines = read("server/boardAgentLines.ts");
    const mabelQuestion = /\n\n\/\*\* Owner, 2026-12-28: on a declined Booking CRM hold[\s\S]*?\n}\n(?=\nasync function readTask)/;
    expect(lines).toMatch(mabelQuestion);
    expect(lines.replace(mabelQuestion, "\n").replace("    ...paymentLinkQuestion(row, details),\n", "")
      .replace("    usageKind: \"card_introduction\",\n", "") // the AI cost label (owner-approved 2026-12-29)
      // The part every line shares comes first and is stored once (AI cost, owner-approved 2026-12-29).
      .replace("    sharedSystemChars,\n", "").replace(/  \/\/ The part every line shares comes first[\s\S]*?knowledge }\);\n/,
        "  const systemPrompt = agentSystemPrompt(agentInstructions(job.agent), await instinctReadingRules(context.records), knowledge);\n")
      .replace("Angela's card was declined 😕 Want me to text her a link to update her card?",
        "Angela's card was declined 😕 I can retry it or text her a link to update her card. Just tap below.")
      // Owner, 2026-12-30: "if it's something they are doing the language should reflect it": the agent working a card says
      // what it is doing instead of asking someone to grab it. The only other change since.
      // Owner, 2026-12-30 ("write a proper thing"): never talk about how LeadFlow works inside.
      .replace(/  \/\/ Owner, 2026-12-30, on "the automatic change[^\n]*\n  "Talk about the customer and the work[^\n]*\n/, "")
      .replace(/  \/\/ Owner, 2026-12-30: "the language of the agents[\s\S]*?"Only if something is still open that you are not handling, say plainly what someone needs to do \(/,
        '  "If something is still open, say plainly what someone needs to do (')
      .replace("; handling?: string | null", "").replace(/      : input\.handling \?[^\n]*\n/, "")
      .replace(", handling: await handledBy(task, job.agent, db)", "").replace(/\/\*\* The agent writing the line when[\s\S]*?\n}\n\n/, "")).toBe(main);
    const mainChat = execSync("git show 27f93bbd:server/maya/chat.ts", { encoding: "utf8" });
    const start = (text: string) => text.slice(text.indexOf("export const MAYA_INSTRUCTIONS"), text.indexOf("].join(\"\\n\");", text.indexOf("export const MAYA_INSTRUCTIONS")));
    // The one line added since (owner, 2026-12-28: tables by default, PDFs only when asked) is the only difference.
    const tablesLine = /  \/\/ Owner, 2026-12-28: "it should default to doing tables[^\n]*\n  "When your answer is a list or numbers[^\n]*\n/;
    expect(read("server/maya/chat.ts")).toMatch(tablesLine);
    expect(start(read("server/maya/chat.ts")).replace(tablesLine, "")).toBe(start(mainChat));
  });
});

describe("in a thread: the done list as its own message", () => {
  const meta = (actions: unknown[]) => JSON.stringify({ mayaActions: actions });
  const longNote = "Customer prefers the side door, the code is on the office sheet, and the dog stays in the back room during every cleaning.";

  it("shows the agent, an intro line, and a Done · N steps box by them", () => {
    const html = renderToStaticMarkup(React.createElement(AgentDoneMessage, { author: "Maya", repliedAt: Date.UTC(2026, 11, 27, 15, 24),
      metadata: meta([{ tool: "text_team", ok: true, summary: 'Texted Rosa: "See you at 1"', sent: "See you at 1." },
        { tool: "set_reminder", ok: true, summary: 'Reminder: "Check on Dana"' }]) }));
    expect(html).toContain("bb-done-msg");
    // No purple AI tag in threads (owner, 2026-12-28).
    expect(html).toContain("<strong>Maya</strong><time>");
    expect(html).not.toContain("bb-ai-tag");
    expect(html).toContain("Here&#x27;s everything I&#x27;ve done so far:");
    expect(html).toContain("Done · 2 steps");
    expect(html).toContain("<em>by Maya</em>");
    expect(html).toContain("<blockquote class=\"bb-act-quote\">See you at 1.</blockquote>");
    expect(html).not.toContain("bb-chat-wrapup");
    // The agent's picture.
    expect(html).toMatch(/<span class="bb-done-msg-face"><img src="[^"]*maya[^"]*"/);
  });

  it("a long note is cut at a whole word, with Show; the record keeps the whole note", () => {
    const html = renderToStaticMarkup(React.createElement(AgentDoneMessage, { author: "Felix",
      metadata: meta([{ tool: "add_note", ok: true, summary: `Added a note to booking 7: "${longNote.slice(0, 120)}"`, sent: longNote }]) }));
    expect(html).toContain("Added a note on the booking");
    expect(html).toContain(`${cutNote(longNote).short} <button type="button" class="bb-done-show">Show</button>`);
    expect(html).not.toContain("every cleaning.");
    expect(actionLines(meta([{ tool: "add_note", ok: true, summary: `Added a note to booking 7: "${longNote.slice(0, 120)}"`, sent: longNote }]), { fullNotes: true })[0]?.detail).toBe(longNote);
    // The board (no option) shows the summary's start, as on main.
    expect(actionLines(meta([{ tool: "add_note", ok: true, summary: `Added a note to booking 7: "${longNote.slice(0, 120)}"`, sent: longNote }]))[0]?.detail).toBe(longNote.slice(0, 120));
    // An older record (no full note): the summary's start, as before.
    expect(actionLines(meta([{ tool: "add_note", ok: true, summary: 'Added a note to booking 7: "Side door"' }]))[0]?.detail).toBe("Side door");
    expect(read("server/maya/tools.ts")).toContain('`Added a note to booking ${bookingId}: "${note.slice(0, 120)}"`, note);');
  });

  it("failed steps still show, marked as not working", () => {
    const html = renderToStaticMarkup(React.createElement(AgentDoneMessage, { author: "Maya",
      metadata: meta([{ tool: "send_payment_link", ok: false, summary: "No card on file" }]) }));
    expect(html).toContain("bb-done-row is-failed");
    expect(html).toContain("Didn&#x27;t work: </b>No card on file");
  });

  it("cutNote: short notes untouched, long ones end on a whole word", () => {
    expect(cutNote("Side door.")).toEqual({ short: "Side door.", cut: false });
    const cut = cutNote(longNote);
    expect(cut.cut).toBe(true);
    expect(cut.short.endsWith("…")).toBe(true);
    expect(longNote.startsWith(cut.short.slice(0, -1))).toBe(true);
    expect(longNote[cut.short.length - 1]).toMatch(/[\s,]/);
  });
});

describe("in a thread: an agent reply in parts", () => {
  const parts = readPostParts(POST)!;
  const renderText = (text: string) => text;

  it("draws the headline, the facts grid and the Needs you box with its buttons", () => {
    const html = renderToStaticMarkup(React.createElement(AgentPostBody, { parts, agent: "Maya", renderText, onAnswer: () => undefined }));
    expect(html).toContain("<div class=\"bb-post-headline\">@Sam Rivera Dana is booked for tomorrow.</div>");
    expect(html).toContain("<dl class=\"bb-post-facts\"><div><dt>When</dt><dd>Mon 12/28, 1 PM</dd></div>");
    expect(html).toContain("Needs you · 2");
    expect(html).toContain("<strong>Price is $289, you set $200</strong>");
    expect(html).toContain(`<a class="bb-post-btn is-dark" href="${bookingLink(1234)}">Open booking`);
    expect(html).toContain(">Assign Rosa Lima</button>");
    expect(html).toContain(">Pick another team</button>");
    expect(html).toContain("<p class=\"bb-post-para\">Customer not texted yet.</p>");
  });

  it("with nowhere to post an answer, the answers show without buttons; Open booking still works", () => {
    const html = renderToStaticMarkup(React.createElement(AgentPostBody, { parts, agent: "Maya", renderText, onAnswer: null }));
    expect(html).not.toContain("Assign Rosa Lima</button>");
    expect(html).toContain("Open booking");
  });

  it("a tapped answer is a reply to the agent in the post's thread", () => {
    expect(answerText("Maya", "Assign Rosa Lima")).toBe("@Maya Assign Rosa Lima");
    expect(answerThreadId({ id: 41, threadParentId: null })).toBe(41);
    expect(answerThreadId({ id: 52, threadParentId: 41 })).toBe(41);
    expect(answerThreadId({ id: -3 })).toBeNull();
    expect(bookingLink(1234)).toBe("/admin/bookings-board?booking=1234");
  });

  it("reads the saved parts back; a post without parts has none", () => {
    expect(postPartsFrom(JSON.stringify({ postParts: parts }))).toEqual(parts);
    expect(postPartsFrom(JSON.stringify({ mayaActions: [] }))).toBeNull();
    expect(postPartsFrom("not json")).toBeNull();
    expect(postPartsFrom(JSON.stringify({ postParts: { headline: "x", facts: [{ label: "" }], needs: [{ title: "" }] } }))).toBeNull();
    expect(paragraphs("One.\n\nTwo.\n \nThree.")).toEqual(["One.", "Two.", "Three."]);
  });

  it("threads only: the feed is as on main, the thread gets the new look, and the answer goes through the thread", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    // The board feed: no post layout, no AI tag, the done lines as on main.
    expect(page).not.toContain("agentPostView(message");
    expect(page).toContain('<strong>{message.from}</strong><em>{mine ? "You" : "Office"}</em>');
    expect(page).not.toContain('message.role === "agent" ? <em className="bb-ai-tag">');
    expect(page).toContain(": <AgentActionLines metadata={metadata} author={from} repliedAt={ts} />)");
    // The thread.
    expect(page).toContain("agentPostView(entry, extras.mentionPattern, extras.onQuickReply) ?? <TeamChatText");
    expect(page).not.toContain('bb-ai-tag'); // no purple AI tag in threads (owner, 2026-12-28)
    expect(page).toContain("metadata={entry.metadata ?? null} ts={entry.ts} inThread /></section>");
    expect(page).toContain("{agent && (inThread ? <AgentDoneMessage metadata={metadata} author={from} repliedAt={ts} />");
    expect(page.match(/onQuickReply: quickReply,/g)).toHaveLength(2);
    expect(page).toContain('await sendQuickReply.mutateAsync({ channel, body: text, authorName: profile?.name || callerName, authorRole: "office", threadParentId });');
    expect(page).toContain('await quickSend.mutateAsync({ channel, body: text, authorName: callerName || "MIB Team", authorRole: "office", threadParentId });');
    // The board's done lines and their styles are exactly as on main; the new look lives in its own thread-only file.
    for (const file of ["client/src/baseboard/AgentActionLines.tsx", "client/src/baseboard/agent-actions.css"]) {
      expect(read(file)).toBe(execSync(`git show 27f93bbd:${file}`, { encoding: "utf8" }));
    }
    // Seen in the local check: the board's button reset hid the answer buttons' look, and threads laid a post's paragraphs side by side.
    const css = read("client/src/baseboard/thread-posts.css");
    expect(css).toContain(".bb-post-btn, .bb-root .bb-post-btn { display: inline-flex;");
    expect(css).toContain(".bb-done-show, .bb-root .bb-done-show {");
    expect(css).toContain(".ccc-live-thread-entry .bb-post { display: block !important; }");
    expect(css).not.toContain(".ccc-group-message");
    // The green line closing finished task cards and threads stays.
    expect(page).toContain('<div className="bb-thread-wrapup"><WrapUpLine');
  });
});
