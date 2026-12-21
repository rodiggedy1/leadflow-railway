/**
 * English line under Spanish texts (owner-approved 2026-12-21; moved to Claude 2026-12-21 when the OpenAI account ran out
 * of credits, through the salesperson's proven call). Asks Claude for the English of one incoming text so
 * Command Chat can show it under the Spanish. Read-only: nothing is saved to the database and nothing is sent to
 * anyone. Answers are kept in memory so the same text is only translated once per server run.
 */
import { SMS_TRANSLATE_MAX_CHARS } from "@shared/smsTranslate";
import { runInitialLeadDraftOn } from "./instinct/claudeAgentClient";

const CACHE_LIMIT = 1000;
const cache = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();

const TRANSLATE_INSTRUCTIONS =
  "You translate text messages sent to a house cleaning company into plain English. " +
  "Put only the English translation in \"english\". Keep names, numbers, times and addresses as written. " +
  "If the message is already in English, set \"alreadyEnglish\" to true and \"english\" to an empty string.";
const TRANSLATE_SCHEMA = {
  type: "object",
  properties: { english: { type: "string" }, alreadyEnglish: { type: "boolean" } },
  required: ["english", "alreadyEnglish"],
  additionalProperties: false,
} as const;

function remember(key: string, value: string | null) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** For tests only. */
export function clearSmsTranslateCache() {
  cache.clear();
  inFlight.clear();
}

/** The English of a text, or null when it is already English or the AI could not translate it. */
export async function translateSmsToEnglish(text: string): Promise<string | null> {
  const source = text.trim().slice(0, SMS_TRANSLATE_MAX_CHARS);
  if (!source) return null;
  if (cache.has(source)) return cache.get(source) ?? null;
  const pending = inFlight.get(source);
  if (pending) return pending;
  const work = (async () => {
    try {
      // The salesperson's own proven Claude call, unchanged (server/instinct/claudeAgentClient.ts: same model, settings,
      // answer format and error handling), as the board agent lines use it (.claude/skills/ai-implementation rule 2).
      const result = await runInitialLeadDraftOn("messages_api", {
        systemPrompt: TRANSLATE_INSTRUCTIONS,
        userPrompt: source,
        outputSchema: TRANSLATE_SCHEMA as unknown as Record<string, unknown>,
      });
      let parsed: { english?: unknown; alreadyEnglish?: unknown } | null = null;
      try { parsed = JSON.parse(result.finalSmsText); } catch { parsed = null; }
      if (!parsed || typeof parsed.english !== "string") throw new Error("SMS_TRANSLATE_UNREADABLE");
      const english = parsed.english.trim();
      const value = parsed.alreadyEnglish === true || !english || english.toLowerCase() === source.toLowerCase() ? null : english;
      remember(source, value);
      return value;
    } catch (error) {
      // Not cached, so a later look can try again.
      console.warn("[smsTranslate] translation failed:", error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      inFlight.delete(source);
    }
  })();
  inFlight.set(source, work);
  return work;
}
