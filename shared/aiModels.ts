/**
 * Which AI model does each job (AI cost Phase 3, owner-approved 2026-12-31): one choice per job, set in Settings → AI models
 * and saved in the app_settings row AI_MODEL_SETTING (no schema change). A job with no saved choice uses its default here.
 * Switching back is choosing Sonnet 5.6 again: it takes effect from the next AI call, without a redeploy.
 *
 * Prices (per million tokens, checked on Anthropic's pricing page 2026-12-31): see AI_MODEL_PRICES.
 */

/** haiku_works (owner-approved 2027-01-01, "Haiku works, Sonnet handles complexity"): Haiku does the routine work from start to
 * finish with every tool; it hands the work to Sonnet 5.6 when it is ambiguous, conflicting, complicated or sensitive, or when
 * Haiku can't finish. Sonnet then carries on from where Haiku got to (nothing done is done again). */
export type AiModelChoice = "sonnet" | "haiku" | "opus" | "haiku_check" | "haiku_works";

export const AI_MODEL_IDS = {
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
  opus: "claude-opus-5-6",
} as const;

/** The model that does the work, and the one that takes over when a cheaper model can't finish (always Sonnet 5.6). */
export const ESCALATION_MODEL = AI_MODEL_IDS.sonnet;

/** Per million tokens. Haiku 5.5 costs more when one request's prompt is over 100K tokens (counting cached tokens);
 * Sonnet 5.6 and Opus 5.6 have no long-prompt price (the full 1M context is the standard price). */
