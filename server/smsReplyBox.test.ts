// Text reply box (owner-approved 2026-12-22, "make it worldclass"): the new look must keep every button and function
// of the reply drawer, change nothing about sending, and leave the old dark Command Chat look as it was. Offline only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isLongSms, smsCountLabel, smsDayLabel, smsGroupFlags, smsSegments } from "../client/src/components/smsReplyBox";

const PAGE = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
const CSS = readFileSync(new URL("../client/src/components/sms-reply-box.css", import.meta.url), "utf8");
const HELPERS = readFileSync(new URL("../client/src/components/smsReplyBox.ts", import.meta.url), "utf8");
const DRAWER = PAGE.slice(PAGE.indexOf("export function SmsConversationDrawer("), PAGE.indexOf("\n}\n", PAGE.indexOf("export function SmsConversationDrawer(")));

const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime();
const NOW = at(2026, 11, 22, 12);

describe("text reply box helpers", () => {
  it("names days plainly", () => {
    expect(smsDayLabel(at(2026, 11, 22, 8), NOW)).toBe("Today");
    expect(smsDayLabel(at(2026, 11, 21, 23, 59), NOW)).toBe("Yesterday");
    expect(smsDayLabel(at(2026, 11, 18, 9), NOW)).toBe("Fri, Dec 18");
    expect(smsDayLabel(at(2025, 10, 3, 9), NOW)).toBe("Nov 3, 2025");
  });

  it("groups texts from the same sender within 5 minutes, and starts a new group on a new day or sender", () => {
    const flags = smsGroupFlags([
      { sender: "in", ts: at(2026, 11, 21, 18, 5) },
      { sender: "in", ts: at(2026, 11, 21, 18, 6) },
      { sender: "out:Diane", ts: at(2026, 11, 21, 18, 20) },
      { sender: "out:Diane", ts: at(2026, 11, 21, 18, 30) },
      { sender: "out:Diane", ts: at(2026, 11, 22, 8, 0) },
      { sender: "in" },
    ], NOW);
    expect(flags.map(f => f.day)).toEqual(["Yesterday", null, null, null, "Today", null]);
    expect(flags.map(f => f.start)).toEqual([true, false, true, true, true, true]);
    expect(flags.map(f => f.end)).toEqual([false, true, true, true, true, true]);
  });

  it("counts characters and texts the way phones split them", () => {
    expect(smsSegments("")).toEqual({ chars: 0, parts: 0 });
    expect(smsSegments("a".repeat(160))).toEqual({ chars: 160, parts: 1 });
    expect(smsSegments("a".repeat(161))).toEqual({ chars: 161, parts: 2 });
    expect(smsSegments("a".repeat(306)).parts).toBe(2);
    expect(smsSegments("a".repeat(307)).parts).toBe(3);
    expect(smsSegments("Hi 👋").parts).toBe(1);
    expect(smsSegments(`${"a".repeat(70)}👋`).parts).toBe(2);
    expect(smsCountLabel("Hello")).toBe("5 characters · 1 text");
    expect(smsCountLabel("")).toBe("");
  });

  it("folds only long texts", () => {
    expect(isLongSms("Tuesday works!")).toBe(false);
    expect(isLongSms("x".repeat(421))).toBe(true);
    expect(isLongSms("a\nb\nc\nd\ne\nf\ng\nh\ni")).toBe(true);
    expect(isLongSms(null)).toBe(false);
  });

  it("the helpers are display only (no server, no sending)", () => {
    expect(HELPERS).not.toMatch(/trpc|fetch\(|import /);
  });
});

describe("text reply box keeps every function", () => {
  it("header: Quote, Lead details, close, and a copyable number", () => {
    expect(DRAWER).toContain('className="ccc-live-sms-drawer-quote"');
    expect(DRAWER).toContain("onClick={openQuoteAssistant} disabled={prepareQuoteAssistant.isPending}>");
    expect(DRAWER).toContain('title="View lead details" onClick={() => onOpenLeadDetails(lead)}><Eye /><span className="ccc-live-sms-drawer-btn-label">Lead</span>');
    expect(DRAWER).toContain('<span className="ccc-live-sms-drawer-btn-label">Quote</span>');
    expect(DRAWER).toMatch(/aria-label="Close[^"]*"[^>]*onClick=\{onClose\}|onClick=\{onClose\}[^>]*aria-label="Close/);
    expect(DRAWER).toContain('className="ccc-live-sms-copy" title="Copy number" onClick={() => copyCustomerPhone(conversation.leadPhone!)}>{conversation.leadPhone}</button>');
    expect(DRAWER).toContain("navigator.clipboard?.writeText(phone)");
  });

  it("context: What Instinct knows, AI summary, team schedule", () => {
    expect(DRAWER).toContain("<InstinctCustomerCard sessionId=");
    expect(DRAWER).toContain("conversation.aiSummary?.trim() &&");
    expect(DRAWER).toContain("ccc-live-sms-team-schedule");
  });

  it("thread: same text, English line, photos, tasks, and the new day line / grouping / fold", () => {
    // Staging's drawer predates the English line under Spanish texts; the text itself is unchanged.
    expect(DRAWER).toContain("<p>{renderMessageBody(message.content)}</p>}{longText && <button");
    expect(DRAWER).toContain("<SmsMessageMedia urls={attachments} onOpenPhoto={setSmsPhotoViewer} />");
    expect(DRAWER).toContain("afterMessage(");
    expect(DRAWER).toContain('<div className="ccc-live-sms-day" role="separator">{group.day}</div>');
    expect(DRAWER).toContain('"Show less" : "Show full message"');
    expect(DRAWER).toContain('className="ccc-live-sms-jump" onClick={jumpToLatest}');
    // Instinct's texts (saved as "Instinct") and automatic first replies get the AI look; nothing else changes.
    expect(DRAWER).toContain('outgoing && (automaticSender || senderName === "Instinct") ? " is-ai" : ""');
  });

  it("bottom: AI pause line, Claude draft (Get / Use reply / Discard + shortcut), typing box and send are unchanged", () => {
    expect(DRAWER).toContain("<InstinctPauseBar phone={instinctPausePhone} hasDraft={draft.trim().length > 0} />");
    expect(DRAWER.match(/onClick=\{\(\) => void generateClaudeDraft\(\)\}/g)).toHaveLength(2);
    expect(DRAWER).toContain("onClick={useClaudeReply}><Pencil />Use reply</button>");
    expect(DRAWER).toContain('onClick={() => setClaudeDraft(null)}>Discard</button>');
    expect(DRAWER).toContain('if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); }');
    expect(DRAWER).toContain('placeholder="Write a text reply…" /><button type="button" disabled={!draft.trim() || sendReply.isPending || sendWorkspaceMessage.isPending}');
    expect(DRAWER).toContain("{draft && <span className=\"ccc-live-sms-count\">{smsCountLabel(draft)}</span>}");
    expect(DRAWER).toContain("<QuoteAssistantModal");
    // Sending is the same two calls as before.
    expect(DRAWER).toContain("sendWorkspaceMessage.mutate({ phone: leadCardPhone, message, name: conversation.leadName ?? undefined, ...(claudeDraftSource ? { claudeDraftSource } : {}) });");
    expect(DRAWER).toContain('source: "cs_inbox",');
  });
});

