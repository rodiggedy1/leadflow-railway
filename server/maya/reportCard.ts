/**
 * Report cards (owner-approved 2026-12-28, after the demo: "Approved"): an AI teammate answers a question about the numbers
 * with a card under their reply: number tiles, bars, a line chart, a list of bars or a table, with where the numbers come
 * from and when.
 *
 * Every number and every cell on the card is copied here from the rows a look_up_data lookup returned this turn: the
 * teammate only says which lookup, which columns and how to show them. A column that isn't in that lookup's answer, or a
 * value that isn't a number where a number is shown, is refused with a reason the teammate can fix. The teammate's own
 * words are only the titles and labels. Read-only: nothing here reads the database or changes anything.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { LookupAnswer } from "./dataLookup";

export const REPORT_FORMATS = ["number", "money", "cents", "percent", "decimal", "date", "text"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export type ReportPoint = { label: string; value: number };
export type ReportTile = { label: string; value: number; format: ReportFormat; previous: number | null; better: "up" | "down" };
export type ReportCell = string | number | null;
export type ReportBlock =
  | { kind: "tiles"; tiles: ReportTile[] }
  | { kind: "bars"; title: string; format: ReportFormat; points: ReportPoint[] }
  | { kind: "hbars"; title: string; format: ReportFormat; points: ReportPoint[]; warnBelow: number | null; warnAbove: number | null }
  | { kind: "line"; title: string; format: ReportFormat; labels: string[]; series: Array<{ name: string; values: Array<number | null> }> }
  | { kind: "table"; title: string; columns: Array<{ label: string; format: ReportFormat }>; rows: ReportCell[][]; total: number };
export type Report = { v: 1; title: string; source: string; asOfMs: number; steps: string[]; blocks: ReportBlock[] };

/** One lookup the teammate ran this turn, by its id ("L1", "L2", …). */
export type ReportLookup = { id: string; why: string; answer: LookupAnswer };

export const REPORT_LIMITS = { blocks: 4, tiles: 4, bars: 31, hbars: 20, linePoints: 60, lineSeries: 4, tableRows: 200, tableColumns: 6, steps: 5 } as const;

export const SHOW_REPORT_TOOL: Anthropic.Tool = {
  name: "show_report",
  description: "Show numbers as a report card under your reply: number tiles, a bar chart, a line chart, a list of bars, or a table. "
    + "Use it whenever your answer is numbers: totals, counts, averages, a trend over weeks or months, a comparison or ranking, or a list of more than 3 rows. "
    + "First get the numbers with look_up_data (each answer has a lookupId such as \"L1\"; shape the SQL so each row is one bar, point, tile row or table row, "
    + "with dollar amounts, counts and percentages already worked out); then say here which lookup and which columns to show. "
    + "Every number and cell on the card is taken from that lookup's rows, never typed by you, so a column must be spelled exactly as in the answer. "
    + "Your reply then gives the main finding in one sentence (what matters, not a list of the card's numbers); don't write a table in your reply. "
    + "One report per reply: calling it again replaces it.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "The card's title, a few words, e.g. \"Scheduled revenue, last 4 weeks\"." },
      source: { type: "string", description: "What the numbers are from and the period, e.g. \"bookings · last 4 weeks\" (the card adds the time)." },
      blocks: {
        type: "array", description: `What to show, top to bottom, at most ${REPORT_LIMITS.blocks}.`,
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["tiles", "bars", "hbars", "line", "table"], description: "tiles: up to 4 big numbers; bars: one bar per row (weeks, months, days); hbars: a list of labelled bars, e.g. teams or sources ranked; line: a trend, one or more lines; table: rows and columns." },
            lookup: { type: "string", description: "The lookupId of the look_up_data answer to take the numbers from, e.g. \"L1\"." },
            title: { type: "string", description: "Optional heading above this part." },
            tiles: { type: "array", description: "tiles only.", items: { type: "object", properties: {
              label: { type: "string" }, column: { type: "string" }, format: { type: "string", enum: [...REPORT_FORMATS] },
              row: { type: "integer", description: "Which row, from 0 (default 0)." },
              compare_column: { type: "string", description: "Optional: a column with the earlier value (e.g. last week), for the up/down change." },
              better: { type: "string", enum: ["up", "down"], description: "Whether up is good (default) or down is good (e.g. cancellations)." },
            }, required: ["label", "column", "format"] } },
            label_column: { type: "string", description: "bars, hbars, line: the column with each row's label (week, month, team, source)." },
            value_column: { type: "string", description: "bars, hbars: the column with each row's number." },
            series: { type: "array", description: "line only: the columns to draw, one line each.", items: { type: "object", properties: { column: { type: "string" }, name: { type: "string" } }, required: ["column", "name"] } },
            format: { type: "string", enum: [...REPORT_FORMATS], description: "bars, hbars, line: how the numbers read. money: dollars; cents: amounts stored in cents; percent: 0–100." },
            warn_below: { type: "number", description: "hbars only, optional: bars below this are shown in orange." },
            warn_above: { type: "number", description: "hbars only, optional: bars above this are shown in orange." },
            columns: { type: "array", description: `table only, at most ${REPORT_LIMITS.tableColumns}.`, items: { type: "object", properties: {
              column: { type: "string" }, label: { type: "string" }, format: { type: "string", enum: [...REPORT_FORMATS] },
            }, required: ["column", "label"] } },
          },
          required: ["type", "lookup"],
        },
      },
    },
    required: ["title", "source", "blocks"],
  },
};

