// Owner-approved 2026-12-21 ("Approve 1 and 2"):
// 1. "we still have agents crossposting cards in boards they don't have access to": a card's usual agent posts it only on a
//    board whose team they are on; anywhere else the board's lead does. Command Chat keeps the usual agent.
// 2. "double posting cards based on just one word": replies to the same confirmation make one card on the boards.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { boardPoster } from "../client/src/baseboard/boardLead";
import { boardTeam } from "../client/src/baseboard/boardRoom";
import { confirmationReplyThreads, confirmationThreadKey, type ConfirmationReplyRef } from "../client/src/baseboard/boardHandled";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const FELIX = { name: "Felix", photo: "felix.jpg" };
const MAYA = { name: "Maya", photo: "maya.jpg" };
const MABEL = { name: "Mabel", photo: "mabel.jpg" };

describe("1. only an agent on the board posts its cards", () => {
  it("Felix's card on the Schedule board is posted by Grant, the Schedule lead", () => {
    expect(boardPoster("schedule", FELIX).name).toBe("Grant");
    expect(boardPoster("schedule", FELIX).photo).toBeTruthy();
  });
  it("on Same day operations, Felix, Maya and Mabel keep their own cards", () => {
    expect(boardPoster("same-day-operations", FELIX).name).toBe("Felix");
    expect(boardPoster("same-day-operations", MAYA).name).toBe("Maya");
    expect(boardPoster("same-day-operations", MABEL).name).toBe("Mabel");
  });
  it("every board other than Same day operations: Felix's and Mabel's cards come from the board's lead; Maya, the manager on every board, keeps hers", () => {
    for (const key of ["announcements", "sales", "renewals", "payments", "schedule", "outbound-sales", "office"]) {
      const team = boardTeam(key).map((member) => member.name);
      for (const usual of [FELIX, MABEL]) {
        const who = boardPoster(key, usual);
        expect(team).toContain(who.name);
        expect(who.name).toBe(team[0]);
      }
      expect(boardPoster(key, MAYA).name).toBe("Maya");
    }
  });
  it("Command Chat and the old page keep the usual agent", () => {
    expect(boardPoster(null, FELIX)).toBe(FELIX);
    expect(boardPoster(undefined, MAYA)).toBe(MAYA);
    expect(boardPoster("command", MABEL)).toBe(MABEL);
  });
  it("every fixed poster in the board feed goes through the rule, and its line is written by that same agent", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const hereBoard = useContext(CurrentBoard);");
    expect(page).toContain("const poster = (usual: { name: string; photo: string | null }) => boardPoster(hereBoard, usual);");
    expect(page).toContain("const who = poster(BOARD_PERSONAS.mabel);\n      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={paymentCardStatus(message.metadata)} />");
    expect(page).toContain("const who = poster(BOARD_PERSONAS.felix); return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={lockoutIntro(message.body)} />");
    expect(page).toContain("const who = poster(BOARD_PERSONAS.felix);\n      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={launch27CardStatus(message.metadata)} />");
    expect(page).toContain("const who = poster(BOARD_PERSONAS.maya);\n      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={line} />, <IncomingCallHandoffCard");
    expect(page).toContain(': poster(BOARD_PERSONAS[intro.persona as "maya" | "felix" | "mabel"]);');
    expect(page).toContain("if (boardAlert) return wrap(poster(BOARD_PERSONAS.felix), <AgentLine messageId={message.id} agent={poster(BOARD_PERSONAS.felix).name}");
    expect(page).toContain("if (!boardAlert && system) return wrap(poster(BOARD_PERSONAS.felix), renderMessageBody(message.body), null);");
    expect(page).toContain("const who = boardPoster(useContext(CurrentBoard), BOARD_PERSONAS.felix);");
    expect(page).toContain("<BoardDelivered name={who.name} photo={who.photo} time={feedTime(timestamp)} line={<AgentLine messageId={messageId} agent={who.name} status={status} />}>");
    // The board feed's cards no longer name a fixed agent (Command Chat's own cards are untouched).
    expect(page).not.toMatch(/wrap\(BOARD_PERSONAS\./);
    expect(page).not.toContain('agent="Felix"');
    expect(page).not.toContain('agent="Maya"');
    expect(page).not.toContain('agent="Mabel"');
  });
});

