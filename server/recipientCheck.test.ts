/**
 * Recipient check (owner-approved 2027-01-01, "Build the recipient verification safeguard now"): an AI teammate never texts,
 * calls, emails or changes anything for a number or email that isn't the person's. Offline, invented people and numbers,
 * fakes only: nothing is ever sent or dialled. The check is in the tools, so it is the same for Haiku, Sonnet and Opus.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const NORA_PHONE = "+12025550122";
const fakes = vi.hoisted(() => ({ sendSms: vi.fn(), append: vi.fn(), callerSession: vi.fn(), inserted: [] as Record<string, unknown>[],
  groupDeps: null as null | Record<string, unknown> }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./instinct/callInstinctParity", () => ({ callerSession: fakes.callerSession }));
vi.mock("./bookingPaymentLink", () => ({ createPaymentLink: async () => ({ token: "tok-invented", url: "https://pay.example.test/x", customerName: "Nora Fictional", customerPhone: NORA_PHONE, message: "Hi Nora" }),
  sendPaymentLink: vi.fn(async () => ({ sent: true })) }));
vi.mock("./maya/paymentLinkRepeat", () => ({ recentCardLinkText: async () => null }));
vi.mock("./instinct/conversationPause", async (original) => ({ ...(await original<typeof import("./instinct/conversationPause")>()), isInstinctPausedSafely: async () => false }));
// The live group text sender reads the database; here it reads the fakes the test sets.
vi.mock("./maya/recipientCheck", async (original) => {
  const real = await original<typeof import("./maya/recipientCheck")>();
  return { ...real, groupRecipientStillVerified: (ctx: never, input: never) =>
    real.groupRecipientStillVerified({ ...(ctx as object), deps: fakes.groupDeps ?? (ctx as { deps?: object }).deps ?? {} } as never, input) };
});

import { aiSender, createRecipientCheck, conversationCounts, groupRecipientStillVerified, phonesIn, sameName, stillVerified, storedForms, usPhone,
  type RecipientDeps, type RecipientRecord, type ThreadRow } from "./maya/recipientCheck";
import { createMayaTools } from "./maya/tools";
import { cardSendItem } from "./maya/cardSends";
import { liveGroupTextDeps } from "./groupTextLive";
import type { ChatRow, Teammate } from "./maya/chat";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
const NOW = Date.parse("2027-01-01T06:39:00Z");
const CASEY = "+12025550111", NORA = "+12025550122", INVENTED = "+12025550199";
const staff = (id: number, body: string): ThreadRow => ({ id, authorName: "Jo Park", authorRole: "office", quickAction: null, body, metadata: null });
const agent = (id: number, body: string): ThreadRow => ({ id, authorName: "Maya", authorRole: "agent", quickAction: null, body, metadata: null });
const records: Record<string, RecipientRecord[]> = {
  "2025550111": [{ source: "booking", id: 41, name: "Casey Lark" }],
  "2025550122": [{ source: "booking", id: 42, name: "Nora Fictional" }],
};
const byKey: Record<string, RecipientRecord> = {
  "booking:41": { source: "booking", id: 41, name: "Casey Lark", phone: "(202) 555-0111", email: "casey@example.test" },
  "booking:42": { source: "booking", id: 42, name: "Nora Fictional", phone: "2025550122", email: "nora@example.test" },
  "cleaner:7": { source: "cleaner", id: 7, name: "Dana Reyes", phone: "+1 202 555 0133", email: null },
};
function fakeDeps(thread: ThreadRow[] = [], extra: Partial<RecipientDeps> = {}): Partial<RecipientDeps> & { calls: { phone: number } } {
  const calls = { phone: 0 };
  return {
    calls,
    thread: async () => thread,
    phoneRecords: async (_db, ten) => { calls.phone += 1; return records[ten] ?? []; },
    emailRecords: async (_db, email) => email === "casey@example.test" ? [{ source: "booking", id: 41, name: "Casey Lark" }] : [],
    recordByKey: async (_db, key) => byKey[key] ?? null,
    customerWrote: async () => false,
    ...extra,
  };
}
const check = (thread: ThreadRow[] = [], extra: Partial<RecipientDeps> = {}) =>
  createRecipientCheck({ db: {}, messageId: 500, rootId: null, deps: fakeDeps(thread, extra) });

beforeEach(() => {
  vi.clearAllMocks();
  fakes.inserted.length = 0;
  fakes.groupDeps = null;
  fakes.sendSms.mockResolvedValue({ success: true, messageId: "MSG_INVENTED" });
  fakes.append.mockResolvedValue(undefined);
  fakes.callerSession.mockResolvedValue({ id: 601, name: "Casey Lark" });
});

describe("whose number it is (the check itself)", () => {
  it("a record key: the number comes from the record, never from the AI", async () => {
    expect(await check().phone({ record: "booking:41", name: "Casey" })).toEqual({ ok: true, value: CASEY, name: "Casey Lark", basis: "record" });
    const other = await check().phone({ record: "booking:41", phone: INVENTED, name: "Casey" });
    expect(other).toMatchObject({ ok: false, error: expect.stringContaining("isn't the one on booking:41") });
    expect(await check().phone({ record: "booking:42", name: "Casey Lark" })).toMatchObject({ ok: false, error: expect.stringContaining("is Nora Fictional, not Casey Lark") });
    expect(await check().phone({ record: "booking:999", name: "Casey" })).toMatchObject({ ok: false, error: expect.stringContaining("No LeadFlow record") });
    expect(await check().phone({ record: "customer 41", name: "Casey" })).toMatchObject({ ok: false, error: expect.stringContaining("isn't a LeadFlow record key") });
  });
  it("a number on record under the person's name passes; an invented one or someone else's doesn't", async () => {
    expect(await check().phone({ phone: "(202) 555-0111", name: "Casey" })).toMatchObject({ ok: true, value: CASEY, basis: "record" });
    expect(await check().phone({ phone: INVENTED, name: "Casey Lark" })).toMatchObject({ ok: false, error: expect.stringContaining("isn't on any LeadFlow record") });
    expect(await check().phone({ phone: NORA, name: "Casey Lark" })).toMatchObject({ ok: false, error: expect.stringContaining("is on record for Nora Fictional, not Casey Lark") });
  });
  it("no name and no record key (loosened, owner 2027-01-01): a number on any record is used; an invented one still isn't", async () => {
    const deps = fakeDeps();
    const result = await createRecipientCheck({ db: {}, messageId: 500, rootId: null, deps }).phone({ phone: CASEY });
    expect(result).toEqual({ ok: true, value: CASEY, name: "Casey Lark", basis: "record" });
    expect(deps.calls.phone).toBe(1);
    expect(await check().phone({ phone: INVENTED })).toMatchObject({ ok: false, error: expect.stringContaining("isn't on any LeadFlow record") });
    expect(await check().email({ email: "casey@example.test" })).toMatchObject({ ok: true, value: "casey@example.test", name: "Casey Lark" });
    expect(await check().email({ email: "nobody@example.test" })).toMatchObject({ ok: false, error: expect.stringContaining("isn't on any LeadFlow record") });
  });
  it("a caller or a team-texted number (no name saved) passes with or without a name; a named someone else still blocks", async () => {
    const CALLER = "+12025550177";
    const caller = { phoneRecords: async (_db: unknown, ten: string) => ten === "2025550177" ? [{ source: "caller", id: 9, name: null }] : records[ten] ?? [] };
    expect(await check([], caller).phone({ phone: "(202) 555-0177" })).toEqual({ ok: true, value: CALLER, name: null, basis: "record" });
    expect(await check([], caller).phone({ phone: "(202) 555-0177", name: "Robin Vale" })).toEqual({ ok: true, value: CALLER, name: "Robin Vale", basis: "record" });
    // A named record for another person plus a nameless caller row: the number is someone else's, so it is refused.
    const mixed = { phoneRecords: async () => [{ source: "caller", id: 9, name: null }, { source: "booking", id: 42, name: "Nora Fictional" }] };
    expect(await check([], mixed).phone({ phone: "(202) 555-0177", name: "Robin Vale" })).toMatchObject({ ok: false, error: expect.stringContaining("is on record for Nora Fictional, not Robin Vale") });
    expect(await check([], mixed).phone({ phone: "(202) 555-0177", name: "Nora" })).toMatchObject({ ok: true, name: "Nora Fictional" });
  });
  it("a number a person on the team wrote in the chat is theirs to use (even with no record)", async () => {
    expect(await check([staff(500, "@Maya text Robin at (202) 555-0199 please")]).phone({ phone: INVENTED, name: "Robin Vale" }))
      .toMatchObject({ ok: true, value: INVENTED, basis: "staff" });
  });
  it("what an AI wrote never counts: not its messages, not its earlier posts", async () => {
    const thread = [agent(499, "Casey's number is 202-555-0199"), { ...staff(498, "her number is 202-555-0199"), authorName: "Grant" }];
    expect(await check(thread).phone({ phone: INVENTED, name: "Casey Lark" })).toMatchObject({ ok: false });
  });
  it("the card's own customer (as LeadFlow saved it) passes; a different name on that number doesn't", async () => {
    const card: ThreadRow = { ...agent(400, "New text from a customer"), metadata: JSON.stringify({ task: { customerName: "Casey Lark", customerPhone: "2025550111" } }) };
    const onCard = (name: string) => createRecipientCheck({ db: {}, messageId: 500, rootId: 400, deps: fakeDeps([card]) }).phone({ phone: CASEY, name });
    expect(await onCard("Casey")).toMatchObject({ ok: true, basis: "card" });
    expect(await onCard("Nora Fictional")).toMatchObject({ ok: false, error: expect.stringContaining("this card's customer, Casey Lark, not Nora Fictional") });
  });
  it("a number outside the US: calls only, and only when someone on the team wrote it here", async () => {
    expect(await check().phone({ phone: "+44 20 7946 0958", name: "Jo Park" })).toMatchObject({ ok: false, error: "That isn't a US phone number." });
    expect(await check().phone({ phone: "+44 20 7946 0958", name: "Jo Park", international: true })).toMatchObject({ ok: false, error: expect.stringContaining("outside the US") });
    expect(await check([staff(500, "call Jo on +44 20 7946 0958")]).phone({ phone: "+44 20 7946 0958", name: "Jo Park", international: true }))
      .toMatchObject({ ok: true, value: "+442079460958", basis: "staff" });
  });
  it("when the records can't be read, nothing is done", async () => {
    const broken = check([], { phoneRecords: async () => { throw new Error("db down"); } });
    expect(await broken.phone({ phone: CASEY, name: "Casey" })).toMatchObject({ ok: false, error: expect.stringContaining("couldn't check") });
  });
  it("emails: the same rules", async () => {
    expect(await check().email({ email: "Casey <casey@example.test>", name: "Casey Lark" })).toMatchObject({ ok: true, value: "casey@example.test" });
    expect(await check().email({ email: "casey.lark@example.test", name: "Casey Lark" })).toMatchObject({ ok: false, error: expect.stringContaining("Don't guess emails") });
    expect(await check().email({ email: "casey@example.test", name: "Nora Fictional" })).toMatchObject({ ok: false, error: expect.stringContaining("not Nora Fictional") });
    expect(await check().email({ record: "booking:42", name: "Nora" })).toMatchObject({ ok: true, value: "nora@example.test", basis: "record" });
    expect(await check([staff(500, "her email is robin@example.test")]).email({ email: "robin@example.test", name: "Robin Vale" })).toMatchObject({ ok: true, basis: "staff" });
  });
  it("new contact details: only what the customer sent us or the team wrote, never a guess", async () => {
    expect(await check().newContact({ value: "casey.new@example.test", customerPhone: CASEY })).toMatchObject({ ok: false, error: expect.stringContaining("never a guess") });
    expect(await check([staff(500, "update her email to casey.new@example.test")]).newContact({ value: "casey.new@example.test", customerPhone: CASEY })).toMatchObject({ ok: true });
    expect(await check([], { customerWrote: async () => true }).newContact({ value: "casey.new@example.test", customerPhone: CASEY })).toMatchObject({ ok: true });
  });
  it("name matching, phone reading and the conversations that count", () => {
    expect(sameName("Casey", "Casey Lark")).toBe(true);
    expect(sameName("Mrs. Lark", "Casey Lark")).toBe(true);
    expect(sameName("Rita", "Team Rita & Jo")).toBe(true);
    expect(sameName("the customer", "Casey Lark")).toBe(false);
    expect(sameName("Nora Fictional", "Casey Lark")).toBe(false);
    expect(phonesIn("call (202) 555-0111 or 1-202-555-0122")).toEqual([CASEY, NORA]);
    expect(usPhone("555-0111")).toBeNull();
    expect(storedForms("2025550111")).toContain("(202) 555-0111");
    expect(conversationCounts(JSON.stringify([{ role: "assistant", content: "Hi" }]))).toBe(false); // nobody known wrote (no sender)
    expect(conversationCounts(JSON.stringify([{ role: "assistant", senderName: "Instinct", content: "Hi" }]))).toBe(false); // only an AI wrote
    expect(conversationCounts(JSON.stringify([{ role: "assistant", senderName: "Madison (automatic follow-up)", content: "Hi" }]))).toBe(false);
    // A person on our team texted them (Command chat, or the Quo app: the staff name, or "OpenPhone" when it couldn't be matched).
    expect(conversationCounts(JSON.stringify([{ role: "assistant", senderName: "Jo Park", content: "Here's your quote" }]))).toBe(true);
    expect(conversationCounts(JSON.stringify([{ role: "assistant", senderName: "OpenPhone", content: "Here's your quote" }]))).toBe(true);
    expect(conversationCounts(JSON.stringify([{ role: "assistant", senderName: "Maya", content: "Hi" }, { role: "assistant", senderName: "Jo Park", content: "Hi again" }]))).toBe(true);
    expect([aiSender("Instinct"), aiSender("LeadFlow AI"), aiSender("Jade"), aiSender("Maya"), aiSender(""), aiSender("Jo Park"), aiSender("OpenPhone")])
      .toEqual([true, true, true, true, true, false, false]);
    expect(conversationCounts(JSON.stringify([{ role: "assistant", senderName: "Maya", content: "Hi" }, { role: "user", content: "yes" }]))).toBe(false); // an AI teammate started it
    expect(conversationCounts(JSON.stringify([{ role: "user", content: "Hi, can I book?" }]))).toBe(true);
  });
});

const message: ChatRow = { id: 500, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office",
  body: "@Maya text Casey Lark that the team is on the way", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const db = { transaction: vi.fn(async (work: (t: unknown) => unknown) => work({ execute: vi.fn(async () => [[]]) })), execute: vi.fn(async () => [[]]) };
const tools = (thread: ThreadRow[] = [], extra: Record<string, unknown> = {}) =>
  createMayaTools(db, message, { nowMs: () => NOW, recipients: fakeDeps(thread), ...extra });

describe("the 1:39 case, replayed: an invented number, then the real one", () => {
  it("the invented number is refused and nothing goes out; the looked-up record key sends exactly one text, to the record's number", async () => {
    const { run } = await tools();
    const guessed = await run("text_customer", { phone: "(202) 555-0199", customerName: "Casey Lark", text: "Hi Casey, the team is on the way!" });
    expect(guessed.action).toMatchObject({ tool: "text_customer", ok: false });
    expect(JSON.stringify(guessed.output)).toContain("Don't guess numbers");
    expect(fakes.sendSms).not.toHaveBeenCalled();
    expect(fakes.append).not.toHaveBeenCalled();
    expect(fakes.callerSession).not.toHaveBeenCalled(); // no conversation is made for a number that didn't check out
    const real = await run("text_customer", { record: "booking:41", customerName: "Casey Lark", text: "Hi Casey, the team is on the way!" });
    expect(real.action).toMatchObject({ tool: "text_customer", ok: true });
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    expect(fakes.sendSms).toHaveBeenCalledWith(expect.objectContaining({ to: CASEY }));
  });
  it("the same for every model: the check is in the tool runner, not the instructions (one runner for Haiku, Sonnet and Opus)", () => {
    const chat = read("maya/chat.ts");
    expect(chat).not.toMatch(/recipients?\W+.*haiku/i);
    expect(read("maya/tools.ts")).toContain("const recipients: RecipientCheck = createRecipientCheck(recipientContext);");
  });
});

describe("every action that reaches a person is checked before it runs", () => {
  const phoneTools: Array<[string, Record<string, unknown>]> = [
    ["change_booking", { title: "Move", bookingAction: { type: "reschedule" } }],
    ["preferred_team", { team: "Rita & Jo" }],
    ["dont_send_team", { team: "Rita & Jo" }],
    ["get_eta", {}],
    ["create_task", { title: "Call back", items: ["Call back about the visit"] }],
  ];
  for (const [tool, input] of phoneTools) {
    it(`${tool}: an invented number does nothing (no conversation made, nothing sent)`, async () => {
      const { run } = await tools();
      const result = await run(tool, { ...input, phone: "2025550199", customerName: "Casey Lark" });
      expect(result.action?.ok).toBe(false);
      expect(JSON.stringify(result.output)).toContain("isn't on any LeadFlow record");
      expect(fakes.callerSession).not.toHaveBeenCalled();
      expect(fakes.sendSms).not.toHaveBeenCalled();
    });
  }
  it("book_cleaning: the same, by the customer's name", async () => {
    const { run } = await tools();
    const result = await run("book_cleaning", { phone: "2025550199", name: "Casey Lark", date: "2027-01-05", time: "10:00" });
    expect(result.action?.ok).toBe(false);
    expect(fakes.callerSession).not.toHaveBeenCalled();
  });
  it("email_customer: an invented email is refused before anything is sent", async () => {
    const { run } = await tools();
    const result = await run("email_customer", { email: "casey.lark@example.test", customerName: "Casey Lark", subject: "Hi", text: "Hello there" });
    expect(result.action?.ok).toBe(false);
    expect(JSON.stringify(result.output)).toContain("Don't guess emails");
  });
  it("text_team by phone: a cleaner name that isn't that cleaner's is refused; the right name is texted", async () => {
    const cleanerDb = { ...db, select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ name: "Dana Reyes" }] }) }) }) };
    const { run } = await createMayaTools(cleanerDb, message, { nowMs: () => NOW, recipients: fakeDeps() });
    const wrong = await run("text_team", { phone: "2025550133", cleanerName: "Jo Park", text: "Running late?" });
    expect(wrong.action?.ok).toBe(false);
    expect(JSON.stringify(wrong.output)).toContain("that number is Dana Reyes's, not Jo Park's");
    expect(fakes.sendSms).not.toHaveBeenCalled();
    const right = await run("text_team", { phone: "2025550133", cleanerName: "Dana", text: "Running late?" });
    expect(right.action?.ok).toBe(true);
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
  });
  it("send_payment_link: goes to the booking's own phone; a booking that isn't the person named is refused", async () => {
    const { sendPaymentLink } = await import("./bookingPaymentLink");
    const { run } = await tools();
    const wrong = await run("send_payment_link", { bookingId: 42, customerName: "Casey Lark" });
    expect(wrong.action?.ok).toBe(false);
    expect(JSON.stringify(wrong.output)).toContain("is Nora Fictional's, not Casey Lark's");
    expect(sendPaymentLink).not.toHaveBeenCalled();
    const right = await run("send_payment_link", { bookingId: 42, customerName: "Nora" });
    expect(sendPaymentLink).toHaveBeenCalledTimes(1);
    expect(right.action?.tool).toBe("send_payment_link");
  });
  it("group_text: a named customer whose number isn't theirs is left out, not texted", () => {
    const src = read("maya/tools.ts");
    expect(src).toContain("const checked = await recipients.phone({ phone: raw, record: one?.record, name: who });");
  });
  it("invoice_setup: the email (and a phone, if given) are checked before the invoice is set up", () => {
    const src = read("maya/tools.ts");
    expect(src).toContain("const toEmail = await recipients.email({ email: input.email, record: input.record, name: input.name });");
  });
});

describe("queued and waiting actions are checked again when they run", () => {
  const felix: Teammate = { name: "Felix", role: "Operations", channel: "operations", place: "the Operations board" };
  const postDb = () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    insert: () => ({ values: async (row: Record<string, unknown>) => { fakes.inserted.push(row); return [{ insertId: 900 }]; } }),
  });
  const callInput = { record: "booking:41", phone: CASEY, personName: "Casey Lark", about: "the team running late", instructions: "Let Casey know the team is running late.", who: "customer" };
  it("a call: placed after the reply when the number still checks out", async () => {
    const place = vi.fn(async () => ({ vapiCallId: "call-invented-1" }));
    const { run, afterReply } = await createMayaTools(postDb(), { ...message, channel: "operations" }, { nowMs: () => NOW, teammate: felix,
      post: { broadcast: vi.fn(), push: vi.fn() }, calls: { place, watch: vi.fn(), pretend: false }, recipients: fakeDeps() });
    expect((await run("call_person", callInput)).action?.ok).toBe(true);
    await afterReply();
    expect(place).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ phone: CASEY }), "Felix");
  });
  it("a call whose record changed before it was placed: nobody is dialled, and the teammate says why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let reads = 0;
    const recipients = fakeDeps([], { recordByKey: async (_db, key) => (reads++ === 0 ? byKey[key] : { ...byKey[key], phone: NORA }) });
    const place = vi.fn(async () => ({ vapiCallId: "call-invented-2" }));
    const { run, afterReply } = await createMayaTools(postDb(), { ...message, channel: "operations" }, { nowMs: () => NOW, teammate: felix,
      post: { broadcast: vi.fn(), push: vi.fn() }, calls: { place, watch: vi.fn(), pretend: false }, recipients });
    expect((await run("call_person", { ...callInput, phone: undefined })).action?.ok).toBe(true);
    await afterReply();
    warn.mockRestore();
    expect(place).not.toHaveBeenCalled();
    expect(String(fakes.inserted[0]?.body)).toContain("Not called");
  });
  it("stillVerified runs the whole check again", async () => {
    expect(await stillVerified({ db: {}, messageId: 500, rootId: null, deps: fakeDeps() }, { phone: CASEY, name: "Casey Lark" })).toMatchObject({ ok: true });
    expect(await stillVerified({ db: {}, messageId: 500, rootId: null, deps: fakeDeps() }, { phone: INVENTED, name: "Casey Lark" })).toMatchObject({ ok: false });
  });
  it("a message waiting on a card: a number that isn't theirs can't be put on the card", async () => {
    const waiting = await cardSendItem({}, { metadata: null }, "text_customer", { phone: INVENTED, customerName: "Casey Lark", text: "Hi Casey" }, [], check());
    expect(typeof waiting).toBe("string");
    expect(waiting).toContain("isn't on any LeadFlow record");
    const ok = await cardSendItem({}, { metadata: null }, "text_customer", { phone: CASEY, customerName: "Casey Lark", text: "Hi Casey" }, [], check());
    expect(ok).toMatchObject({ tool: "text_customer", text: "Hi Casey" });
  });
  it("a card's waiting message is sent by the click through the same tools (so the click checks again)", () => {
    expect(read("maya/cardSends.ts")).toContain("createCardSends(db, card, () => tools.attached?.() ?? [], tools.recipients)");
  });
  it("a group text: each person is checked again just before their text goes out; not sent otherwise", async () => {
    fakes.groupDeps = fakeDeps();
    const send = liveGroupTextDeps({}).send;
    const group = { id: 1, channel: "command", requestMessageId: 500, cardMessageId: null, agent: "Maya", requestedBy: "Jo Park" } as never;
    const refused = await send(INVENTED, "Hi", "Casey Lark", group);
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("Not sent") });
    expect(fakes.sendSms).not.toHaveBeenCalled();
    await send(CASEY, "Hi", "Casey Lark", group).catch(() => undefined);
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    expect(fakes.sendSms).toHaveBeenCalledWith(expect.objectContaining({ to: CASEY }));
  });
  it("a group text person listed with no name: any record holding the number, or the team gave it", async () => {
    const ctx = { db: {}, messageId: 500, rootId: null };
    expect(await groupRecipientStillVerified({ ...ctx, deps: fakeDeps() }, { phone: CASEY, name: null })).toMatchObject({ ok: true });
    expect(await groupRecipientStillVerified({ ...ctx, deps: fakeDeps() }, { phone: INVENTED, name: null })).toMatchObject({ ok: false });
    expect(await groupRecipientStillVerified({ ...ctx, deps: fakeDeps([staff(500, "add 202-555-0199")]) }, { phone: INVENTED, name: null })).toMatchObject({ ok: true });
  });
});

describe("customer details saved from a card", () => {
  it("only on the card's customer's booking, and a new email only from the customer or the team", () => {
    const src = read("maya/followThroughTools.ts");
    expect(src).toContain("isn't this card's customer's booking");
    expect(src).toContain(".newContact({ value: newEmail, customerPhone: cardPhone ?? bookingPhone })");
  });
});

describe("what stayed the same", () => {
  it("no model routing changed and no new AI call: the check makes no request to any AI", () => {
    const src = read("maya/recipientCheck.ts");
    expect(src).not.toMatch(/anthropic|messages\.create|callModel/i);
  });
  it("callers are read from the call tables, last, only when no record holds the number", () => {
    const source = read("maya/recipientCheck.ts");
    for (const table of ["voice_calls", "missed_calls", "callback_tasks", "openphone_call_recordings"]) expect(source).toContain(`table: "${table}"`);
    expect(source).toContain("for (const one of CALL_TABLES) {\n      if (found.length) break;");
  });
  it("the tools' required inputs are unchanged (record is optional, so existing flows keep working)", async () => {
    const { definitions } = await tools();
    const text = definitions.find((tool) => tool.name === "text_customer")!;
    expect((text.input_schema as { required?: string[] }).required).not.toContain("record");
    expect(Object.keys((text.input_schema as { properties: object }).properties)).toContain("record");
  });
});
