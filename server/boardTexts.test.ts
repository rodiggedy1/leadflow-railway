// Texts search bar in the boards' top bar (owner-approved 2026-12-22, "Approve search bar"). Display only: replies go
// through the existing Command Chat reply drawer. Offline: invented names and 555 numbers only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LATE_AFTER_MS, RECENT_LIMIT, deepResultConversation, freshSearchName, highlightParts, isWaiting, matchesText, openTextConversation, openTextHref,
  pastTextResults, phoneTen, readOpenText, searchTexts, textName, textStatus, timeLabel, waitLabel, withoutOpenText,
  type BoardTextConversation, type DeepSearchRow,
} from "../client/src/baseboard/boardTextsModel";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

const NOW = Date.UTC(2026, 11, 22, 15, 0, 0); // 10 AM Eastern
const MIN = 60_000;

const convo = (id: number, over: Partial<BoardTextConversation> = {}): BoardTextConversation => ({
  id, leadName: `Customer ${id}`, leadPhone: `(555) 555-01${String(id).padStart(2, "0")}`, lastMessageText: `Text ${id}`,
  lastMsgTs: NOW - id * MIN, lastMessageTs: null, hasUnanswered: false, aiSummary: null, personType: "customer", teamName: null, ...over,
});
const deepRow = (id: number, phone: string, over: Partial<DeepSearchRow> = {}): DeepSearchRow => ({
  id, leadPhone: phone, leadName: `Past ${id}`, lastMessageText: "Thanks", lastMessageTs: NOW - 9 * 24 * 60 * MIN, leadSource: "cs-inbound", csQueue: null, ...over,
});

describe("status pill", () => {
  it("a customer who texted last is waiting; red from 15 minutes; answered ones say Replied; team texts get no pill", () => {
    expect(isWaiting(convo(1, { hasUnanswered: true }))).toBe(true);
    expect(isWaiting(convo(1, { hasUnanswered: true, personType: "team" }))).toBe(false);
    expect(textStatus(convo(8, { hasUnanswered: true }), NOW)).toEqual({ kind: "waiting", label: "Waiting 8m" });
    expect(textStatus(convo(1, { hasUnanswered: true, lastMsgTs: NOW - LATE_AFTER_MS }), NOW)).toEqual({ kind: "late", label: "Waiting 15m" });
    expect(textStatus(convo(3), NOW)).toEqual({ kind: "replied", label: "Replied" });
    expect(textStatus(convo(3, { personType: "team", hasUnanswered: true }), NOW)).toBeNull();
    expect(LATE_AFTER_MS).toBe(15 * MIN);
  });

  it("short labels", () => {
    expect(waitLabel(20_000)).toBe("now");
    expect(waitLabel(65 * MIN)).toBe("1h 5m");
    expect(waitLabel(50 * 60 * MIN)).toBe("2d");
    expect(timeLabel(10_000)).toBe("now");
    expect(timeLabel(8 * MIN)).toBe("8 min");
    expect(timeLabel(3 * 60 * MIN)).toBe("3 h");
    expect(timeLabel(30 * 60 * MIN)).toBe("1 day");
    expect(timeLabel(9 * 24 * 60 * MIN)).toBe("9 days");
    expect(textName(convo(4, { personType: "team", teamName: "Team Rosa" }))).toBe("Team Rosa");
  });
});

