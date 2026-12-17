// Instinct Memory rules (owner-approved Step 2): pure checks, invented data only.
import { describe, expect, it } from "vitest";
import {
  checkProposals, DAY_MS, detailsJson, dueToExpire, endOfEasternDayMs, endTimeMs, estimateCostUsd, isOverdue, isPromiseType, memoryGroup, quoteAppearsIn, readDetails, recordKeyOf,
  sensitiveKind, staffChange, subjectPhone, trimQuote, validDate,
  type ActiveRecord, type ProposedRecord, type SourceItem, type Subject,
} from "./memoryRules";

const NOW = Date.parse("2027-03-10T15:00:00Z");
const subject: Subject = { kind: "customer", key: "+15550100001", name: "Dana (invented)" };
const sms = (text: string, atMs = NOW - 60_000, who: SourceItem["who"] = "customer"): SourceItem => ({ ref: "sms:ref-aaaa", atMs, who, whoName: null, channel: "sms", text });
const proposal = (over: Partial<ProposedRecord> = {}): ProposedRecord => ({
  itemId: "n1", type: "preference", scope: "customer", statement: "Prefers the afternoon.", quote: "afternoons are better", saidBy: "customer", visitDate: null,
  address: null, dueAt: null, validUntil: null, aboutOther: null, initialStatus: "active", replacesRecordId: null, confidence: 0.9, ...over,
});
const check = (records: ProposedRecord[], newItems: Record<string, SourceItem>, active: ActiveRecord[] = [], updates: any[] = [], laterItems: Record<string, SourceItem> = {}) =>
  checkProposals({ subject, proposals: { records, updates }, newItems, laterItems, active, nowMs: NOW });
const activeRecord = (over: Partial<ActiveRecord> = {}): ActiveRecord => ({
  id: 7, memoryType: "commitment", scopeKind: "visit", statement: "We will text the arrival time.", evidenceQuote: "we'll text you", visitDate: "2027-03-12",
  dueAtMs: null, validUntilMs: null, status: "active", ...over,
});

describe("quotes must be real", () => {
  it("accepts an exact quote, ignoring case, spacing and curly quotes", () => {
    expect(quoteAppearsIn("Afternoons   are BETTER", "Honestly afternoons are better for us")).toBe(true);
    expect(quoteAppearsIn("“don’t use bleach”", "please don't use bleach in the bathroom")).toBe(true);
    expect(trimQuote('"we\'ll be there at 9."')).toBe("we'll be there at 9");
  });
  it("refuses invented or paraphrased quotes, and quotes too short to prove anything", () => {
    expect(quoteAppearsIn("mornings are better", "afternoons are better")).toBe(false);
    expect(quoteAppearsIn("ok", "ok thanks")).toBe(false);
  });
});

