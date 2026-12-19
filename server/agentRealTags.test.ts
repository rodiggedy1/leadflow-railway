/**
 * Real tags from the AI teammates (owner, 2026-12-19: "it has to be a real tag and that should be the case for
 * conversations with agents when they follow up etc."): the chat's tag is @ and the person's full name (blue, counted
 * as a mention, "X mentioned you"). Offline, invented names only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { postMayaMessage, realTags, type ChatRow, type Teammate } from "./maya/chat";
import { displayMentionPattern } from "../client/src/baseboard/cardContext";
import { channelDesktopAlerts } from "../client/src/components/CommandChatSlack";

const TEAM = ["Robin Vale", "Casey Lark", "Jordan Pike", "Jordan Reyes", "Maya Stone"];

describe("an AI teammate's @First becomes the real tag @First Last", () => {
  it("when exactly one person on the team has that first name, wherever it is in the message", () => {
    expect(realTags("@Robin, I'm calling Casey now.", TEAM)).toBe("@Robin Vale, I'm calling Casey now.");
    expect(realTags("Done @robin", TEAM)).toBe("Done @Robin Vale");
    expect(realTags("@Robin and @Casey: all set.", TEAM)).toBe("@Robin Vale and @Casey Lark: all set.");
  });
  it("a full name already written is kept (never doubled)", () => {
    expect(realTags("@Robin Vale I called Casey.", TEAM)).toBe("@Robin Vale I called Casey.");
    expect(realTags("@robin vale thanks", TEAM)).toBe("@robin vale thanks");
  });
  it("left as written: two people with that first name, nobody with it, AI teammates, email addresses", () => {
    expect(realTags("@Jordan can you check?", TEAM)).toBe("@Jordan can you check?");
    expect(realTags("@Taylor hi", TEAM)).toBe("@Taylor hi");
    expect(realTags("@Maya and @Sofia, over to you", TEAM)).toBe("@Maya and @Sofia, over to you");
    expect(realTags("Email robin@example.invalid", TEAM)).toBe("Email robin@example.invalid");
    expect(realTags("@Robin hi", [])).toBe("@Robin hi");
  });
  it("the chat shows the result as a blue tag and counts it as a mention of that person", () => {
    const body = realTags("@Robin I called Casey Lark (1:12).", TEAM);
    expect(displayMentionPattern(TEAM)!.exec(body)?.[0]).toBe("@Robin Vale");
    const mentionOfRobin = /@(Robin Vale)(?:\b|\s|$)/i; // the chat's own pattern for the person viewing (CommandChatExactLive)
    const alerts = channelDesktopAlerts([{ id: 5, from: "Felix", body, quickAction: null, threadParentId: null }] as never, 0, { names: ["Robin Vale"] }, mentionOfRobin);
    expect(alerts.map((alert) => alert.kind)).toEqual(["mention"]);
  });
});

describe("every message a teammate posts uses real tags", () => {
  const inserted: Record<string, unknown>[] = [];
  const pushes: Array<{ body: string }> = [];
  const deps = { broadcast: vi.fn(), push: vi.fn(async (input: { body: string }) => { pushes.push(input); }) };
  const message: ChatRow = { id: 88, channel: "operations", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
    body: "@Felix can you call Casey?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date("2026-12-19T15:00:00Z") };
  const felix: Teammate = { name: "Felix", role: "Operations", channel: "operations", place: "the Operations board" };
  /** The team list (active people) and nothing newer in the chat. */
  const db = (team: () => Promise<unknown>) => ({
    select: () => ({ from: () => ({ where: () => Object.assign(team(), { limit: async () => [] }) }) }),
    insert: () => ({ values: async (row: Record<string, unknown>) => { inserted.push(row); return [{ insertId: 900 }]; } }),
  });
  beforeEach(() => { inserted.length = 0; pushes.length = 0; });

  it("tags from the active team list (the message and the phone notification)", async () => {
    await postMayaMessage(db(async () => [{ name: "Casey Lark" }, { name: "Robin Vale" }]) as never, message, "@Robin I'll call @Casey now.", deps, null, felix);
    expect(inserted[0].body).toBe("@Robin Vale I'll call @Casey Lark now.");
    expect(pushes[0].body).toBe("@Robin Vale I'll call @Casey Lark now.");
  });
  it("if the team list can't be read, the person who asked is still tagged properly and the message still goes out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await postMayaMessage(db(async () => { throw new Error("invented outage"); }) as never, message, "@Robin done, @Casey is set.", deps, null, felix, { quote: false });
    warn.mockRestore();
    expect(inserted[0].body).toBe("@Robin Vale done, @Casey is set.");
  });
});
