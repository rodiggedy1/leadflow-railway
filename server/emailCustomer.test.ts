import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { EMAIL_CUSTOMER_TOOL, emailCustomer, type EmailToSend } from "./maya/emailCustomer";
import { mayaToolDefinitions } from "./maya/tools";
import { cardToolDefinitions, CARD_PERMISSION_NOTE } from "./maya/followThrough";
import { doingLabel } from "./maya/doingLabels";

// Invented people and addresses only. Nothing is sent: every send is a stand-in.
const from = { agentId: "bloom-ai", agentName: "Bloom", pdfs: [{ url: "https://files.example.test/p.pdf", name: "Maids-in-Black-proposal.pdf" }] };
function deps(thread: { threadId: string; subject: string | null } | null = null) {
  const sent: EmailToSend[] = [];
  const recorded: unknown[] = [];
  const guard = vi.fn(async () => {});
  return { sent, recorded, guard, deps: {
    findThread: async () => thread,
    guardReply: guard,
    send: async (email: EmailToSend) => { sent.push(email); return { messageId: "m1", threadId: email.threadId ?? "new-thread" }; },
    record: async (_db: unknown, row: unknown) => { recorded.push(row); },
  } };
}

describe("email_customer", () => {
  it("replies inside the customer's existing email conversation", async () => {
    const t = deps({ threadId: "t-9", subject: "Cleaning quote" });
    const result = await emailCustomer({}, { email: "Jamie Testperson <JAMIE@example.test>", text: "Hi Jamie,\nHere you go.", subject: "ignored" }, from, t.deps);
    expect(result).toEqual({ ok: true, to: "jamie@example.test", threadId: "t-9", reply: true, attached: [] });
    expect(t.sent[0]).toMatchObject({ to: "jamie@example.test", threadId: "t-9", subject: "Cleaning quote", attachments: [] });
    expect(t.sent[0]!.bodyHtml).toBe("Hi Jamie,<br>Here you go.");
    expect(t.guard).toHaveBeenCalledWith("t-9");
  });

  it("starts a new email when there is no conversation", async () => {
    const t = deps(null);
    const result = await emailCustomer({}, { email: "lee@example.test", text: "Hello", subject: "Your proposal" }, from, t.deps);
    expect(result).toMatchObject({ ok: true, reply: false, threadId: "new-thread" });
    expect(t.sent[0]).toMatchObject({ threadId: null, subject: "Your proposal" });
    expect(t.guard).not.toHaveBeenCalled();
  });

  it("attaches the PDFs made this turn only when asked", async () => {
    const t = deps(null);
    await emailCustomer({}, { email: "lee@example.test", text: "Hello", attachPdfs: true }, from, t.deps);
    await emailCustomer({}, { email: "lee@example.test", text: "Hello" }, from, t.deps);
    expect(t.sent[0]!.attachments).toEqual([{ url: "https://files.example.test/p.pdf", filename: "Maids-in-Black-proposal.pdf", mimeType: "application/pdf" }]);
    expect(t.sent[1]!.attachments).toEqual([]);
  });

  it("refuses a bad address or an empty email, sending nothing", async () => {
    const t = deps(null);
    expect(await emailCustomer({}, { email: "not an email", text: "Hi" }, from, t.deps)).toEqual({ ok: false, error: "That isn't an email address." });
    expect(await emailCustomer({}, { email: "lee@example.test", text: "  " }, from, t.deps)).toEqual({ ok: false, error: "The email is empty." });
    expect(t.sent).toHaveLength(0);
  });

  it("sends nothing while Instinct's automatic email reply is sending", async () => {
    const t = deps({ threadId: "t-9", subject: "Quote" });
    t.guard.mockRejectedValueOnce(new Error("CUSTOMER_EMAIL_IN_FLIGHT_OR_UNCERTAIN"));
    const result = await emailCustomer({}, { email: "lee@example.test", text: "Hi" }, from, t.deps);
    expect(result).toMatchObject({ ok: false });
    expect(t.sent).toHaveLength(0);
  });

  it("records the teammate's name on the sent email, and a failed record doesn't fail the send", async () => {
    const t = deps(null);
    await emailCustomer({}, { email: "lee@example.test", text: "Hi" }, from, t.deps);
    expect(t.recorded[0]).toEqual({ threadId: "new-thread", messageId: "m1", agentId: "bloom-ai", agentName: "Bloom" });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { ...t.deps, record: async () => { throw new Error("db down"); } };
    expect(await emailCustomer({}, { email: "lee@example.test", text: "Hi" }, from, failing)).toMatchObject({ ok: true });
    quiet.mockRestore();
  });

  it("is in every teammate's toolbox, right after text_customer, with the same rules as texting", () => {
    const names = mayaToolDefinitions({ type: "object", properties: {} }, { type: "object", properties: {} }).map((tool) => tool.name);
    expect(names.indexOf("email_customer")).toBe(names.indexOf("text_customer") + 1);
    expect(EMAIL_CUSTOMER_TOOL.description).toContain("only when the person in the chat told you to");
    // On a card it waits for a person's OK (owner, 2026-12-27: "Email the customer. - this should also require approval").
    // It waits there for one click (owner, 2026-12-30, ./maya/cardSends).
    expect(cardToolDefinitions([EMAIL_CUSTOMER_TOOL])[0]!.description).toContain("ON A CARD THIS SENDS NOTHING BY ITSELF");
    expect(CARD_PERMISSION_NOTE).toContain("never text or email a customer on your own");
    expect(readFileSync(new URL("./maya/chat.ts", import.meta.url), "utf8")).toContain("Never text or email a customer unless");
    expect(doingLabel("email_customer", { customerName: "Jamie Testperson" })).toBe("emailing Jamie");
  });

  it("shows the sent email on the board like a text", () => {
    const lines = readFileSync(new URL("../client/src/baseboard/agentActionLinesModel.ts", import.meta.url), "utf8");
    const receipt = readFileSync(new URL("../client/src/baseboard/doneReceiptModel.ts", import.meta.url), "utf8");
    expect(lines).toMatch(/SENT_TOOLS = new Set\(\[[^\]]*"email_customer"/);
    expect(receipt).toContain('case "text_customer": case "email_customer": case "text_team":');
  });
});
