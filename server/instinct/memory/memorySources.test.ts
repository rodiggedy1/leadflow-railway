// Instinct Memory: which messages are new, how they are cut into AI calls, and how sources are shown (invented data).
import { describe, expect, it } from "vitest";
import type { SourceItem } from "./memoryRules";
import {
  advance, alreadyRead, bookingRecordText, LATE_ARRIVAL_MS, MAX_ITEMS_PER_CALL, nextChunk, quoTranscriptText, saidByOf, type SubjectItems,
} from "./memorySources";

const T0 = Date.parse("2027-03-10T12:00:00Z");
const text = (n: number, atMs = T0 + n * 60_000): SourceItem => ({ ref: `sms:ref-${n}`, atMs, who: "customer", whoName: null, channel: "sms", text: `message ${n}` });
const call = (id: number, atMs: number): SourceItem => ({ ref: `call:voice:${id}`, atMs, who: "unknown", whoName: null, channel: "call", text: `call ${id}` });
const items = (texts: SourceItem[], others: SourceItem[] = []): SubjectItems => ({ subject: { kind: "customer", key: "+15550100001", name: null }, texts, others });

describe("what counts as new", () => {
  it("texts after the read point are new; calls are tracked by reference so a late transcript is still read", () => {
    const point = { upToMs: T0 + 5 * 60_000, seenRefs: { "call:voice:1": T0 } };
    expect(alreadyRead(text(5), point)).toBe(true);
    expect(alreadyRead(text(6), point)).toBe(false);
    expect(alreadyRead(call(1, T0), point)).toBe(true);
    expect(alreadyRead(call(2, T0), point)).toBe(false);
    expect(alreadyRead(call(3, T0 + 5 * 60_000 - LATE_ARRIVAL_MS - 1), point)).toBe(true);
  });
  it("gives earlier messages as context and later ones only to tell what is already done", () => {
    const all = Array.from({ length: 60 }, (_, i) => text(i + 1));
    const chunk = nextChunk(items(all), { upToMs: T0 + 10 * 60_000, seenRefs: {} })!;
    expect(chunk.fresh).toHaveLength(MAX_ITEMS_PER_CALL);
    expect(chunk.fresh[0].ref).toBe("sms:ref-11");
    expect(chunk.context.map(i => i.ref)).toEqual(["sms:ref-3", "sms:ref-4", "sms:ref-5", "sms:ref-6", "sms:ref-7", "sms:ref-8", "sms:ref-9", "sms:ref-10"]);
    expect(chunk.later[0].ref).toBe("sms:ref-51");
    expect(chunk.hasMore).toBe(true);
  });
  it("keeps long call transcripts to a sensible size per AI call", () => {
    const long = (id: number) => ({ ...call(id, T0 + id * 60_000), text: "x".repeat(15_000) });
    const chunk = nextChunk(items([], [long(1), long(2), long(3), long(4)]), { upToMs: T0 - 1, seenRefs: {} })!;
    expect(chunk.fresh.length).toBeLessThan(4);
    expect(chunk.hasMore).toBe(true);
  });
  it("advancing moves the read point and remembers calls; nothing new means no AI call", () => {
    const start = { upToMs: T0, seenRefs: {} };
    const all = items([text(1), text(2)], [call(9, T0 + 90_000)]);
    const chunk = nextChunk(all, start)!;
    const next = advance(start, chunk.fresh);
    expect(next.upToMs).toBe(T0 + 2 * 60_000);
    expect(next.seenRefs).toHaveProperty("call:voice:9");
    expect(nextChunk(all, next)).toBeNull();
  });
  it("never splits two messages with the same time across two calls", () => {
    const same = Array.from({ length: MAX_ITEMS_PER_CALL + 3 }, (_, i) => text(i + 1, T0 + 1000));
    const chunk = nextChunk(items(same), { upToMs: T0, seenRefs: {} })!;
    expect(chunk.fresh).toHaveLength(same.length);
  });
});

describe("showing sources", () => {
  it("maps text authors to who said it", () => {
    expect(saidByOf("customer", "customer")).toBe("customer");
    expect(saidByOf("customer", "cleaner")).toBe("cleaner");
    expect(saidByOf("staff", "customer")).toBe("staff");
    expect(saidByOf("leadflow_ai", "customer")).toBe("other_ai");
    expect(saidByOf("unknown", "customer")).toBe("unknown");
  });
  it("Quo call transcripts become Customer / Our side lines", () => {
    const raw = JSON.stringify([{ identifier: "+15550100001", content: "Can you come at 10?" }, { identifier: "+15550109999", content: "Yes, 10 works." }]);
    expect(quoTranscriptText(raw, "+15550100001")).toBe("Customer: Can you come at 10?\nOur side: Yes, 10 works.");
  });
  it("booking notes and booking changes read as plain sentences", () => {
    expect(bookingRecordText("booking_notes", { kind: "general_instructions", bookingId: 4, text: "Dog in back yard; keep gate shut" }))
      .toBe("Standing instructions for every visit on booking #4: Dog in back yard; keep gate shut");
    expect(bookingRecordText("booking_activity", { bookingId: 4, scope: "this_visit", actor: { type: "staff", name: "Priya" },
      changes: [{ label: "Arrival", before: "9:00", after: "11:00" }] })).toBe("Booking #4 changed (this_visit) by Priya: Arrival: 9:00 → 11:00");
    expect(bookingRecordText("booking_activity", { bookingId: 4, changes: [] })).toBeNull();
  });
});
