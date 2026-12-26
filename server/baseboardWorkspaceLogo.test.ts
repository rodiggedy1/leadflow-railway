import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Workspace switcher (owner, 2026-12-26): "make the maids in black flat on the background and remove the white button but
// keep the dropdown and put the maidsinblack logo". Offline, reads the files only.
const root = path.resolve(import.meta.dirname, "..");
const shell = readFileSync(path.join(root, "client/src/baseboard/BbShell.tsx"), "utf8");
const css = readFileSync(path.join(root, "client/src/baseboard/baseboard.css"), "utf8");

describe("Baseboard workspace switcher", () => {
  it("shows the Maids in Black logo instead of the M square", () => {
    expect(shell).toContain('<img className="bb-workspace-logo" src="/mib-logo-96.png" alt="" width="34" height="34" />');
    expect(shell).not.toContain("bb-workspace-initial");
    const png = readFileSync(path.join(root, "client/public/mib-logo-96.png"));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.length).toBeLessThan(30_000);
  });
  it("sits flat on the sidebar: no white button, border or shadow; a light shade on hover or while open", () => {
    expect(css).toContain(".bb-root .bb-workspace { display: flex; align-items: center; gap: 11px; width: 100%; padding: 6px 8px; border: 0; border-radius: 12px; background: transparent; box-shadow: none;");
    expect(css).toContain(".bb-root .bb-workspace:hover, .bb-root .bb-workspace.is-open { background: rgba(0, 0, 0, .045); }");
    expect(css).not.toContain(".bb-root .bb-workspace.is-active { border-color");
  });
  it("keeps the dropdown: the up/down arrows and the Workspace menu", () => {
    expect(shell).toContain('aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>');
    expect(shell).toContain('<BbIcon name="chevrons" />');
    expect(shell).toContain('<div className="bb-menu bb-menu-workspace" role="menu" aria-label="Workspace menu">');
  });
});
