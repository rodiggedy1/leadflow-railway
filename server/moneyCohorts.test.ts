// Money Desk cohorts (owner-approved 2026-12-28): the five cohorts, the fine-tuning, "new today", the text checks, {price},
// the morning line, and Rafael's send rule (a cohort is sent only when a person asked in their own message). Invented
// people and 555 numbers only; nothing here touches a database or sends anything.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  COHORT_INFO, COHORT_KEYS, DEFAULT_CHOICES, applyCohortChange, areaOf, checkCohortText, cohortMorningLine, cohortSummaries, cohortView, fitStore,
  matchPeople, priceNote, rollStore, splitCohorts, stateFromZip, type CohortPeople, type CohortStore,
} from "./money/moneyCohorts";
import { priceInNote, textFor } from "./groupTexts";
import { easternDate } from "./maya/paymentsCheck";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-28T15:00:00Z"); // 10 AM Eastern
const TODAY = easternDate(NOW);
const daysAgo = (days: number) => NOW - days * DAY;
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const quote = (phone: string, name: string, days: number, cents: number | null) =>
  ({ phone, name, source: "thumbtack", quotedAtMs: daysAgo(days), amountCents: cents, outcome: null, service: "Deep Cleaning" }) as any;
const regular = (phone: string, name: string, daysSince: number, gap = 14, price: number | null = 16_500, next: string | null = null) =>
  ({ phone, name, lastCleaning: "2026-11-20", usualGapDays: gap, daysSinceLast: daysSince, nextAppointment: next, priceCents: price, frequency: "Bi-weekly" }) as any;
const oneTime = (phone: string, name: string, offer: number | null) => ({ phone, name, service: "Deep Cleaning", jobDate: "2026-12-20", offerCents: offer }) as any;

function people(): CohortPeople {
  return splitCohorts({
    nowMs: NOW,
    quoted: [quote("5555550101", "Dana Test", 1, 22_000), quote("5555550102", "Eli Sample", 3, 15_000), quote("5555550103", "Fay Example", 6, 30_000),
      quote("5555550104", "Gus Test", 20, 19_000), quote("5555550105", "Hal Stop", 2, 18_000)],
    regulars: [regular("5555550201", "Ivy Test", 20), regular("5555550202", "Jon Sample", 45), regular("5555550203", "Kay Booked", 30, 14, 16_500, "2027-01-03")],
    oneTime: [oneTime("5555550301", "Lou Example", 14_000), oneTime("5555550302", "May Noprice", null)],
    areas: new Map([["5555550101", { city: "DC", state: "DC" }], ["5555550102", { city: "Arlington", state: "VA" }], ["5555550103", { city: "Bethesda", state: "MD" }]]),
    optedOut: new Set(["5555550105"]),
  });
}
const freshStore = (p: CohortPeople, overrides: Partial<CohortStore> = {}): CohortStore => ({ ...rollStore(null, p, NOW), ...overrides });

describe("splitting the Money Desk into five cohorts", () => {
  it("hot is priced 1–3 days ago, cooling 4–14; regulars split by visits late; opted-out and already-booked people are left out", () => {
    const p = people();
    expect(p.hot.map(x => x.name)).toEqual(["Dana Test", "Eli Sample"]);
    expect(p.cooling.map(x => x.name)).toEqual(["Fay Example"]);
    expect(p.late.map(x => x.name)).toEqual(["Ivy Test"]);
    expect(p.quiet.map(x => x.name)).toEqual(["Jon Sample"]);
    expect(p.one_time.map(x => x.name)).toEqual(["Lou Example", "May Noprice"]);
    const everyone = COHORT_KEYS.flatMap(key => p[key].map(x => x.phone));
    expect(everyone).not.toContain("5555550105"); // STOP list
    expect(everyone).not.toContain("5555550104"); // quoted 20 days ago
    expect(everyone).not.toContain("5555550203"); // next visit already booked
    expect(p.hot[0]).toMatchObject({ priceCents: 22_000, city: "DC", state: "DC" });
    expect(p.hot[0]!.detail).toContain("Priced $220");
  });
  it("reads the area from an address: state words, ZIP codes, Washington is DC", () => {
    expect(areaOf("1407 Jefferson Rd, Fort Washington, MD 20744")).toEqual({ city: "Fort Washington", state: "MD" });
    expect(areaOf("12 Elm St NW, Washington, DC 20001")).toEqual({ city: "DC", state: "DC" });
    expect(areaOf("55 Oak Ave, Arlington 22201")).toMatchObject({ state: "VA" });
    expect(areaOf("")).toEqual({ city: null, state: null });
    expect(stateFromZip("20852")).toBe("MD");
    expect(stateFromZip("10001")).toBeNull();
  });
});

