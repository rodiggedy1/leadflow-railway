/**
 * AI cost recording for the AI calls made directly (owner-approved 2026-12-29, "separate AI usage labels"): reading a
 * confirmation reply and sorting a conversation to its board. Counts, sizes and the label only, never any text. Runs in the
 * background and never changes, delays or fails the call it measures. Rollback: revert the commit.
 */
export function recordDirectAiCall(input: { kind: string; model: string; message: unknown; startedMs: number; systemChars: number; messageChars: number }): void {
  const usage = (input.message as { usage?: Parameters<typeof import("./aiUsage").tokensOf>[0] } | null)?.usage;
  if (!usage) return;
  const durationMs = Date.now() - input.startedMs;
  const stopReason = (input.message as { stop_reason?: string | null }).stop_reason ?? null;
  // Loaded when first used: aiUsage reaches into the texting AI's files, which these small readers do not otherwise need.
  void import("./aiUsage").then(({ recordAiUsage, textingAiSteps, tokensOf }) => {
    const counts = tokensOf(usage);
    recordAiUsage({ source: "instinct_text", kind: input.kind, model: input.model, ok: true, aiCalls: 1, ...counts },
      textingAiSteps({ kind: input.kind, model: input.model, ...counts, durationMs, stopReason, systemChars: input.systemChars, messageChars: input.messageChars }));
  }).catch(() => undefined);
}
