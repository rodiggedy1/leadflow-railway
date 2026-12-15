/**
 * The new salesperson on real texts (owner-approved 2026-12-15): offline tests of the wiring. No internet, no keys, no
 * database: the switch, the customer check, the memory row and Claude are test doubles.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClaudeCustomerSmsGenerationBinding } from "../claudeCustomerSmsGeneration";
import type { SalesAgentReply, SalesAgentTurnInput } from "./agent";
import type { SalesAgentBooking } from "./booking";
import {
  SALES_AGENT_SWITCH_SETTING, acquireSalesAgentLock, createLiveSalesAgent, resetSalesAgentLocksForTests, salesAgentMemoryKey, salesAgentSwitchOn,
  salesHistory, untouchedOwnBooking, withUnseenTexts, type LiveSalesAgentDeps, type StoredSalesAgentMemory,
} from "./live";
import { emptyMemory, type SalesAgentMemory } from "./memory";

const root = join(__dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
afterEach(() => { resetSalesAgentLocksForTests(); vi.restoreAllMocks(); });

const binding = (patch: Partial<ClaudeCustomerSmsGenerationBinding> = {}): ClaudeCustomerSmsGenerationBinding => ({
  sessionId: 41, providerMessageId: "AC-in-2", fromPhone: "+13025550101", receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+12025550999",
  inboundText: "How much for a 2 bed 1 bath?", createdAt: 1, receivedAt: 2, customerName: "Rosa Prueba", historyHash: "h", ...patch });
const conversation = (...turns: Array<[string, string]>) => turns.map(([role, content], i) => ({ role, content, opMsgId: `m${i}` }));
const replyInput = (b: ClaudeCustomerSmsGenerationBinding, turns: unknown[]) =>
  ({ incomingMessage: b.inboundText, context: { binding: b, originalConversation: turns }, protectedIds: [] });

/** An in-memory stand-in for the hidden memory row (same revision rules). */
function memoryStore(initial?: StoredSalesAgentMemory) {
  let stored: StoredSalesAgentMemory = initial ?? { id: null, revision: 0, historyLength: 0, memory: emptyMemory() };
  const saves: StoredSalesAgentMemory[] = [];
  return {
    get: () => stored, saves,
    readMemory: vi.fn(async () => structuredClone(stored)),
    saveMemory: vi.fn(async (_identity: unknown, expected: number, historyLength: number, memory: SalesAgentMemory) => {
      expect(expected).toBe(stored.revision);
      stored = { id: 1, revision: stored.revision + 1, historyLength, memory: structuredClone(memory) };
      saves.push(stored);
      return stored.revision;
    }),
  };
}
const booking = (n: number): SalesAgentBooking => ({ bookingId: n, publicBookingNumber: `MIB-${n}`, paymentUrl: "https://x/add-payment/bp1_x", created: true,
  replacedBookingIds: [], token: `tok-${n}`, confirmationText: `You're booked! MIB-${n}`, followUp: null });
