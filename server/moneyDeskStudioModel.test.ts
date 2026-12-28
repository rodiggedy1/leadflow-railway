// Money Desk page (owner, 2026-12-28: "it should be a page … in the left nav after threads", built to the owner's demo):
// the page's helpers, where it sits, and that the Money Desk board is a plain board chat again.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  areaLabel, avatarColor, canPutBack, dollars, firstName, forRafael, initials, lengthLine, peopleWord, previewRow, previewText,
  quickAsks, rowNote, sendLabel, tunePills, worthLabel, type StudioRow,
} from "../client/src/baseboard/moneyDeskStudioModel";
import { BB_NAV_ITEMS, BB_SIDEBAR_ITEMS } from "../client/src/baseboard/shellModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const row = (name: string, gets: boolean, extra: Partial<StudioRow> = {}): StudioRow => ({ phone: name, name, detail: "", priceCents: 22_000, worthCents: 22_000,
  worthLabel: "quote", city: null, state: null, isNew: false, gets, why: gets ? null : "Taken off", putBack: false, ...extra });

describe("Money Desk page helpers", () => {
  it("fills the preview the way the text goes out, and steps through the people who get it", () => {
    const rows = [row("Dana Test", true), row("Eli Out", false), row("Fay Example", true, { priceCents: 15_050 })];
    expect(previewText("Hi {name}, your {price} quote", previewRow(rows, 0))).toBe("Hi Dana, your $220 quote");
    expect(previewText("Hi {name}, your {price} quote", previewRow(rows, 1))).toBe("Hi Fay, your $151 quote");
    expect(previewRow(rows, 2)?.name).toBe("Dana Test");
    expect(previewRow([row("Eli Out", false)], 0)).toBeNull();
    expect(firstName("5555550101")).toBe("there");
    expect(lengthLine("x".repeat(120))).toBe("120 characters · 1 text");
    expect(lengthLine("x".repeat(166))).toBe("166 characters · 2 texts");
  });
  it("words on the page, as in the demo", () => {
    expect(peopleWord(1)).toBe("1 person");
    expect(peopleWord(12)).toBe("12 people");
    expect(sendLabel(12, false)).toBe("Send to 12 now");
    expect(sendLabel(0, false)).toBe("Nobody left to text");
    expect(sendLabel(3, true)).toBe("Sending…");
    expect(dollars(1_250_000)).toBe("$12.5k");
    expect(worthLabel("hot", 214_000)).toBe("$2,140");
    expect(worthLabel("late", 1_840_000)).toBe("$18.4k / yr");
    expect(areaLabel({ city: "Arlington", state: "VA" })).toBe("Arlington");
    expect(areaLabel({ city: null, state: "DC" })).toBe("DC");
    expect(initials("Dana Whitfield")).toBe("DW");
    expect(initials("5555550101")).toBe("?");
    expect(avatarColor("Dana Whitfield")).toBe(avatarColor("Dana Whitfield"));
  });
  it("row notes and the + button", () => {
    expect(rowNote(row("A", true))).toEqual({ label: "Gets it", tone: "gets" });
    expect(rowNote(row("B", false))).toEqual({ label: "Removed", tone: "out" });
    expect(rowNote(row("C", false, { why: "Texted today" }))).toEqual({ label: "Texted today", tone: "sent" });
    expect(rowNote(row("D", false, { why: "Not in DC" }))).toEqual({ label: "Left out", tone: "out" });
    expect(canPutBack(row("B", false))).toBe(true);
    expect(canPutBack(row("C", false, { why: "Texted today" }))).toBe(false);
    expect(canPutBack(row("E", false, { why: "No price for the text" }))).toBe(false);
  });
  it("fine-tune pills in the demo's order, each one only changes the list", () => {
    const off = tunePills({ state: null, skipTexted: true, minCents: null, onlyNew: false });
    expect(off.map(pill => pill.label)).toEqual(["Only DC", "Skip texted this week", "$180 and up", "Only new today"]);
    expect(off.map(pill => pill.on)).toEqual([false, true, false, false]);
    expect(off[0]!.change).toEqual({ state: "DC" });
    const on = tunePills({ state: "VA", skipTexted: false, minCents: 18_000, onlyNew: true });
    expect(on[0]).toMatchObject({ label: "Only VA", on: true, change: { state: null } });
    expect(on[2]!.change).toEqual({ minDollars: 0 });
  });
  it("typed messages and quick asks go to Rafael on the board chat", () => {
    expect(forRafael("only 3+ bedrooms")).toBe("@Rafael only 3+ bedrooms");
    expect(forRafael("@Sofia who called?")).toBe("@Sofia who called?");
    const asks = quickAsks("Hot quotes");
    expect(asks.map(ask => ask.label)).toEqual(["Who's new today?", "Only DC", "Warmer", "$20 off", "Send it"]);
    for (const ask of asks) expect(ask.message.startsWith("@Rafael ")).toBe(true);
  });
});

describe("Money Desk page in the app", () => {
  const studio = read("client/src/baseboard/MoneyDeskStudio.tsx");
  it("is in the left nav right after Threads, with its own page and route", () => {
    const keys = BB_SIDEBAR_ITEMS.map(item => item.key);
    expect(keys[keys.indexOf("threads") + 1]).toBe("money");
    expect(BB_NAV_ITEMS.find(item => item.key === "money")).toMatchObject({ label: "Money Desk", href: "/admin/money-desk" });
    expect(read("client/src/baseboard/boardNav.ts")).toContain('money: SidebarMoneyDeskPage');
    expect(read("client/src/App.tsx")).toContain('<Route path={"/admin/money-desk"} component={BaseboardMoneyDesk} />');
    expect(read("client/src/pages/BaseboardMoneyDesk.tsx")).toContain('<BbShell active="money">');
  });
  it("the Money Desk board is a plain board chat again", () => {
    const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
    expect(layout).not.toContain("MoneyDeskStudio");
  });
  it("Send asks first and goes only through the cohort send; fine-tuning only changes the list", () => {
    expect(studio).toContain("trpc.moneyDesk.sendCohort.useMutation");
    expect(studio.match(/send\.mutate\(/g)).toHaveLength(1);
    expect(studio).toContain("confirming ?");
    expect(studio).toContain("One text a second, each person once.");
    expect(studio).not.toMatch(/sendWorkspaceMessage|bookingPaymentLink/);
  });
  it("shows the Money Desk board chat (same channel) and has Reports and a quiet refresh", () => {
    expect(studio).toContain('const BOARD = "money-desk"');
    expect(studio).toContain("trpc.opsChat.sendMessage.useMutation");
    expect(studio).toContain("post(forRafael(body))");
    expect(studio).toContain("trpc.moneyDesk.reports.useQuery");
    expect(studio).toContain("<MoneyDeskCard metadata={JSON.stringify({ moneyDeskCard: reports.data.card })} />");
    expect(studio).toContain('refetchInterval: visible && tab === "cohorts" ? STUDIO_POLL_MS : false');
    expect(studio).toContain("if (channel === BOARD)");
  });
  it("keeps its styles inside the page and honours reduced motion", () => {
    const css = read("client/src/baseboard/money-desk-studio.css");
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}").map(part => part.split("{")[0]!.trim())
      .filter(sel => sel && !sel.startsWith("@") && !/^(from|to|\d+%)$/.test(sel));
    for (const sel of selectors) for (const one of sel.split(",")) expect(one.trim()).toMatch(/^\.bb-root \.mds/);
    expect(css).toContain("prefers-reduced-motion");
  });
});
