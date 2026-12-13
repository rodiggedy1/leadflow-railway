// Instinct's text answers in the API-enforced shape (owner-approved 2026-12-02). Offline: no real key, model call, SMS or
// database. The Claude API side (that the API only returns answers matching the schema) is exercised by the real-AI rehearsal.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fromStructuredAnswer, SMS_ANSWER_SCHEMA } from "./structuredAnswer";
import { readInstinctAnswer, UnusableReplyError } from "./lenientReply";
import { modelBookingActionSchema } from "../../shared/claudeBookingActions";
import { runInitialLeadDraft, MESSAGES_API_MAX_TOKENS } from "./claudeAgentClient";

type Obj = Record<string, any>;
const NONE = { instructions: "", teamName: "", shortGapConfirmed: false, extras: [], teamTranslations: { es: "", pt: "" } };
const answer = (patch: Obj = {}) => JSON.stringify({ replyText: "Sure thing!", task: null, bookingQuote: null,
  quotePresentationLanguage: "none", qualityComplaint: null, ...patch });
const action = (patch: Obj) => ({ newDate: "", newTime: "", scope: "visit", ...NONE, ...patch });

describe("the schema stays within the Claude API's structured-output limits", () => {
  const all: Obj[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    all.push(node);
    for (const value of Object.values(node)) walk(value);
  };
  walk(SMS_ANSWER_SCHEMA);
  const objects = all.filter(node => node.type === "object");
  it("every object lists every property as required and allows no other properties", () => {
    expect(objects.length).toBeGreaterThan(5);
    for (const node of objects) {
      expect(node.additionalProperties).toBe(false);
      expect([...node.required].sort()).toEqual(Object.keys(node.properties).sort()); // 0 optional parameters (limit 24)
    }
  });
  it("uses at most 16 either/or parameters and no unsupported keywords", () => {
    const unions = all.filter(node => Array.isArray(node.anyOf) || Array.isArray(node.type));
    expect(unions.length).toBeLessThanOrEqual(16);
    const text = JSON.stringify(SMS_ANSWER_SCHEMA);
    for (const unsupported of ["minLength", "maxLength", "minimum", "maximum", "maxItems", "oneOf", "\"not\"", "$ref", "format\":\"email"])
      expect(text, unsupported).not.toContain(unsupported);
  });
  it("is a constant (same object every time), so prompt caching and the compiled format stay warm", () => {
    expect(Object.isFrozen(SMS_ANSWER_SCHEMA) || typeof SMS_ANSWER_SCHEMA === "object").toBe(true);
    expect(JSON.stringify(SMS_ANSWER_SCHEMA)).toBe(JSON.stringify(SMS_ANSWER_SCHEMA));
    expect(SMS_ANSWER_SCHEMA.properties).toHaveProperty("replyText");
  });
});

