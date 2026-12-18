// Baseboard Home (owner, 2026-12-17): the prototype's daily briefing, sample content only.
// These checks keep it display-only and make sure the old operations dashboard stays reachable.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const app = read("client/src/App.tsx");
const page = read("client/src/pages/BaseboardHome.tsx");
const data = read("client/src/baseboard/homeBriefing.ts");
const shell = read("client/src/baseboard/shellModel.ts");

describe("Baseboard Home", () => {
  it("has its own address and the Baseboard menu's Home link points to it", () => {
    expect(app).toContain('const BaseboardHome = lazy(() => import("./pages/BaseboardHome"));');
    expect(app).toContain('<Route path={"/admin/home"} component={BaseboardHome} />');
    expect(shell).toContain('export const HOME_HREF = "/admin/home";');
    expect(shell).toContain('{ key: "home", label: "Home", href: HOME_HREF, glyph: "⌂" }');
  });

  it("the Baseboard logo at the top of the sidebar also opens Home", () => {
    const bbShell = read("client/src/baseboard/BbShell.tsx");
    expect(bbShell).toContain('<a className="bb-brand-home" href={HOME_HREF} aria-label="Baseboard home">');
  });

  it("leaves the old operations dashboard where it was", () => {
    expect(app).toContain('<Route path={"/admin/dashboard"} component={AdminOperationsDashboardExactLiveRoute} />');
  });

  it("only shows sample content: no server calls, no saving", () => {
    expect(page).not.toMatch(/trpc\.|useMutation|useQuery|fetch\(/);
    expect(data).not.toMatch(/trpc|fetch\(/);
  });

  it("keeps the prototype's five AI team updates and four people", () => {
    expect(data.match(/\{ key: "(maya|bloom|mabel|felix|sprig)", dept:/g)?.length).toBe(5);
    expect(data.match(/\{ key: "(bronwen|dana|marco|priya)", role:/g)?.length).toBe(4);
  });

  it("plays updates with the browser's own voice, like the prototype (no audio files, no outside service)", () => {
    expect(page).toContain("new SpeechSynthesisUtterance(text)");
    expect(page).toContain("utterance.rate = 0.96;");
    expect(page).toContain("window.speechSynthesis?.cancel()");
  });
});
