/**
 * The morning meeting's live cards (owner-approved 2026-12-20, server/maya/meetingCards.ts and
 * client/src/baseboard/meetingCardsView.ts): the AI only picks which records to show; the cards show records looked up
 * now, and their buttons only open screens the office already uses. Offline, invented data.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { cleanCardPicks, MAX_CARDS, MAX_CARD_RECORDS, SHOW_RECORDS_TOOL } from "./maya/meetingCards";
import { fromMeeting } from "./maya/tools";
import {
  bookingHref, bookingLinkFrom, customerHref, initials, itemLine, liveCards, money, tagView, textsHref, waited, yesText,
  type CleaningCardItem, type MeetingFeedView,
} from "../client/src/baseboard/meetingCardsView";

const NOW = Date.parse("2026-12-20T13:00:00Z");
const cleaning = (over: Partial<CleaningCardItem> = {}): CleaningCardItem => ({ kind: "cleaning", jobId: 21, bookingId: 601, customerName: "Gabe Sample", phone: "5550100002",
  date: "2026-12-21", serviceDateTime: "2026-12-21T15:00:00.000Z", service: "Standard cleaning", team: null, priceCents: 17900, frequency: null, status: "scheduled", note: null, ...over });

describe("the AI's picks are cleaned before anything is looked up", () => {
  it("keeps cleanings by id and customers/leads by 10-digit phone; drops the rest", () => {
    expect(cleanCardPicks([{ title: " 3 cleanings without a team ", tag: "no_team", why: "Not paid until assigned.",
      records: [{ kind: "cleaning", jobId: 21 }, { kind: "cleaning", bookingId: "602" }, { kind: "cleaning" }, { kind: "customer", phone: "+1 (555) 010-0001", note: "complained" }, { kind: "lead", phone: "12" }, { kind: "x", phone: "5550100003" }] }]))
      .toEqual([{ title: "3 cleanings without a team", why: "Not paid until assigned.", tag: "no_team",
        records: [{ kind: "cleaning", jobId: 21 }, { kind: "cleaning", bookingId: 602 }, { kind: "customer", phone: "5550100001", note: "complained" }] }]);
  });
  it("accepts one card on its own, drops unknown tags and empty cards, and caps the counts", () => {
    expect(cleanCardPicks({ tag: "party", records: [{ kind: "lead", phone: "5550100005" }] })).toEqual([{ records: [{ kind: "lead", phone: "5550100005" }] }]);
    expect(cleanCardPicks([{ records: [] }, null, "x"])).toEqual([]);
    expect(cleanCardPicks(undefined)).toEqual([]);
    const many = Array.from({ length: 9 }, () => ({ records: Array.from({ length: 20 }, (_, i) => ({ kind: "cleaning", jobId: i + 1 })) }));
    const picks = cleanCardPicks(many);
    expect(picks).toHaveLength(MAX_CARDS);
    expect(picks[0].records).toHaveLength(MAX_CARD_RECORDS);
  });
  it("the show_records tool only shows cards (no change to anything) and is for the meeting", () => {
    expect(SHOW_RECORDS_TOOL.name).toBe("show_records");
    expect(SHOW_RECORDS_TOOL.description).toMatch(/morning meeting/);
    expect(fromMeeting(JSON.stringify({ via: "morning_meeting" }))).toBe(true);
    expect(fromMeeting(JSON.stringify({ via: "chat" }))).toBe(false);
    expect(fromMeeting(null)).toBe(false);
    expect(fromMeeting("{bad")).toBe(false);
  });
});

describe("card buttons open the existing screens (in a new tab)", () => {
  it("bookings open on the Bookings page drawer, on the right tab; customers and leads on the Customers page", () => {
    expect(bookingHref(cleaning())).toBe("/admin/bookings-board?booking=601&date=2026-12-21&tab=overview");
    expect(bookingHref(cleaning(), "payments")).toBe("/admin/bookings-board?booking=601&date=2026-12-21&tab=payments");
    expect(bookingHref(cleaning({ bookingId: null }))).toBeNull();
    expect(customerHref("5550100005")).toBe("/admin/customers?phone=5550100005");
    expect(textsHref("5550100005")).toBe("/admin/customers?phone=5550100005&tab=messages");
    expect(textsHref(null)).toBeNull();
  });
  it("the Bookings page reads the link safely", () => {
    expect(bookingLinkFrom("?booking=601&date=2026-12-21&tab=payments")).toEqual({ key: "booking:601", tab: "payments", date: "2026-12-21" });
    expect(bookingLinkFrom("?booking=601&tab=delete")).toEqual({ key: "booking:601", tab: "overview", date: null });
    expect(bookingLinkFrom("?booking=abc")).toBeNull();
    expect(bookingLinkFrom("?booking=0")).toBeNull();
    expect(bookingLinkFrom("")).toBeNull();
  });
  it("there is no button that charges, texts or calls by itself", () => {
    const screen = readFileSync("client/src/baseboard/MorningMeeting.tsx", "utf8");
    expect(screen).not.toMatch(/useMutation/);
    expect(screen).toContain('window.open(href, "_blank", "noopener")');
    expect(screen).toContain("Charge…");
    expect(screen).toContain('openTab(bookingHref(cleaning, "payments"))');
    // "Yes, do it" is the same as saying yes in the meeting.
    expect(screen).toContain("onClick={() => void talk.ask(yesText(name))}>Yes, do it</button>");
    expect(yesText("Leela")).toBe("Leela, yes, go ahead.");
  });
});

describe("what the cards say", () => {
  it("lines, money, initials, waiting time and tags", () => {
    expect(money(17900)).toBe("$179");
    expect(money(17950)).toBe("$179.50");
    expect(money(null)).toBeNull();
    expect(initials("Sadie Example-Moore")).toBe("SE");
    expect(initials("Cher")).toBe("C");
    expect(itemLine(cleaning(), NOW)).toBe("Tomorrow, Mon, Dec 21 · 10 AM · Standard cleaning · $179 · No team");
    expect(itemLine({ kind: "lead", phone: "5550100005", name: "Riley", source: "Thumbtack", since: new Date(NOW - 2 * 86400000).toISOString(), status: null, last: null, note: null }, NOW))
      .toBe("Thumbtack · waiting 2 days");
    expect(waited(new Date(NOW - 3 * 86400000).toISOString(), NOW)).toBe("3 days");
    expect(tagView("complaint")).toEqual({ label: "Complaint", tone: "bad" });
    expect(tagView("info")).toBeNull();
  });
  it("Live: the update playing and the answers, newest on top; an update's cards come back to the top on that person's next turn", () => {
    const card = (id: string, key: string) => ({ id, teammate: "X", teammateKey: key, at: NOW, source: "update" as const, title: null, why: null, tag: null, items: [cleaning()] });
    const feed: MeetingFeedView = { ended: false, updates: { "a:Leela": [card("u:a:Leela:0", "a:Leela")], "a:Diego": [card("u:a:Diego:0", "a:Diego")] }, answers: [], offers: {}, done: [] };
    const seen = new Map<string, number>();
    expect(liveCards(feed, { key: "a:Leela", turn: 1 }, seen, NOW).map((entry) => [entry.card.id, entry.current])).toEqual([["u:a:Leela:0", true]]);
    const withAnswer = { ...feed, answers: [card("a:9:0", "a:Diego")] };
    expect(liveCards(withAnswer, { key: "a:Leela", turn: 1 }, seen, NOW + 5000).map((entry) => entry.card.id)).toEqual(["a:9:0", "u:a:Leela:0"]);
    expect(liveCards(withAnswer, { key: "a:Diego", turn: 2 }, seen, NOW + 9000).map((entry) => entry.card.id)).toEqual(["u:a:Diego:0", "a:9:0"]);
    expect(liveCards(null, null, seen, NOW)).toEqual([]);
  });
});

describe("the meeting screen keeps everything it had", () => {
  const screen = readFileSync("client/src/baseboard/MorningMeeting.tsx", "utf8");
  it("Live / Transcript / Done, captions toggle, transcript and Ask the team", () => {
    for (const text of [">Live</button>", ">Transcript</button>", "Done{feed?.done.length", "Captions {session.captions ? \"on\" : \"off\"}", "Captions are off.", "Checking…", 'placeholder="Ask the team…"', "Go to thread", "Minimize", "Return to call"]) {
      expect(screen).toContain(text);
    }
    expect(screen).toContain("const feed = (talk?.feed ?? null) as MeetingFeedView | null;");
    const talk = readFileSync("client/src/baseboard/useMeetingTalk.ts", "utf8");
    expect(talk).toContain('trpc.morningUpdate.meetingFeed.useQuery({ pass: passToken ?? "" }, { enabled: Boolean(passToken), refetchInterval: 4000 })');
  });
  it("the server feed is read-only and only for a live meeting pass", () => {
    const router = readFileSync("server/morningUpdateRouter.ts", "utf8");
    expect(router).toContain("meetingFeed: opsChatProcedure.input(z.object({ pass: z.string().max(200) })).query(");
    expect(router).toContain("if (!pass) return { ended: true as const, updates: {}, answers: [], offers: {}, done: [] };");
    const cards = readFileSync("server/maya/meetingCards.ts", "utf8");
    expect(cards).not.toMatch(/\.(insert|update|delete)\(/);
  });
});
