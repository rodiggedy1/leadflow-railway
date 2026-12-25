// Baseboard Inbox (/admin/sms), owner-approved 2026-12-17. Offline, invented data, no backend.
// Checks: (1) the conversation rules are byte-for-byte the ones the previous page used, (2) the new page calls the
// same server endpoints with the same arguments as before, (3) the list renders real rows in the prototype layout
// with the prototype's filters, and (4) opening the page only reads data (sending needs a person to press Send).
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

(globalThis as any).React = React;

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const OLD = read("client/src/pages/SmsExactLive.tsx");
const NEW = read("client/src/pages/Inbox.tsx");
const MODEL = read("client/src/baseboard/inboxModel.ts");

const NOW = Date.now();
const hist = (...m: Array<[string, string, number]>) => JSON.stringify(m.map(([role, content, ago]) => ({ role, content, ts: NOW - ago * 60_000 })));
const ROWS = [
  { id: 1, leadName: "Invented Alpha", leadPhone: "+12025550001", messageHistory: hist(["user", "Is Thursday ok?", 90], ["assistant", "Yes, see you then.", 80]), hasUnanswered: false, lastSenderRole: "assistant", lastMsgTs: NOW - 80 * 60_000, lastCustomerMessageTs: NOW - 90 * 60_000, csStatusTier: "regular", messageCount: 2, createdAt: NOW - 9e8, latestInteractionType: "sms", personType: "customer" },
  { id: 2, leadName: "Invented Bravo", leadPhone: "+12025550002", messageHistory: hist(["user", "How much for a deep clean?", 5]), hasUnanswered: true, lastSenderRole: "user", lastMsgTs: NOW - 5 * 60_000, lastCustomerMessageTs: NOW - 5 * 60_000, csStatusTier: "hot_lead", messageCount: 1, createdAt: NOW - 5 * 60_000, latestInteractionType: "sms", personType: "customer" },
  { id: 3, leadName: "Invented Team", leadPhone: "+12025550003", csQueue: "Teams", messageHistory: hist(["user", "Running 20 minutes late", 300]), hasUnanswered: true, lastSenderRole: "user", lastMsgTs: NOW - 300 * 60_000, lastCustomerMessageTs: NOW - 300 * 60_000, csStatusTier: null, messageCount: 4, createdAt: NOW - 9e8, latestInteractionType: "sms", personType: "team" },
  { id: 4, leadName: "Invented Resolved", leadPhone: "+12025550004", messageHistory: hist(["user", "All good, thanks", 600]), hasUnanswered: false, lastSenderRole: "user", lastMsgTs: NOW - 600 * 60_000, csResolvedAt: new Date(NOW - 500 * 60_000).toISOString(), csStatusTier: null, messageCount: 3, createdAt: NOW - 9e8, latestInteractionType: "sms", personType: "customer" },
];

const queries: Array<{ name: string; input: unknown }> = [];
const mutationHooks: string[] = [];
const mutate = vi.fn();
const FIXTURES: Record<string, unknown> = {
  "agents.me": { id: 1, name: "Test Owner", isAdmin: true, pagePermissions: null },
  "leads.listCsInbox": ROWS,
  "opsChat.getAllAgentPhotoMap": { photos: {} },
  "leads.getCsInboxLastAgents": { 1: "Invented Agent" },
  "leads.getUnansweredCsCount": { count: 2 },
};

function fakeTrpc(path: string[] = []): unknown {
  return new Proxy(() => undefined, {
    get(_target, key: string) {
      if (key === "useQuery") {
        return (input: unknown) => {
          const name = path.join(".");
          queries.push({ name, input });
          return { data: FIXTURES[name], isLoading: false, isError: false, isFetching: false, refetch: () => undefined };
        };
      }
      if (key === "useMutation") return () => { mutationHooks.push(path.join(".")); return { mutate, mutateAsync: mutate, isPending: false }; };
      if (key === "useUtils" || key === "useContext") return () => fakeTrpc([]);
      if (key === "fetch") return async () => ({});
      if (key === "then") return undefined;
      return fakeTrpc([...path, key]);
    },
  });
}

vi.mock("@/lib/trpc", () => ({ trpc: fakeTrpc() }));
vi.mock("@/components/NotificationBell", () => ({ default: () => React.createElement("span", { "data-bell": "existing" }) }));
vi.mock("@/hooks/useOpsStream", () => ({ useOpsStream: () => undefined }));
vi.mock("@emoji-mart/react", () => ({ default: () => null }));
vi.mock("@emoji-mart/data", () => ({ default: {} }));
for (const panel of ["FAQPanel", "ObjectionsPanel", "WorldClassReplyPanel", "InsertResponseModal", "CsRightPanelClient", "CsRightPanelTeam"]) {
  vi.doMock(`@/components/${panel}`, () => ({ default: () => null }));
}

