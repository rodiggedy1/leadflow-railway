// Money Desk board cards (owner-approved 2026-12-25; a board since "money desk should be a board not a page"): small pure
// helpers for the cards (tested in server/moneyDeskUi.test.ts).

export type MoneyCardKey = "quoted" | "regulars" | "one_time" | "at_risk";
export type MoneyRow = {
  phone: string; name: string; tag: string | null; detail: string; amountCents: number | null; amountLabel: string | null;
  bookingId?: number | null; offerCents?: number | null; lateVisits?: number;
};
export type MoneyCard = {
  key: MoneyCardKey; title: string; order: string; teammate: "Rafael" | "Sofia";
  count: number; totalCents: number; totalLabel: string; rows: MoneyRow[];
};
export type MoneySnapshot = { version: 1; day: string; builtAtMs: number; cards: MoneyCard[] };
export type TextedMarks = Record<string, { atMs: number; by: string }>;

/** Rows shown before "Show all". */
export const ROWS_FIRST = 5;

export const SUMMARY_LABEL: Record<MoneyCardKey, string> = {
  quoted: "Quoted, not booked", regulars: "Regulars who stopped", one_time: "One-time → regular", at_risk: "Money at risk",
};

export function money(cents: number): string {
  const dollars = cents / 100;
  if (dollars >= 10_000) return `$${(dollars / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `$${Math.round(dollars).toLocaleString("en-US")}`;
}

/** "$31.2k/yr" for yearly lists, "$8,420" otherwise. */
export function summaryAmount(card: Pick<MoneyCard, "totalCents" | "totalLabel">): string {
  return `${money(card.totalCents)}${card.totalLabel === "a year" ? "/yr" : ""}`;
}

export function initials(name: string): string {
  const letters = name.replace(/[()]/g, "").split(/\s+/).filter(Boolean).map((word) => word[0]).join("").slice(0, 2).toUpperCase();
  return letters || "?";
}

export const textedKey = (card: MoneyCardKey, phone: string) => `${card}:${phone.replace(/\D/g, "").slice(-10)}`;

const easternDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

/** "today 9:14 AM", "yesterday", "Dec 20". */
export function whenLabel(atMs: number, nowMs: number): string {
  const day = easternDay(atMs), today = easternDay(nowMs), yesterday = easternDay(nowMs - 24 * 60 * 60 * 1000);
  if (day === today) return `today ${clock(atMs)}`;
  if (day === yesterday) return "yesterday";
  return new Date(atMs).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
}

/** Which send a row's button uses. */
export function sendKind(card: MoneyCardKey, row: Pick<MoneyRow, "tag" | "bookingId">): "card_link" | "text" {
  return card === "at_risk" && row.bookingId && row.tag !== "Unpaid" ? "card_link" : "text";
}

/** The people line in a card header: "23 people", "5 items". */
export function peopleLabel(card: Pick<MoneyCard, "key" | "count">): string {
  if (card.key === "at_risk") return `${card.count} item${card.count === 1 ? "" : "s"}`;
  return `${card.count} ${card.count === 1 ? "person" : "people"}`;
}

/** What a Money Desk board message carries (server/money/moneyDeskBoard.ts). */
export type MoneyDeskCardMeta =
  | { day: string; kind: "summary"; totals: Array<Pick<MoneyCard, "key" | "count" | "totalCents" | "totalLabel">> }
  | { day: string; kind: "list"; index: number; card: MoneyCard }
  /** Posted on request under a teammate's reply (owner, 2026-12-25: "Add post on request"): the totals and all four lists. */
  | { day: string; kind: "desk"; builtAtMs: number; cards: MoneyCard[] };

export function moneyDeskCardFromMetadata(metadata: string | null | undefined): MoneyDeskCardMeta | null {
  if (!metadata || !metadata.includes("moneyDeskCard")) return null;
  try {
    const meta = (JSON.parse(metadata) as { moneyDeskCard?: MoneyDeskCardMeta }).moneyDeskCard;
    if (!meta || typeof meta.day !== "string") return null;
    if (meta.kind === "summary" && Array.isArray(meta.totals)) return meta;
    if (meta.kind === "list" && meta.card && Array.isArray(meta.card.rows)) return meta;
    if (meta.kind === "desk" && Array.isArray(meta.cards) && meta.cards.every((card) => card && Array.isArray(card.rows))) return meta;
    return null;
  } catch {
    return null;
  }
}
