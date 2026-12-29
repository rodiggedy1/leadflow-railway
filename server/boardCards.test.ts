// Card redesign (owner-approved 2026-12-18): Claim / Take over / Mark done kept in the card's own message, the agents' AI
// lines for every board card, and the board-only wiring. Offline: a pretend database and a pretend AI. Invented data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import { nextBoardCardState, readBoardCardState } from "../shared/boardCardState";
import { applyBoardCardAction, isBoardCardMessage, metadataIsJsonOrEmpty } from "./boardCardActions";
import {
  AGENT_PERSONAS, LINE_INSTRUCTIONS, agentInstructions, boardCardLine, boardNoteLine, cardFacts, noteFacts,
  resetBoardAgentLinesForTests, settleBoardAgentLinesForTests,
} from "./boardAgentLines";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const textOf = (query: any) => (query?.queryChunks ?? []).map((chunk: any) => (Array.isArray(chunk?.value) ? chunk.value.join("") : "")).join("?");
const paramsOf = (query: any) => (query?.queryChunks ?? []).filter((chunk: any) => !(chunk && Array.isArray(chunk.value)));
const EMPTY = readBoardCardState(null);
const NOW = 1_766_000_000_000;

describe("Claim / Take over / Mark done rules", () => {
  it("first claim wins; the same person pressing again changes nothing", () => {
    const jo = nextBoardCardState(EMPTY, "claim", "Jo Example", NOW);
    expect(jo).toEqual({ ok: true, state: { ...EMPTY, claimedBy: "Jo Example", claimedAt: NOW, v: 1 } });
    if (!jo.ok) throw new Error("expected ok");
    expect(nextBoardCardState(jo.state, "claim", "Jo Example", NOW + 1)).toEqual({ ok: true, state: jo.state });
    expect(nextBoardCardState(jo.state, "claim", "Sam Example", NOW + 1)).toEqual({ ok: false, reason: "claimed_by_someone_else", state: jo.state });
  });

  it("Take over moves it; Mark done needs it to be yours (or nobody's), keeps the note and is final", () => {
    const jo = nextBoardCardState(EMPTY, "claim", "Jo Example", NOW);
    if (!jo.ok) throw new Error("expected ok");
    expect(nextBoardCardState(jo.state, "done", "Sam Example", NOW + 1)).toMatchObject({ ok: false, reason: "claimed_by_someone_else" });
    const sam = nextBoardCardState(jo.state, "take_over", "Sam Example", NOW + 2);
    expect(sam).toMatchObject({ ok: true, state: { claimedBy: "Sam Example", v: 2 } });
    if (!sam.ok) throw new Error("expected ok");
    const done = nextBoardCardState(sam.state, "done", "Sam Example", NOW + 3, "  Called her back, booked Monday.  ");
    expect(done).toMatchObject({ ok: true, state: { doneBy: "Sam Example", doneAt: NOW + 3, note: "Called her back, booked Monday.", v: 3 } });
    if (!done.ok) throw new Error("expected ok");
    for (const action of ["claim", "take_over", "done"] as const) expect(nextBoardCardState(done.state, action, "Jo Example", NOW + 4)).toMatchObject({ ok: false, reason: "already_done" });
    const quick = nextBoardCardState(EMPTY, "done", "Jo Example", NOW, "x".repeat(900));
    expect(quick).toMatchObject({ ok: true, state: { claimedBy: "Jo Example", doneBy: "Jo Example" } });
    if (quick.ok) expect(quick.state.note!.length).toBe(500);
  });

  it("reads saved state leniently: anything odd counts as nobody has it", () => {
    expect(readBoardCardState("not json")).toEqual(EMPTY);
    expect(readBoardCardState(JSON.stringify({ boardCard: { claimedBy: 5, v: -1 } }))).toEqual(EMPTY);
    expect(readBoardCardState({ boardCard: { claimedBy: "Jo", claimedAt: NOW, v: 2 } })).toMatchObject({ claimedBy: "Jo", claimedAt: NOW, v: 2 });
  });
});

