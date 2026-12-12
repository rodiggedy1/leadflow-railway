// Command Chat background (owner-approved 2026-12-12): faint cleaning doodles behind the channel messages, like WhatsApp.
// These checks keep it faint, built in (nothing downloaded), behind the messages only, and readable.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../client/src/pages/command-chat-exact-live.css", import.meta.url), "utf8");
const rule = styles.match(/\.ccc-widget-app\.ccc-live \.ccc-center-panel \.ccc-message-stream\{background:url\("data:image\/svg\+xml,([^"]+)"\) 0 0\/280px 280px,#1b1b1d\}/);
const svg = rule ? decodeURIComponent(rule[1]) : "";

describe("Command Chat doodle background", () => {
  it("puts one built-in drawing behind the channel messages, on the same dark color as before", () => {
    expect(rule).not.toBeNull();
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="280" height="280"')).toBe(true);
    // Nothing is fetched from anywhere: no links inside the drawing.
    expect(svg).not.toMatch(/href|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
  });

  it("is faint line art only, so messages stay the thing you read", () => {
    expect(svg).toContain('fill="none" stroke="#fff" stroke-opacity=".055"');
    const opacities = Array.from(svg.matchAll(/opacity="([^"]+)"/g)).map((m) => Number(m[1]));
    expect(opacities.length).toBeGreaterThan(0);
    for (const value of opacities) expect(value).toBeLessThanOrEqual(0.07);
  });

  it("draws the cleaning-world symbols the owner picked", () => {
    expect(svg).toContain("M-10 1L0-8L10 1"); // house
    expect(svg).toContain("M0-9C1-3 3-1 9 0"); // sparkle
    expect(svg).toContain("M-5-1H4V11H-5Z"); // spray bottle
    expect(svg).toContain("M-8-3H8L6 9H-6Z"); // bucket
    expect((svg.match(/<g transform=/g) ?? []).length).toBe(15);
  });

  it("gives the see-through pieces solid fills so text never sits on the pattern", () => {
    const tail = styles.slice(styles.indexOf("/* Command Chat background"));
    expect(tail).toContain(".ccc-live .ccc-group-message .ccc-live-quoted-reply{background:#232326}");
    expect(tail).toContain(".ccc-live .ccc-live-thread-summary{background:#1b1b1d}");
  });
});