const text = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const formatOf = (value: unknown, fallback: ReportFormat): ReportFormat => (REPORT_FORMATS as readonly string[]).includes(value as string) ? value as ReportFormat : fallback;

/** A database value as a number, or null when it isn't one (numbers come back as numbers or, for DECIMAL and BIGINT, as text). */
export function numberFrom(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) { const n = Number(value); return Number.isFinite(n) ? n : null; }
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A row's label as text: a date ("2026-12-13…") reads "Dec 13"; anything else as it is. */
export function labelFrom(value: unknown): string {
  if (value === null || value === undefined) return "—";
  const raw = String(value);
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(raw);
  if (day) { const month = MONTHS[Number(day[2]) - 1]; if (month) return `${month} ${Number(day[3])}`; }
  return raw.replace(/\s+/g, " ").trim().slice(0, 40) || "—";
}

function cellFrom(value: unknown): ReportCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value.slice(0, 200);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  try { return JSON.stringify(value).slice(0, 200); } catch { return null; }
}

class ReportProblem extends Error {}
const problem = (why: string): never => { throw new ReportProblem(why); };

function columnIn(answer: LookupAnswer, lookupId: string, column: unknown, what: string): string {
  const name = text(column, 120);
  if (!name) problem(`Say which column for ${what}.`);
  if (!answer.columns.includes(name)) problem(`${lookupId} has no column "${name}" (its columns: ${answer.columns.join(", ")}).`);
  if (answer.hiddenColumns?.includes(name)) problem(`"${name}" is private and can't be shown.`);
  return name;
}

function numberAt(answer: LookupAnswer, lookupId: string, column: string, row: number): number {
  const value = numberFrom(answer.rows[row]?.[column]);
  if (value === null) problem(`${lookupId} row ${row}, column "${column}" isn't a number (${JSON.stringify(answer.rows[row]?.[column] ?? null)}). Shape the SQL so it is, or show it in a table.`);
  return value as number;
}

function points(answer: LookupAnswer, lookupId: string, block: Record<string, unknown>, max: number): ReportPoint[] {
  const labelColumn = columnIn(answer, lookupId, block.label_column, "the labels (label_column)");
  const valueColumn = columnIn(answer, lookupId, block.value_column, "the numbers (value_column)");
  if (!answer.rows.length) problem(`${lookupId} has no rows to show.`);
  if (answer.rows.length > max) problem(`${lookupId} has ${answer.rows.length} rows; this shows at most ${max}. Group them (GROUP BY week or month) or keep the top ones with ORDER BY … LIMIT ${max}.`);
  return answer.rows.map((row, index) => ({ label: labelFrom(row[labelColumn]), value: numberAt(answer, lookupId, valueColumn, index) }));
}

