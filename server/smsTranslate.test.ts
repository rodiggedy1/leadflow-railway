/**
 * English line under Spanish texts (owner-approved 2026-12-21): the Spanish check, the read-only translator, and where
 * Command Chat shows the English.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
// The salesperson's proven Claude call (server/instinct/claudeAgentClient.ts), faked so nothing goes online.
vi.mock("./instinct/claudeAgentClient", () => ({ runInitialLeadDraftOn: create }));

import { SMS_TRANSLATE_MAX_CHARS, looksSpanish } from "@shared/smsTranslate";
import { clearSmsTranslateCache, translateSmsToEnglish } from "./smsTranslate";

const mockLLM = create;
const answer = (english: string, alreadyEnglish = false) => ({ finalSmsText: JSON.stringify({ english, alreadyEnglish }) });
const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

describe("looksSpanish", () => {
  it("is true for Spanish texts", () => {
    for (const text of [
      "Mande información que no puedo trabajar mañana tengo enfermo ami bebe",
      "¿Vienen hoy?",
      "Ya llegué a la casa",
      "La señora no está en casa",
      "Buenos dias, estamos llegando tarde",
      "No tengo la llave",
    ]) expect(looksSpanish(text), text).toBe(true);
  });

  it("is false for English texts, short words and empty text", () => {
    for (const text of [
      "I can't come tomorrow, my baby is sick",
      "Do me a favor and call me back",
      "The client said no",
      "On my way, be there at 2",
      "José is running late",
      "Hola",
      "Ok gracias",
      "No",
      "",
      null,
      undefined,
    ]) expect(looksSpanish(text as string), String(text)).toBe(false);
  });
});

describe("translateSmsToEnglish", () => {
  beforeEach(() => {
    mockLLM.mockReset();
    clearSmsTranslateCache();
  });

  it("returns the AI's English and asks only once for the same text", async () => {
    mockLLM.mockResolvedValue(answer("Send information, I can't work tomorrow, my baby is sick"));
    const text = "Mande información que no puedo trabajar mañana tengo enfermo ami bebe";
    expect(await translateSmsToEnglish(text)).toBe("Send information, I can't work tomorrow, my baby is sick");
    expect(await translateSmsToEnglish(`  ${text} `)).toBe("Send information, I can't work tomorrow, my baby is sick");
    expect(mockLLM).toHaveBeenCalledTimes(1);
    const [transport, options] = mockLLM.mock.calls[0] as [string, { systemPrompt: string; userPrompt: string; outputSchema: unknown }];
    // The salesperson's own direct call: its model, settings and error handling are used unchanged.
    expect(transport).toBe("messages_api");
    expect(options.systemPrompt).toContain("Put only the English translation");
    expect(options.userPrompt).toBe(text);
    expect(options.outputSchema).toEqual({ type: "object", properties: { english: { type: "string" }, alreadyEnglish: { type: "boolean" } },
      required: ["english", "alreadyEnglish"], additionalProperties: false });
  });

  it("two looks at the same text at once share one AI call", async () => {
    mockLLM.mockResolvedValue(answer("I'm here"));
    const [a, b] = await Promise.all([translateSmsToEnglish("Ya llegué"), translateSmsToEnglish("Ya llegué")]);
    expect([a, b]).toEqual(["I'm here", "I'm here"]);
    expect(mockLLM).toHaveBeenCalledTimes(1);
  });

  it("shows nothing when the text is already English or comes back unchanged", async () => {
    mockLLM.mockResolvedValueOnce(answer("", true));
    expect(await translateSmsToEnglish("See you at 2")).toBeNull();
    mockLLM.mockResolvedValueOnce(answer("gracias amigo"));
    expect(await translateSmsToEnglish("Gracias amigo")).toBeNull();
    mockLLM.mockResolvedValueOnce(answer("   "));
    expect(await translateSmsToEnglish("Hola hola")).toBeNull();
  });

  it("a failed or unreadable translation shows nothing and is tried again next time", async () => {
    mockLLM.mockRejectedValueOnce(new Error("offline"));
    expect(await translateSmsToEnglish("No puedo hoy")).toBeNull();
    mockLLM.mockResolvedValueOnce({ finalSmsText: "not json" });
    expect(await translateSmsToEnglish("No puedo hoy")).toBeNull();
    mockLLM.mockResolvedValueOnce(answer("I can't today"));
    expect(await translateSmsToEnglish("No puedo hoy")).toBe("I can't today");
    expect(mockLLM).toHaveBeenCalledTimes(3);
  });

  it("cuts long texts and ignores empty ones", async () => {
    mockLLM.mockResolvedValue(answer("long"));
    await translateSmsToEnglish("a".repeat(SMS_TRANSLATE_MAX_CHARS + 500));
    const options = mockLLM.mock.calls[0][1] as { userPrompt: string };
    expect(options.userPrompt).toHaveLength(SMS_TRANSLATE_MAX_CHARS);
    expect(await translateSmsToEnglish("   ")).toBeNull();
    expect(mockLLM).toHaveBeenCalledTimes(1);
  });
});

describe("read-only wiring", () => {
  const SERVER = read("server/smsTranslate.ts");
  const ROUTER = read("server/commandCenterRouter.ts");
  const PAGE = read("client/src/pages/CommandChatExactLive.tsx");

  it("uses the salesperson's proven Claude call: no model name, no own Claude client, not OpenAI (.claude/skills/ai-implementation)", () => {
    expect(SERVER).toContain('import { runInitialLeadDraftOn } from "./instinct/claudeAgentClient";');
    expect(SERVER).toContain('runInitialLeadDraftOn("messages_api", {');
    expect(SERVER).not.toMatch(/claude-haiku|claude-sonnet|claude-opus|gpt-|new Anthropic|@anthropic-ai|createSalesAgentClient|_MODEL/);
  });

  it("the translator saves nothing and sends nothing", () => {
    expect(SERVER).not.toMatch(/getDb|from "\.\/db"|drizzle|sendSms|openphone|insert\(|update\(|invokeLLM/);
    expect(ROUTER).toContain("translateTextToEnglish: agentProcedure\n    .input(z.object({ text: z.string().min(1).max(4000) }))\n    .query(async ({ input }) => ({ english: await translateSmsToEnglish(input.text) })),");
  });

  it("the page asks only for Spanish-looking texts and shows Translating… then the English", () => {
    expect(PAGE).toContain("enabled: spanish, retry: false, throwOnError: false, refetchOnWindowFocus: false, staleTime: Infinity");
    expect(PAGE).toContain("Translating…");
    expect(PAGE).toContain("<b>English</b><span>{english}</span>");
  });

  it("shows under team texts on the board (both looks) and under incoming texts only in the text drawer", () => {
    expect(PAGE).toContain("tag={<span className=\"bb-team-text-tag\"><MessageSquare aria-hidden=\"true\" />Text</span>}>\n    <SmsEnglishLine text={body} />");
    expect(PAGE).toContain("<p>{renderMessageBody(body)}</p><SmsEnglishLine text={body} />");
    // Drawer: under incoming AND outgoing texts (owner, 2026-12-21: "also need it in outbound sms when instinct writes in spanish").
    expect(PAGE).toContain("<p>{renderMessageBody(message.content)}</p>}<SmsEnglishLine text={message.content} />");
    expect(PAGE).not.toContain("!outgoing && <SmsEnglishLine");
    expect(PAGE.match(/<SmsEnglishLine /g)).toHaveLength(3);
  });
});
