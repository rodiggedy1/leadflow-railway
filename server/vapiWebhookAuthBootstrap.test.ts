// Vapi webhook security fix: Madison's registration sends the header on every tool and starts the rollout clock.
// Offline: the Vapi API is a fake fetch that only records requests. No real Vapi, database, call or text.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./_core/env", async importOriginal => {
  const actual = await importOriginal<typeof import("./_core/env")>();
  return { ENV: { ...actual.ENV, vapiPrivateKey: "offline-vapi-key" } };
});
vi.mock("./instinct/callBookingChanges", async importOriginal => ({
  ...(await importOriginal<typeof import("./instinct/callBookingChanges")>()),
  callBookingChangesOn: vi.fn(async () => false), callNewBookingsOn: vi.fn(async () => false),
}));

import { bootstrapVapiAssistant } from "./vapiService";
import { callBookingQuoteServerToken } from "./instinct/callBookingQuote";
import { VAPI_TOOL_AUTH_GRACE_MS, VAPI_WEBHOOK_TOKEN_HEADER, decideVapiWebhookAuth, resetVapiWebhookAuthForTests, vapiToolCallAuthEnforced, vapiWebhookToken } from "./vapiWebhookAuth";

const URL_ = "https://webhook.example.invalid/api/webhooks/vapi";
type Req = { method: string; path: string; body: any };

function fakeVapi(existingTools: Array<{ id: string; function: { name: string } }> = [], failTools = false) {
  const requests: Req[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^https:\/\/api\.vapi\.ai/, "");
    const method = String(init?.method ?? "GET");
    requests.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
    if (failTools && path.startsWith("/tool") && method !== "GET") return json({ message: "synthetic failure" }, 500);
    if (method === "GET" && path === "/tool") return json(existingTools);
    if (method === "GET" && path === "/assistant") return json([]);
    if (method === "POST") return json({ id: `id-${requests.length}` });
    return json({});
  }));
  return requests;
}

beforeEach(() => {
  resetVapiWebhookAuthForTests();
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resetVapiWebhookAuthForTests(); });

describe("Madison registration with Vapi", () => {
  it("every tool is sent with the LeadFlow header; addresses and the quote header are unchanged", async () => {
    const requests = fakeVapi();
    await bootstrapVapiAssistant(URL_);
    const tools = requests.filter(r => r.method === "POST" && r.path === "/tool").map(r => r.body);
    expect(tools.length).toBeGreaterThanOrEqual(10);
    // The built-in call transfer never calls LeadFlow: it has no server and stays exactly as before.
    const transfer = tools.find(t => t.type === "transferCall");
    expect(transfer).toBeDefined();
    expect(transfer).not.toHaveProperty("server");
    for (const tool of tools.filter(t => t.type !== "transferCall")) {
      expect(tool.server.url, tool.function.name).toBe(URL_);
      expect(tool.server.headers[VAPI_WEBHOOK_TOKEN_HEADER], tool.function.name).toBe(vapiWebhookToken("offline-vapi-key"));
    }
    const names = tools.map(t => t.function.name);
    for (const name of ["sendSms", "lookupCustomer", "createLead", "getBookingQuote", "textBookingQuote", "requestEtaCall"]) expect(names).toContain(name);
    for (const quote of tools.filter(t => ["getBookingQuote", "textBookingQuote"].includes(t.function.name)))
      expect(quote.server.headers["X-Instinct-Call-Quote-Token"]).toBe(callBookingQuoteServerToken("offline-vapi-key"));
    // The assistant itself is unchanged in this release (its server has no new header).
    const assistant = requests.find(r => r.path === "/assistant" && r.method === "POST")!.body;
    expect(assistant.server).toEqual({ url: URL_ });
  });

  it("updates of existing tools carry the header too", async () => {
    const requests = fakeVapi([{ id: "tool-sms", function: { name: "sendSms" } }]);
    await bootstrapVapiAssistant(URL_);
    const patch = requests.find(r => r.method === "PATCH" && r.path === "/tool/tool-sms")!;
    expect(patch.body.server.headers[VAPI_WEBHOOK_TOKEN_HEADER]).toBe(vapiWebhookToken("offline-vapi-key"));
    expect(patch.body).not.toHaveProperty("type");
  });

  it("a successful registration starts the grace period; enforcement still needs a real call with the header", async () => {
    fakeVapi();
    await bootstrapVapiAssistant(URL_);
    const later = Date.now() + VAPI_TOOL_AUTH_GRACE_MS + 1;
    expect(vapiToolCallAuthEnforced(later)).toBe(false);
    decideVapiWebhookAuth("tool-calls", { [VAPI_WEBHOOK_TOKEN_HEADER.toLowerCase()]: vapiWebhookToken("offline-vapi-key") }, "offline-vapi-key");
    expect(vapiToolCallAuthEnforced(later)).toBe(true);
  });

  it("if saving the tools fails, nothing is armed (the webhook stays report only)", async () => {
    fakeVapi([], true);
    expect(await bootstrapVapiAssistant(URL_)).toBe("");
    decideVapiWebhookAuth("tool-calls", { [VAPI_WEBHOOK_TOKEN_HEADER.toLowerCase()]: vapiWebhookToken("offline-vapi-key") }, "offline-vapi-key");
    expect(vapiToolCallAuthEnforced(Date.now() + 10 * VAPI_TOOL_AUTH_GRACE_MS)).toBe(false);
  });
});
