// Waiting on reply in the boards' top bar (owner-approved 2026-12-25). Invented people and 555 numbers only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => {
  const rows = (globalThis as any).__waitingRows ?? [];
  return {
    trpc: {
      useUtils: () => ({ leadBoard: { waitingOnReply: { invalidate: vi.fn() } } }),
      leadBoard: {
        waitingOnReply: { useQuery: () => ({ data: { rows: (globalThis as any).__waitingRows ?? rows } }) },
        dismissWaitingOnReply: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      },
    },
  };
});

import { WaitingOnReplyButton, WaitingOnReplyList } from "../client/src/baseboard/WaitingOnReplyButton";
import { waitLabel, waitingConversation, waitingInitials, type WaitingRow } from "../client/src/baseboard/waitingOnReplyModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const H = 3_600_000;
const row = (n: number, name: string, line: string, question: string, askedBy: string, waitedMs: number): WaitingRow => ({
  phoneKey: `555555010${n}`, sessionId: 10 + n, leadName: name, leadPhone: `+1555555010${n}`, line, question, askedBy, askedAtMs: 1_000_000 + n, waitedMs,
});
const rows = [
  row(1, "Nova Test", "Customer line", "1-3 PM or 3-5 PM, which works better?", "Instinct", 50 * H),
  row(2, "Rosa Prueba", "Thumbtack", "How many bathrooms does the home have?", "Lena Staff", 6 * H),
];
const decode = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("Waiting on reply list", () => {
  it("shows name, line, the question, who asked and how long, with Open / Done / Not needed", () => {
    const text = decode(renderToStaticMarkup(React.createElement(WaitingOnReplyList, { rows, onClose: () => {} })));
    expect(text).toContain("Waiting on reply 2");
    expect(text).toContain("Nova Test Customer line");
    expect(text).toContain("1-3 PM or 3-5 PM, which works better?");
    expect(text).toContain("Asked by Instinct");
    expect(text).toContain("Asked by Lena Staff");
    expect(text).toContain("2 days");
    expect(text).toContain("6 hours");
    expect(text.match(/ Open /g)).toHaveLength(2);
    expect(text.match(/ Done /g)).toHaveLength(2);
    expect(text.match(/ Not needed /g)).toHaveLength(2);
  });

  it("says so when nobody is waiting", () => {
    expect(decode(renderToStaticMarkup(React.createElement(WaitingOnReplyList, { rows: [], onClose: () => {} })))).toContain("Nobody is waiting");
  });

  it("the button is amber with the count when anyone is waiting, plain otherwise", () => {
    (globalThis as any).__waitingRows = rows;
    const busy = renderToStaticMarkup(React.createElement(WaitingOnReplyButton, {}));
    expect(busy).toContain("bb-wr-button has-waiting");
    expect(decode(busy)).toContain("Waiting on reply 2");
    (globalThis as any).__waitingRows = [];
    const quiet = renderToStaticMarkup(React.createElement(WaitingOnReplyButton, {}));
    expect(quiet).not.toContain("has-waiting");
  });

  it("wait labels: red over a day, hours before", () => {
    expect(waitLabel(50 * H)).toEqual({ text: "2 days", late: true });
    expect(waitLabel(24 * H)).toEqual({ text: "1 day", late: true });
    expect(waitLabel(5.5 * H)).toEqual({ text: "5 hours", late: false });
    expect(waitLabel(H)).toEqual({ text: "1 hour", late: false });
    expect(waitingInitials("Nova Test")).toBe("NT");
    expect(waitingInitials("+15555550101")).toBe("#");
  });

  it("Open uses the same conversation drawer as the Texts list", () => {
    expect(waitingConversation(rows[0])).toMatchObject({ id: 11, leadPhone: "+15555550101", leadName: "Nova Test", personType: "customer" });
    const source = read("client/src/baseboard/WaitingOnReplyButton.tsx");
    expect(source).toContain("texts.onOpen(conversation)");
    expect(source).toContain("navigate(openTextHref(conversation))");
  });

  it("is on every board's top bar for signed-in staff, and sends nothing", () => {
    expect(read("client/src/baseboard/BbShell.tsx")).toMatch(/signedIn \? <WaitingOnReplyButton texts=\{searchTexts\} \/>/);
    for (const file of ["client/src/baseboard/WaitingOnReplyButton.tsx", "server/leads/waitingOnReply.ts", "server/leads/waitingOnReplyCache.ts"]) {
      expect(read(file)).not.toMatch(/sendSms|sendOpenPhone|twilio|startCall/i);
    }
  });

  it("styles stay inside the board", () => {
    const css = read("client/src/baseboard/waiting-on-reply.css");
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "").match(/(^|\})\s*([^{}@]+)\{/g) ?? [];
    for (const raw of selectors) {
      for (const one of raw.replace(/^\}?\s*/, "").replace(/\{$/, "").split(",")) {
        if (one.trim()) expect(one.trim().startsWith(".bb-root .bb-wr")).toBe(true);
      }
    }
  });
});