describe("checkProposals", () => {
  it("stores a checked item with who said it, when, and where it came from", () => {
    const { records, rejected } = check([proposal()], { n1: sms("Honestly afternoons are better for us") });
    expect(rejected).toEqual([]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ subjectKey: subject.key, memoryType: "preference", scopeKind: "customer", saidBy: "customer", authority: "customer",
      sourceKind: "sms", sourceRef: "sms:ref-aaaa", status: "active", confidence: 90, extractorVersion: "memory-v2" });
    expect(records[0].recordKey).toBe(recordKeyOf(subject.key, "sms:ref-aaaa", "preference", "Prefers the afternoon."));
  });
  it("refuses a quote that is not in the cited message (NO QUOTE, NO ITEM)", () => {
    const { records, rejected } = check([proposal({ quote: "mornings only" })], { n1: sms("afternoons are better") });
    expect(records).toEqual([]);
    expect(rejected[0].reason).toMatch(/quote not found/);
  });
  it("refuses items that cite old context instead of a new message", () => {
    const { records, rejected } = check([proposal({ itemId: "c1" })], { n1: sms("afternoons are better") });
    expect(records).toEqual([]);
    expect(rejected[0].reason).toMatch(/not one of the new messages/);
  });
  it("refuses unknown types (including the eight old ones), unsure answers and visit items without a date", () => {
    const items = { n1: sms("afternoons are better") };
    expect(check([proposal({ type: "gossip" })], items).records).toEqual([]);
    expect(check([proposal({ type: "exception" })], items).records).toEqual([]);
    expect(check([proposal({ confidence: 0.3 })], items).records).toEqual([]);
    expect(check([proposal({ scope: "visit", visitDate: "2027-02-30" })], items).records).toEqual([]);
  });
  it("a property item without the address is kept as 'property not identified' and never widened to the customer", () => {
    const { records, rejected } = check([proposal({ scope: "address", address: " " })], { n1: sms("afternoons are better") });
    expect(rejected).toEqual([]);
    expect(records[0]).toMatchObject({ scopeKind: "address", addressText: null });
  });
  it("one-visit items end the day after the visit (New York time) and are stored as expired if that already passed", () => {
    const items = { n1: sms("skip the guest room this friday") };
    const future = check([proposal({ type: "decision", scope: "visit", visitDate: "2027-03-12", quote: "skip the guest room" })], items).records[0];
    expect(future.validUntilMs).toBe(endOfEasternDayMs("2027-03-12") + DAY_MS);
    expect(future.status).toBe("active");
    const past = check([proposal({ type: "decision", scope: "visit", visitDate: "2027-03-01", quote: "skip the guest room" })], items).records[0];
    expect(past.status).toBe("expired");
  });
  it("a date with no time means the end of that day in New York, and a one-visit item never ends before its visit", () => {
    expect(endTimeMs("2027-02-18")).toBe(endOfEasternDayMs("2027-02-18"));
    expect(endTimeMs("2027-02-18T15:00:00-05:00")).toBe(Date.parse("2027-02-18T20:00:00Z"));
    const items = { n1: sms("skip the guest room this friday") };
    const visit = (validUntil: string | null) => check([proposal({ type: "decision", scope: "visit", visitDate: "2027-03-12", quote: "skip the guest room", validUntil })], items);
    // Midnight UTC is 7 PM the evening before the visit in New York: moved to the standard end, and the change is reported.
    const early = visit("2027-03-12T00:00:00Z");
    expect(early.records[0]).toMatchObject({ validUntilMs: endOfEasternDayMs("2027-03-12") + DAY_MS, autoEnd: true, status: "active" });
    expect(early.adjusted.map(a => a.note)).toEqual(["end date was before the visit; set to the day after the visit"]);
    // A plain date is the end of that day, which is not before the visit: kept as given.
    expect(visit("2027-03-12").records[0]).toMatchObject({ validUntilMs: endOfEasternDayMs("2027-03-12"), status: "active" });
    expect(visit("2027-03-12").records[0].autoEnd).toBeUndefined();
    expect(visit(null).records[0]).toMatchObject({ validUntilMs: endOfEasternDayMs("2027-03-12") + DAY_MS, autoEnd: true });
    // A promise's plain-date deadline is the end of that day too, so it is not overdue the evening before.
    const promise = check([proposal({ type: "commitment", quote: "skip the guest room", dueAt: "2027-03-10", owedBy: "us" })], items).records[0];
    expect(promise.dueAtMs).toBe(endOfEasternDayMs("2027-03-10"));
    expect(isOverdue(promise, NOW)).toBe(false);
  });
  it("promises never get an end date and never expire by themselves, even for a visit that already passed", () => {
    const items = { n1: sms("we'll bring the ladder for the high windows", NOW - 60_000, "staff") };
    const past = check([proposal({ type: "commitment", scope: "visit", visitDate: "2027-03-01", quote: "bring the ladder", validUntil: "2027-03-02T00:00:00Z", owedBy: "us" })], items).records[0];
    expect(past).toMatchObject({ status: "active", validUntilMs: null, dueAtMs: null, details: JSON.stringify({ owedBy: "us" }) });
    expect(dueToExpire({ memoryType: "commitment", status: "active", validUntilMs: NOW - 1 }, NOW)).toBe(false);
    expect(dueToExpire({ memoryType: "obligation", status: "active", validUntilMs: NOW - 1 }, NOW)).toBe(false);
    expect(dueToExpire({ memoryType: "decision", status: "active", validUntilMs: NOW - 1 }, NOW)).toBe(true);
  });
  it("a missed deadline makes a promise overdue, not done", () => {
    const items = { n1: sms("I'll call you back by friday about the refund", NOW - 60_000, "staff") };
    const record = check([proposal({ type: "commitment", quote: "call you back by friday", dueAt: "2027-03-05T18:00:00-05:00", owedBy: "us" })], items).records[0];
    expect(record.status).toBe("active");
    expect(isOverdue(record, NOW)).toBe(true);
  });
  it("'already done' needs an exact quote from a new or later message; without it the item stays open", () => {
    const items = { n1: sms("we'll refund the $20 today", NOW - 120_000, "staff") };
    const later = { l1: sms("refund of $20 sent, should show in 3-5 days", NOW - 60_000, "staff") };
    const done = check([proposal({ type: "commitment", quote: "refund the $20", initialStatus: "fulfilled", statusItemId: "l1", statusQuote: "refund of $20 sent" })], items, [], [], later);
    expect(done.records[0]).toMatchObject({ status: "fulfilled", statusEvidence: "refund of $20 sent [sms:ref-aaaa]" });
    const noEvidence = check([proposal({ type: "commitment", quote: "refund the $20", initialStatus: "fulfilled", statusItemId: "l1", statusQuote: "money is back" })], items, [], [], later);
    expect(noEvidence.records[0]).toMatchObject({ status: "active", statusEvidence: null });
    expect(noEvidence.adjusted[0].note).toMatch(/kept open/);
    const noId = check([proposal({ type: "commitment", quote: "refund the $20", initialStatus: "fulfilled" })], items);
    expect(noId.records[0].status).toBe("active");
  });
  it("temporary instructions are marked temporary, with or without an end date; visit items are not", () => {
    const items = { n1: sms("for the next 3 weeks please skip the upstairs") };
    const withEnd = check([proposal({ type: "preference", quote: "skip the upstairs", temporary: true, validUntil: "2027-03-31T23:59:00-04:00" })], items).records[0];
    expect(readDetails(withEnd.details)).toEqual({ aboutOther: null, temporary: true, owedBy: null });
    expect(withEnd.validUntilMs).toBe(Date.parse("2027-03-31T23:59:00-04:00"));
    const noEnd = check([proposal({ type: "preference", quote: "skip the upstairs", temporary: true })], items).records[0];
    expect(readDetails(noEnd.details).temporary).toBe(true);
    expect(noEnd.validUntilMs).toBeNull();
    const visit = check([proposal({ type: "decision", scope: "visit", visitDate: "2027-03-12", quote: "skip the upstairs", temporary: true })], items).records[0];
    expect(readDetails(visit.details).temporary).toBe(false);
  });
  it("refuses sensitive personal information but keeps product allergies", () => {
    const items = { n1: sms("please come after 11, I just had surgery. Also I'm allergic to bleach") };
    const withReason = check([proposal({ statement: "Come after 11 because of surgery.", quote: "please come after 11, I just had surgery" })], items);
    expect(withReason.records).toEqual([]);
    expect(withReason.rejected[0].reason).toMatch(/sensitive personal information \(health\)/);
    const instructionOnly = check([proposal({ statement: "Arrive after 11 AM.", quote: "please come after 11" })], items);
    expect(instructionOnly.records).toHaveLength(1);
    const allergy = check([proposal({ statement: "No bleach (allergic).", quote: "I'm allergic to bleach" })], items);
    expect(allergy.records).toHaveLength(1);
  });
  it("only promises and owed items keep a due time", () => {
    const items = { n1: sms("We'll text you the new total tomorrow", NOW - 60_000, "staff") };
    const owed = check([proposal({ type: "commitment", quote: "text you the new total", dueAt: "2027-03-11T18:00:00-05:00" })], items).records[0];
    expect(owed.dueAtMs).toBe(Date.parse("2027-03-11T18:00:00-05:00"));
    expect(owed.saidBy).toBe("staff");
    const pref = check([proposal({ quote: "new total", dueAt: "2027-03-11T18:00:00-05:00" })], items).records[0];
    expect(pref.dueAtMs).toBeNull();
  });
  it("for texts, who said it comes from the message itself, not from the AI", () => {
    const records = check([proposal({ saidBy: "staff" })], { n1: sms("afternoons are better") }).records;
    expect(records[0].saidBy).toBe("customer");
  });
  it("for calls, the AI says who spoke", () => {
    const call: SourceItem = { ref: "call:voice:3", atMs: NOW - 1000, who: "unknown", whoName: null, channel: "call", text: "Caller: the gate code is 4411" };
    const records = check([proposal({ type: "fact", quote: "the gate code is 4411", saidBy: "customer" })], { n1: call }).records;
    expect(records[0]).toMatchObject({ saidBy: "customer", sourceKind: "call", sourceRef: "call:voice:3" });
  });
  it("a replacement closes the old item as replaced, even if the AI forgets to say so", () => {
    const items = { n1: sms("actually make it 10am instead") };
    const { records, updates } = check([proposal({ type: "commitment", scope: "visit", visitDate: "2027-03-12", quote: "make it 10am", replacesRecordId: 7 })],
      items, [activeRecord()]);
    expect(records[0].supersedesId).toBe(7);
    expect(updates).toEqual([expect.objectContaining({ recordId: 7, status: "superseded" })]);
  });
  it("refuses replacing or updating an item that is not open for this person", () => {
    const items = { n1: sms("make it 10am instead") };
    expect(check([proposal({ quote: "make it 10am", replacesRecordId: 99 })], items, [activeRecord()]).records).toEqual([]);
    const { updates, rejected } = check([], items, [activeRecord()], [{ recordId: 99, status: "fulfilled", itemId: "n1", quote: "make it 10am", reason: "done" }]);
    expect(updates).toEqual([]);
    expect(rejected[0].reason).toMatch(/not active/);
  });
  it("accepts an update with a real quote and refuses 'replaced' without a replacement", () => {
    const items = { n1: sms("got your text with the time, thanks!") };
    const ok = check([], items, [activeRecord()], [{ recordId: 7, status: "fulfilled", itemId: "n1", quote: "got your text with the time", reason: "arrival time was sent" }]);
    expect(ok.updates).toEqual([expect.objectContaining({ recordId: 7, status: "fulfilled", reason: "arrival time was sent" })]);
    const bad = check([], items, [activeRecord()], [{ recordId: 7, status: "superseded", itemId: "n1", quote: "got your text", reason: "x" }]);
    expect(bad.updates).toEqual([]);
  });
  it("a cleaner's fact about a customer stays on the cleaner and names who it is about", () => {
    const cleaner: Subject = { kind: "cleaner", key: "+15550100099", name: null };
    const item: SourceItem = { ref: "sms:ref-c", atMs: NOW - 1000, who: "cleaner", whoName: null, channel: "sms", text: "the lady on Elm wants us done before 9" };
    const { records } = checkProposals({ subject: cleaner, proposals: { records: [proposal({ quote: "wants us done before 9", aboutOther: "customer on Elm St" })], updates: [] },
      newItems: { n1: item }, active: [], nowMs: NOW });
    expect(records[0]).toMatchObject({ subjectKind: "cleaner", saidBy: "cleaner", details: JSON.stringify({ aboutOther: "customer on Elm St" }) });
  });
  it("the same item twice in one answer is stored once", () => {
    const items = { n1: sms("afternoons are better") };
    expect(check([proposal(), proposal()], items).records).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("phone numbers become one key; placeholders are ignored", () => {
    expect(subjectPhone("(555) 010-0001")).toBe("+15550100001");
    expect(subjectPhone("15550100001")).toBe("+15550100001");
    expect(subjectPhone("bark-sms-123")).toBeNull();
  });
  it("dates and overdue promises", () => {
    expect(validDate("2027-02-28")).toBe(true);
    expect(validDate("2027-02-29")).toBe(false);
    expect(isOverdue({ memoryType: "commitment", status: "active", dueAtMs: NOW - 1 }, NOW)).toBe(true);
    expect(isOverdue({ memoryType: "preference", status: "active", dueAtMs: NOW - 1 }, NOW)).toBe(false);
    expect(isOverdue({ memoryType: "commitment", status: "fulfilled", dueAtMs: NOW - 1 }, NOW)).toBe(false);
  });
  it("staff Done closes only open items; Wrong marks any item disputed", () => {
    expect(staffChange("done", { status: "active", memoryType: "commitment" })).toEqual({ status: "fulfilled", reason: "marked done by staff" });
    expect(staffChange("done", { status: "expired", memoryType: "commitment" })).toHaveProperty("error");
    expect(staffChange("wrong", { status: "fulfilled", memoryType: "preference" })).toEqual({ status: "disputed", reason: "marked wrong by staff" });
    expect(staffChange("wrong", { status: "disputed", memoryType: "preference" })).toHaveProperty("error");
  });
  it("cost: a typical call (the first runs' real average) is about $0.0002 on Haiku and $0.003 on Sonnet", () => {
    const usage = { inputTokens: 650, outputTokens: 170, cacheReadTokens: 1900, cacheWriteTokens: 0 };
    expect(estimateCostUsd("claude-haiku-5-5", usage)).toBeGreaterThan(0.0001);
    expect(estimateCostUsd("claude-haiku-5-5", usage)).toBeLessThan(0.0003);
    expect(estimateCostUsd("claude-sonnet-5-5", usage)).toBeGreaterThan(0.002);
    expect(estimateCostUsd("claude-sonnet-5-5", usage)).toBeLessThan(0.004);
    expect(estimateCostUsd("claude-opus-5-5", usage)).toBeGreaterThan(estimateCostUsd("claude-sonnet-5-5", usage));
  });
  it("the four categories, and old stored types map to them", () => {
    expect(["obligation", "commitment"].map(memoryGroup)).toEqual(["commitment", "commitment"]);
    expect(["restriction", "exception", "access", "identity"].map(memoryGroup)).toEqual(["preference", "decision", "fact", "fact"]);
    expect(isPromiseType("obligation")).toBe(true);
    expect(isPromiseType("decision")).toBe(false);
    expect(readDetails(detailsJson({ aboutOther: "Elm St", temporary: true, owedBy: "them" }))).toEqual({ aboutOther: "Elm St", temporary: true, owedBy: "them" });
    expect(detailsJson({ aboutOther: null, temporary: false, owedBy: null })).toBeNull();
    expect(readDetails("not json")).toEqual({ aboutOther: null, temporary: false, owedBy: null });
  });
  it("sensitive words are found; ordinary cleaning words are not", () => {
    expect(sensitiveKind("she is pregnant, use mild products")).toBe("pregnancy");
    expect(sensitiveKind("my dad passed away last week")).toBe("death");
    expect(sensitiveKind("we're going through a divorce")).toBe("family/legal");
    expect(sensitiveKind("money is tight this month")).toBe("money trouble");
    for (const ok of ["use fragrance-free products", "the gate code is 4411", "don't let the dog out", "skip the guest room", "influence", "fluffy rug", "Ill be home at 2"])
      expect(sensitiveKind(ok)).toBeNull();
  });
});