describe("the list", () => {
  it("with nothing typed: newest first (owner-approved 2026-12-22), everyone waiting kept, then the newest texts, capped", () => {
    const list = [convo(2, { hasUnanswered: true }), convo(9, { hasUnanswered: true }), convo(4, { personType: "team", teamName: "Team Rosa" }), convo(1)];
    expect(searchTexts(list, "").map((c) => c.id)).toEqual([1, 2, 4, 9]);
    // A months-old text still marked waiting no longer jumps above today's texts; it keeps its place by time.
    const old = convo(500, { hasUnanswered: true });
    expect(searchTexts([old, convo(1), convo(3)], "").map((c) => c.id)).toEqual([1, 3, 500]);
    const many = Array.from({ length: 60 }, (_, i) => convo(i + 1));
    expect(searchTexts(many, "")).toHaveLength(RECENT_LIMIT);
    const waitingMany = Array.from({ length: 40 }, (_, i) => convo(i + 1, { hasUnanswered: true }));
    expect(searchTexts(waitingMany, "")).toHaveLength(40);
  });

  it("typing narrows by name, any digits of the number, the latest text and its summary (no cap)", () => {
    const lucia = convo(7, { leadName: "Lucía Gómez", leadPhone: "+1 (555) 555-0177", lastMessageText: "¿Pueden traer productos sin perfume?", aiSummary: "Asks for fragrance-free products (allergy)." });
    for (const q of ["lucía", "0177", "555-0177", "perfume", "ALLERGY", ""]) expect(matchesText(lucia, q)).toBe(true);
    expect(matchesText(lucia, "refund")).toBe(false);
    const many = Array.from({ length: 60 }, (_, i) => convo(i + 1));
    expect(searchTexts(many, "text").length).toBe(60);
    expect(searchTexts([lucia, convo(1)], "perfume").map((c) => c.id)).toEqual([7]);
  });

  it("highlights the match", () => {
    expect(highlightParts("Charged twice for Friday", "twice")).toEqual(["Charged ", "twice", " for Friday"]);
    expect(highlightParts("Charged twice", "nope")).toBeNull();
  });

  it("past texts: one row per number, none already shown, loaded people open with their loaded conversation", () => {
    const shown = [convo(1)];
    const loadedHidden = convo(2, { leadName: "Dana Reyes" });
    const rows = [deepRow(50, "+15555550101"), deepRow(51, "555-555-0102"), deepRow(52, "+15555550155"), deepRow(53, "5555550155"), deepRow(54, "")];
    const found = pastTextResults(shown, [convo(1), loadedHidden], rows);
    expect(found.map((c) => c.id)).toEqual([2, 52]);
    expect(found[0]).toBe(loadedHidden);
    expect(found[1]).toMatchObject({ leadName: "Past 52", hasUnanswered: false, personType: "customer" });
    expect(deepResultConversation(deepRow(60, "+15555550160", { csQueue: "Teams" })).personType).toBe("team");
    expect(phoneTen("+1 (555) 555-0102")).toBe("5555550102");
    expect(phoneTen("12345")).toBeNull();
  });
});

