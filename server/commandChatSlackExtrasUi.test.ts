import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Command Chat, Slack-style basics part 2 (owner-approved 2026-12-12): the screen pieces, offline with invented data.
// Nothing here talks to a server, a database or any outside service.
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }) });
  return {
    trpc: {
      opsChat: {
        uploadOpsPhoto: mutation(),
        uploadChatFile: mutation(),
        setTyping: mutation(),
        getTyping: { useQuery: () => ({ data: { typers: ["Bob Sample"] } }) },
      },
    },
  };
});

const extras = await import("../client/src/components/CommandChatSlackExtras");
const server = await import("./commandChatSlack");
const root = path.resolve(import.meta.dirname, "..");
const page = readFileSync(path.join(root, "client/src/pages/CommandChatExactLive.tsx"), "utf8");
const dm = readFileSync(path.join(root, "client/src/components/CommandChatSlack.tsx"), "utf8");
const router = readFileSync(path.join(root, "server/opsChatRouter.ts"), "utf8");
const styles = readFileSync(path.join(root, "client/src/pages/command-chat-exact-live.css"), "utf8");
const html = (element: React.ReactElement) => renderToStaticMarkup(element);
const mentions = (text: string, pattern: RegExp | null) => pattern && pattern.test(text) ? React.createElement("mark", null, text) : text;

describe("simple formatting", () => {
  it("reads *bold*, _italic_, ~strike~ and `code` at word edges only", () => {
    expect(extras.chatFormatPieces("Please *call* the _client_ about ~Tuesday~ use `gate 42`")).toEqual([
      { kind: "text", text: "Please " }, { kind: "bold", text: "call" }, { kind: "text", text: " the " }, { kind: "italic", text: "client" },
      { kind: "text", text: " about " }, { kind: "strike", text: "Tuesday" }, { kind: "text", text: " use " }, { kind: "code", text: "gate 42" },
    ]);
    for (const plain of ["file_name_v2.pdf", "2*3*4 = 24", "a * b * c", "price is $5*", "snake_case_word"]) {
      expect(extras.chatFormatPieces(plain)).toEqual([{ kind: "text", text: plain }]);
    }
  });
  it("reads **two stars** as bold too, as the AI agents write it (owner, 2026-12-19: the stars showed)", () => {
    expect(extras.chatFormatPieces("• **Call:** Rohan said yes\n• **Text:** I texted Riz")).toEqual([
      { kind: "text", text: "• " }, { kind: "bold", text: "Call:" }, { kind: "text", text: " Rohan said yes\n• " }, { kind: "bold", text: "Text:" }, { kind: "text", text: " I texted Riz" },
    ]);
    expect(extras.chatFormatPieces("**Done** and *checked*")).toEqual([
      { kind: "bold", text: "Done" }, { kind: "text", text: " and " }, { kind: "bold", text: "checked" },
    ]);
    for (const plain of ["2**3**4", "x ** 2"]) expect(extras.chatFormatPieces(plain)).toEqual([{ kind: "text", text: plain }]);
  });
  it("turns lines that start with \"- \" into bullets and keeps every other line as typed", () => {
    expect(extras.chatFormatPieces("Today:\n- kitchen\n  - oven\n-5 degrees")).toEqual([{ kind: "text", text: "Today:\n• kitchen\n  • oven\n-5 degrees" }]);
  });
  it("uses no look-behind, so older Safari versions can still load the page", () => {
    const source = readFileSync(path.join(root, "client/src/components/CommandChatSlackExtras.tsx"), "utf8");
    expect(source).not.toContain("(?<");
  });
});

