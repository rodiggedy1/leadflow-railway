/**
 * Vapi webhook authentication (security fix, 2026-12-13).
 *
 * POST /api/webhooks/vapi used to accept any request. A forged "tool-calls" request could make LeadFlow text any
 * number, read customer details, create leads or open tasks. This file adds a shared secret header that LeadFlow
 * registers on every Madison tool (Vapi sends a tool's `server.headers` with each tool request) and checks it.
 *
 * The header value is a scoped derivative of VAPI_PRIVATE_KEY (an HMAC with a fixed label), never the key itself,
 * and is compared in constant time. No new environment variable and no database change.
 *
 * ROLLOUT (no missed real calls):
 *   - A fresh server only CHECKS and LOGS ("report only") until (1) this process has registered the header on all
 *     tools with Vapi (the existing startup / hourly Madison refresh), (2) a grace period has passed, so calls that
 *     started before the header was registered can finish, and (3) at least one real tool call has arrived WITH the
 *     correct header, which proves Vapi delivers it. If Vapi ever stopped sending it, nothing is refused (logs only).
 *   - After that, tool calls without the correct header are refused with 401 and nothing runs.
 *   - end-of-call-report and status-update are report-only in this release: reports for outbound calls (team ETA and
 *     confirmation calls) come through the phone-number / account server setting in the Vapi dashboard, which does not
 *     carry the header yet. They are logged so a later, separately approved step can enforce them too.
 * ROLLBACK (code): revert the commit. Database: none.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const VAPI_WEBHOOK_TOKEN_HEADER = "X-LeadFlow-Vapi-Token";
const HEADER_KEY = VAPI_WEBHOOK_TOKEN_HEADER.toLowerCase();
/** How long after the header is registered before tool calls without it are refused (longest normal call). */
export const VAPI_TOOL_AUTH_GRACE_MS = 30 * 60_000;

/** A scoped derivative of the Vapi private key; never the key itself. Empty when there is no key. */
export function vapiWebhookToken(privateKey: string | undefined | null): string {
  return privateKey ? createHmac("sha256", privateKey).update("leadflow-vapi-webhook:v1").digest("hex") : "";
}

/** True only when the request carries exactly the expected header value (constant-time comparison). */
export function verifyVapiWebhookToken(headers: unknown, privateKey: string | undefined | null): boolean {
  const expected = vapiWebhookToken(privateKey);
  const raw = headers && typeof headers === "object" ? (headers as Record<string, unknown>)[HEADER_KEY] : undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!expected || typeof value !== "string" || value.length !== expected.length) return false;
  const actual = Buffer.from(value, "utf8"), wanted = Buffer.from(expected, "utf8");
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Adds the header to a tool definition's `server`, keeping any headers it already has. */
export function withVapiWebhookAuthHeader<T>(toolDef: T, privateKey: string | undefined | null): T {
  const token = vapiWebhookToken(privateKey);
  const server = (toolDef as { server?: { url?: string; headers?: Record<string, string> } }).server;
  if (!token || !server) return toolDef;
  return { ...toolDef, server: { ...server, headers: { ...(server.headers ?? {}), [VAPI_WEBHOOK_TOKEN_HEADER]: token } } };
}

let headersRegisteredAt: number | null = null;
let headerSeenFromVapi = false;
/** Called after every Madison tool was saved at Vapi with the header. The first call starts the grace period. */
export function markVapiWebhookHeadersRegistered(now = Date.now()): void {
  if (headersRegisteredAt === null) headersRegisteredAt = now;
}
/** Tests only. */
export function resetVapiWebhookAuthForTests(registeredAt: number | null = null, headerSeen = false): void {
  headersRegisteredAt = registeredAt; headerSeenFromVapi = headerSeen;
}

/** Tool calls are refused without the header once it has been registered for the grace period AND Vapi has been
 * seen sending it on a real tool call. */
export function vapiToolCallAuthEnforced(now = Date.now()): boolean {
  return headersRegisteredAt !== null && now - headersRegisteredAt >= VAPI_TOOL_AUTH_GRACE_MS && headerSeenFromVapi;
}

export type VapiWebhookAuthDecision = "authenticated" | "allowed_report_only" | "rejected";

/** Decides one webhook request and logs the result (never the header value). */
export function decideVapiWebhookAuth(msgType: string, headers: unknown, privateKey: string | undefined | null, now = Date.now()): VapiWebhookAuthDecision {
  if (verifyVapiWebhookToken(headers, privateKey)) {
    if (msgType === "tool-calls" && !headerSeenFromVapi) {
      headerSeenFromVapi = true;
      try { console.info(`[Vapi auth] first tool call with the correct ${VAPI_WEBHOOK_TOKEN_HEADER} header received`); } catch { /* logging only */ }
    }
    return "authenticated";
  }
  const decision: VapiWebhookAuthDecision = msgType === "tool-calls" && vapiToolCallAuthEnforced(now) ? "rejected" : "allowed_report_only";
  try {
    const present = !!(headers && typeof headers === "object" && (headers as Record<string, unknown>)[HEADER_KEY] !== undefined);
    console.warn(`[Vapi auth] ${msgType}: ${present ? "wrong" : "missing"} ${VAPI_WEBHOOK_TOKEN_HEADER} header — ${decision === "rejected" ? "REJECTED (401), nothing run" : "allowed (report only)"}`);
  } catch { /* logging never changes the decision */ }
  return decision;
}
