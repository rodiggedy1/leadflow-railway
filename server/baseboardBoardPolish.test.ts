// Owner, 2026-12-18 (Baseboard boards only, display only): blue @mentions, round photos for people (AI teammates keep
// the rounded square), and new-booking notices introduced by Maya with a check request, shown on Command Chat and Sales.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NEW_BOOKING_CHECK_LINE, NEW_BOOKING_LINE, boardShowsMessage, escalationIntro, newBookingNotice, routeControl, type FeedRoutes,
} from "../client/src/baseboard/boardFeed";
import { systemIntro } from "../client/src/baseboard/systemIntro";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

// The alarm text exactly as server/internalCron.ts alarmBody() writes it for our own booking notice (invented booking).
const alarm = "🔴 UNANSWERED — 59 MIN\nUnknown\n\"New booking: Brad · Deep Cleaning · 2026-12-19 at 12:00 · $733.00 · MIB-58A19B166D02\"";
const bookingLine = "New booking: Brad · Deep Cleaning · 2026-12-19 at 12:00 · $733.00 · MIB-58A19B166D02";

describe("new-booking notices on the boards", () => {
  it("uses the owner's exact wording", () => {
    expect(NEW_BOOKING_LINE).toBe("Congrats, there was a new booking folks. Can we double check this looks good?");
  });

  it("finds the booking line inside the alarm text, and nothing in other texts", () => {
    expect(newBookingNotice(alarm)).toBe(bookingLine);
    expect(newBookingNotice(alarm.replace(/\n/g, " "))).toBe(bookingLine);
    expect(newBookingNotice("🔴 UNANSWERED — 40 MIN\nSheila Grant\n\"Can you come earlier?\"")).toBeNull();
    expect(newBookingNotice(null)).toBeNull();
  });

  it("Maya introduces the escalation with the new wording and the clean booking line", () => {
    expect(escalationIntro({ name: null, by: "Ops Bot", reason: alarm, sameAsCard: false }))
      .toEqual({ fromAi: true, line: NEW_BOOKING_LINE, detail: bookingLine });
    expect(escalationIntro({ name: null, by: "Ops Bot", reason: alarm, sameAsCard: true }))
      .toEqual({ fromAi: true, line: NEW_BOOKING_CHECK_LINE, detail: null });
    expect(NEW_BOOKING_CHECK_LINE).not.toContain("Congrats");
  });

  it("other escalations: the AI says what is happening (owner, 2026-12-18); a person's reads as before", () => {
    expect(escalationIntro({ name: "Sheila Grant", by: "Ops Bot", reason: "Existing customer is unhappy.", sameAsCard: false }))
      .toEqual({ fromAi: true, line: "Sheila is unhappy. I need a manager to decide on this one.", detail: null });
    expect(escalationIntro({ name: "Sheila Grant", by: "Rizalina", reason: "Refund question", sameAsCard: false }))
      .toEqual({ fromAi: false, line: "Sending Sheila's conversation to management.", detail: "Refund question" });
  });

  it("the alarm card itself uses the new wording; other alarms are unchanged", () => {
    expect(systemIntro({ quickAction: "unanswered_alarm", body: alarm, metadata: null, from: "Ops Bot" }))
      .toEqual({ persona: "maya", line: NEW_BOOKING_LINE, keepBody: true });
    expect(systemIntro({ quickAction: "unanswered_alarm", body: "🔴 UNANSWERED — 45 MIN\nSheila Grant\n\"Hello?\"", metadata: null, from: "Ops Bot" })?.line)
      .toBe("Sheila has been waiting 45 minutes for a reply and nobody has gotten back to them yet. Can someone jump on this? 🙏");
  });

  const escalated = { board: "command", key: "phone:+15555550100", escalation: { by: "Ops Bot", reason: alarm, atMs: 1 }, unsorted: false };
  const other = { board: "command", key: "phone:+15555550101", escalation: { by: "Ops Bot", reason: "Customer upset", atMs: 1 }, unsorted: false };
  const routes: FeedRoutes = { "m:1": escalated, "m:2": other, "m:3": { board: "sales", key: "phone:+15555550102", escalation: null, unsorted: false } };
  const none = new Set<number>();

  it("shows on Command Chat and on Sales, and nowhere else", () => {
    expect(boardShowsMessage("command", { id: 1, quickAction: "unanswered_alarm" }, routes, none, false)).toBe(true);
    expect(boardShowsMessage("sales", { id: 1, quickAction: "unanswered_alarm" }, routes, none, false)).toBe(true);
    for (const board of ["renewals", "payments", "schedule", "outbound-sales", "office", "same-day-operations"]) {
      expect(boardShowsMessage(board, { id: 1, quickAction: "unanswered_alarm" }, routes, none, false)).toBe(false);
    }
  });

  it("other escalations stay on Command Chat only; ordinary Sales items are unchanged", () => {
    expect(boardShowsMessage("sales", { id: 2, quickAction: "unanswered_alarm" }, routes, none, false)).toBe(false);
    expect(boardShowsMessage("command", { id: 2, quickAction: "unanswered_alarm" }, routes, none, false)).toBe(true);
    expect(boardShowsMessage("sales", { id: 3, quickAction: null }, routes, none, false)).toBe(true);
  });

  it("Command Chat keeps Resolve; Sales offers no 'Send to Command Chat' for something already there", () => {
    expect(routeControl("command", escalated)).toEqual({ kind: "resolve", key: escalated.key, by: "Ops Bot", reason: alarm, at: 1 });
    expect(routeControl("sales", escalated)).toBeNull();
    expect(routeControl("sales", routes["m:3"]!)).toEqual({ kind: "escalate", key: "phone:+15555550102" });
  });

  it("the escalation card is titled New booking for these, Needs a manager otherwise", () => {
    const strip = read("client/src/baseboard/BoardRouteStrip.tsx");
    expect(strip).toContain('const title = newBookingNotice(control.reason) ? "New booking" : "Needs a manager";');
  });
});

