// Owner, 2026-12-18 (Baseboard boards only, display only): blue @mentions with the full name for every teammate,
// cards staff can act on (Text / Call / Customer profile, no Confirmation Calls link), Maya says what a call was about,
// real date dividers instead of a fixed "Today", and "Suggested reply" instead of "World-class". Invented names and numbers.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoardCustomerButtons, customerProfileHref, telHref } from "../client/src/baseboard/BoardCustomerButtons";
import { boardDayLabel, callIntroLine, displayMentionPattern, easternDay } from "../client/src/baseboard/cardContext";

(globalThis as any).React = React; // the component files use the automatic JSX runtime in the app build
const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const NOW = Date.parse("2026-12-18T15:00:00Z"); // Fri, Dec 18, 10 AM Eastern
const ET = (iso: string) => Date.parse(iso); // helper for readability

describe("blue @mentions: every teammate, the whole name", () => {
  const pattern = displayMentionPattern(["Rohan Gilkes", "Krystle Example", "Rohan", "Ana"])!;
  const found = (text: string) => Array.from(text.matchAll(new RegExp(pattern.source, "gi"))).map((match) => match[0]);
  it("matches the full name, not just the first word", () => {
    expect(found("@Rohan Gilkes can you check this?")).toEqual(["@Rohan Gilkes"]);
  });
  it("matches other teammates too (so @Krystle in your own message is blue)", () => {
    expect(found("Thanks @Krystle Example and @Ana!")).toEqual(["@Krystle Example", "@Ana"]);
  });
  it("still matches a first name on its own", () => {
    expect(found("@Rohan ok")).toEqual(["@Rohan"]);
  });
  it("does not match part of a longer word or an email address", () => {
    expect(found("@Anabel said hi")).toEqual([]);
    expect(found("mail ana@example.com")).toEqual([]);
  });
  it("is null when there are no names", () => {
    expect(displayMentionPattern([])).toBeNull();
  });
  it("is only used for display on the boards; mention alerts keep the old pattern", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const displayPattern = useMemo(() => boardKey ? displayMentionPattern(");
    expect(page).toContain("mentionPattern={displayPattern} dayDividers={Boolean(boardKey)}");
    expect(page).toContain("mentionPattern: displayPattern,");
    // Unchanged: who gets a mention alert.
    expect(page).toContain("mentionPattern ? visibleRootMessages.filter((message) => !effectiveMentionNames.has(message.from) && mentionPattern.test(message.body)) : []");
    expect(page).toContain("channelDesktopAlerts(realMessages, since, identity, mentionPattern)");
  });
});

describe("date dividers instead of a fixed 'Today'", () => {
  it("labels today, yesterday and older days (Eastern time)", () => {
    expect(boardDayLabel(ET("2026-12-18T14:00:00Z"), NOW)).toBe("Today");
    expect(boardDayLabel(ET("2026-12-18T04:30:00Z"), NOW)).toBe("Yesterday"); // 11:30 PM Dec 17 Eastern
    expect(boardDayLabel(ET("2026-12-16T18:00:00Z"), NOW)).toBe("Wed, Dec 16");
    expect(boardDayLabel(ET("2025-11-03T18:00:00Z"), NOW)).toBe("Mon, Nov 3, 2025");
  });
  it("uses the Eastern date", () => {
    expect(easternDay(ET("2026-12-18T03:00:00Z"))).toBe("2026-12-17");
  });
  it("the board no longer shows a fixed Today; the feed adds a divider wherever the day changes", () => {
    expect(read("client/src/baseboard/CommandBoardLayout.tsx")).not.toContain("<span>Today</span>");
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain('<div className="ccc-day-divider bb-board-day"><span>{boardDayLabel(entry.ts, now)}</span></div>');
    expect(page).toContain("if (dayDividers && easternDay(previous.ts) !== easternDay(entry.ts)) continue;");
  });
});

describe("Maya says what the call was about", () => {
  const base = { name: "Audrey Example", summary: null, outcome: "no_action", durationSeconds: 75, ts: ET("2026-12-18T14:00:00Z"), now: NOW };
  it("a hang-up asks someone to check in", () => {
    expect(callIntroLine({ ...base, summary: "The caller hung up before stating their needs." }))
      .toBe("Audrey called this morning but hung up before telling me what she needed. Might be worth a quick text to check in.".replace("she", "they"));
  });
  it("a very short call counts as a hang-up", () => {
    expect(callIntroLine({ ...base, durationSeconds: 8 })).toContain("but hung up before telling me what they needed");
  });
  it("booked, quote, callback, cancel and voicemail", () => {
    expect(callIntroLine({ ...base, outcome: "booked" })).toBe("🎉 Audrey called this morning and I got them booked! Here's how it went 👇");
    expect(callIntroLine({ ...base, outcome: "quote_given" })).toBe("Audrey called this morning for a quote, and I gave them pricing. Here's how it went 👇");
    expect(callIntroLine({ ...base, outcome: "callback_requested" })).toBe("Audrey wants a call back. Can someone give Audrey a ring? Details below.");
    expect(callIntroLine({ ...base, summary: "Customer wants to cancel her biweekly service." })).toBe("Heads up, Audrey called this morning to cancel. Details below.");
    expect(callIntroLine({ ...base, summary: "Caller left a voicemail about her keys." })).toBe("Audrey left a voicemail this morning. Here's what they said 👇");
  });
  it("from the summary when the outcome says nothing", () => {
    expect(callIntroLine({ ...base, summary: "Caller asked about booking a deep clean next week." })).toBe("Audrey called this morning about booking a cleaning. Here's how it went 👇");
    expect(callIntroLine({ ...base, summary: "General question about service areas." })).toBe("I took a call from Audrey this morning. Here's the rundown 👇");
  });
  it("time of day and older calls", () => {
    expect(callIntroLine({ ...base, ts: ET("2026-12-18T19:00:00Z") })).toContain("this afternoon");
    expect(callIntroLine({ ...base, ts: ET("2026-12-17T19:00:00Z") })).toContain("from Audrey yesterday");
    expect(callIntroLine({ ...base, ts: ET("2026-12-15T19:00:00Z") })).toContain("on Tue, Dec 15");
  });
  it("an unknown caller is 'Someone'", () => {
    expect(callIntroLine({ ...base, name: "Unknown caller" })).toBe("I took a call from Someone this morning. Here's the rundown 👇");
  });
  it("the board uses it, and hides '—' when the call length is unknown", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).not.toContain("I answered a call from");
    expect(page).toContain("const line = callIntroLine({ name: resolvedCallHandoff.callerName,");
    expect(page).toContain('const duration = length === "—" ? null : length;');
    expect(page).toContain('{recordingUrl ? (duration ? `Recording available · ${duration}` : "Recording available") : "No recording stored"}');
  });
});

