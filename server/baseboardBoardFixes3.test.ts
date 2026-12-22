import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AWAY_MS, awayLabel, coveredByTask, handledWorkLine, taskRefFromMessage } from "../client/src/baseboard/boardHandled";
import { taskIntro } from "../client/src/baseboard/taskIntro";
import { JumpToUnread } from "../client/src/components/CommandChatSlackExtras";
import { CLAUDE_CUSTOMER_TASK_ACTION } from "../shared/claudeCustomerTasks";

(globalThis as any).React = React;
const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const live = read("client/src/pages/CommandChatExactLive.tsx");

const done = (title: string) => ({ title, completedAt: 1 });
const open = (title: string) => ({ title, completedAt: null });

describe("Maya says what a handled text was and what was done (owner, 2026-12-18)", () => {
  it("running late: names the cleaner, the customer and that the customer was told", () => {
    const line = handledWorkLine({ title: "Cleaner running late: customer texted", items: [done("Texted Jane Doe at 12 Oak St that the team is running about 15 minutes behind (the team app's usual running-late text, message ID AC1).")] }, "Krystle Hart");
    expect(line).toEqual({ line: "Krystle texted that the team is running about 15 minutes late for Jane Doe's cleaning. I already let Jane know 👍", needsStaff: false });
  });

  it("running late when the customer already had the heads-up, or the team was already there", () => {
    expect(handledWorkLine({ title: "Cleaner running late: customer texted", items: [done("Jane Doe at 12 Oak St: the customer already got the \"running late\" text in the last 30 minutes; not sent again.")] }, "Krystle")!.line)
      .toBe("Krystle texted that the team is running late for Jane Doe's cleaning. Jane already got a heads-up a few minutes ago, so I didn't text again.");
    expect(handledWorkLine({ title: "Cleaner running late: customer texted", items: [done("Jane Doe: the team is already marked arrived, so the customer wasn't texted that they're running late.")] }, "Krystle")!.line)
      .toBe("Krystle texted about running late, but the team was already marked arrived at Jane Doe's, so I didn't text Jane.");
  });

  it("arrived, schedule changes, questions and YES confirmations", () => {
    expect(handledWorkLine({ title: "Cleaner arrived: customer texted", items: [done("Marked Krystle Hart arrived at Jane Doe at 12 Oak St and texted the customer that the team has arrived (message ID AC2).")] }, "Krystle Hart")!.line)
      .toBe("Krystle texted that the team made it to Jane Doe's. I marked them arrived and let Jane know 👍");
    expect(handledWorkLine({ title: "Team availability from a cleaner's text", items: [done("Marked Team Krystle off on the schedule: Mon, Dec 21.")] }, "Krystle")!.line)
      .toBe("Krystle texted that Team Krystle is off Mon, Dec 21. I put it on the schedule 👍");
    expect(handledWorkLine({ title: "Team availability from a cleaner's text", items: [done("Set Team Krystle's earliest start to 10 AM on the schedule: from Mon, Dec 21 on.")] }, "Krystle")!.line)
      .toBe("Krystle texted that Team Krystle can't start before 10 AM (from Mon, Dec 21 on). I put it on the schedule 👍");
    expect(handledWorkLine({ title: "Answered a cleaner's question", items: [done("Answered from the cleaner's jobs today, as the cleaner app shows them.")] }, "Krystle")!.line)
      .toBe("Krystle had a question about today's jobs, so I answered from the cleaner app 👍");
    expect(handledWorkLine({ title: "Appointment confirmed by text", items: [done("Recorded as confirmed on the Confirmation Calls page: cleaning tomorrow at 9:00 AM (2026-12-19).")] }, "Casey Rivera")!.line)
      .toBe("Casey texted YES to confirm the cleaning tomorrow at 9:00 AM ✅ I marked it confirmed.");
    expect(handledWorkLine({ title: "Appointment confirmed by text", items: [done("Recorded as confirmed on the Confirmation Calls page: cleaning Monday, Dec 21 at 9:00 AM (2026-12-21).")] }, "Casey")!.line)
      .toBe("Casey texted YES to confirm the cleaning on Monday, Dec 21 at 9:00 AM ✅ I marked it confirmed.");
  });

  it("needs staff: says what is left to do; anything else keeps the old lines", () => {
    const line = handledWorkLine({ title: "Cleaner running late: customer texted — needs staff", items: [open("Krystle said they're running late, but that job isn't on their jobs today. Text the customer that the team is running late.")] }, "Krystle");
    expect(line).toEqual({ needsStaff: true, line: "Krystle texted and I need a hand with one thing: Krystle said they're running late, but that job isn't on their jobs today. Text the customer that the team is running late. Can someone take it?" });
    expect(handledWorkLine({ title: "Add door code to today's cleaning", items: [open("Add the code")] }, "Alexandra")).toBeNull();
  });

  it("taskIntro uses the line, keeps the chips, and leaves the AI's own booking change line first", () => {
    const base = { first: "Krystle", name: "Krystle Hart", done: false, completedBy: null, owner: null, record: null, instinct: null, handledWithoutChange: true } as const;
    const handled = { line: "Krystle texted that the team is running about 15 minutes late for Jane's cleaning. I already let Jane know 👍", needsStaff: false };
    expect(taskIntro({ ...base, handled })).toEqual({ line: handled.line, chip: "Handled by Instinct", attention: false });
    expect(taskIntro({ ...base, done: true, completedBy: "Sam Owner", handled }).chip).toBe("Confirmed by Sam Owner");
    expect(taskIntro({ ...base, handled: { line: "x needs", needsStaff: true } })).toEqual({ line: "x needs", chip: "Needs staff", attention: true });
    expect(taskIntro({ ...base, handledWithoutChange: false, owner: "Riley", handled: { line: "x needs", needsStaff: true } }).line).toBe("Riley is on Krystle's request 👍");
    expect(taskIntro({ ...base, handled: null }).line).toBe("I took care of Krystle's request 👍");
  });
});

