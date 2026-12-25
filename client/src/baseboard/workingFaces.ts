// Board header photos while an agent works (owner-approved 2026-12-23, from the "agents talking" demo): the photo hops once
// when they start, gets an outline in their colour, and a small label above says what they're doing ("Texting Dana").
// Display only: it reads the same typing signal as the "Grant is checking the schedule…" line.

/** The demo's colour for each agent; anyone else gets the board green. */
const AGENT_COLORS: Readonly<Record<string, string>> = {
  Maya: "#c2557a", Grant: "#3d6fb5", Felix: "#d98a2b", Elena: "#3f7a57", Marcus: "#7a5cc2",
};

const first = (name: string) => name.trim().split(/\s+/)[0] ?? "";

export function agentColor(name: string): string {
  return AGENT_COLORS[first(name)] ?? "#315a49";
}

/** What the agent in this header photo is doing right now ("Texting Dana"), or null when they aren't working on this board. */
export function workingLabel(name: string, agents: readonly string[], doing: Readonly<Record<string, string>> = {}): string | null {
  const who = first(name);
  if (!who) return null;
  const working = agents.find((agent) => first(agent) === who);
  if (!working) return null;
  const said = (doing[working] ?? doing[name] ?? "").trim();
  return said ? said.charAt(0).toUpperCase() + said.slice(1) : "Working on it";
}