describe("round photos for people, rounded squares for AI", () => {
  const css = read("client/src/baseboard/baseboard-board.css");
  const delivered = read("client/src/baseboard/BoardDelivered.tsx");
  const live = read("client/src/pages/CommandChatExactLive.tsx");
  const strip = read("client/src/baseboard/BoardRouteStrip.tsx");

  it("people's photos in the conversation are round; the rule only reaches people", () => {
    expect(css).toMatch(/\.bb-board\.ccc-live\.ccc-widget-app \.ccc-group-avatar,\s*\n\.bb-root \.bb-board\.ccc-live\.ccc-widget-app \.bb-delivered\.is-person \.bb-delivered-avatar \{ border-radius: 50%; \}/);
    expect(css).toMatch(/\.bb-root \.bb-board-side \.ccc-live-thread-entry \.ccc-group-avatar \{[^}]*border-radius: 50%;/);
    // The AI teammates' photo keeps its rounded square.
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .bb-delivered-avatar { position: relative; display: grid; place-items: center; width: 42px; height: 42px; overflow: hidden; border-radius: 12px;");
  });

  it("customers, team members and staff are marked as people; AI teammates are not", () => {
    expect(delivered).toContain('className={`bb-delivered${person ? " is-person" : ""}');
    // Owner, 2026-12-18 (card context): Felix now explains a confirmation reply, so that card is an AI card.
    // Owner-approved 2026-12-21: the card's agent posts only on boards whose team they are on, else the board's lead.
    expect(live).toContain('<BoardDelivered name={who.name} photo={who.photo} time={feedTime(timestamp)} line={<AgentLine messageId={messageId} agent={who.name} status={status} />}>');
    // Team texts (owner-approved 2026-12-19): still a person (round photo), now with the team's portrait and look A.
    expect(live).toContain('<BoardDelivered person name={name} photo={customerPortraitFor(name)} time={feedTime(timestamp)} line={renderMessageBody(body)} className="bb-delivered-team bb-team-text"');
    expect(live).toContain('const person = intro.persona === "person";');
    expect(live).toContain("return wrap(who, line, card, person);");
    expect(strip).toContain("person={!intro.fromAi}");
    // Maya, Felix and Mabel cards are not marked.
    expect(live).toContain('const who = poster(BOARD_PERSONAS.felix); return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={lockoutIntro(message.body)} />, <LockoutCaseCard messageId={message.id} />)');
  });
});

describe("blue @mentions", () => {
  const css = read("client/src/baseboard/baseboard-board.css");
  it("mentions are blue on the boards (and in threads)", () => {
    expect(css).toMatch(/\.ccc-live-mention,\s*\n\.bb-root \.bb-board\.ccc-live\.ccc-widget-app \.ccc-group-message p mark\.ccc-live-mention \{[^}]*color: #1f6fd6;/);
    expect(css).toMatch(/\.bb-root \.bb-board-side \.ccc-live-mention \{[^}]*color: #1f6fd6;/);
  });
  it("every new rule is limited to the Baseboard pages (old Command Chat keeps its look)", () => {
    const added = css.slice(css.indexOf("/* Owner, 2026-12-18: in the conversation, people"));
    expect(added).not.toMatch(/@keyframes|@media/);
    const selectors = added.replace(/\/\*[\s\S]*?\*\//g, "").split("{").slice(0, -1).flatMap((part) => part.split("}").pop()!.split(",")).map((s) => s.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThanOrEqual(6);
    for (const selector of selectors) expect(selector.startsWith(".bb-root ")).toBe(true);
  });
});

describe("reply card on the boards", () => {
  const css = read("client/src/baseboard/baseboard-board.css");
  const live = read("client/src/pages/CommandChatExactLive.tsx");
  it("boards show the person's photo (or initials) in a light card; old Command Chat keeps its reply box", () => {
    expect(live).toContain('<div className="ccc-live-reply-preview is-board"><span className="ccc-live-reply-photo">{photoMap[replyTarget.author] ? <img src={photoMap[replyTarget.author]!} alt="" /> : initials(replyTarget.author)}</span>');
    expect(live).toContain(': <div className="ccc-live-reply-preview"><span><MessageSquare /></span><div><strong>Replying to @{replyTarget.author}</strong><p>{replyTarget.body}</p></div><button type="button" onClick={cancelReply} aria-label="Cancel quoted reply"><X /></button></div>)}');
    // Cancel still works the same way in both.
    expect(live.match(/onClick=\{cancelReply\} aria-label="Cancel quoted reply"/g)).toHaveLength(2);
  });
  it("the card sits on its own line above the typing line, light, with a round photo", () => {
    expect(css).toContain(".bb-board-composer .ccc-live-reply-preview.is-board { order: -1; flex: 0 0 100%;");
    expect(css).toMatch(/\.ccc-live-reply-preview\.is-board > \.ccc-live-reply-photo \{[^}]*border-radius: 50%;/);
    expect(css).toMatch(/\.ccc-live-reply-preview\.is-board \{[^}]*background: #f7f8fb !important;/);
  });
});
