// Owner, 2026-12-18 ("Build speed plan"): boards keep a copy of the feed in the browser and show it at once, then
// the fresh feed replaces it. Only the signed-in person's copy is kept, it is removed on sign-out, the old Command
// Chat page never uses it, and nothing in the saved copy sets off sounds, pop-ups or the "New messages" line.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SAVED_TEAM_CONVERSATIONS, SAVED_TEAM_TEXTS, forgetBoardFeeds, keepAllRows, messagesToSave, pickSavedFeed, saveBoardFeed, savedBoardFeed, savedFeedKey, type SavedBoardFeedRecord } from "../client/src/baseboard/boardFeedStore";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const record = (userId: string, channel: string, messages: unknown[]): SavedBoardFeedRecord => ({ key: savedFeedKey(userId, channel), userId, channel, savedAt: 1, messages });

describe("saved board feed: the rules", () => {
  it("shows only the signed-in person's own copy for that channel", () => {
    const records = [record("7", "command", [{ id: 1 }]), record("9", "command", [{ id: 2 }])];
    expect(pickSavedFeed(records, "9", "command")).toEqual([{ id: 2 }]);
    expect(pickSavedFeed(records, "12", "command")).toBeNull();
    expect(pickSavedFeed(records, "7", "sales")).toBeNull();
    expect(pickSavedFeed([record("7", "command", [])], "7", "command")).toBeNull();
  });

  it("saves only real messages, not ones still being sent", () => {
    expect(messagesToSave([{ id: 5 }, { id: -1 }, { id: 0 }, null, { body: "x" }, { id: 8 }])).toEqual([{ id: 5 }, { id: 8 }]);
  });

  it("team conversations and team texts are saved as they are (their ids are not chat message ids)", () => {
    const texts = [{ id: "12:op-1:1700000000000", sessionId: 12, name: "Team Example", body: "Running late", ts: 1700000000000 }, null, "x"];
    expect(keepAllRows(texts)).toEqual([texts[0]]);
    expect(messagesToSave(texts)).toEqual([]);
    // Their own names, apart from every board channel.
    expect(SAVED_TEAM_CONVERSATIONS).toBe("__team-conversations");
    expect(SAVED_TEAM_TEXTS).toBe("__team-texts");
    const records = [record("7", SAVED_TEAM_TEXTS, [texts[0]]), record("7", "command", [{ id: 1 }])];
    expect(pickSavedFeed(records, "7", SAVED_TEAM_TEXTS)).toEqual([texts[0]]);
    expect(pickSavedFeed(records, "9", SAVED_TEAM_TEXTS)).toBeNull();
  });

  it("without browser storage (blocked or a private window) boards load as before, and sign-out never hangs", async () => {
    await expect(saveBoardFeed("7", "command", [{ id: 1 }])).resolves.toBeUndefined();
    await forgetBoardFeeds();
    await expect(savedBoardFeed("7", "command")).resolves.toBeNull();
  });
});

describe("saved board feed: wiring", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");

  it("boards only: the old Command Chat page never reads the saved copy", () => {
    expect(page).toContain('const savedFeedUser = layout === "board" && agentMe ? String(agentMe.id) : null;');
    expect(page).toContain('const feedIsSavedCopy = layout === "board" && !feedQuery.data && Boolean(savedFeed);');
    expect(page).toContain("const channelMessages = feedQuery.data ?? (feedIsSavedCopy ? savedFeed! : []);");
  });

  it("the saved copy shows at once (no spinner) and the fresh feed replaces it", () => {
    expect(page).toContain("const feedFetching = feedQuery.isLoading && !feedIsSavedCopy;");
    expect(page).toContain("const feedInMemory = feedQuery.isSuccess || feedIsSavedCopy;");
    expect(page).toContain("void saveBoardFeed(savedFeedUser, channel, fresh);");
  });

  it("sounds, desktop pop-ups, the New messages line and the new-below count wait for the fresh feed", () => {
    expect(page.match(/if \(feedIsSavedCopy\) return;/g)?.length).toBe(2);
    expect(page).toContain("const routesFresh = !feedIsSavedCopy && roomChatFresh && ("); // + board chat fresh (smooth boards, 2026-12-20)
  });

  it("team texts open instantly on boards (owner-approved 2026-12-19): saved copy first, fresh ones replace it", () => {
    expect(page).toContain("void savedBoardFeed(savedFeedUser, SAVED_TEAM_CONVERSATIONS).then(");
    expect(page).toContain("void savedBoardFeed(savedFeedUser, SAVED_TEAM_TEXTS).then(");
    expect(page).toContain('() => freshTeamConversations ?? (layout === "board" ? savedTeamConversations : null) ?? [],');
    expect(page).toContain('const teamSmsEvents = teamSmsQuery.data ?? (layout === "board" ? savedTeamTexts : null) ?? [];');
    expect(page).toContain("void saveBoardFeed(savedFeedUser, SAVED_TEAM_CONVERSATIONS, fresh, keepAllRows);");
    expect(page).toContain("if (!savedFeedUser || !teamSmsQuery.data || teamSmsQuery.isPlaceholderData) return;");
    expect(page).toContain("void saveBoardFeed(savedFeedUser, SAVED_TEAM_TEXTS, fresh, keepAllRows);");
    // Only fresh data is saved, and only on boards (savedFeedUser is null on the old page).
    expect(page).toContain("if (!savedFeedUser || !freshTeamConversations) return;");
    // Team texts never set off the new-below count: it counts board messages only.
    const newBelow = page.slice(page.indexOf("const boardLatestSeenRef = useRef<number | null>(null);"), page.indexOf("const showBoardNewBelow = useCallback("));
    expect(newBelow).not.toContain("teamSms");
  });

  it("removed on sign-out (boards and agent workspace) and when the page finds you signed out", () => {
    expect(page).toContain("useEffect(() => { if (agentChecked && !agentMe) void forgetBoardFeeds(); }, [agentChecked, agentMe]);");
    expect(read("client/src/baseboard/BbShell.tsx")).toContain("void forgetBoardFeeds().finally(() => { window.location.href = SIGN_IN_PATH; });"); // sign out goes to the one sign-in page (owner, 2026-12-25)
    expect(read("client/src/pages/AgentDashboard.tsx")).toContain("void forgetBoardFeeds(); // also remove the saved board feed");
  });
});
