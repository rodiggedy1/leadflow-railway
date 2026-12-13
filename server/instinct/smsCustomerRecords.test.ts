import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it, vi } from "vitest";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createSmsCustomerRecordsReader, modelBookingContext, openStaffTasksFromRows, readThumbtackRequest, THUMBTACK_REQUEST_CAPABILITY, thumbtackIdFromLead } from "./smsCustomerRecords";
import { THUMBTACK_FIRST_RESPONSE_CAPABILITY } from "./claudeThumbtackFirstResponse";
import { projectVoiceCustomerBookingContext, type VoiceBookingRecord } from "./voiceCustomerBookingContext";
import type { ClaudeCustomerSmsGenerationBinding } from "./claudeCustomerSmsGeneration";

const phone = "+13029816191";
const now = new Date("2026-11-17T18:00:00Z");
const binding = { sessionId: 42, fromPhone: phone } as ClaudeCustomerSmsGenerationBinding;
function job(patch: Partial<VoiceBookingRecord> = {}): VoiceBookingRecord {
  return { source: "leadflow_job", id: 1, customerName: "Maya Lane", customerPhone: phone, date: "2026-11-18",
    serviceDateTime: "2026-11-18T15:00:00Z", serviceName: "Standard cleaning", address: "123 Main St", teamName: "Team A",
    status: "assigned", ...patch };
}
const bookingsFor = (records: VoiceBookingRecord[]) => modelBookingContext(projectVoiceCustomerBookingContext({ phone, bookings: records, contacts: [], now }));
const taskRow = (task: Record<string, unknown>) => ({ id: 1, metadata: JSON.stringify({ taskId: 1, task }) });
const task = (patch: Record<string, unknown> = {}) => ({ id: 1, title: "Move cleaning to Friday", status: "unclaimed", receivedAt: Date.parse("2026-11-16T15:00:00Z"),
  items: [{ id: "a", title: "Reschedule to Friday", evidenceQuote: "Friday", completedBy: null, completedAt: null },
    { id: "b", title: "Add oven cleaning", evidenceQuote: "oven", completedBy: { id: 1 }, completedAt: 5 }], ...patch });

describe("unfinished staff tasks for this conversation", () => {
  it("lists unclaimed and claimed tasks with item progress, never done tasks", () => {
    expect(openStaffTasksFromRows([taskRow(task()), taskRow(task({ title: "Claimed work", status: "claimed" })), taskRow(task({ title: "Done work", status: "done" }))]))
      .toEqual([
        { title: "Move cleaning to Friday", status: "unclaimed", createdOn: "2026-11-16", items: [{ title: "Reschedule to Friday", done: false }, { title: "Add oven cleaning", done: true }] },
        { title: "Claimed work", status: "claimed", createdOn: "2026-11-16", items: [{ title: "Reschedule to Friday", done: false }, { title: "Add oven cleaning", done: true }] },
      ]);
  });
  it("skips unreadable rows instead of failing, and sends no evidence quotes or staff identities", () => {
    const result = openStaffTasksFromRows([{ metadata: "not json" }, { metadata: null }, taskRow({ title: "" }), taskRow(task())]);
    expect(result).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/evidenceQuote|completedBy|"id"/);
  });
  it("caps the list at 20 open tasks", () => {
    expect(openStaffTasksFromRows(Array.from({ length: 30 }, () => taskRow(task())))).toHaveLength(20);
  });
});