/** Source of a top-level `function name(...) {...}` declaration (up to the next top-level declaration). */
function functionSource(source: string, name: string) {
  const start = source.search(new RegExp(`^(export )?function ${name}\\(`, "m"));
  expect(start, `function ${name} not found`).toBeGreaterThanOrEqual(0);
  const rest = source.slice(start);
  const end = rest.slice(1).search(/^(export |function |const |type |\/\*)/m);
  return rest.slice(0, end < 0 ? undefined : end + 1).replace(/^export /, "").trim();
}
const trpcCalls = (source: string, hook: "useQuery" | "useMutation") => [...new Set([...source.matchAll(new RegExp(`trpc\\.([\\w.]+)\\.${hook}\\(`, "g"))].map((m) => m[1]))].sort();

describe("Baseboard Inbox — same rules and same server calls as the previous page", () => {
  it("copies the conversation, lane and media helpers unchanged", () => {
    for (const name of ["customerPortraitFor", "mediaDisplayUrl", "isVideoMedia", "imageMediaUrls", "isTeamMember", "relativeTime", "conversationTime", "getCreatedTimestamp", "getLane"]) {
      expect(functionSource(MODEL, name), name).toBe(functionSource(OLD, name));
    }
    // toConversation now builds messages with the shared toThreadMessages helper; the mapping itself is unchanged.
    const oldMap = OLD.match(/messages: rawMessages\.map\(message => \(\{([\s\S]*?)\}\)\),/)![1].replace(/\s+/g, " ");
    // The one addition (owner, 2026-12-17) is Command chat's sender line (senderLabel); everything else is unchanged.
    const added = /\n\s+\/\/ Same sender line as Command chat[^\n]*\n[^\n]*\n\s+\.\.\.\(message\.role === "assistant" \? \{ senderLabel: smsSenderLabel\(message, "Agent"\) \} : \{\}\),/;
    expect(MODEL).toMatch(added);
    const newMap = MODEL.match(/return rawMessages\.map\(message => \(\{([\s\S]*?)\}\)\);/)![1].replace(added, "").replace(/\s+/g, " ");
    expect(newMap).toBe(oldMap);
    const strip = (s: string) => s.replace(/messages: [^\n]*\n(\s+sender[^\n]*\n)?[\s\S]*?\}\)\),\n|messages: toThreadMessages\(rawMessages\),\n/, "").replace(/\s+/g, " ");
    expect(strip(functionSource(MODEL, "toConversation"))).toBe(strip(functionSource(OLD, "toConversation")));
    for (const constant of ["CUSTOMER_PORTRAITS", "QUOTE_BASE_PRICE", "QUOTE_BATH_PRICE", "QUOTE_SERVICE_SURCHARGES", "QUOTE_SERVICE_TYPES", "QUOTE_BATH_OPTIONS", "QUOTE_EXTRA_KEYS"]) {
      const line = (s: string) => s.match(new RegExp(`const ${constant}[^=]*=([\\s\\S]*?);\\n`))![1].trim();
      expect(line(MODEL), constant).toBe(line(OLD));
    }
  });

  it("uses the same queries and actions as the previous page, plus only Command chat's Claude draft", () => {
    const HOOK = read("client/src/baseboard/useInboxClaudeDraft.ts");
    const CMD = read("client/src/pages/CommandChatExactLive.tsx");
    expect(trpcCalls(NEW + HOOK, "useQuery")).toEqual(trpcCalls(OLD, "useQuery"));
    const extra = trpcCalls(NEW + HOOK, "useMutation").filter((name) => !trpcCalls(OLD, "useMutation").includes(name));
    expect(trpcCalls(OLD, "useMutation").every((name) => trpcCalls(NEW + HOOK, "useMutation").includes(name))).toBe(true);
    expect(extra).toEqual(["madison.claudeAlternative.generate"]);
    for (const name of extra) expect(trpcCalls(CMD, "useMutation"), `Command chat also calls ${name}`).toContain(name);
  });

  it("keeps the exact send, note, resolve, sync, payment, quote and AI-draft calls", () => {
    for (const snippet of [
      "const fromNumberId = getCsInboxReplyPhoneNumberIdForSelectedConversation(selected, conversations);",
      "saveNote.mutate({ sessionId: selected.id, note: compose.trim() })",
      "resolveSession.mutate({ sessionId: selected.id })",
      "syncQuoOutbound.mutate({ sessionId: selected.id, leadPhone: selected.phone });",
      'fetch("/api/cs-reply-stream", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(request), signal: controller.signal })',
      "csAutoDraft.mutate(request);",
      "createPaymentLink.mutate({ message: `Send payment link to ${conversation.name}`, resolvedClientPhone: conversation.phone, resolvedPaymentLink: true, resolvedClientName: conversation.name });",
      "sendQuote.mutate({ missionId: 0, sessionId: conversation.id, text: quoteText.trim() })",
      "sendAgreement.mutate({ missionId: 0, sessionId: conversation.id, text: agreementText.trim() })",
      "sendWorkspaceMessage.mutate({ phone: phone.trim(), message: message.trim(), name: name.trim() || undefined });",
      "generateFirstMessage.mutate({ bookingDetails: leadDetails.trim() });",
    ]) {
      expect(OLD, `old page has: ${snippet}`).toContain(snippet);
      expect(NEW, `new page has: ${snippet}`).toContain(snippet);
    }
    // The only addition to the send: the "Use reply" marking Command chat sends with a Claude draft (owner, 2026-12-17).
    expect(OLD).toContain('sendMessage.mutate({ sessionId: selected.id, message: compose.trim(), fromNumberId, source: "cs_inbox" });');
    // Instant send (owner-approved 2026-12-22): the same send details, now shown on screen before the call goes out.
    expect(NEW).toContain('const sessionId = selected.id;\n    const message = compose.trim();');
    expect(NEW).toContain('const variables = { sessionId, message, fromNumberId, source: "cs_inbox" as const, ...(claudeDraftSource ? { claudeDraftSource } : {}) };');
    expect(NEW).toContain("sendMessage.mutate(variables);");
    // The previous page stays in the repo for rollback; /admin/sms now opens the new page.
    const app = read("client/src/App.tsx");
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(app).toContain('const Inbox = SidebarInboxPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarInboxPage = preloadableLazy(() => import("@/pages/Inbox"));');
    expect(app).toMatch(/function AdminSmsExactLiveRoute\(\) \{\n\s+return <Inbox \/>;/);
    expect(app).toContain('<Route path={"/admin/sms"} component={AdminSmsExactLiveRoute} />');
  });
});