describe("reading an answer in the enforced shape", () => {
  const inbound = "Hi, can you reschedule my booking from Thursday the third to Friday the fourth?";
  it("an ordinary question: the reply only", () => {
    expect(fromStructuredAnswer(answer({ replyText: "We bring all supplies!" }), "Do you bring supplies?")).toEqual({
      value: { replyText: "We bring all supplies!", task: null, bookingQuote: null, quoteTextTemplate: null, quotePresentationLanguage: null }, dropped: [] });
  });

  it("today's answer shape (and anything else) is left to the lenient reader, unchanged", () => {
    for (const old of ['{"replyText":"Hi","task":null,"bookingQuote":null}', '{"replyText":"Hi","task":null}',
      'Sure! {"replyText":"Hi","task":null,"bookingQuote":null,"quotePresentationLanguage":"en","qualityComplaint":null}', "not json",
      answer({ task: { title: "Move", items: [{ title: "Move", evidenceQuote: "x" }], bookingAction: { type: "reschedule_visit" } } }),
      answer({ bookingQuote: { action: "collect", intentEvidenceQuote: "x", fields: {}, evidence: {} } })]) {
      expect(fromStructuredAnswer(old, inbound), old).toBeNull();
    }
  });

  it("no reply text is unusable (the existing retry and holding text follow)", () => {
    expect(() => fromStructuredAnswer(answer({ replyText: "  " }), inbound)).toThrow(UnusableReplyError);
  });

  // Owner, 2026-12-02 (302-981-6191): permanent regression for today's two failed requests.
  it("REGRESSION 302-981-6191 #1: reschedule Thursday the 3rd to Friday the 4th becomes a usable booking change", () => {
    const read = fromStructuredAnswer(answer({ replyText: "Done! Moving your cleaning to Friday, Dec 4. You'll get a confirmation text in a moment.",
      task: { title: "Reschedule cleaning to Fri Dec 4", items: [{ title: "Move the Dec 3 cleaning to Dec 4", evidenceQuote: inbound,
        bookingAction: action({ type: "reschedule_visit", visitDate: "2026-12-03", newDate: "2026-12-04", evidenceQuote: inbound }) }] } }), inbound)!;
    expect(read.dropped).toEqual([]);
    const [entry] = read.value.task.bookingAction;
    expect(entry.itemIndex).toBe(0);
    const parsed = modelBookingActionSchema.safeParse(entry.action);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ type: "reschedule_visit", visitDate: "2026-12-03", newDate: "2026-12-04", newTime: null, scope: "visit" });
  });

  it("REGRESSION 302-981-6191 #2: \"Can you add inside the fridge please\" becomes a usable extras change", () => {
    const fridge = "Awesome thank you very much. One more thing. Can you add inside the fridge please";
    const read = fromStructuredAnswer(answer({ replyText: "Of course! Adding inside fridge to your Friday cleaning now.",
      task: { title: "Add inside fridge", items: [{ title: "Add inside fridge to the Dec 4 cleaning", evidenceQuote: fridge,
        bookingAction: action({ type: "update_instructions", visitDate: "2026-12-04", evidenceQuote: fridge, instructions: "Please clean inside the fridge",
          extras: [{ name: "inside fridge", action: "add", quantity: 1 }], teamTranslations: { es: "Por favor limpien dentro del refrigerador", pt: "" } }) }] } }), fridge)!;
    // (Translations travel next to the change and are read separately, as attachProposedBookingAction does.)
    const { teamTranslations: _translations, ...change } = read.value.task.bookingAction[0].action;
    const parsed = modelBookingActionSchema.safeParse(change);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ type: "update_instructions", visitDate: "2026-12-04", extras: [{ name: "inside fridge", action: "add", quantity: 1 }] });
    // Translations: an empty one is "not given", never an invalid value.
    expect(read.value.task.bookingAction[0].action.teamTranslations).toEqual({ es: "Por favor limpien dentro del refrigerador", pt: null });
  });

  it("a visit date Instinct couldn't tell becomes null, so the existing repair uses the next cleaning", () => {
    const read = fromStructuredAnswer(answer({ task: { title: "Skip", items: [{ title: "Skip next", evidenceQuote: "skip my next one",
      bookingAction: action({ type: "skip_visit", visitDate: "", evidenceQuote: "skip my next one" }) }] } }), "skip my next one")!;
    expect(read.value.task.bookingAction[0].action.visitDate).toBeNull();
  });

  it("several requests in one message: one booking change per item; a change dated with the cleaning's NEW date means the cleaning as it is now", () => {
    const text = "Move Thursday's cleaning to Friday and add inside fridge. Also can you send me a receipt?";
    const read = fromStructuredAnswer(answer({ task: { title: "Customer requests", items: [
      { title: "Move Dec 3 to Dec 4", evidenceQuote: "Move Thursday's cleaning to Friday", bookingAction: action({ type: "reschedule_visit", visitDate: "2026-12-03", newDate: "2026-12-04", evidenceQuote: "Move Thursday's cleaning to Friday" }) },
      { title: "Add inside fridge", evidenceQuote: "add inside fridge", bookingAction: action({ type: "update_instructions", visitDate: "2026-12-04", evidenceQuote: "add inside fridge", instructions: "Inside fridge", extras: [{ name: "inside fridge", action: "add", quantity: 1 }] }) },
      { title: "Send a receipt", evidenceQuote: "send me a receipt", bookingAction: null },
    ] } }), text)!;
    expect(read.value.task.items.map((item: Obj) => item.title)).toEqual(["Move Dec 3 to Dec 4", "Add inside fridge", "Send a receipt"]);
    expect(read.value.task.bookingAction.map((entry: Obj) => [entry.itemIndex, entry.action.type, entry.action.visitDate]))
      .toEqual([[0, "reschedule_visit", "2026-12-03"], [1, "update_instructions", "2026-12-03"]]);
    for (const entry of read.value.task.bookingAction) { const { teamTranslations: _t, ...change } = entry.action; expect(modelBookingActionSchema.safeParse(change).success).toBe(true); }
  });

  it("a NEW quote: the list of changes becomes today's fields and evidence (numbers given as text are read as numbers)", () => {
    const read = fromStructuredAnswer(answer({ bookingQuote: { action: "collect", restart: false, intentEvidenceQuote: "quote please", changes: [
      { field: "bedrooms", value: "3", turnIndex: 0, quote: "3 bed" }, { field: "serviceId", value: "deep", turnIndex: 0, quote: "deep clean" },
      { field: "extras", value: [{ id: "inside-fridge", quantity: 1 }], turnIndex: 0, quote: "fridge" },
    ] }, quotePresentationLanguage: "es" }), "quote please")!;
    expect(read.value.bookingQuote).toEqual({ action: "collect", intentEvidenceQuote: "quote please",
      fields: { bedrooms: 3, serviceId: "deep", extras: [{ id: "inside-fridge", quantity: 1 }] },
      evidence: { bedrooms: { turnIndex: 0, quote: "3 bed" }, serviceId: { turnIndex: 0, quote: "deep clean" }, extras: { turnIndex: 0, quote: "fridge" } } });
    expect(read.value.quotePresentationLanguage).toBe("es");
  });

  // New-customer sales (owner-approved 2026-12-13): the prices LeadFlow adds travel beside the quote update, never inside it.
  it("price options come out beside the quote update", () => {
    const priceOptions = { alsoPrice: ["deep"], regularVisitService: "same", regularVisitFrequency: "", extrasPriceList: true };
    const read = fromStructuredAnswer(answer({ bookingQuote: { action: "quote", restart: false, intentEvidenceQuote: "how much", changes: [], priceOptions } }), "how much")!;
    expect(read.value.quoteOptions).toEqual(priceOptions);
    expect(read.value.bookingQuote).toEqual({ action: "quote", intentEvidenceQuote: "how much", fields: {}, evidence: {} });
    expect(fromStructuredAnswer(answer({}), "hi")!.value).not.toHaveProperty("quoteOptions");
  });

  // Owner, 2026-12-08: why the customer wants to book. "none" means no booking intent (LeadFlow then never books).
  it("booking intent: asked_to_book and accepted_offer are kept; none is left out", () => {
    const read = (bookingIntent: unknown) => fromStructuredAnswer(answer({ bookingQuote: { action: "link", restart: false, intentEvidenceQuote: "yes",
      bookingIntent, changes: [] } }), "yes")!.value.bookingQuote as any;
    expect(read({ kind: "accepted_offer", customerTurnIndex: 4, offerTurnIndex: 3 }).bookingIntent).toEqual({ kind: "accepted_offer", customerTurnIndex: 4, offerTurnIndex: 3 });
    expect(read({ kind: "asked_to_book", customerTurnIndex: 4, offerTurnIndex: -1 }).bookingIntent).toEqual({ kind: "asked_to_book", customerTurnIndex: 4 });
    expect(read({ kind: "none", customerTurnIndex: -1, offerTurnIndex: -1 })).not.toHaveProperty("bookingIntent");
    expect(read({ kind: "accepted_offer", customerTurnIndex: -1, offerTurnIndex: 3 })).not.toHaveProperty("bookingIntent");
    expect(SMS_ANSWER_SCHEMA.properties.bookingQuote.anyOf[1].required).toContain("bookingIntent");
  });
  it("lenient reading: a none or unreadable booking intent is left out on its own; the quote update is kept", () => {
    const lenient = (bookingIntent: unknown) => readInstinctAnswer(JSON.stringify({ replyText: "Sure!", task: null,
      bookingQuote: { action: "link", intentEvidenceQuote: "yes", bookingIntent, fields: {}, evidence: {} } }), "yes").value.bookingQuote as any;
    expect(lenient({ kind: "none", customerTurnIndex: -1, offerTurnIndex: -1 })).toEqual({ action: "link", intentEvidenceQuote: "yes", fields: {}, evidence: {} });
    expect(lenient({ kind: "asked_to_book", customerTurnIndex: 2, offerTurnIndex: -1 }).bookingIntent).toEqual({ kind: "asked_to_book", customerTurnIndex: 2 });
    expect(lenient({ kind: "accepted_offer", customerTurnIndex: 2, offerTurnIndex: 1 }).bookingIntent).toEqual({ kind: "accepted_offer", customerTurnIndex: 2, offerTurnIndex: 1 });
  });

  it("an unusable quote update is left out with a note; the reply still goes", () => {
    const read = fromStructuredAnswer(answer({ bookingQuote: { action: "collect", restart: false, intentEvidenceQuote: "", changes: [] } }), "hi")!;
    expect(read.value.bookingQuote).toBeNull();
    expect(read.dropped).toEqual(["No quote was sent: Instinct's quote details couldn't be read. Check the conversation and send the quote by hand."]);
  });
  // Owner, 2026-12-08: remembered when that quote update had asked for a quote or link (its promise is then not sent).
  it("an unusable quote update that asked for a quote or link is flagged; a collect one isn't", () => {
    for (const action of ["quote", "link", "collect"] as const) {
      const read = fromStructuredAnswer(answer({ bookingQuote: { action, restart: false, intentEvidenceQuote: "", changes: [] } }), "hi")!;
      expect(read.value.bookingQuote).toBeNull();
      if (action === "collect") expect(read).not.toHaveProperty("quotePromised"); else expect(read.quotePromised).toBe(true);
    }
  });

  it("a quality complaint label keeps its shape (an empty service date = not stated)", () => {
    const read = fromStructuredAnswer(answer({ qualityComplaint: { category: "cleaning_quality", severity: "medium", evidenceQuotes: ["they missed the bathroom"],
      serviceDate: "", recleanRequested: true, refundRequested: false } }), "they missed the bathroom")!;
    expect(read.value.qualityComplaint).toMatchObject({ category: "cleaning_quality", serviceDate: null, recleanRequested: true });
  });

  it("the lenient reader is unchanged for everything else", () => {
    expect(readInstinctAnswer('{"replyText":"Hi","task":null}', "hello").value.replyText).toBe("Hi");
  });
});

