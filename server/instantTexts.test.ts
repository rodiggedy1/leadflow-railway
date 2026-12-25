// Instant texts (owner-approved 2026-12-22, "Approve instant texts"): a text window's history never waits for the
// profile lookups, the last text shows while the rest loads, texts are pre-loaded when the mouse rests on them, and an
// opened conversation is kept for 30 minutes. Display only. Offline: reads the source files, no network, no keys.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TEXT_HISTORY_KEEP_MS, TEXT_HISTORY_OPTIONS, TEXT_PRELOAD_DELAY_MS, TEXT_PRELOAD_FRESH_MS } from "../client/src/baseboard/textHistory";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const page = read("client/src/pages/CommandChatExactLive.tsx");
const helper = read("client/src/baseboard/textHistory.ts");
const search = read("client/src/baseboard/BoardTexts.tsx");
const drawer = page.slice(page.indexOf("export function SmsConversationDrawer"), page.indexOf("const thumbtackHistorySessionId"));

describe("instant texts", () => {
  it("1: the history is its own request, so it never waits for the booking history, team or AI-pause lookups", () => {
    expect(TEXT_HISTORY_OPTIONS.trpc.context.batch).toBe("none");
    expect(read("client/src/lib/trpcLinks.ts")).toContain('condition: op => op.context.batch === "none"');
    expect(drawer).toContain("trpc.leads.getCsConversation.useQuery(");
    expect(drawer).toContain('refetchInterval: 30_000, gcTime: 30 * 60_000, trpc: { context: { batch: "none" } } }');
  });

  it("2: while the history loads, the last text from the list shows instead of a spinner; the AI draft still reads the real history", () => {
    const preview = page.slice(page.indexOf("const previewMessage = useMemo"), page.indexOf("const smsGroups = useMemo"));
    expect(preview).toContain("conversation.lastMessageText?.trim()");
    expect(preview).toContain("displayMessages.length > 0 || !displayHistoryLoading");
    expect(page).toContain("{afterMessage => previewMessage");
    expect(page).toContain("Loading earlier texts…");
    // The reply helper and tasks keep reading the saved history, never the preview.
    expect(page).toContain("const smsConversationContext = useMemo(() => messages.filter(");
    expect(page.slice(page.indexOf("const smsConversationContext"), page.indexOf("const claudeInbound"))).not.toContain("previewMessage");
  });

  it("3: texts load ahead when the mouse rests on them (list rows and the highlighted ⌘K text), read only", () => {
    expect(TEXT_PRELOAD_DELAY_MS).toBeGreaterThanOrEqual(100);
    expect(TEXT_PRELOAD_FRESH_MS).toBe(30_000);
    expect(helper).toContain("utils.leads.getCsConversation.prefetch({ sessionId }");
    expect(helper).not.toMatch(/useMutation|\.mutate\(|sendSms|sendMessage/);
    expect(page).toContain("onPointerEnter={() => textHistory.preload(conversation.id)} onPointerLeave={textHistory.cancel}");
    expect(search).toContain("if (highlightedTextId > 0) preloadText(highlightedTextId); else cancelPreload();");
    expect(search).not.toMatch(/useMutation|sendSms|\.mutate\(/);
  });

  it("4: an opened conversation is kept 30 minutes, so opening it again shows at once and refreshes quietly", () => {
    expect(TEXT_HISTORY_KEEP_MS).toBe(30 * 60_000);
    expect(TEXT_HISTORY_OPTIONS.gcTime).toBe(TEXT_HISTORY_KEEP_MS);
    expect(drawer).toContain("gcTime: 30 * 60_000");
    expect(drawer).toContain("staleTime: 0");
  });

  it("sending is unchanged", () => {
    expect(page).toContain("const sendReply = trpc.leads.sendMessage.useMutation({");
    expect(page).toContain("void utils.leads.getCsConversation.invalidate({ sessionId: conversation.id });");
  });
});