describe("Baseboard Inbox — rules for the new list", () => {
  it("filters and labels conversations", async () => {
    const m = await import("../client/src/baseboard/inboxModel");
    const conversations = ROWS.map((row) => m.toConversation(row as unknown as Record<string, unknown>, {}));
    const [alpha, bravo, team, resolved] = conversations;
    const pick = (filter: (typeof m.INBOX_FILTERS)[number], agents: Record<number, string> = { 1: "Agent" }) =>
      conversations.filter((c) => m.matchesFilter(c, filter, NOW, agents[c.id], true)).map((c) => c.id);
    expect(m.INBOX_FILTERS.slice(0, 4)).toEqual(["All messages", "Unread", "Needs reply", "Unassigned"]);
    expect(pick("All messages")).toEqual([1, 2, 3]);
    expect(pick("Unread")).toEqual([2, 3]);
    expect(pick("Team")).toEqual([3]);
    expect(pick("Resolved")).toEqual([4]);
    expect(pick("Unassigned")).toEqual([2, 3]);
    expect(conversations.filter((c) => m.matchesFilter(c, "Unassigned", NOW, null, false))).toEqual([]);
    expect(pick("Needs reply")).toEqual(conversations.filter((c) => ["Needs Response", "At Risk"].includes(m.getLane(c, NOW)) && m.isActiveConversation(c)).map((c) => c.id));
    expect(m.isActiveConversation(resolved)).toBe(false);
    expect(m.rowStatus(resolved, NOW)).toBeNull();
    expect(m.rowStatus(alpha, NOW)).toBeNull();
    expect(m.rowStatus(bravo, NOW)?.label).toBe(({ New: "New", "Needs Response": "Needs reply", "At Risk": "At risk" } as Record<string, string>)[m.getLane(bravo, NOW)]);
    expect(m.isTeamMember(team)).toBe(true);
    expect(m.sortConversations(conversations).map((c) => c.id)).toEqual([2, 1, 3, 4]);
    expect(m.matchesSearch(bravo, "deep clean")).toBe(true);
    expect(m.matchesSearch(bravo, "0002")).toBe(true);
    expect(m.matchesSearch(alpha, "deep clean")).toBe(false);
    expect(m.dayLabel(NOW, NOW)).toBe("Today");
    expect(m.dayLabel(NOW - 86_400_000, NOW)).toBe("Yesterday");
    expect(m.callDurationLabel(125)).toBe("2m 5s");
    expect(m.tierLabel("hot_lead")).toBe("hot lead");
  });

  it("a call newer than the resolve keeps the conversation in the inbox (same rule as before)", async () => {
    const m = await import("../client/src/baseboard/inboxModel");
    const c = m.toConversation({ ...ROWS[3], latestInteractionType: "call", latestCallCreatedAt: NOW - 60_000 } as unknown as Record<string, unknown>, {});
    expect(m.isActiveConversation(c)).toBe(true);
    expect(OLD).toContain('return conversation.latestInteractionType === "call" && (conversation.latestCallCreatedAt ?? 0) > resolved;');
  });
});

