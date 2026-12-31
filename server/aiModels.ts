/**
 * Model per job (AI cost Phase 3, owner-approved 2026-12-31): reads Settings → AI models (one app_settings row), keeps it
 * for AI_MODEL_CACHE_MS so a busy hour doesn't read it on every call, and never fails: if the row can't be read, every job
 * uses its default (../shared/aiModels). Saving in Settings clears the copy here, so the next call uses the new choice.
 */
import {
  AI_MODEL_IDS, type AiFunctionKey, type AiModelChoice, type AiModelChoices, defaultAiModelChoices, isAiFunctionKey, modelIdOf,
  readAiModelChoices,
} from "../shared/aiModels";

export const AI_MODEL_SETTING = "aiModelRouting";
export const AI_MODEL_CACHE_MS = 30_000;

type Reader = (key: string, fallback: string) => Promise<string>;
let reader: Reader | null = null;
let kept: { at: number; choices: AiModelChoices } | null = null;

/** Tests: read the setting from here instead of the database (null: the database again). */
export function setAiModelReader(read: Reader | null): void {
  reader = read;
  kept = null;
}

export function clearAiModelCache(): void {
  kept = null;
}

export async function aiModelChoices(): Promise<AiModelChoices> {
  if (kept && Date.now() - kept.at < AI_MODEL_CACHE_MS) return kept.choices;
  let choices: AiModelChoices;
  try {
    const read = reader ?? (await import("./settingsRouter")).getSetting;
    choices = readAiModelChoices(await read(AI_MODEL_SETTING, ""));
  } catch {
    choices = defaultAiModelChoices();
  }
  kept = { at: Date.now(), choices };
  return choices;
}

export async function choiceFor(key: AiFunctionKey): Promise<AiModelChoice> {
  return (await aiModelChoices())[key];
}

/** The model id for a job (Sonnet 5.6 on any trouble). */
export async function modelFor(key: AiFunctionKey): Promise<string> {
  try { return modelIdOf(await choiceFor(key)); } catch { return AI_MODEL_IDS.sonnet; }
}

/** Instinct's jobs by their usage label; a label that isn't a job here runs on Sonnet 5.6, as before. */
export async function modelForKind(kind: string | null | undefined): Promise<string> {
  const key = kind ?? "customer_reply";
  return isAiFunctionKey(key) ? modelFor(key) : AI_MODEL_IDS.sonnet;
}