const ref = (id: number, ts: number, text: string, extra: Partial<ConfirmationReplyRef> = {}): ConfirmationReplyRef =>
  ({ id, ts, key: "call:41", text, closed: false, ...extra });

describe("2. replies to the same confirmation make one card", () => {
  it("which confirmation a reply is about: the confirmation call, else phone and date", () => {
    expect(confirmationThreadKey(JSON.stringify({ intent: "unclear", fromPhone: "+15555550134", confirmationCallId: 41 }), "+15555550134", "2026-12-21")).toBe("call:41");
    expect(confirmationThreadKey("{}", "(555) 555-0134", "2026-12-21")).toBe("phone:5555550134:2026-12-21");
    expect(confirmationThreadKey("not json", "+1 555 555 0134", "2026-12-21")).toBe("phone:5555550134:2026-12-21");
    expect(confirmationThreadKey("{}", "+15555550134", null)).toBeNull();
    expect(confirmationThreadKey("{}", null, "2026-12-21")).toBeNull();
  });
  it("Adam's case: \"NO\" then \"could do after\" is one card listing both, the first shows as his text only", () => {
    const { folded, replies } = confirmationReplyThreads([ref(2, 1_000_060, "could do after"), ref(1, 1_000_000, "NO")]);
    expect([...folded]).toEqual([1]);
    expect(replies.get(2)).toEqual(["NO", "could do after"]);
    expect(replies.has(1)).toBe(false);
  });
  it("a single reply is left as it is", () => {
    const { folded, replies } = confirmationReplyThreads([ref(1, 1, "NO")]);
    expect(folded.size).toBe(0);
    expect(replies.size).toBe(0);
  });
  it("different confirmations stay separate cards", () => {
    const { folded } = confirmationReplyThreads([ref(1, 1, "NO"), ref(2, 2, "maybe", { key: "call:42" }), ref(3, 3, "no key", { key: null })]);
    expect(folded.size).toBe(0);
  });
  it("after a card is claimed or marked done, a new reply gets its own card", () => {
    const claimed = confirmationReplyThreads([ref(1, 1, "NO", { closed: true }), ref(2, 2, "could do after")]);
    expect(claimed.folded.size).toBe(0);
    expect(claimed.replies.size).toBe(0);
    const later = confirmationReplyThreads([ref(1, 1, "NO"), ref(2, 2, "could do after", { closed: true }), ref(3, 3, "actually 3pm"), ref(4, 4, "thanks")]);
    expect([...later.folded].sort()).toEqual([1, 3]);
    expect(later.replies.get(2)).toEqual(["NO", "could do after"]);
    expect(later.replies.get(4)).toEqual(["actually 3pm", "thanks"]);
  });
  it("the board feed folds older replies like covered ones and the newest card lists every reply", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("return confirmationReplyThreads(visibleRootMessages.flatMap((message) => {");
    expect(page).toContain("closed: Boolean(state.claimedBy || state.doneBy) }];");
    expect(page).toContain("const covered = new Set(confirmationThreads.folded);");
    expect(page).toContain("<ConfirmationReplies.Provider value={confirmationThreads.replies}>");
    expect(page).toContain("const allReplies = useContext(ConfirmationReplies).get(messageId) ?? null;");
    expect(page).toContain("allReplies.map((text, index) => <p key={index} className=\"bcd-quote\">{replyLine(text)}</p>)");
    expect(page).toContain("sent ${allReplies!.length} replies to the confirmation: ${repliesText}.");
  });
  it("nothing changes on the server: the alert is still posted the same way", () => {
    const hooks = read("server/webhooks.ts");
    expect(hooks).toContain("metadata: JSON.stringify({ intent, fromPhone, confirmationCallId: row.id }),");
  });
});