function buildBlock(raw: unknown, lookups: ReadonlyMap<string, ReportLookup>, used: Set<string>): ReportBlock {
  const block = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const lookupId = text(block.lookup, 10).toUpperCase();
  const lookup = lookups.get(lookupId);
  if (!lookup) problem(lookupId ? `There is no lookup ${lookupId} this turn (yours: ${Array.from(lookups.keys()).join(", ") || "none yet"}). Run look_up_data first.` : "Say which lookup (e.g. \"L1\") each part comes from.");
  const { answer } = lookup!;
  used.add(lookupId);
  const title = text(block.title, 80);
  switch (block.type) {
    case "tiles": {
      const tiles = Array.isArray(block.tiles) ? block.tiles : [];
      if (!tiles.length) problem("tiles needs at least one tile.");
      if (tiles.length > REPORT_LIMITS.tiles) problem(`At most ${REPORT_LIMITS.tiles} tiles.`);
      return { kind: "tiles", tiles: tiles.map((item) => {
        const tile = (item ?? {}) as Record<string, unknown>;
        const label = text(tile.label, 40) || problem("Each tile needs a label.");
        const row = tile.row === undefined || tile.row === null ? 0 : Number(tile.row);
        if (!Number.isSafeInteger(row) || row < 0 || row >= answer.rows.length) problem(`${lookupId} has no row ${String(tile.row ?? 0)} (it has ${answer.rows.length}).`);
        const column = columnIn(answer, lookupId, tile.column, `the tile "${label}"`);
        const compare = tile.compare_column ? columnIn(answer, lookupId, tile.compare_column, `the tile "${label}" comparison`) : null;
        return { label: label as string, value: numberAt(answer, lookupId, column, row), format: formatOf(tile.format, "number"),
          previous: compare ? numberAt(answer, lookupId, compare, row) : null, better: tile.better === "down" ? "down" as const : "up" as const };
      }) };
    }
    case "bars":
      return { kind: "bars", title, format: formatOf(block.format, "number"), points: points(answer, lookupId, block, REPORT_LIMITS.bars) };
    case "hbars": {
      const warn = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
      return { kind: "hbars", title, format: formatOf(block.format, "number"), points: points(answer, lookupId, block, REPORT_LIMITS.hbars),
        warnBelow: warn(block.warn_below), warnAbove: warn(block.warn_above) };
    }
    case "line": {
      const labelColumn = columnIn(answer, lookupId, block.label_column, "the labels along the bottom (label_column)");
      const series = Array.isArray(block.series) ? block.series : [];
      if (!series.length) problem("line needs at least one column in series.");
      if (series.length > REPORT_LIMITS.lineSeries) problem(`At most ${REPORT_LIMITS.lineSeries} lines.`);
      if (answer.rows.length < 2) problem(`${lookupId} needs at least 2 rows for a line.`);
      if (answer.rows.length > REPORT_LIMITS.linePoints) problem(`${lookupId} has ${answer.rows.length} rows; a line shows at most ${REPORT_LIMITS.linePoints}. Group them by week or month.`);
      return { kind: "line", title, format: formatOf(block.format, "number"), labels: answer.rows.map((row) => labelFrom(row[labelColumn])),
        series: series.map((item) => {
          const line = (item ?? {}) as Record<string, unknown>;
          const column = columnIn(answer, lookupId, line.column, "a line");
          return { name: text(line.name, 30) || column, values: answer.rows.map((row, index) => row[column] === null || row[column] === undefined ? null : numberAt(answer, lookupId, column, index)) };
        }) };
    }
    case "table": {
      const columns = Array.isArray(block.columns) ? block.columns : [];
      if (!columns.length) problem("table needs its columns.");
      if (columns.length > REPORT_LIMITS.tableColumns) problem(`At most ${REPORT_LIMITS.tableColumns} columns.`);
      const picked = columns.map((item) => {
        const column = (item ?? {}) as Record<string, unknown>;
        const name = columnIn(answer, lookupId, column.column, "a table column");
        return { name, label: text(column.label, 30) || name, format: formatOf(column.format, "text") };
      });
      const shown = answer.rows.slice(0, REPORT_LIMITS.tableRows);
      return { kind: "table", title, columns: picked.map(({ label, format }) => ({ label, format })),
        rows: shown.map((row) => picked.map((column) => {
          const value = row[column.name];
          if (column.format !== "text" && column.format !== "date" && value !== null && value !== undefined) {
            const n = numberFrom(value);
            if (n === null) problem(`Column "${column.name}" isn't a number in every row (${JSON.stringify(value)}); show it with format text.`);
            return n;
          }
          return cellFrom(value);
        })),
        total: answer.rowCount };
    }
    default:
      return problem(`Unknown part type ${JSON.stringify(block.type ?? null)}: use tiles, bars, hbars, line or table.`);
  }
}

/** The card from the teammate's choices and this turn's lookups, or the reason it can't be made. */
export function buildReport(input: Record<string, unknown>, lookups: ReadonlyMap<string, ReportLookup>, nowMs: number): { ok: true; report: Report } | { ok: false; error: string } {
  try {
    const title = text(input.title, 80) || problem("Give the report a title.");
    const source = text(input.source, 100) || problem("Say what the numbers are from and the period in source.");
    const blocks = Array.isArray(input.blocks) ? input.blocks : [];
    if (!blocks.length) problem("Give at least one part in blocks.");
    if (blocks.length > REPORT_LIMITS.blocks) problem(`At most ${REPORT_LIMITS.blocks} parts.`);
    const used = new Set<string>();
    const built = blocks.map((block) => buildBlock(block, lookups, used));
    // What the teammate looked up for it, as the card's "checked" lines.
    const steps = Array.from(lookups.values()).filter((lookup) => used.has(lookup.id)).map((lookup) => text(lookup.why, 80)).filter(Boolean).slice(0, REPORT_LIMITS.steps);
    return { ok: true, report: { v: 1, title: title as string, source: source as string, asOfMs: nowMs, steps, blocks: built } };
  } catch (error) {
    if (error instanceof ReportProblem) return { ok: false, error: error.message };
    throw error;
  }
}
