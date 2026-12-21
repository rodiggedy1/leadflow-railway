/**
 * English line under Spanish texts (owner-approved 2026-12-21). Asks the AI for the English of one incoming text so
 * Command Chat can show it under the Spanish. Read-only: nothing is saved to the database and nothing is sent to
 * anyone. Answers are kept in memory so the same text is only translated once per server run.
 */
import { invokeLLM } from "./_core/llm";
import { SMS_TRANSLATE_MAX_CHARS } from "@shared/smsTranslate";

const CACHE_LIMIT = 1000;
const cache = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();

const ALREADY_ENGLISH = "ALREADY_ENGLISH";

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
      const response = await invokeLLM({
        messages: [
          {
            role: "system",
            content:
              "You translate text messages sent to a house cleaning company into plain English. " +
              "Reply with only the English translation, nothing else. Keep names, numbers, times and addresses as written. " +
              `If the message is already in English, reply with exactly ${ALREADY_ENGLISH}.`,
          },
          { role: "user", content: source },
        ],
      });
      const raw = (response as any)?.choices?.[0]?.message?.content;
      const english = typeof raw === "string" ? raw.trim() : "";
      const value = !english || english === ALREADY_ENGLISH || english.toLowerCase() === source.toLowerCase() ? null : english;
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
