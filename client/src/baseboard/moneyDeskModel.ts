// Money Desk page (owner-approved 2026-12-25): small pure helpers for the page (tested in server/moneyDeskUi.test.ts).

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

export const CARD_INTRO: Record<MoneyCardKey, string> = {
  quoted: "These people got a price from us in the last 14 days and never booked. A quick text usually brings a few back.",
  regulars: "These regulars have gone quiet: they're late compared with how often they usually book.",
  one_time: "These customers had a one-time or deep clean in the last 30 days and haven't booked again. Each one comes with the regular price we'd offer (every 2 weeks).",
  at_risk: "Money we could lose this week if nobody acts: cleanings with no card, charges that failed, and finished jobs still unpaid.",
};
export const TEAMMATE_ROLE: Record<MoneyCard["teammate"], string> = { Rafael: "Sales lead", Sofia: "Payment reports" };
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

export function updatedLabel(snapshot: Pick<MoneySnapshot, "builtAtMs">, nowMs: number): string {
  return `Updated ${whenLabel(snapshot.builtAtMs, nowMs)}`;
}

/** Maya's greeting on the page: the biggest list by money. */
export function mayaGreeting(snapshot: MoneySnapshot): string {
  const withMoney = snapshot.cards.filter((card) => card.count > 0 && card.totalCents > 0).sort((a, b) => b.totalCents - a.totalCents);
  if (!snapshot.cards.some((card) => card.count > 0)) return "Good morning! Nothing on the Money Desk today.";
  const biggest = withMoney[0];
  if (!biggest) return "Good morning! Here's the money on the table today.";
  const what = biggest.key === "regulars" ? `the ${biggest.count} regular${biggest.count === 1 ? "" : "s"} who stopped`
    : biggest.key === "one_time" ? `turning ${biggest.count} one-time customer${biggest.count === 1 ? "" : "s"} into regulars`
    : biggest.key === "quoted" ? `the ${biggest.count} quote${biggest.count === 1 ? "" : "s"} not booked yet` : "the money at risk this week";
  return `Good morning! Here's the money on the table today. The biggest win is ${what}: ${money(biggest.totalCents)}${biggest.totalLabel === "a year" ? " a year" : ""}.`;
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
