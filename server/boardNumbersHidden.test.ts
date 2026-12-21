/**
 * Board numbers fix (owner-approved 2026-12-21): "they should not come back after i read it but they do even though
 * there are no new messages". The sidebar number must not count cards the board never shows (new-lead cards on Sales,
 * no-show / running-over alerts on Same Day Operations, call notes, draft notices), because they are never "seen".
 * Offline: fake database only, no network, no writes.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_CUSTOMER_TASK_ACTION } from "../shared/claudeCustomerTasks";
import { HIDDEN_COMMAND_QUICK_ACTIONS, isHiddenBoardCard, isHiddenCommandNotification, isServiceAlert } from "../shared/boardHiddenCards";

const routeRefs: { current: Record<string, { board: string; alsoOn?: string[] }> } = { current: {} };
vi.mock("./boardRouting", () => ({ routeFeed: vi.fn(async () => ({ refs: routeRefs.current })) }));

const { boardUnreadCounts, COUNTED_BOARD_CHANNELS } = await import("./boardRooms");

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const identity = { key: "test@example.com", legacyKey: "test", agentId: 1, name: "Test Owner", names: ["Test Owner"], canModerate: true } as any;
const NOW = 2_000_000_000_000;

type Row = { id: number; createdAt?: Date; quickAction?: string | null; role?: string | null; body?: string | null };

/** Reads → one query per counted channel → the recent Command Chat cards. Any write fails the test. */
function fakeDb(channelRows: Record<string, Row[]>, commandCards: Row[], reads: Array<{ channel: string; lastReadMessageId: number }>) {
  let selects = 0;
  const selected: unknown[] = [];
  const db = {
    select: (fields: unknown) => {
      selects += 1;
      selected.push(fields);
      if (selects === 1) return { from: () => ({ where: async () => reads }) };
      if (selects <= 1 + COUNTED_BOARD_CHANNELS.length) {
        const channel = COUNTED_BOARD_CHANNELS[selects - 2]!;
        return { from: () => ({ where: () => ({ limit: async () => channelRows[channel] ?? [] }) }) };
      }
      return { from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => commandCards }) }) }) };
    },
    insert: () => { throw new Error("must not write"); },
    update: () => { throw new Error("must not write"); },
    delete: () => { throw new Error("must not write"); },
    execute: () => { throw new Error("must not write"); },
  };
  return { db, selected };
}

const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);

beforeEach(() => { routeRefs.current = {}; });

describe("board numbers leave out cards the board never shows", () => {
  it("a new-lead card routed to Sales does not raise Sales' number; a visible card still does", async () => {
    routeRefs.current = { "m:201": { board: "sales" }, "m:202": { board: "sales" } };
    const { db } = fakeDb({}, [
      { id: 202, createdAt: at(1), quickAction: "new_lead", role: "system", body: null },
      { id: 201, createdAt: at(2), quickAction: "announce_booking", role: "system", body: "Avery booked" },
    ], [{ channel: "sales", lastReadMessageId: 200 }]);
    const counts = await boardUnreadCounts(db, identity, NOW);
    expect(counts.sales).toBe(1);
  });

  it("the case from the owner: after reading Same Day Operations, a newer no-show alert no longer brings the number back", async () => {
    // The board saved "seen up to 300" (its newest visible item). Alerts 301 and 302 are hidden on the board.
    routeRefs.current = { "m:301": { board: "same-day-operations" }, "m:302": { board: "same-day-operations" }, "m:303": { board: "same-day-operations" } };
    const { db } = fakeDb({}, [
      { id: 303, createdAt: at(1), quickAction: null, role: "system", body: "Team Rosa: no check-in yet for the 9am job" },
      { id: 302, createdAt: at(2), quickAction: "post_start_overdue", role: "system", body: "Running over" },
      { id: 301, createdAt: at(3), quickAction: "possible_noshow", role: "system", body: "Possible no-show" },
    ], [{ channel: "same-day-operations", lastReadMessageId: 300 }]);
    const counts = await boardUnreadCounts(db, identity, NOW);
    expect(counts["same-day-operations"]).toBe(0);
  });

  it("call notes, Madison drafts, sync alerts and new-lead alarms are left out; other cards on the same board count", async () => {
    const hidden: Row[] = [
      ...HIDDEN_COMMAND_QUICK_ACTIONS.map((quickAction, i) => ({ id: 401 + i, createdAt: at(10 + i), quickAction, role: "system", body: null })),
      { id: 450, createdAt: at(30), quickAction: "sync_watchdog", role: "system", body: null },
      { id: 451, createdAt: at(31), quickAction: null, role: "system", body: "Sync Alert: Launch27 is behind" },
      { id: 452, createdAt: at(32), quickAction: "unanswered_alarm", role: "system", body: "Nobody answered the new Thumbtack lead" },
    ];
    const shown: Row[] = [
      { id: 460, createdAt: at(1), quickAction: "unanswered_alarm", role: "system", body: "Nobody answered Avery" },
      { id: 461, createdAt: at(2), quickAction: CLAUDE_CUSTOMER_TASK_ACTION, role: "system", body: "Sync Alert · no check-in request" },
    ];
    routeRefs.current = Object.fromEntries([...hidden, ...shown].map((card) => [`m:${card.id}`, { board: "payments" }]));
    const { db } = fakeDb({}, [...shown, ...hidden], [{ channel: "payments", lastReadMessageId: 400 }]);
    const counts = await boardUnreadCounts(db, identity, NOW);
    expect(counts.payments).toBe(2);
  });

  it("a hidden card shown 'also on' another board is left out there too", async () => {
    routeRefs.current = { "m:501": { board: "sales", alsoOn: ["payments"] } };
    const { db } = fakeDb({}, [{ id: 501, createdAt: at(1), quickAction: "new_lead", role: "system", body: null }], []);
    const counts = await boardUnreadCounts(db, identity, NOW);
    expect(counts.sales).toBe(0);
    expect(counts.payments).toBe(0);
  });

  it("a board's own chat: hidden system alerts don't count, people's messages do", async () => {
    const { db } = fakeDb({
      "same-day-operations": [
        { id: 601, quickAction: null, role: "office", body: "On my way" },
        { id: 602, quickAction: "possible_noshow", role: "system", body: "Possible no-show" },
        { id: 603, quickAction: null, role: "system", body: "No check-in for Team Lee" },
      ],
    }, [], [{ channel: "same-day-operations", lastReadMessageId: 600 }]);
    const counts = await boardUnreadCounts(db, identity, NOW);
    expect(counts["same-day-operations"]).toBe(1);
  });

  it("asks only for what the rules need: the card type, the author role, and text only for system messages and alarms", async () => {
    const { db, selected } = fakeDb({}, [], []);
    await boardUnreadCounts(db, identity, NOW);
    for (const fields of selected.slice(1)) expect(Object.keys(fields as object)).toEqual(expect.arrayContaining(["id", "quickAction", "role", "body"]));
    const source = read("server/boardRooms.ts");
    expect(source).toContain("CASE WHEN ${opsChatMessages.authorRole} = 'system' OR ${opsChatMessages.quickAction} = 'unanswered_alarm' THEN ${opsChatMessages.body} ELSE NULL END");
    expect(source).toContain("if (isHiddenBoardCard(card)) continue;");
    expect(source).toContain("rows.filter((row) => !isHiddenBoardCard(row)).length");
  });
});