// ── Wiring: in the top bar, replies use the existing drawer, nothing new sends, no server change ─────────────────
describe("wiring", () => {
  const component = read("client/src/baseboard/BoardTexts.tsx");
  const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
  const page = read("client/src/pages/CommandChatExactLive.tsx");

  it("the search bar never sends, saves or changes anything; past texts use the old inbox's read-only search", () => {
    expect(component).not.toMatch(/useMutation|sendSms|sendCustomerSms|\.mutate\(/);
    expect(component).toContain("trpc.leads.searchCsInbox.useQuery");
    const router = read("server/routers.ts");
    const search = router.slice(router.indexOf("searchCsInbox: opsChatProcedure"), router.indexOf("addCsNote: opsChatProcedure"));
    expect(search).toContain(".query(");
    expect(search).not.toMatch(/\.insert\(|\.update\(|\.delete\(|\.mutation\(/);
  });

  it("picking a text opens the same reply drawer as the SMS list", () => {
    const open = page.slice(page.indexOf("const openSmsFromBoardTexts"), page.indexOf("const openSmsDrawerFromLead"));
    expect(open).toContain("setSelectedSmsConversation(conversation as SmsInboxConversation)");
    expect(open).not.toMatch(/mutate|send/i);
    expect(page).toContain("texts={{ conversations: smsInbox, onOpen: openSmsFromBoardTexts, portraitFor: customerPortraitFor, newTexts: { unreadIds: smsUnreadIds, arrivals: smsArrivals } }}");
    expect(page).toContain("{selectedSmsConversation && <SmsConversationDrawer conversation={selectedSmsConversation}");
  });

  it("the texts are in the top bar's one search (owner, 2026-12-22); the strip, texts tab and ⌘K pop-up are gone", () => {
    expect(layout).toContain("searchTexts={props.texts} onSearchMessages={props.onSearchMessages}");
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell.indexOf("<CommandSearch texts={searchTexts}")).toBeGreaterThan(shell.indexOf('<header className="bb-utility">'));
    expect(shell.indexOf("<CommandSearch texts={searchTexts}")).toBeLessThan(shell.indexOf("<UtilityCallsAndAvailability />"));
    for (const gone of ["texts.strip", "bb-texts-layer", "useBoardTexts", "edgeHidden"]) expect(layout).not.toContain(gone);
    for (const gone of ["bb-texts-strip", "bb-texts-dock", "bb-texts-tab", "isFindKey", "metaKey"]) expect(component).not.toContain(gone);
  });

  it("no server change: the board lookup used by the strip is not added", () => {
    expect(read("server/opsChatRouter.ts")).not.toContain("textBoards");
    expect(read("server/boardRouting.ts")).not.toContain("boardsForPhones");
  });

  it("every search bar style is scoped under .bb-root and the bar sits in the middle of the top bar", () => {
    const css = read("client/src/baseboard/baseboard-texts.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const heads = Array.from(css.matchAll(/([^{}]+)\{/g)).map((m) => m[1].trim()).filter((h) => !h.startsWith("@") && !/^(from|to|\d+%)/.test(h));
    const selectors = heads.flatMap((h) => h.split(",").map((s) => s.trim()));
    expect(selectors.length).toBeGreaterThan(20);
    expect(selectors.filter((s) => !s.startsWith(".bb-root"))).toEqual([]);
    expect(css).toMatch(/\.bb-root \.bb-textsearch \{[^}]*width: 100%;/);
    expect(read("client/src/baseboard/baseboard-utility.css")).toContain(".bb-root .bb-utility > .bb-textsearch { grid-column: 2; }");
  });
});

describe("texts on every page (owner, 2026-12-22: \"put texts on everything\")", () => {
  const component = read("client/src/baseboard/BoardTexts.tsx");
  const page = read("client/src/pages/CommandChatExactLive.tsx");

  it("off the boards, the search loads the boards' own text list (read only) when it opens", () => {
    expect(component).toContain("trpc.commandCenter.listCommandChatInbox.useQuery(undefined, { ...QUIET, enabled: !boardTexts && open");
    expect(component).toContain("if (boardTexts) return boardTexts;");
    expect(component).toContain("onOpen: (conversation) => navigate(openTextHref(conversation))");
    expect(component).not.toMatch(/useMutation|sendSms|\.mutate\(/);
  });

  it("a picked text links to the Command board, which opens it in the same reply drawer", () => {
    const href = openTextHref(convo(7, { leadPhone: "(555) 555-0107", leadName: "Ana & Bo" }));
    expect(href.startsWith("/admin/boards/mib-command?")).toBe(true);
    const request = readOpenText(href.slice(href.indexOf("?")));
    expect(request).toEqual({ id: 7, phone: "(555) 555-0107", name: "Ana & Bo" });
    const loaded = [convo(3), convo(7, { leadPhone: "555-555-0107" })];
    expect(openTextConversation(loaded, request!)).toBe(loaded[1]);
    const effect = page.slice(page.indexOf("const locationSearch = useSearch();"), page.indexOf("const openSmsDrawerFromLead"));
    expect(effect).toContain("openSmsFromBoardTexts(conversation)");
    expect(effect).toContain("window.history.replaceState");
    expect(effect).not.toMatch(/mutate|send/i);
  });

  it("someone not in the loaded list still opens by phone; a link without a phone or match opens nothing", () => {
    const past = openTextConversation([convo(1)], { id: 0, phone: "(555) 555-0199", name: "Past" });
    expect(past?.leadPhone).toBe("(555) 555-0199");
    expect(past?.leadName).toBe("Past");
    expect(openTextConversation([convo(1)], { id: 99, phone: null, name: null })).toBeNull();
    expect(readOpenText("?tab=x")).toBeNull();
  });

  it("the link's words come off the address afterwards; other words stay", () => {
    expect(withoutOpenText("?openText=7&phone=555&name=A")).toBe("");
    expect(withoutOpenText("?tab=leads&openText=7&phone=555")).toBe("?tab=leads");
  });
});

describe("Chrome's saved-address popup stays off the search box (owner, 2026-12-22)", () => {
  it("uses an autocomplete value Chrome does not recognise (it ignores \"off\" for addresses) and opts out of password managers", () => {
    const input = read("client/src/baseboard/BoardTexts.tsx").match(/<input ref=\{inputRef\}[\s\S]*?\/>/)?.[0] ?? "";
    expect(input).toContain('autoComplete="bb-no-autofill"');
    expect(input).not.toContain('autoComplete="off"');
    for (const mark of ['data-lpignore="true"', 'data-1p-ignore="true"', 'data-form-type="other"']) expect(input).toContain(mark);
    expect(input).toContain('role="combobox"');
  });
  it("Chrome's list of words typed before never shows (owner, 2026-12-25): the box gets a new name each time it loses focus", () => {
    const input = read("client/src/baseboard/BoardTexts.tsx").match(/<input ref=\{inputRef\}[\s\S]*?\/>/)?.[0] ?? "";
    expect(input).toContain("name={fieldName}");
    expect(input).not.toContain('name="bb-command-search"'); // the old fixed name Chrome kept words under
    expect(input).toContain("onBlur={() => setFieldName(freshSearchName())}");
    const names = new Set(Array.from({ length: 50 }, () => freshSearchName()));
    expect(names.size).toBe(50);
    for (const name of names) expect(name).toMatch(/^bb-search-[a-z0-9]+$/);
  });
});

describe("no recent texts in the empty search (owner, 2026-12-25: they are under the texts button)", () => {
  it("nothing typed: boards only; typing still finds texts", () => {
    const source = read("client/src/baseboard/BoardTexts.tsx");
    expect(source).not.toContain('"Recent texts"');
    expect(source).toContain('if (term && recent.length) list.push({ label: "Texts"');
    expect(source).toContain('if (!term && goRows.length) list.push({ label: "Boards"');
  });
});
