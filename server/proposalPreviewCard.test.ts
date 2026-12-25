import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Proposal preview card in chat (owner asked 2026-12-25: top of page 1 + expand icon; expanded view unchanged).
// Offline, invented data only.
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }) });
  return { trpc: { opsChat: { uploadOpsPhoto: mutation(), uploadChatFile: mutation(), setTyping: mutation(), getTyping: { useQuery: () => ({ data: { typers: [] } }) } } } };
});

const extras = await import("../client/src/components/CommandChatSlackExtras");
const root = path.resolve(import.meta.dirname, "..");
const source = readFileSync(path.join(root, "client/src/components/CommandChatSlackExtras.tsx"), "utf8");
const css = readFileSync(path.join(root, "client/src/pages/command-chat-exact-live.css"), "utf8");
const proposal = "https://files.invented.test/proposals/0123456789abcdef0123/Maids-in-Black-proposal.pdf";
const report = "https://files.invented.test/chat-files/a/Desmond-morning-report-Sunday-December-20.pdf";

describe("proposal preview card", () => {
  it("shows the card with the expand icon for a proposal, and the normal file card for any other file", () => {
    const html = renderToStaticMarkup(React.createElement(extras.ChatFileList, { urls: [proposal, report] }));
    expect(html).toContain('class="ccc-proposal-card" data-state="loading"');
    expect(html).toContain('data-open="false"');
    expect(html).toContain('<span class="ccc-proposal-pages" aria-hidden="true"></span>');
    expect(html).toContain('aria-label="Expand proposal"');
    expect(html).toContain("<b>Cleaning proposal</b>");
    expect(html).toContain(`href="/api/media-proxy?url=${encodeURIComponent(proposal)}" target="_blank"`);
    // The other PDF keeps its normal card; the proposal no longer has a second chip.
    expect(html.match(/class="ccc-live-file-chip"/g)).toHaveLength(1);
    expect(html).toContain("Desmond morning report");
    // No PDF viewer: expanding grows the same card.
    expect(html).not.toContain("<iframe");
  });
  it("other messages with files look the same as before", () => {
    const html = renderToStaticMarkup(React.createElement(extras.ChatFileList, { urls: [report] }));
    expect(html).not.toContain("ccc-proposal");
    expect(html).toContain('class="ccc-live-file-list"');
  });
  it("reads the customer's name from the proposal's title", () => {
    expect(extras.proposalCustomerName("Maids in Black proposal for Jordan Ellis")).toBe("Jordan Ellis");
    expect(extras.proposalCustomerName("Something else")).toBeNull();
    expect(extras.proposalCustomerName(undefined)).toBeNull();
  });
  it("the PDF reader loads only when a proposal is on screen, and a failure still leaves a working card", () => {
    expect(source).not.toMatch(/^import .*pdfjs-dist/m);
    expect(source).toContain('await import("pdfjs-dist")');
    expect(source).toContain('hidden={state === "failed"}');
    expect(source).toContain('{state !== "failed" && <button type="button" className="ccc-proposal-expand"');
  });
  it("closed shows the top of page 1; open shows every page; the expand icon sits at the right", () => {
    expect(css).toContain(".ccc-proposal-card .ccc-proposal-pages{display:block;width:100%;aspect-ratio:612/420;overflow:hidden}");
    expect(css).toContain('.ccc-proposal-card[data-open="true"] .ccc-proposal-pages{aspect-ratio:auto;overflow:visible}');
    expect(css).toContain(".ccc-proposal-card .ccc-proposal-bar>span{flex:1 1 auto;");
    expect(css).not.toContain("ccc-proposal-frame");
  });
});
