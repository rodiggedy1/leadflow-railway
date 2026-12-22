// Owner, 2026-12-18 (Baseboard boards only, display only): "these are employees, we need full context on the card and in
// the conversation from the AI agent". The AI says what is happening, the cards show the customer, the phone and the
// cleaning, a booking the AI made is celebrated by the Sales AI, and Super Alerts read cleanly. Invented names and numbers.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { escalationIntro, escalationSentence } from "../client/src/baseboard/boardFeed";
import { boardTeam } from "../client/src/baseboard/boardRoom";
import {
  BOOKING_LINK_ITEM, BOOKING_LINK_TITLE, bookingLinkVia, confirmationIntro, displayPhone, emailFromKey, phoneFromKey,
  superAlertParagraphs, visitClock, visitDay, visitLine,
} from "../client/src/baseboard/cardContext";
import { taskIntro, type TaskIntroInput } from "../client/src/baseboard/taskIntro";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const NOW = Date.parse("2026-12-18T15:00:00Z"); // Fri, Dec 18, 10 AM Eastern

describe("the AI says what is happening instead of 'I need a manager'", () => {
  it("puts the customer's first name in place of 'Customer'", () => {
    expect(escalationSentence("Customer is cancelling all service after a bad cleaning", "Whitney Moore"))
      .toBe("Whitney is cancelling all service after a bad cleaning. I need a manager to decide on this one.");
    expect(escalationSentence("Existing customer wants a refund.", "Brad Lane")).toBe("Brad wants a refund. I need a manager to decide on this one.");
    expect(escalationSentence("the client asked to speak to a manager", "Dana Lee")).toBe("Dana asked to speak to a manager. Can a manager take this one?");
  });

  it("without a name it says 'The customer', never a blank", () => {
    expect(escalationSentence("Customer is upset about the price", null)).toBe("The customer is upset about the price. I need a manager to decide on this one.");
    expect(escalationSentence("Customer is upset about the price", "")).toBe("The customer is upset about the price. I need a manager to decide on this one.");
  });

  it("keeps any other note as written, with a full stop", () => {
    expect(escalationSentence("Refund request over $200", "Dana Lee")).toBe("Refund request over $200. I need a manager to decide on this one.");
    expect(escalationSentence("Wants a callback from a manager!", null)).toBe("Wants a callback from a manager! Can a manager take this one?");
  });

  it("an unanswered-text alarm says who is waiting, how long and what they said", () => {
    expect(escalationSentence("🔴 UNANSWERED — 45 MIN\nWhitney Moore\n\"Is anyone coming today?\"", "Whitney Moore"))
      .toBe("Whitney has been waiting 45 minutes for a reply: “Is anyone coming today?”. Can someone jump in? 🙏");
    expect(escalationSentence("🔴 UNANSWERED — 12 MIN\nUnknown", null)).toBe("A customer has been waiting 12 minutes for a reply. Can someone jump in? 🙏");
  });

  it("escalationIntro uses it for the AI's escalations (no separate detail line)", () => {
    expect(escalationIntro({ name: "Whitney Moore", by: "AI", reason: "Customer is cancelling all service", sameAsCard: false }))
      .toEqual({ fromAi: true, line: "Whitney is cancelling all service. I need a manager to decide on this one.", detail: null });
    // A person's escalation and the card-above case are unchanged.
    expect(escalationIntro({ name: "Whitney Moore", by: "Rizalina", reason: "Refund question", sameAsCard: false }))
      .toEqual({ fromAi: false, line: "Sending Whitney's conversation to management.", detail: "Refund question" });
    expect(escalationIntro({ name: "Whitney Moore", by: "AI", reason: "x", sameAsCard: true }).line)
      .toBe("I flagged Whitney's conversation for a manager. Once it's sorted, hit Resolve and I'll send it back to its board.");
  });
});

