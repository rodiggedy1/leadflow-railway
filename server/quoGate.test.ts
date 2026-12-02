/**
 * The shared Quo (OpenPhone) gate (owner, 2026-12-02): pacing under Quo's 10-per-second limit, texts first, a polite retry
 * on "too many requests" (which means nothing was sent), and never a silently dropped request. Offline: no network, fake
 * Quo answers only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Offline placeholders only (read once when the text-sending module loads); no real key exists in tests.
vi.hoisted(() => { process.env.OPENPHONE_API_KEY = "offline-test-key"; process.env.OPENPHONE_PHONE_NUMBER_ID = "PN-offline"; });
import { createQuoGate, quoRetryAfterMs, QUO_MAX_STARTS_PER_SECOND, QUO_MIN_SPACING_MS, resetQuoGateForTests } from "./quoGate";
import { sendSms } from "./openphone";

/** A manual clock: time moves only when the test says so. */
function manualClock() {
  let now = 0;
  const timers: Array<{ at: number; fn: () => void }> = [];
  return {
    clock: { now: () => now, setTimer: (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); } },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await flush();
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift(); now = next.at; next.fn();
      }
      now = end; await flush();
    },
  };
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const ok = () => new Response("{}", { status: 200 });
const tooMany = (retryAfter: string | null = "1") => new Response('{"code":"RATE_LIMIT_EXCEEDED"}', { status: 429, headers: retryAfter ? { "retry-after": retryAfter } : {} });

