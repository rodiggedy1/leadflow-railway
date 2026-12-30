// Owner, 2026-12-20: "when i ask an agent for something it shows that they are typing in the period when they are thinking.
// just to fill that pause. also need to improve the "is typing" section". Approved demo: faces + a soft green bubble with
// moving dots; agents show it from when they start on a message until their reply (or failure note) posts.
// Offline, invented data only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import {
  AGENT_TYPING_MAX_MS, AGENT_TYPING_REFRESH_MS, AGENT_TYPING_TTL_MS, PERSON_TYPING_MS, agentTypingKey, clearTyping, markTyping,
  startAgentTyping, typersFor, typingStore,
} from "./chatTyping";
import { answerAsMaya, type ChatRow, type MayaDeps } from "./maya/chat";
import { TypingLine, typingLabel } from "../client/src/components/CommandChatSlackExtras";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

afterEach(() => { typingStore.clear(); vi.useRealTimers(); });

describe("who is typing (shared store)", () => {
  it("people work exactly as before: 4 seconds, never shown to themselves, gone when they stop", () => {
    expect(PERSON_TYPING_MS).toBe(4_000);
    markTyping("sales", "staff-1", "Jordan Lee", PERSON_TYPING_MS, false, 1_000);
    markTyping("sales", "staff-2", "Priya Shah", PERSON_TYPING_MS, false, 1_000);
    expect(typersFor("sales", "staff-1", 2_000)).toEqual({ typers: ["Priya Shah"], agents: [] });
    expect(typersFor("sales", "staff-3", 6_000)).toEqual({ typers: [], agents: [] });
    markTyping("sales", "staff-1", "Jordan Lee", PERSON_TYPING_MS);
    clearTyping("sales", "staff-1");
    expect(typersFor("sales", "staff-3").typers).toEqual([]);
    expect(typersFor("command", "staff-3")).toEqual({ typers: [], agents: [] });
  });

  it("says which typers are AI teammates", () => {
    markTyping("command", "agent:Maya", "Maya", AGENT_TYPING_TTL_MS, true);
    markTyping("command", "staff-2", "Priya Shah", PERSON_TYPING_MS);
    expect(typersFor("command", "staff-1")).toEqual({ typers: ["Maya", "Priya Shah"], agents: ["Maya"] });
  });

  it("an agent's typing goes where their reply will appear: the thread, or the board's chat", () => {
    expect(agentTypingKey({ threadParentId: null }, "sales")).toBe("sales");
    expect(agentTypingKey({ threadParentId: null }, "command")).toBe("command");
    expect(agentTypingKey({ threadParentId: 77 }, "sales")).toBe("thread:77");
  });

  it("an agent keeps typing while they work, stops the moment they post, and never lasts past the limit", () => {
    vi.useFakeTimers();
    const stop = startAgentTyping("sales", "Rafael");
    expect(typersFor("sales", "staff-1")).toEqual({ typers: ["Rafael"], agents: ["Rafael"] });
    vi.advanceTimersByTime(AGENT_TYPING_TTL_MS * 5);
    expect(typersFor("sales", "staff-1").typers).toEqual(["Rafael"]);
    stop();
    expect(typersFor("sales", "staff-1").typers).toEqual([]);
    stop();
    const forgotten = startAgentTyping("sales", "Bloom");
    vi.advanceTimersByTime(AGENT_TYPING_MAX_MS + AGENT_TYPING_REFRESH_MS + AGENT_TYPING_TTL_MS);
    expect(typersFor("sales", "staff-1").typers).toEqual([]);
    forgotten();
    expect(AGENT_TYPING_REFRESH_MS).toBeLessThan(AGENT_TYPING_TTL_MS);
  });

  it("the chat router uses the shared store, with the private-message guard unchanged", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).not.toContain("const typingStore");
    expect(router).toContain("if (input.isTyping) markTyping(input.channelKey, callerId, name, PERSON_TYPING_MS);");
    // A teammate's live call rides along (owner-approved 2026-12-30, ./liveCallCard.test.ts); the typers are unchanged.
    expect(router).toContain("const typing = typersFor(input.channelKey, ctx.opsCaller.id);");
    expect(router).toContain("return calls.length ? { ...typing, calls } : typing;");
    expect(router).toContain("if (!slackChat.typingKeyAllowed(input.channelKey, identity)) return { typers: [] };");
  });
});

/** A stand-in database: every read returns the asking message; inserts are logged. */
function fakeDb(message: ChatRow, log: string[]) {
  const chain = (result: unknown): unknown => {
    const proxy: unknown = new Proxy(function () { /* chainable */ }, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
        return () => proxy;
      },
      apply: () => proxy,
    });
    return proxy;
  };
  return { select: () => chain([message]), insert: () => { log.push("post"); return chain([{ insertId: 900 }]); } };
}

function agentDeps(log: string[], system: MayaDeps["system"]): MayaDeps {
  return {
    switchOn: async () => true,
    client: () => ({ create: vi.fn() }) as never,
    model: "test-model",
    system,
    tools: async () => { throw new Error("not used"); },
    broadcast: () => undefined,
    push: async () => undefined,
    typing: (key, name) => { log.push(`typing ${name} in ${key}`); return () => { log.push(`stop ${name}`); }; },
  };
}

