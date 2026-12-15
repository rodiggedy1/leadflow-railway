/**
 * The salesperson's reply as separate text messages (owner-approved 2026-12-15): like a person texting, it may send a
 * quick answer and then a separate thought. It marks each break with a line containing only "---"; LeadFlow sends the
 * texts one after another (./moreTexts). At most MAX_TEXTS; anything beyond goes into the last one. A reply with no break
 * is one text, exactly as before. Pure functions only.
 */
export const MAX_TEXTS = 3;
/** One text longer than this is asked to be shorter (one rewrite; still sent if it stays long). */
export const LONG_TEXT_CHARS = 320;
const BREAK = /^[ \t]*-{3,}[ \t]*$/m;

/** The reply's texts, in order (never empty for a non-empty reply). */
export function splitTexts(reply: string, max = MAX_TEXTS): string[] {
  const parts = reply.split(new RegExp(BREAK.source, "gm")).map(part => part.replace(/\n{3,}/g, "\n\n").trim()).filter(Boolean);
  if (!parts.length) return reply.trim() ? [reply.trim()] : [];
  if (parts.length <= max) return parts;
  return [...parts.slice(0, max - 1), parts.slice(max - 1).join("\n\n")];
}

/** Soft problems with the shape of the reply: too many texts, or a text too long for a text message. */
export function textShapeProblems(reply: string): string[] {
  const raw = reply.split(new RegExp(BREAK.source, "gm")).map(part => part.trim()).filter(Boolean);
  const problems: string[] = [];
  if (raw.length > MAX_TEXTS) problems.push(`It is ${raw.length} separate texts; use at most ${MAX_TEXTS}, and only when it reads more naturally.`);
  const long = raw.filter(part => part.length > LONG_TEXT_CHARS);
  if (long.length) problems.push(`It is too long for a text message (${long.map(part => part.length).join(", ")} characters). Keep it short and natural: say what matters most right now and leave the rest for later in the conversation.`);
  return problems;
}
