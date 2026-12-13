// Vapi webhook security fix: forged tool calls are refused, real Vapi calls (with the header) still work.
// Offline: no network, no database, no texts. Every LeadFlow action is a mock that only records it was called.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  sendSms: vi.fn(async () => ({ success: true })), lookup: vi.fn(async () => ({ found: false })), createLead: vi.fn(async () => ({ success: true })),
  endOfCall: vi.fn(async () => {}), notify: vi.fn(async () => true), getDb: vi.fn(async () => null),
}));
vi.mock("./vapiService", () => ({ handleGetQuote: vi.fn(), handleCreateLead: mock.createLead, handleSendSms: mock.sendSms, handleScheduleCallback: vi.fn(),
  handleLookupCustomer: mock.lookup, handleRescheduleRequest: vi.fn(), handleCancelRequest: vi.fn(), handleComplaintRequest: vi.fn(),
  handleRequestEtaCall: vi.fn(), processEndOfCallReport: mock.endOfCall }));
vi.mock("./_core/env", () => ({ ENV: { vapiPrivateKey: "offline-vapi-key" } }));
vi.mock("./_core/notification", () => ({ notifyOwner: mock.notify }));
vi.mock("./openphone", () => ({ sendSms: vi.fn() }));
vi.mock("./db", () => ({ getDb: mock.getDb }));

import { registerVapiWebhookRoute } from "./vapiWebhook";
import { callBookingQuoteServerToken } from "./instinct/callBookingQuote";
import {
  VAPI_TOOL_AUTH_GRACE_MS, VAPI_WEBHOOK_TOKEN_HEADER, decideVapiWebhookAuth, markVapiWebhookHeadersRegistered, resetVapiWebhookAuthForTests,
  vapiToolCallAuthEnforced, vapiWebhookToken, verifyVapiWebhookToken, withVapiWebhookAuthHeader,
} from "./vapiWebhookAuth";

const KEY = "offline-vapi-key";
const GOOD = vapiWebhookToken(KEY);
const HEADER = VAPI_WEBHOOK_TOKEN_HEADER.toLowerCase();

async function post(body: unknown, headers: Record<string, unknown> = {}) {
  let handler: any;
  registerVapiWebhookRoute({ post: (_path: string, fn: any) => { handler = fn; } } as any);
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res: any = { status: (code: number) => { out.status = code; return res; }, json: (value: any) => { out.body = value; return value; } };
  await handler({ headers, body }, res);
  return out;
}
const sendSmsCall = { message: { type: "tool-calls", call: { id: "synthetic-call", customer: { number: "+15550100199" } },
  toolCallList: [{ id: "tool-1", function: { name: "sendSms", arguments: JSON.stringify({ to: "+15550100123", message: "Synthetic text" }) } }] } };
const lookupCall = { message: { type: "tool-calls", call: { id: "synthetic-call", customer: { number: "+15550100199" } },
  toolCallList: [{ id: "tool-2", name: "lookupCustomer", parameters: { phone: "+15550100123" } }] } };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetVapiWebhookAuthForTests();
  for (const fn of Object.values(mock)) fn.mockClear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); resetVapiWebhookAuthForTests(); });

/** The state of a server that registered the header, waited the grace period and has seen Vapi send it. */
function armed(): void { resetVapiWebhookAuthForTests(Date.now() - VAPI_TOOL_AUTH_GRACE_MS - 1, true); }

describe("the header value", () => {
  it("is derived from the Vapi key with its own label: not the key, not the existing quote token", () => {
    expect(GOOD).toMatch(/^[0-9a-f]{64}$/);
    expect(GOOD).not.toContain(KEY);
    expect(GOOD).not.toBe(callBookingQuoteServerToken(KEY));
    expect(vapiWebhookToken("another-key")).not.toBe(GOOD);
    expect(vapiWebhookToken("")).toBe("");
  });

  it("accepts only the exact value", () => {
    expect(verifyVapiWebhookToken({ [HEADER]: GOOD }, KEY)).toBe(true);
    expect(verifyVapiWebhookToken({ [HEADER]: [GOOD] }, KEY)).toBe(true);
    for (const bad of [undefined, "", "x", GOOD.slice(1), `${GOOD.slice(0, -1)}0` === GOOD ? `${GOOD.slice(0, -1)}1` : `${GOOD.slice(0, -1)}0`, GOOD.toUpperCase(), callBookingQuoteServerToken(KEY)])
      expect(verifyVapiWebhookToken({ [HEADER]: bad }, KEY), String(bad)).toBe(false);
    expect(verifyVapiWebhookToken({}, KEY)).toBe(false);
    expect(verifyVapiWebhookToken(null, KEY)).toBe(false);
    // No key configured: nothing is ever "authenticated".
    expect(verifyVapiWebhookToken({ [HEADER]: vapiWebhookToken("") }, "")).toBe(false);
  });

  it("is added to a tool's server, keeping its address and any header it already has", () => {
    const quoteTool = { type: "function", function: { name: "getBookingQuote" }, server: { url: "https://example.invalid/api/webhooks/vapi", headers: { "X-Instinct-Call-Quote-Token": "q" } } };
    expect(withVapiWebhookAuthHeader(quoteTool, KEY)).toEqual({ ...quoteTool, server: { url: "https://example.invalid/api/webhooks/vapi",
      headers: { "X-Instinct-Call-Quote-Token": "q", [VAPI_WEBHOOK_TOKEN_HEADER]: GOOD } } });
    expect(quoteTool.server.headers).toEqual({ "X-Instinct-Call-Quote-Token": "q" }); // original not changed
    const plain = { function: { name: "sendSms" }, server: { url: "u" } };
    expect(withVapiWebhookAuthHeader(plain, KEY).server).toEqual({ url: "u", headers: { [VAPI_WEBHOOK_TOKEN_HEADER]: GOOD } });
    expect(withVapiWebhookAuthHeader(plain, "")).toBe(plain);
  });
});