describe("booking statuses Claude receives (existing booking lookup)", () => {
  it("presents only a confirmed, scheduled visit as upcoming", () => {
    expect(bookingsFor([job()])).toEqual({ customerFound: true, currentLocalDate: "2026-11-17",
      upcomingBooking: { status: "confirmed", timing: "upcoming", date: "2026-11-18", time: "10:00", service: "Standard cleaning", address: "123 Main St", team: "Team A" },
      mostRecentPastBooking: null });
  });
  it.each(["cancelled", "canceled", "completed", "rescheduled"])("never presents a %s booking as upcoming", status => {
    expect(bookingsFor([job({ status })]).upcomingBooking).toBeNull();
  });
  it("shows the moved date of a rescheduled booking, and the old date as rescheduled history", () => {
    const result = bookingsFor([job({ id: 1, date: "2026-11-16", serviceDateTime: "2026-11-16T15:00:00Z", status: "rescheduled" }),
      job({ id: 2, date: "2026-11-20", serviceDateTime: "2026-11-20T15:00:00Z" })]);
    expect(result.upcomingBooking).toMatchObject({ status: "confirmed", date: "2026-11-20" });
    expect(result.mostRecentPastBooking).toMatchObject({ status: "rescheduled", recordedStatus: "rescheduled", date: "2026-11-16" });
  });
  it.each([["completed", "completed"], ["cancelled", "cancelled"], ["canceled", "cancelled"], ["assigned", "past"]])("labels a past %s booking as %s", (recorded, expected) => {
    expect(bookingsFor([job({ date: "2026-11-10", serviceDateTime: "2026-11-10T15:00:00Z", status: recorded })]).mostRecentPastBooking)
      .toMatchObject({ status: expected, recordedStatus: recorded, date: "2026-11-10" });
  });
  it("cancelled native bookings are not upcoming", () => {
    const native = job({ source: "native_booking", status: "cancelled", localTime: "10:00", timeZone: "America/New_York",
      startAt: businessLocalDateTimeToUtcMs("2026-11-18", "10:00", "America/New_York") });
    expect(bookingsFor([native]).upcomingBooking).toBeNull();
  });
  it("reports an unknown customer plainly", () => {
    expect(bookingsFor([])).toEqual({ customerFound: false, currentLocalDate: "2026-11-17", upcomingBooking: null, mostRecentPastBooking: null });
  });
});

describe("records reader: read-only, scoped to this conversation, never blocking", () => {
  const dialect = new MySqlDialect();
  it("reads only this conversation's Claude tasks and this phone's bookings", async () => {
    const execute = vi.fn(async (_query: unknown) => [[taskRow(task())]]);
    const readBookings = vi.fn(async () => projectVoiceCustomerBookingContext({ phone, bookings: [job()], contacts: [], now }));
    const records = await createSmsCustomerRecordsReader({ execute } as never, readBookings)(binding);
    const query = dialect.sqlToQuery(execute.mock.calls[0][0] as never);
    expect(query.sql.replace(/\s+/g, " ")).toMatch(/^SELECT id, metadata FROM ops_chat_messages WHERE channel = 'command' AND quickAction = \? AND sessionId = \?/);
    expect(query.params).toEqual(["claude_customer_task", 42]);
    expect(readBookings).toHaveBeenCalledWith(expect.anything(), phone);
    expect(records.unavailableRecords).toEqual([]);
    expect(records.openStaffTasks).toHaveLength(1);
    expect(records.bookingContext).toMatchObject({ upcomingBooking: { status: "confirmed" } });
  });
  it("a failed task lookup keeps bookings and reports tasks unavailable", async () => {
    const records = await createSmsCustomerRecordsReader({ execute: async () => { throw new Error("DB down"); } } as never,
      async () => projectVoiceCustomerBookingContext({ phone, bookings: [job()], contacts: [], now }))(binding);
    expect(records).toMatchObject({ openStaffTasks: null, unavailableRecords: ["openStaffTasks"] });
    expect(records.bookingContext).not.toBeNull();
  });
  it("a failed booking lookup keeps tasks and reports bookings unavailable", async () => {
    const records = await createSmsCustomerRecordsReader({ execute: async () => [[taskRow(task())]] } as never,
      async () => { throw new Error("lookup failed"); })(binding);
    expect(records).toMatchObject({ bookingContext: null, unavailableRecords: ["bookings"] });
    expect(records.openStaffTasks).toHaveLength(1);
  });
  it("returning customer (book again, owner 2026-12-01): set only when this number has an earlier LeadFlow booking; a failed read means no", async () => {
    const reader = (returning: (db: never, phone: string) => Promise<boolean>) => createSmsCustomerRecordsReader({ execute: async () => [[]] } as never,
      async () => projectVoiceCustomerBookingContext({ phone, bookings: [], contacts: [], now }), async () => [], returning)(binding);
    const asked: string[] = [];
    expect((await reader(async (_db, number) => { asked.push(number); return true; })).returningCustomer).toBe(true);
    expect(asked).toEqual([phone]);
    expect(await reader(async () => false)).not.toHaveProperty("returningCustomer");
    const failed = await reader(async () => { throw new Error("lookup failed"); });
    expect(failed).not.toHaveProperty("returningCustomer");
    expect(failed.unavailableRecords).toEqual([]); // never blocks or changes the reply's records
  });
});