describe("customer and cleaning details on the cards", () => {
  it("formats phones and reads the conversation key", () => {
    expect(displayPhone("+12025550142")).toBe("(202) 555-0142");
    expect(displayPhone("2025550142")).toBe("(202) 555-0142");
    expect(displayPhone("+447700900123")).toBe("+447700900123");
    expect(displayPhone("  ")).toBeNull();
    expect(phoneFromKey("phone:+12025550142")).toBe("+12025550142");
    expect(phoneFromKey("email:a@example.com")).toBeNull();
    expect(emailFromKey("email:a@example.com")).toBe("a@example.com");
    expect(emailFromKey(null)).toBeNull();
  });

  it("reads the cleaning's day and time", () => {
    expect(visitClock("2026-12-19T10:00:00")).toBe("10 AM");
    expect(visitClock("2026-12-19 14:30")).toBe("2:30 PM");
    expect(visitClock("2026-12-19T00:15:00")).toBe("12:15 AM");
    expect(visitClock(null)).toBeNull();
    // Saved UTC instants show New York time (owner: a 2:30 PM cleaning showed as "7:30 PM … tonight").
    expect(visitClock("2026-12-18T19:30:00.000Z")).toBe("2:30 PM");
    expect(visitClock("2026-12-18T14:00:00Z")).toBe("9 AM");
    expect(visitClock("2026-07-10T13:15:00.000Z")).toBe("9:15 AM");
    expect(visitClock("2026-12-18T14:30:00-05:00")).toBe("2:30 PM");
    expect(visitDay("2026-12-18", NOW)).toBe("Today, Fri, Dec 18");
    expect(visitDay("2026-12-19", NOW)).toBe("Tomorrow, Sat, Dec 19");
    expect(visitDay("2026-12-22", NOW)).toBe("Tue, Dec 22");
    expect(visitLine({ date: "2026-12-19", serviceDateTime: "2026-12-19T10:00:00", serviceName: "Deep Cleaning", teamName: "Team Rosa" }, NOW))
      .toBe("Tomorrow, Sat, Dec 19 · 10 AM · Deep Cleaning · Team Rosa");
    expect(visitLine({ date: "2026-12-22" }, NOW)).toBe("Tue, Dec 22");
  });
});

describe("a customer's reply to a confirmation text", () => {
  it("Felix explains a reply like “Next Thursday?”", () => {
    expect(confirmationIntro({ name: "Whitney Moore", intent: "unclear", replyText: "Next Thursday?", serviceDate: "2026-12-18", isLink: false, now: NOW }))
      .toBe("Whitney replied “Next Thursday?” to the confirmation for the cleaning today (Fri, Dec 18). It sounds like Whitney may want to move it. Can someone check with Whitney?");
  });
  it("says when a reply is unclear, a link, or a cancellation", () => {
    expect(confirmationIntro({ name: "Whitney Moore", intent: "unclear", replyText: "ok?? 👍", serviceDate: "2026-12-22", isLink: false, now: NOW }))
      .toBe("Whitney replied “ok?? 👍” to the confirmation for the cleaning on Tue, Dec 22. It isn't clear what they mean. Can someone check with Whitney?");
    expect(confirmationIntro({ name: "Whitney Moore", intent: "unclear", replyText: "https://example.com/x", serviceDate: "2026-12-19", isLink: true, now: NOW }))
      .toBe("Whitney sent a link in reply to the confirmation for the cleaning tomorrow (Sat, Dec 19). Can someone check with Whitney?");
    expect(confirmationIntro({ name: "Customer", intent: "cancellation", replyText: "cancel", serviceDate: null, isLink: false, now: NOW }))
      .toBe("The customer wants to cancel the cleaning that's coming up. Can someone take care of it?");
  });
  it("a reply Claude reads as a reschedule says they want to move it (owner, 2026-12-22)", () => {
    expect(confirmationIntro({ name: "Ilona Stark", intent: "reschedule", replyText: "Can I postpone", serviceDate: "2026-12-19", isLink: false, now: NOW }))
      .toBe("Ilona wants to move the cleaning tomorrow (Sat, Dec 19) (“Can I postpone”). Can someone text Ilona to pick a new day?");
  });
  it("shortens a long reply", () => {
    const line = confirmationIntro({ name: "Whitney Moore", intent: "unclear", replyText: "a".repeat(200), serviceDate: null, isLink: false, now: NOW });
    expect(line).toContain(`“${"a".repeat(87)}…”`);
  });
});

