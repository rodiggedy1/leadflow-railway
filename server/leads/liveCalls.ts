/**
 * Calls Madison is on right now (owner-approved 2026-12-24, "Leads right now" card): kept in memory only, from the Vapi
 * webhook's status updates (server/vapiWebhook.ts). Added when a call goes in-progress, removed when the call ends or its
 * end-of-call report arrives. No database, nothing sent, and the call itself is not affected.
 * A server restart forgets the list; an entry nobody removed is dropped after MAX_CALL_MS.
 */
const MAX_CALL_MS = 60 * 60_000;
const live = new Map<string, { phone10: string; startedAtMs: number }>();

const phone10 = (phone: unknown) => {
  const digits = typeof phone === "string" ? phone.replace(/\D/g, "") : "";
  return digits.length >= 10 ? digits.slice(-10) : null;
};

export function markCallLive(callId: unknown, phone: unknown, nowMs = Date.now()): void {
  const key = phone10(phone);
  if (typeof callId !== "string" || !callId.trim() || !key) return;
  if (!live.has(callId)) live.set(callId, { phone10: key, startedAtMs: nowMs });
}

export function markCallEnded(callId: unknown): void {
  if (typeof callId === "string") live.delete(callId);
}

/** The last 10 digits of every phone Madison is on a call with now. */
export function liveCallPhones(nowMs = Date.now()): Set<string> {
  const phones = new Set<string>();
  for (const [id, call] of Array.from(live.entries())) {
    if (nowMs - call.startedAtMs > MAX_CALL_MS) { live.delete(id); continue; }
    phones.add(call.phone10);
  }
  return phones;
}

/** Tests only. */
export function clearLiveCallsForTests(): void { live.clear(); }