describe("rollout: report only until the header is registered, the grace period passed and Vapi was seen sending it", () => {
  it("a fresh server never refuses (report only)", () => {
    expect(vapiToolCallAuthEnforced()).toBe(false);
    expect(decideVapiWebhookAuth("tool-calls", {}, KEY)).toBe("allowed_report_only");
  });

  it("registered but still inside the grace period: report only", () => {
    const t0 = 1_000_000;
    markVapiWebhookHeadersRegistered(t0);
    expect(decideVapiWebhookAuth("tool-calls", { [HEADER]: GOOD }, KEY, t0)).toBe("authenticated");
    expect(vapiToolCallAuthEnforced(t0 + VAPI_TOOL_AUTH_GRACE_MS - 1)).toBe(false);
    expect(vapiToolCallAuthEnforced(t0 + VAPI_TOOL_AUTH_GRACE_MS)).toBe(true);
  });

  it("registered and grace passed, but Vapi never sent the header: still report only (real calls never blocked)", () => {
    const t0 = 1_000_000;
    markVapiWebhookHeadersRegistered(t0);
    expect(vapiToolCallAuthEnforced(t0 + 10 * VAPI_TOOL_AUTH_GRACE_MS)).toBe(false);
    expect(decideVapiWebhookAuth("tool-calls", {}, KEY, t0 + 10 * VAPI_TOOL_AUTH_GRACE_MS)).toBe("allowed_report_only");
  });

  it("a forged request with a wrong header does not count as Vapi sending it", () => {
    markVapiWebhookHeadersRegistered(0);
    decideVapiWebhookAuth("tool-calls", { [HEADER]: "forged" }, KEY, 1);
    expect(vapiToolCallAuthEnforced(VAPI_TOOL_AUTH_GRACE_MS + 1)).toBe(false);
  });

  it("only the first registration starts the grace period (the hourly refresh does not restart it)", () => {
    markVapiWebhookHeadersRegistered(0);
    markVapiWebhookHeadersRegistered(VAPI_TOOL_AUTH_GRACE_MS);
    decideVapiWebhookAuth("tool-calls", { [HEADER]: GOOD }, KEY, 1);
    expect(vapiToolCallAuthEnforced(VAPI_TOOL_AUTH_GRACE_MS)).toBe(true);
  });

  it("call reports and status updates are never refused in this release", () => {
    armed();
    expect(decideVapiWebhookAuth("end-of-call-report", {}, KEY)).toBe("allowed_report_only");
    expect(decideVapiWebhookAuth("status-update", {}, KEY)).toBe("allowed_report_only");
  });

  it("logs the decision but never the header value", () => {
    armed();
    decideVapiWebhookAuth("tool-calls", { [HEADER]: "forged-value-123" }, KEY);
    const line = String(warn.mock.calls.at(-1)?.[0]);
    expect(line).toContain("REJECTED");
    expect(line).not.toContain("forged-value-123");
    expect(line).not.toContain(GOOD);
  });
});

describe("the webhook route", () => {
  it("once armed: a forged sendSms is refused with 401 and nothing is texted", async () => {
    armed();
    for (const headers of [{}, { [HEADER]: "forged" }, { "x-instinct-call-quote-token": callBookingQuoteServerToken(KEY) }]) {
      const out = await post(sendSmsCall, headers);
      expect(out.status).toBe(401);
      expect(out.body).toEqual({ error: "Unauthorized" });
    }
    expect(mock.sendSms).not.toHaveBeenCalled();
  });

  it("once armed: a forged customer lookup is refused and reveals nothing", async () => {
    armed();
    const out = await post(lookupCall, {});
    expect(out.status).toBe(401);
    expect(mock.lookup).not.toHaveBeenCalled();
  });

  it("once armed: a real Vapi tool call (with the header) works exactly as before", async () => {
    armed();
    const sms = await post(sendSmsCall, { [HEADER]: GOOD });
    expect(sms.status).toBe(200);
    expect(mock.sendSms).toHaveBeenCalledTimes(1);
    expect(sms.body.results[0].toolCallId).toBe("tool-1");
    const lookup = await post(lookupCall, { [HEADER]: GOOD });
    expect(lookup.status).toBe(200);
    expect(mock.lookup).toHaveBeenCalledTimes(1);
  });

  it("before arming (right after a deploy): tool calls without the header still work, and are logged", async () => {
    const out = await post(sendSmsCall, {});
    expect(out.status).toBe(200);
    expect(mock.sendSms).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.some(call => String(call[0]).includes("allowed (report only)"))).toBe(true);
  });

  it("once armed: end-of-call reports without the header are still processed (report only)", async () => {
    armed();
    const out = await post({ message: { type: "end-of-call-report", call: { id: "synthetic-call" } } }, {});
    expect(out.status).not.toBe(401);
  });

  it("a request without a message type is still answered 400, before any check", async () => {
    armed();
    expect((await post({}, {})).status).toBe(400);
  });
});
