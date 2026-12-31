import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const baseline = "d277178315602808dbc1ac141bc344761f6f4468";
const before = (path: string) => execFileSync("git", ["show", `${baseline}:${path}`], { encoding: "utf8" });
const sha = (source: string) => createHash("sha256").update(source).digest("hex");
const candidates: Record<string, string> = {
  // Token trim (2026-11-25): knowledge base kept only in the fixed instructions; email payload slimmed.
  // + Instinct acts (owner, 2026-12-01): texts get their own reply instructions (no "need staff review" sentence; LeadFlow
  // makes the change itself), email keeps its own unchanged; the "sounds done" and word-for-word task-quote checks are removed.
  "server/instinct/claudeCustomerSmsGeneration.ts": "0db97dacf6a9c8366e60a2928d806efd009cd288ab9b526cdcf39d169ea30853",
  // + history window (2026-11-25); + quality complaint label (Phase 2, 2026-11-28): the same runner, wrapped to add one
  // prompt paragraph in front and to read the optional label from the same answer (no extra AI call; reply unchanged).
  // Separate AI cost labels (owner-approved 2026-12-29): the label "email_reply" beside the request; what the AI is sent and the reply are unchanged.
  "server/instinct/claudeCustomerEmailApplication.ts": "11f44dbd85f8319379c64807c4dd1895fd4ebc61e40819c28a8926b58ee3611b",
  // Owner-approved 2026-12-08 (isolate the sales instructions): an existing customer's text gets today's production
  // new-quote instructions word for word (smsProductionQuoteInstructions.ts); new leads, an existing customer's new quote in
  // progress and the answer-again step get the sales instructions. Nothing else changed. (This pin had been stale since
  // 2026-11-24; it now pins the reviewed bytes again.)
  // Owner-approved 2026-12-08 (sales v5, restore the sales qualification): the price lead-in is one friendly line and the
  // quote itself ends with the closing question that invites them to book. Nothing else changed.
  // Owner-approved 2026-12-13 (lead follow-ups): a new lead's text also gets the LEAD FOLLOW-UP paragraph, and a valid
  // follow-up note from the same answer is handed on (an internal note; the reply and everything sent are unchanged).
  "server/instinct/smsBookingQuoteGeneration.ts": "a70a46414f6f409b3f78e15433be9c2cfd7f05e0b8c569c0a5169048d4c0d7b2",
  // Separate AI cost labels (owner-approved 2026-12-29): the label "first_reply" beside the request; what the AI is sent and the reply are unchanged.
  "server/instinct/claudeInitialLead.ts": "b5f0dc33ada485a1ef22c0f8f4fd628a73c138fa4bec7b4dc6ff9f2780a75857",
  "server/instinct/claudeSmsAlternative.ts": "a9f2e906787cfda63d32a9d9612e7b0a7b8555d1ee2249ba8698dd3947979ee6",
  "server/instinct/generationRecovery.ts": "17aa260660577dcc59c5d99f1d7d24e765205f82cb3885620b6580a7b395e3ea",
};
const protectedSources = [
  "server/instinct/claudeCustomerSms.ts", "server/instinct/claudeCustomerSmsApplication.ts",
  "server/instinct/claudeCustomerTasksStore.ts", "server/instinct/claudeCustomerSmsManualGuard.ts",
  "server/instinct/claudeThumbtackFirstResponse.ts", "server/instinct/claudeThumbtackFirstResponseStore.ts",
  "server/instinct/claudeThumbtackFirstResponseApplication.ts", "server/instinct/smsBookingQuote.ts",
  "server/instinct/smsBookingQuoteStore.ts", "server/instinct/smsBookingQuoteApplication.ts",
  "server/instinct/bookingQuotePresentation.ts", "server/instinct/smsBookingQuoteMissingQuestion.ts",
  "server/instinct/smsBookingQuoteSendSchema.ts", "server/instinct/claudeAgentClient.ts",
  "server/openphone.ts", "server/webhooks.ts", "server/thumbtackWebhook.ts", "server/thumbtackWebhookCapture.ts",
  "server/customerBookingLinkService.ts", "server/bookingFunnelRouter.ts",
  "server/internalBookingHandoffCard.ts", "server/csReplyStream.ts", "server/knowledgeBase.ts",
  "server/madisonKnowledgeRetrieval.ts", "shared/publicBookingPricing.ts", "shared/bookingFunnel.ts",
  "shared/claudeCustomerTasks.ts", "shared/claudeSmsAlternative.ts", "shared/claudeInitialLead.ts",
  "server/instinct/claudeCustomerEmail.ts",
  "server/instinct/claudeCustomerEmailGuards.ts", "server/instinct/claudeCustomerEmailStore.ts",
];
function initializer(source: string, path: string, name: string): string {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const matches: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer)
      matches.push(source.slice(node.initializer.getStart(tree), node.initializer.end));
    ts.forEachChild(node, visit);
  }
  visit(tree); expect(matches).toHaveLength(1); return matches[0];
}

