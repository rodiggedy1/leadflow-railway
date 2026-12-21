import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), "utf8");

// Owner request (2026-12-21): remove the floating round "Ask Madison" button from Command Chat.
describe("Command Chat without the floating Ask Madison button", () => {
  it("has no floating Madison button on the Command Chat page", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).not.toContain('title="Ask Madison"');
    expect(page).not.toContain('aria-label="Open Madison"');
    expect(page).not.toContain('src="/madison-avatar.jpg"');
    expect(page).not.toContain("setMadisonOpen(o => !o)");
  });

  it("leaves Madison herself in place: the panel code, @madison in chat and the Field Management tab", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain('import AiConcierge from "@/components/AiConcierge";');
    expect(page).toContain("onClose={() => setMadisonOpen(false)}");
    expect(read("client/src/components/CommandChat.tsx")).toContain("@madison");
    expect(read("client/src/pages/FieldManagement.tsx")).toContain("<AiConcierge />");
    expect(read("client/src/components/AiConcierge.tsx")).toContain('src="/madison-avatar.jpg"');
  });
});
