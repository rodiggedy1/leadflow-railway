// Money Desk cohort studio screen (owner-approved 2026-12-28): the screen's helpers and how it sits on the board.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CHAT_FOLD_PX, areaLabel, dollars, firstName, peopleWord, previewRow, previewText, sendLabel, sortedRows, type StudioRow } from "../client/src/baseboard/moneyDeskStudioModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const row = (name: string, gets: boolean, extra: Partial<StudioRow> = {}): StudioRow => ({ phone: name, name, detail: "", priceCents: 22_000, worthCents: 22_000,
  worthLabel: "quote", city: null, state: null, isNew: false, gets, why: gets ? null : "Taken off", putBack: false, ...extra });

describe("Money Desk studio helpers", () => {
  it("fills the preview the way the text goes out, and steps through the people who get it", () => {
    const rows = [row("Dana Test", true), row("Eli Out", false), row("Fay Example", true, { priceCents: 15_050 })];
    expect(previewText("Hi {name}, your {price} quote", previewRow(rows, 0))).toBe("Hi Dana, your $220 quote");
    expect(previewText("Hi {name}, your {price} quote", previewRow(rows, 1))).toBe("Hi Fay, your $151 quote");
    expect(previewRow(rows, 2)?.name).toBe("Dana Test");
    expect(previewRow([row("Eli Out", false)], 0)).toBeNull();
    expect(firstName("5555550101")).toBe("there");
  });
  it("words and order on screen", () => {
    expect(peopleWord(1)).toBe("1 person");
    expect(peopleWord(12)).toBe("12 people");
    expect(sendLabel(12, false)).toBe("Send to 12 people");
    expect(sendLabel(0, false)).toBe("Nobody to send to");
    expect(sendLabel(3, true)).toBe("Sending…");
    expect(dollars(1_250_000)).toBe("$12.5k");
    expect(areaLabel({ city: "Arlington", state: "VA" })).toBe("Arlington, VA");
    expect(areaLabel({ city: "DC", state: "DC" })).toBe("DC");
    const sorted = sortedRows([row("A out", false), row("B", true), row("C new", true, { isNew: true })]);
    expect(sorted.map(r => r.name)).toEqual(["C new", "B", "A out"]);
    expect(CHAT_FOLD_PX).toBe(1360);
  });
});

describe("Money Desk studio on the board", () => {
  const studio = read("client/src/baseboard/MoneyDeskStudio.tsx");
  const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
  it("only the Money Desk board becomes the studio, with the same board chat inside it", () => {
    expect(layout).toContain('room?.key === "money-desk" ? <MoneyDeskStudio chat={convo} /> : convo');
  });
  it("Send asks first and goes only through the cohort send; fine-tuning only changes the list", () => {
    expect(studio).toContain("trpc.moneyDesk.sendCohort.useMutation");
    expect(studio.match(/send\.mutate\(/g)).toHaveLength(1);
    expect(studio).toContain("confirming ?");
    expect(studio).toContain("One text a second, each person once.");
    expect(studio).not.toMatch(/sendWorkspaceMessage|bookingPaymentLink/);
  });
  it("has the Reports tab with the four lists, the folding chat tab, and stops refreshing when hidden", () => {
    expect(studio).toContain("trpc.moneyDesk.reports.useQuery");
    expect(studio).toContain("<MoneyDeskCard metadata={JSON.stringify({ moneyDeskCard: reports.data.card })} />");
    expect(studio).toContain('className="mds-chat-tab"');
    expect(studio).toContain("refetchInterval: visible && tab === \"cohorts\" ? STUDIO_POLL_MS : false");
  });
  it("keeps its styles inside the board and honours reduced motion", () => {
    const css = read("client/src/baseboard/money-desk-studio.css");
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map(part => part.split("{")[0]!.trim()).filter(sel => sel && !sel.startsWith("@") && !/^(from|to|\d+%)$/.test(sel));
    for (const sel of selectors) for (const one of sel.split(",")) expect(one.trim()).toMatch(/^\.bb-root \.mds/);
    expect(css).toContain("prefers-reduced-motion");
  });
});
