// New lead pops up right away (owner-approved 2026-12-21). Offline: no database, no network, nothing sent.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  broadcast: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: hoisted.broadcast }));
vi.mock("./db", () => ({ getDb: hoisted.getDb }));

import { announceNewLead } from "./newLeadSignal";
import { saveWebsiteHeroLead } from "./websiteHeroLeadRoute";

const heroInput = { firstName: "Test", phone: "+15555550100", bedrooms: 2, bathrooms: 1, requestId: "00000000-0000-4000-8000-000000000000" };

function fakeDb(options: { failCard?: boolean } = {}) {
  const inserted: string[] = [];
  const tx = {
    insert: (table: unknown) => ({
      values: async () => {
        inserted.push(String((table as { [k: symbol]: unknown })[Symbol.for("drizzle:Name")] ?? "table"));
        if (inserted.length === 2 && options.failCard) throw new Error("card insert failed");
        return [{ insertId: 42 }];
      },
    }),
  };
  return { db: { transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx) }, inserted };
}

beforeEach(() => {
  hoisted.broadcast.mockReset();
  hoisted.getDb.mockReset();
});

describe("announceNewLead", () => {
  it("sends the existing Command Chat refresh signal, with no lead details", () => {
    announceNewLead();
    expect(hoisted.broadcast).toHaveBeenCalledTimes(1);
    expect(hoisted.broadcast).toHaveBeenCalledWith("new_message", { channel: "command" });
  });

  it("never throws, so a lead is never lost because of the signal", () => {
    hoisted.broadcast.mockImplementation(() => { throw new Error("stream down"); });
    expect(() => announceNewLead()).not.toThrow();
  });
});

describe("website form lead", () => {
  it("signals open screens once, after the lead and its card are saved", async () => {
    const { db, inserted } = fakeDb();
    hoisted.getDb.mockResolvedValue(db);
    hoisted.broadcast.mockImplementation(() => expect(inserted.length).toBe(2));
    await saveWebsiteHeroLead(heroInput as never);
    expect(hoisted.broadcast).toHaveBeenCalledTimes(1);
    expect(hoisted.broadcast).toHaveBeenCalledWith("new_message", { channel: "command" });
  });

  it("sends no signal when the save fails", async () => {
    const { db } = fakeDb({ failCard: true });
    hoisted.getDb.mockResolvedValue(db);
    await expect(saveWebsiteHeroLead(heroInput as never)).rejects.toThrow("card insert failed");
    expect(hoisted.broadcast).not.toHaveBeenCalled();
  });

  it("sends no signal when the database is unavailable", async () => {
    hoisted.getDb.mockResolvedValue(null);
    await expect(saveWebsiteHeroLead(heroInput as never)).rejects.toThrow("Database unavailable");
    expect(hoisted.broadcast).not.toHaveBeenCalled();
  });
});

describe("every other lead source signals right after its lead card is saved", () => {
  const cardInsert = /quickAction: "new_lead",\n\s+metadata,\n\s+\}\);\n\s+announceNewLead\(\);/g;
  it.each([
    ["server/thumbtackWebhook.ts", 1],
    ["server/barkWebhook.ts", 1],
    ["server/emailLeadWebhook.ts", 3], // Yelp, email and call leads
  ])("%s", (file, count) => {
    const source = readFileSync(file, "utf8");
    expect(source).toContain('import { announceNewLead } from "./newLeadSignal";');
    expect(source.match(/quickAction: "new_lead"/g)?.length).toBe(count);
    expect(source.match(cardInsert)?.length).toBe(count);
    expect(source.match(/announceNewLead\(\)/g)?.length).toBe(count);
  });

  it("native Thumbtack leads signal only for a new lead, after it is saved and Thumbtack is answered", () => {
    const source = readFileSync("server/thumbtackWebhookCapture.ts", "utf8");
    const saved = source.indexOf("INSERT INTO webhook_events");
    const answered = source.indexOf("res.status(200).json({ received: true, summary, persisted: true });");
    const signal = source.indexOf('if (eventType === "NegotiationCreatedV4") announceNewLead();');
    expect(saved).toBeGreaterThan(0);
    expect(answered).toBeGreaterThan(saved);
    expect(signal).toBeGreaterThan(answered);
    expect(source.match(/announceNewLead\(\)/g)?.length).toBe(1);
  });
});

describe("new site lead list", () => {
  const source = readFileSync("client/src/baseboard/useBaseboardLeads.ts", "utf8");
  it("keeps checking every 30 seconds in a background tab", () => {
    const channel = source.slice(source.indexOf("trpc.opsChat.listChannelMessages.useQuery("), source.indexOf("const { data: channelMessages"));
    expect(channel).toContain("refetchInterval: liveBoard ? false : 30_000, refetchIntervalInBackground: true");
    // Live board updates on: the same 30-second check, changes only (owner-approved 2027-01-02).
    expect(source).toContain("const timer = setInterval(() => { void refreshChannelFeed(utils, CHANNEL, true); }, 30_000);");
    const native = source.slice(source.indexOf("trpc.thumbtackLead.listNative.useQuery("), source.indexOf("const { data: nativeThumbtackLeads"));
    expect(native).toContain("refetchInterval: 30_000");
    expect(native).toContain("refetchIntervalInBackground: true");
  });
  it("refreshes the lead list and the Thumbtack list on the live signal", () => {
    const handler = source.slice(source.indexOf("onNewMessage: (updatedChannel) =>"), source.indexOf("onLeadUpdate:"));
    expect(handler).toContain("refreshChannelFeed(utils, CHANNEL, liveBoard)");
    expect(handler).toContain("utils.thumbtackLead.listNative.invalidate()");
  });
});