describe("who gets the text", () => {
  it("everyone gets it by default; the fine-tuning leaves people out with a plain reason, in the board's order", () => {
    const p = people();
    const store = freshStore(p);
    expect(cohortView("hot", p, store, {}, NOW).rows.map(r => r.gets)).toEqual([true, true]);
    const choices = { ...DEFAULT_CHOICES, state: "DC", minCents: 20_000 };
    const view = cohortView("hot", p, { ...store, choices: { hot: choices } }, {}, NOW);
    expect(view.rows.map(r => [r.name, r.why])).toEqual([["Dana Test", null], ["Eli Sample", "Not in DC"]]);
    expect(view.gets).toBe(1);
    expect(view.worthCents).toBe(22_000);
  });
  it("skips anyone texted from the Money Desk this week (on by default), and never texts anyone twice in a day", () => {
    const p = people();
    const store = freshStore(p, { sent: { "5555550101": NOW - 2 * DAY, "5555550102": NOW - 60_000 } });
    const view = cohortView("hot", p, store, {}, NOW);
    expect(view.rows.map(r => r.why)).toEqual(["Texted this week", "Texted today"]);
    const off = cohortView("hot", p, { ...store, choices: { hot: { ...DEFAULT_CHOICES, skipTexted: false, added: ["5555550102"] } } }, {}, NOW);
    expect(off.rows.map(r => r.why)).toEqual([null, "Texted today"]); // put back can't override a text already sent today
    // The old one-by-one Text button counts too.
    const marked = cohortView("cooling", p, freshStore(p), { "quoted:5555550103": { atMs: NOW - DAY, by: "Jo" } }, NOW);
    expect(marked.rows[0]!.why).toBe("Texted this week");
  });
  it("a text with {price} leaves out people with no price; × and Put back work by phone", () => {
    const p = people();
    const view = cohortView("one_time", p, freshStore(p), {}, NOW);
    expect(view.rows.map(r => r.why)).toEqual([null, "No price for the text"]);
    const off = cohortView("hot", p, freshStore(p, { choices: { hot: { ...DEFAULT_CHOICES, removed: ["5555550101"] } } }), {}, NOW);
    expect(off.rows[0]!.why).toBe("Taken off");
  });
  it("NEW TODAY: people not on yesterday's list, only once there was a yesterday; 'only new today' keeps just them", () => {
    const p = people();
    expect(cohortView("hot", p, freshStore(p), {}, NOW).newCount).toBe(0);
    const yesterday = { ...rollStore(null, p, NOW - DAY), members: { hot: ["5555550101"] } as any };
    const today = rollStore(yesterday, p, NOW);
    expect(today).toMatchObject({ day: TODAY, hadYesterday: true, choices: {} });
    const view = cohortView("hot", p, { ...today, choices: { hot: { ...DEFAULT_CHOICES, onlyNew: true } } }, {}, NOW);
    expect(view.rows.map(r => [r.name, r.isNew, r.why])).toEqual([["Dana Test", false, "Not new today"], ["Eli Sample", true, null]]);
  });
  it("a new day resets yesterday's fine-tuning and drops texted marks older than 8 days; the same day keeps them", () => {
    const p = people();
    const stored = { ...rollStore(null, p, NOW - DAY), choices: { hot: { ...DEFAULT_CHOICES, state: "DC" } }, sent: { a: NOW - 9 * DAY, b: NOW - 2 * DAY } };
    expect(rollStore(stored, p, NOW)).toMatchObject({ choices: {}, sent: { b: NOW - 2 * DAY } });
    const same = { ...stored, day: TODAY };
    expect(rollStore(same, p, NOW).choices).toEqual(same.choices);
  });
  it("the stored row stays under the column limit", () => {
    const big: CohortStore = { ...freshStore(people()), sent: Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`55555${String(i).padStart(5, "0")}`, NOW - i])) };
    expect(JSON.stringify(fitStore(big)).length).toBeLessThanOrEqual(60_000);
  });
  it("summaries list all five cohorts", () => {
    const p = people();
    expect(cohortSummaries(p, freshStore(p), {}, NOW).map(s => [s.key, s.count])).toEqual([["hot", 2], ["cooling", 1], ["late", 1], ["quiet", 1], ["one_time", 2]]);
  });
});