// Owner, 2026-12-08: Thumbtack leads. Instinct sees the customer's own Thumbtack request (as Thumbtack sent it) as their first
// message, so its details can be used for the quote.
describe("the Thumbtack request (read-only, Thumbtack leads only)", () => {
  const dialect = new MySqlDialect();
  // Owner, 2026-12-13: read straight from the endpoint's own record of what Thumbtack sent (never a copy); the lead is the
  // customer's most recent Thumbtack lead (by phone), however old, because replies land in the customer-service copy.
  const payload = (negotiationID: string, extra: Record<string, unknown> = {}) => JSON.stringify({ data: { negotiationID, customer: { firstName: "Rosa", phone: "+13025550101" },
    request: { description: "Need a standard clean", location: { address1: "123 Synthetic Street", city: "Testville", state: "DE", zipCode: "19901" },
      details: [{ question: "Number of bedrooms", answer: "2 bedrooms" }, { question: "Number of bathrooms", answer: "2 bathrooms" }] }, ...extra } });
  /** A fake database: the lead lookup first, then the endpoint's record. */
  const fakeDb = (lead: Record<string, unknown> | null, capture: Record<string, unknown> | null) => {
    const execute = vi.fn(async (_query: unknown) => execute.mock.calls.length === 1 ? [lead ? [lead] : []] : [capture ? [capture] : []]);
    return execute;
  };
  const EXPECTED = "My Thumbtack request:\nNeed a standard clean\nNumber of bedrooms: 2 bedrooms\nNumber of bathrooms: 2 bathrooms\nAddress: 123 Synthetic Street";
  it("reads the request from the endpoint's record of what Thumbtack sent, found through the customer's most recent Thumbtack lead", async () => {
    const execute = fakeDb({ id: 7, barkQA: "Need a standard clean | Frequency: One time | Thumbtack ID: neg-123", address: "Old copy address" },
      { raw_payload: payload("neg-123") });
    expect(await readThumbtackRequest({ execute } as never, 42, "+13025550101")).toBe(EXPECTED);
    const lead = dialect.sqlToQuery(execute.mock.calls[0][0] as never), leadSql = lead.sql.replace(/\s+/g, " ");
    expect(leadSql).toContain("FROM conversation_sessions WHERE leadSource = 'thumbtack' AND (id = ? OR RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) = ?)");
    expect(leadSql).toContain("ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, createdAt DESC, id DESC LIMIT 1");
    // No age limit (owner: the most recent Thumbtack lead, however old).
    expect(leadSql).not.toMatch(/createdAt\s*>=/);
    expect(lead.params).toEqual([42, "3025550101", 42]);
    const endpoint = dialect.sqlToQuery(execute.mock.calls[1][0] as never);
    expect(endpoint.sql.replace(/\s+/g, " ")).toContain("SELECT raw_payload FROM webhook_events WHERE source = 'thumbtack' AND event_type = 'NegotiationCreatedV4' AND TRIM(JSON_UNQUOTE(JSON_EXTRACT(raw_payload, '$.data.negotiationID'))) = ?");
    expect(endpoint.params).toEqual(["neg-123"]);
    // Never the saved copy of the request.
    for (const call of execute.mock.calls) expect(dialect.sqlToQuery(call[0] as never).sql).not.toContain("madison_sms_drafts");
    for (const call of execute.mock.calls) expect(dialect.sqlToQuery(call[0] as never).sql).toMatch(/^\s*SELECT/);
  });
  it("works for a lead staff claimed by hand (Thumbtack ID only) as well as an automatic one", async () => {
    const execute = fakeDb({ id: 8, barkQA: "Thumbtack ID: neg-456", address: null }, { raw_payload: payload("neg-456") });
    expect(await readThumbtackRequest({ execute } as never, 42, "+13025550101")).toBe(EXPECTED);
    expect(thumbtackIdFromLead("Deep clean | Frequency: Every month | Thumbtack ID: neg-9")).toBe("neg-9");
    expect(thumbtackIdFromLead("Thumbtack ID: neg-456")).toBe("neg-456");
    expect(thumbtackIdFromLead("no id here")).toBeNull();
    expect(thumbtackIdFromLead(null)).toBeNull();
  });
  it("without a usable phone, looks only at this conversation", async () => {
    for (const phone of [undefined, null, "", "not a phone", "3025550101"]) {
      const execute = fakeDb(null, null);
      expect(await readThumbtackRequest({ execute } as never, 42, phone as never)).toBeNull();
      const query = dialect.sqlToQuery(execute.mock.calls[0][0] as never);
      expect(query.sql).not.toContain("leadPhone");
      expect(query.params).toEqual([42]);
      expect(execute).toHaveBeenCalledTimes(1);
    }
  });
  it("nothing when there is no Thumbtack lead, no Thumbtack ID, no endpoint record, a different ID or an unreadable record", async () => {
    expect(await readThumbtackRequest({ execute: fakeDb(null, null) } as never, 42, "+13025550101")).toBeNull();
    expect(await readThumbtackRequest({ execute: fakeDb({ id: 7, barkQA: "no id" }, { raw_payload: payload("neg-1") }) } as never, 42, "+13025550101")).toBeNull();
    expect(await readThumbtackRequest({ execute: fakeDb({ id: 7, barkQA: "Thumbtack ID: neg-1" }, null) } as never, 42, "+13025550101")).toBeNull();
    expect(await readThumbtackRequest({ execute: fakeDb({ id: 7, barkQA: "Thumbtack ID: neg-1" }, { raw_payload: payload("neg-2") }) } as never, 42, "+13025550101")).toBeNull();
    expect(await readThumbtackRequest({ execute: fakeDb({ id: 7, barkQA: "Thumbtack ID: neg-1" }, { raw_payload: "{not json" }) } as never, 42, "+13025550101")).toBeNull();
  });
  it("is the same capability the Thumbtack first response saves", () =>expect(THUMBTACK_REQUEST_CAPABILITY).toBe(THUMBTACK_FIRST_RESPONSE_CAPABILITY));
  it("an endpoint record with no request and no address means none", async () => {
    const empty = JSON.stringify({ data: { negotiationID: "neg-1", request: { description: "  ", details: [] } } });
    expect(await readThumbtackRequest({ execute: fakeDb({ id: 7, barkQA: "Thumbtack ID: neg-1", address: " " }, { raw_payload: empty }) } as never, 42, "+13025550101")).toBeNull();
  });
  it("is added to the records only when the text path asks for it; a failed read is left out and blocks nothing", async () => {
    const reader = (readLeadRequest?: (db: never, sessionId: number, phone?: string) => Promise<string | null>) => createSmsCustomerRecordsReader({ execute: async () => [[]] } as never,
      async () => projectVoiceCustomerBookingContext({ phone, bookings: [], contacts: [], now }), async () => [], async () => false, async () => null, undefined, {}, readLeadRequest)(binding);
    expect(await reader()).not.toHaveProperty("leadRequest");
    const asked: number[] = [], phones: string[] = [];
    expect((await reader(async (_db, sessionId, askedPhone?: string) => { asked.push(sessionId); phones.push(String(askedPhone)); return "My Thumbtack request:\n2 bedrooms"; })).leadRequest).toBe("My Thumbtack request:\n2 bedrooms");
    expect(asked).toEqual([42]);
    expect(phones).toEqual([binding.fromPhone]);
    const failed = await reader(async () => { throw new Error("down"); });
    expect(failed).not.toHaveProperty("leadRequest"); expect(failed.unavailableRecords).toEqual([]);
  });
});
