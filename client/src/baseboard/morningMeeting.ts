// Morning meeting (owner, 2026-12-18): the prototype's "Board call" screen, opened from Home's Morning meeting button.
// Like the prototype it is a simulated call: the prototype's own sample lines, nothing recorded, no microphone used,
// no server calls, no outside service, nothing saved. Portraits are the same images Home already uses.

export const MEETING_ROOM = "same-day-operations";

/** The AI employees in the prototype's #same-day-operations board, with the roles the prototype gives them. */
export const MEETING_TEAM: Array<{ key: string; name: string; role: string }> = [
  { key: "maya", name: "Maya", role: "Customer success" },
  { key: "felix", name: "Felix", role: "Operations" },
  { key: "mabel", name: "Mabel", role: "Invoicing" },
];

export type MeetingLine = { who: string; text: string };

const LEAD = MEETING_TEAM[0].name;

/** The prototype's opening lines, word for word. */
export function openingLines(): MeetingLine[] {
  return [
    { who: "You", text: "Hey team, how are things going today?" },
    { who: LEAD, text: "I’ve reviewed the latest activity in this board. We have a few updates ready for your review." },
  ];
}

/** The prototype answers anything typed in "Ask the team…" with this one sample reply. Blank text adds nothing. */
export function askTheTeam(lines: MeetingLine[], typed: string): MeetingLine[] {
  const text = typed.trim();
  if (!text) return lines;
  return [...lines, { who: "You", text }, { who: LEAD, text: "I can bring that into our room discussion for follow-up." }];
}

/** Call clock, m:ss, as in the prototype. */
export function callClock(startedMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "Thursday, December 17, 2026 · #same-day-operations" */
export function meetingLabel(startedMs: number): string {
  const day = new Date(startedMs).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  return `${day} · #${MEETING_ROOM}`;
}

/**
 * The tiles' size so everyone fits on the stage without scrolling, pictures whole (owner, 2026-12-20: "the ui is a bit
 * cut off ... i'm not sure it's showing everybody"): the largest square picture (up to the prototype's 310px) for which
 * all tiles fit in the stage, trying every number of columns. foot = the name row under the picture.
 */
export function fitTiles(count: number, width: number, height: number, gap = 18, foot = 84, largest = 310): number {
  if (count <= 0 || width <= 0 || height <= 0) return largest;
  let best = 0;
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    const side = Math.min((width - gap * (columns - 1)) / columns, (height - gap * (rows - 1)) / rows - foot);
    if (side > best) best = side;
  }
  return Math.max(56, Math.min(largest, Math.floor(best)));
}

// Moving the meeting along (owner, 2026-12-20): no update starts by itself after the first. The AI decides when the
// owner hands the floor over or moves the meeting along, in whatever words ("why are we hardcoding the handover, this
// is ai"): the live voices call move_meeting (server/maya/meeting.ts) and a typed message is decided the same way on the
// server. Its answer is "next", "carry_on" or a teammate's first name.
// "again" (owner-approved 2026-12-21): calling on someone whose update already played doesn't replay it; only asking to
// hear it again does ("again" = the last one, or "again Diego").
export type MeetingCommand = { kind: "next" } | { kind: "resume" } | { kind: "person"; key: string } | { kind: "again"; key: string | null };
/** What a move did: whose turn it is now, and whether their recording is playing (false: it already played, they listen). */
export type MeetingMoved = { key: string; playing: boolean } | null;

export const MEETING_MOVE_TOOL_NAME = "move_meeting";

const firstName = (name: string) => name.trim().toLowerCase().split(/\s+/)[0] ?? "";

/** The AI's move ("next", "carry_on", or a teammate's first name) as a meeting command; null when it names nobody here. */
export function meetingMove(to: unknown, members: ReadonlyArray<{ key: string; name: string }>): MeetingCommand | null {
  if (typeof to !== "string") return null;
  const said = to.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!said) return null;
  if (said === "next") return { kind: "next" };
  if (said === "carry_on") return { kind: "resume" };
  const again = /^again(?:_(.+))?$/.exec(said);
  if (again) {
    if (!again[1]) return { kind: "again", key: null };
    const named = members.find((entry) => firstName(entry.name) === firstName(again[1].replace(/_/g, " ")));
    return named ? { kind: "again", key: named.key } : null;
  }
  const wanted = firstName(to);
  const member = members.find((entry) => firstName(entry.name) === wanted);
  return member ? { kind: "person", key: member.key } : null;
}

/** The move_meeting calls in a live-call "tool-calls" message (both shapes Vapi sends), as meeting commands. */
export function meetingMovesIn(message: unknown, members: ReadonlyArray<{ key: string; name: string }>): MeetingCommand[] {
  const body = (message ?? {}) as { type?: unknown; toolCallList?: unknown; toolCalls?: unknown };
  if (body.type !== "tool-calls") return [];
  const list = Array.isArray(body.toolCallList) ? body.toolCallList : Array.isArray(body.toolCalls) ? body.toolCalls : [];
  return list.flatMap((raw) => {
    const call = (raw ?? {}) as { name?: unknown; parameters?: unknown; arguments?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof call.name === "string" ? call.name : call.function?.name;
    if (name !== MEETING_MOVE_TOOL_NAME) return [];
    let args: unknown = call.parameters ?? call.arguments ?? call.function?.arguments ?? {};
    if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
    const command = meetingMove((args as { to?: unknown } | null)?.to, members);
    return command ? [command] : [];
  });
}

/** The live call's private status lines (owner-approved 2026-12-21): short state, not sentences, so the voice doesn't
 *  read them out as it read "Meeting note: Leela's recorded update is playing now…". */
const STATUS = "Status (private, never said aloud):";

/** Told to the live call when someone's recorded update starts: their follow-up questions go to them. */
export function floorNote(name: string): string {
  return `${STATUS} ${name} has the floor. ${name}'s recorded update: playing.`;
}

// Owner, 2026-12-21: "it asks me a question like 'want me to text the customer' ... then it goes back on standby and
// doesn't hear my answer". When a recording ends, the live call is told, with the question it ended on.
/** Told to the live call when someone's recorded update has played to the end. */
export function finishedNote(name: string, question: string | null): string {
  return question
    ? `${STATUS} ${name} has the floor. ${name}'s recorded update: finished. Its last question: "${question}" Next words: for ${name}, most likely the answer.`
    : `${STATUS} ${name} has the floor. ${name}'s recorded update: finished. Next words: for ${name}.`;
}

/** Told to the live call when someone whose update already played is called on: it isn't played again, they listen. */
export function heardNote(name: string): string {
  return `${STATUS} ${name} has the floor. ${name}'s recorded update: already played, not played again. Next words: for ${name}.`;
}

/** The question a recorded update ended on (its last sentence, when that's a question). */
export function closingQuestion(text: string | null | undefined): string | null {
  const sentences = (text ?? "").trim().match(/[^.!?]+[.!?]+["”’]?/g) ?? [];
  const last = sentences[sentences.length - 1]?.trim() ?? "";
  return last.endsWith("?") ? last : null;
}