describe("changes from the board and from Rafael", () => {
  const p = people();
  it("area, price, new-today, skip; areas other than DC, MD, VA are refused", () => {
    const changed = applyCohortChange(undefined, { state: "dc", minDollars: 180, onlyNew: true, skipTexted: false }, p.hot, "Jo");
    expect(changed).toMatchObject({ ok: true, choices: { state: "DC", minCents: 18_000, onlyNew: true, skipTexted: false } });
    expect(applyCohortChange(undefined, { state: "NY" }, p.hot, "Jo")).toMatchObject({ ok: false });
    expect(applyCohortChange(undefined, { state: "any" }, p.hot, "Jo")).toMatchObject({ ok: true, choices: { state: null } });
    expect(applyCohortChange(undefined, { minDollars: 0 }, p.hot, "Jo")).toMatchObject({ ok: true, choices: { minCents: null } });
  });
  it("people by name or phone; unknown and unclear names come back", () => {
    expect(matchPeople(p.hot, ["Dana", "5555550102", "Zed", ""])).toEqual({ phones: ["5555550101", "5555550102"], notFound: ["Zed"], unclear: [] });
    expect(matchPeople([...p.hot, { ...p.hot[0]!, phone: "5555550109", name: "Dana Other" }], ["dana"]).unclear).toHaveLength(1);
    const removed = applyCohortChange(undefined, { remove: ["Eli"] }, p.hot, "Jo");
    expect(removed).toMatchObject({ ok: true, choices: { removed: ["5555550102"] } });
    const back = applyCohortChange((removed as any).choices, { putBack: ["Eli"] }, p.hot, "Jo");
    expect(back).toMatchObject({ ok: true, choices: { removed: [], added: ["5555550102"] } });
  });
  it("the text: checked, saved with who changed it, back to the usual text, and reset keeps the day's sends", () => {
    expect(checkCohortText("")).toMatch(/empty/);
    expect(checkCohortText("x".repeat(481))).toMatch(/481/);
    expect(checkCohortText("Hi {first}")).toMatch(/\{first\}/);
    expect(checkCohortText("Hi {name}, your {price} quote")).toBeNull();
    const set = applyCohortChange(undefined, { text: "  Hi {name}! Saturday openings. " }, p.hot, "Rafael");
    expect(set).toMatchObject({ ok: true, choices: { text: "Hi {name}! Saturday openings.", textBy: "Rafael" } });
    expect(applyCohortChange((set as any).choices, { text: null }, p.hot, "Jo")).toMatchObject({ ok: true, choices: { text: null, textBy: null } });
    const sends = [{ groupTextId: 4, atMs: NOW, by: "Jo", people: 2 }];
    expect(applyCohortChange({ ...DEFAULT_CHOICES, state: "DC", sends }, { reset: true }, p.hot, "Jo")).toMatchObject({ ok: true, choices: { state: null, sends } });
  });
  it("each cohort's usual text is short, signed by Rafael, and uses only {name} and {price}", () => {
    for (const key of COHORT_KEYS) {
      expect(checkCohortText(COHORT_INFO[key].text)).toBeNull();
      expect(COHORT_INFO[key].text).toMatch(/^Hi \{name\}/);
      expect(COHORT_INFO[key].text).toContain("Rafael");
    }
  });
});

