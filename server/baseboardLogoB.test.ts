// Owner, 2026-12-26: "let's do B": the Baseboard sidebar mark is logo B ("Rooms", four tiles, one lit up),
// drawn as a shape so it looks the same on every computer. The sign-in page's Maids in Black mark is unchanged.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const shell = readFileSync(new URL("../client/src/baseboard/BbShell.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../client/src/baseboard/baseboard.css", import.meta.url), "utf8");
const signIn = readFileSync(new URL("../client/src/pages/AdminSignIn.tsx", import.meta.url), "utf8");

describe("Baseboard logo B", () => {
  it("the sidebar shows four tiles, the first in the dark green, next to the name", () => {
    const brand = shell.slice(shell.indexOf('className="bb-brand-home"'), shell.indexOf("Baseboard</a>") + 13);
    expect(brand).toContain('aria-label="Baseboard home"');
    expect(brand.match(/<rect /g)).toHaveLength(4);
    expect(brand).toContain('<rect x="2" y="2" width="9" height="9" rx="2.5" fill="#315a49" />');
    expect(brand.match(/fill="#b9c8ba"/g)).toHaveLength(3);
    expect(brand).not.toContain("✣");
  });
  it("the mark stays out of screen readers and sits on the name's line", () => {
    expect(shell).toContain('<span className="bb-brand-logo" aria-hidden="true">');
    expect(css).toContain(".bb-root .bb-brand-logo { display: inline-flex; align-items: center; height: 30px; }");
  });
  it("the sign-in page keeps its own mark", () => {
    expect(signIn).toContain('<span className="asi-logo" aria-hidden="true">✣</span> Maids in Black');
  });
});
