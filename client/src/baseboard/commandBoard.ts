// Baseboard #mib-command board: pure helpers (no React), shared by the page, the sidebar and the tests.
export const BOARD_NAME = "Command Chat"; // was "mib-command" (owner, 2026-12-18: "mib command will be called command chat")
/** The Baseboard page for the MIB Command board (CommandChatExactLive with layout="board"). */
export const COMMAND_BOARD_HREF = "/admin/boards/mib-command";

export type BoardPerson = { id: number; name: string; presence: "online" | "away" | "offline" | "on-call" };

/** The prototype's "3 agents · 2 people" line, with the real team: how many people and how many are here now. */
export function boardPeopleLabel(people: readonly Pick<BoardPerson, "presence">[]): string {
  const here = people.filter((person) => person.presence === "online" || person.presence === "on-call").length;
  const total = people.length;
  return `${total} ${total === 1 ? "person" : "people"} · ${here} online`;
}