/** A pretend database holding one card; UPDATE lands only when the version guard matches, like the real one. */
function cardDb(row: { authorRole: string; quickAction: string | null; metadata: any } | null, { raceOnce = false } = {}) {
  const statements: string[] = [];
  let raced = false;
  return {
    statements, row,
    execute: async (query: any) => {
      const text = textOf(query);
      statements.push(text);
      if (/^SELECT/.test(text.trim())) return [row ? [{ ...row }] : []];
      if (/^UPDATE/.test(text.trim())) {
        const params = paramsOf(query);
        const json = params[0], expectedV = params[params.length - 1];
        if (raceOnce && !raced) { raced = true; const meta = JSON.parse(row!.metadata || "{}"); meta.boardCard = { claimedBy: "Sam Example", claimedAt: NOW, v: 1 }; row!.metadata = JSON.stringify(meta); return [{ affectedRows: 0 }]; }
        const current = readBoardCardState(row!.metadata).v;
        if (current !== expectedV) return [{ affectedRows: 0 }];
        const meta = row!.metadata ? JSON.parse(row!.metadata) : {};
        meta.boardCard = JSON.parse(json);
        row!.metadata = JSON.stringify(meta);
        return [{ affectedRows: 1 }];
      }
      return [[]];
    },
  };
}

describe("saving a press inside the card's own message", () => {
  it("writes only metadata.boardCard with JSON_SET and a version guard; the card's other details stay", async () => {
    const db = cardDb({ authorRole: "system", quickAction: "payment_recovery", metadata: JSON.stringify({ kind: "payment_recovery", amountCents: 24500 }) });
    const result = await applyBoardCardAction(db, { messageId: 9, action: "claim", actor: "Jo Example" }, NOW);
    expect(result).toMatchObject({ ok: true, state: { claimedBy: "Jo Example", v: 1 } });
    const update = db.statements.find((statement) => statement.trim().startsWith("UPDATE"))!;
    expect(update).toContain("UPDATE ops_chat_messages");
    expect(update).toContain("JSON_SET(");
    expect(update).toContain("'$.boardCard'");
    expect(update).toContain("JSON_EXTRACT(metadata, '$.boardCard.v')");
    expect(update).not.toMatch(/cardStatus|DELETE/);
    expect(JSON.parse(db.row!.metadata)).toEqual({ kind: "payment_recovery", amountCents: 24500, boardCard: expect.objectContaining({ claimedBy: "Jo Example" }) });
  });

  it("two people at once: the second sees who won instead of overwriting", async () => {
    const db = cardDb({ authorRole: "system", quickAction: "lockout_case", metadata: JSON.stringify({ step: "needs_text" }) }, { raceOnce: true });
    expect(await applyBoardCardAction(db, { messageId: 9, action: "claim", actor: "Jo Example" }, NOW)).toMatchObject({ ok: false, reason: "claimed_by_someone_else", state: { claimedBy: "Sam Example" } });
  });

  it("never touches task cards, people's messages, missing rows or unreadable details", async () => {
    expect(isBoardCardMessage({ authorRole: "system", quickAction: "claude_customer_task" })).toBe(false);
    expect(isBoardCardMessage({ authorRole: "office", quickAction: null })).toBe(false);
    expect(isBoardCardMessage({ authorRole: "system", quickAction: null })).toBe(true);
    expect(isBoardCardMessage({ authorRole: "agent", quickAction: "madison_call_summary" })).toBe(true);
    for (const row of [null, { authorRole: "office", quickAction: null, metadata: null }, { authorRole: "system", quickAction: null, metadata: "plain text, not JSON" }]) {
      const db = cardDb(row as any);
      const result = await applyBoardCardAction(db, { messageId: 9, action: "claim", actor: "Jo Example" }, NOW);
      expect(result.ok).toBe(false);
      expect(db.statements.some((statement) => statement.trim().startsWith("UPDATE"))).toBe(false);
    }
    expect(metadataIsJsonOrEmpty(null)).toBe(true);
    expect(metadataIsJsonOrEmpty("[1]")).toBe(false);
  });
});

