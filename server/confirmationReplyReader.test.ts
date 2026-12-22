// Owner-approved 2026-12-22 ("Switch it to Claude"): Claude reads replies to confirmation texts.
// The AI is a scripted test double: nothing leaves this machine. Invented replies.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  CONFIRMATION_REPLY_INSTRUCTIONS, CONFIRMATION_REPLY_MODEL, CONFIRMATION_REPLY_SCHEMA, readConfirmationReply, readConfirmationReplyAnswer,
} from "./confirmationReplyReader";

const answering = (answer: unknown) => {
  const create = vi.fn(async (_params: Record<string, unknown>) => ({ content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }] }));
  return { create };
};

describe("Claude reads confirmation replies", () => {
  it("has a 'wants to move it' answer and says a question asking to move it is a reschedule", () => {
    expect(CONFIRMATION_REPLY_SCHEMA.properties.intent.enum).toEqual(["confirmed", "cancellation", "reschedule", "unclear"]);
    expect(CONFIRMATION_REPLY_INSTRUCTIONS).toContain("postpone");
    expect(CONFIRMATION_REPLY_INSTRUCTIONS).toContain("A question asking to move it is still reschedule");
    expect(CONFIRMATION_REPLY_MODEL).toMatch(/^claude-/);
  });

  it("sends the reply, earlier replies and the cleaning date to Claude and uses its answer", async () => {
    const client = answering({ intent: "reschedule", flexibility: "unknown", notes: null });
    const reading = await readConfirmationReply({ reply: "Can I postpone", earlierReplies: ["Yes"], cleaningDate: "2026-12-23" }, client);
    expect(reading).toEqual({ intent: "reschedule", flexibility: null, notes: null });
    const params = client.create.mock.calls[0][0] as any;
    expect(params.model).toBe(CONFIRMATION_REPLY_MODEL);
    expect(params.output_config.format.type).toBe("json_schema");
    expect(params.messages[0].content).toContain("Their reply now: Can I postpone");
    expect(params.messages[0].content).toContain("- Yes");
    expect(params.messages[0].content).toContain("Their cleaning: 2026-12-23");
  });

  it("keeps flexibility and notes", async () => {
    const reading = await readConfirmationReply({ reply: "Yes! Anytime works, gate code 4411", earlierReplies: [], cleaningDate: null },
      answering({ intent: "confirmed", flexibility: "anytime", notes: "Gate code 4411" }));
    expect(reading).toEqual({ intent: "confirmed", flexibility: "anytime", notes: "Gate code 4411" });
  });

  it("returns nothing (old fixed phrases decide) when Claude can't be asked, fails or answers badly", async () => {
    expect(await readConfirmationReply({ reply: "Yes", earlierReplies: [], cleaningDate: null }, null)).toBeNull();
    const failing = { create: vi.fn(async () => { throw new Error("overloaded (test)"); }) };
    expect(await readConfirmationReply({ reply: "Yes", earlierReplies: [], cleaningDate: null }, failing)).toBeNull();
    expect(await readConfirmationReply({ reply: "Yes", earlierReplies: [], cleaningDate: null }, answering("not json"))).toBeNull();
    expect(await readConfirmationReply({ reply: "Yes", earlierReplies: [], cleaningDate: null }, answering({ intent: "maybe" }))).toBeNull();
    expect(readConfirmationReplyAnswer(null)).toBeNull();
  });

  it("the confirmation checker asks Claude, lets its answer decide, and posts a Reschedule Request card", () => {
    const source = readFileSync("server/webhooks.ts", "utf8");
    const start = source.indexOf("type SmsIntent = 'confirmed' | 'cancellation' | 'reschedule' | 'unclear';");
    expect(start).toBeGreaterThan(0);
    const handler = source.slice(start, source.indexOf("[ConfirmSMS] Done", start));
    expect(handler).toContain("await readConfirmationReply({ reply: inboundText, earlierReplies, cleaningDate: row.jobDate ?? null })");
    expect(handler).toContain("intent = reading.intent;");
    expect(handler).not.toContain("invokeLLM");
    expect(handler).toContain("reschedule:   { aiOutcome: 'reschedule',   aiOutcomeLabel: 'Reschedule Request ⚠️' }");
    expect(handler).toContain("intent === 'reschedule' ? 'Reschedule Request'");
    expect(handler).toContain("if (intent === 'cancellation' || intent === 'reschedule' || (intent === 'unclear' && !alreadyConfirmed))");
    // The fixed phrases stay as the fallback, before Claude is asked.
    expect(handler.indexOf("AFFIRM_RE.test(lowerText)")).toBeLessThan(handler.indexOf("readConfirmationReply("));
  });

  it("the board card reads a Reschedule Request and shows 'Wants to reschedule'", () => {
    const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
    expect(page).toContain('metadata.intent === "reschedule" ? "reschedule"');
    expect(page).toContain("Cancellation Request|Reschedule Request|Unclear SMS Reply");
    expect(page).toContain('alert.intent === "reschedule" ? "Wants to reschedule" : "Needs clarification"');
  });
});
