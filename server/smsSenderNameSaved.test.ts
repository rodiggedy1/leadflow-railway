// Owner, 2026-12-26: "it was carolann that sent it why is it showing rohangilkes, that's a bug".
// A staff text sent from the Money Desk saved no sender, and the conversation then showed the name of whoever was looking.
// Now every staff send saves the logged-in sender's name, and an unnamed text shows "MIB Team", never the viewer.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { smsSenderLabel } from "../shared/smsSenderProvenance";

const routers = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const page = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
const send = routers.slice(routers.indexOf("sendWorkspaceMessage: publicProcedure"), routers.indexOf("sendWorkspaceMessage: publicProcedure") + 9000);

describe("staff texts keep who sent them", () => {
  it("every staff send saves the logged-in sender's name, not only Claude drafts", () => {
    expect(send).toContain("const agentSession = await getAgentSessionFromCtx(ctx);\n          senderName = agentSession.agentName?.trim() || undefined;");
    expect(send).toContain("history.push({ role: 'assistant', content: input.message, ts, ...(senderName ? { senderName } : {}), ...(smsProvenance ? { smsProvenance } : {}) });");
    expect(send).not.toContain("if (smsProvenance) senderName = agentSession.agentName;");
  });
  it("the Claude-draft label is still saved only for Claude drafts", () => {
    expect(send).toContain("if (input.claudeDraftSource) smsProvenance = reviewedClaudeSmsProvenance(input.claudeDraftSource, agentSession.agentName);");
  });
  it("a missing name never blocks the send", () => {
    expect(send).toContain("} catch { /* Optional attribution must not block the existing send. */ }");
  });
});

describe("a text with no saved sender never shows the viewer's name", () => {
  it("the conversation falls back to MIB Team, not the person looking", () => {
    expect(page).toContain('const UNNAMED_SMS_SENDER = "MIB Team";');
    expect(page).toContain("const senderName = message.senderName?.trim() || UNNAMED_SMS_SENDER;");
    expect(page).toContain("const senderLabel = smsSenderLabel(message, UNNAMED_SMS_SENDER);");
    expect(page).toContain("`out:${smsSenderLabel(message, UNNAMED_SMS_SENDER)}`");
    expect(page).not.toContain("smsSenderLabel(message, callerName)");
    expect(page).not.toContain("message.senderName?.trim() || callerName");
  });
  it("labels: saved name wins, otherwise MIB Team", () => {
    expect(smsSenderLabel({ role: "assistant", content: "Hi", senderName: "Carolann" } as never, "MIB Team")).toBe("Carolann");
    expect(smsSenderLabel({ role: "assistant", content: "Hi" } as never, "MIB Team")).toBe("MIB Team");
  });
  it("a text just sent from this screen still shows its sender right away", () => {
    expect(page).toContain('{ role: "assistant", content: message, senderName: callerName, ts: sent.ts');
  });
});
