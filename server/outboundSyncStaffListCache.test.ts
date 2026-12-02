/**
 * The 2-minute reply check asks Quo for the staff list once, not once per conversation (owner, 2026-12-02): a successful
 * answer is reused for 5 minutes; a failed one is never kept. Offline: fake Quo answers, no database writes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./db", async importOriginal => ({ ...(await importOriginal<typeof import("./db")>()), getDb: vi.fn(async () => ({})) }));

const USERS = "https://api.openphone.com/v1/users";
let fetchMock: ReturnType<typeof vi.fn>;
let usersOk = true;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("OPENPHONE_API_KEY", "offline-test-key");
  vi.stubEnv("OPENPHONE_PHONE_NUMBER_ID", "PN-main"); vi.stubEnv("OPENPHONE_CS_PHONE_NUMBER_ID", "PN-cs"); vi.stubEnv("OPENPHONE_BARK_PHONE_NUMBER_ID", "PN-bark");
  usersOk = true;
  // No messages for anyone: the check stops before touching the database.
  fetchMock = vi.fn(async (url: string) => url === USERS
    ? (usersOk ? new Response(JSON.stringify({ data: [{ id: "US1", firstName: "Sam", lastName: "Sample" }] }), { status: 200 }) : new Response("{}", { status: 500 }))
    : new Response(JSON.stringify({ data: [] }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const usersCalls = () => fetchMock.mock.calls.filter(call => call[0] === USERS).length;
const messageCalls = () => fetchMock.mock.calls.filter(call => String(call[0]).startsWith("https://api.openphone.com/v1/messages?")).length;

describe("reply check: staff list asked once", () => {
  it("20 conversations in one run: 1 staff-list request and 3 message requests each (was 4 each)", async () => {
    const { syncAllOutboundMessages } = await import("./webhooks");
    for (let i = 0; i < 20; i++) await syncAllOutboundMessages(`+1302555${String(1000 + i)}`, 9000 + i);
    expect(usersCalls()).toBe(1);
    expect(messageCalls()).toBe(60);
  }, 60_000);

  it("a failed staff-list answer is not kept: the next conversation asks again", async () => {
    const { syncAllOutboundMessages } = await import("./webhooks");
    usersOk = false;
    await syncAllOutboundMessages("+13025551001", 9101);
    usersOk = true;
    await syncAllOutboundMessages("+13025551002", 9102);
    await syncAllOutboundMessages("+13025551003", 9103);
    expect(usersCalls()).toBe(2);
  });

  it("after 5 minutes the staff list is asked for again (name changes show up)", async () => {
    const { syncAllOutboundMessages, OUTBOUND_SYNC_USERS_TTL_MS } = await import("./webhooks");
    const start = Date.now(), now = vi.spyOn(Date, "now").mockReturnValue(start);
    await syncAllOutboundMessages("+13025551001", 9201);
    now.mockReturnValue(start + OUTBOUND_SYNC_USERS_TTL_MS - 1);
    await syncAllOutboundMessages("+13025551002", 9202);
    expect(usersCalls()).toBe(1);
    now.mockReturnValue(start + OUTBOUND_SYNC_USERS_TTL_MS + 1);
    await syncAllOutboundMessages("+13025551003", 9203);
    expect(usersCalls()).toBe(2);
  });
});