describe("Baseboard Inbox — page", () => {
  it("renders the prototype list with real rows, and only reads data", async () => {
    const { default: Inbox } = await import("../client/src/pages/Inbox");
    queries.length = 0; mutate.mockClear();
    const html = renderToStaticMarkup(React.createElement(Inbox));
    expect(html).toContain("bb-root");
    expect(html).toContain('class="bb-nav is-active" aria-current="page"');
    expect(html).toContain("<h1>Inbox</h1>");
    expect(html).toContain("All customer and team conversations");
    expect(html).toContain("3 conversations");
    for (const label of ["All messages", "Unread", "Needs reply", "Unassigned", "Team", "Resolved", "New message"]) expect(html).toContain(label);
    for (const text of ["Invented Alpha", "Invented Bravo", "Invented Team", "Yes, see you then.", "How much for a deep clean?", "Invented Agent", "hot lead"]) expect(html).toContain(text);
    expect(html).not.toContain("Invented Resolved"); // resolved threads are only under the Resolved filter, as before
    expect((html.match(/class="bb-inbox-row[ "]/g) ?? []).length).toBe(3);
    const names = queries.map((q) => q.name);
    expect(names).toContain("leads.listCsInbox");
    // Faster Inbox (owner, 2026-12-18): the newest 50 open conversations first; the rest load on request.
    expect(queries.find((q) => q.name === "leads.listCsInbox")?.input).toEqual({ showResolved: true, page: { limit: 50, view: "active" } });
    expect(html).not.toContain("Load more conversations"); // only 3 rows, fewer than one page
    expect(queries.find((q) => q.name === "leads.getCsInboxLastAgents")?.input).toEqual({ sessionIds: [1, 2, 3] });
    expect(mutate).not.toHaveBeenCalled(); // nothing is sent or changed just by opening the page
  });

  it("shows What Instinct knows and the Instinct pause switch in customer threads, like Command chat", () => {
    expect(NEW).toContain('import { InstinctCustomerCard } from "@/components/InstinctCustomerCard";');
    expect(NEW).toContain('import { InstinctPauseBar } from "@/components/InstinctPauseBar";');
    expect(NEW).toContain("{!showDetails && !isTeamMember(selected) && selected.id > 0 && <div className=\"bb-instinct-card\"><InstinctCustomerCard sessionId={selected.id} /></div>}");
    expect(NEW).toContain("{!isTeamMember(selected) && <div className=\"bb-instinct-pause\"><InstinctPauseBar phone={selected.phone || null} hasDraft={compose.trim().length > 0} /></div>}");
    // Same components Command chat uses, unchanged; only a light look added for inside .bb-root.
    const cmd = read("client/src/pages/CommandChatExactLive.tsx");
    expect(cmd).toContain("<InstinctCustomerCard sessionId={conversation.id} />");
    expect(cmd).toContain("<InstinctPauseBar phone={instinctPausePhone} hasDraft={draft.trim().length > 0} />");
    for (const file of ["client/src/components/instinct-customer-card.css", "client/src/components/instinct-pause-bar.css"]) {
      const raw = read(file);
      const start = raw.indexOf("/* Baseboard Inbox");
      const end = raw.indexOf("@media", start);
      const added = raw.slice(start, end === -1 ? undefined : end).replace(/\/\*[\s\S]*?\*\//g, "");
      const heads = (added.match(/[^{}]+\{/g) ?? []).map((h) => h.slice(0, -1).trim()).filter((h) => !h.startsWith("@") && !/^(\d+%|from|to)/.test(h));
      expect(heads.length).toBeGreaterThan(5);
      for (const head of heads) for (const sel of head.split(",")) expect(sel.trim().startsWith(".bb-root ")).toBe(true);
    }
    // A staff text from this page goes through leads.sendMessage, which already pauses Instinct (server middleware).
    expect(read("server/_core/trpc.ts")).toContain('"leads.sendMessage": z.object({');
  });

  it("styles are scoped to the Baseboard root", () => {
    const css = read("client/src/baseboard/baseboard.css");
    expect(css).toContain(".bb-root .bb-inbox-row");
    expect(css).toContain(".bb-root .bb-thread ");
    expect(NEW).not.toMatch(/import "\.\/[\w-]+\.css"/); // none of the old page's global stylesheets are loaded
  });
});