/** A fake turn: optionally books through the real `book` it is given, then answers like the agent (memory updated). */
function fakeTurn(answer: { outcome?: "reply" | "held"; text?: string; bookRaw?: Record<string, unknown>; throwAfterBooking?: boolean;
  recordedOnly?: { summary: string; notBooked: string } }) {
  return vi.fn(async (input: SalesAgentTurnInput): Promise<SalesAgentReply> => {
    const memory = structuredClone(input.memory ?? emptyMemory());
    const textNo = memory.turns.length + 1;
    let made: SalesAgentBooking | null = null;
    const steps: SalesAgentReply["steps"] = [];
    if (answer.bookRaw) {
      const outcome = await input.context.book!(answer.bookRaw, []);
      if (outcome.booked) {
        made = outcome.booking;
        memory.actions.push({ kind: "booking_request", key: "k", text: textNo, status: "recorded", summary: "2 bed", replacesText: null,
          booking: { bookingId: made.bookingId, publicBookingNumber: made.publicBookingNumber, token: made.token } });
      }
      if (answer.throwAfterBooking) throw new Error("529 overloaded");
    }
    if (answer.recordedOnly) {
      memory.actions.push({ kind: "booking_request", key: "k2", text: textNo, status: "recorded", summary: answer.recordedOnly.summary, replacesText: null });
      steps.push({ kind: "tool_call", ms: 1, detail: { tool: "prepare_booking", output: { ok: true, recorded: true, notBooked: answer.recordedOnly.notBooked } } });
    }
    const outcome = answer.outcome ?? "reply";
    const text = made ? made.confirmationText : answer.text ?? "Happy to help!";
    const customer = input.history[input.history.length - 1].text;
    memory.turns.push({ text: textNo, customer, reply: outcome === "reply" ? text : null, intent: null, exchange: [] });
    return { outcome, text, intent: null, verifiedAmountsCents: [], bookingProposal: null,
      booking: made ? { bookingId: made.bookingId, publicBookingNumber: made.publicBookingNumber, paymentUrl: made.paymentUrl, created: true, replacedBookingIds: [] } : null,
      problems: outcome === "held" ? ["a $ amount not verified"] : [], softProblems: [], memory,
      memoryReport: { recordShown: false, earlierTexts: 0, quotesKnown: 0, actionsKnown: 0, newlyOutdated: [], duplicatesPrevented: [], repeatedLookups: [] },
      steps, modelCalls: 1, toolCalls: 0, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, callUsage: [], ms: 1 };
  });
}
function live(deps: Partial<LiveSalesAgentDeps> & { store?: ReturnType<typeof memoryStore> } = {}) {
  const store = deps.store ?? memoryStore();
  const booker = vi.fn((_phone: string, allowed: (phone: string) => Promise<boolean>) => async (raw: Record<string, unknown>) =>
    await allowed("+13025550101") ? { booked: true as const, booking: booking(Number(raw.n ?? 900)) } : { booked: false as const, reason: "Booking by the AI is switched off or paused" });
  const options: LiveSalesAgentDeps = { switchOn: async () => true, customerKind: async () => ({ isNew: true }), client: () => ({ create: vi.fn() }),
    readers: () => ({ leadRequest: async () => null, customerCard: async () => null, upcomingVisits: async () => [] }),
    bookingAllowed: async () => true, booker, readMemory: store.readMemory, saveMemory: store.saveMemory, runTurn: fakeTurn({}), lockWaitMs: 200, ...deps };
  return { agent: createLiveSalesAgent({} as never, options), store, booker, options };
}

