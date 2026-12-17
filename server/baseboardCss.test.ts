// Baseboard (owner-approved 2026-12-17): its styling must never leak onto pages that do not use it.
// Every selector in client/src/baseboard/baseboard.css has to sit under .bb-root.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "../client/src/baseboard/baseboard.css"), "utf8");

function selectors(source: string): string[] {
  const out: string[] = [];
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let buffer = "";
  const atStack: string[] = [];
  for (const char of text) {
    if (char === "{") {
      const head = buffer.trim();
      buffer = "";
      if (head.startsWith("@")) { atStack.push(head); depth += 1; continue; }
      const inKeyframes = atStack.some((rule) => rule.startsWith("@keyframes"));
      if (!inKeyframes) out.push(...head.split(",").map((part) => part.trim()).filter(Boolean));
      depth += 1;
      atStack.push("rule");
    } else if (char === "}") {
      depth -= 1;
      atStack.pop();
      buffer = "";
    } else if (char === ";" && atStack[atStack.length - 1] === "rule") {
      buffer = "";
    } else {
      buffer += char;
    }
  }
  expect(depth).toBe(0);
  return out;
}

describe("Baseboard stylesheet stays scoped", () => {
  const all = selectors(css);

  it("has rules to check", () => {
    expect(all.length).toBeGreaterThan(100);
  });

  it("puts every selector under .bb-root", () => {
    const leaking = all.filter((selector) => !selector.startsWith(".bb-root"));
    expect(leaking).toEqual([]);
  });

  it("never targets the whole document", () => {
    const global = all.filter((selector) => /(^|\s|,)(html|body|:root)(\s|$|[.:#[])|^\*$/.test(selector.replace(/^\.bb-root/, "")));
    expect(global).toEqual([]);
  });

  it("defines colors as --bb-* variables on .bb-root only", () => {
    const declarations = css.match(/--[a-z0-9-]+\s*:/gi) ?? [];
    expect(declarations.length).toBeGreaterThan(10);
    expect(declarations.every((d) => d.startsWith("--bb-"))).toBe(true);
  });

  it("only uses bb- prefixed class names", () => {
    const classes = new Set((css.replace(/\/\*[\s\S]*?\*\//g, "").match(/\.[a-zA-Z][\w-]*/g) ?? []).map((name) => name.slice(1)));
    const allowed = new Set(["bb-root", "recharts-text", "recharts-legend-item-text", "is-active", "is-selected", "is-open", "is-warning", "is-positive", "has-unread"]);
    const foreign = Array.from(classes).filter((name) => !name.startsWith("bb-") && !allowed.has(name) && !/^\d/.test(name));
    expect(foreign).toEqual([]);
  });
});
