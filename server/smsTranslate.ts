/**
 * English line under Spanish texts (owner-approved 2026-12-21; moved to Claude 2026-12-21 when the OpenAI account ran out
 * of credits, through the salesperson's proven call). Asks Claude for the English of one incoming text so
 * Command Chat can show it under the Spanish. Nothing is sent to anyone. Each translation is saved (server/savedAiAnswers.ts,
 * owner-approved 2026-12-29), so the same text is only translated once.
 */
import { SMS_TRANSLATE_MAX_CHARS } from "@shared/smsTranslate";
import { runInitialLeadDraftOn } from "./instinct/claudeAgentClient";
import { clearSavedAiAnswersMemory, savedAiAnswer } from "./savedAiAnswers";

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

/** For tests only. */
export function clearSmsTranslateCache() {
  clearSavedAiAnswersMemory();
}

/** The English of a text, or null when it is already English or the AI could not translate it. */
export async function translateSmsToEnglish(text: string): Promise<string | null> {
  const source = text.trim().slice(0, SMS_TRANSLATE_MAX_CHARS);
  if (!source) return null;
  try {
    // Saved for good (owner-approved 2026-12-29): the same text is translated once, also after a restart. "" = already English.
    const english = await savedAiAnswer({ kind: "text_translation", question: `${TRANSLATE_INSTRUCTIONS}\n\n${source}`, ask: async () => {
      // The salesperson's own proven Claude call, unchanged (server/instinct/claudeAgentClient.ts: same model, settings,
      // answer format and error handling), as the board agent lines use it (.claude/skills/ai-implementation rule 2).
      const result = await runInitialLeadDraftOn("messages_api", {
        systemPrompt: TRANSLATE_INSTRUCTIONS,
        userPrompt: source,
        outputSchema: TRANSLATE_SCHEMA as unknown as Record<string, unknown>,
        usageKind: "translation",
      });
      let parsed: { english?: unknown; alreadyEnglish?: unknown } | null = null;
      try { parsed = JSON.parse(result.finalSmsText); } catch { parsed = null; }
      if (!parsed || typeof parsed.english !== "string") throw new Error("SMS_TRANSLATE_UNREADABLE");
      const answer = parsed.english.trim();
      return parsed.alreadyEnglish === true || !answer || answer.toLowerCase() === source.toLowerCase() ? "" : answer;
    } });
    return english || null;
  } catch (error) {
    // Not saved, so a later look can try again.
    console.warn("[smsTranslate] translation failed:", error instanceof Error ? error.message : String(error));
    return null;
  }
}
