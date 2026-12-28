/**
 * Report cards (owner-approved 2026-12-28, after the demo) and tables in AI teammates' posts: how the board reads a saved
 * report (metadata.report, server/maya/reportCard.ts), formats its numbers, finds "| a | b |" tables in a post, and decides
 * whether a card builds in (once, when it first arrives) or shows finished. Display only.
 */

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
export type Report = { title: string; source: string; asOfMs: number; steps: string[]; blocks: ReportBlock[] };

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const fmt = (value: unknown, fallback: ReportFormat): ReportFormat => (REPORT_FORMATS as readonly string[]).includes(value as string) ? value as ReportFormat : fallback;
const points = (value: unknown): ReportPoint[] => (Array.isArray(value) ? value : []).flatMap((point) => {
  const n = num((point as ReportPoint | null)?.value);
  return n === null ? [] : [{ label: str((point as ReportPoint).label), value: n }];
});

function blockFrom(raw: unknown): ReportBlock | null {
  const block = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const title = str(block.title);
  switch (block.kind) {
    case "tiles": {
      const tiles = (Array.isArray(block.tiles) ? block.tiles : []).flatMap((item) => {
        const tile = (item ?? {}) as Record<string, unknown>;
        const value = num(tile.value);
        return value === null ? [] : [{ label: str(tile.label), value, format: fmt(tile.format, "number"), previous: num(tile.previous), better: tile.better === "down" ? "down" as const : "up" as const }];
      });
      return tiles.length ? { kind: "tiles", tiles } : null;
    }
    case "bars": { const list = points(block.points); return list.length ? { kind: "bars", title, format: fmt(block.format, "number"), points: list } : null; }
    case "hbars": { const list = points(block.points); return list.length ? { kind: "hbars", title, format: fmt(block.format, "number"), points: list, warnBelow: num(block.warnBelow), warnAbove: num(block.warnAbove) } : null; }
    case "line": {
      const labels = (Array.isArray(block.labels) ? block.labels : []).map(str);
      const series = (Array.isArray(block.series) ? block.series : []).flatMap((item) => {
        const line = (item ?? {}) as Record<string, unknown>;
        const values = (Array.isArray(line.values) ? line.values : []).map(num);
        return values.length === labels.length ? [{ name: str(line.name), values }] : [];
      });
      return labels.length >= 2 && series.length ? { kind: "line", title, format: fmt(block.format, "number"), labels, series } : null;
    }
    case "table": {
      const columns = (Array.isArray(block.columns) ? block.columns : []).map((item) => {
        const column = (item ?? {}) as Record<string, unknown>;
        return { label: str(column.label), format: fmt(column.format, "text") };
      });
      if (!columns.length) return null;
      const rows = (Array.isArray(block.rows) ? block.rows : []).filter(Array.isArray).map((row) =>
        columns.map((_column, index) => { const cell = (row as unknown[])[index]; return typeof cell === "string" || num(cell) !== null ? cell as ReportCell : null; }));
      return { kind: "table", title, columns, rows, total: num(block.total) ?? rows.length };
    }
    default:
      return null;
  }
}

/** The report saved on a message, or null (none, or it can't be read). */
export function reportFromMetadata(metadata: string | null | undefined): Report | null {
  if (!metadata || !metadata.includes("\"report\"")) return null;
  try {
    const raw = (JSON.parse(metadata) as { report?: unknown }).report as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object") return null;
    const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).map(blockFrom).filter((block): block is ReportBlock => block !== null);
    if (!blocks.length) return null;
    return { title: str(raw.title), source: str(raw.source), asOfMs: num(raw.asOfMs) ?? 0, blocks,
      steps: (Array.isArray(raw.steps) ? raw.steps : []).map(str).filter(Boolean) };
  } catch { return null; }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const whole = (value: number) => Math.round(value).toLocaleString("en-US");