describe("the agents write every board card's line (owner: they are AI agents)", () => {
  const answer = (line: string) => ({ id: "msg_invented", model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: "text", text: JSON.stringify({ line }) }] });
  const row = { id: 9, authorRole: "system", quickAction: "payment_recovery", body: "Card declined for Dana Example https://pay.example.com/x",
    metadata: JSON.stringify({ customerName: "Dana Example", customerPhone: "+12025550161", stripePaymentMethodId: "pm_invented", amountCents: 24500, boardCard: { claimedBy: "Jo Example", v: 1 } }), createdAt: NOW };
  const db = { execute: async () => [[row]] };
  beforeEach(async () => { await settleBoardAgentLinesForTests(); resetBoardAgentLinesForTests(); create.mockReset(); vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("every board agent has a persona, and their instructions keep the honesty rules", () => {
    for (const name of ["Maya", "Felix", "Mabel", "Rafael", "Madison"]) {
      expect(AGENT_PERSONAS[name]).toBeTruthy();
      const system = agentInstructions(name);
      expect(system.startsWith(LINE_INSTRUCTIONS)).toBe(true);
      expect(system).toContain(`Your name is ${name}.`);
    }
  });

  it("Mabel's line: asked once, as Mabel, from the card's facts, phone numbers, ids and links included", async () => {
    create.mockResolvedValue(answer("Dana's card got declined 😕 Jo's on it."));
    expect(await boardCardLine(db, { messageId: 9, agent: "Mabel", status: "Waiting for a new card" })).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    expect(await boardCardLine(db, { messageId: 9, agent: "Mabel", status: "Waiting for a new card" })).toEqual({ line: "Dana's card got declined 😕 Jo's on it.", pending: false });
    expect(create).toHaveBeenCalledTimes(1);
    const request = create.mock.calls[0][0];
    // AI cost (owner-approved 2026-12-29): the rules for a line first, then what every line shares, stored once; who the agent is comes last.
    expect(request.system[0].text.startsWith(LINE_INSTRUCTIONS)).toBe(true);
    expect(request.system.map((block: { text: string }) => block.text).join("").endsWith(agentInstructions("Mabel").slice(LINE_INSTRUCTIONS.length).trim())).toBe(true);
    const facts: string = request.messages[0].content;
    expect(facts).toContain("Card: payment_recovery");
    expect(facts).toContain("On the board: Jo is on it");
    expect(facts).toContain("What LeadFlow shows right now: Waiting for a new card");
    // Nothing is hidden (owner, 2026-12-19): phone numbers, ids and links all reach the agent.
    for (const detail of ["2025550161", "pm_invented", "pay.example.com"]) expect(facts).toContain(detail);
  });

  it("no AI key: nothing is asked and the card shows no line", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await boardCardLine(db, { messageId: 9, agent: "Felix", status: "x" })).toEqual({ line: null, pending: false });
    expect(await boardNoteLine({ subject: "Which board?", agent: "Felix", status: "x" })).toEqual({ line: null, pending: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("cards with no message of their own (escalations, which board, leads) get a line from what the card shows", async () => {
    create.mockResolvedValue(answer("Priya's text could go a couple of places. Which board should it live on?"));
    expect(await boardNoteLine({ subject: "Which board?", agent: "Felix", status: "Priya asked about renewing and her balance." })).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    expect((await boardNoteLine({ subject: "Which board?", agent: "Felix", status: "Priya asked about renewing and her balance." })).line).toContain("Which board");
    expect(create.mock.calls[0][0].system[1].text.endsWith(agentInstructions("Felix").slice(LINE_INSTRUCTIONS.length).trim())).toBe(true);
    expect(noteFacts("Lead: Replied", "See https://example.com/lead/1")).toBe("Card: Lead: Replied\n\nWhat LeadFlow shows right now: See https://example.com/lead/1");
    expect(cardFacts({ id: 1, quickAction: null, body: "Sync check", metadata: null, createdAt: NOW }, "s")).toContain("nobody has taken it yet");
  });

  it("the line modules only read, except saving each new line once in board_agent_lines (owner-approved 2026-12-19)", () => {
    const source = read("server/boardAgentLines.ts").replace("ON DUPLICATE KEY UPDATE id = id", "");
    expect(source.match(/\bINSERT INTO (\w+)/g)).toEqual(["INSERT INTO board_agent_lines"]);
    expect(source).not.toMatch(/\b(UPDATE|DELETE)\b/);
  });
});

describe("board-only wiring (the old Command Chat page keeps its look and its ×)", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  const lockout = read("client/src/baseboard/LockoutCaseCard.tsx");
  const system = read("client/src/baseboard/BoardSystemCards.tsx");
  const route = read("client/src/baseboard/BoardRouteStrip.tsx");
  const router = read("server/opsChatRouter.ts");

  it("board cards use the shared frame and AI lines; no fixed agent lines are left on the board", () => {
    // Owner-approved 2026-12-21: the card's agent posts only on boards whose team they are on, else the board's lead.
    expect(page).toContain('agent={who.name} status={paymentCardStatus(message.metadata)} />, <BoardPaymentCard message={message} />');
    expect(page).toContain('agent={who.name} status={launch27CardStatus(message.metadata)} />, <BoardLaunch27Card message={message} />');
    expect(page).toContain('agent={who.name} status={lockoutIntro(message.body)} />, <LockoutCaseCard messageId={message.id} />');
    expect(page).toContain('<AgentLine messageId={message.id} agent={who.name} status={line} />');
    expect(page).toContain("<AgentLine messageId={messageId} agent={who.name} status={status} />");
    expect(page).not.toContain("card was declined 😕 I can retry it");
    expect(page).not.toContain("FYI, ${who} just ${what} in Launch27.");
    expect(route).toContain('<AgentNoteLine subject="Which board?" agent="Felix" status={status} phone={phone} since={at ?? null} cardId={`sort:${control.key}`} />');
    expect(route).not.toContain("line={unsortedIntro(name)}");
  });

  it("the old page's cards and × are unchanged", () => {
    expect(page).toContain('if (message.quickAction === "payment_recovery") return <div id={`ccc-command-message-${message.id}`}><LivePaymentRecoveryCard message={message} /></div>;');
    expect(page).toContain('if (message.quickAction === "launch27_change") return <div id={`ccc-command-message-${message.id}`}><LiveLaunch27ChangeCard message={message} /></div>;');
    expect(page).toContain("onDismiss={() => dismiss.mutate({ messageId: message.id })}");
    expect(page).toContain("if (confirmationReply) return <ConfirmationReplyCard alert={confirmationReply} timestamp={message.ts} />;");
    expect(lockout).toContain('return <div className={`${base}${active ? "" : " is-closed"}`} data-lockout-step={step}>');
  });

  it("board cards have no delete, and confirms happen inside the card", () => {
    expect(system).not.toContain("dismissSystemCard");
    expect(system).not.toContain("window.confirm");
    expect(system).toContain("retry(true)");
    expect(lockout).toContain("<CardConfirm text={`Text ${customer} that ${team} is at the door?`}>");
  });

  it("Claim / Mark done is a narrow mutation; the line lookups are read-only queries", () => {
    expect(router).toMatch(/boardCardAction: opsChatProcedure\n\s+\.input\(z\.object\(\{ messageId: z\.number\(\)\.int\(\)\.positive\(\), action: z\.enum\(\["claim", "take_over", "done"\]\)/);
    expect(router).toMatch(/boardCardLine: opsChatProcedure[\s\S]{0,300}?\.query\(/);
    expect(router).toMatch(/boardNoteLine: opsChatProcedure[\s\S]{0,300}?\.query\(/);
  });
});
