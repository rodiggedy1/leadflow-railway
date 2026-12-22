// Story cards in the morning meeting (owner, 2026-12-20): a teammate's cards come in when they start to speak, with
// "<Name>, handle it / I'll do it / Talk it through", and the earlier speakers' cards fold into chips. Invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  earlierSpeakers, handleText, heardNext, liveCards, offerShowing, storyLine, type CleaningCardItem, type MeetingCardView, type MeetingFeedView,
} from "../client/src/baseboard/meetingCardsView";

const NOW = Date.parse("2026-12-20T13:00:00Z");
const cleaning = (name = "Gabe Sample"): CleaningCardItem => ({ kind: "cleaning", jobId: 21, bookingId: 601, customerName: name, phone: "5550100002", date: "2026-12-21",
  serviceDateTime: "2026-12-21T15:00:00.000Z", service: "Standard cleaning", team: null, priceCents: 17900, frequency: null, status: "scheduled", note: null });
const card = (id: string, key: string, extra: Partial<MeetingCardView> = {}): MeetingCardView =>
  ({ id, teammate: key.split(":")[1], teammateKey: key, at: NOW, source: "update", title: null, why: null, tag: null, items: [cleaning()], ...extra });
const feed = (extra: Partial<MeetingFeedView> = {}): MeetingFeedView => ({
  ended: false,
  updates: { "a:Maya": [card("u:maya:0", "a:Maya"), card("u:maya:1", "a:Maya")], "a:Sofia": [card("u:sofia:0", "a:Sofia")], "a:Diego": [] },
  answers: [], offers: { "a:Maya": { question: "Want me to switch Sadie to Team B?", steps: [] } }, done: [], ...extra,
});

describe("cards come in when that person speaks", () => {
  it("the people heard, in order, the one speaking last", () => {
    expect(heardNext([], "a:Maya")).toEqual(["a:Maya"]);
    expect(heardNext(["a:Maya"], "a:Maya")).toEqual(["a:Maya"]);
    expect(heardNext(["a:Maya", "a:Sofia"], "a:Maya")).toEqual(["a:Sofia", "a:Maya"]);
  });

  it("before anyone speaks there is nothing; then only that person's update cards", () => {
    const seen = new Map<string, number>();
    expect(liveCards(feed(), null, seen, NOW)).toEqual([]);
    expect(liveCards(feed(), { key: "a:Sofia", turn: 1 }, seen, NOW).map((entry) => entry.card.id)).toEqual(["u:sofia:0"]);
  });

  it("a fix waiting for an OK shows while that person speaks, or once they answered something; not before", () => {
    expect(offerShowing(feed(), "a:Maya", null)).toBe(false);
    expect(offerShowing(feed(), "a:Maya", "a:Maya")).toBe(true);
    expect(offerShowing(feed({ answers: [card("a:1:0", "a:Maya", { source: "answer" })] }), "a:Maya", "a:Sofia")).toBe(true);
  });

  it("earlier speakers fold into chips, most recent first, with how many things they brought up", () => {
    expect(earlierSpeakers(feed(), ["a:Maya", "a:Diego", "a:Sofia"], "a:Sofia").map(({ key, count, offer }) => ({ key, count, offer })))
      .toEqual([{ key: "a:Maya", count: 3, offer: true }]);
    expect(earlierSpeakers(feed(), ["a:Maya"], "a:Maya")).toEqual([]);
    expect(earlierSpeakers(null, ["a:Maya"], null)).toEqual([]);
  });
});

describe("the story card", () => {
  it("leads with the customer's own words when we have them, otherwise with what the teammate said", () => {
    const lead = card("a:2:0", "a:Rafael", { why: "Asked for a price Friday.", items: [{ kind: "lead", phone: "5550100005", name: "Riley Placeholder", source: "Thumbtack", since: null, status: null,
      last: { fromCustomer: true, text: "How much for a 2 bed this week?", at: null }, note: null }] });
    expect(storyLine(lead)).toEqual({ text: "How much for a 2 bed this week?", customerWords: true });
    expect(storyLine(card("x", "a:Sofia", { why: "Gabe's card was declined." }))).toEqual({ text: "Gabe's card was declined.", customerWords: false });
    expect(storyLine(card("x", "a:Sofia"))).toEqual({ text: "Gabe Sample", customerWords: false });
    expect(storyLine(card("x", "a:Diego", { items: [cleaning("A Example"), cleaning("B Example")] }))).toEqual({ text: "2 records", customerWords: false });
  });

  it("'<Name>, handle it' asks that teammate to take it on (the teammate decides how)", () => {
    expect(handleText("Sofia", card("x", "a:Sofia", { why: "Gabe's card was declined for tomorrow." })))
      .toBe("Sofia, please handle this yourself: Gabe Sample (Gabe's card was declined for tomorrow).");
    expect(handleText("Diego", card("x", "a:Diego", { title: "No team", items: [cleaning("A Example"), cleaning("B Example")] })))
      .toBe("Diego, please handle this yourself: A Example, B Example (No team).");
  });
});

describe("the meeting screen", () => {
  const screen = readFileSync("client/src/baseboard/MorningMeeting.tsx", "utf8");
  const css = readFileSync("client/src/baseboard/baseboard.css", "utf8");
  it("asks whether to take it or hand it over, on the speaker's own cards", () => {
    expect(screen).toContain("Want to take {handoff.name}'s issue yourself, or have {handoff.name} handle it?");
    expect(screen).toContain("{handoff.name}, handle it</button>");
    expect(screen).toContain(">I'll do it</button>");
    expect(screen).toContain(">Talk it through</button>");
    expect(screen).toContain("void talk.ask(handleText(name, card))");
    expect(screen).toContain("talk: () => onDraft(`${name}, `)");
    expect(screen).toContain("handoff={current ? handoff(card) : undefined}");
  });
  it("keeps every button the cards had", () => {
    for (const text of [">Open booking</button>", '{cleaning.team ? "Change team" : "Assign team"}', ">Open texts</button>", ">Charge…</button>", ">Open lead</button>", ">Text</button>", ">Assign team</button>", ">Open</button>", ">Yes, do it</button>"]) {
      expect(screen).toContain(text);
    }
  });
  it("the cards fly in from the speaker's tile, and hold still when the screen asks for less motion", () => {
    expect(screen).toContain("data-meet-tile={meetingAgentKey(member.key)}");
    expect(screen).toContain('window.matchMedia?.("(prefers-reduced-motion: reduce)").matches');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n {2}\.bb-root \.bb-meetenter/);
    expect(css).toContain(".bb-root .bb-meetfeed > .bb-meetcard, .bb-root .bb-meetfeed > .bb-meetoffer");
  });
});