describe("link chips and formatting stay inside team chat", () => {
  const plain = React.createElement("a", { className: "ccc-live-message-link", href: "https://www.example.com/path?q=1" }, "https://www.example.com/path?q=1");
  it("shows only the site name in team chat", () => {
    expect(extras.linkDomain("https://www.example.com/a/b?c=1")).toBe("example.com");
    expect(extras.linkDomain("www.sub.example.org/x")).toBe("sub.example.org");
    expect(extras.linkDomain("not a url")).toBe("not a url");
    const chip = html(React.createElement(extras.TeamChatText, { mentionPattern: null }, React.createElement(extras.ChatMessageLink, { url: "https://www.example.com/path?q=1", plain })));
    expect(chip).toContain('class="ccc-live-link-chip" href="https://www.example.com/path?q=1" target="_blank" rel="noreferrer"');
    expect(chip).toContain("<span>example.com</span>");
    expect(chip).not.toContain(">https://www.example.com/path?q=1<");
  });
  it("leaves customer texts exactly as before: the full link and plain words", () => {
    expect(html(React.createElement(extras.ChatMessageLink, { url: "https://www.example.com/path?q=1", plain }))).toBe(html(plain));
    expect(html(React.createElement(extras.ChatTextSegment, { text: "a *b* c", mentionPattern: null, renderMentions: mentions }))).toBe("a *b* c");
  });
  it("formats words and highlights @mentions in team chat, even where none were passed (thread replies)", () => {
    const pattern = /@(Ann Example)(?:\b|\s|$)/i;
    const out = html(React.createElement(extras.TeamChatText, { mentionPattern: pattern }, React.createElement(extras.ChatTextSegment, { text: "*ok* @Ann Example", mentionPattern: null, renderMentions: mentions })));
    expect(out).toBe("<strong>ok</strong><mark> @Ann Example</mark>");
  });
  it("private messages get chips and formatting too", () => {
    const out = html(React.createElement(extras.FormattedChatBody, { body: "See https://docs.example.com/x. *Thanks*" }));
    expect(out).toContain('class="ccc-live-link-chip" href="https://docs.example.com/x"');
    expect(out).toContain("<span>docs.example.com</span></a>.");
    expect(out).toContain("<strong>Thanks</strong>");
  });
  it("the page sends words and links through the team-chat pieces and keeps the old link markup for everything else", () => {
    expect(page).toContain('content.push(<ChatMessageLink key={`${start}-${url}`} url={url} plain={<a className="ccc-live-message-link" href={messageUrlHref(url)} target="_blank" rel="noreferrer">{url}</a>} />);');
    expect(page).toContain("<TeamChatText mentionPattern={mentionPattern}><p>{renderMessageBody(message.body, mentionPattern)}</p></TeamChatText>");
    expect(page).toContain("<TeamChatText mentionPattern={extras.mentionPattern}><p>{renderMessageBody(entry.body)}</p></TeamChatText>");
    // Text messages, emails and system lines are not wrapped, so they never get chips or formatting.
    expect(page).toContain("<p>{renderMessageBody(message.content)}</p>");
    expect(page).toContain("<Activity />{renderMessageBody(message.body)}<time>");
    expect(page.match(/<TeamChatText /g)).toHaveLength(2);
  });
});

describe("reactions", () => {
  it("offers 24 emojis, each short enough for the reactions table (8 characters)", () => {
    expect(extras.REACTION_EMOJIS).toHaveLength(24);
    expect(new Set(extras.REACTION_EMOJIS).size).toBe(24);
    for (const emoji of extras.REACTION_EMOJIS) expect(emoji.length).toBeLessThanOrEqual(8);
    expect(router).toContain("emoji: z.string().max(8),");
  });
  it("shows a closed picker button until clicked", () => {
    const out = html(React.createElement(extras.ReactionPicker, { onPick: vi.fn() }));
    expect(out).toContain('aria-label="Add reaction" aria-expanded="false"');
    expect(out).not.toContain("ccc-live-reaction-grid");
  });
  it("thread replies show their counts and the picker", () => {
    const out = html(React.createElement(extras.ReactionRow, { reactions: { "🎉": { count: 2, names: ["Bob Sample", "Cat Admin"] } }, onReaction: vi.fn() }));
    expect(out).toContain('title="Bob Sample, Cat Admin">🎉 2</button>');
    expect(out).toContain('aria-label="Add reaction"');
  });
  it("channel messages keep the quick 👍 and add the picker; thread replies load their reactions too", () => {
    expect(page).toContain('<button type="button" onClick={() => onReaction("👍")}>👍</button><ReactionPicker onPick={onReaction} />');
    expect(page).toContain("...(threadDetail?.replies ?? []).map((reply) => reply.id)");
    expect(page).toContain("void reactionsMutation.mutateAsync({ messageIds: reactionIds })");
  });
});

