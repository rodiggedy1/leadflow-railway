// Thumbtack "Bought" / "Not bought" marks on the leads sidebar (owner-approved 2026-12-24: "we need to mark the lead cards in
// leads sidebar somehow so we know which ones are bought", grey "Not bought", bought cards slightly green). Invented data
// only; nothing here touches a database, sends a text or places a call.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { thumbtackMark } from "../client/src/components/leadFollowUpModel";
import { readThumbtackBought } from "./leads/thumbtackBought";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";
const NOW = Date.parse("2026-12-24T17:00:00Z");
const history = (items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, minutesAgo, content]) => ({ role, content, ts: NOW - minutesAgo * 60_000 })));

function fakeDb(answers: any[][]) {
  const seen: string[] = [];
  return {
    seen,
    async execute(query: any) {
      const chunks = query?.queryChunks ?? [];
      seen.push(chunks.map((c: any) => Array.isArray(c?.value) ? c.value.join("") : typeof c === "string" ? c : "?").join(""));
      return [answers.shift() ?? []];
    },
  };
}

describe("the mark", () => {
  it("Bought (green), Not bought (grey), nothing while checking or for other leads", () => {
    expect(thumbtackMark({ thumbtack: "bought" })).toEqual({ label: "Bought", tone: "bought" });
    expect(thumbtackMark({ thumbtack: "not_bought" })).toEqual({ label: "Not bought", tone: "not-bought" });
    expect(thumbtackMark({ thumbtack: "checking" })).toBeNull();
    expect(thumbtackMark({ thumbtack: null })).toBeNull();
    expect(thumbtackMark({})).toBeNull();
    expect(thumbtackMark(null)).toBeNull();
  });
  it("the sidebar row shows the mark after the name and tints bought cards green", () => {
    const runtime = read("client/src/baseboard/BoardLeadsRuntime.tsx");
    expect(runtime).toContain("const bought = thumbtackMark(entry);");
    // Card look (owner-approved 2026-12-31): the mark is the card's tag; bought cards keep the green ring, not-bought cards go grey.
    expect(runtime).toContain('<span className={`bb-acard-tag${bought.tone === "bought" ? " is-lead" : ""}`}>{bought.label}</span>');
    expect(runtime).toContain('const ring = bought ? bought.tone === "bought" : rowClaim;');
    expect(read("client/src/baseboard/cards.css")).toContain(".bb-root .bb-lp-pcard.is-tt-not-bought .bb-acard { background: #f7f7f5; }");
    expect(runtime).toContain("${bought ? ` is-tt-${bought.tone}` : \"\"}");
    const css = read("client/src/baseboard/baseboard-leads-panel.css");
    expect(css).toMatch(/\.bb-lp-tt\.is-bought \{[^}]*background: #dcebdf/);
    expect(css).toMatch(/\.bb-lp-tt\.is-not-bought \{[^}]*background: #ecebe6/);
    expect(css).toMatch(/\.bb-lp-item\.is-tt-bought \{[^}]*background: #f1f7f2/);
  });
});

describe("reading the status for the sidebar (invented rows, reads only)", () => {
  it("each Thumbtack conversation gets bought / not bought / checking; other leads are left out", async () => {
    const at = (minutesAgo: number) => NOW - minutesAgo * 60_000;
    const db = fakeDb([
      [ // the conversations themselves
        { id: 1, leadPhone: "+12025550101", messageHistory: history([["assistant", 30, "Hi Ava!"]]) },
        { id: 2, leadPhone: "+12025550102", messageHistory: history([["assistant", 30, "Hi Ben!"], ["user", 30, NOTICE]]) },
        { id: 3, leadPhone: "+12025550103", messageHistory: history([["assistant", 60, "Hi Maria!"], ["user", 60, NOTICE]]) },
        { id: 4, leadPhone: "+12025550104", messageHistory: history([["assistant", 0.5, "Hi Jo!"]]) },
        { id: 5, leadPhone: "thumbtack-sms-1766600000", messageHistory: "[]" },
      ],
      [ // other conversations with the same phones: Maria wrote back in the inbox copy after the notice
        { id: 9, leadPhone: "+12025550103", messageHistory: history([["user", 20, "Yes, Friday please"]]) },
      ],
    ]);
    const result = await readThumbtackBought(db, [
      { id: 1, leadPhone: "+12025550101", leadSource: "thumbtack", createdAtMs: at(31) },
      { id: 2, leadPhone: "+12025550102", leadSource: "thumbtack", createdAtMs: at(31) },
      { id: 3, leadPhone: "+12025550103", leadSource: "thumbtack", createdAtMs: at(61) },
      { id: 4, leadPhone: "+12025550104", leadSource: "thumbtack", createdAtMs: at(1) },
      { id: 5, leadPhone: "thumbtack-sms-1766600000", leadSource: "thumbtack-sms", createdAtMs: at(10) },
      { id: 6, leadPhone: "+12025550106", leadSource: "form", createdAtMs: at(10) },
    ], NOW);
    expect(Object.fromEntries(result)).toEqual({ 1: "bought", 2: "not_bought", 3: "bought", 4: "checking", 5: "not_bought" });
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
  });
  it("no Thumbtack leads: no query at all (older leads that are not Thumbtack are not looked up)", async () => {
    const db = fakeDb([]);
    expect((await readThumbtackBought(db, [{ id: 6, leadPhone: "+12025550106", leadSource: "form", createdAtMs: NOW - 3 * 24 * 3_600_000 }], NOW)).size).toBe(0);
    expect(db.seen).toEqual([]);
  });
  it("a card linked to the customer's newest conversation (the inbox copy, not marked Thumbtack) gets the status of that phone's Thumbtack lead (owner 2026-12-24: bought lead did not turn green)", async () => {
    const at = (minutesAgo: number) => NOW - minutesAgo * 60_000;
    const db = fakeDb([
      [ // every conversation with these phones
        { id: 20, leadPhone: "+12025550120", leadSource: "thumbtack", createdAt: new Date(at(90)), messageHistory: history([["assistant", 89, "Hi Hal!"], ["user", 89, NOTICE]]) },
        { id: 21, leadPhone: "+12025550120", leadSource: "sms", createdAt: new Date(at(10)), messageHistory: history([["user", 9, "Hi, just booked you on Thumbtack"]]) },
        { id: 31, leadPhone: "+12025550131", leadSource: "sms", createdAt: new Date(at(10)), messageHistory: history([["user", 9, "Hello"]]) },
      ],
    ]);
    const result = await readThumbtackBought(db, [
      { id: 21, leadPhone: "+12025550120", leadSource: "sms", createdAtMs: at(10) }, // Thumbtack card linked to the inbox copy
      { id: 31, leadPhone: "+12025550131", leadSource: "sms", createdAtMs: at(10) }, // no Thumbtack lead for this phone
    ], NOW);
    expect(Object.fromEntries(result)).toEqual({ 21: "bought" });
    expect(db.seen).toHaveLength(1);
    expect(db.seen.every((q) => /^\s*SELECT/i.test(q))).toBe(true);
  });
  it("the same inbox-copy card stays Not bought while Thumbtack still blocks our texts", async () => {
    const at = (minutesAgo: number) => NOW - minutesAgo * 60_000;
    const db = fakeDb([[
      { id: 40, leadPhone: "+12025550140", leadSource: "thumbtack", createdAt: new Date(at(60)), messageHistory: history([["assistant", 59, "Hi Kim!"], ["user", 59, NOTICE]]) },
      { id: 41, leadPhone: "+12025550140", leadSource: null, createdAt: new Date(at(30)), messageHistory: "[]" },
    ]]);
    const result = await readThumbtackBought(db, [{ id: 41, leadPhone: "+12025550140", leadSource: null, createdAtMs: at(30) }], NOW);
    expect(Object.fromEntries(result)).toEqual({ 41: "not_bought" });
  });
  it("the board answer carries the status for listed and found leads, and the list still works if it cannot be read", () => {
    const router = read("server/leadBoardRouter.ts");
    expect(router).toContain("...staffTextFor(phoneKey), ...thumbtackFor(session) };");
    expect(router).toContain("        ...thumbtackFor(session),\n");
    expect(router).toContain("const bought = await readThumbtackBought(db,");
    expect(router).toMatch(/readThumbtackBought\([^;]*\.catch\(error => \{/s);
  });
});
