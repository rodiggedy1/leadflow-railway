/**
 * Callbacks waiting in Command Chat (owner-approved 2026-12-17, fix 4): who called, why, how long ago; orange after 2 hours;
 * "Done" is the existing callback tick. No texts, no calls, no scheduled job.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql-proxy";
import type { TrpcContext } from "./_core/context";
import { getAgentFromRequest } from "./_core/agentAuth";
import { getDb } from "./db";
import { voiceRouter } from "./voiceRouter";
import { callbackAge, CALLBACK_OVERDUE_MINUTES, formatCallbackPhone } from "../shared/callbacksWaiting";

vi.mock("./db", () => ({ getDb: vi.fn(), getPool: vi.fn(() => null) }));
vi.mock("./_core/agentAuth", () => ({ getAgentFromRequest: vi.fn() }));
vi.mock("./vapiService", () => ({ getAssistantId: vi.fn(() => null) }));

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const MIN = 60_000;

describe("callback age and the 2-hour orange rule", () => {
  const now = Date.parse("2026-12-17T18:00:00Z");
  it("words how long ago and turns overdue at exactly 2 hours", () => {
    expect(CALLBACK_OVERDUE_MINUTES).toBe(120);
    expect(callbackAge(now - 20_000, now)).toEqual({ label: "Just now", overdue: false });
    expect(callbackAge(now - 12 * MIN, now)).toEqual({ label: "12 min ago", overdue: false });
    expect(callbackAge(now - 119 * MIN, now)).toEqual({ label: "1 h 59 min ago", overdue: false });
    expect(callbackAge(now - 120 * MIN, now)).toEqual({ label: "2 h ago", overdue: true });
    expect(callbackAge(now - 185 * MIN, now)).toEqual({ label: "3 h 5 min ago", overdue: true });
    expect(callbackAge(now - 2 * 24 * 60 * MIN, now)).toEqual({ label: "2 days ago", overdue: true });
    expect(callbackAge(now + 5 * MIN, now).label).toBe("Just now");
  });
  it("formats US numbers and leaves anything else as saved", () => {
    expect(formatCallbackPhone("+12025550101")).toBe("(202) 555-0101");
    expect(formatCallbackPhone("2025550101")).toBe("(202) 555-0101");
    expect(formatCallbackPhone("+447700900123")).toBe("+447700900123");
  });
});

describe("voice.waitingCallbacks (read-only)", () => {
  it("lists only open callbacks, newest first, without transcripts, and counts them", async () => {
    vi.mocked(getAgentFromRequest).mockResolvedValue({ agentId: 1, agentName: "Tester", agentEmail: "t@example.com", isAdmin: false } as any);
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const created = new Date("2026-12-17T15:00:00Z");
    vi.mocked(getDb).mockResolvedValue(drizzle(async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes("COUNT(*)")) return { rows: [[3]] };
      return { rows: [[7, "Dana", "+12025550101", "Tomorrow morning", "Wants a quote for a move-out", created.toISOString().slice(0, 19).replace("T", " ")]] };
    }) as any);
    const result = await voiceRouter.createCaller({ req: {}, res: {}, user: null } as unknown as TrpcContext).waitingCallbacks();
    expect(result.total).toBe(3);
    expect(result.callbacks).toHaveLength(1);
    expect(result.callbacks[0]).toMatchObject({ id: 7, callerName: "Dana", callerPhone: "+12025550101", preferredCallbackTime: "Tomorrow morning", notes: "Wants a quote for a move-out" });
    expect(Number.isFinite(result.callbacks[0].createdAtMs)).toBe(true);
    expect(statements).toHaveLength(2);
    for (const { sql, params } of statements) {
      expect(sql).toMatch(/^select /);
      expect(sql).toContain("`callback_tasks`.`completed` = ?");
      expect(params[0]).toBe(0);
      expect(sql).not.toMatch(/transcript|recording/i);
    }
    expect(statements.find(s => !s.sql.includes("COUNT(*)"))!.sql).toMatch(/order by `callback_tasks`\.`createdAt` desc, `callback_tasks`\.`id` desc limit \?$/);
  });
});

describe("Command Chat header button", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  const button = read("client/src/pages/CommandChatCallbacks.tsx");
  const css = read("client/src/pages/command-chat-callbacks.css");
  it("sits next to the team availability icon", () => {
    expect(page).toContain('import { CallbacksWaitingButton } from "./CommandChatCallbacks";');
    expect(page).toContain("<CallbacksWaitingButton /><TeamAvailabilityButton />");
  });
  it("reads the waiting list, ticks done with the existing callback tick, and never texts or calls", () => {
    expect(button).toContain("trpc.voice.waitingCallbacks.useQuery(undefined, { refetchInterval: 60_000");
    expect(button).toContain("trpc.voice.completeCallback.useMutation(");
    expect(button).toContain("complete.mutate({ id: callback.id, completedByAgentName: me?.name || \"Staff\" }");
    expect(button).not.toMatch(/sendSms|openphone|vapi|\.placeCall|trpc\.[a-zA-Z]+\.send/i);
    expect(button).toContain("callbackAge(callback.createdAtMs, now)");
  });
  it("pulses while callbacks wait and turns orange after 2 hours", () => {
    expect(button).toContain('className={`ccc-callbacks-button${total ? " is-waiting" : ""}${overdue ? " is-overdue" : ""}`}');
    expect(css).toContain(".ccc-callbacks-button.is-waiting{");
    expect(css).toContain(".ccc-callbacks-button.is-waiting.is-overdue{border-color:#d08a2e");
    expect(css).toContain("@media (prefers-reduced-motion:reduce)");
  });
  it("adds no scheduled job", () => {
    expect(read("server/internalCron.ts")).not.toMatch(/waitingCallbacks|CallbacksWaiting/);
  });
});
