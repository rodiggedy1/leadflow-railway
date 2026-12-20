import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Chat file card on the light boards (owner picked Option B, 2026-12-20). Offline, invented data only.
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }) });
  return { trpc: { opsChat: { uploadOpsPhoto: mutation(), uploadChatFile: mutation(), setTyping: mutation(), getTyping: { useQuery: () => ({ data: { typers: [] } }) } } } };
});

const extras = await import("../client/src/components/CommandChatSlackExtras");
const root = path.resolve(import.meta.dirname, "..");
const dark = readFileSync(path.join(root, "client/src/pages/command-chat-exact-live.css"), "utf8");
const light = readFileSync(path.join(root, "client/src/baseboard/baseboard-board.css"), "utf8");

describe("readable file names", () => {
  it("splits a morning report name into a title and its day", () => {
    expect(extras.chatFileDisplay("https://files.invented.test/chat-files/a/Desmond-morning-report-Sunday-December-20.pdf"))
      .toEqual({ title: "Desmond morning report", subtitle: "Sunday, December 20", badge: "PDF", kind: "pdf" });
  });
  it("keeps names with spaces as they are and says what kind of file it is", () => {
    expect(extras.chatFileDisplay("https://files.invented.test/chat-files/a/Weekly%20notes%20-%20Q4.txt"))
      .toEqual({ title: "Weekly notes - Q4", subtitle: "Text file", badge: "TXT", kind: "text" });
    expect(extras.chatFileDisplay("https://files.invented.test/chat-files/a/Price_list.xlsx"))
      .toEqual({ title: "Price list", subtitle: "Excel sheet", badge: "XLSX", kind: "sheet" });
    expect(extras.chatFileDisplay("https://files.invented.test/chat-files/a/Contract.docx").subtitle).toBe("Word document");
    expect(extras.chatFileDisplay("https://files.invented.test/chat-files/a/Sunday-December-20.pdf").title).toBe("Sunday December 20");
  });
});

describe("the card", () => {
  it("keeps the link, download and full name, and adds the preview and readable footer", () => {
    const chip = renderToStaticMarkup(React.createElement(extras.ChatFileChip, { url: "https://files.invented.test/chat-files/a/Rafael-morning-report-Monday-December-21.pdf" }));
    expect(chip).toContain('class="ccc-live-file-chip" data-kind="pdf"');
    expect(chip).toContain('href="/api/media-proxy?url=');
    expect(chip).toContain('target="_blank"');
    expect(chip).toContain('title="Rafael-morning-report-Monday-December-21.pdf"');
    expect(chip).toContain("<b>Rafael-morning-report-Monday-December-21.pdf</b><small>PDF</small>");
    expect(chip).toContain('<span class="ccc-file-paper" aria-hidden="true">');
    expect(chip).toContain("<em>PDF</em><span class=\"ccc-file-card-text\"><strong>Rafael morning report</strong><small>Monday, December 21</small></span>");
  });
  it("dark Command Chat hides the new parts; the light boards show the card and hide the compact chip", () => {
    expect(dark).toContain(".ccc-live-file-chip .ccc-file-paper,.ccc-live-file-chip .ccc-file-card-foot{display:none}");
    expect(light).toContain(".bb-root a.ccc-live-file-chip { display: flex; flex-direction: column;");
    expect(light).toContain(".bb-root a.ccc-live-file-chip > svg, .bb-root a.ccc-live-file-chip > span:not(.ccc-file-paper):not(.ccc-file-card-foot) { display: none; }");
    expect(light).toContain(".bb-root a.ccc-live-file-chip > .ccc-file-card-foot { display: flex;");
  });
});