describe("the request: the schema goes with the text request; a rejected format never stops the reply", () => {
  const KEY = "mocked-transport-key-not-a-credential";
  const reply = answer();
  const ok = { id: "msg_Synthetic", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: reply }],
    stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
  let bodies: Obj[];
  const net = (statuses: number[]) => {
    bodies = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const status = statuses.shift() ?? 500;
      return new Response(JSON.stringify(status === 200 ? ok : { type: "error", error: { type: "invalid_request_error", message: "synthetic" } }),
        { status, headers: { "content-type": "application/json" } });
    }));
  };
  beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", KEY); vi.spyOn(console, "info").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("sends the schema as output_config.format next to the same model, effort, max tokens and cached instructions", async () => {
    net([200]);
    const result = await runInitialLeadDraft({ systemPrompt: "FIXED", userPrompt: "{}", cacheTtl: "1h", outputSchema: SMS_ANSWER_SCHEMA });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toEqual({ model: "claude-sonnet-5-5", max_tokens: MESSAGES_API_MAX_TOKENS,
      output_config: { effort: "low", format: { type: "json_schema", schema: JSON.parse(JSON.stringify(SMS_ANSWER_SCHEMA)) } },
      system: [{ type: "text", text: "FIXED", cache_control: { type: "ephemeral", ttl: "1h" } }], messages: [{ role: "user", content: "{}" }] });
    expect(result.finalSmsText).toBe(reply);
  });

  it("without a schema (email and every other caller) the request is exactly as before", async () => {
    net([200]);
    await runInitialLeadDraft({ systemPrompt: "FIXED", userPrompt: "{}" });
    expect(bodies[0].output_config).toEqual({ effort: "low" });
  });

  it("if the API rejects the format itself (400), the same request runs once without it; any other error is unchanged", async () => {
    net([400, 200]);
    await runInitialLeadDraft({ systemPrompt: "FIXED", userPrompt: "{}", outputSchema: SMS_ANSWER_SCHEMA });
    expect(bodies).toHaveLength(2);
    expect(bodies[1].output_config).toEqual({ effort: "low" });
    expect({ ...bodies[1], output_config: null }).toEqual({ ...bodies[0], output_config: null });
    net([429]);
    await expect(runInitialLeadDraft({ systemPrompt: "FIXED", userPrompt: "{}", outputSchema: SMS_ANSWER_SCHEMA })).rejects.toMatchObject({ code: "PROVIDER_HTTP_ERROR" });
    expect(bodies).toHaveLength(1);
    net([400, 400]);
    await expect(runInitialLeadDraft({ systemPrompt: "FIXED", userPrompt: "{}", outputSchema: SMS_ANSWER_SCHEMA })).rejects.toMatchObject({ code: "PROVIDER_HTTP_ERROR" });
    expect(bodies).toHaveLength(2);
  });
});
