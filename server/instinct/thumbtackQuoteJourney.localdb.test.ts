// Thumbtack lead → text conversation → quote → booking (owner, 2026-12-08), on a real local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1). Invented data. Nothing is sent: the Thumbtack first text goes to a fake sender,
// Instinct's answers are scripted (no AI call), and the quote store never sends. Skipped otherwise.
//
// The real parts: the Thumbtack first-response intake and its saved request, the records reader, the SMS quote generator,
// the quote check, the quote store with its booking step and payment link.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq, sql } from "drizzle-orm";
import { bookings } from "../../drizzle/schema";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "../knowledgeBase";
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import type { ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";
import { HOLDING_REPLY_TEXT } from "./lenientReply";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const LINE = "PN-synthetic-thumbtack-journey", BUSINESS = "+12028885362";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
let leadSeq = 0;

/** A Thumbtack lead as Thumbtack sends it (invented). */
function thumbtackPayload(phone: string, negotiationId: string) {
  return { event: { eventType: "NegotiationCreatedV4", webhookID: `delivery-${negotiationId}`, triggeredAt: new Date().toISOString() },
    data: { negotiationID: negotiationId, createdAt: new Date().toISOString(), customer: { firstName: "Rosa", lastName: "Prueba", phone },
      request: { category: { name: "House Cleaning" }, description: "Standard cleaning please. We have a friendly dog.",
        location: { address1: "45 Invented Lane", city: "Testville", state: "DE", zipCode: "19901" },
        details: [{ question: "Home size", answer: "2 bedrooms and 2 bathrooms" }, { question: "Cleaning type", answer: "Standard cleaning" },
          { question: "Frequency", answer: "One time" }] } } };
}

/** Real intake: the capture is saved, then the real Thumbtack first-response service claims it, writes Instinct's first
 * text (scripted) and "sends" it to a fake sender. Returns the new conversation. */
async function thumbtackLeadArrives() {
  const n = ++leadSeq, phone = `+1302558${String(1000 + n)}`, negotiationId = `neg-journey-${n}-${Date.now()}`;
  const startAt = Date.now() - 60_000;
  await pool.query("INSERT INTO webhook_events (source, event_type, event_id, from_phone, to_phone, raw_payload, processed, created_at) VALUES ('thumbtack', 'NegotiationCreatedV4', ?, NULL, NULL, ?, 0, NOW())",
    [negotiationId, JSON.stringify(thumbtackPayload(phone, negotiationId))]);
  const [[capture]] = await pool.query("SELECT id FROM webhook_events WHERE event_id = ?", [negotiationId]) as any;
  const { createClaudeThumbtackFirstResponseService } = await import("./claudeThumbtackFirstResponse");
  const { createClaudeThumbtackFirstResponseStore } = await import("./claudeThumbtackFirstResponseStore");
  const firstText = "Hi Rosa! Thanks for your Thumbtack request for a standard cleaning of your 2 bed / 2 bath home. What day and time work, how dirty is it from 1 to 10, and would you like any extras?";
  const sent: string[] = [];
  await createClaudeThumbtackFirstResponseService({
    config: () => ({ startAt, fromNumberId: LINE }),
    store: createClaudeThumbtackFirstResponseStore(db, () => "180"),
    generate: async input => ({ kind: "initial_lead" as const, requestId: input.requestId, sessionId: input.sessionId, customerPhone: input.customerPhone,
      contextHash: "a".repeat(64), replyText: firstText, mode: "review_only" as const, smsSent: false as const, actionsExecuted: false as const,
      agentId: "scripted", agentSessionId: "scripted" }),
    send: async message => { sent.push(message.content); return { success: true, messageId: `fake-first-${n}` }; },
  })(Number(capture.id));
  expect(sent).toEqual([firstText]);
  const [[session]] = await pool.query("SELECT id FROM conversation_sessions WHERE leadPhone = ? AND leadSource = 'thumbtack'", [phone]) as any;
  return { sessionId: Number(session.id), phone, firstText };
}

/** One customer text through the real generator (Instinct's answer scripted from the turns it is shown) and the real
 * quote store. `answer` gets the model's view of the conversation and returns Instinct's answer. */
async function customerTexts(lead: { sessionId: number; phone: string }, text: string, answer: (turns: any[]) => Record<string, unknown>, n: number) {
  const providerMessageId = `journey-${lead.sessionId}-${n}`;
  await pool.query("UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(? AS JSON)) WHERE id = ?",
    [JSON.stringify({ role: "user", content: text, ts: Date.now(), opMsgId: providerMessageId, receivingPhoneNumberId: LINE }), lead.sessionId]);
  const [[row]] = await pool.query("SELECT messageHistory FROM conversation_sessions WHERE id = ?", [lead.sessionId]) as any;
  const originalConversation = typeof row.messageHistory === "string" ? JSON.parse(row.messageHistory) : row.messageHistory;
  const binding = { sessionId: lead.sessionId, fromPhone: lead.phone, receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS, providerMessageId,
    inboundText: text, createdAt: Date.now() - 1, receivedAt: Date.now(), customerName: "Rosa Prueba", historyHash: "synthetic" } as ClaudeCustomerSmsGenerationBinding;
  const { createSmsBookingQuoteStore } = await import("./smsBookingQuoteStore");
  const { createSmsBookingQuoteReplyGenerator } = await import("./smsBookingQuoteGeneration");
  const { createSmsBookingQuotePlanPreparer } = await import("./smsBookingQuoteApplication");
  const { createSmsCustomerRecordsReader, readThumbtackRequest } = await import("./smsCustomerRecords");
  const { projectVoiceCustomerBookingContext } = await import("./voiceCustomerBookingContext");
  const store = createSmsBookingQuoteStore(db, { bookNewCustomers: async () => true });
  let shown: any[] = [];
  const runner = async (options: InitialLeadDraftOptions) => {
    lastSystemPrompt = options.systemPrompt;
    shown = JSON.parse(options.userPrompt).context.originalConversation;
    return { finalSmsText: JSON.stringify(answer(shown)) };
  };
  const plan = await createSmsBookingQuoteReplyGenerator({ readKnowledge: async () => MAIDS_IN_BLACK_KNOWLEDGE_BASE, runner,
    smsBookingQuote: { readState: b => store.read(b as any) },
    readCustomerRecords: createSmsCustomerRecordsReader(db, async () => projectVoiceCustomerBookingContext({ phone: lead.phone, bookings: [], contacts: [] }),
      async () => [], async () => false, async () => null, undefined, {}, readThumbtackRequest),
  })({ incomingMessage: text, protectedIds: [providerMessageId, LINE], context: { binding, contact: { sessionId: String(lead.sessionId), displayName: "Rosa Prueba", phone: lead.phone },
    originalConversation, receivingPhoneNumberId: LINE, receivingPhoneNumber: BUSINESS, bookingContext: null } } as any);
  let booked: { bookingId: number } | null = null;
  const prepared = "smsBookingQuote" in plan
    ? await db.transaction((tx: any) => createSmsBookingQuotePlanPreparer(store, () => Date.now(), undefined, b => { booked = b; })(tx, { binding } as any, plan as any))
    : plan;
  // The reply Instinct sends becomes part of the conversation, as it does live.
  await pool.query("UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(? AS JSON)) WHERE id = ?",
    [JSON.stringify({ role: "assistant", content: prepared!.replyText, ts: Date.now() }), lead.sessionId]);
  return { reply: prepared!.replyText as string, task: prepared!.task, shown, booked: booked as { bookingId: number } | null, quote: await store.read(binding as any) };
}
let lastSystemPrompt = "";
/** A staff text typed in the Quo app, saved to the conversation exactly as the Quo webhook saves it (server/webhooks.ts
 * handleCsOutboundMessage: role "assistant" with the staff member's name). */
async function staffTextsFromQuo(lead: { sessionId: number }, text: string, senderName: string) {
  await pool.query("UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(? AS JSON)) WHERE id = ?",
    [JSON.stringify({ role: "assistant", content: text, ts: Date.now(), senderName, opMsgId: `quo-app-${lead.sessionId}-${Date.now()}` }), lead.sessionId]);
}
const cite = (turnIndex: number, quote: string) => ({ turnIndex, quote });
const requestTurn = (turns: any[]) => turns.find(turn => turn.role === "customer" && String(turn.content).startsWith("My Thumbtack request:"));
const current = (turns: any[]) => turns.at(-1);

run("Thumbtack lead to booking by text (real local TiDB)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query(`CREATE TABLE IF NOT EXISTS webhook_events (id BIGINT AUTO_INCREMENT PRIMARY KEY, source VARCHAR(32), event_type VARCHAR(64),
      event_id VARCHAR(255), from_phone VARCHAR(32), to_phone VARCHAR(32), raw_payload LONGTEXT, processed TINYINT DEFAULT 0, created_at DATETIME)`);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles",
      "booking_notification_deliveries", "ops_chat_messages", "app_settings", "madison_sms_drafts", "conversation_sessions", "webhook_events"])
      await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("uses the Thumbtack details, takes the customer's correction, gives the price, and books only when the customer says yes", async () => {
    const lead = await thumbtackLeadArrives();
    // The Thumbtack request is saved exactly as Thumbtack sent it (no filled-in defaults).
    const { readThumbtackRequest } = await import("./smsCustomerRecords");
    const request = await readThumbtackRequest(db, lead.sessionId);
    expect(request).toBe("My Thumbtack request:\nStandard cleaning please. We have a friendly dog.\nHome size: 2 bedrooms and 2 bathrooms\nCleaning type: Standard cleaning\nFrequency: One time\nAddress: 45 Invented Lane");

    // Text 1: the customer answers the Thumbtack questions (day/time/condition) and CORRECTS the bedrooms (2 → 3). Every
    // booking detail but extras is known, but answering our questions is not asking to book (owner, 2026-12-08): even when
    // Instinct wrongly tries to book here (no booking intent given), LeadFlow gives the price and a plain offer to book.
    const date = day(10);
    const first = await customerTexts(lead, `Hi! ${date} at 9am works. Actually it's 3 bedrooms, not 2. I'd say about a 5.`, turns => {
      const req = requestTurn(turns), now = current(turns);
      expect(req.turnIndex).toBe(0); expect(turns.map((t: any) => t.role)).toEqual(["customer", "assistant", "user"]);
      return { replyText: "Perfect, Rosa! Let me put your quote together now.", task: null, quotePresentationLanguage: "en",
        bookingQuote: { action: "link", intentEvidenceQuote: "works", fields: {
          serviceId: "standard", bathrooms: 2, recurrence: "one-time", address: "45 Invented Lane, Testville, DE 19901",
          bedrooms: 3, requestedLocalDate: date, requestedLocalTime: "09:00", condition: 5 },
        evidence: { serviceId: cite(req.turnIndex, "Standard cleaning"), bathrooms: cite(req.turnIndex, "2 bathrooms"), recurrence: cite(req.turnIndex, "One time"),
          address: cite(req.turnIndex, "45 Invented Lane"), bedrooms: cite(now.turnIndex, "3 bedrooms, not 2"),
          requestedLocalDate: cite(now.turnIndex, date), requestedLocalTime: cite(now.turnIndex, "9am"), condition: cite(now.turnIndex, "about a 5") } } };
    }, 1);
    // Owner, 2026-12-08 (sales v5): the quote is laid out like the booking confirmation, shows what the customer already gave,
    // and ends with a natural closing question that invites them to book (the "yes" below answers it).
    expect(first.reply).toMatch(/^Here's your quote! 😊\n\n📅 Requested date: .+\n⏰ Requested time: 9:00 AM\n📍 Address: 45 Invented Lane, Testville, DE 19901\n🧹 Service: Standard Cleaning\n🛏️ Home size: 3 bed \/ 2 bath\n💵 First cleaning: \$\d/);
    expect(first.reply).toMatch(/\n\nShall I go ahead and book your first cleaning for .+ at 9:00 AM\? 🗓️$/);
    expect(first.reply).not.toMatch(/booked|reserved|\/book\//i);
    expect(first.booked).toBeNull(); expect(first.task).toBeNull();
    const [[{ none }]] = await pool.query("SELECT COUNT(*) AS none FROM bookings WHERE customerPhone = ?", [lead.phone]) as any;
    expect(Number(none)).toBe(0);
    expect(first.quote?.fields).toMatchObject({ bedrooms: 3, bathrooms: 2, serviceId: "standard", address: "45 Invented Lane, Testville, DE 19901" });

    // Text 2: "yes" to that offer, no extras → booked right away (no extra confirmation step).
    const second = await customerTexts(lead, "Yes please! No extras, thanks!", turns => {
      const now = current(turns), offer = turns.at(-2);
      expect(requestTurn(turns).turnIndex).toBe(0); expect(offer.role).toBe("assistant");
      return { replyText: "Great, booking it now!", task: null, quotePresentationLanguage: "en",
        bookingQuote: { action: "link", intentEvidenceQuote: "Yes please", fields: { extras: [], extrasConfirmed: true },
          bookingIntent: { kind: "accepted_offer", customerTurnIndex: now.turnIndex, offerTurnIndex: offer.turnIndex },
          evidence: { extras: cite(now.turnIndex, "No extras"), extrasConfirmed: cite(now.turnIndex, "No extras") } } };
    }, 2);
    // Unchanged existing behavior: a booking link always gets the usual staff follow-up card (payment link completion).
    expect(second.task).toEqual({ title: "Follow up on cleaning booking link",
      items: [{ title: "Review the customer's booking-link completion", evidenceQuote: "Yes please! No extras, thanks!" }] });
    expect(second.booked).not.toBeNull();
    expect(second.reply).toMatch(/^You're booked! 🎉 Your cleaning is reserved for .+ at 9:00 AM\./);
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, second.booked!.bookingId));
    expect(booking).toMatchObject({ bedrooms: 3, bathrooms: 2, serviceId: "standard", address: "45 Invented Lane, Testville, DE 19901",
      requestedLocalDate: date, requestedLocalTime: "09:00", customerName: "Rosa Prueba", customerPhone: lead.phone, status: "needs_attention" });
  });

  it("a detail only Instinct said is never used; it is dropped on its own and the rest still books", async () => {
    const lead = await thumbtackLeadArrives();
    const date = day(11);
    const out = await customerTexts(lead, `Please book me for ${date} at 10am, no extras, it's a 4.`, turns => {
      const req = requestTurn(turns), now = current(turns);
      return { replyText: "Perfect! Let me put your quote together now.", task: null, quotePresentationLanguage: "en",
        bookingQuote: { action: "link", intentEvidenceQuote: "Please book me", bookingIntent: { kind: "asked_to_book", customerTurnIndex: now.turnIndex }, fields: {
          serviceId: "standard", bedrooms: 2, bathrooms: 2, recurrence: "one-time", homeType: "Condo",
          requestedLocalDate: date, requestedLocalTime: "10:00", condition: 4, extras: [], extrasConfirmed: true, address: "45 Invented Lane, Testville, DE 19901" },
        evidence: { serviceId: cite(req.turnIndex, "Standard"), bedrooms: cite(req.turnIndex, "2 bedrooms"), bathrooms: cite(req.turnIndex, "2 bathrooms"),
          recurrence: cite(req.turnIndex, "One time"), address: cite(req.turnIndex, "45 Invented Lane"),
          homeType: cite(1, "your home"), // Instinct's own first text: never counts
          requestedLocalDate: cite(now.turnIndex, date), requestedLocalTime: cite(now.turnIndex, "10am"), condition: cite(now.turnIndex, "a 4"),
          extras: cite(now.turnIndex, "no extras"), extrasConfirmed: cite(now.turnIndex, "no extras") } } };
    }, 1);
    // homeType left out (the approved default "House" applies, as for every text quote); nothing invented by Instinct is used.
    expect(out.quote?.fields.homeType).toBe("House");
    expect(out.reply).toMatch(/^You're booked!/);
  });

  // Owner, 2026-12-08 (the Tina conversation): a price request is answered with a price and never books; an undecided
  // frequency gets the first-cleaning price plus the regular prices; the customer's own scope is kept on the booking.
  it("price only first (undecided frequency, partial home, half bath), then books with the customer's scope in the notes", async () => {
    const lead = await thumbtackLeadArrives();
    const ask = "Honestly I just need the first floor and the stairs, baseboards and window frames especially. Down there it's 1 bedroom and 1.5 baths. "
      + "Some spots are pretty heavy, otherwise normal. I haven't decided how often yet. How much for a deep clean?";
    const notes = ["Only the first floor and the stairs; baseboards and window frames especially", "1 full bath + 1 half bath", "Some spots heavy, otherwise normal"];
    const priced = await customerTexts(lead, ask, turns => {
      const now = current(turns);
      return { replyText: "Thanks Rosa! Here's your price for the first floor and stairs:", task: null, quotePresentationLanguage: "en",
        bookingQuote: { action: "quote", intentEvidenceQuote: "How much for a deep clean?", fields: { serviceId: "deep", bedrooms: 1, bathrooms: 1, condition: 7, notes },
          evidence: { serviceId: cite(now.turnIndex, "deep clean"), bedrooms: cite(now.turnIndex, "1 bedroom"), bathrooms: cite(now.turnIndex, "1.5 baths"),
            condition: cite(now.turnIndex, "Some spots are pretty heavy, otherwise normal"), notes: cite(now.turnIndex, "first floor and the stairs") } } };
    }, 1);
    // A price, the regular-cleaning prices, no link, no booking, no staff task, and nothing asked about date/address/frequency.
    expect(priced.reply).toMatch(/^Thanks Rosa! Here's your price for the first floor and stairs:\n\n🧹 Service: Deep Cleaning\n🛏️ Home size: 1 bed \/ 1\.5 bath\n💵 First cleaning: \$\d/);
    expect(priced.reply).toMatch(/🔁 Save with regular cleaning \(each cleaning after the first\):\nWeekly: \$\d+(\.\d\d)? \(20% off\)\nEvery 2 weeks: \$\d+(\.\d\d)? \(15% off\)\nMonthly: \$\d+(\.\d\d)? \(10% off\)/);
    expect(priced.reply).toMatch(/\n\nWhat day works best to book your first cleaning\? 🗓️$/);
    expect(priced.reply).not.toMatch(/\/book\/|booked|reserved/i);
    expect(priced.booked).toBeNull(); expect(priced.task).toBeNull();
    expect(priced.quote?.fields).toMatchObject({ serviceId: "deep", bedrooms: 1, bathrooms: 1, condition: 7, notes });
    expect(priced.quote?.fields.recurrence).toBeUndefined(); // undecided is not saved as "one-time"
    const [[{ count }]] = await pool.query("SELECT COUNT(*) AS count FROM bookings WHERE customerPhone = ?", [lead.phone]) as any;
    expect(Number(count)).toBe(0);

    // Later the customer is ready: one text with the rest. Booked right away, no extra confirmation step.
    const date = day(12);
    const booked = await customerTexts(lead, `Ok let's book it, ${date} at 10, 45 Invented Lane, Testville, DE 19901. No extras. Still not sure how often.`, turns => {
      const now = current(turns);
      return { replyText: "Great, booking it now!", task: null, quotePresentationLanguage: "en",
        bookingQuote: { action: "link", intentEvidenceQuote: "let's book it", bookingIntent: { kind: "asked_to_book", customerTurnIndex: now.turnIndex },
          // Frequency still undecided: left out (owner, 2026-12-08); LeadFlow books the first cleaning as one-time.
          fields: { requestedLocalDate: date, requestedLocalTime: "10:00", address: "45 Invented Lane, Testville, DE 19901", extras: [], extrasConfirmed: true },
        evidence: { requestedLocalDate: cite(now.turnIndex, date), requestedLocalTime: cite(now.turnIndex, "at 10"), address: cite(now.turnIndex, "45 Invented Lane, Testville, DE 19901"),
          extras: cite(now.turnIndex, "No extras"), extrasConfirmed: cite(now.turnIndex, "No extras") } } };
    }, 2);
    expect(booked.reply).toMatch(/^You're booked! 🎉 Your cleaning is reserved for .+ at 10:00 AM\./);
    expect(booked.reply).toContain("Booked as a one-time cleaning. You can switch to regular cleaning any time, just text us.");
    expect(booked.reply).not.toMatch(/follow-up cleaning price/);
    expect(booked.booked).not.toBeNull();
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, booked.booked!.bookingId));
    expect(booking).toMatchObject({ serviceId: "deep", bedrooms: 1, bathrooms: 1, requestedLocalDate: date, requestedLocalTime: "10:00",
      address: "45 Invented Lane, Testville, DE 19901", customerPhone: lead.phone });
    expect(booking.specialRequestNotes).toEqual(notes); // the customer's actual scope reaches the booking
  });

  // Owner, 2026-12-08: the rehearsal tool can't send a Thumbtack request or a staff text, so this checks them here: Instinct
  // is shown the Thumbtack request (as the customer's own first turn), its own first text, and a staff text sent from the
  // Quo app (marked with the staff member's name), in order, with the instruction to read team messages in context.
  it("Instinct sees the Thumbtack request and a staff text from the Quo app, in order, and the staff text is never customer evidence", async () => {
    const lead = await thumbtackLeadArrives();
    await customerTexts(lead, "I'm in DC. NE in particular...I need the focus on the 1st floor, stairs baseboards and window frames cleaned,", () =>
      ({ replyText: "Thanks Rosa! Got it, the 1st floor and stairs. How much cleaning does it need (1 to 10)?\n1 = already clean, 5 = normal, 10 = heavy buildup.", task: null }), 1);
    await staffTextsFromQuo(lead, "Hi Rosa, just to confirm - you don't need your bedrooms and bathrooms cleaned, right? You only want your 1st floor.", "Rizalina Dunay");
    let seen: any[] = [];
    const out = await customerTexts(lead, "And the powder room on 1st floor", turns => {
      seen = turns;
      const staff = turns.find((t: any) => t.senderName === "Rizalina Dunay");
      // A fact only the staff member wrote ("bedrooms") is cited from the staff turn: never used.
      return { replyText: "Got it, the powder room is noted too!", task: null, quotePresentationLanguage: "en",
        bookingQuote: { action: "collect", intentEvidenceQuote: "powder room", fields: { bedrooms: 0, notes: ["1st floor, stairs, baseboards, window frames, powder room"] },
          evidence: { bedrooms: cite(staff.turnIndex, "bedrooms"), notes: cite(current(turns).turnIndex, "powder room") } } };
    }, 2);
    expect(seen.map((t: any) => [t.role, t.senderName ?? null])).toEqual([
      ["customer", null], // the Thumbtack request
      ["assistant", "Madison"], // Instinct's first Thumbtack text (saved under Madison's name, as before)
      ["user", null], ["assistant", null], // the customer, Instinct
      ["assistant", "Rizalina Dunay"], // the staff text from the Quo app
      ["user", null], // the customer now
    ]);
    expect(seen[0].content).toMatch(/^My Thumbtack request:\nStandard cleaning please\. We have a friendly dog\.\nHome size: 2 bedrooms and 2 bathrooms/);
    expect(seen[4].content).toContain("you don't need your bedrooms and bathrooms cleaned");
    expect(lastSystemPrompt).toContain("turns with a senderName are messages from our team (sent from LeadFlow or the Quo app); read them in context and never contradict or repeat them");
    expect(lastSystemPrompt).toContain("Use everything already known, including the Thumbtack request, earlier messages, our team's messages and the saved quote");
    // The staff member's words are not the customer's: that fact is left out; the customer's own note is kept.
    expect(out.quote?.fields.bedrooms).toBeUndefined();
    expect(out.quote?.fields.notes).toEqual(["1st floor, stairs, baseboards, window frames, powder room"]);
    expect(out.booked).toBeNull();
  });

  it("if the quote can't be used at all, the customer is not promised one: holding text + staff task", async () => {
    const lead = await thumbtackLeadArrives();
    const out = await customerTexts(lead, "Tomorrow at 9 please", turns => ({ replyText: "Perfect! Let me put your quote together now.", task: null,
      bookingQuote: { action: "link", intentEvidenceQuote: "please", fields: { bedrooms: 2, customerPhone: "+19999999999" },
        evidence: { bedrooms: cite(0, "2 bedrooms"), customerPhone: cite(current(turns).turnIndex, "please") } } }), 1);
    expect(out.reply).toBe(HOLDING_REPLY_TEXT);
    expect(out.task?.title).toBe("No quote was sent — send it by hand");
    expect(out.booked).toBeNull();
  });
  // Owner, 2026-12-13 (Dec 13 review): our first Thumbtack text goes from the main line, and the Quo webhook keeps every text
  // to that line in a customer-service ("cs-inbound") copy of the conversation. The customer's replies land there, not in
  // the Thumbtack lead. The request is read straight from the endpoint's record of what Thumbtack sent (never a copy),
  // through the customer's most recent Thumbtack lead, however old.
  it("reads the Thumbtack request from the endpoint's record when the reply is saved in the customer-service copy", async () => {
    const lead = await thumbtackLeadArrives();
    const [cs] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, messageHistory, createdAt, updatedAt) VALUES (?, 'Rosa Prueba', 'cs-inbound', 'OPEN', ?, NOW(), NOW())",
      [lead.phone, JSON.stringify([{ role: "assistant", content: lead.firstText, ts: Date.now() - 5000 }, { role: "user", content: "How much?", ts: Date.now() }])]) as any;
    const csSessionId = Number(cs.insertId);
    const { readThumbtackRequest, createSmsCustomerRecordsReader } = await import("./smsCustomerRecords");
    const { projectVoiceCustomerBookingContext } = await import("./voiceCustomerBookingContext");
    const expected = "My Thumbtack request:\nStandard cleaning please. We have a friendly dog.\nHome size: 2 bedrooms and 2 bathrooms\nCleaning type: Standard cleaning\nFrequency: One time\nAddress: 45 Invented Lane";
    // Without the phone (the old behaviour) nothing is found from the customer-service copy; with it, the request.
    expect(await readThumbtackRequest(db, csSessionId)).toBeNull();
    expect(await readThumbtackRequest(db, csSessionId, lead.phone)).toBe(expected);
    const records = await createSmsCustomerRecordsReader(db, async () => projectVoiceCustomerBookingContext({ phone: lead.phone, bookings: [], contacts: [] }),
      async () => [], async () => false, async () => null, undefined, {}, readThumbtackRequest)({ sessionId: csSessionId, fromPhone: lead.phone } as ClaudeCustomerSmsGenerationBinding);
    expect(records.leadRequest).toBe(expected);
    // The saved copy is never used: changing it changes nothing.
    await pool.query("UPDATE madison_sms_drafts SET originalMessage = 'COPY ONLY - must not be read' WHERE sessionId = ?", [lead.sessionId]);
    expect(await readThumbtackRequest(db, csSessionId, lead.phone)).toBe(expected);
    // Another phone never sees it.
    expect(await readThumbtackRequest(db, csSessionId, "+13025559999")).toBeNull();
    // However old the Thumbtack lead is, it still counts.
    await pool.query("UPDATE conversation_sessions SET createdAt = DATE_SUB(NOW(), INTERVAL 400 DAY) WHERE id = ?", [lead.sessionId]);
    expect(await readThumbtackRequest(db, csSessionId, lead.phone)).toBe(expected);
  });

  it("works for a Thumbtack lead staff claimed by hand, and uses the customer's most recent Thumbtack lead", async () => {
    const phone = "+13025587777", older = `neg-claim-old-${Date.now()}`, newer = `neg-claim-new-${Date.now()}`;
    const withRequest = (negotiationId: string, description: string) => { const p: any = thumbtackPayload(phone, negotiationId); p.data.request.description = description; return JSON.stringify(p); };
    for (const [id, description] of [[older, "Older request: deep cleaning"], [newer, "Newer request: standard cleaning"]])
      await pool.query("INSERT INTO webhook_events (source, event_type, event_id, from_phone, to_phone, raw_payload, processed, created_at) VALUES ('thumbtack', 'NegotiationCreatedV4', ?, NULL, NULL, ?, 0, NOW())",
        [id, withRequest(id, description)]);
    // Staff "Claim" (no automatic first text, so no saved copy of the request).
    const { claimNativeThumbtackLead } = await import("../thumbtackNativeClaim");
    await claimNativeThumbtackLead(db, older, { id: "staff-1", name: "Synthetic Staff", isOwner: false });
    const [[claimed]] = await pool.query("SELECT id FROM conversation_sessions WHERE leadPhone = ? AND leadSource = 'thumbtack'", [phone]) as any;
    const [[copies]] = await pool.query("SELECT COUNT(*) AS n FROM madison_sms_drafts WHERE sessionId = ?", [claimed.id]) as any;
    expect(Number(copies.n)).toBe(0);
    const { readThumbtackRequest } = await import("./smsCustomerRecords");
    expect(await readThumbtackRequest(db, 999_999, phone)).toBe("My Thumbtack request:\nOlder request: deep cleaning\nHome size: 2 bedrooms and 2 bathrooms\nCleaning type: Standard cleaning\nFrequency: One time\nAddress: 45 Invented Lane");
    // A newer Thumbtack lead from the same customer wins.
    await pool.query("UPDATE conversation_sessions SET createdAt = DATE_SUB(NOW(), INTERVAL 2 DAY) WHERE id = ?", [claimed.id]);
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, messageHistory, barkQA, createdAt, updatedAt) VALUES (?, 'Rosa Prueba', 'thumbtack', 'AVAILABILITY', '[]', ?, NOW(), NOW())",
      [phone, `Thumbtack ID: ${newer}`]);
    expect(await readThumbtackRequest(db, 999_999, phone)).toBe("My Thumbtack request:\nNewer request: standard cleaning\nHome size: 2 bedrooms and 2 bathrooms\nCleaning type: Standard cleaning\nFrequency: One time\nAddress: 45 Invented Lane");
  });
});
