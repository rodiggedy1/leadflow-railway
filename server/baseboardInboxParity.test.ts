// Baseboard Inbox — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, invented data only. Fails if a function the old SMS page had, or one brought over from Command chat,
// disappears from the new Inbox, or if the copied "Get Claude draft" safety rules drift from Command chat's.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const INBOX = read("client/src/pages/Inbox.tsx");
const HOOK = read("client/src/baseboard/useInboxClaudeDraft.ts");
const MODEL = read("client/src/baseboard/inboxModel.ts");
const CMD = read("client/src/pages/CommandChatExactLive.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const PAGE = INBOX + HOOK + MODEL;

/** Each "Kept"/"Added" row of PARITY.md and the code that proves it is still on the page. */
const CHECKLIST: Array<[string, string[]]> = [
  ["Conversation list with live updates (newest 50 first, Load more, search over every conversation, opens instantly from a saved copy, 30-second backup refresh)", ["trpc.leads.listCsInbox.useQuery(", "refetchInterval: 30_000", "useOpsStream({ onLeadUpdate", "Load more conversations", "...(serverSearch ? { search: serverSearch } : {})", "readInboxCache", "writeInboxCache"]],
  ["Customer names looked up from phone numbers", ["utils.leadflowJobs.smsResolveNames.fetch"]],
  ["Search and filters, including Resolved", ["matchesSearch(conversation, search)", "matchesFilter(conversation, filter"]],
  ["\"Last agent\" on each row", ["trpc.leads.getCsInboxLastAgents.useQuery("]],
  ["Quo outgoing-text sync when a conversation opens", ["syncQuoOutbound.mutate({ sessionId: selected.id, leadPhone: selected.phone });"]],
  ["Full text history, with photos (viewer) and videos", ["trpc.leads.getCsConversation.useQuery(", "setMmsLightbox({ urls: photos", "<video controls"]],
  ["AI call cards, with recording, summary and transcript", ["proxyRecordingUrl(call.recordingUrl)", "call.transcript"]],
  ["Suggested reply: streamed, with backup, plus Insert and Regenerate", ['fetch("/api/cs-reply-stream"', "csAutoDraft.mutate(request);", "Insert into reply", "Regenerate"]],
  ["Send a reply from the line the customer last texted", ["const fromNumberId = getCsInboxReplyPhoneNumberIdForSelectedConversation(selected, conversations);"]],
  ["Internal notes", ["saveNote.mutate({ sessionId: selected.id, note: compose.trim() })"]],
  ["Resolve", ["resolveSession.mutate({ sessionId: selected.id })"]],
  ["Customer details and team details", ["<CustomerDetails ", "<TeamDetails "]],
  ["Payment link, quote and agreement missions", ["createPaymentLink.mutate(", "sendQuote.mutate(", "sendAgreement.mutate("]],
  ["Conversation actions (client and team panels)", ["<CsRightPanelClient ", "<CsRightPanelTeam "]],
  ["New message, including the AI first message", ["sendWorkspaceMessage.mutate(", "generateFirstMessage.mutate("]],
  ["World-class reply, FAQ, saved responses, objections and emoji", ["<WorldClassReplyPanel ", "<FAQPanel ", "<InsertResponseModal ", "<ObjectionsPanel ", "<Picker "]],
  ["Customer profile link", ["/admin/customer-profile?phone="]],
  ["What Instinct knows (customer card)", ["<InstinctCustomerCard sessionId={selected.id} />"]],
  ["Instinct pause switch (\"Pause AI\")", ["<InstinctPauseBar phone={selected.phone || null}"]],
  ["Get Claude draft: Use reply and Discard, same safety checks", ["useInboxClaudeDraft({", "Get Claude draft", "Getting Claude draft…", "Use reply", "Discard", "Claude alternative", "Optional · review only"]],
  ["A sent \"Use reply\" text is saved as a reviewed Claude draft", ["const claudeDraftSource = claudeDraft.forSend();", "...(claudeDraftSource ? { claudeDraftSource } : {})"]],
  ["Sender line: \"Name · Claude draft\" and \"Claude AI · Automatic\"", ['senderLabel: smsSenderLabel(message, "Agent")', "message.senderLabel ?? message.senderName"]],
  ["AI summary line", ["selectedRow.aiSummary", "AI summary"]],
  ["Text history states: \"Loading…\" and \"could not be loaded\"", ["Loading text history…", "Text history could not be loaded."]],
];

describe("Baseboard Inbox — no lost functions (PARITY.md)", () => {
  it("every Kept/Added function in the checklist is still on the page", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const snippet of evidence) expect(PAGE, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same Kept/Added functions", () => {
    // Only the Inbox part of the file (the Calls section comes after it).
    const inboxSection = PARITY.slice(0, PARITY.includes("## Calls (") ? PARITY.indexOf("## Calls (") : undefined);
    const rows = [...inboxSection.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows.slice(rows.length - CHECKLIST.length)).toEqual(CHECKLIST.map(([feature]) => feature));
    // "Not yet" rows stay visible to the owner until they are built.
    expect(PARITY).toMatch(/\| Not yet \|/);
  });

  it("the Claude draft rules are Command chat's, line for line", () => {
    for (const line of [
      "if (value.length > 0 && start === 0 && end === value.length) source = null;",
      "forSend(target: string): ClaudeDraftSource | null { return target === targetKey ? source : null; },",
      "source = target === targetKey && parsed.success ? parsed.data : null;",
      'const latest = [...history as SmsInboxMessage[]].reverse().find((message) => message && message.role === "user");',
      "return ids.length === 1 ? { providerMessageId: ids[0], ts: latest.ts, content: latest.content } : null;",
      "&& claudeReceivingPhoneNumberId === claudeSenderPhoneNumberId",
      "const claudeAlternative = trpc.madison.claudeAlternative.generate.useMutation();",
      "|| response.data.providerMessageId !== request.providerMessageId || response.data.receivingPhoneNumberId !== request.receivingPhoneNumberId",
      'setClaudeDraft({ result: { ...response.data, kind: "sms_reply" }, scopeKey: claudeDraftScope.key, epoch: claudeDraftScope.epoch });',
      "smsDraftAttribution.select({ requestId: currentClaudeDraft.requestId, kind: currentClaudeDraft.kind }, smsDraftTargetKey);",
      "Lead or conversation details changed while Claude was drafting. Your reply is unchanged. Get Claude draft again to retry.",
      "Claude draft could not be verified. Your reply is unchanged.",
      "Claude draft is unavailable. You can continue with your reply.",
    ]) {
      expect(CMD, `Command chat has: ${line}`).toContain(line);
      expect(HOOK, `Inbox has: ${line}`).toContain(line);
    }
    // Team conversations never get a draft, as in Command chat.
    expect(CMD).toContain("const claudeOrdinaryDraftVisible = !isTeamConversation && conversation.id > 0 && !leadCardPhone;");
    expect(HOOK).toContain("const claudeOrdinaryDraftVisible = Boolean(conversation) && !isTeamConversation && conversationId > 0 && !leadCardPhone;");
  });

  it("any other way of filling the reply box drops the Claude-draft marking", () => {
    for (const snippet of [
      "onInsert={text => { replaceCompose(text); setResponsesOpen(false); }}",
      "onInsert={text => { replaceCompose(text); setWorldClassOpen(false); }}",
      "setCompose={replaceCompose}",
      "claudeDraft.clear();\n    setCompose(autoDraftText);",
      'claudeDraft.clear(); setCompose(""); setComposeMode("reply");',
      "onChange={event => { claudeDraft.composer.onEdit(event.target.value); setCompose(event.target.value); }}",
    ]) expect(INBOX, snippet).toContain(snippet);
  });
});