describe("files next to photos", () => {
  it("accepts the same file kinds as the server, with the same size limit", () => {
    expect([...extras.CHAT_FILE_EXTENSIONS].sort()).toEqual(Object.keys(server.CHAT_FILE_TYPES).sort());
    expect(extras.MAX_CHAT_FILE_BYTES).toBe(server.MAX_CHAT_FILE_BYTES);
    expect(extras.CHAT_ATTACH_ACCEPT).toBe("image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt");
  });
  it("tells files from photos by their name", () => {
    expect(extras.isChatFileUrl("https://files.invented.test/chat-files/abc/Price-list.xlsx")).toBe(true);
    expect(extras.isChatFileUrl("https://files.invented.test/ops-photos/abc.jpg")).toBe(false);
    expect(extras.isChatFileUrl("https://files.invented.test/report.pdf?x=1")).toBe(true);
    expect(extras.isChatFileUrl("https://files.invented.test/pdf")).toBe(false);
    expect(extras.chatFileName("https://files.invented.test/chat-files/abc/Weekly%20notes.txt")).toBe("Weekly notes.txt");
  });
  it("opens PDFs in a tab and downloads the rest with their own name, through the media proxy", () => {
    expect(extras.chatFileHref("https://files.invented.test/chat-files/a/Plan.pdf")).toBe("/api/media-proxy?url=https%3A%2F%2Ffiles.invented.test%2Fchat-files%2Fa%2FPlan.pdf");
    expect(extras.chatFileHref("https://files.invented.test/chat-files/a/Plan.docx")).toBe("/api/media-proxy?url=https%3A%2F%2Ffiles.invented.test%2Fchat-files%2Fa%2FPlan.docx&download=1&filename=Plan.docx");
    expect(extras.chatFileHref("/manus-storage/chat-files/a/Plan.csv")).toBe("/manus-storage/chat-files/a/Plan.csv");
    const chip = html(React.createElement(extras.ChatFileChip, { url: "https://files.invented.test/chat-files/a/Plan.xlsx" }));
    expect(chip).toContain('download="Plan.xlsx"');
    expect(chip).toContain("<b>Plan.xlsx</b><small>XLSX</small>");
  });
  it("names a message with no words by what it carries", () => {
    expect(extras.attachmentOnlyBody(["https://x.test/a.jpg"])).toBe("Photo");
    expect(extras.attachmentOnlyBody(["https://x.test/a.pdf"])).toBe("File");
    expect(extras.attachmentOnlyBody(["https://x.test/a.jpg", "https://x.test/b.pdf"])).toBe("Photo and file");
  });
  it("checks kind and size before uploading, in plain words", () => {
    expect(extras.chatAttachmentProblem({ name: "a.exe", type: "application/octet-stream", size: 10 })).toBe("Only photos, PDF, Word, Excel, CSV and text files can be attached.");
    expect(extras.chatAttachmentProblem({ name: "a.pdf", type: "application/pdf", size: 0 })).toBe("That file is empty.");
    expect(extras.chatAttachmentProblem({ name: "a.pdf", type: "application/pdf", size: 12 * 1024 * 1024 + 1 })).toBe("That file is too large (12 MB at most).");
    expect(extras.chatAttachmentProblem({ name: "a.jpg", type: "image/jpeg", size: 11 * 1024 * 1024 + 1 })).toBe("That photo is too large (11 MB at most).");
    expect(extras.chatAttachmentProblem({ name: "a.csv", type: "text/csv", size: 500 })).toBeNull();
    expect(extras.chatAttachmentProblem({ name: "IMG_1.HEIC", type: "image/heic", size: 500 })).toBeNull();
  });
  it("never lets a message carry more links than its column holds (512 characters)", () => {
    const url = `https://files.invented.test/chat-files/${"x".repeat(100)}.pdf`;
    expect(extras.mediaFits([url, url, url])).toBe(true);
    expect(extras.mediaFits([url, url, url, url])).toBe(false);
  });
  it("the server stores files under their own (cleaned) name with a fixed content type", () => {
    const plan = server.chatFileStoragePlan({ filename: "Q4 Price list (final)!.XLSX", byteLength: 2048 }, 1_800_000_000_000, "abc123xyz");
    expect(plan.key).toBe(`chat-files/${(1_800_000_000_000).toString(36)}abc123xy/Q4-Price-list-final.xlsx`);
    expect(plan.contentType).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(() => server.chatFileStoragePlan({ filename: "run.html", byteLength: 10 }, 1, "a")).toThrow("Only PDF, Word, Excel, CSV and text files can be attached.");
    expect(() => server.chatFileStoragePlan({ filename: "a.pdf", byteLength: 0 }, 1, "a")).toThrow("That file is empty.");
    expect(() => server.chatFileStoragePlan({ filename: "a.pdf", byteLength: 12 * 1024 * 1024 + 1 }, 1, "a")).toThrow("That file is too large (12 MB at most).");
  });
  it("the channel, threads and private messages all accept files", () => {
    expect(page).toContain("<input ref={fileInputRef} type=\"file\" accept={CHAT_ATTACH_ACCEPT}");
    expect(page).toContain("accept={CHAT_ATTACH_ACCEPT} className=\"ccc-live-file-input\" onChange={(event) => { const file = event.target.files?.[0];");
    expect(dm).toContain("<input ref={fileRef} type=\"file\" accept={CHAT_ATTACH_ACCEPT}");
    expect(page).toContain("{files.length > 0 && <ChatFileList urls={files} />}");
    expect(page).toContain("mediaUrl: media.length ? JSON.stringify(media) : undefined,");
  });
});

