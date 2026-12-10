// "Move to LeadFlow" is one question, Yes, done (owner, 2026-12-09): the popup always moves the customer's Launch27 schedule
// to its own LeadFlow booking (never adds to or deletes anything), and shows a plain reason when it can't.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(import.meta.dirname, "../client/src/components/Launch27MoveDialog.tsx"), "utf8");

type Calls = { preview: unknown[]; migrate: unknown[]; invalidated: number };
function harness(previewResult: unknown, migrateResult: unknown = { result: "migrated", publicBookingNumber: "MIB-1234" }) {
  const calls: Calls = { preview: [], migrate: [], invalidated: 0 };
  const states: unknown[] = [];
  let hook = 0;
  const react = { useState: (initial: unknown) => { const index = hook++; if (!(index in states)) states[index] = initial; return [states[index], (value: unknown) => { states[index] = value; }]; } };
  const mutation = (record: unknown[], result: unknown) => () => ({ isPending: false, mutateAsync: async (input: unknown) => { record.push(input); if (result instanceof Error) throw result; return result; } });
  const trpc = { useUtils: () => ({ invalidate: async () => { calls.invalidated++; } }), launch27Migration: {
    movePreview: { useMutation: mutation(calls.preview, previewResult) },
    moveMigrate: { useMutation: mutation(calls.migrate, migrateResult) },
    moveState: { useQuery: () => { throw new Error("no extra lookups"); } },
    moveVisit: { useMutation: () => { throw new Error("never adds to a booking"); } },
    removeCopy: { useMutation: () => { throw new Error("never deletes a copy"); } },
  } };
  const module = { exports: {} as any };
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  runInNewContext(code, { module, exports: module.exports, require(id: string) {
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return jsxRuntime;
    if (id === "lucide-react") return { Loader2: () => null };
    if (id === "@/lib/trpc") return { trpc };
    if (id === "@/components/BookingCancelReinstate") return { Modal: (props: any) => props.children };
    throw new Error(`unexpected import ${id}`);
  } });
  const done: string[] = [];
  const render = () => { hook = 0; return module.exports.Launch27MoveDialog({ jobId: 77, customerName: "Anna Marie", onClose: () => undefined, onDone: (message: string) => done.push(message) }); };
  return { calls, done, render };
}
const flat = (node: any): any[] => node == null || typeof node !== "object" ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(flat)];
const text = (node: any): string => node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [node.props?.children].flat(Infinity).map(text).join("");
const yes = (tree: any) => flat(tree).find(node => node.type === "button" && text(node) === "Yes");
const settle = () => new Promise(done => setTimeout(done, 0));
const press = async (tree: any) => { yes(tree).props.onClick(); for (let i = 0; i < 10; i++) await settle(); };
const schedule = (extra: object = {}) => ({ key: "0123456789abcdef", status: "needs_confirmation", recurrence: "weekly", flags: [{ code: "possible_duplicate", severity: "confirm", message: "already has a booking" }], ...extra });

describe("Move to LeadFlow: one question, Yes, done", () => {
  it("asks one plain question with Yes and Cancel only", () => {
    const tree = harness({ schedule: schedule(), recurringVisitsOn: true }).render();
    expect(text(tree)).toContain("Move Anna Marie to LeadFlow? Nothing is sent to anyone.");
    expect(flat(tree).filter(node => node.type === "button").map(text)).toEqual(["Yes", "Cancel"]);
    expect(text(tree)).not.toMatch(/Delete|Add this visit|different schedule/);
  });

  it("Yes moves the customer even when they already have a LeadFlow booking (nothing deleted or merged)", async () => {
    const h = harness({ schedule: schedule(), recurringVisitsOn: true });
    await press(h.render());
    expect(h.calls.preview).toEqual([{ jobId: 77 }]);
    expect(h.calls.migrate).toEqual([{ jobId: 77, scheduleKey: "0123456789abcdef" }]);
    expect(h.calls.invalidated).toBe(1);
    expect(h.done).toEqual(["Anna Marie moved to LeadFlow as MIB-1234."]);
  });

  it("shows one plain reason and moves nothing when it can't be moved", async () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ schedule: null, recurringVisitsOn: true }, /doesn't list this job/],
      [{ schedule: schedule({ status: "migrated", flags: [] }), recurringVisitsOn: true }, /already in LeadFlow/],
      [{ schedule: schedule({ status: "blocked", flags: [{ code: "home", severity: "blocking", message: "Bedrooms or bathrooms are missing in Launch27." }] }), recurringVisitsOn: true }, /Bedrooms or bathrooms are missing/],
      [{ schedule: schedule(), recurringVisitsOn: false }, /Turn on Recurring visits/],
      [new Error("The team has already started this visit, so it stays in Launch27."), /already started/],
    ];
    for (const [preview, reason] of cases) {
      const h = harness(preview);
      await press(h.render());
      expect(h.calls.migrate).toEqual([]);
      expect(h.done).toEqual([]);
      expect(text(h.render())).toMatch(reason);
    }
  });
});
