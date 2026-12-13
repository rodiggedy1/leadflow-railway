// Follow-ups in conversations: the AI writer and the read-only price check (owner-approved 2026-12-13).
import { describe, expect, it } from "vitest";
import {
  buildNudgeUserPrompt, NUDGE_OUTPUT_SCHEMA, NUDGE_SYSTEM_PROMPT, parseNudgeAnswer, runPriceCheck, writeNudge,
  type NudgePromptInput, type NudgeRunner,
} from "./conversationFollowUpWriter";
import type { ThreadMessage } from "./conversationThread";

const T = Date.UTC(2026, 11, 14, 15, 0); // Mon Dec 14, 10:00 AM ET
const us = (atMs: number, text: string): ThreadMessage => ({ from: "us", atMs, text, id: null });
const them = (atMs: number, text: string): ThreadMessage => ({ from: "customer", atMs, text, id: null });
const LINK = "https://book.example.test/book/mib-ana-1a2b3c4d";
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";

function input(extra: Partial<NudgePromptInput> = {}): NudgePromptInput {
  return {
    firstName: "Nicole", step: "c1", stage: "after_price", earlierFollowUps: [], leadDetails: "came from thumbtack, Standard", now: T + 3 * 3_600_000,
    messages: [us(T, "Hi Nicole! Madison here."), them(T + 60_000, NOTICE), them(T + 120_000, "3 bed 2 bath, standard. What would deep cost too?"), us(T + 180_000, "Standard is $319 for your home.")],
    ...extra,
  };
}
const answer = (value: object) => JSON.stringify({ decision: "send", reason: "r", priceChecks: [], text: "", ...value });

describe("no code blocks on the AI's text (owner, 2026-12-13)", () => {
  it("the owner's rules are instructions to the AI, not checks that hold texts back", () => {
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/Never offer or mention a discount/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/Never invent a price/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/No links, except repeating the exact booking link/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/Never say they are booked or confirmed/);
  });
});

describe("the price check uses the existing calculator, read-only", () => {
  it("prices a home and lists the amounts the text may use", () => {
    const result = runPriceCheck({ serviceId: "standard", bedrooms: 3, bathrooms: 2, condition: 5, homeType: "House", recurrence: "biweekly", extras: [{ id: "inside-fridge", quantity: 1 }] });
    expect(result.ok).toBe(true);
    expect(result.summary).toMatch(/^Standard cleaning, 3 bed \/ 2 bath house, condition 5, biweekly, extras: inside-fridge x1: first cleaning \$[\d,]+/);
    expect(result.amountsCents.length).toBeGreaterThanOrEqual(2);
    expect(result.amountsCents).toContain(4500); // the fridge extra itself
  });
  it("a request the calculator refuses gives no price", () => {
    const result = runPriceCheck({ serviceId: "standard", bedrooms: 3, bathrooms: 2, condition: 5, homeType: "House", recurrence: "one-time", extras: [{ id: "inside-fridge", quantity: 0 }] });
    expect(result).toMatchObject({ ok: false, amountsCents: [] });
  });
});

describe("reading the AI's answer", () => {
  it("reads JSON (code fences tolerated) and drops bad price checks", () => {
    expect(parseNudgeAnswer("```json\n" + answer({ text: "Hi" }) + "\n```")).toMatchObject({ decision: "send", text: "Hi" });
    const parsed = parseNudgeAnswer(answer({ priceChecks: [{ serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 5, homeType: "House", recurrence: "one-time", extras: [] }, { serviceId: "laundry", bedrooms: 3 }] }));
    expect(parsed!.priceChecks).toHaveLength(1);
    expect(parseNudgeAnswer("not json")).toBeNull();
    expect(parseNudgeAnswer(JSON.stringify({ decision: "sell", text: "x" }))).toBeNull();
  });
  it("the answer format allows only the four decisions", () => {
    expect((NUDGE_OUTPUT_SCHEMA as any).properties.decision.enum).toEqual(["send", "staff", "leave_alone", "skip"]);
  });
});

describe("writing one follow-up", () => {
  it("the prompt has the conversation (without Thumbtack's notice), the calendar and the owner's rules", () => {
    const prompt = buildNudgeUserPrompt(input(), null);
    expect(prompt).toContain("CUSTOMER: 3 bed 2 bath, standard. What would deep cost too?");
    expect(prompt).not.toContain("accept the lead on Thumbtack");
    expect(prompt).toContain("Calendar (dates only, not team availability)");
    expect(prompt).toContain("follow-up 1 of at most 3");
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/Never say we are closing out their quote/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/Never offer or mention a discount/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/they will reach out when they're ready/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/check with the office or team, or get back to them/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/cannot see the team's schedule/);
  });
  it("answers an open question with a price check: two AI calls, the second gets the calculator's price", async () => {
    const calls: string[] = [];
    const runner: NudgeRunner = async ({ userPrompt }) => {
      calls.push(userPrompt);
      if (calls.length === 1) return answer({ priceChecks: [{ serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 5, homeType: "House", recurrence: "one-time", extras: [] }] });
      const price = userPrompt.match(/first cleaning (\$[\d,]+)/)![1];
      return answer({ text: `Hi Nicole! Deep cleaning for your 3 bed would be ${price} for a home in normal condition. Want me to set it up?`, reason: "answered the deep price question" });
    };
    const result = await writeNudge(input(), runner);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("PRICE CHECK RESULTS");
    expect(result).toMatchObject({ kind: "send", reason: "answered the deep price question" });
    expect((result as any).text).toMatch(/^Hi Nicole! Deep cleaning for your 3 bed would be \$/);
  });
  it("hands to staff, leaves alone or skips without a text", async () => {
    for (const decision of ["staff", "leave_alone", "skip"] as const) {
      expect(await writeNudge(input(), async () => answer({ decision, reason: "why" }))).toEqual({ kind: decision, reason: "why" });
    }
  });
  it("the AI's text goes out as written; only an unreadable answer or an empty text is not used", async () => {
    expect(await writeNudge(input(), async () => answer({ text: "Totally, deep would be $450 for your place." }))).toMatchObject({ kind: "send", text: "Totally, deep would be $450 for your place." });
    expect(await writeNudge(input(), async () => "garbage")).toMatchObject({ kind: "unusable" });
    expect(await writeNudge(input(), async () => answer({ text: "  " }))).toMatchObject({ kind: "unusable" });
  });
  it("a check-in after \"I'll reach out when ready\": the prompt says so and asks for a light, no-pressure text", () => {
    const prompt = buildNudgeUserPrompt(input({ step: "c3", checkIn: true }), null);
    expect(prompt).toContain("said they would reach out when ready and we haven't heard from them since");
    expect(prompt).not.toContain("follow-up 3 of at most 3");
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/"leave_alone": the customer said they will reach out when they're ready.*we check in once later/);
    expect(NUDGE_SYSTEM_PROMPT).toMatch(/"skip": a follow-up would not help: they aren't interested, booked elsewhere, asked us to stop/);
  });
});
