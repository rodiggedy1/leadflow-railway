/**
 * Team requests in booking notes, for the schedule's smart cards (owner, 2026-12-11): "when the notes request a certain
 * team". Pure and rule-based: a request is reported only when it is clear (one team asked for, or one team to avoid).
 * Anything unclear returns null, so a card is never tagged on a guess. Reads text only; nothing is changed.
 */
/** "preferred": the booking's saved preferred team (owner-approved 2026-12-25), which comes before anything in the notes. */
export type TeamRequestSource = "appointment" | "office" | "general" | "booking" | "preferred";
export type TeamRequest = { kind: "want" | "avoid"; teamId: number; teamName: string; quote: string; source: TeamRequestSource };
type Team = { id: number; name: string };

const STOP = new Set(["team", "the", "and", "crew", "maids", "cleaning", "fictional", "sample", "new", "old", "vip", "flex", "am", "pm"]);
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "Team Solange" → ["solange"]; "Team Ana & Bea" → ["ana", "bea"]; text in brackets is ignored. */
export function teamAliases(name: string): string[] {
  const core = name.replace(/\([^)]*\)/g, " ").replace(/^\s*team\s+/i, " ").toLowerCase();
  return Array.from(new Set(core.split(/[^a-zÀ-ɏ'-]+/).map(word => word.replace(/'s$/, "")).filter(word => word.length >= 3 && !STOP.has(word))));
}

// Asking for a team (anywhere in the sentence when the word "team" is used with the name).
const WANT = /\b(request(?:ed|s|ing)?|prefer(?:s|red|ence)?|only|send|same team|want(?:s|ed)?|would like|like to have|ask(?:ed|s|ing)? for|keep|love[sd]?|favou?rite|assign|book(?:ed)? with)\b/i;
// "please" counts only right next to the name ("Team Rosa please", "please Team Rosa").
const PLEASE_NEAR = (before: string, after: string) => /\bplease[\s,]*$/i.test(before) || /^[\s,]*please\b/i.test(after);
// Asking NOT to have a team: an avoiding word just before the name ("don't send Team Rosa", "not Team Ana").
const AVOID_BEFORE = /\b(?:do\s*n[o'’]?t|dont|never|avoid|no longer|not|no|anyone but|anybody but|other than|instead of|rather than|without|except)\s+(?:(?:send|use|want|have|book|assign|schedule|with|the|again|please|more|any)\s+){0,3}$/i;
// Whole-sentence complaints about a named team ("we were not happy with Team X").
const AVOID_SENTENCE = /\b(not happy|unhappy|complain(?:ed|t)?|don'?t want|do not want|never again|not again|bad experience)\b/i;
// A bare first name counts only right after an asking word (so "Grace will be home" is not a request for Team Grace).
const BARE_CUE = /\b(?:request(?:ed)?|prefer(?:s|red)?|send|want(?:s)?|ask(?:ed)? for|only|keep|assign|love[sd]?)\s+(?:\w+\s+){0,2}$/i;

type Mention = { team: Team; kind: "want" | "avoid" };
function mentionsIn(sentence: string, teams: Team[]): Mention[] {
  const found: Mention[] = [];
  for (const team of teams) {
    for (const alias of teamAliases(team.name)) {
      const a = escape(alias);
      // Anchored by the word "team" (or crew/girls/ladies/cleaners): "Team Rosa", "team: Rosa", "Rosa's team".
      const anchored = new RegExp(`\\bteam\\s*:?\\s+${a}\\b|\\b${a}(?:'s|’s|s)?\\s+(?:team|crew|girls|ladies|cleaners)\\b`, "ig");
      const bare = new RegExp(`\\b${a}\\b`, "ig");
      let match: RegExpExecArray | null;
      let hit: Mention | null = null;
      while (!hit && (match = anchored.exec(sentence))) {
        const before = sentence.slice(0, match.index);
        const after = sentence.slice(match.index + match[0].length);
        if (AVOID_BEFORE.test(before) || AVOID_SENTENCE.test(sentence)) hit = { team, kind: "avoid" };
        else if (WANT.test(sentence) || PLEASE_NEAR(before, after)) hit = { team, kind: "want" };
      }
      while (!hit && (match = bare.exec(sentence))) {
        if (!/^[A-ZÀ-Þ]/.test(match[0])) continue;            // a first name is written with a capital
        const before = sentence.slice(0, match.index);
        if (/\b(?:do\s*n[o'’]?t|dont|never|avoid|not|no)\s+(?:send\s+|want\s+|have\s+)?$/i.test(before) || /\b(?:anyone|anybody) but\s+$/i.test(before)) hit = { team, kind: "avoid" };
        else if (BARE_CUE.test(before)) hit = { team, kind: "want" };
      }
      if (hit) { found.push(hit); break; }
    }
  }
  return found;
}

const sentencesOf = (text: string) => text.split(/[.!?;\n\r•|]+|\s[—–-]\s/).map(part => part.trim()).filter(Boolean);
const clip = (text: string) => text.length > 160 ? `${text.slice(0, 157)}…` : text;

/** The first clear team request, looking at the sources in the order given (most specific first). */
export function findTeamRequest(sources: Array<{ source: TeamRequestSource; text: string | null | undefined }>, teams: Team[]): TeamRequest | null {
  const usable = teams.filter(team => teamAliases(team.name).length > 0);
  for (const { source, text } of sources) {
    if (!text?.trim()) continue;
    const wants = new Map<number, { team: Team; quote: string }>();
    const avoids = new Map<number, { team: Team; quote: string }>();
    for (const sentence of sentencesOf(text)) {
      for (const mention of mentionsIn(sentence, usable)) (mention.kind === "want" ? wants : avoids).set(mention.team.id, { team: mention.team, quote: sentence });
    }
    for (const id of Array.from(avoids.keys())) wants.delete(id);       // "not Rosa" beats "Rosa" in the same note
    if (wants.size > 1) continue;                                      // asks for two different teams: unclear
    if (wants.size === 1) { const [{ team, quote }] = Array.from(wants.values()); return { kind: "want", teamId: team.id, teamName: team.name, quote: clip(quote), source }; }
    if (avoids.size === 1) { const [{ team, quote }] = Array.from(avoids.values()); return { kind: "avoid", teamId: team.id, teamName: team.name, quote: clip(quote), source }; }
  }
  return null;
}
