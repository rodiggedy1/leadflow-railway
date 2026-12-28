import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Proposal preview card in chat (owner asked 2026-12-25: top of page 1 + expand icon). Expanding opens the full view
// over the board, as wide as the space (owner, 2026-12-26: "it should expand horizontally as well and fill out the screen").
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
    expect(html).not.toContain('data-open=');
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
  it("closed shows the top of page 1; the expand icon sits at the right; the card no longer grows in place", () => {
    expect(css).toContain(".ccc-proposal-card .ccc-proposal-pages{display:block;width:100%;aspect-ratio:612/420;overflow:hidden}");
    expect(css).not.toContain('data-open="true"');
    expect(css).toContain(".ccc-proposal-card .ccc-proposal-bar>span{flex:1 1 auto;");
    expect(css).not.toContain("ccc-proposal-frame");
  });
  it("Expand opens the full view over the board's main area (the whole window without the sidebar)", () => {
    expect(source).toContain('const open = () => setHost(cardRef.current?.closest<HTMLElement>(".bb-main") ?? document.body);');
    expect(source).toContain('createPortal(<div className="ccc-proposal-full" data-host={host === document.body ? "page" : "main"} role="dialog" aria-modal="true"');
    expect(css).toContain(".ccc-proposal-full{position:absolute;inset:0;z-index:85;display:flex;flex-direction:column;");
    expect(css).toContain('.ccc-proposal-full[data-host="page"]{position:fixed;z-index:1000}');
    const shell = readFileSync(path.join(root, "client/src/baseboard/baseboard.css"), "utf8");
    expect(shell).toContain(".bb-root .bb-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; height: 100%; position: relative; }");
  });
  it("the full view has back (and Esc), the name, zoom 50%–150% with Fit, download and open in a new tab", () => {
    expect(source).toContain('aria-label="Back to the board"');
    expect(source).toContain('if (event.key === "Escape") onClose();');
    expect(source).toContain("const PROPOSAL_ZOOMS = [50, 75, 100, 125, 150];");
    expect(source).toContain('{zoom === 100 ? "Fit" : `${zoom}%`}');
    expect(source).toContain('style={{ width: `${zoom}%` }}');
    expect(source).toContain('download={fileName} aria-label="Download the PDF"');
    expect(source).toContain('target="_blank" rel="noreferrer" aria-label="Open the PDF in a new tab"');
    // Pages are drawn sharp for the wide view (at most 2400 pixels across); the card keeps its own size.
    expect(source).toContain("const width = Math.min(1600, Math.max(holder.clientWidth, 800));");
    expect(source).toContain("const cssWidth = width ?? Math.min(holder.clientWidth || 640, 760);");
    expect(css).toContain(".ccc-proposal-full-pages canvas{display:block;width:100%;height:auto;");
  });
  it("renders a closed card with nothing open yet", () => {
    const html = renderToStaticMarkup(React.createElement(extras.ChatFileList, { urls: [proposal] }));
    expect(html).toContain('aria-expanded="false" aria-label="Expand proposal"');
    expect(html).not.toContain("ccc-proposal-full");
  });
});