describe("the switch: OFF unless staff turn it on", () => {
  it("reads instinctSalesAgentNewCustomers with an OFF default; only \"true\" is on; a failed read is off", async () => {
    expect(SALES_AGENT_SWITCH_SETTING).toBe("instinctSalesAgentNewCustomers");
    const reader = vi.fn(async (_key: string, fallback: string) => fallback);
    expect(await salesAgentSwitchOn(reader)).toBe(false);
    expect(reader).toHaveBeenCalledWith("instinctSalesAgentNewCustomers", "false");
    expect(await salesAgentSwitchOn(async () => "true")).toBe(true);
    expect(await salesAgentSwitchOn(async () => " true ")).toBe(true);
    for (const value of ["false", "", "yes", "1"]) expect(await salesAgentSwitchOn(async () => value)).toBe(false);
    expect(await salesAgentSwitchOn(async () => { throw new Error("db down"); })).toBe(false);
  });

  it("the Settings default row is OFF and the switch is read and saved by admin staff only (like the other AI switches)", () => {
    const router = read("server/settingsRouter.ts");
    expect(router).toMatch(/key: "instinctSalesAgentNewCustomers",\n\s+value: "false",\n\s+label: "AI: new salesperson for new customers",[\s\S]{0,700}?fieldType: "toggle",/);
    expect(router).toMatch(/salesAgentSwitch: adminAgentProcedure\.query\([\s\S]{0,300}?eq\(appSettings\.key, "instinctSalesAgentNewCustomers"\)[\s\S]{0,80}?return \{ enabled: row\?\.value === "true" \};/);
    expect(router).toMatch(/setSalesAgentSwitch: adminAgentProcedure\.input\(z\.object\(\{ enabled: z\.boolean\(\) \}\)\)\.mutation\([\s\S]{0,300}?set\(\{ value: input\.enabled \? "true" : "false" \}\)\.where\(eq\(appSettings\.key, "instinctSalesAgentNewCustomers"\)\)/);
    expect(router.match(/instinctSalesAgentNewCustomers/g)).toHaveLength(3);
  });

  it("Settings > General shows its own AI salesperson card first in the automation column (not the owner-login General card)", () => {
    const page = read("client/src/pages/SettingsExactLive.tsx");
    expect(page).toContain('<section className="settings-column"><SalesAgentSwitchLive /><AutopilotSwitchesLive />');
    expect(page).toContain("trpc.settings.salesAgentSwitch.useQuery(undefined, { retry: false })");
    expect(page).toContain("onClick={() => save.mutate({ enabled: !enabled })}");
    expect(page).toContain("<b>AI: new salesperson for new customers</b>");
    expect(page).not.toContain('keys: ["instinctSalesAgentNewCustomers"]');
  });
});

describe("who answers (decided once per text)", () => {
  it("switch off: the existing AI; nothing of the salesperson is read", async () => {
    const { agent, store } = live({ switchOn: async () => false });
    expect(await agent.choose(binding())).toBeNull();
    expect(store.readMemory).not.toHaveBeenCalled();
  });
  it("switch read throws: the existing AI", async () => {
    const { agent } = live({ switchOn: async () => { throw new Error("x"); } });
    expect(await agent.choose(binding())).toBeNull();
  });
  it("no Claude key: the existing AI", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { agent } = live({ client: () => null });
    expect(await agent.choose(binding())).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
  it.each(["team_member", "portal_account", "booking", "visit", "unreadable"] as const)("not a new customer (%s): the existing AI, conversation released", async reason => {
    const { agent } = live({ customerKind: async () => ({ isNew: false, reason }) });
    expect(await agent.choose(binding())).toBeNull();
    // Released: the next text of the same conversation is not kept waiting.
    const started = Date.now();
    const release = await acquireSalesAgentLock(salesAgentMemoryKey({ sessionId: 41, customerPhone: "+13025550101", receivingPhoneNumberId: "PN-test" }), undefined, 5_000);
    expect(Date.now() - started).toBeLessThan(1_000); release();
  });
  it("the customer check is given the bookings this salesperson made (from its memory)", async () => {
    const memory = emptyMemory();
    memory.actions.push({ kind: "booking_request", key: "k", text: 1, status: "recorded", summary: "s", replacesText: null, booking: { bookingId: 77, publicBookingNumber: "MIB-77", token: "t" } });
    const customerKind = vi.fn(async () => ({ isNew: true as const }));
    const { agent } = live({ customerKind, store: memoryStore({ id: 1, revision: 3, historyLength: 2, memory }) });
    expect(await agent.choose(binding())).toBeTypeOf("function");
    expect(customerKind).toHaveBeenCalledWith("+13025550101", [77]);
  });
  it("a memory row it can't read: the existing AI (never a salesperson without its booking record)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = memoryStore(); store.readMemory.mockRejectedValueOnce(new Error("SALES_AGENT_MEMORY_UNREADABLE"));
    const { agent } = live({ store });
    expect(await agent.choose(binding())).toBeNull();
  });
});

describe("one text answered by the salesperson", () => {
  it("answers with the conversation, saves its memory, and keeps the reply once the text service accepted the send", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const runTurn = fakeTurn({ text: "It's $239 for a 2 bed 1 bath." });
    const { agent, store } = live({ runTurn });
    const b = binding();
    const generate = await agent.choose(b);
    const turns = conversation(["assistant", "Hi Rosa, thanks for your request!"], ["user", b.inboundText]);
    expect(await generate!(replyInput(b, turns))).toEqual({ replyText: "It's $239 for a 2 bed 1 bath.", task: null });
    const call = runTurn.mock.calls[0][0];
    expect(call).toMatchObject({ customerName: "Rosa Prueba", effort: "medium",
      history: [{ from: "agent", text: "Hi Rosa, thanks for your request!" }, { from: "customer", text: b.inboundText }] });
    expect(store.get()).toMatchObject({ revision: 1, historyLength: 2 });
    expect(store.get().memory.turns[0]).toMatchObject({ customer: b.inboundText, reply: "It's $239 for a 2 bed 1 bath." });
    await agent.finish("accepted");
    expect(store.saves).toHaveLength(1);
  });

  it.each(["suppressed", "paused", "failed", undefined])("reply not sent (%s): its memory says no reply was sent", async outcome => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { agent, store } = live();
    const b = binding();
    const generate = await agent.choose(b);
    await generate!(replyInput(b, conversation(["user", b.inboundText])));
    await agent.finish(outcome);
    expect(store.get().memory.turns[0].reply).toBeNull();
  });

  it("a held reply: nothing of it is sent; the existing holding text and staff task follow (an error, as for the existing AI)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { agent, store } = live({ runTurn: fakeTurn({ outcome: "held", text: "It's $1." }) });
    const b = binding();
    const generate = await agent.choose(b);
    await expect(generate!(replyInput(b, conversation(["user", b.inboundText])))).rejects.toThrow("SALES_AGENT_HELD");
    expect(store.get().memory.turns[0].reply).toBeNull();
    const { withHoldingReply } = await import("../claudeCustomerSmsApplication");
    const plan = await withHoldingReply(b.inboundText, undefined, async () => { throw new Error("SALES_AGENT_HELD"); });
    expect(plan.task?.items[0].title).toContain("SALES_AGENT_HELD");
  });

  it("booked: the reply is the booking confirmation; the booking is in its memory", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { agent, store, booker } = live({ runTurn: fakeTurn({ bookRaw: { n: 501 } }) });
    const b = binding();
    const generate = await agent.choose(b);
    expect(await generate!(replyInput(b, conversation(["user", b.inboundText])))).toEqual({ replyText: "You're booked! MIB-501", task: null });
    expect(booker).toHaveBeenCalledWith("+13025550101", expect.any(Function));
    expect(store.get().memory.actions[0].booking).toEqual({ bookingId: 501, publicBookingNumber: "MIB-501", token: "tok-501" });
  });

  it("Claude fails after booking: the booking stays in its memory (never booked twice) and staff are told which booking", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { agent, store } = live({ runTurn: fakeTurn({ bookRaw: { n: 502, service: "standard", bedrooms: 2, bathrooms: 1 }, throwAfterBooking: true }) });
    const b = binding();
    const generate = await agent.choose(b);
    await expect(generate!(replyInput(b, conversation(["user", b.inboundText])))).rejects.toThrow("SALES_AGENT_FAILED_AFTER_BOOKING MIB-502");
    const saved = store.get().memory;
    expect(saved.turns).toEqual([{ text: 1, customer: b.inboundText, reply: null, intent: null, exchange: [] }]);
    expect(saved.actions).toEqual([expect.objectContaining({ status: "recorded", text: 1, booking: { bookingId: 502, publicBookingNumber: "MIB-502", token: "tok-502" } })]);
    expect(saved.actions[0].key).toContain("standard");
  });

  it("Claude fails with nothing booked: the existing holding text path (an error)", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const runTurn = vi.fn(async () => { throw new Error("529 overloaded"); });
    const { agent, store } = live({ runTurn: runTurn as never });
    const b = binding();
    const generate = await agent.choose(b);
    await expect(generate!(replyInput(b, conversation(["user", b.inboundText])))).rejects.toThrow(/^SALES_AGENT_ERROR 529 overloaded$/);
    expect(store.get().memory.turns[0].reply).toBeNull();
  });

  it("a request it could not book: the reply goes out and staff get a task to book it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { agent } = live({ runTurn: fakeTurn({ text: "Your booking request is in!", recordedOnly: { summary: "Standard 2 bed 1 bath, Dec 22 10:30", notBooked: "Booking by the AI is switched off" } }) });
    const b = binding();
    const generate = await agent.choose(b);
    const plan = await generate!(replyInput(b, conversation(["user", b.inboundText])));
    expect(plan.replyText).toBe("Your booking request is in!");
    expect(plan.task).toEqual({ title: "Book the customer's cleaning (the AI salesperson couldn't book it)", items: [{
      title: "Book this request and text the customer the booking confirmation with the card link: Standard 2 bed 1 bath, Dec 22 10:30. Not booked automatically: Booking by the AI is switched off",
      evidenceQuote: b.inboundText }] });
  });

  it("given up (the reply's time ran out): it never books afterwards and records no reply", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const controller = new AbortController();
    const runTurn = vi.fn(async (input: SalesAgentTurnInput) => { controller.abort(); return fakeTurn({ bookRaw: { n: 503 } })(input); });
    const { agent, store } = live({ runTurn: runTurn as never });
    const b = binding();
    const generate = await agent.choose(b, controller.signal);
    await expect(generate!(replyInput(b, conversation(["user", b.inboundText])))).rejects.toThrow("CANCELLED");
    expect(store.get().memory.actions).toEqual([]);
    expect(store.get().memory.turns[0].reply).toBeNull();
  });

  it("booking uses the text-booking switch and the pause check by default (no phone-call switch)", () => {
    const source = read("server/instinct/salesAgent/live.ts");
    expect(source).toContain('getSetting(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING, "true")).trim() === "false") return false;');
    expect(source).toContain("return !await (await import(\"../conversationPause\")).isInstinctPausedSafely(db, phone);");
    expect(source).toContain("if (signal?.aborted) return false;");
  });
});

