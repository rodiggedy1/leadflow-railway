// Instant send (owner-approved 2026-12-22, "it should be instant"): a text shows in the conversation the moment Send is
// pressed, the box empties at once, "Sending…" sits under it until Quo takes it, and a text that couldn't be sent says
// "Not sent" with its words back in the box. Screen only: the server send, Quo, wording and from-number are unchanged.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NOT_SENT_NOTICE, SAME_TEXT_MS, SEND_STATE_LABEL, newSentText, restoreDraft, sendOutcome, sendStateFor, withSendResult,
} from "../client/src/baseboard/sendingTexts";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const LIVE = read("client/src/pages/CommandChatExactLive.tsx");
const DRAWER = LIVE.slice(LIVE.indexOf("export function SmsConversationDrawer"), LIVE.indexOf("function LiveThreadEntry"));
const INBOX = read("client/src/pages/Inbox.tsx");
const ROUTERS = read("server/routers.ts");

describe("sending-text rules", () => {
  it("a new text starts as Sending… and keeps its own words, time and conversation", () => {
    const sent = newSentText("41", "On our way", 1_000);
    expect(sent).toMatchObject({ sessionKey: "41", content: "On our way", ts: 1_000, state: "sending" });
    expect(newSentText("41", "On our way", 1_000).id).not.toBe(sent.id);
    expect(SEND_STATE_LABEL).toEqual({ sending: "Sending…", failed: "Not sent" });
  });

  it("the label shows on the matching text in the same conversation, also once the saved copy replaces it", () => {
    const sends = [newSentText("41", "See you at 9", 10_000)];
    expect(sendStateFor(sends, "41", { content: "See you at 9", ts: 10_000 })).toBe("sending");
    // The server's saved copy has its own time, a moment later.
    expect(sendStateFor(sends, "41", { content: "See you at 9", ts: 11_200 })).toBe("sending");
    expect(sendStateFor(sends, "42", { content: "See you at 9", ts: 10_000 })).toBeNull();
    expect(sendStateFor(sends, "41", { content: "See you at 10", ts: 10_000 })).toBeNull();
    // An older identical text from earlier in the day gets no label.
    expect(sendStateFor(sends, "41", { content: "See you at 9", ts: 10_000 - SAME_TEXT_MS - 1 })).toBeNull();
  });

  it("sent: the label goes; not sent: it says Not sent; other texts are untouched", () => {
    const first = newSentText("41", "One", 1_000);
    const second = newSentText("41", "Two", 2_000);
    const afterSent = withSendResult([first, second], first.id, "sent");
    expect(afterSent).toEqual([second]);
    const afterFail = withSendResult([first, second], second.id, "failed");
    expect(afterFail.map((send) => send.state)).toEqual(["sending", "failed"]);
    expect(sendStateFor(afterFail, "41", { content: "Two", ts: 2_000 })).toBe("failed");
  });

  it("reads the server's answer the same way the old screen did", () => {
    expect(sendOutcome({ success: true, smsSent: true })).toBe("sent");
    expect(sendOutcome({ success: true, ts: 1, sessionId: 3 } as never)).toBe("sent");
    expect(sendOutcome({ success: true, smsSent: false })).toBe("failed");
    expect(sendOutcome({ success: false })).toBe("failed");
    expect(sendOutcome({ success: true, smsSent: false, duplicate: true })).toBe("sent");
    expect(sendOutcome(undefined)).toBe("failed");
  });

  it("words that weren't sent go back in an empty box, never over something new", () => {
    expect(restoreDraft("", "Running late")).toBe("Running late");
    expect(restoreDraft("  ", "Running late")).toBe("Running late");
    expect(restoreDraft("Next text", "Running late")).toBe("Next text");
    expect(NOT_SENT_NOTICE).toContain("Text not sent");
  });
});