describe("cards you can act on", () => {
  it("Text, Call and Customer profile", () => {
    const html = renderToStaticMarkup(createElement(BoardCustomerButtons, { phone: "+12025550166", name: "Whitney Example", onText: () => {} }));
    expect(html).toContain(">Text Whitney</button>");
    expect(html).toContain('href="tel:+12025550166">Call</a>');
    expect(html).toContain('href="/admin/customers?phone=%2B12025550166">Customer profile</a>');
  });
  it("without a conversation opener there is no Text button; a placeholder name says 'customer'", () => {
    expect(renderToStaticMarkup(createElement(BoardCustomerButtons, { phone: "2025550166", name: "Customer" }))).not.toContain("Text ");
    expect(renderToStaticMarkup(createElement(BoardCustomerButtons, { phone: "2025550166", name: "Customer", onText: () => {} }))).toContain(">Text customer</button>");
  });
  it("phone links", () => {
    expect(telHref("(202) 555-0166")).toBe("tel:+12025550166");
    expect(telHref("+1 202 555 0166")).toBe("tel:+12025550166");
    expect(customerProfileHref("2025550166")).toBe("/admin/customers?phone=2025550166");
  });
  it("Needs a manager shows the newest text in the conversation", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain('fromCustomer: inbox.lastSenderRole === "user"');
    expect(page).toContain("onOpenConversation={openSmsByPhone} latest={latest} />");
  });
});

describe("'Suggested reply' instead of 'World-class'", () => {
  it("the labels staff see", () => {
    expect(read("client/src/pages/SmsExactLive.tsx")).toContain("<Sparkles />Suggested reply</span>");
    expect(read("client/src/components/CsInbox.tsx")).toContain("Suggested reply");
    expect(read("client/src/pages/Inbox.tsx")).toContain("<Sparkles size={14} />Suggest a reply</button>");
    const panel = read("client/src/components/WorldClassReplyPanel.tsx");
    expect(panel).toContain("Writing a suggested reply…");
    for (const file of ["client/src/pages/SmsExactLive.tsx", "client/src/components/CsInbox.tsx", "client/src/pages/Inbox.tsx", "client/src/components/WorldClassReplyPanel.tsx"]) {
      expect(read(file)).not.toMatch(/>\s*World-class (draft|response|reply)|Crafting world-class/);
    }
  });
});