const message = (over: Partial<ChatRow>): ChatRow => ({ id: 41, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jordan Lee",
  authorRole: "office", body: "@Maya can you move Dana Whitfield's Thursday clean to Friday at 10?", quickAction: null, replyToId: null,
  threadParentId: null, createdAt: new Date("2026-12-20T15:00:00Z"), ...over });

describe("agents type while they work", () => {
  it("Maya shows as typing in Command Chat as soon as she starts, and stops before her note posts", async () => {
    const log: string[] = [];
    const ask = message({});
    const deps = agentDeps(log, async () => { log.push("thinking"); throw new Error("offline test"); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await answerAsMaya(fakeDb(ask, log), ask.id, deps)).toBe("failed");
    expect(log).toEqual(["typing Maya in command", "thinking", "stop Maya", "post", "stop Maya"]);
  });

  it("a board teammate types in the thread they were asked in", async () => {
    const log: string[] = [];
    const ask = message({ channel: "sales", threadParentId: 77, body: "@Rafael can you check Dana's quote?" });
    const deps = agentDeps(log, async () => { throw new Error("offline test"); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await answerAsMaya(fakeDb(ask, log), ask.id, deps);
    expect(log[0]).toBe("typing Rafael in thread:77");
    expect(log.indexOf("stop Rafael")).toBeLessThan(log.indexOf("post"));
  });

  it("nobody types when the agent isn't answering (switch off)", async () => {
    const log: string[] = [];
    const ask = message({});
    const deps = { ...agentDeps(log, async () => "x"), switchOn: async () => false };
    expect(await answerAsMaya(fakeDb(ask, log), ask.id, deps)).toBe("skipped");
    expect(log).toEqual([]);
  });

  it("the reply path stops typing right before the reply posts, and always stops at the end", () => {
    const chat = read("server/maya/chat.ts");
    const answer = chat.slice(chat.indexOf("async function answerAs("), chat.indexOf("export async function continueAfterCall"));
    expect(answer).toContain("try { return await answerWhileTyping(db, message, teammate, deps, stopTyping); } finally { stopTyping(); }");
    expect(answer).toContain("  stopTyping();\n  const replyId = await postReply(");
    const after = chat.slice(chat.indexOf("export async function continueAfterCall"));
    expect(after).toContain("stopTyping = startTyping(deps, message, teammate);");
    expect(after).toContain("    stopTyping();\n    const replyId = await postReply(");
    expect(after).toContain("  } finally {\n    stopTyping();\n  }");
    expect(read("server/maya/live.ts")).toContain("typing: startAgentTyping,");
  });
});

describe("the new typing bubble", () => {
  const html = (element: React.ReactElement) => renderToStaticMarkup(element);

  it("shows nothing when nobody is typing (unchanged)", () => {
    expect(html(React.createElement(TypingLine, { typers: [] }))).toBe('<div class="ccc-live-typing-line" aria-live="polite"></div>');
    expect(typingLabel(["Maya"])).toBe("Maya is typing…");
  });

  it("an agent shows their photo in a rounded square beside the green bubble", () => {
    const out = html(React.createElement(TypingLine, { typers: ["Maya"], agents: ["Maya"], photoFor: () => "/maya.jpg" }));
    expect(out).toContain('<span class="ccc-live-typing-face is-agent">M<img src="/maya.jpg" alt=""/></span>');
    expect(out).toContain('<span class="ccc-live-typing-text"><em>Maya is typing</em><b aria-hidden="true"><i></i><i></i><i></i></b></span>');
  });

  it("people get a round face (initials without a photo), two typers overlap", () => {
    const out = html(React.createElement(TypingLine, { typers: ["Jordan Lee", "Priya Shah"], photoFor: () => null }));
    expect(out).toContain('<span class="ccc-live-typing-face">JL</span><span class="ccc-live-typing-face">PS</span>');
    expect(out).toContain("<em>Jordan and Priya are typing</em>");
    expect(out).not.toContain("is-agent");
  });

  it("is used on the boards, in threads and in private messages, and clears as soon as a reply lands", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("<TypingLine typers={commandTypers.names} agents={commandTypers.agents} doing={commandTypers.doing} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} />");
    expect(page).toContain("<TypingLine typers={typers.names} agents={typers.agents} doing={typers.doing} photoFor={(name) => photoMap[name] ?? teammatePhoto(name)} />");
    expect(page).toContain('liveRefresh.request("typing", () => utils.opsChat.getTyping.invalidate());');
    expect(read("client/src/components/CommandChatSlack.tsx")).toContain("<TypingLine typers={typers.names} agents={typers.agents}");
    const css = read("client/src/pages/command-chat-exact-live.css");
    expect(css).not.toContain("rgba(27,27,30,.92);color:#b8b8bf");
    expect(css).toContain("background:#e7efe9;color:#315a49");
    expect(read("client/src/baseboard/baseboard-board.css")).toContain("padding: 16px 44px 46px 30px;");
  });
});
