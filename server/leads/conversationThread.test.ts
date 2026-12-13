// One phone's texts across its saved conversations: duplicate records of one text are counted once (owner fix 2026-12-13).
import { describe, expect, it } from "vitest";
import { isThumbtackRelayNotice, threadMessages } from "./conversationThread";

const T = Date.UTC(2026, 11, 13, 15, 0);
const rec = (role: string, ts: number, content: string, opMsgId?: string) => ({ role, ts, content, ...(opMsgId ? { opMsgId } : {}) });

describe("conversation thread", () => {
  it("the inbox copy of our text (same Quo ID) counts once", () => {
    const lead = JSON.stringify([rec("assistant", T, "Hi Ana! Madison here.", "msg_1"), rec("user", T + 60_000, "Hi")]);
    const inbox = JSON.stringify([rec("assistant", T + 3_000, "Hi Ana! Madison here.", "msg_1")]);
    const thread = threadMessages([lead, inbox]);
    expect(thread.map(m => [m.from, m.text])).toEqual([["us", "Hi Ana! Madison here."], ["customer", "Hi"]]);
  });

  it("a copy without an ID within 2 minutes counts once; the same words 7 minutes later (a possible second send) are kept", () => {
    const a = JSON.stringify([rec("assistant", T, "Hi Toni!", "msg_1"), rec("assistant", T + 7 * 60_000, "Hi Toni!", "msg_9")]);
    const b = [rec("assistant", T + 30_000, "Hi  Toni!")];
    expect(threadMessages([a, b]).map(m => m.atMs)).toEqual([T, T + 7 * 60_000]);
  });

  it("two different Quo IDs are two texts even when close together; customer and our words never merge", () => {
    const a = [rec("assistant", T, "Ok", "msg_1"), rec("assistant", T + 10_000, "Ok", "msg_2"), rec("user", T + 20_000, "Ok")];
    expect(threadMessages([a])).toHaveLength(3);
  });

  it("reads ts or timestamp, skips unknown roles and bad JSON, sorts oldest first", () => {
    const a = [{ role: "system", ts: T, content: "x" }, { role: "customer", timestamp: new Date(T + 5_000).toISOString(), content: "later" }, rec("staff", T, "first")];
    expect(threadMessages(["not json", a, null]).map(m => m.text)).toEqual(["first", "later"]);
  });

  it("recognises Thumbtack's automatic notice (any apostrophe, spacing or case) and nothing else", () => {
    expect(isThumbtackRelayNotice("We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.")).toBe(true);
    expect(isThumbtackRelayNotice("  we couldn’t connect you yet.  to contact this customer, accept the lead on thumbtack. ")).toBe(true);
    expect(isThumbtackRelayNotice("We couldn't connect yet, call me")).toBe(false);
    expect(isThumbtackRelayNotice(null)).toBe(false);
  });
});