describe("text window (boards, ⌘K, Leads)", () => {
  it("shows the text and empties the box before the server answers", () => {
    const submit = DRAWER.slice(DRAWER.indexOf("  const submit = () => {"), DRAWER.indexOf("  // Typing speed (owner-approved 2026-12-12)"));
    const shown = submit.indexOf("setConfirmedOutgoing((current) => [...current, { role: \"assistant\", content: message");
    const cleared = submit.indexOf('setDraft("");');
    const request = submit.indexOf("if (leadCardPhone) {");
    expect(shown).toBeGreaterThan(0);
    expect(cleared).toBeGreaterThan(0);
    expect(shown).toBeLessThan(request);
    expect(cleared).toBeLessThan(request);
    expect(submit).toContain("setSends((current) => [...current, sent]);");
  });

  it("sends exactly as before: same two calls, same number choice, same source", () => {
    expect(DRAWER).toContain("const variables = { phone: leadCardPhone, message, name: conversation.leadName ?? undefined, ...(claudeDraftSource ? { claudeDraftSource } : {}) };");
    expect(DRAWER).toContain('const variables = { sessionId: conversation.id, message, fromNumberId: getCsInboxReplyPhoneNumberIdForSelectedConversation(conversation, conversations), source: "cs_inbox" as const, ...(claudeDraftSource ? { claudeDraftSource } : {}) };');
    expect(DRAWER.match(/sendReply\.mutate\(/g)).toHaveLength(1);
    expect(DRAWER.match(/sendWorkspaceMessage\.mutate\(/g)).toHaveLength(1);
  });

  it("Not sent: label, words back in the box for the same conversation, a notice", () => {
    // Every send's own answer settles its own label, even with several texts on their way at once.
    expect(DRAWER).toContain("finishSend(variables, sendOutcome(result), Boolean(result.duplicate));");
    expect(DRAWER).toContain("finishSend(variables, sendOutcome(result));");
    expect(DRAWER.match(/onError: \(_error, variables\) => finishSend\(variables, "failed"\),/g)).toHaveLength(2);
    expect(DRAWER).toContain("if (composerIdentity.current === sent.sentIn && restoreDraft(draftNow.current, variables.message) === variables.message) {");
    expect(DRAWER).toContain("if (sent.claudeDraftSource) smsDraftAttribution.select(sent.claudeDraftSource, sent.target);");
    expect(DRAWER).toContain("onNotice(NOT_SENT_NOTICE);");
    expect(DRAWER).toContain('{sendState && <small className={`ccc-live-sms-send-state is-${sendState}`} role="status">{SEND_STATE_LABEL[sendState]}</small>}');
  });

  it("Send never waits for an earlier text", () => {
    expect(DRAWER).toContain('<button type="button" disabled={!draft.trim()} aria-label="Send text reply" onClick={submit}><Send /></button>');
    expect(DRAWER).not.toContain("sendReply.isPending");
    expect(DRAWER).not.toContain("sendWorkspaceMessage.isPending");
  });
});

describe("Inbox page", () => {
  it("shows the text and empties the box before the server answers", () => {
    const submit = INBOX.slice(INBOX.indexOf("  const sendCurrent = () => {"), INBOX.indexOf("  const saveCurrentNote"));
    expect(submit.indexOf("showSentText(sessionId, message, sent.ts);")).toBeGreaterThan(0);
    expect(submit.indexOf('setCompose("");')).toBeLessThan(submit.indexOf("sendMessage.mutate("));
    expect(submit.indexOf("showSentText(sessionId, message, sent.ts);")).toBeLessThan(submit.indexOf("sendMessage.mutate("));
    expect(submit).toContain('const variables = { sessionId, message, fromNumberId, source: "cs_inbox" as const, ...(claudeDraftSource ? { claudeDraftSource } : {}) };');
    expect(INBOX).toContain("onSuccess: (result, variables) => finishSend(variables, sendOutcome(result), Boolean(result.duplicate)),");
    expect(INBOX).toContain('onError: (_error, variables) => finishSend(variables, "failed"),');
    expect(INBOX).toContain("if (selectedIdRef.current === variables.sessionId && restoreDraft(composeNow.current, variables.message) === variables.message) {");
    expect(INBOX).toContain("if (variables.claudeDraftSource) claudeDraft.restore(variables.claudeDraftSource);");
    expect(INBOX).toContain("toast.error(NOT_SENT_NOTICE);");
  });

  it("labels the text and never locks Send while a text is going out", () => {
    expect(INBOX).toContain('{sendState && <small className={`bb-send-state${sendState === "failed" ? " bb-failed" : ""}`} role="status">{SEND_STATE_LABEL[sendState]}</small>}');
    expect(INBOX).not.toContain("sendMessage.isPending");
    expect(INBOX).toContain(': !compose.trim()}>{composeMode === "note" && saveNote.isPending ? "…" : "↑"}</button>');
  });
});

describe("unchanged", () => {
  it("the server send keeps its duplicate protection and Quo send", () => {
    expect(ROUTERS).toContain("smsSent: false, duplicate: true");
    expect(read("client/src/components/sms-reply-box.css")).toContain(".ccc-live-sms-send-state.is-failed");
    expect(read("client/src/baseboard/baseboard-inbox-thread.css")).toContain(".bb-send-state.bb-failed");
  });
});