describe("{price} in a group text", () => {
  it("each person's row says the amount, and the text fills it in", () => {
    expect(priceNote("hot", { priceCents: 22_000 })).toBe("Quoted $220");
    expect(priceNote("one_time", { priceCents: 14_000 })).toBe("Every 2 weeks $140");
    expect(priceNote("late", { priceCents: 16_500 })).toBe("Usual $165");
    expect(priceNote("hot", { priceCents: null })).toBeNull();
    expect(priceInNote("Quoted $1,220")).toBe("$1,220");
    expect(textFor({ textEn: "Hi {name}, your {price} quote", textEs: null } as any, { name: "Dana Test", language: "en", note: "Quoted $220" })).toBe("Hi Dana, your $220 quote");
    // Group texts without {price} are unchanged.
    expect(textFor({ textEn: "Hi {name}!", textEs: null } as any, { name: "Dana Test", language: "en", note: "VIP" })).toBe("Hi Dana!");
  });
});

describe("the morning line", () => {
  it("one short line: who is new and that the texts are ready", () => {
    const p = people();
    const yesterday = { ...rollStore(null, p, NOW - DAY), members: { hot: ["5555550101"] } as any };
    const line = cohortMorningLine(cohortSummaries(p, rollStore(yesterday, p, NOW), {}, NOW));
    expect(line).toMatch(/^Good morning! 6 new people since yesterday \(1 in Hot quotes/);
    expect(line).toContain("5 cohorts with 7 people");
    expect(cohortMorningLine(cohortSummaries({ hot: [], cooling: [], late: [], quiet: [], one_time: [] }, freshStore(p), {}, NOW))).toBe("Good morning! Nobody to text on the Money Desk today.");
    expect(line).not.toMatch(/persons/);
  });
});

describe("Rafael's cohort tools", () => {
  const message = (authorRole: string) => ({ id: 9, channel: "money-desk", cleanerJobId: null, dmThread: null, authorName: authorRole === "agent" ? "Maya" : "Jo Park",
    authorRole, body: "send the hot quotes", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });
  it("money_cohort_send refuses when a teammate (not a person) asked, and touches nothing", async () => {
    const { createMayaTools } = await import("./maya/tools");
    const db = new Proxy({}, { get: () => vi.fn(() => { throw new Error("no database in this test"); }) });
    const tools = await createMayaTools(db as any, message("agent") as any, { nowMs: () => NOW, teammate: { name: "Rafael", channel: "money-desk", place: "the Money Desk board" } } as any);
    const result = await tools.run("money_cohort_send", { cohort: "hot" });
    expect(result.action).toMatchObject({ tool: "money_cohort_send", ok: false });
    expect(JSON.stringify(result.output)).toMatch(/only when a person asks/);
  });
  it("the three tools exist; only the read is read-only; the send needs a person's own ask in code", () => {
    const tools = read("server/maya/tools.ts");
    for (const name of ["money_cohorts", "money_cohort_change", "money_cohort_send"]) expect(tools).toContain(`name: "${name}"`);
    expect(tools).toMatch(/READ_ONLY = \[[^\]]*"money_cohorts"/);
    expect(tools).not.toMatch(/READ_ONLY = \[[^\]]*"money_cohort_(change|send)"/);
    const send = tools.slice(tools.indexOf('case "money_cohort_send"'), tools.indexOf('case "call_staff"'));
    expect(send.indexOf("if (!personAsked)")).toBeGreaterThan(0);
    expect(send.indexOf("if (!personAsked)")).toBeLessThan(send.indexOf("await createCohortGroupText"));
    expect(send).toContain("draftedGroupTexts.push");
    expect(send).not.toContain("sendGroupText(");
  });
  it("the board's Send goes through the group text engine only, and only from the Send mutation", () => {
    const router = read("server/moneyDeskRouter.ts");
    const sendRoute = router.slice(router.indexOf("sendCohort:"), router.indexOf("reports:"));
    expect(sendRoute).toContain("sendCohortFromBoard(db");
    expect(sendRoute).toContain("liveGroupTextDeps(db)");
    const reads = router.slice(router.indexOf("cohorts: agentProcedure"), router.indexOf("changeCohort:"));
    expect(reads).not.toMatch(/sendCohortFromBoard|createCohortGroupText|sendGroupText|\.insert\(|\.update\(|mutation/);
  });
});