describe("Super Alerts read cleanly", () => {
  it("splits paragraphs and lines and bolds the name labels", () => {
    const body = "Team update for today\n\nAmber Baker: running 20 minutes late\nKaty Harvey (2:30 PM): can't get in, @Sam please call\n\nSee https://example.com/x";
    expect(superAlertParagraphs(body)).toEqual([
      [{ label: null, text: "Team update for today" }],
      [{ label: "Amber Baker", text: "running 20 minutes late" }, { label: "Katy Harvey (2:30 PM)", text: "can't get in, @Sam please call" }],
      [{ label: null, text: "See https://example.com/x" }],
    ]);
  });
  it("does not treat a link or a mention as a label", () => {
    expect(superAlertParagraphs("https://example.com: x")[0][0].label).toBeNull();
    expect(superAlertParagraphs("@Sam: call her")[0][0].label).toBeNull();
    expect(superAlertParagraphs("\n\n")).toEqual([]);
  });
});

describe("a booking the AI made is celebrated by the Sales AI", () => {
  const base: TaskIntroInput = { first: "Brad", name: "Brad Lane", done: false, completedBy: null, owner: null, record: null, instinct: null, handledWithoutChange: false };
  it("knows the booking-link follow-up task", () => {
    expect(BOOKING_LINK_TITLE).toBe("Follow up on cleaning booking link");
    expect(bookingLinkVia({ items: [{ title: BOOKING_LINK_ITEM }] }, true)).toBe("call");
    expect(bookingLinkVia({ items: [{ title: BOOKING_LINK_ITEM }] }, false)).toBe("text");
    expect(bookingLinkVia({ items: [{ title: "Something else" }] }, true)).toBeNull();
    // The server still writes the same item and title.
    const server = read("server/instinct/callBookingQuoteTask.ts");
    expect(server).toContain(BOOKING_LINK_ITEM);
    expect(server).toContain(BOOKING_LINK_TITLE);
  });
  it("open, claimed and done lines", () => {
    expect(taskIntro({ ...base, bookingLink: "call" })).toEqual({
      line: "🎉 New booking! I booked Brad on a phone call and texted the card link. Can someone follow up to make sure the payment goes through?",
      chip: "Payment follow-up", attention: true });
    expect(taskIntro({ ...base, bookingLink: "text" }).line).toContain("I booked Brad over text");
    expect(taskIntro({ ...base, bookingLink: "call", owner: "Krystle" }))
      .toEqual({ line: "🎉 I booked Brad on a phone call and texted the card link. Krystle is following up on the payment.", chip: "Claimed by Krystle", attention: false });
    expect(taskIntro({ ...base, bookingLink: "call", done: true, completedBy: "Krystle" }))
      .toEqual({ line: "✅ Krystle followed up on the payment for Brad's new booking.", chip: "Confirmed by Krystle", attention: false });
  });
  it("other tasks read exactly as before", () => {
    expect(taskIntro({ ...base, bookingLink: null })).toEqual(taskIntro(base));
  });
  it("the board card uses the Sales AI, the new title and a 'Card link sent' chip", () => {
    expect(boardTeam("sales")[0]?.name).toBeTruthy();
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    // On a board, the board's lead posts instead (owner, 2026-12-20); elsewhere the Sales AI still announces it.
    expect(tasks).toContain('const announcer = hereLead ?? (bookingLink ? boardTeam("sales")[0] ?? BOARD_PERSONAS.maya : BOARD_PERSONAS.maya);');
    expect(tasks).toContain('"New booking · follow up on the payment"');
    // Card redesign (owner-approved 2026-12-18): the chip is the card's green tag.
    expect(tasks).toContain('const boardTag = bookingLink ? "Card link sent" :');
    expect(tasks).toContain('tag={boardTag} tagTone={bookingLink ? "ok" : "warn"}');
  });
});

