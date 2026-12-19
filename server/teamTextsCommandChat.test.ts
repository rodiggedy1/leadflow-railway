// Team texts in Command Chat (owner-approved 2026-12-19, look A): every team text shows in Command Chat as a message from
// that team (its cleaner-profile name and generated portrait, a "Text" tag, a light blue bubble, the number it came from),
// and Reply opens the existing text drawer. Office staff messages say "Office". Display only.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { boardShowsTeamEvent, COMMAND_BOARD_KEY } from "../client/src/baseboard/boardFeed";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const page = read("client/src/pages/CommandChatExactLive.tsx");
const teamMessage = page.slice(page.indexOf("function TeamSmsFeedMessage("), page.indexOf("/** A normal person-written message"));

describe("team texts in Command Chat", () => {
  it("Command Chat shows every team text, whatever board the conversation is on", () => {
    const routes = { "s:5": { board: "schedule", key: "p:2025550142", escalation: null, unsorted: false } } as any;
    expect(boardShowsTeamEvent(COMMAND_BOARD_KEY, 5, routes, false)).toBe(true);
    expect(boardShowsTeamEvent(COMMAND_BOARD_KEY, 6, null, false)).toBe(true);
    expect(boardShowsTeamEvent("schedule", 5, routes, false)).toBe(true);
    expect(boardShowsTeamEvent("sales", 5, routes, false)).toBe(false);
  });

  it("names a team from its cleaner profile everywhere (board message, text list, drawer)", () => {
    expect(read("server/commandCenterRouter.ts")).toContain("teamName: teamNameByPhone.get(normalizePhone(session.leadPhone ?? \"\")) ?? null,");
    expect(page).toContain('return (conversation.personType === "team" ? conversation.teamName?.trim() : "") || conversation.leadName?.trim()');
    expect(teamMessage).toContain("const name = conversation ? smsConversationName(conversation) : event.name;");
    expect(page).toContain("<TeamSmsFeedMessage event={entry.event} conversation={teamSmsConversations.get(entry.event.sessionId)} onOpen={");
  });

  it("look A: portrait, Text tag, blue bubble, the number, and Reply that opens the drawer", () => {
    expect(teamMessage).toContain('photo={customerPortraitFor(name)}');
    expect(teamMessage).toContain('className="bb-delivered-team bb-team-text"');
    expect(teamMessage).toContain('<span className="bb-team-text-tag"><MessageSquare aria-hidden="true" />Text</span>');
    expect(teamMessage).toContain("From {displayPhone(conversation.leadPhone)}");
    expect(teamMessage).toContain('onClick={onOpen} aria-label={`Reply to ${name}`}><Reply aria-hidden="true" />Reply</button>');
    expect(page).toContain("if (conversation) onOpenSmsConversation(conversation);");
    const css = read("client/src/baseboard/baseboard-board.css");
    expect(css).toContain(".bb-team-text .bb-delivered-line { justify-self: start; max-width: 560px; padding: 9px 13px; border: 1px solid #cfe3ee;");
    expect(css).toContain(".bb-team-text-tag {");
    expect(read("client/src/baseboard/BoardDelivered.tsx")).toContain("<strong>{name}</strong>{tag}<time>{time}</time>");
  });

  it("teams get their portrait in the text list and the drawer; staff are labelled Office", () => {
    expect(page).toContain('<span className="ccc-live-sms-team-avatar"><img src={customerPortraitFor(name)} alt={`Team portrait illustration for ${name}`} /></span>');
    expect(page).toContain('<span className="ccc-live-sms-drawer-team"><img src={customerPortraitFor(name)} alt={`Team portrait illustration for ${name}`} /></span>');
    expect(page).toContain('<em>{mine ? "You" : "Office"}</em>');
    expect(page).not.toContain('<em>{team ? "Team" : mine ? "You" : "Office"}</em>');
  });
});

describe("Reply on a team text opens the drawer", () => {
  it("the feed is given the team conversations, so Reply can find the team's conversation (it was missing before)", () => {
    expect(page).toContain("reactionsByMessage={reactionsByMessage} teamSmsConversations={teamSmsConversations} onOpenPhoto={setLightboxUrl}");
  });
});
