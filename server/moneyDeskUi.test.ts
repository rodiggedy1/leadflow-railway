// Money Desk board (owner-approved 2026-12-25; "money desk should be a board not a page", "APPROVED AFTER SALES"): the
// cards' helpers, the board after Sales, the morning posts, and that cards only send through the existing sends when staff
// press Send. Invented people and 555 numbers only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  initials, money, moneyDeskCardFromMetadata, peopleLabel, sendKind, summaryAmount, textedKey, whenLabel, type MoneySnapshot,
} from "../client/src/baseboard/moneyDeskModel";
import { money as serverMoney } from "./money/moneyDesk";
import { mayaGreeting, moneyDeskBoardPosts, moneyDeskReplyCard, postMoneyDeskBoard, MONEY_DESK_BOARD } from "./money/moneyDeskBoard";
import { BOARD_ROOM_KEYS } from "./boardRooms";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { BB_BOARDS, BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const NOW = Date.parse("2026-12-26T14:30:00Z"); // 9:30 AM Eastern

const snapshot = (totals: Array<[number, number]>): MoneySnapshot => ({
  version: 1, day: "2026-12-26", builtAtMs: Date.parse("2026-12-26T12:02:00Z"),
  cards: (["quoted", "regulars", "one_time", "at_risk"] as const).map((key, index) => ({
    key, title: key, order: "", teammate: key === "at_risk" ? "Sofia" as const : "Rafael" as const, count: totals[index][0], totalCents: totals[index][1],
    totalLabel: key === "regulars" || key === "one_time" ? "a year" : key === "at_risk" ? "due" : "quoted", rows: [],
  })),
});

describe("Money Desk card helpers", () => {
  it("formats money the same way as the server", () => {
    for (const cents of [0, 4200, 842000, 1000000, 3120000]) expect(money(cents)).toBe(serverMoney(cents));
    expect(money(842000)).toBe("$8,420");
    expect(money(3120000)).toBe("$31.2k");
    expect(summaryAmount({ totalCents: 3120000, totalLabel: "a year" })).toBe("$31.2k/yr");
    expect(summaryAmount({ totalCents: 125000, totalLabel: "due" })).toBe("$1,250");
  });
  it("labels, initials and times", () => {
    expect(initials("Nova Test")).toBe("NT");
    expect(initials("(no name)")).toBe("NN");
    expect(peopleLabel({ key: "quoted", count: 1 })).toBe("1 person");
    expect(peopleLabel({ key: "at_risk", count: 5 })).toBe("5 items");
    expect(textedKey("regulars", "+1 (555) 555-0111")).toBe("regulars:5555550111");
    expect(whenLabel(Date.parse("2026-12-26T12:02:00Z"), NOW)).toBe("today 7:02 AM");
    expect(whenLabel(NOW - 24 * 60 * 60 * 1000, NOW)).toBe("yesterday");
    expect(whenLabel(Date.parse("2026-12-20T15:00:00Z"), NOW)).toBe("Dec 20");
  });
  it("Maya names the biggest list", () => {
    expect(mayaGreeting(snapshot([[23, 842000], [6, 3120000], [11, 1460000], [5, 125000]])))
      .toBe("Good morning! Here's the money on the table today. The biggest win is the 6 regulars who stopped: $31.2k a year.");
    expect(mayaGreeting(snapshot([[0, 0], [0, 0], [0, 0], [0, 0]]))).toBe("Good morning! Nothing on the Money Desk today.");
  });
  it("Text card link only for money-at-risk rows with a booking that aren't just unpaid", () => {
    expect(sendKind("at_risk", { tag: "No card", bookingId: 11 })).toBe("card_link");
    expect(sendKind("at_risk", { tag: "Charge failed", bookingId: 11 })).toBe("card_link");
    expect(sendKind("at_risk", { tag: "Unpaid", bookingId: 11 })).toBe("text");
    expect(sendKind("at_risk", { tag: "No card", bookingId: null })).toBe("text");
    expect(sendKind("quoted", { tag: "Website", bookingId: 11 })).toBe("text");
  });
});

describe("Money Desk morning posts", () => {
  const today = snapshot([[23, 842000], [6, 3120000], [11, 1460000], [5, 125000]]);
  it("posts Maya's summary, then Rafael's three lists and Sofia's money at risk, once a day each", () => {
    const posts = moneyDeskBoardPosts(today);
    expect(posts.map((post) => post.authorName)).toEqual(["LeadFlow", "Rafael", "Rafael", "Rafael", "Sofia"]);
    expect(posts.map((post) => post.dedupKey)).toEqual(["summary", "quoted", "regulars", "one_time", "at_risk"].map((key) => `money-desk-board:2026-12-26:${key}`));
    expect(posts[0].body).toBe(mayaGreeting(today));
    expect(posts[0].meta).toMatchObject({ kind: "summary", day: "2026-12-26" });
    expect(posts[4].meta).toMatchObject({ kind: "list", index: 4, card: { key: "at_risk" } });
  });
  it("every post is readable by the board card, and other messages are not cards", () => {
    for (const post of moneyDeskBoardPosts(today)) expect(moneyDeskCardFromMetadata(JSON.stringify({ moneyDeskCard: post.meta }))).toEqual(post.meta);
    expect(moneyDeskCardFromMetadata(JSON.stringify({ moneyDesk: { day: "2026-12-26" } }))).toBeNull();
    expect(moneyDeskCardFromMetadata("{not json moneyDeskCard")).toBeNull();
    expect(moneyDeskCardFromMetadata(null)).toBeNull();
  });
  it("writes board messages only, skips a day already posted, and tells the board once", async () => {
    const rows: Array<Record<string, unknown>> = [];
    const keys = new Set<string>();
    const db = { insert: () => ({ values: async (row: Record<string, unknown>) => {
      if (keys.has(String(row.activeDedupKey))) throw Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" });
      keys.add(String(row.activeDedupKey)); rows.push(row);
    } }) };
    const events: unknown[] = [];
    expect(await postMoneyDeskBoard(db as never, today, (event, data) => events.push([event, data]))).toEqual({ posted: 5 });
    expect(await postMoneyDeskBoard(db as never, today, (event, data) => events.push([event, data]))).toEqual({ posted: 0 });
    expect(rows.every((row) => row.channel === MONEY_DESK_BOARD && row.authorRole === "agent")).toBe(true);
    expect(events).toEqual([["new_message", { channel: "money-desk" }]]);
    const broken = { insert: () => ({ values: async () => { throw new Error("database down"); } }) };
    await expect(postMoneyDeskBoard(broken as never, today, () => {})).rejects.toThrow("database down");
  });
});

describe("Money Desk board wiring", () => {
  const card = read("client/src/baseboard/MoneyDeskCard.tsx");
  // Owner, 2026-12-28: the cohort studio is its own page in the left nav after Threads (tested in moneyDeskStudioModel.test.ts).
  it("is a board right after Sales, with Rafael, Sofia and Maya, and its studio page is in the left nav", () => {
    expect(BOARD_ROOM_KEYS.indexOf("money-desk")).toBe(BOARD_ROOM_KEYS.indexOf("sales") + 1);
    const boards = BB_BOARDS.map((board) => board.key);
    expect(boards.indexOf("money-desk")).toBe(boards.indexOf("sales") + 1);
    expect(BB_BOARDS.find((board) => board.key === "money-desk")).toMatchObject({ label: "Money Desk", href: "/admin/boards/money-desk" });
    expect(BOARD_TEAM_ROSTER["money-desk"].team.map((mate) => mate.name)).toEqual(["Rafael", "Sofia", "Maya"]);
    expect(BB_NAV_ITEMS.some((item) => item.href === "/admin/money-desk")).toBe(true);
    expect(read("client/src/App.tsx")).toContain('<Route path={"/admin/money-desk"} component={BaseboardMoneyDesk} />');
    expect(read("server/money/moneyDesk.ts")).toContain('href: "/admin/boards/money-desk"');
  });
  it("the board shows the card under the morning messages and in threads", () => {
    const feed = read("client/src/pages/CommandChatExactLive.tsx");
    expect(feed).toContain('{agent && moneyDeskCardFromMetadata(metadata) && <MoneyDeskCard metadata={metadata} />}');
    expect(feed.match(/<MessageCards id=\{(message|entry)\.id\}/g)).toHaveLength(2); // the feed and threads
  });
  // Cohorts (owner-approved 2026-12-28): the 7 AM job still builds the four lists (the Reports tab), rebuilds the cohorts
  // and Maya posts one short line in place of the five list posts.
  it("the 7 AM job builds the lists, rebuilds the cohorts and posts one short line", () => {
    const cron = read("server/internalCron.ts");
    const job = cron.slice(cron.indexOf("refreshMoneyDesk(db"), cron.indexOf('recordHeartbeat("money-desk"'));
    expect(job).toContain("refreshCohorts(db, nowMs)");
    expect(job).toContain("postCohortMorningLine(db, cohorts, store.day");
    expect(job).not.toContain("postMoneyDeskBoard(");
  });
  it("sends only through the existing sends, only from the Send button, and only on today's lists", () => {
    expect(card).toContain("trpc.leads.sendWorkspaceMessage.useMutation()");
    expect(card).toContain("trpc.bookingPaymentLink.send.useMutation()");
    expect(card).toContain("confirmed: true");
    expect(card).toContain("Nothing is sent until you press Send");
    const sendFn = card.slice(card.indexOf("const send = async"), card.indexOf("return (\n    <section"));
    expect(sendFn).toContain("sendText.mutateAsync");
    expect(sendFn).toContain("sendLink.mutateAsync");
    expect(card.split("sendText.mutateAsync").length - 1).toBe(1);
    expect(card.split("sendLink.mutateAsync").length - 1).toBe(1);
    expect(card).toContain("onClick={onSend}");
    expect(card).toContain("{canText ? <button");
    expect(card).toContain("marks.data.today === meta.day");
  });
  it("keeps every style under .bb-root .md-", () => {
    const css = read("client/src/baseboard/money-desk.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = css.replace(/@(media|container)[^{]+\{/g, "").split("}").map((block) => block.split("{")[0].trim()).filter(Boolean);
    for (const selector of selectors) for (const part of selector.split(",")) expect(part.trim()).toMatch(/^\.bb-root \.md-/);
  });
  it("the server has no send of its own", () => {
    const server = read("server/money/moneyDesk.ts") + read("server/moneyDeskRouter.ts") + read("server/money/moneyDeskBoard.ts");
    expect(server).not.toMatch(/sendSms|sendWorkspaceMessage\(|sendPaymentLink\(|openphone/);
  });
});

// Owner, 2026-12-25: "could i ask the bots to post their money desk reports at any time?", then "Add post on request".
describe("Money Desk on request", () => {
  const tools = read("server/maya/tools.ts");
  it("teammates have a read-only show_money_desk lookup on every board", () => {
    expect(tools).toContain('{ name: "show_money_desk"');
    expect(tools).toMatch(/"show_follow_ups", "show_money_desk", "hr_check"/); // in the READ_ONLY list
    expect(read("server/maya/pageAccess.ts")).toContain('show_money_desk: "leads",');
    expect(read("server/maya/doingLabels.ts")).toContain('show_money_desk: "getting the Money Desk lists",');
    const branch = tools.slice(tools.indexOf('case "show_money_desk"'), tools.indexOf('case "attach_photos"'));
    expect(branch).toContain("refreshMoneyDesk(db, now())");
    expect(branch).not.toMatch(/send|insert|opsChatMessages/i);
  });
  it("the cards go under the teammate's reply, readable by the board card", () => {
    const card = moneyDeskReplyCard(snapshot([[3, 1000], [2, 2000], [1, 3000], [4, 4000]]));
    const meta = moneyDeskCardFromMetadata(JSON.stringify({ moneyDeskCard: card }));
    expect(meta?.kind).toBe("desk");
    expect(meta && meta.kind === "desk" ? meta.cards.map((one) => one.key) : []).toEqual(["quoted", "regulars", "one_time", "at_risk"]);
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("if (options.moneyDesk) metadata.moneyDeskCard = options.moneyDesk;");
    expect(chat.match(/moneyDesk: tools\.moneyDesk\?\.\(\) \?\? null/g)?.length).toBe(2);
    expect(read("client/src/baseboard/MoneyDeskCard.tsx")).toContain('meta.kind === "desk"');
  });
});
