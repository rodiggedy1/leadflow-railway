// Each board's three AI teammates (owner, 2026-12-18: "give me a different team of three bots for each board. you can
// keep maya felix and mabel for same day operations"), shared by the board pages (which add the pictures,
// client/src/baseboard/boardRoom.ts) and the server, where each of them answers on their own board like Maya does in
// Command Chat (owner, 2026-12-19: "give each agent maya's skills as a baseline and us the ability to @ the agents that
// are showing on that board").

export type BoardTeammate = { name: string; role: string };
const mate = (name: string, role: string): BoardTeammate => ({ name, role });

/** Board key (its chat channel) → its name and its three AI teammates, in the owner's order. */
export const BOARD_TEAM_ROSTER: Record<string, { label: string; team: readonly [BoardTeammate, BoardTeammate, BoardTeammate] }> = {
  "announcements": { label: "Announcements", team: [mate("Vivian", "Company updates"), mate("Desmond", "Operations news"), mate("Leela", "Team news")] },
  "same-day-operations": { label: "Same day operations", team: [mate("Maya", "Customer success"), mate("Felix", "Operations"), mate("Mabel", "Invoicing")] },
  "sales": { label: "Sales", team: [mate("Rafael", "Sales lead"), mate("Scarlett", "Marketing"), mate("Bloom", "New inquiries")] },
  "renewals": { label: "Renewals", team: [mate("Marcus", "Customer success"), mate("Diego", "Renewal offers"), mate("Zuri", "Win-back ideas")] },
  "payments": { label: "Payments", team: [mate("Elena", "Finance lead"), mate("Arjun", "Accountant"), mate("Sofia", "Payment reports")] },
  "schedule": { label: "Schedule", team: [mate("Grant", "Scheduling lead"), mate("Kai", "Route planning"), mate("Sofia", "Schedule numbers")] },
  "outbound-sales": { label: "Outbound Sales", team: [mate("Amara", "Outbound lead"), mate("Scarlett", "Campaigns"), mate("Diego", "Call lists")] },
  "office": { label: "Quality control", team: [mate("Nia", "Quality lead"), mate("Leela", "Customer complaints"), mate("Desmond", "Team standards")] },
};

/** The AI teammates who answer on a board's chat (none for an unknown channel; Command Chat has Maya, see server/maya). */
export function boardTeammates(channel: string | null | undefined): readonly BoardTeammate[] {
  return (channel && BOARD_TEAM_ROSTER[channel]?.team) || [];
}
