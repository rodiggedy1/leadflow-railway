// Who posts a task card on a board (owner, 2026-12-20): "the agent from that board should be posting the task that way
// i can engage with them about the task" ... "Board lead". On a board the card comes from that board's lead (the first of
// its teammates), whom you can tag on that board. Command Chat (no board here) keeps its own poster. Display only.
import { createContext } from "react";
import { boardTeam, type RoomBot } from "./boardRoom";

/** The board the feed is showing (its address key), or null for Command Chat and the production page. */
export const CurrentBoard = createContext<string | null>(null);

/** The board's lead, who posts its task cards; null where the board has no AI team (Command Chat). */
export function boardLead(key: string | null | undefined): RoomBot | null {
  return boardTeam(key ?? undefined)[0] ?? null;
}

/**
 * Who posts an automatic card on this board (owner-approved 2026-12-21: "agents crossposting cards in boards they don't
 * have access to"). The card's usual agent posts it when they are on this board's team; otherwise the board's lead does.
 * Command Chat (no board team) keeps the usual agent. Display only.
 */
export function boardPoster<T extends { name: string; photo: string | null }>(key: string | null | undefined, usual: T): T | RoomBot {
  const team = boardTeam(key ?? undefined);
  if (!team.length) return usual;
  return team.find((member) => member.name === usual.name) ?? team[0]!;
}
