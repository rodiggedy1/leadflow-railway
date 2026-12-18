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