describe("typing and seen", () => {
  it("names who is typing in short, plain words", () => {
    expect(extras.typingLabel([])).toBe("");
    expect(extras.typingLabel(["Bob Sample"])).toBe("Bob is typing…");
    expect(extras.typingLabel(["Bob Sample", "Cat Admin", "Bob Sample"])).toBe("Bob and Cat are typing…");
    expect(extras.typingLabel(["Bob", "Cat", "Dee"])).toBe("Several people are typing…");
    expect(html(React.createElement(extras.TypingLine, { typers: [] }))).toBe('<div class="ccc-live-typing-line" aria-live="polite"></div>');
  });
  it("says who has seen your message", () => {
    expect(extras.seenByLabel([])).toBe("");
    expect(extras.seenByLabel(["Bob"])).toBe("Seen by Bob");
    expect(extras.seenByLabel(["Bob", "Cat", "Bob"])).toBe("Seen by Bob and Cat");
    expect(extras.seenByLabel(["Bob", "Cat", "Dee"])).toBe("Seen by Bob, Cat and Dee");
    expect(extras.seenByLabel(["Bob", "Cat", "Dee", "Eve", "Fay"])).toBe("Seen by Bob, Cat and 3 others");
  });
  it("shares \"Typing…\" in a private conversation only between its two people", () => {
    expect(dm).toContain('const typingKey = identity && data ? `dm:${[identity.key, data.with.key].sort().join("::")}` : "";');
    const setTyping = router.slice(router.indexOf("  setTyping: opsChatProcedure"), router.indexOf("  getTyping: opsChatProcedure"));
    const getTyping = router.slice(router.indexOf("  getTyping: opsChatProcedure"), router.indexOf("  getTyping: opsChatProcedure") + 900);
    expect(setTyping).toContain("if (!slackChat.typingKeyAllowed(input.channelKey, identity)) return { ok: true };");
    expect(getTyping).toContain("if (!slackChat.typingKeyAllowed(input.channelKey, identity)) return { typers: [] };");
  });
  it("threads mark themselves read and show who has seen your newest reply", () => {
    expect(page).toContain("void markThreadReadAsync({ lastMessageId: threadLatestId, channel: `thread:${threadId}` })");
    expect(page).toContain("trpc.opsChat.getSeenByBulk.useQuery({ messageIds: myLastThreadReplyId ? [myLastThreadReplyId] : [], channel: `thread:${threadId ?? 0}` }");
  });
  it("private messages say \"Seen\" under your newest message once the other person has read it", () => {
    expect(dm).toContain("trpc.opsChat.directMessageSeen.useQuery({ withKey }");
    expect(dm).toContain('{seen && <p className="ccc-live-seen-by">Seen</p>}');
  });
});

