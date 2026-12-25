// Team-app texts to customers (owner-approved 2026-12-24, "Approve fix"): sent from the line the customer last texted
// (customer-service line if they never texted) and saved into their conversation with Quo's message ID. Offline; nothing
// is sent and no database is touched. Invented people only.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { customerLineFor, sendCustomerTeamText, TEAM_TEXT_SENDER } from "./customerTeamText";

const CS = "PNcustomerSvc";
const SECOND = "PNsecondLine";
const fakeDb = (line: string | null, fail = false) => {
  const queries: string[] = [];
  return {
    queries,
    execute: vi.fn(async (query: any) => {
      queries.push(JSON.stringify(query));
      if (fail) throw new Error("db down");
      return [[...(line ? [{ line }] : [])], []];
    }),
  };
};
const deps = (db: any, sendResult: any = { success: true, messageId: "AC_msg_1" }) => {
  const send = vi.fn(async (_input: any) => sendResult);
  const append = vi.fn(async (_input: any) => undefined);
  return { send, append, overrides: { getDb: async () => db, send, append, csLine: () => CS } };
};
const TEXT = "Hi Dana! Just a quick heads up - your team is running about 30 minutes late.";

describe("team-app customer texts: which line", () => {
  it("goes out from the line the customer last texted", async () => {
    const db = fakeDb(SECOND);
    const d = deps(db);
    await sendCustomerTeamText({ to: "(301) 555-0142", content: TEXT, customerName: "Dana Reed" }, d.overrides);
    expect(d.send).toHaveBeenCalledWith({ to: "(301) 555-0142", content: TEXT, fromNumberId: SECOND });
    expect(db.queries[0]).toContain("3015550142");
  });

  it("uses the customer-service line when the customer has never texted", async () => {
    const d = deps(fakeDb(null));
    await sendCustomerTeamText({ to: "+13015550142", content: TEXT }, d.overrides);
    expect(d.send.mock.calls[0][0].fromNumberId).toBe(CS);
  });

  it("uses the customer-service line when the lookup fails, and still sends", async () => {
    const d = deps(fakeDb(SECOND, true));
    const result = await sendCustomerTeamText({ to: "+13015550142", content: TEXT }, d.overrides);
    expect(d.send.mock.calls[0][0].fromNumberId).toBe(CS);
    expect(result.success).toBe(true);
  });

  it("keeps a line the caller already chose (the cleaner's ETA answer goes back on the line the customer asked on)", async () => {
    const d = deps(fakeDb(SECOND));
    await sendCustomerTeamText({ to: "+13015550142", content: TEXT, fromNumberId: "PNaskedOn" }, d.overrides);
    expect(d.send.mock.calls[0][0].fromNumberId).toBe("PNaskedOn");
  });

  it("customerLineFor ignores a blank stored line and a bad phone", async () => {
    expect(await customerLineFor(fakeDb("  ") as any, "+13015550142", CS)).toBe(CS);
    const db = fakeDb(SECOND);
    expect(await customerLineFor(db as any, "12", CS)).toBe(CS);
    expect(db.queries).toHaveLength(0);
  });
});

describe("team-app customer texts: saved into the conversation", () => {
  it("saves the exact text with Quo's message ID, in the conversation Quo's report looks up", async () => {
    const db = fakeDb(SECOND);
    const d = deps(db);
    const result = await sendCustomerTeamText({ to: "(301) 555-0142", content: TEXT, customerName: "Dana Reed" }, d.overrides);
    expect(result).toEqual({ success: true, messageId: "AC_msg_1" });
    expect(d.append).toHaveBeenCalledWith({
      db, recipientPhone: "+13015550142", customerSessionOnly: true, recipientName: "Dana Reed", message: TEXT,
      senderName: TEAM_TEXT_SENDER, openPhoneMessageId: "AC_msg_1",
    });
  });

  it("never saves a failed send", async () => {
    const d = deps(fakeDb(SECOND), { success: false, error: "Quo said no" });
    const result = await sendCustomerTeamText({ to: "+13015550142", content: TEXT }, d.overrides);
    expect(result).toEqual({ success: false, error: "Quo said no" });
    expect(d.append).not.toHaveBeenCalled();
  });

  it("a save that fails never turns a sent text into a failure", async () => {
    const d = deps(fakeDb(SECOND));
    d.append.mockRejectedValueOnce(new Error("write failed"));
    const result = await sendCustomerTeamText({ to: "+13015550142", content: TEXT }, d.overrides);
    expect(result.success).toBe(true);
  });
});

describe("every team-app text to a customer goes through it (source check)", () => {
  const src = readFileSync(new URL("../fieldMgmtEngine.ts", import.meta.url), "utf8");
  const body = (name: string) => {
    const start = src.indexOf(`function ${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    const next = src.indexOf("\nexport async function ", start + 10);
    return src.slice(start, next === -1 ? undefined : next);
  };

  it("no customer text is sent with plain sendSms any more", () => {
    expect(src).not.toMatch(/sendSms\(\{\s*to:\s*(clientPhone|customerPhone)/);
  });

  it.each(["sendClientOnTheWaySms", "sendClientEtaUpdateSms", "sendClientPreJobSms", "runClientPreJobNotifications",
    "sendClientEtaApproachingSms", "sendRunningLateSms", "callClientRunningLate", "applyCleanerArrivalTime"])("%s uses it", (name) => {
    expect(body(name)).toContain("sendCustomerTeamText({");
  });

  it("the ETA call no longer forces the customer-service line", () => {
    expect(src).not.toContain("smsStep: `eta_sms_${vapiCallId}`, fromNumberId: ENV.openPhoneCsNumberId");
  });

  it("the running-late wording is unchanged", () => {
    const late = body("sendRunningLateSms");
    expect(late).toContain("sendCustomerTeamText({ to: clientPhone, content: msg, customerName: job.customerName })");
  });
});
