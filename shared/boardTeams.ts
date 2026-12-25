// Each board's three AI teammates (owner, 2026-12-18: "give me a different team of three bots for each board. you can
// keep maya felix and mabel for same day operations"), shared by the board pages (which add the pictures,
// client/src/baseboard/boardRoom.ts) and the server, where each of them answers on their own board like Maya does in
// Command Chat (owner, 2026-12-19: "give each agent maya's skills as a baseline and us the ability to @ the agents that
// are showing on that board").

export type BoardTeammate = { name: string; role: string };
const mate = (name: string, role: string): BoardTeammate => ({ name, role });

/** Board key (its chat channel) → its name and its AI teammates (three, or two on Human resources), in the owner's order. */
/**
 * Owner, 2026-12-21 ("Maya just being on every board sort of like the manager" ... "let's do step 1"): Maya sits on every
 * board as its manager, after the board's own team (so the board's lead stays first). She is already on Same day
 * operations as customer success.
 */
export const MANAGER_ROLE = "Manager";
const MANAGER = mate("Maya", MANAGER_ROLE);

export const BOARD_TEAM_ROSTER: Record<string, { label: string; team: readonly BoardTeammate[] }> = {
  "announcements": { label: "Announcements", team: [mate("Vivian", "Company updates"), mate("Desmond", "Operations news"), mate("Leela", "Team news"), MANAGER] },
  "same-day-operations": { label: "Same day operations", team: [mate("Maya", "Customer success"), mate("Felix", "Operations"), mate("Mabel", "Invoicing")] },
  "sales": { label: "Sales", team: [mate("Rafael", "Sales lead"), mate("Scarlett", "Marketing"), mate("Bloom", "New inquiries"), MANAGER] },
  // Owner, 2026-12-25 ("money desk should be a board not a page", "APPROVED AFTER SALES"): the morning lists of money to
  // win back, posted by Rafael and Sofia (server/money/moneyDeskBoard.ts).
  "money-desk": { label: "Money Desk", team: [mate("Rafael", "Sales lead"), mate("Sofia", "Payment reports"), MANAGER] },
  "renewals": { label: "Renewals", team: [mate("Marcus", "Customer success"), mate("Diego", "Renewal offers"), mate("Zuri", "Win-back ideas"), MANAGER] },
  "payments": { label: "Payments", team: [mate("Elena", "Finance lead"), mate("Arjun", "Accountant"), mate("Sofia", "Payment reports"), MANAGER] },
  "schedule": { label: "Schedule", team: [mate("Grant", "Scheduling lead"), mate("Kai", "Route planning"), mate("Sofia", "Schedule numbers"), MANAGER] },
  // Owner, 2026-12-20: "change outbound sales to human resources - and make it about hiring and payroll and that will be
  // two agents" (same key and address, so the board keeps its history).
  "outbound-sales": { label: "Human resources", team: [mate("Amara", "Hiring"), mate("Diego", "Payroll"), MANAGER] },
  "office": { label: "Quality control", team: [mate("Nia", "Quality lead"), mate("Leela", "Customer complaints"), mate("Desmond", "Team standards"), MANAGER] },
};

/** The AI teammates who answer on a board's chat (none for an unknown channel; Command Chat has Maya, see server/maya). */
export function boardTeammates(channel: string | null | undefined): readonly BoardTeammate[] {
  return (channel && BOARD_TEAM_ROSTER[channel]?.team) || [];
}
