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

// Moving the meeting along (owner, 2026-12-20): no update starts by itself after the first; the owner says (or types)
// "who's next", "carry on", or calls someone up by name. Only short hand-off phrases count, so a question to someone
// ("Diego, how many pay changes?") still goes to them, and a recorded update's own intro ("Hi, Diego here…") never matches.
export type MeetingCommand = { kind: "next" } | { kind: "resume" } | { kind: "person"; key: string };

const FILLER = /^(?:(?:ok(?:ay)?|alright|all right|great|thanks|thank you|cool|perfect|good|nice|got it|so|and|now|sorry|um|uh)\s+)+/;
const NEXT = /^(?:who(?:'s| is|s) (?:next|up(?: next)?)(?: please)?|next(?: (?:one|person|up|update|please))?|(?:let's |lets )?move on|moving on|on to the next(?: one| person)?)$/;
const RESUME = /^(?:carry on|continue|please continue|go on|keep going|resume|go ahead)(?: please)?$/;
const CALL_PREFIX = "(?:let's hear from|lets hear from|over to|go ahead|you're up|youre up|your turn|what about|how about)";
const CALL_SUFFIX = "(?:go ahead|you're up|youre up|you're next|youre next|your turn|over to you|please|go)";

export function meetingCommand(text: string, members: ReadonlyArray<{ key: string; name: string }>): MeetingCommand | null {
  const said = text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim().replace(FILLER, "").trim();
  if (!said || said.split(" ").length > 7) return null;
  if (NEXT.test(said)) return { kind: "next" };
  if (RESUME.test(said)) return { kind: "resume" };
  for (const member of members) {
    const first = member.name.toLowerCase().split(/\s+/)[0]?.replace(/[^a-z0-9']/g, "");
    if (!first) continue;
    if (new RegExp(`^(?:${CALL_PREFIX} )?${first}(?: ${CALL_SUFFIX})?$`).test(said)) return { kind: "person", key: member.key };
  }
  return null;
}
