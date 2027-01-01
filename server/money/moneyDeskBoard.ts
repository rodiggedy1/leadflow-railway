/**
 * Money Desk board (owner, 2026-12-25: "money desk should be a board not a page", "APPROVED AFTER SALES").
 *
 * Every morning, right after the 7 AM lists are built, the day's lists are posted into the Money Desk board as five
 * messages: Maya's summary, Rafael's three sales lists and Sofia's money at risk. Each message carries its list in its
 * metadata ("moneyDeskCard"), so earlier days stay in the board's history as they were that morning.
 *
 * Posts board messages only: it never texts anyone. Each message has its day's unique key, so a restart or a second
 * server can't post the same list twice.
 */
import { opsChatMessages } from "../../drizzle/schema";
import { money, type MoneyCard, type MoneyCardKey, type MoneySnapshot } from "./moneyDesk";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same as moneyDesk.ts
type Db = any;

export const MONEY_DESK_BOARD = "money-desk";

export const CARD_INTRO: Record<MoneyCardKey, string> = {
  quoted: "These people got a price from us in the last 14 days and never booked. A quick text usually brings a few back.",
  regulars: "These regulars have gone quiet: they're late compared with how often they usually book.",
  one_time: "These customers had a one-time or deep clean in the last 30 days and haven't booked again. Each one comes with the regular price we'd offer (every 2 weeks).",
  at_risk: "Money we could lose this week if nobody acts: cleanings with no card, charges that failed, and finished jobs still unpaid.",
};

/** Maya's opening line: the biggest list by money. */
export function mayaGreeting(snapshot: MoneySnapshot): string {
  if (!snapshot.cards.some(card => card.count > 0)) return "Good morning! Nothing on the Money Desk today.";
  const biggest = snapshot.cards.filter(card => card.count > 0 && card.totalCents > 0).sort((a, b) => b.totalCents - a.totalCents)[0];
  if (!biggest) return "Good morning! Here's the money on the table today.";
  const plural = (word: string) => `${word}${biggest.count === 1 ? "" : "s"}`;
  const what = biggest.key === "regulars" ? `the ${biggest.count} ${plural("regular")} who stopped`
    : biggest.key === "one_time" ? `turning ${biggest.count} one-time ${plural("customer")} into regulars`
    : biggest.key === "quoted" ? `the ${biggest.count} ${plural("quote")} not booked yet` : "the money at risk this week";
  return `Good morning! Here's the money on the table today. The biggest win is ${what}: ${money(biggest.totalCents)}${biggest.totalLabel === "a year" ? " a year" : ""}.`;
}

export type MoneyDeskCardMeta =
  | { day: string; kind: "summary"; totals: Array<Pick<MoneyCard, "key" | "count" | "totalCents" | "totalLabel">> }
  | { day: string; kind: "list"; index: number; card: MoneyCard }
  /** On request (owner, 2026-12-25: "Add post on request"): the summary and all four lists under one teammate reply. */
  | { day: string; kind: "desk"; builtAtMs: number; cards: MoneyCard[] };

export function moneyDeskReplyCard(snapshot: MoneySnapshot): MoneyDeskCardMeta {
  return { day: snapshot.day, kind: "desk", builtAtMs: snapshot.builtAtMs, cards: snapshot.cards };
}

/** The five messages of the morning, in the order they're posted. */
export function moneyDeskBoardPosts(snapshot: MoneySnapshot): Array<{ authorName: string; body: string; dedupKey: string; meta: MoneyDeskCardMeta }> {
  const totals = snapshot.cards.map(({ key, count, totalCents, totalLabel }) => ({ key, count, totalCents, totalLabel }));
  return [
    { authorName: "LeadFlow", body: mayaGreeting(snapshot), dedupKey: `money-desk-board:${snapshot.day}:summary`, meta: { day: snapshot.day, kind: "summary", totals } },
    ...snapshot.cards.map((card, position) => ({
      authorName: card.teammate,
      body: CARD_INTRO[card.key],
      dedupKey: `money-desk-board:${snapshot.day}:${card.key}`,
      meta: { day: snapshot.day, kind: "list" as const, index: position + 1, card },
    })),
  ];
}

/** Posts today's lists into the Money Desk board, once a day. Sends no texts. */
export async function postMoneyDeskBoard(db: Db, snapshot: MoneySnapshot, broadcast: (event: string, data: Record<string, unknown>) => void):
  Promise<{ posted: number }> {
  let posted = 0;
  for (const post of moneyDeskBoardPosts(snapshot)) {
    try {
      await db.insert(opsChatMessages).values({
        channel: MONEY_DESK_BOARD, authorName: post.authorName, authorRole: "agent", body: post.body,
        activeDedupKey: post.dedupKey, metadata: JSON.stringify({ moneyDeskCard: post.meta }),
      });
      posted += 1;
    } catch (error) {
      const value = error as { code?: string; cause?: { code?: string } };
      if ((value?.code ?? value?.cause?.code) !== "ER_DUP_ENTRY") throw error;
      // Already posted today.
    }
  }
  if (posted) broadcast("new_message", { channel: MONEY_DESK_BOARD });
  return { posted };
}
