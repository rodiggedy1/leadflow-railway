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