describe("\"New messages\" and \"Jump to unread\"", () => {
  const messages = [{ id: 1, mine: false }, { id: 2, mine: true }, { id: 3, mine: true }, { id: 4, mine: false }, { id: 5, mine: false }];
  it("starts at the first newer message someone else wrote; nothing on first use", () => {
    expect(extras.firstUnreadMessageId(messages, 1)).toBe(4);
    expect(extras.firstUnreadMessageId(messages, 4)).toBe(5);
    expect(extras.firstUnreadMessageId(messages, 5)).toBeNull();
    expect(extras.firstUnreadMessageId(messages, null)).toBeNull();
  });
  it("shows the line and the jump button", () => {
    expect(html(React.createElement(extras.UnreadDivider))).toContain('id="ccc-live-unread-divider" role="separator" aria-label="New messages"><span>New messages</span>');
    expect(html(React.createElement(extras.JumpToUnread, { count: 1, onJump: vi.fn(), onDismiss: vi.fn() }))).toContain("1 new message · Jump to unread");
    expect(html(React.createElement(extras.JumpToUnread, { count: 4, onJump: vi.fn(), onDismiss: vi.fn() }))).toContain("4 new messages · Jump to unread");
  });
  it("fixes the line once, moves your read position only while you can see the newest message, and clears it when you send", () => {
    expect(page).toContain("if (unreadAnchorSetRef.current || !readPosition || !chatIdentity || feedLoading) return;");
    expect(page).toContain('if (document.visibilityState !== "visible" || !document.hasFocus()) return;');
    // Board numbers (owner-approved 2026-12-21): opening a board counts as seen once; afterwards only at the newest message.
    expect(page).toContain("if (!centerFeedNearBottomRef.current && !openingBoard) return;");
    expect(page).toContain('const openingBoard = layout === "board" && !openedSeenRef.current && unreadAnchorSetRef.current;');
    expect(page).toContain("{entry.message.id === unreadAnchorId && <UnreadDivider />}<LiveMessage message={entry.message}");
    const addPending = page.slice(page.indexOf("const addPendingOutgoingMessage = useCallback"), page.indexOf("const restoreFailedOutgoingMessage"));
    expect(addPending).toContain("setUnreadAnchorId(null);");
  });
});

describe("several pins", () => {
  const pins = [
    { id: 7, body: "Ann: gate code changed", messageId: 41, authorName: "Bob Sample", createdAt: 2 },
    { id: 6, body: "Holiday hours on Friday", messageId: null, authorName: "Cat Admin", createdAt: 1 },
  ];
  it("shows the newest pin with a count, each with jump and remove", () => {
    const out = html(React.createElement(extras.PinsBar, { pins, removingId: null, onJump: vi.fn(), onRemove: vi.fn() }));
    expect(out).toContain("<strong>Pinned by Bob Sample</strong>");
    expect(out).toContain('class="ccc-live-pin-jump" title="Show this message">Ann: gate code changed</button>');
    expect(out).toContain("2 pinned");
    expect(out).not.toContain("Holiday hours on Friday");
    expect(out).toContain('aria-label="Remove pin"');
    expect(html(React.createElement(extras.PinsBar, { pins: [], removingId: null, onJump: vi.fn(), onRemove: vi.fn() }))).toBe("");
  });
  it("uses the new pins list but keeps the old single-pin query for the other pages and load timing", () => {
    expect(page).toContain("trpc.opsChat.listCommandPins.useQuery(undefined, { enabled: backgroundReady");
    expect(page).toContain("const { data: activePin } = trpc.opsChat.getChannelPin.useQuery({ channel }, { enabled: backgroundReady, refetchInterval: 30_000, ...background });");
    expect(page).toContain('if (modal === "pin") addCommandPin.mutate({ body: pinBody.trim() }');
    expect(page).toContain("<PinMessageButton messageId={message.id} />");
    expect(router).toContain("body: slackChat.readPinBody(pin.body).body");
  });
});

describe("styles", () => {
  it("has a style for every new piece", () => {
    for (const selector of [".ccc-live-unread-divider", ".ccc-live-jump-unread", ".ccc-live-reaction-grid", ".ccc-live-file-chip", ".ccc-live-typing-line", ".ccc-live-seen-by", ".ccc-live-pins", ".ccc-live-link-chip", ".ccc-live-chat-code", ".ccc-live-thread-mention-picker"]) {
      expect(styles).toContain(selector);
    }
  });
});
