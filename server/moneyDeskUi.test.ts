// Money Desk page (owner-approved 2026-12-25): the page's helpers, its sidebar link, and that it only sends through the
// existing sends when staff press Send. Invented people and 555 numbers only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  initials, mayaGreeting, money, peopleLabel, sendKind, summaryAmount, textedKey, updatedLabel, whenLabel, type MoneySnapshot,
} from "../client/src/baseboard/moneyDeskModel";
import { money as serverMoney } from "./money/moneyDesk";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const NOW = Date.parse("2026-12-26T14:30:00Z"); // 9:30 AM Eastern

const snapshot = (totals: Array<[number, number]>): MoneySnapshot => ({
  version: 1, day: "2026-12-26", builtAtMs: Date.parse("2026-12-26T12:02:00Z"),
  cards: (["quoted", "regulars", "one_time", "at_risk"] as const).map((key, index) => ({
    key, title: key, order: "", teammate: key === "at_risk" ? "Sofia" as const : "Rafael" as const, count: totals[index][0], totalCents: totals[index][1],
    totalLabel: key === "regulars" || key === "one_time" ? "a year" : key === "at_risk" ? "due" : "quoted", rows: [],
  })),
});

describe("Money Desk page helpers", () => {
  it("formats money the same way as the server", () => {
    for (const cents of [0, 4200, 842000, 1000000, 3120000]) expect(money(cents)).toBe(serverMoney(cents));
    expect(money(842000)).toBe("$8,420");
    expect(money(3120000)).toBe("$31.2k");
    expect(summaryAmount({ totalCents: 3120000, totalLabel: "a year" })).toBe("$31.2k/yr");
    expect(summaryAmount({ totalCents: 125000, totalLabel: "due" })).toBe("$1,250");
  });
  it("labels, initials and times", () => {
    expect(initials("Nova Test")).toBe("NT");
    expect(initials("(no name)")).toBe("NN");
    expect(peopleLabel({ key: "quoted", count: 1 })).toBe("1 person");
    expect(peopleLabel({ key: "at_risk", count: 5 })).toBe("5 items");
    expect(textedKey("regulars", "+1 (555) 555-0111")).toBe("regulars:5555550111");
    expect(updatedLabel({ builtAtMs: Date.parse("2026-12-26T12:02:00Z") }, NOW)).toBe("Updated today 7:02 AM");
    expect(whenLabel(NOW - 24 * 60 * 60 * 1000, NOW)).toBe("yesterday");
    expect(whenLabel(Date.parse("2026-12-20T15:00:00Z"), NOW)).toBe("Dec 20");
  });
  it("Maya names the biggest list", () => {
    expect(mayaGreeting(snapshot([[23, 842000], [6, 3120000], [11, 1460000], [5, 125000]])))
      .toBe("Good morning! Here's the money on the table today. The biggest win is the 6 regulars who stopped: $31.2k a year.");
    expect(mayaGreeting(snapshot([[0, 0], [0, 0], [0, 0], [0, 0]]))).toBe("Good morning! Nothing on the Money Desk today.");
  });
  it("Text card link only for money-at-risk rows with a booking that aren't just unpaid", () => {
    expect(sendKind("at_risk", { tag: "No card", bookingId: 11 })).toBe("card_link");
    expect(sendKind("at_risk", { tag: "Charge failed", bookingId: 11 })).toBe("card_link");
    expect(sendKind("at_risk", { tag: "Unpaid", bookingId: 11 })).toBe("text");
    expect(sendKind("at_risk", { tag: "No card", bookingId: null })).toBe("text");
    expect(sendKind("quoted", { tag: "Website", bookingId: 11 })).toBe("text");
  });
});

describe("Money Desk page wiring", () => {
  const page = read("client/src/pages/BaseboardMoneyDesk.tsx");
  it("sends only through the existing sends, and only from the Send button", () => {
    expect(page).toContain("trpc.leads.sendWorkspaceMessage.useMutation()");
    expect(page).toContain("trpc.bookingPaymentLink.send.useMutation()");
    expect(page).toContain("confirmed: true");
    expect(page).toContain("Nothing is sent until you press Send");
    // The two send calls sit in the one send() function the Send button runs.
    const sendFn = page.slice(page.indexOf("const send = async"), page.indexOf("return (\n    <BbShell"));
    expect(sendFn).toContain("sendText.mutateAsync");
    expect(sendFn).toContain("sendLink.mutateAsync");
    expect(page.split("sendText.mutateAsync").length - 1).toBe(1);
    expect(page.split("sendLink.mutateAsync").length - 1).toBe(1);
    expect(page).toContain("onClick={onSend}");
  });
  it("has its sidebar link, page and route", () => {
    expect(read("client/src/baseboard/shellModel.ts")).toContain('{ key: "money", label: "Money Desk", href: "/admin/money-desk", glyph: "💰" }');
    expect(read("client/src/baseboard/boardNav.ts")).toContain("money: SidebarMoneyDeskPage");
    expect(read("client/src/App.tsx")).toContain('<Route path={"/admin/money-desk"} component={BaseboardMoneyDesk} />');
    expect(read("client/src/baseboard/BbShell.tsx")).toContain("trpc.moneyDesk.count.useQuery");
    expect(page).toContain('<BbShell active="money">');
  });
  it("keeps every style under .bb-root .md-page's family", () => {
    const css = read("client/src/baseboard/money-desk.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = css.replace(/@media[^{]+\{/g, "").split("}").map((block) => block.split("{")[0].trim()).filter(Boolean);
    for (const selector of selectors) for (const part of selector.split(",")) expect(part.trim()).toMatch(/^\.bb-root \.md-/);
  });
  it("the server has no send of its own", () => {
    const server = read("server/money/moneyDesk.ts") + read("server/moneyDeskRouter.ts");
    expect(server).not.toMatch(/sendSms|sendWorkspaceMessage\(|sendPaymentLink\(|openphone/);
  });
});