describe("Baseboard Inbox — Claude draft marking (behaviour)", () => {
  it("only an explicit Use reply on the same conversation marks the text, and clearing or replacing all of it ends that", async () => {
    const { createSmsDraftAttributionController } = await import("../client/src/baseboard/useInboxClaudeDraft");
    const source = { requestId: "11111111-1111-4111-8111-111111111111", kind: "sms_reply" as const };
    const c = createSmsDraftAttributionController();
    c.target("conv-A");
    expect(c.forSend("conv-A")).toBeNull();
    c.select(source, "conv-B"); // a draft for another conversation is ignored
    expect(c.forSend("conv-A")).toBeNull();
    c.select({ requestId: "not-a-uuid", kind: "sms_reply" }, "conv-A"); // invalid input is ignored
    expect(c.forSend("conv-A")).toBeNull();
    c.select(source, "conv-A");
    expect(c.forSend("conv-A")).toEqual(source);
    expect(c.forSend("conv-B")).toBeNull();
    c.edit("Hi there, edited"); // editing keeps it a reviewed draft
    expect(c.forSend("conv-A")).toEqual(source);
    c.beforeReplace("Hi there", 0, 3); // partial selection keeps it
    expect(c.forSend("conv-A")).toEqual(source);
    c.beforeReplace("Hi there", 0, 8); // replacing all of it ends it
    expect(c.forSend("conv-A")).toBeNull();
    c.select(source, "conv-A");
    c.edit("   "); // emptying the box ends it
    expect(c.forSend("conv-A")).toBeNull();
    c.select(source, "conv-A");
    c.target("conv-B"); // switching conversation ends it
    expect(c.forSend("conv-B")).toBeNull();
  });

  it("sender line matches Command chat's labels", async () => {
    const { toThreadMessages } = await import("../client/src/baseboard/inboxModel");
    const reviewed = { version: 1, generator: "claude", mode: "human_reviewed", requestId: "11111111-1111-4111-8111-111111111111", kind: "sms_reply", reviewedBy: "Invented Agent" };
    const automatic = { version: 1, generator: "claude", mode: "automatic", workflow: "thumbtack_first_response", receiptId: 5, providerMessageId: "AC1" };
    const labels = toThreadMessages([
      { role: "assistant", content: "a", senderName: "Invented Agent", smsProvenance: reviewed },
      { role: "assistant", content: "b", opMsgId: "AC1", smsProvenance: automatic },
      { role: "assistant", content: "c", senderName: "Invented Agent" },
      { role: "assistant", content: "d" },
      { role: "user", content: "e", senderName: "Customer" },
    ]).map((message) => message.senderLabel);
    expect(labels).toEqual(["Invented Agent · Claude draft", "Claude AI · Automatic", "Invented Agent", "Agent", undefined]);
  });
});
