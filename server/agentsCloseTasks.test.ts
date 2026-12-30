// Finished tasks close (owner, 2026-12-26: "can you make it so the things the agent does they just close them"; "legitimate
// ones like this can stay open"). Offline, invented data only: the rule that keeps a finished task open is the same as the
// orange (or waiting) lines the done card shows.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { followThroughSteps, type SavedAction } from "../client/src/baseboard/doneReceiptModel";
import { leftForPerson } from "./maya/followThrough";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const act = (tool: string, summary: string, ok = true): SavedAction => ({ tool, ok, summary });

const CASES: Array<[string, SavedAction[], boolean]> = [
  ["texted the customer and saved a note", [act("text_customer", 'Texted Dana: "See you Friday!"'), act("add_note", 'Note on booking 7: "Key under the mat"')], false],
  ["only lookups", [], false],
  ["bookkeeping only (claim, tick, finish)", [act("claim_task", "Claimed task #4"), act("complete_task_item", "Ticked item-1 on task #4"), act("finish_card", "Handled: done")], false],
  ["a booking change made", [act("change_booking", 'Task #4 "Move Friday to 2 PM": resolved')], false],
  ["a booking made and texted", [act("book_cleaning", "Booked #B-12 for Fri, Jan 2 at 10 AM; confirmation sent")], false],
  ["asked a teammate (even a refused ask)", [act("ask_teammate", "Asked Grant: check the team", false)], false],
  ["an action that didn't work", [act("text_customer", "Text not sent: no number", false)], true],
  ["a task made for staff", [act("create_task", 'Created task #9 "Call Dana back"')], true],
  ["a booking change left for staff", [act("change_booking", 'Task #4 "Move Friday to 2 PM": open')], true],
  ["a booking whose text wasn't sent", [act("book_cleaning", "Booked #B-12 for Fri; confirmation NOT sent")], true],
  ["a reminder to check back", [act("set_timer", 'Timer: check at 3:00 PM: "Did the team reply?"')], true],
];

describe("a finished task closes unless the card shows something still for a person", () => {
  for (const [name, actions, open] of CASES) {
    it(`${name} → ${open ? "left open" : "closed"}`, () => {
      expect(leftForPerson(actions)).toBe(open);
      // The same answer as the done card: an orange ("you") or waiting line means a person still has something to do.
      const shown = followThroughSteps(actions, 1, "Done").some((step) => step.kind === "you" || step.kind === "wait");
      expect(shown).toBe(open);
    });
  }

  it("reads saved actions safely (nothing, junk, or missing fields)", () => {
    expect(leftForPerson(undefined)).toBe(false);
    expect(leftForPerson(null)).toBe(false);
    expect(leftForPerson([null, 7, "x", { tool: "text_customer" }, { summary: "no tool" }] as unknown[])).toBe(false);
  });

  it("is wired in: a handled card closes its task; a hand-off closes after the asks are answered; Instinct's handled card closes", () => {
    const follow = read("server/maya/followThrough.ts");
    expect(follow).toMatch(/if \(state === "handled" && !handoff && !leftForPerson\((result\.)?actions\) && \(\(root\.id === trigger\.id && !look\) \|\| await nothingElseLeft\(db, root\.id\)\)[\s\S]{0,140}await closeHandledTask\(db, root, \[teammate\.name\]\);/);
    expect(follow).toMatch(/if \(leftForPerson\(names\.flatMap[\s\S]*?\)\) return outcome;\n\s+const closed = await closeHandledTask/);
    expect(read("server/maya/handoffs.ts")).toContain('if (task.status === "unclaimed" && !task.owner && names[0]) {');
    expect(read("server/instinct/instinctHandledWork.ts")).toContain('{ closeWhenAllDone: true, mergeIntoOpenTask: { itemPrefix: "handled" } }');
  });
});