describe("the conversation as the salesperson reads it", () => {
  it("customer and our texts in order; notes and empty texts are left out", () => {
    expect(salesHistory([{ role: "assistant", content: "Hi!" }, { role: "system", content: "note" }, { role: "user", content: " Hello " },
      { role: "admin", content: "Staff here" }, { role: "customer", content: "" }, null, { role: "office", content: "Office" }]))
      .toEqual([{ from: "agent", text: "Hi!" }, { from: "customer", text: "Hello" }, { from: "agent", text: "Staff here" }, { from: "agent", text: "Office" }]);
    expect(salesHistory("nope")).toEqual([]);
  });

  it("first text it answers mid-conversation: the earlier exchange is added (our opening stays with the agent)", () => {
    const history = salesHistory(conversation(["assistant", "Hi Rosa!"], ["user", "How much?"], ["assistant", "It's $239."], ["user", "Can you do Friday?"]));
    const memory = withUnseenTexts(emptyMemory(), history, 0);
    expect(memory.turns).toEqual([{ text: 1, customer: "How much?", reply: "[LeadFlow note: our team texted the customer:] It's $239.", intent: null, exchange: [] }]);
  });

  it("later: its own reply as sent is not repeated; staff texts and unanswered customer texts are added", () => {
    const stored = emptyMemory();
    stored.turns.push({ text: 1, customer: "How much?", reply: "It's $239.", intent: null, exchange: [] });
    const history = salesHistory(conversation(["user", "How much?"], ["assistant", "It's  $239."], ["user", "hmm"], ["admin", "Hi, this is Maria from the office"],
      ["user", "ok thanks Maria"], ["user", "Can you do Friday?"]));
    const memory = withUnseenTexts(stored, history, 1);
    expect(memory.turns.map(t => [t.customer, t.reply])).toEqual([["How much?", "It's $239."],
      ["hmm", "[LeadFlow note: our team texted the customer:] Hi, this is Maria from the office"], ["ok thanks Maria", null]]);
    expect(stored.turns).toHaveLength(1); // the stored memory itself is not changed
  });

  it("nothing new: unchanged", () => {
    const stored = emptyMemory();
    stored.turns.push({ text: 1, customer: "How much?", reply: "It's $239.", intent: null, exchange: [] });
    const history = salesHistory(conversation(["user", "How much?"], ["assistant", "It's $239."], ["user", "Friday?"]));
    expect(withUnseenTexts(stored, history, 1).turns).toHaveLength(1);
  });
});