describe("No third copy of a confirmation reply when Maya's task covers it", () => {
  const taskMessage = (task: Record<string, unknown>, ts: number) => ({ quickAction: CLAUDE_CUSTOMER_TASK_ACTION, metadata: JSON.stringify({ taskId: 9, task }), ts });

  it("reads the phone and time from a task card message", () => {
    expect(taskRefFromMessage(taskMessage({ customerPhone: "+1 (202) 555-0142", sessionId: 7, receivedAt: 1000 }, 2000))).toEqual({ phone: "2025550142", sessionId: 7, receivedAt: 1000, ts: 2000 });
    expect(taskRefFromMessage({ quickAction: "lockout_case", metadata: "{}", ts: 1 })).toBeNull();
    expect(taskRefFromMessage(taskMessage({ customerPhone: null }, 1))).toBeNull();
    expect(taskRefFromMessage({ quickAction: CLAUDE_CUSTOMER_TASK_ACTION, metadata: "not json", ts: 1 })).toBeNull();
  });

  it("matches the same customer's task made from that text or right after it, never another customer or a much later task", () => {
    const at = Date.UTC(2026, 11, 18, 15);
    const task = { phone: "2025550142", sessionId: 7, receivedAt: at + 5_000, ts: at + 60_000 };
    expect(coveredByTask([task], { phone: "+12025550142", ts: at })).toBe(true);
    expect(coveredByTask([task], { phone: "+12025550199", ts: at })).toBe(false);
    expect(coveredByTask([{ ...task, receivedAt: null, ts: at + 20 * 60_000 }], { phone: "2025550142", ts: at })).toBe(true);
    expect(coveredByTask([{ ...task, receivedAt: at + 3 * 3_600_000, ts: at + 3 * 3_600_000 }], { phone: "2025550142", ts: at })).toBe(false);
    expect(coveredByTask([task], { phone: null, ts: at })).toBe(false);
  });

  it("the board shows the customer's own text instead of the extra card; the card stays when no task covers it", () => {
    expect(live).toContain("const CoveredConfirmations = createContext<ReadonlySet<number>>(new Set());");
    expect(live).toContain("const covered = useContext(CoveredConfirmations).has(messageId);");
    expect(live).toContain("if (covered) return <BoardDelivered person name={name}");
    expect(live).toContain("coveredByTask(tasks, { phone: reply.phone, ts: message.ts })");
    // Owner-approved 2026-12-21: the replies provider sits between them (one card per confirmation).
    expect(live).toContain("<CoveredConfirmations.Provider value={coveredConfirmationIds}><ConfirmationReplies.Provider value={confirmationThreads.replies}><CommandTimelineFeed");
    // Cleaner texts keep their own bubble (owner: keep both texts).
    // Team texts in Command Chat (owner-approved 2026-12-19): the bubble is now look A (portrait, Text tag, Reply).
    expect(live).toContain('if (boardLook) return <BoardDelivered person name={name} photo={customerPortraitFor(name)} time={feedTime(timestamp)} line={renderMessageBody(body)} className="bb-delivered-team bb-team-text"');
  });
});

describe("New since you were away (owner, 2026-12-18)", () => {
  it("label and timing", () => {
    expect(awayLabel(1)).toBe("1 new message since you were away");
    expect(awayLabel(4)).toBe("4 new messages since you were away");
    expect(AWAY_MS).toBe(60_000);
  });

  it("the notice reads 'since you were away · Show' on boards and is unchanged elsewhere", () => {
    const board = renderToStaticMarkup(createElement(JumpToUnread, { count: 3, onJump: () => {}, onDismiss: () => {}, label: awayLabel(3) }));
    expect(board).toContain("3 new messages since you were away · Show");
    const classic = renderToStaticMarkup(createElement(JumpToUnread, { count: 3, onJump: () => {}, onDismiss: () => {} }));
    expect(classic).toContain("3 new messages · Jump to unread");
  });

  it("every board reads its own position (read only), and coming back moves the line to what you missed", () => {
    const router = read("server/opsChatRouter.ts");
    const block = router.slice(router.indexOf("boardReadState: opsChatProcedure"), router.indexOf("boardRouting: opsChatProcedure"));
    expect(block).toContain(".query(");
    expect(block).not.toContain(".mutation(");
    expect(block).not.toMatch(/insert|update\(|delete\(/i);
    expect(live).toContain("trpc.opsChat.boardReadState.useQuery");
    expect(live).toContain("const readPosition = roomChannel ? boardReadPosition : commandReadState;");
    expect(live).not.toContain("if (roomChannel || unreadAnchorSetRef.current");
    expect(live).toContain('window.addEventListener("blur", leave);');
    expect(live).toContain("Date.now() - away.at < AWAY_MS");
    expect(live).toContain("label={layout === \"board\" ? awayLabel(unreadSinceCount) : undefined}");
  });

  it("new items below while scrolled up stay as a notice until you look (boards only)", () => {
    expect(live).toContain('layout === "board" && boardNewBelow > 0');
    expect(live).toContain("if (nearBottom) setBoardNewBelow((count) => count ? 0 : count);");
    expect(live).toContain('{layout !== "board" && incomingCommandMessage &&');
  });
});
