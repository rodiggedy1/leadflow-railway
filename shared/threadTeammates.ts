/**
 * Thread teammates (owner-approved 2026-12-23): who is "in" a thread, worked out from the thread's own messages, so no
 * table is needed. An AI teammate is in a thread once it has posted there, been @'d there, or been added with "Add
 * teammate"; "Remove" takes it out until it is @'d or added again. Shared by the board screen and the server.
 */

/** The metadata key on the "Grant joined the thread" / "Grant left the thread" lines. */
export const THREAD_TEAMMATE_KEY = "threadTeammate";

export type ThreadTeammateEvent = { name: string; action: "joined" | "left" };
export type ThreadRowForMembers = { from: string; body: string | null; metadata?: string | null };

export function threadTeammateEvent(metadata: string | null | undefined): ThreadTeammateEvent | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as Record<string, unknown>;
    const event = parsed?.[THREAD_TEAMMATE_KEY] as { name?: unknown; action?: unknown } | undefined;
    if (!event || typeof event.name !== "string" || !event.name.trim()) return null;
    if (event.action !== "joined" && event.action !== "left") return null;
    return { name: event.name.trim(), action: event.action };
  } catch {
    return null;
  }
}

export function threadTeammateLine(name: string, action: "joined" | "left") {
  return action === "joined" ? `${name} joined the thread` : `${name} left the thread`;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when the text @'s this name (whole name, any case). */
export function mentionsName(body: string | null | undefined, name: string) {
  if (!body || !name.trim()) return false;
  return new RegExp(`(^|[^\\w@])@${escapeRegExp(name.trim())}(?![\\w])`, "i").test(body);
}

/** The board's AI teammates who are in the thread now, in the order they came in. */
export function threadMembers(rows: readonly ThreadRowForMembers[], team: readonly string[]): string[] {
  const members: string[] = [];
  const add = (name: string) => { if (!members.includes(name)) members.push(name); };
  const remove = (name: string) => { const index = members.indexOf(name); if (index >= 0) members.splice(index, 1); };
  for (const row of rows) {
    const event = threadTeammateEvent(row.metadata);
    if (event) {
      const name = team.find((member) => member.toLowerCase() === event.name.toLowerCase());
      if (name) { if (event.action === "joined") add(name); else remove(name); }
      continue;
    }
    for (let index = 0; index < team.length; index += 1) {
      const name = team[index];
      if (row.from === name || mentionsName(row.body, name)) add(name);
    }
  }
  return members;
}
