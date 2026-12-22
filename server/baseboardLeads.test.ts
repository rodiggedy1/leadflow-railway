// Baseboard Leads (owner, 2026-12-17): the prototype's Leads page with Command chat's Leads-column functions.
// Offline, no data. Checks the route and sidebar link, that the old pages stay as they were, that the page only makes
// server calls Command chat already makes, and that its extra stylesheet cannot leak onto other pages.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const SHELL_MODEL = read("client/src/baseboard/shellModel.ts");
const PAGE = read("client/src/pages/BaseboardLeads.tsx");
const HOOK = read("client/src/baseboard/useBaseboardLeads.ts");
const CMD = read("client/src/pages/CommandChatExactLive.tsx");
const REUSE_CSS = read("client/src/baseboard/baseboard-leads-reuse.css");
const TEXT_CSS = read("client/src/baseboard/baseboard-leads-text.css");
const BOTH = PAGE + HOOK;

const calls = (source: string, kind: "useQuery" | "useMutation") =>
  Array.from(new Set([...source.matchAll(new RegExp(`trpc\\.([\\w.]+)\\.${kind}\\(`, "g"))].map((m) => m[1]))).sort();

describe("Baseboard Leads page", () => {
  it("has its own route and the sidebar's Leads link opens it", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardLeads = SidebarLeadsPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarLeadsPage = preloadableLazy(() => import("@/pages/BaseboardLeads"));');
    expect(APP).toContain('<Route path={"/admin/leads-board"} component={BaseboardLeads} />');
    expect(SHELL_MODEL).toContain('{ key: "leads", label: "Leads", href: "/admin/leads-board", icon: "leads" }');
    expect(PAGE).toContain('<BbShell active="leads">');
    expect(PAGE).toContain('<AdminPageGuard pageId="leads">');
  });

  it("leaves the old Leads CRM page and Command chat's Leads column in place", () => {
    expect(APP).toContain('<Route path={"/admin/leads"} component={AdminLeadsCRMExactLiveRoute} />');
    expect(APP).toContain("<LeadsCRMExactLive />");
    expect(CMD).toContain('<LeadQueue title="All leads"');
    expect(CMD).toContain("{leadBookingDraft && <LeadBookingAmountModal ");
  });

  it("only changes data through the lead actions Command chat already has", () => {
    // Claim, Unclaim, Book, the booking announcement, Unbook and the office call. The follow-up strip, Undo bar and
    // call notes are Command chat's own components and keep their own calls.
    expect(calls(BOTH, "useMutation")).toEqual([
      "commandCenter.startTwilioLeadBridge", "opsChat.announceBooking", "opsChat.claimLead", "opsChat.markLeadBooked", "opsChat.unbookLead", "opsChat.unclaimLead",
    ]);
    for (const name of calls(BOTH, "useMutation")) expect(CMD).toContain(`trpc.${name}.useMutation(`);
  });

  it("only reads what Command chat's Leads column reads", () => {
    const queries = calls(BOTH, "useQuery");
    expect(queries).toEqual([
      "agents.me", "commandCenter.listCommandChatInbox", "leadBoard.board", "opsChat.getAllAgentPhotoMap", "opsChat.getLeadSessionStatuses",
      "opsChat.getMyProfile", "opsChat.listChannelMessages", "thumbtackLead.listNative", "voice.getLeadCallNotesAvailability",
    ]);
    for (const name of queries) expect(CMD).toContain(`trpc.${name}.useQuery(`);
  });

  it("does not send texts, place calls or move money by itself", () => {
    // Every action above runs only from a button press: no effect on the page calls a mutation.
    const effects = [...BOTH.matchAll(/useEffect\(\(\) => \{([\s\S]*?)\n  \}, \[/g)].map((m) => m[1]);
    expect(effects.length).toBeGreaterThan(0);
    for (const body of effects) expect(body).not.toMatch(/\.mutate(Async)?\(/);
    expect(BOTH).not.toMatch(/sendSms|stripe|charge/i);
  });

  it("keeps the reused Command chat parts' light colours scoped to this page", () => {
    const text = REUSE_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...text.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1].split(",").map((part) => part.trim()).filter(Boolean));
    expect(selectors.length).toBeGreaterThan(20);
    expect(selectors.filter((selector) => !/^\.bb-root \.bb-leads-(strip|undo|history|notes) /.test(selector))).toEqual([]);
    expect(PAGE).toContain('import "@/baseboard/baseboard-leads-reuse.css";');
  });

  it("wraps the text panel in the same customer-task provider Command chat uses (it crashes without it)", () => {
    expect(CMD).toContain("<ClaudeCustomerTasksProvider callerId={String(agentMe.id)}");
    expect(PAGE).toMatch(/<ClaudeCustomerTasksProvider callerId=\{data\.callerId\}>\s*<SmsConversationDrawer /);
    expect(HOOK).toContain('callerId: agentMe ? String((agentMe as { id: number | string }).id) : ""');
  });

  it("gives the text panel the light Baseboard look only inside this page's panel wrapper", () => {
    const text = TEXT_CSS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "");
    const selectors = [...text.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1].split(",").map((part) => part.trim()).filter(Boolean));
    expect(selectors.length).toBeGreaterThan(60);
    expect(selectors.filter((selector) => !selector.startsWith(".bb-root.bb-leads-text.ccc-live "))).toEqual([]);
    expect(PAGE).toContain('createPortal(<div className="ccc-app ccc-live bb-root bb-leads-text"');
    expect(PAGE).toContain('import "@/baseboard/baseboard-leads-text.css";');
    // Command chat itself never gets the wrapper class, so its panel keeps its own look.
    expect(CMD).not.toContain("bb-leads-text");
  });

  it("loads the lead lists on their own and the extras afterwards, like Command chat (load speed)", () => {
    const optionsOf = (source: string, name: string) => {
      const start = source.indexOf(`trpc.${name}.useQuery(`);
      expect(start, name).toBeGreaterThan(-1);
      return source.slice(start, source.indexOf(");", start));
    };
    // Sent on their own in both pages, so the lead list never waits for the slower text inbox.
    for (const name of ["opsChat.listChannelMessages", "thumbtackLead.listNative", "commandCenter.listCommandChatInbox"]) {
      expect(optionsOf(HOOK, name), name).toContain("...ownRequest");
      expect(optionsOf(CMD, name), name).toContain("...ownRequest");
    }
    // Extras start once the lead feed has loaded, batched apart from the lead lists, as in Command chat.
    for (const name of ["opsChat.getMyProfile", "opsChat.getAllAgentPhotoMap", "opsChat.getLeadSessionStatuses", "leadBoard.board"]) {
      expect(optionsOf(HOOK, name), name).toMatch(/enabled: backgroundReady[\s\S]*\.\.\.background/);
      expect(optionsOf(CMD, name), name).toContain("...background");
    }
    expect(HOOK).toContain('const ownRequest = { trpc: { context: { batch: "none" } } } as const;');
    expect(HOOK).toContain('const background = { trpc: { context: { batch: "background" } } } as const;');
    expect(optionsOf(PAGE, "voice.getLeadCallNotesAvailability")).toContain('trpc: { context: { batch: "background" } }');
  });

  it("shows the list 50 leads at a time, says so when loading fails, and counts every lead", () => {
    expect(PAGE).toContain("export const LEADS_PAGE_SIZE = 50;");
    expect(PAGE).toContain("const shown = visible.slice(0, shownCount);");
    expect(PAGE).toContain("{shown.map((lead) => {");
    expect(PAGE).not.toContain("{visible.map((lead) => {");
    expect(PAGE).toContain("setShownCount((count) => count + LEADS_PAGE_SIZE)");
    expect(PAGE).toContain("useEffect(() => { setShownCount(LEADS_PAGE_SIZE); }, [tab, term, source]);");
    // Tab counts and tiles still count the whole list, not just the page shown.
    expect(PAGE).toContain("{item.label} · {item.key === \"needs\" || item.key === \"coming\" ? (followUps ? tabLeads[item.key].length : \"…\") : tabLeads[item.key].length}");
    expect(PAGE).toContain('{ label: "Active leads", value: String(activeCount) }');
    expect(PAGE).toContain("Leads could not be loaded.");
    expect(PAGE).toContain("onClick={data.retryLeads}");
    expect(HOOK).toContain("const leadsError = ");
  });

  it("the Command chat file only gained `export` keywords for the parts the page reuses", () => {
    for (const name of [
      "export type CommandLead", "export type SmsInboxConversation", "export type ChannelMessage", "export type NativeThumbtackLead",
      "export function formatRelative", "export function formatPhoneDisplay", "export function firstName", "export function nativeValue",
      "export function leadFromCommandMessage", "export function normalizedLeadPhone", "export function leadForConversation", "export function leadHref",
      "export function unlistedLeadToCommandLead", "export function nativeLeadToCommandLead", "export function leadCardConversation",
      "export function leadCardStatus", "export function smsInboxTimestamp", "export function SmsConversationDrawer",
    ]) expect(CMD, name).toContain(name);
  });
});
