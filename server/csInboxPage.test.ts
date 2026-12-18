// Faster Inbox (owner, 2026-12-18): the server picks one page of the Inbox list. Pure logic, no database.
import { describe, expect, it } from "vitest";
import { selectCsInboxPage, csInboxPageInput } from "./csInboxPage";

const row = (id: number, extra: Record<string, unknown> = {}) => ({ id, leadPhone: `+1555000${String(id).padStart(4, "0")}`, leadName: `Invented ${id}`, lastMessageText: "hello", lastMsgTs: 1_000 + id, csResolvedAt: null, csStatusTier: null, ...extra });

describe("selectCsInboxPage", () => {
  const rows = [row(1), row(2), row(3, { csResolvedAt: new Date(5_000) }), row(4, { lastMessageText: "deep clean please" })];
  it("keeps open conversations, newest first, up to the limit", () => {
    const page = selectCsInboxPage(rows as never, new Map(), { limit: 2, view: "active" }, new Set());
    expect(page.map(r => r.id)).toEqual([4, 2]);
  });
  it("Resolved view shows only resolved conversations", () => {
    expect(selectCsInboxPage(rows as never, new Map(), { limit: 50, view: "resolved" }, new Set()).map(r => r.id)).toEqual([3]);
  });
  it("a newer call reopens a resolved conversation and sorts it by the call", () => {
    const calls = new Map([[3, 9_000]]);
    expect(selectCsInboxPage(rows as never, calls, { limit: 50, view: "active" }, new Set()).map(r => r.id)[0]).toBe(3);
  });
  it("searches every conversation by text, name, phone digits or a looked-up name", () => {
    expect(selectCsInboxPage(rows as never, new Map(), { limit: 50, view: "active", search: "DEEP" }, new Set()).map(r => r.id)).toEqual([4]);
    expect(selectCsInboxPage(rows as never, new Map(), { limit: 50, view: "active", search: "invented 2" }, new Set()).map(r => r.id)).toEqual([2]);
    expect(selectCsInboxPage(rows as never, new Map(), { limit: 50, view: "active", search: "5550000001" }, new Set()).map(r => r.id)).toEqual([1]);
    expect(selectCsInboxPage(rows as never, new Map(), { limit: 50, view: "active", search: "someone" }, new Set(["5550000002"])).map(r => r.id)).toEqual([2]);
  });
  it("rejects unexpected input", () => {
    expect(csInboxPageInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(csInboxPageInput.safeParse({ limit: 50, other: 1 }).success).toBe(false);
    expect(csInboxPageInput.safeParse({ limit: 50, view: "active", search: "x" }).success).toBe(true);
  });
});
