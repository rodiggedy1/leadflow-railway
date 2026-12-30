// The steps a finished booking change leaves (owner-approved 2026-12-30): their ids, answers and buttons. No database.
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ADDED_STEP_ID, CHANGE_FLAG_ANSWERS, changeFlagOf, changeFlagStepId, isDecisionStep, taskLaterMessages } from "../shared/claudeCustomerTasks";
import { flagLines } from "./instinct/changeParts";
import { customerTold, namesDate } from "./instinct/changeFlags";
import { teammateForCard } from "./maya/followThrough";
import { createTaskPaperwork } from "./maya/cardAdmin";
import { FlagAnswers, OpenFlag } from "../client/src/components/ChangeFlagSteps";

const saved = vi.hoisted(() => ({ answerFlag: vi.fn() }));
const signIn = vi.hoisted(() => ({ agent: null as unknown }));
vi.mock("./_core/agentAuth", async (original) => ({ ...(await original() as object), getAgentFromRequest: async () => signIn.agent }));
vi.mock("./db", () => ({ getDb: async () => ({}) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./instinct/claudeCustomerTasksStore", async (original) => ({ ...(await original() as object), createClaudeCustomerTasksStore: () => saved }));
import { changeFlagsRouter } from "./changeFlagsRouter";
import { CustomerTaskStoreError } from "./instinct/claudeCustomerTasksStore";

(globalThis as { React?: unknown }).React = React; // the screen files use the classic JSX runtime here
const card = (items: Array<{ id: string; completedBy?: unknown }>) => ({ quickAction: "claude_customer_task", metadata: JSON.stringify({ task: { items } }) });

describe("a booking change's warnings as steps", () => {
  it("the id names the kind and the change, and is never read as a later text from the customer", () => {
    expect(changeFlagOf(changeFlagStepId("fee", 41))).toEqual({ kind: "fee", changeId: 41 });
    for (const id of ["item-1", "change-41", "added-0123456789-1-1", "flag-other-4", undefined]) expect(changeFlagOf(id)).toBeNull();
    expect([isDecisionStep("flag-fee-1"), isDecisionStep("flag-money-1"), isDecisionStep("flag-conflict-1"), isDecisionStep("item-1")]).toEqual([true, true, false, false]);
    expect(ADDED_STEP_ID.test(changeFlagStepId("money", 41))).toBe(false);
    expect(taskLaterMessages({ sourceText: "Hi", items: [{ id: "flag-fee-1", evidenceQuote: "Fee check: x" }] })).toEqual([]);
  });

  it("only a finished change's own warning lines count", () => {
    const record = (outcome: string) => ({ autopilot: { outcome, done: ["Rescheduled", "Fee check: a", "Possible schedule conflict: b", "Possible schedule conflict: c", "Note: d"] } }) as never;
    // No late-fee step any more (owner, 2026-12-30): an older change's "Fee check" line makes none.
    expect(Array.from(flagLines(record("resolved")))).toEqual([["conflict",["Possible schedule conflict: b", "Possible schedule conflict: c"]]]);
    expect(flagLines(record("open")).size).toBe(0);
  });

  it("a text that names the date tells the customer; another date or a question about something else doesn't", () => {
    const day = "2027-01-05"; // a Tuesday
    for (const said of ["Moved to January 5 at 10am", "see you Jan. 5th!", "you're set for 1/5", "we moved you to Tuesday", "5 January works, confirmed"]) expect(namesDate(said, day), said).toBe(true);
    for (const said of ["Moved to January 15", "see you 1/15", "11/5 is booked", "Is Tuesday trash day?", "Thanks!"]) expect(namesDate(said, day), said).toBe(false);
    const record = { confirmation: null, execution: { at: 100, previous: { date: "2027-01-02", time: "10:00" }, expected: { date: day } } } as never;
    expect(customerTold(record, [{ from: "us", text: "Moved to Jan 5", atMs: 90 }])).toBe(false); // before the change
    expect(customerTold(record, [{ from: "customer", text: "Jan 5 please", atMs: 110 }])).toBe(false);
    expect(customerTold(record, [{ from: "us", text: "Moved to Jan 5", atMs: 110 }])).toBe(true);
  });

  it("a task card is Maya's, also with only a conflict left (nobody is woken for that: ./instinct/changeParts)", () => {
    expect(teammateForCard(card([{ id: "item-1", completedBy: {} }, { id: "flag-conflict-1" }, { id: "flag-fee-1" }]))!.name).toBe("Maya");
    expect(teammateForCard(card([{ id: "item-1" }, { id: "flag-conflict-1" }]))!.name).toBe("Maya");
    expect(teammateForCard(card([{ id: "item-1" }]))!.name).toBe("Maya");
  });

  it("an open fee question doesn't keep a teammate from finishing their part; an open step still does", async () => {
    const run = vi.fn(async () => ({ output: { task: { items: [{ id: "item-1", done: true }, { id: "flag-fee-1", done: false }] } } }));
    expect(await createTaskPaperwork(run, 1).finish({ outcome: "handled", doneItems: ["item-1"] })).toEqual([]);
    const other = vi.fn(async () => ({ output: { task: { items: [{ id: "item-1", done: true }, { id: "flag-conflict-1", done: false }] } } }));
    expect(await createTaskPaperwork(other, 1).finish({ outcome: "handled", doneItems: ["item-1"] })).toHaveLength(1);
  });

  it("the buttons: every answer for its own kind, none on an ordinary step", () => {
    const onAnswer = vi.fn();
    const html = renderToStaticMarkup(React.createElement(OpenFlag, { step: { id: "flag-fee-1", title: "Late fee?" }, disabled: false, onAnswer }));
    expect(html).toContain("Late fee?"); expect(html).toContain(">No fee<"); expect(html).toContain(">Fee charged<");
    expect(renderToStaticMarkup(React.createElement(FlagAnswers, { stepId: "flag-conflict-1", title: "x", disabled: false, onAnswer }))).toContain("It&#x27;s fine");
    expect(renderToStaticMarkup(React.createElement(FlagAnswers, { stepId: "item-1", title: "x", disabled: false, onAnswer }))).toBe("");
    const popup = FlagAnswers({ stepId: "flag-money-9", title: "x", disabled: false, onAnswer }) as any;
    popup.props.children[0].props.onClick();
    expect(onAnswer).toHaveBeenCalledWith("flag-money-9", "settled");
    expect(Object.values(CHANGE_FLAG_ANSWERS).flat().every(answer => answer.label && answer.title)).toBe(true);
  });

  it("the tap is saved in the name of the signed-in person; nobody signed in, or an unknown answer, saves nothing", async () => {
    const caller = (agent: unknown) => { signIn.agent = agent; return changeFlagsRouter.createCaller({ req: { headers: {} }, res: {}, user: null } as never); };
    saved.answerFlag.mockReset();
    await expect(caller(null).answer({ id: 7, itemId: "flag-fee-1", decision: "no_fee" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(saved.answerFlag).not.toHaveBeenCalled();
    saved.answerFlag.mockRejectedValueOnce(new CustomerTaskStoreError("CONFLICT", "That answer doesn't fit this step."));
    const signedIn = caller({ agentId: 7, agentName: "Jo Park" });
    await expect(signedIn.answer({ id: 7, itemId: "flag-fee-1", decision: "fine" })).rejects.toMatchObject({ code: "CONFLICT", message: "That answer doesn't fit this step." });
    expect(saved.answerFlag).toHaveBeenCalledWith(7, "flag-fee-1", "fine", expect.objectContaining({ name: "Jo Park" }));
    await expect(signedIn.answer({ id: 7, itemId: "flag-fee-1", decision: "charge_it" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(saved.answerFlag).toHaveBeenCalledTimes(1);
  });
});