describe("one-extra-generation recovery exact local scope", () => {
  it.each(Object.entries(candidates))("pins all reviewed candidate bytes and rejects an additional edit: %s", (path, hash) => {
    const source = readFileSync(path, "utf8");
    expect(sha(source)).toBe(hash);
    expect(sha(source + "\n// UNAUTHORIZED_CHANGE\n")).not.toBe(hash);
    expect(source).not.toMatch(/\b(?:sendSms|setInterval|setTimeout)\s*\(|\bdb\.(?:insert|update|delete)\s*\(/);
  });
  // Owner-approved reviewed changes to protected files: exact new bytes pinned; any further edit still fails.
  const reviewedProtected: Record<string, string> = {
    // Every booking is real, paid or not (owner, 2026-12-31): after a customer saves their booking link (and after a
    // frequency change on it), the booking's visit is placed or follows the new details. Two lines; nothing else changed.
    "server/bookingFunnelRouter.ts": "54427b7cc095592806811677a60b56a3fc7c6dd35e08d819ba5d5a5d637e115c",
    // History window (2026-11-25): reads saved bookings and unfinished tasks as optional SMS context.
    // Messages API (2026-11-26): automatic SMS replies ask for the 1-hour cache (cacheTtl: "1h"); nothing else changed.
    // Receiving-line reliability (2026-11-27): the same single line lookup, time-limited, with one bounded retry
    // for temporary failures (Retry-After respected within 5 s) and the real failure logged; an excluded number logs why.
    // Owner, 2026-12-02: when no usable reply came back even after the retry, the customer gets the holding text and staff
    // get the task (the checks that keep the reply with the right customer and conversation still stop it).
    // Quo gate (owner, 2026-12-02): every Quo request goes through the shared gate (paced, texts first, retried only on
    // "too many requests", which means nothing was sent); failures reach the caller exactly as before. Nothing else changed.
    // AI pause (owner-approved 2026-12-02): Instinct does not answer a customer staff are handling (a staff text from LeadFlow in the last
    // 3 hours or "Pause AI") and makes no booking change then. The reply, its send and its acceptance are otherwise unchanged.
    // Instinct books new cleanings by text (owner-approved 2026-12-03, Settings switch, on by default): the quote store reads the switch; after the reply is
    // saved, the booking goes on the schedule (Unassigned) and the office gets the usual new-booking alerts (not the customer's
    // usual confirmation: Instinct's reply is it). The reply, its send and its acceptance are unchanged.
    // New booking shows without a page refresh (owner-approved 2026-12-03): after Instinct books, the screens refresh once the
    // booking is on the schedule (the same placement, now awaited; office alerts still start right away). Nothing else changed.
    // Thumbtack leads (owner-approved 2026-12-08): the text path also reads the customer's own Thumbtack request (read-only) for
    // Instinct. Nothing else changed.
    // Lead follow-ups (owner-approved 2026-12-13): after the reply, a lead's follow-up note is saved for the lead board
    // (lead_call_attempts row; nothing is sent). Nothing else changed.
    // The new salesperson (owner-approved 2026-12-15, Settings switch, off by default): new customers' texts are written by it,
    // chosen once per text inside generate; delivery, pause and the rest of this file are unchanged.
    "server/instinct/claudeCustomerSmsApplication.ts": "c77f852d09c709698c5baf6fba8e369d513546ec1c8f0aaa131f8542ad3ac69e",
    // Owner, 2026-12-02: a quote that can't be saved is rolled back to a savepoint and left out; the reply still goes out.
    // Instinct books new cleanings by text (owner-approved 2026-12-03, Settings switch, on by default): the preparer also passes the booking Instinct made
    // to the caller (onBooked), used only after the reply is saved. Nothing else changed.
    // Owner-approved 2026-12-08: the staff task for a quote that couldn't be saved says so in plain words (no codes), and the
    // customer is not told a quote is coming when it couldn't be saved (holding text instead). Nothing else changed.
    "server/instinct/smsBookingQuoteApplication.ts": "388ae04e56be29908f3902183374243e572065615a62131d747bdddd85a4a93a",
    // Owner-approved 2026-12-08: when a quote fact was just left out (it didn't point at the customer's own message), a
    // "quote" answer asks the customer for it (the existing question) instead of promising a quote. Nothing else changed.
    // Owner-approved 2026-12-08 (price only): a price request asks only for a missing pricing fact, and asks nothing once
    // the price can be given (the server adds the price). Booking questions are unchanged.
    // Owner-approved 2026-12-08 (sales flow): LeadFlow no longer asks the frequency question itself, and a booking whose
    // intent check failed is treated as a price request. The other questions are unchanged.
    "server/instinct/smsBookingQuoteMissingQuestion.ts": "1c74a8b8b266082442a4342fd5abd3eac906097a8d03d6bcf486088326936ef9",
    // Instinct books new cleanings by text (owner-approved 2026-12-03, Settings switch, on by default): a new "You're booked" text with the payment link,
    // beside the existing texts (which are unchanged).
    // Owner-approved 2026-12-08 (price only): a new price-only text (first-cleaning price plus the regular-cleaning prices when
    // the frequency isn't decided). The existing texts are unchanged.
    // Owner-approved 2026-12-08 (sales flow): text quotes show each extra's cost ("16 × Interior Windows at $10 each: $160"),
    // a price at assumed normal condition says so, and a one-time booking made while frequency is undecided says they can
    // switch. Call (Madison) texts are unchanged.
    // Owner-approved 2026-12-08 (booking confirmation scope): the booking texts' home-size line shows half bathrooms from the
    // confirmed quote's notes ("1 bed / 1.5 bath"); display only, pricing unchanged (the same line in the call booking text).
    // Owner-approved 2026-12-08 (sales v5): the price text is laid out like the "You're booked" text (emoji lines, extras only
    // when there are some, recurring savings from the price list) and ends with a closing question inviting them to book.
    // Display only: prices come from the unchanged price list.
    "server/instinct/bookingQuotePresentation.ts": "053de9db3449b3ab57ab0e86e7ba920db5f86031446bb77f3d0ceb7d4ac5a99c",
    // Phase 1 booking changes (2026-11-26): optional bookingAction on the reply plan (never stored in the task) and
    // attaching a proposal to its own private record when the task is created. Nothing else changed.
    // Receiving-line reliability (2026-11-27): reportUnverifiedLineFailure creates the existing failure-review task when
    // the line cannot be verified (opt-out, later reply/text, existing attempt or task: skipped). Never sends.
    // Failure visibility (2026-11-28): a failed attempt's review task is skipped only for an opt-out or a conversation
    // now owned by another phone (no longer for a newer text, a later reply or a changed line); skips return their reason.
    // Customer name from the LeadFlow booking (owner-approved 2026-12-01): list() and get() add the booking's name to a text
    // task whose conversation has no saved name (display only; nothing stored, nothing else changed).
    // Owner, 2026-12-01: a checklist item's quote no longer has to be word for word from the customer's text.
    "server/instinct/claudeCustomerTasksStore.ts": "a8ad3711ef296a2ae46a84a38e3f9d1ff4c2223db701ed240d23bb12781609df", // optional completion note (owner, 2026-11-28); several booking changes in one message (owner, 2026-12-02); that step shared with AI phone calls, unchanged for texts (owner, 2026-12-03)
    // Receiving-line reliability (2026-11-27): every exclusion logs its rule (decisions unchanged); an unverified line
    // creates the existing review task or keeps the existing owner alert. No generation or send on that path.
    // Failure visibility (2026-11-28): every failure-review outcome is logged (created / skipped with reason / failed, owner
    // alert kept); a claim that fails after the line lookup gets the existing review task on the verified line.
    // AI pause (owner-approved 2026-12-02): an optional pause check right before the reply is saved (stand down if staff took over
    // while Instinct was writing). Without the option nothing changes.
    "server/instinct/claudeCustomerSms.ts": "47cdd5f18cc322f4e83dc8c2dac8e000ba7424b51c2dba3009f488a8da7e3f42",
    // Receiving-line reliability (2026-11-27): the guard-decline log line names the declining rule; the guard is unchanged.
    // Quo gate (owner, 2026-12-02): every Quo request goes through the shared gate (paced, texts first, retried only on
    // "too many requests", which means nothing was sent); failures reach the caller exactly as before. The reply check asks for the staff list once per 5
    // minutes, and an incoming text's own check is marked "live" so it never waits behind the 2-minute job.
    // Thumbtack notice (owner-approved 2026-12-02): Thumbtack's exact "We couldn't connect you yet..." notice gets no AI
    // reply and no Madison draft; it is still saved and shown to staff. Nothing else changed.
    "server/webhooks.ts": "ba625d0669ae8ea3f840ea5d59a461e17f8f69487760d83a4c0f91e75655e6f6",
    // Quo gate (owner, 2026-12-02): every Quo request goes through the shared gate (paced, texts first, retried only on
    // "too many requests", which means nothing was sent); failures reach the caller exactly as before. Nothing else changed.
    // Owner-approved 2026-12-08 (Quo-app staff texts pause Instinct): sendSms notes each text LeadFlow sends (in memory only)
    // so it is never mistaken for a staff text. The send itself is unchanged.
    "server/openphone.ts": "829f42aa6fe4cc967aed6900a6bb2bba06fd6b777e7262176987ac4e8983e13b",
    "shared/claudeCustomerTasks.ts": "57ce1ad7fefe44da89a92986fdb0fd951029263794a705a383c408ff31972e10",
    // Quality complaint label (Phase 2, 2026-11-28): the SMS generator is given onQualityComplaint, which saves an
    // independently validated label in the background (never awaited, never changes the reply/task/booking/send).
    // Autonomous booking actions (2026-11-29): after a reply is accepted, the existing acceptance step is followed by the
    // background autonomous run (off unless switched on in Settings). The reply, its send and its acceptance are unchanged.
    // Owner, 2026-12-01: the background booking change starts once Instinct has finished with the text, whatever happened
    // to the reply (sent, failed, unknown or held back); the reply, its send and its acceptance are unchanged.
    // Quo gate (owner, 2026-12-02): every Quo request goes through the shared gate (paced, texts first, retried only on
    // "too many requests", which means nothing was sent); failures reach the caller exactly as before. Nothing else changed.
    // AI pause (owner-approved 2026-12-02): Instinct does not answer a customer staff are handling (a staff text from LeadFlow in the last
    // 3 hours or "Pause AI") and makes no booking change then. The reply, its send and its acceptance are otherwise unchanged.
    // New booking shows without a page refresh (owner-approved 2026-12-03): after Instinct books, the screens refresh once the
    // booking is on the schedule (the same placement, now awaited; office alerts still start right away). Nothing else changed.
    // Thumbtack leads (owner-approved 2026-12-08): the text path also reads the customer's own Thumbtack request (read-only) for
    // Instinct. Nothing else changed.
    // Lead follow-ups (owner-approved 2026-12-13): after the reply, a lead's follow-up note is saved for the lead board
    // (lead_call_attempts row; nothing is sent). Nothing else changed.
    // The new salesperson (owner-approved 2026-12-15, Settings switch, off by default): new customers' texts are written by it,
    // chosen once per text inside generate; delivery, pause and the rest of this file are unchanged.
    "server/instinct/claudeCustomerSmsApplication.ts": "c77f852d09c709698c5baf6fba8e369d513546ec1c8f0aaa131f8542ad3ac69e",
    // Card link keeps working after edits (owner-approved 2026-12-21): the New booking card link (/pay/hc1_) only checks that it
    // is the real link for this booking, not used, not expired, the booking not cancelled and no hold or charge in progress.
    // The link, its text and the rest of this file are unchanged.
    "server/internalBookingHandoffCard.ts": "84593ca5dabdb7df2fd022475c9433688c946a8d397871fbad350c4e4292d1ec",
    // New lead pops up right away (owner-approved 2026-12-21): after a new lead is saved, open screens get the existing live
    // "refresh" signal (announceNewLead). It carries no lead details and sends nothing to customers; nothing else changed.
    "server/thumbtackWebhook.ts": "959abb0f031840728f94d990483bffa41076760807fbe09bc3f7215db2ccfb21",
    "server/thumbtackWebhookCapture.ts": "a757f1684d3071372cda1950cf9e2410bbf6e5ca6ded53eda793e27ee5633656",
    // Up to 7 bathrooms (owner, 2026-12-01): the booking-link pricing check allows 1-7 bathrooms; nothing else changed.
    "shared/bookingFunnel.ts": "aecf7245631ee13e4bc899710a6875c97c3133918cee2761c673570de8b7b448",
    // Up to 7 bathrooms (owner, 2026-12-01): the pricing engine accepts 1-7 bathrooms at the same $30 each; nothing else changed.
    "shared/publicBookingPricing.ts": "e7a033aa163dfcff369ad10080db49f069c6af5a1568246b4d20e0a8aef4a9c4",
    // No cancellation fees (owner-approved 2026-12-24): the AI stops mentioning cancellation fees. knowledgeBase.ts drops the
    // late-fee lines and adds "Never mention cancellation or rescheduling fees"; csReplyStream.ts drops "with zero fees" from
    // one example reply. Nothing else changed (server/noCancellationFees.test.ts checks the wording).
    "server/knowledgeBase.ts": "7187ab3b85a5891f0a6c11d8425c6dc7fe58b3f8b5322bcf3491bfab2ff550a8",
    "server/csReplyStream.ts": "03acd2f58e1e6775b113682eb24b40136ecacaff82485bc3b216ec7473d52e2d",
  };
  it.each(protectedSources)("preserves delivery, authority, state, transport and prompts byte-for-byte: %s", path => {
    const source = readFileSync(path, "utf8");
    if (reviewedProtected[path]) { expect(sha(source)).toBe(reviewedProtected[path]); return; }
    expect(source).toBe(before(path));
  });
  it.each([
    ["server/instinct/claudeCustomerSmsGeneration.ts", "CLAUDE_CUSTOMER_SMS_STYLE_INSTRUCTIONS"],
    ["server/instinct/claudeCustomerSmsGeneration.ts", "CLAUDE_CUSTOMER_SMS_PLAN_INSTRUCTIONS"],
    ["server/instinct/smsBookingQuoteGeneration.ts", "TEMPLATE_INSTRUCTIONS"],
    ["server/instinct/smsBookingQuoteGeneration.ts", "SMS_BOOKING_QUOTE_GENERATION_INSTRUCTIONS"],
  ])("keeps the exact prompt initializer %s / %s", (path, name) => {
    // (Owner, 2026-12-01: email's reply instructions are unchanged; texts use their own new constant.)
    const approved: Record<string, string> = { "unused/none": "b0312fb33909a3477454c83cfd4fc0330d91a78aa35ab2ccdf71d492f60c2243" };
    if (approved[`${path}/${name}`]) { expect(sha(initializer(readFileSync(path, "utf8"), path, name))).toBe(approved[`${path}/${name}`]); return; }
    expect(initializer(readFileSync(path, "utf8"), path, name)).toBe(initializer(before(path), path, name));
  });
  it("preserves the complete original SMS binding and saved-conversation validator", () => {
    const path = "server/instinct/claudeCustomerSmsGeneration.ts";
    const segment = (source: string) => source.slice(source.indexOf("function fail("), source.indexOf("\n/**", source.indexOf("function exactConversation(")));
    expect(segment(readFileSync(path, "utf8"))).toBe(segment(before(path)));
  });
});
