// Owner, 2026-12-26: "let's do B", then "let's go with A - ink" for its colour: the Baseboard sidebar mark is logo B ("Rooms", four tiles, one lit up),
// drawn as a shape so it looks the same on every computer. The sign-in page's Maids in Black mark is unchanged.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const shell = readFileSync(new URL("../client/src/baseboard/BbShell.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../client/src/baseboard/baseboard.css", import.meta.url), "utf8");
const signIn = readFileSync(new URL("../client/src/pages/AdminSignIn.tsx", import.meta.url), "utf8");

describe("Baseboard logo B", () => {
  it("the sidebar shows four tiles on an ink app-icon tile, the first one lit white, next to the name (owner picked A, 2026-12-26)", () => {
    const brand = shell.slice(shell.indexOf('className="bb-brand-home"'), shell.indexOf("Baseboard</a>") + 13);
    expect(brand).toContain('aria-label="Baseboard home"');
    expect(brand).toContain('<rect x="0" y="0" width="24" height="24" rx="6.4" fill="url(#bb-logo-bg)" />');
    expect(brand).toContain('<stop offset="0" stopColor="#3b3735" /><stop offset="1" stopColor="#151413" />');
    expect(brand).toContain('<rect x="5.2" y="5.2" width="6.2" height="6.2" rx="1.9" fill="#ffffff" />');
    expect(brand.match(/fill="rgba\(255,255,255,\.26\)"/g)).toHaveLength(3);
    expect(brand).not.toContain("#b9c8ba");
    expect(brand).not.toContain("✣");
  });
  it("the mark has a soft shadow and the name is a touch bolder and tighter", () => {
    expect(css).toContain(".bb-root .bb-brand-logo svg { display: block; flex: none; overflow: visible; filter: drop-shadow(");
    expect(css).toContain(".bb-root .bb-brand-home { display: flex; align-items: center; gap: 11px; color: inherit; font-weight: 680; letter-spacing: -.022em;");
  });
  it("the mark stays out of screen readers and sits on the name's line", () => {
    expect(shell).toContain('<span className="bb-brand-logo" aria-hidden="true">');
    expect(css).toContain(".bb-root .bb-brand-logo { display: inline-flex; align-items: center; height: 30px; }");
  });
  it("the sign-in page keeps its own mark", () => {
    expect(signIn).toContain('<span className="asi-logo" aria-hidden="true">✣</span> Maids in Black');
  });
});