describe("the count's rules match the board page's rules exactly", () => {
  // Load the page's own functions and list from CommandChatExactLive.tsx, unchanged, and compare them with the shared copy.
  const pageSource = read("client/src/pages/CommandChatExactLive.tsx");
  const ast = ts.createSourceFile("CommandChatExactLive.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fns = ast.statements.filter((node) => ts.isFunctionDeclaration(node) && ["isHiddenCommandNotification", "isServiceAlert"].includes(node.name?.text ?? ""));
  const list = ast.statements.filter((node) => ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => d.name.getText(ast) === "HIDDEN_COMMAND_QUICK_ACTIONS"));
  const page = { exports: {} as { hidden: (m: unknown) => boolean; alert: (m: unknown) => boolean; list: string[] } };
  const source = [...list, ...fns].map((node) => node.getText(ast)).join("\n")
    + "\nexports.hidden = isHiddenCommandNotification; exports.alert = isServiceAlert; exports.list = HIDDEN_COMMAND_QUICK_ACTIONS;";
  runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText,
    { module: page, exports: page.exports, CLAUDE_CUSTOMER_TASK_ACTION }, { timeout: 1500 });

  it("the page still has both rules and the same hidden list", () => {
    expect(fns).toHaveLength(2);
    expect(page.exports.list).toEqual([...HIDDEN_COMMAND_QUICK_ACTIONS]);
  });

  it("gives the same answer for every kind of card", () => {
    const actions = [null, ...HIDDEN_COMMAND_QUICK_ACTIONS, CLAUDE_CUSTOMER_TASK_ACTION, "sync_watchdog", "unanswered_alarm", "possible_noshow",
      "post_start_overdue", "noshow_alert", "announce_booking", "payment_recovery", "issue", "lead_assignment"];
    const roles = ["system", "office", "agent", "cleaner"];
    const bodies = ["", "Hi team", "Sync Alert: behind", "new Thumbtack lead waiting", "No check-in for Team Lee", "no-checkin", "Possible no-show"];
    let compared = 0;
    for (const quickAction of actions) for (const role of roles) for (const body of bodies) {
      const message = { quickAction, role, body };
      expect(isHiddenCommandNotification(message), JSON.stringify(message)).toBe(page.exports.hidden(message));
      expect(isServiceAlert(message), JSON.stringify(message)).toBe(page.exports.alert(message));
      expect(isHiddenBoardCard(message)).toBe(page.exports.hidden(message) || page.exports.alert(message));
      compared += 1;
    }
    expect(compared).toBe(actions.length * roles.length * bodies.length);
  });

  it("text is only needed for system messages and alarms (so the count can leave the rest out)", () => {
    for (const quickAction of [null, "announce_booking", "possible_noshow", "sync_watchdog", "new_lead"]) for (const role of ["office", "agent", "cleaner"]) {
      for (const body of ["Sync Alert", "new lead", "no check-in", ""]) {
        expect(isHiddenBoardCard({ quickAction, role, body })).toBe(isHiddenBoardCard({ quickAction, role, body: null }));
      }
    }
  });
});

describe("nothing else changes", () => {
  it("the board page file is untouched and the sidebar still clears a number on click", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("utils.opsChat.boardUnreadCounts.setData(undefined, (counts) => counts ? { ...(counts as Record<string, number>), [boardKey]: 0 } : counts);");
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("function isHiddenCommandNotification(message: ChannelMessage)");
  });
});