describe("text reply box styles", () => {
  const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map(rule => rule.trim()).filter(rule => rule && !rule.startsWith("@media"));
  it("the new look applies only to the light boards/Leads drawer", () => {
    const [darkHide, darkCopy, ...light] = rules;
    expect(darkHide.replace(/\s+/g, " ")).toBe(".ccc-live-sms-day, .ccc-live-sms-time, .ccc-live-sms-tools, .ccc-live-sms-claude-quick, .ccc-live-sms-jump, .ccc-live-sms-more, .ccc-live-sms-drawer-btn-label { display: none;");
    expect(darkCopy.startsWith(".ccc-live-sms-drawer > header .ccc-live-sms-copy {")).toBe(true);
    for (const rule of light) {
      const selectors = rule.slice(0, rule.indexOf("{")).split(",").map(s => s.trim()).filter(Boolean);
      for (const selector of selectors) expect(selector.startsWith(".bb-root.bb-leads-text.ccc-live aside.ccc-live-sms-drawer")).toBe(true);
    }
  });
  it("team texts are solid green, Instinct texts pale green", () => {
    expect(CSS).toContain(".ccc-live-sms-message.is-outgoing p { background: #315a49; color: #ffffff; }");
    expect(CSS).toContain(".ccc-live-sms-message.is-outgoing.is-ai p { background: #e5ede7; color: #242522; }");
  });
  it("the page loads the new styles", () => {
    expect(PAGE).toContain('import "@/components/sms-reply-box.css";');
  });
});
