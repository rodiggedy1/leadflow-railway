/**
 * Report cards (owner-approved 2026-12-28): an AI teammate shows numbers as a card under their reply. The rules tested here:
 * every number on the card comes from a look_up_data answer this turn (never typed by the AI), a wrong column or a value
 * that isn't a number is refused, the card is saved on the reply, tables written in posts are found, and a card builds in
 * once only. All data here is invented.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { buildReport, labelFrom, numberFrom, REPORT_LIMITS, type ReportLookup } from "./maya/reportCard";
import type { LookupAnswer } from "./maya/dataLookup";
import { claimBuild, countStep, formatValue, reportAsText, reportFromMetadata, shortValue, splitPostTables, tileChange, PLAY_WINDOW_MS } from "../client/src/baseboard/reportModel";

const NOW = Date.parse("2026-12-28T22:04:00Z");
const answer = (columns: string[], rows: Array<Record<string, unknown>>, extra: Partial<LookupAnswer> = {}): LookupAnswer => ({ columns, rows, rowCount: rows.length, ...extra });
const lookups = (...answers: Array<[string, LookupAnswer]>) => new Map<string, ReportLookup>(answers.map(([why, a], index) => [`L${index + 1}`, { id: `L${index + 1}`, why, answer: a }]));

const WEEKS = answer(["week", "revenue", "cleanings"], [
  { week: "2026-11-29", revenue: "18420.00", cleanings: 88 },
  { week: "2026-12-06", revenue: "19960.00", cleanings: 95 },
  { week: "2026-12-13", revenue: "21340.50", cleanings: 101 },
  { week: "2026-12-20", revenue: "17880.00", cleanings: 86 },
]);

describe("report card: numbers only from this turn's lookups", () => {
  it("copies every number from the lookup's rows (text numbers too) and dates read as 'Dec 13'", () => {
    const built = buildReport({ title: "Scheduled revenue, last 4 weeks", source: "bookings · last 4 weeks", blocks: [
      { type: "bars", lookup: "L1", label_column: "week", value_column: "revenue", format: "money" },
    ] }, lookups(["Adding up each week", WEEKS]), NOW);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.report.asOfMs).toBe(NOW);
    expect(built.report.steps).toEqual(["Adding up each week"]);
    expect(built.report.blocks[0]).toEqual({ kind: "bars", title: "", format: "money", points: [
      { label: "Nov 29", value: 18420 }, { label: "Dec 6", value: 19960 }, { label: "Dec 13", value: 21340.5 }, { label: "Dec 20", value: 17880 }] });
  });

  it("ignores any number the AI types itself: tiles take the value from the row and column named", () => {
    const totals = answer(["total", "last_week", "cancels", "cancels_before"], [{ total: 15240, last_week: 14110, cancels: 4, cancels_before: 6 }]);
    const built = buildReport({ title: "This week", source: "bookings · Mon to today", blocks: [{ type: "tiles", lookup: "l1", tiles: [
      { label: "Booked so far", column: "total", format: "money", compare_column: "last_week", value: 999999 },
      { label: "Cancellations", column: "cancels", format: "number", compare_column: "cancels_before", better: "down" },
    ] }] }, lookups(["Comparing weeks", totals]), NOW);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.report.blocks[0]).toEqual({ kind: "tiles", tiles: [
      { label: "Booked so far", value: 15240, format: "money", previous: 14110, better: "up" },
      { label: "Cancellations", value: 4, format: "number", previous: 6, better: "down" }] });
  });

  it("refuses a column that isn't in the answer, naming the columns it has", () => {
    const built = buildReport({ title: "T", source: "s", blocks: [{ type: "bars", lookup: "L1", label_column: "week", value_column: "amount", format: "money" }] }, lookups(["", WEEKS]), NOW);
    expect(built).toEqual({ ok: false, error: expect.stringMatching(/no column "amount".*week, revenue, cleanings/) });
  });

  it("refuses a value that isn't a number where a number is shown", () => {
    const bad = answer(["team", "rate"], [{ team: "Team A", rate: "96" }, { team: "Team B", rate: "about 90" }]);
    const built = buildReport({ title: "T", source: "s", blocks: [{ type: "hbars", lookup: "L1", label_column: "team", value_column: "rate", format: "percent" }] }, lookups(["", bad]), NOW);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.error).toMatch(/row 1, column "rate" isn't a number/);
  });

  it("refuses an unknown lookup, a private column, too many rows and an unknown part", () => {
    const noLookup = buildReport({ title: "T", source: "s", blocks: [{ type: "bars", lookup: "L2", label_column: "week", value_column: "revenue" }] }, lookups(["", WEEKS]), NOW);
    expect(noLookup).toEqual({ ok: false, error: expect.stringMatching(/no lookup L2.*L1/) });
    const hidden = answer(["name", "tokenHash"], [{ name: "A", tokenHash: "[private]" }], { hiddenColumns: ["tokenHash"] });
    const priv = buildReport({ title: "T", source: "s", blocks: [{ type: "table", lookup: "L1", columns: [{ column: "tokenHash", label: "x" }] }] }, lookups(["", hidden]), NOW);
    expect(priv).toEqual({ ok: false, error: expect.stringMatching(/private/) });
    const many = answer(["d", "n"], Array.from({ length: REPORT_LIMITS.bars + 1 }, (_, i) => ({ d: `day ${i}`, n: i })));
    const tooMany = buildReport({ title: "T", source: "s", blocks: [{ type: "bars", lookup: "L1", label_column: "d", value_column: "n" }] }, lookups(["", many]), NOW);
    expect(tooMany).toEqual({ ok: false, error: expect.stringMatching(/at most 31/) });
    const unknown = buildReport({ title: "T", source: "s", blocks: [{ type: "pie", lookup: "L1" }] }, lookups(["", WEEKS]), NOW);
    expect(unknown).toEqual({ ok: false, error: expect.stringMatching(/Unknown part type/) });
    expect(buildReport({ title: "", source: "s", blocks: [] }, lookups(), NOW).ok).toBe(false);
  });

  it("builds a line with one or more series and a table with up to 200 rows and the full count", () => {
    const leads = answer(["week", "website", "thumbtack"], [{ week: "2026-12-01", website: 22, thumbtack: 21 }, { week: "2026-12-08", website: 24, thumbtack: null }, { week: "2026-12-15", website: 26, thumbtack: 20 }]);
    const line = buildReport({ title: "Leads", source: "leads · 3 weeks", blocks: [{ type: "line", lookup: "L1", label_column: "week", format: "number", series: [{ column: "website", name: "Website" }, { column: "thumbtack", name: "Thumbtack" }] }] }, lookups(["", leads]), NOW);
    expect(line.ok && line.report.blocks[0]).toEqual({ kind: "line", title: "", format: "number", labels: ["Dec 1", "Dec 8", "Dec 15"],
      series: [{ name: "Website", values: [22, 24, 26] }, { name: "Thumbtack", values: [21, null, 20] }] });
    const rows = Array.from({ length: 260 }, (_, i) => ({ time: "8:30 AM", client: `Client ${i}`, price: String(15000 + i) }));
    const table = buildReport({ title: "No reply", source: "tomorrow's schedule", blocks: [{ type: "table", lookup: "L1", columns: [
      { column: "time", label: "Time" }, { column: "client", label: "Client" }, { column: "price", label: "Price", format: "cents" }] }] },
      lookups(["", answer(["time", "client", "price"], rows, { rowCount: 260 })]), NOW);
    expect(table.ok).toBe(true);
    if (!table.ok || table.report.blocks[0]!.kind !== "table") return;
    expect(table.report.blocks[0]!.rows).toHaveLength(200);
    expect(table.report.blocks[0]!.rows[0]).toEqual(["8:30 AM", "Client 0", 15000]);
    expect(table.report.blocks[0]!.total).toBe(260);
  });

  it("reads numbers and labels plainly", () => {
    expect(numberFrom("123.45")).toBe(123.45);
    expect(numberFrom("12a")).toBeNull();
    expect(numberFrom(Number.NaN)).toBeNull();
    expect(labelFrom("2026-12-13T00:00:00.000Z")).toBe("Dec 13");
    expect(labelFrom("Team A")).toBe("Team A");
    expect(labelFrom(null)).toBe("—");
  });
});

describe("report card: the agents' tools", () => {
  const message = { id: 700, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "how did revenue do?",
    quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
  const writes = () => { throw new Error("no writes"); };
  const fakeDb = () => ({ execute: async () => [[]], select: writes, insert: writes, update: writes, delete: writes, transaction: writes });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("lookups get an id, show_report builds the card from them, and the card is offered only with the lookup", async () => {
    const { createMayaTools } = await import("./maya/tools");
    const teammate = { name: "Grant", channel: "command", place: "Command Chat" };
    const tools = await createMayaTools(fakeDb() as any, message as any, { nowMs: () => NOW, teammate, lookup: async () => ({ ok: true, answer: WEEKS }) } as any);
    expect(tools.definitions.map((tool) => tool.name)).toContain("show_report");
    const looked = (await tools.run("look_up_data", { sql: "SELECT 1", why: "Reading bookings for the last 4 weeks" })).output as Record<string, unknown>;
    expect(looked.lookupId).toBe("L1");
    expect(looked.rows).toEqual(WEEKS.rows);
    const refused = (await tools.run("show_report", { title: "T", source: "s", blocks: [{ type: "bars", lookup: "L1", label_column: "week", value_column: "nope" }] })).output as Record<string, unknown>;
    expect(refused.error).toMatch(/no column "nope"/);
    expect(tools.report()).toBeNull();
    const shown = await tools.run("show_report", { title: "Revenue", source: "bookings · last 4 weeks", blocks: [{ type: "bars", lookup: "L1", label_column: "week", value_column: "revenue", format: "money" }] });
    expect((shown.output as Record<string, unknown>).shown).toBe(true);
    expect(shown.action).toBeUndefined();
    expect(tools.report()?.steps).toEqual(["Reading bookings for the last 4 weeks"]);

    vi.stubEnv("LOOKUP_DATABASE_URL", "");
    const without = await createMayaTools(fakeDb() as any, message as any, { nowMs: () => NOW, teammate } as any);
    expect(without.definitions.map((tool) => tool.name)).not.toContain("show_report");
  });

  it("the reply saves the card in its details (no new table), in the feed and in threads", () => {
    const chat = readFileSync(new URL("./maya/chat.ts", import.meta.url), "utf8");
    expect(chat).toContain("if (options.report) metadata.report = options.report;");
    expect(chat.match(/report: tools\.report\?\.\(\) \?\? null/g)).toHaveLength(2);
    const board = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
    const cards = board.slice(board.indexOf("function MessageCards("), board.indexOf("type ThreadEntryLike"));
    expect(cards).toContain("<ReportCard report={report} messageId={id} postedAtMs={ts} />");
  });
});

describe("report card on the board", () => {
  it("reads a saved report and leaves out parts it can't read", () => {
    const metadata = JSON.stringify({ report: { title: "Revenue", source: "bookings", asOfMs: NOW, steps: ["Reading"], blocks: [
      { kind: "bars", title: "", format: "money", points: [{ label: "Dec 6", value: 19960 }] }, { kind: "pie" }] } });
    expect(reportFromMetadata(metadata)).toEqual({ title: "Revenue", source: "bookings", asOfMs: NOW, steps: ["Reading"],
      blocks: [{ kind: "bars", title: "", format: "money", points: [{ label: "Dec 6", value: 19960 }] }] });
    expect(reportFromMetadata(JSON.stringify({ todaysJobs: {} }))).toBeNull();
    expect(reportFromMetadata("{not json")).toBeNull();
  });

  it("formats money, cents, percents, dates and short bar labels", () => {
    expect(formatValue(77600, "money")).toBe("$77,600");
    expect(formatValue(209.73, "money")).toBe("$209.73");
    expect(formatValue(28900, "cents")).toBe("$289");
    expect(formatValue(96, "percent")).toBe("96%");
    expect(formatValue("2026-12-29", "date")).toBe("Tue, Dec 29");
    expect(formatValue(null, "money")).toBe("—");
    expect(shortValue(18420, "money")).toBe("$18.4K");
    expect(shortValue(-2000, "money")).toBe("-$2K");
    expect(shortValue(42, "number")).toBe("42");
  });

  it("tile changes: up is good unless the tile says down is", () => {
    expect(tileChange({ label: "Booked", value: 15240, format: "money", previous: 14110, better: "up" })).toEqual({ text: "▲ 8%", good: true, flat: false });
    expect(tileChange({ label: "Cancels", value: 4, format: "number", previous: 6, better: "down" })).toEqual({ text: "▼ 33%", good: true, flat: false });
    expect(tileChange({ label: "Rate", value: 4.8, format: "decimal", previous: null, better: "up" })).toBeNull();
    expect(countStep(370, 0.5)).toBe(185);
    expect(countStep(209.73, 1)).toBe(209.73);
  });

  it("finds tables written in a post (Grant's 3 unconfirmed) and leaves posts without one alone", () => {
    const post = "3 haven't confirmed for tomorrow:\n| Time | Client | Team |\n|---|---|---|\n| 8:30 AM | Dana Reyes | Team B |\n| 12:30 PM | Kim Ray | Team B |\n| 2:30 PM | Lee Shaw | Team A |\nWant me to text them?";
    expect(splitPostTables(post)).toEqual([
      { kind: "text", text: "3 haven't confirmed for tomorrow:" },
      { kind: "table", header: ["Time", "Client", "Team"], rows: [["8:30 AM", "Dana Reyes", "Team B"], ["12:30 PM", "Kim Ray", "Team B"], ["2:30 PM", "Lee Shaw", "Team A"]], numeric: [false, false, false] },
      { kind: "text", text: "Want me to text them?" }]);
    expect(splitPostTables("Price is $289 | you set $200")).toBeNull();
    expect(splitPostTables("| Team | Jobs |\n| :-- | --: |\n| A | 12 |\n| B | $1,200 |")![0]).toMatchObject({ numeric: [false, true] });
  });

  it("builds in once, only when new: a reload or an old post shows it finished", () => {
    const saved = new Map<string, string>();
    const store = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
    expect(claimBuild(9001, NOW - 30_000, NOW, store)).toBe(true);
    expect(claimBuild(9001, NOW - 30_000, NOW, store)).toBe(false);
    expect(claimBuild(9002, NOW - PLAY_WINDOW_MS - 1, NOW, store)).toBe(false);
    expect(claimBuild(undefined, NOW, NOW, store)).toBe(false);
    expect(JSON.parse(saved.get("lf-report-played")!)).toEqual([9001]);
  });

  it("turns off its motion for people who turn motion off", () => {
    const css = readFileSync(new URL("../client/src/baseboard/report-card.css", import.meta.url), "utf8");
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[^}]*animation: none !important; transition: none !important;/);
    const card = readFileSync(new URL("../client/src/baseboard/ReportCard.tsx", import.meta.url), "utf8");
    expect(card).toContain("!reducedMotion() && claimBuild(");
  });

  it("Copy gives a spreadsheet-ready text with the source", () => {
    const text = reportAsText({ title: "Revenue", source: "bookings", asOfMs: NOW, steps: [], blocks: [{ kind: "table", title: "", columns: [{ label: "Client", format: "text" }, { label: "Price", format: "cents" }], rows: [["Dana Reyes", 28900]], total: 1 }] });
    expect(text).toBe("Revenue\n\nClient\tPrice\nDana Reyes\t$289\n\nFrom bookings");
  });
});

// Owner, 2026-12-28: "it should default to doing tables etc. unless i specifically ask for pdfs", and a long list must not
// fail with "the answer was too long to finish".
describe("tables by default, PDFs only when asked", async () => {
  const { MAYA_INSTRUCTIONS, plainFailureReason } = await import("./maya/chat");
  const { dutiesInstructions } = await import("./maya/morning");
  const toolsSource = readFileSync(new URL("./maya/tools.ts", import.meta.url), "utf8");
  const chatSource = readFileSync(new URL("./maya/chat.ts", import.meta.url), "utf8");

  it("the PDF tool is for when someone asks for a PDF; lists and tables go in a report card", () => {
    const description = toolsSource.slice(toolsSource.indexOf('{ name: "attach_document"'), toolsSource.indexOf("input_schema", toolsSource.indexOf('{ name: "attach_document"')));
    expect(description).toMatch(/only when the person asks for a PDF/);
    expect(description).toMatch(/Lists, tables and numbers go in a report card with show_report/);
    expect(description).not.toMatch(/when what you have to give is long/);
  });

  it("every teammate is told to show lists and numbers with show_report and never type a long table", () => {
    expect(MAYA_INSTRUCTIONS).toMatch(/show it with show_report when you have them; never type a long list or table yourself\. Make a PDF only when someone asks for a PDF or document\./);
  });

  it("a summary or check-in comes as a short summary plus a table, a PDF only if asked", () => {
    const text = dutiesInstructions({ name: "Elena", channel: "money", role: "", place: "", forPerson: "Sam", duties: [{ text: "Unpaid cleanings" }] as never });
    expect(text).toMatch(/report card table \(look_up_data, then show_report\)/);
    expect(text).toMatch(/a PDF with attach_document only if they ask for one/);
    expect(text).not.toMatch(/as a PDF with attach_document\. /);
  });

  it("an answer can be up to 8000 tokens long, and the cut-off note no longer suggests a PDF", () => {
    expect(chatSource).toMatch(/const MAX_TOKENS = 8000;/);
    expect(plainFailureReason("the answer was cut off")).toBe("the answer was too long to finish: ask for a shorter answer");
  });

  it("a table card holds up to 200 rows", () => {
    expect(REPORT_LIMITS.tableRows).toBe(200);
  });
});