describe("markup: buttons and scoping", () => {
  const strip = read("client/src/baseboard/BoardRouteStrip.tsx");
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  const css = read("client/src/baseboard/baseboard-board.css");
  it("'Needs a manager' card shows the customer, the next cleaning, their latest text, Text / Call / Customer profile and Resolve", () => {
    expect(strip).toContain("trpc.leadflowJobs.customerProfile.useQuery");
    // Card redesign (owner-approved 2026-12-18): same facts and buttons in the shared card frame.
    // Owner-approved 2026-12-21: a "First raised" row follows once the conversation has moved on (boardCardTriggers.test.ts).
    expect(strip).toContain('<CardRows rows={[["Customer", contact], firstRaised ? ["First raised", firstRaised] : null]} />');
    // "Next cleaning", or "Today's cleaning" once today's visit has started or finished (owner-approved 2026-12-18).
    expect(strip).toContain("label: slot.label");
    expect(strip).toContain("const slot = upcoming ? visitSlotLabel(upcoming, Date.now()) : null;");
    expect(strip).toContain('{latest.fromCustomer ? `${first ?? "They"} said` : "Our last text"}');
    expect(strip).toContain("<CardLink onClick={() => onOpenConversation(phone, customer)}>Open the conversation</CardLink>");
    expect(strip).toContain("<CardLink href={customerProfileHref(phone)}>Customer profile</CardLink>");
    expect(strip).toContain('href={telHref(phone)}>Call {first ?? "customer"}</a>');
    expect(strip).toContain('onClick={() => resolve.mutate({ key: control.key })}>{busy ? "Saving…" : "Resolve"}</CardButton>');
  });
  it("confirmation reply card shows the reply and Text / Call / Customer profile (no Confirmation Calls link); the old Command Chat card is untouched", () => {
    // Card redesign (owner-approved 2026-12-18): the reply in the shared card frame, same links and Call.
    expect(page).toContain('<CardPanel label={`${first ?? "They"} replied`}>');
    expect(page).not.toContain("Open Confirmation Calls ↗");
    expect(page).toContain("<CardLink onClick={() => openConversation(phone, name)}>Open the conversation</CardLink>");
    expect(page).toContain("<CardLink href={customerProfileHref(phone)}>Customer profile</CardLink>");
    expect(page).toContain('href={telHref(phone)}>Call {first ?? "customer"}</a>');
    expect(page).toContain('<a className="ccc-live-confirmation-action" href="/admin/confirmation-calls">Open Confirmation Calls <ChevronRight /></a>');
  });
  it("the conversation opener is only given on the boards", () => {
    expect(page).toContain("<BoardConversationOpener.Provider value={boardKey ? openSmsByPhone : null}>");
  });
  it("the Super Alert treatment is only on the boards", () => {
    expect(page).toMatch(/boardLook && superAlert \?/);
    const rules = css.split("\n").filter((line) => line.includes("bb-super-alert-body") || line.includes("bb-feed-facts"));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules.filter((line) => line.trimStart().startsWith("."))) expect(rule.startsWith(".bb-root .bb-board.ccc-live.ccc-widget-app ")).toBe(true);
  });
  it("Super Alert on boards (owner picked option 2): bolt only, white card, amber-to-coral bar inside the edge", () => {
    expect(css).toContain("em.ccc-live-super-alert-badge { display: inline-grid !important; place-items: center; width: 22px; height: 22px;");
    expect(css).toContain("color: transparent !important; font-size: 0 !important;");
    expect(css).toContain(".bb-super-alert-body::before { content: \"\"; position: absolute; top: 12px; bottom: 12px; left: 9px; width: 4px; border-radius: 999px; background: linear-gradient(180deg, #f2a93b 0%, #e45a4a 100%); }");
    expect(css).not.toContain("border-left: 4px solid #d64545");
    expect(page).toContain('<em className="ccc-live-super-alert-badge" title="Super Alert"><Zap />Super Alert</em>');
    // The old Command Chat page keeps its own look.
    expect(read("client/src/pages/command-chat-exact-live.css")).toContain(".ccc-live .ccc-live-super-alert-badge{display:inline-flex!important");
  });
});