export const AI_MODEL_PRICES = {
  sonnet: { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  haiku: { input: 0.1, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5 },
  haikuLongPrompt: { input: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05, output: 2.5 },
  opus: { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
} as const;
export const HAIKU_LONG_PROMPT_TOKENS = 100_000;

export const AI_MODEL_CHOICE_LABELS: Record<AiModelChoice, string> = {
  sonnet: "Sonnet 5.6",
  haiku: "Haiku 5.5",
  opus: "Opus 5.6",
  haiku_check: "Haiku checks, Sonnet acts",
  haiku_works: "Haiku works, Sonnet for hard cases",
};

export type AiFunctionGroup = "texts" | "teammates" | "background";

export type AiFunction = {
  readonly key: string;
  readonly group: AiFunctionGroup;
  readonly label: string;
  readonly detail: string;
  readonly defaultChoice: AiModelChoice;
  readonly choices: readonly AiModelChoice[];
};

const MODELS: readonly AiModelChoice[] = ["sonnet", "haiku", "opus"];
/** The three teammate jobs that can run "Haiku works, Sonnet for hard cases" (owner-approved 2027-01-01). */
const WORKS: readonly AiModelChoice[] = ["haiku_works", ...MODELS];
const WORKS_DETAIL = " With \"Haiku works, Sonnet for hard cases\", Haiku does routine work from start to finish with every tool and rule; Sonnet 5.6 takes over where it is ambiguous, conflicting, complicated or sensitive, or where Haiku can't finish, and carries on from where Haiku got to.";

/** Every AI job the app runs, with its usage label (ai_usage.kind for Instinct jobs). Sonnet 5.6 stays the default for
 * everything that decides, acts or writes to customers and staff. */
export const AI_FUNCTIONS = [
  { key: "customer_reply", group: "texts", label: "Replies to customer texts", detail: "Instinct: reads the conversation, answers, books, reschedules and makes cards.", defaultChoice: "sonnet", choices: MODELS },
  { key: "first_reply", group: "texts", label: "First reply to a new lead", detail: "Instinct's first text to a new lead.", defaultChoice: "sonnet", choices: MODELS },
  { key: "email_reply", group: "texts", label: "Customer emails", detail: "Reads customer emails and makes their cards and booking changes.", defaultChoice: "sonnet", choices: MODELS },
  { key: "call_summary", group: "texts", label: "Calls", detail: "Reads customer and staff calls and makes their cards and booking changes.", defaultChoice: "sonnet", choices: MODELS },
  { key: "cleaner_notice", group: "texts", label: "Cleaner texts", detail: "Running late, off today, start times: changes the schedule.", defaultChoice: "sonnet", choices: MODELS },
  { key: "follow_up", group: "texts", label: "Lead follow-up texts", detail: "Writes follow-up texts to leads who went quiet.", defaultChoice: "sonnet", choices: MODELS },
  { key: "emergency", group: "texts", label: "Emergency cover texts", detail: "Texts to the team and customers when a cleaning needs cover.", defaultChoice: "sonnet", choices: MODELS },
  { key: "money_desk", group: "texts", label: "Money Desk texts", detail: "Writes the Money Desk's texts to customers.", defaultChoice: "sonnet", choices: MODELS },
  { key: "staff_draft", group: "texts", label: "Staff reply drafts", detail: "Drafts a reply for staff to send.", defaultChoice: "sonnet", choices: MODELS },
  { key: "board_answer", group: "teammates", label: "Answers in board chat", detail: `Maya and the board teammates when someone tags them, and approved plans.${WORKS_DETAIL}`, defaultChoice: "haiku_works", choices: WORKS },
  { key: "card_work", group: "teammates", label: "Working a new card", detail: `A teammate picks up a new card or a hand-off and does the work.${WORKS_DETAIL}`, defaultChoice: "haiku_works", choices: WORKS },
  { key: "card_recheck", group: "teammates", label: "Coming back to a card", detail: `A teammate looks at an open card again (a reminder, a customer answer, news). With \"Haiku checks, Sonnet acts\", Haiku reads the card and may only conclude nothing new happened; the moment anything needs doing, deciding or writing, Sonnet takes the card over from the start.${WORKS_DETAIL}`, defaultChoice: "haiku_works", choices: ["haiku_works", "haiku_check", "sonnet", "opus"] },
  { key: "morning", group: "teammates", label: "Morning check and meeting", detail: "The 7 AM check, the meeting opening and reading typed meeting messages.", defaultChoice: "sonnet", choices: MODELS },
  { key: "translation", group: "background", label: "English under Spanish texts", detail: "Translates a Spanish text into English for staff.", defaultChoice: "haiku", choices: MODELS },
  { key: "card_introduction", group: "background", label: "Card opening lines", detail: "The short first-person line on a new board card.", defaultChoice: "haiku", choices: MODELS },
  { key: "complaint_check", group: "background", label: "Complaint check", detail: "Labels whether a text is a quality complaint (team leaderboard).", defaultChoice: "haiku", choices: MODELS },
  { key: "confirmation_reply", group: "background", label: "Confirmation replies", detail: "Reads YES / NO answers to confirmation texts.", defaultChoice: "haiku", choices: MODELS },
  { key: "board_sorting", group: "background", label: "Sorting cards onto boards", detail: "Picks which board a new card belongs on.", defaultChoice: "haiku", choices: MODELS },
  { key: "weekly_review", group: "background", label: "Weekly communication review", detail: "The weekly review of customer conversations.", defaultChoice: "sonnet", choices: MODELS },
] as const satisfies readonly AiFunction[];

export type AiFunctionKey = (typeof AI_FUNCTIONS)[number]["key"];
export type AiModelChoices = Record<AiFunctionKey, AiModelChoice>;

export function isAiFunctionKey(key: unknown): key is AiFunctionKey {
  return typeof key === "string" && AI_FUNCTIONS.some((fn) => fn.key === key);
}

export function aiFunction(key: AiFunctionKey): AiFunction {
  return AI_FUNCTIONS.find((fn) => fn.key === key)!;
}

export function defaultAiModelChoices(): AiModelChoices {
  return Object.fromEntries(AI_FUNCTIONS.map((fn) => [fn.key, fn.defaultChoice])) as AiModelChoices;
}

/** The saved row read leniently: anything missing, unknown or not allowed for that job is its default. */
export function readAiModelChoices(saved: string | null | undefined): AiModelChoices {
  const choices = defaultAiModelChoices();
  let parsed: unknown = null;
  try { parsed = saved ? JSON.parse(saved) : null; } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return choices;
  for (const fn of AI_FUNCTIONS) {
    const value = (parsed as Record<string, unknown>)[fn.key];
    if (typeof value === "string" && (fn.choices as readonly string[]).includes(value)) choices[fn.key] = value as AiModelChoice;
  }
  return choices;
}

/** The model a choice runs on. "Haiku checks, Sonnet acts" runs its check on Haiku; "Haiku works" starts on Haiku. */
export function modelIdOf(choice: AiModelChoice): string {
  return choice === "haiku_check" || choice === "haiku_works" ? AI_MODEL_IDS.haiku : AI_MODEL_IDS[choice];
}
