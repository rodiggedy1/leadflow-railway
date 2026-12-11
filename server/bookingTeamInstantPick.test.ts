import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";

// Owner, 2026-12-11: the team picked in the Booking CRM drawer shows the instant it is chosen. The saved booking takes
// over as soon as it reloads after the save; a failed save undoes the pick. Offline: runs the actual workspace source
// with synthetic hooks and a mutation spy (no router, database, browser or live service).
const workspacePath = "client/src/components/NativeBookingsWorkspace.tsx";
const source = readFileSync(new URL(`../${workspacePath}`, import.meta.url), "utf8");
const ast = ts.createSourceFile(workspacePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const compile = (code: string) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
function findNode<T extends ts.Node>(predicate: (node: ts.Node) => node is T): T {
  const found: T[] = [];
  const visit = (node: ts.Node) => { if (predicate(node)) found.push(node); ts.forEachChild(node, visit); };
  visit(ast);
  if (found.length !== 1) throw new Error(`Expected one actual source node, found ${found.length}`);
  return found[0];
}
const initializer = (name: string) => findNode((node): node is ts.VariableDeclaration =>
  ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name).initializer!;
const assignSource = initializer("assignActiveBookingTeam").getText(ast);
const activeMemo = initializer("active");
if (!ts.isCallExpression(activeMemo)) throw new Error("active must be the actual useMemo");
const activeSource = activeMemo.arguments[0].getText(ast);
const clearEffect = findNode((node): node is ts.CallExpression => ts.isCallExpression(node) && node.expression.getText(ast) === "useEffect"
  && node.arguments[0].getText(ast).includes("pickedTeam?.savedAt"));
const clearSource = clearEffect.arguments[0].getText(ast);

const booking = { id: 71, publicBookingNumber: "BK-71", customerName: "Synthetic customer", customerPhone: "+15555550171", customerEmail: null,
  status: "confirmed", requestedLocalDate: "2026-12-12", requestedLocalTime: "09:00", recurrence: "weekly", extras: [], specialRequestNotes: [],
  assignmentStatus: "assigned", assignedTeamId: 3, assignedTeamName: "Team Alpha (synthetic)" };
const teams = [{ id: 3, name: "Team Alpha (synthetic)" }, { id: 5, name: "Team Bravo (synthetic)" }];

function harness() {
  const state = { pickedTeam: null as any };
  const mutate = vi.fn();
  const context: Record<string, any> = {
    exports: {},
    active: { key: "booking:71", source: "booking", id: 71, customerName: "Synthetic customer" },
    assignBookingTeam: { isPending: false, mutate },
    teamPortalLinkVersion: { current: 0 },
    bookingTeamsQuery: { data: teams },
    setPickedTeam: (value: any) => { state.pickedTeam = typeof value === "function" ? value(state.pickedTeam) : value; },
    setImportSummary: vi.fn(),
    refreshBookingAndFunnelQueries: vi.fn(),
    // for the drawer's booking row
    selectedBookingId: 71, selectedFunnelId: null, detailQuery: { data: booking, dataUpdatedAt: 1000 }, rows: [], activeKey: "booking:71",
    extrasFrom: () => [], notesFrom: () => [], get pickedTeam() { return state.pickedTeam; },
  };
  runInNewContext(compile(`exports.assign = ${assignSource}; exports.activeRow = ${activeSource}; exports.clear = ${clearSource};`), context, { timeout: 1500 });
  const api = context.exports as { assign: (teamId: number) => void; activeRow: () => any; clear: () => void };
  return { state, mutate, context, api };
}

describe("Booking CRM drawer: the picked team shows at once (owner, 2026-12-11)", () => {
  it("the new team name shows the instant it is picked, while the save is still running; the save itself is unchanged", () => {
    const { state, mutate, api } = harness();
    expect(api.activeRow().assignedTeamName).toBe("Team Alpha (synthetic)");
    api.assign(5);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({ bookingId: 71, teamId: 5 });
    expect(state.pickedTeam).toEqual({ bookingId: 71, teamId: 5, teamName: "Team Bravo (synthetic)", savedAt: null });
    const shown = api.activeRow();
    expect(shown).toMatchObject({ assignedTeamId: 5, assignedTeamName: "Team Bravo (synthetic)", assignmentStatus: "assigned" });
    // Everything else in the drawer is the booking as loaded.
    expect(shown).toMatchObject({ id: 71, customerName: "Synthetic customer", requestedLocalDate: "2026-12-12" });
  });

  it("after the save, the reloaded booking takes over (the pick is cleared only once the booking has reloaded)", () => {
    const { state, context, api } = harness();
    api.assign(5);
    const options = (context.assignBookingTeam.mutate as any).mock.calls[0][1];
    options.onSuccess({ bookingId: 71, teamId: 5, teamName: "Team Bravo (synthetic)", assignmentStatus: "assigned" });
    expect(context.refreshBookingAndFunnelQueries).toHaveBeenCalledTimes(1);
    expect(context.setImportSummary).toHaveBeenCalledWith("Synthetic customer assigned to Team Bravo (synthetic).");
    expect(state.pickedTeam.savedAt).toEqual(expect.any(Number));
    // Not reloaded yet: still shows the picked team.
    context.detailQuery.dataUpdatedAt = state.pickedTeam.savedAt - 1;
    api.clear();
    expect(api.activeRow().assignedTeamName).toBe("Team Bravo (synthetic)");
    // Reloaded: the saved booking is shown as it is stored.
    context.detailQuery = { data: { ...booking, assignedTeamId: 5, assignedTeamName: "Team Bravo (synthetic)" }, dataUpdatedAt: state.pickedTeam.savedAt + 1 };
    api.clear();
    expect(state.pickedTeam).toBeNull();
    expect(api.activeRow().assignedTeamName).toBe("Team Bravo (synthetic)");
  });

  it("a failed save undoes the pick: the drawer shows the team that is really saved, with the usual error message", () => {
    const { state, context, api } = harness();
    api.assign(5);
    const options = (context.assignBookingTeam.mutate as any).mock.calls[0][1];
    options.onError({ message: "Active team not found." });
    expect(state.pickedTeam).toBeNull();
    expect(api.activeRow().assignedTeamName).toBe("Team Alpha (synthetic)");
    expect(context.setImportSummary).toHaveBeenCalledWith("Team assignment could not be saved: Active team not found.");
    expect(context.refreshBookingAndFunnelQueries).not.toHaveBeenCalled();
  });

  it("the pick only shows on its own booking, and a second click while saving is ignored as before", () => {
    const { state, context, api } = harness();
    api.assign(5);
    context.detailQuery = { data: { ...booking, id: 72, assignedTeamId: null, assignedTeamName: null }, dataUpdatedAt: 1000 };
    context.selectedBookingId = 72;
    expect(api.activeRow().assignedTeamName).toBeNull();
    const again = harness();
    again.context.assignBookingTeam.isPending = true;
    again.api.assign(5);
    expect(again.mutate).not.toHaveBeenCalled();
    expect(again.state.pickedTeam).toBeNull();
    void state;
  });
});