const dollars = (value: number) => {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}$${Number.isInteger(abs) ? whole(abs) : abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** A value as the card shows it. */
export function formatValue(value: ReportCell, format: ReportFormat): string {
  if (value === null) return "—";
  if (typeof value === "string") {
    if (format === "date") {
      const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
      if (day) {
        const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
        const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
        if (MONTHS[m - 1] && weekday) return `${weekday}, ${MONTHS[m - 1]} ${d}`;
      }
    }
    return value;
  }
  switch (format) {
    case "money": return dollars(value);
    case "cents": return dollars(Math.round(value) / 100);
    case "percent": return `${Math.abs(value) >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)}%`;
    case "decimal": return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
    default: return Number.isInteger(value) ? whole(value) : value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  }
}

/** A short value for the top of a bar: "$18.4K", "12.3K"; small numbers as usual. */
export function shortValue(value: number, format: ReportFormat): string {
  const amount = format === "cents" ? value / 100 : value;
  const money = format === "money" || format === "cents";
  const abs = Math.abs(amount);
  if (abs >= 1000 && (money || format === "number")) {
    const big = abs >= 1_000_000;
    const scaled = (abs / (big ? 1_000_000 : 1000)).toFixed(1).replace(/\.0$/, "");
    return `${amount < 0 ? "-" : ""}${money ? "$" : ""}${scaled}${big ? "M" : "K"}`;
  }
  return formatValue(value, format);
}

/** A tile's change from its earlier value: "▲ 8%", with whether that is good news. Null without an earlier value. */
export function tileChange(tile: ReportTile): { text: string; good: boolean; flat: boolean } | null {
  if (tile.previous === null) return null;
  const diff = tile.value - tile.previous;
  if (diff === 0) return { text: "No change", good: true, flat: true };
  const up = diff > 0;
  const pct = tile.previous !== 0 ? Math.round(Math.abs(diff) / Math.abs(tile.previous) * 100) : null;
  const amount = pct !== null && tile.format !== "percent" ? `${pct}%` : formatValue(Math.abs(diff), tile.format === "percent" ? "number" : tile.format) + (tile.format === "percent" ? " pts" : "");
  return { text: `${up ? "▲" : "▼"} ${amount}`, good: up === (tile.better === "up"), flat: false };
}

/** The number a count-up shows on the way: whole numbers stay whole. */
export function countStep(final: number, progress: number): number {
  const value = final * Math.min(1, Math.max(0, progress));
  return Number.isInteger(final) ? Math.round(value) : Math.round(value * 100) / 100;
}

// ---- Tables written in a post ("| Time | Client |" / "|---|---|" / rows) ----

export type PostSegment = { kind: "text"; text: string } | { kind: "table"; header: string[]; rows: string[][]; numeric: boolean[] };

const SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const isRow = (line: string) => line.includes("|") && line.trim().length > 1;
function cells(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|") && !inner.endsWith("\\|")) inner = inner.slice(0, -1);
  return inner.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
}
const NUMERIC = /^[-+]?\$?\s?[\d,]+(\.\d+)?\s?(%|k|K)?$/;

/** A post split into its text and its tables, or null when it has no table. */
export function splitPostTables(body: string): PostSegment[] | null {
  const lines = body.split("\n");
  const segments: PostSegment[] = [];
  let text: string[] = [];
  let found = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isRow(line) && i + 1 < lines.length && SEPARATOR.test(lines[i + 1]!) && !SEPARATOR.test(line)) {
      const header = cells(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && isRow(lines[j]!) && !SEPARATOR.test(lines[j]!)) {
        const row = cells(lines[j]!);
        rows.push(header.map((_cell, index) => row[index] ?? ""));
        j += 1;
      }
      if (text.join("\n").trim()) segments.push({ kind: "text", text: text.join("\n").trim() });
      text = [];
      const numeric = header.map((_cell, index) => rows.length > 0 && rows.every((row) => !row[index] || NUMERIC.test(row[index]!.replace(/\*\*/g, ""))));
      segments.push({ kind: "table", header, rows, numeric });
      found = true;
      i = j - 1;
      continue;
    }
    text.push(line);
  }
  if (!found) return null;
  if (text.join("\n").trim()) segments.push({ kind: "text", text: text.join("\n").trim() });
  return segments;
}

// ---- Building in once ----

/** How long after it was posted a report still builds in when it first shows (older ones show finished). */
export const PLAY_WINDOW_MS = 2 * 60_000;
const PLAYED_KEY = "lf-report-played";
const PLAYED_MAX = 60;

type Store = Pick<Storage, "getItem" | "setItem">;
const memoryPlayed = new Set<number>();

/** Whether this report builds in now: it is new (posted under 2 minutes ago) and hasn't built in on this device yet.
 *  Saying yes marks it, so a reload or scrolling back shows it finished. */
export function claimBuild(messageId: number | undefined, postedAtMs: number, nowMs: number, store: Store | null = safeStorage()): boolean {
  if (!messageId || !Number.isFinite(postedAtMs) || nowMs - postedAtMs > PLAY_WINDOW_MS || nowMs - postedAtMs < -60_000) return false;
  if (memoryPlayed.has(messageId)) return false;
  memoryPlayed.add(messageId);
  let played: number[] = [];
  try { played = JSON.parse(store?.getItem(PLAYED_KEY) ?? "[]") as number[]; } catch { played = []; }
  if (!Array.isArray(played)) played = [];
  if (played.includes(messageId)) return false;
  try { store?.setItem(PLAYED_KEY, JSON.stringify([...played, messageId].slice(-PLAYED_MAX))); } catch { /* still builds once here */ }
  return true;
}

function safeStorage(): Store | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/** The report as text for a spreadsheet (tab-separated). */
export function reportAsText(report: Report): string {
  const parts = [report.title];
  for (const block of report.blocks) {
    if (block.kind === "tiles") parts.push(block.tiles.map((tile) => `${tile.label}\t${formatValue(tile.value, tile.format)}`).join("\n"));
    else if (block.kind === "bars" || block.kind === "hbars") parts.push([block.title, ...block.points.map((point) => `${point.label}\t${formatValue(point.value, block.format)}`)].filter(Boolean).join("\n"));
    else if (block.kind === "line") parts.push([block.title, ["", ...block.series.map((line) => line.name)].join("\t"),
      ...block.labels.map((label, index) => [label, ...block.series.map((line) => formatValue(line.values[index] ?? null, block.format))].join("\t"))].filter(Boolean).join("\n"));
    else parts.push([block.title, block.columns.map((column) => column.label).join("\t"),
      ...block.rows.map((row) => row.map((cell, index) => formatValue(cell, block.columns[index]!.format)).join("\t"))].filter(Boolean).join("\n"));
  }
  parts.push(`From ${report.source}`);
  return parts.join("\n\n");
}