describe("one conversation at a time", () => {
  it("a second text waits for the first to finish", async () => {
    const order: string[] = [];
    const first = await acquireSalesAgentLock("k", undefined, 5_000);
    const second = acquireSalesAgentLock("k", undefined, 5_000).then(release => { order.push("second"); return release; });
    await new Promise(resolve => setTimeout(resolve, 30));
    order.push("first done"); first();
    (await second)();
    expect(order).toEqual(["first done", "second"]);
  });
  it("waits at most the limit; other conversations never wait", async () => {
    await acquireSalesAgentLock("k", undefined, 5_000);
    const started = Date.now();
    (await acquireSalesAgentLock("other", undefined, 5_000))();
    expect(Date.now() - started).toBeLessThan(100);
    (await acquireSalesAgentLock("k", undefined, 50))();
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });
  it("a cancelled text stops waiting", async () => {
    await acquireSalesAgentLock("k", undefined, 5_000);
    const controller = new AbortController();
    const waiting = acquireSalesAgentLock("k", controller.signal, 5_000);
    controller.abort();
    await expect(waiting).rejects.toThrow("CANCELLED");
  });
});

describe("its own bookings count as new only while no card is saved (the existing replace rule)", () => {
  const NAME = "Instinct · AI SMS";
  const base = { id: 1, status: "needs_attention", bookedByAgentName: NAME, paymentStatus: "not_started" };
  const profile = { bookingId: 1, paymentStatus: "setup_pending", stripePaymentMethodId: null, authorizedAt: null, capturedAt: null };
  it("untouched", () => { expect(untouchedOwnBooking(base, profile, NAME)).toBe(true); });
  it.each([
    ["card saved", base, { ...profile, stripePaymentMethodId: "pm_1" }], ["authorized", base, { ...profile, authorizedAt: 5 }],
    ["captured", base, { ...profile, capturedAt: 5 }], ["paid", { ...base, paymentStatus: "authorized" }, profile],
    ["confirmed", { ...base, status: "confirmed" }, profile], ["someone else's", { ...base, bookedByAgentName: "Staff" }, profile], ["no profile", base, undefined],
  ])("not untouched: %s", (_label, b, p) => { expect(untouchedOwnBooking(b as never, p as never, NAME)).toBe(false); });
  it("the existing rule it mirrors (smsQuoteBooking's replaceable) is unchanged", () => {
    const source = read("server/instinct/smsQuoteBooking.ts");
    expect(source).toContain(`function replaceable(booking: typeof bookings.$inferSelect, profile: typeof bookingPaymentProfiles.$inferSelect | undefined): boolean {
  return booking.status === "needs_attention" && booking.bookedByAgentName === INSTINCT_BOOKING_AGENT_NAME
    && NO_CARD.has(booking.paymentStatus) && !!profile && NO_CARD.has(profile.paymentStatus) && !profile.stripePaymentMethodId && !profile.authorizedAt && !profile.capturedAt;`);
    expect(source).toContain('const NO_CARD = new Set(["not_started", "setup_pending", "failed"]);');
    expect(source).toContain('const CLOSED = new Set(["cancelled", "expired"]);');
  });
});

