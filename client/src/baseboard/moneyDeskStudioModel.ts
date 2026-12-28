// Money Desk cohort studio (owner-approved 2026-12-28): small pure helpers for the studio screen
// (tested in server/moneyDeskStudioModel.test.ts). The board is the studio: cohorts left, people in the middle, the text
// and Send on the right with the board chat under it.

export type StudioCohortKey = "hot" | "cooling" | "late" | "quiet" | "one_time";
export type StudioRow = {
  phone: string; name: string; detail: string; priceCents: number | null; worthCents: number | null; worthLabel: string | null;
  city: string | null; state: string | null; isNew: boolean; gets: boolean; why: string | null; putBack: boolean;
};

/** Below this width the board chat folds into a "Chat" tab on the right edge. */
export const CHAT_FOLD_PX = 1360;
/** The studio refreshes while it is on screen. */
export const STUDIO_POLL_MS = 8_000;

export const COHORT_GLYPH: Record<StudioCohortKey, string> = { hot: "🔥", cooling: "🧊", late: "⏰", quiet: "🌙", one_time: "🔁" };

export function dollars(cents: number | null | undefined): string {
  if (cents == null) return "";
  const value = cents / 100;
  if (value >= 10_000) return `$${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

export const peopleWord = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first && !/^\+?\d/.test(first) ? first : "there";
}

/** The text as one person gets it ({name} and {price} filled in), for the "As Dana ›" preview. */
export function previewText(text: string, row: Pick<StudioRow, "name" | "priceCents"> | null): string {
  if (!row) return text;
  return text.replace(/\{\s*name\s*\}/gi, firstName(row.name)).replace(/\{\s*price\s*\}/gi, () => dollars(row.priceCents)).trim();
}

/** Who to show in the preview: the first person who gets the text, then the next one on each tap. */
export function previewRow(rows: readonly StudioRow[], index: number): StudioRow | null {
  const getting = rows.filter(row => row.gets);
  if (!getting.length) return null;
  return getting[((index % getting.length) + getting.length) % getting.length] ?? null;
}

/** Characters left for one SMS-friendly text (the server allows up to 480). */
export const TEXT_LIMIT = 480;

/** "DC · Arlington, VA" for a row. */
export function areaLabel(row: Pick<StudioRow, "city" | "state">): string {
  if (row.city && row.state && row.city !== row.state) return `${row.city}, ${row.state}`;
  return row.city ?? row.state ?? "";
}

/** Rows in screen order: getting the text first (new today on top), then the ones left out. */
export function sortedRows(rows: readonly StudioRow[]): StudioRow[] {
  return rows.map((row, index) => ({ row, index }))
    .sort((a, b) => Number(b.row.gets) - Number(a.row.gets) || (a.row.gets ? Number(b.row.isNew) - Number(a.row.isNew) : 0) || a.index - b.index)
    .map(item => item.row);
}

/** The Send button's words. */
export function sendLabel(gets: number, sending: boolean): string {
  if (sending) return "Sending…";
  return gets ? `Send to ${peopleWord(gets)}` : "Nobody to send to";
}