let logs: { log: ReturnType<typeof vi.spyOn>; warn: ReturnType<typeof vi.spyOn>; error: ReturnType<typeof vi.spyOn> };
beforeEach(() => {
  logs = { log: vi.spyOn(console, "log").mockImplementation(() => undefined), warn: vi.spyOn(console, "warn").mockImplementation(() => undefined),
    error: vi.spyOn(console, "error").mockImplementation(() => undefined) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetQuoGateForTests(); });

describe("Quo gate", () => {
  it("30 requests at once start at most 8 per second, in order, and every one finishes", async () => {
    const t = manualClock(), gate = createQuoGate(t.clock), started: Array<{ url: string; at: number }> = [];
    const fetchImpl = vi.fn(async (url: string) => { started.push({ url, at: t.clock.now() }); return ok(); }) as unknown as typeof fetch;
    const all = Array.from({ length: 30 }, (_, i) => gate.request(`https://quo.example.invalid/${i}`, undefined, { priority: "background", label: "test", fetchImpl }));
    await t.advance(0);
    expect(started).toHaveLength(1); // spread evenly, not a burst
    await t.advance(5_000);
    expect((await Promise.all(all)).every(r => r.status === 200)).toBe(true);
    expect(started.map(s => s.url)).toEqual(Array.from({ length: 30 }, (_, i) => `https://quo.example.invalid/${i}`));
    for (const s of started) expect(started.filter(o => o.at > s.at - 1_000 && o.at <= s.at).length).toBeLessThanOrEqual(QUO_MAX_STARTS_PER_SECOND);
    for (let i = 1; i < started.length; i++) expect(started[i].at - started[i - 1].at).toBeGreaterThanOrEqual(QUO_MIN_SPACING_MS);
    expect(started[29].at).toBe(29 * QUO_MIN_SPACING_MS); // 30 requests in about 3.6 seconds
    expect(gate.waiting()).toBe(0);
  });

  it("with uneven network delays, Quo never sees more than 10 in any second (a Quo-like limit answers 429 above that)", async () => {
    // Seen on the staging check (owner, 2026-12-02): bursts of 8 at the start of each second could land in one of Quo's windows.
    const t = manualClock(), gate = createQuoGate(t.clock), arrivals: number[] = [];
    let refused = 0, n = 0;
    const fetchImpl = (async () => {
      const delay = [0, 90, 10, 60, 120, 5, 40][n++ % 7]; // uneven travel time to Quo, up to 120 ms
      await t.advance(delay);
      const at = t.clock.now();
      if (arrivals.filter(a => a > at - 1_000).length >= 10) { refused++; return tooMany(); }
      arrivals.push(at); return ok();
    }) as unknown as typeof fetch;
    const all = Array.from({ length: 120 }, (_, i) => gate.request(`q-${i}`, undefined, { priority: i % 5 ? "background" : "text", label: "test", fetchImpl }));
    await t.advance(30_000);
    expect((await Promise.all(all)).every(r => r.status === 200)).toBe(true);
    expect(refused).toBe(0);
  });

  it("a text queued behind background checks goes first", async () => {
    const t = manualClock(), gate = createQuoGate(t.clock), order: string[] = [];
    const fetchImpl = (async (url: string) => { order.push(url); return ok(); }) as unknown as typeof fetch;
    const background = Array.from({ length: 20 }, (_, i) => gate.request(`bg-${i}`, undefined, { priority: "background", label: "reply check", fetchImpl }));
    const live = gate.request("live-1", undefined, { priority: "live", label: "staff", fetchImpl });
    const text = gate.request("text-1", undefined, { priority: "text", label: "send text", fetchImpl });
    await t.advance(0);
    expect(order).toEqual(["bg-0"]); // the first check had already started
    await t.advance(2 * QUO_MIN_SPACING_MS);
    expect(order).toEqual(["bg-0", "text-1", "live-1"]); // then the text, then the staff request, before the remaining checks
    await t.advance(5_000);
    await Promise.all([...background, live, text]);
    expect(order).toHaveLength(22);
  });

  it("'too many requests' then success: waits the time Quo asks for, the whole gate pauses, and the request is made once more", async () => {
    const t = manualClock(), gate = createQuoGate(t.clock), calls: Array<{ url: string; at: number }> = [];
    let first = true;
    const fetchImpl = (async (url: string) => { calls.push({ url, at: t.clock.now() });
      if (url === "send" && first) { first = false; return tooMany("2"); } return ok(); }) as unknown as typeof fetch;
    const send = gate.request("send", { method: "POST", body: "{\"content\":\"hi\"}" }, { priority: "text", label: "send text", fetchImpl });
    await t.advance(0);
    const other = gate.request("other", undefined, { priority: "background", label: "reply check", fetchImpl });
    await t.advance(1_999);
    expect(calls.map(c => c.url)).toEqual(["send"]); // paused for Quo's 2 seconds: nothing else goes out either
    await t.advance(1);
    expect((await send).status).toBe(200);
    await t.advance(QUO_MIN_SPACING_MS);
    expect((await other).status).toBe(200);
    expect(calls.map(c => c.url)).toEqual(["send", "send", "other"]);
    expect(calls[1].at).toBe(2_000);
    expect(calls[2].at).toBe(2_000 + QUO_MIN_SPACING_MS);
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('send text: Quo said "too many requests" (nothing was sent) — waiting 2000 ms, then try 2 of 3'));
  });

  it("three 'too many requests' in a row: gives up, logs it, and hands the real 429 answer back so the caller records the failure", async () => {
    const t = manualClock(), gate = createQuoGate(t.clock);
    const fetchImpl = vi.fn(async () => tooMany(null)) as unknown as typeof fetch;
    const send = gate.request("send", undefined, { priority: "text", label: "send text", fetchImpl });
    await t.advance(10_000);
    const response = await send;
    expect(response.status).toBe(429);
    expect(await response.text()).toContain("RATE_LIMIT_EXCEEDED");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(logs.error).toHaveBeenCalledWith(expect.stringContaining("send text: Quo still said \"too many requests\" after 3 tries — giving up"));
  });

  it("a network error is passed straight back and never retried (the text may have reached Quo)", async () => {
    const t = manualClock(), gate = createQuoGate(t.clock);
    const fetchImpl = vi.fn(async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const send = gate.request("send", undefined, { priority: "text", label: "send text", fetchImpl });
    const settled = send.then(() => "resolved", (error: Error) => error.message);
    await t.advance(5_000);
    expect(await settled).toBe("fetch failed");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("nothing is dropped: 200 mixed requests with some 429s all finish with an answer", async () => {
    const t = manualClock(), gate = createQuoGate(t.clock);
    let n = 0;
    const fetchImpl = (async () => (++n % 7 === 0 ? tooMany("1") : ok())) as unknown as typeof fetch;
    const priorities = ["text", "live", "background"] as const;
    const all = Array.from({ length: 200 }, (_, i) => gate.request(`r${i}`, undefined, { priority: priorities[i % 3], label: "mix", fetchImpl }));
    await t.advance(120_000);
    const results = await Promise.all(all);
    expect(results).toHaveLength(200);
    expect(results.every(r => r.status === 200 || r.status === 429)).toBe(true);
    expect(gate.waiting()).toBe(0);
  });

  it("reads Retry-After as seconds or a date; a busy queue writes one line", async () => {
    expect(quoRetryAfterMs("1")).toBe(1000);
    expect(quoRetryAfterMs("0.5")).toBe(500);
    expect(quoRetryAfterMs(new Date(10_000).toUTCString(), 7_000)).toBe(3000);
    expect(quoRetryAfterMs(null)).toBeNull();
    expect(quoRetryAfterMs("soon")).toBeNull();
    const t = manualClock(), gate = createQuoGate(t.clock);
    const fetchImpl = (async () => ok()) as unknown as typeof fetch;
    const all = Array.from({ length: 40 }, () => gate.request("bg", undefined, { priority: "background", label: "reply check", fetchImpl }));
    expect(logs.log.mock.calls.filter(call => String(call[0]).startsWith("[QuoGate] busy:"))).toHaveLength(1);
    await t.advance(10_000); await Promise.all(all);
  });
});

describe("sendSms goes through the gate (fake Quo, no network)", () => {

  it("'too many requests' then success: the text is sent once (Quo accepted exactly one), same message both tries", async () => {
    const answers = [tooMany("0.25"), new Response(JSON.stringify({ data: { id: "MSG-OK" } }), { status: 202 })];
    const fetchMock = vi.fn(async () => answers.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const result = await sendSms({ to: "+13025550999", content: "Fictional test text" });
    expect(result).toEqual({ success: true, messageId: "MSG-OK" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1]);
  });

  it("still refused after the retries: sendSms reports the failure exactly as before (never silent)", async () => {
    const fetchMock = vi.fn(async () => tooMany("0.25"));
    vi.stubGlobal("fetch", fetchMock);
    const result = await sendSms({ to: "+13025550999", content: "Fictional test text" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^OpenPhone API returned 429: .*RATE_LIMIT_EXCEEDED/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(logs.error).toHaveBeenCalledWith("[OpenPhone] API error 429:", expect.stringContaining("RATE_LIMIT_EXCEEDED"));
  });
});