describe("wiring in the existing text service", () => {
  const app = read("server/instinct/claudeCustomerSmsApplication.ts");
  it("decided inside generate, within the holding-text wrapper, after the pause check; the existing generator otherwise", () => {
    expect(app).toContain("withHoldingReply(binding.inboundText, signal, async () => createClaudeCustomerSmsGeneratorWithReply<import(\"../../shared/claudeCustomerTasks\").CustomerReplyPlan>(await salesAgent.choose(binding, signal) ?? createSmsBookingQuoteReplyGenerator({");
    expect(app.indexOf("isInstinctPausedSafely(db, input.fromPhone)")).toBeLessThan(app.indexOf("createLiveSalesAgent(db)"));
    expect(app.match(/salesAgent\.choose\(/g)).toHaveLength(1);
  });
  it("released after the send, before the existing follow-on steps; staff pause during writing still applies", () => {
    expect(app).toMatch(/  finally \{\n    \/\/ The new salesperson[^\n]*\n    await salesAgent\.finish\(result\?\.outcome\);\n    \/\/ Autonomous booking actions/);
    expect(app).toContain("staffHandling: {\n      isPaused: async phone => {");
  });
  it("the memory row is hidden like the existing quote state (its own action, the instinct_sms channel)", () => {
    const source = read("server/instinct/salesAgent/live.ts");
    expect(source).toContain('export const SALES_AGENT_MEMORY_ACTION = "sales_agent_memory";');
    expect(source).toContain('export const SALES_AGENT_MEMORY_CHANNEL = "instinct_sms";');
    expect(read("server/instinct/smsBookingQuoteStore.ts")).toContain('export const SMS_BOOKING_QUOTE_CHANNEL = "instinct_sms";');
    expect(salesAgentMemoryKey({ sessionId: 1, customerPhone: "+13025550101", receivingPhoneNumberId: "PN" })).toMatch(/^sales-agent:v1:[a-f0-9]{64}$/);
  });
});
