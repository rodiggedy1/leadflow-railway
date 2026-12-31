/**
 * Reads a customer's text reply to a cleaning confirmation text (owner-approved 2026-12-22: "Switch it to Claude").
 * "Can I postpone" showed as "Needs clarification": the old reader (Manus's AI service) had only confirmed / cancel /
 * unclear and was told to say unclear when in doubt. Claude now decides, with a "reschedule" answer. If the Claude call
 * fails, server/webhooks.ts falls back to its old fixed phrases, so a reply is never lost.
 * Reads only: it sends nothing and changes no booking.
 */
import Anthropic from "@anthropic-ai/sdk";
import { recordDirectAiCall } from "./aiUsageDirect";

export const CONFIRMATION_REPLY_MODEL = "claude-haiku-5-5";

export type ConfirmationReplyIntent = "confirmed" | "cancellation" | "reschedule" | "unclear";
export type ConfirmationReplyFlexibility = "exact" | "two_hour" | "anytime" | null;
export type ConfirmationReplyReading = { intent: ConfirmationReplyIntent; flexibility: ConfirmationReplyFlexibility; notes: string | null };

export const CONFIRMATION_REPLY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "flexibility", "notes"],
  properties: {
    intent: { type: "string", enum: ["confirmed", "cancellation", "reschedule", "unclear"] },
    flexibility: { type: "string", enum: ["exact", "two_hour", "anytime", "unknown"] },
    notes: { type: ["string", "null"] },
  },
} as const;

export const CONFIRMATION_REPLY_INSTRUCTIONS = [
  "Maids in Black, a home cleaning company, texted a customer to confirm their upcoming cleaning. You read the customer's reply and say what they want.",
  "intent:",
  "- confirmed: they are keeping the cleaning (yes, ok, see you then, a thumbs up, or details for the visit with no request to change it).",
  "- reschedule: they want to move it to another day or time, or ask whether they can: postpone, push it back, move it, another day, a different time, \"can I postpone?\". A question asking to move it is still reschedule. A reply that starts with yes or ok but asks to move it is reschedule.",
  "- cancellation: they want to cancel or skip this cleaning, or say they won't be there or don't need it, without asking for a new time.",
  "- unclear: only when you truly cannot tell which of these they mean (for example a question about something else, or a reply that could go either way).",
  "Read the whole reply and any earlier replies the way a person in the office would.",
  "flexibility: exact, two_hour or anytime when they say how flexible their arrival time is; otherwise unknown.",
  "notes: anything useful for the visit (access, parking, pets, special requests) in a short plain sentence, or null.",
].join("\n");

export type ConfirmationReplyClient = { create(params: Record<string, unknown>): Promise<{ content: Array<{ type: string; text?: string }> }> };

function defaultClient(): ConfirmationReplyClient | null {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const sdk = new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 1, timeout: 20_000 });
  return { create: (params) => sdk.messages.create(params as any) as any };
}

/** Claude's answer, checked; null when it is missing or not one of the allowed answers. */
export function readConfirmationReplyAnswer(value: unknown): ConfirmationReplyReading | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const intents: readonly string[] = ["confirmed", "cancellation", "reschedule", "unclear"];
  if (typeof record.intent !== "string" || !intents.includes(record.intent)) return null;
  const flexibility = record.flexibility === "exact" || record.flexibility === "two_hour" || record.flexibility === "anytime" ? record.flexibility : null;
  const notes = typeof record.notes === "string" && record.notes.trim() ? record.notes.trim().slice(0, 1000) : null;
  return { intent: record.intent as ConfirmationReplyIntent, flexibility, notes };
}

/**
 * Claude's reading of the reply, or null when Claude could not be asked or answered badly (the caller then uses its
 * old fixed phrases). Throws nothing.
 */
export async function readConfirmationReply(
  input: { reply: string; earlierReplies: readonly string[]; cleaningDate: string | null },
  client: ConfirmationReplyClient | null = defaultClient(),
): Promise<ConfirmationReplyReading | null> {
  if (!client) return null;
  const lines = [
    input.cleaningDate ? `Their cleaning: ${input.cleaningDate}` : null,
    input.earlierReplies.length ? `Their earlier replies to this confirmation (oldest first):\n${input.earlierReplies.map((text) => `- ${text.slice(0, 500)}`).join("\n")}` : null,
    `Their reply now: ${input.reply.slice(0, 1500)}`,
  ].filter(Boolean).join("\n\n");
  const startedMs = Date.now();
  try {
    // AI cost Phase 3: the model chosen in Settings → AI models (Haiku 5.5 unless changed).
    const model = await (await import("./aiModels")).modelFor("confirmation_reply").catch(() => CONFIRMATION_REPLY_MODEL);
    const message = await client.create({
      model,
      max_tokens: 300,
      system: CONFIRMATION_REPLY_INSTRUCTIONS,
      output_config: { format: { type: "json_schema", schema: CONFIRMATION_REPLY_SCHEMA as unknown as Record<string, unknown> } },
      messages: [{ role: "user", content: lines }],
    });
    recordDirectAiCall({ kind: "confirmation_reply", model, message, startedMs, systemChars: CONFIRMATION_REPLY_INSTRUCTIONS.length, messageChars: lines.length });
    const text = message.content.find((part) => part.type === "text")?.text ?? "";
    return readConfirmationReplyAnswer(JSON.parse(text));
  } catch (error) {
    console.error("[ConfirmSMS] Claude could not read the reply:", error instanceof Error ? error.message : String(error));
    return null;
  }
}
