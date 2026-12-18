// Task popup in the light Baseboard look (owner, 2026-12-18: "Restyle task popup"). Offline, no data. Checks that every
// task dialog takes the look from context, that only Baseboard pages switch it to light, and that the light colours
// can never reach Command Chat's popup (every rule needs the attribute only Baseboard sets).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const TASKS = read("client/src/components/ClaudeCustomerTasks.tsx");
const LOOK = read("client/src/components/taskPopupLook.ts");
const SHELL = read("client/src/baseboard/BbShell.tsx");
const LIGHT = read("client/src/components/task-popup-light.css");
const CHAT = read("client/src/pages/CommandChatExactLive.tsx");

function selectors(css: string): string[] {
  const out: string[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of clean.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    const head = m[1].trim();
    if (!head || head.startsWith("@")) continue;
    out.push(...head.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

describe("Baseboard task popup — light look", () => {
  it("the look is dark unless a Baseboard page asks for light", () => {
    expect(LOOK).toContain('createContext<"dark" | "light">("dark")');
    expect(LOOK).toContain('=== "light" ? { "data-cct-look": "light" } : {}');
    expect(SHELL).toContain('<TaskPopupLookContext.Provider value="light">');
    expect(CHAT).not.toContain("TaskPopupLookContext");
  });

  it("every task dialog (popup, related task, Mark done, full call) carries the look", () => {
    const dialogs = TASKS.match(/<DialogContent [^>]*>/g) ?? [];
    expect(dialogs.length).toBe(5);
    for (const dialog of dialogs) expect(dialog, dialog).toContain("{...look}");
    expect(TASKS.match(/const look = useTaskPopupLook\(\);/g)).toHaveLength(4);
    expect(TASKS).toContain('import "./task-popup-light.css";');
  });

  it("every light rule needs the light attribute, so Command Chat's popup keeps its dark look", () => {
    const all = selectors(LIGHT);
    expect(all.length).toBeGreaterThan(200);
    for (const sel of all) expect(sel, sel).toContain('[data-cct-look="light"]');
  });

  it("the popup's surfaces and main button use the Baseboard palette", () => {
    expect(LIGHT).toContain('.cct-task-popup[data-cct-look="light"][data-slot="dialog-content"], .cct-confirm-dialog[data-cct-look="light"] { border-color: #e5e5e1; background: #ffffff; color: #292a28; }');
    expect(LIGHT).toContain('[data-cct-look="light"] .cct-popup-actions button.cct-primary { border-color: #292a28; background: #292a28; color: #ffffff; }');
    expect(LIGHT).toContain('[data-slot="dialog-overlay"]:has(+ .cct-task-popup[data-cct-look="light"])');
  });
});
