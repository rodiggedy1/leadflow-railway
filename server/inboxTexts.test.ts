// Inbox conversation (owner-approved 2026-12-22, "Approve option B"): the same speed and look as the text window on the
// boards and Leads, keeping every Inbox tool. Display and loading order only: nothing is sent, saved or changed.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const INBOX = read("client/src/pages/Inbox.tsx");
const INBOX_CSS = read("client/src/baseboard/baseboard-inbox-thread.css");
const DRAWER_CSS = read("client/src/components/sms-reply-box.css");

/** The declarations of the first rule whose selector ends with `suffix` (after the file's scope prefix). */
function declarations(css: string, prefix: string, suffix: string): Record<string, string> {
  const escaped = (prefix + suffix).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`));
  if (!match) throw new Error(`no rule for ${suffix}`);
  return Object.fromEntries(match[1].split(";").map((part) => part.split(":").map((s) => s.trim())).filter((pair) => pair[0]).map(([k, ...v]) => [k, v.join(":")]));
}
const drawer = (suffix: string) => declarations(DRAWER_CSS, ".bb-root.bb-leads-text.ccc-live aside.ccc-live-sms-drawer ", suffix);
const inbox = (suffix: string) => declarations(INBOX_CSS, ".bb-root .bb-inbox-thread ", suffix);

describe("Inbox texts open as fast as the text window", () => {
  it("the history is its own request, kept 30 minutes, refreshed quietly", () => {
    expect(INBOX).toContain('import { TEXT_HISTORY_OPTIONS, usePreloadTextHistory } from "@/baseboard/textHistory";');
    expect(INBOX).toMatch(/trpc\.leads\.getCsConversation\.useQuery\(\{ sessionId: selected\?\.id \?\? 0 \}, \{ enabled: !!selected, staleTime: 0, refetchOnWindowFocus: false, refetchInterval: 30_000, \.\.\.TEXT_HISTORY_OPTIONS \}\)/);
  });

  it("shows the last text at once while the rest loads; drafts and tools never use the preview", () => {
    expect(INBOX).toContain("const previewMessage = selected && detailLoading && !renderableTimeline.length && selected.lastMessage.trim()");
    expect(INBOX).toContain("Loading earlier texts…");
    expect(INBOX).toContain('{previewMessage.out ? "Last text sent"');
    expect(INBOX).toContain("const smsConversationContext = useMemo(() => detailMessages.slice(-5)");
    expect(INBOX).toContain("messages={detailMessages}");
    // The old states stay for a conversation with no last text, an error or no texts.
    expect(INBOX).toContain('{!renderableTimeline.length && !previewMessage && (detailLoading ? <BbLoadingRows label="Loading text history…"');
  });

  it("resting the mouse on (or tabbing to) a row loads it ahead, read only", () => {
    expect(INBOX).toContain("onPointerEnter={() => textHistory.preload(conversation.id)} onPointerLeave={textHistory.cancel} onFocus={() => textHistory.preload(conversation.id)}");
    const helper = read("client/src/baseboard/textHistory.ts");
    expect(helper).toContain("utils.leads.getCsConversation.prefetch(");
    expect(helper).not.toMatch(/\.mutate|useMutation\(/);
  });
});

describe("Inbox texts look like the text window", () => {
  it("groups texts with the text window's helper: one name and time per run, a line for each day", () => {
    expect(INBOX).toContain('import { smsGroupFlags } from "@/components/smsReplyBox";');
    expect(INBOX).toContain("const timelineGroups = useMemo(() => smsGroupFlags(");
    expect(INBOX).toContain('<div className="bb-msg-day" role="separator"');
    expect(INBOX).toContain("{group && group.end && !group.start && time ? <time>{time}</time> : null}");
    expect(INBOX).toContain('<SenderFace name={faceName} photoUrl={automatic ? null : agentPhotoMap[faceName] ?? null} />');
    expect(INBOX).not.toContain("bb-stamp");
  });

  it("uses the text window's colours and sizes (bubbles, day line, sender photo, time)", () => {
    const pairs: [string, string, string[]][] = [
      [".ccc-live-sms-message p", ".bb-msg p", ["padding", "border-radius", "background", "color", "font-size", "line-height"]],
      [".ccc-live-sms-message.is-outgoing p", ".bb-msg.bb-out p", ["background", "color"]],
      [".ccc-live-sms-message.is-outgoing.is-ai p", ".bb-msg.bb-out.bb-ai p", ["background", "color"]],
      [".ccc-live-sms-message.is-group-end:not(.is-outgoing) p", ".bb-msg.bb-gend:not(.bb-out) p", ["border-bottom-left-radius"]],
      [".ccc-live-sms-message.is-outgoing.is-group-end p", ".bb-msg.bb-out.bb-gend p", ["border-bottom-right-radius"]],
      [".ccc-live-sms-message > small", ".bb-msg > small", ["margin", "color", "font-size", "font-weight"]],
      [".ccc-live-sms-message:not(.is-group-start)", ".bb-msg:not(.bb-gstart)", ["margin-top"]],
      [".ccc-live-sms-message", ".bb-msg", ["max-width"]],
      [".ccc-live-sms-day", ".bb-msg-day", ["gap", "margin", "color", "font-size", "font-weight", "letter-spacing"]],
      [".ccc-live-sms-time", ".bb-msg > time", ["margin", "color", "font-size"]],
      [".ccc-live-sms-messages", ".bb-thread-feed", ["gap", "padding", "background"]],
    ];
    for (const [drawerRule, inboxRule, props] of pairs) {
      const a = drawer(drawerRule);
      const b = inbox(inboxRule);
      for (const prop of props) expect(b[prop], `${inboxRule} ${prop}`).toBe(a[prop]);
    }
    // The sender photo matches the light text window's (baseboard-leads-text.css).
    const leads = read("client/src/baseboard/baseboard-leads-text.css");
    expect(leads).toContain(".ccc-live-sms-outbound-avatar { width: 22px; height: 22px; border-color: #dce7dc; background: #f5f8f5; color: #315a49; font-size: 9px; }");
    for (const value of ["width: 22px", "height: 22px", "border: 1px solid #dce7dc", "background: #f5f8f5", "color: #315a49", "font-size: 9px"]) expect(inbox(".bb-msg-face")).toMatchObject({ [value.split(":")[0]]: value.split(": ")[1] });
  });

  it("is scoped to the Inbox conversation only", () => {
    expect(INBOX).toContain('<section className="bb-thread bb-inbox-thread" aria-label="Message thread">');
    expect(INBOX).toContain('import "@/baseboard/baseboard-inbox-thread.css";');
    for (const line of INBOX_CSS.split("\n").filter((l) => l.includes("{") && !l.trim().startsWith("@media"))) {
      expect(line.trim().startsWith(".bb-root .bb-inbox-thread ")).toBe(true);
    }
  });
});

describe("Inbox sending and tools are unchanged", () => {
  it("keeps the same send, note, resolve and AI calls and every tool", () => {
    for (const call of ["trpc.leads.sendMessage.useMutation(", "trpc.opsChat.addCsInbox2Note.useMutation(", "trpc.leads.resolveSession.useMutation(", "trpc.opsChat.csReply.useMutation("]) expect(INBOX).toContain(call);
    for (const tool of ["Internal note", "Suggest a reply</button>", "FAQ</button>", "Saved responses</button>", "Objections</button>", "Emoji</button>", "Get Claude draft", "<InstinctPauseBar", "<InstinctCustomerCard"]) expect(INBOX).toContain(tool);
    expect(INBOX).toContain('if (event.key === "Enter" && (event.metaKey || event.ctrlKey))');
  });
});
