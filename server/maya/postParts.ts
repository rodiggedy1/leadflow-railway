/**
 * An AI teammate's board post in parts (owner-approved 2026-12-27, "make sure all agents and all cards in threads have good
 * design"): a one-line headline, the booking facts, and each thing a person has to do or decide. The teammate writes
 *   Facts: When: Mon 12/28, 1 PM | Service: Standard, monthly | Address: 412 Maple St
 *   Needs you: Price is $289, you set $200 | Why, in a sentence or two. [Open booking 1234]
 *   Needs you: No team yet | Want me to put Rosa Lima on it? [Assign Rosa Lima] [Pick another team]
 * and the board draws a facts grid and a "Needs you" box with buttons. The message keeps its words as written (the
 * teammates read their own posts back); these parts are only how the board shows it. Display only: nothing here decides
 * anything. A post with neither line has no parts and shows as before.
 */

export type PostFact = { label: string; value: string };
export type PostNeed = { title: string; detail: string | null; answers: string[]; bookingId: number | null };
export type PostParts = { headline: string; rest: string; facts: PostFact[]; needs: PostNeed[] };

const FACTS_LINE = /^\s*\**\s*Facts\s*:\**\s*(.*)$/i;
const NEEDS_LINE = /^\s*\**\s*Needs you\s*:\**\s*(.*)$/i;
const BUTTON = /\[([^\[\]\n]{1,60})\]/g;
const OPEN_BOOKING = /^open booking\s*#?\s*(\d{1,12})$/i;
const MAX_FACTS = 8;
const MAX_NEEDS = 5;
const MAX_ANSWERS = 3;

const clean = (value: string) => value.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();

function readFacts(line: string): PostFact[] {
  const facts: PostFact[] = [];
  for (const part of line.split("|")) {
    const at = part.indexOf(":");
    if (at <= 0) continue;
    const label = clean(part.slice(0, at));
    const value = clean(part.slice(at + 1));
    if (label && value && label.length <= 30) facts.push({ label, value });
  }
  return facts.slice(0, MAX_FACTS);
}

function readNeed(line: string): PostNeed | null {
  const answers: string[] = [];
  let bookingId: number | null = null;
  const words = line.replace(BUTTON, (_match, label: string) => {
    const text = clean(label);
    const booking = OPEN_BOOKING.exec(text);
    if (booking) bookingId = Number(booking[1]);
    else if (text && answers.length < MAX_ANSWERS && !answers.includes(text)) answers.push(text);
    return " ";
  });
  const at = words.indexOf("|");
  const title = clean(at >= 0 ? words.slice(0, at) : words);
  const detail = at >= 0 ? clean(words.slice(at + 1).replace(/\|/g, " ")) : "";
  if (!title) return null;
  return { title, detail: detail || null, answers, bookingId: bookingId && bookingId > 0 ? bookingId : null };
}

/** The parts of a post, or null when it has no Facts or Needs you line (it then shows as written). */
export function readPostParts(text: string | null | undefined): PostParts | null {
  if (!text) return null;
  const facts: PostFact[] = [];
  const needs: PostNeed[] = [];
  const other: string[] = [];
  for (const line of text.split("\n")) {
    const fact = FACTS_LINE.exec(line);
    if (fact) { facts.push(...readFacts(fact[1]!)); continue; }
    const need = NEEDS_LINE.exec(line);
    if (need) { const item = readNeed(need[1]!); if (item && needs.length < MAX_NEEDS) needs.push(item); continue; }
    other.push(line);
  }
  if (!facts.length && !needs.length) return null;
  const prose = other.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const split = prose.search(/\n\s*\n/);
  const headline = (split < 0 ? prose : prose.slice(0, split)).trim();
  const rest = split < 0 ? "" : prose.slice(split).trim();
  return { headline, rest, facts: facts.slice(0, MAX_FACTS), needs };
}
